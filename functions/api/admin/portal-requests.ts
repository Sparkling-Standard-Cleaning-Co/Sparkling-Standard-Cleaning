import { adminDb, type AdminDbEnv } from '../../../src/lib/admin/d1.ts';
import { AdminAuthError, requireActor, requireCsrf } from '../../../src/lib/admin/operations.ts';
import {
  listCustomerPortalRequests,
  updateCustomerPortalRequest,
} from '../../../src/lib/portal/service.ts';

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
    const actor = await requireActor(db, context.request, 'customer.read');
    const url = new URL(context.request.url);
    const requests = await listCustomerPortalRequests(db, {
      ...(url.searchParams.get('customerId') ? { customerId: url.searchParams.get('customerId')! } : {}),
      ...(url.searchParams.get('status') ? { status: url.searchParams.get('status')! } : {}),
      ...(actor.role === 'owner' ? {} : { branchId: actor.branchId ?? '' }),
      limit: Number(url.searchParams.get('limit') ?? 50) || 50,
    });
    return json({ ok: true, requests });
  } catch (error) {
    return json(
      { ok: false, error: error instanceof AdminAuthError ? error.code : 'portal_requests_failed' },
      error instanceof AdminAuthError ? error.status : 500,
    );
  }
}

export async function onRequestPost(context: { request: Request; env: Env }): Promise<Response> {
  const db = adminDb(context.env);
  if (!db) return json({ ok: false, error: 'database_not_configured' }, 503);
  try {
    const actor = await requireActor(db, context.request, 'customer.write');
    requireCsrf(context.request, actor);
    const body = (await context.request.json().catch(() => ({}))) as Record<string, unknown>;
    if (String(body.action ?? '') !== 'update') return json({ ok: false, error: 'invalid_action' }, 400);
    const result = await updateCustomerPortalRequest(db, actor, {
      id: body.id,
      status: body.status,
      resolutionNote: body.resolutionNote,
      customerVisibleResolution: body.customerVisibleResolution,
    });
    return json({ ok: true, ...result });
  } catch (error) {
    return json(
      { ok: false, error: error instanceof AdminAuthError ? error.code : 'portal_request_update_failed' },
      error instanceof AdminAuthError ? error.status : 500,
    );
  }
}
