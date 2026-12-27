import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import type { D1Database, D1PreparedStatement, D1Result } from '../src/lib/admin/d1.ts';
import { enrollOwner, createOpsSession } from '../src/lib/admin/operations.ts';
import { listCustomers } from '../src/lib/admin/crm.ts';
import { onRequestGet as searchGet } from '../functions/api/admin/search.ts';

class SqlStatement implements D1PreparedStatement {
  private values: unknown[] = [];
  private readonly db: DatabaseSync;
  private readonly sql: string;
  constructor(db: DatabaseSync, sql: string) {
    this.db = db;
    this.sql = sql;
  }
  bind(...values: unknown[]): D1PreparedStatement {
    this.values = values;
    return this;
  }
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
  prepare(query: string): D1PreparedStatement {
    return new SqlStatement(this.raw, query);
  }
}

function migratedDb(): TestD1 {
  const db = new TestD1();
  db.raw.exec('PRAGMA foreign_keys = ON');
  const dir = path.join(process.cwd(), 'migrations');
  for (const file of fs.readdirSync(dir).filter((name) => name.endsWith('.sql')).sort()) {
    db.raw.exec(fs.readFileSync(path.join(dir, file), 'utf8'));
  }
  return db;
}

function seed(db: TestD1, customerId: string, branchId: string, label: string) {
  db.raw.prepare("INSERT INTO customers (id, primary_branch_id, first_name, last_name, status, source) VALUES (?, ?, ?, 'Customer', 'active', 'test')").run(customerId, branchId, label);
  db.raw.prepare("INSERT INTO customer_contacts (id, customer_id, kind, value, normalized_value, is_primary) VALUES (?, ?, 'email', ?, ?, 1)").run(`email_${customerId}`, customerId, `${customerId}@example.test`, `${customerId}@example.test`);
  db.raw
    .prepare("INSERT INTO properties (id, customer_id, branch_id, label, line1, city, state, postal_code, status) VALUES (?, ?, ?, ?, ?, 'Pensacola', 'FL', '32502', 'active')")
    .run(`prop_${customerId}`, customerId, branchId, 'Home', `100 ${label} Street`);
  db.raw
    .prepare("INSERT INTO recurring_plans (id, customer_id, property_id, branch_id, frequency, status, ongoing_price_cents, start_date) VALUES (?, ?, ?, ?, 'weekly', 'active', 15000, '2027-01-01')")
    .run(`rec_${customerId}`, customerId, `prop_${customerId}`, branchId);
  db.raw
    .prepare("INSERT INTO estimates (id, branch_id, customer_id, property_id, quote_reference, status, total_cents, service_code) VALUES (?, ?, ?, ?, ?, 'quoted', 27500, 'residential-cleaning')")
    .run(`est_${customerId}`, branchId, customerId, `prop_${customerId}`, `EST-${label}`);
  db.raw
    .prepare("INSERT INTO signing_requests (id, bundle_code, subject_type, customer_id, status, packet_name) VALUES (?, 'packet.test', 'customer', ?, 'pending', 'Pending packet')")
    .run(`sr_${customerId}`, customerId);
  db.raw
    .prepare("INSERT INTO admin_tasks (id, branch_id, customer_id, title, category, status, due_date) VALUES (?, ?, ?, 'Follow up overdue', 'customer', 'open', '2020-01-01')")
    .run(`task_${customerId}`, branchId, customerId);
}

test('global search expands to properties, estimates and recurring plans within branch scope', async () => {
  const db = migratedDb();
  const owner = await enrollOwner(db, { email: 'crm-owner@example.test', name: 'CRM Owner', password: 'SyntheticOwner!2026' });
  const ownerSession = await createOpsSession(db, owner.id, new Request('https://example.test/api/admin/auth'));
  seed(db, 'cust_pensacola', 'branch_pensacola', 'Pensacola');
  const managerId = 'admin_search_tampa';
  db.raw
    .prepare("INSERT INTO admin_users (id, role_id, email, password_hash, display_name, status, branch_id) VALUES (?, 'manager', 'tampa-manager@example.test', 'x', 'Tampa Manager', 'active', 'branch_tampa')")
    .run(managerId);
  const managerSession = await createOpsSession(db, managerId, new Request('https://example.test/api/admin/auth'));
  const search = async (query: string, cookie: string) => {
    const response = await searchGet({
      request: new Request(`https://example.test/api/admin/search?q=${encodeURIComponent(query)}`, { headers: { Cookie: cookie } }),
      env: { DB: db },
    });
    return (await response.json()) as { results: Array<Record<string, unknown>> };
  };
  const ownerCookie = `ss_ops=${ownerSession.token}`;
  const propertyResults = await search('Pensacola Street', ownerCookie);
  assert.ok(propertyResults.results.some((row) => row.type === 'property' && row.customerId === 'cust_pensacola' && row.tab === 'properties'));
  const estimateResults = await search('EST-Pensacola', ownerCookie);
  assert.ok(estimateResults.results.some((row) => row.type === 'estimate' && row.customerId === 'cust_pensacola' && Number(row.amountCents) === 27500));
  const planResults = await search('weekly', ownerCookie);
  assert.ok(planResults.results.some((row) => row.type === 'recurring_plan' && row.customerId === 'cust_pensacola' && row.tab === 'schedule'));
  const otherBranch = await search('Pensacola Street', `ss_ops=${managerSession.token}`);
  assert.equal(otherBranch.results.some((row) => row.customerId === 'cust_pensacola'), false, 'other branch cannot discover the record');
});

test('customer directory supports saved segments for attention, one-time and readiness fields', async () => {
  const db = migratedDb();
  const owner = await enrollOwner(db, { email: 'segment-owner@example.test', name: 'Segment Owner', password: 'SyntheticOwner!2026' });
  const actor = {
    id: owner.id,
    email: owner.email,
    name: owner.name,
    role: 'owner',
    branchId: null,
    csrf: '',
    permissions: ['*'],
    mfaEnabled: true,
  };
  seed(db, 'cust_attention', 'branch_pensacola', 'Attention');
  db.raw.prepare("INSERT INTO customers (id, primary_branch_id, first_name, last_name, status, source) VALUES ('cust_clean', 'branch_pensacola', 'Clean', 'Customer', 'active', 'test')").run();
  const attention = await listCustomers(db, actor as never, { segment: 'attention', limit: 25, offset: 0, sort: 'created_at' });
  assert.ok(attention.some((row) => row.id === 'cust_attention' && Number(row.unsigned_document_count) === 1 && Number(row.due_task_count) === 1));
  assert.equal(attention.some((row) => row.id === 'cust_clean'), false);
  const oneTime = await listCustomers(db, actor as never, { segment: 'one_time', limit: 25, offset: 0, sort: 'created_at' });
  assert.ok(oneTime.some((row) => row.id === 'cust_clean'));
  assert.equal(oneTime.some((row) => row.id === 'cust_attention'), false);
  const all = await listCustomers(db, actor as never, { limit: 25, offset: 0, sort: 'created_at' });
  const row = all.find((entry) => entry.id === 'cust_attention');
  assert.equal(row?.last_service_at, null);
  assert.equal(row?.recurring_frequency, 'weekly');
  assert.ok(owner.id);
});
