// Owner-only demonstration sessions. These grant no customer, financial,
// booking or signing authority. Every protected public API must check the
// session server-side before returning a simulated response.
import type { D1Database } from '../admin/d1.ts';

export const DEMO_COOKIE = 'ss_demo';
export const DEMO_HINT_COOKIE = 'ss_demo_hint';
export const DEMO_TTL_MINUTES = 60;

function jsonCookie(name: string, value: string, maxAge: number, httpOnly: boolean): string {
  return `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=${maxAge}; SameSite=Lax; Secure${httpOnly ? '; HttpOnly' : ''}`;
}

export function demoCookieHeader(token: string, seconds: number): string {
  return jsonCookie(DEMO_COOKIE, token, seconds, true);
}

export function demoHintCookieHeader(seconds: number): string {
  return jsonCookie(DEMO_HINT_COOKIE, '1', seconds, false);
}

export function clearDemoCookies(): string[] {
  return [jsonCookie(DEMO_COOKIE, '', 0, true), jsonCookie(DEMO_HINT_COOKIE, '', 0, false)];
}

function cookieValue(request: Request, name: string): string {
  const header = request.headers.get('Cookie') ?? '';
  for (const part of header.split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return decodeURIComponent(rest.join('='));
  }
  return '';
}

async function tokenHash(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function createDemoSession(
  db: D1Database,
  adminUserId: string,
): Promise<{ token: string; expiresAt: string }> {
  const token = randomToken();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + DEMO_TTL_MINUTES * 60_000).toISOString();
  await db
    .prepare(
      `INSERT INTO demo_sessions (id, token_hash, admin_user_id, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .bind(`demo_${crypto.randomUUID()}`, await tokenHash(token), adminUserId, now.toISOString(), expiresAt)
    .run();
  return { token, expiresAt };
}

export async function exchangeDemoToken(
  db: D1Database,
  token: string,
): Promise<{ token: string; expiresAt: string } | null> {
  if (!token) return null;
  const now = new Date();
  const nowIso = now.toISOString();
  const row = await db
    .prepare(
      `SELECT id, expires_at FROM demo_sessions
       WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > ? LIMIT 1`,
    )
    .bind(await tokenHash(token), nowIso)
    .first<{ id: string; expires_at: string }>();
  if (!row) return null;
  const next = randomToken();
  await db
    .prepare('UPDATE demo_sessions SET token_hash = ?, last_seen_at = ? WHERE id = ?')
    .bind(await tokenHash(next), nowIso, row.id)
    .run();
  return { token: next, expiresAt: row.expires_at };
}

export async function readDemoSession(
  db: D1Database | null | undefined,
  request: Request,
): Promise<{ id: string; adminUserId: string; expiresAt: string } | null> {
  if (!db) return null;
  const token = cookieValue(request, DEMO_COOKIE);
  if (!token) return null;
  const nowIso = new Date().toISOString();
  const row = await db
    .prepare(
      `SELECT id, admin_user_id, expires_at FROM demo_sessions
       WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > ? LIMIT 1`,
    )
    .bind(await tokenHash(token), nowIso)
    .first<{ id: string; admin_user_id: string; expires_at: string }>();
  if (!row) return null;
  await db
    .prepare('UPDATE demo_sessions SET last_seen_at = ? WHERE id = ?')
    .bind(nowIso, row.id)
    .run()
    .catch(() => undefined);
  return { id: row.id, adminUserId: row.admin_user_id, expiresAt: row.expires_at };
}

export async function revokeDemoSession(
  db: D1Database | null | undefined,
  request: Request,
): Promise<void> {
  if (!db) return;
  const token = cookieValue(request, DEMO_COOKIE);
  if (!token) return;
  await db
    .prepare('UPDATE demo_sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL')
    .bind(new Date().toISOString(), await tokenHash(token))
    .run()
    .catch(() => undefined);
}