/**
 * Booking operational-review intake and management alerting.
 *
 * Tampa Bay (and any branch that cannot yet establish assignment/capacity) can
 * accept a legitimate customer reservation request without pretending it is
 * confirmed. This module records the pending assignment state, creates one
 * deduplicated operational alert per booking, sends an internal notification
 * through the existing communications centre, and supports acknowledgement,
 * resolution and upcoming-appointment escalation.
 */
import type { D1Database } from '../admin/d1.ts';
import {
  sendOperationalNotification,
  type CommunicationEnv,
} from '../admin/communications.ts';
import { audit } from '../admin/operations.ts';
import { branchConfig, BRANCH_TAMPA } from '../../config/branches.ts';
import { bookingConfig } from '../../config/booking.ts';
import { branchTravelPolicy, travelWarningForPolicy } from '../branches/operations.ts';
import { planCrew } from './crew.ts';
import { loadStaffResources, type StaffBookingResource } from './resources.ts';
import { localWeekday } from './time.ts';

export type BookingReviewSeverity = 'critical' | 'urgent';

export interface BookingReviewIssue {
  code: string;
  severity: BookingReviewSeverity;
  description: string;
  recommendation: string;
}

export interface BookingReviewInput {
  reference: string;
  requestId?: string | null;
  appointmentId?: string | null;
  branchId: string;
  customerName?: string;
  service?: string;
  requestedDate?: string;
  requestedWindow?: string;
  requestedStartAt?: string;
  travelOneWayMiles?: number | null;
  travelDurationMinutes?: number | null;
  travelWarningLevel?: 'none' | 'warning' | 'critical' | '';
  hasConfirmedSlot?: boolean;
  assignmentStatus?: 'assigned' | 'pending_assignment' | 'confirmed' | '';
  staffingPending?: boolean;
  planningPending?: boolean;
  assignedResourceIds?: ReadonlyArray<string>;
  requiredCrewSize?: number;
  laborHours?: number | null;
  paymentChoice?: string;
  bookingStatus?: string;
  notify?: boolean;
  now?: Date;
}

export interface BookingReviewAlertRecord {
  alert_key: string;
  status: 'new' | 'investigating' | 'acknowledged' | 'resolved' | 'dismissed';
  severity: BookingReviewSeverity;
  title: string;
  explanation: string;
  root_cause: string;
  recommendation: string;
  detail: Record<string, unknown>;
  first_seen_at: string;
  last_seen_at: string;
  acknowledged_at: string | null;
  resolved_at: string | null;
  resolution_note: string;
  dismissed_at: string | null;
  updated_at: string;
}

interface StaffDispatchRow {
  id: string;
  display_name: string;
  booking_resource_id: string;
  is_solo: number;
  is_lead: number;
  dispatch_services_json: string;
  dispatch_equipment_json: string;
  dispatch_transport_mode: string;
}

function branchLabel(branchId: string): string {
  return branchConfig(branchId)?.publicName ?? (branchId === BRANCH_TAMPA ? 'Tampa Bay' : 'Pensacola');
}

function parsedList(value: unknown): string[] {
  try {
    const parsed = JSON.parse(String(value ?? '[]')) as unknown;
    return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === 'string') : [];
  } catch {
    return [];
  }
}

function incompleteDispatchReasons(row: StaffDispatchRow): string[] {
  const reasons: string[] = [];
  if (parsedList(row.dispatch_services_json).length === 0) reasons.push('service qualifications');
  if (parsedList(row.dispatch_equipment_json).length === 0) reasons.push('equipment');
  const transport = String(row.dispatch_transport_mode ?? 'unknown');
  if (!['independent', 'shared', 'none'].includes(transport)) reasons.push('transportation');
  return reasons;
}

async function branchStaff(db: D1Database, branchId: string): Promise<StaffDispatchRow[]> {
  try {
    const result = await db
      .prepare(
        `SELECT tm.id, tm.display_name, tm.booking_resource_id, tm.is_solo, tm.is_lead,
                tm.dispatch_services_json, tm.dispatch_equipment_json, tm.dispatch_transport_mode
         FROM team_members tm
         WHERE tm.status = 'active' AND tm.is_bookable = 1 AND tm.booking_resource_id <> ''
           AND (tm.branch_id = ? OR EXISTS (
             SELECT 1 FROM team_member_branches mb
             WHERE mb.team_member_id = tm.id AND mb.branch_id = ?
           ))
         ORDER BY tm.display_name`,
      )
      .bind(branchId, branchId)
      .all<StaffDispatchRow>();
    return result.results ?? [];
  } catch {
    return [];
  }
}

function availableOnDate(
  resources: ReadonlyArray<StaffBookingResource>,
  date: string | undefined,
  timeZone: string,
): StaffBookingResource[] {
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return [...resources];
  const weekday = localWeekday(date, timeZone);
  return resources.filter((resource) => resource.workdays.includes(weekday));
}

export interface BookingReviewAssessment {
  issues: BookingReviewIssue[];
  severity: BookingReviewSeverity | null;
  requiredCrewSize: number;
  availableStaffCount: number;
  availableAnchorCount: number;
  incompleteProfiles: Array<{ id: string; name: string; reasons: string[] }>;
}

export async function assessBookingReview(
  db: D1Database | null | undefined,
  input: BookingReviewInput,
): Promise<BookingReviewAssessment> {
  const timeZone = branchConfig(input.branchId)?.timezone ?? 'America/Chicago';
  const policy = await branchTravelPolicy(db, input.branchId);
  const warnLevel =
    input.travelWarningLevel === 'warning' || input.travelWarningLevel === 'critical'
      ? input.travelWarningLevel
      : travelWarningForPolicy(policy, input.travelOneWayMiles ?? null);
  const staffRows = db ? await branchStaff(db, input.branchId) : [];
  const resources = db ? await loadStaffResources(db, input.requestedDate, input.branchId) : [];
  const available = availableOnDate(resources, input.requestedDate, timeZone);
  const availableAnchors = available.filter((resource) => resource.anchor);
  const assignedResources = input.assignedResourceIds ?? [];
  const requiredCrewSize = Math.max(
    1,
    Math.round(
      input.requiredCrewSize ??
        (input.laborHours && input.laborHours > 0
          ? planCrew({
              laborHours: input.laborHours,
              startMinutes: 7 * 60,
              workdayEndMinutes: 19 * 60,
              minimumJobMinutes: bookingConfig.minimumJobMinutes,
              maximumJobMinutes: bookingConfig.maximumJobMinutes,
              maxCrewSize: bookingConfig.maxCrewSize,
              efficiency: bookingConfig.crewEfficiency,
              slotMinutes: bookingConfig.slotMinutes,
            }).crewSize
          : 1),
    ),
  );

  const profileTargets =
    assignedResources.length > 0
      ? staffRows.filter((row) => assignedResources.includes(row.booking_resource_id))
      : staffRows;
  const incompleteProfiles = profileTargets
    .map((row) => ({ id: row.id, name: row.display_name, reasons: incompleteDispatchReasons(row) }))
    .filter((entry) => entry.reasons.length > 0);

  const issues: BookingReviewIssue[] = [];
  const assignmentUnknown =
    input.hasConfirmedSlot === false ||
    input.assignmentStatus === 'pending_assignment' ||
    input.staffingPending === true ||
    input.planningPending === true;

  if (assignmentUnknown) {
    if (availableAnchors.length === 0) {
      issues.push({
        code: 'no_available_employee',
        severity: 'critical',
        description: `No available qualified employee or crew is available for the requested ${input.requestedDate ?? 'service'} window.`,
        recommendation:
          'Review staffing and availability, add or free an eligible employee, or contact the customer with an alternative time.',
      });
    } else if (requiredCrewSize > available.length) {
      issues.push({
        code: 'crew_size_exceeds_capacity',
        severity: 'urgent',
        description: `The requested service needs a crew of ${requiredCrewSize}, but only ${available.length} eligible employee(s) are available for ${input.requestedDate ?? 'the requested date'}.`,
        recommendation:
          'Assign an additional eligible employee or confirm a different date/time with the customer. The customer request remains pending and no payment was collected.',
      });
    } else {
      issues.push({
        code: 'assignment_pending',
        severity: 'urgent',
        description: 'The booking request was received but employee assignment cannot be confirmed yet.',
        recommendation:
          'Open the request, review staffing and availability, and confirm or propose another time with the customer.',
      });
    }
    if (input.planningPending === true) {
      issues.push({
        code: 'non_personnel_capacity',
        severity: 'urgent',
        description: 'The requested capacity relies on non-personnel planning capacity rather than an assigned employee.',
        recommendation: 'Assign a real eligible employee before confirming the appointment.',
      });
    }
  }

  if (warnLevel !== 'none' && (input.travelOneWayMiles ?? 0) > 0) {
    const miles = Math.round(Number(input.travelOneWayMiles) * 10) / 10;
    const threshold =
      warnLevel === 'critical' ? policy.criticalMiles : policy.warningMiles;
    issues.push({
      code: warnLevel === 'critical' ? 'travel_distance_critical' : 'travel_distance_warning',
      severity: 'urgent',
      description: `Estimated one-way travel is ${miles} mile(s), above the ${threshold}-mile ${warnLevel === 'critical' ? 'elevated-warning' : 'warning'} threshold.${input.travelDurationMinutes ? ` Estimated drive time is about ${Math.round(input.travelDurationMinutes)} minute(s).` : ''}`,
      recommendation:
        'Review travel distance and route timing operationally. The address is within the approved service area and was not rejected; confirm scheduling and any travel considerations with the customer.',
    });
  }

  if (input.branchId === BRANCH_TAMPA && incompleteProfiles.length > 0) {
    issues.push({
      code: 'dispatch_profile_incomplete',
      severity: 'urgent',
      description: `Employee dispatch profile is incomplete for ${incompleteProfiles
        .map((entry) => `${entry.name} (${entry.reasons.join(', ')})`)
        .join('; ')}.`,
      recommendation:
        'Complete the employee dispatch profile (service qualifications, equipment and transportation) in Schedule → Dispatch & Coverage. The customer booking is not blocked by this internal configuration gap.',
    });
  }

  if (input.staffingPending === true && input.appointmentId) {
    issues.push({
      code: 'confirmed_appointment_staffing_unfulfilled',
      severity: 'critical',
      description: 'A confirmed upcoming appointment still does not have the required cleaning crew assigned.',
      recommendation:
        'Assign the missing eligible crew immediately, or contact the customer about a reschedule. The appointment time and any payment remain preserved.',
    });
  }

  const severity: BookingReviewSeverity | null = issues.some((issue) => issue.severity === 'critical')
    ? 'critical'
    : issues.length > 0
      ? 'urgent'
      : null;
  return {
    issues,
    severity,
    requiredCrewSize,
    availableStaffCount: available.length,
    availableAnchorCount: availableAnchors.length,
    incompleteProfiles,
  };
}

function issueFingerprint(reference: string, issues: BookingReviewIssue[], input: BookingReviewInput): string {
  return [
    reference,
    input.branchId,
    input.requestId ?? '',
    input.appointmentId ?? '',
    input.bookingStatus ?? '',
    input.assignmentStatus ?? '',
    input.requestedStartAt ?? input.requestedDate ?? '',
    input.requestedWindow ?? '',
    issues.map((issue) => `${issue.code}:${issue.severity}`).sort().join(','),
  ].join('|');
}

function parseDetail(value: unknown): Record<string, unknown> {
  try {
    const parsed = JSON.parse(String(value ?? '{}')) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export function alertKeyForReference(reference: string): string {
  const clean = String(reference ?? '').trim().replace(/[^A-Za-z0-9_.:-]/g, '_');
  return `booking.review.${clean || 'unknown'}`.slice(0, 160);
}

function adminLink(requestId: string | null | undefined, reference: string): string {
  const base = 'https://sparkling-standard.com';
  const query = requestId
    ? `view=calendar&request=${encodeURIComponent(requestId)}`
    : `view=calendar&q=${encodeURIComponent(reference)}`;
  return `${base}/admin/?${query}`;
}

function notificationText(input: BookingReviewInput, issues: BookingReviewIssue[], link: string, nowIso: string): string {
  return [
    `Status: ${issues.some((issue) => issue.severity === 'critical') ? 'CRITICAL' : 'URGENT'}`,
    `Branch: ${branchLabel(input.branchId)}`,
    `Customer: ${input.customerName || 'Customer not recorded'}`,
    `Service: ${input.service || 'Cleaning service'}`,
    `Requested appointment: ${[input.requestedDate, input.requestedWindow].filter(Boolean).join(' ') || 'Not recorded'}`,
    `Booking / reservation ID: ${input.reference}`,
    `Customer payment choice: ${input.paymentChoice || 'pay_later / reservation request'}`,
    '',
    'Problem:',
    ...issues.map((issue) => `- ${issue.description}`),
    '',
    'Recommended action:',
    ...issues.map((issue) => `- ${issue.recommendation}`),
    '',
    `Direct admin record: ${link}`,
    '',
    `Recorded: ${nowIso}`,
    'Internal operational notice only — do not forward to the customer.',
  ].join('\n');
}

export async function recordBookingReviewAlert(
  db: D1Database | null,
  env: CommunicationEnv,
  input: BookingReviewInput,
): Promise<{
  key: string;
  severity: BookingReviewSeverity | null;
  issues: BookingReviewIssue[];
  notified: boolean;
  escalated: boolean;
}> {
  const reference = String(input.reference ?? '').trim() || input.requestId || '';
  if (!db || !reference) {
    return { key: '', severity: null, issues: [], notified: false, escalated: false };
  }
  const assessment = await assessBookingReview(db, input);
  const reasonSummary = assessment.issues.map((issue) => issue.description).join(' ').slice(0, 500);
  const warningLevel = assessment.issues.some((issue) => issue.code === 'travel_distance_critical')
    ? 'critical'
    : assessment.issues.some((issue) => issue.code === 'travel_distance_warning')
      ? 'warning'
      : input.travelWarningLevel || 'none';
  if (input.requestId) {
    const travelMiles = input.travelOneWayMiles;
    const travelMinutes = input.travelDurationMinutes;
    await db
      .prepare(
        `UPDATE booking_requests SET
           assignment_status = CASE
             WHEN assignment_status = 'confirmed' THEN assignment_status
             WHEN ? = 'pending_assignment' THEN 'pending_assignment'
             ELSE assignment_status END,
           review_reason = CASE WHEN ? <> '' THEN ? ELSE review_reason END,
           travel_distance_miles = COALESCE(?, travel_distance_miles),
           travel_duration_minutes = COALESCE(?, travel_duration_minutes),
           travel_warning_level = ?,
           updated_at = ?
         WHERE id = ?`,
      )
      .bind(
        input.assignmentStatus ?? '',
        reasonSummary,
        reasonSummary,
        travelMiles !== null && travelMiles !== undefined && Number.isFinite(travelMiles) && travelMiles > 0
          ? travelMiles
          : null,
        travelMinutes !== null && travelMinutes !== undefined && Number.isFinite(travelMinutes) && travelMinutes > 0
          ? Math.round(travelMinutes)
          : null,
        warningLevel,
        (input.now ?? new Date()).toISOString(),
        input.requestId,
      )
      .run()
      .catch(() => undefined);
  }
  const key = alertKeyForReference(reference);
  if (!assessment.severity || assessment.issues.length === 0) {
    await resolveBookingReviewAlert(db, {
      reference,
      requestId: input.requestId ?? null,
      note: 'No operational review issue remains for this booking.',
      automatic: true,
    });
    return { key, severity: null, issues: [], notified: false, escalated: false };
  }
  const nowDate = input.now ?? new Date();
  const nowIso = nowDate.toISOString();
  const severity = assessment.severity;
  const link = adminLink(input.requestId, reference);
  const fingerprint = issueFingerprint(reference, assessment.issues, input);
  const existing = await db
    .prepare(
      `SELECT status, severity, detail_json, first_seen_at, last_seen_at
       FROM operational_alerts WHERE alert_key = ? LIMIT 1`,
    )
    .bind(key)
    .first<{
      status: BookingReviewAlertRecord['status'];
      severity: string;
      detail_json: string;
      first_seen_at: string;
      last_seen_at: string;
    }>()
    .catch(() => null);
  const previous = parseDetail(existing?.detail_json);
  const previousFingerprint = String(previous.fingerprint ?? '');
  const wasClosed = existing?.status === 'resolved' || existing?.status === 'dismissed';
  const sameClosedIssue = wasClosed && previousFingerprint === fingerprint;
  if (sameClosedIssue) {
    return { key, severity: assessment.severity, issues: assessment.issues, notified: false, escalated: false };
  }
  const defaultRecs = [...new Set(assessment.issues.map((issue) => issue.recommendation))];
  const title = `${severity === 'critical' ? 'CRITICAL' : 'URGENT'}: ${branchLabel(input.branchId)} booking requires operational review - ${reference}`;
  const explanation = assessment.issues.map((issue) => issue.description).join(' ');
  const rootCause = assessment.issues.map((issue) => issue.code).join(', ');
  const recommendation = defaultRecs.join(' ');
  const detail: Record<string, unknown> = {
    workflow: 'booking_operational_review',
    branch: input.branchId,
    branchId: input.branchId,
    branchLabel: branchLabel(input.branchId),
    customer: input.customerName ?? '',
    service: input.service ?? '',
    requestedDate: input.requestedDate ?? '',
    requestedWindow: input.requestedWindow ?? '',
    requestedStartAt: input.requestedStartAt ?? '',
    reference,
    requestId: input.requestId ?? '',
    appointmentId: input.appointmentId ?? '',
    paymentChoice: input.paymentChoice ?? '',
    bookingStatus: input.bookingStatus ?? '',
    assignmentStatus: input.assignmentStatus ?? '',
    travelOneWayMiles: input.travelOneWayMiles ?? null,
    travelDurationMinutes: input.travelDurationMinutes ?? null,
    travelWarningLevel: input.travelWarningLevel || 'none',
    requiredCrewSize: assessment.requiredCrewSize,
    availableStaffCount: assessment.availableStaffCount,
    availableAnchorCount: assessment.availableAnchorCount,
    issues: assessment.issues,
    problem: explanation,
    rootCause,
    recommendation,
    link,
    fingerprint,
    first_seen_at: existing?.first_seen_at ?? previous.first_seen_at ?? nowIso,
    last_seen_at: nowIso,
    ...(previous.last_notified_at ? { last_notified_at: previous.last_notified_at } : {}),
    ...(previous.last_notified_severity ? { last_notified_severity: previous.last_notified_severity } : {}),
    ...(previous.last_notified_issue_codes
      ? { last_notified_issue_codes: previous.last_notified_issue_codes }
      : {}),
    ...(previous.escalated_for ? { escalated_for: previous.escalated_for } : {}),
    ...(previous.escalated_at ? { escalated_at: previous.escalated_at } : {}),
  };
  const reopen = !existing || wasClosed;
  if (existing) {
    await db
      .prepare(
        `UPDATE operational_alerts
         SET kind = 'booking_review', severity = ?, status = ?, title = ?, explanation = ?,
             root_cause = ?, recommendation = ?, detail_json = ?, last_seen_at = ?,
             updated_at = ?,
             resolved_at = CASE WHEN ? = 1 THEN NULL ELSE resolved_at END,
             resolved_by_admin_user_id = CASE WHEN ? = 1 THEN NULL ELSE resolved_by_admin_user_id END,
             resolution_note = CASE WHEN ? = 1 THEN '' ELSE resolution_note END,
             dismissed_at = CASE WHEN ? = 1 THEN NULL ELSE dismissed_at END,
             dismissed_by_admin_user_id = CASE WHEN ? = 1 THEN NULL ELSE dismissed_by_admin_user_id END
         WHERE alert_key = ?`,
      )
      .bind(
        severity,
        reopen ? 'new' : existing.status,
        title,
        explanation,
        rootCause,
        recommendation,
        JSON.stringify(detail),
        nowIso,
        nowIso,
        reopen ? 1 : 0,
        reopen ? 1 : 0,
        reopen ? 1 : 0,
        reopen ? 1 : 0,
        reopen ? 1 : 0,
        key,
      )
      .run();
  } else {
    await db
      .prepare(
        `INSERT INTO operational_alerts
         (id, alert_key, kind, severity, status, title, explanation, root_cause,
          recommendation, detail_json, first_seen_at, last_seen_at, created_at, updated_at)
         VALUES (?, ?, 'booking_review', ?, 'new', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        `alert_${crypto.randomUUID()}`,
        key,
        severity,
        title,
        explanation,
        rootCause,
        recommendation,
        JSON.stringify(detail),
        nowIso,
        nowIso,
        nowIso,
        nowIso,
      )
      .run();
  }

  let notified = false;
  const issueCodes = assessment.issues.map((issue) => issue.code).sort().join(',');
  const shouldNotify =
    input.notify !== false &&
    (!existing ||
      reopen ||
      String(previous.last_notified_severity ?? '') !== severity ||
      String(previous.last_notified_issue_codes ?? '') !== issueCodes);
  if (shouldNotify) {
    try {
      const result = await sendOperationalNotification(db, env, {
        eventKey:
          severity === 'critical' ? 'critical_operational_failure' : 'booking_request',
        subject: title,
        text: notificationText(input, assessment.issues, link, nowIso),
        relatedType: 'booking_request',
        relatedId: input.requestId || reference,
        branchId: input.branchId,
        idempotencyKey: `booking-review-${key}-${severity}-${issueCodes}`.slice(0, 200),
      });
      notified = result.sent > 0 || result.failed > 0;
    } catch (error) {
      console.error('[booking-review] notification_failed', {
        name: error instanceof Error ? error.name : 'unknown',
      });
    }
    if (notified) {
      detail.last_notified_at = nowIso;
      detail.last_notified_severity = severity;
      detail.last_notified_issue_codes = issueCodes;
      await db
        .prepare(
          `UPDATE operational_alerts SET detail_json = ?, updated_at = ? WHERE alert_key = ?`,
        )
        .bind(JSON.stringify(detail), nowIso, key)
        .run()
        .catch(() => undefined);
    }
  }

  return {
    key,
    severity,
    issues: assessment.issues,
    notified,
    escalated: previousFingerprint !== fingerprint && severity === 'critical',
  };
}

export async function resolveBookingReviewAlert(
  db: D1Database | null | undefined,
  input: {
    reference?: string | null;
    requestId?: string | null;
    note: string;
    actorUserId?: string | null;
    automatic?: boolean;
    now?: Date;
  },
): Promise<boolean> {
  if (!db) return false;
  let reference = String(input.reference ?? '').trim();
  if (!reference && input.requestId) {
    const row = await db
      .prepare('SELECT quote_reference FROM booking_requests WHERE id = ? LIMIT 1')
      .bind(input.requestId)
      .first<{ quote_reference?: string }>()
      .catch(() => null);
    reference = String(row?.quote_reference ?? '').trim();
  }
  if (!reference) return false;
  const key = alertKeyForReference(reference);
  const nowIso = (input.now ?? new Date()).toISOString();
  const note = input.note.trim().slice(0, 1000) || 'Resolved.';
  const result = await db
    .prepare(
      `UPDATE operational_alerts
       SET status = 'resolved', resolved_at = ?, resolved_by_admin_user_id = ?,
           resolution_note = ?, updated_at = ?
       WHERE alert_key = ? AND status IN ('new','acknowledged','investigating')`,
    )
    .bind(nowIso, input.actorUserId ?? null, note, nowIso, key)
    .run()
    .catch(() => null);
  if (result?.success && Number((result.meta as { changes?: number } | undefined)?.changes ?? 0) > 0) {
    await audit(db, {
      actorUserId: input.actorUserId ?? null,
      action: input.automatic
        ? 'operations.alert_auto_resolved'
        : 'operations.alert_resolved',
      entityType: 'operational_alert',
      entityId: key,
      detail: note,
    }).catch(() => undefined);
    return true;
  }
  return false;
}

export async function readBookingReviewAlerts(
  db: D1Database,
  branchId?: string | null,
): Promise<BookingReviewAlertRecord[]> {
  const rows = await db
    .prepare(
      `SELECT alert_key, status, severity, title, explanation, root_cause,
              recommendation, detail_json, first_seen_at, last_seen_at,
              acknowledged_at, resolved_at, resolution_note, dismissed_at, updated_at
       FROM operational_alerts WHERE kind = 'booking_review'
       ORDER BY CASE severity WHEN 'critical' THEN 0 ELSE 1 END, updated_at DESC
       LIMIT 80`,
    )
    .all<Record<string, unknown>>()
    .catch(() => ({ results: [] as Array<Record<string, unknown>> }));
  const alerts: BookingReviewAlertRecord[] = [];
  for (const row of rows.results ?? []) {
    const detail = parseDetail(row.detail_json);
    if (branchId && String(detail.branchId ?? '') !== branchId) continue;
    alerts.push({
      alert_key: String(row.alert_key ?? ''),
      status: String(row.status ?? 'new') as BookingReviewAlertRecord['status'],
      severity: String(row.severity ?? 'urgent') === 'critical' ? 'critical' : 'urgent',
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

const ESCALATION_WINDOW_HOURS = 24;

/**
 * Escalates unresolved booking-review alerts for upcoming requested times and
 * confirmed appointments with no secure crew. Intended to run from the
 * scheduled internal booking-health probe; deduplicated per appointment time.
 */
export async function escalateBookingReviewAlerts(
  db: D1Database | null | undefined,
  env: CommunicationEnv,
  now: Date = new Date(),
): Promise<{ escalated: number; checked: number }> {
  if (!db) return { escalated: 0, checked: 0 };
  const cutoff = new Date(now.getTime() + ESCALATION_WINDOW_HOURS * 3_600_000).toISOString();
  const nowIso = now.toISOString();
  const rows = await db
    .prepare(
      `SELECT alert_key, status, severity, title, detail_json
       FROM operational_alerts
       WHERE kind = 'booking_review' AND status IN ('new','acknowledged','investigating')
       ORDER BY updated_at DESC LIMIT 100`,
    )
    .all<{
      alert_key: string;
      status: string;
      severity: string;
      title: string;
      detail_json: string;
    }>()
    .catch(() => ({ results: [] as Array<{ alert_key: string; status: string; severity: string; title: string; detail_json: string }> }));
  let escalated = 0;
  let checked = 0;
  for (const row of rows.results ?? []) {
    const detail = parseDetail(row.detail_json);
    const requestedStart = String(detail.requestedStartAt ?? '').trim();
    const startMs = Date.parse(requestedStart);
    if (!Number.isFinite(startMs) || startMs < now.getTime() || startMs > Date.parse(cutoff)) continue;
    checked += 1;
    if (String(detail.escalated_for ?? '') === requestedStart) continue;
    const key = row.alert_key;
    const reference = String(detail.reference ?? key);
    const link = String(detail.link ?? adminLink(String(detail.requestId ?? ''), reference));
    const issues = Array.isArray(detail.issues) ? detail.issues as Array<Record<string, unknown>> : [];
    const problem =
      issues.map((issue) => String(issue.description ?? '')).filter(Boolean).join(' ') ||
      String(detail.problem ?? 'Unresolved booking review issue.');
    const recommendation =
      issues.map((issue) => String(issue.recommendation ?? '')).filter(Boolean).join(' ') ||
      String(detail.recommendation ?? 'Review the booking and secure staffing or contact the customer.');
    detail.escalated_for = requestedStart;
    detail.escalated_at = nowIso;
    detail.escalation_notified_at = nowIso;
    const title = `CRITICAL ESCALATION: unresolved upcoming booking - ${reference}`;
    await db
      .prepare(
        `UPDATE operational_alerts
         SET severity = 'critical', title = ?, explanation = ?, detail_json = ?, updated_at = ?
         WHERE alert_key = ?`,
      )
      .bind(
        title,
        `Unresolved within ${ESCALATION_WINDOW_HOURS} hours of the requested appointment time. ${String(detail.explanation ?? '')}`.trim(),
        JSON.stringify(detail),
        nowIso,
        key,
      )
      .run()
      .catch(() => undefined);
    escalated += 1;
    try {
      await sendOperationalNotification(db, env, {
        eventKey: 'owner_escalation',
        subject: title,
        text: [
          'Status: CRITICAL ESCALATION',
          `Branch: ${String(detail.branchLabel ?? branchLabel(String(detail.branchId ?? '')))}`,
          `Customer: ${String(detail.customer ?? 'Customer not recorded')}`,
          `Service: ${String(detail.service ?? 'Cleaning service')}`,
          `Requested appointment: ${[String(detail.requestedDate ?? ''), String(detail.requestedWindow ?? '')].filter(Boolean).join(' ') || 'Not recorded'}`,
          `Booking / reservation ID: ${reference}`,
          `Requested start: ${requestedStart}`,
          '',
          `Problem: ${problem}`,
          `Recommended action: ${recommendation}`,
          '',
          `Direct admin record: ${link}`,
          '',
          'This appointment is within 24 hours and the operational review issue is still unresolved. Resolve it or contact the customer now.',
          'Internal operational notice only — do not forward to the customer.',
        ].join('\n'),
        relatedType: 'booking_request',
        relatedId: String(detail.requestId ?? reference),
        branchId: String(detail.branchId ?? ''),
        idempotencyKey: `booking-escalation-${key}-${requestedStart}`.slice(0, 200),
      });
    } catch (error) {
      console.error('[booking-review] escalation_notification_failed', {
        name: error instanceof Error ? error.name : 'unknown',
      });
    }
  }
  // Confirmed or pending appointments that are close and still cannot be
  // fulfilled (missing crew or staffing-pending) also receive a critical
  // escalation, even if no review alert existed previously.
  const appointmentRows = await db
    .prepare(
      `SELECT a.id, a.reference, a.branch_id, a.start_at, a.end_at, a.crew_size,
              a.staffing_pending, a.staffing_reason, a.booking_request_id,
              c.first_name, c.last_name
       FROM appointments a
       LEFT JOIN customers c ON c.id = a.customer_id
       WHERE a.status IN ('pending','confirmed')
         AND a.start_at > ? AND a.start_at <= ?
         AND (a.staffing_pending = 1 OR NOT EXISTS (
           SELECT 1 FROM appointment_resources ar WHERE ar.appointment_id = a.id
         ))
       ORDER BY a.start_at LIMIT 100`,
    )
    .bind(nowIso, cutoff)
    .all<{
      id: string;
      reference: string | null;
      branch_id: string | null;
      start_at: string;
      end_at: string;
      crew_size: number | null;
      staffing_pending: number | null;
      staffing_reason: string | null;
      booking_request_id: string | null;
      first_name: string | null;
      last_name: string | null;
    }>()
    .catch(() => ({ results: [] as Array<{
      id: string;
      reference: string | null;
      branch_id: string | null;
      start_at: string;
      end_at: string;
      crew_size: number | null;
      staffing_pending: number | null;
      staffing_reason: string | null;
      booking_request_id: string | null;
      first_name: string | null;
      last_name: string | null;
    }> }));
  for (const appointment of appointmentRows.results ?? []) {
    const startAt = String(appointment.start_at ?? '');
    const startMs = Date.parse(startAt);
    if (!Number.isFinite(startMs) || startMs <= now.getTime() || startMs > Date.parse(cutoff)) continue;
    const reference = String(appointment.reference || `APPT-${appointment.id}`);
    const key = alertKeyForReference(reference);
    const existing = await db
      .prepare('SELECT status, detail_json FROM operational_alerts WHERE alert_key = ? LIMIT 1')
      .bind(key)
      .first<{ status: string; detail_json: string }>()
      .catch(() => null);
    const existingDetail = parseDetail(existing?.detail_json);
    checked += 1;
    if (String(existingDetail.escalated_for ?? '') === startAt) continue;
    const branchId = String(appointment.branch_id ?? '');
    const timeZone = branchConfig(branchId)?.timezone ?? 'America/Chicago';
    const requestedDate = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date(startAt));
    const requestedWindow = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour: 'numeric',
      minute: '2-digit',
    }).format(new Date(startAt));
    const customerName =
      [appointment.first_name, appointment.last_name].filter(Boolean).join(' ') || 'Customer';
    const staffingPending = Number(appointment.staffing_pending ?? 0) === 1;
    const issueCode = staffingPending
      ? 'confirmed_appointment_staffing_unfulfilled'
      : 'confirmed_appointment_unassigned';
    const problem = staffingPending
      ? `A confirmed upcoming appointment still needs additional cleaning staff${appointment.staffing_reason ? ` (${appointment.staffing_reason})` : ''}.`
      : 'A confirmed upcoming appointment has no assigned cleaner.';
    const recommendation =
      'Assign an eligible cleaner immediately, or contact the customer about a reschedule. The appointment time and any payment remain preserved.';
    const link = adminLink(appointment.booking_request_id, reference);
    const title = `CRITICAL ESCALATION: upcoming appointment cannot be fulfilled - ${reference}`;
    const issues = [
      {
        code: issueCode,
        severity: 'critical',
        description: problem,
        recommendation,
      },
    ];
    const detail: Record<string, unknown> = {
      workflow: 'booking_operational_review',
      branchId,
      branchLabel: branchLabel(branchId),
      customer: customerName,
      service: 'Scheduled cleaning',
      requestedDate,
      requestedWindow,
      requestedStartAt: startAt,
      reference,
      requestId: appointment.booking_request_id ?? '',
      appointmentId: appointment.id,
      paymentChoice: 'already booked',
      bookingStatus: 'confirmed',
      issues,
      problem,
      rootCause: issueCode,
      recommendation,
      link,
      fingerprint: `appointment|${appointment.id}|${startAt}|${issueCode}`,
      first_seen_at: existingDetail.first_seen_at ?? existingDetail.firstSeenAt ?? nowIso,
      last_seen_at: nowIso,
      escalated_for: startAt,
      escalated_at: nowIso,
      last_notified_at: nowIso,
      last_notified_severity: 'critical',
      last_notified_issue_codes: issueCode,
    };
    const reopen = !existing || existing.status === 'resolved' || existing.status === 'dismissed';
    if (existing) {
      await db
        .prepare(
          `UPDATE operational_alerts
           SET kind = 'booking_review', severity = 'critical', status = ?,
               title = ?, explanation = ?, root_cause = ?, recommendation = ?,
               detail_json = ?, last_seen_at = ?, updated_at = ?
           WHERE alert_key = ?`,
        )
        .bind(
          reopen ? 'new' : existing.status,
          title,
          `Unresolved within ${ESCALATION_WINDOW_HOURS} hours of the appointment. ${problem}`,
          issueCode,
          recommendation,
          JSON.stringify(detail),
          nowIso,
          nowIso,
          key,
        )
        .run()
        .catch(() => undefined);
    } else {
      await db
        .prepare(
          `INSERT INTO operational_alerts
           (id, alert_key, kind, severity, status, title, explanation, root_cause,
            recommendation, detail_json, first_seen_at, last_seen_at, created_at, updated_at)
           VALUES (?, ?, 'booking_review', 'critical', 'new', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          `alert_${crypto.randomUUID()}`,
          key,
          title,
          `Unresolved within ${ESCALATION_WINDOW_HOURS} hours of the appointment. ${problem}`,
          issueCode,
          recommendation,
          JSON.stringify(detail),
          nowIso,
          nowIso,
          nowIso,
          nowIso,
        )
        .run()
        .catch(() => undefined);
    }
    escalated += 1;
    try {
      await sendOperationalNotification(db, env, {
        eventKey: 'owner_escalation',
        subject: title,
        text: [
          'Status: CRITICAL ESCALATION',
          `Branch: ${branchLabel(branchId)}`,
          `Customer: ${customerName}`,
          'Service: Scheduled cleaning',
          `Appointment: ${requestedDate} ${requestedWindow}`,
          `Booking / reservation ID: ${reference}`,
          `Appointment ID: ${appointment.id}`,
          '',
          `Problem: ${problem}`,
          `Recommended action: ${recommendation}`,
          '',
          `Direct admin record: ${link}`,
          '',
          `This appointment is within ${ESCALATION_WINDOW_HOURS} hours and is not ready to fulfill. Resolve it or contact the customer now.`,
          'Internal operational notice only — do not forward to the customer.',
        ].join('\n'),
        relatedType: 'appointment',
        relatedId: appointment.id,
        branchId,
        idempotencyKey: `appointment-escalation-${appointment.id}-${startAt}-${issueCode}`.slice(0, 200),
      });
    } catch (error) {
      console.error('[booking-review] appointment_escalation_notification_failed', {
        name: error instanceof Error ? error.name : 'unknown',
      });
    }
  }
  return { escalated, checked };
}
