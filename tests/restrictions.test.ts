import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import type { D1Database, D1PreparedStatement, D1Result } from '../src/lib/admin/d1.ts';
import {
  findBlockingRestriction,
  recordRestrictionAttempt,
} from '../src/lib/restrictions/service.ts';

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

const NOW = new Date('2026-12-02T12:00:00.000Z');
const FUTURE = '2026-12-09T12:00:00.000Z';
const PAST = '2026-12-01T12:00:00.000Z';

function db(): TestD1 {
  const database = new TestD1();
  database.raw.exec('PRAGMA foreign_keys = ON');
  for (const file of fs.readdirSync('migrations').filter((name) => name.endsWith('.sql')).sort()) {
    database.raw.exec(fs.readFileSync(path.join('migrations', file), 'utf8'));
  }
  return database;
}

function restrict(database: TestD1, input: {
  type: string;
  normalized: string;
  display?: string;
  restriction?: string;
  expires?: string | null;
  branch?: string | null;
  customerId?: string | null;
}): string {
  const id = `res_${crypto.randomUUID()}`;
  database.raw
    .prepare(
      `INSERT INTO booking_restrictions
       (id, branch_id, identifier_type, identifier_normalized, identifier_display, customer_id,
        restriction_type, reason_internal, status, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'Synthetic restriction', 'active', ?)`,
    )
    .run(id, input.branch ?? null, input.type, input.normalized, input.display ?? input.normalized, input.customerId ?? null, input.restriction ?? 'permanent', input.expires ?? null);
  return id;
}

test('an active email restriction blocks any casing or surrounding whitespace', async () => {
  const database = db();
  const id = restrict(database, { type: 'email', normalized: 'blocked@example.test' });
  const match = await findBlockingRestriction(database, { email: '  BLOCKED@example.test  ' }, NOW);
  assert.equal(match?.id, id);
  assert.equal(match?.identifierType, 'email');
});

test('phone restrictions use meaningful digits and ignore formatting', async () => {
  const database = db();
  const id = restrict(database, { type: 'phone', normalized: '8504268479' });
  assert.equal((await findBlockingRestriction(database, { phone: '+1 (850) 426-8479' }, NOW))?.id, id);
  assert.equal(await findBlockingRestriction(database, { phone: '850-426-8480' }, NOW), null);
});

test('address restrictions preserve the unit and never collapse neighbours', async () => {
  const database = db();
  const id = restrict(database, {
    type: 'address',
    normalized: '6360 haupert ln|1|32577',
  });
  assert.equal(
    (await findBlockingRestriction(database, {
      address: { line1: '6360 Haupert Lane', line2: 'Apt 1', city: 'Molino', postalCode: '32577' },
    }, NOW))?.id,
    id,
  );
  assert.equal(
    await findBlockingRestriction(database, {
      address: { line1: '6360 Haupert Lane', line2: 'Apt 2', city: 'Molino', postalCode: '32577' },
    }, NOW),
    null,
  );
});

test('expired temporary restrictions stop blocking automatically', async () => {
  const database = db();
  restrict(database, { type: 'email', normalized: 'temporary@example.test', restriction: 'temporary', expires: PAST });
  assert.equal(await findBlockingRestriction(database, { email: 'temporary@example.test' }, NOW), null);
  restrict(database, { type: 'email', normalized: 'future@example.test', restriction: 'temporary', expires: FUTURE });
  assert.ok(await findBlockingRestriction(database, { email: 'future@example.test' }, NOW));
});

test('manual approval and online prohibition both block without exposing a reason', async () => {
  const database = db();
  const manual = restrict(database, { type: 'email', normalized: 'manual@example.test', restriction: 'manual_approval' });
  const prohibited = restrict(database, { type: 'email', normalized: 'prohibited@example.test', restriction: 'online_prohibited' });
  assert.equal((await findBlockingRestriction(database, { email: 'manual@example.test' }, NOW))?.id, manual);
  assert.equal((await findBlockingRestriction(database, { email: 'prohibited@example.test' }, NOW))?.id, prohibited);
});

test('an authorized override temporarily permits the identifier', async () => {
  const database = db();
  const id = restrict(database, { type: 'email', normalized: 'override@example.test' });
  database.raw
    .prepare(
      `INSERT INTO booking_restriction_overrides
       (id, restriction_id, identifier_type, identifier_normalized, reason_internal, expires_at)
       VALUES ('resoverride_test', ?, 'email', 'override@example.test', 'Owner approved this booking.', ?)`,
    )
    .run(id, FUTURE);
  assert.equal(await findBlockingRestriction(database, { email: 'override@example.test' }, NOW), null);
  database.raw
    .prepare("UPDATE booking_restriction_overrides SET expires_at = ? WHERE id = 'resoverride_test'")
    .run(PAST);
  assert.equal((await findBlockingRestriction(database, { email: 'override@example.test' }, NOW))?.id, id);
});

test('branch-specific restrictions only apply to their branch', async () => {
  const database = db();
  const id = restrict(database, { type: 'email', normalized: 'branch@example.test', branch: 'branch_pensacola' });
  assert.equal(
    (await findBlockingRestriction(database, { email: 'branch@example.test', branchId: 'branch_pensacola' }, NOW))?.id,
    id,
  );
  assert.equal(
    await findBlockingRestriction(database, { email: 'branch@example.test', branchId: 'branch_tampa' }, NOW),
    null,
  );
});

test('blocked attempts record no raw email or phone', async () => {
  const database = db();
  const id = restrict(database, { type: 'phone', normalized: '8504268479' });
  const match = await findBlockingRestriction(database, { phone: '8504268479' }, NOW);
  assert.ok(match);
  await recordRestrictionAttempt(database, match, { source: 'lead', reference: 'SS-TEST' });
  const row = database.raw
    .prepare('SELECT identifier_hash, source, reference FROM booking_restriction_attempts WHERE restriction_id = ?')
    .get(id) as { identifier_hash: string; source: string; reference: string };
  assert.equal(row.identifier_hash.length, 64);
  assert.equal(row.source, 'lead');
  assert.equal(row.reference, 'SS-TEST');
  assert.doesNotMatch(JSON.stringify(row), /8504268479/);
});
test('manual approval creates one deduplicated review per restriction per day', async () => {
  const database = db();
  const id = restrict(database, { type: 'email', normalized: 'manual-review@example.test', restriction: 'manual_approval' });
  const match = await findBlockingRestriction(database, { email: 'manual-review@example.test' }, NOW);
  assert.ok(match);
  const morning = new Date('2026-12-02T08:00:00.000Z');
  const evening = new Date('2026-12-02T18:00:00.000Z');
  const nextDay = new Date('2026-12-03T08:00:00.000Z');
  await recordRestrictionAttempt(database, match, { source: 'lead', reference: 'SS-1' }, morning);
  await recordRestrictionAttempt(database, match, { source: 'checkout', reference: 'SS-2' }, evening);
  let reviews = database.raw
    .prepare('SELECT id, attempts, source, status FROM booking_review_requests WHERE restriction_id = ?')
    .all(id) as Array<{ id: string; attempts: number; source: string; status: string }>;
  assert.equal(reviews.length, 1);
  assert.equal(reviews[0]?.attempts, 2);
  assert.equal(reviews[0]?.source, 'checkout');
  assert.equal(reviews[0]?.status, 'open');
  await recordRestrictionAttempt(database, match, { source: 'lead', reference: 'SS-3' }, nextDay);
  reviews = database.raw
    .prepare('SELECT id, attempts FROM booking_review_requests WHERE restriction_id = ? ORDER BY first_seen_at')
    .all(id) as Array<{ id: string; attempts: number }>;
  assert.equal(reviews.length, 2);
});

test('an override bypasses only its own restriction, never another branch', async () => {
  const database = db();
  const globalId = restrict(database, { type: 'email', normalized: 'override-scope@example.test' });
  const branchId = restrict(database, { type: 'email', normalized: 'override-scope@example.test', branch: 'branch_pensacola' });
  database.raw
    .prepare(
      `INSERT INTO booking_restriction_overrides
       (id, restriction_id, identifier_type, identifier_normalized, reason_internal, expires_at)
       VALUES ('resoverride_scope', ?, 'email', 'override-scope@example.test', 'Owner test override', ?)`,
    )
    .run(branchId, FUTURE);
  assert.equal(
    (await findBlockingRestriction(database, { email: 'override-scope@example.test', branchId: 'branch_pensacola' }, NOW))?.id,
    globalId,
  );
  assert.equal(
    (await findBlockingRestriction(database, { email: 'override-scope@example.test', branchId: 'branch_tampa' }, NOW))?.id,
    globalId,
  );
});
