import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import type { D1Database, D1PreparedStatement, D1Result } from '../src/lib/admin/d1.ts';
import { createOpsSession, enrollOwner, readOpsActor } from '../src/lib/admin/operations.ts';
import { createRecurring } from '../src/lib/admin/scheduling.ts';
import { paymentAuthorizationText } from '../src/lib/admin/payment-authorization.ts';
import {
  evaluateSignedAuthorizationCoverage,
  inspectStripeCustomerPaymentMethods,
  reconcileStripeCustomerPaymentMethod,
  reviewSignedAuthorizations,
} from '../src/lib/admin/authorization-reconciliation.ts';
import { onRequestGet as paymentAuthorizationsGet, onRequestPost as paymentAuthorizationsPost } from '../functions/api/admin/payment-authorizations.ts';
import { onRequestGet as documentsAdminGet } from '../functions/api/admin/documents.ts';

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

function migratedDb(): TestD1 {
  const db = new TestD1();
  db.raw.exec('PRAGMA foreign_keys = ON');
  const files = fs
    .readdirSync('migrations')
    .filter((file) => /^\d{4}_.*\.sql$/.test(file))
    .sort();
  for (const file of files) db.raw.exec(fs.readFileSync(path.join('migrations', file), 'utf8'));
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

function addDays(date: string, days: number): string {
  return new Date(Date.parse(date + 'T12:00:00Z') + days * 86_400_000).toISOString().slice(0, 10);
}

async function fixture() {
  const db = migratedDb();
  const owner = await enrollOwner(db, {
    email: `reconcile-${crypto.randomUUID()}@example.test`,
    name: 'Reconcile Owner',
    password: 'SyntheticOwner!2026',
  });
  const session = await createOpsSession(
    db,
    owner.id,
    new Request('https://example.test/api/admin/payment-authorizations'),
  );
  const actor = await readOpsActor(
    db,
    new Request('https://example.test/api/admin/payment-authorizations', {
      headers: { Cookie: `ss_ops=${session.token}` },
    }),
  );
  assert.ok(actor);
  const customerId = `cust_${crypto.randomUUID()}`;
  const propertyId = `prop_${crypto.randomUUID()}`;
  db.raw
    .prepare(
      "INSERT INTO customers (id, primary_branch_id, first_name, last_name, status) VALUES (?, 'branch_pensacola', 'Eva', '', 'active')",
    )
    .run(customerId);
  db.raw
    .prepare(
      "INSERT INTO customer_contacts (id, customer_id, kind, value, normalized_value, is_primary) VALUES (?, ?, 'email', 'eva@example.test', 'eva@example.test', 1)",
    )
    .run(`ct_${crypto.randomUUID()}`, customerId);
  db.raw
    .prepare(
      "INSERT INTO properties (id, customer_id, branch_id, label, line1, line2, city, state, postal_code, latitude, longitude, precision, status) VALUES (?, ?, 'branch_pensacola', 'Home', '8801 Pathstone Blvd', '2407', 'Pensacola', 'FL', '32526', 30.4111, -87.2164, 'exact', 'active')",
    )
    .run(propertyId, customerId);
  const firstChargeDate = addDays(todayCentral(), 7);
  const createdPlan = await createRecurring(db, actor, {
    customerId,
    propertyId,
    frequency: 'weekly',
    startDate: firstChargeDate,
    window: 'morning',
    startTime: '08:30',
    durationMinutes: 240,
    crewSize: 1,
    ongoingPrice: 180,
  });
  return {
    db,
    owner,
    session,
    actor,
    customerId,
    propertyId,
    planId: createdPlan.id,
    firstChargeDate,
  };
}

function seedSignedPacket(
  db: TestD1,
  input: {
    customerId: string;
    propertyId: string;
    title: string;
    category: string;
    content: string;
    signedAt?: string;
    executedAt?: string;
    r2Key?: string;
    pricingSnapshot?: Record<string, unknown>;
  },
) {
  const requestId = `signreq_${crypto.randomUUID()}`;
  const templateId = `doc_${crypto.randomUUID()}`;
  const signatureId = `sig_${crypto.randomUUID()}`;
  const signedAt = input.signedAt ?? '2026-12-14T20:24:19.000Z';
  const executedAt = input.executedAt ?? signedAt;
  const r2Key = input.r2Key ?? `documents/executed/${requestId}.pdf`;
  db.raw
    .prepare(
      `INSERT INTO document_templates (id, title, category, version, status, content_text, content_sha256, signer_party)
       VALUES (?, ?, ?, '2026-11-23.customer-release.v1', 'approved', ?, ?, 'customer')`,
    )
    .run(templateId, input.title, input.category, input.content, `sha_${signatureId}`);
  const requirements = [
    {
      templateId,
      title: input.title,
      version: '2026-11-23.customer-release.v1',
      required: true,
      contentText: input.content,
    },
  ];
  db.raw
    .prepare(
      `INSERT INTO signing_requests
       (id, bundle_id, bundle_code, bundle_version, subject_type, customer_id, property_id,
        service_code, status, requirement_snapshot_json, branch_id, signer_email,
        executed_copy_text, executed_sha256, executed_at, packet_name, pricing_snapshot_json)
       VALUES (?, NULL, 'customer.recurring', 1, 'customer', ?, ?, 'residential-cleaning',
               'signed', ?, 'branch_pensacola', 'eva@example.test', 'EXECUTED PACKET COPY',
               'executed_sha_test', ?, 'Recurring Residential Packet', ?)`,
    )
    .run(
      requestId,
      input.customerId,
      input.propertyId,
      JSON.stringify(requirements),
      executedAt,
      JSON.stringify(input.pricingSnapshot ?? { serviceLabel: 'Residential Cleaning', serviceCode: 'residential-cleaning' }),
    );
  db.raw
    .prepare(
      `INSERT INTO document_signatures
       (id, signing_request_id, template_id, template_version, document_sha256, signed_content_text,
        signer_party, signer_name, signer_email, signature_json, consent_version, signed_at, status,
        r2_key, attempt)
       VALUES (?, ?, ?, '2026-11-23.customer-release.v1', ?, ?, 'customer', 'Eva',
               'eva@example.test', '{"type":"typed","value":"Eva"}', '2026-10-30.esign-consent.v1',
               ?, 'signed', ?, 1)`,
    )
    .run(
      signatureId,
      requestId,
      templateId,
      `sha_${signatureId}`,
      input.content,
      signedAt,
      r2Key,
    );
  return { requestId, templateId, signatureId, r2Key };
}

function routeGet(db: TestD1, session: { token: string }, path: string, env: Record<string, unknown> = {}) {
  return paymentAuthorizationsGet({
    request: new Request(`https://example.test${path}`, {
      headers: { Cookie: `ss_ops=${session.token}` },
    }),
    env: { DB: db, ...env },
  } as never);
}

function routePost(db: TestD1, session: { token: string; csrf: string }, body: Record<string, unknown>, env: Record<string, unknown> = {}) {
  return paymentAuthorizationsPost({
    request: new Request('https://example.test/api/admin/payment-authorizations', {
      method: 'POST',
      headers: {
        Cookie: `ss_ops=${session.token}`,
        'Content-Type': 'application/json',
        'X-CSRF-Token': session.csrf,
      },
      body: JSON.stringify(body),
    }),
    env: { DB: db, ...env },
  } as never);
}

const legacyGenericAuthorization = `# SPARKLING STANDARD CLEANING CO.

## Recurring Payment Authorization

## 2. Authorization Elements

2.1 The signed authorization states the customer, property, covered recurring service, frequency, per-charge maximum, total authorization period or expiration, and the first charge date.

3.1 The signed authorization states whether a charge occurs before the visit, at completion, or on a stated billing date.
`;

test('a complete executed recurring authorization states all terms required to cover a weekly plan', async () => {
  const f = await fixture();
  const text = paymentAuthorizationText({
    customerName: 'Eva',
    customerEmail: 'eva@example.test',
    propertyAddress: '8801 Pathstone Blvd, 2407, Pensacola, FL, 32526',
    serviceCode: 'residential-cleaning',
    amountCents: 18000,
    maxAmountCents: 20000,
    chargeAfterService: true,
    authorizationKind: 'recurring',
    frequency: 'weekly',
    collectionTiming: 'after_service',
    expiresAt: '2035-12-31T00:00:00.000Z',
    recurringPlanId: f.planId,
    firstChargeDate: f.firstChargeDate,
  });
  const review = await reviewSignedAuthorizations(f.db, f.customerId, {
    planId: f.planId,
    collectionTiming: 'after_service',
  });
  const evaluation = evaluateSignedAuthorizationCoverage({
    documentText: text,
    customer: { first_name: 'Eva', last_name: '' },
    property: { line1: '8801 Pathstone Blvd', line2: '2407', city: 'Pensacola', state: 'FL', postal_code: '32526' },
    plan: review.plans[0]!,
    request: { pricing_snapshot_json: JSON.stringify({ serviceLabel: 'Residential Cleaning' }) },
    collectionTiming: 'after_service',
    now: new Date('2026-12-25T00:00:00.000Z'),
  });
  assert.equal(evaluation.ok, true, JSON.stringify(evaluation.reasons));
  assert.equal(evaluation.detected.frequency, 'weekly');
  assert.equal(evaluation.detected.maxAmountCents, 20000);
  assert.equal(evaluation.detected.collectionTiming, 'after_service');
  assert.equal(evaluation.detected.firstChargeDate, `${f.firstChargeDate}T00:00:00.000Z`);
  assert.equal(evaluation.detected.expiresAt, '2035-12-31T00:00:00.000Z');
  assert.match(evaluation.requirements.customer.excerpt, /Eva/);
  assert.match(evaluation.requirements.maxAmount.excerpt, /\$200\.00/);
});

test('a generic legacy recurring authorization and one-time card authorization do not cover a recurring plan', async () => {
  const f = await fixture();
  const generic = seedSignedPacket(f.db, {
    customerId: f.customerId,
    propertyId: f.propertyId,
    title: 'Recurring Payment Authorization',
    category: 'Customer - Payment Authorization',
    content: legacyGenericAuthorization,
  });
  const oneTimeContent = `# Saved Payment Method Authorization (After-Service Charges)
This one-time after-service authorization does not authorize a recurring charge.
Customer: Eva
Property: 8801 Pathstone Blvd, 2407, Pensacola, FL, 32526
Service: Residential Cleaning
Charged after the cleaning is completed, up to $200.00 per charge.
First eligible charge date: ${f.firstChargeDate}
Authorization expires: 2035-12-31T00:00:00.000Z
`;
  const oneTime = seedSignedPacket(f.db, {
    customerId: f.customerId,
    propertyId: f.propertyId,
    title: 'Saved Payment Method Authorization (After-Service Charges)',
    category: 'Customer - Payment Authorization',
    content: oneTimeContent,
  });
  const review = await reviewSignedAuthorizations(f.db, f.customerId, {
    planId: f.planId,
    collectionTiming: 'after_service',
  });
  const genericCandidate = review.candidates.find((entry) => entry.signatureId === generic.signatureId);
  const oneTimeCandidate = review.candidates.find((entry) => entry.signatureId === oneTime.signatureId);
  assert.ok(genericCandidate);
  assert.equal(genericCandidate.authorizationKind, 'recurring');
  assert.equal(genericCandidate.evaluation.ok, false);
  const genericCodes = genericCandidate.evaluation.reasons.map((entry) => entry.code);
  for (const code of [
    'customer_not_stated',
    'property_not_stated',
    'service_not_stated',
    'frequency_missing_or_mismatch',
    'maximum_missing',
    'collection_timing_missing',
    'expiration_missing',
    'first_charge_date_missing',
  ]) {
    assert.ok(genericCodes.includes(code), `expected ${code}, got ${genericCodes.join(', ')}`);
  }
  assert.ok(oneTimeCandidate);
  assert.equal(oneTimeCandidate.authorizationKind, 'one_time');
  assert.equal(oneTimeCandidate.evaluation.ok, false);
  assert.equal(oneTimeCandidate.evaluation.reasons[0]?.code, 'one_time_authorization_only');

  const response = await routePost(f.db, f.session, {
    action: 'link_signed_authorization',
    customerId: f.customerId,
    signingRequestId: generic.requestId,
    signatureId: generic.signatureId,
    planId: f.planId,
    collectionTiming: 'after_service',
  });
  const body = (await response.json()) as { ok?: boolean; error?: string };
  assert.equal(response.status, 409);
  assert.equal(body.ok, false);
  assert.equal(body.error, 'signed_authorization_insufficient');
  assert.equal(
    (f.db.raw.prepare('SELECT COUNT(*) AS n FROM payment_authorizations WHERE customer_id = ?').get(f.customerId) as { n: number }).n,
    0,
  );
});

test('owner can verify and link a complete executed authorization through the API without altering the signed record', async () => {
  const f = await fixture();
  const content = paymentAuthorizationText({
    customerName: 'Eva',
    customerEmail: 'eva@example.test',
    propertyAddress: '8801 Pathstone Blvd, 2407, Pensacola, FL, 32526',
    serviceCode: 'residential-cleaning',
    amountCents: 18000,
    maxAmountCents: 20500,
    chargeAfterService: true,
    authorizationKind: 'recurring',
    frequency: 'weekly',
    collectionTiming: 'after_service',
    expiresAt: '2035-12-31T00:00:00.000Z',
    recurringPlanId: f.planId,
    firstChargeDate: f.firstChargeDate,
  });
  const packet = seedSignedPacket(f.db, {
    customerId: f.customerId,
    propertyId: f.propertyId,
    title: 'Recurring Payment Authorization',
    category: 'Customer - Payment Authorization',
    content,
    r2Key: 'documents/executed/test-reconciliation.pdf',
  });
  const beforeSignature = f.db.raw
    .prepare('SELECT * FROM document_signatures WHERE id = ?')
    .get(packet.signatureId) as Record<string, unknown>;
  const beforeRequest = f.db.raw
    .prepare('SELECT * FROM signing_requests WHERE id = ?')
    .get(packet.requestId) as Record<string, unknown>;

  const reviewResponse = await routeGet(
    f.db,
    f.session,
    `/api/admin/payment-authorizations?view=signed-authorization-review&customerId=${encodeURIComponent(f.customerId)}&planId=${encodeURIComponent(f.planId)}&collectionTiming=after_service`,
  );
  assert.equal(reviewResponse.status, 200);
  const reviewBody = (await reviewResponse.json()) as {
    ok?: boolean;
    candidates?: Array<{ signatureId: string; evaluation: { ok: boolean } }>;
  };
  assert.equal(reviewBody.ok, true);
  assert.equal(reviewBody.candidates?.find((entry) => entry.signatureId === packet.signatureId)?.evaluation.ok, true);

  const linkResponse = await routePost(f.db, f.session, {
    action: 'link_signed_authorization',
    customerId: f.customerId,
    signingRequestId: packet.requestId,
    signatureId: packet.signatureId,
    planId: f.planId,
    collectionTiming: 'after_service',
  });
  assert.equal(linkResponse.status, 200);
  const linkBody = (await linkResponse.json()) as { ok?: boolean; authorizationId?: string; status?: string };
  assert.equal(linkBody.ok, true);
  assert.equal(linkBody.status, 'pending_card');
  assert.ok(linkBody.authorizationId);

  const authorization = f.db.raw
    .prepare('SELECT * FROM payment_authorizations WHERE id = ?')
    .get(linkBody.authorizationId!) as Record<string, unknown>;
  assert.equal(authorization.status, 'pending_card');
  assert.equal(authorization.authorization_kind, 'recurring');
  assert.equal(authorization.frequency, 'weekly');
  assert.equal(authorization.collection_timing, 'after_service');
  assert.equal(authorization.amount_cents, 18000);
  assert.equal(authorization.max_amount_cents, 20500);
  assert.equal(authorization.recurring_plan_id, f.planId);
  assert.equal(authorization.first_charge_date, f.firstChargeDate);
  assert.equal(authorization.expires_at, '2035-12-31T00:00:00.000Z');
  assert.equal(authorization.source_signing_request_id, packet.requestId);
  assert.equal(authorization.source_signature_id, packet.signatureId);
  assert.equal(authorization.reconciled_by_admin_user_id, f.owner.id);
  assert.equal(authorization.saved_payment_method_id, null);
  assert.equal(JSON.parse(String(authorization.reconciliation_evidence_json)).coverage.ok, true);
  const agreement = f.db.raw
    .prepare('SELECT * FROM agreements WHERE id = ?')
    .get(String(authorization.agreement_id)) as Record<string, unknown>;
  assert.equal(agreement.signed_content_text, content);
  assert.equal(agreement.signed_at, '2026-12-14T20:24:19.000Z');
  assert.equal(agreement.status, 'signed');

  const afterSignature = f.db.raw
    .prepare('SELECT * FROM document_signatures WHERE id = ?')
    .get(packet.signatureId) as Record<string, unknown>;
  const afterRequest = f.db.raw
    .prepare('SELECT * FROM signing_requests WHERE id = ?')
    .get(packet.requestId) as Record<string, unknown>;
  assert.deepEqual(afterSignature, beforeSignature);
  assert.deepEqual(afterRequest, beforeRequest);
  assert.equal(
    (f.db.raw.prepare('SELECT COUNT(*) AS n FROM customer_payment_preferences WHERE customer_id = ?').get(f.customerId) as { n: number }).n,
    0,
  );

  const duplicate = await routePost(f.db, f.session, {
    action: 'link_signed_authorization',
    customerId: f.customerId,
    signingRequestId: packet.requestId,
    signatureId: packet.signatureId,
    planId: f.planId,
    collectionTiming: 'after_service',
  });
  assert.equal(duplicate.status, 409);
  assert.equal(((await duplicate.json()) as { error?: string }).error, 'signed_authorization_already_linked');
  assert.equal(
    (f.db.raw.prepare('SELECT COUNT(*) AS n FROM payment_authorizations WHERE customer_id = ?').get(f.customerId) as { n: number }).n,
    1,
  );
  const audit = f.db.raw
    .prepare("SELECT COUNT(*) AS n FROM admin_audit WHERE action = 'payment_authorization.reconciled' AND entity_id = ?")
    .get(linkBody.authorizationId!) as { n: number };
  assert.equal(audit.n, 1);
});

test('Stripe inspection distinguishes attached reusable cards from payment history, then reconciles only a verified attached card', async () => {
  const f = await fixture();
  const stripeCustomerId = 'cus_synthetic_reconcile';
  f.db.raw
    .prepare("UPDATE customers SET stripe_customer_id = ? WHERE id = ?")
    .run(stripeCustomerId, f.customerId);
  f.db.raw
    .prepare(
      `INSERT INTO payments
       (id, customer_id, status, provider, amount_cents, currency, idempotency_key, service_cents, tip_cents,
        received_at, metadata_json, created_at)
       VALUES ('pay_synth', ?, 'succeeded', 'stripe', 19000, 'USD', 'idem_synth', 18000, 1000,
               '2026-12-24T22:51:30.000Z', '{}', '2026-12-24T22:51:30.000Z')`,
    )
    .run(f.customerId);
  const originalFetch = globalThis.fetch;
  const calls: string[] = [];
  const jsonResponse = (payload: unknown) =>
    new Response(JSON.stringify(payload), { status: 200, headers: { 'Content-Type': 'application/json' } });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    calls.push(`${init?.method ?? 'GET'} ${url}`);
    if (url.endsWith(`/v1/customers/${stripeCustomerId}`)) {
      return jsonResponse({ id: stripeCustomerId });
    }
    if (url.includes('/v1/payment_methods?')) {
      return jsonResponse({
        data: [
          {
            id: 'pm_synth_eligible',
            type: 'card',
            customer: stripeCustomerId,
            card: { brand: 'visa', last4: '4242', exp_month: 12, exp_year: 2035 },
            billing_details: { name: 'Eva' },
          },
          {
            id: 'pm_synth_expired',
            type: 'card',
            customer: stripeCustomerId,
            card: { brand: 'mastercard', last4: '4444', exp_month: 1, exp_year: 2020 },
          },
        ],
      });
    }
    if (url.includes('/v1/payment_intents?')) {
      return jsonResponse({
        data: [
          {
            id: 'pi_synth_prior',
            status: 'succeeded',
            amount: 19000,
            currency: 'usd',
            payment_method: 'pm_synth_eligible',
            created: 1766616690,
            charges: {
              data: [
                {
                  payment_method_details: {
                    card: { brand: 'visa', last4: '4242' },
                  },
                },
              ],
            },
          },
        ],
      });
    }
    if (url.endsWith('/v1/payment_methods/pm_synth_eligible')) {
      return jsonResponse({
        id: 'pm_synth_eligible',
        type: 'card',
        customer: stripeCustomerId,
        card: { brand: 'visa', last4: '4242', exp_month: 12, exp_year: 2035 },
        billing_details: { name: 'Eva' },
      });
    }
    if (url.endsWith('/v1/payment_methods/pm_other_customer')) {
      return jsonResponse({
        id: 'pm_other_customer',
        type: 'card',
        customer: 'cus_someone_else',
        card: { brand: 'visa', last4: '1111', exp_month: 12, exp_year: 2035 },
      });
    }
    throw new Error(`Unexpected Stripe URL in test: ${url}`);
  }) as typeof fetch;
  try {
    const env = {
      DB: f.db,
      STRIPE_SECRET_KEY: 'sk_test_synthetic_only',
      ADMIN_STRIPE_SAVED_CARDS_ENABLED: 'true',
    } as never;
    const inspection = await inspectStripeCustomerPaymentMethods(
      f.db,
      f.actor,
      f.customerId,
      env,
    );
    assert.equal(inspection.checkStatus, 'checked');
    assert.equal(inspection.associationMatched, true);
    assert.equal(inspection.stripeCustomerId, stripeCustomerId);
    const methods = inspection.methods as Array<Record<string, unknown>>;
    assert.equal(methods.length, 2);
    assert.equal(methods[0]?.id, 'pm_synth_eligible');
    assert.equal(methods[0]?.eligible, true);
    assert.equal(methods[1]?.eligible, false);
    assert.equal(methods[1]?.ineligibleReason, 'expired');
    assert.equal((inspection.previousSuccessfulPayments as Array<Record<string, unknown>>).length, 1);
    assert.equal((inspection.stripePaymentIntents as Array<Record<string, unknown>>)[0]?.attachedAsSavedMethod, true);
    assert.equal(
      (f.db.raw.prepare('SELECT COUNT(*) AS n FROM saved_payment_methods WHERE customer_id = ?').get(f.customerId) as { n: number }).n,
      0,
    );

    await assert.rejects(
      () =>
        reconcileStripeCustomerPaymentMethod(
          f.db,
          f.actor,
          f.customerId,
          'pm_other_customer',
          env,
        ),
      /payment_method_customer_mismatch/,
    );
    const reconciled = await reconcileStripeCustomerPaymentMethod(
      f.db,
      f.actor,
      f.customerId,
      'pm_synth_eligible',
      env,
    );
    assert.equal(reconciled.brand, 'visa');
    assert.equal(reconciled.last4, '4242');
    assert.equal(reconciled.isDefault, true);
    assert.equal(reconciled.source, 'stripe_reconciliation');
    const saved = f.db.raw
      .prepare('SELECT * FROM saved_payment_methods WHERE id = ?')
      .get(reconciled.savedPaymentMethodId) as Record<string, unknown>;
    assert.equal(saved.customer_id, f.customerId);
    assert.equal(saved.stripe_customer_id, stripeCustomerId);
    assert.equal(saved.stripe_payment_method_id, 'pm_synth_eligible');
    assert.equal(saved.status, 'active');
    assert.equal(saved.source, 'stripe_reconciliation');
    assert.equal(saved.consent_id, null);
    assert.equal(saved.reconciled_by_admin_user_id, f.owner.id);
    assert.equal(JSON.parse(String(saved.reconciliation_evidence_json)).stripeCustomerId, stripeCustomerId);
    assert.equal(
      (f.db.raw.prepare('SELECT COUNT(*) AS n FROM customer_payment_preferences WHERE customer_id = ?').get(f.customerId) as { n: number }).n,
      0,
    );
    assert.equal(
      (f.db.raw.prepare('SELECT COUNT(*) AS n FROM payments WHERE customer_id = ?').get(f.customerId) as { n: number }).n,
      1,
    );
    assert.ok(calls.some((entry) => entry.includes('/v1/customers/')));
    assert.ok(!calls.some((entry) => /\/v1\/(?:charges|payment_intents\/[^?]+\/confirm|refunds)/.test(entry)));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('document retrieval returns authenticated signed content, inline PDF preview and download, and blocks another branch', async () => {
  const f = await fixture();
  const content = '# Signed Authorization\n\nCustomer: Eva\nSigned content remains immutable.';
  const packet = seedSignedPacket(f.db, {
    customerId: f.customerId,
    propertyId: f.propertyId,
    title: 'Recurring Payment Authorization',
    category: 'Customer - Payment Authorization',
    content,
    r2Key: 'documents/executed/test-signed-preview.pdf',
  });
  f.db.raw
    .prepare(
      `INSERT INTO admin_audit (id, actor_user_id, action, entity_type, entity_id, success, detail_json, created_at)
       VALUES ('audit_signed_doc_test', ?, 'documents.signed', 'signing_request', ?, 1, ?, '2026-12-14 20:24:20')`,
    )
    .run(f.owner.id, packet.requestId, JSON.stringify({ detail: '11/7' }));
  const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);
  const env = {
    DB: f.db,
    DOCUMENTS_BUCKET: {
      get: async (key: string) => {
        if (key !== packet.r2Key) return null;
        return {
          arrayBuffer: async () => pdfBytes.buffer.slice(0),
          httpMetadata: { contentType: 'application/pdf' },
        };
      },
    },
  };
  const requestDetail = await documentsAdminGet({
    request: new Request(
      `https://example.test/api/admin/documents?view=request&id=${encodeURIComponent(packet.requestId)}`,
      { headers: { Cookie: `ss_ops=${f.session.token}` } },
    ),
    env,
  } as never);
  assert.equal(requestDetail.status, 200);
  const detailBody = (await requestDetail.json()) as {
    ok?: boolean;
    audit?: Array<Record<string, unknown>>;
    signatures?: Array<Record<string, unknown>>;
  };
  assert.equal(detailBody.ok, true);
  assert.equal(detailBody.audit?.some((entry) => entry.action === 'documents.signed'), true);
  assert.equal(detailBody.signatures?.[0]?.id, packet.signatureId);

  const signedDocResponse = await documentsAdminGet({
    request: new Request(
      `https://example.test/api/admin/documents?view=signature-document&signatureId=${encodeURIComponent(packet.signatureId)}`,
      { headers: { Cookie: `ss_ops=${f.session.token}` } },
    ),
    env,
  } as never);
  assert.equal(signedDocResponse.status, 200);
  const signedDoc = (await signedDocResponse.json()) as {
    ok?: boolean;
    contentText?: string;
    signature?: Record<string, unknown>;
    request?: Record<string, unknown>;
  };
  assert.equal(signedDoc.ok, true);
  assert.equal(signedDoc.contentText, content);
  assert.equal(signedDoc.signature?.status, 'signed');
  assert.equal(signedDoc.request?.id, packet.requestId);

  const inlinePdf = await documentsAdminGet({
    request: new Request(
      `https://example.test/api/admin/documents?view=executed&id=${encodeURIComponent(packet.requestId)}&disposition=inline`,
      { headers: { Cookie: `ss_ops=${f.session.token}` } },
    ),
    env,
  } as never);
  assert.equal(inlinePdf.status, 200);
  assert.equal(inlinePdf.headers.get('Content-Type'), 'application/pdf');
  assert.match(inlinePdf.headers.get('Content-Disposition') ?? '', /^inline;/);
  assert.equal(inlinePdf.headers.get('X-Executed-PDF-Source'), 'stored-executed-pdf');
  assert.deepEqual(new Uint8Array(await inlinePdf.arrayBuffer()), pdfBytes);

  const downloadPdf = await documentsAdminGet({
    request: new Request(
      `https://example.test/api/admin/documents?view=executed&id=${encodeURIComponent(packet.requestId)}&disposition=attachment`,
      { headers: { Cookie: `ss_ops=${f.session.token}` } },
    ),
    env,
  } as never);
  assert.match(downloadPdf.headers.get('Content-Disposition') ?? '', /^attachment;/);

  const anonymous = await documentsAdminGet({
    request: new Request(
      `https://example.test/api/admin/documents?view=executed&id=${encodeURIComponent(packet.requestId)}`,
    ),
    env,
  } as never);
  assert.equal(anonymous.status, 401);

  f.db.raw
    .prepare(
      `INSERT INTO admin_users (id, branch_id, role_id, email, password_hash, display_name, status)
       VALUES ('user_tampa_manager_test', 'branch_tampa', 'manager', 'manager-tampa@example.test', 'unused', 'Tampa Manager', 'active')`,
    )
    .run();
  const managerSession = await createOpsSession(
    f.db,
    'user_tampa_manager_test',
    new Request('https://example.test/api/admin/documents'),
  );
  const forbidden = await documentsAdminGet({
    request: new Request(
      `https://example.test/api/admin/documents?view=executed&id=${encodeURIComponent(packet.requestId)}`,
      { headers: { Cookie: `ss_ops=${managerSession.token}` } },
    ),
    env,
  } as never);
  assert.equal(forbidden.status, 403);
});
