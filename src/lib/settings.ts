import { eq, inArray } from 'drizzle-orm';
import { db, schema } from '../db/index.js';

// Значения по умолчанию для читательской части. Всё редактируется в админке;
// импортер из index.html перетирает их значениями из исходной страницы.
export const SETTING_DEFAULTS = {
  'site.lang': 'ru',
  'site.title': 'Китай — личный путеводитель',
  'site.brand': 'Китай · 游记',
  'site.kicker': 'Личный путеводитель',
  'site.heroTitle': 'Китай глазами друзей',
  'site.heroSub': '',
  'site.sealGlyph': '游记',
  'site.howToLabel': 'Как пользоваться',
  'site.howToHtml': '',
  'site.footerLeft': '',
  'site.footerRight': '',
  'site.mapLabel': 'Карта путешествий',
  'site.mapHint': 'Кликните по точке — увидите название и кнопку перехода в главу. Колёсико — зум.',
  'site.mapFallback': 'Карта не загрузилась — похоже, нет интернета.',
  'site.homeLabel': 'Главная',
  'site.tipsLabel': 'Советы',
  'site.tipsKicker': 'Практика',
  'site.tipsTitle': 'Советы',
  'site.tipsGlyph': '攻略',
  'site.tipsIntro': '',
  'site.transitLabel': 'транзит',
  // Провайдер тайлов вынесен в настройку: в разных странах доступны разные.
  'map.tileUrl': 'https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png',
  'map.attribution': '&copy; OpenStreetMap &copy; CARTO',
  'map.maxZoom': 18,
  'map.centerLat': 30.5,
  'map.centerLng': 113.5,
  'map.zoom': 4,
} as const;

export type SettingKey = keyof typeof SETTING_DEFAULTS;
export type SettingsMap = { [K in SettingKey]: (typeof SETTING_DEFAULTS)[K] };

/** Читает все несекретные настройки, подставляя значения по умолчанию. */
export function loadSettings(): SettingsMap {
  const rows = db
    .select()
    .from(schema.settings)
    .where(inArray(schema.settings.key, Object.keys(SETTING_DEFAULTS)))
    .all();

  const out = { ...SETTING_DEFAULTS } as Record<string, unknown>;
  for (const row of rows) {
    if (row.isSecret) continue;
    try {
      out[row.key] = JSON.parse(row.valueJson);
    } catch {
      // повреждённое значение не должно ронять читательскую часть
    }
  }
  return out as SettingsMap;
}

export function setSetting(key: string, value: unknown): void {
  const valueJson = JSON.stringify(value);
  db.insert(schema.settings)
    .values({ key, valueJson, isSecret: false })
    .onConflictDoUpdate({
      target: schema.settings.key,
      set: { valueJson, updatedAt: Math.floor(Date.now() / 1000) },
    })
    .run();
}

export function getSetting<T>(key: string, fallback: T): T {
  const row = db.select().from(schema.settings).where(eq(schema.settings.key, key)).get();
  if (!row) return fallback;
  try {
    return JSON.parse(row.valueJson) as T;
  } catch {
    return fallback;
  }
}
