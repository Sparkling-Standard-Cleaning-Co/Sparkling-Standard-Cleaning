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

export interface CommercialDeliveryEnv {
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


export interface CommercialPacketPreview {
  subject: string;
  html: string;
  text: string;
  attachments: Array<{
    id: string;
    title: string;
    filename: string;
    sizeBytes: number;
    private: boolean;
    versionLabel: string;
    sha256: string;
    familyKey: string;
  }>;
  snapshot: CommercialAssetSnapshot[];
  totalBytes: number;
}

export async function previewCommercialPacket(
  db: D1Database,
  input: {
    packetKind: string;
    assetIds: string[];
    recipient: string;
    customerName?: string;
    introduction?: string;
    includePrivate?: boolean;
    subject?: string;
  },
): Promise<CommercialPacketPreview> {
  const ids = [...new Set(input.assetIds.map((id) => id.trim()).filter(Boolean))].slice(0, 20);
  if (ids.length === 0) throw new AdminAuthError(400, 'packet_assets_required');
  const assets: CommercialAssetRecord[] = [];
  for (const id of ids) {
    const asset = await getCommercialAsset(db, id);
    if (!asset || String(asset.status) !== 'active') throw new AdminAuthError(404, 'asset_not_found');
    const privateAsset =
      isPrivateAssetKind(String(asset.kind)) || String(asset.visibility ?? '') === 'private';
    if (privateAsset && input.includePrivate !== true) {
      throw new AdminAuthError(403, 'private_asset_requires_approval');
    }
    assets.push(asset);
  }
  const attachments = assets.map((asset) => ({
    id: String(asset.id),
    title: String(asset.title),
    filename: String(asset.filename),
    sizeBytes: Number(asset.size_bytes) || 0,
    private: isPrivateAssetKind(String(asset.kind)),
    versionLabel: String(asset.version_label ?? ''),
    sha256: String(asset.sha256 ?? ''),
    familyKey: String(asset.family_key ?? ''),
  }));
  const totalBytes = attachments.reduce((sum, item) => sum + item.sizeBytes, 0);
  if (totalBytes > MAX_ATTACHMENT_BYTES) {
    throw new AdminAuthError(413, 'packet_too_large_for_email');
  }
  const customerName = String(input.customerName ?? '').trim();
  const introduction = String(input.introduction ?? '').trim();
  const subject =
    String(input.subject ?? '').trim().slice(0, 200) ||
    (input.packetKind === 'vendor_qualification'
      ? 'Sparkling Standard commercial vendor qualification package'
      : input.packetKind === 'capability_statement'
        ? 'Sparkling Standard commercial cleaning capability statement'
        : input.packetKind === 'leave_behind'
          ? 'Sparkling Standard commercial cleaning introduction'
          : input.packetKind === 'private_vendor_documents'
            ? 'Sparkling Standard vendor qualification documents'
            : 'Sparkling Standard commercial cleaning information');
  const assetList = attachments
    .map((asset) => `<li><strong>${escapeHtml(asset.title)}</strong> (${escapeHtml(asset.filename)})</li>`)
    .join('');
  const html = `<!doctype html><html><body style="margin:0;background:#fdfbf8;font-family:Arial,Helvetica,sans-serif;color:#3d3036">
  <div style="max-width:640px;margin:0 auto;padding:28px 24px">
    <p style="font-size:12px;letter-spacing:.16em;text-transform:uppercase;color:#93475b;font-weight:700;margin:0 0 8px">Sparkling Standard Cleaning Co.</p>
    <h1 style="font-family:Georgia,serif;font-size:26px;line-height:1.2;color:#302429;margin:0 0 10px">Standards That Sparkle.</h1>
    <p style="line-height:1.6;color:#4a3b40">${customerName ? `Hello ${escapeHtml(customerName)},` : 'Hello,'}</p>
    <p style="line-height:1.6;color:#4a3b40">${escapeHtml(introduction || 'Thank you for the opportunity to share our commercial cleaning standards. The requested materials are attached for your review.')}</p>
    <div style="background:#fff;border:1px solid #e4d5c7;border-radius:10px;padding:16px 18px;margin:18px 0">
      <p style="margin:0 0 8px;font-weight:700;color:#302429">Attached materials</p>
      <ul style="margin:0;padding-left:20px;line-height:1.6;color:#4a3b40">${assetList}</ul>
    </div>
    <p style="line-height:1.6;color:#4a3b40">If you would like a walkthrough, reply to this email or call <strong>(850) 426-8479</strong>. We will confirm the facility scope and a written proposal.</p>
    <p style="line-height:1.6;color:#6f5f57;font-size:13px">Sparkling Standard Cleaning Co. ? Sparkling Standard LLC<br>(850) 426-8479 ? ${EMAIL_ROUTING.customerService} ? sparkling-standard.com</p>
  </div>
</body></html>`;
  const text = [
    customerName ? `Hello ${customerName},` : 'Hello,',
    introduction || 'Thank you for the opportunity to share our commercial cleaning standards. The requested materials are attached for your review.',
    '',
    'Attached materials:',
    ...attachments.map((asset) => `- ${asset.title} (${asset.filename})`),
    '',
    'If you would like a walkthrough, reply to this email or call (850) 426-8479.',
    '',
    'Sparkling Standard Cleaning Co. ? Sparkling Standard LLC',
    '(850) 426-8479 ? customer-service@sparkling-standard.com ? sparkling-standard.com',
  ].join('\n');
  return { subject, html, text, attachments, snapshot: packetAssetSnapshot(assets), totalBytes };
}

async function digestJson(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function changedSincePreparation(
  expected: CommercialAssetSnapshot[],
  current: CommercialAssetSnapshot[],
): string[] {
  const changed: string[] = [];
  for (const item of expected) {
    const now = current.find((candidate) => candidate.id === item.id);
    if (!now || now.sha256 !== item.sha256 || now.versionLabel !== item.versionLabel) {
      changed.push(item.id);
    }
  }
  return changed;
}

export async function sendCommercialPacket(
  db: D1Database,
  env: CommercialDeliveryEnv,
  actor: AdminActor,
  input: {
    packetKind: string;
    assetIds: string[];
    recipient: string;
    customerId?: string;
    proposalId?: string;
    customerName?: string;
    introduction?: string;
    includePrivate?: boolean;
    subject?: string;
    expectedSnapshot?: CommercialAssetSnapshot[];
  },
): Promise<{ deliveryId: string; status: 'sent' | 'failed' | 'not_configured'; providerStatus?: number }> {
  if (actor.role !== 'owner') throw new AdminAuthError(403, 'owner_required');
  const recipient = String(input.recipient ?? '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(recipient)) {
    throw new AdminAuthError(400, 'recipient_email_invalid');
  }
  const preview = await previewCommercialPacket(db, input);
  if (Array.isArray(input.expectedSnapshot) && input.expectedSnapshot.length > 0) {
    const changed = changedSincePreparation(input.expectedSnapshot, preview.snapshot);
    if (changed.length > 0) {
      throw new AdminAuthError(409, `packet_assets_changed:${changed.length}`);
    }
  }
  const snapshotJson = JSON.stringify(preview.snapshot);
  const packetSha = await digestJson(snapshotJson);
  const subject = String(input.subject ?? '').trim().slice(0, 200) || preview.subject;
  const deliveryId = `delivery_${crypto.randomUUID()}`;
  const assets: CommercialAssetRecord[] = [];
  for (const id of input.assetIds) {
    const asset = await getCommercialAsset(db, id);
    if (asset) assets.push(asset);
  }
  const apiKey = env.RESEND_API_KEY?.trim();
  if (!apiKey) {
    await db
      .prepare(
        `INSERT INTO commercial_packet_deliveries
         (id, customer_id, proposal_id, packet_kind, asset_ids_json, recipient_email, subject,
          introduction, status, error_code, asset_snapshot_json, packet_sha256, created_by_admin_user_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'not_configured', 'email_not_configured', ?, ?, ?)`,
      )
      .bind(
        deliveryId,
        input.customerId || null,
        input.proposalId || null,
        String(input.packetKind ?? 'marketing'),
        JSON.stringify(input.assetIds),
        recipient,
        subject,
        String(input.introduction ?? '').slice(0, 4000),
        snapshotJson,
        packetSha,
        actor.id,
      )
      .run();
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
        'Idempotency-Key': `commercial-packet-${deliveryId}`,
      },
      body: JSON.stringify({
        from,
        to: [recipient],
        subject,
        html: preview.html,
        text: preview.text,
        reply_to: EMAIL_ROUTING.customerService,
        attachments,
      }),
    });
    const providerStatus = response.status;
    let providerId = '';
    if (response.ok) {
      const payload = (await response.json().catch(() => ({}))) as { id?: string };
      providerId = String(payload.id ?? '');
    }
    await db
      .prepare(
        `INSERT INTO commercial_packet_deliveries
         (id, customer_id, proposal_id, packet_kind, asset_ids_json, recipient_email, subject,
          introduction, status, provider_status, provider_id, error_code, asset_snapshot_json,
          packet_sha256, created_by_admin_user_id, sent_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        deliveryId,
        input.customerId || null,
        input.proposalId || null,
        String(input.packetKind ?? 'marketing'),
        JSON.stringify(input.assetIds),
        recipient,
        subject,
        String(input.introduction ?? '').slice(0, 4000),
        response.ok ? 'sent' : 'failed',
        providerStatus,
        providerId,
        response.ok ? '' : 'provider_rejected',
        snapshotJson,
        packetSha,
        actor.id,
        response.ok ? new Date().toISOString() : null,
      )
      .run();
    await audit(db, {
      actorUserId: actor.id,
      action: response.ok ? 'commercial.packet_sent' : 'commercial.packet_send_failed',
      entityType: 'commercial_packet_delivery',
      entityId: deliveryId,
      detail: `${input.packetKind}:${assets.length} asset(s)`,
    });
    return { deliveryId, status: response.ok ? 'sent' : 'failed', providerStatus };
  } catch {
    await db
      .prepare(
        `INSERT INTO commercial_packet_deliveries
         (id, customer_id, proposal_id, packet_kind, asset_ids_json, recipient_email, subject,
          introduction, status, error_code, asset_snapshot_json, packet_sha256, created_by_admin_user_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'failed', 'network_failure', ?, ?, ?)`,
      )
      .bind(
        deliveryId,
        input.customerId || null,
        input.proposalId || null,
        String(input.packetKind ?? 'marketing'),
        JSON.stringify(input.assetIds),
        recipient,
        subject,
        String(input.introduction ?? '').slice(0, 4000),
        snapshotJson,
        packetSha,
        actor.id,
      )
      .run();
    return { deliveryId, status: 'failed' };
  }
}

export async function listCommercialDeliveries(
  db: D1Database,
  customerId?: string,
  proposalId?: string,
): Promise<Array<Record<string, unknown>>> {
  const clauses = ['1 = 1'];
  const binds: unknown[] = [];
  if (customerId) {
    clauses.push('customer_id = ?');
    binds.push(customerId);
  }
  if (proposalId) {
    clauses.push('proposal_id = ?');
    binds.push(proposalId);
  }
  const result = await db
    .prepare(
      `SELECT id, customer_id, proposal_id, packet_kind, asset_ids_json, recipient_email,
              subject, status, provider_status, provider_id, error_code, asset_snapshot_json,
              packet_sha256, sent_at, created_at
       FROM commercial_packet_deliveries WHERE ${clauses.join(' AND ')}
       ORDER BY created_at DESC LIMIT 100`,
    )
    .bind(...binds)
    .all<Record<string, unknown>>();
  return result.results ?? [];
}
