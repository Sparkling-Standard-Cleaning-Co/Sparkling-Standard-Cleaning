// Non-identifying device labels for session/security history.
// Raw user-agent strings are never displayed or stored in this table; only a
// short browser/OS family label is retained.
import type { D1Database } from './d1.ts';
import type { AdminActor } from './operations.ts';

export function deviceLabel(userAgent: unknown): string {
  const raw = typeof userAgent === 'string' ? userAgent : '';
  if (!raw.trim()) return 'Unknown device';
  const browser =
    /Edg\//i.test(raw)
      ? 'Edge'
      : /OPR\//i.test(raw)
        ? 'Opera'
        : /Firefox\//i.test(raw)
          ? 'Firefox'
          : /Chrome\//i.test(raw)
            ? 'Chrome'
            : /Safari\//i.test(raw)
              ? 'Safari'
              : 'Browser';
  const os =
    /iPhone|iPad|iPod/i.test(raw)
      ? 'iOS'
      : /Android/i.test(raw)
        ? 'Android'
        : /Windows/i.test(raw)
          ? 'Windows'
          : /Mac OS X|Macintosh/i.test(raw)
            ? 'macOS'
            : /CrOS/i.test(raw)
              ? 'ChromeOS'
              : /Linux/i.test(raw)
                ? 'Linux'
                : 'Unknown OS';
  return `${browser} on ${os}`;
}

export async function recordSecurityEvent(
  db: D1Database,
  input: {
    adminUserId?: string | null;
    sessionId?: string | null;
    event: string;
    outcome?: 'success' | 'failed' | 'blocked';
    device?: string;
    ipHash?: string | null;
    userAgentHash?: string | null;
    detail?: string;
    createdAt?: string;
  },
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO admin_security_events
       (id, admin_user_id, session_id, event, outcome, device_label, ip_hash, user_agent_hash, detail, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      `asec_${crypto.randomUUID()}`,
      input.adminUserId ?? null,
      input.sessionId ?? null,
      input.event.slice(0, 80),
      input.outcome ?? 'success',
      (input.device ?? '').slice(0, 80),
      input.ipHash ?? null,
      input.userAgentHash ?? null,
      (input.detail ?? '').slice(0, 300),
      input.createdAt ?? new Date().toISOString(),
    )
    .run()
    .catch(() => undefined);
}

function fingerprint(hash: unknown): string {
  const value = typeof hash === 'string' ? hash : '';
  return value ? `${value.slice(0, 12)}…` : '';
}

export async function listAdminSessions(
  db: D1Database,
  actor: AdminActor,
): Promise<Array<Record<string, unknown>>> {
  const owner = actor.role === 'owner';
  const rows = await db
    .prepare(
      `SELECT s.id, s.user_id, s.created_at, s.last_seen_at, s.expires_at, s.revoked_at,
              s.device_label, s.ip_hash, u.display_name, u.email, u.role_id
       FROM admin_sessions s JOIN admin_users u ON u.id = s.user_id
       ${owner ? '' : 'WHERE s.user_id = ?'}
       ORDER BY COALESCE(s.last_seen_at, s.created_at) DESC LIMIT 60`,
    )
    .bind(...(owner ? [] : [actor.id]))
    .all<Record<string, unknown>>()
    .catch(() => ({ results: [] as Array<Record<string, unknown>> }));
  const now = Date.now();
  return (rows.results ?? []).map((row) => {
    const expires = Date.parse(String(row.expires_at ?? ''));
    return {
      id: row.id,
      adminUserId: row.user_id,
      adminName: row.display_name ?? '',
      adminEmail: owner ? row.email ?? '' : '',
      role: row.role_id,
      device: row.device_label || 'Unknown device',
      networkFingerprint: fingerprint(row.ip_hash),
      createdAt: row.created_at,
      lastSeenAt: row.last_seen_at,
      expiresAt: row.expires_at,
      revokedAt: row.revoked_at,
      current: row.id === actor.sessionId,
      active: !row.revoked_at && Number.isFinite(expires) && expires > now,
    };
  });
}

export async function listAdminSecurityEvents(
  db: D1Database,
  actor: AdminActor,
  limit = 60,
): Promise<Array<Record<string, unknown>>> {
  const owner = actor.role === 'owner';
  const capped = Math.max(1, Math.min(200, Math.round(limit)));
  const rows = await db
    .prepare(
      `SELECT e.id, e.admin_user_id, e.session_id, e.event, e.outcome, e.device_label,
              e.detail, e.created_at, u.display_name
       FROM admin_security_events e
       LEFT JOIN admin_users u ON u.id = e.admin_user_id
       ${owner ? '' : 'WHERE e.admin_user_id = ?'}
       ORDER BY e.created_at DESC LIMIT ?`,
    )
    .bind(...(owner ? [capped] : [actor.id, capped]))
    .all<Record<string, unknown>>()
    .catch(() => ({ results: [] as Array<Record<string, unknown>> }));
  return (rows.results ?? []).map((row) => ({
    id: row.id,
    adminUserId: row.admin_user_id,
    adminName: row.display_name ?? 'System',
    sessionId: row.session_id,
    event: row.event,
    outcome: row.outcome,
    device: row.device_label || '',
    detail: row.detail || '',
    createdAt: row.created_at,
  }));
}
