import { adminDb, type AdminDbEnv, type D1Database } from '../../../src/lib/admin/d1.ts';
import {
  AdminAuthError,
  audit,
  requireActor,
  requireCsrf,
  type AdminActor,
} from '../../../src/lib/admin/operations.ts';
import { bookingConfig } from '../../../src/config/booking.ts';
import { zonedTimeToUtc } from '../../../src/lib/booking/time.ts';
import { classifyCheckoutSession } from '../../../src/lib/payments/checkout-inspection.ts';
import {
  alertEscalation,
  alertResolutionSuppresses,
  applyAlertAction,
  incidentOwner,
  readAlertStates,
  type OperationalAlertAction,
} from '../../../src/lib/admin/operational-alerts.ts';
import { readAvailabilityAlerts } from '../../../src/lib/booking/availability-monitor.ts';
import { readBookingReviewAlerts } from '../../../src/lib/booking/operational-review.ts';

interface Env extends AdminDbEnv {}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function scope(actor: AdminActor, column: string): { where: string; bind: unknown[] } {
  if (actor.role === 'owner') return { where: '', bind: [] };
  if (actor.branchId) return { where: ' AND ' + column + ' = ?', bind: [actor.branchId] };
  return { where: ' AND 1 = 0', bind: [] };
}

async function count(db: D1Database, sql: string, bind: unknown[] = []): Promise<number> {
  const row = await db.prepare(sql).bind(...bind).first<{ count: number }>();
  return Number(row?.count ?? 0);
}

interface AlertRecord {
  key: string;
  kind: string;
  severity: 'critical' | 'urgent' | 'high' | 'medium' | 'low';
  status: string;
  title: string;
  message: string;
  explanation: string;
  rootCause: string;
  recommendation: string;
  count: number;
  firstSeen: string | null;
  lastSeen: string | null;
  view: string;
  filter?: string;
  branchId?: string | undefined;
  records: Array<{ label: string; detail: string; id?: string }>;
  canRecheck: boolean;
  acknowledgedAt?: string | null;
  resolvedAt?: string | null;
  resolutionNote?: string;
  dismissedAt?: string | null;
  escalated?: boolean;
  escalationHours?: number | null;
  escalationReason?: string;
  ownerLabel?: string;
  ownerRole?: string;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

function classifyCheckout(row: Record<string, unknown>, now: number): { category: string; explanation: string } {
  const result = classifyCheckoutSession(row, now);
  return { category: result.category, explanation: result.explanation };
}

function workerRootCause(detail: string): string {
  if (/auth_failed|authentication/i.test(detail)) return 'Google Calendar authentication failed. The calendar connection must be reauthorized before sync can succeed.';
  if (/property_location_missing|property_coordinates_missing|property_coordinates_invalid|property_address_incomplete|geocoder_|property_address_changed/i.test(detail)) {
    return 'An active recurring plan property has missing, invalid or unresolved map coordinates. Correct the property location, then retry sync.';
  }
  if (/past_start_unscheduled/i.test(detail)) {
    return 'An active recurring plan has a past intended start date with no occurrence. The owner must review the start date before future visits are generated.';
  }
  if (/calendar_unavailable/i.test(detail)) return 'Google Calendar was temporarily unavailable. The plan was preserved and the occurrence remains pending sync.';
  if (/fully_booked|insufficient_resources|crew_unavailable/i.test(detail)) return 'A genuine capacity or qualified-crew conflict prevented one or more occurrences from being scheduled.';
  if (/slot_unavailable/i.test(detail)) return 'No available start time could fit the requested duration on that date. This is a scheduling conflict, not a data-loss failure.';
  if (/sync_failed/i.test(detail)) return 'The recurring sync failed before all occurrences could be written. The plan and existing appointments were preserved.';
  return 'The worker recorded a failed run. Review the run detail for the exact plan, date and reason.';
}

export async function onRequestGet(context: { request: Request; env: Env }): Promise<Response> {
  const db = adminDb(context.env);
  if (!db) return json({ ok: false, error: 'database_not_configured' }, 503);
  try {
    const actor = await requireActor(db, context.request, 'lead.read');
    const customerScope = scope(actor, 'primary_branch_id');
    const leadScope = scope(actor, 'branch_id');
    const requestScope = scope(actor, 'branch_id');
    const appointmentScope = scope(actor, 'branch_id');
    const giftScope = scope(actor, 'branch_id');
    const now = new Date().toISOString();
    const today = new Intl.DateTimeFormat('en-CA', {
      timeZone: bookingConfig.timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
    const tomorrow = new Date(Date.parse(`${today}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    const todayStart = zonedTimeToUtc(today, '00:00', bookingConfig.timeZone);
    const tomorrowStart = zonedTimeToUtc(tomorrow, '00:00', bookingConfig.timeZone);
    const dayAfterTomorrow = new Date(Date.parse(`${tomorrow}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    const dayAfterStart = zonedTimeToUtc(dayAfterTomorrow, '00:00', bookingConfig.timeZone);
    const [customers, leads, requests, appointments, gifts, failedLeads, recent, failedCommitments, financialIssues, failedNotifications, failedPaymentEvents, recentFailedWorkerRuns, todayJobs, tomorrowJobs, unassignedJobs, staffingPending, staffingRows, unsignedAgreements, outstandingInvoices, failedCommunications] = await Promise.all([
      count(db, "SELECT COUNT(*) AS count FROM customers WHERE status = 'active'" + customerScope.where, customerScope.bind),
      count(
        db,
        `SELECT COUNT(*) AS count FROM leads
         WHERE status IN ('new','contacted','quoted')
           AND is_test = 0 AND is_duplicate = 0
           AND request_type <> 'reservation_request'${leadScope.where}`,
        leadScope.bind,
      ),
      count(
        db,
        `SELECT COUNT(*) AS count FROM booking_requests
         WHERE status = 'pending' AND archived_at IS NULL AND closed_at IS NULL AND is_test = 0${requestScope.where}`,
        requestScope.bind,
      ),
      count(
        db,
        "SELECT COUNT(*) AS count FROM appointments WHERE status IN ('pending','confirmed','in_progress') AND start_at >= ?" + appointmentScope.where,
        [now, ...appointmentScope.bind],
      ),
      count(db, "SELECT COUNT(*) AS count FROM gift_certificates WHERE status = 'active'" + giftScope.where, giftScope.bind),
      count(
        db,
        "SELECT COUNT(*) AS count FROM leads WHERE delivery_status = 'failed' AND is_test = 0 AND is_duplicate = 0" + leadScope.where,
        leadScope.bind,
      ),
      db
        .prepare(
          `SELECT l.id, l.request_type, l.status, l.source, l.quote_reference, l.created_at,
                  c.first_name, c.last_name,
                  (SELECT value FROM customer_contacts WHERE customer_id = c.id AND kind = 'email' LIMIT 1) AS email
           FROM leads l LEFT JOIN customers c ON c.id = l.customer_id
           WHERE l.is_test = 0 AND l.is_duplicate = 0
             AND l.status NOT IN ('archived','lost','converted')${leadScope.where.replace('branch_id', 'l.branch_id')}
           ORDER BY l.created_at DESC LIMIT 8`,
        )
        .bind(...leadScope.bind)
        .all(),
      count(
        db,
        "SELECT COUNT(*) AS count FROM booking_commitments WHERE state IN ('failed','calendar_created') OR (state = 'pending' AND updated_at < datetime('now','-10 minutes'))",
      ),
      count(db, 'SELECT COUNT(*) AS count FROM payment_reconciliation_issues'),
      count(db, "SELECT COUNT(*) AS count FROM booking_notifications WHERE status = 'failed'"),
      count(db, "SELECT COUNT(*) AS count FROM payment_events WHERE status IN ('failed','incomplete')"),
      count(
        db,
        "SELECT COUNT(*) AS count FROM recurring_worker_runs WHERE status = 'failed' AND started_at > COALESCE((SELECT MAX(started_at) FROM recurring_worker_runs WHERE status = 'completed'), '')",
      ),
      count(
        db,
        `SELECT COUNT(*) AS count FROM appointments a
         WHERE a.status IN ('pending','confirmed','in_progress','completed')
           AND a.start_at >= ? AND a.start_at < ?
           AND (a.booking_request_id IS NULL OR NOT EXISTS (
             SELECT 1 FROM booking_requests br WHERE br.id = a.booking_request_id AND br.is_test = 1
           ))${appointmentScope.where.replace('branch_id', 'a.branch_id')}`,
        [todayStart.toISOString(), tomorrowStart.toISOString(), ...appointmentScope.bind],
      ),
      count(
        db,
        `SELECT COUNT(*) AS count FROM appointments a
         WHERE a.status IN ('pending','confirmed','in_progress')
           AND a.start_at >= ? AND a.start_at < ?
           AND (a.booking_request_id IS NULL OR NOT EXISTS (
             SELECT 1 FROM booking_requests br WHERE br.id = a.booking_request_id AND br.is_test = 1
           ))${appointmentScope.where.replace('branch_id', 'a.branch_id')}`,
        [tomorrowStart.toISOString(), dayAfterStart.toISOString(), ...appointmentScope.bind],
      ),
      count(
        db,
        `SELECT COUNT(*) AS count FROM appointments a
         WHERE a.status IN ('pending','confirmed') AND a.start_at >= ?
           AND NOT EXISTS (SELECT 1 FROM appointment_resources r WHERE r.appointment_id = a.id)
           AND (a.booking_request_id IS NULL OR NOT EXISTS (
             SELECT 1 FROM booking_requests br WHERE br.id = a.booking_request_id AND br.is_test = 1
           ))${appointmentScope.where.replace('branch_id', 'a.branch_id')}`,
        [now, ...appointmentScope.bind],
      ),
      count(
        db,
        `SELECT COUNT(*) AS count FROM appointments a
         WHERE a.staffing_pending = 1 AND a.status IN ('pending','confirmed') AND a.start_at >= ?
           AND (a.booking_request_id IS NULL OR NOT EXISTS (
             SELECT 1 FROM booking_requests br WHERE br.id = a.booking_request_id AND br.is_test = 1
           ))${appointmentScope.where.replace('branch_id', 'a.branch_id')}`,
        [now, ...appointmentScope.bind],
      ),
      db
        .prepare(
          `SELECT a.id, a.reference, a.start_at, a.duration_minutes, a.crew_size, a.staffing_reason, a.branch_id,
                  c.first_name, c.last_name
           FROM appointments a LEFT JOIN customers c ON c.id = a.customer_id
           WHERE a.staffing_pending = 1 AND a.status IN ('pending','confirmed') AND a.start_at >= ?
             AND (a.booking_request_id IS NULL OR NOT EXISTS (
               SELECT 1 FROM booking_requests br WHERE br.id = a.booking_request_id AND br.is_test = 1
             ))${appointmentScope.where.replace('branch_id', 'a.branch_id')}
           ORDER BY a.start_at LIMIT 20`,
        )
        .bind(now, ...appointmentScope.bind)
        .all<Record<string, unknown>>()
        .catch(() => ({ results: [] as Array<Record<string, unknown>> })),
      count(
        db,
        "SELECT COUNT(*) AS count FROM signing_requests WHERE status IN ('pending','partially_signed')" + scope(actor, 'branch_id').where,
        scope(actor, 'branch_id').bind,
      ),
      count(
        db,
        "SELECT COUNT(*) AS count FROM invoices WHERE balance_cents > 0 AND status IN ('open','partially_paid','overdue')" + scope(actor, 'branch_id').where,
        scope(actor, 'branch_id').bind,
      ),
      count(
        db,
        `SELECT COUNT(*) AS count FROM (
           SELECT id FROM booking_notifications WHERE status = 'failed'
           UNION ALL SELECT id FROM leads WHERE delivery_status = 'failed'
           UNION ALL SELECT id FROM payment_events WHERE status IN ('failed','incomplete')
         )`,
      ),
    ]);
    const failedCheckoutsHistory = await count(
      db,
      "SELECT COUNT(*) AS count FROM checkout_sessions WHERE status = 'failed'",
    );
    const abandonedCheckouts = await count(
      db,
      "SELECT COUNT(*) AS count FROM checkout_sessions WHERE status = 'open' AND created_at < datetime('now','-35 minutes')",
    );
    const [completedCheckouts, paidRequests, successfulPayments] = await Promise.all([
      db
        .prepare("SELECT quote_reference, created_at FROM checkout_sessions WHERE status = 'completed'")
        .all<{ quote_reference: string; created_at: string }>(),
      db
        .prepare(
          `SELECT quote_reference, customer_id, paid_at FROM booking_requests
           WHERE paid_at IS NOT NULL AND paid_at <> ''`,
        )
        .all<{ quote_reference: string; customer_id: string | null; paid_at: string }>(),
      db
        .prepare("SELECT customer_id, received_at FROM payments WHERE status = 'succeeded'")
        .all<{ customer_id: string | null; received_at: string }>(),
    ]);
    const completedByQuote = new Map<string, number>();
    for (const row of completedCheckouts.results ?? []) {
      const at = Date.parse(String(row.created_at ?? '')) || 0;
      const key = String(row.quote_reference ?? '');
      if (key) completedByQuote.set(key, Math.max(completedByQuote.get(key) ?? 0, at));
    }
    const paidByQuote = new Map<string, { at: number; customerId: string }>();
    const paidByCustomer = new Map<string, number>();
    for (const row of paidRequests.results ?? []) {
      const at = Date.parse(String(row.paid_at ?? '')) || 0;
      const customerId = String(row.customer_id ?? '');
      const quote = String(row.quote_reference ?? '');
      if (quote) paidByQuote.set(quote, { at, customerId });
      if (customerId) paidByCustomer.set(customerId, Math.max(paidByCustomer.get(customerId) ?? 0, at));
    }
    for (const row of successfulPayments.results ?? []) {
      const customerId = String(row.customer_id ?? '');
      if (!customerId) continue;
      const at = Date.parse(String(row.received_at ?? '')) || 0;
      paidByCustomer.set(customerId, Math.max(paidByCustomer.get(customerId) ?? 0, at));
    }
    let failedCheckouts = 0;
    let failedWorkerRuns = 0;
    const failedWorkerRunsHistory = await count(
      db,
      "SELECT COUNT(*) AS count FROM recurring_worker_runs WHERE status = 'failed'",
    );
    const ownerMfaMissing = await count(
      db,
      "SELECT COUNT(*) AS count FROM admin_users WHERE role_id = 'owner' AND status = 'active' AND mfa_enabled = 0",
    );
    const canViewFinance = actor.role === 'owner' || actor.permissions.includes('finance.read');
    const scheduleScope = scope(actor, 'a.branch_id');
    const upcomingEndKey = new Date(Date.parse(`${today}T12:00:00Z`) + 7 * 86_400_000).toISOString().slice(0, 10);
    const upcomingEnd = zonedTimeToUtc(upcomingEndKey, '00:00', bookingConfig.timeZone);
    const invoiceScope = scope(actor, 'i.branch_id');
    const taskScope = scope(actor, 't.branch_id');
    const scheduleSelect = `SELECT a.id, a.reference, a.status, a.start_at, a.end_at, a.branch_id,
              a.customer_id, a.crew_size, a.staffing_pending,
              c.first_name, c.last_name,
              COALESCE(s.name, 'Cleaning') AS service_name,
              (SELECT GROUP_CONCAT(tm.display_name, ', ')
                 FROM appointment_resources ar JOIN team_members tm ON tm.id = ar.team_member_id
                WHERE ar.appointment_id = a.id) AS assigned_names,
              (SELECT i.id FROM invoices i WHERE i.appointment_id = a.id AND i.invoice_role = 'primary' LIMIT 1) AS invoice_id
       FROM appointments a
       JOIN customers c ON c.id = a.customer_id
       LEFT JOIN estimates e ON e.id = a.estimate_id
       LEFT JOIN services s ON s.code = e.service_code`;
    const scheduleTestExclusion = `AND (a.booking_request_id IS NULL OR NOT EXISTS (
              SELECT 1 FROM booking_requests br WHERE br.id = a.booking_request_id AND br.is_test = 1
            ))`;
    const [
      todayScheduleRows,
      upcomingScheduleRows,
      financeOpenRow,
      overdueSummaryRow,
      overdueInvoiceRows,
      taskRows,
      taskCounts,
      recentPaymentsRows,
      recentJobRows,
    ] = await Promise.all([
      db
        .prepare(
          `${scheduleSelect}
           WHERE a.status IN ('pending','confirmed','in_progress','completed')
             AND a.start_at >= ? AND a.start_at < ?
             ${scheduleTestExclusion}${scheduleScope.where}
           ORDER BY a.start_at ASC LIMIT 40`,
        )
        .bind(todayStart.toISOString(), tomorrowStart.toISOString(), ...scheduleScope.bind)
        .all<Record<string, unknown>>()
        .catch(() => ({ results: [] as Array<Record<string, unknown>> })),
      db
        .prepare(
          `${scheduleSelect}
           WHERE a.status IN ('pending','confirmed','in_progress')
             AND a.start_at >= ? AND a.start_at < ?
             ${scheduleTestExclusion}${scheduleScope.where}
           ORDER BY a.start_at ASC LIMIT 20`,
        )
        .bind(tomorrowStart.toISOString(), upcomingEnd.toISOString(), ...scheduleScope.bind)
        .all<Record<string, unknown>>()
        .catch(() => ({ results: [] as Array<Record<string, unknown>> })),
      canViewFinance
        ? db
            .prepare(
              `SELECT COUNT(*) AS open_count, COALESCE(SUM(balance_cents), 0) AS balance_cents
               FROM invoices i
               WHERE i.balance_cents > 0 AND i.status IN ('open','partially_paid','overdue')${invoiceScope.where}`,
            )
            .bind(...invoiceScope.bind)
            .first<{ open_count: number; balance_cents: number }>()
            .catch(() => null)
        : Promise.resolve(null),
      canViewFinance
        ? db
            .prepare(
              `SELECT COUNT(*) AS overdue_count, COALESCE(SUM(i.balance_cents), 0) AS overdue_balance_cents
               FROM invoices i
               WHERE i.balance_cents > 0 AND i.status IN ('open','partially_paid','overdue')
                 AND i.due_date IS NOT NULL AND i.due_date <> ''
                 AND substr(i.due_date, 1, 10) < ?${invoiceScope.where}`,
            )
            .bind(today, ...invoiceScope.bind)
            .first<{ overdue_count: number; overdue_balance_cents: number }>()
            .catch(() => null)
        : Promise.resolve(null),
      canViewFinance
        ? db
            .prepare(
              `SELECT i.id, i.number, i.status, i.balance_cents, i.due_date, i.branch_id,
                      c.first_name, c.last_name
               FROM invoices i LEFT JOIN customers c ON c.id = i.customer_id
               WHERE i.balance_cents > 0 AND i.status IN ('open','partially_paid','overdue')
                 AND i.due_date IS NOT NULL AND i.due_date <> ''
                 AND substr(i.due_date, 1, 10) < ?${invoiceScope.where}
               ORDER BY i.due_date ASC LIMIT 8`,
            )
            .bind(today, ...invoiceScope.bind)
            .all<Record<string, unknown>>()
            .catch(() => ({ results: [] as Array<Record<string, unknown>> }))
        : Promise.resolve({ results: [] as Array<Record<string, unknown>> }),
      db
        .prepare(
          `SELECT t.*, c.first_name, c.last_name, l.quote_reference, u.display_name AS assigned_name
           FROM admin_tasks t
           LEFT JOIN customers c ON c.id = t.customer_id
           LEFT JOIN leads l ON l.id = t.lead_id
           LEFT JOIN admin_users u ON u.id = t.assigned_admin_user_id
           WHERE t.status IN ('open','in_progress')${taskScope.where}
           ORDER BY
             CASE WHEN t.due_date IS NULL OR t.due_date = '' THEN 1 ELSE 0 END,
             t.due_date ASC,
             CASE t.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END,
             t.created_at DESC
           LIMIT 12`,
        )
        .bind(...taskScope.bind)
        .all<Record<string, unknown>>()
        .catch(() => ({ results: [] as Array<Record<string, unknown>> })),
      db
        .prepare(
          `SELECT
             COALESCE(SUM(CASE WHEN t.status IN ('open','in_progress') THEN 1 ELSE 0 END), 0) AS open,
             COALESCE(SUM(CASE WHEN t.status IN ('open','in_progress') AND t.due_date IS NOT NULL AND t.due_date <> '' AND t.due_date < ? THEN 1 ELSE 0 END), 0) AS overdue,
             COALESCE(SUM(CASE WHEN t.status IN ('open','in_progress') AND t.due_date = ? THEN 1 ELSE 0 END), 0) AS due_today
           FROM admin_tasks t WHERE 1 = 1${taskScope.where}`,
        )
        .bind(today, today, ...taskScope.bind)
        .first<{ open: number; overdue: number; due_today: number }>()
        .catch(() => null),
      canViewFinance
        ? db
            .prepare(
              `SELECT p.id, p.invoice_id, p.amount_cents, p.status, p.provider, p.received_at, p.created_at,
                      c.first_name, c.last_name, c.id AS customer_id
               FROM payments p LEFT JOIN customers c ON c.id = p.customer_id
               ORDER BY COALESCE(p.received_at, p.created_at) DESC LIMIT 6`,
            )
            .all<Record<string, unknown>>()
            .catch(() => ({ results: [] as Array<Record<string, unknown>> }))
        : Promise.resolve({ results: [] as Array<Record<string, unknown>> }),
      db
        .prepare(
          `SELECT a.id, a.reference, a.status, a.start_at, a.updated_at, a.branch_id,
                  c.first_name, c.last_name
           FROM appointments a JOIN customers c ON c.id = a.customer_id
           WHERE a.status IN ('completed','cancelled','no_show','in_progress')${scheduleScope.where}
           ORDER BY a.updated_at DESC LIMIT 6`,
        )
        .bind(...scheduleScope.bind)
        .all<Record<string, unknown>>()
        .catch(() => ({ results: [] as Array<Record<string, unknown>> })),
    ]);
    const financeSummary = canViewFinance
      ? {
          canView: true,
          outstandingCount: Number(financeOpenRow?.open_count ?? 0),
          outstandingBalanceCents: Number(financeOpenRow?.balance_cents ?? 0),
          overdueCount: Number(overdueSummaryRow?.overdue_count ?? 0),
          overdueBalanceCents: Number(overdueSummaryRow?.overdue_balance_cents ?? 0),
          failedPaymentEvents: Number(failedPaymentEvents ?? 0),
          overdueInvoices: overdueInvoiceRows.results ?? [],
        }
      : { canView: false };
    const tasksSummary = {
      open: Number(taskCounts?.open ?? 0),
      overdue: Number(taskCounts?.overdue ?? 0),
      dueToday: Number(taskCounts?.due_today ?? 0),
    };
    const alertKeys = [
      'requests.pending',
      'documents.unsigned',
      'finance.outstanding_invoices',
      'recurring.worker_failures',
      'checkout.sessions',
      'booking.commitments',
      'finance.reconciliation',
      'communications.booking',
      'payments.events',
      'leads.new',
      'leads.delivery',
      'security.owner_mfa',
      'jobs.unassigned',
      'staffing.pending',
    ];
    const alertStates = await readAlertStates(db, alertKeys);
    const availabilityAlerts = await readAvailabilityAlerts(
      db,
      actor.role === 'owner' ? null : actor.branchId,
    );
    const bookingReviewAlerts = await readBookingReviewAlerts(
      db,
      actor.role === 'owner' ? null : actor.branchId,
    );
    for (const alert of bookingReviewAlerts) {
      alertStates.set(alert.alert_key, {
        alert_key: alert.alert_key,
        status: alert.status,
        acknowledged_at: alert.acknowledged_at,
        resolved_at: alert.resolved_at,
        resolution_note: alert.resolution_note,
        dismissed_at: alert.dismissed_at,
        updated_at: alert.updated_at,
        last_seen_at: alert.last_seen_at,
      });
    }
    for (const alert of availabilityAlerts) {
      alertStates.set(alert.alert_key, {
        alert_key: alert.alert_key,
        status: alert.status,
        acknowledged_at: alert.acknowledged_at,
        resolved_at: alert.resolved_at,
        resolution_note: alert.resolution_note,
        dismissed_at: alert.dismissed_at,
        updated_at: alert.updated_at,
        last_seen_at: alert.last_seen_at,
      });
    }
    const nowMs = Date.now();
    const [
      checkoutRows,
      workerRows,
      unsignedRows,
      invoiceRows,
      pendingRequestRows,
      failedCommitmentRows,
      reconciliationRows,
      failedPaymentRows,
      failedLeadRows,
    ] = await Promise.all([
      db
        .prepare(
          `SELECT cs.id, cs.quote_reference, cs.status, cs.amount_cents, cs.created_at, cs.expires_at, cs.stripe_session_id,
                  (SELECT br.customer_id FROM booking_requests br
                    WHERE br.quote_reference = cs.quote_reference LIMIT 1) AS customer_id
           FROM checkout_sessions cs
           WHERE cs.status = 'failed' OR (cs.status = 'open' AND cs.created_at < datetime('now','-35 minutes'))
           ORDER BY cs.created_at DESC LIMIT 200`,
        )
        .all<Record<string, unknown>>(),
      db
        .prepare(
          `SELECT run_key, status, started_at, finished_at, errors, detail_json
           FROM recurring_worker_runs
           WHERE status = 'failed'
             AND started_at > COALESCE((SELECT MAX(started_at) FROM recurring_worker_runs WHERE status = 'completed'), '')
           ORDER BY started_at DESC LIMIT 50`,
        )
        .all<Record<string, unknown>>(),
      db
        .prepare(
          `SELECT id, bundle_code, packet_name, signer_email, status, created_at, branch_id
           FROM signing_requests WHERE status IN ('pending','partially_signed')
           ORDER BY created_at DESC LIMIT 50`,
        )
        .all<Record<string, unknown>>(),
      db
        .prepare(
          `SELECT id, number, balance_cents, due_date, created_at, customer_id, branch_id
           FROM invoices WHERE balance_cents > 0 AND status IN ('open','partially_paid','overdue')
           ORDER BY created_at DESC LIMIT 50`,
        )
        .all<Record<string, unknown>>(),
      db
        .prepare(
          `SELECT r.id, r.quote_reference, r.created_at, r.start_at, r.payment_status, r.branch_id,
                  c.first_name, c.last_name
           FROM booking_requests r LEFT JOIN customers c ON c.id = r.customer_id
           WHERE r.status = 'pending' AND r.archived_at IS NULL AND r.closed_at IS NULL AND r.is_test = 0
           ORDER BY r.created_at DESC LIMIT 50`,
        )
        .all<Record<string, unknown>>(),
      db
        .prepare(
          `SELECT id, state, updated_at FROM booking_commitments
           WHERE state IN ('failed','calendar_created') OR (state = 'pending' AND updated_at < datetime('now','-10 minutes'))
           ORDER BY updated_at DESC LIMIT 50`,
        )
        .all<Record<string, unknown>>(),
      db
        .prepare('SELECT id, created_at, issue_type FROM payment_reconciliation_issues ORDER BY created_at DESC LIMIT 50')
        .all<Record<string, unknown>>()
        .catch(() => ({ results: [] as Array<Record<string, unknown>> })),
      db
        .prepare(
          "SELECT id, status, created_at FROM payment_events WHERE status IN ('failed','incomplete') ORDER BY created_at DESC LIMIT 50",
        )
        .all<Record<string, unknown>>(),
      db
        .prepare(
          "SELECT id, delivery_status, created_at, quote_reference, branch_id FROM leads WHERE delivery_status = 'failed' ORDER BY created_at DESC LIMIT 50",
        )
        .all<Record<string, unknown>>(),
    ]);

    const activeCheckoutRows = (checkoutRows.results ?? []).filter((row) => {
      if (String(row.status) !== 'failed') return false;
      const failedAt = Date.parse(String(row.created_at ?? '')) || 0;
      const quote = String(row.quote_reference ?? '');
      // Only the same quote or the same customer can resolve a failed checkout.
      // An unrelated customer's later success must never hide this failure.
      if (quote && (completedByQuote.get(quote) ?? 0) > failedAt) return false;
      const paidRequest = quote ? paidByQuote.get(quote) : undefined;
      if (paidRequest && paidRequest.at > failedAt) return false;
      const customerId = String(row.customer_id ?? paidRequest?.customerId ?? '');
      if (customerId && (paidByCustomer.get(customerId) ?? 0) > failedAt) return false;
      return true;
    });
    failedCheckouts = activeCheckoutRows.length;
    const checkoutCategories = new Map<string, number>();
    for (const row of activeCheckoutRows) {
      const classification = classifyCheckout(row, nowMs);
      checkoutCategories.set(
        classification.category,
        (checkoutCategories.get(classification.category) ?? 0) + 1,
      );
    }
    const checkoutRootCause = [...checkoutCategories.entries()]
      .map(([category, amount]) => `${amount} ${category.toLowerCase()}`)
      .join('; ') || 'No checkout failure has occurred since the last successful payment.';
    const checkoutRecords = activeCheckoutRows.slice(0, 8).map((row) => {
      const classification = classifyCheckout(row, nowMs);
      return {
        label: String(row.quote_reference ?? row.id ?? 'Checkout session'),
        detail: `${classification.category} · ${new Date(String(row.created_at)).toLocaleString('en-US', { timeZone: bookingConfig.timeZone })}`,
      };
    });
    const workerRootCauses = new Map<string, number>();
    let workerLatestDetail = '';
    for (const row of workerRows.results ?? []) {
      const detail = String(row.detail_json ?? '');
      if (!workerLatestDetail) workerLatestDetail = detail;
      const cause = workerRootCause(detail);
      workerRootCauses.set(cause, (workerRootCauses.get(cause) ?? 0) + 1);
    }
    const unresolvedPlanRows = await db
      .prepare(
        `SELECT id, branch_id, status, sync_status, sync_error, updated_at
         FROM recurring_plans
         WHERE status = 'active'
           AND COALESCE(NULLIF(sync_status, ''), 'pending') NOT IN ('fully_scheduled', 'synced', 'deferred')
         ORDER BY updated_at DESC LIMIT 100`,
      )
      .all<{
        id: string;
        branch_id: string | null;
        status: string;
        sync_status: string;
        sync_error: string;
        updated_at: string | null;
      }>();
    const unresolvedWorkerPlans = (unresolvedPlanRows.results ?? []).filter(
      (plan) => !actor.branchId || plan.branch_id === actor.branchId,
    );
    failedWorkerRuns = unresolvedWorkerPlans.length;
    const currentPlanCauses = [
      ...new Set(
        unresolvedWorkerPlans
          .map((plan) => String(plan.sync_error ?? '').trim())
          .filter(Boolean)
          .map((detail) => workerRootCause(detail)),
      ),
    ];
    const recurringRootCause = currentPlanCauses.length
      ? `${failedWorkerRuns} active plan(s): ${currentPlanCauses.join('; ')}`
      : [...workerRootCauses.entries()]
          .map(([cause, amount]) => `${amount} run(s): ${cause}`)
          .join(' ') || 'No active recurring synchronization issue is recorded.';
    const unresolvedUpdatedTimes = unresolvedWorkerPlans
      .map((plan) => String(plan.updated_at ?? '').trim())
      .filter(Boolean)
      .sort();
    const workerFirst =
      unresolvedUpdatedTimes[0] ??
      (workerRows.results ?? []).at(-1)?.started_at ??
      null;
    const workerLast =
      unresolvedUpdatedTimes.at(-1) ??
      (workerRows.results ?? [])[0]?.started_at ??
      null;
    const workerRecords = unresolvedWorkerPlans.slice(0, 6).map((plan) => ({
      label: `Recurring plan ${plan.id.slice(0, 12)}…`,
      detail: `${plan.sync_status}${plan.sync_error ? ` — ${plan.sync_error.slice(0, 160)}` : ''}`,
    }));
    const workerBranch =
      unresolvedWorkerPlans.length > 0 &&
      new Set(unresolvedWorkerPlans.map((plan) => plan.branch_id)).size === 1
        ? unresolvedWorkerPlans[0]?.branch_id ?? undefined
        : undefined;
    const heartbeatScope = scope(actor, 'branch_id');
    const [workerPlanCountRow, latestWorkerRun] = await Promise.all([
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM recurring_plans
           WHERE status = 'active' AND window IS NOT NULL AND start_time IS NOT NULL
             AND duration_minutes IS NOT NULL${heartbeatScope.where}`,
        )
        .bind(...heartbeatScope.bind)
        .first<{ n: number }>(),
      db
        .prepare(
          'SELECT status, started_at FROM recurring_worker_runs ORDER BY started_at DESC LIMIT 1',
        )
        .first<{ status: string; started_at: string }>(),
    ]);
    const scannableActivePlans = Number(workerPlanCountRow?.n ?? 0);
    const latestWorkerStarted = Date.parse(String(latestWorkerRun?.started_at ?? ''));
    const workerHeartbeatStale =
      scannableActivePlans > 0 &&
      (!Number.isFinite(latestWorkerStarted) ||
        Date.parse(now) - latestWorkerStarted > 36 * 60 * 60 * 1000);
    const workerVerified =
      failedWorkerRuns === 0 && latestWorkerRun?.status === 'completed' && Boolean(latestWorkerRun?.started_at);
    if (workerVerified) {
      const existingState = alertStates.get('recurring.worker_failures');
      if (existingState && ['new', 'acknowledged', 'investigating'].includes(existingState.status)) {
        const completedAt = String(latestWorkerRun?.started_at ?? '');
        const completedMs = Date.parse(completedAt);
        const seenMs = Date.parse(String(existingState.last_seen_at ?? ''));
        if (Number.isFinite(completedMs) && (!Number.isFinite(seenMs) || completedMs >= seenMs)) {
          const note = `Automatically verified after a successful scheduled recurring worker run at ${completedAt}.`;
          await db
            .prepare(
              `UPDATE operational_alerts
               SET status = 'resolved', resolved_at = ?, resolved_by_admin_user_id = NULL,
                   resolution_note = ?, dismissed_at = NULL, dismissed_by_admin_user_id = NULL,
                   last_seen_at = ?, updated_at = ?
               WHERE alert_key = 'recurring.worker_failures'`,
            )
            .bind(now, note, completedAt, now)
            .run()
            .catch(() => undefined);
          await audit(db, {
            actorUserId: null,
            action: 'operations.alert_auto_resolved',
            entityType: 'operational_alert',
            entityId: 'recurring.worker_failures',
            detail: `completed_run=${completedAt}`,
          }).catch(() => undefined);
          alertStates.set('recurring.worker_failures', {
            ...existingState,
            status: 'resolved',
            resolved_at: now,
            resolution_note: note,
            last_seen_at: completedAt,
            updated_at: now,
          });
        }
      }
    }
    const workerStatus = {
      latestRunStatus: latestWorkerRun?.status ?? null,
      latestRunStartedAt: latestWorkerRun?.started_at ?? null,
      unresolvedPlans: failedWorkerRuns,
      verified: workerVerified,
      awaitingScheduledVerification:
        failedWorkerRuns === 0 &&
        !workerVerified &&
        latestWorkerRun?.status === 'failed',
    };

    const alerts: AlertRecord[] = [];
    const financeAlertKeys = new Set([
      'finance.outstanding_invoices',
      'checkout.sessions',
      'finance.reconciliation',
      'payments.events',
    ]);
    const addAlert = (input: Omit<AlertRecord, 'status'>): void => {
      if (input.count <= 0) return;
      if (!canViewFinance && financeAlertKeys.has(input.key)) return;
      const state = alertStates.get(input.key);
      if (alertResolutionSuppresses(state, input.lastSeen)) return;
      const previousClosed = state?.status === 'resolved' || state?.status === 'dismissed';
      const reopenedAfterRead =
        state?.status === 'acknowledged' &&
        Boolean(state.acknowledged_at && input.lastSeen && String(input.lastSeen) > state.acknowledged_at);
      const escalation = alertEscalation(state, nowMs);
      const owner = incidentOwner(input.key, input.kind);
      alerts.push({
        ...input,
        status: previousClosed || reopenedAfterRead ? 'new' : state?.status ?? 'new',
        ...(state?.acknowledged_at ? { acknowledgedAt: state.acknowledged_at } : {}),
        ...(state?.resolved_at ? { resolvedAt: state.resolved_at } : {}),
        ...(state?.resolution_note ? { resolutionNote: state.resolution_note } : {}),
        ...(state?.dismissed_at ? { dismissedAt: state.dismissed_at } : {}),
        escalated: escalation.escalated,
        escalationHours: escalation.staleHours,
        escalationReason: escalation.reason,
        ownerLabel: owner.label,
        ownerRole: owner.role,
      });
    };

    for (const alert of bookingReviewAlerts) {
      if (alert.status === 'resolved' || alert.status === 'dismissed') continue;
      const detail = alert.detail;
      const issues = Array.isArray(detail.issues)
        ? (detail.issues as Array<Record<string, unknown>>)
        : [];
      const requestId = String(detail.requestId ?? '');
      addAlert({
        key: alert.alert_key,
        kind: 'booking_review',
        severity: alert.severity,
        title: alert.title || 'Booking requires operational review',
        message: alert.explanation || String(detail.problem ?? ''),
        explanation:
          alert.explanation ||
          'A customer booking or reservation requires management review before it can be confirmed.',
        rootCause: alert.root_cause || String(detail.rootCause ?? 'booking_review'),
        recommendation:
          alert.recommendation ||
          String(detail.recommendation ?? 'Open the request and confirm staffing or contact the customer.'),
        count: 1,
        firstSeen: alert.first_seen_at || null,
        lastSeen: alert.last_seen_at || null,
        view: 'calendar',
        branchId: String(detail.branchId ?? '') || undefined,
        records: [
          {
            label: String(detail.reference ?? alert.alert_key),
            detail: [
              String(detail.customer ?? 'Customer'),
              String(detail.service ?? 'Cleaning'),
              [String(detail.requestedDate ?? ''), String(detail.requestedWindow ?? '')].filter(Boolean).join(' '),
              String(detail.travelWarningLevel ?? '') ? `travel ${String(detail.travelWarningLevel)}` : '',
              issues.length ? `${issues.length} issue(s)` : '',
            ]
              .filter(Boolean)
              .join(' · '),
            ...(requestId ? { id: requestId } : {}),
          },
        ],
        canRecheck: true,
      });
    }

    for (const alert of availabilityAlerts) {
      const detail = alert.detail;
      const active = detail.active === true || detail.active === 1;
      addAlert({
        key: alert.alert_key,
        kind: 'booking_availability',
        severity: 'high',
        title: alert.title || 'Residential booking availability failure',
        message:
          detail.workflow === 'scheduled_availability_probe'
            ? active
              ? 'The scheduled booking-health probe detected a degraded booking service.'
              : 'A later scheduled booking-health probe recovered.'
            : `${Math.max(0, Number(detail.count) || 0)} customer availability failure(s) recorded${active ? '; the latest check failed' : '; a later check recovered'}.`,
        explanation:
          alert.explanation ||
          'Customers may be unable to retrieve or reserve appointment times while this remains active.',
        rootCause: alert.root_cause || String(detail.category ?? 'unknown'),
        recommendation:
          alert.recommendation ||
          'Check the booking calendar, hold store and deploy health, then verify the public estimator before closing the incident.',
        count: active ? Math.max(1, Number(detail.count) || 1) : 0,
        firstSeen: alert.first_seen_at || null,
        lastSeen: alert.last_seen_at || null,
        view: 'calendar',
        ...(detail.branch ? { branchId: String(detail.branch) } : {}),
        records: [],
        canRecheck: true,
      });
    }

    const pendingFirst = stringOrNull((pendingRequestRows.results ?? []).at(-1)?.created_at);
    const pendingLast = stringOrNull((pendingRequestRows.results ?? [])[0]?.created_at);
    addAlert({
      key: 'requests.pending',
      kind: 'pending_requests',
      severity: 'medium',
      title: 'Pending reservation requests',
      message: `${requests} pending reservation request(s) need a decision.`,
      explanation:
        'These customers submitted a request but do not have a confirmed appointment. Test records and archived requests are excluded.',
      rootCause:
        'Requests remain pending until the owner reviews scope, availability, payment and any required documents. No customer email is sent by opening this view.',
      recommendation:
        'Review the filtered list, confirm eligible requests, decline or archive duplicates, and mark internal test requests as test data before archiving them.',
      count: requests,
      firstSeen: pendingFirst,
      lastSeen: pendingLast,
      view: 'calendar',
      filter: 'pending',
      branchId: stringOrNull((pendingRequestRows.results ?? [])[0]?.branch_id) ?? undefined,
      records: (pendingRequestRows.results ?? []).slice(0, 8).map((row) => ({
        label: String(row.quote_reference ?? row.id ?? 'Request'),
        detail: `${[row.first_name, row.last_name].filter(Boolean).join(' ') || 'Unlinked customer'} · ${new Date(String(row.start_at ?? row.created_at)).toLocaleString('en-US', { timeZone: bookingConfig.timeZone })}`,
        ...(row.id ? { id: String(row.id) } : {}),
      })),
      canRecheck: true,
    });
    addAlert({
      key: 'documents.unsigned',
      kind: 'unsigned_agreements',
      severity: 'medium',
      title: 'Agreement packets awaiting signature',
      message: `${unsignedAgreements} agreement packet(s) are waiting for signature.`,
      explanation:
        'A signing link has been created but every required document is not signed yet. The request may be expired, partially signed, or waiting on the customer.',
      rootCause:
        'Signing links expire after seven days. A customer may also have stopped before completing every required signature.',
      recommendation:
        'Open Documents & Agreements, review the request and signer, and resend only when the owner authorizes customer contact.',
      count: unsignedAgreements,
      firstSeen: stringOrNull((unsignedRows.results ?? []).at(-1)?.created_at),
      lastSeen: stringOrNull((unsignedRows.results ?? [])[0]?.created_at),
      view: 'documents',
      branchId: stringOrNull((unsignedRows.results ?? [])[0]?.branch_id) ?? undefined,
      records: (unsignedRows.results ?? []).slice(0, 8).map((row) => ({
        label: String(row.packet_name || row.bundle_code || 'Signing request'),
        detail: `${String(row.signer_email || 'No signer email')} · ${String(row.status)} · ${new Date(String(row.created_at)).toLocaleString('en-US', { timeZone: bookingConfig.timeZone })}`,
        ...(row.id ? { id: String(row.id) } : {}),
      })),
      canRecheck: true,
    });
    addAlert({
      key: 'finance.outstanding_invoices',
      kind: 'outstanding_invoices',
      severity: 'medium',
      title: 'Outstanding invoice balances',
      message: `${outstandingInvoices} invoice(s) have an outstanding balance.`,
      explanation:
        'The invoice is open, partially paid or overdue. This is a financial follow-up item, not a payment processor failure.',
      rootCause:
        'The customer has not paid the full balance, or a partial payment is still outstanding.',
      recommendation:
        'Open Finance, review the invoice and payment history, and contact the customer only through an owner-approved action.',
      count: outstandingInvoices,
      firstSeen: stringOrNull((invoiceRows.results ?? []).at(-1)?.created_at),
      lastSeen: stringOrNull((invoiceRows.results ?? [])[0]?.created_at),
      view: 'finance',
      branchId: stringOrNull((invoiceRows.results ?? [])[0]?.branch_id) ?? undefined,
      records: (invoiceRows.results ?? []).slice(0, 8).map((row) => ({
        label: String(row.number ?? row.id ?? 'Invoice'),
        detail: `Balance $${(Number(row.balance_cents ?? 0) / 100).toFixed(2)}${row.due_date ? ` · due ${String(row.due_date)}` : ''}`,
        ...(row.id ? { id: String(row.id) } : {}),
      })),
      canRecheck: true,
    });
    addAlert({
      key: 'recurring.worker_failures',
      kind: 'recurring_worker',
      severity: 'high',
      title: 'Recurring plans needing synchronization',
      message: `${failedWorkerRuns} active recurring plan(s) still need synchronization.`,
      explanation:
        'Only active plans with unresolved current scheduling state are counted. Deferred occurrences outside the rolling booking window are not failures, and historical failed runs clear when the plan is fully scheduled.',
      rootCause: recurringRootCause || workerLatestDetail.slice(0, 400),
      recommendation:
        'Open Recurring Plans, review the specific plan failure and its intended start date, correct any property location or schedule issue, then retry. Reauthorize Google Calendar only if the latest retry reports an authentication failure.',
      count: failedWorkerRuns,
      firstSeen: stringOrNull(workerFirst),
      lastSeen: stringOrNull(workerLast),
      view: 'recurring',
      ...(workerBranch ? { branchId: workerBranch } : {}),
      records: workerRecords,
      canRecheck: true,
    });
    if (workerHeartbeatStale) {
      addAlert({
        key: 'recurring.worker_heartbeat',
        kind: 'recurring_worker',
        severity: 'high',
        title: 'Recurring worker health check missing',
        message: `No recurring synchronization attempt is recorded in the last 36 hours for ${scannableActivePlans} active plan(s).`,
        explanation:
          'A recent scheduled worker attempt is required even when historical appointments still exist. Deferred dates outside the current window do not require a failed run, but the rolling horizon still must be reviewed.',
        rootCause: latestWorkerRun?.started_at
          ? `The latest recorded worker run started ${latestWorkerRun.started_at} (${latestWorkerRun.status}).`
          : 'No recurring worker run is recorded.',
        recommendation:
          'Verify the daily recurring Worker trigger and endpoint authorization in Cloudflare, then allow or trigger the normal scheduled run.',
        count: scannableActivePlans,
        firstSeen: latestWorkerRun?.started_at ?? null,
        lastSeen: latestWorkerRun?.started_at ?? null,
        view: 'recurring',
        records: [],
        canRecheck: true,
      });
    }
    addAlert({
      key: 'checkout.sessions',
      kind: 'checkout_failure',
      severity: 'medium',
      title: 'Checkout sessions needing review',
      message: `${failedCheckouts} unresolved checkout failure(s); ${abandonedCheckouts} abandoned session(s) are informational.`,
      explanation:
        'A failed session remains unresolved until the same quote or the same customer later completes payment. An unrelated successful checkout never hides another customer’s failure.',
      rootCause: checkoutRootCause,
      recommendation:
        'Open the filtered checkout list. Investigate current setup/provider failures; leave ordinary abandoned sessions and already-resolved failures as history. Never message customers automatically.',
      count: failedCheckouts,
      firstSeen: stringOrNull(activeCheckoutRows.at(-1)?.created_at),
      lastSeen: stringOrNull(activeCheckoutRows[0]?.created_at),
      view: 'finance',
      filter: 'checkout',
      records: checkoutRecords,
      canRecheck: true,
    });
    addAlert({
      key: 'booking.commitments',
      kind: 'booking_recovery',
      severity: 'high',
      title: 'Booking commitments need reconciliation',
      message: `${failedCommitments} booking commitment(s) need reconciliation.`,
      explanation: 'A paid or confirmed booking commitment did not reach a clean final state.',
      rootCause: 'The commitment is failed, partially created, or has been pending for more than ten minutes.',
      recommendation: 'Open New Booking and reconcile the commitment before creating another appointment or charge.',
      count: failedCommitments,
      firstSeen: stringOrNull((failedCommitmentRows.results ?? []).at(-1)?.updated_at),
      lastSeen: stringOrNull((failedCommitmentRows.results ?? [])[0]?.updated_at),
      view: 'new-booking',
      records: (failedCommitmentRows.results ?? []).slice(0, 6).map((row) => ({
        label: String(row.id ?? 'Commitment'),
        detail: `${String(row.state ?? '')} · ${String(row.updated_at ?? '')}`,
      })),
      canRecheck: true,
    });
    addAlert({
      key: 'finance.reconciliation',
      kind: 'financial_reconciliation',
      severity: 'high',
      title: 'Financial reconciliation issues',
      message: `${financialIssues} financial reconciliation issue(s) are open.`,
      explanation: 'A payment or ledger record does not reconcile with the expected financial state.',
      rootCause: 'The reconciliation issue was recorded for manual review.',
      recommendation: 'Open Finance and reconcile the payment before changing any financial record.',
      count: financialIssues,
      firstSeen: stringOrNull((reconciliationRows.results ?? []).at(-1)?.created_at),
      lastSeen: stringOrNull((reconciliationRows.results ?? [])[0]?.created_at),
      view: 'finance',
      records: (reconciliationRows.results ?? []).slice(0, 6).map((row) => ({
        label: String(row.issue_type ?? row.id ?? 'Issue'),
        detail: String(row.created_at ?? ''),
      })),
      canRecheck: true,
    });
    addAlert({
      key: 'communications.booking',
      kind: 'booking_notification',
      severity: 'medium',
      title: 'Booking emails failed to send',
      message: `${failedNotifications} booking email(s) failed to send.`,
      explanation: 'The booking itself may be valid; only the email delivery failed.',
      rootCause: 'The email provider rejected or could not be reached. Provider acceptance is not inbox proof.',
      recommendation: 'Open Calendar & Requests, review the notification status, and retry only when owner-approved.',
      count: failedNotifications,
      firstSeen: null,
      lastSeen: null,
      view: 'calendar',
      records: [],
      canRecheck: true,
    });
    addAlert({
      key: 'payments.events',
      kind: 'payment_event',
      severity: 'high',
      title: 'Payment events failed or are incomplete',
      message: `${failedPaymentEvents} payment event(s) failed or are incomplete.`,
      explanation: 'A webhook or payment event did not finish processing.',
      rootCause: 'The event was recorded as failed or incomplete and must be reconciled against the provider.',
      recommendation: 'Open Finance and inspect the event before retrying or changing a booking.',
      count: failedPaymentEvents,
      firstSeen: stringOrNull((failedPaymentRows.results ?? []).at(-1)?.created_at),
      lastSeen: stringOrNull((failedPaymentRows.results ?? [])[0]?.created_at),
      view: 'finance',
      records: (failedPaymentRows.results ?? []).slice(0, 6).map((row) => ({
        label: String(row.quote_reference ?? row.id ?? 'Payment event'),
        detail: `${String(row.status ?? '')} · ${String(row.created_at ?? '')}`,
      })),
      canRecheck: true,
    });
    addAlert({
      key: 'leads.new',
      kind: 'new_inquiries',
      severity: 'medium',
      title: 'New legitimate customer inquiries',
      message: `${leads} actionable sales inquir${leads === 1 ? 'y is' : 'ies are'} awaiting review.`,
      explanation:
        'Test records, duplicates, archived, lost, converted and reservation attempts are excluded. Pending reservations have their own workflow.',
      rootCause: 'A customer submitted a non-reservation inquiry that has not been closed or converted.',
      recommendation: 'Open Leads & Inquiries, review the inquiry, and contact the customer only through an owner-approved action.',
      count: leads,
      firstSeen: stringOrNull((recent.results ?? []).filter((row) => String(row.request_type ?? '') !== 'reservation_request').at(-1)?.created_at),
      lastSeen: stringOrNull((recent.results ?? []).find((row) => String(row.request_type ?? '') !== 'reservation_request')?.created_at),
      view: 'leads',
      ...(actor.branchId ? { branchId: actor.branchId } : {}),
      records: (recent.results ?? [])
        .filter((row) => String(row.request_type ?? '') !== 'reservation_request')
        .slice(0, 6)
        .map((row) => ({
          label: String(row.quote_reference ?? row.id ?? 'Inquiry'),
          detail: `${[row.first_name, row.last_name].filter(Boolean).join(' ') || 'Unlinked customer'}${row.email ? ` · ${row.email}` : ''}`,
          ...(row.id ? { id: String(row.id) } : {}),
        })),
      canRecheck: true,
    });    addAlert({
      key: 'leads.delivery',
      kind: 'lead_delivery',
      severity: 'medium',
      title: 'Lead notifications failed delivery',
      message: `${failedLeads} lead notification(s) failed delivery.`,
      explanation: 'The inquiry was stored, but the owner notification did not reach the provider.',
      rootCause: 'The provider failed or the delivery configuration is incomplete.',
      recommendation: 'Open Leads & Inquiries, review the stored request, and retry delivery when appropriate.',
      count: failedLeads,
      firstSeen: stringOrNull((failedLeadRows.results ?? []).at(-1)?.created_at),
      lastSeen: stringOrNull((failedLeadRows.results ?? [])[0]?.created_at),
      view: 'leads',
      branchId: stringOrNull((failedLeadRows.results ?? [])[0]?.branch_id) ?? undefined,
      records: (failedLeadRows.results ?? []).slice(0, 6).map((row) => ({
        label: String(row.quote_reference ?? row.id ?? 'Lead'),
        detail: String(row.created_at ?? ''),
      })),
      canRecheck: true,
    });
    addAlert({
      key: 'security.owner_mfa',
      kind: 'security_mfa',
      severity: 'high',
      title: 'Owner two-step verification is missing',
      message: 'An active owner account does not have two-step verification enabled.',
      explanation: 'The owner account can sign in without a second factor.',
      rootCause: 'MFA enrollment has not been completed for this active owner account.',
      recommendation: 'Open Settings & Audit and complete MFA enrollment for the owner account.',
      count: ownerMfaMissing,
      firstSeen: null,
      lastSeen: null,
      view: 'settings',
      records: [],
      canRecheck: true,
    });
    addAlert({
      key: 'staffing.pending',
      kind: 'staffing_pending',
      severity: 'high',
      title: 'Additional cleaners are required',
      message: `${staffingPending} confirmed job(s) still need an additional cleaner.`,
      explanation:
        'The customer selected a time that is operationally feasible with a larger crew. The appointment time and any payment are preserved, but the missing crew is not secured yet.',
      rootCause:
        'The quoted labor hours cannot be completed by the assigned crew inside the published operating window.',
      recommendation:
        'Open the Job File, assign an eligible additional cleaner, or contact the customer with a reschedule or refund option. The warning clears when staffing is resolved.',
      count: staffingPending,
      firstSeen: stringOrNull((staffingRows.results ?? [])[0]?.start_at),
      lastSeen: stringOrNull((staffingRows.results ?? []).at(-1)?.start_at),
      view: 'jobs',
      branchId: stringOrNull((staffingRows.results ?? [])[0]?.branch_id) ?? undefined,
      records: (staffingRows.results ?? []).slice(0, 8).map((row) => ({
        label: String(row.reference ?? row.id ?? 'Appointment'),
        detail: `${[row.first_name, row.last_name].filter(Boolean).join(' ') || 'Customer'} · ${new Date(String(row.start_at)).toLocaleString('en-US', { timeZone: bookingConfig.timeZone })} · crew ${String(row.crew_size ?? '?')} · ${String(row.staffing_reason ?? '')}`,
        ...(row.id ? { id: String(row.id) } : {}),
      })),
      canRecheck: true,
    });
    addAlert({
      key: 'jobs.unassigned',
      kind: 'unassigned_jobs',
      severity: 'medium',
      title: 'Upcoming jobs without an assigned cleaner',
      message: `${unassignedJobs} upcoming job(s) have no assigned cleaner.`,
      explanation: 'The appointment exists but no active team member is assigned.',
      rootCause: 'The job has not been assigned manually or by an authorized automatic dispatch run.',
      recommendation: 'Open Jobs & Team, review the unassigned queue, and assign an eligible cleaner.',
      count: unassignedJobs,
      firstSeen: null,
      lastSeen: null,
      view: 'jobs',
      ...(actor.branchId ? { branchId: actor.branchId } : {}),
      records: [],
      canRecheck: true,
    });
    const alertHistory = [...alertStates.values()]
      .filter((state) => state.status === 'resolved' || state.status === 'dismissed')
      .map((state) => ({
        key: state.alert_key,
        status: state.status,
        resolvedAt: state.resolved_at,
        dismissedAt: state.dismissed_at,
        note: state.resolution_note,
        updatedAt: state.updated_at,
      }));

    const observability = {
      openAlerts: alerts.length,
      escalatedAlerts: alerts.filter((alert) => alert.escalated === true).length,
      highSeverityAlerts: alerts.filter(
        (alert) => alert.severity === 'high' || alert.severity === 'critical',
      ).length,
      oldestAcknowledgedAt:
        alerts
          .map((alert) => alert.acknowledgedAt)
          .filter((value): value is string => Boolean(value))
          .sort()[0] ?? null,
      workerVerified: workerStatus.verified === true,
      bookingAvailabilityHealthy: availabilityAlerts.filter((alert) => alert.detail?.active === true || alert.detail?.active === 1).length === 0,
      notificationFailures: failedNotifications,
      paymentFailures: failedPaymentEvents,
      note:
        'Lightweight first-party observability from D1 operational records and scheduled probes. External APM/latency telemetry is not configured; use Cloudflare logs for raw request timings.',
    };
    return json({
      ok: true,
      observability,
      actor: { name: actor.name, role: actor.role, branchId: actor.branchId },
      counts: {
        customers,
        leads,
        requests,
        upcomingAppointments: appointments,
        activeGifts: gifts,
        failedLeadDeliveries: failedLeads,
        failedCommitments,
        financialIssues,
        failedNotifications,
        failedPaymentEvents,
        failedWorkerRuns,
        failedWorkerRunsHistory,
        recentFailedWorkerRuns,
        abandonedCheckouts,
        failedCheckoutsHistory,
        todayJobs,
        tomorrowJobs,
        unassignedJobs,
        staffingPending,
        unsignedAgreements,
        outstandingInvoices,
        failedCommunications,
        failedCheckouts,
        ownerMfaMissing,
      },
      alerts,
      alertHistory,
      today,
      canViewFinance,
      todaySchedule: todayScheduleRows.results ?? [],
      upcomingSchedule: upcomingScheduleRows.results ?? [],
      financeSummary,
      tasks: taskRows.results ?? [],
      tasksSummary,
      workerStatus,
      recentPayments: recentPaymentsRows.results ?? [],
      recentJobUpdates: recentJobRows.results ?? [],
      recentLeads: recent.results ?? [],
    });
  } catch (error) {
    const status = error instanceof AdminAuthError ? error.status : 500;
    const code = error instanceof AdminAuthError ? error.code : 'overview_failed';
    return json({ ok: false, error: code }, status);
  }
}

export async function onRequestPost(context: { request: Request; env: Env }): Promise<Response> {
  const db = adminDb(context.env);
  if (!db) return json({ ok: false, error: 'database_not_configured' }, 503);
  try {
    const actor = await requireActor(db, context.request, 'lead.write');
    requireCsrf(context.request, actor);
    const body = (await context.request.json().catch(() => ({}))) as Record<string, unknown>;
    if (String(body.action ?? '') === 'acknowledge_all') {
      const alerts = Array.isArray(body.alerts) ? body.alerts.slice(0, 50) : [];
      let updated = 0;
      for (const entry of alerts) {
        const alert = (entry ?? {}) as Record<string, unknown>;
        const key = String(alert.key ?? '').trim();
        if (!key) continue;
        await applyAlertAction(db, actor, {
          alertKey: key,
          action: 'acknowledge',
          note: '',
          title: String(alert.title ?? ''),
          kind: String(alert.kind ?? ''),
        });
        updated += 1;
      }
      return json({ ok: true, updated });
    }
    const action = String(body.action ?? '').trim() as OperationalAlertAction;
    if (!['acknowledge', 'investigate', 'resolve', 'dismiss', 'reopen'].includes(action)) {
      return json({ ok: false, error: 'invalid_action' }, 400);
    }
    const state = await applyAlertAction(db, actor, {
      alertKey: String(body.alertKey ?? ''),
      action,
      note: String(body.note ?? ''),
      title: String(body.title ?? ''),
      kind: String(body.kind ?? ''),
    });
    return json({ ok: true, alert: state });
  } catch (error) {
    return json(
      { ok: false, error: error instanceof AdminAuthError ? error.code : 'alert_update_failed' },
      error instanceof AdminAuthError ? error.status : 500,
    );
  }
}
