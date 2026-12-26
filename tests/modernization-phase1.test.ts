import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import type { D1Database, D1PreparedStatement, D1Result } from '../src/lib/admin/d1.ts';
import { enrollOwner, createOpsSession, type AdminActor } from '../src/lib/admin/operations.ts';
import { hashPassword } from '../src/lib/admin/auth.ts';
import { listCustomers } from '../src/lib/admin/crm.ts';
import { onRequestGet as tasksGet, onRequestPost as tasksPost } from '../functions/api/admin/tasks.ts';
import { onRequestGet as customersGet } from '../functions/api/admin/customers.ts';
import { onRequestGet as searchGet } from '../functions/api/admin/search.ts';
import { onRequestGet as overviewGet } from '../functions/api/admin/overview.ts';
import { zonedTimeToUtc } from '../src/lib/booking/time.ts';
import { bookingConfig } from '../src/config/booking.ts';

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
  for (const file of fs.readdirSync('migrations').filter((name) => name.endsWith('.sql')).sort()) {
    db.raw.exec(fs.readFileSync(path.join('migrations', file), 'utf8'));
  }
  return db;
}

function todayKey(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: bookingConfig.timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

async function ownerSetup(db: TestD1): Promise<{
  ownerId: string;
  cookie: string;
  csrf: string;
}> {
  const owner = await enrollOwner(db, {
    email: 'phase1-owner@example.test',
    name: 'Phase One Owner',
    password: 'SyntheticOwner!2026',
  });
  const session = await createOpsSession(db, owner.id, new Request('https://example.test/api/admin/auth'));
  return { ownerId: owner.id, cookie: `ss_ops=${session.token}`, csrf: session.csrf };
}

async function actorSetup(
  db: TestD1,
  role: 'manager' | 'finance',
  branchId: string | null,
): Promise<{ id: string; cookie: string; csrf: string }> {
  const id = `admin_${role}_${branchId ?? 'global'}`;
  const hash = await hashPassword('SyntheticStaff!2026');
  db.raw
    .prepare(
      `INSERT INTO admin_users (id, role_id, branch_id, email, password_hash, display_name, status)
       VALUES (?, ?, ?, ?, ?, ?, 'active')`,
    )
    .run(id, role, branchId, `${role}-${branchId ?? 'global'}@example.test`, hash, `Synthetic ${role}`);
  const session = await createOpsSession(db, id, new Request('https://example.test/api/admin/auth'));
  return { id, cookie: `ss_ops=${session.token}`, csrf: session.csrf };
}

function seedCustomer(
  db: TestD1,
  id: string,
  branchId: string,
  overrides: Record<string, unknown> = {},
): void {
  const base: Record<string, unknown> = {
    id,
    primary_branch_id: branchId,
    first_name: 'Synthetic',
    last_name: id,
    status: 'active',
    source: 'website',
    ...overrides,
  };
  const columns = Object.keys(base);
  db.raw
    .prepare(`INSERT INTO customers (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`)
    .run(...(Object.values(base) as never[]));
}

function seedProperty(
  db: TestD1,
  id: string,
  customerId: string,
  overrides: Record<string, unknown> = {},
): void {
  const base: Record<string, unknown> = {
    id,
    customer_id: customerId,
    label: 'Home',
    line1: '100 Synthetic St',
    city: 'Pensacola',
    state: 'FL',
    postal_code: '32502',
    is_primary: 1,
    status: 'active',
    access_notes: '',
    parking_notes: '',
    internal_notes: '',
    ...overrides,
  };
  const columns = Object.keys(base);
  db.raw
    .prepare(`INSERT INTO properties (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`)
    .run(...(Object.values(base) as never[]));
}

test('admin tasks support create, list, complete, reopen, overdue summary and branch isolation', async () => {
  const db = migratedDb();
  const owner = await ownerSetup(db);
  const manager = await actorSetup(db, 'manager', 'branch_pensacola');
  seedCustomer(db, 'cust_p', 'branch_pensacola');
  seedCustomer(db, 'cust_t', 'branch_tampa');

  const created = await tasksPost({
    request: new Request('https://example.test/api/admin/tasks', {
      method: 'POST',
      headers: { Cookie: manager.cookie, 'X-CSRF-Token': manager.csrf, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'create',
        title: 'Call about recurring plan',
        customerId: 'cust_p',
        dueDate: '2020-01-01',
        priority: 'high',
      }),
    }),
    env: { DB: db },
  } as never);
  assert.equal(created.status, 200);
  const createdBody = (await created.json()) as { task: { id: string; dueDate: string } };
  assert.ok(createdBody.task.id);
  assert.equal(createdBody.task.dueDate, '2020-01-01');

  const listed = await tasksGet({
    request: new Request('https://example.test/api/admin/tasks?status=active', {
      headers: { Cookie: manager.cookie },
    }),
    env: { DB: db },
  } as never);
  const listedBody = (await listed.json()) as {
    tasks: Array<{ id: string; title: string }>;
    total: number;
    summary: { open: number; overdue: number; dueToday: number };
    canWrite: boolean;
  };
  assert.equal(listedBody.total, 1);
  assert.equal(listedBody.tasks[0]?.title, 'Call about recurring plan');
  assert.equal(listedBody.summary.open, 1);
  assert.equal(listedBody.summary.overdue, 1);
  assert.equal(listedBody.canWrite, true);

  const completed = await tasksPost({
    request: new Request('https://example.test/api/admin/tasks', {
      method: 'POST',
      headers: { Cookie: manager.cookie, 'X-CSRF-Token': manager.csrf, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'complete', taskId: createdBody.task.id }),
    }),
    env: { DB: db },
  } as never);
  assert.equal(completed.status, 200);

  const completedList = await tasksGet({
    request: new Request('https://example.test/api/admin/tasks?status=completed', {
      headers: { Cookie: manager.cookie },
    }),
    env: { DB: db },
  } as never);
  assert.equal(((await completedList.json()) as { total: number }).total, 1);

  const reopened = await tasksPost({
    request: new Request('https://example.test/api/admin/tasks', {
      method: 'POST',
      headers: { Cookie: manager.cookie, 'X-CSRF-Token': manager.csrf, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'reopen', taskId: createdBody.task.id }),
    }),
    env: { DB: db },
  } as never);
  assert.equal(reopened.status, 200);

  const crossBranch = await tasksPost({
    request: new Request('https://example.test/api/admin/tasks', {
      method: 'POST',
      headers: { Cookie: manager.cookie, 'X-CSRF-Token': manager.csrf, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'create', title: 'Tampa follow-up', customerId: 'cust_t' }),
    }),
    env: { DB: db },
  } as never);
  assert.equal(crossBranch.status, 403);

  const managerTasks = await tasksGet({
    request: new Request('https://example.test/api/admin/tasks?status=all', {
      headers: { Cookie: manager.cookie },
    }),
    env: { DB: db },
  } as never);
  assert.equal(((await managerTasks.json()) as { total: number }).total, 1);

  const ownerTasks = await tasksGet({
    request: new Request('https://example.test/api/admin/tasks?status=all', {
      headers: { Cookie: owner.cookie },
    }),
    env: { DB: db },
  } as never);
  assert.equal(((await ownerTasks.json()) as { total: number }).total, 1);
});

test('customer 360 loads tab-specific data, redacts protected property fields and computes header summary', async () => {
  const db = migratedDb();
  const owner = await ownerSetup(db);
  const manager = await actorSetup(db, 'manager', 'branch_pensacola');
  seedCustomer(db, 'cust_360', 'branch_pensacola');
  seedProperty(db, 'prop_360', 'cust_360', {
    access_notes: 'Gate code 4242',
    parking_notes: 'Driveway',
    internal_notes: 'Friendly dog',
  });
  const today = todayKey();
  const noon = zonedTimeToUtc(today, '12:00', bookingConfig.timeZone);
  const futureStart = new Date(noon.getTime() + 86_400_000).toISOString();
  db.raw
    .prepare(
      `INSERT INTO appointments (id, branch_id, customer_id, property_id, status, start_at, end_at, duration_minutes, crew_size, reference)
       VALUES ('appt_360', 'branch_pensacola', 'cust_360', 'prop_360', 'confirmed', ?, ?, 120, 1, 'HC-360-001')`,
    )
    .run(futureStart, new Date(Date.parse(futureStart) + 7_200_000).toISOString());
  db.raw
    .prepare(
      `INSERT INTO recurring_plans (id, customer_id, property_id, branch_id, frequency, status, ongoing_price_cents, start_date, next_visit_date)
       VALUES ('plan_360', 'cust_360', 'prop_360', 'branch_pensacola', 'weekly', 'active', 18000, ?, ?)`,
    )
    .run(today, today);
  db.raw
    .prepare(
      `INSERT INTO invoices (id, branch_id, customer_id, number, status, issue_date, due_date, total_cents, balance_cents)
       VALUES ('inv_360', 'branch_pensacola', 'cust_360', 'INV-360-1', 'open', ?, ?, 15000, 15000)`,
    )
    .run(today, '2020-01-01');
  db.raw
    .prepare(
      `INSERT INTO signing_requests (id, bundle_code, subject_type, customer_id, status, branch_id, packet_name)
       VALUES ('sr_360', 'customer.residential', 'customer', 'cust_360', 'pending', 'branch_pensacola', 'Residential packet')`,
    )
    .run();
  db.raw
    .prepare(
      `INSERT INTO customer_notes (id, customer_id, body, visibility)
       VALUES ('note_360', 'cust_360', 'Call before arrival', 'internal')`,
    )
    .run();
  db.raw
    .prepare(
      `INSERT INTO admin_tasks (id, branch_id, customer_id, title, status, created_by_admin_user_id)
       VALUES ('task_360', 'branch_pensacola', 'cust_360', 'Confirm access method', 'open', ?)`,
    )
    .run(owner.ownerId);

  const overview = await customersGet({
    request: new Request('https://example.test/api/admin/customers?id=cust_360&tab=overview', {
      headers: { Cookie: owner.cookie },
    }),
    env: { DB: db },
  } as never);
  assert.equal(overview.status, 200);
  const overviewText = await overview.text();
  assert.equal(overviewText.includes('Gate code 4242'), false, 'overview does not return full property notes');
  const overviewBody = JSON.parse(overviewText) as {
    header: {
      nextAppointment: { reference: string } | null;
      recurring: { activeCount: number };
      finance: { canView: boolean; outstandingBalanceCents: number; overdueCount: number };
      pendingDocuments: number;
    };
    tasks: Array<{ title: string }>;
    timeline: Array<{ kind: string }>;
    properties: unknown;
  };
  assert.equal(overviewBody.header.nextAppointment?.reference, 'HC-360-001');
  assert.equal(overviewBody.header.recurring.activeCount, 1);
  assert.equal(overviewBody.header.finance.canView, true);
  assert.equal(overviewBody.header.finance.outstandingBalanceCents, 15000);
  assert.equal(overviewBody.header.finance.overdueCount, 1);
  assert.equal(overviewBody.header.pendingDocuments, 1);
  assert.equal(overviewBody.tasks[0]?.title, 'Confirm access method');
  assert.ok(overviewBody.timeline.some((event) => event.kind === 'task'));
  assert.equal(overviewBody.properties, undefined);

  const managerProperties = await customersGet({
    request: new Request('https://example.test/api/admin/customers?id=cust_360&tab=properties', {
      headers: { Cookie: manager.cookie },
    }),
    env: { DB: db },
  } as never);
  const managerPropertiesBody = (await managerProperties.json()) as {
    properties: Array<{ access_notes: string; parking_notes: string; internal_notes: string }>;
  };
  assert.equal(managerPropertiesBody.properties[0]?.access_notes, '');
  assert.equal(managerPropertiesBody.properties[0]?.parking_notes, '');
  assert.equal(managerPropertiesBody.properties[0]?.internal_notes, 'Friendly dog');

  const ownerProperties = await customersGet({
    request: new Request('https://example.test/api/admin/customers?id=cust_360&tab=properties', {
      headers: { Cookie: owner.cookie },
    }),
    env: { DB: db },
  } as never);
  const ownerPropertiesBody = (await ownerProperties.json()) as {
    properties: Array<{ access_notes: string }>;
  };
  assert.equal(ownerPropertiesBody.properties[0]?.access_notes, 'Gate code 4242');

  const billing = await customersGet({
    request: new Request('https://example.test/api/admin/customers?id=cust_360&tab=billing', {
      headers: { Cookie: owner.cookie },
    }),
    env: { DB: db },
  } as never);
  const billingBody = (await billing.json()) as {
    invoices: Array<Record<string, unknown>>;
    payments: Array<Record<string, unknown>>;
    documents: Array<Record<string, unknown>>;
    billingWorkspace: Record<string, unknown> | null;
  };
  assert.equal(billingBody.invoices.length, 1);
  assert.ok(billingBody.billingWorkspace && typeof billingBody.billingWorkspace === 'object');
  assert.equal(billingBody.documents, undefined);

  const schedule = await customersGet({
    request: new Request('https://example.test/api/admin/customers?id=cust_360&tab=schedule', {
      headers: { Cookie: owner.cookie },
    }),
    env: { DB: db },
  } as never);
  const scheduleBody = (await schedule.json()) as {
    recurringPlans: Array<Record<string, unknown>>;
    appointments: Array<Record<string, unknown>>;
  };
  assert.equal(scheduleBody.recurringPlans.length, 1);
  assert.equal(scheduleBody.appointments[0]?.reference, 'HC-360-001');
});

test('customer directory segments and financial fields respect permissions', async () => {
  const db = migratedDb();
  await ownerSetup(db);
  seedCustomer(db, 'cust_a', 'branch_pensacola');
  seedCustomer(db, 'cust_b', 'branch_pensacola');
  seedProperty(db, 'prop_a', 'cust_a');
  seedProperty(db, 'prop_b', 'cust_b');
  const today = todayKey();
  const future = new Date(Date.now() + 3 * 86_400_000).toISOString();
  db.raw
    .prepare(
      `INSERT INTO recurring_plans (id, customer_id, property_id, branch_id, frequency, status, ongoing_price_cents, start_date)
       VALUES ('plan_a', 'cust_a', 'prop_a', 'branch_pensacola', 'biweekly', 'active', 15000, ?)`,
    )
    .run(today);
  db.raw
    .prepare(
      `INSERT INTO appointments (id, branch_id, customer_id, property_id, status, start_at, end_at, duration_minutes, crew_size, reference)
       VALUES ('appt_b', 'branch_pensacola', 'cust_b', 'prop_b', 'confirmed', ?, ?, 90, 1, 'HC-DIR-1')`,
    )
    .run(future, new Date(Date.parse(future) + 5_400_000).toISOString());
  db.raw
    .prepare(
      `INSERT INTO invoices (id, branch_id, customer_id, number, status, issue_date, due_date, total_cents, balance_cents)
       VALUES ('inv_b', 'branch_pensacola', 'cust_b', 'INV-DIR-1', 'open', ?, ?, 10000, 10000)`,
    )
    .run(today, today);

  const recurring = await listCustomers(db, {
    id: 'admin_test',
    email: 't@example.test',
    name: 'Test',
    role: 'owner',
    branchId: null,
    csrf: '',
    permissions: [],
    mfaEnabled: true,
  }, { segment: 'recurring', status: 'active' });
  assert.deepEqual(recurring.map((row) => row.id), ['cust_a']);
  assert.equal(recurring[0]?.recurring_frequency, 'biweekly');

  const withUpcoming = await listCustomers(db, {
    id: 'admin_test',
    email: 't@example.test',
    name: 'Test',
    role: 'owner',
    branchId: null,
    csrf: '',
    permissions: [],
    mfaEnabled: true,
  }, { segment: 'upcoming', status: 'active' });
  assert.deepEqual(withUpcoming.map((row) => row.id), ['cust_b']);
  assert.ok(withUpcoming[0]?.next_appointment_at);

  const withBalance = await listCustomers(db, {
    id: 'admin_test',
    email: 't@example.test',
    name: 'Test',
    role: 'owner',
    branchId: null,
    csrf: '',
    permissions: [],
    mfaEnabled: true,
  }, { segment: 'balance', status: 'active' });
  assert.deepEqual(withBalance.map((row) => row.id), ['cust_b']);
  assert.equal(withBalance[0]?.balance_cents, 10000);

  const noFinanceActor: AdminActor = {
    id: 'admin_limited',
    email: 'limited@example.test',
    name: 'Limited',
    role: 'manager',
    branchId: 'branch_pensacola',
    csrf: '',
    permissions: ['customer.read'],
    mfaEnabled: true,
  };
  const withoutFinance = await listCustomers(db, noFinanceActor, { status: 'active' });
  assert.ok(withoutFinance.length >= 2);
  for (const row of withoutFinance) assert.equal(row.balance_cents, null);
  const blockedBalance = await listCustomers(db, noFinanceActor, { segment: 'balance', status: 'active' });
  assert.equal(blockedBalance.length, 0);
});

test('global search is branch scoped and permission filtered', async () => {
  const db = migratedDb();
  const owner = await ownerSetup(db);
  const manager = await actorSetup(db, 'manager', 'branch_pensacola');
  const finance = await actorSetup(db, 'finance', 'branch_pensacola');
  seedCustomer(db, 'cust_search_p', 'branch_pensacola', { first_name: 'Searchable', last_name: 'Pensacola' });
  seedCustomer(db, 'cust_search_t', 'branch_tampa', { first_name: 'Searchable', last_name: 'Tampa' });
  db.raw
    .prepare(
      `INSERT INTO leads (id, branch_id, customer_id, request_type, status, quote_reference, idempotency_key)
       VALUES ('lead_search', 'branch_pensacola', 'cust_search_p', 'residential_estimate', 'new', 'SS-SEARCH-001', 'search-1')`,
    )
    .run();
  db.raw
    .prepare(
      `INSERT INTO properties (id, customer_id, label, line1, city, state, postal_code, is_primary, status)
       VALUES ('prop_search', 'cust_search_p', 'Home', '55 Search Ave', 'Pensacola', 'FL', '32502', 1, 'active')`,
    )
    .run();
  db.raw
    .prepare(
      `INSERT INTO appointments (id, branch_id, customer_id, property_id, status, start_at, end_at, duration_minutes, crew_size, reference)
       VALUES ('appt_search', 'branch_pensacola', 'cust_search_p', 'prop_search', 'confirmed', ?, ?, 90, 1, 'HC-SEARCH-001')`,
    )
    .run(new Date().toISOString(), new Date(Date.now() + 5_400_000).toISOString());
  db.raw
    .prepare(
      `INSERT INTO invoices (id, branch_id, customer_id, number, status, issue_date, due_date, total_cents, balance_cents)
       VALUES ('inv_search', 'branch_pensacola', 'cust_search_p', 'INV-SEARCH-001', 'open', ?, ?, 20000, 20000)`,
    )
    .run(todayKey(), todayKey());
  db.raw
    .prepare(
      `INSERT INTO signing_requests (id, bundle_code, subject_type, customer_id, status, branch_id, packet_name)
       VALUES ('sr_search', 'customer.residential', 'customer', 'cust_search_p', 'pending', 'branch_pensacola', 'Searchable packet')`,
    )
    .run();

  const ownerResponse = await searchGet({
    request: new Request('https://example.test/api/admin/search?q=Searchable', {
      headers: { Cookie: owner.cookie },
    }),
    env: { DB: db },
  } as never);
  const ownerBody = (await ownerResponse.json()) as {
    results: Array<{ type: string; title: string; id: string }>;
  };
  const ownerTypes = new Set(ownerBody.results.map((result) => result.type));
  assert.ok(ownerTypes.has('customer'));
  assert.ok(ownerTypes.has('lead'));
  assert.ok(ownerTypes.has('job'));
  assert.ok(ownerTypes.has('invoice'));
  assert.ok(ownerTypes.has('document'));
  assert.ok(ownerBody.results.some((result) => result.type === 'customer' && result.title.includes('Pensacola')));
  assert.ok(ownerBody.results.some((result) => result.type === 'customer' && result.title.includes('Tampa')));

  const managerResponse = await searchGet({
    request: new Request('https://example.test/api/admin/search?q=Searchable', {
      headers: { Cookie: manager.cookie },
    }),
    env: { DB: db },
  } as never);
  const managerBody = (await managerResponse.json()) as {
    results: Array<{ type: string; title: string }>;
  };
  const managerCustomers = managerBody.results.filter((result) => result.type === 'customer');
  assert.deepEqual(managerCustomers.map((result) => result.title), ['Searchable Pensacola']);

  const financeResponse = await searchGet({
    request: new Request('https://example.test/api/admin/search?q=Searchable', {
      headers: { Cookie: finance.cookie },
    }),
    env: { DB: db },
  } as never);
  const financeBody = (await financeResponse.json()) as {
    results: Array<{ type: string }>;
  };
  assert.equal(financeBody.results.some((result) => result.type === 'document'), false);

  const shortResponse = await searchGet({
    request: new Request('https://example.test/api/admin/search?q=S', {
      headers: { Cookie: owner.cookie },
    }),
    env: { DB: db },
  } as never);
  assert.deepEqual(((await shortResponse.json()) as { results: unknown[] }).results, []);
});

test('overview exposes today schedule, tasks and financial snapshot, and gates finances without permission', async () => {
  const db = migratedDb();
  const owner = await ownerSetup(db);
  const manager = await actorSetup(db, 'manager', 'branch_pensacola');
  seedCustomer(db, 'cust_today', 'branch_pensacola');
  seedProperty(db, 'prop_today', 'cust_today');
  const today = todayKey();
  const noon = zonedTimeToUtc(today, '12:00', bookingConfig.timeZone);
  db.raw
    .prepare(
      `INSERT INTO appointments (id, branch_id, customer_id, property_id, status, start_at, end_at, duration_minutes, crew_size, reference)
       VALUES ('appt_today', 'branch_pensacola', 'cust_today', 'prop_today', 'confirmed', ?, ?, 120, 1, 'HC-TODAY-001')`,
    )
    .run(noon.toISOString(), new Date(noon.getTime() + 7_200_000).toISOString());
  db.raw
    .prepare(
      `INSERT INTO invoices (id, branch_id, customer_id, number, status, issue_date, due_date, total_cents, balance_cents)
       VALUES ('inv_today', 'branch_pensacola', 'cust_today', 'INV-TODAY-001', 'overdue', ?, '2020-01-01', 12500, 12500)`,
    )
    .run(today);
  db.raw
    .prepare(
      `INSERT INTO admin_tasks (id, branch_id, customer_id, title, status, due_date, created_by_admin_user_id)
       VALUES ('task_today', 'branch_pensacola', 'cust_today', 'Call today customer', 'open', ?, ?)`,
    )
    .run(today, owner.ownerId);

  const ownerResponse = await overviewGet({
    request: new Request('https://example.test/api/admin/overview', {
      headers: { Cookie: owner.cookie },
    }),
    env: { DB: db },
  } as never);
  const ownerBody = (await ownerResponse.json()) as {
    canViewFinance: boolean;
    todaySchedule: Array<{ reference: string }>;
    tasks: Array<{ title: string }>;
    tasksSummary: { open: number; dueToday: number };
    financeSummary: { canView: boolean; outstandingCount: number; overdueCount: number; outstandingBalanceCents: number };
  };
  assert.equal(ownerBody.canViewFinance, true);
  assert.equal(ownerBody.todaySchedule[0]?.reference, 'HC-TODAY-001');
  assert.equal(ownerBody.tasks[0]?.title, 'Call today customer');
  assert.ok(ownerBody.tasksSummary.open >= 1);
  assert.ok(ownerBody.tasksSummary.dueToday >= 1);
  assert.equal(ownerBody.financeSummary.canView, true);
  assert.ok(ownerBody.financeSummary.outstandingCount >= 1);
  assert.ok(ownerBody.financeSummary.overdueCount >= 1);
  assert.ok(ownerBody.financeSummary.outstandingBalanceCents >= 12500);

  db.raw.prepare("DELETE FROM admin_role_permissions WHERE role_id = 'manager' AND permission = 'finance.read'").run();
  const managerResponse = await overviewGet({
    request: new Request('https://example.test/api/admin/overview', {
      headers: { Cookie: manager.cookie },
    }),
    env: { DB: db },
  } as never);
  const managerBody = (await managerResponse.json()) as {
    canViewFinance: boolean;
    financeSummary: { canView: boolean };
    alerts: Array<{ key: string }>;
  };
  assert.equal(managerBody.canViewFinance, false);
  assert.equal(managerBody.financeSummary.canView, false);
  assert.equal(managerBody.alerts.some((alert) => alert.key === 'finance.outstanding_invoices'), false);
});
