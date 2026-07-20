import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { db, schema } from '../db/index.js';
import { currentUser } from '../lib/auth.js';
import { derivedPath, isValidKey, mimeForExt, originalPath } from '../lib/storage.js';

/* Отдача медиа. Путь на диске НИКОГДА не берётся из запроса: из URL приходит
   только UUID, который резолвится через БД, а имя файла собирается из полей
   записи. Обход каталогов таким образом исключён конструктивно. */

type Variant = 'orig' | 'thumb' | 'poster';

export async function mediaRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Params: { key: string } }>('/media/:key', async (request, reply) =>
    sendMedia(request.params.key, 'orig', request, reply),
  );

  app.get<{ Params: { key: string; variant: string } }>('/media/:key/:variant', async (request, reply) => {
    const variant = request.params.variant;
    if (variant !== 'thumb' && variant !== 'poster') return reply.code(404).send({ error: 'not_found' });
    return sendMedia(request.params.key, variant, request, reply);
  });

  async function sendMedia(
    key: string,
    variant: Variant,
    request: FastifyRequest,
    reply: FastifyReply,
  ) {
    if (!isValidKey(key)) return reply.code(404).send({ error: 'not_found' });

    const row = db
      .select({
        ext: schema.media.ext,
        thumbExt: schema.media.thumbExt,
        posterExt: schema.media.posterExt,
        placePublished: schema.places.published,
        tripPublished: schema.trips.published,
      })
      .from(schema.media)
      .innerJoin(schema.places, eq(schema.places.id, schema.media.placeId))
      .innerJoin(schema.trips, eq(schema.trips.id, schema.places.tripId))
      .where(eq(schema.media.storageKey, key))
      .get();

    if (!row) return reply.code(404).send({ error: 'not_found' });

    // Медиа черновиков не должно утекать по прямой ссылке.
    const isPublic = row.placePublished && row.tripPublished;
    if (!isPublic && currentUser(request) === null) return reply.code(404).send({ error: 'not_found' });

    let ext: string | null;
    let path: string;
    if (variant === 'orig') {
      ext = row.ext;
      path = originalPath(key, ext);
    } else {
      ext = variant === 'thumb' ? row.thumbExt : row.posterExt;
      if (!ext) return reply.code(404).send({ error: 'not_found' });
      path = derivedPath(key, variant, ext);
    }

    const mime = mimeForExt(ext);
    if (!mime) return reply.code(404).send({ error: 'not_found' });

    let info;
    try {
      info = await stat(path);
    } catch {
      return reply.code(404).send({ error: 'not_found' });
    }

    reply.header('Content-Type', mime);
    reply.header('Accept-Ranges', 'bytes');
    // содержимое под ключом неизменяемо: новый файл получает новый UUID
    reply.header('Cache-Control', isPublic ? 'public, max-age=31536000, immutable' : 'private, no-store');

    const range = request.headers.range;
    if (range) {
      // Частичная отдача нужна видео: без неё перемотка в плеере не работает.
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (match) {
        const startRaw = match[1];
        const endRaw = match[2];
        let start = startRaw ? Number.parseInt(startRaw, 10) : 0;
        let end = endRaw ? Number.parseInt(endRaw, 10) : info.size - 1;
        if (!startRaw && endRaw) {
          // суффиксный диапазон «последние N байт»
          start = Math.max(0, info.size - Number.parseInt(endRaw, 10));
          end = info.size - 1;
        }
        if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= info.size) {
          reply.header('Content-Range', `bytes */${info.size}`);
          return reply.code(416).send();
        }
        end = Math.min(end, info.size - 1);
        reply.code(206);
        reply.header('Content-Range', `bytes ${start}-${end}/${info.size}`);
        reply.header('Content-Length', end - start + 1);
        return reply.send(createReadStream(path, { start, end }));
      }
    }

    reply.header('Content-Length', info.size);
    return reply.send(createReadStream(path));
  }
}
