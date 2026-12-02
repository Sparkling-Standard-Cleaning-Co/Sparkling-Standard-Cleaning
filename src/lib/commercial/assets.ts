import type { D1Database } from '../admin/d1.ts';
import { AdminAuthError, audit, type AdminActor } from '../admin/operations.ts';

export interface CommercialAssetEnv {
  DOCUMENTS_BUCKET?: {
    put?: (key: string, value: ArrayBuffer | Uint8Array, options?: { httpMetadata?: { contentType?: string } }) => Promise<unknown>;
    get?: (key: string) => Promise<{ arrayBuffer?: () => Promise<ArrayBuffer>; body?: ReadableStream | null; httpMetadata?: { contentType?: string } } | null>;
    delete?: (key: string) => Promise<unknown>;
  };
  RESEND_API_KEY?: string;
  RESEND_FROM_EMAIL?: string;
}

export interface CommercialAssetRecord extends Record<string, unknown> {
  id: string;
  kind: string;
  title: string;
  r2_key: string;
  filename: string;
  content_type: string;
  size_bytes: number;
  sha256: string;
  visibility: 'marketing' | 'private';
  status: 'active' | 'archived';
  effective_date: string | null;
  expiration_date: string | null;
  verified_at: string | null;
}

export const COMMERCIAL_ASSET_KINDS = [
  'capability_statement',
  'leave_behind',
  'vendor_packet',
  'scope',
  'quality',
  'safety',
  'onboarding',
  'insurance_sheet',
  'walkthrough_form',
  'inspection_form',
  'private_gl',
  'private_wc',
  'private_bond',
  'private_w9',
  'private_registration',
  'private_endorsement',
  'other',
] as const;

export type CommercialAssetKind = (typeof COMMERCIAL_ASSET_KINDS)[number];

const INTERNAL_ASSET_KINDS = new Set(['walkthrough_form', 'inspection_form']);

export function isPrivateAssetKind(kind: string): boolean {
  return kind.startsWith('private_') || INTERNAL_ASSET_KINDS.has(kind);
}

export function normalizedAssetKind(value: unknown): CommercialAssetKind {
  const kind = String(value ?? '').trim().toLowerCase();
  return (COMMERCIAL_ASSET_KINDS as readonly string[]).includes(kind)
    ? (kind as CommercialAssetKind)
    : 'other';
}

export async function listCommercialAssets(
  db: D1Database,
  filters: { visibility?: string; includeArchived?: boolean } = {},
): Promise<CommercialAssetRecord[]> {
  const clauses = ['1 = 1'];
  const binds: unknown[] = [];
  if (filters.visibility === 'marketing' || filters.visibility === 'private') {
    clauses.push('visibility = ?');
    binds.push(filters.visibility);
  }
  if (!filters.includeArchived) clauses.push("status = 'active'");
  const result = await db
    .prepare(
      `SELECT * FROM commercial_sales_assets WHERE ${clauses.join(' AND ')}
       ORDER BY visibility, kind, title, created_at DESC`,
    )
    .bind(...binds)
    .all<CommercialAssetRecord>();
  return result.results ?? [];
}

export async function getCommercialAsset(
  db: D1Database,
  id: string,
): Promise<CommercialAssetRecord | null> {
  return db
    .prepare('SELECT * FROM commercial_sales_assets WHERE id = ? LIMIT 1')
    .bind(id)
    .first<CommercialAssetRecord>();
}

async function sha256Bytes(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function uploadCommercialAsset(
  db: D1Database,
  env: CommercialAssetEnv,
  actor: AdminActor,
  input: {
    bytes: ArrayBuffer;
    filename: string;
    contentType?: string;
    kind: string;
    title: string;
    visibility?: 'marketing' | 'private';
    effectiveDate?: string;
    expirationDate?: string;
    notes?: string;
  },
): Promise<{ id: string }> {
  if (actor.role !== 'owner') throw new AdminAuthError(403, 'owner_required');
  const bucket = env.DOCUMENTS_BUCKET;
  if (!bucket?.put) throw new AdminAuthError(503, 'document_storage_not_configured');
  const bytes = input.bytes;
  if (bytes.byteLength === 0) throw new AdminAuthError(400, 'asset_empty');
  if (bytes.byteLength > 25 * 1024 * 1024) throw new AdminAuthError(413, 'asset_too_large');
  const header = new Uint8Array(bytes.slice(0, 5));
  if (String.fromCharCode(...header) !== '%PDF-') {
    throw new AdminAuthError(400, 'asset_pdf_required');
  }
  const kind = normalizedAssetKind(input.kind);
  const visibility = isPrivateAssetKind(kind) ? 'private' : input.visibility === 'private' ? 'private' : 'marketing';
  const title = String(input.title ?? '').trim().slice(0, 200);
  if (!title) throw new AdminAuthError(400, 'asset_title_required');
  const filename = String(input.filename ?? 'document.pdf').replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 120) || 'document.pdf';
  const id = `asset_${crypto.randomUUID()}`;
  const key = `commercial-assets/${kind}/${id}-${filename}`;
  await bucket.put(key, bytes, { httpMetadata: { contentType: 'application/pdf' } });
  const digest = await sha256Bytes(bytes);
  await db
    .prepare(
      `INSERT INTO commercial_sales_assets
       (id, kind, title, r2_key, filename, content_type, size_bytes, sha256, visibility,
        status, effective_date, expiration_date, verified_at, verified_by_admin_user_id, notes)
       VALUES (?, ?, ?, ?, ?, 'application/pdf', ?, ?, ?, 'active', ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      kind,
      title,
      key,
      filename,
      bytes.byteLength,
      digest,
      visibility,
      input.effectiveDate || null,
      input.expirationDate || null,
      new Date().toISOString(),
      actor.id,
      String(input.notes ?? '').slice(0, 1000),
    )
    .run();
  await audit(db, {
    actorUserId: actor.id,
    action: 'commercial.asset_uploaded',
    entityType: 'commercial_sales_asset',
    entityId: id,
    detail: `${kind}:${visibility}`,
  });
  return { id };
}

export async function archiveCommercialAsset(
  db: D1Database,
  actor: AdminActor,
  id: string,
): Promise<void> {
  if (actor.role !== 'owner') throw new AdminAuthError(403, 'owner_required');
  await db
    .prepare("UPDATE commercial_sales_assets SET status = 'archived', updated_at = ? WHERE id = ?")
    .bind(new Date().toISOString(), id)
    .run();
  await audit(db, {
    actorUserId: actor.id,
    action: 'commercial.asset_archived',
    entityType: 'commercial_sales_asset',
    entityId: id,
  });
}

export async function readCommercialAssetBytes(
  env: CommercialAssetEnv,
  asset: CommercialAssetRecord,
): Promise<Uint8Array | null> {
  const bucket = env.DOCUMENTS_BUCKET;
  if (!bucket?.get) return null;
  const object = await bucket.get(String(asset.r2_key));
  if (!object?.arrayBuffer) return null;
  return new Uint8Array(await object.arrayBuffer());
}
