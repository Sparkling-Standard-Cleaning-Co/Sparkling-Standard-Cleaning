import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import type { D1Database, D1PreparedStatement, D1Result } from '../src/lib/admin/d1.ts';
import { createOpsSession, enrollOwner, readOpsActor } from '../src/lib/admin/operations.ts';
import { createRecurring } from '../src/lib/admin/scheduling.ts';
import {
  applyRecurringScheduleChange,
  type RecurringDependencies,
} from '../src/lib/admin/recurring-schedule.ts';
import { zonedTimeToUtc } from '../src/lib/booking/time.ts';
import { onRequestPost as operationsPost } from '../functions/api/admin/operations.ts';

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
    return (
      (this.db.prepare(this.sql).get(...(this.values as never[])) as T | undefined) ?? null
    );
  }
  async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    return {
      success: true,
      results: this.db.prepare(this.sql).all(...(this.values as never[])) as T[],
    };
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
  const files = fs
    .readdirSync('migrations')
    .filter((file) => /^\d{4}_.*\.sql$/.test(file))
    .sort();
  for (const file of files) db.raw.exec(fs.readFileSync(path.join('migrations', file), 'utf8'));
  return db;
}

function todayCentral(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Chicago',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function addDays(date: string, days: number): string {
  return new Date(Date.parse(date + 'T12:00:00Z') + days * 86_400_000).toISOString().slice(0, 10);
}

async function fixture(startDate: string) {
  const db = migratedDb();
  const owner = await enrollOwner(db, {
    email: `editor-${crypto.randomUUID()}@example.test`,
    name: 'Editor Owner',
    password: 'SyntheticOwner!2026',
  });
  const session = await createOpsSession(
    db,
    owner.id,
    new Request('https://example.test/api/admin/operations'),
  );
  const actor = await readOpsActor(
    db,
    new Request('https://example.test/api/admin/operations', {
      headers: { Cookie: `ss_ops=${session.token}` },
    }),
  );
  assert.ok(actor);
  const customerId = `cust_${crypto.randomUUID()}`;
  const propertyId = `prop_${crypto.randomUUID()}`;
  db.raw
    .prepare(
      "INSERT INTO customers (id, primary_branch_id, first_name, last_name, status) VALUES (?, 'branch_pensacola', 'Synthetic', 'Editor', 'active')",
    )
    .run(customerId);
  db.raw
    .prepare(
      "INSERT OR IGNORE INTO team_members (id, branch_id, display_name, email, status, is_bookable, booking_resource_id, is_solo, is_lead) VALUES ('team_family', 'branch_pensacola', 'Family Cleaner', 'family@example.test', 'active', 1, 'family-cleaner', 0, 1)",
    )
    .run();
  db.raw
    .prepare(
      "INSERT INTO properties (id, customer_id, branch_id, label, line1, city, state, postal_code, latitude, longitude, precision, status) VALUES (?, ?, 'branch_pensacola', 'Home', '100 S Baylen St', 'Pensacola', 'FL', '32502', 30.4111, -87.2164, 'exact', 'active')",
    )
    .run(propertyId, customerId);
  const plan = await createRecurring(db, actor, {
    customerId,
    propertyId,
    frequency: 'biweekly',
    startDate,
    window: 'morning',
    startTime: '08:30',
    durationMinutes: 240,
    crewSize: 1,
    ongoingPrice: 200,
  });
  return { db, session, actor, customerId, propertyId, plan };
}

function routePost(
  db: TestD1,
  session: { token: string; csrf: string },
  body: Record<string, unknown>,
) {
  return operationsPost({
    request: new Request('https://example.test/api/admin/operations', {
      method: 'POST',
      headers: {
        Cookie: `ss_ops=${session.token}`,
        'Content-Type': 'application/json',
        'X-CSRF-Token': session.csrf,
      },
      body: JSON.stringify(body),
    }),
    env: { DB: db, RECURRING_SCHEDULING_ENABLED: 'true' },
  } as never);
}

test('price-only save on a stale anchor succeeds without changing dates or claiming scheduling is healthy', async () => {
  const today = todayCentral();
  const pastDate = addDays(today, -7);
  const f = await fixture(pastDate);
  f.db.raw
    .prepare(
      "UPDATE recurring_plans SET sync_status = 'conflict', sync_error = ?, next_visit_date = ? WHERE id = ?",
    )
    .run(`${pastDate}:past_start_unscheduled`, pastDate, f.plan.id);

  const response = await routePost(f.db, f.session, {
    action: 'update_recurring',
    planId: f.plan.id,
    status: 'active',
    frequency: 'biweekly',
    ongoingPrice: '225.00',
    startDate: pastDate,
    window: 'morning',
    startTime: '08:30',
    durationMinutes: 240,
    crewSize: 1,
    teamMemberIds: [],
  });
  const body = (await response.json()) as { ok?: boolean; scheduling?: string; error?: string };
  assert.equal(response.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.error, undefined);
  assert.equal(body.scheduling, 'needs_attention');
  const plan = f.db.raw.prepare('SELECT * FROM recurring_plans WHERE id = ?').get(f.plan.id) as Record<
    string,
    unknown
  >;
  assert.equal(plan.ongoing_price_cents, 22500);
  assert.equal(plan.start_date, pastDate);
  assert.equal(plan.sync_status, 'conflict');
  assert.equal(plan.sync_error, `${pastDate}:past_start_unscheduled`);
  assert.equal(
    (f.db.raw.prepare('SELECT COUNT(*) AS n FROM recurring_occurrences WHERE plan_id = ?').get(f.plan.id) as { n: number }).n,
    0,
  );
});

test('saving a past unscheduled anchor returns a specific actionable 409 and preserves the plan', async () => {
  const today = todayCentral();
  const pastDate = addDays(today, -7);
  const f = await fixture(pastDate);
  f.db.raw
    .prepare(
      "UPDATE recurring_plans SET sync_status = 'conflict', sync_error = ?, next_visit_date = ? WHERE id = ?",
    )
    .run(`${pastDate}:past_start_unscheduled`, pastDate, f.plan.id);
  const changedDate = addDays(pastDate, -1);
  const response = await routePost(f.db, f.session, {
    action: 'update_recurring',
    planId: f.plan.id,
    status: 'active',
    frequency: 'biweekly',
    ongoingPrice: '200.00',
    startDate: changedDate,
    window: 'morning',
    startTime: '08:30',
    durationMinutes: 240,
    crewSize: 1,
    teamMemberIds: [],
  });
  const body = (await response.json()) as {
    ok?: boolean;
    error?: string;
    message?: string;
    details?: string[];
    conflicts?: Array<{ date: string; reason: string }>;
  };
  assert.equal(response.status, 409);
  assert.equal(body.ok, false);
  assert.equal(body.error, 'recurring_anchor_in_past_unscheduled');
  assert.match(String(body.message), /next intended future service date/i);
  assert.match(String(body.message), /Historical visits, invoices and payments are preserved/i);
  assert.ok(body.details?.some((entry) => entry.endsWith(':past_start_unscheduled')));
  const plan = f.db.raw.prepare('SELECT * FROM recurring_plans WHERE id = ?').get(f.plan.id) as Record<
    string,
    unknown
  >;
  assert.equal(plan.start_date, pastDate);
  assert.equal(plan.sync_error, `${pastDate}:past_start_unscheduled`);
  assert.equal(
    (f.db.raw.prepare('SELECT COUNT(*) AS n FROM recurring_occurrences WHERE plan_id = ?').get(f.plan.id) as { n: number }).n,
    0,
  );
});

test('a future anchor resolves the historical conflict, pins the assigned crew, and preserves history', async () => {
  const today = todayCentral();
  const pastDate = addDays(today, -7);
  const futureDate = addDays(today, 4);
  const f = await fixture(pastDate);
  const env = {
    GOOGLE_CLIENT_ID: 'synthetic',
    GOOGLE_CLIENT_SECRET: 'synthetic',
    GOOGLE_REFRESH_TOKEN: 'synthetic',
    GOOGLE_CALENDAR_ID: 'synthetic',
  } as never;
  const events = new Map<
    string,
    { id: string; reference: string; start: string; end: string; resourceIds: string[] }
  >();
  let sequence = 0;
  let seenRequiredResources: string[] | undefined;
  const deps: Partial<RecurringDependencies> = {
    availability: (async (_env: unknown, input: { date: string; durationMinutes: number; requiredResourceIds?: string[] }) => {
      seenRequiredResources = input.requiredResourceIds;
      const start = zonedTimeToUtc(input.date, '08:30', 'America/Chicago');
      const end = new Date(start.getTime() + input.durationMinutes * 60_000);
      return {
        ok: true,
        enabled: true,
        date: input.date,
        durationMinutes: input.durationMinutes,
        crewSize: 1,
        availability: {
          available: true,
          enabled: true,
          slots: [
            {
              start: start.toISOString(),
              end: end.toISOString(),
              startLabel: '8:30 AM',
              endLabel: '12:30 PM',
              resourceIds: input.requiredResourceIds ?? ['auto-cleaner'],
            },
          ],
        },
      };
    }) as never,
    findEvent: (async (_env: unknown, reference: string) => {
      for (const event of events.values()) if (event.reference === reference) return event.id;
      return null;
    }) as never,
    getEvent: (async (_env: unknown, id: string) => events.get(id) ?? null) as never,
    inspectEvent: (async (_env: unknown, id: string) => {
      const event = events.get(id);
      return event ? { state: 'found', event } : { state: 'missing' };
    }) as never,
    updateEvent: (async (_env: unknown, id: string, patch: { start?: string; end?: string; resourceIds?: string[] }) => {
      const event = events.get(id);
      if (!event) return { ok: false, reason: 'calendar_unavailable' };
      if (patch.start) event.start = patch.start;
      if (patch.end) event.end = patch.end;
      if (patch.resourceIds) event.resourceIds = [...patch.resourceIds];
      return { ok: true };
    }) as never,
    createEvent: (async (_env: unknown, job: { reference: string; start: string; end: string; resourceIds: string[] }) => {
      sequence += 1;
      const id = `evt_editor_${sequence}`;
      events.set(id, {
        id,
        reference: job.reference,
        start: job.start,
        end: job.end,
        resourceIds: [...job.resourceIds],
      });
      return { ok: true, eventId: id };
    }) as never,
    deleteEvent: (async (_env: unknown, id: string) => {
      events.delete(id);
      return { ok: true };
    }) as never,
  };
  f.db.raw
    .prepare(
      "UPDATE recurring_plans SET sync_status = 'conflict', sync_error = ?, next_visit_date = ? WHERE id = ?",
    )
    .run(`${pastDate}:past_start_unscheduled`, pastDate, f.plan.id);

  const applied = await applyRecurringScheduleChange(env, f.db, f.actor, f.plan.id, {
    frequency: 'biweekly',
    startDate: futureDate,
    window: 'morning',
    startTime: '08:30',
    durationMinutes: 240,
    crewSize: 1,
    assignedTeamMemberIds: ['team_family'],
  }, deps);
  assert.equal(applied.ok, true);
  assert.deepEqual(seenRequiredResources, ['family-cleaner']);
  const plan = f.db.raw.prepare('SELECT * FROM recurring_plans WHERE id = ?').get(f.plan.id) as Record<
    string,
    unknown
  >;
  assert.equal(plan.start_date, futureDate);
  assert.equal(plan.assigned_team_member_ids, JSON.stringify(['team_family']));
  assert.equal(plan.sync_status, 'fully_scheduled');
  assert.equal(plan.sync_error, '');
  const occurrence = f.db.raw
    .prepare('SELECT * FROM recurring_occurrences WHERE plan_id = ? ORDER BY occurrence_date LIMIT 1')
    .get(f.plan.id) as Record<string, unknown>;
  assert.equal(occurrence.occurrence_date, futureDate);
  assert.equal(occurrence.status, 'scheduled');
  const appointment = f.db.raw
    .prepare('SELECT * FROM appointments WHERE recurring_plan_id = ?')
    .get(f.plan.id) as Record<string, unknown>;
  assert.equal(appointment.status, 'confirmed');
  assert.equal(appointment.start_at, zonedTimeToUtc(futureDate, '08:30', 'America/Chicago').toISOString());
  const resources = f.db.raw
    .prepare('SELECT team_member_id FROM appointment_resources WHERE appointment_id = ?')
    .all(String(appointment.id)) as Array<{ team_member_id: string }>;
  assert.deepEqual(resources.map((row) => row.team_member_id), ['team_family']);
  const event = [...events.values()][0]!;
  assert.deepEqual(event.resourceIds, ['family-cleaner']);
  assert.equal(f.db.raw.prepare('PRAGMA foreign_key_check').all().length, 0);
});

test('assigned crew count mismatch is rejected before any calendar or occurrence mutation', async () => {
  const futureDate = addDays(todayCentral(), 5);
  const f = await fixture(futureDate);
  const response = await routePost(f.db, f.session, {
    action: 'update_recurring',
    planId: f.plan.id,
    status: 'active',
    frequency: 'biweekly',
    ongoingPrice: '200.00',
    startDate: futureDate,
    window: 'morning',
    startTime: '08:30',
    durationMinutes: 240,
    crewSize: 2,
    teamMemberIds: ['team_family'],
  });
  const body = (await response.json()) as { ok?: boolean; error?: string; message?: string };
  assert.equal(response.status, 409);
  assert.equal(body.ok, false);
  assert.equal(body.error, 'recurring_assigned_crew_count');
  assert.match(String(body.message), /Select exactly the assigned crew size/i);
  const plan = f.db.raw.prepare('SELECT * FROM recurring_plans WHERE id = ?').get(f.plan.id) as Record<
    string,
    unknown
  >;
  assert.equal(plan.crew_size, 1);
  assert.equal(plan.assigned_team_member_ids, '');
  assert.equal(
    (f.db.raw.prepare('SELECT COUNT(*) AS n FROM recurring_occurrences WHERE plan_id = ?').get(f.plan.id) as { n: number }).n,
    0,
  );
});
