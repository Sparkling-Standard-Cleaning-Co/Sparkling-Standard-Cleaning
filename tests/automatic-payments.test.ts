import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import type { D1Database, D1PreparedStatement, D1Result } from '../src/lib/admin/d1.ts';
import {
  createOpsSession,
  enrollOwner,
  readOpsActor,
  type AdminActor,
} from '../src/lib/admin/operations.ts';
import { addProperty, createCustomer } from '../src/lib/admin/crm.ts';
import { createInvoice, getInvoice, recordPayment } from '../src/lib/admin/billing.ts';
import {
  createPaymentAuthorization,
  signPaymentAuthorization,
} from '../src/lib/admin/payment-authorization.ts';
import { applyInvoiceCheckoutPayment } from '../src/lib/admin/stripe-reconcile.ts';
import {
  loadAutomaticPaymentState,
  setAutomaticPaymentsEnabled,
} from '../src/lib/admin/automatic-payments.ts';
import {
  chargeInvoiceWithAuthorization,
  collectAuthorizedInvoiceAutomatically,
} from '../src/lib/admin/card-charges.ts';
import { createRecurring } from '../src/lib/admin/scheduling.ts';
import { onRequestPost as paymentAuthorizationsPost } from '../functions/api/admin/payment-authorizations.ts';
import { onRequestGet as customersGet } from '../functions/api/admin/customers.ts';
import { onRequestPost as stripeWebhookPost } from '../functions/api/stripe-webhook.ts';

class SqlStatement implements D1PreparedStatement {
  protected values: unknown[] = [];
  protected db: DatabaseSync;
  protected sql: string;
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
    return {
      success: true,
      results: this.db.prepare(this.sql).all(...(this.values as never[])) as T[],
    };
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

function todayCentral(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Chicago',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

function migratedDb(): TestD1 {
  const db = new TestD1();
  db.raw.exec('PRAGMA foreign_keys = ON');
  for (const file of fs.readdirSync('migrations').filter((name) => name.endsWith('.sql')).sort()) {
    db.raw.exec(fs.readFileSync(path.join('migrations', file), 'utf8'));
  }
  return db;
}

function request(cookie = '', csrf = ''): Request {
  return new Request('https://example.test/api/admin/payment-authorizations', {
    headers: {
      ...(cookie ? { Cookie: cookie } : {}),
      ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
      'Content-Type': 'application/json',
    },
  });
}

interface Fixture {
  db: TestD1;
  actor: AdminActor;
  session: { token: string; csrf: string };
  ownerId: string;
  customerId: string;
  propertyId: string;
  branchId: string;
  planId: string;
}

async function fixture(): Promise<Fixture> {
  const db = migratedDb();
  const owner = await enrollOwner(db, {
    email: `autopay-${crypto.randomUUID()}@example.test`,
    name: 'Synthetic Owner',
    password: 'SyntheticOwner!2026',
  });
  const session = await createOpsSession(db, owner.id, request());
  const actor = await readOpsActor(db, request(`ss_ops=${session.token}`));
  assert.ok(actor);
  const customer = await createCustomer(db, actor, {
    firstName: 'Synthetic',
    lastName: 'Payer',
    email: `payer-${crypto.randomUUID()}@example.test`,
    addressLine1: '100 Synthetic Street',
    city: 'Pensacola',
    state: 'FL',
    postalCode: '32502',
  });
  const property = db.raw
    .prepare('SELECT id, branch_id FROM properties WHERE customer_id = ? LIMIT 1')
    .get(customer.id) as { id: string; branch_id: string | null };
  const branchId = property.branch_id ?? 'branch_pensacola';
  db.raw
    .prepare('UPDATE customers SET stripe_customer_id = ?, primary_branch_id = ? WHERE id = ?')
    .run('cus_synthetic_autopay', branchId, customer.id);
  db.raw
    .prepare(
      `INSERT OR IGNORE INTO team_members
       (id, branch_id, display_name, email, status, is_bookable, booking_resource_id, is_solo, is_lead)
       VALUES ('team_family', ?, 'Family Cleaner', 'family@example.test', 'active', 1, 'family-cleaner', 0, 1)`,
    )
    .run(branchId);
  const planId = `rec_${crypto.randomUUID()}`;
  const planStart = addDays(todayCentral(), -30);
  db.raw
    .prepare(
      `INSERT INTO recurring_plans
       (id, customer_id, property_id, branch_id, service_code, frequency, status,
        ongoing_price_cents, start_date, next_visit_date, terms_version, window, start_time,
        duration_minutes, crew_size, first_duration_minutes)
       VALUES (?, ?, ?, ?, 'residential-cleaning', 'weekly', 'active', 15000, ?, ?, 'test.v1',
               'morning', '08:30', 120, 1, 120)`,
    )
    .run(planId, customer.id, property.id, branchId, planStart, planStart);
  return {
    db,
    actor: actor!,
    session,
    ownerId: owner.id,
    customerId: customer.id,
    propertyId: property.id,
    branchId,
    planId,
  };
}

async function grantSavedAuthorization(
  base: Fixture,
  options: {
    propertyId?: string | null;
    serviceCode?: string;
    amountCents?: number;
    maxAmountCents?: number;
    stripeCustomerId?: string;
    methodStatus?: 'active' | 'revoked';
    withMethod?: boolean;
    authorizationKind?: 'one_time' | 'recurring';
    frequency?: string;
    expiresAt?: string;
    collectionTiming?: 'before_service' | 'after_service' | 'on_billing_date';
  } = {},
): Promise<{ authorizationId: string; savedMethodId: string | null }> {
  const authorizationKind = options.authorizationKind ?? 'recurring';
  const created = await createPaymentAuthorization(base.db, base.actor, {
    customerId: base.customerId,
    ...(options.propertyId === null
      ? {}
      : { propertyId: options.propertyId ?? base.propertyId }),
    serviceCode: options.serviceCode ?? 'residential-cleaning',
    amountCents: options.amountCents ?? 15000,
    maxAmountCents: options.maxAmountCents ?? 20000,
    chargeAfterService: true,
    authorizationKind,
    ...(authorizationKind === 'recurring'
      ? { frequency: options.frequency ?? 'weekly' }
      : {}),
    ...(authorizationKind === 'recurring'
      ? { expiresAt: options.expiresAt ?? new Date(Date.now() + 30 * 86_400_000).toISOString() }
      : {}),
    ...(authorizationKind === 'recurring'
      ? {
          recurringPlanId: base.planId,
          firstChargeDate: todayCentral(),
        }
      : {}),
    ...(options.collectionTiming ? { collectionTiming: options.collectionTiming } : {}),
  });
  await signPaymentAuthorization(
    base.db,
    created.token,
    { signerName: 'Synthetic Payer', consent: true },
    new Request('https://example.test/payment-authorization', {
      headers: { 'CF-Connecting-IP': '203.0.113.5', 'User-Agent': 'Synthetic Test' },
    }),
  );
  let savedMethodId: string | null = null;
  if (options.withMethod !== false) {
    savedMethodId = `spm_${crypto.randomUUID()}`;
    base.db.raw
      .prepare(
        `INSERT INTO saved_payment_methods
         (id, customer_id, stripe_customer_id, stripe_payment_method_id, brand, last4,
          exp_month, exp_year, is_default, status)
         VALUES (?, ?, ?, ?, 'visa', '4242', 12, 2030, 1, ?)`,
      )
      .run(
        savedMethodId,
        base.customerId,
        options.stripeCustomerId ?? 'cus_synthetic_autopay',
        `pm_${crypto.randomUUID()}`,
        options.methodStatus ?? 'active',
      );
  }
  base.db.raw
    .prepare(
      "UPDATE payment_authorizations SET status = 'active', saved_payment_method_id = ? WHERE id = ?",
    )
    .run(savedMethodId, created.id);
  return { authorizationId: created.id, savedMethodId };
}

async function makeInvoice(
  base: Fixture,
  options: {
    amountCents?: number;
    serviceCode?: string;
    propertyId?: string | null;
    serviceDate?: string;
  } = {},
): Promise<{ id: string; number: string }> {
  const propertyId = options.propertyId ?? base.propertyId;
  const serviceDate = options.serviceDate ?? todayCentral();
  const appointmentId = `appt_${crypto.randomUUID()}`;
  const start = new Date(`${serviceDate}T15:00:00.000Z`);
  const end = new Date(start.getTime() + 120 * 60_000);
  base.db.raw
    .prepare(
      `INSERT INTO appointments
       (id, branch_id, customer_id, property_id, recurring_plan_id, status, start_at, end_at,
        timezone, duration_minutes, crew_size, source, reference, notes)
       VALUES (?, ?, ?, ?, ?, 'completed', ?, ?, 'America/Chicago', 120, 1, 'test', ?, '')`,
    )
    .run(
      appointmentId,
      base.branchId,
      base.customerId,
      propertyId,
      base.planId,
      start.toISOString(),
      end.toISOString(),
      `TEST-${crypto.randomUUID()}`,
    );
  return createInvoice(base.db, base.actor, {
    customerId: base.customerId,
    ...(options.propertyId === null ? {} : { propertyId }),
    appointmentId,
    serviceCode: options.serviceCode ?? 'residential-cleaning',
    serviceDate,
    lines: [
      {
        kind: 'service',
        description: 'Recurring residential cleaning',
        quantity: 1,
        unitAmountCents: options.amountCents ?? 15000,
        totalCents: options.amountCents ?? 15000,
      },
    ],
  });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

async function withFetch<T>(
  handler: (url: string, init: RequestInit | undefined, callNumber: number) => Promise<Response>,
  run: (calls: Array<{ url: string; init: RequestInit | undefined }>) => Promise<T>,
): Promise<T> {
  const original = globalThis.fetch;
  const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return handler(String(input), init, calls.length);
  }) as typeof fetch;
  try {
    return await run(calls);
  } finally {
    globalThis.fetch = original;
  }
}

const STRIPE_ENV = {
  STRIPE_SECRET_KEY: 'sk_test_synthetic',
  ADMIN_STRIPE_OFF_SESSION_ENABLED: 'true',
  ADMIN_STRIPE_AUTOMATIC_COLLECTION_ENABLED: 'true',
};

async function countRows(db: TestD1, table: string, where = '1 = 1', ...bind: unknown[]): Promise<number> {
  const row = db.raw
    .prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`)
    .get(...(bind as never[])) as { n: number };
  return Number(row?.n ?? 0);
}

test('P01/P02/P08/P09 - enabling automatic payments persists readiness and never initiates a charge or collection', async () => {
  const base = await fixture();
  const { authorizationId } = await grantSavedAuthorization(base);
  const invoice = await makeInvoice(base);
  await withFetch(
    async () => {
      throw new Error('No provider call is allowed while enabling automatic payments.');
    },
    async (calls) => {
      const enabled = await setAutomaticPaymentsEnabled(base.db, base.actor, base.customerId, true);
      assert.equal(calls.length, 0);
      assert.equal(enabled.enabled, true);
      assert.equal(enabled.authorizationStatus, 'verified');
      assert.equal(enabled.paymentMethodStatus, 'available');
      assert.equal(enabled.ready, true);
      assert.equal(enabled.authorization?.id, authorizationId);
      assert.equal(enabled.paymentMethod?.brand, 'visa');
      assert.equal(enabled.paymentMethod?.last4, '4242');
      assert.equal(enabled.scope?.serviceCode, 'residential-cleaning');
      assert.equal(enabled.scope?.maxAmountCents, 20000);
      assert.equal(enabled.outstandingInvoices.count, 1);
      assert.equal(enabled.outstandingInvoices.balanceCents, 15000);
    },
  );
  const reloaded = await loadAutomaticPaymentState(base.db, base.customerId);
  assert.equal(reloaded.enabled, true);
  assert.equal(reloaded.enabledBy, base.actor.id);
  assert.ok(reloaded.enabledAt);
  assert.equal(await countRows(base.db, 'payments'), 0, 'enabling never creates a payment');
  const detail = await getInvoice(base.db, base.actor, invoice.id);
  assert.equal(detail?.invoice.status, 'open');
  assert.equal(detail?.invoice.balance_cents, 15000, 'existing outstanding invoices are not collected');
  const audit = base.db.raw
    .prepare("SELECT action, entity_id, detail_json FROM admin_audit WHERE action = 'customer.automatic_payments_enabled'")
    .get() as { action: string; entity_id: string; detail_json: string };
  assert.equal(audit.entity_id, base.customerId);
  assert.match(audit.detail_json, /previous=off;new=on/);
});

test('P03/P04/P17 - disabling persists, blocks off-session collection before submission, and preserves manual payments', async () => {
  const base = await fixture();
  const { authorizationId, savedMethodId } = await grantSavedAuthorization(base);
  const plan = await createRecurring(base.db, base.actor, {
    customerId: base.customerId,
    propertyId: base.propertyId,
    frequency: 'weekly',
    startDate: '2027-01-08',
    window: 'morning',
    startTime: '08:30',
    durationMinutes: 120,
    crewSize: 1,
    ongoingPrice: 200,
  });
  const invoice = await makeInvoice(base);
  await setAutomaticPaymentsEnabled(base.db, base.actor, base.customerId, true);
  const disabled = await setAutomaticPaymentsEnabled(base.db, base.actor, base.customerId, false);
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.disabledBy, base.actor.id);
  await withFetch(
    async () => {
      throw new Error('A disabled preference must not submit a payment.');
    },
    async (calls) => {
      await assert.rejects(
        () =>
          collectAuthorizedInvoiceAutomatically(
            base.db,
            invoice.id,
            authorizationId,
            STRIPE_ENV,
          ),
        (error: { code?: string }) => error.code === 'automatic_payments_disabled',
      );
      assert.equal(calls.length, 0);
    },
  );
  assert.equal(
    (base.db.raw.prepare('SELECT status FROM saved_payment_methods WHERE id = ?').get(savedMethodId) as { status: string }).status,
    'active',
    'disabling does not delete the saved payment method',
  );
  assert.equal(
    (base.db.raw.prepare('SELECT status FROM payment_authorizations WHERE id = ?').get(authorizationId) as { status: string }).status,
    'active',
    'disabling is not revocation of the underlying authorization',
  );
  assert.equal(
    (base.db.raw.prepare('SELECT status FROM recurring_plans WHERE id = ?').get(plan.id) as { status: string }).status,
    'active',
    'disabling does not cancel the recurring cleaning plan',
  );
  await recordPayment(base.db, base.actor, {
    invoiceId: invoice.id,
    provider: 'cash',
    amount: 150,
    idempotencyKey: `manual-after-disable-${crypto.randomUUID()}`,
  });
  const detail = await getInvoice(base.db, base.actor, invoice.id);
  assert.equal(detail?.invoice.status, 'paid', 'manual payments remain available while automatic payments are OFF');
  const audit = base.db.raw
    .prepare("SELECT detail_json FROM admin_audit WHERE action = 'customer.automatic_payments_disabled'")
    .get() as { detail_json: string };
  assert.match(audit.detail_json, /previous=on;new=off/);
});

test('P05/P06 - missing method, unverified, revoked, expired, used and mismatched authorizations prevent enablement', async () => {
  const unsigned = await fixture();
  const noAuth = await loadAutomaticPaymentState(unsigned.db, unsigned.customerId);
  assert.equal(noAuth.authorizationStatus, 'unverified');
  assert.equal(noAuth.paymentMethodStatus, 'missing');
  assert.equal(noAuth.ready, false);
  await assert.rejects(
    () => setAutomaticPaymentsEnabled(unsigned.db, unsigned.actor, unsigned.customerId, true),
    (error: { code?: string }) => error.code === 'verified_authorization_required',
  );
  const pending = await createPaymentAuthorization(unsigned.db, unsigned.actor, {
    customerId: unsigned.customerId,
    propertyId: unsigned.propertyId,
    serviceCode: 'residential-cleaning',
    amountCents: 15000,
    maxAmountCents: 20000,
    chargeAfterService: true,
  });
  const pendingState = await loadAutomaticPaymentState(unsigned.db, unsigned.customerId);
  assert.equal(pendingState.authorization?.id, pending.id);
  assert.equal(pendingState.authorizationStatus, 'unverified');
  await assert.rejects(
    () => setAutomaticPaymentsEnabled(unsigned.db, unsigned.actor, unsigned.customerId, true),
    (error: { code?: string }) => error.code === 'verified_authorization_required',
  );

  const revoked = await fixture();
  const revokedGrant = await grantSavedAuthorization(revoked);
  revoked.db.raw.prepare("UPDATE payment_authorizations SET status = 'revoked' WHERE id = ?").run(revokedGrant.authorizationId);
  const revokedState = await loadAutomaticPaymentState(revoked.db, revoked.customerId);
  assert.equal(revokedState.authorizationStatus, 'revoked');
  await assert.rejects(
    () => setAutomaticPaymentsEnabled(revoked.db, revoked.actor, revoked.customerId, true),
    (error: { code?: string }) => error.code === 'authorization_revoked',
  );
  revoked.db.raw.prepare("UPDATE payment_authorizations SET status = 'expired' WHERE id = ?").run(revokedGrant.authorizationId);
  await assert.rejects(
    () => setAutomaticPaymentsEnabled(revoked.db, revoked.actor, revoked.customerId, true),
    (error: { code?: string }) => error.code === 'authorization_expired',
  );
  revoked.db.raw.prepare("UPDATE payment_authorizations SET status = 'used' WHERE id = ?").run(revokedGrant.authorizationId);
  await assert.rejects(
    () => setAutomaticPaymentsEnabled(revoked.db, revoked.actor, revoked.customerId, true),
    (error: { code?: string }) => error.code === 'authorization_used',
  );

  const missingMethod = await fixture();
  await grantSavedAuthorization(missingMethod, { withMethod: false });
  const missingState = await loadAutomaticPaymentState(missingMethod.db, missingMethod.customerId);
  assert.equal(missingState.authorizationStatus, 'verified');
  assert.equal(missingState.paymentMethodStatus, 'missing');
  assert.equal(missingState.ready, false);
  await assert.rejects(
    () => setAutomaticPaymentsEnabled(missingMethod.db, missingMethod.actor, missingMethod.customerId, true),
    (error: { code?: string }) => error.code === 'payment_method_required',
  );

  const methodOnly = await fixture();
  methodOnly.db.raw
    .prepare(
      `INSERT INTO saved_payment_methods
       (id, customer_id, stripe_customer_id, stripe_payment_method_id, brand, last4,
        exp_month, exp_year, is_default, status)
       VALUES (?, ?, 'cus_synthetic_autopay', 'pm_unverified', 'mastercard', '4444', 11, 2029, 1, 'active')`,
    )
    .run(`spm_${crypto.randomUUID()}`, methodOnly.customerId);
  const methodOnlyState = await loadAutomaticPaymentState(methodOnly.db, methodOnly.customerId);
  assert.equal(methodOnlyState.authorizationStatus, 'unverified');
  assert.equal(methodOnlyState.paymentMethodStatus, 'available');
  assert.equal(methodOnlyState.ready, false);
  await assert.rejects(
    () => setAutomaticPaymentsEnabled(methodOnly.db, methodOnly.actor, methodOnly.customerId, true),
    (error: { code?: string }) => error.code === 'verified_authorization_required',
  );

  const mismatched = await fixture();
  await grantSavedAuthorization(mismatched, { stripeCustomerId: 'cus_someone_else' });
  const mismatchState = await loadAutomaticPaymentState(mismatched.db, mismatched.customerId);
  assert.equal(mismatchState.paymentMethodStatus, 'requires_action');
  assert.equal(mismatchState.ready, false);
  await assert.rejects(
    () => setAutomaticPaymentsEnabled(mismatched.db, mismatched.actor, mismatched.customerId, true),
    (error: { code?: string }) => error.code === 'authorization_payment_method_required',
  );
});

test('P07 - unauthorized roles and cross-branch administrators are denied while an authorized owner can toggle', async () => {
  const base = await fixture();
  await grantSavedAuthorization(base);
  const insertUser = (id: string, roleId: string, branchId: string, email: string) => {
    base.db.raw
      .prepare(
        `INSERT INTO admin_users (id, branch_id, role_id, email, password_hash, display_name, status)
         VALUES (?, ?, ?, ?, 'unused', 'Synthetic Admin', 'active')`,
      )
      .run(id, branchId, roleId, email);
  };
  insertUser('user_manager', 'manager', 'branch_pensacola', 'manager@example.test');
  insertUser('user_finance_tampa', 'finance', 'branch_tampa', 'finance-tampa@example.test');
  const managerSession = await createOpsSession(base.db, 'user_manager', request());
  const financeSession = await createOpsSession(base.db, 'user_finance_tampa', request());

  const payload = JSON.stringify({
    action: 'set_automatic_payments',
    customerId: base.customerId,
    enabled: true,
  });
  const deniedRole = await paymentAuthorizationsPost({
    request: new Request('https://example.test/api/admin/payment-authorizations', {
      method: 'POST',
      headers: {
        Cookie: `ss_ops=${managerSession.token}`,
        'X-CSRF-Token': managerSession.csrf,
        'Content-Type': 'application/json',
      },
      body: payload,
    }),
    env: { DB: base.db },
  } as never);
  assert.equal(deniedRole.status, 403);
  assert.equal(((await deniedRole.json()) as { error: string }).error, 'forbidden');

  const deniedBranch = await paymentAuthorizationsPost({
    request: new Request('https://example.test/api/admin/payment-authorizations', {
      method: 'POST',
      headers: {
        Cookie: `ss_ops=${financeSession.token}`,
        'X-CSRF-Token': financeSession.csrf,
        'Content-Type': 'application/json',
      },
      body: payload,
    }),
    env: { DB: base.db },
  } as never);
  assert.equal(deniedBranch.status, 403);
  assert.equal(((await deniedBranch.json()) as { error: string }).error, 'forbidden');
  assert.equal(await countRows(base.db, 'customer_payment_preferences'), 0);

  const allowed = await paymentAuthorizationsPost({
    request: new Request('https://example.test/api/admin/payment-authorizations', {
      method: 'POST',
      headers: {
        Cookie: `ss_ops=${base.session.token}`,
        'X-CSRF-Token': base.session.csrf,
        'Content-Type': 'application/json',
      },
      body: payload,
    }),
    env: { DB: base.db },
  } as never);
  assert.equal(allowed.status, 200);
  const body = (await allowed.json()) as {
    ok: boolean;
    automaticPayments: {
      enabled: boolean;
      offSessionEnabled: boolean;
      savedCardsEnabled: boolean;
      automaticCollectionEnabled: boolean;
    };
  };
  assert.equal(body.ok, true);
  assert.equal(body.automaticPayments.enabled, true);
  assert.equal(body.automaticPayments.offSessionEnabled, false);
  assert.equal(body.automaticPayments.savedCardsEnabled, false);
  assert.equal(body.automaticPayments.automaticCollectionEnabled, false);
  const detailResponse = await customersGet({
    request: new Request(
      `https://example.test/api/admin/customers?id=${encodeURIComponent(base.customerId)}`,
      { headers: { Cookie: `ss_ops=${base.session.token}` } },
    ),
    env: {
      DB: base.db,
      ADMIN_STRIPE_OFF_SESSION_ENABLED: 'false',
      ADMIN_STRIPE_SAVED_CARDS_ENABLED: 'true',
      ADMIN_STRIPE_AUTOMATIC_COLLECTION_ENABLED: 'true',
    },
  } as never);
  assert.equal(detailResponse.status, 200);
  const detail = (await detailResponse.json()) as {
    automaticPayments: {
      enabled: boolean;
      authorizationStatus: string;
      paymentMethodStatus: string;
      offSessionEnabled: boolean;
      savedCardsEnabled: boolean;
      automaticCollectionEnabled: boolean;
      scope: { serviceCode: string };
    };
  };
  assert.equal(detail.automaticPayments.enabled, true);
  assert.equal(detail.automaticPayments.authorizationStatus, 'verified');
  assert.equal(detail.automaticPayments.paymentMethodStatus, 'available');
  assert.equal(detail.automaticPayments.offSessionEnabled, false);
  assert.equal(detail.automaticPayments.savedCardsEnabled, true);
  assert.equal(detail.automaticPayments.automaticCollectionEnabled, true);
  assert.equal(detail.automaticPayments.scope.serviceCode, 'residential-cleaning');
});

test('P10/P11/P12 - a paid Deep Cleaning and its tip are never charged again and recurring charges stay tip-free', async () => {
  const base = await fixture();
  const { authorizationId } = await grantSavedAuthorization(base);
  await setAutomaticPaymentsEnabled(base.db, base.actor, base.customerId, true);
  const initial = await makeInvoice(base, { amountCents: 27200, serviceCode: 'deep' });
  await applyInvoiceCheckoutPayment(base.db, {
    id: 'cs_live_initial_deep',
    payment_intent: 'pi_initial_deep',
    customer: 'cus_synthetic_autopay',
    amount_total: 28700,
    metadata: {
      invoice_id: initial.id,
      checkout_kind: 'invoice_payment',
      service_amount_cents: '27200',
      tip_cents: '1500',
    },
  });
  await withFetch(
    async () => {
      throw new Error('A paid invoice must not be charged again.');
    },
    async (calls) => {
      await assert.rejects(
        () =>
          chargeInvoiceWithAuthorization(
            base.db,
            base.actor,
            initial.id,
            authorizationId,
            STRIPE_ENV,
          ),
        (error: { code?: string }) => error.code === 'invoice_paid',
      );
      assert.equal(calls.length, 0);
    },
  );
  const initialDetail = await getInvoice(base.db, base.actor, initial.id);
  assert.equal(initialDetail?.invoice.status, 'paid');
  assert.equal(await countRows(base.db, 'payments', 'invoice_id = ?', initial.id), 1);
  const initialPayment = base.db.raw
    .prepare('SELECT amount_cents, service_cents, tip_cents FROM payments WHERE invoice_id = ?')
    .get(initial.id) as { amount_cents: number; service_cents: number; tip_cents: number };
  assert.deepEqual({ ...initialPayment }, { amount_cents: 28700, service_cents: 27200, tip_cents: 1500 });

  const weekly = await makeInvoice(base, { amountCents: 20000, serviceCode: 'residential-cleaning' });
  await withFetch(
    async () => jsonResponse({ id: 'pi_weekly_1', status: 'succeeded' }),
    async (calls) => {
      const charged = await chargeInvoiceWithAuthorization(
        base.db,
        base.actor,
        weekly.id,
        authorizationId,
        STRIPE_ENV,
      );
      assert.equal(charged.status, 'succeeded');
      assert.equal(calls.length, 1);
    },
  );
  const weeklyPayment = base.db.raw
    .prepare('SELECT amount_cents, service_cents, tip_cents, status FROM payments WHERE invoice_id = ?')
    .get(weekly.id) as { amount_cents: number; service_cents: number; tip_cents: number; status: string };
  assert.deepEqual({ ...weeklyPayment }, {
    amount_cents: 20000,
    service_cents: 20000,
    tip_cents: 0,
    status: 'succeeded',
  });
  assert.equal(await countRows(base.db, 'invoices'), 2, 'no duplicate invoices were created');
  assert.equal(await countRows(base.db, 'payments'), 2, 'no duplicate charges were created');
});

test('P13/P14 - provider failure records an unpaid failed state and authentication-required remains actionable', async () => {
  const base = await fixture();
  const { authorizationId } = await grantSavedAuthorization(base);
  await setAutomaticPaymentsEnabled(base.db, base.actor, base.customerId, true);
  const invoice = await makeInvoice(base);
  await withFetch(
    async () =>
      jsonResponse(
        { error: { code: 'card_declined', message: 'Your card was declined.' } },
        402,
      ),
    async (calls) => {
      await assert.rejects(
        () =>
          chargeInvoiceWithAuthorization(
            base.db,
            base.actor,
            invoice.id,
            authorizationId,
            STRIPE_ENV,
          ),
        (error: { code?: string }) => error.code === 'card_declined',
      );
      assert.equal(calls.length, 1);
    },
  );
  const failedRow = base.db.raw
    .prepare('SELECT status, metadata_json FROM payments WHERE invoice_id = ?')
    .get(invoice.id) as { status: string; metadata_json: string };
  assert.equal(failedRow.status, 'failed');
  assert.match(failedRow.metadata_json, /card_declined/);
  const stillOpen = await getInvoice(base.db, base.actor, invoice.id);
  assert.equal(stillOpen?.invoice.status, 'open');
  assert.equal(stillOpen?.invoice.balance_cents, 15000);
  assert.equal(
    await countRows(base.db, 'admin_audit', "action = 'invoice.off_session_failed' AND entity_id = ?", invoice.id),
    1,
  );

  await withFetch(
    async () =>
      jsonResponse(
        {
          error: {
            code: 'authentication_required',
            payment_intent: { id: 'pi_auth_required', client_secret: 'cs_test_auth' },
          },
        },
        402,
      ),
    async (calls) => {
      const result = await chargeInvoiceWithAuthorization(
        base.db,
        base.actor,
        invoice.id,
        authorizationId,
        STRIPE_ENV,
      );
      assert.equal(result.status, 'requires_action');
      assert.equal(result.clientSecret, 'cs_test_auth');
      assert.equal(calls.length, 1);
    },
  );
  const actionRow = base.db.raw
    .prepare("SELECT id, status, stripe_payment_intent_id, metadata_json FROM payments WHERE invoice_id = ? AND status = 'pending' ORDER BY rowid DESC LIMIT 1")
    .get(invoice.id) as { id: string; status: string; stripe_payment_intent_id: string; metadata_json: string };
  assert.equal(actionRow.status, 'pending');
  assert.equal(actionRow.stripe_payment_intent_id, 'pi_auth_required');
  assert.match(actionRow.metadata_json, /requires_action/);
  const state = await loadAutomaticPaymentState(base.db, base.customerId);
  assert.equal(state.processingPayment?.providerStatus, 'requires_action');
  assert.equal(state.processingPayment?.invoiceId, invoice.id);
  const openAfterAction = await getInvoice(base.db, base.actor, invoice.id);
  assert.equal(openAfterAction?.invoice.status, 'open', 'the invoice remains unpaid until authentication completes');
  await withFetch(
    async () => {
      throw new Error('A pending requires_action attempt must not be resubmitted.');
    },
    async (calls) => {
      const repeated = await chargeInvoiceWithAuthorization(
        base.db,
        base.actor,
        invoice.id,
        authorizationId,
        STRIPE_ENV,
      );
      assert.equal(repeated.status, 'requires_action');
      assert.equal(calls.length, 0);
    },
  );
});

test('P15 - sequential and concurrent duplicate execution is idempotently protected', async () => {
  const base = await fixture();
  const { authorizationId } = await grantSavedAuthorization(base);
  await setAutomaticPaymentsEnabled(base.db, base.actor, base.customerId, true);
  const invoice = await makeInvoice(base);
  await withFetch(
    async () => jsonResponse({ id: 'pi_idem_seq', status: 'succeeded' }),
    async (calls) => {
      const first = await chargeInvoiceWithAuthorization(base.db, base.actor, invoice.id, authorizationId, STRIPE_ENV);
      const second = await chargeInvoiceWithAuthorization(base.db, base.actor, invoice.id, authorizationId, STRIPE_ENV);
      assert.equal(first.status, 'succeeded');
      assert.equal(second.status, 'succeeded');
      assert.equal(first.paymentId, second.paymentId);
      assert.equal(calls.length, 1);
    },
  );
  assert.equal(await countRows(base.db, 'payments', 'invoice_id = ?', invoice.id), 1);

  const concurrent = await fixture();
  const concurrentGrant = await grantSavedAuthorization(concurrent);
  await setAutomaticPaymentsEnabled(concurrent.db, concurrent.actor, concurrent.customerId, true);
  const concurrentInvoice = await makeInvoice(concurrent);
  await withFetch(
    async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return jsonResponse({ id: 'pi_idem_concurrent', status: 'succeeded' });
    },
    async (calls) => {
      await Promise.all([
        chargeInvoiceWithAuthorization(
          concurrent.db,
          concurrent.actor,
          concurrentInvoice.id,
          concurrentGrant.authorizationId,
          STRIPE_ENV,
        ),
        chargeInvoiceWithAuthorization(
          concurrent.db,
          concurrent.actor,
          concurrentInvoice.id,
          concurrentGrant.authorizationId,
          STRIPE_ENV,
        ),
      ]);
      assert.equal(calls.length, 1, 'concurrent calls submit only one provider charge');
    },
  );
  assert.equal(await countRows(concurrent.db, 'payments', 'invoice_id = ?', concurrentInvoice.id), 1);
  const paid = await getInvoice(concurrent.db, concurrent.actor, concurrentInvoice.id);
  assert.equal(paid?.invoice.status, 'paid');
});

function toHex(buffer: ArrayBuffer): string {
  return [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function signedWebhook(event: Record<string, unknown>, secret: string): Promise<Request> {
  const payload = JSON.stringify(event);
  const timestamp = Math.floor(Date.now() / 1000);
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const digest = toHex(
    await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${timestamp}.${payload}`)),
  );
  return new Request('https://example.test/api/stripe-webhook', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'stripe-signature': `t=${timestamp},v1=${digest}`,
    },
    body: payload,
  });
}

test('P16 - repeated and out-of-order webhook delivery cannot duplicate financial records', async () => {
  const base = await fixture();
  const { authorizationId } = await grantSavedAuthorization(base);
  await setAutomaticPaymentsEnabled(base.db, base.actor, base.customerId, true);
  const invoice = await makeInvoice(base);
  let paymentId = '';
  await withFetch(
    async () => jsonResponse({ id: 'pi_processing_1', status: 'processing' }),
    async () => {
      const result = await chargeInvoiceWithAuthorization(
        base.db,
        base.actor,
        invoice.id,
        authorizationId,
        STRIPE_ENV,
      );
      assert.equal(result.status, 'processing');
      paymentId = result.paymentId;
    },
  );
  const secret = 'whsec_off_session_test';
  const metadata = {
    source: 'off_session',
    payment_id: paymentId,
    invoice_id: invoice.id,
    authorization_id: authorizationId,
  };
  const send = async (type: string, status: string, eventId: string) => {
    const request = await signedWebhook(
      {
        id: eventId,
        type,
        data: { object: { id: 'pi_processing_1', status, metadata } },
      },
      secret,
    );
    return stripeWebhookPost({
      request,
      env: {
        DB: base.db,
        STRIPE_WEBHOOK_SECRET: secret,
        PUBLIC_SITE_URL: 'https://example.test',
      },
    } as never);
  };
  const failedEvent = await send('payment_intent.payment_failed', 'requires_payment_method', 'evt_failed_1');
  assert.equal(failedEvent.status, 200);
  assert.equal(
    (base.db.raw.prepare('SELECT status FROM payments WHERE id = ?').get(paymentId) as { status: string }).status,
    'failed',
  );
  assert.equal((await getInvoice(base.db, base.actor, invoice.id))?.invoice.status, 'open');

  const successEvent = await send('payment_intent.succeeded', 'succeeded', 'evt_success_1');
  assert.equal(successEvent.status, 200);
  assert.equal(
    (base.db.raw.prepare('SELECT status FROM payments WHERE id = ?').get(paymentId) as { status: string }).status,
    'succeeded',
  );
  assert.equal((await getInvoice(base.db, base.actor, invoice.id))?.invoice.status, 'paid');
  assert.equal(await countRows(base.db, 'payments', 'invoice_id = ?', invoice.id), 1);
  assert.equal(
    await countRows(base.db, 'admin_audit', "action = 'invoice.off_session_paid' AND entity_id = ?", invoice.id),
    1,
  );

  const duplicate = await send('payment_intent.succeeded', 'succeeded', 'evt_success_1');
  assert.equal(duplicate.status, 200);
  assert.equal(await countRows(base.db, 'payments', 'invoice_id = ?', invoice.id), 1);
  assert.equal(
    await countRows(base.db, 'admin_audit', "action = 'invoice.off_session_paid' AND entity_id = ?", invoice.id),
    1,
    'duplicate webhook delivery does not add a second payment or audit record',
  );

  const lateFailure = await send('payment_intent.payment_failed', 'requires_payment_method', 'evt_failed_late');
  assert.equal(lateFailure.status, 200);
  assert.equal(
    (base.db.raw.prepare('SELECT status FROM payments WHERE id = ?').get(paymentId) as { status: string }).status,
    'succeeded',
    'a late failure event cannot reverse a settled payment',
  );
});

test('P18/P19 - disabled preference is rechecked before retry submission and processing payments are represented without cancellation', async () => {
  const base = await fixture();
  const { authorizationId } = await grantSavedAuthorization(base);
  await setAutomaticPaymentsEnabled(base.db, base.actor, base.customerId, true);
  const invoice = await makeInvoice(base);
  await withFetch(
    async () => jsonResponse({ error: { code: 'card_declined' } }, 402),
    async (calls) => {
      await assert.rejects(
        () => chargeInvoiceWithAuthorization(base.db, base.actor, invoice.id, authorizationId, STRIPE_ENV),
        (error: { code?: string }) => error.code === 'card_declined',
      );
      assert.equal(calls.length, 1);
    },
  );
  await setAutomaticPaymentsEnabled(base.db, base.actor, base.customerId, false);
  await withFetch(
    async () => {
      throw new Error('A queued retry must recheck the disabled preference before submission.');
    },
    async (calls) => {
      await assert.rejects(
        () => collectAuthorizedInvoiceAutomatically(base.db, invoice.id, authorizationId, STRIPE_ENV),
        (error: { code?: string }) => error.code === 'automatic_payments_disabled',
      );
      assert.equal(calls.length, 0);
    },
  );
  assert.equal(await countRows(base.db, 'payments', 'invoice_id = ?', invoice.id), 1);

  const processing = await fixture();
  const processingGrant = await grantSavedAuthorization(processing);
  await setAutomaticPaymentsEnabled(processing.db, processing.actor, processing.customerId, true);
  const processingInvoice = await makeInvoice(processing);
  let processingPaymentId = '';
  await withFetch(
    async () => jsonResponse({ id: 'pi_already_processing', status: 'processing' }),
    async (calls) => {
      const result = await chargeInvoiceWithAuthorization(
        processing.db,
        processing.actor,
        processingInvoice.id,
        processingGrant.authorizationId,
        STRIPE_ENV,
      );
      assert.equal(result.status, 'processing');
      processingPaymentId = result.paymentId;
      assert.equal(calls.length, 1);
    },
  );
  const beforeDisable = await loadAutomaticPaymentState(processing.db, processing.customerId);
  assert.equal(beforeDisable.processingPayment?.id, processingPaymentId);
  assert.equal(beforeDisable.processingPayment?.providerStatus, 'processing');
  const disabled = await setAutomaticPaymentsEnabled(processing.db, processing.actor, processing.customerId, false);
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.processingPayment?.id, processingPaymentId, 'disabling does not hide or cancel the submitted payment');
  assert.equal(disabled.processingPayment?.providerStatus, 'processing');
  assert.equal(
    (processing.db.raw.prepare('SELECT status FROM payments WHERE id = ?').get(processingPaymentId) as { status: string }).status,
    'pending',
    'a processing payment remains pending until the provider settles it',
  );
  await withFetch(
    async () => {
      throw new Error('No new automatic attempt may be submitted after disabling.');
    },
    async (calls) => {
      await assert.rejects(
        () =>
          collectAuthorizedInvoiceAutomatically(
            processing.db,
            processingInvoice.id,
            processingGrant.authorizationId,
            STRIPE_ENV,
          ),
        (error: { code?: string }) => error.code === 'automatic_payments_disabled',
      );
      assert.equal(calls.length, 0);
    },
  );
});

test('P20 - authorization service and property scope prevents unrelated charges', async () => {
  const base = await fixture();
  const { authorizationId } = await grantSavedAuthorization(base, {
    serviceCode: 'residential-cleaning',
    propertyId: base.propertyId,
    maxAmountCents: 20000,
  });
  await setAutomaticPaymentsEnabled(base.db, base.actor, base.customerId, true);
  const unrelatedService = await makeInvoice(base, {
    serviceCode: 'deep',
    amountCents: 15000,
  });
  await withFetch(
    async () => {
      throw new Error('An unrelated service must not be charged.');
    },
    async (calls) => {
      await assert.rejects(
        () =>
          chargeInvoiceWithAuthorization(
            base.db,
            base.actor,
            unrelatedService.id,
            authorizationId,
            STRIPE_ENV,
          ),
        (error: { code?: string }) => error.code === 'authorization_service_mismatch',
      );
      assert.equal(calls.length, 0);
    },
  );
  assert.equal((await getInvoice(base.db, base.actor, unrelatedService.id))?.invoice.status, 'open');

  const otherProperty = await addProperty(base.db, base.actor, base.customerId, {
    label: 'Other property',
    line1: '200 Other Street',
    city: 'Pensacola',
    state: 'FL',
    postalCode: '32502',
  });
  const unrelatedProperty = await makeInvoice(base, {
    propertyId: otherProperty.id,
    serviceCode: 'residential-cleaning',
    amountCents: 15000,
  });
  await withFetch(
    async () => {
      throw new Error('An unrelated property must not be charged.');
    },
    async (calls) => {
      await assert.rejects(
        () =>
          chargeInvoiceWithAuthorization(
            base.db,
            base.actor,
            unrelatedProperty.id,
            authorizationId,
            STRIPE_ENV,
          ),
        (error: { code?: string }) => error.code === 'authorization_property_mismatch',
      );
      assert.equal(calls.length, 0);
    },
  );
  const unscoped = await createInvoice(base.db, base.actor, {
    customerId: base.customerId,
    propertyId: base.propertyId,
    serviceDate: todayCentral(),
    lines: [
      { kind: 'service', description: 'Unscoped service', quantity: 1, unitAmountCents: 15000, totalCents: 15000 },
    ],
  });
  await withFetch(
    async () => {
      throw new Error('An invoice without a service code must fail closed.');
    },
    async (calls) => {
      await assert.rejects(
        () =>
          chargeInvoiceWithAuthorization(
            base.db,
            base.actor,
            unscoped.id,
            authorizationId,
            STRIPE_ENV,
          ),
        (error: { code?: string }) => error.code === 'authorization_service_mismatch',
      );
      assert.equal(calls.length, 0);
    },
  );
});
