import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import Fastify from 'fastify';
import { config } from './config.js';
import { db } from './db/index.js';
import { purgeExpiredSessions } from './lib/auth.js';
import { mediaRoutes } from './routes/media.js';
import { readerRoutes } from './routes/reader.js';

const here = dirname(fileURLToPath(import.meta.url));

export async function buildServer() {
  const app = Fastify({
    logger: { level: config.isProd ? 'info' : 'debug' },
    trustProxy: config.trustProxy,
    bodyLimit: 1024 * 1024,
  });

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        // тайлы карты приходят с внешнего провайдера, он настраивается в админке
        imgSrc: ["'self'", 'data:', 'https:'],
        mediaSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        connectSrc: ["'self'", 'https:'],
        frameAncestors: ["'none'"],
        objectSrc: ["'none'"],
      },
    },
    // публикация идёт через туннели, HSTS оставляем на усмотрение адаптера
    hsts: false,
    crossOriginEmbedderPolicy: false,
  });

  await app.register(cookie, { secret: config.appSecret });

  await app.register(rateLimit, {
    global: false,
    max: 300,
    timeWindow: '1 minute',
  });

  await app.register(fastifyStatic, {
    root: resolve(here, 'public'),
    prefix: '/static/',
    maxAge: config.isProd ? '7d' : 0,
    index: false,
    list: false,
  });

  await app.register(mediaRoutes);
  await app.register(readerRoutes);

  app.get('/healthz', async () => ({ ok: true }));

  return app;
}

async function main() {
  // Схема приводится к актуальной на старте: пользователю self-hosted сервиса
  // не нужно помнить про отдельную команду миграции.
  migrate(db, { migrationsFolder: resolve(here, '../drizzle') });
  purgeExpiredSessions();
  setInterval(purgeExpiredSessions, 24 * 60 * 60 * 1000).unref();

  const app = await buildServer();
  await app.listen({ port: config.port, host: config.host });
}

// запускаем сервер только при прямом вызове, чтобы тесты могли импортировать buildServer
if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
