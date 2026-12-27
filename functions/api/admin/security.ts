import { adminDb, type AdminDbEnv } from '../../../src/lib/admin/d1.ts';
import { AdminAuthError, requireActor } from '../../../src/lib/admin/operations.ts';
import { listAdminSecurityEvents, listAdminSessions } from '../../../src/lib/admin/security.ts';

interface Env extends AdminDbEnv {}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

export async function onRequestGet(context: { request: Request; env: Env }): Promise<Response> {
  const db = adminDb(context.env);
  if (!db) return json({ ok: false, error: 'database_not_configured' }, 503);
  try {
    const actor = await requireActor(db, context.request);
    const url = new URL(context.request.url);
    const limit = Math.max(1, Math.min(200, Number(url.searchParams.get('limit') ?? 60) || 60));
    const [sessions, events] = await Promise.all([
      listAdminSessions(db, actor),
      listAdminSecurityEvents(db, actor, limit),
    ]);
    return json({
      ok: true,
      scope: actor.role === 'owner' ? 'all_administrators' : 'own_account',
      sessions,
      events,
      currentSessionId: actor.sessionId ?? null,
    });
  } catch (error) {
    return json(
      { ok: false, error: error instanceof AdminAuthError ? error.code : 'security_overview_failed' },
      error instanceof AdminAuthError ? error.status : 500,
    );
  }
}
