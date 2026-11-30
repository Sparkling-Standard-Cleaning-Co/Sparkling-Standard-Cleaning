import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import type { D1Database, D1PreparedStatement, D1Result } from '../src/lib/admin/d1.ts';
import { onRequestPost } from '../functions/api/internal/booking-health.ts';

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

function request(body: unknown, token = 'test-token'): Request {
  return new Request('https://example.test/api/internal/booking-health', {
    method: 'POST',
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
}

test('booking health endpoint rejects missing or wrong bearer tokens', async () => {
  const db = migratedDb();
  const env = { DB: db, OPS_ALERT_TOKEN: 'test-token' } as never;
  const missing = await onRequestPost({ request: request({ action: 'probe', runKey: 'test-run-auth' }, ''), env });
  assert.equal(missing.status, 401);
  const wrong = await onRequestPost({ request: request({ action: 'probe', runKey: 'test-run-auth' }, 'wrong'), env });
  assert.equal(wrong.status, 401);
  const unconfigured = await onRequestPost({
    request: request({ action: 'probe', runKey: 'test-run-auth' }),
    env: { DB: db } as never,
  });
  assert.equal(unconfigured.status, 503);
});

test('booking health probe records the existing alert and is idempotent per run key', async () => {
  const db = migratedDb();
  const env = { DB: db, OPS_ALERT_TOKEN: 'test-token' } as never;
  const first = await onRequestPost({
    request: request({ action: 'probe', runKey: 'test-run-probe-1' }),
    env,
  });
  assert.equal(first.status, 200);
  const body = (await first.json()) as {
    ok: boolean;
    probe: { outcome: string };
    monthProbe: { outcome: string };
    combined: { outcome: string; category: string | null; alerted: boolean };
  };
  assert.equal(body.ok, true);
  assert.equal(body.probe.outcome, 'degraded');
  assert.equal(body.monthProbe.outcome, 'degraded');
  assert.equal(body.combined.outcome, 'degraded');
  assert.equal(body.combined.category, 'calendar_not_configured');
  const alert = db.raw.prepare(
    "SELECT status, detail_json FROM operational_alerts WHERE alert_key = 'booking.availability.branch_pensacola'",
  ).get() as { status: string; detail_json: string };
  assert.ok(alert);
  assert.equal(alert.status, 'new');
  assert.match(alert.detail_json, /"workflow":"scheduled_availability_probe"/);
  assert.doesNotMatch(alert.detail_json, /@|\d+ Main St|customer/i);

  const duplicate = await onRequestPost({
    request: request({ action: 'probe', runKey: 'test-run-probe-1' }),
    env,
  });
  assert.equal(duplicate.status, 200);
  const duplicateBody = (await duplicate.json()) as { ok: boolean; skipped: string };
  assert.equal(duplicateBody.ok, true);
  assert.equal(duplicateBody.skipped, 'duplicate_or_rate_limited');
});

test('monitor_failure records an endpoint-level incident without customer data', async () => {
  const db = migratedDb();
  const env = { DB: db, OPS_ALERT_TOKEN: 'test-token' } as never;
  const response = await onRequestPost({
    request: request({ action: 'monitor_failure', runKey: 'test-run-monitor-failure-1' }),
    env,
  });
  assert.equal(response.status, 200);
  const body = (await response.json()) as {
    ok: boolean;
    recorded: { category: string; alerted: boolean };
  };
  assert.equal(body.ok, true);
  assert.equal(body.recorded.category, 'monitor_endpoint_failure');
  const alert = db.raw.prepare(
    "SELECT root_cause, detail_json FROM operational_alerts WHERE alert_key = 'booking.availability.branch_pensacola'",
  ).get() as { root_cause: string; detail_json: string };
  assert.equal(alert.root_cause, 'monitor_endpoint_failure');
  assert.match(alert.detail_json, /"workflow":"scheduled_availability_probe"/);
  assert.doesNotMatch(alert.detail_json, /@|\d+ Main St|customer/i);
});
test('controlled alert test reports provider configuration honestly', async () => {
  const db = migratedDb();
  const env = { DB: db, OPS_ALERT_TOKEN: 'test-token' } as never;
  const response = await onRequestPost({
    request: request({ action: 'test_notification', runKey: 'test-run-notification-1' }),
    env,
  });
  assert.equal(response.status, 503);
  const body = (await response.json()) as {
    ok: boolean;
    notification: { sent: number; failed: number; suppressed: number };
    note: string;
  };
  assert.equal(body.ok, false);
  assert.equal(body.notification.sent, 0);
  assert.equal(body.notification.suppressed, 2);
  assert.match(body.note, /owner acknowledgement/i);
  const deliveries = db.raw.prepare(
    "SELECT COUNT(*) AS n FROM notification_delivery_events WHERE event_key = 'critical_operational_failure'",
  ).get() as { n: number };
  assert.equal(deliveries.n, 2, 'critical routing records both admin and owner attempts');
});
