/**
 * Authorized vendor-credential delivery.
 *
 * Certificates, W-9s, bonds and registration documents are never attached to a
 * general marketing packet. This separate owner-only mechanism records the
 * authorized recipient, purpose, exact document snapshot and delivery result.
 */
import type { D1Database } from '../admin/d1.ts';
import { AdminAuthError, audit, type AdminActor } from '../admin/operations.ts';
import { EMAIL_ROUTING } from '../../config/email-routing.ts';
import {
  getCommercialAsset,
  isPrivateAssetKind,
  packetAssetSnapshot,
  readCommercialAssetBytes,
  type CommercialAssetRecord,
  type CommercialAssetSnapshot,
} from './assets.ts';

const RESEND_ENDPOINT = 'https://api.resend.com/emails';
const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;

export interface VendorDeliveryEnv {
  RESEND_API_KEY?: string;
  RESEND_FROM_EMAIL?: string;
  DOCUMENTS_BUCKET?: {
    get?: (key: string) => Promise<{ arrayBuffer?: () => Promise<ArrayBuffer> } | null>;
  };
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunk = 0x8000;
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk));
  }
  return btoa(binary);
}

export async function listVendorDocumentDeliveries(
  db: D1Database,
  customerId?: string,
): Promise<Array<Record<string, unknown>>> {
  const where = customerId ? 'WHERE customer_id = ?' : '';
  const result = await db
    .prepare(
      `SELECT id, customer_id, recipient_name, recipient_email, recipient_organization, purpose,
              asset_ids_json, asset_snapshot_json, status, provider_status, provider_id,
              error_code, sent_at, created_at
       FROM commercial_vendor_document_deliveries ${where}
       ORDER BY created_at DESC LIMIT 100`,
    )
    .bind(...(customerId ? [customerId] : []))
    .all<Record<string, unknown>>();
  return result.results ?? [];
}

export async function sendVendorDocumentDelivery(
  db: D1Database,
  env: VendorDeliveryEnv,
  actor: AdminActor,
  input: {
    customerId?: string;
    recipientName: string;
    recipientEmail: string;
    recipientOrganization?: string;
    purpose: string;
    assetIds: string[];
    introduction?: string;
  },
): Promise<{
  deliveryId: string;
  status: 'sent' | 'failed' | 'not_configured';
  providerStatus?: number;
}> {
  if (actor.role !== 'owner') throw new AdminAuthError(403, 'owner_required');
  const recipientEmail = String(input.recipientEmail ?? '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(recipientEmail)) {
    throw new AdminAuthError(400, 'recipient_email_invalid');
  }
  const recipientName = String(input.recipientName ?? '').trim().slice(0, 200);
  const purpose = String(input.purpose ?? '').trim().slice(0, 1000);
  if (!recipientName || !purpose) {
    throw new AdminAuthError(400, 'vendor_delivery_fields_required');
  }
  const ids = [...new Set((input.assetIds ?? []).map((id) => String(id).trim()).filter(Boolean))].slice(0, 10);
  if (ids.length === 0) throw new AdminAuthError(400, 'vendor_documents_required');
  const assets: CommercialAssetRecord[] = [];
  for (const id of ids) {
    const asset = await getCommercialAsset(db, id);
    if (!asset || asset.status !== 'active') throw new AdminAuthError(404, 'asset_not_found');
    if (!isPrivateAssetKind(String(asset.kind))) {
      throw new AdminAuthError(400, 'vendor_document_must_be_private');
    }
    assets.push(asset);
  }
  const totalBytes = assets.reduce((sum, asset) => sum + (Number(asset.size_bytes) || 0), 0);
  if (totalBytes > MAX_ATTACHMENT_BYTES) {
    throw new AdminAuthError(413, 'vendor_documents_too_large_for_email');
  }
  const snapshot: CommercialAssetSnapshot[] = packetAssetSnapshot(assets);
  const snapshotJson = JSON.stringify(snapshot);
  const deliveryId = `vd_${crypto.randomUUID()}`;
  const subject = `Sparkling Standard vendor qualification documents`;
  const introduction =
    String(input.introduction ?? '').trim() ||
    'The requested vendor qualification documents are attached for your authorized review.';
  const listHtml = assets
    .map(
      (asset) =>
        `<li><strong>${escapeHtml(String(asset.title))}</strong> (${escapeHtml(String(asset.version_label ?? ''))})</li>`,
    )
    .join('');
  const html = `<!doctype html><html><body style="margin:0;background:#fdfbf8;font-family:Arial,Helvetica,sans-serif;color:#3d3036">
  <div style="max-width:640px;margin:0 auto;padding:28px 24px">
    <p style="font-size:12px;letter-spacing:.16em;text-transform:uppercase;color:#93475b;font-weight:700;margin:0 0 8px">Sparkling Standard Cleaning Co.</p>
    <h1 style="font-family:Georgia,serif;font-size:26px;line-height:1.2;color:#302429;margin:0 0 10px">Vendor qualification documents</h1>
    <p style="line-height:1.6;color:#4a3b40">${escapeHtml(recipientName)},</p>
    <p style="line-height:1.6;color:#4a3b40">${escapeHtml(introduction)}</p>
    <div style="background:#fff;border:1px solid #e4d5c7;border-radius:10px;padding:16px 18px;margin:18px 0">
      <p style="margin:0 0 8px;font-weight:700;color:#302429">Authorized documents</p>
      <ul style="margin:0;padding-left:20px;line-height:1.6;color:#4a3b40">${listHtml}</ul>
      <p style="margin:10px 0 0;color:#6f5f57;font-size:12px">Purpose recorded: ${escapeHtml(purpose)}</p>
    </div>
    <p style="line-height:1.6;color:#4a3b40">These documents are provided only to the named authorized recipient for the recorded purpose. Do not redistribute.</p>
    <p style="line-height:1.6;color:#6f5f57;font-size:13px">Sparkling Standard Cleaning Co. · Sparkling Standard LLC<br>(850) 426-8479 · ${EMAIL_ROUTING.customerService} · sparkling-standard.com</p>
  </div>
</body></html>`;
  const text = [
    `${recipientName},`,
    introduction,
    '',
    'Authorized documents:',
    ...assets.map((asset) => `- ${asset.title} (${asset.version_label ?? ''})`),
    '',
    `Purpose recorded: ${purpose}`,
    'These documents are provided only to the named authorized recipient. Do not redistribute.',
    '',
    'Sparkling Standard Cleaning Co. · Sparkling Standard LLC',
    '(850) 426-8479 · customer-service@sparkling-standard.com · sparkling-standard.com',
  ].join('\n');
  const apiKey = env.RESEND_API_KEY?.trim();
  if (!apiKey) {
    await db
      .prepare(
        `INSERT INTO commercial_vendor_document_deliveries
         (id, customer_id, recipient_name, recipient_email, recipient_organization, purpose,
          asset_ids_json, asset_snapshot_json, status, error_code, created_by_admin_user_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'not_configured', 'email_not_configured', ?)`,
      )
      .bind(
        deliveryId,
        input.customerId || null,
        recipientName,
        recipientEmail,
        String(input.recipientOrganization ?? '').slice(0, 200),
        purpose,
        JSON.stringify(ids),
        snapshotJson,
        actor.id,
      )
      .run();
    await audit(db, {
      actorUserId: actor.id,
      action: 'commercial.vendor_documents_not_configured',
      entityType: 'commercial_vendor_document_delivery',
      entityId: deliveryId,
      detail: `${recipientEmail}:${ids.length}`,
    });
    return { deliveryId, status: 'not_configured' };
  }
  const attachments: Array<{ filename: string; content: string }> = [];
  for (const asset of assets) {
    const bytes = await readCommercialAssetBytes(env, asset);
    if (!bytes) throw new AdminAuthError(503, 'asset_unavailable');
    attachments.push({ filename: String(asset.filename), content: bytesToBase64(bytes) });
  }
  const from = env.RESEND_FROM_EMAIL?.trim() || EMAIL_ROUTING.notificationsSender;
  try {
    const response = await fetch(RESEND_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        'Idempotency-Key': `commercial-vendor-docs-${deliveryId}`,
      },
      body: JSON.stringify({
        from,
        to: [recipientEmail],
        subject,
        html,
        text,
        reply_to: EMAIL_ROUTING.customerService,
        attachments,
      }),
    });
    let providerId = '';
    if (response.ok) {
      const payload = (await response.json().catch(() => ({}))) as { id?: string };
      providerId = String(payload.id ?? '');
    }
    await db
      .prepare(
        `INSERT INTO commercial_vendor_document_deliveries
         (id, customer_id, recipient_name, recipient_email, recipient_organization, purpose,
          asset_ids_json, asset_snapshot_json, status, provider_status, provider_id, error_code,
          created_by_admin_user_id, sent_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        deliveryId,
        input.customerId || null,
        recipientName,
        recipientEmail,
        String(input.recipientOrganization ?? '').slice(0, 200),
        purpose,
        JSON.stringify(ids),
        snapshotJson,
        response.ok ? 'sent' : 'failed',
        response.status,
        providerId,
        response.ok ? '' : 'provider_rejected',
        actor.id,
        response.ok ? new Date().toISOString() : null,
      )
      .run();
    await audit(db, {
      actorUserId: actor.id,
      action: response.ok ? 'commercial.vendor_documents_sent' : 'commercial.vendor_documents_failed',
      entityType: 'commercial_vendor_document_delivery',
      entityId: deliveryId,
      detail: `${recipientEmail}:${ids.length}`,
    });
    return { deliveryId, status: response.ok ? 'sent' : 'failed', providerStatus: response.status };
  } catch {
    await db
      .prepare(
        `INSERT INTO commercial_vendor_document_deliveries
         (id, customer_id, recipient_name, recipient_email, recipient_organization, purpose,
          asset_ids_json, asset_snapshot_json, status, error_code, created_by_admin_user_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'failed', 'network_failure', ?)`,
      )
      .bind(
        deliveryId,
        input.customerId || null,
        recipientName,
        recipientEmail,
        String(input.recipientOrganization ?? '').slice(0, 200),
        purpose,
        JSON.stringify(ids),
        snapshotJson,
        actor.id,
      )
      .run();
    return { deliveryId, status: 'failed' };
  }
}
