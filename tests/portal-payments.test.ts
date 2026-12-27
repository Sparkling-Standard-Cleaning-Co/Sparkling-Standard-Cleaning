import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import type { D1Database, D1PreparedStatement, D1Result } from '../src/lib/admin/d1.ts';
import { enrollOwner, createOpsSession } from '../src/lib/admin/operations.ts';
import {
  createPortalSavedCardLink,
  createPortalServiceRequest,
  listCustomerPortalRequests,
  portalSnapshot,
  revokePortalSavedPaymentMethod,
  setPortalDefaultSavedPaymentMethod,
  updateCustomerPortalRequest,
  updatePortalAutomaticPayments,
} from '../src/lib/portal/service.ts';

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

const FUTURE = new Date(Date.now() + 90 * 86_400_000).toISOString();

function seedReadyPortalCustomer(db: TestD1, id = 'cust_portal') {
  db.raw
    .prepare(
      `INSERT INTO customers (id, first_name, last_name, status, primary_branch_id, stripe_customer_id)
       VALUES (?, 'Portal', 'Customer', 'active', 'branch_pensacola', 'cus_synthetic')`,
    )
    .run(id);
  db.raw
    .prepare(
      "INSERT INTO customer_contacts (id, customer_id, kind, value, normalized_value, is_primary) VALUES (?, ?, 'email', ?, ?, 1)",
    )
    .run(`email_${id}`, id, `${id}@example.test`, `${id}@example.test`);
  db.raw
    .prepare(
      `INSERT INTO properties (id, customer_id, branch_id, label, line1, city, state, postal_code, status)
       VALUES (?, ?, 'branch_pensacola', 'Home', '100 Synthetic Street', 'Pensacola', 'FL', '32502', 'active')`,
    )
    .run(`prop_${id}`, id);
  db.raw
    .prepare(
      `INSERT INTO recurring_plans (id, customer_id, property_id, branch_id, service_code, frequency, status, ongoing_price_cents, start_date, next_visit_date)
       VALUES (?, ?, ?, 'branch_pensacola', 'residential-cleaning', 'weekly', 'active', 15000, '2027-01-01', '2027-01-05')`,
    )
    .run(`rp_${id}`, id, `prop_${id}`);
  db.raw
    .prepare(
      `INSERT INTO agreements (id, customer_id, template_version, status, document_id, document_title)
       VALUES (?, ?, 'test-v1', 'signed', 'PAY-AUTH-001', 'Payment Method Authorization')`,
    )
    .run(`agr_${id}`, id);
  db.raw
    .prepare(
      `INSERT INTO saved_payment_methods
       (id, customer_id, stripe_customer_id, stripe_payment_method_id, brand, last4, exp_month, exp_year, is_default, status, updated_at)
       VALUES (?, ?, 'cus_synthetic', ?, 'visa', '4242', 12, 2030, 1, 'active', ?)`,
    )
    .run(`spm_${id}_1`, id, `pm_${id}_1`, new Date().toISOString());
  db.raw
    .prepare(
      `INSERT INTO saved_payment_methods
       (id, customer_id, stripe_customer_id, stripe_payment_method_id, brand, last4, exp_month, exp_year, is_default, status, updated_at)
       VALUES (?, ?, 'cus_synthetic', ?, 'mastercard', '5555', 11, 2031, 0, 'active', ?)`,
    )
    .run(`spm_${id}_2`, id, `pm_${id}_2`, new Date().toISOString());
  db.raw
    .prepare(
      `INSERT INTO payment_authorizations
       (id, agreement_id, customer_id, property_id, service_code, saved_payment_method_id,
        amount_cents, max_amount_cents, charge_after_service, terms_version, status, signed_at,
        authorization_kind, frequency, collection_timing, expires_at, recurring_plan_id, first_charge_date)
       VALUES (?, ?, ?, ?, 'residential-cleaning', ?, 15000, 17500, 1, 'terms-test', 'active', ?,
               'recurring', 'weekly', 'after_service', ?, ?, '2027-01-05')`,
    )
    .run(`pa_${id}`, `agr_${id}`, id, `prop_${id}`, `spm_${id}_1`, new Date().toISOString(), FUTURE, `rp_${id}`);
  return {
    session: {
      sessionId: `psess_${id}`,
      customerId: id,
      csrf: 'csrf',
      email: `${id}@example.test`,
      name: 'Portal Customer',
    },
  };
}

test('portal snapshot includes masked saved cards, payments, authorization scope and readiness', async () => {
  const db = migratedDb();
  const { session } = seedReadyPortalCustomer(db);
  db.raw
    .prepare(
      "INSERT INTO payments (id, branch_id, customer_id, provider, status, amount_cents, idempotency_key, received_at, metadata_json) VALUES ('pay_1', 'branch_pensacola', 'cust_portal', 'stripe', 'succeeded', 15000, 'idem_1', ?, '{}')",
    )
    .run(new Date().toISOString());
  const snapshot = await portalSnapshot(db, session, {
    ADMIN_STRIPE_SAVED_CARDS_ENABLED: 'true',
    ADMIN_STRIPE_OFF_SESSION_ENABLED: 'true',
    ADMIN_STRIPE_AUTOMATIC_COLLECTION_ENABLED: 'true',
    STRIPE_SECRET_KEY: 'sk_test_synthetic',
  });
  const setup = snapshot.paymentSetup as Record<string, unknown>;
  assert.equal(setup.savedCardEnrollmentEnabled, true);
  assert.equal(setup.automaticCollectionGatesReady, true);
  const cards = setup.savedCards as Array<Record<string, unknown>>;
  assert.equal(cards.length, 2);
  assert.equal(cards[0]?.last4, '4242');
  assert.equal(cards[0]?.isDefault, true);
  assert.equal(JSON.stringify(snapshot).includes('"pm_cust_portal_1"'), false, 'Stripe payment method IDs are not exposed');
  const readiness = setup.automaticPayments as Record<string, unknown>;
  assert.equal(readiness.authorizationStatus, 'verified');
  assert.equal(readiness.ready, true);
  assert.equal((readiness.scope as Record<string, unknown>).maxAmountCents, 17500);
  assert.equal((readiness.scope as Record<string, unknown>).frequency, 'weekly');
  assert.equal(readiness.enabled, false);
  const payments = snapshot.payments as Array<Record<string, unknown>>;
  assert.equal(payments.length, 1);
  assert.equal(payments[0]?.amount_cents, 15000);
});

test('portal saved-card default and removal are customer-scoped and block unsafe autopay state', async () => {
  const db = migratedDb();
  const { session } = seedReadyPortalCustomer(db);
  seedReadyPortalCustomer(db, 'cust_other');

  await assert.rejects(
    () => setPortalDefaultSavedPaymentMethod(db, session, 'spm_cust_other_1'),
    /payment_method_not_found/,
  );
  const changed = await setPortalDefaultSavedPaymentMethod(db, session, 'spm_cust_portal_2');
  assert.equal(changed.ok, true);
  const defaults = db.raw
    .prepare("SELECT id, is_default FROM saved_payment_methods WHERE customer_id = 'cust_portal' ORDER BY id")
    .all() as Array<{ id: string; is_default: number }>;
  assert.equal(defaults.find((row) => row.id === 'spm_cust_portal_2')?.is_default, 1);
  assert.equal(defaults.find((row) => row.id === 'spm_cust_portal_1')?.is_default, 0);

  await assert.rejects(
    () => revokePortalSavedPaymentMethod(db, session, 'spm_cust_other_1'),
    /payment_method_not_found/,
  );
  const removed = await revokePortalSavedPaymentMethod(db, session, 'spm_cust_portal_1');
  assert.equal(removed.revoked, true);
  const row = db.raw.prepare("SELECT status, revoked_at FROM saved_payment_methods WHERE id = 'spm_cust_portal_1'").get() as { status: string; revoked_at: string | null };
  assert.equal(row.status, 'revoked');
  assert.ok(row.revoked_at);
});

test('portal automatic payments require gates, consent and a verified recurring authorization, and record consent', async () => {
  const db = migratedDb();
  const { session } = seedReadyPortalCustomer(db);
  const allGates = {
    ADMIN_STRIPE_SAVED_CARDS_ENABLED: 'true',
    ADMIN_STRIPE_OFF_SESSION_ENABLED: 'true',
    ADMIN_STRIPE_AUTOMATIC_COLLECTION_ENABLED: 'true',
    STRIPE_SECRET_KEY: 'sk_test_synthetic',
  };
  await assert.rejects(
    () =>
      updatePortalAutomaticPayments(
        db,
        { ...allGates, ADMIN_STRIPE_AUTOMATIC_COLLECTION_ENABLED: 'false' },
        session,
        { enabled: true, consent: true },
      ),
    /automatic_payments_unavailable/,
  );
  await assert.rejects(
    () =>
      updatePortalAutomaticPayments(
        db,
        { ...allGates, STRIPE_SECRET_KEY: '' },
        session,
        { enabled: true, consent: true },
      ),
    /automatic_payments_unavailable/,
  );
  await assert.rejects(
    () => updatePortalAutomaticPayments(db, allGates, session, { enabled: true, consent: false }),
    /autopay_consent_required/,
  );
  const enabled = await updatePortalAutomaticPayments(db, allGates, session, { enabled: true, consent: true });
  assert.equal(enabled.enabled, true);
  const preference = db.raw
    .prepare("SELECT automatic_payments_enabled, authorization_id, enabled_by_admin_user_id FROM customer_payment_preferences WHERE customer_id = 'cust_portal'")
    .get() as { automatic_payments_enabled: number; authorization_id: string | null; enabled_by_admin_user_id: string | null };
  assert.equal(preference.automatic_payments_enabled, 1);
  assert.equal(preference.authorization_id, 'pa_cust_portal');
  assert.equal(preference.enabled_by_admin_user_id, null, 'portal consent is not attributed to an administrator');
  const consents = db.raw
    .prepare("SELECT kind FROM customer_consents WHERE customer_id = 'cust_portal' ORDER BY accepted_at")
    .all() as Array<{ kind: string }>;
  assert.ok(consents.some((row) => row.kind === 'automatic_payments_enrollment'));
  const disabled = await updatePortalAutomaticPayments(db, allGates, session, { enabled: false });
  assert.equal(disabled.enabled, false);
  const withdrawal = db.raw
    .prepare("SELECT COUNT(*) AS count FROM customer_consents WHERE customer_id = 'cust_portal' AND kind = 'automatic_payments_withdrawal'")
    .get() as { count: number };
  assert.equal(Number(withdrawal.count), 1);

  // Removing the card currently backing an enabled autopay turns autopay off.
  await updatePortalAutomaticPayments(db, allGates, session, { enabled: true, consent: true });
  const removed = await revokePortalSavedPaymentMethod(db, session, 'spm_cust_portal_1');
  assert.equal(removed.automaticPaymentsDisabled, true);
  const after = db.raw
    .prepare("SELECT automatic_payments_enabled FROM customer_payment_preferences WHERE customer_id = 'cust_portal'")
    .get() as { automatic_payments_enabled: number };
  assert.equal(after.automatic_payments_enabled, 0);
});

test('portal saved-card enrollment uses Stripe-hosted setup only and records a pending enrollment', async () => {
  const db = migratedDb();
  const { session } = seedReadyPortalCustomer(db);
  const originalFetch = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (input) => {
    const url = String(input);
    calls.push(url);
    if (url.endsWith('/customers')) return new Response(JSON.stringify({ id: 'cus_portal_setup' }), { status: 200 });
    if (url.endsWith('/checkout/sessions')) {
      return new Response(JSON.stringify({ id: 'cs_setup_portal', url: 'https://checkout.stripe.test/setup' }), { status: 200 });
    }
    return new Response('{}', { status: 500 });
  }) as typeof fetch;
  try {
    await assert.rejects(
      () => createPortalSavedCardLink(db, { STRIPE_SECRET_KEY: 'sk_test' }, session),
      /saved_cards_disabled/,
    );
    const result = await createPortalSavedCardLink(
      db,
      { STRIPE_SECRET_KEY: 'sk_test', ADMIN_STRIPE_SAVED_CARDS_ENABLED: 'true', PUBLIC_SITE_URL: 'https://example.test' },
      session,
    );
    assert.equal(result.url, 'https://checkout.stripe.test/setup');
    assert.ok(result.enrollmentId.startsWith('pmenr_'));
    const enrollment = db.raw
      .prepare("SELECT status, customer_id, stripe_checkout_session_id FROM payment_method_enrollments WHERE id = ?")
      .get(result.enrollmentId) as { status: string; customer_id: string; stripe_checkout_session_id: string };
    assert.equal(enrollment.status, 'pending');
    assert.equal(enrollment.customer_id, 'cust_portal');
    assert.equal(enrollment.stripe_checkout_session_id, 'cs_setup_portal');
    assert.equal(calls.some((url) => url.includes('/charges') || url.includes('/payment_intents')), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('structured portal requests validate details and administrators resolve them with customer-visible responses', async () => {
  const db = migratedDb();
  const { session } = seedReadyPortalCustomer(db);
  db.raw
    .prepare(
      `INSERT INTO appointments (id, branch_id, customer_id, property_id, status, start_at, end_at, timezone, duration_minutes, crew_size, source, reference, notes)
       VALUES ('appt_portal', 'branch_pensacola', 'cust_portal', 'prop_cust_portal', 'confirmed', '2027-01-05T15:00:00.000Z', '2027-01-05T17:00:00.000Z', 'America/Chicago', 120, 1, 'admin', 'PORTAL-1', '')`,
    )
    .run();
  await assert.rejects(
    () =>
      createPortalServiceRequest(db, {}, session, {
        kind: 'reschedule',
        message: 'Please move my appointment.',
      }),
    /appointment_required/,
  );
  await assert.rejects(
    () =>
      createPortalServiceRequest(db, {}, session, {
        kind: 'reschedule',
        appointmentId: 'appt_portal',
        message: 'Please move my appointment.',
        details: { preferredDate: 'not-a-date' },
      }),
    /preferred_date_invalid/,
  );
  const created = await createPortalServiceRequest(db, {}, session, {
    kind: 'reschedule',
    appointmentId: 'appt_portal',
    message: 'Please move my appointment to the preferred date.',
    details: { preferredDate: '2027-01-08', preferredTime: 'morning', requestType: 'reschedule', ignored: 'drop me' },
  });
  const profile = await createPortalServiceRequest(db, {}, session, {
    kind: 'profile',
    message: 'Please update my phone number.',
    details: { correctionField: 'phone', propertyId: 'prop_cust_portal' },
  });
  const row = db.raw
    .prepare('SELECT details_json FROM customer_portal_requests WHERE id = ?')
    .get(created.id) as { details_json: string };
  const details = JSON.parse(row.details_json) as Record<string, unknown>;
  assert.equal(details.preferredDate, '2027-01-08');
  assert.equal(details.preferredTime, 'morning');
  assert.equal(details.order, undefined);
  assert.equal(details.ignored, undefined);

  const owner = await enrollOwner(db, {
    email: 'portal-admin@example.test',
    name: 'Portal Admin',
    password: 'SyntheticOwner!2026',
  });
  const ownerSession = await createOpsSession(db, owner.id, new Request('https://example.test/api/admin/auth'));
  const managerId = 'admin_portal_manager';
  await db.raw
    .prepare(
      `INSERT INTO admin_users (id, role_id, email, password_hash, display_name, status, branch_id)
       VALUES (?, 'manager', 'portal-manager@example.test', 'hash', 'Portal Manager', 'active', 'branch_tampa')`,
    )
    .run(managerId);
  const managerActor = {
    id: managerId,
    email: 'portal-manager@example.test',
    name: 'Portal Manager',
    role: 'manager',
    branchId: 'branch_tampa',
    csrf: '',
    permissions: ['customer.read', 'customer.write'],
    mfaEnabled: false,
  };

  const listed = await listCustomerPortalRequests(db, { customerId: 'cust_portal' });
  assert.equal(listed.length, 2);
  assert.equal((listed.find((entry) => entry.id === created.id)?.details as Record<string, unknown>).preferredTime, 'morning');

  await assert.rejects(
    () =>
      updateCustomerPortalRequest(db, managerActor as never, {
        id: created.id,
        status: 'resolved',
        resolutionNote: 'Wrong branch',
      }),
    /forbidden/,
  );

  const ownerActor = {
    id: owner.id,
    email: owner.email,
    name: owner.name,
    role: 'owner',
    branchId: null,
    csrf: '',
    permissions: ['*'],
    mfaEnabled: false,
  };
  const resolved = await updateCustomerPortalRequest(db, ownerActor as never, {
    id: created.id,
    status: 'resolved',
    resolutionNote: 'Called customer; moved to Jan 8 morning window.',
    customerVisibleResolution: 'Your appointment was moved to January 8 in the morning window.',
  });
  assert.equal(resolved.status, 'resolved');
  const snapshot = await portalSnapshot(db, session);
  const requests = snapshot.requests as Array<Record<string, unknown>>;
  const updated = requests.find((entry) => entry.id === created.id);
  assert.equal(updated?.status, 'resolved');
  assert.equal(updated?.customer_visible_resolution, 'Your appointment was moved to January 8 in the morning window.');
  assert.equal(JSON.stringify(updated).includes('Called customer'), false, 'internal resolution note is not exposed to the customer');
  assert.ok(ownerSession.token);
  assert.ok(profile.id.startsWith('preq_'));
});
