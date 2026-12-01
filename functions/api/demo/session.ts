// Exchange the one-time demonstration code for a short-lived HttpOnly cookie.
// The URL code alone never grants privileges; the server session does.
import { adminDb, type AdminDbEnv } from '../../../src/lib/admin/d1.ts';
import { audit } from '../../../src/lib/admin/operations.ts';
import {
  clearDemoSessionCookie,
  demoCookieHeader,
  DEMO_EXIT_HINT_SECONDS,
  demoHintCookieHeader,
  exchangeDemoToken,
  readDemoSession,
  revokeDemoSession,
} from '../../../src/lib/demo/session.ts';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function secondsUntil(iso: string): number {
  const ms = Date.parse(iso) - Date.now();
  return Math.max(1, Math.floor(ms / 1000));
}

export async function onRequestGet(context: { request: Request; env: AdminDbEnv }): Promise<Response> {
  const db = adminDb(context.env);
  const session = await readDemoSession(db, context.request).catch(() => null);
  return json({ ok: true, active: Boolean(session), ...(session ? { expiresAt: session.expiresAt } : {}) });
}

export async function onRequestPost(context: { request: Request; env: AdminDbEnv }): Promise<Response> {
  const db = adminDb(context.env);
  if (!db) return json({ ok: false, error: 'database_not_configured' }, 503);
  let token = '';
  try {
    const body = (await context.request.json().catch(() => ({}))) as Record<string, unknown>;
    token = typeof body.token === 'string' ? body.token.trim() : '';
  } catch {
    token = '';
  }
  const exchanged = await exchangeDemoToken(db, token).catch(() => null);
  if (!exchanged) return json({ ok: false, error: 'demo_session_invalid' }, 404);
  await audit(db, {
    actorUserId: exchanged.adminUserId,
    action: 'demo_session.exchanged',
    entityType: 'demo_session',
    entityId: exchanged.id,
  }).catch(() => undefined);
  const seconds = secondsUntil(exchanged.expiresAt);
  const response = json({ ok: true, expiresAt: exchanged.expiresAt });
  response.headers.append('Set-Cookie', demoCookieHeader(exchanged.token, seconds));
  response.headers.append('Set-Cookie', demoHintCookieHeader(seconds));
  return response;
}

export async function onRequestDelete(context: { request: Request; env: AdminDbEnv }): Promise<Response> {
  const db = adminDb(context.env);
  await revokeDemoSession(db, context.request).catch(() => undefined);
  const response = json({ ok: true, restartRequired: true });
  response.headers.append('Set-Cookie', clearDemoSessionCookie());
  response.headers.append('Set-Cookie', demoHintCookieHeader(DEMO_EXIT_HINT_SECONDS));
  return response;
}