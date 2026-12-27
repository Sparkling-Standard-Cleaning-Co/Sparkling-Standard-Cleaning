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
import { createCustomer } from '../src/lib/admin/crm.ts';
import { createInvoice } from '../src/lib/admin/billing.ts';
import {
  createPaymentAuthorization,
  signPaymentAuthorization,
} from '../src/lib/admin/payment-authorization.ts';
import {
  evaluateSignedAuthorizationCoverage,
  reviewSignedAuthorizations,
} from '../src/lib/admin/authorization-reconciliation.ts';
import {
  createPortalSavedCardLink,
  portalSnapshot,
  updatePortalAutomaticPayments,
} from '../src/lib/portal/service.ts';
import { recordSavedCardSetup } from '../src/lib/admin/stripe-billing.ts';
import {
  attemptAutomaticInvoiceCollection,
} from '../src/lib/admin/automatic-collection.ts';
import { collectAuthorizedInvoiceAutomatically } from '../src/lib/admin/card-charges.ts';
import {
  loadAutomaticPaymentState,
  setAutomaticPaymentsEnabled,
} from '../src/lib/admin/automatic-payments.ts';
import { onRequestPost as paymentAuthorizationsPost } from '../functions/api/admin/payment-authorizations.ts';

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

function todayCentral(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Chicago',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

async function withFetch<T>(
  handler: (url: string, init: RequestInit | undefined, callNumber: number) => Promise<Response> | Response,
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

const ENV = {
  STRIPE_SECRET_KEY: 'sk_test_synthetic',
  ADMIN_STRIPE_OFF_SESSION_ENABLED: 'true',
  ADMIN_STRIPE_AUTOMATIC_COLLECTION_ENABLED: 'true',
  ADMIN_STRIPE_SAVED_CARDS_ENABLED: 'true',
  PUBLIC_SITE_URL: 'https://example.test',
};

interface Fixture {
  db: TestD1;
  ownerId: string;
  actor: AdminActor;
  session: { token: string; csrf: string };
  customerId: string;
  propertyId: string;
  branchId: string;
  planId: string;
}

async function fixture(): Promise<Fixture> {
  const db = migratedDb();
  const owner = await enrollOwner(db, {
    email: `accept-${crypto.randomUUID()}@example.test`,
    name: 'Acceptance Owner',
    password: 'SyntheticOwner!2026',
  });
  const session = await createOpsSession(db, owner.id, new Request('https://example.test/api/admin/auth'));
  const actor = await readOpsActor(
    db,
    new Request('https://example.test/api/admin/auth', { headers: { Cookie: `ss_ops=${session.token}` } }),
  );
  assert.ok(actor);
  const customer = await createCustomer(db, actor, {
    firstName: 'Synthetic',
    lastName: 'Payer',
    email: `acceptor-${crypto.randomUUID()}@example.test`,
    addressLine1: '100 Acceptance Way',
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
    .run('cus_acceptance_1', branchId, customer.id);
  const planId = `rec_${crypto.randomUUID()}`;
  const start = todayCentral();
  db.raw
    .prepare(
      `INSERT INTO recurring_plans
       (id, customer_id, property_id, branch_id, service_code, frequency, status,
        ongoing_price_cents, start_date, next_visit_date, terms_version, window, start_time,
        duration_minutes, crew_size, first_duration_minutes)
       VALUES (?, ?, ?, ?, 'residential-cleaning', 'weekly', 'active', 15000, ?, ?, 'test.v1',
               'morning', '08:30', 120, 1, 120)`,
    )
    .run(planId, customer.id, property.id, branchId, start, start);
  return {
    db,
    ownerId: owner.id,
    actor: actor!,
    session,
    customerId: customer.id,
    propertyId: property.id,
    branchId,
    planId,
  };
}

async function makeCompletedInvoice(base: Fixture): Promise<{ id: string; number: string }> {
  const appointmentId = `appt_${crypto.randomUUID()}`;
  const start = new Date(`${todayCentral()}T15:00:00.000Z`);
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
      base.propertyId,
      base.planId,
      start.toISOString(),
      end.toISOString(),
      `ACCEPT-${crypto.randomUUID()}`,
    );
  return createInvoice(base.db, base.actor, {
    customerId: base.customerId,
    propertyId: base.propertyId,
    appointmentId,
    serviceCode: 'residential-cleaning',
    serviceDate: todayCentral(),
    lines: [
      {
        kind: 'service',
        description: 'Recurring residential cleaning',
        quantity: 1,
        unitAmountCents: 15000,
        totalCents: 15000,
      },
    ],
  });
}

async function grantActiveAuthorization(base: Fixture, options: {
  expiresAt?: string;
  kind?: 'one_time' | 'recurring';
  maxAmountCents?: number;
  reuseMethodId?: string;
} = {}): Promise<{ authorizationId: string; methodId: string }> {
  const created = await createPaymentAuthorization(base.db, base.actor, {
    customerId: base.customerId,
    propertyId: base.propertyId,
    serviceCode: 'residential-cleaning',
    amountCents: 15000,
    maxAmountCents: options.maxAmountCents ?? 17500,
    chargeAfterService: true,
    authorizationKind: options.kind ?? 'recurring',
    ...((options.kind ?? 'recurring') === 'recurring'
      ? {
          frequency: 'weekly',
          recurringPlanId: base.planId,
          firstChargeDate: todayCentral(),
          expiresAt: options.expiresAt ?? new Date(Date.now() + 60 * 86_400_000).toISOString(),
        }
      : {}),
  });
  await signPaymentAuthorization(
    base.db,
    created.token,
    { signerName: 'Synthetic Payer', consent: true },
    new Request('https://example.test/payment-authorization'),
  );
  let methodId = options.reuseMethodId ?? '';
  if (!methodId) {
    methodId = `spm_${crypto.randomUUID()}`;
    const existingDefault = base.db.raw
      .prepare("SELECT id FROM saved_payment_methods WHERE customer_id = ? AND status = 'active' AND is_default = 1 LIMIT 1")
      .get(base.customerId) as { id?: string } | undefined;
    base.db.raw
      .prepare(
        `INSERT INTO saved_payment_methods
         (id, customer_id, stripe_customer_id, stripe_payment_method_id, brand, last4,
          exp_month, exp_year, billing_name, is_default, status, updated_at)
         VALUES (?, ?, 'cus_acceptance_1', ?, 'visa', '4242', 12, 2030, 'Synthetic Payer', ?, 'active', ?)`,
      )
      .run(methodId, base.customerId, `pm_${crypto.randomUUID()}`, existingDefault?.id ? 0 : 1, new Date().toISOString());
  }
  base.db.raw
    .prepare("UPDATE payment_authorizations SET status = 'active', saved_payment_method_id = ? WHERE id = ?")
    .run(methodId, created.id);
  return { authorizationId: created.id, methodId };
}

async function useAuthorizationForAutopay(base: Fixture, authorizationId: string): Promise<void> {
  base.db.raw
    .prepare('UPDATE customer_payment_preferences SET authorization_id = ? WHERE customer_id = ?')
    .run(authorizationId, base.customerId);
}

test('isolated acceptance: plan-specific authorization, hosted card enrollment, portal autopay and one automatic collection', async () => {
  const base = await fixture();
  const created = await createPaymentAuthorization(base.db, base.actor, {
    customerId: base.customerId,
    propertyId: base.propertyId,
    serviceCode: 'residential-cleaning',
    amountCents: 15000,
    maxAmountCents: 17000,
    chargeAfterService: true,
    authorizationKind: 'recurring',
    frequency: 'weekly',
    collectionTiming: 'after_service',
    recurringPlanId: base.planId,
    firstChargeDate: todayCentral(),
    expiresAt: new Date(Date.now() + 60 * 86_400_000).toISOString(),
  });

  // Generic historical authorization text cannot cover the current plan.
  const plan = {
    id: base.planId,
    status: 'active',
    frequency: 'weekly',
    serviceCode: 'residential-cleaning',
    serviceLabel: 'Residential cleaning',
    ongoingPriceCents: 15000,
    propertyId: base.propertyId,
    propertyAddress: '100 Acceptance Way, Pensacola, FL, 32502',
    startDate: todayCentral(),
    nextVisitDate: todayCentral(),
    firstChargeDate: todayCentral(),
  };
  const generic = evaluateSignedAuthorizationCoverage({
    documentText: 'Recurring Payment Authorization. Customer authorizes recurring charges.',
    customer: { first_name: 'Synthetic', last_name: 'Payer' },
    property: { line1: '100 Acceptance Way', city: 'Pensacola', postal_code: '32502' },
    plan,
    request: {},
    collectionTiming: 'after_service',
  });
  assert.equal(generic.ok, false);
  assert.ok(generic.reasons.some((reason) => reason.code === 'frequency_missing_or_mismatch'));
  assert.ok(generic.reasons.some((reason) => reason.code === 'maximum_missing'));

  const generated = await base.db.raw
    .prepare(
      `SELECT a.signed_content_text, pa.* FROM payment_authorizations pa JOIN agreements a ON a.id = pa.agreement_id
       WHERE pa.id = ?`,
    )
    .get(created.id) as Record<string, unknown>;
  const generatedText = String(generated.signed_content_text);
  assert.match(generatedText, /Synthetic Payer/);
  assert.match(generatedText, /100 Acceptance Way/);
  assert.match(generatedText, /Recurring frequency: weekly/);
  assert.match(generatedText, /\$170\.00/);
  assert.match(generatedText, /After the cleaning is completed|after.*completed/i);
  assert.match(generatedText, /Authorization expires:/);
  assert.match(generatedText, /First eligible charge date:/);
  const evaluation = evaluateSignedAuthorizationCoverage({
    documentText: generatedText,
    customer: { first_name: 'Synthetic', last_name: 'Payer' },
    property: { line1: '100 Acceptance Way', city: 'Pensacola', postal_code: '32502' },
    plan,
    request: {},
    collectionTiming: 'after_service',
  });
  assert.equal(evaluation.ok, true, JSON.stringify(evaluation.reasons));

  // A fresh signing link rotates the previous token.
  const freshResponse = await paymentAuthorizationsPost({
    request: new Request('https://example.test/api/admin/payment-authorizations', {
      method: 'POST',
      headers: {
        Cookie: `ss_ops=${base.session.token}`,
        'X-CSRF-Token': base.session.csrf,
        'Content-Type': 'application/json',
        Origin: 'https://example.test',
      },
      body: JSON.stringify({ action: 'regenerate_link', authorizationId: created.id }),
    }),
    env: { DB: base.db, PUBLIC_SITE_URL: 'https://example.test' },
  });
  assert.equal(freshResponse.status, 200);
  const fresh = (await freshResponse.json()) as { link: string; expiresAt: string };
  const freshToken = new URL(fresh.link).searchParams.get('token') ?? '';
  assert.ok(freshToken);
  await assert.rejects(
    () => signPaymentAuthorization(base.db, created.token, { signerName: 'Synthetic Payer', consent: true }, new Request('https://example.test/')),
    /authorization_not_found/,
  );
  await signPaymentAuthorization(
    base.db,
    freshToken,
    { signerName: 'Synthetic Payer', consent: true },
    new Request('https://example.test/payment-authorization', { headers: { 'CF-Connecting-IP': '203.0.113.8', 'User-Agent': 'Synthetic Acceptance' } }),
  );

  // Customer portal starts a Stripe-hosted card enrollment.
  let setupSessionId = '';
  const link = await withFetch(
    (url) => {
      if (url.endsWith('/checkout/sessions')) {
        setupSessionId = `cs_accept_${crypto.randomUUID()}`;
        return jsonResponse({ id: setupSessionId, url: 'https://checkout.stripe.test/setup/accept' });
      }
      if (url.endsWith('/customers')) return jsonResponse({ id: 'cus_acceptance_1' });
      return jsonResponse({}, 500);
    },
    async () =>
      createPortalSavedCardLink(
        base.db,
        { ...ENV },
        { sessionId: 'psess_accept', customerId: base.customerId, csrf: 'c', email: 'a@example.test', name: 'Synthetic Payer' },
      ),
  );
  assert.equal(link.url, 'https://checkout.stripe.test/setup/accept');

  const setupSession = {
    id: setupSessionId,
    customer: 'cus_acceptance_1',
    setup_intent: 'seti_accept_1',
    metadata: {
      customer_id: base.customerId,
      enrollment_id: link.enrollmentId,
      checkout_kind: 'saved_card_setup',
      authorization_id: created.id,
    },
  };
  const setupCalls = (url: string) => {
    if (url.includes('/setup_intents/')) {
      return jsonResponse({ id: 'seti_accept_1', customer: 'cus_acceptance_1', status: 'succeeded', payment_method: 'pm_accept_card' });
    }
    if (url.includes('/payment_methods/')) {
      return jsonResponse({
        id: 'pm_accept_card',
        type: 'card',
        customer: 'cus_acceptance_1',
        card: { brand: 'visa', last4: '4242', exp_month: 12, exp_year: 2030 },
        billing_details: { name: 'Synthetic Payer' },
      });
    }
    return jsonResponse({}, 500);
  };
  const saved = await withFetch(setupCalls, async () => recordSavedCardSetup(base.db, setupSession, ENV));
  assert.equal(saved.saved, true);
  assert.equal(saved.isDefault, true);
  const savedReplay = await withFetch(setupCalls, async () => recordSavedCardSetup(base.db, setupSession, ENV));
  assert.equal(savedReplay.saved, true, 'webhook replay is idempotent');
  assert.equal(savedReplay.savedPaymentMethodId, saved.savedPaymentMethodId);
  const methodRows = base.db.raw.prepare('SELECT * FROM saved_payment_methods WHERE customer_id = ?').all(base.customerId) as Array<Record<string, unknown>>;
  assert.equal(methodRows.length, 1);
  assert.equal(String(methodRows[0]?.brand), 'visa');
  assert.equal(String(methodRows[0]?.last4), '4242');
  assert.equal(JSON.stringify(methodRows).includes('4242424242424242'), false, 'full card number is never stored');
  const consentCount = base.db.raw
    .prepare("SELECT COUNT(*) AS count FROM payment_method_consents WHERE customer_id = ? AND version = '2026-12-19.payment-method-enrollment.v1'")
    .get(base.customerId) as { count: number };
  assert.equal(Number(consentCount.count), 1);
  const authRow = base.db.raw.prepare('SELECT status, saved_payment_method_id, source_signature_id FROM payment_authorizations WHERE id = ?').get(created.id) as Record<string, unknown>;
  assert.equal(authRow.status, 'active');
  assert.equal(authRow.saved_payment_method_id, saved.savedPaymentMethodId);

  const snapshot = await portalSnapshot(
    base.db,
    { sessionId: 'psess_accept', customerId: base.customerId, csrf: 'c', email: 'a@example.test', name: 'Synthetic Payer' },
    { ...ENV },
  );
  const setup = snapshot.paymentSetup as Record<string, unknown>;
  assert.equal((setup.savedCards as Array<Record<string, unknown>>)[0]?.last4, '4242');
  assert.equal((setup.automaticPayments as Record<string, unknown>).ready, true);

  // Customer enables automatic payments from the portal with explicit consent.
  const enabled = await updatePortalAutomaticPayments(
    base.db,
    { ...ENV },
    { sessionId: 'psess_accept', customerId: base.customerId, csrf: 'c', email: 'a@example.test', name: 'Synthetic Payer' },
    { enabled: true, consent: true },
  );
  assert.equal(enabled.enabled, true);

  // Completed-service invoice is collected once automatically.
  const invoice = await makeCompletedInvoice(base);
  const paymentCalls = { count: 0 };
  const chargeResult = await withFetch(
    (url) => {
      if (url.endsWith('/payment_intents') || url.includes('/payment_intents')) {
        paymentCalls.count += 1;
        return jsonResponse({ id: 'pi_accept_success', status: 'succeeded' });
      }
      return jsonResponse({}, 500);
    },
    async () => attemptAutomaticInvoiceCollection(base.db, invoice.id, { ...ENV }),
  );
  assert.equal(chargeResult.attempted, true);
  assert.equal(chargeResult.charge?.status, 'succeeded');
  assert.equal(paymentCalls.count, 1);
  const invoiceRow = base.db.raw.prepare('SELECT status, balance_cents, amount_paid_cents FROM invoices WHERE id = ?').get(invoice.id) as Record<string, number | string>;
  assert.equal(invoiceRow.status, 'paid');
  assert.equal(Number(invoiceRow.balance_cents), 0);
  const payments = base.db.raw.prepare('SELECT * FROM payments WHERE invoice_id = ?').all(invoice.id) as Array<Record<string, unknown>>;
  assert.equal(payments.length, 1);
  assert.equal(Number(payments[0]?.amount_cents), 15000);
  assert.equal(String(payments[0]?.status), 'succeeded');

  // Repeat attempts never create a second charge.
  const replayAttempt = await withFetch(
    () => {
      throw new Error('No provider call may be made for a paid invoice.');
    },
    async () => attemptAutomaticInvoiceCollection(base.db, invoice.id, { ...ENV }),
  );
  assert.equal(replayAttempt.attempted, false);
  assert.equal(replayAttempt.reason, 'invoice_not_payable');
  const replayCollect = await withFetch(
    () => {
      throw new Error('No provider call may be made for an already collected invoice.');
    },
    async () => collectAuthorizedInvoiceAutomatically(base.db, invoice.id, created.id, { ...ENV }),
  );
  assert.equal(replayCollect.status, 'succeeded');
  assert.equal((base.db.raw.prepare('SELECT COUNT(*) AS count FROM payments WHERE invoice_id = ?').get(invoice.id) as { count: number }).count, 1);

  const state = await loadAutomaticPaymentState(base.db, base.customerId);
  assert.equal(state.lastPayment?.status, 'succeeded');
  assert.equal(state.lastPayment?.amountCents, 15000);
  assert.equal(state.enabled, true);
  assert.equal(state.processingPayment, null);
});

test('isolated acceptance: declines, authentication, uncertainty and expired authorization never mark an invoice paid', async () => {
  const base = await fixture();
  const first = await grantActiveAuthorization(base);
  const portalSession = { sessionId: 'psess_accept2', customerId: base.customerId, csrf: 'c', email: 'a@example.test', name: 'Synthetic Payer' };
  await updatePortalAutomaticPayments(base.db, { ...ENV }, portalSession, { enabled: true, consent: true });

  const declinedInvoice = await makeCompletedInvoice(base);
  const declined = await withFetch(
    () => jsonResponse({ error: { code: 'card_declined', message: 'Synthetic decline', payment_intent: { id: 'pi_declined_1' } } }, 402),
    async () => attemptAutomaticInvoiceCollection(base.db, declinedInvoice.id, { ...ENV }),
  );
  assert.equal(declined.attempted, true);
  assert.equal(declined.charge?.status, 'declined');
  assert.equal((base.db.raw.prepare('SELECT status FROM invoices WHERE id = ?').get(declinedInvoice.id) as { status: string }).status, 'open');
  const failedPayment = base.db.raw.prepare('SELECT status FROM payments WHERE invoice_id = ?').get(declinedInvoice.id) as { status: string };
  assert.equal(failedPayment.status, 'failed');

  const authInvoice = await makeCompletedInvoice(base);
  const secondAuth = await grantActiveAuthorization(base, { reuseMethodId: first.methodId });
  await useAuthorizationForAutopay(base, secondAuth.authorizationId);
  const authentication = await withFetch(
    () => jsonResponse({ error: { code: 'authentication_required', payment_intent: { id: 'pi_auth_1', client_secret: 'seti_secret' } } }, 402),
    async () => attemptAutomaticInvoiceCollection(base.db, authInvoice.id, { ...ENV }),
  );
  assert.equal(authentication.charge?.status, 'requires_action');
  const authPayment = base.db.raw.prepare('SELECT status, metadata_json FROM payments WHERE invoice_id = ?').get(authInvoice.id) as { status: string; metadata_json: string };
  assert.equal(authPayment.status, 'pending');
  assert.match(authPayment.metadata_json, /requires_action/);
  const pendingState = await loadAutomaticPaymentState(base.db, base.customerId);
  assert.equal(pendingState.processingPayment?.providerStatus, 'requires_action');

  const uncertainInvoice = await makeCompletedInvoice(base);
  const thirdAuth = await grantActiveAuthorization(base, { reuseMethodId: first.methodId });
  await useAuthorizationForAutopay(base, thirdAuth.authorizationId);
  const uncertain = await withFetch(
    () => jsonResponse({ error: { code: 'api_error', message: 'Synthetic provider unavailable' } }, 500),
    async () => attemptAutomaticInvoiceCollection(base.db, uncertainInvoice.id, { ...ENV }),
  );
  assert.equal(uncertain.attempted, true);
  assert.equal(uncertain.charge?.status, 'uncertain');
  assert.equal(uncertain.charge?.errorCode, 'api_error');
  const uncertainPayment = base.db.raw
    .prepare('SELECT status, metadata_json FROM payments WHERE invoice_id = ?')
    .get(uncertainInvoice.id) as { status: string; metadata_json: string };
  assert.match(uncertainPayment.metadata_json, /uncertain/);
  assert.equal((base.db.raw.prepare('SELECT status FROM invoices WHERE id = ?').get(uncertainInvoice.id) as { status: string }).status, 'open');

  // Expire the only active authorization: no further automatic provider call is allowed.
  base.db.raw
    .prepare("UPDATE payment_authorizations SET expires_at = ? WHERE customer_id = ? AND status = 'active'")
    .run(new Date(Date.now() - 60_000).toISOString(), base.customerId);
  const expiredState = await loadAutomaticPaymentState(base.db, base.customerId);
  assert.equal(expiredState.authorizationStatus, 'expired');
  assert.equal(expiredState.ready, false);
  const expiredInvoice = await makeCompletedInvoice(base);
  const blocked = await withFetch(
    () => {
      throw new Error('No provider call may be made with an expired authorization.');
    },
    async () => attemptAutomaticInvoiceCollection(base.db, expiredInvoice.id, { ...ENV }),
  );
  assert.equal(blocked.attempted, false);
  assert.match(String(blocked.reason ?? ''), /authorization|expired|invoice_not_payable/i);
  assert.equal((base.db.raw.prepare('SELECT status FROM invoices WHERE id = ?').get(expiredInvoice.id) as { status: string }).status, 'open');
});

test('isolated acceptance: one-time authorizations cannot enable recurring automatic payments', async () => {
  const base = await fixture();
  const { authorizationId } = await grantActiveAuthorization(base, { kind: 'one_time' });
  const state = await loadAutomaticPaymentState(base.db, base.customerId, { authorizationId });
  assert.equal(state.authorization?.authorizationKind, 'one_time');
  assert.equal(state.ready, false);
  await assert.rejects(
    () => setAutomaticPaymentsEnabled(base.db, base.actor, base.customerId, true, { authorizationId }),
    (error: { code?: string }) => error.code === 'recurring_authorization_required',
  );
  const review = await reviewSignedAuthorizations(base.db, base.customerId, { planId: base.planId });
  assert.equal(Array.isArray(review.candidates), true);
  assert.equal(review.candidates.length, 0, 'a standalone one-time authorization is not treated as a signed recurring packet');
});
