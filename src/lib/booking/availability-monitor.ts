/**
 * Customer-facing booking-availability monitoring.
 *
 * A single failed availability lookup is not an incident. Sustained failures
 * open one operational alert, notify the admin/owner departments once per
 * window, and resolve automatically after a successful availability response.
 * No customer data, address, calendar event or credential is recorded here.
 */
import {
  readCommunicationSettings,
  sendOperationalNotification,
  type CommunicationEnv,
  type OperationalNotificationInput,
} from '../admin/communications.ts';
import type { D1Database } from '../admin/d1.ts';

const ALERT_KIND = 'booking_availability';
const FAILURE_WINDOW_MINUTES = 15;
const NOTIFICATION_DEDUPE_MINUTES = 30;

export type AvailabilityFailureCategory =
  | 'calendar_not_configured'
  | 'calendar_unavailable'
  | 'auth_failed'
  | 'travel_origin_not_configured'
  | 'booking_store_not_configured'
  | 'crew_unavailable'
  | 'travel_unavailable'
  | 'internal_error'
  | 'monitor_endpoint_failure'
  | 'availability_timeout'
  | 'availability_unavailable';

const SYSTEMIC_REASONS = new Set<string>([
  'calendar_not_configured',
  'calendar_unavailable',
  'auth_failed',
  'travel_origin_not_configured',
  'booking_store_not_configured',
  'crew_unavailable',
  'travel_unavailable',
  'internal_error',
  'monitor_endpoint_failure',
  'availability_timeout',
  'availability_unavailable',
]);

export function availabilityFailureCategory(reason: string): AvailabilityFailureCategory | null {
  return SYSTEMIC_REASONS.has(reason) ? (reason as AvailabilityFailureCategory) : null;
}

interface AlertDetail {
  workflow?: string;
  branch?: string;
  category?: AvailabilityFailureCategory | string;
  count?: number;
  first_seen_at?: string;
  last_seen_at?: string;
  window_started_at?: string;
  active?: boolean | number;
  last_notified_at?: string;
  recovery_notified_at?: string;
  recovered_at?: string;
}

export interface AvailabilityAlertRecord {
  alert_key: string;
  status: 'new' | 'investigating' | 'acknowledged' | 'resolved' | 'dismissed';
  severity: string;
  title: string;
  explanation: string;
  root_cause: string;
  recommendation: string;
  detail: AlertDetail;
  first_seen_at: string;
  last_seen_at: string;
  acknowledged_at: string | null;
  resolved_at: string | null;
  resolution_note: string;
  dismissed_at: string | null;
  updated_at: string;
}

type NotifyFn = (
  db: D1Database | null,
  env: CommunicationEnv,
  input: OperationalNotificationInput,
) => Promise<{ sent: number; failed: number; suppressed: number; recipients: string[] }>;

const defaultNotify: NotifyFn = (db, env, input) => sendOperationalNotification(db, env, input);

function parseDetail(value: unknown): AlertDetail {
  try {
    const parsed = JSON.parse(String(value ?? '{}')) as AlertDetail;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function branchLabel(branchId: string): string {
  return branchId === 'branch_tampa' ? 'Tampa Bay' : 'Pensacola';
}

function alertKey(branchId: string): string {
  return `booking.availability.${branchId}`;
}

function alertCopy(branchId: string, category: AvailabilityFailureCategory): {
  title: string;
  explanation: string;
  rootCause: string;
  recommendation: string;
} {
  const explanations: Record<AvailabilityFailureCategory, string> = {
    calendar_not_configured:
      'The branch booking calendar is not configured, so customers cannot retrieve live appointment times.',
    calendar_unavailable:
      'The booking calendar could not be read. This can be temporary, but customers cannot confirm a live slot while it persists.',
    auth_failed:
      'The Google Calendar authorization failed. The bookings calendar must be reconnected before live availability can return.',
    travel_origin_not_configured:
      'The private travel origin is missing, so the scheduler cannot verify travel to customer addresses.',
    booking_store_not_configured:
      'The booking hold store is unavailable, so customers cannot reserve an available time safely.',
    crew_unavailable:
      'No bookable cleaning crew could be established for the requested schedule.',
    travel_unavailable:
      'Travel time to or from a scheduled job could not be verified, so the scheduler cannot safely offer every affected start time.',
    internal_error:
      'The residential availability service raised an internal error while serving a customer request.',
    monitor_endpoint_failure:
      'The scheduled booking-health endpoint itself failed authentication, timed out or returned an unexpected response, so the probe could not verify customer availability.',
    availability_timeout:
      'A customer availability request exceeded the safe processing window, so the calendar may appear unavailable even though the service eventually responds.',
    availability_unavailable:
      'The residential availability service could not confirm live times for a customer.',
  };
  return {
    title: `Residential booking availability failing - ${branchLabel(branchId)}`,
    explanation: `${explanations[category]} Scheduled health probes and sustained customer failures are recorded here; isolated customer retries are not treated as an incident.`,
    rootCause: category,
    recommendation:
      category === 'auth_failed'
        ? 'Open Admin -> Branches & Launch / Communications, reauthorize the Google bookings calendar, then retry availability.'
        : category === 'travel_origin_not_configured'
          ? 'Configure the private travel origin in Cloudflare and retry availability.'
          : category === 'booking_store_not_configured'
            ? 'Check the booking payment/ledger bucket binding in Cloudflare before accepting reservations.'
            : 'Check the booking calendar, hold store and deploy health; then retry from the public estimator. Do not create a booking until live times return.',
  };
}

async function updateDetail(
  db: D1Database,
  key: string,
  detail: AlertDetail,
): Promise<void> {
  await db
    .prepare(
      `UPDATE operational_alerts
       SET detail_json = ?, last_seen_at = ?, updated_at = ?
       WHERE alert_key = ?`,
    )
    .bind(
      JSON.stringify(detail),
      detail.last_seen_at ?? new Date().toISOString(),
      new Date().toISOString(),
      key,
    )
    .run();
}

/**
 * Records one customer-facing availability failure and alerts only after the
 * configured failure threshold is reached inside the rolling window.
 */
export async function recordAvailabilityFailure(
  db: D1Database | null,
  env: CommunicationEnv,
  input: {
    branchId: string;
    category: AvailabilityFailureCategory;
    workflow?: string;
    /** A scheduled probe is already a sustained health signal, not one customer retry. */
    immediate?: boolean;
    /** Override the default 30-minute email dedupe window. */
    notificationDedupeMinutes?: number;
    now?: Date;
    notify?: NotifyFn;
  },
): Promise<{ count: number; alerted: boolean; active: boolean }> {
  if (!db) return { count: 0, alerted: false, active: false };
  const nowDate = input.now ?? new Date();
  const now = nowDate.toISOString();
  const key = alertKey(input.branchId);
  const existing = await db
    .prepare(
      `SELECT status, detail_json, first_seen_at, last_seen_at
       FROM operational_alerts WHERE alert_key = ? LIMIT 1`,
    )
    .bind(key)
    .first<{
      status: AvailabilityAlertRecord['status'];
      detail_json: string;
      first_seen_at: string;
      last_seen_at: string;
    }>()
    .catch(() => null);
  const previous = parseDetail(existing?.detail_json);
  const previousLast = Date.parse(previous.last_seen_at ?? existing?.last_seen_at ?? '');
  const windowCutoff = nowDate.getTime() - FAILURE_WINDOW_MINUTES * 60_000;
  const resetWindow =
    !Number.isFinite(previousLast) ||
    previousLast < windowCutoff ||
    existing?.status === 'resolved' ||
    existing?.status === 'dismissed';
  const reopened = resetWindow;
  const count = resetWindow ? 1 : Math.max(0, Number(previous.count) || 0) + 1;
  const firstSeen = resetWindow ? now : previous.first_seen_at ?? existing?.first_seen_at ?? now;
  const detail: AlertDetail = {
    workflow: input.workflow ?? 'residential_booking',
    branch: input.branchId,
    category: input.category,
    count,
    first_seen_at: firstSeen,
    last_seen_at: now,
    window_started_at: resetWindow ? now : previous.window_started_at ?? firstSeen,
    active: true,
    ...(!reopened && previous.last_notified_at ? { last_notified_at: previous.last_notified_at } : {}),
  };
  const copy = alertCopy(input.branchId, input.category);
  const status =
    existing && !reopened && ['acknowledged', 'investigating'].includes(existing.status)
      ? existing.status
      : 'new';
  if (existing) {
    await db
      .prepare(
        `UPDATE operational_alerts
         SET kind = ?, severity = 'high', status = ?, title = ?, explanation = ?,
             root_cause = ?, recommendation = ?, detail_json = ?,
             first_seen_at = ?, last_seen_at = ?, updated_at = ?,
             resolved_at = CASE WHEN ? = 1 THEN NULL ELSE resolved_at END,
             resolved_by_admin_user_id = CASE WHEN ? = 1 THEN NULL ELSE resolved_by_admin_user_id END,
             resolution_note = CASE WHEN ? = 1 THEN '' ELSE resolution_note END,
             dismissed_at = CASE WHEN ? = 1 THEN NULL ELSE dismissed_at END,
             dismissed_by_admin_user_id = CASE WHEN ? = 1 THEN NULL ELSE dismissed_by_admin_user_id END
         WHERE alert_key = ?`,
      )
      .bind(
        ALERT_KIND,
        status,
        copy.title,
        copy.explanation,
        copy.rootCause,
        copy.recommendation,
        JSON.stringify(detail),
        firstSeen,
        now,
        now,
        reopened ? 1 : 0,
        reopened ? 1 : 0,
        reopened ? 1 : 0,
        reopened ? 1 : 0,
        reopened ? 1 : 0,
        key,
      )
      .run();
  } else {
    await db
      .prepare(
        `INSERT INTO operational_alerts
         (id, alert_key, kind, severity, status, title, explanation, root_cause,
          recommendation, detail_json, first_seen_at, last_seen_at, created_at, updated_at)
         VALUES (?, ?, ?, 'high', 'new', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        `alert_${crypto.randomUUID()}`,
        key,
        ALERT_KIND,
        copy.title,
        copy.explanation,
        copy.rootCause,
        copy.recommendation,
        JSON.stringify(detail),
        firstSeen,
        now,
        now,
        now,
      )
      .run();
  }

  const settings = await readCommunicationSettings(db).catch(() => null);
  const threshold = Math.max(2, Number(settings?.settings.alerts.failureThreshold) || 3);
  const lastNotified = Date.parse(detail.last_notified_at ?? '');
  const dedupeMinutes = Math.max(
    0,
    Number(input.notificationDedupeMinutes) || NOTIFICATION_DEDUPE_MINUTES,
  );
  const notifiedRecently =
    Number.isFinite(lastNotified) &&
    nowDate.getTime() - lastNotified < dedupeMinutes * 60_000;
  let alerted = false;
  if ((count >= threshold || input.immediate === true) && !notifiedRecently) {
    const notify = input.notify ?? defaultNotify;
    try {
      const result = await notify(db, env, {
        eventKey: 'critical_operational_failure',
        subject: `CRITICAL: Residential booking availability failing - ${branchLabel(input.branchId)}`,
        text: [
          `Workflow: ${detail.workflow}`,
          `Branch: ${branchLabel(input.branchId)}`,
          `Failure category: ${input.category}`,
          `First observed: ${firstSeen}`,
          `Most recent: ${now}`,
          `Observed failures: ${count}`,
          'Status: ACTIVE - customers may be unable to retrieve or reserve appointment times.',
          '',
          copy.recommendation,
          '',
          'This notice is deduplicated. A recovery notice will be sent after a successful availability check.',
          '',
          'Sparkling Standard Operations',
        ].join('\n'),
        relatedType: 'operational_alert',
        relatedId: key,
        branchId: input.branchId,
        idempotencyKey: `booking-availability-${input.branchId}-${firstSeen}-${Math.floor(nowDate.getTime() / 3_600_000)}`,
      });
      alerted = result.sent > 0 || result.failed > 0;
      if (alerted) {
        const updated: AlertDetail = { ...detail, last_notified_at: now };
        await updateDetail(db, key, updated);
      }
    } catch (error) {
      console.error('[booking-availability] notification_failed', {
        name: error instanceof Error ? error.name : 'unknown',
      });
    }
  }
  return { count, alerted, active: true };
}

/** Resolves an active availability incident after a successful customer lookup. */
export async function recordAvailabilitySuccess(
  db: D1Database | null,
  env: CommunicationEnv,
  input: {
    branchId: string;
    now?: Date;
    notify?: NotifyFn;
  },
): Promise<boolean> {
  if (!db) return false;
  const key = alertKey(input.branchId);
  const existing = await db
    .prepare(
      `SELECT status, detail_json, first_seen_at, last_seen_at, title
       FROM operational_alerts WHERE alert_key = ? LIMIT 1`,
    )
    .bind(key)
    .first<{
      status: AvailabilityAlertRecord['status'];
      detail_json: string;
      first_seen_at: string;
      last_seen_at: string;
      title: string;
    }>()
    .catch(() => null);
  if (!existing || existing.status === 'resolved' || existing.status === 'dismissed') return false;
  const detail = parseDetail(existing.detail_json);
  const nowDate = input.now ?? new Date();
  const now = nowDate.toISOString();
  const count = Math.max(0, Number(detail.count) || 0);
  const recovered: AlertDetail = {
    ...detail,
    active: false,
    recovered_at: now,
  };
  await db
    .prepare(
      `UPDATE operational_alerts
       SET status = 'resolved', resolved_at = ?, resolution_note = ?,
           detail_json = ?, updated_at = ?
       WHERE alert_key = ?`,
    )
    .bind(
      now,
      `Availability recovered automatically after ${count} recorded failure(s). Verify the public estimator before considering the incident closed.`,
      JSON.stringify(recovered),
      now,
      key,
    )
    .run();
  if (detail.last_notified_at && !detail.recovery_notified_at) {
    const notify = input.notify ?? defaultNotify;
    try {
      const result = await notify(db, env, {
        eventKey: 'critical_operational_failure',
        subject: `RECOVERED: Residential booking availability restored - ${branchLabel(input.branchId)}`,
        text: [
          `Workflow: ${detail.workflow ?? 'residential_booking'}`,
          `Branch: ${branchLabel(input.branchId)}`,
          `Recovered at: ${now}`,
          `Recorded failure count: ${count}`,
          `First observed: ${detail.first_seen_at ?? existing.first_seen_at}`,
          'Status: RECOVERED - a customer availability lookup succeeded.',
          '',
          'Verify a real morning and afternoon start in the public estimator before treating the incident as closed.',
          '',
          'Sparkling Standard Operations',
        ].join('\n'),
        relatedType: 'operational_alert',
        relatedId: key,
        branchId: input.branchId,
        idempotencyKey: `booking-availability-recovered-${input.branchId}-${detail.first_seen_at ?? existing.first_seen_at}`,
      });
      if (result.sent > 0 || result.failed > 0) {
        await updateDetail(db, key, { ...recovered, recovery_notified_at: now });
      }
    } catch (error) {
      console.error('[booking-availability] recovery_notification_failed', {
        name: error instanceof Error ? error.name : 'unknown',
      });
    }
  }
  return true;
}

export interface AvailabilityProbeInput {
  ok: boolean;
  reason?: string | null;
  slotCount: number;
  publicSlotCount: number;
}

export type AvailabilityProbeOutcome = 'healthy' | 'capacity_full' | 'degraded';

/**
 * A scheduled probe must distinguish a broken booking service from a day that
 * is genuinely full. `capacity_full` is a successful service response and must
 * never be reported as an outage.
 */
export function classifyAvailabilityProbe(probe: AvailabilityProbeInput): {
  outcome: AvailabilityProbeOutcome;
  category: AvailabilityFailureCategory | null;
  reason: string;
} {
  const reason = String(probe.reason ?? '').trim();
  if (!probe.ok) {
    return {
      outcome: 'degraded',
      category: availabilityFailureCategory(reason) ?? 'availability_unavailable',
      reason: reason || 'availability_unavailable',
    };
  }
  if (probe.slotCount > 0 && probe.publicSlotCount > 0) {
    return { outcome: 'healthy', category: null, reason: '' };
  }
  const category = availabilityFailureCategory(reason);
  if (category) return { outcome: 'degraded', category, reason };
  return { outcome: 'capacity_full', category: null, reason: reason || 'fully_booked' };
}

/**
 * Records one scheduled operational probe. A failed probe alerts immediately
 * because it already represents a sustained systemic signal; a successful
 * probe resolves an active availability incident and sends one recovery notice.
 */
export async function recordAvailabilityProbe(
  db: D1Database | null,
  env: CommunicationEnv,
  input: {
    branchId: string;
    probe: AvailabilityProbeInput;
    now?: Date;
    notify?: NotifyFn;
  },
): Promise<{
  outcome: AvailabilityProbeOutcome;
  category: AvailabilityFailureCategory | null;
  reason: string;
  alerted: boolean;
  recovered: boolean;
}> {
  const classified = classifyAvailabilityProbe(input.probe);
  if (classified.outcome === 'degraded' && classified.category) {
    const failure = await recordAvailabilityFailure(db, env, {
      branchId: input.branchId,
      category: classified.category,
      workflow: 'scheduled_availability_probe',
      immediate: true,
      notificationDedupeMinutes: 6 * 60,
      ...(input.now ? { now: input.now } : {}),
      ...(input.notify ? { notify: input.notify } : {}),
    });
    return { ...classified, alerted: failure.alerted, recovered: false };
  }
  const recovered = await recordAvailabilitySuccess(db, env, {
    branchId: input.branchId,
    ...(input.now ? { now: input.now } : {}),
    ...(input.notify ? { notify: input.notify } : {}),
  });
  return { ...classified, alerted: false, recovered };
}

export async function readAvailabilityAlerts(
  db: D1Database,
  branchId?: string | null,
): Promise<AvailabilityAlertRecord[]> {
  const rows = await db
    .prepare(
      `SELECT alert_key, status, severity, title, explanation, root_cause,
              recommendation, detail_json, first_seen_at, last_seen_at,
              acknowledged_at, resolved_at, resolution_note, dismissed_at, updated_at
       FROM operational_alerts WHERE kind = ? ORDER BY updated_at DESC LIMIT 20`,
    )
    .bind(ALERT_KIND)
    .all<Record<string, unknown>>()
    .catch(() => ({ results: [] as Array<Record<string, unknown>> }));
  const alerts: AvailabilityAlertRecord[] = [];
  for (const row of rows.results ?? []) {
    const detail = parseDetail(row.detail_json);
    if (branchId && detail.branch && detail.branch !== branchId) continue;
    alerts.push({
      alert_key: String(row.alert_key ?? ''),
      status: String(row.status ?? 'new') as AvailabilityAlertRecord['status'],
      severity: String(row.severity ?? 'high'),
      title: String(row.title ?? ''),
      explanation: String(row.explanation ?? ''),
      root_cause: String(row.root_cause ?? ''),
      recommendation: String(row.recommendation ?? ''),
      detail,
      first_seen_at: String(row.first_seen_at ?? ''),
      last_seen_at: String(row.last_seen_at ?? ''),
      acknowledged_at: (row.acknowledged_at as string | null) ?? null,
      resolved_at: (row.resolved_at as string | null) ?? null,
      resolution_note: String(row.resolution_note ?? ''),
      dismissed_at: (row.dismissed_at as string | null) ?? null,
      updated_at: String(row.updated_at ?? ''),
    });
  }
  return alerts;
}
