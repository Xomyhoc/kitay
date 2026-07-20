import { randomBytes } from 'node:crypto';
import argon2 from 'argon2';
import { and, eq, gt, sql } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { config } from '../config.js';
import { db, schema } from '../db/index.js';

export const SESSION_COOKIE = 'journal_session';
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30; // 30 дней

// Порог и длительность блокировки при подборе пароля.
const MAX_FAILED_ATTEMPTS = 8;
const LOCK_SECONDS = 15 * 60;

export type SessionUser = { id: number; username: string; role: 'admin' | 'editor' };

// argon2id с параметрами, посильными для Raspberry Pi, но заметно дороже
// перебора: 64 МБ памяти на попытку.
const ARGON_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 65536,
  timeCost: 3,
  parallelism: 1,
} as const;

export function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, ARGON_OPTIONS);
}

export function verifyPassword(hash: string, password: string): Promise<boolean> {
  return argon2.verify(hash, password).catch(() => false);
}

/** Есть ли хоть один админ — от этого зависит, показывать ли мастер настройки. */
export function hasAdmin(): boolean {
  const row = db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.role, 'admin')).get();
  return row !== undefined;
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

export type LoginResult =
  | { ok: true; user: SessionUser; sessionId: string }
  | { ok: false; reason: 'invalid' | 'locked' };

export async function login(username: string, password: string, userAgent?: string): Promise<LoginResult> {
  const user = db.select().from(schema.users).where(eq(schema.users.username, username)).get();

  // Пароль проверяем даже для несуществующего пользователя, чтобы по времени
  // ответа нельзя было отличить «нет такого логина» от «неверный пароль».
  if (!user) {
    await argon2.hash(password, ARGON_OPTIONS).catch(() => undefined);
    return { ok: false, reason: 'invalid' };
  }

  if (user.lockedUntil && user.lockedUntil > nowSeconds()) return { ok: false, reason: 'locked' };

  const valid = await verifyPassword(user.passwordHash, password);
  if (!valid) {
    const attempts = user.failedAttempts + 1;
    db.update(schema.users)
      .set({
        failedAttempts: attempts,
        lockedUntil: attempts >= MAX_FAILED_ATTEMPTS ? nowSeconds() + LOCK_SECONDS : user.lockedUntil,
      })
      .where(eq(schema.users.id, user.id))
      .run();
    return { ok: false, reason: 'invalid' };
  }

  db.update(schema.users)
    .set({ failedAttempts: 0, lockedUntil: null })
    .where(eq(schema.users.id, user.id))
    .run();

  const sessionId = randomBytes(32).toString('base64url');
  db.insert(schema.sessions)
    .values({
      id: sessionId,
      userId: user.id,
      expiresAt: nowSeconds() + SESSION_TTL_SECONDS,
      userAgent: userAgent ?? null,
    })
    .run();

  return { ok: true, sessionId, user: { id: user.id, username: user.username, role: user.role } };
}

export function resolveSession(sessionId: string | undefined): SessionUser | null {
  if (!sessionId) return null;
  const row = db
    .select({
      id: schema.users.id,
      username: schema.users.username,
      role: schema.users.role,
    })
    .from(schema.sessions)
    .innerJoin(schema.users, eq(schema.users.id, schema.sessions.userId))
    .where(and(eq(schema.sessions.id, sessionId), gt(schema.sessions.expiresAt, nowSeconds())))
    .get();
  return row ?? null;
}

export function destroySession(sessionId: string | undefined): void {
  if (!sessionId) return;
  db.delete(schema.sessions).where(eq(schema.sessions.id, sessionId)).run();
}

/** Удаляет протухшие сессии. Вызывается при старте и раз в сутки. */
export function purgeExpiredSessions(): void {
  db.delete(schema.sessions).where(sql`${schema.sessions.expiresAt} <= ${nowSeconds()}`).run();
}

export function setSessionCookie(reply: FastifyReply, sessionId: string): void {
  reply.setCookie(SESSION_COOKIE, sessionId, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    // Secure ставим только в проде: локальный http-доступ иначе не залогинится.
    secure: config.isProd,
    maxAge: SESSION_TTL_SECONDS,
  });
}

export function clearSessionCookie(reply: FastifyReply): void {
  reply.clearCookie(SESSION_COOKIE, { path: '/' });
}

export function currentUser(request: FastifyRequest): SessionUser | null {
  return resolveSession(request.cookies[SESSION_COOKIE]);
}
