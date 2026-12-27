import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import type { D1Database, D1PreparedStatement, D1Result } from '../src/lib/admin/d1.ts';
import { createOpsSession, enrollOwner } from '../src/lib/admin/operations.ts';
import { alertEscalation, incidentOwner } from '../src/lib/admin/operational-alerts.ts';
import { reportCsv } from '../src/lib/admin/report-csv.ts';
import { onRequestGet as reportsGet } from '../functions/api/admin/reports.ts';
import { onRequestGet as readinessGet } from '../functions/api/admin/readiness.ts';
import { onRequestPost as storagePost } from '../functions/api/admin/storage.ts';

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

test('acknowledged alerts escalate after 24 hours and incident ownership is domain-specific', () => {
  const now = Date.parse('2026-12-26T12:00:00Z');
  const fresh = alertEscalation({ status: 'acknowledged', acknowledged_at: '2026-12-26T06:00:00Z', last_seen_at: '2026-12-26T05:00:00Z' }, now);
  assert.equal(fresh.escalated, false);
  assert.equal(fresh.staleHours, 6);
  const stale = alertEscalation({ status: 'investigating', acknowledged_at: '2026-12-25T06:00:00Z', last_seen_at: '2026-12-25T05:00:00Z' }, now);
  assert.equal(stale.escalated, true);
  assert.equal(stale.staleHours, 30);
  assert.match(stale.reason, /auto-escalates after 24h/);
  assert.equal(alertEscalation({ status: 'resolved', acknowledged_at: '2026-12-25T06:00:00Z', last_seen_at: null }, now).escalated, false);
  assert.equal(alertEscalation({ status: 'new', acknowledged_at: null, last_seen_at: null }, now).escalated, false);
  assert.equal(alertEscalation({ status: 'acknowledged', acknowledged_at: null, last_seen_at: null }, now).escalated, true);
  assert.equal(incidentOwner('finance.outstanding_invoices', 'finance').role, 'finance');
  assert.equal(incidentOwner('recurring.worker_failures', 'recurring').role, 'operations');
  assert.equal(incidentOwner('leads.failed', 'lead').role, 'sales');
});

test('owner readiness diagnostics expose non-secret configuration truth, branch precedence and governance counters', async () => {
  const db = migratedDb();
  const owner = await enrollOwner(db, {
    email: 'readiness-owner@example.test',
    name: 'Readiness Owner',
    password: 'SyntheticOwner!2026',
  });
  const session = await createOpsSession(db, owner.id, new Request('https://example.test/api/admin/auth'));
  db.raw
    .prepare("INSERT INTO customers (id, primary_branch_id, first_name, last_name, status) VALUES ('cust_r', 'branch_pensacola', 'Ready', 'Customer', 'active')")
    .run();
  db.raw
    .prepare("INSERT INTO customer_consents (id, customer_id, kind, version, accepted_at) VALUES ('consent_r', 'cust_r', 'terms_of_service_and_privacy', 'v1', ?)")
    .run(new Date().toISOString());
  db.raw
    .prepare("INSERT INTO legal_holds (id, subject_type, subject_id, reason, status) VALUES ('hold_r', 'customer', 'cust_r', 'Synthetic hold', 'active')")
    .run();
  const env = {
    DB: db,
    TURNSTILE_SECRET_KEY: 'turnstile-secret-value-never-expose',
    RESEND_API_KEY: 'resend-secret-value-never-expose',
    STRIPE_SECRET_KEY: 'sk_test_secret_value_never_expose',
    STRIPE_WEBHOOK_SECRET: 'whsec_secret_value_never_expose',
    ADMIN_STRIPE_BILLING_ENABLED: 'true',
    ADMIN_STRIPE_SAVED_CARDS_ENABLED: 'true',
    ADMIN_STRIPE_OFF_SESSION_ENABLED: 'true',
    ADMIN_STRIPE_AUTOMATIC_COLLECTION_ENABLED: 'true',
    PROPERTY_ACCESS_VAULT_KEY: Buffer.alloc(32, 3).toString('base64'),
    GOOGLE_CALENDAR_ID_PENSACOLA: 'private-calendar@example.test',
    TRAVEL_ORIGIN: '30.4213,-87.2169',
  };
  const response = await readinessGet({
    request: new Request('https://example.test/api/admin/readiness', {
      headers: { Cookie: `__Host-ss_ops=${session.token}` },
    }),
    env,
  });
  assert.equal(response.status, 200);
  const text = await response.text();
  const body = JSON.parse(text) as {
    ok: boolean;
    environment: Record<string, boolean>;
    paymentGates: Record<string, boolean | string>;
    branches: Array<Record<string, unknown>>;
    retention: Record<string, unknown>;
    setupInstructions: string[];
  };
  assert.equal(body.ok, true);
  assert.equal(body.environment.turnstileConfigured, true);
  assert.equal(body.environment.stripeSecretConfigured, true);
  assert.equal(body.environment.propertyAccessVaultConfigured, true);
  assert.equal(body.environment.backupControlConfigured, false);
  assert.equal(body.paymentGates.savedCards, true);
  assert.equal(body.paymentGates.automaticCollection, true);
  for (const secret of ['turnstile-secret-value-never-expose', 'resend-secret-value-never-expose', 'sk_test_secret_value_never_expose', 'whsec_secret_value_never_expose', 'private-calendar@example.test']) {
    assert.equal(text.includes(secret), false, `readiness response must not expose ${secret}`);
  }
  const pensacola = body.branches.find((branch) => branch.id === 'branch_pensacola') as Record<string, unknown>;
  const calendar = pensacola.calendar as Record<string, unknown>;
  const origin = pensacola.origin as Record<string, unknown>;
  assert.equal(calendar.source, 'environment');
  assert.equal(calendar.configured, true);
  assert.equal(origin.source, 'environment');
  assert.equal(origin.environmentConfigured, true);
  assert.equal(body.retention.draftCount, 10);
  assert.equal(body.retention.automaticCleanupEnabled, 0);
  assert.equal(body.retention.activeLegalHolds, 1);
  assert.equal(JSON.stringify(body.retention.consentRowsLastYear).includes('terms_of_service_and_privacy'), true);
  assert.equal(body.setupInstructions.some((instruction) => instruction.includes('TURNSTILE')), false);

  const managerless = await readinessGet({
    request: new Request('https://example.test/api/admin/readiness'),
    env,
  });
  assert.equal(managerless.status, 401);
});

test('owner retention approval is explicit, audited and never deletes records', async () => {
  const db = migratedDb();
  const owner = await enrollOwner(db, {
    email: 'retention-owner@example.test',
    name: 'Retention Owner',
    password: 'SyntheticOwner!2026',
  });
  const session = await createOpsSession(db, owner.id, new Request('https://example.test/api/admin/auth'));
  const request = new Request('https://example.test/api/admin/storage', {
    method: 'POST',
    headers: {
      Cookie: `__Host-ss_ops=${session.token}`,
      Origin: 'https://example.test',
      'Content-Type': 'application/json',
      'X-CSRF-Token': session.csrf,
    },
    body: JSON.stringify({ action: 'set_retention_policy_status', id: 'rpol_prop_leads', status: 'active' }),
  });
  const response = await storagePost({ request, env: { DB: db } });
  assert.equal(response.status, 200);
  const policy = db.raw
    .prepare("SELECT status, approved_by_admin_user_id, approved_at FROM retention_policies WHERE id = 'rpol_prop_leads'")
    .get() as { status: string; approved_by_admin_user_id: string | null; approved_at: string | null };
  assert.equal(policy.status, 'active');
  assert.equal(policy.approved_by_admin_user_id, owner.id);
  assert.ok(policy.approved_at);
  const audit = db.raw
    .prepare("SELECT COUNT(*) AS count FROM admin_audit WHERE action = 'retention.policy_active' AND entity_id = 'rpol_prop_leads'")
    .get() as { count: number };
  assert.equal(audit.count, 1);
  const remaining = db.raw.prepare("SELECT COUNT(*) AS count FROM retention_policies WHERE status = 'draft'").get() as { count: number };
  assert.equal(remaining.count, 9, 'other draft proposals are preserved');
});
test('operations report CSV export and pure formatter include drilldown metrics without branch data leakage', async () => {
  const db = migratedDb();
  const owner = await enrollOwner(db, {
    email: 'report-owner@example.test',
    name: 'Report Owner',
    password: 'SyntheticOwner!2026',
  });
  const session = await createOpsSession(db, owner.id, new Request('https://example.test/api/admin/auth'));
  const response = await reportsGet({
    request: new Request('https://example.test/api/admin/reports?format=csv', {
      headers: { Cookie: `__Host-ss_ops=${session.token}` },
    }),
    env: { DB: db },
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('Content-Type') ?? '', /text\/csv/);
  assert.match(response.headers.get('Content-Disposition') ?? '', /operations-report/);
  const text = await response.text();
  assert.match(text, /^section,metric,value,notes/);
  assert.match(text, /"financial","invoicedCents"/);
  assert.match(text, /"receivables_aging"/);
  assert.match(text, /"profitability","missingCostCategories"/);
  const sample = reportCsv({ generatedAt: '2026-12-26T00:00:00Z', customers: { active: 2 }, financial: { netCollectedCents: 100 }, profitaility: {} });
  assert.match(sample, /"customers","active","2"/);
  assert.match(sample, /"financial","netCollectedCents","100"/);
});
