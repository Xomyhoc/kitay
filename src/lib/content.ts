import { asc, eq } from 'drizzle-orm';
import { db, schema } from '../db/index.js';

/** Именованные акценты глав = CSS-переменные из reader.css. */
export const ACCENT_HEX: Record<string, string> = {
  cinnabar: '#A23A24',
  sea: '#2E5E8C',
  night: '#42499E',
  jade: '#127C64',
  gold: '#9A7A2E',
};

export type MediaView = {
  id: number;
  kind: 'ours' | 'official';
  isVideo: boolean;
  caption: string;
  src: string;
  poster: string | null;
  thumb: string | null;
  zh: string;
};

export type PlaceView = {
  id: number;
  slug: string;
  title: string;
  verdictLabel: string | null;
  verdictStyle: string | null;
  storyHtml: string | null;
  refHtml: string | null;
  tipText: string | null;
  published: boolean;
  media: MediaView[];
};

export type DayView = { id: number | null; label: string | null; places: PlaceView[] };

export type TripView = {
  id: number;
  slug: string;
  title: string;
  zhGlyph: string | null;
  kicker: string | null;
  introHtml: string | null;
  accent: string;
  accentHex: string;
  status: 'normal' | 'planned';
  published: boolean;
  days: DayView[];
  planCards: { id: number; label: string | null; title: string; bodyHtml: string | null }[];
};

/**
 * Собирает содержимое всех глав.
 * includeDrafts=false (гость) — черновики не покидают сервер вообще:
 * они отсекаются в запросе, а не прячутся в шаблоне.
 */
export function loadTrips(includeDrafts: boolean): TripView[] {
  const tripRows = db.select().from(schema.trips).orderBy(asc(schema.trips.position)).all();
  const verdictRows = db.select().from(schema.verdicts).all();
  const verdictById = new Map(verdictRows.map((v) => [v.id, v]));

  const trips: TripView[] = [];

  for (const trip of tripRows) {
    if (!includeDrafts && !trip.published) continue;

    const dayRows = db
      .select()
      .from(schema.dayGroups)
      .where(eq(schema.dayGroups.tripId, trip.id))
      .orderBy(asc(schema.dayGroups.position))
      .all();

    const placeRows = db
      .select()
      .from(schema.places)
      .where(eq(schema.places.tripId, trip.id))
      .orderBy(asc(schema.places.position))
      .all();

    const tripGlyph = trip.zhGlyph ?? '照';
    const places: (PlaceView & { dayGroupId: number | null })[] = [];

    for (const place of placeRows) {
      if (!includeDrafts && !place.published) continue;
      const verdict = place.verdictId != null ? verdictById.get(place.verdictId) : undefined;
      const mediaRows = db
        .select()
        .from(schema.media)
        .where(eq(schema.media.placeId, place.id))
        .orderBy(asc(schema.media.position))
        .all();

      places.push({
        id: place.id,
        slug: place.slug,
        title: place.title,
        verdictLabel: place.verdictLabel ?? verdict?.label ?? null,
        verdictStyle: verdict?.style ?? null,
        storyHtml: place.storyHtml,
        refHtml: place.refHtml,
        tipText: place.tipText,
        published: place.published,
        dayGroupId: place.dayGroupId,
        media: mediaRows.map((m) => ({
          id: m.id,
          kind: m.kind,
          isVideo: m.isVideo,
          caption: m.caption,
          src: `/media/${m.storageKey}`,
          poster: m.posterExt ? `/media/${m.storageKey}/poster` : null,
          thumb: m.thumbExt ? `/media/${m.storageKey}/thumb` : null,
          zh: place.zhGlyph ?? tripGlyph,
        })),
      });
    }

    // Места без дня показываем первой безымянной группой — так глава не теряет
    // содержимое, если редактор ещё не разложил её по дням.
    const days: DayView[] = [];
    const orphans = places.filter((p) => p.dayGroupId == null);
    if (orphans.length) days.push({ id: null, label: null, places: orphans });
    for (const day of dayRows) {
      const inDay = places.filter((p) => p.dayGroupId === day.id);
      if (!inDay.length) continue;
      days.push({ id: day.id, label: day.label, places: inDay });
    }

    const planCards = db
      .select()
      .from(schema.planCards)
      .where(eq(schema.planCards.tripId, trip.id))
      .orderBy(asc(schema.planCards.position))
      .all();

    trips.push({
      id: trip.id,
      slug: trip.slug,
      title: trip.title,
      zhGlyph: trip.zhGlyph,
      kicker: trip.kicker,
      introHtml: trip.introHtml,
      accent: trip.accent,
      accentHex: trip.accent === 'custom' ? (trip.accentHex ?? '#A23A24') : (ACCENT_HEX[trip.accent] ?? '#A23A24'),
      status: trip.status,
      published: trip.published,
      days,
      planCards: planCards.map((c) => ({ id: c.id, label: c.label, title: c.title, bodyHtml: c.bodyHtml })),
    });
  }

  return trips;
}

export function loadTips(includeDrafts: boolean) {
  return db
    .select()
    .from(schema.tips)
    .orderBy(asc(schema.tips.position))
    .all()
    .filter((t) => includeDrafts || t.published)
    .map((t) => ({
      id: t.id,
      categoryLabel: t.categoryLabel,
      title: t.title,
      bodyHtml: t.bodyHtml,
      items: parseJsonArray(t.itemsJson),
      soonBadge: t.soonBadge,
      published: t.published,
    }));
}

export function loadRoutes() {
  return db
    .select()
    .from(schema.routes)
    .orderBy(asc(schema.routes.position))
    .all()
    .map((r) => ({
      id: r.id,
      label: r.label,
      accentHex: r.accentHex ?? '#22241F',
      segments: parseJsonArray<{ text: string; sep?: string; accentHex?: string }>(r.segmentsJson),
    }));
}

/** Данные карты для клиентского скрипта: точки, линии и ссылки на главы. */
export function loadMap(trips: TripView[]) {
  const tripById = new Map(trips.map((t) => [t.id, t]));
  const points = db
    .select()
    .from(schema.mapPoints)
    .orderBy(asc(schema.mapPoints.position))
    .all()
    // маркеры неопубликованных глав гостю не показываем
    .filter((p) => p.tripId == null || tripById.has(p.tripId))
    .map((p) => {
      const trip = p.tripId != null ? tripById.get(p.tripId) : undefined;
      return {
        name: p.name,
        note: p.note ?? '',
        lat: p.lat,
        lng: p.lng,
        transit: p.kind === 'transit',
        planned: p.planned,
        color: trip?.accentHex ?? '#7C7E74',
        tripSlug: trip?.slug ?? null,
        tripTitle: trip?.title ?? null,
      };
    });

  const segments = db
    .select()
    .from(schema.mapSegments)
    .orderBy(asc(schema.mapSegments.position))
    .all()
    .filter((s) => s.tripId == null || tripById.has(s.tripId))
    .map((s) => ({
      color: s.colorHex ?? (s.tripId != null ? (tripById.get(s.tripId)?.accentHex ?? '#7C7E74') : '#7C7E74'),
      points: parseJsonArray<[number, number]>(s.pointsJson),
    }));

  return { points, segments };
}

function parseJsonArray<T = string>(raw: string | null): T[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}
