// Encrypted property-access vault.
//
// Security rules:
// - Secret access credentials are stored only as AES-256-GCM ciphertext.
// - The encryption key comes from PROPERTY_ACCESS_VAULT_KEY and never from the
//   database. Missing/malformed key => every write/reveal fails closed.
// - Ordinary API responses expose metadata only, never ciphertext or secrets.
// - Reveals require an explicit authorization check, create a short-lived
//   single-use token, are audited, and expire automatically.
// - Assigned crew can request a reveal only for their own appointment inside
//   the practical service window. Admin reveals are owner-only.
import type { D1Database } from './d1.ts';
import { AdminAuthError, audit, type AdminActor } from './operations.ts';
import { hashToken } from './auth.ts';
import type { EmployeeProfile } from '../employee/server.ts';

export interface AccessVaultEnv {
  PROPERTY_ACCESS_VAULT_KEY?: string;
  PROPERTY_ACCESS_VAULT_KEY_VERSION?: string;
}

export const ACCESS_METHODS = ['lockbox', 'key', 'call_owner', 'front_desk', 'other'] as const;
export type AccessMethod = (typeof ACCESS_METHODS)[number];

export const REVEAL_TOKEN_TTL_SECONDS = 120;
const EMPLOYEE_EARLY_REVEAL_MS = 2 * 60 * 60 * 1000;
const EMPLOYEE_LATE_REVEAL_MS = 4 * 60 * 60 * 1000;

interface VaultRow {
  id: string;
  property_id: string;
  customer_id: string;
  branch_id: string | null;
  access_method: string;
  label: string;
  secret_ciphertext: string;
  secret_iv: string;
  key_version: number;
  status: string;
  expires_at: string | null;
  purge_after: string | null;
  revoked_at: string | null;
  last_revealed_at: string | null;
  reveal_count: number;
  created_at: string;
  updated_at: string;
}

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function nowIso(): string {
  return new Date().toISOString();
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function fromBase64(value: string): Uint8Array {
  const binary = atob(value);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function toBase64Url(bytes: Uint8Array): string {
  return toBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(value: string): Uint8Array {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  return fromBase64(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '='));
}

/** Parses a 256-bit key from base64, base64url or 64-character hex. */
export function parseVaultKey(raw: string | undefined): Uint8Array | null {
  const value = (raw ?? '').trim();
  if (!value) return null;
  try {
    if (/^[0-9a-fA-F]{64}$/.test(value)) {
      const bytes = new Uint8Array(32);
      for (let index = 0; index < 32; index += 1) {
        bytes[index] = Number.parseInt(value.slice(index * 2, index * 2 + 2), 16);
      }
      return bytes;
    }
    const normalized = value.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    if (!/^[A-Za-z0-9_-]{43}$/.test(normalized)) return null;
    const bytes = fromBase64Url(normalized);
    return bytes.length === 32 ? bytes : null;
  } catch {
    return null;
  }
}

export function vaultConfigured(env: AccessVaultEnv): boolean {
  return parseVaultKey(env.PROPERTY_ACCESS_VAULT_KEY) !== null;
}

function keyVersion(env: AccessVaultEnv): number {
  const parsed = Number(env.PROPERTY_ACCESS_VAULT_KEY_VERSION ?? 1);
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 999 ? parsed : 1;
}

function bufferSource(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

async function importKey(env: AccessVaultEnv): Promise<CryptoKey> {
  const bytes = parseVaultKey(env.PROPERTY_ACCESS_VAULT_KEY);
  if (!bytes) throw new AdminAuthError(503, 'access_vault_key_unavailable');
  return crypto.subtle.importKey('raw', bufferSource(bytes), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

function aad(propertyId: string, customerId: string, version: number): ArrayBuffer {
  return bufferSource(new TextEncoder().encode(`property-access-v1:${propertyId}:${customerId}:${version}`));
}

async function encryptSecret(
  env: AccessVaultEnv,
  secret: string,
  context: { propertyId: string; customerId: string },
): Promise<{ ciphertext: string; iv: string; version: number }> {
  const key = await importKey(env);
  const version = keyVersion(env);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: bufferSource(iv), additionalData: aad(context.propertyId, context.customerId, version) },
    key,
    bufferSource(new TextEncoder().encode(secret)),
  );
  return {
    ciphertext: toBase64(new Uint8Array(ciphertext)),
    iv: toBase64(iv),
    version,
  };
}

async function decryptSecret(
  env: AccessVaultEnv,
  row: Pick<VaultRow, 'secret_ciphertext' | 'secret_iv' | 'key_version' | 'property_id' | 'customer_id'>,
): Promise<string> {
  if (!row.secret_ciphertext || !row.secret_iv) {
    throw new AdminAuthError(409, 'access_secret_unavailable');
  }
  const key = await importKey(env);
  try {
    const plaintext = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: bufferSource(fromBase64(row.secret_iv)),
        additionalData: aad(row.property_id, row.customer_id, Number(row.key_version) || 1),
      },
      key,
      bufferSource(fromBase64(row.secret_ciphertext)),
    );
    return new TextDecoder().decode(plaintext);
  } catch {
    throw new AdminAuthError(409, 'access_secret_decrypt_failed');
  }
}

function normalizeMethod(value: unknown): AccessMethod {
  const method = text(value, 30).toLowerCase();
  if (!(ACCESS_METHODS as readonly string[]).includes(method)) {
    throw new AdminAuthError(400, 'access_method_invalid');
  }
  return method as AccessMethod;
}

function normalizeOptionalDate(value: unknown, field: string): string | null {
  const raw = text(value, 40);
  if (!raw) return null;
  const parsed = Date.parse(raw);
  if (!Number.isFinite(parsed)) throw new AdminAuthError(400, `${field}_invalid`);
  return new Date(parsed).toISOString();
}

function metadata(row: Record<string, unknown>): Record<string, unknown> {
  return {
    id: row.id,
    propertyId: row.property_id,
    customerId: row.customer_id,
    accessMethod: row.access_method,
    label: row.label,
    status: row.status,
    expiresAt: row.expires_at,
    purgeAfter: row.purge_after,
    revokedAt: row.revoked_at,
    lastRevealedAt: row.last_revealed_at,
    revealCount: Number(row.reveal_count ?? 0),
    keyVersion: Number(row.key_version ?? 1),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function scopedProperty(
  db: D1Database,
  actor: AdminActor,
  propertyId: string,
): Promise<{
  id: string;
  customer_id: string;
  branch_id: string | null;
  primary_branch_id: string | null;
}> {
  const row = await db
    .prepare(
      `SELECT p.id, p.customer_id, p.branch_id, c.primary_branch_id
       FROM properties p JOIN customers c ON c.id = p.customer_id
       WHERE p.id = ? AND p.status <> 'archived' LIMIT 1`,
    )
    .bind(propertyId)
    .first<{ id: string; customer_id: string; branch_id: string | null; primary_branch_id: string | null }>();
  if (!row) throw new AdminAuthError(404, 'property_not_found');
  if (actor.role !== 'owner') {
    if (!actor.branchId) throw new AdminAuthError(403, 'forbidden');
    if (row.primary_branch_id !== actor.branchId && row.branch_id !== actor.branchId) {
      throw new AdminAuthError(403, 'forbidden');
    }
  }
  return row;
}

function canManage(actor: AdminActor): boolean {
  return actor.role === 'owner' || actor.role === 'manager' || actor.permissions.includes('customer.write');
}

export async function listAccessVault(
  db: D1Database,
  actor: AdminActor,
  propertyId: string,
  env: AccessVaultEnv,
): Promise<Record<string, unknown>> {
  await scopedProperty(db, actor, propertyId);
  const rows = await db
    .prepare(
      `SELECT id, property_id, customer_id, branch_id, access_method, label, key_version, status,
              expires_at, purge_after, revoked_at, last_revealed_at, reveal_count, created_at, updated_at
       FROM property_access_vault WHERE property_id = ? ORDER BY status = 'active' DESC, created_at DESC`,
    )
    .bind(propertyId)
    .all<Record<string, unknown>>();
  const auditRows = await db
    .prepare(
      `SELECT id, vault_id, action, detail, actor_admin_user_id, actor_team_member_id, appointment_id, created_at
       FROM property_access_audit WHERE property_id = ? ORDER BY created_at DESC LIMIT 30`,
    )
    .bind(propertyId)
    .all<Record<string, unknown>>();
  return {
    propertyId,
    configured: vaultConfigured(env),
    canManage: canManage(actor),
    canReveal: actor.role === 'owner',
    entries: (rows.results ?? []).map(metadata),
    audit: (auditRows.results ?? []).map((row) => ({
      id: row.id,
      vaultId: row.vault_id,
      action: row.action,
      detail: row.detail,
      actorAdminUserId: row.actor_admin_user_id,
      actorTeamMemberId: row.actor_team_member_id,
      appointmentId: row.appointment_id,
      createdAt: row.created_at,
    })),
  };
}

export async function createAccessEntry(
  db: D1Database,
  actor: AdminActor,
  input: Record<string, unknown>,
  env: AccessVaultEnv,
  request?: Request,
): Promise<Record<string, unknown>> {
  if (!canManage(actor)) throw new AdminAuthError(403, 'forbidden');
  if (!vaultConfigured(env)) throw new AdminAuthError(503, 'access_vault_key_unavailable');
  const propertyId = text(input.propertyId, 140);
  if (!propertyId) throw new AdminAuthError(400, 'property_required');
  const property = await scopedProperty(db, actor, propertyId);
  const method = normalizeMethod(input.accessMethod);
  const label = text(input.label, 200);
  const secret = text(input.secret, 500);
  if (secret.length < 1) throw new AdminAuthError(400, 'access_secret_required');
  const expiresAt = normalizeOptionalDate(input.expiresAt, 'access_expiry');
  if (expiresAt && Date.parse(expiresAt) <= Date.now()) {
    throw new AdminAuthError(400, 'access_expiry_in_past');
  }
  const purgeAfter = normalizeOptionalDate(input.purgeAfter, 'access_purge');
  const encrypted = await encryptSecret(env, secret, {
    propertyId,
    customerId: property.customer_id,
  });
  const id = `pav_${crypto.randomUUID()}`;
  const now = nowIso();
  await db
    .prepare(
      `INSERT INTO property_access_vault
       (id, property_id, customer_id, branch_id, access_method, label, secret_ciphertext, secret_iv,
        key_version, status, expires_at, purge_after, created_by_admin_user_id, updated_by_admin_user_id,
        created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      propertyId,
      property.customer_id,
      property.branch_id ?? property.primary_branch_id ?? null,
      method,
      label,
      encrypted.ciphertext,
      encrypted.iv,
      encrypted.version,
      expiresAt,
      purgeAfter,
      actor.id,
      actor.id,
      now,
      now,
    )
    .run();
  const ip = request?.headers.get('CF-Connecting-IP') ?? '';
  await db
    .prepare(
      `INSERT INTO property_access_audit
       (id, vault_id, property_id, customer_id, actor_admin_user_id, action, detail, ip_hash, created_at)
       VALUES (?, ?, ?, ?, ?, 'created', ?, ?, ?)`,
    )
    .bind(
      `pau_${crypto.randomUUID()}`,
      id,
      propertyId,
      property.customer_id,
      actor.id,
      `${method}`,
      ip ? await hashToken(ip) : null,
      now,
    )
    .run();
  await audit(db, {
    actorUserId: actor.id,
    action: 'property_access.created',
    entityType: 'property_access_vault',
    entityId: id,
    detail: `${propertyId}:${method}`,
  });
  return { id };
}

export async function updateAccessEntry(
  db: D1Database,
  actor: AdminActor,
  input: Record<string, unknown>,
  env: AccessVaultEnv,
  request?: Request,
): Promise<Record<string, unknown>> {
  if (!canManage(actor)) throw new AdminAuthError(403, 'forbidden');
  const id = text(input.id, 140);
  if (!id) throw new AdminAuthError(400, 'access_entry_required');
  const row = await db
    .prepare('SELECT * FROM property_access_vault WHERE id = ? LIMIT 1')
    .bind(id)
    .first<VaultRow>();
  if (!row) throw new AdminAuthError(404, 'access_entry_not_found');
  await scopedProperty(db, actor, row.property_id);
  if (row.status !== 'active') throw new AdminAuthError(409, 'access_entry_not_active');
  const method = input.accessMethod === undefined ? (row.access_method as AccessMethod) : normalizeMethod(input.accessMethod);
  const label = input.label === undefined ? row.label : text(input.label, 200);
  const expiresAt =
    input.expiresAt === undefined
      ? row.expires_at
      : normalizeOptionalDate(input.expiresAt, 'access_expiry');
  if (expiresAt && Date.parse(expiresAt) <= Date.now() && input.expiresAt !== undefined) {
    throw new AdminAuthError(400, 'access_expiry_in_past');
  }
  const purgeAfter =
    input.purgeAfter === undefined ? row.purge_after : normalizeOptionalDate(input.purgeAfter, 'access_purge');
  let ciphertext = row.secret_ciphertext;
  let iv = row.secret_iv;
  let version = Number(row.key_version) || 1;
  const secret = text(input.secret, 500);
  if (secret) {
    if (!vaultConfigured(env)) throw new AdminAuthError(503, 'access_vault_key_unavailable');
    const encrypted = await encryptSecret(env, secret, {
      propertyId: row.property_id,
      customerId: row.customer_id,
    });
    ciphertext = encrypted.ciphertext;
    iv = encrypted.iv;
    version = encrypted.version;
  }
  const now = nowIso();
  await db
    .prepare(
      `UPDATE property_access_vault
       SET access_method = ?, label = ?, secret_ciphertext = ?, secret_iv = ?, key_version = ?,
           expires_at = ?, purge_after = ?, updated_by_admin_user_id = ?, updated_at = ?
       WHERE id = ?`,
    )
    .bind(method, label, ciphertext, iv, version, expiresAt, purgeAfter, actor.id, now, id)
    .run();
  const ip = request?.headers.get('CF-Connecting-IP') ?? '';
  await db
    .prepare(
      `INSERT INTO property_access_audit
       (id, vault_id, property_id, customer_id, actor_admin_user_id, action, detail, ip_hash, created_at)
       VALUES (?, ?, ?, ?, ?, 'updated', ?, ?, ?)`,
    )
    .bind(
      `pau_${crypto.randomUUID()}`,
      id,
      row.property_id,
      row.customer_id,
      actor.id,
      `${method}${secret ? ';secret_rotated' : ''}`,
      ip ? await hashToken(ip) : null,
      now,
    )
    .run();
  await audit(db, {
    actorUserId: actor.id,
    action: 'property_access.updated',
    entityType: 'property_access_vault',
    entityId: id,
    detail: `${row.property_id}${secret ? ':secret_rotated' : ''}`,
  });
  return { id };
}

export async function revokeAccessEntry(
  db: D1Database,
  actor: AdminActor,
  idInput: string,
  _env: AccessVaultEnv,
  request?: Request,
): Promise<Record<string, unknown>> {
  if (!canManage(actor)) throw new AdminAuthError(403, 'forbidden');
  const id = text(idInput, 140);
  if (!id) throw new AdminAuthError(400, 'access_entry_required');
  const row = await db
    .prepare('SELECT * FROM property_access_vault WHERE id = ? LIMIT 1')
    .bind(id)
    .first<VaultRow>();
  if (!row) throw new AdminAuthError(404, 'access_entry_not_found');
  await scopedProperty(db, actor, row.property_id);
  if (row.status === 'revoked') return { id, status: 'revoked' };
  const now = nowIso();
  await db
    .prepare(
      `UPDATE property_access_vault
       SET status = 'revoked', revoked_at = ?, revoked_by_admin_user_id = ?, updated_at = ?
       WHERE id = ?`,
    )
    .bind(now, actor.id, now, id)
    .run();
  await db
    .prepare('UPDATE property_access_reveals SET used_at = COALESCE(used_at, ?), expires_at = ? WHERE vault_id = ? AND used_at IS NULL')
    .bind(now, now, id)
    .run()
    .catch(() => undefined);
  const ip = request?.headers.get('CF-Connecting-IP') ?? '';
  await db
    .prepare(
      `INSERT INTO property_access_audit
       (id, vault_id, property_id, customer_id, actor_admin_user_id, action, detail, ip_hash, created_at)
       VALUES (?, ?, ?, ?, ?, 'revoked', '', ?, ?)`,
    )
    .bind(
      `pau_${crypto.randomUUID()}`,
      id,
      row.property_id,
      row.customer_id,
      actor.id,
      ip ? await hashToken(ip) : null,
      now,
    )
    .run();
  await audit(db, {
    actorUserId: actor.id,
    action: 'property_access.revoked',
    entityType: 'property_access_vault',
    entityId: id,
    detail: row.property_id,
  });
  return { id, status: 'revoked' };
}

async function activeEntry(db: D1Database, id: string): Promise<VaultRow> {
  const row = await db
    .prepare('SELECT * FROM property_access_vault WHERE id = ? LIMIT 1')
    .bind(id)
    .first<VaultRow>();
  if (!row) throw new AdminAuthError(404, 'access_entry_not_found');
  if (row.status !== 'active') throw new AdminAuthError(409, 'access_entry_not_active');
  if (row.expires_at && Date.parse(row.expires_at) <= Date.now()) {
    await db
      .prepare("UPDATE property_access_vault SET status = 'expired', updated_at = ? WHERE id = ? AND status = 'active'")
      .bind(nowIso(), row.id)
      .run()
      .catch(() => undefined);
    throw new AdminAuthError(409, 'access_entry_expired');
  }
  return row;
}

async function issueRevealToken(
  db: D1Database,
  input: {
    vault: VaultRow;
    adminUserId?: string | null | undefined;
    teamMemberId?: string | null | undefined;
    appointmentId?: string | null | undefined;
    request?: Request | undefined;
  },
): Promise<{ token: string; expiresAt: string }> {
  const token = toBase64Url(crypto.getRandomValues(new Uint8Array(24)));
  const tokenHash = await hashToken(token);
  const expiresAt = new Date(Date.now() + REVEAL_TOKEN_TTL_SECONDS * 1000).toISOString();
  const now = nowIso();
  await db
    .prepare(
      `INSERT INTO property_access_reveals
       (id, vault_id, property_id, customer_id, actor_admin_user_id, actor_team_member_id, appointment_id,
        token_hash, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      `par_${crypto.randomUUID()}`,
      input.vault.id,
      input.vault.property_id,
      input.vault.customer_id,
      input.adminUserId ?? null,
      input.teamMemberId ?? null,
      input.appointmentId ?? null,
      tokenHash,
      expiresAt,
      now,
    )
    .run();
  const ip = input.request?.headers.get('CF-Connecting-IP') ?? '';
  await db
    .prepare(
      `INSERT INTO property_access_audit
       (id, vault_id, property_id, customer_id, actor_admin_user_id, actor_team_member_id, appointment_id,
        action, detail, ip_hash, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'reveal_granted', ?, ?, ?)`,
    )
    .bind(
      `pau_${crypto.randomUUID()}`,
      input.vault.id,
      input.vault.property_id,
      input.vault.customer_id,
      input.adminUserId ?? null,
      input.teamMemberId ?? null,
      input.appointmentId ?? null,
      input.adminUserId ? 'admin' : 'assigned_crew',
      ip ? await hashToken(ip) : null,
      now,
    )
    .run();
  return { token, expiresAt };
}

export async function requestAdminReveal(
  db: D1Database,
  actor: AdminActor,
  vaultIdInput: string,
  env: AccessVaultEnv,
  request?: Request,
): Promise<{ token: string; expiresAt: string }> {
  if (actor.role !== 'owner') throw new AdminAuthError(403, 'owner_required');
  if (!vaultConfigured(env)) throw new AdminAuthError(503, 'access_vault_key_unavailable');
  const vault = await activeEntry(db, text(vaultIdInput, 140));
  return issueRevealToken(db, { vault, adminUserId: actor.id, request });
}

export async function consumeRevealToken(
  db: D1Database,
  input:
    | { kind: 'admin'; actor: AdminActor }
    | { kind: 'employee'; profile: EmployeeProfile; appointmentId: string },
  tokenInput: string,
  env: AccessVaultEnv,
  request?: Request,
): Promise<{ secret: string; accessMethod: string; label: string; propertyId: string }> {
  if (!vaultConfigured(env)) throw new AdminAuthError(503, 'access_vault_key_unavailable');
  const token = text(tokenInput, 200);
  if (!token) throw new AdminAuthError(400, 'reveal_token_required');
  const row = await db
    .prepare(
      `SELECT r.id, r.vault_id, r.property_id, r.customer_id, r.actor_admin_user_id,
              r.actor_team_member_id, r.appointment_id, r.expires_at, r.used_at
       FROM property_access_reveals r WHERE r.token_hash = ? LIMIT 1`,
    )
    .bind(await hashToken(token))
    .first<{
      id: string;
      vault_id: string;
      property_id: string;
      customer_id: string;
      actor_admin_user_id: string | null;
      actor_team_member_id: string | null;
      appointment_id: string | null;
      expires_at: string;
      used_at: string | null;
    }>();
  if (!row || row.used_at || Date.parse(row.expires_at) <= Date.now()) {
    throw new AdminAuthError(403, 'reveal_token_invalid');
  }
  if (input.kind === 'admin') {
    if (row.actor_admin_user_id !== input.actor.id || input.actor.role !== 'owner') {
      throw new AdminAuthError(403, 'forbidden');
    }
  } else {
    if (
      row.actor_team_member_id !== input.profile.teamMemberId ||
      row.appointment_id !== input.appointmentId
    ) {
      throw new AdminAuthError(403, 'forbidden');
    }
  }
  const vault = await activeEntry(db, row.vault_id);
  const secret = await decryptSecret(env, vault);
  const now = nowIso();
  const update = await db
    .prepare('UPDATE property_access_reveals SET used_at = ? WHERE id = ? AND used_at IS NULL')
    .bind(now, row.id)
    .run();
  if (update.success === false) throw new AdminAuthError(409, 'reveal_token_used');
  await db
    .prepare(
      `UPDATE property_access_vault
       SET last_revealed_at = ?, reveal_count = reveal_count + 1, updated_at = ?
       WHERE id = ?`,
    )
    .bind(now, now, vault.id)
    .run();
  const ip = request?.headers.get('CF-Connecting-IP') ?? '';
  await db
    .prepare(
      `INSERT INTO property_access_audit
       (id, vault_id, property_id, customer_id, actor_admin_user_id, actor_team_member_id, appointment_id,
        action, detail, ip_hash, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'revealed', ?, ?, ?)`,
    )
    .bind(
      `pau_${crypto.randomUUID()}`,
      vault.id,
      vault.property_id,
      vault.customer_id,
      input.kind === 'admin' ? input.actor.id : null,
      input.kind === 'employee' ? input.profile.teamMemberId : null,
      input.kind === 'employee' ? input.appointmentId : row.appointment_id,
      input.kind === 'admin' ? 'admin' : 'assigned_crew',
      ip ? await hashToken(ip) : null,
      now,
    )
    .run();
  await audit(db, {
    actorUserId: input.kind === 'admin' ? input.actor.id : null,
    action: 'property_access.revealed',
    entityType: 'property_access_vault',
    entityId: vault.id,
    detail: `${input.kind === 'admin' ? 'admin' : 'assigned_crew'}:${vault.property_id}`,
  });
  return {
    secret,
    accessMethod: vault.access_method,
    label: vault.label,
    propertyId: vault.property_id,
  };
}

/**
 * Assigned-crew reveal authorization: the employee must be assigned to the
 * appointment, the appointment must belong to the vault property, and the
 * reveal is limited to the practical service window.
 */
export async function requestEmployeeReveal(
  db: D1Database,
  profile: EmployeeProfile,
  appointmentIdInput: string,
  vaultIdInput: string,
  env: AccessVaultEnv,
  request?: Request,
): Promise<{ token: string; expiresAt: string }> {
  if (!vaultConfigured(env)) throw new AdminAuthError(503, 'access_vault_key_unavailable');
  const appointmentId = text(appointmentIdInput, 140);
  const vaultId = text(vaultIdInput, 140);
  if (!appointmentId || !vaultId) throw new AdminAuthError(400, 'appointment_and_entry_required');
  const appointment = await db
    .prepare(
      `SELECT a.id, a.property_id, a.status, a.start_at, a.end_at
       FROM appointments a
       JOIN appointment_resources ar ON ar.appointment_id = a.id AND ar.team_member_id = ?
       WHERE a.id = ? LIMIT 1`,
    )
    .bind(profile.teamMemberId, appointmentId)
    .first<{ id: string; property_id: string; status: string; start_at: string; end_at: string }>();
  if (!appointment) throw new AdminAuthError(403, 'job_not_assigned');
  if (['cancelled', 'no_show', 'completed'].includes(appointment.status)) {
    throw new AdminAuthError(403, 'job_not_active');
  }
  const vault = await activeEntry(db, vaultId);
  if (vault.property_id !== appointment.property_id) {
    throw new AdminAuthError(403, 'access_entry_not_for_job');
  }
  const start = Date.parse(appointment.start_at);
  const end = Date.parse(appointment.end_at);
  const now = Date.now();
  const withinWindow =
    Number.isFinite(start) &&
    now >= start - EMPLOYEE_EARLY_REVEAL_MS &&
    (appointment.status === 'in_progress' || !Number.isFinite(end) || now <= end + EMPLOYEE_LATE_REVEAL_MS);
  if (!withinWindow) throw new AdminAuthError(403, 'outside_service_window');
  return issueRevealToken(db, {
    vault,
    teamMemberId: profile.teamMemberId,
    appointmentId,
    request,
  });
}

export async function employeeJobAccessEntries(
  db: D1Database,
  teamMemberId: string,
  appointmentIds: string[],
): Promise<Map<string, Array<Record<string, unknown>>>> {
  const map = new Map<string, Array<Record<string, unknown>>>();
  if (appointmentIds.length === 0) return map;
  const rows = await db
    .prepare(
      `SELECT a.id AS appointment_id, v.id, v.access_method, v.label, v.expires_at
       FROM appointments a
       JOIN property_access_vault v ON v.property_id = a.property_id AND v.status = 'active'
       JOIN appointment_resources ar ON ar.appointment_id = a.id AND ar.team_member_id = ?
       WHERE a.id IN (${appointmentIds.map(() => '?').join(',')})
         AND (v.expires_at IS NULL OR v.expires_at > ?)
       ORDER BY v.created_at DESC`,
    )
    .bind(teamMemberId, ...appointmentIds, nowIso())
    .all<Record<string, unknown>>()
    .catch(() => ({ results: [] as Array<Record<string, unknown>> }));
  for (const row of rows.results ?? []) {
    const key = String(row.appointment_id);
    const list = map.get(key) ?? [];
    list.push({
      id: row.id,
      accessMethod: row.access_method,
      label: row.label,
      expiresAt: row.expires_at,
    });
    map.set(key, list);
  }
  return map;
}

/** Marks due entries expired (no deletion). Returns the number transitioned. */
export async function expireDueAccessEntries(db: D1Database): Promise<number> {
  const now = nowIso();
  const due = await db
    .prepare("SELECT id, property_id, customer_id FROM property_access_vault WHERE status = 'active' AND expires_at IS NOT NULL AND expires_at <= ?")
    .bind(now)
    .all<{ id: string; property_id: string; customer_id: string }>();
  const rows = due.results ?? [];
  for (const row of rows) {
    await db
      .prepare("UPDATE property_access_vault SET status = 'expired', updated_at = ? WHERE id = ? AND status = 'active'")
      .bind(now, row.id)
      .run();
    await db
      .prepare(
        `INSERT INTO property_access_audit
         (id, vault_id, property_id, customer_id, action, detail, created_at)
         VALUES (?, ?, ?, ?, 'expired', 'expiry_reached', ?)`,
      )
      .bind(`pau_${crypto.randomUUID()}`, row.id, row.property_id, row.customer_id, now)
      .run()
      .catch(() => undefined);
  }
  return rows.length;
}

/** Clears ciphertext for expired entries whose purge_after date has passed. */
export async function purgeExpiredAccessSecrets(
  db: D1Database,
  options: { dryRun?: boolean; now?: Date } = {},
): Promise<{ eligible: number; purged: number; dryRun: boolean }> {
  const now = (options.now ?? new Date()).toISOString();
  const rows = await db
    .prepare(
      `SELECT id FROM property_access_vault
       WHERE status IN ('expired','revoked') AND secret_ciphertext <> ''
         AND purge_after IS NOT NULL AND purge_after <= ?`,
    )
    .bind(now)
    .all<{ id: string }>();
  const eligible = (rows.results ?? []).length;
  if (options.dryRun) return { eligible, purged: 0, dryRun: true };
  for (const row of rows.results ?? []) {
    await db
      .prepare("UPDATE property_access_vault SET secret_ciphertext = '', secret_iv = '', updated_at = ? WHERE id = ?")
      .bind(now, row.id)
      .run();
  }
  return { eligible, purged: eligible, dryRun: false };
}

/**
 * Read-only sensitive-data scan for historical plaintext access notes. It
 * never mutates production rows. Matches common credential phrases only.
 */
export function looksLikeAccessSecret(value: unknown): boolean {
  const raw = typeof value === 'string' ? value : '';
  if (!raw.trim()) return false;
  return /\b(gate|door|alarm|lockbox|keypad|entry|garage|building|front door|back door)\s*(code|pin|password|key)?\s*[:#-]?\s*[A-Za-z0-9*#-]{2,}\b/i.test(raw) ||
    /\b(code|pin|password|passcode)\s*(is|:|=|#)?\s*[A-Za-z0-9*#-]{3,}\b/i.test(raw);
}

export async function scanSensitiveAccessData(
  db: D1Database,
): Promise<Record<string, unknown>> {
  const props = await db
    .prepare("SELECT id, customer_id, access_notes, parking_notes FROM properties WHERE access_notes <> '' OR parking_notes <> ''")
    .all<{ id: string; customer_id: string; access_notes: string; parking_notes: string }>();
  const propertyFindings = (props.results ?? [])
    .filter((row) => looksLikeAccessSecret(row.access_notes) || looksLikeAccessSecret(row.parking_notes))
    .map((row) => ({
      propertyId: row.id,
      customerId: row.customer_id,
      fields: [
        looksLikeAccessSecret(row.access_notes) ? 'access_notes' : '',
        looksLikeAccessSecret(row.parking_notes) ? 'parking_notes' : '',
      ].filter(Boolean),
    }));
  const planRows = await db
    .prepare("SELECT id, customer_id, access_instructions FROM recurring_plans WHERE access_instructions <> ''")
    .all<{ id: string; customer_id: string; access_instructions: string }>()
    .catch(() => ({ results: [] as Array<{ id: string; customer_id: string; access_instructions: string }> }));
  const planFindings = (planRows.results ?? [])
    .filter((row) => looksLikeAccessSecret(row.access_instructions))
    .map((row) => ({ recurringPlanId: row.id, customerId: row.customer_id }));
  const leads = await db
    .prepare("SELECT id, payload_json FROM leads WHERE payload_json LIKE '%access%' LIMIT 500")
    .all<{ id: string; payload_json: string }>()
    .catch(() => ({ results: [] as Array<{ id: string; payload_json: string }> }));
  const leadFindings: Array<{ leadId: string }> = [];
  for (const row of leads.results ?? []) {
    try {
      const payload = JSON.parse(row.payload_json || '{}') as Record<string, unknown>;
      if (
        Object.entries(payload).some(
          ([key, value]) => /access|gate|alarm|door|lockbox/i.test(key) && looksLikeAccessSecret(value),
        )
      ) {
        leadFindings.push({ leadId: row.id });
      }
    } catch {
      // Ignore malformed historical payloads.
    }
  }
  return {
    scannedAt: nowIso(),
    propertyFindings,
    planFindings,
    leadFindings,
    counts: {
      properties: propertyFindings.length,
      recurringPlans: planFindings.length,
      leads: leadFindings.length,
    },
    note: 'Read-only scan. No row was modified. Remediation requires an approved migration/cleanup plan.',
  };
}
