import { mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { config } from '../config.js';

/* Раскладка медиа на диске:
     <MEDIA_DIR>/orig/<aa>/<uuid>.<ext>          оригинал
     <MEDIA_DIR>/derived/<aa>/<uuid>.thumb.<ext> уменьшенная копия
     <MEDIA_DIR>/derived/<aa>/<uuid>.poster.<ext> кадр-постер видео
   Имена — UUID, поэтому регистр и совпадения исходных имён роли не играют.
   Двухсимвольный префикс <aa> нужен, чтобы в одном каталоге не копились
   десятки тысяч файлов. */

const KEY_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const EXT_RE = /^[a-z0-9]{1,8}$/;

export function newStorageKey(): string {
  return randomUUID();
}

/** Ключ пришёл из запроса — принимаем только строгий UUID. */
export function isValidKey(key: string): boolean {
  return KEY_RE.test(key);
}

export function isValidExt(ext: string): boolean {
  return EXT_RE.test(ext);
}

function shard(key: string): string {
  return key.slice(0, 2);
}

export function originalPath(key: string, ext: string): string {
  return join(config.mediaDir, 'orig', shard(key), `${key}.${ext}`);
}

export function derivedPath(key: string, variant: 'thumb' | 'poster', ext: string): string {
  return join(config.mediaDir, 'derived', shard(key), `${key}.${variant}.${ext}`);
}

/** Создаёт каталоги под оба варианта и возвращает путь к оригиналу. */
export function prepareOriginalPath(key: string, ext: string): string {
  mkdirSync(join(config.mediaDir, 'orig', shard(key)), { recursive: true });
  mkdirSync(join(config.mediaDir, 'derived', shard(key)), { recursive: true });
  return originalPath(key, ext);
}

const MIME_BY_EXT: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  avif: 'image/avif',
  gif: 'image/gif',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  m4v: 'video/x-m4v',
};

export const ALLOWED_EXTS = Object.keys(MIME_BY_EXT);
export const VIDEO_EXTS = ['mp4', 'mov', 'webm', 'm4v'];

export function mimeForExt(ext: string): string | null {
  return MIME_BY_EXT[ext] ?? null;
}

export function isVideoExt(ext: string): boolean {
  return VIDEO_EXTS.includes(ext);
}

/** Нормализует расширение: убирает точку и приводит к нижнему регистру. */
export function normalizeExt(nameOrExt: string): string {
  const raw = nameOrExt.includes('.') ? nameOrExt.slice(nameOrExt.lastIndexOf('.') + 1) : nameOrExt;
  return raw.toLowerCase();
}
