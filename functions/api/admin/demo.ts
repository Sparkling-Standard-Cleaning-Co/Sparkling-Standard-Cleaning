// Owner-only issuance of a short-lived demonstration session.
import { adminDb, type AdminDbEnv } from '../../../src/lib/admin/d1.ts';
import { AdminAuthError, audit, requireActor, requireCsrf } from '../../../src/lib/admin/operations.ts';
import { createDemoSession } from '../../../src/lib/demo/session.ts';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

export async function onRequestPost(context: { request: Request; env: AdminDbEnv }): Promise<Response> {
  const db = adminDb(context.env);
  if (!db) return json({ ok: false, error: 'database_not_configured' }, 503);
  try {
    const actor = await requireActor(db, context.request, 'admin.manage');
    requireCsrf(context.request, actor);
    if (actor.role !== 'owner') return json({ ok: false, error: 'owner_required' }, 403);
    const session = await createDemoSession(db, actor.id);
    await audit(db, {
      actorUserId: actor.id,
      action: 'demo_session.created',
      entityType: 'demo_session',
      entityId: session.expiresAt,
      detail: 'Owner demonstration mode',
    });
    return json({
      ok: true,
      url: `/demo/?token=${encodeURIComponent(session.token)}`,
      expiresAt: session.expiresAt,
    });
  } catch (error) {
    return json(
      { ok: false, error: error instanceof AdminAuthError ? error.code : 'demo_session_failed' },
      error instanceof AdminAuthError ? error.status : 500,
    );
  }
}