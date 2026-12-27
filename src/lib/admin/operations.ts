import {
  hashPassword,
  hashToken,
  passwordProblem,
  randomToken,
  verifyPassword,
} from './auth.ts';
import type { D1Database } from './d1.ts';
import { requestedBranchView } from './branch-view.ts';
import { deviceLabel, recordSecurityEvent } from './security.ts';

export const OPS_COOKIE = '__Host-ss_ops';
export const LEGACY_OPS_COOKIE = 'ss_ops';
export const OPS_SESSION_SECONDS = 8 * 60 * 60;
export const STEP_UP_SECONDS = 10 * 60;

export interface AdminPermission {
  permission: string;
}

export interface AdminActor {
  id: string;
  email: string;
  name: string;
  role: string;
  branchId: string | null;
  csrf: string;
  permissions: string[];
  mfaEnabled: boolean;
  mfaMethod?: 'totp' | 'email';
  sessionId?: string;
  stepUpAt?: string | null;
}

export class AdminAuthError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

function nowIso(): string {
  return new Date().toISOString();
}

export function cookie(request: Request, name: string): string {
  const header = request.headers.get('Cookie') ?? '';
  for (const part of header.split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return rest.join('=');
  }
  return '';
}

export function sessionCookie(token: string, _request?: Request): string {
  return `${OPS_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${OPS_SESSION_SECONDS}`;
}

export function expiredSessionCookie(_request?: Request): string {
  return `${OPS_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;
}

/**
 * Extracts the administrator session token. The hardened `__Host-ss_ops`
 * cookie is authoritative. The legacy `ss_ops` name is accepted only on
 * non-production hosts (local development/tests) so existing local sessions do
 * not block verification; production hosts always require the hardened name.
 */
export function opsSessionToken(request: Request): string {
  const hardened = cookie(request, OPS_COOKIE);
  if (hardened) return hardened;
  const host = new URL(request.url).hostname.toLowerCase();
  const productionHost = host === 'sparkling-standard.com' || host === 'www.sparkling-standard.com';
  return productionHost ? '' : cookie(request, LEGACY_OPS_COOKIE);
}

/** Validates Origin/Referer/Fetch-Metadata when a browser supplies them. */
export function requestOriginAllowed(request: Request): boolean {
  const requestUrl = new URL(request.url);
  const origin = request.headers.get('Origin');
  if (origin) {
    try {
      return new URL(origin).origin === requestUrl.origin;
    } catch {
      return false;
    }
  }
  const referer = request.headers.get('Referer');
  if (referer) {
    try {
      return new URL(referer).origin === requestUrl.origin;
    } catch {
      return false;
    }
  }
  const fetchSite = request.headers.get('Sec-Fetch-Site');
  if (fetchSite) return fetchSite === 'same-origin' || fetchSite === 'none';
  // Non-browser callers (monitoring, scripts) that supply no browser origin
  // metadata are allowed; browser cross-site requests always include Origin or
  // Sec-Fetch-Site. Admin writes additionally require the CSRF token.
  return true;
}

export async function setupRequired(db: D1Database): Promise<boolean> {
  const row = await db.prepare('SELECT COUNT(*) AS count FROM admin_users').first<{ count: number }>();
  return Number(row?.count ?? 0) === 0;
}

export async function enrollOwner(
  db: D1Database,
  input: { email: string; name: string; password: string },
): Promise<{ id: string; email: string; name: string; role: string }> {
  const problem = passwordProblem(input.password);
  if (problem) throw new AdminAuthError(400, problem);
  const hash = await hashPassword(input.password);
  const id = `admin_${crypto.randomUUID()}`;
  const email = input.email.trim().toLowerCase();
  await db
    .prepare(
      `INSERT INTO admin_users (id, role_id, email, password_hash, display_name, status)
       VALUES (?, 'owner', ?, ?, ?, 'active')`,
    )
    .bind(id, email, hash, input.name.trim() || 'Owner')
    .run();
  await audit(db, {
    actorUserId: id,
    action: 'admin.owner_enrolled',
    entityType: 'admin_user',
    entityId: id,
    detail: 'first-run owner enrollment',
  });
  return { id, email, name: input.name.trim() || 'Owner', role: 'owner' };
}

export async function authenticate(
  db: D1Database,
  emailInput: string,
  password: string,
): Promise<{ id: string; email: string; name: string; role: string; branchId: string | null; mfaEnabled: boolean; mfaMethod: 'totp' | 'email' } | null> {
  const email = emailInput.trim().toLowerCase();
  const user = await db
    .prepare(
      `SELECT u.id, u.email, u.display_name, u.password_hash, u.status, u.role_id, u.branch_id,
              u.mfa_enabled, u.mfa_method, r.name AS role_name
       FROM admin_users u JOIN admin_roles r ON r.id = u.role_id
       WHERE u.email = ? LIMIT 1`,
    )
    .bind(email)
    .first<{
      id: string;
      email: string;
      display_name: string;
      password_hash: string;
      status: string;
      role_id: string;
      branch_id: string | null;
      mfa_enabled: number;
      mfa_method: string | null;
      role_name: string;
    }>();
  if (!user || user.status !== 'active') return null;
  if (!(await verifyPassword(password, user.password_hash))) return null;
  await db.prepare('UPDATE admin_users SET last_login_at = ? WHERE id = ?').bind(nowIso(), user.id).run();
  return {
    id: user.id,
    email: user.email,
    name: user.display_name,
    role: user.role_id,
    branchId: user.branch_id ?? null,
    mfaEnabled: Number(user.mfa_enabled) === 1,
    mfaMethod: user.mfa_method === 'email' ? 'email' : 'totp',
  };
}

export async function createOpsSession(
  db: D1Database,
  userId: string,
  request: Request,
  options: { stepUpAt?: string } = {},
): Promise<{ token: string; csrf: string; expiresAt: string }> {
  const token = randomToken(32);
  const tokenHash = await hashToken(token);
  const csrf = randomToken(24);
  const expiresAt = new Date(Date.now() + OPS_SESSION_SECONDS * 1000).toISOString();
  const ip = request.headers.get('CF-Connecting-IP') ?? '';
  const userAgent = request.headers.get('User-Agent') ?? '';
  const ipHash = ip ? await hashToken(ip) : null;
  const userAgentHash = userAgent ? await hashToken(userAgent) : null;
  const sessionId = `sess_${crypto.randomUUID()}`;
  await db
    .prepare(
      `INSERT INTO admin_sessions
       (id, user_id, token_hash, csrf_token, ip_hash, user_agent_hash, expires_at, step_up_at, device_label)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      sessionId,
      userId,
      tokenHash,
      csrf,
      ipHash,
      userAgentHash,
      expiresAt,
      options.stepUpAt ?? null,
      deviceLabel(userAgent),
    )
    .run();
  await recordSecurityEvent(db, {
    adminUserId: userId,
    sessionId,
    event: options.stepUpAt ? 'session_created_step_up' : 'session_created',
    outcome: 'success',
    device: deviceLabel(userAgent),
    ipHash,
    userAgentHash,
  });
  return { token, csrf, expiresAt };
}

export async function readOpsActor(db: D1Database, request: Request): Promise<AdminActor | null> {
  const token = opsSessionToken(request);
  if (!token) return null;
  const tokenHash = await hashToken(token);
  const row = await db
    .prepare(
      `SELECT s.id AS session_id, s.csrf_token, s.expires_at, s.revoked_at, s.step_up_at,
              u.id, u.email, u.display_name, u.status, u.role_id, u.branch_id, u.mfa_enabled, u.mfa_method
       FROM admin_sessions s JOIN admin_users u ON u.id = s.user_id
       WHERE s.token_hash = ? LIMIT 1`,
    )
    .bind(tokenHash)
    .first<{
      session_id: string;
      csrf_token: string;
      expires_at: string;
      revoked_at: string | null;
      step_up_at: string | null;
      id: string;
      email: string;
      display_name: string;
      status: string;
      role_id: string;
      branch_id: string | null;
      mfa_enabled: number;
      mfa_method: string | null;
    }>();
  if (!row || row.revoked_at || row.status !== 'active') return null;
  if (Date.parse(row.expires_at) <= Date.now()) {
    await db.prepare('DELETE FROM admin_sessions WHERE id = ?').bind(row.session_id).run();
    return null;
  }
  const perms = await db
    .prepare('SELECT permission FROM admin_role_permissions WHERE role_id = ?')
    .bind(row.role_id)
    .all<AdminPermission>();
  const permissions = (perms.results ?? []).map((entry) => entry.permission);
  const now = nowIso();
  await db
    .prepare(
      `UPDATE admin_sessions SET last_seen_at = ?
       WHERE id = ? AND (last_seen_at IS NULL OR last_seen_at < ?)`,
    )
    .bind(now, row.session_id, new Date(Date.now() - 5 * 60_000).toISOString())
    .run()
    .catch(() => undefined);
  return {
    id: row.id,
    email: row.email,
    name: row.display_name,
    role: row.role_id,
    branchId: row.branch_id ?? (row.role_id === 'owner' ? requestedBranchView(request) : null),
    csrf: row.csrf_token,
    permissions,
    mfaEnabled: Number(row.mfa_enabled) === 1,
    mfaMethod: row.mfa_method === 'email' ? 'email' : 'totp',
    sessionId: row.session_id,
    stepUpAt: row.step_up_at,
  };
}

export function requireStepUp(actor: AdminActor): void {
  if (!actor.mfaEnabled) return;
  const verifiedAt = actor.stepUpAt ? Date.parse(actor.stepUpAt) : Number.NaN;
  if (!Number.isFinite(verifiedAt) || Date.now() - verifiedAt > STEP_UP_SECONDS * 1000) {
    throw new AdminAuthError(403, 'mfa_step_up_required');
  }
}

export async function markSessionStepUp(
  db: D1Database,
  sessionId: string,
  userId: string,
): Promise<void> {
  await db
    .prepare('UPDATE admin_sessions SET step_up_at = ? WHERE id = ? AND user_id = ?')
    .bind(new Date().toISOString(), sessionId, userId)
    .run();
}

export async function requireActor(
  db: D1Database,
  request: Request,
  permission?: string,
): Promise<AdminActor> {
  const actor = await readOpsActor(db, request);
  if (!actor) throw new AdminAuthError(401, 'unauthorized');
  if (actor.role === 'cleaner' && isAdminConsolePath(request)) {
    throw new AdminAuthError(403, 'forbidden');
  }
  if (permission && actor.role !== 'owner' && !actor.permissions.includes(permission)) {
    throw new AdminAuthError(403, 'forbidden');
  }
  return actor;
}

function isAdminConsolePath(request: Request): boolean {
  const path = new URL(request.url).pathname;
  // The shared auth endpoint is the employee portal's sign-in/session/logout
  // surface. Everything else under /api/admin is an owner/manager/finance API.
  return (
    path.startsWith('/api/admin/') &&
    path !== '/api/admin/auth' &&
    !path.startsWith('/api/admin/auth/')
  );
}

export function requireCsrf(request: Request, actor: AdminActor): void {
  if (!requestOriginAllowed(request)) throw new AdminAuthError(403, 'origin_rejected');
  const provided = request.headers.get('X-CSRF-Token') ?? '';
  if (!provided || provided !== actor.csrf) throw new AdminAuthError(403, 'csrf_failed');
}

export async function revokeSession(db: D1Database, request: Request): Promise<void> {
  const token = opsSessionToken(request);
  if (!token) return;
  const tokenHash = await hashToken(token);
  const row = await db
    .prepare('SELECT id, user_id, device_label, ip_hash, user_agent_hash FROM admin_sessions WHERE token_hash = ? LIMIT 1')
    .bind(tokenHash)
    .first<{ id: string; user_id: string; device_label: string | null; ip_hash: string | null; user_agent_hash: string | null }>()
    .catch(() => null);
  if (row) {
    await recordSecurityEvent(db, {
      adminUserId: row.user_id,
      sessionId: row.id,
      event: 'session_signed_out',
      outcome: 'success',
      device: row.device_label ?? '',
      ipHash: row.ip_hash,
      userAgentHash: row.user_agent_hash,
    });
  }
  await db.prepare('DELETE FROM admin_sessions WHERE token_hash = ?').bind(tokenHash).run();
}

export async function rateLimit(
  db: D1Database,
  key: string,
  limit: number,
  windowMinutes: number,
  blockMinutes: number,
): Promise<boolean> {
  const now = Date.now();
  const row = await db
    .prepare('SELECT attempts, window_started_at, blocked_until FROM admin_rate_limits WHERE scope_key = ?')
    .bind(key)
    .first<{ attempts: number; window_started_at: string; blocked_until: string | null }>();
  if (row?.blocked_until && Date.parse(row.blocked_until) > now) return false;
  const windowStart = row ? Date.parse(row.window_started_at) : 0;
  const attempts = !row || now - windowStart > windowMinutes * 60_000 ? 1 : Number(row.attempts) + 1;
  const startedAt = !row || now - windowStart > windowMinutes * 60_000 ? new Date(now).toISOString() : row.window_started_at;
  const blockedUntil =
    attempts > limit ? new Date(now + blockMinutes * 60_000).toISOString() : null;
  await db
    .prepare(
      `INSERT INTO admin_rate_limits (scope_key, attempts, window_started_at, blocked_until, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(scope_key) DO UPDATE SET
         attempts = excluded.attempts,
         window_started_at = excluded.window_started_at,
         blocked_until = excluded.blocked_until,
         updated_at = excluded.updated_at`,
    )
    .bind(key, attempts, startedAt, blockedUntil, new Date(now).toISOString())
    .run();
  return attempts <= limit;
}

export async function audit(
  db: D1Database,
  input: {
    actorUserId: string | null;
    action: string;
    entityType?: string;
    entityId?: string;
    success?: boolean;
    detail?: string;
    ipHash?: string | null;
  },
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO admin_audit
       (id, actor_user_id, action, entity_type, entity_id, success, detail_json, ip_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      `audit_${crypto.randomUUID()}`,
      input.actorUserId,
      input.action,
      input.entityType ?? '',
      input.entityId ?? '',
      input.success === false ? 0 : 1,
      JSON.stringify({ detail: input.detail ?? '' }),
      input.ipHash ?? null,
    )
    .run();
}

export async function auditFromRequest(
  db: D1Database,
  request: Request,
  actor: AdminActor | null,
  action: string,
  detail = '',
): Promise<void> {
  const ip = request.headers.get('CF-Connecting-IP') ?? '';
  await audit(db, {
    actorUserId: actor?.id ?? null,
    action,
    detail,
    ipHash: ip ? await hashToken(ip) : null,
    success: true,
  }).catch(() => undefined);
}
