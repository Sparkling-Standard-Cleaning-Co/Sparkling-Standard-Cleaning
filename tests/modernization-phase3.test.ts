import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import type { D1Database, D1PreparedStatement, D1Result } from '../src/lib/admin/d1.ts';
import { enrollOwner, createOpsSession, type AdminActor } from '../src/lib/admin/operations.ts';
import { createRecurring } from '../src/lib/admin/scheduling.ts';
import { syncRecurringPlan, type RecurringDependencies } from '../src/lib/admin/recurring-schedule.ts';
import { onRequestGet as overviewGet } from '../functions/api/admin/overview.ts';
import { zonedTimeToUtc } from '../src/lib/booking/time.ts';

class SqlStatement implements D1PreparedStatement {
  protected values: unknown[] = [];
  protected db: DatabaseSync;
  protected sql: string;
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

async function seed(): Promise<{ db: TestD1; actor: AdminActor; ownerId: string; customerId: string; propertyId: string }> {
  const db = migratedDb();
  const owner = await enrollOwner(db, {
    email: `phase3-${crypto.randomUUID()}@example.test`,
    name: 'Phase Three Owner',
    password: 'SyntheticOwner!2026',
  });
  const actor: AdminActor = {
    id: owner.id,
    email: 'phase3@example.test',
    name: 'Phase Three Owner',
    role: 'owner',
    branchId: null,
    csrf: '',
    permissions: [],
    mfaEnabled: false,
  };
  const customerId = `cust_${crypto.randomUUID()}`;
  const propertyId = `prop_${crypto.randomUUID()}`;
  db.raw
    .prepare("INSERT INTO customers (id, primary_branch_id, first_name, last_name, status) VALUES (?, 'branch_pensacola', 'Recurring', 'Customer', 'active')")
    .run(customerId);
  db.raw
    .prepare("INSERT INTO properties (id, customer_id, branch_id, label, line1, city, state, postal_code, latitude, longitude, precision, status) VALUES (?, ?, 'branch_pensacola', 'Home', '100 Recurring Way', 'Pensacola', 'FL', '32502', 30.4111, -87.2164, 'exact', 'active')")
    .run(propertyId, customerId);
  db.raw
    .prepare("INSERT OR IGNORE INTO team_members (id, branch_id, display_name, email, status, is_bookable, booking_resource_id, is_solo, is_lead) VALUES ('team_r3', 'branch_pensacola', 'Family Cleaner', 'family3@example.test', 'active', 1, 'family-cleaner-3', 0, 1)")
    .run();
  return { db, actor, ownerId: owner.id, customerId, propertyId };
}

async function addPlan(db: TestD1, actor: AdminActor, customerId: string, propertyId: string, startDate: string): Promise<string> {
  const created = await createRecurring(db, actor, {
    customerId,
    propertyId,
    frequency: 'weekly',
    startDate,
    window: 'morning',
    startTime: '08:30',
    durationMinutes: 120,
    firstDurationMinutes: 120,
    crewSize: 1,
    ongoingPrice: 120,
  });
  return created.id;
}

function mockCalendar() {
  const events = new Map<string, { id: string; reference: string; start: string; end: string; resourceIds: string[]; status: string }>();
  let sequence = 0;
  let availabilityCalls = 0;
  const deps: Partial<RecurringDependencies> = {
    availability: (async (_env: unknown, input: { date: string; durationMinutes: number; branchId?: string }) => {
      availabilityCalls += 1;
      const timeZone = input.branchId === 'branch_tampa' ? 'America/New_York' : 'America/Chicago';
      const start = zonedTimeToUtc(input.date, '08:30', timeZone);
      const end = new Date(start.getTime() + input.durationMinutes * 60_000);
      return {
        ok: true,
        enabled: true,
        date: input.date,
        durationMinutes: input.durationMinutes,
        crewSize: 1,
        timeZone,
        branchId: input.branchId ?? 'branch_pensacola',
        origin: { lat: 30, lng: -87 },
        destination: { lat: 30.4111, lng: -87.2164 },
        availability: {
          available: true,
          enabled: true,
          slots: [{ start: start.toISOString(), end: end.toISOString(), startLabel: '8:30 AM', endLabel: '10:30 AM', resourceIds: ['family-cleaner-3'] }],
        },
      };
    }) as never,
    findEvent: (async (_env: unknown, reference: string) => {
      for (const event of events.values()) if (event.reference === reference) return event.id;
      return null;
    }) as never,
    inspectEvent: (async (_env: unknown, id: string) => {
      const event = events.get(id);
      return event ? { state: 'found', event } : { state: 'missing' };
    }) as never,
    createEvent: (async (_env: unknown, job: { reference: string; start: string; end: string; resourceIds: string[] }) => {
      sequence += 1;
      const id = `evt_${sequence}`;
      events.set(id, { id, reference: job.reference, start: job.start, end: job.end, resourceIds: [...job.resourceIds], status: 'confirmed' });
      return { ok: true, eventId: id };
    }) as never,
    updateEvent: (async (_env: unknown, id: string, patch: { start?: string; end?: string; resourceIds?: string[] }) => {
      const event = events.get(id);
      if (!event) return { ok: false, reason: 'calendar_unavailable' };
      if (patch.start) event.start = patch.start;
      if (patch.end) event.end = patch.end;
      if (patch.resourceIds) event.resourceIds = [...patch.resourceIds];
      return { ok: true };
    }) as never,
    deleteEvent: (async (_env: unknown, id: string) => {
      events.delete(id);
      return { ok: true };
    }) as never,
    geocode: (async () => ({ lat: 30.4111, lng: -87.2164, precise: true })) as never,
  };
  return { deps, events, calls: () => ({ availabilityCalls }) };
}

test('an approved future occurrence resolves a missed past anchor without backfilling the missed date', async () => {
  const base = await seed();
  const planId = await addPlan(base.db, base.actor, base.customerId, base.propertyId, '2026-12-18');
  const now = new Date('2026-12-19T09:00:06.531Z');
  // Owner previously approved a future date (2026-12-25, the next weekly date).
  base.db.raw
    .prepare(
      `INSERT INTO recurring_occurrences (id, plan_id, occurrence_date, status, resource_ids)
       VALUES (?, ?, '2026-12-25', 'scheduled', '[]')`,
    )
    .run(`occ_future_${planId}`, planId);
  const calendar = mockCalendar();
  const result = await syncRecurringPlan({} as never, base.db, base.actor, planId, {
    deps: calendar.deps,
    now,
  });
  assert.equal(result.ok, true, JSON.stringify({ conflicts: result.conflicts, errors: result.errors }));
  assert.equal(result.conflicts.some((conflict) => conflict.reason === 'past_start_unscheduled'), false);
  assert.equal(result.errors.length, 0);
  assert.ok(result.created > 0, 'remaining horizon is scheduled');
  const anchor = base.db.raw
    .prepare("SELECT COUNT(*) AS n FROM recurring_occurrences WHERE plan_id = ? AND occurrence_date = '2026-12-18'")
    .get(planId) as { n: number };
  assert.equal(anchor.n, 0, 'the missed historical anchor is never backfilled silently');
  const stored = base.db.raw
    .prepare('SELECT sync_status, sync_error, start_date FROM recurring_plans WHERE id = ?')
    .get(planId) as { sync_status: string; sync_error: string; start_date: string };
  assert.equal(stored.sync_status, 'fully_scheduled');
  assert.equal(stored.sync_error, '');
  assert.equal(stored.start_date, '2026-12-18');
  const futureCount = base.db.raw
    .prepare("SELECT COUNT(*) AS n FROM recurring_occurrences WHERE plan_id = ? AND status = 'scheduled' AND occurrence_date >= '2026-12-19'")
    .get(planId) as { n: number };
  assert.ok(futureCount.n >= 2);

  // A different plan with a missed past anchor and no approved future occurrence still requires owner review.
  const otherCustomer = `cust_${crypto.randomUUID()}`;
  const otherProperty = `prop_${crypto.randomUUID()}`;
  base.db.raw
    .prepare("INSERT INTO customers (id, primary_branch_id, first_name, last_name, status) VALUES (?, 'branch_pensacola', 'Unresolved', 'Customer', 'active')")
    .run(otherCustomer);
  base.db.raw
    .prepare("INSERT INTO properties (id, customer_id, branch_id, label, line1, city, state, postal_code, latitude, longitude, precision, status) VALUES (?, ?, 'branch_pensacola', 'Home', '101 Unresolved Way', 'Pensacola', 'FL', '32502', 30.4111, -87.2164, 'exact', 'active')")
    .run(otherProperty, otherCustomer);
  const unresolvedPlan = await addPlan(base.db, base.actor, otherCustomer, otherProperty, '2026-12-18');
  const unresolved = await syncRecurringPlan({} as never, base.db, base.actor, unresolvedPlan, {
    deps: calendar.deps,
    now,
  });
  assert.equal(unresolved.ok, false);
  assert.equal(unresolved.status, 'conflict');
  assert.deepEqual(unresolved.conflicts, [{ date: '2026-12-18', reason: 'past_start_unscheduled' }]);
  assert.equal(unresolved.created, 0);
});

test('a past-anchor conflict does not emit unrelated property coordinate errors', async () => {
  const base = await seed();
  // Destination coordinates are deliberately absent; the anchor is the only real issue.
  base.db.raw.prepare('UPDATE properties SET latitude = NULL, longitude = NULL, precision = ? WHERE id = ?').run('zip', base.propertyId);
  const planId = await addPlan(base.db, base.actor, base.customerId, base.propertyId, '2026-12-18');
  const calendar = mockCalendar();
  const result = await syncRecurringPlan({} as never, base.db, base.actor, planId, {
    deps: calendar.deps,
    now: new Date('2026-12-19T09:00:06.531Z'),
  });
  assert.equal(result.ok, false);
  assert.deepEqual(result.conflicts, [{ date: '2026-12-18', reason: 'past_start_unscheduled' }]);
  assert.equal(result.errors.some((error) => error.startsWith('property_coordinates')), false);
  assert.equal(result.errors.some((error) => error.startsWith('property_location')), false);
});

test('a recurring sync alert resolves automatically only after a completed scheduled worker run', async () => {
  const base = await seed();
  const planId = await addPlan(base.db, base.actor, base.customerId, base.propertyId, '2026-12-30');
  base.db.raw
    .prepare("UPDATE recurring_plans SET sync_status = 'fully_scheduled', sync_error = '' WHERE id = ?")
    .run(planId);
  const session = await createOpsSession(base.db, base.ownerId, new Request('https://example.test/api/admin/overview'));
  const alertSql = `INSERT INTO operational_alerts
    (id, alert_key, kind, status, title, first_seen_at, last_seen_at, updated_at, acknowledged_at, resolved_at, resolution_note, dismissed_at)
    VALUES ('alert_rw', 'recurring.worker_failures', 'recurring_worker', ?, 'Recurring plans needing synchronization',
            '2026-12-19T09:00:00.000Z', ?, ?, ?, NULL, ?, NULL)`;
  const setAlert = (status: string, lastSeen: string, acknowledgedAt: string | null) => {
    base.db.raw.prepare("DELETE FROM operational_alerts WHERE alert_key = 'recurring.worker_failures'").run();
    base.db.raw
      .prepare(alertSql)
      .run(status, lastSeen, acknowledgedAt ?? lastSeen, acknowledgedAt, '');
  };
  const setRun = (status: string, startedAt: string) => {
    base.db.raw.prepare('DELETE FROM recurring_worker_runs').run();
    base.db.raw
      .prepare("INSERT INTO recurring_worker_runs (id, run_key, status, started_at, finished_at, plans_scanned, plans_synced, errors, detail_json) VALUES (?, ?, ?, ?, ?, 1, ?, ?, '[]')")
      .run(`run_${crypto.randomUUID()}`, startedAt.slice(0, 10), status, startedAt, startedAt, status === 'completed' ? 1 : 0, status === 'completed' ? 0 : 1);
  };

  // Latest scheduled run still failed: the acknowledged alert must remain open and awaiting verification.
  setAlert('acknowledged', '2026-12-25T09:00:00.000Z', '2026-12-25T10:00:00.000Z');
  setRun('failed', '2026-12-26T09:00:00.000Z');
  const pendingResponse = await overviewGet({
    request: new Request('https://example.test/api/admin/overview', { headers: { Cookie: `ss_ops=${session.token}` } }),
    env: { DB: base.db },
  } as never);
  const pending = (await pendingResponse.json()) as {
    workerStatus?: { awaitingScheduledVerification?: boolean; verified?: boolean };
    alertHistory?: Array<{ key: string; status: string }>;
  };
  assert.equal(pending.workerStatus?.verified, false);
  assert.equal(pending.workerStatus?.awaitingScheduledVerification, true);
  const stillOpen = base.db.raw
    .prepare("SELECT status, resolved_at FROM operational_alerts WHERE alert_key = 'recurring.worker_failures'")
    .get() as { status: string; resolved_at: string | null };
  assert.equal(stillOpen.status, 'acknowledged');
  assert.equal(stillOpen.resolved_at, null);

  // A completed scheduled worker run after the alert resolves it automatically with auditable evidence.
  setRun('completed', '2026-12-27T09:00:00.000Z');
  const resolvedResponse = await overviewGet({
    request: new Request('https://example.test/api/admin/overview', { headers: { Cookie: `ss_ops=${session.token}` } }),
    env: { DB: base.db },
  } as never);
  const resolved = (await resolvedResponse.json()) as {
    alerts: Array<{ key: string }>;
    workerStatus?: { verified?: boolean; latestRunStatus?: string; latestRunStartedAt?: string };
    alertHistory?: Array<{ key: string; status: string; note?: string }>;
  };
  assert.equal(resolved.workerStatus?.verified, true);
  assert.equal(resolved.workerStatus?.latestRunStatus, 'completed');
  assert.equal(resolved.workerStatus?.latestRunStartedAt, '2026-12-27T09:00:00.000Z');
  assert.equal(resolved.alerts.some((alert) => alert.key === 'recurring.worker_failures'), false);
  assert.ok(resolved.alertHistory?.some((entry) => entry.key === 'recurring.worker_failures' && entry.status === 'resolved'));
  const storedAlert = base.db.raw
    .prepare("SELECT status, resolved_at, resolved_by_admin_user_id, resolution_note FROM operational_alerts WHERE alert_key = 'recurring.worker_failures'")
    .get() as { status: string; resolved_at: string | null; resolved_by_admin_user_id: string | null; resolution_note: string };
  assert.equal(storedAlert.status, 'resolved');
  assert.ok(storedAlert.resolved_at);
  assert.equal(storedAlert.resolved_by_admin_user_id, null);
  assert.match(storedAlert.resolution_note, /successful scheduled recurring worker run/i);
});
