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
  revokePaymentAuthorization,
  signPaymentAuthorization,
} from '../src/lib/admin/payment-authorization.ts';
import { setAutomaticPaymentsEnabled } from '../src/lib/admin/automatic-payments.ts';
import {
  chargeCard,
  collectAuthorizedInvoiceAutomatically,
  previewCardCharge,
} from '../src/lib/admin/card-charges.ts';
import {
  createCustomerCardSetupSession,
  recordSavedCardSetup,
} from '../src/lib/admin/stripe-billing.ts';
import { loadBillingWorkspace } from '../src/lib/admin/billing-workspace.ts';
import {
  revokeSavedPaymentMethod,
  setDefaultSavedPaymentMethod,
} from '../src/lib/admin/payment-methods.ts';
import { createRecurring } from '../src/lib/admin/scheduling.ts';
import { syncRecurringPlan, type RecurringDependencies } from '../src/lib/admin/recurring-schedule.ts';
import { zonedTimeToUtc } from '../src/lib/booking/time.ts';
import { onRequestPost as paymentAuthorizationsPost } from '../functions/api/admin/payment-authorizations.ts';
import { onRequestPost as bookingsPost } from '../functions/api/admin/bookings.ts';
import { captureRecurringPlanAppointmentSnapshots } from '../src/lib/admin/recurring-addons.ts';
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

const PASSWORD = 'SyntheticOwner!2026';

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
    email: `billing-${crypto.randomUUID()}@example.test`,
    name: 'Billing Owner',
    password: PASSWORD,
  });
  const session = await createOpsSession(db, owner.id, request());
  const actor = await readOpsActor(db, request(`ss_ops=${session.token}`));
  assert.ok(actor);
  const customer = await createCustomer(db, actor, {
    firstName: 'Billing',
    lastName: 'Customer',
    email: `billing-customer-${crypto.randomUUID()}@example.test`,
    addressLine1: '100 Billing Way',
    city: 'Pensacola',
    state: 'FL',
    postalCode: '32502',
  });
  const property = db.raw
    .prepare('SELECT id, branch_id FROM properties WHERE customer_id = ? LIMIT 1')
    .get(customer.id) as { id: string; branch_id: string | null };
  const branchId = property.branch_id ?? 'branch_pensacola';
  db.raw
    .prepare(
      `UPDATE customers SET stripe_customer_id = ?, primary_branch_id = ? WHERE id = ?`,
    )
    .run('cus_billing_1', branchId, customer.id);
  db.raw
    .prepare(
      `UPDATE properties SET latitude = 30.4213, longitude = -87.2169, precision = 'exact'
       WHERE id = ?`,
    )
    .run(property.id);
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

async function addMethod(
  base: Fixture,
  options: {
    brand?: string;
    last4?: string;
    billingName?: string;
    isDefault?: boolean;
    status?: 'active' | 'revoked';
    stripeCustomerId?: string;
    expMonth?: number;
    expYear?: number;
  } = {},
): Promise<string> {
  const activeDefault = base.db.raw
    .prepare(
      "SELECT id FROM saved_payment_methods WHERE customer_id = ? AND status = 'active' AND is_default = 1 LIMIT 1",
    )
    .get(base.customerId) as { id?: string } | undefined;
  const isDefault =
    options.isDefault === undefined ? !activeDefault?.id : options.isDefault ? 1 : 0;
  const id = `spm_${crypto.randomUUID()}`;
  base.db.raw
    .prepare(
      `INSERT INTO saved_payment_methods
       (id, customer_id, stripe_customer_id, stripe_payment_method_id, brand, last4,
        exp_month, exp_year, billing_name, is_default, status, created_at, updated_at, revoked_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, NULL)`,
    )
    .run(
      id,
      base.customerId,
      options.stripeCustomerId ?? 'cus_billing_1',
      `pm_${crypto.randomUUID()}`,
      options.brand ?? 'visa',
      options.last4 ?? '4242',
      options.expMonth ?? 12,
      options.expYear ?? 2030,
      options.billingName ?? 'Billing Customer',
      isDefault ? 1 : 0,
      options.status ?? 'active',
    );
  return id;
}

async function createAuthorization(
  base: Fixture,
  options: {
    kind?: 'one_time' | 'recurring';
    frequency?: string;
    collectionTiming?: 'after_service' | 'before_service' | 'on_billing_date';
    amountCents?: number;
    maxAmountCents?: number;
    propertyId?: string | null;
    methodId?: string | null;
    serviceCode?: string;
    expiresAt?: string;
  } = {},
): Promise<{ authorizationId: string; methodId: string }> {
  const kind = options.kind ?? 'one_time';
  const timing = options.collectionTiming ?? 'after_service';
  let methodId = options.methodId ?? null;
  if (methodId === null) methodId = await addMethod(base);
  const expiresAt =
    options.expiresAt ??
    (kind === 'recurring' ? new Date(Date.now() + 30 * 86_400_000).toISOString() : undefined);
  const created = await createPaymentAuthorization(base.db, base.actor, {
    customerId: base.customerId,
    ...(options.propertyId === null
      ? {}
      : { propertyId: options.propertyId ?? base.propertyId }),
    serviceCode: options.serviceCode ?? 'residential-cleaning',
    amountCents: options.amountCents ?? 15000,
    maxAmountCents: options.maxAmountCents ?? 20000,
    chargeAfterService: timing === 'after_service',
    authorizationKind: kind,
    ...(kind === 'recurring' ? { frequency: options.frequency ?? 'weekly' } : {}),
    ...(kind === 'recurring'
      ? {
          recurringPlanId: base.planId,
          firstChargeDate: todayCentral(),
        }
      : {}),
    collectionTiming: timing,
    ...(expiresAt ? { expiresAt } : {}),
  });
  await signPaymentAuthorization(
    base.db,
    created.token,
    { signerName: 'Billing Customer', consent: true },
    new Request('https://example.test/payment-authorization', {
      headers: { 'CF-Connecting-IP': '203.0.113.9', 'User-Agent': 'Synthetic Test' },
    }),
  );
  base.db.raw
    .prepare(
      "UPDATE payment_authorizations SET status = 'active', saved_payment_method_id = ? WHERE id = ?",
    )
    .run(methodId, created.id);
  return { authorizationId: created.id, methodId };
}

async function createInvoiceFor(
  base: Fixture,
  options: {
    amountCents?: number;
    serviceCode?: string;
    serviceDate?: string;
    propertyId?: string;
    appointmentId?: string;
  } = {},
): Promise<{ id: string; number: string }> {
  const propertyId = options.propertyId ?? base.propertyId;
  const serviceDate = options.serviceDate ?? todayCentral();
  let appointmentId = options.appointmentId;
  if (!appointmentId) {
    appointmentId = `appt_${crypto.randomUUID()}`;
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
  }
  return createInvoice(base.db, base.actor, {
    customerId: base.customerId,
    propertyId,
    appointmentId,
    serviceCode: options.serviceCode ?? 'residential-cleaning',
    serviceDate,
    lines: [
      {
        kind: 'service',
        description: 'Residential cleaning service',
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
  ADMIN_STRIPE_SAVED_CARDS_ENABLED: 'true',
};

function countRows(db: TestD1, table: string, where = '1 = 1', ...bind: unknown[]): number {
  const row = db.raw
    .prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`)
    .get(...(bind as never[])) as { n: number };
  return Number(row?.n ?? 0);
}

function endpointRequest(actor: Fixture['session'], body: Record<string, unknown>): Request {
  return new Request('https://example.test/api/admin/payment-authorizations', {
    method: 'POST',
    headers: {
      Cookie: `ss_ops=${actor.token}`,
      'X-CSRF-Token': actor.csrf,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
}

test('B01 - billing workspace loads the correct billing profile and financial party', async () => {
  const base = await fixture();
  base.db.raw
    .prepare(
      `INSERT INTO financial_parties (id, branch_id, kind, display_name, email, email_normalized, stripe_customer_id, customer_id, created_at, updated_at)
       VALUES ('party_billing_1', ?, 'service_payer', 'Billing Customer', 'billing@example.test', 'billing@example.test', 'cus_billing_1', ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
    )
    .run(base.branchId, base.customerId);
  const workspace = await loadBillingWorkspace(base.db, base.customerId);
  assert.equal(workspace.profile.billingName, 'Billing Customer');
  assert.match(workspace.profile.billingEmail, /@example\.test$/);
  assert.match(workspace.profile.billingAddress, /100 Billing Way/);
  assert.equal(workspace.profile.financialParty?.id, 'party_billing_1');
  assert.equal(workspace.profile.financialParty?.stripeCustomerId, 'cus_billing_1');
  assert.equal(workspace.profile.stripeCustomerId, 'cus_billing_1');
});

test('B02/B04/B06 - multiple saved cards display distinct masked identifiers, default persists, and removal preserves history', async () => {
  const base = await fixture();
  const visaId = await addMethod(base, { brand: 'visa', last4: '1234', billingName: 'Billing Customer' });
  const mastercardId = await addMethod(base, { brand: 'mastercard', last4: '5678', billingName: 'Billing Customer' });
  let workspace = await loadBillingWorkspace(base.db, base.customerId);
  assert.equal(workspace.paymentMethods.length, 2);
  const visa = workspace.paymentMethods.find((method) => method.id === visaId);
  const mastercard = workspace.paymentMethods.find((method) => method.id === mastercardId);
  assert.equal(visa?.brand, 'visa');
  assert.equal(visa?.last4, '1234');
  assert.equal(visa?.isDefault, true);
  assert.equal(mastercard?.brand, 'mastercard');
  assert.equal(mastercard?.last4, '5678');
  assert.equal(mastercard?.isDefault, false);
  assert.equal(JSON.stringify(workspace.paymentMethods).includes('stripe_payment_method_id'), false);

  await setDefaultSavedPaymentMethod(base.db, base.actor, base.customerId, mastercardId);
  workspace = await loadBillingWorkspace(base.db, base.customerId);
  assert.equal(workspace.paymentMethods.filter((method) => method.isDefault).length, 1);
  assert.equal(workspace.paymentMethods.find((method) => method.id === mastercardId)?.isDefault, true);
  assert.equal(workspace.paymentMethods.find((method) => method.id === visaId)?.isDefault, false);

  const { authorizationId } = await createAuthorization(base, { methodId: mastercardId });
  const invoice = await createInvoiceFor(base);
  let paymentId = '';
  await withFetch(
    async () => jsonResponse({ id: 'pi_history_1', status: 'succeeded' }),
    async () => {
      const result = await chargeCard(
        base.db,
        base.actor,
        {
          customerId: base.customerId,
          paymentMethodId: mastercardId,
          authorizationId,
          mode: 'invoice',
          invoiceId: invoice.id,
          idempotencyKey: `b06-${crypto.randomUUID()}`,
        },
        STRIPE_ENV,
      );
      assert.equal(result.status, 'succeeded');
      paymentId = result.paymentId ?? '';
    },
  );
  const paymentBefore = base.db.raw
    .prepare('SELECT id, invoice_id, amount_cents, status, metadata_json FROM payments WHERE id = ?')
    .get(paymentId) as Record<string, unknown>;
  assert.match(String(paymentBefore.metadata_json), new RegExp(mastercardId));
  await revokeSavedPaymentMethod(base.db, base.actor, base.customerId, mastercardId);
  workspace = await loadBillingWorkspace(base.db, base.customerId);
  const removed = workspace.paymentMethods.find((method) => method.id === mastercardId);
  assert.equal(removed?.status, 'revoked');
  assert.equal(removed?.isDefault, false);
  const paymentAfter = base.db.raw
    .prepare('SELECT id, invoice_id, amount_cents, status, metadata_json FROM payments WHERE id = ?')
    .get(paymentId) as Record<string, unknown>;
  assert.deepEqual({ ...paymentAfter }, { ...paymentBefore });
  assert.equal((await getInvoice(base.db, base.actor, invoice.id))?.invoice.status, 'paid');
  assert.equal(countRows(base.db, 'payments', 'id = ?', paymentId), 1);
});

test('B03/B07 - secure card enrollment associates the right customer, stores no raw card data, and supports another card', async () => {
  const base = await fixture();
  let setupSessionId = '';
  await withFetch(
    async (url) => {
      if (url.includes('/customers')) return jsonResponse({ id: 'cus_billing_1' });
      if (url.includes('/checkout/sessions')) {
        setupSessionId = 'cs_setup_billing_1';
        return jsonResponse({ id: setupSessionId, url: 'https://checkout.stripe.test/setup/billing' });
      }
      return jsonResponse({}, 404);
    },
    async () => {
      const setup = await createCustomerCardSetupSession(
        base.db,
        base.actor,
        base.customerId,
        STRIPE_ENV,
      );
      assert.equal(setup.sessionId, 'cs_setup_billing_1');
      assert.match(setup.url, /checkout\.stripe\.test/);
      assert.ok(setup.enrollmentId);
    },
  );
  const rawPan = '4000000000009995';
  const rawCvc = '987';
  await withFetch(
    async (url) => {
      if (url.includes('/setup_intents/')) {
        return jsonResponse({ id: 'seti_billing_1', customer: 'cus_billing_1', payment_method: 'pm_billing_1' });
      }
      if (url.includes('/payment_methods/')) {
        return jsonResponse({
          id: 'pm_billing_1',
          type: 'card',
          customer: 'cus_billing_1',
          card: {
            brand: 'visa',
            last4: '4242',
            exp_month: 12,
            exp_year: 2030,
            number: rawPan,
            cvc: rawCvc,
          },
          billing_details: { name: 'Billing Cardholder' },
        });
      }
      return jsonResponse({}, 404);
    },
    async () => {
      const saved = await recordSavedCardSetup(
        base.db,
        {
          id: setupSessionId,
          customer: 'cus_billing_1',
          setup_intent: 'seti_billing_1',
          metadata: {
            checkout_kind: 'saved_card_setup',
            customer_id: base.customerId,
            enrollment_id: 'missing_enrollment_should_not_save',
          },
        },
        STRIPE_ENV,
      );
      assert.equal(saved.saved, false, 'an unknown enrollment must not save a card');
    },
  );
  const enrollment = base.db.raw
    .prepare('SELECT id FROM payment_method_enrollments WHERE customer_id = ? ORDER BY created_at DESC LIMIT 1')
    .get(base.customerId) as { id: string };
  let savedId = '';
  await withFetch(
    async (url) => {
      if (url.includes('/setup_intents/')) {
        return jsonResponse({ id: 'seti_billing_1', customer: 'cus_billing_1', payment_method: 'pm_billing_1' });
      }
      if (url.includes('/payment_methods/')) {
        return jsonResponse({
          id: 'pm_billing_1',
          type: 'card',
          customer: 'cus_billing_1',
          card: {
            brand: 'visa',
            last4: '4242',
            exp_month: 12,
            exp_year: 2030,
            number: rawPan,
            cvc: rawCvc,
          },
          billing_details: { name: 'Billing Cardholder' },
        });
      }
      return jsonResponse({}, 404);
    },
    async () => {
      const saved = await recordSavedCardSetup(
        base.db,
        {
          id: setupSessionId,
          customer: 'cus_billing_1',
          setup_intent: 'seti_billing_1',
          metadata: {
            checkout_kind: 'saved_card_setup',
            customer_id: base.customerId,
            enrollment_id: enrollment.id,
          },
        },
        STRIPE_ENV,
      );
      assert.equal(saved.saved, true);
      savedId = saved.savedPaymentMethodId ?? '';
    },
  );
  assert.ok(savedId);
  const method = base.db.raw
    .prepare('SELECT * FROM saved_payment_methods WHERE id = ?')
    .get(savedId) as Record<string, unknown>;
  assert.equal(method.customer_id, base.customerId);
  assert.equal(method.stripe_customer_id, 'cus_billing_1');
  assert.equal(method.brand, 'visa');
  assert.equal(method.last4, '4242');
  assert.equal(method.billing_name, 'Billing Cardholder');
  assert.equal(method.is_default, 1);
  const wholeDb = JSON.stringify(
    (base.db.raw.prepare('SELECT * FROM saved_payment_methods').all() as unknown[]),
  );
  assert.equal(wholeDb.includes(rawPan), false, 'raw PAN must never enter application persistence');
  assert.equal(wholeDb.includes('"cvc"'), false, 'CVV must never enter application persistence');
  const workspace = await loadBillingWorkspace(base.db, base.customerId);
  const exposed = JSON.stringify(workspace);
  assert.equal(exposed.includes('pm_billing_1'), false, 'provider payment method id is not sent to the workspace');
  assert.equal(exposed.includes('stripe_customer_id'), false);

  let secondSessionId = '';
  await withFetch(
    async (url) => {
      if (url.includes('/checkout/sessions')) {
        secondSessionId = 'cs_setup_billing_2';
        return jsonResponse({ id: secondSessionId, url: 'https://checkout.stripe.test/setup/billing-2' });
      }
      return jsonResponse({}, 404);
    },
    async () => {
      const secondSetup = await createCustomerCardSetupSession(
        base.db,
        base.actor,
        base.customerId,
        STRIPE_ENV,
      );
      assert.equal(secondSetup.sessionId, 'cs_setup_billing_2');
    },
  );
  const secondEnrollment = base.db.raw
    .prepare('SELECT id FROM payment_method_enrollments WHERE customer_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1')
    .get(base.customerId) as { id: string };
  await withFetch(
    async (url) => {
      if (url.includes('/setup_intents/')) {
        return jsonResponse({ id: 'seti_billing_2', customer: 'cus_billing_1', payment_method: 'pm_billing_2' });
      }
      if (url.includes('/payment_methods/')) {
        return jsonResponse({
          id: 'pm_billing_2',
          type: 'card',
          customer: 'cus_billing_1',
          card: { brand: 'mastercard', last4: '5678', exp_month: 11, exp_year: 2029 },
          billing_details: { name: 'Billing Customer' },
        });
      }
      return jsonResponse({}, 404);
    },
    async () => {
      const saved = await recordSavedCardSetup(
        base.db,
        {
          id: secondSessionId,
          customer: 'cus_billing_1',
          setup_intent: 'seti_billing_2',
          metadata: {
            checkout_kind: 'saved_card_setup',
            customer_id: base.customerId,
            enrollment_id: secondEnrollment.id,
          },
        },
        STRIPE_ENV,
      );
      assert.equal(saved.saved, true);
      assert.equal(saved.isDefault, false, 'a second card does not replace the default card');
    },
  );
  const finalWorkspace = await loadBillingWorkspace(base.db, base.customerId);
  assert.equal(finalWorkspace.paymentMethods.length, 2);
  assert.equal(finalWorkspace.paymentMethods.filter((method) => method.isDefault).length, 1);
});

test('B05 - another customer card can never be selected or charged', async () => {
  const base = await fixture();
  const other = await fixture();
  const otherMethod = await addMethod(other, { brand: 'mastercard', last4: '9999' });
  const { authorizationId } = await createAuthorization(base);
  const invoice = await createInvoiceFor(base);
  await withFetch(
    async () => {
      throw new Error('No provider call may occur for another customer card.');
    },
    async (calls) => {
      await assert.rejects(
        () =>
          previewCardCharge(base.db, base.actor, {
            customerId: base.customerId,
            paymentMethodId: otherMethod,
            authorizationId,
            mode: 'invoice',
            invoiceId: invoice.id,
          }),
        (error: { code?: string }) => error.code === 'payment_method_not_found',
      );
      await assert.rejects(
        () =>
          chargeCard(
            base.db,
            base.actor,
            {
              customerId: base.customerId,
              paymentMethodId: otherMethod,
              authorizationId,
              mode: 'invoice',
              invoiceId: invoice.id,
              idempotencyKey: `b05-${crypto.randomUUID()}`,
            },
            STRIPE_ENV,
          ),
        (error: { code?: string }) => error.code === 'payment_method_not_found',
      );
      assert.equal(calls.length, 0);
    },
  );
  assert.equal((await getInvoice(base.db, base.actor, invoice.id))?.invoice.status, 'open');
});

test('M01/M05 - authorized manual charge succeeds through the actual admin handler with correct provider payload', async () => {
  const base = await fixture();
  const { authorizationId, methodId } = await createAuthorization(base, { kind: 'one_time' });
  const invoice = await createInvoiceFor(base, { amountCents: 15000 });
  const previewResponse = await paymentAuthorizationsPost({
    request: endpointRequest(base.session, {
      action: 'preview_charge',
      customerId: base.customerId,
      paymentMethodId: methodId,
      authorizationId,
      mode: 'invoice',
      invoiceId: invoice.id,
    }),
    env: { DB: base.db, ...STRIPE_ENV },
  } as never);
  assert.equal(previewResponse.status, 200);
  const preview = (await previewResponse.json()) as { ok: boolean; preview: CardChargePreviewShape };
  assert.equal(preview.ok, true);
  assert.equal(preview.preview.permitted, true);
  assert.equal(preview.preview.paymentMethod.brand, 'visa');
  assert.equal(preview.preview.paymentMethod.last4, '4242');
  assert.equal(preview.preview.amounts.totalCents, 15000);
  assert.equal(preview.preview.invoice?.balanceCents, 15000);
  assert.equal(preview.preview.authorization.maxAmountCents, 20000);

  let providerForm: URLSearchParams | null = null;
  await withFetch(
    async (url, init) => {
      if (url.includes('/payment_intents')) {
        providerForm = new URLSearchParams(String(init?.body ?? ''));
        return jsonResponse({ id: 'pi_m01', status: 'succeeded' });
      }
      return jsonResponse({}, 404);
    },
    async (calls) => {
      const response = await paymentAuthorizationsPost({
        request: endpointRequest(base.session, {
          action: 'charge_card',
          customerId: base.customerId,
          paymentMethodId: methodId,
          authorizationId,
          mode: 'invoice',
          invoiceId: invoice.id,
          idempotencyKey: `m01-${crypto.randomUUID()}`,
          expectedTotalCents: 15000,
          password: PASSWORD,
        }),
        env: { DB: base.db, ...STRIPE_ENV, PUBLIC_SITE_URL: 'https://example.test' },
      } as never);
      assert.equal(response.status, 200);
      const body = (await response.json()) as { ok: boolean; charge: Record<string, unknown> };
      assert.equal(body.ok, true);
      assert.equal(body.charge.status, 'succeeded');
      assert.equal(body.charge.paymentId?.toString().startsWith('payment_'), true);
      assert.equal(calls.filter((call) => call.url.includes('/payment_intents')).length, 1);
    },
  );
  assert.ok(providerForm);
  assert.equal(providerForm?.get('amount'), '15000');
  assert.equal(providerForm?.get('currency'), 'usd');
  assert.equal(providerForm?.get('customer'), 'cus_billing_1');
  assert.equal(providerForm?.get('off_session'), 'true');
  assert.equal(providerForm?.get('confirm'), 'true');
  assert.equal(providerForm?.get('metadata[initiator]'), 'manual');
  assert.ok(providerForm?.get('metadata[payment_id]'));
  const paid = await getInvoice(base.db, base.actor, invoice.id);
  assert.equal(paid?.invoice.status, 'paid');
  assert.equal(paid?.invoice.balance_cents, 0);
  const payment = base.db.raw
    .prepare('SELECT status, amount_cents, service_cents, tip_cents, metadata_json FROM payments WHERE invoice_id = ?')
    .get(invoice.id) as { status: string; amount_cents: number; service_cents: number; tip_cents: number; metadata_json: string };
  assert.equal(payment.status, 'succeeded');
  assert.equal(payment.amount_cents, 15000);
  assert.equal(payment.service_cents, 15000);
  assert.equal(payment.tip_cents, 0);
  assert.match(payment.metadata_json, /"initiator":"manual"/);
  assert.equal(
    (base.db.raw.prepare('SELECT status FROM payment_authorizations WHERE id = ?').get(authorizationId) as { status: string }).status,
    'used',
  );
  assert.equal(countRows(base.db, 'admin_audit', "action = 'card_charge.succeeded'"), 1);
});

interface CardChargePreviewShape {
  permitted: boolean;
  reasons: string[];
  paymentMethod: { brand: string; last4: string };
  amounts: { totalCents: number; subtotalCents: number; taxCents: number };
  invoice: { balanceCents: number } | null;
  authorization: { maxAmountCents: number };
}

test('M02/M03 - custom amount creates an itemized invoice and does not mark an appointment completed', async () => {
  const base = await fixture();
  const appointmentId = `appt_${crypto.randomUUID()}`;
  const start = zonedTimeToUtc(new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10), '09:00', 'America/Chicago');
  base.db.raw
    .prepare(
      `INSERT INTO appointments
       (id, branch_id, customer_id, property_id, status, start_at, end_at, timezone, duration_minutes, crew_size, source, reference)
       VALUES (?, ?, ?, ?, 'pending', ?, ?, 'America/Chicago', 120, 1, 'manual', ?)`,
    )
    .run(
      appointmentId,
      base.branchId,
      base.customerId,
      base.propertyId,
      start.toISOString(),
      new Date(start.getTime() + 120 * 60_000).toISOString(),
      `APT-${crypto.randomUUID()}`,
    );
  const { authorizationId, methodId } = await createAuthorization(base, {
    collectionTiming: 'before_service',
    maxAmountCents: 20000,
  });
  let providerAmount = '';
  await withFetch(
    async (url, init) => {
      if (url.includes('/payment_intents')) {
        providerAmount = new URLSearchParams(String(init?.body ?? '')).get('amount') ?? '';
        return jsonResponse({ id: 'pi_m02', status: 'succeeded' });
      }
      return jsonResponse({}, 404);
    },
    async () => {
      const preview = await previewCardCharge(base.db, base.actor, {
        customerId: base.customerId,
        paymentMethodId: methodId,
        authorizationId,
        mode: 'new_charge',
        amountCents: 12345,
        taxCents: 456,
        taxLabel: 'Sales tax',
        description: 'Custom deep detail completed by owner',
        serviceCode: 'residential-cleaning',
        propertyId: base.propertyId,
        appointmentId,
        serviceDate: todayCentral(),
      });
      assert.equal(preview.permitted, true);
      assert.equal(preview.amounts.subtotalCents, 12345);
      assert.equal(preview.amounts.taxCents, 456);
      assert.equal(preview.amounts.totalCents, 12801);
      assert.equal(preview.willCreateInvoice, true);
      const result = await chargeCard(
        base.db,
        base.actor,
        {
          customerId: base.customerId,
          paymentMethodId: methodId,
          authorizationId,
          mode: 'new_charge',
          amountCents: 12345,
          taxCents: 456,
          taxLabel: 'Sales tax',
          description: 'Custom deep detail completed by owner',
          serviceCode: 'residential-cleaning',
          propertyId: base.propertyId,
          appointmentId,
          serviceDate: todayCentral(),
          expectedTotalCents: 12801,
          idempotencyKey: `m02-${crypto.randomUUID()}`,
        },
        STRIPE_ENV,
      );
      assert.equal(result.status, 'succeeded');
      assert.ok(result.invoiceId);
      assert.ok(result.invoiceNumber);
    },
  );
  assert.equal(providerAmount, '12801');
  const invoice = base.db.raw
    .prepare('SELECT * FROM invoices WHERE customer_id = ? ORDER BY created_at DESC LIMIT 1')
    .get(base.customerId) as Record<string, unknown>;
  assert.equal(Number(invoice.subtotal_cents), 12345);
  assert.equal(Number(invoice.tax_cents), 456);
  assert.equal(Number(invoice.total_cents), 12801);
  assert.equal(invoice.status, 'paid');
  assert.equal(Number(invoice.balance_cents), 0);
  assert.equal(invoice.service_label, 'Custom deep detail completed by owner');
  assert.equal(invoice.appointment_id, appointmentId);
  const lines = base.db.raw
    .prepare('SELECT kind, description, total_cents FROM invoice_lines WHERE invoice_id = ? ORDER BY sort_order')
    .all(invoice.id as string) as Array<{ kind: string; description: string; total_cents: number }>;
  assert.deepEqual(lines.map((line) => ({ ...line })), [
    { kind: 'service', description: 'Custom deep detail completed by owner', total_cents: 12345 },
    { kind: 'tax', description: 'Sales tax', total_cents: 456 },
  ]);
  assert.equal(
    (base.db.raw.prepare('SELECT status FROM appointments WHERE id = ?').get(appointmentId) as { status: string }).status,
    'pending',
    'a manual charge must never mark the appointment completed',
  );
  const payment = base.db.raw
    .prepare('SELECT amount_cents, service_cents, tip_cents, invoice_id FROM payments WHERE invoice_id = ?')
    .get(invoice.id as string) as { amount_cents: number; service_cents: number; tip_cents: number; invoice_id: string };
  assert.deepEqual({ ...payment }, { amount_cents: 12801, service_cents: 12801, tip_cents: 0, invoice_id: invoice.id });
});

test('M04/M05 - collecting an existing invoice always uses its authoritative remaining balance', async () => {
  const base = await fixture();
  const { authorizationId, methodId } = await createAuthorization(base, { kind: 'recurring' });
  const invoice = await createInvoiceFor(base, { amountCents: 20000 });
  await recordPayment(base.db, base.actor, {
    invoiceId: invoice.id,
    provider: 'cash',
    amount: 50,
    idempotencyKey: `m04-partial-${crypto.randomUUID()}`,
  });
  let providerAmount = '';
  await withFetch(
    async (url, init) => {
      if (url.includes('/payment_intents')) {
        providerAmount = new URLSearchParams(String(init?.body ?? '')).get('amount') ?? '';
        return jsonResponse({ id: 'pi_m04', status: 'succeeded' });
      }
      return jsonResponse({}, 404);
    },
    async () => {
      const preview = await previewCardCharge(base.db, base.actor, {
        customerId: base.customerId,
        paymentMethodId: methodId,
        authorizationId,
        mode: 'invoice',
        invoiceId: invoice.id,
        amountCents: 99999,
      });
      assert.equal(preview.permitted, true);
      assert.equal(preview.amounts.totalCents, 15000);
      assert.equal(preview.invoice?.balanceCents, 15000);
      const result = await chargeCard(
        base.db,
        base.actor,
        {
          customerId: base.customerId,
          paymentMethodId: methodId,
          authorizationId,
          mode: 'invoice',
          invoiceId: invoice.id,
          amountCents: 99999,
          expectedTotalCents: 15000,
          idempotencyKey: `m04-${crypto.randomUUID()}`,
        },
        STRIPE_ENV,
      );
      assert.equal(result.status, 'succeeded');
    },
  );
  assert.equal(providerAmount, '15000');
  const detail = await getInvoice(base.db, base.actor, invoice.id);
  assert.equal(detail?.invoice.status, 'paid');
  assert.equal(Number(detail?.invoice.total_cents), 20000);
  assert.equal(Number(detail?.invoice.amount_paid_cents), 20000);
  assert.equal(Number(detail?.invoice.balance_cents), 0);
  assert.equal(detail?.payments.length, 2);
});

test('M06 - over-limit, revoked, and cross-branch charges are rejected before any provider call', async () => {
  const base = await fixture();
  const { authorizationId, methodId } = await createAuthorization(base, {
    kind: 'recurring',
    amountCents: 9000,
    maxAmountCents: 10000,
  });
  const overLimit = await createInvoiceFor(base, { amountCents: 15000 });
  await withFetch(
    async () => {
      throw new Error('Over-limit charge must not reach the provider.');
    },
    async (calls) => {
      const preview = await previewCardCharge(base.db, base.actor, {
        customerId: base.customerId,
        paymentMethodId: methodId,
        authorizationId,
        mode: 'invoice',
        invoiceId: overLimit.id,
      });
      assert.equal(preview.permitted, false);
      assert.ok(preview.reasons.includes('authorization_amount_exceeded'));
      await assert.rejects(
        () =>
          chargeCard(
            base.db,
            base.actor,
            {
              customerId: base.customerId,
              paymentMethodId: methodId,
              authorizationId,
              mode: 'invoice',
              invoiceId: overLimit.id,
              idempotencyKey: `m06-over-${crypto.randomUUID()}`,
            },
            STRIPE_ENV,
          ),
        (error: { code?: string }) => error.code === 'authorization_amount_exceeded',
      );
      assert.equal(calls.length, 0);
    },
  );

  const affordable = await createInvoiceFor(base, { amountCents: 9000 });
  await revokePaymentAuthorization(base.db, base.actor, authorizationId, 'test revocation');
  await withFetch(
    async () => {
      throw new Error('Revoked authorization must not reach the provider.');
    },
    async (calls) => {
      const preview = await previewCardCharge(base.db, base.actor, {
        customerId: base.customerId,
        paymentMethodId: methodId,
        authorizationId,
        mode: 'invoice',
        invoiceId: affordable.id,
      });
      assert.equal(preview.permitted, false);
      assert.ok(preview.reasons.includes('authorization_revoked'));
      await assert.rejects(
        () =>
          chargeCard(
            base.db,
            base.actor,
            {
              customerId: base.customerId,
              paymentMethodId: methodId,
              authorizationId,
              mode: 'invoice',
              invoiceId: affordable.id,
              idempotencyKey: `m06-revoked-${crypto.randomUUID()}`,
            },
            STRIPE_ENV,
          ),
        (error: { code?: string }) => error.code === 'authorization_revoked',
      );
      assert.equal(calls.length, 0);
    },
  );

  const other = await fixture();
  const otherAuth = await createAuthorization(other);
  const otherInvoice = await createInvoiceFor(other);
  const crossBranch: AdminActor = {
    ...base.actor,
    id: 'finance_tampa',
    role: 'finance',
    branchId: 'branch_tampa',
    permissions: ['finance.write', 'finance.read', 'customer.read'],
  };
  await assert.rejects(
    () =>
      chargeCard(
        other.db,
        crossBranch,
        {
          customerId: other.customerId,
          paymentMethodId: otherAuth.methodId,
          authorizationId: otherAuth.authorizationId,
          mode: 'invoice',
          invoiceId: otherInvoice.id,
          idempotencyKey: `m06-branch-${crypto.randomUUID()}`,
        },
        STRIPE_ENV,
      ),
    (error: { code?: string }) => error.code === 'forbidden',
  );
});

test('M07 - duplicate new-charge submission reuses the request and creates one invoice and one charge', async () => {
  const base = await fixture();
  const { authorizationId, methodId } = await createAuthorization(base);
  const idempotencyKey = `m07-${crypto.randomUUID()}`;
  const input = {
    customerId: base.customerId,
    paymentMethodId: methodId,
    authorizationId,
    mode: 'new_charge' as const,
    amountCents: 10000,
    taxCents: 0,
    description: 'Duplicate-safe custom charge',
    serviceCode: 'residential-cleaning',
    propertyId: base.propertyId,
    serviceDate: todayCentral(),
    expectedTotalCents: 10000,
    idempotencyKey,
  };
  await withFetch(
    async () => jsonResponse({ id: 'pi_m07', status: 'succeeded' }),
    async (calls) => {
      const first = await chargeCard(base.db, base.actor, input, STRIPE_ENV);
      const second = await chargeCard(base.db, base.actor, input, STRIPE_ENV);
      assert.equal(first.status, 'succeeded');
      assert.equal(second.status, 'succeeded');
      assert.equal(first.requestId, second.requestId);
      assert.equal(first.paymentId, second.paymentId);
      assert.equal(calls.length, 1);
    },
  );
  assert.equal(countRows(base.db, 'invoices', 'customer_id = ?', base.customerId), 1);
  assert.equal(countRows(base.db, 'payments', 'customer_id = ?', base.customerId), 1);
  assert.equal(countRows(base.db, 'card_charge_requests', 'customer_id = ?', base.customerId), 1);
  await assert.rejects(
    () =>
      chargeCard(
        base.db,
        base.actor,
        { ...input, amountCents: 11000, expectedTotalCents: 11000 },
        STRIPE_ENV,
      ),
    (error: { code?: string }) => error.code === 'charge_idempotency_conflict',
  );
});

test('M08 - uncertain provider outcome is reconciled once and blocks blind retry', async () => {
  const base = await fixture();
  const { authorizationId, methodId } = await createAuthorization(base, { kind: 'recurring' });
  const invoice = await createInvoiceFor(base);
  const idempotencyKey = `m08-${crypto.randomUUID()}`;
  let requestId = '';
  let paymentId = '';
  await withFetch(
    async () => {
      throw new Error('network timeout');
    },
    async (calls) => {
      const result = await chargeCard(
        base.db,
        base.actor,
        {
          customerId: base.customerId,
          paymentMethodId: methodId,
          authorizationId,
          mode: 'invoice',
          invoiceId: invoice.id,
          expectedTotalCents: 15000,
          idempotencyKey,
        },
        STRIPE_ENV,
      );
      assert.equal(result.status, 'uncertain');
      assert.equal(result.errorCode, 'provider_unreachable');
      requestId = result.requestId ?? '';
      paymentId = result.paymentId ?? '';
      assert.equal(calls.length, 1);
    },
  );
  const payment = base.db.raw
    .prepare('SELECT status, metadata_json FROM payments WHERE id = ?')
    .get(paymentId) as { status: string; metadata_json: string };
  assert.equal(payment.status, 'pending');
  assert.match(payment.metadata_json, /"provider_status":"uncertain"/);
  const request = base.db.raw
    .prepare('SELECT status, error_code FROM card_charge_requests WHERE id = ?')
    .get(requestId) as { status: string; error_code: string };
  assert.equal(request.status, 'uncertain');
  assert.equal(request.error_code, 'provider_unreachable');
  assert.equal((await getInvoice(base.db, base.actor, invoice.id))?.invoice.status, 'open');

  await withFetch(
    async () => {
      throw new Error('Uncertain outcome must not be blindly resubmitted.');
    },
    async (calls) => {
      const replay = await chargeCard(
        base.db,
        base.actor,
        {
          customerId: base.customerId,
          paymentMethodId: methodId,
          authorizationId,
          mode: 'invoice',
          invoiceId: invoice.id,
          expectedTotalCents: 15000,
          idempotencyKey,
        },
        STRIPE_ENV,
      );
      assert.equal(replay.status, 'uncertain');
      assert.equal(replay.duplicate, true);
      await assert.rejects(
        () =>
          chargeCard(
            base.db,
            base.actor,
            {
              customerId: base.customerId,
              paymentMethodId: methodId,
              authorizationId,
              mode: 'invoice',
              invoiceId: invoice.id,
              idempotencyKey: `m08-new-${crypto.randomUUID()}`,
            },
            STRIPE_ENV,
          ),
        (error: { code?: string }) => error.code === 'payment_outcome_uncertain',
      );
      assert.equal(calls.length, 0);
    },
  );

  const secret = 'whsec_card_charge_test';
  const timestamp = Math.floor(Date.now() / 1000);
  const payload = JSON.stringify({
    id: 'evt_m08_success',
    type: 'payment_intent.succeeded',
    data: {
      object: {
        id: 'pi_m08_recovered',
        status: 'succeeded',
        metadata: {
          source: 'off_session',
          payment_id: paymentId,
          invoice_id: invoice.id,
          authorization_id: authorizationId,
          charge_request_id: requestId,
        },
      },
    },
  });
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const digest = [...new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${timestamp}.${payload}`)))]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
  const response = await stripeWebhookPost({
    request: new Request('https://example.test/api/stripe-webhook', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'stripe-signature': `t=${timestamp},v1=${digest}`,
      },
      body: payload,
    }),
    env: {
      DB: base.db,
      STRIPE_WEBHOOK_SECRET: secret,
      PUBLIC_SITE_URL: 'https://example.test',
    },
  } as never);
  assert.equal(response.status, 200);
  assert.equal((await getInvoice(base.db, base.actor, invoice.id))?.invoice.status, 'paid');
  assert.equal(
    (base.db.raw.prepare('SELECT status FROM card_charge_requests WHERE id = ?').get(requestId) as { status: string }).status,
    'succeeded',
  );
  assert.equal(
    (base.db.raw.prepare('SELECT status FROM payments WHERE id = ?').get(paymentId) as { status: string }).status,
    'succeeded',
  );
});

test('M09 - declined and authentication-required manual charges are reported honestly', async () => {
  const base = await fixture();
  const { authorizationId, methodId } = await createAuthorization(base, { kind: 'recurring' });
  const invoice = await createInvoiceFor(base);
  await withFetch(
    async () => jsonResponse({ error: { code: 'card_declined' } }, 402),
    async (calls) => {
      const declined = await chargeCard(
        base.db,
        base.actor,
        {
          customerId: base.customerId,
          paymentMethodId: methodId,
          authorizationId,
          mode: 'invoice',
          invoiceId: invoice.id,
          idempotencyKey: `m09-declined-${crypto.randomUUID()}`,
        },
        STRIPE_ENV,
      );
      assert.equal(declined.status, 'declined');
      assert.equal(declined.errorCode, 'card_declined');
      assert.equal(calls.length, 1);
    },
  );
  const declinedRequest = base.db.raw
    .prepare('SELECT status, error_code FROM card_charge_requests WHERE invoice_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1')
    .get(invoice.id) as { status: string; error_code: string };
  assert.equal(declinedRequest.status, 'declined');
  assert.equal(declinedRequest.error_code, 'card_declined');
  assert.equal((await getInvoice(base.db, base.actor, invoice.id))?.invoice.status, 'open');

  await withFetch(
    async () =>
      jsonResponse(
        {
          error: {
            code: 'authentication_required',
            payment_intent: { id: 'pi_m09_auth', client_secret: 'cs_m09_auth' },
          },
        },
        402,
      ),
    async (calls) => {
      const requiresAction = await chargeCard(
        base.db,
        base.actor,
        {
          customerId: base.customerId,
          paymentMethodId: methodId,
          authorizationId,
          mode: 'invoice',
          invoiceId: invoice.id,
          idempotencyKey: `m09-auth-${crypto.randomUUID()}`,
        },
        STRIPE_ENV,
      );
      assert.equal(requiresAction.status, 'requires_action');
      assert.equal(requiresAction.clientSecret, 'cs_m09_auth');
      assert.equal(calls.length, 1);
    },
  );
  const authRequest = base.db.raw
    .prepare('SELECT status FROM card_charge_requests WHERE invoice_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1')
    .get(invoice.id) as { status: string };
  assert.equal(authRequest.status, 'requires_action');
  assert.equal((await getInvoice(base.db, base.actor, invoice.id))?.invoice.status, 'open');
});

test('M10/R03 - automatic payments OFF does not block a separately authorized manual card charge', async () => {
  const base = await fixture();
  const { authorizationId, methodId } = await createAuthorization(base, { kind: 'recurring' });
  const manualInvoice = await createInvoiceFor(base);
  const automaticInvoice = await createInvoiceFor(base);
  await withFetch(
    async () => jsonResponse({ id: 'pi_m10', status: 'succeeded' }),
    async (calls) => {
      const manual = await chargeCard(
        base.db,
        base.actor,
        {
          customerId: base.customerId,
          paymentMethodId: methodId,
          authorizationId,
          mode: 'invoice',
          invoiceId: manualInvoice.id,
          idempotencyKey: `m10-manual-${crypto.randomUUID()}`,
        },
        STRIPE_ENV,
      );
      assert.equal(manual.status, 'succeeded');
      assert.equal(calls.length, 1);
      await assert.rejects(
        () => collectAuthorizedInvoiceAutomatically(base.db, automaticInvoice.id, authorizationId, STRIPE_ENV),
        (error: { code?: string }) => error.code === 'automatic_payments_disabled',
      );
      assert.equal(calls.length, 1, 'automatic initiation remains blocked while OFF');
    },
  );
  assert.equal((await getInvoice(base.db, base.actor, manualInvoice.id))?.invoice.status, 'paid');
  assert.equal((await getInvoice(base.db, base.actor, automaticInvoice.id))?.invoice.status, 'open');
});

test('R01 - recurring authorization is reusable while a one-time authorization is consumed once', async () => {
  const oneTime = await fixture();
  const single = await createAuthorization(oneTime, { kind: 'one_time' });
  const oneTimeAuto = await setAutomaticPaymentsEnabled(
    oneTime.db,
    oneTime.actor,
    oneTime.customerId,
    true,
  ).catch((error) => error);
  assert.equal(
    oneTimeAuto instanceof Error ? (oneTimeAuto as { code?: string }).code : 'unexpected',
    'recurring_authorization_required',
  );
  const firstSingleInvoice = await createInvoiceFor(oneTime);
  const secondSingleInvoice = await createInvoiceFor(oneTime);
  await withFetch(
    async () => jsonResponse({ id: 'pi_r01_single', status: 'succeeded' }),
    async (calls) => {
      const first = await chargeCard(
        oneTime.db,
        oneTime.actor,
        {
          customerId: oneTime.customerId,
          paymentMethodId: single.methodId,
          authorizationId: single.authorizationId,
          mode: 'invoice',
          invoiceId: firstSingleInvoice.id,
          idempotencyKey: `r01-single-1-${crypto.randomUUID()}`,
        },
        STRIPE_ENV,
      );
      assert.equal(first.status, 'succeeded');
      assert.equal(
        (oneTime.db.raw.prepare('SELECT status FROM payment_authorizations WHERE id = ?').get(single.authorizationId) as { status: string }).status,
        'used',
      );
      await assert.rejects(
        () =>
          chargeCard(
            oneTime.db,
            oneTime.actor,
            {
              customerId: oneTime.customerId,
              paymentMethodId: single.methodId,
              authorizationId: single.authorizationId,
              mode: 'invoice',
              invoiceId: secondSingleInvoice.id,
              idempotencyKey: `r01-single-2-${crypto.randomUUID()}`,
            },
            STRIPE_ENV,
          ),
        (error: { code?: string }) => error.code === 'authorization_used',
      );
      assert.equal(calls.length, 1);
    },
  );
  const recurring = await fixture();
  const reusable = await createAuthorization(recurring, { kind: 'recurring', frequency: 'weekly' });
  const todayDate = todayCentral();
  const earlierDate = addDays(todayCentral(), -14);
  const grantedEarlier = new Date(Date.now() - 20 * 86_400_000).toISOString();
  recurring.db.raw
    .prepare('UPDATE payment_authorizations SET first_charge_date = ?, signed_at = ? WHERE id = ?')
    .run(earlierDate, grantedEarlier, reusable.authorizationId);
  const firstRecurringInvoice = await createInvoiceFor(recurring, { serviceDate: earlierDate });
  const secondRecurringInvoice = await createInvoiceFor(recurring, { serviceDate: todayDate });
  await withFetch(
    async () => jsonResponse({ id: 'pi_r01_recurring', status: 'succeeded' }),
    async (calls) => {
      const first = await chargeCard(
        recurring.db,
        recurring.actor,
        {
          customerId: recurring.customerId,
          paymentMethodId: reusable.methodId,
          authorizationId: reusable.authorizationId,
          mode: 'invoice',
          invoiceId: firstRecurringInvoice.id,
          idempotencyKey: `r01-recurring-1-${crypto.randomUUID()}`,
        },
        STRIPE_ENV,
      );
      const second = await chargeCard(
        recurring.db,
        recurring.actor,
        {
          customerId: recurring.customerId,
          paymentMethodId: reusable.methodId,
          authorizationId: reusable.authorizationId,
          mode: 'invoice',
          invoiceId: secondRecurringInvoice.id,
          idempotencyKey: `r01-recurring-2-${crypto.randomUUID()}`,
        },
        STRIPE_ENV,
      );
      assert.equal(first.status, 'succeeded');
      assert.equal(second.status, 'succeeded');
      assert.equal(calls.length, 2);
      assert.equal(
        (recurring.db.raw.prepare('SELECT status FROM payment_authorizations WHERE id = ?').get(reusable.authorizationId) as { status: string }).status,
        'active',
      );
      const workspace = await loadBillingWorkspace(recurring.db, recurring.customerId);
      const authorization = workspace.authorizations.find((entry) => entry.id === reusable.authorizationId);
      assert.equal(authorization?.usageCount, 2);
      assert.equal(authorization?.usageTotalCents, 30000);
    },
  );
});

test('R02/R05 - revoked authorization blocks later collection and future appointment generation never charges', async () => {
  const base = await fixture();
  const { authorizationId, methodId } = await createAuthorization(base, { kind: 'recurring' });
  const invoice = await createInvoiceFor(base);
  const revoked = await revokePaymentAuthorization(base.db, base.actor, authorizationId, 'customer request');
  assert.equal(revoked.status, 'revoked');
  const preview = await previewCardCharge(base.db, base.actor, {
    customerId: base.customerId,
    paymentMethodId: methodId,
    authorizationId,
    mode: 'invoice',
    invoiceId: invoice.id,
  });
  assert.equal(preview.permitted, false);
  assert.ok(preview.reasons.includes('authorization_revoked'));

  const schedule = await fixture();
  const grant = await createAuthorization(schedule, { kind: 'recurring', frequency: 'weekly' });
  await setAutomaticPaymentsEnabled(schedule.db, schedule.actor, schedule.customerId, true);
  const plan = await createRecurring(schedule.db, schedule.actor, {
    customerId: schedule.customerId,
    propertyId: schedule.propertyId,
    frequency: 'weekly',
    startDate: new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10),
    window: 'morning',
    startTime: '07:00',
    durationMinutes: 120,
    crewSize: 1,
    ongoingPrice: 200,
  });
  const events = new Map<string, { id: string; reference: string; start: string; end: string; resourceIds: string[]; status: string }>();
  let sequence = 0;
  const deps: Partial<RecurringDependencies> = {
    availability: (async (_env: unknown, input: { date: string; durationMinutes: number }) => {
      const start = zonedTimeToUtc(input.date, '07:00', 'America/Chicago');
      return {
        ok: true,
        enabled: true,
        date: input.date,
        durationMinutes: input.durationMinutes,
        crewSize: 1,
        timeZone: 'America/Chicago',
        branchId: 'branch_pensacola',
        availability: {
          available: true,
          enabled: true,
          slots: [
            {
              start: start.toISOString(),
              end: new Date(start.getTime() + input.durationMinutes * 60_000).toISOString(),
              startLabel: '7:00 AM',
              endLabel: '9:00 AM',
              resourceIds: ['family-cleaner'],
            },
          ],
        },
      };
    }) as never,
    findEvent: (async (_env: unknown, reference: string) => {
      for (const event of events.values()) if (event.reference === reference) return event.id;
      return null;
    }) as never,
    inspectEvent: (async (_env: unknown, id: string) => {
      const event = events.get(id);
      return event ? { state: 'found', event } : { state: 'missing' };
    }) as never,
    updateEvent: (async () => ({ ok: true })) as never,
    createEvent: (async (_env: unknown, job: { reference: string; start: string; end: string; resourceIds: string[] }) => {
      sequence += 1;
      const id = `evt_r05_${sequence}`;
      events.set(id, { id, reference: job.reference, start: job.start, end: job.end, resourceIds: [...job.resourceIds], status: 'confirmed' });
      return { ok: true, eventId: id };
    }) as never,
    deleteEvent: (async (_env: unknown, id: string) => {
      events.delete(id);
      return { ok: true };
    }) as never,
  };
  await withFetch(
    async () => {
      throw new Error('Generating future appointments must never initiate a card charge.');
    },
    async (calls) => {
      const result = await syncRecurringPlan(
        {} as never,
        schedule.db,
        schedule.actor,
        plan.id,
        { deps, now: new Date() },
      );
      assert.equal(result.ok, true);
      assert.ok(result.created > 0);
      assert.equal(calls.length, 0);
    },
  );
  assert.equal(countRows(schedule.db, 'invoices', 'customer_id = ?', schedule.customerId), 0);
  assert.equal(countRows(schedule.db, 'payments', 'customer_id = ?', schedule.customerId), 0);
  assert.equal(countRows(schedule.db, 'card_charge_requests', 'customer_id = ?', schedule.customerId), 0);
  assert.equal(
    (schedule.db.raw.prepare('SELECT automatic_payments_enabled FROM customer_payment_preferences WHERE customer_id = ?').get(schedule.customerId) as { automatic_payments_enabled: number }).automatic_payments_enabled,
    1,
  );
  void grant;
});

test('R03/R04/R06 - enabled automatic collection is idempotent, reuses a recurring authorization, and does not duplicate invoices or charges', async () => {
  const base = await fixture();
  const { authorizationId, methodId } = await createAuthorization(base, {
    kind: 'recurring',
    frequency: 'weekly',
  });
  const enabled = await setAutomaticPaymentsEnabled(base.db, base.actor, base.customerId, true);
  assert.equal(enabled.enabled, true);
  assert.equal(countRows(base.db, 'invoices', 'customer_id = ?', base.customerId), 0);
  assert.equal(countRows(base.db, 'payments', 'customer_id = ?', base.customerId), 0);
  const todayDate = todayCentral();
  const earlierDate = addDays(todayCentral(), -14);
  const grantedEarlier = new Date(Date.now() - 20 * 86_400_000).toISOString();
  base.db.raw
    .prepare('UPDATE payment_authorizations SET first_charge_date = ?, signed_at = ? WHERE id = ?')
    .run(earlierDate, grantedEarlier, authorizationId);
  const firstInvoice = await createInvoiceFor(base, { serviceDate: earlierDate });
  const secondInvoice = await createInvoiceFor(base, { serviceDate: todayDate });
  await withFetch(
    async (url, init) => {
      assert.match(url, /\/payment_intents$/);
      const form = new URLSearchParams(String(init?.body ?? ''));
      assert.equal(form.get('amount'), '15000');
      assert.equal(form.get('metadata[initiator]'), 'automatic');
      assert.equal(form.get('metadata[authorization_id]'), authorizationId);
      return jsonResponse({ id: `pi_r06_${crypto.randomUUID()}`, status: 'succeeded' });
    },
    async (calls) => {
      const first = await collectAuthorizedInvoiceAutomatically(
        base.db,
        firstInvoice.id,
        authorizationId,
        STRIPE_ENV,
      );
      assert.equal(first.status, 'succeeded');
      const replay = await collectAuthorizedInvoiceAutomatically(
        base.db,
        firstInvoice.id,
        authorizationId,
        STRIPE_ENV,
      );
      assert.equal(replay.status, 'succeeded');
      assert.equal(replay.duplicate, true);
      assert.equal(calls.length, 1, 'replaying the same invoice collection submits one provider charge');
      const second = await collectAuthorizedInvoiceAutomatically(
        base.db,
        secondInvoice.id,
        authorizationId,
        STRIPE_ENV,
      );
      assert.equal(second.status, 'succeeded');
      assert.equal(calls.length, 2);
    },
  );
  assert.equal(countRows(base.db, 'invoices', 'customer_id = ?', base.customerId), 2);
  assert.equal(countRows(base.db, 'payments', 'customer_id = ?', base.customerId), 2);
  assert.equal(countRows(base.db, 'card_charge_requests', 'customer_id = ?', base.customerId), 2);
  const payments = base.db.raw
    .prepare('SELECT metadata_json FROM payments WHERE customer_id = ? ORDER BY created_at')
    .all(base.customerId) as Array<{ metadata_json: string }>;
  assert.ok(payments.every((row) => row.metadata_json.includes('"initiator":"automatic"')));
  assert.ok(payments.every((row) => row.metadata_json.includes('"source":"off_session"')));
  assert.equal(
    (base.db.raw.prepare('SELECT status FROM payment_authorizations WHERE id = ?').get(authorizationId) as { status: string }).status,
    'active',
    'recurring authorization remains reusable within its scope and validity period',
  );
  const workspace = await loadBillingWorkspace(base.db, base.customerId);
  const authorization = workspace.authorizations.find((entry) => entry.id === authorizationId);
  assert.equal(authorization?.usageCount, 2);
  assert.equal(authorization?.usageTotalCents, 30000);
  const preference = base.db.raw
    .prepare('SELECT automatic_payments_enabled, authorization_id FROM customer_payment_preferences WHERE customer_id = ?')
    .get(base.customerId) as { automatic_payments_enabled: number; authorization_id: string };
  assert.equal(preference.automatic_payments_enabled, 1);
  assert.equal(preference.authorization_id, authorizationId);
  assert.equal(methodId.startsWith('spm_'), true);
});

test('M07 - concurrent new-charge submissions with the same confirmation key create one invoice and one provider charge', async () => {
  const base = await fixture();
  const { authorizationId, methodId } = await createAuthorization(base);
  const idempotencyKey = `m07-concurrent-${crypto.randomUUID()}`;
  const input = {
    customerId: base.customerId,
    paymentMethodId: methodId,
    authorizationId,
    mode: 'new_charge' as const,
    amountCents: 10000,
    taxCents: 0,
    description: 'Concurrent duplicate-safe charge',
    serviceCode: 'residential-cleaning',
    propertyId: base.propertyId,
    serviceDate: todayCentral(),
    expectedTotalCents: 10000,
    idempotencyKey,
  };
  await withFetch(
    async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return jsonResponse({ id: 'pi_m07_concurrent', status: 'succeeded' });
    },
    async (calls) => {
      await Promise.all([
        chargeCard(base.db, base.actor, input, STRIPE_ENV),
        chargeCard(base.db, base.actor, input, STRIPE_ENV),
      ]);
      assert.equal(calls.length, 1);
    },
  );
  assert.equal(countRows(base.db, 'invoices', 'customer_id = ?', base.customerId), 1);
  assert.equal(countRows(base.db, 'payments', 'customer_id = ?', base.customerId), 1);
  assert.equal(countRows(base.db, 'card_charge_requests', 'customer_id = ?', base.customerId), 1);
});

test('R07 - recurring authorization requires plan, matching frequency, first charge date and scope', async () => {
  const base = await fixture();
  const today = todayCentral();
  await assert.rejects(
    () =>
      createPaymentAuthorization(base.db, base.actor, {
        customerId: base.customerId,
        propertyId: base.propertyId,
        serviceCode: 'residential-cleaning',
        amountCents: 15000,
        maxAmountCents: 20000,
        chargeAfterService: true,
        authorizationKind: 'recurring',
        frequency: 'weekly',
        expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
        firstChargeDate: today,
      }),
    (error: { code?: string }) => error.code === 'recurring_authorization_plan_required',
  );
  await assert.rejects(
    () =>
      createPaymentAuthorization(base.db, base.actor, {
        customerId: base.customerId,
        propertyId: base.propertyId,
        serviceCode: 'residential-cleaning',
        amountCents: 15000,
        maxAmountCents: 20000,
        chargeAfterService: true,
        authorizationKind: 'recurring',
        frequency: 'weekly',
        recurringPlanId: base.planId,
        expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
      }),
    (error: { code?: string }) => error.code === 'recurring_authorization_first_charge_required',
  );
  await assert.rejects(
    () =>
      createPaymentAuthorization(base.db, base.actor, {
        customerId: base.customerId,
        propertyId: base.propertyId,
        serviceCode: 'residential-cleaning',
        amountCents: 15000,
        maxAmountCents: 20000,
        chargeAfterService: true,
        authorizationKind: 'recurring',
        frequency: 'monthly',
        recurringPlanId: base.planId,
        firstChargeDate: today,
        expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
      }),
    (error: { code?: string }) => error.code === 'recurring_authorization_frequency_mismatch',
  );
});

test('R08 - the same completed recurring visit cannot be charged through a second invoice', async () => {
  const base = await fixture();
  const { authorizationId, methodId } = await createAuthorization(base, { kind: 'recurring' });
  const first = await createInvoiceFor(base);
  const appointment = base.db.raw
    .prepare('SELECT appointment_id FROM invoices WHERE id = ?')
    .get(first.id) as { appointment_id: string };
  const today = todayCentral();
  const supplemental = await createInvoice(base.db, base.actor, {
    customerId: base.customerId,
    propertyId: base.propertyId,
    appointmentId: appointment.appointment_id,
    invoiceRole: 'supplemental',
    serviceCode: 'residential-cleaning',
    serviceDate: today,
    lines: [
      {
        kind: 'service',
        description: 'Duplicate invoice for same visit',
        quantity: 1,
        unitAmountCents: 15000,
        totalCents: 15000,
      },
    ],
  });
  await withFetch(
    async () => jsonResponse({ id: 'pi_r08_first', status: 'succeeded' }),
    async (calls) => {
      const paid = await chargeCard(
        base.db,
        base.actor,
        {
          customerId: base.customerId,
          paymentMethodId: methodId,
          authorizationId,
          mode: 'invoice',
          invoiceId: first.id,
          idempotencyKey: `r08-first-${crypto.randomUUID()}`,
        },
        STRIPE_ENV,
      );
      assert.equal(paid.status, 'succeeded');
      assert.equal(calls.length, 1);
      const preview = await previewCardCharge(base.db, base.actor, {
        customerId: base.customerId,
        paymentMethodId: methodId,
        authorizationId,
        mode: 'invoice',
        invoiceId: supplemental.id,
      });
      assert.equal(preview.permitted, false);
      assert.ok(preview.reasons.includes('service_occurrence_already_charged'));
      assert.equal(calls.length, 1, 'a duplicate occurrence must not reach the provider');
    },
  );
});

test('R09 - early service dates and charges inside the authorized frequency are blocked', async () => {
  const early = await fixture();
  const earlyAuth = await createAuthorization(early, { kind: 'recurring', frequency: 'weekly' });
  const yesterday = addDays(todayCentral(), -1);
  const earlyInvoice = await createInvoiceFor(early, { serviceDate: yesterday });
  const earlyPreview = await previewCardCharge(early.db, early.actor, {
    customerId: early.customerId,
    paymentMethodId: earlyAuth.methodId,
    authorizationId: earlyAuth.authorizationId,
    mode: 'invoice',
    invoiceId: earlyInvoice.id,
  });
  assert.equal(earlyPreview.permitted, false);
  assert.ok(earlyPreview.reasons.includes('authorization_before_first_charge_date'));

  const base = await fixture();
  const { authorizationId, methodId } = await createAuthorization(base, { kind: 'recurring', frequency: 'weekly' });
  const firstDate = addDays(todayCentral(), -10);
  const tooSoonDate = addDays(todayCentral(), -8);
  const earlierGrant = new Date(Date.now() - 15 * 86_400_000).toISOString();
  base.db.raw
    .prepare('UPDATE payment_authorizations SET first_charge_date = ?, signed_at = ? WHERE id = ?')
    .run(firstDate, earlierGrant, authorizationId);
  const firstInvoice = await createInvoiceFor(base, { serviceDate: firstDate });
  const tooSoonInvoice = await createInvoiceFor(base, { serviceDate: tooSoonDate });
  await withFetch(
    async () => jsonResponse({ id: 'pi_r09_first', status: 'succeeded' }),
    async (calls) => {
      const paid = await chargeCard(
        base.db,
        base.actor,
        {
          customerId: base.customerId,
          paymentMethodId: methodId,
          authorizationId,
          mode: 'invoice',
          invoiceId: firstInvoice.id,
          idempotencyKey: `r09-first-${crypto.randomUUID()}`,
        },
        STRIPE_ENV,
      );
      assert.equal(paid.status, 'succeeded');
      assert.equal(calls.length, 1);
      const preview = await previewCardCharge(base.db, base.actor, {
        customerId: base.customerId,
        paymentMethodId: methodId,
        authorizationId,
        mode: 'invoice',
        invoiceId: tooSoonInvoice.id,
      });
      assert.equal(preview.permitted, false);
      assert.ok(preview.reasons.includes('authorization_frequency_violation'));
      assert.equal(calls.length, 1);
    },
  );
});

test('R10 - unresolved recurring add-on tax blocks manual and automatic collection before provider submission', async () => {
  const base = await fixture();
  const { authorizationId, methodId } = await createAuthorization(base, { kind: 'recurring' });
  const enabled = await setAutomaticPaymentsEnabled(base.db, base.actor, base.customerId, true);
  assert.equal(enabled.enabled, true);
  const invoice = await createInvoiceFor(base);
  const invoiceRow = base.db.raw
    .prepare('SELECT appointment_id FROM invoices WHERE id = ?')
    .get(invoice.id) as { appointment_id: string };
  const snapshot = {
    version: 1,
    capturedAt: new Date().toISOString(),
    planId: base.planId,
    serviceCode: 'residential-cleaning',
    frequency: 'weekly',
    basePriceCents: 15000,
    baseDurationMinutes: 120,
    addons: [
      {
        id: 'recaddon_unresolved_tax',
        serviceCode: 'vehicle-interior-refresh',
        name: 'Vehicle Interior Refresh',
        quantity: 1,
        unitPriceCents: 5000,
        totalCents: 5000,
        durationMinutes: 20,
        totalDurationMinutes: 20,
        taxTreatment: 'unresolved',
      },
    ],
    addonTotalCents: 5000,
    totalPriceCents: 20000,
    addonDurationMinutes: 20,
    totalDurationMinutes: 140,
    taxResolutionRequired: true,
  };
  const snapshotJson = JSON.stringify(snapshot);
  base.db.raw
    .prepare('UPDATE appointments SET recurring_snapshot_json = ? WHERE id = ?')
    .run(snapshotJson, invoiceRow.appointment_id);
  base.db.raw
    .prepare('UPDATE invoices SET recurring_snapshot_json = ?, tax_snapshot_json = ? WHERE id = ?')
    .run(snapshotJson, JSON.stringify({ taxCalculated: false, taxResolutionRequired: true }), invoice.id);

  await withFetch(
    async () => {
      throw new Error('Unresolved add-on tax must not reach the provider.');
    },
    async (calls) => {
      const preview = await previewCardCharge(base.db, base.actor, {
        customerId: base.customerId,
        paymentMethodId: methodId,
        authorizationId,
        mode: 'invoice',
        invoiceId: invoice.id,
      });
      assert.equal(preview.permitted, false);
      assert.ok(preview.reasons.includes('recurring_addon_tax_unresolved'));
      await assert.rejects(
        () =>
          chargeCard(
            base.db,
            base.actor,
            {
              customerId: base.customerId,
              paymentMethodId: methodId,
              authorizationId,
              mode: 'invoice',
              invoiceId: invoice.id,
              idempotencyKey: `r10-manual-${crypto.randomUUID()}`,
            },
            STRIPE_ENV,
          ),
        (error: { code?: string }) => error.code === 'recurring_addon_tax_unresolved',
      );
      await assert.rejects(
        () => collectAuthorizedInvoiceAutomatically(base.db, invoice.id, authorizationId, STRIPE_ENV),
        (error: { code?: string }) => error.code === 'recurring_addon_tax_unresolved',
      );
      assert.equal(calls.length, 0);
    },
  );
  assert.equal((await getInvoice(base.db, base.actor, invoice.id))?.invoice.status, 'open');
  assert.equal(
    (base.db.raw.prepare('SELECT COUNT(*) AS n FROM payments WHERE invoice_id = ?').get(invoice.id) as { n: number }).n,
    0,
  );
});

test('R11 - production automatic collection gate blocks automatic charges by default', async () => {
  const base = await fixture();
  const { authorizationId } = await createAuthorization(base, { kind: 'recurring' });
  await setAutomaticPaymentsEnabled(base.db, base.actor, base.customerId, true);
  const invoice = await createInvoiceFor(base);
  await withFetch(
    async () => {
      throw new Error('Automatic collection gate is disabled; no provider call is allowed.');
    },
    async (calls) => {
      await assert.rejects(
        () =>
          collectAuthorizedInvoiceAutomatically(base.db, invoice.id, authorizationId, {
            STRIPE_SECRET_KEY: 'sk_test_synthetic',
            ADMIN_STRIPE_OFF_SESSION_ENABLED: 'true',
          }),
        (error: { code?: string }) => error.code === 'automatic_collection_disabled',
      );
      assert.equal(calls.length, 0);
    },
  );
  assert.equal((await getInvoice(base.db, base.actor, invoice.id))?.invoice.status, 'open');
});

test('R12 - finalized recurring invoice triggers idempotent automatic collection only when the explicit gate is enabled', async () => {
  const base = await fixture();
  const { authorizationId } = await createAuthorization(base, { kind: 'recurring' });
  const enabled = await setAutomaticPaymentsEnabled(base.db, base.actor, base.customerId, true);
  assert.equal(enabled.enabled, true);
  const today = todayCentral();
  const appointmentId = `appt_${crypto.randomUUID()}`;
  const start = new Date(`${today}T15:00:00.000Z`);
  base.db.raw
    .prepare(
      `INSERT INTO appointments
       (id, branch_id, customer_id, property_id, recurring_plan_id, status, start_at, end_at,
        timezone, duration_minutes, crew_size, source, reference, notes)
       VALUES (?, ?, ?, ?, ?, 'completed', ?, ?, 'America/Chicago', 120, 1, 'recurring', ?, '')`,
    )
    .run(
      appointmentId,
      base.branchId,
      base.customerId,
      base.propertyId,
      base.planId,
      start.toISOString(),
      new Date(start.getTime() + 120 * 60_000).toISOString(),
      `TEST-AUTO-${crypto.randomUUID()}`,
    );
  await captureRecurringPlanAppointmentSnapshots(base.db, base.planId);
  const env = {
    DB: base.db,
    STRIPE_SECRET_KEY: 'sk_test_synthetic',
    ADMIN_STRIPE_OFF_SESSION_ENABLED: 'true',
    ADMIN_STRIPE_AUTOMATIC_COLLECTION_ENABLED: 'true',
  };
  await withFetch(
    async (url, init) => {
      assert.match(url, /\/payment_intents$/);
      const form = new URLSearchParams(String(init?.body ?? ''));
      assert.equal(form.get('metadata[initiator]'), 'automatic');
      assert.equal(form.get('metadata[authorization_id]'), authorizationId);
      return jsonResponse({ id: 'pi_auto_trigger', status: 'succeeded' });
    },
    async (calls) => {
      const response = await bookingsPost({
        request: new Request('https://example.test/api/admin/bookings', {
          method: 'POST',
          headers: {
            Cookie: `ss_ops=${base.session.token}`,
            'X-CSRF-Token': base.session.csrf,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ action: 'invoice_job', appointmentId, paymentLink: false }),
        }),
        env: env as never,
      });
      assert.equal(response.status, 200);
      const body = (await response.json()) as {
        ok: boolean;
        invoice: { id: string; totalCents: number };
        automaticCollection?: { attempted: boolean; charge?: { status: string }; receiptStatus?: string; reason?: string };
      };
      assert.equal(body.ok, true);
      assert.equal(body.invoice.totalCents, 15000);
      assert.equal(body.automaticCollection?.attempted, true);
      assert.equal(body.automaticCollection?.charge?.status, 'succeeded');
      assert.equal(calls.length, 1);
      const paid = await getInvoice(base.db, base.actor, body.invoice.id);
      assert.equal(paid?.invoice.status, 'paid');
      assert.equal(countRows(base.db, 'payments', 'invoice_id = ?', body.invoice.id), 1);
      const request = base.db.raw
        .prepare('SELECT initiator, status, service_occurrence_key FROM card_charge_requests WHERE invoice_id = ?')
        .get(body.invoice.id) as { initiator: string; status: string; service_occurrence_key: string };
      assert.equal(request.initiator, 'automatic');
      assert.equal(request.status, 'succeeded');
      assert.match(request.service_occurrence_key, /^appointment:/);
      const audit = base.db.raw
        .prepare("SELECT detail_json FROM admin_audit WHERE action = 'automatic_collection.attempted' AND entity_id = ?")
        .get(body.invoice.id) as { detail_json: string };
      assert.match(audit.detail_json, /succeeded/);
    },
  );
});
