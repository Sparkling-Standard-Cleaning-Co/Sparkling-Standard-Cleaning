import type { D1Database } from './d1.ts';
import { AdminAuthError, audit, type AdminActor } from './operations.ts';

/**
 * A resolved/dismissed alert stays closed while the underlying records are no
 * newer than the resolution. A genuinely new record after the resolution
 * reopens it, so suppression is persistent without hiding a new incident.
 */
export function alertResolutionSuppresses(
  state: Pick<OperationalAlertState, 'status' | 'last_seen_at'> | undefined,
  lastSeen: string | null,
): boolean {
  if (!state || (state.status !== 'resolved' && state.status !== 'dismissed')) return false;
  if (!lastSeen || !state.last_seen_at) return true;
  const current = Date.parse(lastSeen);
  const resolved = Date.parse(state.last_seen_at);
  if (!Number.isFinite(current) || !Number.isFinite(resolved)) return true;
  return current <= resolved;
}

export type OperationalAlertAction =
  | 'acknowledge'
  | 'investigate'
  | 'resolve'
  | 'dismiss'
  | 'reopen';

export interface OperationalAlertState {
  alert_key: string;
  status: 'new' | 'investigating' | 'acknowledged' | 'resolved' | 'dismissed';
  acknowledged_at: string | null;
  resolved_at: string | null;
  resolution_note: string;
  dismissed_at: string | null;
  updated_at: string;
  last_seen_at: string | null;
}

export const ALERT_ACK_ESCALATION_HOURS = 24;

export function alertEscalation(
  state: Pick<OperationalAlertState, 'status' | 'acknowledged_at' | 'last_seen_at'> | undefined,
  nowMs = Date.now(),
): { escalated: boolean; staleHours: number | null; reason: string } {
  if (!state || !['acknowledged', 'investigating'].includes(state.status)) {
    return { escalated: false, staleHours: null, reason: '' };
  }
  const acknowledged = state.acknowledged_at ? Date.parse(state.acknowledged_at) : Number.NaN;
  if (!Number.isFinite(acknowledged)) {
    return { escalated: true, staleHours: null, reason: 'Acknowledged without a recorded time — review ownership and status.' };
  }
  const hours = Math.max(0, Math.round(((nowMs - acknowledged) / 3_600_000) * 10) / 10);
  if (hours < ALERT_ACK_ESCALATION_HOURS) return { escalated: false, staleHours: hours, reason: '' };
  return {
    escalated: true,
    staleHours: hours,
    reason: `Acknowledged ${hours}h ago without resolution (auto-escalates after ${ALERT_ACK_ESCALATION_HOURS}h). Re-verify the condition or resolve with a note.`,
  };
}

export function incidentOwner(alertKey: string, kind: string): { role: string; label: string } {
  if (/^finance\.|^payments\.|^checkout\./.test(alertKey) || kind === 'payment' || kind === 'finance') {
    return { role: 'finance', label: 'Finance administrator' };
  }
  if (/recurring|booking|availability|worker/.test(alertKey) || /booking|recurring|worker|schedule/.test(kind)) {
    return { role: 'operations', label: 'Owner / operations' };
  }
  if (/lead|inquiry|communication|notification/.test(alertKey) || /lead|communication|notification/.test(kind)) {
    return { role: 'sales', label: 'Owner / customer service' };
  }
  return { role: 'owner', label: 'Owner' };
}

const STATUS_BY_ACTION: Record<OperationalAlertAction, OperationalAlertState['status']> = {
  acknowledge: 'acknowledged',
  investigate: 'investigating',
  resolve: 'resolved',
  dismiss: 'dismissed',
  reopen: 'new',
};

export async function readAlertStates(
  db: D1Database,
  keys: string[],
): Promise<Map<string, OperationalAlertState>> {
  if (keys.length === 0) return new Map();
  const placeholders = keys.map(() => '?').join(',');
  const rows = await db
    .prepare(
      `SELECT alert_key, status, acknowledged_at, resolved_at, resolution_note, dismissed_at, updated_at, last_seen_at
       FROM operational_alerts WHERE alert_key IN (${placeholders})`,
    )
    .bind(...keys)
    .all<OperationalAlertState>()
    .catch(() => ({ results: [] as OperationalAlertState[] }));
  return new Map((rows.results ?? []).map((row) => [row.alert_key, row]));
}

export async function applyAlertAction(
  db: D1Database,
  actor: AdminActor,
  input: { alertKey: string; action: OperationalAlertAction; note?: string; title?: string; kind?: string },
): Promise<OperationalAlertState> {
  const alertKey = input.alertKey.trim().slice(0, 160);
  if (!alertKey) throw new AdminAuthError(400, 'alert_key_required');
  if (input.action === 'dismiss' && actor.role !== 'owner') {
    throw new AdminAuthError(403, 'owner_required');
  }
  const status = STATUS_BY_ACTION[input.action];
  if (!status) throw new AdminAuthError(400, 'alert_action_invalid');
  const now = new Date().toISOString();
  const note = String(input.note ?? '').trim().slice(0, 1000);
  if (input.action === 'resolve' && !note) {
    throw new AdminAuthError(400, 'resolution_note_required');
  }
  await db
    .prepare(
      `INSERT INTO operational_alerts
       (id, alert_key, kind, status, title, first_seen_at, last_seen_at, updated_at,
        acknowledged_at, acknowledged_by_admin_user_id, resolved_at, resolved_by_admin_user_id,
        resolution_note, dismissed_at, dismissed_by_admin_user_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(alert_key) DO UPDATE SET
         status = excluded.status,
         title = CASE WHEN excluded.title <> '' THEN excluded.title ELSE operational_alerts.title END,
         kind = CASE WHEN excluded.kind <> '' THEN excluded.kind ELSE operational_alerts.kind END,
         last_seen_at = excluded.last_seen_at,
         updated_at = excluded.updated_at,
         acknowledged_at = CASE WHEN excluded.status IN ('acknowledged','investigating')
           THEN excluded.acknowledged_at ELSE operational_alerts.acknowledged_at END,
         acknowledged_by_admin_user_id = CASE WHEN excluded.status IN ('acknowledged','investigating')
           THEN excluded.acknowledged_by_admin_user_id ELSE operational_alerts.acknowledged_by_admin_user_id END,
         resolved_at = CASE WHEN excluded.status = 'resolved' THEN excluded.resolved_at ELSE NULL END,
         resolved_by_admin_user_id = CASE WHEN excluded.status = 'resolved'
           THEN excluded.resolved_by_admin_user_id ELSE NULL END,
         resolution_note = CASE WHEN excluded.status = 'resolved' THEN excluded.resolution_note ELSE '' END,
         dismissed_at = CASE WHEN excluded.status = 'dismissed' THEN excluded.dismissed_at ELSE NULL END,
         dismissed_by_admin_user_id = CASE WHEN excluded.status = 'dismissed'
           THEN excluded.dismissed_by_admin_user_id ELSE NULL END`,
    )
    .bind(
      `alert_${crypto.randomUUID()}`,
      alertKey,
      String(input.kind ?? '').slice(0, 80),
      status,
      String(input.title ?? '').slice(0, 240),
      now,
      now,
      now,
      status === 'acknowledged' || status === 'investigating' ? now : null,
      status === 'acknowledged' || status === 'investigating' ? actor.id : null,
      status === 'resolved' ? now : null,
      status === 'resolved' ? actor.id : null,
      status === 'resolved' ? note : '',
      status === 'dismissed' ? now : null,
      status === 'dismissed' ? actor.id : null,
    )
    .run();
  await audit(db, {
    actorUserId: actor.id,
    action: `operations.alert_${input.action}`,
    entityType: 'operational_alert',
    entityId: alertKey,
    detail: note,
  });
  const states = await readAlertStates(db, [alertKey]);
  return (
    states.get(alertKey) ?? {
      alert_key: alertKey,
      status,
      acknowledged_at: null,
      resolved_at: null,
      resolution_note: note,
      dismissed_at: null,
      updated_at: now,
      last_seen_at: now,
    }
  );
}
