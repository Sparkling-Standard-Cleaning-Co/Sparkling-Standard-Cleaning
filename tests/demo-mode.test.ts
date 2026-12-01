import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import type { D1Database, D1PreparedStatement, D1Result } from '../src/lib/admin/d1.ts';
import { createDemoSession } from '../src/lib/demo/session.ts';
import { onRequestPost as leadPost } from '../functions/api/lead.ts';
import { onRequestPost as holdPost } from '../functions/api/booking-hold.ts';
import { onRequestPost as checkoutPost } from '../functions/api/estimate-checkout.ts';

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
  async run(): Promise<D1Result> { this.db.prepare(this.sql).run(...(this.values as never[])); return { success: true }; }
}
class TestD1 implements D1Database {
  readonly raw = new DatabaseSync(':memory:');
  prepare(query: string): D1PreparedStatement { return new SqlStatement(this.raw, query); }
}
function db(): TestD1 {
  const database = new TestD1();
  database.raw.exec('PRAGMA foreign_keys = ON');
  for (const file of fs.readdirSync('migrations').filter((name) => name.endsWith('.sql')).sort()) {
    database.raw.exec(fs.readFileSync(path.join('migrations', file), 'utf8'));
  }
  database.raw.prepare("INSERT INTO admin_users (id, role_id, email, password_hash, display_name, status) VALUES ('owner_demo', 'owner', 'owner-demo@example.test', 'x', 'Owner', 'active')").run();
  return database;
}
async function cookie(database: TestD1): Promise<string> {
  const session = await createDemoSession(database, 'owner_demo');
  return `ss_demo=${session.token}`;
}
function relatedCounts(database: TestD1): string {
  return JSON.stringify({
    leads: (database.raw.prepare('SELECT COUNT(*) AS n FROM leads').get() as { n: number }).n,
    requests: (database.raw.prepare('SELECT COUNT(*) AS n FROM booking_requests').get() as { n: number }).n,
    holds: (database.raw.prepare('SELECT COUNT(*) AS n FROM booking_holds').get() as { n: number }).n,
    payments: (database.raw.prepare('SELECT COUNT(*) AS n FROM payments').get() as { n: number }).n,
    signing: (database.raw.prepare('SELECT COUNT(*) AS n FROM signing_requests').get() as { n: number }).n,
  });
}

test('demonstration submissions return simulated success without business records', async () => {
  const database = db();
  const before = relatedCounts(database);
  const sessionCookie = await cookie(database);
  const response = await leadPost({
    request: new Request('https://example.test/api/lead', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.90', Cookie: sessionCookie },
      body: JSON.stringify({
        subject: 'Demonstration',
        fields: {
          request_type: 'residential_estimate',
          name: 'Demonstration Customer',
          email: 'demo-customer@example.test',
          phone: '8505550111',
          service_address: '100 Demo Street',
          address_city: 'Pensacola',
          address_state: 'FL',
          zip: '32502',
          preferred_date: '2026-12-10',
          quote_reference: 'SS-DEMO-1',
          terms_accepted: 'yes',
          terms_version: '2026-10-28.terms.v2',
        },
      }),
    }),
    env: { DB: database } as never,
  });
  assert.equal(response.status, 200);
  const body = (await response.json()) as { ok?: boolean; demo?: boolean };
  assert.equal(body.ok, true);
  assert.equal(body.demo, true);
  assert.equal(relatedCounts(database), before);
});

test('demonstration holds and checkouts never reserve or charge', async () => {
  const database = db();
  const before = relatedCounts(database);
  const sessionCookie = await cookie(database);
  const hold = await holdPost({
    request: new Request('https://example.test/api/booking-hold', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.91', Cookie: sessionCookie },
      body: JSON.stringify({
        date: '2026-12-10',
        start: '2026-12-10T15:00:00.000Z',
        end: '2026-12-10T17:00:00.000Z',
        durationMinutes: 120,
        reference: 'SS-DEMO-2',
        location: '100 Demo Street, Pensacola, FL 32502',
        destination: { lat: 30.4213, lng: -87.2169 },
      }),
    }),
    env: { DB: database } as never,
  });
  assert.equal(hold.status, 200);
  const held = (await hold.json()) as { demo?: boolean; holdId?: string };
  assert.equal(held.demo, true);
  assert.match(String(held.holdId), /^demo_hold_/);

  const checkout = await checkoutPost({
    request: new Request('https://example.test/api/estimate-checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
      body: JSON.stringify({ fields: { email: 'demo@example.test', terms_accepted: 'yes' } }),
    }),
    env: { DB: database } as never,
  });
  assert.equal(checkout.status, 200);
  const paid = (await checkout.json()) as { demo?: boolean; url?: string };
  assert.equal(paid.demo, true);
  assert.equal(paid.url, '/demo/signing/');
  assert.equal(relatedCounts(database), before);
});
test('an expired, revoked or unavailable demonstration session cannot fall through to a real transaction', async () => {
  const database = db();
  const session = await createDemoSession(database, 'owner_demo');
  database.raw
    .prepare('UPDATE demo_sessions SET expires_at = ? WHERE admin_user_id = ?')
    .run('2020-01-01T00:00:00.000Z', 'owner_demo');
  const before = relatedCounts(database);
  const lead = await leadPost({
    request: new Request('https://example.test/api/lead', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `ss_demo=${session.token}` },
      body: JSON.stringify({ subject: 'Demo', fields: { email: 'demo@example.test', request_type: 'residential_estimate' } }),
    }),
    env: { DB: database } as never,
  });
  assert.equal(lead.status, 409);
  assert.equal(((await lead.json()) as { error?: string }).error, 'demo_session_expired');
  assert.equal(relatedCounts(database), before);

  const hold = await holdPost({
    request: new Request('https://example.test/api/booking-hold', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `ss_demo=${session.token}` },
      body: JSON.stringify({
        date: '2026-12-10', start: '2026-12-10T15:00:00.000Z', end: '2026-12-10T17:00:00.000Z',
        durationMinutes: 120, reference: 'SS-DEMO-EXPIRED', location: '100 Demo Street, Pensacola, FL 32502',
        destination: { lat: 30.4213, lng: -87.2169 },
      }),
    }),
    env: { DB: database } as never,
  });
  assert.equal(hold.status, 409);
  assert.equal(((await hold.json()) as { error?: string }).error, 'demo_session_expired');

  const checkout = await checkoutPost({
    request: new Request('https://example.test/api/estimate-checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `ss_demo=${session.token}` },
      body: JSON.stringify({ fields: { email: 'demo@example.test' } }),
    }),
    env: { DB: database } as never,
  });
  assert.equal(checkout.status, 409);
  assert.equal(((await checkout.json()) as { error?: string }).error, 'demo_session_expired');
  const hintOnly = await leadPost({
    request: new Request('https://example.test/api/lead', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: 'ss_demo_hint=1' },
      body: JSON.stringify({ subject: 'Demo', fields: { email: 'demo@example.test', request_type: 'residential_estimate' } }),
    }),
    env: { DB: database } as never,
  });
  assert.equal(hintOnly.status, 409);

  const unavailable = await leadPost({
    request: new Request('https://example.test/api/lead', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: `ss_demo=${session.token}` },
      body: JSON.stringify({ subject: 'Demo', fields: { email: 'demo@example.test', request_type: 'residential_estimate' } }),
    }),
    env: {} as never,
  });
  assert.equal(unavailable.status, 409);
  assert.equal(((await unavailable.json()) as { error?: string }).error, 'demo_session_expired');
});
