import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import type { D1Database, D1PreparedStatement, D1Result } from '../src/lib/admin/d1.ts';
import {
  createOpsSession,
  enrollOwner,
  readOpsActor,
  type AdminActor,
} from '../src/lib/admin/operations.ts';
import { createRecurring, listRecurring } from '../src/lib/admin/scheduling.ts';
import {
  addRecurringPlanAddon,
  captureRecurringPlanAppointmentSnapshots,
  listRecurringPlanAddons,
  parseRecurringVisitSnapshot,
  recurringPlanInvoiceLines,
  removeRecurringPlanAddon,
  replaceRecurringPlanAddon,
  setRecurringPlanAddonTaxTreatment,
} from '../src/lib/admin/recurring-addons.ts';
import {
  syncRecurringPlan,
  type RecurringDependencies,
} from '../src/lib/admin/recurring-schedule.ts';
import { zonedTimeToUtc } from '../src/lib/booking/time.ts';
import { onRequestPost as bookingsPost } from '../functions/api/admin/bookings.ts';

class SqlStatement implements D1PreparedStatement {
  private values: unknown[] = [];
  private readonly db: DatabaseSync;
  private readonly sql: string;
  constructor(db: DatabaseSync, sql: string) { this.db = db; this.sql = sql; }
  bind(...values: unknown[]): D1PreparedStatement { this.values = values; return this; }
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
  prepare(query: string): D1PreparedStatement { return new SqlStatement(this.raw, query); }
}

function migratedDb(): TestD1 {
  const db = new TestD1();
  db.raw.exec('PRAGMA foreign_keys = ON');
  for (const file of fs.readdirSync('migrations').filter((name) => name.endsWith('.sql')).sort()) {
    db.raw.exec(fs.readFileSync(path.join('migrations', file), 'utf8'));
  }
  return db;
}

function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

function todayCentral(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Chicago',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

async function fixture() {
  const db = migratedDb();
  const owner = await enrollOwner(db, {
    email: `addons-${crypto.randomUUID()}@example.test`,
    name: 'Addons Owner',
    password: 'SyntheticOwner!2026',
  });
  const session = await createOpsSession(db, owner.id, new Request('https://example.test/api/admin/operations'));
  const actor = await readOpsActor(
    db,
    new Request('https://example.test/api/admin/operations', {
      headers: { Cookie: `ss_ops=${session.token}` },
    }),
  );
  assert.ok(actor);
  const branch = db.raw.prepare("SELECT id FROM branches LIMIT 1").get() as { id: string } | undefined;
  const branchId = branch?.id ?? 'branch_pensacola';
  if (!branch) {
    db.raw
      .prepare("INSERT INTO branches (id, name, timezone, city, state, status) VALUES (?, 'Pensacola', 'America/Chicago', 'Pensacola', 'FL', 'active')")
      .run(branchId);
  }
  const customerId = `cust_${crypto.randomUUID()}`;
  const propertyId = `prop_${crypto.randomUUID()}`;
  db.raw
    .prepare("INSERT INTO customers (id, primary_branch_id, first_name, last_name, status) VALUES (?, ?, 'Synthetic', 'Addons', 'active')")
    .run(customerId, branchId);
  db.raw
    .prepare(
      `INSERT INTO properties
       (id, customer_id, branch_id, label, line1, city, state, postal_code, latitude, longitude, precision, status)
       VALUES (?, ?, ?, 'Home', '100 S Baylen St', 'Pensacola', 'FL', '32502', 30.4111, -87.2164, 'exact', 'active')`,
    )
    .run(propertyId, customerId, branchId);
  db.raw
    .prepare(
      `INSERT OR IGNORE INTO team_members
       (id, branch_id, display_name, email, status, is_bookable, booking_resource_id, is_solo, is_lead)
       VALUES ('team_family', ?, 'Family Cleaner', 'family@example.test', 'active', 1, 'family-cleaner', 0, 1)`,
    )
    .run(branchId);
  const startDate = addDays(todayCentral(), 5);
  const plan = await createRecurring(db, actor!, {
    customerId,
    propertyId,
    frequency: 'weekly',
    startDate,
    window: 'morning',
    startTime: '08:30',
    durationMinutes: 180,
    firstDurationMinutes: 180,
    crewSize: 1,
    ongoingPrice: 185,
  });
  return { db, actor: actor!, session, customerId, propertyId, planId: plan.id, startDate };
}

test('recurring add-ons keep base plus itemized pricing, duration, tax uncertainty and prospective history', async () => {
  const base = await fixture();
  const first = await addRecurringPlanAddon(base.db, base.actor, {
    planId: base.planId,
    name: 'Vehicle Interior Refresh',
    serviceCode: 'vehicle-interior-refresh',
    quantity: 1,
    unitPriceCents: 5000,
    durationMinutes: 20,
    taxTreatment: 'unresolved',
  });
  await addRecurringPlanAddon(base.db, base.actor, {
    planId: base.planId,
    name: 'Vehicle Interior Refresh',
    serviceCode: 'vehicle-interior-refresh',
    quantity: 1,
    unitPriceCents: 5000,
    durationMinutes: 20,
    taxTreatment: 'unresolved',
  });
  assert.equal(first.totalPriceCents, 23500);
  let plan = (await listRecurring(base.db, base.actor)).find((entry) => entry.id === base.planId);
  assert.ok(plan);
  assert.equal(Number(plan.ongoing_price_cents), 18500);
  assert.equal(Number(plan.addon_total_cents), 10000);
  assert.equal(Number(plan.total_price_cents), 28500);
  assert.equal(Number(plan.addon_duration_minutes), 40);
  assert.equal(Number(plan.total_duration_minutes), 220);
  assert.equal((plan.addons as Array<Record<string, unknown>>).length, 2);
  assert.equal((plan.addons as Array<Record<string, unknown>>)[0]?.tax_treatment, 'unresolved');

  const invoiceLines = recurringPlanInvoiceLines({
    plan,
    addons: plan.addons as never,
    serviceName: 'Residential cleaning',
    serviceDate: base.startDate,
    reference: 'TEST-RECURRING-1',
  });
  assert.equal(invoiceLines.totalCents, 28500);
  assert.equal(invoiceLines.lines.length, 3);
  assert.deepEqual(
    invoiceLines.lines.map((line) => [line.kind, line.totalCents]),
    [['service', 18500], ['extra', 5000], ['extra', 5000]],
  );
  assert.ok(invoiceLines.lines.every((line) => line.kind !== 'tax'));
  assert.equal(
    (base.db.raw.prepare('SELECT COUNT(*) AS n FROM invoice_lines').get() as { n: number }).n,
    0,
    'building itemized lines does not mutate issued invoices',
  );

  const active = await listRecurringPlanAddons(base.db, base.planId);
  const replaced = await replaceRecurringPlanAddon(base.db, base.actor, {
    addonId: first.addon.id,
    unitPriceCents: 5500,
    durationMinutes: 25,
  });
  assert.equal(replaced.previousAddonId, first.addon.id);
  assert.equal(replaced.totalPriceCents, 29000);
  const history = await listRecurringPlanAddons(base.db, base.planId, { includeRemoved: true });
  assert.equal(history.length, 3);
  const old = history.find((addon) => addon.id === first.addon.id);
  assert.equal(Number(old?.active), 0);
  assert.ok(old?.removed_at);
  assert.equal(history.find((addon) => addon.id === replaced.addon.id)?.replaced_addon_id, first.addon.id);

  const second = active.find((addon) => addon.id !== first.addon.id)!;
  const removed = await removeRecurringPlanAddon(base.db, base.actor, { addonId: second.id });
  assert.equal(removed.totalPriceCents, 24000);
  const afterRemove = await listRecurringPlanAddons(base.db, base.planId);
  assert.deepEqual(afterRemove.map((addon) => addon.id), [replaced.addon.id]);
  assert.equal(
    (base.db.raw.prepare('SELECT COUNT(*) AS n FROM recurring_plan_addons WHERE plan_id = ?').get(base.planId) as { n: number }).n,
    3,
    'removed and replaced add-on rows are retained for history',
  );
});

test('recurring scheduling includes add-on duration without baking it into the base plan duration', async () => {
  const base = await fixture();
  await addRecurringPlanAddon(base.db, base.actor, {
    planId: base.planId,
    name: 'Vehicle Interior Refresh',
    quantity: 2,
    unitPriceCents: 5000,
    durationMinutes: 20,
  });
  const events = new Map<string, { id: string; reference: string; start: string; end: string; resourceIds: string[]; status: string }>();
  let observedDuration = 0;
  const deps: Partial<RecurringDependencies> = {
    availability: (async (_env: unknown, input: { date: string; durationMinutes: number }) => {
      observedDuration = input.durationMinutes;
      const start = zonedTimeToUtc(input.date, '08:30', 'America/Chicago');
      const end = new Date(start.getTime() + input.durationMinutes * 60_000);
      return {
        ok: true,
        enabled: true,
        date: input.date,
        durationMinutes: input.durationMinutes,
        crewSize: 1,
        timeZone: 'America/Chicago',
        branchId: 'branch_pensacola',
        availability: {
          available: true,
          enabled: true,
          slots: [{ start: start.toISOString(), end: end.toISOString(), startLabel: '8:30 AM', endLabel: '12:10 PM', resourceIds: ['family-cleaner'] }],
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
      const id = `evt_addon_${events.size + 1}`;
      events.set(id, { id, reference: job.reference, start: job.start, end: job.end, resourceIds: [...job.resourceIds], status: 'confirmed' });
      return { ok: true, eventId: id };
    }) as never,
    updateEvent: (async () => ({ ok: true })) as never,
    deleteEvent: (async () => ({ ok: true })) as never,
  };
  const sync = await syncRecurringPlan(
    {} as never,
    base.db,
    base.actor,
    base.planId,
    { deps, now: new Date() },
  );
  assert.equal(sync.ok, true);
  assert.ok(sync.created > 0, 'future weekly occurrences are scheduled');
  assert.equal(observedDuration, 220);
  const appointment = base.db.raw
    .prepare('SELECT duration_minutes, notes FROM appointments WHERE recurring_plan_id = ? LIMIT 1')
    .get(base.planId) as { duration_minutes: number; notes: string };
  assert.equal(Number(appointment.duration_minutes), 220);
  assert.match(appointment.notes, /Add-ons: Vehicle Interior Refresh x2/);
  const event = [...events.values()][0]!;
  assert.equal(
    (Date.parse(event.end) - Date.parse(event.start)) / 60_000,
    220,
  );
  const storedPlan = base.db.raw
    .prepare('SELECT duration_minutes, first_duration_minutes FROM recurring_plans WHERE id = ?')
    .get(base.planId) as { duration_minutes: number; first_duration_minutes: number };
  assert.equal(Number(storedPlan.duration_minutes), 180);
  assert.equal(Number(storedPlan.first_duration_minutes), 180);

  const beforeAdd = base.db.raw
    .prepare('SELECT id, duration_minutes, start_at, end_at, notes, recurring_snapshot_json FROM appointments WHERE recurring_plan_id = ? ORDER BY start_at')
    .all(base.planId) as Array<Record<string, unknown>>;
  assert.ok(beforeAdd.length > 1);
  assert.ok(beforeAdd.every((row) => Number(row.duration_minutes) === 220));
  assert.ok(beforeAdd.every((row) => parseRecurringVisitSnapshot(String(row.recurring_snapshot_json))?.totalPriceCents === 28500));
  const eventCountBefore = events.size;
  await addRecurringPlanAddon(base.db, base.actor, {
    planId: base.planId,
    name: 'Engine Bay Wipe Down',
    quantity: 1,
    unitPriceCents: 2500,
    durationMinutes: 10,
    taxTreatment: 'unresolved',
  });
  let providerCalls = 0;
  const forbidden = async () => {
    providerCalls += 1;
    throw new Error('routine sync must not touch capacity or calendar for confirmed appointments');
  };
  const preservedSync = await syncRecurringPlan({} as never, base.db, base.actor, base.planId, {
    now: new Date(),
    deps: {
      availability: forbidden as never,
      findEvent: forbidden as never,
      inspectEvent: forbidden as never,
      createEvent: forbidden as never,
      updateEvent: forbidden as never,
      deleteEvent: forbidden as never,
    },
  });
  assert.equal(preservedSync.ok, true);
  assert.equal(preservedSync.created, 0);
  assert.equal(preservedSync.updated, 0);
  assert.equal(providerCalls, 0, 'adding a service to an existing plan must not overbook or touch calendar capacity');
  assert.equal(events.size, eventCountBefore);
  const afterAdd = base.db.raw
    .prepare('SELECT id, duration_minutes, start_at, end_at, notes, recurring_snapshot_json FROM appointments WHERE recurring_plan_id = ? ORDER BY start_at')
    .all(base.planId) as Array<Record<string, unknown>>;
  assert.deepEqual(afterAdd, beforeAdd, 'confirmed appointments keep their time, duration, notes and billing snapshot');
  const activeAfterAdd = await listRecurringPlanAddons(base.db, base.planId);
  assert.equal(activeAfterAdd.length, 2, 'future scheduling configuration includes the new service');

  await assert.rejects(
    () =>
      addRecurringPlanAddon(base.db, base.actor, {
        planId: base.planId,
        name: 'Oversized add-on',
        quantity: 1,
        unitPriceCents: 1000,
        durationMinutes: 600,
      }),
    (error: { code?: string }) => error.code === 'recurring_addon_duration_exceeded',
  );
});

test('recurring completed-visit invoice uses the immutable appointment snapshot despite later add-on or price changes', async () => {
  const base = await fixture();
  const first = await addRecurringPlanAddon(base.db, base.actor, {
    planId: base.planId,
    name: 'Vehicle Interior Refresh',
    quantity: 1,
    unitPriceCents: 5000,
    durationMinutes: 20,
    taxTreatment: 'exempt',
  });
  const second = await addRecurringPlanAddon(base.db, base.actor, {
    planId: base.planId,
    name: 'Vehicle Interior Refresh',
    quantity: 1,
    unitPriceCents: 5000,
    durationMinutes: 20,
    taxTreatment: 'exempt',
  });
  const serviceDate = todayCentral();
  const appointmentId = `appt_${crypto.randomUUID()}`;
  const start = new Date(`${serviceDate}T15:00:00.000Z`);
  base.db.raw
    .prepare(
      `INSERT INTO appointments
       (id, branch_id, customer_id, property_id, recurring_plan_id, status, start_at, end_at,
        timezone, duration_minutes, crew_size, source, reference, notes)
       VALUES (?, 'branch_pensacola', ?, ?, ?, 'completed', ?, ?, 'America/Chicago', 220, 1,
               'recurring', ?, '')`,
    )
    .run(
      appointmentId,
      base.customerId,
      base.propertyId,
      base.planId,
      start.toISOString(),
      new Date(start.getTime() + 220 * 60_000).toISOString(),
      `TEST-INVOICE-${crypto.randomUUID()}`,
    );
  assert.equal(await captureRecurringPlanAppointmentSnapshots(base.db, base.planId), 1);
  const frozen = base.db.raw
    .prepare('SELECT recurring_snapshot_json FROM appointments WHERE id = ?')
    .get(appointmentId) as { recurring_snapshot_json: string };
  const snapshot = parseRecurringVisitSnapshot(frozen.recurring_snapshot_json);
  assert.ok(snapshot);
  assert.equal(snapshot.basePriceCents, 18500);
  assert.equal(snapshot.totalPriceCents, 28500);
  assert.equal(snapshot.addonTotalCents, 10000);
  assert.equal(snapshot.addonDurationMinutes, 40);
  assert.equal(snapshot.totalDurationMinutes, 220);
  assert.equal(snapshot.addons.length, 2);
  assert.ok(snapshot.addons.every((addon) => addon.taxTreatment === 'exempt' && addon.unitPriceCents === 5000));
  assert.equal(snapshot.taxResolutionRequired, false);

  // Prospectively change and remove add-ons and change the base price after the visit snapshot exists.
  await replaceRecurringPlanAddon(base.db, base.actor, {
    addonId: first.addon.id,
    unitPriceCents: 7000,
    durationMinutes: 30,
    taxTreatment: 'taxable',
  });
  await removeRecurringPlanAddon(base.db, base.actor, { addonId: second.addon.id });
  base.db.raw.prepare('UPDATE recurring_plans SET ongoing_price_cents = 99900 WHERE id = ?').run(base.planId);

  const response = await bookingsPost({
    request: new Request('https://example.test/api/admin/bookings', {
      method: 'POST',
      headers: {
        Cookie: `ss_ops=${base.session.token}`,
        'X-CSRF-Token': base.session.csrf,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ action: 'invoice_job', appointmentId, paymentLink: false }),
    }),
    env: { DB: base.db } as never,
  });
  assert.equal(response.status, 200);
  const body = (await response.json()) as { ok: boolean; invoice: { id: string; totalCents: number } };
  assert.equal(body.ok, true);
  assert.equal(body.invoice.totalCents, 28500);
  const invoice = base.db.raw
    .prepare('SELECT subtotal_cents, tax_cents, total_cents, service_date, recurring_snapshot_json, tax_snapshot_json FROM invoices WHERE id = ?')
    .get(body.invoice.id) as {
      subtotal_cents: number;
      tax_cents: number;
      total_cents: number;
      service_date: string;
      recurring_snapshot_json: string;
      tax_snapshot_json: string;
    };
  assert.equal(Number(invoice.subtotal_cents), 28500);
  assert.equal(Number(invoice.tax_cents), 0);
  assert.equal(Number(invoice.total_cents), 28500);
  assert.equal(invoice.service_date, serviceDate);
  assert.equal(invoice.recurring_snapshot_json, frozen.recurring_snapshot_json);
  const taxSnapshot = JSON.parse(invoice.tax_snapshot_json) as { taxCalculated: boolean; taxResolutionRequired: boolean; addons: Array<{ taxTreatment: string }> };
  assert.equal(taxSnapshot.taxCalculated, false);
  assert.equal(taxSnapshot.taxResolutionRequired, false);
  assert.ok(taxSnapshot.addons.every((addon) => addon.taxTreatment === 'exempt'));
  const afterInvoice = base.db.raw
    .prepare('SELECT recurring_snapshot_json FROM appointments WHERE id = ?')
    .get(appointmentId) as { recurring_snapshot_json: string };
  assert.equal(afterInvoice.recurring_snapshot_json, frozen.recurring_snapshot_json);
  const lines = base.db.raw
    .prepare('SELECT kind, description, quantity, unit_amount_cents, total_cents FROM invoice_lines WHERE invoice_id = ? ORDER BY sort_order')
    .all(body.invoice.id) as Array<{ kind: string; description: string; quantity: number; unit_amount_cents: number; total_cents: number }>;
  assert.equal(lines.length, 3);
  assert.deepEqual(
    lines.map((line) => [line.kind, Number(line.quantity), Number(line.unit_amount_cents), Number(line.total_cents)]),
    [
      ['service', 1, 18500, 18500],
      ['extra', 1, 5000, 5000],
      ['extra', 1, 5000, 5000],
    ],
  );
  assert.equal(lines.some((line) => line.kind === 'tax'), false);
});

test('unresolved add-on tax treatment blocks invoice finalization until resolved, without changing price or scope', async () => {
  const base = await fixture();
  const added = await addRecurringPlanAddon(base.db, base.actor, {
    planId: base.planId,
    name: 'Vehicle Interior Refresh',
    quantity: 1,
    unitPriceCents: 5000,
    durationMinutes: 20,
    taxTreatment: 'unresolved',
  });
  const serviceDate = todayCentral();
  const appointmentId = `appt_${crypto.randomUUID()}`;
  const start = new Date(`${serviceDate}T15:00:00.000Z`);
  base.db.raw
    .prepare(
      `INSERT INTO appointments
       (id, branch_id, customer_id, property_id, recurring_plan_id, status, start_at, end_at,
        timezone, duration_minutes, crew_size, source, reference, notes)
       VALUES (?, 'branch_pensacola', ?, ?, ?, 'completed', ?, ?, 'America/Chicago', 200, 1,
               'recurring', ?, '')`,
    )
    .run(
      appointmentId,
      base.customerId,
      base.propertyId,
      base.planId,
      start.toISOString(),
      new Date(start.getTime() + 200 * 60_000).toISOString(),
      `TEST-TAX-${crypto.randomUUID()}`,
    );
  await captureRecurringPlanAppointmentSnapshots(base.db, base.planId);
  const beforeRaw = (base.db.raw
    .prepare('SELECT recurring_snapshot_json FROM appointments WHERE id = ?')
    .get(appointmentId) as { recurring_snapshot_json: string }).recurring_snapshot_json;
  const before = parseRecurringVisitSnapshot(beforeRaw);
  assert.equal(before?.taxResolutionRequired, true);
  assert.equal(before?.totalPriceCents, 23500);
  assert.equal(before?.totalDurationMinutes, 200);

  const blocked = await bookingsPost({
    request: new Request('https://example.test/api/admin/bookings', {
      method: 'POST',
      headers: {
        Cookie: `ss_ops=${base.session.token}`,
        'X-CSRF-Token': base.session.csrf,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ action: 'invoice_job', appointmentId, paymentLink: false }),
    }),
    env: { DB: base.db } as never,
  });
  assert.equal(blocked.status, 409);
  const blockedBody = (await blocked.json()) as { error: string };
  assert.equal(blockedBody.error, 'recurring_addon_tax_unresolved');
  assert.equal(
    (base.db.raw.prepare('SELECT COUNT(*) AS n FROM invoices WHERE appointment_id = ?').get(appointmentId) as { n: number }).n,
    0,
  );

  const resolved = await setRecurringPlanAddonTaxTreatment(base.db, base.actor, {
    addonId: added.addon.id,
    taxTreatment: 'taxable',
  });
  assert.equal(resolved.resolvedVisits, 1);
  const after = parseRecurringVisitSnapshot((base.db.raw
    .prepare('SELECT recurring_snapshot_json FROM appointments WHERE id = ?')
    .get(appointmentId) as { recurring_snapshot_json: string }).recurring_snapshot_json);
  assert.equal(after?.taxResolutionRequired, false);
  assert.equal(after?.totalPriceCents, before?.totalPriceCents);
  assert.equal(after?.totalDurationMinutes, before?.totalDurationMinutes);
  assert.equal(after?.addons[0]?.name, before?.addons[0]?.name);
  assert.equal(after?.addons[0]?.unitPriceCents, before?.addons[0]?.unitPriceCents);
  assert.equal(after?.addons[0]?.taxTreatment, 'taxable');

  const allowed = await bookingsPost({
    request: new Request('https://example.test/api/admin/bookings', {
      method: 'POST',
      headers: {
        Cookie: `ss_ops=${base.session.token}`,
        'X-CSRF-Token': base.session.csrf,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ action: 'invoice_job', appointmentId, paymentLink: false }),
    }),
    env: { DB: base.db } as never,
  });
  assert.equal(allowed.status, 200);
  const allowedBody = (await allowed.json()) as { invoice: { id: string; totalCents: number } };
  assert.equal(allowedBody.invoice.totalCents, 23500);
  const invoice = base.db.raw
    .prepare('SELECT tax_cents, recurring_snapshot_json FROM invoices WHERE id = ?')
    .get(allowedBody.invoice.id) as { tax_cents: number; recurring_snapshot_json: string };
  assert.equal(Number(invoice.tax_cents), 0);
  assert.equal(parseRecurringVisitSnapshot(invoice.recurring_snapshot_json)?.addons[0]?.taxTreatment, 'taxable');
  const lines = base.db.raw
    .prepare('SELECT kind FROM invoice_lines WHERE invoice_id = ? ORDER BY sort_order')
    .all(allowedBody.invoice.id) as Array<{ kind: string }>;
  assert.deepEqual(lines.map((line) => line.kind), ['service', 'extra']);
});
