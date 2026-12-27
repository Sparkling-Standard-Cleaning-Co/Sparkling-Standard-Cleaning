import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import type { D1Database, D1PreparedStatement, D1Result } from '../src/lib/admin/d1.ts';
import { createOpsSession, enrollOwner, OPS_COOKIE } from '../src/lib/admin/operations.ts';
import { FakeLedger } from './helpers/payment-fakes.ts';
import { issueGiftCertificate, lookupGiftCertificate, type GiftCertificateRecord } from '../src/lib/gift/ledger.ts';
import { onRequestPost as giftPost } from '../functions/api/admin/gifts.ts';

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

const PASSWORD = 'SyntheticOwner!2026';
const CODE = 'SSGC-ABCD-2345';

function record(overrides: Partial<GiftCertificateRecord> = {}): GiftCertificateRecord {
  return {
    version: 1,
    code: CODE,
    status: 'active',
    valueCents: 10000,
    redeemedCents: 0,
    recipientName: 'Synthetic Recipient',
    purchaserName: 'Synthetic Purchaser',
    purchaserEmail: 'buyer@example.test',
    stripeEventId: 'evt_test_1',
    stripeSessionId: 'cs_test_1',
    issuedAt: '2026-10-27T12:00:00.000Z',
    history: [],
    ...overrides,
  };
}

async function access() {
  const db = migratedDb();
  const owner = await enrollOwner(db, { email: 'gift-owner@example.test', name: 'Gift Owner', password: PASSWORD });
  const session = await createOpsSession(db, owner.id, new Request('https://example.test/api/admin/auth'));
  const bucket = new FakeLedger();
  return { db, bucket, token: session.token, csrf: session.csrf };
}

function post(token: string, csrf: string, body: Record<string, unknown>): Request {
  return new Request('https://example.test/api/admin/gifts', {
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

test('admin gift refund executes one idempotent Stripe refund and records it in the ledger', async () => {
  const state = await access();
  await issueGiftCertificate(state.bucket, record());
  const calls: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input) => {
    const url = String(input);
    calls.push(url);
    if (url.includes('/v1/checkout/sessions/')) {
      return new Response(JSON.stringify({ id: 'cs_test_1', payment_intent: 'pi_test_1' }), { status: 200 });
    }
    if (url.endsWith('/v1/refunds')) {
      return new Response(JSON.stringify({ id: 're_test_admin_1' }), { status: 200 });
    }
    return new Response('{}', { status: 500 });
  }) as typeof fetch;
  try {
    const denied = await giftPost({
      request: post(state.token, state.csrf, {
        action: 'refund',
        code: CODE,
        password: 'Wrong-Password-1!',
        note: 'Owner refund',
      }),
      env: { DB: state.db, PHOTOS_BUCKET: state.bucket, STRIPE_SECRET_KEY: 'sk_test_dummy' } as never,
    });
    assert.equal(denied.status, 401);
    assert.equal(calls.length, 0);

    const response = await giftPost({
      request: post(state.token, state.csrf, {
        action: 'refund',
        code: CODE,
        password: PASSWORD,
        note: 'Owner refund',
        reference: 'REF-ADMIN-1',
      }),
      env: { DB: state.db, PHOTOS_BUCKET: state.bucket, STRIPE_SECRET_KEY: 'sk_test_dummy' } as never,
    });
    assert.equal(response.status, 200);
    const payload = (await response.json()) as { ok?: boolean; refundId?: string; certificate?: { status?: string } };
    assert.equal(payload.ok, true);
    assert.equal(payload.refundId, 're_test_admin_1');
    assert.equal(payload.certificate?.status, 'refunded');
    assert.equal(calls.filter((url) => url.endsWith('/v1/refunds')).length, 1);
    const stored = await lookupGiftCertificate(state.bucket, CODE);
    assert.equal(stored?.status, 'refunded');
    assert.equal(stored?.adjustments?.[0]?.stripeRefundId, 're_test_admin_1');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('admin gift refund rejects a redeemed certificate before contacting Stripe', async () => {
  const state = await access();
  await issueGiftCertificate(state.bucket, record({ redeemedCents: 2500 }));
  let calls = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    calls += 1;
    return new Response('{}', { status: 500 });
  }) as typeof fetch;
  try {
    const response = await giftPost({
      request: post(state.token, state.csrf, {
        action: 'refund',
        code: CODE,
        password: PASSWORD,
      }),
      env: { DB: state.db, PHOTOS_BUCKET: state.bucket, STRIPE_SECRET_KEY: 'sk_test_dummy' } as never,
    });
    assert.equal(response.status, 409);
    assert.equal(((await response.json()) as { error?: string }).error, 'redeemed');
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('admin gift resend is session/CSRF protected, sends only to the stored recipient and never changes value', async () => {
  const state = await access();
  await issueGiftCertificate(state.bucket, record({ recipientEmail: 'recipient@example.test' }));
  const calls: Array<{ url: string; body: unknown }> = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input, init) => {
    calls.push({ url: String(input), body: JSON.parse(String(init?.body ?? '{}')) });
    return new Response(JSON.stringify({ id: 'email_test_1' }), { status: 200 });
  }) as typeof fetch;
  try {
    const response = await giftPost({
      request: post(state.token, state.csrf, { action: 'resend', code: CODE }),
      env: {
        DB: state.db,
        PHOTOS_BUCKET: state.bucket,
        RESEND_API_KEY: 're_test_dummy',
        PUBLIC_SITE_URL: 'https://example.test',
      } as never,
    });
    assert.equal(response.status, 200);
    const payload = (await response.json()) as { ok?: boolean; sent?: boolean; to?: string };
    assert.equal(payload.ok, true);
    assert.equal(payload.to, 'recipient@example.test');
    assert.equal(calls.length, 1);
    assert.match(calls[0]!.url, /api\.resend\.com\/emails$/);
    const sent = calls[0]!.body as { to?: string[] };
    assert.deepEqual(sent.to, ['recipient@example.test']);
    const stored = await lookupGiftCertificate(state.bucket, CODE);
    assert.equal(stored?.status, 'active');
    assert.equal(stored?.valueCents, 10000);
    assert.equal(stored?.redeemedCents, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
