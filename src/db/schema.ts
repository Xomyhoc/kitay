import { sql } from 'drizzle-orm';
import { index, integer, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

const now = sql`(unixepoch())`;

/* ---------- учётные записи и сессии ---------- */

export const users = sqliteTable(
  'users',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    username: text('username').notNull(),
    passwordHash: text('password_hash').notNull(),
    role: text('role', { enum: ['admin', 'editor'] })
      .notNull()
      .default('editor'),
    createdAt: integer('created_at').notNull().default(now),
    // защита от подбора пароля: счётчик неудач и время до которого вход заблокирован
    failedAttempts: integer('failed_attempts').notNull().default(0),
    lockedUntil: integer('locked_until'),
  },
  (t) => [uniqueIndex('users_username_uq').on(t.username)],
);

export const sessions = sqliteTable(
  'sessions',
  {
    // случайный идентификатор, он же значение куки
    id: text('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    expiresAt: integer('expires_at').notNull(),
    userAgent: text('user_agent'),
    createdAt: integer('created_at').notNull().default(now),
  },
  (t) => [index('sessions_user_idx').on(t.userId)],
);

/* ---------- настройки ---------- */

// key/value для настроек сайта, медиа, карты и адаптеров публикации.
// is_secret=1 -> value_json хранится зашифрованным и наружу не отдаётся.
export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  valueJson: text('value_json').notNull(),
  isSecret: integer('is_secret', { mode: 'boolean' }).notNull().default(false),
  updatedAt: integer('updated_at').notNull().default(now),
});

/* ---------- контент ---------- */

export const trips = sqliteTable(
  'trips',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    slug: text('slug').notNull(),
    title: text('title').notNull(),
    // иероглиф-глиф главы, он же заглушка пустого слота галереи
    zhGlyph: text('zh_glyph'),
    // надзаголовок: «Поездка I · часть первая»
    kicker: text('kicker'),
    introHtml: text('intro_html'),
    // именованный акцент = CSS-переменная главы; custom + accentHex для своего цвета
    accent: text('accent', { enum: ['cinnabar', 'sea', 'night', 'jade', 'gold', 'custom'] })
      .notNull()
      .default('cinnabar'),
    accentHex: text('accent_hex'),
    status: text('status', { enum: ['normal', 'planned'] })
      .notNull()
      .default('normal'),
    position: integer('position').notNull().default(0),
    published: integer('published', { mode: 'boolean' }).notNull().default(false),
    createdAt: integer('created_at').notNull().default(now),
  },
  (t) => [uniqueIndex('trips_slug_uq').on(t.slug), index('trips_position_idx').on(t.position)],
);

// группировка мест по дням: «День 2 · первая половина»
export const dayGroups = sqliteTable(
  'day_groups',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    tripId: integer('trip_id')
      .notNull()
      .references(() => trips.id, { onDelete: 'cascade' }),
    label: text('label').notNull(),
    position: integer('position').notNull().default(0),
  },
  (t) => [index('day_groups_trip_idx').on(t.tripId, t.position)],
);

// набор вердиктов настраиваемый; style задаёт только внешний вид бейджа
export const verdicts = sqliteTable(
  'verdicts',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    key: text('key').notNull(),
    label: text('label').notNull(),
    style: text('style', { enum: ['must', 'once', 'skip', 'plan'] })
      .notNull()
      .default('once'),
    position: integer('position').notNull().default(0),
  },
  (t) => [uniqueIndex('verdicts_key_uq').on(t.key)],
);

export const places = sqliteTable(
  'places',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    tripId: integer('trip_id')
      .notNull()
      .references(() => trips.id, { onDelete: 'cascade' }),
    dayGroupId: integer('day_group_id').references(() => dayGroups.id, { onDelete: 'set null' }),
    slug: text('slug').notNull(),
    title: text('title').notNull(),
    verdictId: integer('verdict_id').references(() => verdicts.id, { onDelete: 'set null' }),
    // подпись бейджа может отличаться от названия вердикта («хорошее начало» при стиле once)
    verdictLabel: text('verdict_label'),
    // глиф для заглушек галереи этого места
    zhGlyph: text('zh_glyph'),
    storyHtml: text('story_html'),
    refHtml: text('ref_html'),
    tipText: text('tip_text'),
    position: integer('position').notNull().default(0),
    published: integer('published', { mode: 'boolean' }).notNull().default(false),
    createdAt: integer('created_at').notNull().default(now),
  },
  (t) => [
    uniqueIndex('places_trip_slug_uq').on(t.tripId, t.slug),
    index('places_trip_idx').on(t.tripId, t.position),
  ],
);

// storageKey — UUID; исходное имя файла хранится только как метаданные.
// Именно это снимает проблему регистра расширений и конфликтов имён.
export const media = sqliteTable(
  'media',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    placeId: integer('place_id')
      .notNull()
      .references(() => places.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: ['ours', 'official'] })
      .notNull()
      .default('ours'),
    isVideo: integer('is_video', { mode: 'boolean' }).notNull().default(false),
    caption: text('caption').notNull().default(''),
    position: integer('position').notNull().default(0),
    storageKey: text('storage_key').notNull(),
    ext: text('ext').notNull(),
    originalName: text('original_name'),
    // sha-256 исходника: по нему импортер понимает, что файл уже загружен
    contentHash: text('content_hash'),
    mime: text('mime').notNull(),
    bytes: integer('bytes').notNull().default(0),
    width: integer('width'),
    height: integer('height'),
    durationMs: integer('duration_ms'),
    // производные файлы лежат рядом с оригиналом под тем же ключом;
    // храним только расширение, null = производная ещё не создана
    posterExt: text('poster_ext'),
    thumbExt: text('thumb_ext'),
    status: text('status', { enum: ['ready', 'pending', 'processing', 'failed'] })
      .notNull()
      .default('ready'),
    error: text('error'),
    createdAt: integer('created_at').notNull().default(now),
  },
  (t) => [
    uniqueIndex('media_storage_key_uq').on(t.storageKey),
    index('media_place_idx').on(t.placeId, t.position),
  ],
);

// карточки «в планах» для будущих поездок (раздел Саньи)
export const planCards = sqliteTable(
  'plan_cards',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    tripId: integer('trip_id')
      .notNull()
      .references(() => trips.id, { onDelete: 'cascade' }),
    label: text('label'),
    title: text('title').notNull(),
    bodyHtml: text('body_html'),
    position: integer('position').notNull().default(0),
  },
  (t) => [index('plan_cards_trip_idx').on(t.tripId, t.position)],
);

export const tips = sqliteTable(
  'tips',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    categoryLabel: text('category_label'),
    title: text('title').notNull(),
    bodyHtml: text('body_html'),
    // маркированный список карточки, JSON-массив строк
    itemsJson: text('items_json'),
    // подпись бейджа «будет дополнено»; null — бейджа нет
    soonBadge: text('soon_badge'),
    position: integer('position').notNull().default(0),
    published: integer('published', { mode: 'boolean' }).notNull().default(false),
  },
  (t) => [index('tips_position_idx').on(t.position)],
);

/* ---------- карта ---------- */

// Точки карты живут отдельно от мест: один маркер может покрывать несколько
// статей («Нанкин-роуд и Вайтань»), а транзитные точки статей не имеют вовсе.
export const mapPoints = sqliteTable(
  'map_points',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    tripId: integer('trip_id').references(() => trips.id, { onDelete: 'set null' }),
    placeId: integer('place_id').references(() => places.id, { onDelete: 'set null' }),
    name: text('name').notNull(),
    note: text('note'),
    lat: real('lat').notNull(),
    lng: real('lng').notNull(),
    kind: text('kind', { enum: ['place', 'transit'] })
      .notNull()
      .default('place'),
    planned: integer('planned', { mode: 'boolean' }).notNull().default(false),
    position: integer('position').notNull().default(0),
  },
  (t) => [index('map_points_trip_idx').on(t.tripId, t.position)],
);

// пунктирные линии маршрутов: JSON-массив пар [lat, lng]
export const mapSegments = sqliteTable('map_segments', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  tripId: integer('trip_id').references(() => trips.id, { onDelete: 'set null' }),
  colorHex: text('color_hex'),
  pointsJson: text('points_json').notNull(),
  position: integer('position').notNull().default(0),
});

// три строки маршрутов на главной; segmentsJson — массив шагов пути
// вида { text, sep?, accentHex? }
export const routes = sqliteTable('routes', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  label: text('label').notNull(),
  segmentsJson: text('segments_json').notNull(),
  // цвет бейджа «Поездка I»
  accentHex: text('accent_hex'),
  position: integer('position').notNull().default(0),
});

/* ---------- фоновая очередь (используется с этапа 2) ---------- */

export const jobs = sqliteTable(
  'jobs',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    type: text('type').notNull(),
    payloadJson: text('payload_json').notNull(),
    status: text('status', { enum: ['queued', 'running', 'done', 'failed'] })
      .notNull()
      .default('queued'),
    attempts: integer('attempts').notNull().default(0),
    error: text('error'),
    createdAt: integer('created_at').notNull().default(now),
    finishedAt: integer('finished_at'),
  },
  (t) => [index('jobs_status_idx').on(t.status, t.createdAt)],
);
