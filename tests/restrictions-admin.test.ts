import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import type { D1Database, D1PreparedStatement, D1Result } from '../src/lib/admin/d1.ts';
import { createOpsSession, enrollOwner, readOpsActor } from '../src/lib/admin/operations.ts';
import { onRequestGet, onRequestPost } from '../functions/api/admin/restrictions.ts';
import { findBlockingRestriction, recordRestrictionAttempt } from '../src/lib/restrictions/service.ts';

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

function db(): TestD1 {
  const database = new TestD1();
  database.raw.exec('PRAGMA foreign_keys = ON');
  for (const file of fs.readdirSync('migrations').filter((name) => name.endsWith('.sql')).sort()) {
    database.raw.exec(fs.readFileSync(path.join('migrations', file), 'utf8'));
  }
  return database;
}

async function ownerSession(database: TestD1): Promise<{ cookie: string; csrf: string }> {
  const owner = await enrollOwner(database, {
    email: 'owner-restrictions@example.test',
    name: 'Restriction Owner',
    password: 'SyntheticOwner!2026',
  });
  const session = await createOpsSession(database, owner.id, new Request('https://example.test/admin'));
  const actor = await readOpsActor(database, new Request('https://example.test/api/admin/restrictions', {
    headers: { Cookie: `ss_ops=${session.token}` },
  }));
  assert.ok(actor);
  return { cookie: `ss_ops=${session.token}`, csrf: actor.csrf };
}

function post(session: { cookie: string; csrf: string }, body: Record<string, unknown>): Request {
  return new Request('https://example.test/api/admin/restrictions', {
    method: 'POST',
    headers: {
      Cookie: session.cookie,
      'X-CSRF-Token': session.csrf,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
}

test('restriction administration requires an authorized session and confirmation', async () => {
  const database = db();
  const denied = await onRequestGet({
    request: new Request('https://example.test/api/admin/restrictions'),
    env: { DB: database },
  });
  assert.equal(denied.status, 401);
  const session = await ownerSession(database);
  const unconfirmed = await onRequestPost({
    request: post(session, {
      action: 'create',
      identifierType: 'email',
      identifier: 'blocked@example.test',
      restrictionType: 'permanent',
      reason: 'Repeated abusive submissions',
    }),
    env: { DB: database },
  });
  assert.equal(unconfirmed.status, 400);
  assert.equal(((await unconfirmed.json()) as { error?: string }).error, 'confirmation_required');
});

test('an owner can create, list, release and override a restriction with audit', async () => {
  const database = db();
  const session = await ownerSession(database);
  const created = await onRequestPost({
    request: post(session, {
      action: 'create',
      identifierType: 'phone',
      identifier: '(850) 555-0199',
      restrictionType: 'manual_approval',
      reason: 'Repeated no-shows; owner review required',
      confirmed: true,
    }),
    env: { DB: database },
  });
  assert.equal(created.status, 200);
  const id = String(((await created.json()) as { id?: string }).id ?? '');
  assert.ok(id);

  const list = await onRequestGet({
    request: new Request('https://example.test/api/admin/restrictions?status=active', {
      headers: { Cookie: session.cookie },
    }),
    env: { DB: database },
  });
  const listed = (await list.json()) as { restrictions?: Array<Record<string, unknown>> };
  assert.equal(listed.restrictions?.[0]?.id, id);
  assert.equal(listed.restrictions?.[0]?.identifier_normalized, '8505550199');
  assert.equal(listed.restrictions?.[0]?.reason_internal, 'Repeated no-shows; owner review required');

  const override = await onRequestPost({
    request: post(session, {
      action: 'override',
      id,
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      reason: 'Owner approved the next booking',
      confirmed: true,
    }),
    env: { DB: database },
  });
  assert.equal(override.status, 200);

  const release = await onRequestPost({
    request: post(session, {
      action: 'release',
      id,
      reason: 'Reviewed and resolved',
      confirmed: true,
    }),
    env: { DB: database },
  });
  assert.equal(release.status, 200);
  const row = database.raw
    .prepare('SELECT status, released_at, release_reason FROM booking_restrictions WHERE id = ?')
    .get(id) as { status: string; released_at: string; release_reason: string };
  assert.equal(row.status, 'released');
  assert.ok(row.released_at);
  assert.equal(row.release_reason, 'Reviewed and resolved');
  const audit = database.raw
    .prepare("SELECT action FROM admin_audit WHERE entity_id = ? ORDER BY created_at")
    .all(id) as Array<{ action: string }>;
  assert.deepEqual(
    audit.map((entry) => entry.action),
    ['booking_restriction.created', 'booking_restriction.override_created', 'booking_restriction.released'],
  );
});

test('an address restriction is stored with the unit and rejects an empty identifier', async () => {
  const database = db();
  const session = await ownerSession(database);
  const missing = await onRequestPost({
    request: post(session, {
      action: 'create',
      identifierType: 'address',
      line1: '',
      restrictionType: 'permanent',
      reason: 'Invalid test',
      confirmed: true,
    }),
    env: { DB: database },
  });
  assert.equal(missing.status, 400);
  const created = await onRequestPost({
    request: post(session, {
      action: 'create',
      identifierType: 'address',
      line1: '6360 Haupert Lane',
      line2: 'Apt 1',
      city: 'Molino',
      state: 'FL',
      postalCode: '32577',
      restrictionType: 'temporary',
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      reason: 'Synthetic address restriction',
      confirmed: true,
    }),
    env: { DB: database },
  });
  assert.equal(created.status, 200);
  const row = database.raw
    .prepare('SELECT identifier_normalized FROM booking_restrictions WHERE id = ?')
    .get(String(((await created.json()) as { id?: string }).id ?? '')) as { identifier_normalized: string };
  assert.match(row.identifier_normalized, /6360 haupert ln\|1\|32577/);
});
test('manual-approval reviews are listed, deduplicated and resoluble with audit', async () => {
  const database = db();
  const session = await ownerSession(database);
  const created = await onRequestPost({
    request: post(session, {
      action: 'create',
      identifierType: 'email',
      identifier: 'review@example.test',
      restrictionType: 'manual_approval',
      reason: 'Manual review required',
      confirmed: true,
    }),
    env: { DB: database },
  });
  assert.equal(created.status, 200);
  const restrictionId = String(((await created.json()) as { id?: string }).id ?? '');
  const restriction = await findBlockingRestriction(database, { email: 'review@example.test' });
  assert.ok(restriction);
  await recordRestrictionAttempt(database, restriction, { source: 'lead', reference: 'SS-REVIEW-1' });
  await recordRestrictionAttempt(database, restriction, { source: 'lead', reference: 'SS-REVIEW-2' });

  const list = await onRequestGet({
    request: new Request('https://example.test/api/admin/restrictions?status=active', {
      headers: { Cookie: session.cookie },
    }),
    env: { DB: database },
  });
  const listed = (await list.json()) as { reviews?: Array<Record<string, unknown>> };
  assert.equal(listed.reviews?.length, 1);
  assert.equal(listed.reviews?.[0]?.attempts, 2);
  assert.equal(listed.reviews?.[0]?.status, 'open');
  const reviewId = String(listed.reviews?.[0]?.id ?? '');

  const resolved = await onRequestPost({
    request: post(session, {
      action: 'review_update',
      id: restrictionId,
      reviewId,
      reviewStatus: 'resolved',
    }),
    env: { DB: database },
  });
  assert.equal(resolved.status, 200);
  const row = database.raw
    .prepare('SELECT status FROM booking_review_requests WHERE id = ?')
    .get(reviewId) as { status: string };
  assert.equal(row.status, 'resolved');
  const audit = database.raw
    .prepare("SELECT action FROM admin_audit WHERE entity_id = ? AND action = 'booking_restriction.review_updated'")
    .get(reviewId) as { action: string };
  assert.equal(audit.action, 'booking_restriction.review_updated');
});
