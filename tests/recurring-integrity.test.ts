import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import type { D1Database, D1PreparedStatement, D1Result } from '../src/lib/admin/d1.ts';
import { enrollOwner, createOpsSession, readOpsActor, type AdminActor } from '../src/lib/admin/operations.ts';
import { createRecurring } from '../src/lib/admin/scheduling.ts';
import {
  geocodeRetryDelayMs,
  occurrenceDate,
  recurringOccurrenceWindow,
  syncRecurringPlan,
  type RecurringDependencies,
} from '../src/lib/admin/recurring-schedule.ts';
import { runRecurringReplenishment } from '../src/lib/admin/recurring-worker.ts';
import { normalizePropertyInput } from '../src/lib/admin/property-profile.ts';
import { zonedTimeToUtc } from '../src/lib/booking/time.ts';
import {
  onRequestGet as overviewGet,
  onRequestPost as overviewPost,
} from '../functions/api/admin/overview.ts';

class SqlStatement implements D1PreparedStatement {
  protected values: unknown[] = [];
  protected db: DatabaseSync;
  protected sql: string;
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

class FlakyStatement extends SqlStatement {
  private controller: FailController;
  constructor(db: DatabaseSync, sql: string, controller: FailController) {
    super(db, sql);
    this.controller = controller;
  }
  override async run(): Promise<D1Result> {
    if (this.controller.shouldFail(this.sql)) {
      this.controller.triggered += 1;
      throw new Error('synthetic_d1_unavailable');
    }
    this.db.prepare(this.sql).run(...(this.values as never[]));
    return { success: true };
  }
}
class FailController {
  triggered = 0;
  private match: RegExp;
  private once: boolean;
  constructor(match: RegExp, once = true) {
    this.match = match;
    this.once = once;
  }
  shouldFail(sql: string): boolean {
    if (!this.match.test(sql)) return false;
    if (this.once && this.triggered > 0) return false;
    return true;
  }
}
class FlakyD1 extends TestD1 {
  readonly controller: FailController;
  constructor(controller: FailController) {
    super();
    this.controller = controller;
  }
  override prepare(query: string): D1PreparedStatement {
    return new FlakyStatement(this.raw, query, this.controller);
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

async function seededDb(): Promise<{ db: TestD1; actor: AdminActor; ownerId: string; customerId: string; propertyId: string }> {
  const db = migratedDb();
  const owner = await enrollOwner(db, {
    email: `integrity-${crypto.randomUUID()}@example.test`,
    name: 'Integrity Owner',
    password: 'SyntheticOwner!2026',
  });
  const actor: AdminActor = {
    id: owner.id,
    email: 'owner-integrity@example.test',
    name: 'Integrity Owner',
    role: 'owner',
    branchId: null,
    csrf: '',
    permissions: [],
    mfaEnabled: false,
  };
  const customerId = `cust_${crypto.randomUUID()}`;
  const propertyId = `prop_${crypto.randomUUID()}`;
  db.raw.prepare("INSERT INTO customers (id, primary_branch_id, first_name, last_name, status) VALUES (?, 'branch_pensacola', 'Synthetic', 'Customer', 'active')").run(customerId);
  db.raw.prepare("INSERT INTO properties (id, customer_id, branch_id, label, line1, city, state, postal_code, latitude, longitude, precision, status) VALUES (?, ?, 'branch_pensacola', 'Home', '100 Synthetic Street', 'Pensacola', 'FL', '32502', 30.4111, -87.2164, 'exact', 'active')").run(propertyId, customerId);
  db.raw.prepare("INSERT OR IGNORE INTO team_members (id, branch_id, display_name, email, status, is_bookable, booking_resource_id, is_solo, is_lead) VALUES ('team_family', 'branch_pensacola', 'Family Cleaner', 'family@example.test', 'active', 1, 'family-cleaner', 0, 1)").run();
  return { db, actor, ownerId: owner.id, customerId, propertyId };
}

async function addPlan(
  db: TestD1,
  actor: AdminActor,
  input: {
    customerId: string;
    propertyId: string;
    startDate: string;
    frequency?: string;
    startTime?: string;
    durationMinutes?: number;
    firstDurationMinutes?: number;
    crewSize?: number;
    branchId?: string;
  },
): Promise<string> {
  const created = await createRecurring(db, actor, {
    customerId: input.customerId,
    propertyId: input.propertyId,
    frequency: input.frequency ?? 'biweekly',
    startDate: input.startDate,
    window: 'morning',
    startTime: input.startTime ?? '08:30',
    durationMinutes: input.durationMinutes ?? 270,
    firstDurationMinutes: input.firstDurationMinutes ?? input.durationMinutes ?? 270,
    crewSize: input.crewSize ?? 1,
    ongoingPrice: 120,
    ...(input.branchId ? { branchId: input.branchId } : {}),
  });
  return created.id;
}

interface MockCalendarOptions {
  startTime?: string;
  timeZone?: string;
  conflictDates?: Set<string>;
  failCreateOnce?: Set<string>;
  failDeleteOnce?: Set<string>;
  resources?: string[];
}

function mockCalendar(options: MockCalendarOptions = {}) {
  const startTime = options.startTime ?? '08:30';
  const events = new Map<string, { id: string; reference: string; start: string; end: string; resourceIds: string[]; status: string }>();
  let sequence = 0;
  let availabilityCalls = 0;
  let createCalls = 0;
  let inspectCalls = 0;
  let findCalls = 0;
  let deleteCalls = 0;
  const deps: Partial<RecurringDependencies> = {
    availability: (async (_env: unknown, input: { date: string; durationMinutes: number; branchId?: string }) => {
      availabilityCalls += 1;
      const timeZone = input.branchId === 'branch_tampa' ? 'America/New_York' : (options.timeZone ?? 'America/Chicago');
      if (options.conflictDates?.has(input.date)) {
        return {
          ok: true, enabled: true, date: input.date, durationMinutes: input.durationMinutes, crewSize: 1,
          timeZone, branchId: input.branchId ?? 'branch_pensacola', origin: { lat: 30, lng: -87 }, destination: { lat: 30, lng: -87 },
          availability: { available: false, enabled: true, reason: 'fully_booked', slots: [] },
        };
      }
      const start = zonedTimeToUtc(input.date, startTime, timeZone);
      const end = new Date(start.getTime() + input.durationMinutes * 60_000);
      return {
        ok: true, enabled: true, date: input.date, durationMinutes: input.durationMinutes, crewSize: 1,
        timeZone, branchId: input.branchId ?? 'branch_pensacola', origin: { lat: 30, lng: -87 }, destination: { lat: 30, lng: -87 },
        availability: {
          available: true, enabled: true,
          slots: [{ start: start.toISOString(), end: end.toISOString(), startLabel: '8:30 AM', endLabel: '1:00 PM', resourceIds: options.resources ?? ['family-cleaner'] }],
        },
      };
    }) as never,
    findEvent: (async (_env: unknown, reference: string) => {
      findCalls += 1;
      for (const event of events.values()) if (event.reference === reference) return event.id;
      return null;
    }) as never,
    inspectEvent: (async (_env: unknown, id: string) => {
      inspectCalls += 1;
      const event = events.get(id);
      return event ? { state: 'found', event } : { state: 'missing' };
    }) as never,
    createEvent: (async (_env: unknown, job: { reference: string; start: string; end: string; resourceIds: string[]; timeZone: string }) => {
      createCalls += 1;
      if (options.failCreateOnce?.has(job.reference)) {
        options.failCreateOnce.delete(job.reference);
        return { ok: false, reason: 'calendar_unavailable' };
      }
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
      deleteCalls += 1;
      const event = events.get(id);
      if (event && options.failDeleteOnce?.has(event.reference)) {
        options.failDeleteOnce.delete(event.reference);
        return { ok: false, reason: 'calendar_unavailable' };
      }
      events.delete(id);
      return { ok: true };
    }) as never,
  };
  return {
    events, deps,
    calls: () => ({ availabilityCalls, createCalls, inspectCalls, findCalls, deleteCalls }),
  };
}

function mockGeocode(result: (() => unknown) | unknown) {
  let calls = 0;
  return {
    calls: () => calls,
    fn: (async () => {
      calls += 1;
      const value = typeof result === 'function' ? (result as () => unknown)() : result;
      if (value instanceof Error) throw value;
      return value;
    }) as never,
  };
}

test('horizon boundary is deferred, exact boundary is eligible, and next run fills only the missing date', async () => {
  const base = await seededDb();
  const start = '2026-12-23';
  const planId = await addPlan(base.db, base.actor, { customerId: base.customerId, propertyId: base.propertyId, startDate: start });
  const calendar = mockCalendar({ startTime: '08:30' });
  const firstNow = new Date('2026-12-19T09:00:06.531Z');
  const first = await syncRecurringPlan({} as never, base.db, base.actor, planId, { deps: calendar.deps, now: firstNow });
  assert.equal(first.ok, true);
  assert.equal(first.status, 'fully_scheduled');
  assert.deepEqual(first.deferred, ['2027-02-17']);
  assert.equal(first.created, 4);
  assert.equal(calendar.calls().availabilityCalls, 4);
  assert.equal(calendar.events.size, 4);
  const dates = (base.db.raw.prepare('SELECT occurrence_date FROM recurring_occurrences WHERE plan_id = ? ORDER BY occurrence_date').all(planId) as Array<{ occurrence_date: string }>).map((row) => row.occurrence_date);
  assert.deepEqual(dates, ['2026-12-23', '2027-01-06', '2027-01-20', '2027-02-03']);

  const repeated = await syncRecurringPlan({} as never, base.db, base.actor, planId, { deps: calendar.deps, now: firstNow });
  assert.equal(repeated.ok, true);
  assert.equal(repeated.created, 0);
  assert.equal(repeated.skipped, 4);
  assert.equal(calendar.calls().availabilityCalls, 4, 'existing confirmed occurrences need no availability call');
  assert.equal(calendar.events.size, 4);

  const nextRun = await syncRecurringPlan({} as never, base.db, base.actor, planId, {
    deps: calendar.deps,
    now: new Date('2026-12-20T09:00:06.531Z'),
  });
  assert.equal(nextRun.ok, true);
  assert.equal(nextRun.status, 'fully_scheduled');
  assert.equal(nextRun.created, 1);
  assert.equal(nextRun.skipped, 4);
  assert.equal(calendar.calls().availabilityCalls, 5);
  assert.equal(calendar.events.size, 5);
  const all = base.db.raw.prepare('SELECT occurrence_date, appointment_id FROM recurring_occurrences WHERE plan_id = ? ORDER BY occurrence_date').all(planId) as Array<{ occurrence_date: string; appointment_id: string }>;
  assert.deepEqual(all.map((row) => row.occurrence_date), ['2026-12-23', '2027-01-06', '2027-01-20', '2027-02-03', '2027-02-17']);
  assert.equal(new Set(all.map((row) => row.appointment_id)).size, 5);
});

test('exact timestamp boundary is eligible while one second beyond is deferred', async () => {
  for (const [nowIso, expectedCreated, expectedDeferred] of [
    ['2026-12-19T14:30:00.000Z', 5, []],
    ['2026-12-19T14:29:59.000Z', 4, ['2027-02-17']],
  ] as const) {
    const base = await seededDb();
    const planId = await addPlan(base.db, base.actor, { customerId: base.customerId, propertyId: base.propertyId, startDate: '2026-12-23' });
    const calendar = mockCalendar({ startTime: '08:30' });
    const result = await syncRecurringPlan({} as never, base.db, base.actor, planId, {
      deps: calendar.deps,
      now: new Date(nowIso),
    });
    assert.equal(result.ok, true);
    assert.equal(result.created, expectedCreated);
    assert.deepEqual(result.deferred, [...expectedDeferred]);
  }
});

test('location resolution reuses stored coordinates, persists a geocode once, and rejects invalid inputs', async () => {
  const base = await seededDb();
  const planWithCoords = await addPlan(base.db, base.actor, { customerId: base.customerId, propertyId: base.propertyId, startDate: '2026-12-23' });
  const calendar = mockCalendar();
  const geocode = mockGeocode({ lat: 30.5, lng: -87.3, precise: true });
  const reused = await syncRecurringPlan({} as never, base.db, base.actor, planWithCoords, {
    deps: { ...calendar.deps, geocode: geocode.fn },
    now: new Date('2026-12-19T09:00:06.531Z'),
  });
  assert.equal(reused.ok, true);
  assert.equal(geocode.calls(), 0);

  const missingBase = await seededDb();
  missingBase.db.raw.prepare('UPDATE properties SET latitude = NULL, longitude = NULL, precision = ? WHERE id = ?').run('zip', missingBase.propertyId);
  const missingPlan = await addPlan(missingBase.db, missingBase.actor, {
    customerId: missingBase.customerId,
    propertyId: missingBase.propertyId,
    startDate: '2026-12-23',
  });
  const geocodeOnce = mockGeocode({ lat: 30.5123, lng: -87.3456, precise: true });
  const missingCalendar = mockCalendar();
  const resolved = await syncRecurringPlan({} as never, missingBase.db, missingBase.actor, missingPlan, {
    deps: { ...missingCalendar.deps, geocode: geocodeOnce.fn },
    now: new Date('2026-12-19T09:00:06.531Z'),
  });
  assert.equal(resolved.ok, true);
  assert.equal(geocodeOnce.calls(), 1);
  const stored = missingBase.db.raw.prepare('SELECT latitude, longitude, precision FROM properties WHERE id = ?').get(missingBase.propertyId) as { latitude: number; longitude: number; precision: string };
  assert.equal(stored.latitude, 30.5123);
  assert.equal(stored.longitude, -87.3456);
  assert.equal(stored.precision, 'exact');
  const second = await syncRecurringPlan({} as never, missingBase.db, missingBase.actor, missingPlan, {
    deps: { ...missingCalendar.deps, geocode: geocodeOnce.fn },
    now: new Date('2026-12-20T09:00:06.531Z'),
  });
  assert.equal(second.ok, true);
  assert.equal(geocodeOnce.calls(), 1, 'persisted coordinates prevent repeated geocoding');

  const invalid = await seededDb();
  invalid.db.raw.prepare('UPDATE properties SET latitude = 30.4, longitude = NULL, precision = ? WHERE id = ?').run('zip', invalid.propertyId);
  const invalidPlan = await addPlan(invalid.db, invalid.actor, { customerId: invalid.customerId, propertyId: invalid.propertyId, startDate: '2026-12-23' });
  const invalidGeocode = mockGeocode(new Error('should not be called'));
  const invalidResult = await syncRecurringPlan({} as never, invalid.db, invalid.actor, invalidPlan, {
    deps: { ...mockCalendar().deps, geocode: invalidGeocode.fn },
    now: new Date('2026-12-19T09:00:06.531Z'),
  });
  assert.equal(invalidResult.ok, false);
  assert.equal(invalidResult.status, 'sync_failed');
  assert.ok(invalidResult.errors.includes('property_coordinates_invalid'));
  assert.equal(invalidGeocode.calls(), 0);
  const invalidStored = invalid.db.raw.prepare('SELECT sync_status, sync_error FROM recurring_plans WHERE id = ?').get(invalidPlan) as { sync_status: string; sync_error: string };
  assert.equal(invalidStored.sync_status, 'sync_failed');
  assert.match(invalidStored.sync_error, /property_coordinates_invalid/);

  const unresolvedBase = await seededDb();
  unresolvedBase.db.raw.prepare('UPDATE properties SET latitude = NULL, longitude = NULL, precision = ? WHERE id = ?').run('zip', unresolvedBase.propertyId);
  const unresolvedPlan = await addPlan(unresolvedBase.db, unresolvedBase.actor, { customerId: unresolvedBase.customerId, propertyId: unresolvedBase.propertyId, startDate: '2026-12-23' });
  const unresolvedGeocode = mockGeocode(null);
  const unresolved = await syncRecurringPlan({} as never, unresolvedBase.db, unresolvedBase.actor, unresolvedPlan, {
    deps: { ...mockCalendar().deps, geocode: unresolvedGeocode.fn },
    now: new Date('2026-12-19T09:00:06.531Z'),
  });
  assert.equal(unresolved.ok, false);
  assert.ok(unresolved.errors.includes('property_location_missing'));
  const unresolvedStored = unresolvedBase.db.raw.prepare('SELECT sync_status, sync_error FROM recurring_plans WHERE id = ?').get(unresolvedPlan) as { sync_status: string; sync_error: string };
  assert.equal(unresolvedStored.sync_status, 'sync_failed');
  assert.match(unresolvedStored.sync_error, /property_location_missing/);

  const providerBase = await seededDb();
  providerBase.db.raw.prepare('UPDATE properties SET latitude = NULL, longitude = NULL, precision = ? WHERE id = ?').run('zip', providerBase.propertyId);
  const providerPlan = await addPlan(providerBase.db, providerBase.actor, { customerId: providerBase.customerId, propertyId: providerBase.propertyId, startDate: '2026-12-23' });
  const providerGeocode = mockGeocode(new Error('provider_timeout'));
  const provider = await syncRecurringPlan({} as never, providerBase.db, providerBase.actor, providerPlan, {
    deps: { ...mockCalendar().deps, geocode: providerGeocode.fn },
    now: new Date('2026-12-19T09:00:06.531Z'),
  });
  assert.equal(provider.ok, false);
  assert.ok(provider.errors.includes('geocoder_unavailable'));
});

test('property normalization never labels missing coordinates as exact', () => {
  const normalized = normalizePropertyInput({
    line1: '100 Synthetic Street', city: 'Pensacola', state: 'FL', postalCode: '32502', precision: 'exact',
  });
  assert.equal(normalized.latitude, null);
  assert.equal(normalized.longitude, null);
  assert.equal(normalized.precision, 'zip');
  assert.throws(
    () => normalizePropertyInput({ line1: '100 Synthetic Street', city: 'Pensacola', state: 'FL', latitude: 30.4 }),
    (error: { code?: string }) => error.code === 'property_coordinates_invalid',
  );
});

test('past anchor date requires owner review, preserves the anchor and never creates future visits silently', async () => {
  const base = await seededDb();
  const planId = await addPlan(base.db, base.actor, { customerId: base.customerId, propertyId: base.propertyId, startDate: '2026-12-18' });
  const calendar = mockCalendar();
  const result = await syncRecurringPlan({} as never, base.db, base.actor, planId, {
    deps: calendar.deps,
    now: new Date('2026-12-19T09:00:06.531Z'),
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 'conflict');
  assert.deepEqual(result.conflicts, [{ date: '2026-12-18', reason: 'past_start_unscheduled' }]);
  assert.equal(result.created, 0);
  assert.equal(calendar.calls().availabilityCalls, 0);
  assert.equal(calendar.events.size, 0);
  assert.equal((base.db.raw.prepare('SELECT COUNT(*) AS n FROM recurring_occurrences WHERE plan_id = ?').get(planId) as { n: number }).n, 0);
  const stored = base.db.raw.prepare('SELECT sync_status, sync_error, next_visit_date, start_date FROM recurring_plans WHERE id = ?').get(planId) as { sync_status: string; sync_error: string; next_visit_date: string | null; start_date: string };
  assert.equal(stored.sync_status, 'conflict');
  assert.match(stored.sync_error, /2026-12-18:past_start_unscheduled/);
  assert.equal(stored.next_visit_date, null);
  assert.equal(stored.start_date, '2026-12-18');
});

test('one invalid plan does not prevent a healthy plan from synchronizing in the daily worker', async () => {
  const base = await seededDb();
  const badPlan = await addPlan(base.db, base.actor, { customerId: base.customerId, propertyId: base.propertyId, startDate: '2026-12-23' });
  base.db.raw.prepare('UPDATE properties SET latitude = 30.4, longitude = NULL, precision = ? WHERE id = ?').run('zip', base.propertyId);
  const healthyCustomer = `cust_${crypto.randomUUID()}`;
  const healthyProperty = `prop_${crypto.randomUUID()}`;
  base.db.raw.prepare("INSERT INTO customers (id, primary_branch_id, first_name, last_name, status) VALUES (?, 'branch_pensacola', 'Healthy', 'Customer', 'active')").run(healthyCustomer);
  base.db.raw.prepare("INSERT INTO properties (id, customer_id, branch_id, label, line1, city, state, postal_code, latitude, longitude, precision, status) VALUES (?, ?, 'branch_pensacola', 'Home', '200 Synthetic Street', 'Pensacola', 'FL', '32502', 30.4111, -87.2164, 'exact', 'active')").run(healthyProperty, healthyCustomer);
  const healthyPlan = await addPlan(base.db, base.actor, { customerId: healthyCustomer, propertyId: healthyProperty, startDate: '2026-12-23' });
  const startFor = (date: string) => zonedTimeToUtc(date, '08:30', 'America/Chicago');
  for (const date of ['2026-12-23', '2027-01-06', '2027-01-20', '2027-02-03']) {
    const start = startFor(date);
    const end = new Date(start.getTime() + 270 * 60_000);
    const apptId = `appt_${crypto.randomUUID()}`;
    base.db.raw.prepare(
      `INSERT INTO appointments (id, branch_id, customer_id, property_id, recurring_plan_id, status, start_at, end_at, timezone, duration_minutes, crew_size, staffing_pending, source, reference)
       VALUES (?, 'branch_pensacola', ?, ?, ?, 'confirmed', ?, ?, 'America/Chicago', 270, 1, 0, 'recurring', ?)`,
    ).run(apptId, healthyCustomer, healthyProperty, healthyPlan, start.toISOString(), end.toISOString(), `RECURRING-${healthyPlan}-${date}`);
    base.db.raw.prepare(
      `INSERT INTO recurring_occurrences (id, plan_id, occurrence_date, appointment_id, calendar_event_id, status, resource_ids)
       VALUES (?, ?, ?, ?, ?, 'scheduled', '[]')`,
    ).run(`occ_${healthyPlan}_${date}`, healthyPlan, date, apptId, `evt_${date}`);
  }
  const summary = await runRecurringReplenishment({} as never, base.db, '2026-12-19', new Date('2026-12-19T09:00:06.531Z'));
  assert.equal(summary.scanned, 2);
  assert.equal(summary.synced, 1);
  assert.equal(summary.errors, 1);
  assert.equal(summary.detail.some((item) => item.planId === badPlan && item.status === 'sync_failed'), true);
  assert.equal(summary.detail.some((item) => item.planId === healthyPlan && item.status === 'fully_scheduled'), true);
  const healthyStored = base.db.raw.prepare('SELECT sync_status, sync_error FROM recurring_plans WHERE id = ?').get(healthyPlan) as { sync_status: string; sync_error: string };
  assert.equal(healthyStored.sync_status, 'fully_scheduled');
  assert.equal(healthyStored.sync_error, '');
  const badStored = base.db.raw.prepare('SELECT sync_status, sync_error FROM recurring_plans WHERE id = ?').get(badPlan) as { sync_status: string; sync_error: string };
  assert.equal(badStored.sync_status, 'sync_failed');
  assert.match(badStored.sync_error, /property_coordinates_invalid/);
});

test('interrupted DB occurrence write preserves one appointment and recovers without duplicate calendar events', async () => {
  const controller = new FailController(/INSERT OR REPLACE INTO recurring_occurrences/);
  const flakyDb = new FlakyD1(controller);
  flakyDb.raw.exec('PRAGMA foreign_keys = ON');
  for (const file of fs.readdirSync('migrations').filter((name) => name.endsWith('.sql')).sort()) {
    flakyDb.raw.exec(fs.readFileSync(path.join('migrations', file), 'utf8'));
  }
  const owner = await enrollOwner(flakyDb, { email: `flaky-${crypto.randomUUID()}@example.test`, name: 'Flaky Owner', password: 'SyntheticOwner!2026' });
  const actor: AdminActor = { id: owner.id, email: 'flaky@example.test', name: 'Flaky Owner', role: 'owner', branchId: null, csrf: '', permissions: [], mfaEnabled: false };
  const customerId = `cust_${crypto.randomUUID()}`;
  const propertyId = `prop_${crypto.randomUUID()}`;
  flakyDb.raw.prepare("INSERT INTO customers (id, primary_branch_id, first_name, last_name, status) VALUES (?, 'branch_pensacola', 'Flaky', 'Customer', 'active')").run(customerId);
  flakyDb.raw.prepare("INSERT INTO properties (id, customer_id, branch_id, label, line1, city, state, postal_code, latitude, longitude, precision, status) VALUES (?, ?, 'branch_pensacola', 'Home', '300 Synthetic Street', 'Pensacola', 'FL', '32502', 30.4111, -87.2164, 'exact', 'active')").run(propertyId, customerId);
  const flakyPlan = await addPlan(flakyDb, actor, { customerId, propertyId, startDate: '2027-02-01', frequency: 'monthly' });
  const calendar = mockCalendar({
    failDeleteOnce: new Set([`RECURRING-${flakyPlan}-2027-02-01`]),
  });
  const first = await syncRecurringPlan({} as never, flakyDb, actor, flakyPlan, {
    deps: { ...calendar.deps },
    now: new Date('2026-12-19T09:00:06.531Z'),
  });
  assert.equal(first.ok, false);
  assert.ok(first.errors.some((error) => error.includes('d1_write_failed')));
  assert.equal(calendar.events.size, 1, 'calendar event was created before the failed DB write');
  const retry = await syncRecurringPlan({} as never, flakyDb, actor, flakyPlan, {
    deps: { ...calendar.deps },
    now: new Date('2026-12-19T09:00:06.531Z'),
  });
  assert.equal(retry.ok, true);
  assert.equal(calendar.events.size, 1, 'retry reused the existing calendar event');
  assert.equal((flakyDb.raw.prepare('SELECT COUNT(*) AS n FROM appointments WHERE recurring_plan_id = ?').get(flakyPlan) as { n: number }).n, 1);
  assert.equal((flakyDb.raw.prepare('SELECT COUNT(*) AS n FROM recurring_occurrences WHERE plan_id = ?').get(flakyPlan) as { n: number }).n, 1);
  assert.equal(controller.triggered, 1);
});

test('worker run claim prevents overlapping duplicate execution for the same date', async () => {
  const base = await seededDb();
  const planId = await addPlan(base.db, base.actor, {
    customerId: base.customerId,
    propertyId: base.propertyId,
    startDate: '2027-08-01',
  });
  const first = await runRecurringReplenishment({} as never, base.db, '2026-12-19', new Date('2026-12-19T09:00:06.531Z'));
  assert.equal(first.ok, true);
  assert.equal(first.scanned, 1);
  const stored = base.db.raw.prepare('SELECT sync_status, sync_error FROM recurring_plans WHERE id = ?').get(planId) as { sync_status: string; sync_error: string };
  assert.equal(stored.sync_status, 'deferred');
  assert.equal(stored.sync_error, '');
  const second = await runRecurringReplenishment({} as never, base.db, '2026-12-19', new Date('2026-12-19T09:00:06.531Z'));
  assert.equal(second.skippedReason, 'already_completed');
  assert.equal(second.scanned, 0);
});

test('occurrence sequences preserve weekly, biweekly, monthly and DST-local timing', () => {
  assert.deepEqual(
    ['2027-03-01', '2027-03-08', '2027-03-15'].map((date) => zonedTimeToUtc(date, '08:30', 'America/Chicago').toISOString()),
    ['2027-03-01T14:30:00.000Z', '2027-03-08T14:30:00.000Z', '2027-03-15T13:30:00.000Z'],
  );
  assert.equal(occurrenceDate('2027-01-31', 'monthly', 1), '2027-02-28');
  assert.equal(occurrenceDate('2027-01-31', 'monthly', 2), '2027-03-31');
  const schedule = { startDate: '2027-01-06', frequency: 'biweekly', startTime: '08:30' };
  const window = recurringOccurrenceWindow(schedule, 'America/Chicago', new Date('2027-01-01T12:00:00Z'));
  assert.ok(window.eligibleDates.includes('2027-01-06'));
  assert.ok(window.eligibleDates.every((date) => date >= '2027-01-01'));
});

test('overview keeps unresolved recurring plans actionable, ignores deferred dates, and preserves acknowledgment/new-failure history', async () => {
  const base = await seededDb();
  const planId = await addPlan(base.db, base.actor, {
    customerId: base.customerId,
    propertyId: base.propertyId,
    startDate: '2026-12-23',
  });
  const setPlan = (status: string, error: string, updatedAt: string) => {
    base.db.raw.prepare('UPDATE recurring_plans SET sync_status = ?, sync_error = ?, updated_at = ? WHERE id = ?')
      .run(status, error, updatedAt, planId);
  };
  const session = await createOpsSession(base.db, base.ownerId, new Request('https://example.test/api/admin/overview'));
  const getOverview = async () => {
    const response = await overviewGet({
      request: new Request('https://example.test/api/admin/overview', {
        headers: { Cookie: `ss_ops=${session.token}` },
      }),
      env: { DB: base.db },
    } as never);
    assert.equal(response.status, 200);
    return (await response.json()) as {
      counts: Record<string, number>;
      alerts: Array<Record<string, unknown>>;
      alertHistory: Array<Record<string, unknown>>;
    };
  };

  setPlan('deferred', '', '2026-12-19T09:00:00.000Z');
  let data = await getOverview();
  assert.equal(data.counts.failedWorkerRuns, 0, 'a deferred date is not an incident');
  assert.equal(data.alerts.some((alert) => alert.key === 'recurring.worker_failures'), false);

  setPlan('sync_failed', '2026-12-18:past_start_unscheduled', '2026-12-19T09:00:00.000Z');
  data = await getOverview();
  let alert = data.alerts.find((item) => item.key === 'recurring.worker_failures');
  assert.ok(alert);
  assert.equal(data.counts.failedWorkerRuns, 1);
  assert.match(String(alert.rootCause), /past intended start date|owner must review/i);

  const ackResponse = await overviewPost({
    request: new Request('https://example.test/api/admin/overview', {
      method: 'POST',
      headers: {
        Cookie: `ss_ops=${session.token}`,
        'X-CSRF-Token': session.csrf,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        action: 'acknowledge',
        alertKey: 'recurring.worker_failures',
        title: 'Recurring plans needing synchronization',
        kind: 'recurring_worker',
      }),
    }),
    env: { DB: base.db },
  } as never);
  assert.equal(ackResponse.status, 200);
  data = await getOverview();
  alert = data.alerts.find((item) => item.key === 'recurring.worker_failures');
  assert.ok(alert, 'acknowledging does not resolve the underlying incident');
  assert.equal(alert.status, 'acknowledged');

  setPlan('conflict', '2027-02-17:fully_booked', new Date(Date.now() + 60_000).toISOString());
  data = await getOverview();
  alert = data.alerts.find((item) => item.key === 'recurring.worker_failures');
  assert.ok(alert);
  assert.equal(alert.status, 'new', 'a material new failure reopens after acknowledgment');
  assert.match(String(alert.rootCause), /capacity|qualified crew/i);

  base.db.raw.prepare(
    `INSERT INTO recurring_worker_runs (id, run_key, status, started_at, finished_at, plans_scanned, plans_synced, errors, detail_json)
     VALUES (?, '2026-12-19', 'failed', '2026-12-19T09:00:06.531Z', '2026-12-19T09:00:15.550Z', 1, 0, 1, '[]')`,
  ).run(`run_${crypto.randomUUID()}`);
  setPlan('fully_scheduled', '', new Date(Date.now() + 120_000).toISOString());
  data = await getOverview();
  assert.equal(data.alerts.some((item) => item.key === 'recurring.worker_failures'), false);
  assert.equal(data.counts.failedWorkerRuns, 0);
  assert.ok(data.counts.failedWorkerRunsHistory >= 1, 'historical failed runs remain inspectable');
});

test('calendar provider failure is persisted on the plan and a later retry completes without duplicates', async () => {
  const base = await seededDb();
  const planId = await addPlan(base.db, base.actor, {
    customerId: base.customerId,
    propertyId: base.propertyId,
    startDate: '2027-02-01',
    frequency: 'monthly',
  });
  const reference = `RECURRING-${planId}-2027-02-01`;
  const calendar = mockCalendar({ failCreateOnce: new Set([reference]) });
  const now = new Date('2026-12-19T09:00:06.531Z');
  const first = await syncRecurringPlan({} as never, base.db, base.actor, planId, {
    deps: calendar.deps,
    now,
  });
  assert.equal(first.ok, false);
  assert.equal(first.status, 'sync_failed');
  assert.ok(first.errors.some((error) => error.includes('calendar_write_failed')));
  const stored = base.db.raw.prepare('SELECT sync_status, sync_error FROM recurring_plans WHERE id = ?').get(planId) as { sync_status: string; sync_error: string };
  assert.equal(stored.sync_status, 'sync_failed');
  assert.match(stored.sync_error, /calendar_write_failed/);
  assert.equal((base.db.raw.prepare('SELECT COUNT(*) AS n FROM appointments WHERE recurring_plan_id = ?').get(planId) as { n: number }).n, 0);
  const retry = await syncRecurringPlan({} as never, base.db, base.actor, planId, {
    deps: calendar.deps,
    now,
  });
  assert.equal(retry.ok, true);
  assert.equal(retry.created, 1);
  assert.equal(calendar.events.size, 1);
  assert.equal((base.db.raw.prepare('SELECT COUNT(*) AS n FROM appointments WHERE recurring_plan_id = ?').get(planId) as { n: number }).n, 1);
  assert.equal((base.db.raw.prepare('SELECT COUNT(*) AS n FROM recurring_occurrences WHERE plan_id = ?').get(planId) as { n: number }).n, 1);
});

test('overlapping sync attempts do not duplicate appointments, occurrences or calendar events', async () => {
  const base = await seededDb();
  const planId = await addPlan(base.db, base.actor, {
    customerId: base.customerId,
    propertyId: base.propertyId,
    startDate: '2027-02-01',
    frequency: 'monthly',
  });
  const calendar = mockCalendar();
  const input = {
    deps: calendar.deps,
    now: new Date('2026-12-19T09:00:06.531Z'),
  };
  const [first, second] = await Promise.all([
    syncRecurringPlan({} as never, base.db, base.actor, planId, input),
    syncRecurringPlan({} as never, base.db, base.actor, planId, input),
  ]);
  assert.ok(first.ok || second.ok);
  assert.equal((base.db.raw.prepare('SELECT COUNT(*) AS n FROM appointments WHERE recurring_plan_id = ?').get(planId) as { n: number }).n, 1);
  assert.equal((base.db.raw.prepare('SELECT COUNT(*) AS n FROM recurring_occurrences WHERE plan_id = ?').get(planId) as { n: number }).n, 1);
  assert.equal(calendar.events.size, 1);
  const stored = base.db.raw.prepare('SELECT sync_status FROM recurring_plans WHERE id = ?').get(planId) as { sync_status: string };
  assert.equal(stored.sync_status, 'fully_scheduled');
});

test('R03/R06/R07 - failed geocoding is bounded across daily runs and recovery never changes price, frequency or billing', async () => {
  const base = await seededDb();
  base.db.raw
    .prepare(
      `UPDATE properties
       SET latitude = NULL, longitude = NULL, precision = 'zip',
           geocode_attempts = 0, geocode_last_attempt_at = NULL,
           geocode_next_attempt_at = NULL, geocode_last_error = ''
       WHERE id = ?`,
    )
    .run(base.propertyId);
  const planId = await addPlan(base.db, base.actor, {
    customerId: base.customerId,
    propertyId: base.propertyId,
    startDate: '2027-02-01',
    frequency: 'biweekly',
  });
  base.db.raw
    .prepare('UPDATE recurring_plans SET ongoing_price_cents = 20000, base_ongoing_price_cents = 20000 WHERE id = ?')
    .run(planId);
  const geocode = mockGeocode(new Error('provider_timeout'));
  const calendar = mockCalendar();
  const firstNow = new Date('2026-12-19T09:00:00.000Z');
  const first = await syncRecurringPlan({} as never, base.db, base.actor, planId, {
    deps: { ...calendar.deps, geocode: geocode.fn },
    now: firstNow,
  });
  assert.equal(first.ok, false);
  assert.ok(first.errors.includes('geocoder_unavailable'));
  assert.equal(geocode.calls(), 1);
  const afterFirst = base.db.raw
    .prepare('SELECT geocode_attempts, geocode_last_attempt_at, geocode_next_attempt_at, geocode_last_error, latitude, longitude FROM properties WHERE id = ?')
    .get(base.propertyId) as {
    geocode_attempts: number;
    geocode_last_attempt_at: string;
    geocode_next_attempt_at: string;
    geocode_last_error: string;
    latitude: number | null;
    longitude: number | null;
  };
  assert.equal(Number(afterFirst.geocode_attempts), 1);
  assert.match(afterFirst.geocode_last_error, /geocoder_unavailable/);
  assert.equal(afterFirst.latitude, null);
  assert.equal(afterFirst.longitude, null);
  assert.equal(
    Date.parse(afterFirst.geocode_next_attempt_at) - firstNow.getTime(),
    geocodeRetryDelayMs(1),
  );

  const withinBackoff = await syncRecurringPlan({} as never, base.db, base.actor, planId, {
    deps: { ...calendar.deps, geocode: geocode.fn },
    now: new Date(firstNow.getTime() + 60 * 60_000),
  });
  assert.equal(withinBackoff.ok, false);
  assert.ok(withinBackoff.errors.includes('geocoder_backoff'));
  assert.equal(geocode.calls(), 1, 'a run inside the retry window consumes no geocoding request');
  assert.equal(calendar.calls().availabilityCalls, 0);
  assert.equal(calendar.events.size, 0);

  const secondAttemptAt = new Date(Date.parse(afterFirst.geocode_next_attempt_at) + 60_000);
  const second = await syncRecurringPlan({} as never, base.db, base.actor, planId, {
    deps: { ...calendar.deps, geocode: geocode.fn },
    now: secondAttemptAt,
  });
  assert.equal(second.ok, false);
  assert.ok(second.errors.includes('geocoder_unavailable'));
  assert.equal(geocode.calls(), 2);
  const afterSecond = base.db.raw
    .prepare('SELECT geocode_attempts, geocode_next_attempt_at FROM properties WHERE id = ?')
    .get(base.propertyId) as { geocode_attempts: number; geocode_next_attempt_at: string };
  assert.equal(Number(afterSecond.geocode_attempts), 2);
  assert.equal(
    Date.parse(afterSecond.geocode_next_attempt_at) - secondAttemptAt.getTime(),
    geocodeRetryDelayMs(2),
  );
  assert.deepEqual(
    [1, 2, 3, 4].map((attempt) => geocodeRetryDelayMs(attempt)),
    [6 * 60 * 60_000, 24 * 60 * 60_000, 72 * 60 * 60_000, 7 * 24 * 60 * 60_000],
    'retry intervals are bounded and capped at one week',
  );

  const recoveredGeocode = mockGeocode({ lat: 30.5123, lng: -87.3456, precise: true });
  const recoveryAt = new Date(Date.parse(afterSecond.geocode_next_attempt_at) + 60_000);
  const recovered = await syncRecurringPlan({} as never, base.db, base.actor, planId, {
    deps: { ...calendar.deps, geocode: recoveredGeocode.fn },
    now: recoveryAt,
  });
  assert.equal(recovered.ok, true);
  assert.equal(recovered.created, 2);
  assert.equal(recoveredGeocode.calls(), 1);
  const storedProperty = base.db.raw
    .prepare('SELECT latitude, longitude, precision, geocode_attempts, geocode_next_attempt_at, geocode_last_error FROM properties WHERE id = ?')
    .get(base.propertyId) as {
    latitude: number;
    longitude: number;
    precision: string;
    geocode_attempts: number;
    geocode_next_attempt_at: string | null;
    geocode_last_error: string;
  };
  assert.equal(Number(storedProperty.latitude), 30.5123);
  assert.equal(Number(storedProperty.longitude), -87.3456);
  assert.equal(storedProperty.precision, 'exact');
  assert.equal(Number(storedProperty.geocode_attempts), 0);
  assert.equal(storedProperty.geocode_next_attempt_at, null);
  assert.equal(storedProperty.geocode_last_error, '');

  const planAfter = base.db.raw
    .prepare('SELECT frequency, ongoing_price_cents, base_ongoing_price_cents, status FROM recurring_plans WHERE id = ?')
    .get(planId) as { frequency: string; ongoing_price_cents: number; base_ongoing_price_cents: number; status: string };
  assert.equal(planAfter.frequency, 'biweekly', 'location recovery never changes the recorded frequency');
  assert.equal(Number(planAfter.ongoing_price_cents), 20000, 'location recovery never recalculates the price');
  assert.equal(Number(planAfter.base_ongoing_price_cents), 20000);
  assert.equal(planAfter.status, 'active');
  assert.equal((base.db.raw.prepare('SELECT COUNT(*) AS n FROM invoices').get() as { n: number }).n, 0);
  assert.equal((base.db.raw.prepare('SELECT COUNT(*) AS n FROM payments').get() as { n: number }).n, 0);
  assert.equal((base.db.raw.prepare('SELECT COUNT(*) AS n FROM customer_payment_preferences').get() as { n: number }).n, 0);

  const nextDay = await syncRecurringPlan({} as never, base.db, base.actor, planId, {
    deps: { ...calendar.deps, geocode: recoveredGeocode.fn },
    now: new Date('2026-12-20T09:00:00.000Z'),
  });
  assert.equal(nextDay.ok, true);
  assert.equal(recoveredGeocode.calls(), 1, 'persisted coordinates prevent any further provider call');
  assert.equal((base.db.raw.prepare('SELECT COUNT(*) AS n FROM recurring_occurrences WHERE plan_id = ?').get(planId) as { n: number }).n, 2);
});

test('R04/R07 - a past unresolved anchor with missing coordinates stays owner-review blocked and never geocodes or bills', async () => {
  const base = await seededDb();
  base.db.raw
    .prepare("UPDATE properties SET latitude = NULL, longitude = NULL, precision = 'exact' WHERE id = ?")
    .run(base.propertyId);
  const planId = await addPlan(base.db, base.actor, {
    customerId: base.customerId,
    propertyId: base.propertyId,
    startDate: '2026-12-18',
    frequency: 'biweekly',
  });
  base.db.raw
    .prepare('UPDATE recurring_plans SET ongoing_price_cents = 20000, base_ongoing_price_cents = 20000 WHERE id = ?')
    .run(planId);
  const geocode = mockGeocode(new Error('should_not_be_called'));
  const calendar = mockCalendar();
  const result = await syncRecurringPlan({} as never, base.db, base.actor, planId, {
    deps: { ...calendar.deps, geocode: geocode.fn },
    now: new Date('2026-12-19T09:00:06.531Z'),
  });
  assert.equal(result.ok, false);
  assert.ok(result.conflicts.some((conflict) => conflict.date === '2026-12-18' && conflict.reason === 'past_start_unscheduled'));
  assert.equal(result.errors.some((error) => error.startsWith('property_coordinates')), false, 'the missed anchor is the only issue reported; location validation runs only when dates are eligible');
  assert.equal(geocode.calls(), 0, 'owner review is required before location lookup or scheduling');
  assert.equal(calendar.calls().availabilityCalls, 0);
  assert.equal(calendar.events.size, 0);
  assert.equal((base.db.raw.prepare('SELECT COUNT(*) AS n FROM recurring_occurrences WHERE plan_id = ?').get(planId) as { n: number }).n, 0);
  const stored = base.db.raw
    .prepare('SELECT start_date, frequency, ongoing_price_cents, sync_status, sync_error, next_visit_date FROM recurring_plans WHERE id = ?')
    .get(planId) as {
    start_date: string;
    frequency: string;
    ongoing_price_cents: number;
    sync_status: string;
    sync_error: string;
    next_visit_date: string | null;
  };
  assert.equal(stored.start_date, '2026-12-18', 'the anchor is preserved for owner review');
  assert.equal(stored.frequency, 'biweekly');
  assert.equal(Number(stored.ongoing_price_cents), 20000);
  assert.equal(stored.sync_status, 'conflict');
  assert.match(stored.sync_error, /2026-12-18:past_start_unscheduled/);
  assert.equal(stored.sync_error.includes('property_coordinates_missing'), false);
  assert.equal(stored.next_visit_date, null);
  assert.equal((base.db.raw.prepare('SELECT COUNT(*) AS n FROM invoices').get() as { n: number }).n, 0);
  assert.equal((base.db.raw.prepare('SELECT COUNT(*) AS n FROM payments').get() as { n: number }).n, 0);
});
