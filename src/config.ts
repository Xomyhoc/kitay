import { resolve } from 'node:path';

function env(name: string, fallback?: string): string {
  const v = process.env[name];
  if (v === undefined || v === '') {
    if (fallback === undefined) throw new Error(`Не задана переменная окружения ${name} / missing env var ${name}`);
    return fallback;
  }
  return v;
}

function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) throw new Error(`${name} должно быть числом / must be a number`);
  return n;
}

function envBool(name: string, fallback: boolean): boolean {
  const raw = process.env[name]?.toLowerCase();
  if (!raw) return fallback;
  return raw === '1' || raw === 'true' || raw === 'yes';
}

// APP_SECRET обязателен в проде: им шифруются токены адаптеров публикации.
// В разработке допускаем фиксированную заглушку, чтобы не мешать первому запуску.
const isProd = process.env.NODE_ENV === 'production';
const appSecret = isProd ? env('APP_SECRET') : env('APP_SECRET', 'dev-secret-not-for-production-use-only');
if (appSecret.length < 16) throw new Error('APP_SECRET слишком короткий / too short (min 16 chars)');

export const config = {
  isProd,
  port: envInt('PORT', 3000),
  host: env('HOST', '0.0.0.0'),
  appSecret,
  dataDir: resolve(env('DATA_DIR', './data')),
  mediaDir: resolve(env('MEDIA_DIR', './media')),
  defaultLocale: env('DEFAULT_LOCALE', 'ru') as 'ru' | 'en',
  trustProxy: envBool('TRUST_PROXY', false),
  maxUploadBytes: envInt('MAX_UPLOAD_BYTES', 512 * 1024 * 1024),
} as const;

export const dbFile = resolve(config.dataDir, 'journal.db');
