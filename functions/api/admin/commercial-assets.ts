import { adminDb, type AdminDbEnv } from '../../../src/lib/admin/d1.ts';
import { AdminAuthError, requireActor, requireCsrf } from '../../../src/lib/admin/operations.ts';
import {
  archiveCommercialAsset,
  getCommercialAsset,
  listCommercialAssets,
  readCommercialAssetBytes,
  uploadCommercialAsset,
  type CommercialAssetEnv,
} from '../../../src/lib/commercial/assets.ts';

interface Env extends AdminDbEnv, CommercialAssetEnv {}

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
    const actor = await requireActor(db, context.request, 'settings.write');
    if (actor.role !== 'owner') return json({ ok: false, error: 'owner_required' }, 403);
    const url = new URL(context.request.url);
    const view = url.searchParams.get('view') ?? 'list';
    if (view === 'download') {
      const asset = await getCommercialAsset(db, url.searchParams.get('id') ?? '');
      if (!asset) return json({ ok: false, error: 'asset_not_found' }, 404);
      const bytes = await readCommercialAssetBytes(context.env, asset);
      if (!bytes) return json({ ok: false, error: 'asset_unavailable' }, 503);
      return new Response(bytes as unknown as BodyInit, {
        headers: {
          'Content-Type': 'application/pdf',
          'Content-Disposition': `attachment; filename="${String(asset.filename).replace(/[^A-Za-z0-9._-]+/g, '-')}"`,
          'Cache-Control': 'private, no-store',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }
    const visibility = url.searchParams.get('visibility');
    const assets = await listCommercialAssets(db, {
      ...(visibility ? { visibility } : {}),
      includeArchived: url.searchParams.get('includeArchived') === '1',
    });
    return json({ ok: true, assets });
  } catch (error) {
    return json(
      { ok: false, error: error instanceof AdminAuthError ? error.code : 'assets_failed' },
      error instanceof AdminAuthError ? error.status : 500,
    );
  }
}

export async function onRequestPost(context: { request: Request; env: Env }): Promise<Response> {
  const db = adminDb(context.env);
  if (!db) return json({ ok: false, error: 'database_not_configured' }, 503);
  try {
    const actor = await requireActor(db, context.request, 'settings.write');
    requireCsrf(context.request, actor);
    if (actor.role !== 'owner') return json({ ok: false, error: 'owner_required' }, 403);
    const contentType = context.request.headers.get('content-type') ?? '';
    if (contentType.includes('multipart/form-data')) {
      const form = await context.request.formData();
      const file = form.get('file');
      if (!(file instanceof File)) return json({ ok: false, error: 'asset_file_required' }, 400);
      const bytes = await file.arrayBuffer();
      const result = await uploadCommercialAsset(db, context.env, actor, {
        bytes,
        filename: file.name || 'document.pdf',
        kind: String(form.get('kind') ?? 'other'),
        title: String(form.get('title') ?? file.name ?? 'Commercial document'),
        visibility: form.get('visibility') === 'private' ? 'private' : 'marketing',
        effectiveDate: String(form.get('effectiveDate') ?? ''),
        expirationDate: String(form.get('expirationDate') ?? ''),
        notes: String(form.get('notes') ?? ''),
      });
      return json({ ok: true, ...result });
    }
    const body = (await context.request.json().catch(() => ({}))) as Record<string, unknown>;
    if (String(body.action ?? '') === 'archive') {
      await archiveCommercialAsset(db, actor, String(body.id ?? ''));
      return json({ ok: true });
    }
    return json({ ok: false, error: 'invalid_action' }, 400);
  } catch (error) {
    return json(
      { ok: false, error: error instanceof AdminAuthError ? error.code : 'asset_update_failed' },
      error instanceof AdminAuthError ? error.status : 500,
    );
  }
}
