import type { AdminActor } from './operations.ts';
import type { D1Database } from './d1.ts';
import { bookingConfig } from '../../config/booking.ts';

export const REPORT_METRIC_DICTIONARY: Array<Record<string, string>> = [
  {
    key: 'financial.quotedCents',
    label: 'Open quoted estimates',
    definition: 'Total value of estimates with status quoted, preliminary or accepted.',
    excludes: 'Draft, expired and void estimates; value is not revenue until invoiced and collected.',
  },
  {
    key: 'financial.invoicedCents',
    label: 'Invoiced (non-void)',
    definition: 'Sum of invoice totals excluding void invoices.',
    excludes: 'Void invoices; quoted work that has not been invoiced.',
  },
  {
    key: 'financial.collectedCents',
    label: 'Collected payments',
    definition: 'Sum of succeeded payment amounts recorded in the payments ledger.',
    excludes: 'Pending, failed and fully refunded payment statuses are not counted as collected.',
  },
  {
    key: 'financial.outstandingCents',
    label: 'Outstanding balances',
    definition: 'Sum of remaining balances on open, partially paid and overdue invoices.',
    excludes: 'Paid, void and draft invoices.',
  },
  {
    key: 'financial.refundedCents',
    label: 'Refunded',
    definition: 'Sum of succeeded refunds in the refunds ledger.',
    excludes: 'Pending or declined refund attempts.',
  },
  {
    key: 'financial.netCollectedCents',
    label: 'Net collected',
    definition: 'Collected payments minus succeeded refunds, floored at zero.',
    excludes: 'Processing fees (not recorded in this ledger).',
  },
  {
    key: 'financial.recurringMonthlyCents',
    label: 'Recurring monthly value',
    definition: 'Active recurring plan price normalized to a monthly value (weekly x 52/12, biweekly x 26/12).',
    excludes: 'Cancelled, completed or paused plans; taxes and add-ons not stored in the plan price.',
  },
  {
    key: 'receivablesAging',
    label: 'Receivables aging',
    definition: 'Open invoice balances grouped by days past due using the invoice due date.',
    excludes: 'Paid and void invoices; days past due are calendar days in the business time zone.',
  },
  {
    key: 'retention',
    label: 'Customer retention',
    definition: 'Repeat customers are customers with at least two completed appointments divided by customers with at least one completed appointment.',
    excludes: 'Cancelled, no-show and future appointments.',
  },
  {
    key: 'conversion',
    label: 'Inquiry and estimate conversion',
    definition: 'Closed win rate = won leads / (won + lost). Estimate acceptance = accepted estimates / decided estimates (accepted + quoted + expired).',
    excludes: 'Test, duplicate and archived inquiries.',
  },
  {
    key: 'leadSources',
    label: 'Lead-source performance',
    definition: 'Inquiry counts and estimated value grouped by lead source, excluding test, duplicate and archived records.',
    excludes: 'Test, duplicate and archived inquiries; value is estimate/payload value, not collected revenue.',
  },
  {
    key: 'labor',
    label: 'Employee labor hours',
    definition: 'Closed work time intervals from timekeeping, grouped by team member.',
    excludes: 'Open intervals and unpaid break/meal time; no surveillance or continuous location tracking.',
  },
  {
    key: 'durationVariance',
    label: 'Job-duration variance',
    definition: 'Actual recorded work minutes minus the appointment estimated duration for completed jobs with timekeeping.',
    excludes: 'Completed jobs without closed work intervals.',
  },
  {
    key: 'schedulingUtilization',
    label: 'Scheduling utilization (next 7 days)',
    definition: 'Scheduled job minutes divided by theoretical capacity (active bookable team members x 7 days x 12 operating hours).',
    excludes: 'Planning-only capacity, time off and travel; treat as a directional indicator.',
  },
  {
    key: 'workerReliability',
    label: 'Recurring worker reliability',
    definition: 'Completed vs failed recurring worker runs in the last 30 days, latest run status and active plans with unresolved sync state.',
    excludes: 'Historical failed runs that were superseded by a completed run are counted only in the 30-day rate.',
  },
  {
    key: 'quality',
    label: 'Operational quality',
    definition: 'Completed-job checklist completion, photo coverage and completed quality-inspection average score in the last 90 days.',
    excludes: 'Draft inspections and appointments that are not completed.',
  },
];

function scope(actor: AdminActor, column: string): { sql: string; bind: unknown[] } {
  if (actor.role === 'owner') return { sql: '', bind: [] };
  if (actor.branchId) return { sql: ` AND ${column} = ?`, bind: [actor.branchId] };
  return { sql: ' AND 1 = 0', bind: [] };
}

export async function operationsReport(
  db: D1Database,
  actor: AdminActor,
): Promise<Record<string, unknown>> {
  const customerBranch = scope(actor, 'primary_branch_id');
  const leadBranch = scope(actor, 'branch_id');
  const appointmentBranch = scope(actor, 'branch_id');
  const invoiceBranch = scope(actor, 'branch_id');
  const paymentBranch = scope(actor, 'branch_id');
  const recurringBranch = scope(actor, 'branch_id');
  const giftBranch = scope(actor, 'branch_id');

  const [
    customers,
    leads,
    appointments,
    invoices,
    payments,
    recurring,
    gifts,
    monthly,
    branches,
    estimates,
    refunds,
    recurringPrices,
  ] = await Promise.all([
    db.prepare(
      `SELECT
         SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active,
         SUM(CASE WHEN status = 'archived' THEN 1 ELSE 0 END) AS archived
       FROM customers WHERE source <> 'financial_system' ${customerBranch.sql}`,
    ).bind(...customerBranch.bind).first<Record<string, number>>(),
    db.prepare(
      `SELECT status, COUNT(*) AS count FROM leads WHERE 1 = 1 ${leadBranch.sql} GROUP BY status`,
    ).bind(...leadBranch.bind).all(),
    db.prepare(
      `SELECT status, COUNT(*) AS count FROM appointments WHERE 1 = 1 ${appointmentBranch.sql} GROUP BY status`,
    ).bind(...appointmentBranch.bind).all(),
    db.prepare(
      `SELECT status, COUNT(*) AS count,
              COALESCE(SUM(total_cents),0) AS total_cents,
              COALESCE(SUM(balance_cents),0) AS balance_cents,
              COALESCE(SUM(discount_cents),0) AS discount_cents
       FROM invoices WHERE 1 = 1 ${invoiceBranch.sql} GROUP BY status`,
    ).bind(...invoiceBranch.bind).all(),
    db.prepare(
      `SELECT provider, status, COUNT(*) AS count, COALESCE(SUM(amount_cents),0) AS total_cents
       FROM payments WHERE 1 = 1 ${paymentBranch.sql} GROUP BY provider, status`,
    ).bind(...paymentBranch.bind).all(),
    db.prepare(
      `SELECT status, COUNT(*) AS count FROM recurring_plans WHERE 1 = 1 ${recurringBranch.sql} GROUP BY status`,
    ).bind(...recurringBranch.bind).all(),
    db.prepare(
      `SELECT status, COUNT(*) AS count, COALESCE(SUM(balance_cents),0) AS balance_cents
       FROM gift_certificates WHERE 1 = 1 ${giftBranch.sql} GROUP BY status`,
    ).bind(...giftBranch.bind).all(),
    db.prepare(
      `SELECT substr(COALESCE(received_at, created_at), 1, 7) AS month,
              COUNT(*) AS payment_count, COALESCE(SUM(amount_cents),0) AS payment_cents
       FROM payments WHERE status = 'succeeded' ${paymentBranch.sql}
       GROUP BY month ORDER BY month DESC LIMIT 12`,
    ).bind(...paymentBranch.bind).all(),
    db.prepare(
      `SELECT id, name, status, timezone, city, state FROM branches ORDER BY name`,
    ).all(),
    db.prepare(
      `SELECT status, COUNT(*) AS count, COALESCE(SUM(total_cents),0) AS total_cents
       FROM estimates WHERE 1 = 1 ${scope(actor, 'branch_id').sql}
       GROUP BY status`,
    ).bind(...scope(actor, 'branch_id').bind).all(),
    db.prepare(
      `SELECT r.status, COUNT(*) AS count, COALESCE(SUM(r.amount_cents),0) AS total_cents
       FROM refunds r JOIN payments p ON p.id = r.payment_id
       WHERE 1 = 1 ${scope(actor, 'p.branch_id').sql}
       GROUP BY r.status`,
    ).bind(...scope(actor, 'p.branch_id').bind).all(),
    db.prepare(
      `SELECT frequency, COALESCE(SUM(ongoing_price_cents),0) AS price_cents
       FROM recurring_plans WHERE status = 'active' ${recurringBranch.sql}
       GROUP BY frequency`,
    ).bind(...recurringBranch.bind).all(),
  ]);

  const invoiceRows = (invoices.results ?? []) as Array<Record<string, unknown>>;
  const paymentRows = (payments.results ?? []) as Array<Record<string, unknown>>;
  const estimateRows = (estimates.results ?? []) as Array<Record<string, unknown>>;
  const refundRows = (refunds.results ?? []) as Array<Record<string, unknown>>;
  const sum = (rows: Array<Record<string, unknown>>, key: string, filter?: (row: Record<string, unknown>) => boolean): number =>
    rows.reduce((total, row) => filter && !filter(row) ? total : total + Number(row[key] ?? 0), 0);
  const invoicedCents = sum(invoiceRows, 'total_cents', (row) => String(row.status) !== 'void');
  const collectedCents = sum(paymentRows, 'total_cents', (row) => String(row.status) === 'succeeded');
  const outstandingCents = invoiceRows
    .filter((row) => ['open', 'partially_paid', 'overdue'].includes(String(row.status)))
    .reduce((total, row) => total + Number(row.balance_cents ?? 0), 0);
  const discountCents = invoiceRows
    .filter((row) => String(row.status) !== 'void')
    .reduce((total, row) => total + Number(row.discount_cents ?? 0), 0);
  const refundedCents = sum(refundRows, 'total_cents', (row) => String(row.status) === 'succeeded');
  const quotedCents = sum(estimateRows, 'total_cents', (row) =>
    ['quoted', 'preliminary', 'accepted'].includes(String(row.status)),
  );
  const recurringMultiplier: Record<string, number> = { weekly: 52 / 12, biweekly: 26 / 12, monthly: 1 };
  const recurringMonthlyCents = Math.round(
    (recurringPrices.results ?? []).reduce(
      (total, row) =>
        total + Number(row.price_cents ?? 0) * (recurringMultiplier[String(row.frequency)] ?? 0),
      0,
    ),
  );

  const todayKey = new Intl.DateTimeFormat('en-CA', {
    timeZone: bookingConfig.timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  const monthKey = todayKey.slice(0, 7);
  const nowIso = new Date().toISOString();
  const thirtyDaysAgo = new Date(Date.now() - 30 * 86_400_000).toISOString();
  const ninetyDaysAgo = new Date(Date.now() - 90 * 86_400_000).toISOString();
  const sevenDaysAhead = new Date(Date.now() + 7 * 86_400_000).toISOString();
  const pipelineBranch = scope(actor, 'l.branch_id');
  const teamBranch = scope(actor, 'tm.branch_id');
  const completedBranch = scope(actor, 'a.branch_id');
  const [agingRows, completedByCustomer, activeRecurringCustomersRow, newCustomersRow, pipelineStageRows, leadSourceRows, bookingRequestRows, laborRows, durationRows, upcomingWorkRow, bookableTeamRow, workerRunRows, latestWorkerRun, unresolvedPlansRow, completedJobsRow, photoCoverageRow, checklistRow, inspectionRow, payrollRow] = await Promise.all([
    db
      .prepare(
        `SELECT id, status, due_date, balance_cents FROM invoices
         WHERE balance_cents > 0 AND status IN ('open','partially_paid','overdue')${invoiceBranch.sql}`,
      )
      .bind(...invoiceBranch.bind)
      .all<Record<string, unknown>>()
      .catch(() => ({ results: [] as Array<Record<string, unknown>> })),
    db
      .prepare(
        `SELECT customer_id, COUNT(*) AS completed FROM appointments
         WHERE status = 'completed'${appointmentBranch.sql} GROUP BY customer_id`,
      )
      .bind(...appointmentBranch.bind)
      .all<Record<string, unknown>>()
      .catch(() => ({ results: [] as Array<Record<string, unknown>> })),
    db
      .prepare(
        `SELECT COUNT(DISTINCT customer_id) AS n FROM recurring_plans WHERE status = 'active'${recurringBranch.sql}`,
      )
      .bind(...recurringBranch.bind)
      .first<{ n: number }>()
      .catch(() => null),
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM customers
         WHERE status = 'active' AND source <> 'financial_system' AND substr(created_at, 1, 7) = ?${customerBranch.sql}`,
      )
      .bind(monthKey, ...customerBranch.bind)
      .first<{ n: number }>()
      .catch(() => null),
    db
      .prepare(
        `SELECT pipeline_stage, COUNT(*) AS count, COALESCE(SUM(estimated_value_cents), 0) AS value_cents
         FROM leads WHERE is_test = 0 AND is_duplicate = 0 AND status <> 'archived'${leadBranch.sql}
         GROUP BY pipeline_stage`,
      )
      .bind(...leadBranch.bind)
      .all<Record<string, unknown>>()
      .catch(() => ({ results: [] as Array<Record<string, unknown>> })),
    db
      .prepare(
        `SELECT COALESCE(NULLIF(l.source, ''), 'unknown') AS source,
                COUNT(*) AS total,
                SUM(CASE WHEN l.pipeline_stage = 'won' THEN 1 ELSE 0 END) AS won,
                SUM(CASE WHEN l.pipeline_stage = 'lost' THEN 1 ELSE 0 END) AS lost,
                SUM(CASE WHEN l.pipeline_stage NOT IN ('won','lost') THEN 1 ELSE 0 END) AS open,
                COALESCE(SUM(CASE WHEN l.pipeline_stage <> 'lost' THEN COALESCE(l.estimated_value_cents, 0) ELSE 0 END), 0) AS pipeline_value_cents
         FROM leads l WHERE l.is_test = 0 AND l.is_duplicate = 0 AND l.status <> 'archived'${pipelineBranch.sql}
         GROUP BY source ORDER BY total DESC, source ASC LIMIT 50`,
      )
      .bind(...pipelineBranch.bind)
      .all<Record<string, unknown>>()
      .catch(() => ({ results: [] as Array<Record<string, unknown>> })),
    db
      .prepare(
        `SELECT status, COUNT(*) AS count FROM booking_requests WHERE is_test = 0${scope(actor, 'branch_id').sql} GROUP BY status`,
      )
      .bind(...scope(actor, 'branch_id').bind)
      .all<Record<string, unknown>>()
      .catch(() => ({ results: [] as Array<Record<string, unknown>> })),
    db
      .prepare(
        `SELECT tm.id AS team_member_id, tm.display_name,
                COALESCE(SUM(CASE WHEN ti.kind = 'work' AND ti.ended_at IS NOT NULL
                  THEN (julianday(ti.ended_at) - julianday(ti.started_at)) * 1440 ELSE 0 END), 0) AS work_minutes,
                COALESCE(SUM(CASE WHEN ti.kind = 'break' AND ti.ended_at IS NOT NULL
                  THEN (julianday(ti.ended_at) - julianday(ti.started_at)) * 1440 ELSE 0 END), 0) AS break_minutes
         FROM team_members tm LEFT JOIN time_intervals ti ON ti.team_member_id = tm.id
         WHERE 1 = 1${teamBranch.sql}
         GROUP BY tm.id ORDER BY work_minutes DESC LIMIT 100`,
      )
      .bind(...teamBranch.bind)
      .all<Record<string, unknown>>()
      .catch(() => ({ results: [] as Array<Record<string, unknown>> })),
    db
      .prepare(
        `SELECT a.id, a.duration_minutes AS estimated_minutes,
                SUM(CASE WHEN ti.kind = 'work' AND ti.ended_at IS NOT NULL
                  THEN (julianday(ti.ended_at) - julianday(ti.started_at)) * 1440 ELSE 0 END) AS actual_minutes
         FROM appointments a JOIN time_intervals ti ON ti.appointment_id = a.id
         WHERE a.status = 'completed'${completedBranch.sql}
         GROUP BY a.id`,
      )
      .bind(...completedBranch.bind)
      .all<Record<string, unknown>>()
      .catch(() => ({ results: [] as Array<Record<string, unknown>> })),
    db
      .prepare(
        `SELECT COUNT(*) AS jobs, COALESCE(SUM(duration_minutes), 0) AS minutes
         FROM appointments WHERE status IN ('pending','confirmed','in_progress')
           AND start_at >= ? AND start_at < ?${scope(actor, 'branch_id').sql}`,
      )
      .bind(nowIso, sevenDaysAhead, ...scope(actor, 'branch_id').bind)
      .first<{ jobs: number; minutes: number }>()
      .catch(() => null),
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM team_members WHERE status = 'active' AND is_bookable = 1${scope(actor, 'branch_id').sql}`,
      )
      .bind(...scope(actor, 'branch_id').bind)
      .first<{ n: number }>()
      .catch(() => null),
    db
      .prepare(
        `SELECT status, COUNT(*) AS count FROM recurring_worker_runs WHERE started_at >= ? GROUP BY status`,
      )
      .bind(thirtyDaysAgo)
      .all<Record<string, unknown>>()
      .catch(() => ({ results: [] as Array<Record<string, unknown>> })),
    db
      .prepare('SELECT status, started_at FROM recurring_worker_runs ORDER BY started_at DESC LIMIT 1')
      .first<{ status: string; started_at: string }>()
      .catch(() => null),
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM recurring_plans WHERE status = 'active'
           AND COALESCE(NULLIF(sync_status, ''), 'pending') NOT IN ('fully_scheduled', 'synced', 'deferred')${recurringBranch.sql}`,
      )
      .bind(...recurringBranch.bind)
      .first<{ n: number }>()
      .catch(() => null),
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM appointments WHERE status = 'completed' AND start_at >= ?${appointmentBranch.sql}`,
      )
      .bind(ninetyDaysAgo, ...appointmentBranch.bind)
      .first<{ n: number }>()
      .catch(() => null),
    db
      .prepare(
        `SELECT COUNT(DISTINCT a.id) AS n FROM appointments a JOIN job_media jm ON jm.appointment_id = a.id
         WHERE a.status = 'completed' AND a.start_at >= ?${completedBranch.sql}`,
      )
      .bind(ninetyDaysAgo, ...completedBranch.bind)
      .first<{ n: number }>()
      .catch(() => null),
    db
      .prepare(
        `SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN c.status = 'completed' THEN 1 ELSE 0 END), 0) AS completed
         FROM appointments a JOIN job_checklists c ON c.appointment_id = a.id
         WHERE a.status = 'completed' AND a.start_at >= ?${completedBranch.sql}`,
      )
      .bind(ninetyDaysAgo, ...completedBranch.bind)
      .first<{ total: number; completed: number }>()
      .catch(() => null),
    db
      .prepare(
        `SELECT COUNT(*) AS count, AVG(score) AS avg_score,
                COALESCE(SUM(CASE WHEN status = 'follow_up' THEN 1 ELSE 0 END), 0) AS follow_ups
         FROM quality_inspections WHERE inspected_at >= ? AND status = 'completed'${scope(actor, 'branch_id').sql}`,
      )
      .bind(ninetyDaysAgo, ...scope(actor, 'branch_id').bind)
      .first<{ count: number; avg_score: number | null; follow_ups: number }>()
      .catch(() => null),
    db
      .prepare(
        `SELECT COALESCE(SUM(pe.gross_cents), 0) AS gross_cents, COUNT(*) AS entries
         FROM payroll_entries pe JOIN payroll_periods pp ON pp.id = pe.period_id
         JOIN team_members tm ON tm.id = pe.team_member_id
         WHERE pp.status = 'approved' AND pe.status = 'approved'${teamBranch.sql}`,
      )
      .bind(...teamBranch.bind)
      .first<{ gross_cents: number; entries: number }>()
      .catch(() => null),
  ]);

  const todayMs = Date.parse(`${todayKey}T12:00:00Z`);
  const aging = {
    current: { count: 0, cents: 0 },
    days1to30: { count: 0, cents: 0 },
    days31to60: { count: 0, cents: 0 },
    days61to90: { count: 0, cents: 0 },
    days90plus: { count: 0, cents: 0 },
    total: { count: 0, cents: 0 },
  };
  for (const row of agingRows.results ?? []) {
    const balance = Math.max(0, Number(row.balance_cents ?? 0));
    const dueRaw = String(row.due_date ?? '').slice(0, 10);
    const dueMs = Date.parse(`${dueRaw}T12:00:00Z`);
    const daysPastDue = Number.isFinite(dueMs) ? Math.max(0, Math.floor((todayMs - dueMs) / 86_400_000)) : 0;
    const bucket =
      daysPastDue <= 0
        ? aging.current
        : daysPastDue <= 30
          ? aging.days1to30
          : daysPastDue <= 60
            ? aging.days31to60
            : daysPastDue <= 90
              ? aging.days61to90
              : aging.days90plus;
    bucket.count += 1;
    bucket.cents += balance;
    aging.total.count += 1;
    aging.total.cents += balance;
  }

  const completedRows = completedByCustomer.results ?? [];
  const repeatCustomers = completedRows.filter((row) => Number(row.completed ?? 0) >= 2).length;
  const retention = {
    customersWithCompletedJobs: completedRows.length,
    repeatCustomers,
    retentionPercent:
      completedRows.length > 0
        ? Math.round((repeatCustomers / completedRows.length) * 1000) / 10
        : null,
    activeRecurringCustomers: Number(activeRecurringCustomersRow?.n ?? 0),
    newCustomersThisMonth: Number(newCustomersRow?.n ?? 0),
  };

  const stageCounts: Record<string, number> = {};
  const stageValues: Record<string, number> = {};
  for (const row of pipelineStageRows.results ?? []) {
    const stage = String(row.pipeline_stage ?? 'new');
    stageCounts[stage] = Number(row.count ?? 0);
    stageValues[stage] = Number(row.value_cents ?? 0);
  }
  const wonCount = stageCounts.won ?? 0;
  const lostCount = stageCounts.lost ?? 0;
  const totalInquiries = Object.values(stageCounts).reduce((sum, count) => sum + count, 0);
  const acceptedEstimates = estimateRows
    .filter((row) => String(row.status) === 'accepted')
    .reduce((sum, row) => sum + Number(row.count ?? 0), 0);
  const decidedEstimates = estimateRows
    .filter((row) => ['accepted', 'quoted', 'expired'].includes(String(row.status)))
    .reduce((sum, row) => sum + Number(row.count ?? 0), 0);
  const conversion = {
    stageCounts,
    stageValues,
    totalInquiries,
    closedWinRatePercent:
      wonCount + lostCount > 0
        ? Math.round((wonCount / (wonCount + lostCount)) * 1000) / 10
        : null,
    overallWonPercent:
      totalInquiries > 0 ? Math.round((wonCount / totalInquiries) * 1000) / 10 : null,
    estimateAcceptancePercent:
      decidedEstimates > 0
        ? Math.round((acceptedEstimates / decidedEstimates) * 1000) / 10
        : null,
    bookingRequestStatuses: bookingRequestRows.results ?? [],
  };

  const leadSources = (leadSourceRows.results ?? []).map((row) => ({
    source: String(row.source ?? 'unknown'),
    total: Number(row.total ?? 0),
    won: Number(row.won ?? 0),
    lost: Number(row.lost ?? 0),
    open: Number(row.open ?? 0),
    pipelineValueCents: Number(row.pipeline_value_cents ?? 0),
    winRatePercent:
      Number(row.won ?? 0) + Number(row.lost ?? 0) > 0
        ? Math.round((Number(row.won ?? 0) / (Number(row.won ?? 0) + Number(row.lost ?? 0))) * 1000) / 10
        : null,
  }));

  const employees = (laborRows.results ?? []).map((row) => ({
    teamMemberId: String(row.team_member_id ?? ''),
    displayName: String(row.display_name ?? 'Team member'),
    workHours: Math.round((Number(row.work_minutes ?? 0) / 60) * 100) / 100,
    breakHours: Math.round((Number(row.break_minutes ?? 0) / 60) * 100) / 100,
  }));
  const totalWorkMinutes = employees.reduce((sum, row) => sum + row.workHours * 60, 0);
  const varianceRows = durationRows.results ?? [];
  const estimatedMinutes = varianceRows.reduce((sum, row) => sum + Number(row.estimated_minutes ?? 0), 0);
  const actualMinutes = varianceRows.reduce((sum, row) => sum + Number(row.actual_minutes ?? 0), 0);
  const bookableTeam = Number(bookableTeamRow?.n ?? 0);
  const scheduledMinutes = Number(upcomingWorkRow?.minutes ?? 0);
  const capacityMinutes = bookableTeam * 7 * 12 * 60;
  const labor = {
    employees,
    totalWorkHours: Math.round((totalWorkMinutes / 60) * 100) / 100,
    durationVariance: {
      sampleSize: varianceRows.length,
      estimatedMinutes: Math.round(estimatedMinutes),
      actualMinutes: Math.round(actualMinutes),
      averageVarianceMinutes:
        varianceRows.length > 0 ? Math.round((actualMinutes - estimatedMinutes) / varianceRows.length) : null,
      variancePercent:
        estimatedMinutes > 0 ? Math.round(((actualMinutes - estimatedMinutes) / estimatedMinutes) * 1000) / 10 : null,
    },
    schedulingUtilization: {
      next7DaysJobs: Number(upcomingWorkRow?.jobs ?? 0),
      next7DaysScheduledHours: Math.round((scheduledMinutes / 60) * 100) / 100,
      bookableTeamMembers: bookableTeam,
      theoreticalCapacityHours: Math.round((capacityMinutes / 60) * 100) / 100,
      utilizationPercent:
        capacityMinutes > 0 ? Math.round((scheduledMinutes / capacityMinutes) * 1000) / 10 : null,
    },
  };

  const runCounts: Record<string, number> = {};
  for (const row of workerRunRows.results ?? []) {
    runCounts[String(row.status ?? 'unknown')] = Number(row.count ?? 0);
  }
  const runsLast30 = Object.values(runCounts).reduce((sum, count) => sum + count, 0);
  const completedRunsLast30 = runCounts.completed ?? 0;
  const workerReliability = {
    last30Days: runCounts,
    totalRunsLast30Days: runsLast30,
    completedRunsLast30Days: completedRunsLast30,
    successPercentLast30Days:
      runsLast30 > 0 ? Math.round((completedRunsLast30 / runsLast30) * 1000) / 10 : null,
    latestRunStatus: latestWorkerRun?.status ?? null,
    latestRunStartedAt: latestWorkerRun?.started_at ?? null,
    unresolvedActivePlans: Number(unresolvedPlansRow?.n ?? 0),
  };

  const completedJobCount90 = Number(completedJobsRow?.n ?? 0);
  const checklistTotal = Number(checklistRow?.total ?? 0);
  const checklistCompleted = Number(checklistRow?.completed ?? 0);
  const quality = {
    completedJobsLast90Days: completedJobCount90,
    jobsWithPhotosLast90Days: Number(photoCoverageRow?.n ?? 0),
    photoCoveragePercent:
      completedJobCount90 > 0
        ? Math.round((Number(photoCoverageRow?.n ?? 0) / completedJobCount90) * 1000) / 10
        : null,
    checklistCompletionPercent:
      checklistTotal > 0 ? Math.round((checklistCompleted / checklistTotal) * 1000) / 10 : null,
    inspectionsLast90Days: Number(inspectionRow?.count ?? 0),
    inspectionAverageScore:
      inspectionRow?.avg_score !== null && inspectionRow?.avg_score !== undefined
        ? Math.round(Number(inspectionRow.avg_score) * 10) / 10
        : null,
    inspectionsNeedingFollowUp: Number(inspectionRow?.follow_ups ?? 0),
  };

  const payrollEntries = Number(payrollRow?.entries ?? 0);
  const knownLaborCostCents = payrollEntries > 0 ? Number(payrollRow?.gross_cents ?? 0) : null;
  const netCollectedCents = Math.max(0, collectedCents - refundedCents);
  const missingCostCategories = [
    'Payment processing fees',
    'Cleaning supplies and consumables',
    'Vehicle, travel and fuel expenses',
    'Software, insurance and other overhead',
  ];
  if (knownLaborCostCents === null) missingCostCategories.unshift('Approved payroll');
  const profitability = {
    profitabilityReady: false,
    netCollectedCents,
    knownLaborCostCents,
    contributionAfterKnownLaborCents:
      knownLaborCostCents !== null ? netCollectedCents - knownLaborCostCents : null,
    missingCostCategories,
    note: 'Profitability is not reported as zero-cost or complete profit. Only approved payroll entries are known here; other real costs are not recorded in this ledger.',
  };

  return {
    generatedAt: new Date().toISOString(),
    metricDictionary: REPORT_METRIC_DICTIONARY,
    aging,
    retention,
    conversion,
    leadSources,
    labor,
    workerReliability,
    quality,
    profitability,
    financial: {
      quotedCents,
      invoicedCents,
      collectedCents,
      outstandingCents,
      discountCents,
      refundedCents,
      recurringMonthlyCents,
      netCollectedCents: Math.max(0, collectedCents - refundedCents),
    },
    estimates: estimateRows,
    refunds: refundRows,
    customers: customers ?? { active: 0, archived: 0 },
    leads: leads.results ?? [],
    appointments: appointments.results ?? [],
    invoices: invoices.results ?? [],
    payments: payments.results ?? [],
    recurring: recurring.results ?? [],
    gifts: gifts.results ?? [],
    monthly: monthly.results ?? [],
    branches: branches.results ?? [],
  };
}
