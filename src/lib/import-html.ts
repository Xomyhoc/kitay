import { createHash } from 'node:crypto';
import { copyFile, readFile, readdir } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { eq } from 'drizzle-orm';
import { type HTMLElement, parse } from 'node-html-parser';
import { db, schema } from '../db/index.js';
import { ACCENT_HEX } from './content.js';
import { setSetting } from './settings.js';
import { isVideoExt, mimeForExt, newStorageKey, normalizeExt, prepareOriginalPath } from './storage.js';

/* Импорт контента из статичной версии страницы.
   Разбирает разметку глав, конфиг галерей GALLERIES и точки карты PLACES,
   переносит файлы из photos/ под внутренние UUID-имена. */

export type ImportOptions = {
  htmlPath: string;
  photosDir: string | null;
  dryRun: boolean;
};

export type ImportReport = {
  trips: number;
  dayGroups: number;
  places: number;
  planCards: number;
  tips: number;
  mapPoints: number;
  mapSegments: number;
  routes: number;
  mediaImported: number;
  mediaDuplicates: number;
  photos: number;
  videos: number;
  missingFiles: string[];
  // файлы, лежащие в photos/, но не упомянутые ни в одной галерее
  unreferencedFiles: string[];
  emptyCaptions: number;
  warnings: string[];
};

type GalleryItem = { cap?: string; video?: boolean; file?: string; zh?: string };
type GalleryConfig = Record<string, { zh?: string; official?: string | null; ours?: (string | GalleryItem)[] }>;
type MapPlace = { n: string; note?: string; lat: number; lng: number; g: string; plan?: boolean };

/** Индекс каталога photos: <имя без расширения в нижнем регистре> -> реальное имя файла. */
type PhotoIndex = Map<string, string>;

const ACCENT_BY_NAME = new Set(Object.keys(ACCENT_HEX));

// Классы подсветки в строке маршрута названы по главам, а не по цветам:
// .c-datong красит в киноварь. Без этой таблицы город остался бы чёрным.
const ROUTE_COLOR_CLASS: Record<string, string> = {
  ...ACCENT_HEX,
  datong: ACCENT_HEX.cinnabar!,
  qhd: ACCENT_HEX.sea!,
  shanghai: ACCENT_HEX.night!,
  sanya: ACCENT_HEX.jade!,
};

export async function importFromHtml(options: ImportOptions): Promise<ImportReport> {
  const report: ImportReport = {
    trips: 0,
    dayGroups: 0,
    places: 0,
    planCards: 0,
    tips: 0,
    mapPoints: 0,
    mapSegments: 0,
    routes: 0,
    mediaImported: 0,
    mediaDuplicates: 0,
    photos: 0,
    videos: 0,
    missingFiles: [],
    unreferencedFiles: [],
    emptyCaptions: 0,
    warnings: [],
  };

  const html = await readFile(options.htmlPath, 'utf8');
  const root = parse(html);

  const galleries = extractObjectLiteral<GalleryConfig>(html, 'GALLERIES') ?? {};
  const mapPlaces = extractObjectLiteral<MapPlace[]>(html, 'PLACES') ?? [];
  const segments = extractSegments(html);
  const chapterColors = extractChapterColors(html);

  const photoIndex = options.photosDir ? await buildPhotoIndex(options.photosDir) : new Map<string, string>();
  // отмечаем задействованные файлы, чтобы в конце показать забытые
  const usedFiles = new Set<string>();

  // Названия вкладок берём из навигации: там же порядок глав.
  const navButtons = root.querySelectorAll('nav .tabbtn[data-tab]');
  const tabTitles = new Map<string, string>();
  const tabOrder: string[] = [];
  for (const btn of navButtons) {
    const tab = btn.getAttribute('data-tab');
    if (!tab) continue;
    tabTitles.set(tab, btn.text.trim());
    tabOrder.push(tab);
  }

  importSiteSettings(root, options.dryRun);

  const tripIdBySlug = new Map<string, number>();
  let tripPosition = 0;

  for (const slug of tabOrder) {
    if (slug === 'home' || slug === 'tips') continue;
    const tab = root.querySelector(`#${slug}`);
    if (!tab) {
      report.warnings.push(`Вкладка #${slug} есть в навигации, но её разметка не найдена`);
      continue;
    }

    const chapter = tab.querySelector('section.chapter');
    const accentRaw = chapter?.getAttribute('data-acc') ?? 'cinnabar';
    const accent = ACCENT_BY_NAME.has(accentRaw) ? accentRaw : 'custom';
    const head = tab.querySelector('.ch-head');
    const h2 = head?.querySelector('h2');
    const zhGlyph = h2?.querySelector('.zh')?.text.trim() ?? null;
    const title = h2 ? stripGlyph(h2) : (tabTitles.get(slug) ?? slug);
    const kicker = head?.querySelector('.label')?.text.trim() ?? null;
    const intro = tab.querySelector('.ch-intro');
    const planCardEls = tab.querySelectorAll('.plan-card');

    const tripValues = {
      slug,
      title,
      zhGlyph,
      kicker,
      introHtml: intro ? intro.outerHTML : null,
      accent: accent as 'cinnabar' | 'sea' | 'night' | 'jade' | 'gold' | 'custom',
      accentHex: accent === 'custom' ? (chapterColors[accentRaw] ?? null) : null,
      // глава без мест, но с карточками планов — это «планируемая» поездка
      status: (planCardEls.length && !tab.querySelector('article.place') ? 'planned' : 'normal') as
        | 'normal'
        | 'planned',
      position: tripPosition++,
      published: true,
    };

    let tripId = -1;
    if (!options.dryRun) {
      tripId = db.insert(schema.trips).values(tripValues).returning({ id: schema.trips.id }).get().id;
      tripIdBySlug.set(slug, tripId);
    }
    report.trips++;

    // карточки «в планах»
    let planPosition = 0;
    for (const card of planCardEls) {
      const values = {
        tripId,
        label: card.querySelector('.label')?.text.trim() ?? null,
        title: card.querySelector('h3')?.text.trim() ?? '',
        bodyHtml: card
          .querySelectorAll('p')
          .map((p) => p.outerHTML)
          .join('\n'),
        position: planPosition++,
      };
      if (!options.dryRun) db.insert(schema.planCards).values(values).run();
      report.planCards++;
    }

    // места, сгруппированные по дням
    let placePosition = 0;
    let dayPosition = 0;

    const dayEls = tab.querySelectorAll('.day');
    for (const dayEl of dayEls) {
      const label = dayEl.querySelector('.label')?.text.trim() ?? null;
      let dayGroupId: number | null = null;
      if (!options.dryRun && label) {
        dayGroupId = db
          .insert(schema.dayGroups)
          .values({ tripId, label, position: dayPosition })
          .returning({ id: schema.dayGroups.id })
          .get().id;
      }
      dayPosition++;
      report.dayGroups++;

      for (const placeEl of dayEl.querySelectorAll('article.place')) {
        await importPlace(placeEl, {
          tripId,
          dayGroupId,
          position: placePosition++,
          galleries,
          photoIndex,
          photosDir: options.photosDir,
          dryRun: options.dryRun,
          report,
          usedFiles,
        });
      }
    }

    // места вне блоков «День N» (в исходной странице таких нет, но структура допускает)
    for (const placeEl of tab.querySelectorAll('article.place')) {
      if (placeEl.closest('.day')) continue;
      await importPlace(placeEl, {
        tripId,
        dayGroupId: null,
        position: placePosition++,
        galleries,
        photoIndex,
        photosDir: options.photosDir,
        dryRun: options.dryRun,
        report,
        usedFiles,
      });
    }
  }

  importTips(root, options.dryRun, report);
  importRoutes(root, chapterColors, options.dryRun, report);
  importMap(mapPlaces, segments, chapterColors, tripIdBySlug, options.dryRun, report);

  // Ключи галерей, не привязанные ни к одному месту в разметке, потерялись бы молча.
  const usedKeys = new Set(root.querySelectorAll('.gallery[data-place]').map((el) => el.getAttribute('data-place')));
  for (const key of Object.keys(galleries)) {
    if (!usedKeys.has(key)) report.warnings.push(`Ключ галереи «${key}» не используется в разметке — пропущен`);
  }

  for (const name of photoIndex.values()) {
    if (!usedFiles.has(name)) report.unreferencedFiles.push(name);
  }
  report.unreferencedFiles.sort();

  return report;
}

type PlaceContext = {
  tripId: number;
  dayGroupId: number | null;
  position: number;
  galleries: GalleryConfig;
  photoIndex: PhotoIndex;
  photosDir: string | null;
  dryRun: boolean;
  report: ImportReport;
  usedFiles: Set<string>;
};

async function importPlace(placeEl: HTMLElement, ctx: PlaceContext): Promise<void> {
  const title = placeEl.querySelector('h3')?.text.trim() ?? '';
  const verdictEl = placeEl.querySelector('.verdict');
  const verdictStyle = verdictEl?.classNames
    .split(/\s+/)
    .find((c) => c === 'must' || c === 'once' || c === 'skip' || c === 'plan');
  const verdictLabel = verdictEl?.text.trim() ?? null;

  const galleryEl = placeEl.querySelector('.gallery[data-place]');
  const galleryKey = galleryEl?.getAttribute('data-place') ?? null;
  const gallery = galleryKey ? ctx.galleries[galleryKey] : undefined;

  const refEl = placeEl.querySelector('aside.ref');
  const refHtml = refEl
    ? refEl
        .querySelectorAll('p')
        .map((p) => p.outerHTML)
        .join('\n')
    : null;

  const values = {
    tripId: ctx.tripId,
    dayGroupId: ctx.dayGroupId,
    // ключ галереи — готовый стабильный слаг; иначе делаем из заголовка
    slug: galleryKey ?? slugify(title) ?? `place-${ctx.position + 1}`,
    title,
    verdictId: verdictStyle ? ensureVerdict(verdictStyle, verdictLabel ?? verdictStyle, ctx.dryRun) : null,
    verdictLabel,
    zhGlyph: gallery?.zh ?? null,
    storyHtml: placeEl
      .querySelectorAll('p.story')
      .map((p) => p.outerHTML)
      .join('\n'),
    refHtml,
    tipText: placeEl.querySelector('p.tip')?.text.trim() ?? null,
    position: ctx.position,
    published: true,
  };

  let placeId = -1;
  if (!ctx.dryRun) {
    placeId = db.insert(schema.places).values(values).returning({ id: schema.places.id }).get().id;
  }
  ctx.report.places++;

  if (!galleryKey || !gallery) return;
  await importGallery(placeId, galleryKey, gallery, ctx);
}

async function importGallery(
  placeId: number,
  key: string,
  gallery: NonNullable<GalleryConfig[string]>,
  ctx: PlaceContext,
): Promise<void> {
  let position = 0;

  // Порядок как в оригинале: сначала справочное фото, потом наши снимки.
  if (gallery.official) {
    await importMediaFile({
      placeId,
      baseName: `${key}-official`,
      caption: gallery.official,
      kind: 'official',
      expectVideo: false,
      position: position++,
      ctx,
    });
  }

  const ours = gallery.ours ?? [];
  for (let i = 0; i < ours.length; i++) {
    const raw = ours[i];
    const item: GalleryItem = typeof raw === 'string' ? { cap: raw } : (raw ?? {});
    const caption = item.cap ?? '';
    if (!caption) ctx.report.emptyCaptions++;
    // Номер файла = позиция в списке, как в исходном normItem().
    const baseName = item.file ? basename(item.file, extname(item.file)) : `${key}-${i + 1}`;
    await importMediaFile({
      placeId,
      baseName,
      caption,
      kind: 'ours',
      expectVideo: !!item.video,
      position: position++,
      ctx,
    });
  }
}

type MediaImport = {
  placeId: number;
  baseName: string;
  caption: string;
  kind: 'ours' | 'official';
  expectVideo: boolean;
  position: number;
  ctx: PlaceContext;
};

async function importMediaFile(input: MediaImport): Promise<void> {
  const { ctx } = input;
  if (!ctx.photosDir) return;

  // Ищем по имени без расширения в нижнем регистре: так .MP4 и .mp4,
  // .JPG и .jpg разбираются одинаково — та самая проблема исходной версии.
  const actualName = ctx.photoIndex.get(input.baseName.toLowerCase());
  if (!actualName) {
    ctx.report.missingFiles.push(input.baseName);
    return;
  }

  ctx.usedFiles.add(actualName);

  const ext = normalizeExt(actualName);
  const mime = mimeForExt(ext);
  if (!mime) {
    ctx.report.warnings.push(`Файл ${actualName}: неизвестное расширение, пропущен`);
    return;
  }

  const isVideo = isVideoExt(ext);
  if (isVideo !== input.expectVideo) {
    // Конфиг и реальность разошлись — верим файлу, но говорим об этом вслух.
    ctx.report.warnings.push(
      `Файл ${actualName}: в конфиге помечен как ${input.expectVideo ? 'видео' : 'фото'}, а на диске ${isVideo ? 'видео' : 'фото'} — взят реальный тип`,
    );
  }

  const sourcePath = join(ctx.photosDir, actualName);
  const buffer = await readFile(sourcePath);
  const contentHash = createHash('sha256').update(buffer).digest('hex');

  if (ctx.dryRun) {
    if (isVideo) ctx.report.videos++;
    else ctx.report.photos++;
    ctx.report.mediaImported++;
    return;
  }

  // У каждой записи собственный файл: так удаление одной галереи не может
  // выдернуть картинку из-под другой. Повтор того же файла отмечаем в отчёте.
  const duplicate = db.select({ id: schema.media.id }).from(schema.media).where(eq(schema.media.contentHash, contentHash)).get();
  if (duplicate) ctx.report.mediaDuplicates++;

  const storageKey = newStorageKey();
  await copyFile(sourcePath, prepareOriginalPath(storageKey, ext));
  ctx.report.mediaImported++;

  db.insert(schema.media)
    .values({
      placeId: input.placeId,
      kind: input.kind,
      isVideo,
      caption: input.caption,
      position: input.position,
      storageKey,
      ext,
      originalName: actualName,
      contentHash,
      mime,
      bytes: buffer.byteLength,
      status: 'ready',
    })
    .run();

  if (isVideo) ctx.report.videos++;
  else ctx.report.photos++;
}

/* ---------- настройки сайта, советы, маршруты, карта ---------- */

function importSiteSettings(root: HTMLElement, dryRun: boolean): void {
  const hero = root.querySelector('#home .hero');
  const set = (key: string, value: unknown) => {
    if (value === null || value === undefined || value === '') return;
    if (!dryRun) setSetting(key, value);
  };

  set('site.title', root.querySelector('title')?.text.trim());
  set('site.lang', root.querySelector('html')?.getAttribute('lang'));
  set('site.brand', root.querySelector('nav .brand')?.text.trim());
  set('site.kicker', hero?.querySelector('.kicker')?.text.trim());
  set('site.heroTitle', hero?.querySelector('h1')?.text.trim());
  set('site.heroSub', hero?.querySelector('p.sub')?.text.trim());
  set('site.sealGlyph', hero?.querySelector('.seal')?.text.trim());
  set('site.mapLabel', hero?.querySelector('.map-block > .label')?.text.trim());
  set('site.mapHint', hero?.querySelector('.map-block .hint')?.text.trim());
  set('site.mapFallback', root.querySelector('#map-fallback')?.text.trim());
  set('site.homeLabel', root.querySelector('nav .tabbtn[data-tab="home"]')?.text.trim());
  set('site.tipsLabel', root.querySelector('nav .tabbtn[data-tab="tips"]')?.text.trim());

  const howTo = hero?.querySelector('.note-box');
  if (howTo) {
    set('site.howToLabel', howTo.querySelector('.label')?.text.trim());
    const label = howTo.querySelector('.label');
    if (label) label.remove();
    set('site.howToHtml', howTo.innerHTML.trim());
  }

  const tipsHead = root.querySelector('#tips .ch-head');
  set('site.tipsKicker', tipsHead?.querySelector('.label')?.text.trim());
  const tipsH2 = tipsHead?.querySelector('h2');
  if (tipsH2) {
    set('site.tipsGlyph', tipsH2.querySelector('.zh')?.text.trim());
    set('site.tipsTitle', stripGlyph(tipsH2));
  }
  const tipsIntro = root.querySelector('#tips .ch-intro');
  set('site.tipsIntro', tipsIntro?.outerHTML);

  const footerSpans = root.querySelectorAll('footer .wrap span');
  set('site.footerLeft', footerSpans[0]?.text.trim());
  set('site.footerRight', footerSpans[1]?.text.trim());

  // Провайдер тайлов из исходного скрипта — чтобы карта выглядела как была.
  const tileMatch = /L\.tileLayer\(\s*'([^']+)'/.exec(root.innerHTML);
  if (tileMatch?.[1]) set('map.tileUrl', tileMatch[1]);
}

function importTips(root: HTMLElement, dryRun: boolean, report: ImportReport): void {
  const cards = root.querySelectorAll('#tips .tip-card');
  let position = 0;
  for (const card of cards) {
    const items = card.querySelectorAll('li').map((li) => li.innerHTML.trim());
    const values = {
      categoryLabel: card.querySelector('.label')?.text.trim() ?? null,
      title: card.querySelector('h3')?.text.trim() ?? '',
      bodyHtml: card
        .querySelectorAll('p')
        .map((p) => p.outerHTML)
        .join('\n'),
      itemsJson: items.length ? JSON.stringify(items) : null,
      soonBadge: card.querySelector('.soon')?.text.trim() ?? null,
      position: position++,
      published: true,
    };
    if (!dryRun) db.insert(schema.tips).values(values).run();
    report.tips++;
  }

  // Врезка «Как добавить фото и видео» описывает ручную правку HTML —
  // в сервисе с редактором она смысла не имеет и не переносится.
  if (root.querySelector('#tips .note-box')) {
    report.warnings.push('Врезка «Как добавить фото и видео» не импортирована: инструкция устарела');
  }
}

function importRoutes(
  root: HTMLElement,
  chapterColors: Record<string, string>,
  dryRun: boolean,
  report: ImportReport,
): void {
  const routeEls = root.querySelectorAll('#home .route');
  let position = 0;
  for (const routeEl of routeEls) {
    const label = routeEl.querySelector('.rt')?.text.trim() ?? '';
    const pathEl = routeEl.querySelector('.path');
    if (!pathEl) continue;

    // Разбираем строку маршрута на шаги: текст, разделитель перед ним и цвет.
    const segments: { text: string; sep?: string; accentHex?: string }[] = [];
    let pendingSep: string | undefined;
    for (const node of pathEl.childNodes) {
      const el = node as HTMLElement;
      const isElement = typeof el.tagName === 'string' && el.tagName !== null;
      const text = node.text.trim();
      if (!text) continue;
      if (isElement && el.classNames?.includes('arr')) {
        pendingSep = text;
        continue;
      }
      const colorClass = isElement ? /c-([a-z]+)/.exec(el.classNames ?? '')?.[1] : undefined;
      segments.push({
        text,
        ...(pendingSep ? { sep: pendingSep } : {}),
        ...(colorClass && ROUTE_COLOR_CLASS[colorClass] ? { accentHex: ROUTE_COLOR_CLASS[colorClass] } : {}),
      });
      pendingSep = undefined;
    }

    // r1/r2/r3 в исходном CSS красят бейдж в цвет соответствующей поездки
    const routeClass = /r(\d)/.exec(routeEl.classNames)?.[1];
    const accentByRoute: Record<string, string> = {
      '1': ACCENT_HEX.cinnabar!,
      '2': ACCENT_HEX.night!,
      '3': ACCENT_HEX.jade!,
    };

    const values = {
      label,
      segmentsJson: JSON.stringify(segments),
      accentHex: (routeClass ? accentByRoute[routeClass] : undefined) ?? chapterColors.cinnabar ?? '#22241F',
      position: position++,
    };
    if (!dryRun) db.insert(schema.routes).values(values).run();
    report.routes++;
  }
}

function importMap(
  places: MapPlace[],
  segments: { color: string; points: [number, number][] }[],
  chapterColors: Record<string, string>,
  tripIdBySlug: Map<string, number>,
  dryRun: boolean,
  report: ImportReport,
): void {
  let position = 0;
  for (const place of places) {
    const tripId = tripIdBySlug.get(place.g) ?? null;
    const values = {
      tripId,
      placeId: null,
      name: place.n,
      note: place.note ?? null,
      lat: place.lat,
      lng: place.lng,
      kind: (place.g === 'transit' ? 'transit' : 'place') as 'place' | 'transit',
      planned: !!place.plan,
      position: position++,
    };
    if (!dryRun) db.insert(schema.mapPoints).values(values).run();
    report.mapPoints++;
  }

  let segPosition = 0;
  for (const segment of segments) {
    const values = {
      tripId: tripIdBySlug.get(segment.color) ?? null,
      colorHex: chapterColors[segment.color] ?? null,
      pointsJson: JSON.stringify(segment.points),
      position: segPosition++,
    };
    if (!dryRun) db.insert(schema.mapSegments).values(values).run();
    report.mapSegments++;
  }
}

/* ---------- вспомогательное ---------- */

function ensureVerdict(style: string, label: string, dryRun: boolean): number | null {
  if (dryRun) return null;
  const existing = db.select().from(schema.verdicts).where(eq(schema.verdicts.key, style)).get();
  if (existing) return existing.id;
  return db
    .insert(schema.verdicts)
    .values({ key: style, label, style: style as 'must' | 'once' | 'skip' | 'plan' })
    .returning({ id: schema.verdicts.id })
    .get().id;
}

/** Текст заголовка без иероглифа-глифа в конце. */
function stripGlyph(h: HTMLElement): string {
  const clone = parse(h.outerHTML);
  clone.querySelectorAll('.zh').forEach((el) => el.remove());
  return clone.text.trim();
}

function slugify(value: string): string | null {
  const map: Record<string, string> = {
    а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'i',
    к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f',
    х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
  };
  const slug = value
    .toLowerCase()
    .split('')
    .map((ch) => map[ch] ?? ch)
    .join('')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || null;
}

/**
 * Достаёт литерал `const NAME = {...};` из текста страницы и вычисляет его.
 * Это данные, а не программа: выполняем в пустом контексте без доступа
 * к модулям, сети и файловой системе.
 */
function extractObjectLiteral<T>(html: string, name: string): T | null {
  const start = html.indexOf(`const ${name} =`);
  if (start === -1) return null;
  const openIdx = html.indexOf(name === 'PLACES' ? '[' : '{', start);
  if (openIdx === -1) return null;

  const open = html[openIdx]!;
  const close = open === '[' ? ']' : '}';
  let depth = 0;
  let inString: string | null = null;
  let inComment: 'line' | 'block' | null = null;

  for (let i = openIdx; i < html.length; i++) {
    const ch = html[i]!;
    const next = html[i + 1];

    if (inComment === 'line') {
      if (ch === '\n') inComment = null;
      continue;
    }
    if (inComment === 'block') {
      if (ch === '*' && next === '/') {
        inComment = null;
        i++;
      }
      continue;
    }
    if (inString) {
      if (ch === '\\') i++;
      else if (ch === inString) inString = null;
      continue;
    }
    if (ch === '/' && next === '/') {
      inComment = 'line';
      i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      inComment = 'block';
      i++;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      inString = ch;
      continue;
    }
    if (ch === open) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) {
        const literal = html.slice(openIdx, i + 1);
        return runInNewContext(`(${literal})`, Object.create(null), { timeout: 1000 }) as T;
      }
    }
  }
  return null;
}

/** Пунктирные линии маршрутов: seg([[lat,lng],...], C.datong) */
function extractSegments(html: string): { color: string; points: [number, number][] }[] {
  const out: { color: string; points: [number, number][] }[] = [];
  const re = /seg\(\s*(\[[\s\S]*?\])\s*,\s*C\.(\w+)\s*\)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html)) !== null) {
    try {
      const points = runInNewContext(`(${match[1]})`, Object.create(null), { timeout: 1000 }) as [number, number][];
      out.push({ color: match[2]!, points });
    } catch {
      // некорректный литерал просто пропускаем
    }
  }
  return out;
}

/** Палитра глав из объекта C = { datong:'#A23A24', ... } */
function extractChapterColors(html: string): Record<string, string> {
  const literal = extractObjectLiteral<Record<string, string>>(html, 'C');
  return literal ?? { ...ACCENT_HEX };
}

/** Индекс каталога photos, устойчивый к регистру имён и расширений. */
async function buildPhotoIndex(dir: string): Promise<PhotoIndex> {
  const index: PhotoIndex = new Map();
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const key = basename(entry.name, extname(entry.name)).toLowerCase();
    const existing = index.get(key);
    if (existing && existing !== entry.name) {
      // два файла с одинаковым именем и разным регистром расширения
      continue;
    }
    index.set(key, entry.name);
  }
  return index;
}
