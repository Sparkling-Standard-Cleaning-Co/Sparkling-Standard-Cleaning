import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import type { D1Database, D1PreparedStatement, D1Result } from '../src/lib/admin/d1.ts';
import { enrollOwner, type AdminActor } from '../src/lib/admin/operations.ts';
import { operationsReport } from '../src/lib/admin/reporting.ts';

class SqlStatement implements D1PreparedStatement {
  private values: unknown[] = [];
  private readonly db: DatabaseSync;
  private readonly sql: string;
  constructor(db: DatabaseSync, sql: string) {
    this.db = db;
    this.sql = sql;
  }
  bind(...values: unknown[]): D1PreparedStatement {
    this.values = values;
    return this;
  }
  async first<T = Record<string, unknown>>(): Promise<T | null> {
    return (this.db.prepare(this.sql).get(...(this.values as never[])) as T | undefined) ?? null;
  }
  async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    return { success: true, results: this.db.prepare(this.sql).all(...(this.values as never[])) as T[] };
  }
  async run(): Promise<D1Result> {
    this.db.prepare(this.sql).run(...(this.values as never[]));
    return { success: true };
  }
}
class TestD1 implements D1Database {
  readonly raw = new DatabaseSync(':memory:');
  prepare(query: string): D1PreparedStatement {
    return new SqlStatement(this.raw, query);
  }
}

function migratedDb(): TestD1 {
  const db = new TestD1();
  db.raw.exec('PRAGMA foreign_keys = ON');
  for (const file of fs.readdirSync('migrations').filter((name) => name.endsWith('.sql')).sort()) {
    db.raw.exec(fs.readFileSync(path.join('migrations', file), 'utf8'));
  }
  return db;
}

function shiftDays(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString();
}

test('operational reporting produces documented, scope-aware metrics without inventing costs', async () => {
  const db = migratedDb();
  const owner = await enrollOwner(db, {
    email: 'reports-owner@example.test',
    name: 'Reports Owner',
    password: 'SyntheticOwner!2026',
  });
  db.raw
    .prepare(
      `INSERT INTO customers (id, primary_branch_id, first_name, last_name, status, source, created_at)
       VALUES ('cust_r1', 'branch_pensacola', 'Rita', 'Repeat', 'active', 'website', ?),
              ('cust_r2', 'branch_pensacola', 'Rick', 'Regular', 'active', 'website', ?),
              ('cust_t', 'branch_tampa', 'Tina', 'Tampa', 'active', 'website', ?)`,
    )
    .run(new Date().toISOString(), new Date().toISOString(), new Date().toISOString());
  db.raw
    .prepare(
      `INSERT INTO properties (id, customer_id, branch_id, label, line1, city, state, postal_code, latitude, longitude, precision, is_primary, status)
       VALUES ('prop_r1', 'cust_r1', 'branch_pensacola', 'Home', '10 Report Way', 'Pensacola', 'FL', '32502', 30.4111, -87.2164, 'exact', 1, 'active'),
              ('prop_r2', 'cust_r2', 'branch_pensacola', 'Home', '11 Report Way', 'Pensacola', 'FL', '32502', 30.4111, -87.2164, 'exact', 1, 'active')`,
    )
    .run();
  db.raw
    .prepare(
      `INSERT INTO team_members (id, branch_id, display_name, email, status, is_bookable, booking_resource_id, is_solo, is_lead)
       VALUES ('tm_r1', 'branch_pensacola', 'Reporter One', 'rep1@example.test', 'active', 1, 'rep-res-1', 0, 1)`,
    )
    .run();
  db.raw
    .prepare(
      `INSERT INTO appointments (id, branch_id, customer_id, property_id, status, start_at, end_at, duration_minutes, crew_size, reference)
       VALUES ('appt_r1', 'branch_pensacola', 'cust_r1', 'prop_r1', 'completed', ?, ?, 120, 1, 'HC-RPT-1'),
              ('appt_r2', 'branch_pensacola', 'cust_r1', 'prop_r1', 'completed', ?, ?, 120, 1, 'HC-RPT-2'),
              ('appt_r3', 'branch_pensacola', 'cust_r2', 'prop_r2', 'completed', ?, ?, 120, 1, 'HC-RPT-3'),
              ('appt_r_future', 'branch_pensacola', 'cust_r1', 'prop_r1', 'confirmed', ?, ?, 180, 1, 'HC-RPT-4')`,
    )
    .run(shiftDays(-30), shiftDays(-30), shiftDays(-20), shiftDays(-20), shiftDays(-10), shiftDays(-10), shiftDays(2), shiftDays(2));
  const started = new Date(Date.now() - 150 * 60_000).toISOString();
  db.raw
    .prepare(
      `INSERT INTO time_intervals (id, admin_user_id, team_member_id, appointment_id, kind, rate_type, rate_cents, paid, started_at, ended_at, status)
       VALUES ('ti_r1', ?, 'tm_r1', 'appt_r1', 'work', 'regular', 1800, 1, ?, ?, 'closed')`,
    )
    .run(owner.id, started, new Date().toISOString());
  db.raw
    .prepare(
      `INSERT INTO job_checklists (id, appointment_id, template_id, status, completed_at)
       VALUES ('chk_r1', 'appt_r1', 'residential-standard.v1', 'completed', ?)`,
    )
    .run(new Date().toISOString());
  db.raw
    .prepare(
      `INSERT INTO job_media (id, appointment_id, kind, content_type, r2_key)
       VALUES ('media_r1', 'appt_r1', 'after', 'image/jpeg', 'synthetic/key.jpg')`,
    )
    .run();
  db.raw
    .prepare(
      `INSERT INTO quality_inspections (id, branch_id, appointment_id, customer_id, property_id, inspected_at, score, status)
       VALUES ('qi_r1', 'branch_pensacola', 'appt_r1', 'cust_r1', 'prop_r1', ?, 90, 'completed')`,
    )
    .run(shiftDays(-5));
  const todayKey = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date());
  db.raw
    .prepare(
      `INSERT INTO invoices (id, branch_id, customer_id, number, status, issue_date, due_date, total_cents, balance_cents)
       VALUES ('inv_r1', 'branch_pensacola', 'cust_r1', 'INV-R1', 'open', ?, ?, 10000, 10000),
              ('inv_r2', 'branch_pensacola', 'cust_r2', 'INV-R2', 'partially_paid', ?, ?, 5000, 2500),
              ('inv_void', 'branch_pensacola', 'cust_r1', 'INV-VOID', 'void', ?, ?, 9999, 9999)`,
    )
    .run(todayKey, new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date(Date.now() - 10 * 86_400_000)), todayKey, todayKey, shiftDays(5).slice(0, 10), todayKey);
  db.raw
    .prepare(
      `INSERT INTO payments (id, branch_id, customer_id, provider, status, amount_cents, currency, idempotency_key, received_at, created_at)
       VALUES ('pay_r1', 'branch_pensacola', 'cust_r1', 'stripe', 'succeeded', 30000, 'USD', 'idem_r1', ?, ?)`,
    )
    .run(new Date().toISOString(), new Date().toISOString());
  db.raw
    .prepare(
      `INSERT INTO refunds (id, payment_id, amount_cents, reason, status, idempotency_key, created_by_admin_user_id, created_at)
       VALUES ('ref_r1', 'pay_r1', 5000, 'Synthetic refund', 'succeeded', 'idem_ref_r1', ?, ?)`,
    )
    .run(owner.id, new Date().toISOString());
  db.raw
    .prepare(
      `INSERT INTO leads (id, branch_id, customer_id, property_id, request_type, status, source, quote_reference, payload_json, pipeline_stage, estimated_value_cents)
       VALUES ('lead_r_new', 'branch_pensacola', 'cust_r1', 'prop_r1', 'residential_estimate', 'new', 'website', 'SS-R-NEW', '{}', 'new', 20000),
              ('lead_r_won', 'branch_pensacola', 'cust_r2', 'prop_r2', 'residential_estimate', 'converted', 'google', 'SS-R-WON', '{}', 'won', 30000),
              ('lead_r_lost', 'branch_pensacola', 'cust_r2', 'prop_r2', 'residential_estimate', 'lost', 'google', 'SS-R-LOST', '{}', 'lost', 10000),
              ('lead_r_test', 'branch_pensacola', 'cust_r1', 'prop_r1', 'residential_estimate', 'new', 'test', 'SS-R-TEST', '{}', 'new', 99999)`,
    )
    .run();
  db.raw.prepare("UPDATE leads SET is_test = 1 WHERE id = 'lead_r_test'").run();
  db.raw
    .prepare(
      `INSERT INTO estimates (id, customer_id, branch_id, status, quote_reference, total_cents, created_at)
       VALUES ('est_r_quoted', 'cust_r1', 'branch_pensacola', 'quoted', 'EST-R-Q', 20000, ?),
              ('est_r_accepted', 'cust_r2', 'branch_pensacola', 'accepted', 'EST-R-A', 30000, ?),
              ('est_r_expired', 'cust_r1', 'branch_pensacola', 'expired', 'EST-R-E', 15000, ?)`,
    )
    .run(new Date().toISOString(), new Date().toISOString(), new Date().toISOString());
  db.raw
    .prepare(
      `INSERT INTO recurring_plans (id, customer_id, property_id, branch_id, frequency, status, ongoing_price_cents, start_date, sync_status)
       VALUES ('rec_r1', 'cust_r1', 'prop_r1', 'branch_pensacola', 'weekly', 'active', 15000, ?, 'fully_scheduled'),
              ('rec_t_bad', 'cust_t', 'prop_r2', 'branch_tampa', 'monthly', 'active', 9000, ?, 'conflict')`,
    )
    .run(todayKey, todayKey);
  db.raw.prepare("UPDATE recurring_plans SET property_id = 'prop_r2' WHERE id = 'rec_t_bad'").run();
  db.raw
    .prepare(
      `INSERT INTO recurring_worker_runs (id, run_key, status, started_at, finished_at, plans_scanned, plans_synced, errors, detail_json)
       VALUES ('run_r1', '2026-12-24', 'completed', ?, ?, 1, 1, 0, '[]'),
              ('run_r2', '2026-12-25', 'completed', ?, ?, 1, 1, 0, '[]'),
              ('run_r3', '2026-12-26', 'failed', ?, ?, 1, 0, 1, '[]')`,
    )
    .run(shiftDays(-3), shiftDays(-3), shiftDays(-2), shiftDays(-2), shiftDays(-1), shiftDays(-1));
  db.raw
    .prepare(
      `INSERT INTO payroll_periods (id, period_start, period_end, status, approved_at)
       VALUES ('pp_r1', '2026-12-01', '2026-12-15', 'approved', ?)`,
    )
    .run(new Date().toISOString());
  db.raw
    .prepare(
      `INSERT INTO payroll_entries (id, period_id, team_member_id, regular_minutes, regular_cents, gross_cents, status)
       VALUES ('pe_r1', 'pp_r1', 'tm_r1', 1200, 12000, 12000, 'approved')`,
    )
    .run();

  const report = await operationsReport(db, {
    id: owner.id,
    email: 'reports-owner@example.test',
    name: 'Reports Owner',
    role: 'owner',
    branchId: null,
    csrf: '',
    permissions: [],
    mfaEnabled: true,
  });
  const aging = report.aging as Record<string, { count: number; cents: number }>;
  assert.equal(aging.total.count, 2, 'void and paid invoices are excluded from receivables');
  assert.equal(aging.total.cents, 12500);
  assert.equal(aging.days1to30.count, 1);
  assert.equal(aging.days1to30.cents, 10000);
  assert.equal(aging.current.count, 1);
  const retention = report.retention as Record<string, unknown>;
  assert.equal(retention.customersWithCompletedJobs, 2);
  assert.equal(retention.repeatCustomers, 1);
  assert.equal(retention.retentionPercent, 50);
  assert.equal(retention.activeRecurringCustomers, 2);
  const conversion = report.conversion as Record<string, unknown>;
  assert.equal(conversion.totalInquiries, 3, 'test inquiries are excluded');
  assert.equal(conversion.closedWinRatePercent, 50);
  assert.equal(conversion.overallWonPercent, 33.3);
  assert.equal(conversion.estimateAcceptancePercent, 33.3);
  const stages = conversion.stageCounts as Record<string, number>;
  assert.equal(stages.new, 1);
  assert.equal(stages.won, 1);
  assert.equal(stages.lost, 1);
  const leadSources = report.leadSources as Array<Record<string, unknown>>;
  const google = leadSources.find((row) => row.source === 'google');
  assert.equal(google?.total, 2);
  assert.equal(google?.won, 1);
  assert.equal(google?.lost, 1);
  assert.equal(google?.winRatePercent, 50);
  const labor = report.labor as Record<string, unknown>;
  assert.equal(labor.totalWorkHours, 2.5);
  const variance = labor.durationVariance as Record<string, unknown>;
  assert.equal(variance.sampleSize, 1);
  assert.equal(variance.averageVarianceMinutes, 30);
  assert.equal(variance.variancePercent, 25);
  const utilization = labor.schedulingUtilization as Record<string, unknown>;
  assert.equal(utilization.next7DaysJobs, 1);
  assert.equal(utilization.next7DaysScheduledHours, 3);
  const bookableCount = Number(utilization.bookableTeamMembers);
  assert.ok(bookableCount >= 1);
  assert.equal(utilization.theoreticalCapacityHours, bookableCount * 84);
  const worker = report.workerReliability as Record<string, unknown>;
  assert.equal(worker.totalRunsLast30Days, 3);
  assert.equal(worker.completedRunsLast30Days, 2);
  assert.equal(worker.successPercentLast30Days, 66.7);
  assert.equal(worker.latestRunStatus, 'failed');
  assert.equal(worker.unresolvedActivePlans, 1);
  const quality = report.quality as Record<string, unknown>;
  assert.equal(quality.completedJobsLast90Days, 3);
  assert.equal(quality.jobsWithPhotosLast90Days, 1);
  assert.equal(quality.photoCoveragePercent, 33.3);
  assert.equal(quality.checklistCompletionPercent, 100);
  assert.equal(quality.inspectionAverageScore, 90);
  const profitability = report.profitability as Record<string, unknown>;
  assert.equal(profitability.profitabilityReady, false);
  assert.equal(profitability.knownLaborCostCents, 12000);
  assert.equal(profitability.netCollectedCents, 25000);
  assert.equal(profitability.contributionAfterKnownLaborCents, 13000);
  assert.ok((profitability.missingCostCategories as string[]).includes('Payment processing fees'));
  const dictionary = report.metricDictionary as Array<Record<string, unknown>>;
  assert.ok(dictionary.some((entry) => entry.key === 'financial.netCollectedCents'));
  assert.ok(dictionary.some((entry) => entry.key === 'retention'));

  // Branch-scoped manager sees only Pensacola metrics.
  const manager: AdminActor = {
    id: owner.id,
    email: 'manager-reports@example.test',
    name: 'Manager',
    role: 'manager',
    branchId: 'branch_pensacola',
    csrf: '',
    permissions: ['finance.read'],
    mfaEnabled: true,
  };
  const scoped = await operationsReport(db, manager);
  const scopedWorker = scoped.workerReliability as Record<string, unknown>;
  assert.equal(scopedWorker.unresolvedActivePlans, 0, 'Tampa unresolved plan is outside the manager branch');
  const scopedRetention = scoped.retention as Record<string, unknown>;
  assert.equal(scopedRetention.activeRecurringCustomers, 1);
});
