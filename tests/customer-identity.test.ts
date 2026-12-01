import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import type { D1Database, D1PreparedStatement, D1Result } from '../src/lib/admin/d1.ts';
import {
  claimPrimaryContact,
  findCustomerByContact,
  resolveCustomerContact,
} from '../src/lib/customers/identity.ts';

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
function customer(database: TestD1, id: string, first: string, last: string): void {
  database.raw
    .prepare("INSERT INTO customers (id, primary_branch_id, first_name, last_name, status) VALUES (?, 'branch_pensacola', ?, ?, 'active')")
    .run(id, first, last);
}
function contact(database: TestD1, id: string, customerId: string, kind: string, value: string): void {
  database.raw
    .prepare('INSERT INTO customer_contacts (id, customer_id, kind, value, normalized_value, is_primary) VALUES (?, ?, ?, ?, ?, 1)')
    .run(id, customerId, kind, value, value);
}

test('a shared email address is ambiguous and never selects one owner', async () => {
  const database = db();
  customer(database, 'cust_family_a', 'Alice', 'Family');
  customer(database, 'cust_family_b', 'Bob', 'Family');
  contact(database, 'ct_shared_email_a', 'cust_family_a', 'email', 'family@example.test');
  contact(database, 'ct_shared_email_b', 'cust_family_b', 'email', 'family@example.test');

  const resolution = await resolveCustomerContact(database, { email: 'family@example.test', name: 'Alice Family' });
  assert.equal(resolution.customerId, '');
  assert.equal(resolution.ambiguous, true);
  assert.equal(resolution.reason, 'shared_email');
  assert.equal(await findCustomerByContact(database, { email: 'family@example.test' }), '');
});

test('a unique email with a conflicting name is not treated as identity', async () => {
  const database = db();
  customer(database, 'cust_alice', 'Alice', 'Example');
  contact(database, 'ct_alice_email', 'cust_alice', 'email', 'alice@example.test');

  const resolution = await resolveCustomerContact(database, { email: 'alice@example.test', name: 'Bob Different' });
  assert.equal(resolution.customerId, '');
  assert.equal(resolution.reason, 'name_conflict');
  assert.equal(await findCustomerByContact(database, { email: 'alice@example.test', name: 'Alice Example' }), 'cust_alice');
});

test('an email match and a different phone match are a conflict, not a merge', async () => {
  const database = db();
  customer(database, 'cust_email', 'Alice', 'Email');
  customer(database, 'cust_phone', 'Bob', 'Phone');
  contact(database, 'ct_conflict_email', 'cust_email', 'email', 'alice@example.test');
  contact(database, 'ct_conflict_phone', 'cust_phone', 'phone', '8504268479');

  const resolution = await resolveCustomerContact(database, {
    email: 'alice@example.test',
    phone: '850-426-8479',
    name: 'Alice Email',
  });
  assert.equal(resolution.customerId, '');
  assert.equal(resolution.reason, 'conflict');
});

test('the same unique email and phone pair reuses the customer', async () => {
  const database = db();
  customer(database, 'cust_both', 'Alice', 'Both');
  contact(database, 'ct_both_email', 'cust_both', 'email', 'alice@example.test');
  contact(database, 'ct_both_phone', 'cust_both', 'phone', '8504268479');

  const resolution = await resolveCustomerContact(database, {
    email: 'ALICE@example.test',
    phone: '+1 (850) 426-8479',
    name: 'Alice Both',
  });
  assert.equal(resolution.customerId, 'cust_both');
  assert.equal(resolution.reason, 'email_phone');
});

test('returning customers can change one contact when the other identifier is unique', async () => {
  const database = db();
  customer(database, 'cust_returning', 'Alice', 'Returning');
  contact(database, 'ct_returning_email', 'cust_returning', 'email', 'alice@example.test');

  const newPhone = await resolveCustomerContact(database, {
    email: 'alice@example.test',
    phone: '850-555-0199',
    name: 'Alice Returning',
  });
  assert.equal(newPhone.customerId, 'cust_returning');
  assert.equal(newPhone.reason, 'email');

  const newEmail = await resolveCustomerContact(database, {
    email: 'new@example.test',
    phone: '8504268479',
    name: 'Alice Returning',
  });
  assert.equal(newEmail.customerId, '');
  assert.equal(newEmail.ambiguous, false);
});

test('a shared phone is ambiguous even when one name matches', async () => {
  const database = db();
  customer(database, 'cust_spouse_a', 'Alice', 'Spouse');
  customer(database, 'cust_spouse_b', 'Bob', 'Spouse');
  contact(database, 'ct_spouse_phone_a', 'cust_spouse_a', 'phone', '8504268479');
  contact(database, 'ct_spouse_phone_b', 'cust_spouse_b', 'phone', '8504268479');

  const resolution = await resolveCustomerContact(database, { phone: '8504268479', name: 'Alice Spouse' });
  assert.equal(resolution.customerId, '');
  assert.equal(resolution.reason, 'shared_phone');
});

test('a name alone is never an identity and simultaneous lookups do not invent a match', async () => {
  const database = db();
  customer(database, 'cust_name_only', 'Alice', 'Example');
  const [first, second] = await Promise.all([
    resolveCustomerContact(database, { name: 'Alice Example' }),
    resolveCustomerContact(database, { name: 'Alice Example' }),
  ]);
  assert.equal(first.customerId, '');
  assert.equal(second.customerId, '');
  assert.equal(first.reason, 'none');
});
test('concurrent primary-contact claims leave exactly one primary per kind', async () => {
  const database = db();
  customer(database, 'cust_primary', 'Primary', 'Contact');
  database.raw
    .prepare("INSERT INTO customer_contacts (id, customer_id, kind, value, normalized_value, is_primary) VALUES ('ct_old_primary', 'cust_primary', 'email', 'old@example.test', 'old@example.test', 1)")
    .run();
  database.raw
    .prepare("INSERT INTO customer_contacts (id, customer_id, kind, value, normalized_value, is_primary) VALUES ('ct_new_a', 'cust_primary', 'email', 'a@example.test', 'a@example.test', 0)")
    .run();
  database.raw
    .prepare("INSERT INTO customer_contacts (id, customer_id, kind, value, normalized_value, is_primary) VALUES ('ct_new_b', 'cust_primary', 'email', 'b@example.test', 'b@example.test', 0)")
    .run();
  await Promise.all([
    claimPrimaryContact(database, 'cust_primary', 'email', 'ct_new_a'),
    claimPrimaryContact(database, 'cust_primary', 'email', 'ct_new_b'),
  ]);
  const rows = database.raw
    .prepare("SELECT id, is_primary FROM customer_contacts WHERE customer_id = 'cust_primary' AND kind = 'email' ORDER BY id")
    .all() as Array<{ id: string; is_primary: number }>;
  assert.equal(rows.filter((row) => Number(row.is_primary) === 1).length, 1);
  const claim = database.raw
    .prepare("SELECT contact_id FROM customer_primary_contact_claims WHERE customer_id = 'cust_primary' AND kind = 'email'")
    .get() as { contact_id: string };
  assert.ok(['ct_new_a', 'ct_new_b'].includes(claim.contact_id));
});
