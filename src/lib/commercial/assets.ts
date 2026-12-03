import type { D1Database, D1PreparedStatement } from '../admin/d1.ts';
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
  family_key: string;
  version_label: string;
  replaces_asset_id: string | null;
  archived_reason: string;
  restored_at: string | null;
  packet_role: string;
  confidentiality: string;
}

export interface CommercialAssetFamily {
  kind: string;
  familyKey: string;
  title: string;
  confidentiality: string;
  active: CommercialAssetRecord | null;
  versions: CommercialAssetRecord[];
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

export function normalizedFamilyKey(value: unknown, kind: string): string {
  const raw = String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120);
  return raw || kind;
}

export function normalizedVersionLabel(value: unknown): string {
  const label = String(value ?? '').trim().slice(0, 60);
  return label || 'Version 1';
}

export function confidentialityFor(kind: string, visibility: string): string {
  if (kind.startsWith('private_')) return 'confidential_vendor';
  if (INTERNAL_ASSET_KINDS.has(kind)) return 'internal';
  if (visibility === 'private') return 'confidential_vendor';
  return 'customer_facing';
}

export async function listCommercialAssets(
  db: D1Database,
  filters: { visibility?: string; includeArchived?: boolean; kind?: string } = {},
): Promise<CommercialAssetRecord[]> {
  const clauses = ['1 = 1'];
  const binds: unknown[] = [];
  if (filters.visibility === 'marketing' || filters.visibility === 'private') {
    clauses.push('visibility = ?');
    binds.push(filters.visibility);
  }
  if (filters.kind) {
    clauses.push('kind = ?');
    binds.push(filters.kind);
  }
  if (!filters.includeArchived) clauses.push("status = 'active'");
  const result = await db
    .prepare(
      `SELECT * FROM commercial_sales_assets WHERE ${clauses.join(' AND ')}
       ORDER BY visibility, kind, family_key, created_at DESC`,
    )
    .bind(...binds)
    .all<CommercialAssetRecord>();
  return result.results ?? [];
}

export async function listCommercialAssetFamilies(
  db: D1Database,
  filters: { includeArchived?: boolean } = {},
): Promise<CommercialAssetFamily[]> {
  const assets = await listCommercialAssets(db, {
    includeArchived: filters.includeArchived !== false,
  });
  const families = new Map<string, CommercialAssetFamily>();
  for (const asset of assets) {
    const key = `${asset.kind}::${asset.family_key || asset.kind}`;
    const family =
      families.get(key) ??
      ({
        kind: asset.kind,
        familyKey: asset.family_key || asset.kind,
        title: asset.title,
        confidentiality: asset.confidentiality || confidentialityFor(asset.kind, asset.visibility),
        active: null,
        versions: [],
      } satisfies CommercialAssetFamily);
    if (asset.status === 'active') family.active = asset;
    family.versions.push(asset);
    if (asset.status === 'active') family.title = asset.title;
    families.set(key, family);
  }
  return [...families.values()].sort(
    (a, b) => a.kind.localeCompare(b.kind) || a.title.localeCompare(b.title),
  );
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

function validatePdf(bytes: ArrayBuffer): void {
  if (bytes.byteLength === 0) throw new AdminAuthError(400, 'asset_empty');
  if (bytes.byteLength > 25 * 1024 * 1024) throw new AdminAuthError(413, 'asset_too_large');
  const header = new Uint8Array(bytes.slice(0, 5));
  if (String.fromCharCode(...header) !== '%PDF-') {
    throw new AdminAuthError(400, 'asset_pdf_required');
  }
}

function safeFilename(value: unknown): string {
  return (
    String(value ?? 'document.pdf')
      .replace(/[^A-Za-z0-9._-]+/g, '-')
      .slice(0, 120) || 'document.pdf'
  );
}

async function runBatch(db: D1Database, statements: D1PreparedStatement[]): Promise<void> {
  if (db.batch) {
    await db.batch(statements);
    return;
  }
  for (const statement of statements) await statement.run();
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
    familyKey?: string;
    versionLabel?: string;
    packetRole?: string;
  },
): Promise<{ id: string }> {
  if (actor.role !== 'owner') throw new AdminAuthError(403, 'owner_required');
  const bucket = env.DOCUMENTS_BUCKET;
  if (!bucket?.put) throw new AdminAuthError(503, 'document_storage_not_configured');
  const bytes = input.bytes;
  validatePdf(bytes);
  const kind = normalizedAssetKind(input.kind);
  const visibility = isPrivateAssetKind(kind) ? 'private' : input.visibility === 'private' ? 'private' : 'marketing';
  const title = String(input.title ?? '').trim().slice(0, 200);
  if (!title) throw new AdminAuthError(400, 'asset_title_required');
  const filename = safeFilename(input.filename);
  const familyKey = normalizedFamilyKey(input.familyKey, kind);
  const versionLabel = normalizedVersionLabel(input.versionLabel);
  const existing = await db
    .prepare(
      "SELECT id FROM commercial_sales_assets WHERE kind = ? AND family_key = ? AND status = 'active' LIMIT 1",
    )
    .bind(kind, familyKey)
    .first<{ id: string }>();
  if (existing) {
    throw new AdminAuthError(409, `asset_family_active:${existing.id}`);
  }
  const id = `asset_${crypto.randomUUID()}`;
  const key = `commercial-assets/${kind}/${familyKey}/${id}-${filename}`;
  await bucket.put(key, bytes, { httpMetadata: { contentType: 'application/pdf' } });
  const digest = await sha256Bytes(bytes);
  try {
    await db
      .prepare(
        `INSERT INTO commercial_sales_assets
         (id, kind, title, r2_key, filename, content_type, size_bytes, sha256, visibility,
          status, effective_date, expiration_date, verified_at, verified_by_admin_user_id, notes,
          family_key, version_label, packet_role, confidentiality)
         VALUES (?, ?, ?, ?, ?, 'application/pdf', ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
        familyKey,
        versionLabel,
        String(input.packetRole ?? '').slice(0, 80),
        confidentialityFor(kind, visibility),
      )
      .run();
  } catch (error) {
    await bucket.delete?.(key).catch(() => undefined);
    if (/unique|constraint/i.test((error as Error).message ?? '')) {
      throw new AdminAuthError(409, 'asset_family_active');
    }
    throw error;
  }
  await audit(db, {
    actorUserId: actor.id,
    action: 'commercial.asset_uploaded',
    entityType: 'commercial_sales_asset',
    entityId: id,
    detail: `${kind}:${familyKey}:${versionLabel}:${visibility}`,
  });
  return { id };
}

export async function replaceCommercialAsset(
  db: D1Database,
  env: CommercialAssetEnv,
  actor: AdminActor,
  input: {
    replacesId: string;
    bytes: ArrayBuffer;
    filename: string;
    title?: string;
    versionLabel: string;
    effectiveDate?: string;
    expirationDate?: string;
    notes?: string;
  },
): Promise<{ id: string }> {
  if (actor.role !== 'owner') throw new AdminAuthError(403, 'owner_required');
  const bucket = env.DOCUMENTS_BUCKET;
  if (!bucket?.put) throw new AdminAuthError(503, 'document_storage_not_configured');
  const current = await getCommercialAsset(db, input.replacesId);
  if (!current) throw new AdminAuthError(404, 'asset_not_found');
  if (current.status !== 'active') throw new AdminAuthError(409, 'asset_not_active');
  validatePdf(input.bytes);
  const filename = safeFilename(input.filename);
  const title = String(input.title ?? current.title).trim().slice(0, 200) || current.title;
  const versionLabel =
    String(input.versionLabel ?? '').trim().slice(0, 60) ||
    `Version ${current.version_label.replace(/[^0-9.]/g, '') || '1'}.1`;
  const id = `asset_${crypto.randomUUID()}`;
  const key = `commercial-assets/${current.kind}/${current.family_key}/${id}-${filename}`;
  await bucket.put(key, input.bytes, { httpMetadata: { contentType: 'application/pdf' } });
  const digest = await sha256Bytes(input.bytes);
  const timestamp = new Date().toISOString();
  try {
    await runBatch(db, [
      db
        .prepare(
          `UPDATE commercial_sales_assets
           SET status = 'archived', archived_reason = 'Replaced by newer version',
               updated_at = ? WHERE id = ? AND status = 'active'`,
        )
        .bind(timestamp, current.id),
      db
        .prepare(
          `INSERT INTO commercial_sales_assets
           (id, kind, title, r2_key, filename, content_type, size_bytes, sha256, visibility,
            status, effective_date, expiration_date, verified_at, verified_by_admin_user_id, notes,
            family_key, version_label, replaces_asset_id, packet_role, confidentiality)
           VALUES (?, ?, ?, ?, ?, 'application/pdf', ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          id,
          current.kind,
          title,
          key,
          filename,
          input.bytes.byteLength,
          digest,
          current.visibility,
          input.effectiveDate || current.effective_date,
          input.expirationDate || current.expiration_date,
          timestamp,
          actor.id,
          String(input.notes ?? current.notes ?? '').slice(0, 1000),
          current.family_key,
          versionLabel,
          current.id,
          current.packet_role,
          current.confidentiality || confidentialityFor(current.kind, current.visibility),
        ),
    ]);
  } catch (error) {
    await bucket.delete?.(key).catch(() => undefined);
    if (/unique|constraint/i.test((error as Error).message ?? '')) {
      throw new AdminAuthError(409, 'asset_family_active');
    }
    throw error;
  }
  await audit(db, {
    actorUserId: actor.id,
    action: 'commercial.asset_replaced',
    entityType: 'commercial_sales_asset',
    entityId: id,
    detail: `${current.id}->${versionLabel}`,
  });
  return { id };
}

export async function archiveCommercialAsset(
  db: D1Database,
  actor: AdminActor,
  id: string,
  reason = '',
): Promise<void> {
  if (actor.role !== 'owner') throw new AdminAuthError(403, 'owner_required');
  await db
    .prepare(
      `UPDATE commercial_sales_assets SET status = 'archived', archived_reason = ?,
         updated_at = ? WHERE id = ?`,
    )
    .bind(String(reason ?? '').slice(0, 500), new Date().toISOString(), id)
    .run();
  await audit(db, {
    actorUserId: actor.id,
    action: 'commercial.asset_archived',
    entityType: 'commercial_sales_asset',
    entityId: id,
    detail: String(reason ?? '').slice(0, 200),
  });
}

export async function assignCommercialAssetFamily(
  db: D1Database,
  actor: AdminActor,
  id: string,
  input: { familyKey: string; versionLabel?: string },
): Promise<void> {
  if (actor.role !== 'owner') throw new AdminAuthError(403, 'owner_required');
  const asset = await getCommercialAsset(db, id);
  if (!asset) throw new AdminAuthError(404, 'asset_not_found');
  const familyKey = normalizedFamilyKey(input.familyKey, asset.kind);
  const versionLabel = input.versionLabel
    ? normalizedVersionLabel(input.versionLabel)
    : asset.version_label;
  if (asset.status === 'active') {
    const conflict = await db
      .prepare(
        "SELECT id FROM commercial_sales_assets WHERE kind = ? AND family_key = ? AND status = 'active' AND id <> ? LIMIT 1",
      )
      .bind(asset.kind, familyKey, id)
      .first<{ id: string }>();
    if (conflict) throw new AdminAuthError(409, `asset_family_active:${conflict.id}`);
  }
  await db
    .prepare(
      `UPDATE commercial_sales_assets SET family_key = ?, version_label = ?, updated_at = ?
       WHERE id = ?`,
    )
    .bind(familyKey, versionLabel, new Date().toISOString(), id)
    .run();
  await audit(db, {
    actorUserId: actor.id,
    action: 'commercial.asset_family_assigned',
    entityType: 'commercial_sales_asset',
    entityId: id,
    detail: `${familyKey}:${versionLabel}`,
  });
}

export async function restoreCommercialAsset(
  db: D1Database,
  actor: AdminActor,
  id: string,
  options: { replaceCurrent?: boolean } = {},
): Promise<void> {
  if (actor.role !== 'owner') throw new AdminAuthError(403, 'owner_required');
  const target = await getCommercialAsset(db, id);
  if (!target) throw new AdminAuthError(404, 'asset_not_found');
  if (target.status === 'active') return;
  const active = await db
    .prepare(
      "SELECT id FROM commercial_sales_assets WHERE kind = ? AND family_key = ? AND status = 'active' LIMIT 1",
    )
    .bind(target.kind, target.family_key)
    .first<{ id: string }>();
  if (active && options.replaceCurrent !== true) {
    throw new AdminAuthError(409, `asset_family_active:${active.id}`);
  }
  const timestamp = new Date().toISOString();
  const statements: D1PreparedStatement[] = [];
  if (active) {
    statements.push(
      db
        .prepare(
          `UPDATE commercial_sales_assets SET status = 'archived',
             archived_reason = 'Replaced by restored version', updated_at = ? WHERE id = ?`,
        )
        .bind(timestamp, active.id),
    );
  }
  statements.push(
    db
      .prepare(
        `UPDATE commercial_sales_assets SET status = 'active', restored_at = ?,
           archived_reason = '', updated_at = ? WHERE id = ?`,
      )
      .bind(timestamp, timestamp, target.id),
  );
  await runBatch(db, statements);
  await audit(db, {
    actorUserId: actor.id,
    action: 'commercial.asset_restored',
    entityType: 'commercial_sales_asset',
    entityId: id,
    detail: active ? `replaced:${active.id}` : 'family_restored',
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

export interface CommercialAssetSnapshot {
  id: string;
  kind: string;
  title: string;
  filename: string;
  sha256: string;
  versionLabel: string;
  familyKey: string;
  capturedAt: string;
}

export function packetAssetSnapshot(assets: CommercialAssetRecord[]): CommercialAssetSnapshot[] {
  const capturedAt = new Date().toISOString();
  return assets.map((asset) => ({
    id: String(asset.id),
    kind: String(asset.kind),
    title: String(asset.title),
    filename: String(asset.filename),
    sha256: String(asset.sha256),
    versionLabel: String(asset.version_label ?? ''),
    familyKey: String(asset.family_key ?? ''),
    capturedAt,
  }));
}

export function assetSnapshotMismatch(
  expected: CommercialAssetSnapshot[],
  current: CommercialAssetRecord[],
): string[] {
  const changed: string[] = [];
  for (const item of expected) {
    const asset = current.find((candidate) => candidate.id === item.id);
    if (
      !asset ||
      asset.status !== 'active' ||
      String(asset.sha256) !== item.sha256 ||
      String(asset.version_label ?? '') !== item.versionLabel
    ) {
      changed.push(item.id);
    }
  }
  return changed;
}
