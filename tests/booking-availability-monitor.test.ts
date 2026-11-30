import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import type { D1Database, D1PreparedStatement, D1Result } from '../src/lib/admin/d1.ts';
import {
  classifyAvailabilityProbe,
  readAvailabilityAlerts,
  recordAvailabilityFailure,
  recordAvailabilityProbe,
  recordAvailabilitySuccess,
} from '../src/lib/booking/availability-monitor.ts';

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
  for (const file of fs.readdirSync('migrations').filter((name) => name.endsWith('.sql')).sort()) {
    db.raw.exec(fs.readFileSync(path.join('migrations', file), 'utf8'));
  }
  return db;
}

function notifications() {
  const calls: Array<Record<string, unknown>> = [];
  return {
    calls,
    notify: async (_db: unknown, _env: unknown, input: Record<string, unknown>) => {
      calls.push(input);
      return { recipients: ['owner@example.test'], sent: 1, failed: 0, suppressed: 0 };
    },
  };
}

test('sustained availability failures alert once, deduplicate and recover', async () => {
  const db = migratedDb();
  const fake = notifications();
  const start = new Date('2026-11-29T12:00:00.000Z');
  const first = await recordAvailabilityFailure(db, {}, {
    branchId: 'branch_pensacola',
    category: 'calendar_unavailable',
    now: start,
    notify: fake.notify,
  });
  assert.equal(first.count, 1);
  assert.equal(first.alerted, false);
  const second = await recordAvailabilityFailure(db, {}, {
    branchId: 'branch_pensacola',
    category: 'calendar_unavailable',
    now: new Date(start.getTime() + 60_000),
    notify: fake.notify,
  });
  assert.equal(second.count, 2);
  assert.equal(second.alerted, false);
  const third = await recordAvailabilityFailure(db, {}, {
    branchId: 'branch_pensacola',
    category: 'calendar_unavailable',
    now: new Date(start.getTime() + 120_000),
    notify: fake.notify,
  });
  assert.equal(third.count, 3);
  assert.equal(third.alerted, true);
  assert.equal(fake.calls.length, 1);
  const alertText = String(fake.calls[0]?.text ?? '');
  assert.match(alertText, /Workflow: residential_booking/);
  assert.match(alertText, /Branch: Pensacola/);
  assert.match(alertText, /Failure category: calendar_unavailable/);
  assert.match(alertText, /Status: ACTIVE/);
  assert.doesNotMatch(alertText, /@example\.test/);

  const fourth = await recordAvailabilityFailure(db, {}, {
    branchId: 'branch_pensacola',
    category: 'calendar_unavailable',
    now: new Date(start.getTime() + 180_000),
    notify: fake.notify,
  });
  assert.equal(fourth.count, 4);
  assert.equal(fourth.alerted, false);
  assert.equal(fake.calls.length, 1);

  const recovered = await recordAvailabilitySuccess(db, {}, {
    branchId: 'branch_pensacola',
    now: new Date(start.getTime() + 240_000),
    notify: fake.notify,
  });
  assert.equal(recovered, true);
  assert.equal(fake.calls.length, 2);
  assert.match(String(fake.calls[1]?.subject ?? ''), /RECOVERED/);
  const alerts = await readAvailabilityAlerts(db, 'branch_pensacola');
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0]?.status, 'resolved');
  assert.equal(alerts[0]?.detail.active, false);
  assert.equal(alerts[0]?.detail.count, 4);
});

test('isolated failures reset the window and do not alert', async () => {
  const db = migratedDb();
  const fake = notifications();
  const start = new Date('2026-11-29T13:00:00.000Z');
  for (let index = 0; index < 2; index += 1) {
    await recordAvailabilityFailure(db, {}, {
      branchId: 'branch_pensacola',
      category: 'calendar_unavailable',
      now: new Date(start.getTime() + index * 60_000),
      notify: fake.notify,
    });
  }
  const isolated = await recordAvailabilityFailure(db, {}, {
    branchId: 'branch_pensacola',
    category: 'calendar_unavailable',
    now: new Date(start.getTime() + 30 * 60_000),
    notify: fake.notify,
  });
  assert.equal(isolated.count, 1);
  assert.equal(isolated.alerted, false);
  assert.equal(fake.calls.length, 0);
});

test('a new failure after recovery reopens the alert', async () => {
  const db = migratedDb();
  const fake = notifications();
  const start = new Date('2026-11-29T14:00:00.000Z');
  for (let index = 0; index < 3; index += 1) {
    await recordAvailabilityFailure(db, {}, {
      branchId: 'branch_pensacola',
      category: 'auth_failed',
      now: new Date(start.getTime() + index * 60_000),
      notify: fake.notify,
    });
  }
  await recordAvailabilitySuccess(db, {}, {
    branchId: 'branch_pensacola',
    now: new Date(start.getTime() + 4 * 60_000),
    notify: fake.notify,
  });
  const reopened = await recordAvailabilityFailure(db, {}, {
    branchId: 'branch_pensacola',
    category: 'auth_failed',
    now: new Date(start.getTime() + 5 * 60_000),
    notify: fake.notify,
  });
  assert.equal(reopened.count, 1);
  const alerts = await readAvailabilityAlerts(db, 'branch_pensacola');
  assert.equal(alerts[0]?.status, 'new');
  assert.equal(alerts[0]?.detail.active, true);
});

test('scheduled probe classification separates healthy, full and degraded service', () => {
  assert.equal(classifyAvailabilityProbe({ ok: true, slotCount: 4, publicSlotCount: 2 }).outcome, 'healthy');
  assert.equal(
    classifyAvailabilityProbe({ ok: true, reason: 'fully_booked', slotCount: 0, publicSlotCount: 0 }).outcome,
    'capacity_full',
  );
  assert.equal(
    classifyAvailabilityProbe({ ok: true, reason: 'day_closed', slotCount: 0, publicSlotCount: 0 }).outcome,
    'capacity_full',
  );
  assert.deepEqual(
    classifyAvailabilityProbe({ ok: false, reason: 'calendar_unavailable', slotCount: 0, publicSlotCount: 0 }),
    { outcome: 'degraded', category: 'calendar_unavailable', reason: 'calendar_unavailable' },
  );
  assert.equal(
    classifyAvailabilityProbe({ ok: true, reason: 'travel_unavailable', slotCount: 0, publicSlotCount: 0 }).outcome,
    'degraded',
  );
});

test('a failed scheduled probe alerts immediately and a successful probe recovers', async () => {
  const db = migratedDb();
  const fake = notifications();
  const start = new Date('2026-11-30T12:00:00.000Z');
  const failed = await recordAvailabilityProbe(db, {}, {
    branchId: 'branch_pensacola',
    probe: { ok: false, reason: 'availability_unavailable', slotCount: 0, publicSlotCount: 0 },
    now: start,
    notify: fake.notify,
  });
  assert.equal(failed.outcome, 'degraded');
  assert.equal(failed.alerted, true);
  assert.equal(fake.calls.length, 1);
  assert.match(String(fake.calls[0]?.text ?? ''), /Workflow: scheduled_availability_probe/);
  assert.match(String(fake.calls[0]?.text ?? ''), /Failure category: availability_unavailable/);
  assert.doesNotMatch(String(fake.calls[0]?.text ?? ''), /@example\.test/);

  const full = await recordAvailabilityProbe(db, {}, {
    branchId: 'branch_pensacola',
    probe: { ok: true, reason: 'fully_booked', slotCount: 0, publicSlotCount: 0 },
    now: new Date(start.getTime() + 60_000),
    notify: fake.notify,
  });
  assert.equal(full.outcome, 'capacity_full');
  assert.equal(full.recovered, true);
  assert.equal(fake.calls.length, 2);
  assert.match(String(fake.calls[1]?.subject ?? ''), /RECOVERED/);
  const alerts = await readAvailabilityAlerts(db, 'branch_pensacola');
  assert.equal(alerts[0]?.status, 'resolved');
  assert.equal(alerts[0]?.detail.active, false);
});

test('a healthy scheduled probe does not notify when no incident exists', async () => {
  const db = migratedDb();
  const fake = notifications();
  const result = await recordAvailabilityProbe(db, {}, {
    branchId: 'branch_pensacola',
    probe: { ok: true, slotCount: 3, publicSlotCount: 1 },
    now: new Date('2026-11-30T13:00:00.000Z'),
    notify: fake.notify,
  });
  assert.equal(result.outcome, 'healthy');
  assert.equal(result.recovered, false);
  assert.equal(fake.calls.length, 0);
  assert.equal((await readAvailabilityAlerts(db, 'branch_pensacola')).length, 0);
});