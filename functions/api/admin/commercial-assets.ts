import { adminDb, type AdminDbEnv } from '../../../src/lib/admin/d1.ts';
import { AdminAuthError, requireActor, requireCsrf } from '../../../src/lib/admin/operations.ts';
import {
  archiveCommercialAsset,
  assignCommercialAssetFamily,
  getCommercialAsset,
  listCommercialAssetFamilies,
  listCommercialAssets,
  readCommercialAssetBytes,
  replaceCommercialAsset,
  restoreCommercialAsset,
  uploadCommercialAsset,
  type CommercialAssetEnv,
} from '../../../src/lib/commercial/assets.ts';
import {
  listVendorDocumentDeliveries,
  sendVendorDocumentDelivery,
} from '../../../src/lib/commercial/vendor-delivery.ts';

interface Env extends AdminDbEnv, CommercialAssetEnv {}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

export async function onRequestGet(context: { request: Request; env: Env }): Promise<Response> {
  const db = adminDb(context.env);
  if (!db) return json({ ok: false, error: 'database_not_configured' }, 503);
  try {
    const actor = await requireActor(db, context.request, 'settings.write');
    if (actor.role !== 'owner') return json({ ok: false, error: 'owner_required' }, 403);
    const url = new URL(context.request.url);
    const view = url.searchParams.get('view') ?? 'list';
    if (view === 'preview' || view === 'download') {
      const asset = await getCommercialAsset(db, url.searchParams.get('id') ?? '');
      if (!asset) return json({ ok: false, error: 'asset_not_found' }, 404);
      const bytes = await readCommercialAssetBytes(context.env, asset);
      if (!bytes) return json({ ok: false, error: 'asset_unavailable' }, 503);
      const disposition = view === 'preview' ? 'inline' : 'attachment';
      const filename = String(asset.filename).replace(/[^A-Za-z0-9._-]+/g, '-');
      return new Response(bytes as unknown as BodyInit, {
        headers: {
          'Content-Type': 'application/pdf',
          'Content-Disposition': `${disposition}; filename="${filename}"`,
          'Cache-Control': 'private, no-store',
          'X-Content-Type-Options': 'nosniff',
          ...(view === 'preview' ? { 'Content-Security-Policy': 'sandbox' } : {}),
        },
      });
    }
    if (view === 'families') {
      const families = await listCommercialAssetFamilies(db, {
        includeArchived: url.searchParams.get('includeArchived') !== '0',
      });
      return json({ ok: true, families });
    }
    if (view === 'vendor_deliveries') {
      const deliveries = await listVendorDocumentDeliveries(
        db,
        url.searchParams.get('customerId') ?? undefined,
      );
      return json({ ok: true, deliveries });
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
      const replacesId = text(form.get('replacesId'), 100);
      if (replacesId) {
        const result = await replaceCommercialAsset(db, context.env, actor, {
          replacesId,
          bytes,
          filename: file.name || 'document.pdf',
          title: text(form.get('title'), 200),
          versionLabel: text(form.get('versionLabel'), 60),
          effectiveDate: text(form.get('effectiveDate'), 10),
          expirationDate: text(form.get('expirationDate'), 10),
          notes: text(form.get('notes'), 1000),
        });
        return json({ ok: true, ...result });
      }
      const result = await uploadCommercialAsset(db, context.env, actor, {
        bytes,
        filename: file.name || 'document.pdf',
        kind: String(form.get('kind') ?? 'other'),
        title: String(form.get('title') ?? file.name ?? 'Commercial document'),
        visibility: form.get('visibility') === 'private' ? 'private' : 'marketing',
        effectiveDate: String(form.get('effectiveDate') ?? ''),
        expirationDate: String(form.get('expirationDate') ?? ''),
        notes: String(form.get('notes') ?? ''),
        familyKey: text(form.get('familyKey'), 120),
        versionLabel: text(form.get('versionLabel'), 60),
        packetRole: text(form.get('packetRole'), 80),
      });
      return json({ ok: true, ...result });
    }
    const body = (await context.request.json().catch(() => ({}))) as Record<string, unknown>;
    const action = String(body.action ?? '');
    if (action === 'archive') {
      await archiveCommercialAsset(
        db,
        actor,
        String(body.id ?? ''),
        String(body.reason ?? ''),
      );
      return json({ ok: true });
    }
    if (action === 'assign_family') {
      await assignCommercialAssetFamily(db, actor, String(body.id ?? ''), {
        familyKey: text(body.familyKey, 120),
        versionLabel: text(body.versionLabel, 60),
      });
      return json({ ok: true });
    }
    if (action === 'restore') {
      await restoreCommercialAsset(db, actor, String(body.id ?? ''), {
        replaceCurrent: body.replaceCurrent === true,
      });
      return json({ ok: true });
    }
    if (action === 'send_vendor_documents') {
      const result = await sendVendorDocumentDelivery(db, context.env, actor, {
        ...(text(body.customerId, 100) ? { customerId: text(body.customerId, 100) } : {}),
        recipientName: text(body.recipientName, 200),
        recipientEmail: text(body.recipientEmail, 200),
        recipientOrganization: text(body.recipientOrganization, 200),
        purpose: text(body.purpose, 1000),
        assetIds: Array.isArray(body.assetIds)
          ? body.assetIds.map((id) => text(id, 100))
          : [],
        introduction: text(body.introduction, 2000),
      });
      return json(
        { ok: result.status === 'sent', ...result },
        result.status === 'sent'
          ? 200
          : result.status === 'not_configured'
            ? 503
            : 502,
      );
    }
    return json({ ok: false, error: 'invalid_action' }, 400);
  } catch (error) {
    return json(
      { ok: false, error: error instanceof AdminAuthError ? error.code : 'asset_update_failed' },
      error instanceof AdminAuthError ? error.status : 500,
    );
  }
}
