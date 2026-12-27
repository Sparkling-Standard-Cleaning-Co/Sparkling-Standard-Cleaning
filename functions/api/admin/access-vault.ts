import { adminDb, type AdminDbEnv } from '../../../src/lib/admin/d1.ts';
import {
  AdminAuthError,
  requireActor,
  requireCsrf,
  requireStepUp,
} from '../../../src/lib/admin/operations.ts';
import {
  consumeRevealToken,
  createAccessEntry,
  expireDueAccessEntries,
  listAccessVault,
  purgeExpiredAccessSecrets,
  requestAdminReveal,
  revokeAccessEntry,
  scanSensitiveAccessData,
  updateAccessEntry,
  vaultConfigured,
  type AccessVaultEnv,
} from '../../../src/lib/admin/access-vault.ts';

interface Env extends AdminDbEnv, AccessVaultEnv {}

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
    const view = url.searchParams.get('view') ?? '';
    if (view === 'scan') {
      if (actor.role !== 'owner') return json({ ok: false, error: 'owner_required' }, 403);
      const scan = await scanSensitiveAccessData(db);
      return json({ ok: true, scan, configured: vaultConfigured(context.env) });
    }
    if (view === 'status') {
      const expired = await expireDueAccessEntries(db).catch(() => 0);
      return json({ ok: true, configured: vaultConfigured(context.env), expired });
    }
    const propertyId = url.searchParams.get('propertyId') ?? '';
    if (!propertyId) return json({ ok: false, error: 'property_required' }, 400);
    const vault = await listAccessVault(db, actor, propertyId, context.env);
    return json({ ok: true, ...vault });
  } catch (error) {
    return json(
      { ok: false, error: error instanceof AdminAuthError ? error.code : 'access_vault_failed' },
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
    const action = String(body.action ?? '');
    if (action === 'create') {
      const result = await createAccessEntry(db, actor, body, context.env, context.request);
      return json({ ok: true, ...result });
    }
    if (action === 'update') {
      const result = await updateAccessEntry(db, actor, body, context.env, context.request);
      return json({ ok: true, ...result });
    }
    if (action === 'revoke') {
      const result = await revokeAccessEntry(db, actor, String(body.id ?? ''), context.env, context.request);
      return json({ ok: true, ...result });
    }
    if (action === 'request_reveal') {
      if (actor.role !== 'owner') return json({ ok: false, error: 'owner_required' }, 403);
      requireStepUp(actor);
      const result = await requestAdminReveal(
        db,
        actor,
        String(body.id ?? ''),
        context.env,
        context.request,
      );
      return json({ ok: true, ...result });
    }
    if (action === 'reveal') {
      if (actor.role !== 'owner') return json({ ok: false, error: 'owner_required' }, 403);
      requireStepUp(actor);
      const result = await consumeRevealToken(
        db,
        { kind: 'admin', actor },
        String(body.token ?? ''),
        context.env,
        context.request,
      );
      return json({ ok: true, ...result });
    }
    if (action === 'purge_expired') {
      if (actor.role !== 'owner') return json({ ok: false, error: 'owner_required' }, 403);
      requireStepUp(actor);
      const dryRun = body.dryRun !== false;
      const result = await purgeExpiredAccessSecrets(db, { dryRun });
      return json({ ok: true, ...result });
    }
    return json({ ok: false, error: 'invalid_action' }, 400);
  } catch (error) {
    return json(
      { ok: false, error: error instanceof AdminAuthError ? error.code : 'access_vault_action_failed' },
      error instanceof AdminAuthError ? error.status : 500,
    );
  }
}
