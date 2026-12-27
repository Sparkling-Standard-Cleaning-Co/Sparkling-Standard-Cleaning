import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import type { D1Database, D1PreparedStatement, D1Result } from '../src/lib/admin/d1.ts';
import { createOpsSession, enrollOwner, OPS_COOKIE } from '../src/lib/admin/operations.ts';
import { onRequestGet as reviewsGet, onRequestPost as reviewsPost } from '../functions/api/admin/reviews.ts';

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

async function fixture() {
  const db = migratedDb();
  const owner = await enrollOwner(db, { email: 'review-owner@example.test', name: 'Review Owner', password: 'SyntheticOwner!2026' });
  const session = await createOpsSession(db, owner.id, new Request('https://example.test/api/admin/auth'));
  db.raw.exec(`
    UPDATE branches SET review_url = 'https://g.page/r/test/review', review_requests_enabled = 0 WHERE id = 'branch_pensacola';
    INSERT INTO customers (id, primary_branch_id, first_name, last_name, status, source)
      VALUES ('cust_review_api', 'branch_pensacola', 'Review', 'Customer', 'active', 'website');
    INSERT INTO customer_contacts (id, customer_id, kind, value, normalized_value, is_primary)
      VALUES ('contact_review_api', 'cust_review_api', 'email', 'review@example.test', 'review@example.test', 1);
    INSERT INTO properties (id, customer_id, branch_id, label, line1, city, state, postal_code, status)
      VALUES ('prop_review_api', 'cust_review_api', 'branch_pensacola', 'Home', '1 Review Way', 'Pensacola', 'FL', '32502', 'active');
    INSERT INTO appointments (id, branch_id, customer_id, property_id, status, start_at, end_at, duration_minutes, reference, source)
      VALUES ('appt_review_api', 'branch_pensacola', 'cust_review_api', 'prop_review_api', 'completed',
              '2026-12-20T18:00:00.000Z', '2026-12-20T20:00:00.000Z', 120, 'HC-REVIEW-API', 'website');
  `);
  return { db, token: session.token, csrf: session.csrf };
}

function getRequest(token: string, path: string): Request {
  return new Request(`https://example.test${path}`, {
    headers: { Cookie: `${OPS_COOKIE}=${token}` },
  });
}

function postRequest(token: string, csrf: string, body: Record<string, unknown>): Request {
  return new Request('https://example.test/api/admin/reviews', {
    method: 'POST',
    headers: {
      Cookie: `${OPS_COOKIE}=${token}`,
      Origin: 'https://example.test',
      'Content-Type': 'application/json',
      'X-CSRF-Token': csrf,
    },
    body: JSON.stringify(body),
  });
}

test('manual review preview supports approved templates and rejects incomplete services', async () => {
  const state = await fixture();
  const preview = await reviewsGet({
    request: getRequest(state.token, '/api/admin/reviews?view=preview&appointmentId=appt_review_api&templateKey=concise'),
    env: { DB: state.db } as never,
  });
  assert.equal(preview.status, 200);
  const payload = (await preview.json()) as {
    subject?: string;
    html?: string;
    recipient?: string;
    templateKey?: string;
    templates?: Array<{ key?: string }>;
  };
  assert.equal(payload.templateKey, 'concise');
  assert.equal(payload.recipient, 'review@example.test');
  assert.match(payload.html ?? '', /https:\/\/g\.page\/r\/test\/review/);
  assert.deepEqual(payload.templates?.map((item) => item.key), ['standard', 'concise', 'followup']);

  state.db.raw.prepare("UPDATE appointments SET status = 'pending' WHERE id = 'appt_review_api'").run();
  const incomplete = await reviewsGet({
    request: getRequest(state.token, '/api/admin/reviews?view=preview&appointmentId=appt_review_api'),
    env: { DB: state.db } as never,
  });
  assert.equal(incomplete.status, 409);
});

test('manual review send works while automation is off and uses the selected approved template', async () => {
  const state = await fixture();
  const queued = await reviewsPost({
    request: postRequest(state.token, state.csrf, { action: 'queue', appointmentId: 'appt_review_api' }),
    env: { DB: state.db } as never,
  });
  assert.equal(queued.status, 200);
  const queuedBody = (await queued.json()) as { queued?: boolean; id?: string };
  assert.equal(queuedBody.queued, true);
  assert.ok(queuedBody.id);

  const sentPayloads: Array<Record<string, unknown>> = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (_input, init) => {
    sentPayloads.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
    return new Response(JSON.stringify({ id: 'email_review_test' }), { status: 200 });
  }) as typeof fetch;
  try {
    const sent = await reviewsPost({
      request: postRequest(state.token, state.csrf, {
        action: 'send',
        id: queuedBody.id,
        templateKey: 'followup',
      }),
      env: { DB: state.db, RESEND_API_KEY: 're_test_dummy' } as never,
    });
    assert.equal(sent.status, 200);
    assert.equal(sentPayloads.length, 1);
    assert.equal(sentPayloads[0]?.subject, "We'd value your feedback");
    assert.deepEqual(sentPayloads[0]?.to, ['review@example.test']);
    assert.match(String(sentPayloads[0]?.text ?? ''), /honest Google review/);
    const row = state.db.raw
      .prepare('SELECT status FROM review_requests WHERE id = ?')
      .get(queuedBody.id) as { status: string };
    assert.equal(row.status, 'sent');
    const enabled = state.db.raw
      .prepare("SELECT review_requests_enabled FROM branches WHERE id = 'branch_pensacola'")
      .get() as { review_requests_enabled: number };
    assert.equal(enabled.review_requests_enabled, 0, 'automatic sending remains off');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
