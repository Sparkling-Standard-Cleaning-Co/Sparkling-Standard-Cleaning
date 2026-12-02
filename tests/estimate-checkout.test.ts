import './helpers/enable-signing.ts';
// Estimate checkout endpoint tests: readiness, server-owned amounts, durable
// idempotency, exact-price enforcement and price-change acceptance.
// No network: geocoding, routing, Stripe and readiness probes are stubbed.

import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { D1Database, D1PreparedStatement, D1Result } from '../src/lib/admin/d1.ts';
import { getActiveCheckoutSlot } from '../src/lib/payments/checkout-registry.ts';
import { sha256Hex, signSigningRequest } from '../src/lib/documents/service.ts';

import {
  onRequestGet,
  onRequestPost,
  paymentReadiness,
} from '../functions/api/estimate-checkout.ts';
import { calculateFacilityPrice, calculateFacilityWorkload } from '../src/lib/estimate/commercial.ts';
import { commercialTierConfig } from '../src/config/estimators/commercial.ts';
import { calculateEstimate } from '../src/lib/estimate/calculate.ts';
import { selectInstantAmount } from '../src/lib/estimate/quote.ts';
import { travelConfig } from '../src/config/estimators/travel.ts';
import { pricing } from '../src/config/pricing.ts';
import { calculateServiceTax } from '../src/lib/tax/engine.ts';
import { FakeLedger } from './helpers/payment-fakes.ts';
import {
  issueGiftCertificate,
  lookupGiftCertificate,
  remainingCents,
  type GiftCertificateRecord,
} from '../src/lib/gift/ledger.ts';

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
    const result = this.db.prepare(this.sql).run(...(this.values as never[]));
    return { success: true, meta: { changes: Number(result.changes) } } as D1Result;
  }
}

class TestD1 implements D1Database {
  readonly raw = new DatabaseSync(':memory:');
  prepare(query: string): D1PreparedStatement {
    return new SqlStatement(this.raw, query);
  }
}

function checkoutDb(): TestD1 {
  const db = new TestD1();
  db.raw.exec('PRAGMA foreign_keys = ON');
  const directory = path.join(process.cwd(), 'migrations');
  for (const file of fs.readdirSync(directory).filter((name) => name.endsWith('.sql')).sort()) {
    db.raw.exec(fs.readFileSync(path.join(directory, file), 'utf8'));
  }
  return db;
}

// The dormant facility checkout code remains regression-covered, but production
// ships with facilityOnlinePaymentEnabled: false and the public estimator no longer
// offers commercial payment or booking.
(commercialTierConfig as { facilityOnlinePaymentEnabled: boolean }).facilityOnlinePaymentEnabled = true;

let ip = 0;
let secretSerial = 0;

const jsonRequest = (body: unknown) =>
  new Request('https://example.test/api/estimate-checkout', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': `10.88.0.${++ip}` },
    body: JSON.stringify(body),
  });

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

async function withFetch<T>(
  stub: (url: string | URL, init?: RequestInit) => Promise<Response>,
  run: () => Promise<T>,
): Promise<T> {
  const original = globalThis.fetch;
  globalThis.fetch = stub as typeof fetch;
  try {
    return await run();
  } finally {
    globalThis.fetch = original;
  }
}

function makeEnv(ledger: FakeLedger) {
  return {
    STRIPE_SECRET_KEY: `sk_live_test_${++secretSerial}`,
    STRIPE_WEBHOOK_SECRET: 'whsec_test_checkout',
    WEB3FORMS_ACCESS_KEY: 'web3forms_test',
    PAYMENT_LEDGER: ledger,
    PUBLIC_SITE_URL: 'https://sparkling-standard.com',
    TRAVEL_ORIGIN: '30.6100,-87.3400',
    ROUTES_PROVIDER: 'mapmap',
    ROUTES_API_KEY: 'routes_test',
    REFERENCE_GAS_PRICE: '3.10',
    COMMERCIAL_CHECKOUT_ACTIVATED: 'true',
  };
}

function providerStub(options: { includeDuration?: boolean } = {}) {
  const includeDuration = options.includeDuration !== false;
  let checkoutPosts = 0;
  const stub = async (url: string | URL, init?: RequestInit) => {
    const href = String(url);
    if (href.includes('/v1/webhook_endpoints')) {
      return jsonResponse({
        data: [
          {
            url: 'https://sparkling-standard.com/api/stripe-webhook',
            status: 'enabled',
            enabled_events: ['checkout.session.completed'],
          },
        ],
      });
    }
    if (href.includes('api.mapmap.ai/geocode?')) {
      return jsonResponse({
        features: [
          {
            properties: {
              label: '100 S Baylen St, Pensacola, FL 32502',
              id: 'us:123',
              housenumber: '100',
              postcode: '32502',
              city: 'Pensacola',
              state: 'FL',
            },
            geometry: { coordinates: [-87.2164, 30.4111] },
          },
        ],
      });
    }
    if (href.includes('/route/v1/')) {
      return jsonResponse({
        code: 'Ok',
        routes: [{ distance: 16093.44, ...(includeDuration ? { duration: 1200 } : {}) }],
      });
    }
    if (href.includes('/v1/customers/')) {
      return jsonResponse({ id: 'cus_test_synthetic', metadata: { customer_id: 'synthetic' } });
    }
    if (href.endsWith('/v1/customers')) {
      return jsonResponse({ id: 'cus_test_synthetic' });
    }
    if (href.includes('/v1/checkout/sessions/')) {
      return jsonResponse({
        id: 'cs_test_valid',
        status: 'open',
        url: 'https://checkout.stripe.test/session',
        metadata: { checkout_kind: 'estimate_payment' },
      });
    }
    if (href.includes('/v1/checkout/sessions')) {
      checkoutPosts += 1;
      assert.equal(init?.method, 'POST');
      return jsonResponse({
        id: 'cs_test_valid',
        url: 'https://checkout.stripe.test/session',
        status: 'open',
      });
    }
    throw new Error(`unexpected provider call: ${href}`);
  };
  return { stub, postCount: () => checkoutPosts };
}

function validFacilityInput(engine: 'commercial' | 'church' = 'commercial') {
  const workload = calculateFacilityWorkload({
    cleanableSqft: 2000,
    restroomFixtures: 6,
    breakroom: false,
    facilityType: engine === 'church' ? 'church' : 'office',
    condition: 'average',
    traffic: 'average',
    flooring: 'mixed',
    firstClean: false,
    specialty: false,
  });
  const price = calculateFacilityPrice(workload, 'weekly', {
    oneWayMiles: 10,
    church: engine === 'church',
  });
  assert.ok(price.priced && price.tier === 'A');
  const tax = calculateServiceTax({
    serviceType: engine === 'church' ? 'church_cleaning' : 'commercial_cleaning',
    state: 'FL',
    zip: '32502',
    taxableBase: price.total,
    at: new Date('2026-10-28T12:00:00Z'),
  });
  assert.ok(tax.canCharge && tax.total !== null);
  return {
    workload,
    price,
    tax,
    fields: {
      request_type: 'facility_estimate',
      engine_type: engine,
      service_type: engine === 'church' ? 'church_cleaning' : 'commercial_cleaning',
      cleanable_sqft: '2000',
      restroom_fixtures: '6',
      frequency: 'weekly',
      condition: 'average',
      traffic: 'average',
      flooring: 'mixed',
      service_address: '100 S Baylen St',
      address_city: 'Pensacola',
      address_state: 'FL',
      zip: '32502',
      address_method: 'manual',
      address_confirmed: 'yes',
      pin_latitude: '30.411100',
      pin_longitude: '-87.216400',
      pin_adjusted: 'no',
      cleaning_subtotal: String(price.cleaningSubtotal),
      quoted_price: String(price.total),
      quoted_total: String(tax.total),
      quote_config_version: pricing.commercialPricing.configVersion.value,
      email: 'customer@example.test',
      name: 'Synthetic Customer',
      organization: engine === 'church' ? 'Synthetic Church' : 'Synthetic Facility',
      phone: '8500000000',
      terms_accepted: 'yes',
      terms_version: '2026-10-28.terms.v2',
    },
  };
}

function tierBFacilityInput() {
  const workload = calculateFacilityWorkload({
    cleanableSqft: 8000,
    restroomFixtures: 6,
    breakroom: false,
    facilityType: 'office',
    condition: 'average',
    traffic: 'average',
    flooring: 'mixed',
    firstClean: false,
    specialty: false,
  });
  const price = calculateFacilityPrice(workload, 'weekly', { oneWayMiles: 10 });
  assert.ok(price.priced && price.tier === 'B');
  return {
    price,
    fields: {
      request_type: 'facility_estimate',
      engine_type: 'commercial',
      service_type: 'commercial_cleaning',
      facility_type: 'office',
      cleanable_sqft: '8000',
      restroom_fixtures: '6',
      breakroom: 'none',
      condition: 'average',
      traffic: 'average',
      flooring: 'mixed',
      frequency: 'weekly',
      service_address: '100 S Baylen St',
      address_city: 'Pensacola',
      address_state: 'FL',
      zip: '32502',
      address_method: 'manual',
      address_confirmed: 'yes',
      pin_latitude: '30.411100',
      pin_longitude: '-87.216400',
      pin_adjusted: 'no',
      cleaning_subtotal: String(price.cleaningSubtotal),
      quoted_price: String(price.total),
      quote_config_version: pricing.commercialPricing.configVersion.value,
      email: 'customer@example.test',
      name: 'Synthetic Customer',
      organization: 'Synthetic Tier B Facility',
      phone: '8500000000',
      terms_accepted: 'yes',
      terms_version: '2026-10-28.terms.v2',
    } as Record<string, string>,
  };
}

async function activeGift(ledger: FakeLedger, valueCents = 50_000): Promise<GiftCertificateRecord> {
  const record: GiftCertificateRecord = {
    version: 1,
    code: 'SSGC-TEST-2345',
    status: 'active',
    valueCents,
    redeemedCents: 0,
    recipientName: 'Synthetic Recipient',
    purchaserName: 'Synthetic Purchaser',
    purchaserEmail: 'buyer@example.test',
    validFromDate: '2026-10-01',
    activatesAt: '2026-10-01T05:00:00.000Z',
    activationTimezone: 'America/Chicago',
    stripeEventId: 'evt_synthetic_gift',
    stripeSessionId: 'cs_synthetic_gift',
    issuedAt: '2026-10-01T12:00:00.000Z',
    history: [],
  };
  await issueGiftCertificate(ledger, record);
  return record;
}

test('readiness requires the key, webhook secret, notification and durable ledger', async () => {
  const ledger = new FakeLedger();
  const env = makeEnv(ledger);
  const { stub } = providerStub();
  await withFetch(stub, async () => {
    const ready = await paymentReadiness(env as never);
    assert.equal(ready.enabled, true);
    assert.equal(ready.mode, 'live');
    assert.equal(ready.checks.webhook_endpoint, true);
  });

  const noWebhook = makeEnv(ledger);
  delete (noWebhook as { STRIPE_WEBHOOK_SECRET?: string }).STRIPE_WEBHOOK_SECRET;
  const { stub: noWebhookStub } = providerStub();
  await withFetch(noWebhookStub, async () => {
    const ready = await paymentReadiness(noWebhook as never);
    assert.equal(ready.enabled, false);
    assert.equal(ready.checks.webhook_secret, false);
  });

  const missingEndpoint = makeEnv(ledger);
  const { stub: noEndpointStub } = providerStub();
  await withFetch(
    async (url) => {
      if (String(url).includes('/v1/webhook_endpoints')) {
        return jsonResponse({ data: [{ url: 'https://example.test/other', status: 'enabled', enabled_events: ['checkout.session.completed'] }] });
      }
      return noEndpointStub(url);
    },
    async () => {
      const ready = await paymentReadiness(missingEndpoint as never);
      assert.equal(ready.enabled, false);
      assert.equal(ready.checks.webhook_endpoint, false);
    },
  );
});

test('a test-mode key is not advertised on the production origin', async () => {
  const ledger = new FakeLedger();
  const env = { ...makeEnv(ledger), STRIPE_SECRET_KEY: `sk_test_${++secretSerial}` };
  const { stub } = providerStub();
  await withFetch(stub, async () => {
    const ready = await paymentReadiness(env as never);
    assert.equal(ready.enabled, false);
    assert.equal(ready.mode, 'test');
    assert.equal(ready.checks.mode_allowed, false);
  });
});

test('a valid facility quote creates one session at the server-calculated amount', async () => {
  const ledger = new FakeLedger();
  const env = makeEnv(ledger);
  const provider = providerStub();
  const { price, tax, fields: baseFields } = validFacilityInput();
  const fields = withHold(baseFields, ledger);
  let amountCents = '';

  const response = await withFetch(
    async (url, init) => {
      if (String(url).includes('/v1/checkout/sessions') && !String(url).includes('/v1/checkout/sessions/')) {
        const body = init?.body as URLSearchParams;
        amountCents = body.get('line_items[0][price_data][unit_amount]') ?? '';
        assert.equal(body.get('metadata[checkout_kind]'), 'estimate_payment');
        assert.equal(body.get('customer_update[email]'), null, 'Stripe rejects customer_update[email]');
        assert.match(body.get('metadata[checkout_attempt]') ?? '', /^[a-f0-9]{64}$/);
        assert.match(String(init?.headers && (init.headers as Record<string, string>)['Idempotency-Key']), /^ss-estimate-[a-f0-9]{64}-1$/);
      }
      return provider.stub(url, init);
    },
    () =>
      onRequestPost({
        request: jsonRequest({ fields, returnPath: '/estimate/commercial/' }),
        env,
      } as never),
  );

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, url: 'https://checkout.stripe.test/session' });
  assert.equal(amountCents, String(Math.round((tax.total ?? price.total) * 100)));
  assert.ok((tax.taxAmount ?? 0) > 0, 'Florida commercial service tax is included');
  assert.equal(provider.postCount(), 1);
  assert.ok(
    [...ledger.values.keys()].some((key) => key.startsWith('payments/checkouts/')),
    'the checkout attempt is recorded after the hold-backed session is created',
  );
});

test('a second checkout attempt supersedes the first active session for the same hold', async () => {
  const ledger = new FakeLedger();
  const db = checkoutDb();
  const env = { ...makeEnv(ledger), DB: db };
  const provider = providerStub();
  const { fields: baseFields } = validResidentialInput('standard');
  const fields = withHold(baseFields, ledger);

  const first = await withFetch(provider.stub, () =>
    onRequestPost({ request: jsonRequest({ fields, returnPath: '/estimate/' }), env } as never),
  );
  assert.equal(first.status, 200);

  const secondFields = { ...fields, email: 'updated@example.test' };
  const second = await withFetch(provider.stub, () =>
    onRequestPost({ request: jsonRequest({ fields: secondFields, returnPath: '/estimate/' }), env } as never),
  );
  assert.equal(second.status, 200);
  assert.equal(provider.postCount(), 2);

  const rows = db.raw
    .prepare('SELECT status, attempt FROM checkout_sessions WHERE booking_hold_id = ? ORDER BY created_at')
    .all(fields.booking_hold_id) as Array<{ status: string; attempt: string }>;
  assert.equal(rows.length, 2);
  assert.equal(rows[0]?.status, 'superseded');
  assert.equal(rows[1]?.status, 'open');
  const active = await getActiveCheckoutSlot(db, fields.booking_hold_id);
  assert.equal(active?.attempt, rows[1]?.attempt);
});

test('a Tier B facility quote cannot create a checkout session through the API', async () => {
  const ledger = new FakeLedger();
  const env = makeEnv(ledger);
  const provider = providerStub();
  const { fields: baseFields } = tierBFacilityInput();
  const fields = withHold(baseFields, ledger);
  const response = await withFetch(provider.stub, () =>
    onRequestPost({
      request: jsonRequest({ fields, returnPath: '/estimate/commercial/' }),
      env,
    } as never),
  );
  assert.equal(response.status, 400);
  const data = (await response.json()) as { error?: string; reason?: string };
  assert.equal(data.error, 'quote_not_payable');
  assert.equal(data.reason, 'facility_range');
  assert.equal(provider.postCount(), 0, 'no Stripe session for a Tier B range');
});

test('recurring Pay Now fails closed when the recurring flag is absent', async () => {
  const ledger = new FakeLedger();
  const env = makeEnv(ledger);
  const provider = providerStub();
  const { fields } = validResidentialInput('standard');
  const recurringFields = {
    ...fields,
    frequency: 'weekly',
    ongoing_frequency: 'weekly',
  };
  const response = await withFetch(provider.stub, () =>
    onRequestPost({
      request: jsonRequest({ fields: recurringFields, returnPath: '/estimate/residential/' }),
      env,
    } as never),
  );
  assert.equal(response.status, 409);
  assert.equal(((await response.json()) as { error?: string }).error, 'recurring_scheduling_gated');
  assert.equal(provider.postCount(), 0);
});

test('appointment Pay Now rejects a missing booking hold', async () => {
  const ledger = new FakeLedger();
  const env = makeEnv(ledger);
  const provider = providerStub();
  const { fields } = validResidentialInput('standard');
  const response = await withFetch(provider.stub, () =>
    onRequestPost({
      request: jsonRequest({ fields, returnPath: '/estimate/residential/' }),
      env,
    } as never),
  );
  assert.equal(response.status, 400);
  assert.equal(((await response.json()) as { error?: string }).error, 'booking_hold_required');
  assert.equal(provider.postCount(), 0);
});

test('appointment Pay Now rejects an expired booking hold', async () => {
  const ledger = new FakeLedger();
  const env = makeEnv(ledger);
  const provider = providerStub();
  const { fields: baseFields } = validResidentialInput('standard');
  const fields = withHold(baseFields, ledger);
  const holdKey = `booking/holds/${fields.booking_hold_id}.json`;
  const hold = JSON.parse(ledger.values.get(holdKey) ?? '{}') as { expiresAt?: string };
  hold.expiresAt = '2020-01-01T00:00:00.000Z';
  ledger.values.set(holdKey, JSON.stringify(hold));
  const response = await withFetch(provider.stub, () =>
    onRequestPost({
      request: jsonRequest({ fields, returnPath: '/estimate/residential/' }),
      env,
    } as never),
  );
  assert.equal(response.status, 400);
  assert.equal(((await response.json()) as { error?: string }).error, 'booking_hold_expired');
  assert.equal(provider.postCount(), 0);
});

test('facility Pay Now rejects a missing booking hold', async () => {
  const ledger = new FakeLedger();
  const env = makeEnv(ledger);
  const provider = providerStub();
  const { fields } = validFacilityInput();
  const response = await withFetch(provider.stub, () =>
    onRequestPost({
      request: jsonRequest({ fields, returnPath: '/estimate/commercial/' }),
      env,
    } as never),
  );
  assert.equal(response.status, 400);
  assert.equal(((await response.json()) as { error?: string }).error, 'booking_hold_required');
  assert.equal(provider.postCount(), 0);
});
test('repeated requests return the existing session instead of charging twice', async () => {
  const ledger = new FakeLedger();
  const env = makeEnv(ledger);
  const provider = providerStub();
  const { fields: baseFields } = validFacilityInput();
  const fields = withHold(baseFields, ledger);
  const run = () =>
    onRequestPost({
      request: jsonRequest({ fields, returnPath: '/estimate/commercial/' }),
      env,
    } as never);

  const first = await withFetch(provider.stub, run);
  assert.equal(first.status, 200);
  const second = await withFetch(provider.stub, run);
  assert.equal(second.status, 200);
  assert.deepEqual(await second.json(), { ok: true, url: 'https://checkout.stripe.test/session' });
  assert.equal(provider.postCount(), 1, 'the second call must reuse the open session');
});

test('client price manipulation is rejected before Stripe is called', async () => {
  const ledger = new FakeLedger();
  const env = makeEnv(ledger);
  const provider = providerStub();
  const { fields: baseFields } = validFacilityInput();
  const fields = withHold(baseFields, ledger);
  const response = await withFetch(provider.stub, () =>
    onRequestPost({
      request: jsonRequest({ fields: { ...fields, quoted_price: '1' }, returnPath: '/estimate/commercial/' }),
      env,
    } as never),
  );
  assert.equal(response.status, 400);
  const data = (await response.json()) as { error?: string; reason?: string };
  assert.equal(data.error, 'quote_not_payable');
  assert.equal(data.reason, 'price_mismatch');
  assert.equal(provider.postCount(), 0);
});

test('a small server price difference requires explicit acceptance before checkout', async () => {
  const ledger = new FakeLedger();
  const env = makeEnv(ledger);
  const provider = providerStub();
  const { price, tax, fields: baseFields } = validFacilityInput();
  const fields = withHold(baseFields, ledger);
  const changed = { ...fields, quoted_price: String(Number(price.total) - 1) };
  const first = await withFetch(provider.stub, () =>
    onRequestPost({
      request: jsonRequest({ fields: changed, returnPath: '/estimate/commercial/' }),
      env,
    } as never),
  );
  assert.equal(first.status, 409);
  const changedBody = (await first.json()) as {
    error?: string;
    amount?: number;
    quotedAmount?: number;
  };
  assert.equal(changedBody.error, 'quote_changed');
  assert.equal(changedBody.amount, tax.total);
  assert.equal(changedBody.quotedAmount, Number(price.total) - 1);
  assert.equal(provider.postCount(), 0, 'no session before explicit acceptance');

  const accepted = await withFetch(provider.stub, () =>
    onRequestPost({
      request: jsonRequest({
        fields: changed,
        returnPath: '/estimate/commercial/',
        acceptRecalculated: true,
        acceptedAmount: tax.total,
      }),
      env,
    } as never),
  );
  assert.equal(accepted.status, 200);
  assert.equal(provider.postCount(), 1);
});

test('a facility payment without a server-confirmed street address is reservation-only', async () => {
  const ledger = new FakeLedger();
  const env = makeEnv(ledger);
  const provider = providerStub();
  const { fields: baseFields } = validFacilityInput();
  const fields = withHold(baseFields, ledger);
  const response = await withFetch(provider.stub, () =>
    onRequestPost({
      request: jsonRequest({
        fields: {
          ...fields,
          service_address: '',
          address_method: 'gps',
          address_confirmed: 'yes',
        },
        returnPath: '/estimate/commercial/',
      }),
      env,
    } as never),
  );
  assert.equal(response.status, 400);
  const data = (await response.json()) as { reason?: string };
  assert.equal(data.reason, 'address_required');
  assert.equal(provider.postCount(), 0);
});

function validResidentialInput(
  serviceType: 'standard' | 'str_turnover',
  options: { supportive?: boolean; frequency?: 'one_time' | 'weekly' | 'biweekly' | 'monthly' } = {},
) {
  const isStr = serviceType === 'str_turnover';
  const frequency = options.frequency ?? 'one_time';
  const input = {
    serviceType,
    propertyType: isStr ? ('condo' as const) : ('house' as const),
    squareFeet: isStr ? 900 : 1600,
    bedrooms: isStr ? 2 : 3,
    fullBaths: 2,
    halfBaths: 0,
    ...(isStr ? { beds: 2 } : {}),
    frequency,
    condition: 'maintained' as const,
    lastClean: 'within_month' as const,
    addonIds: [],
    zip: '32502',
    destinationConfirmed: true,
    pets: 'none' as const,
    ...(options.supportive ? { supportiveEligible: true } : {}),
  };
  const context = {
    travel: {
      routed: {
        oneWayMiles: 10,
        durationMinutes: 30,
        gasPrice: 3.1,
        gasPriceSource: 'configured_reference' as const,
        provider: 'mapmap',
        method: 'route' as const,
        verified: true,
      },
      includedOneWayMiles: travelConfig.includedOneWayMiles,
      mpg: travelConfig.mpg,
      wearPerMile: travelConfig.wearPerMile,
      referenceGasPrice: travelConfig.fallbackGasPrice,
      zoneAdjustments: {
        core: pricing.travel.zoneAdjustments.core.value,
        surrounding: pricing.travel.zoneAdjustments.surrounding.value,
      },
      maxInstantDistanceMiles: travelConfig.maxInstantDistanceMiles,
      maxDrivingMinutes: travelConfig.maxDrivingMinutes,
      reviewBandMinutes: travelConfig.reviewBandMinutes,
    },
  };
  const result = calculateEstimate(input, context);
  const amount = selectInstantAmount(result);
  assert.ok(result.status === 'estimated' && amount !== null);
  return {
    amount,
    result,
    fields: {
      request_type: 'reservation_request',
      estimate_status: 'estimated',
      service_type: serviceType,
      property_type: input.propertyType,
      square_feet: String(input.squareFeet),
      bedrooms: String(input.bedrooms),
      full_baths: '2',
      half_baths: '0',
      ...(isStr ? { beds: '2' } : {}),
      frequency,
      condition: 'maintained',
      last_cleaned: 'within_month',
      pets: 'none',
      ...(options.supportive ? { supportive_eligible: 'yes' } : {}),
      ...(result.ongoing
        ? {
            initial_deep_clean_required: 'yes',
            initial_deep_clean_acknowledged: 'yes',
            first_visit_total: String(amount),
            ongoing_regular_price_per_visit: String(result.ongoing.regularPerVisitPrice),
            ongoing_price_per_visit: String(result.ongoing.perVisitPrice),
            ongoing_frequency: result.ongoing.frequency,
          }
        : {}),
      addon_ids: '',
      zip: '32502',
      service_address: '100 S Baylen St',
      address_city: 'Pensacola',
      address_state: 'FL',
      address_method: 'manual',
      address_confirmed: 'yes',
      pin_latitude: '30.411100',
      pin_longitude: '-87.216400',
      pin_adjusted: 'no',
      quoted_price: String(amount),
      quote_reference: 'SS-20261027-ABC123',
      quote_config_version: pricing.instantQuote.configVersion.value,
      email: 'customer@example.test',
      name: 'Synthetic Customer',
      phone: '8500000000',
      terms_accepted: 'yes',
      terms_version: '2026-10-28.terms.v2',
    } as Record<string, string>,
  };
}

function withHold(fields: Record<string, string>, ledger: FakeLedger): Record<string, string> {
  const start = fields.booking_slot_start ?? '2026-11-03T13:00:00.000Z';
  const end = fields.booking_slot_end ?? '2026-11-03T15:00:00.000Z';
  const id = `2026-11-03__${randomUUID()}`;
  const pinLatitude = fields.pin_latitude ?? '30.411100';
  const pinLongitude = fields.pin_longitude ?? '-87.216400';
  const reference = fields.quote_reference ?? `FAC-TEST-${id}`;
  const hold = {
    version: 1,
    id,
    date: '2026-11-03',
    start,
    end,
    durationMinutes: 120,
    destination: { lat: Number(pinLatitude), lng: Number(pinLongitude) },
    locationText: fields.service_address ?? '100 S Baylen St',
    reference,
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
    status: 'held',
  };
  ledger.values.set(`booking/holds/${id}.json`, JSON.stringify(hold));
  return {
    ...fields,
    pin_latitude: pinLatitude,
    pin_longitude: pinLongitude,
    quote_reference: reference,
    booking_hold_id: id,
    booking_slot_start: start,
    booking_slot_end: end,
    booking_hold_expires_at: hold.expiresAt,
  };
}
for (const serviceType of ['standard', 'str_turnover'] as const) {
  test(`${serviceType} exact verified quote creates checkout at the server amount`, async () => {
    const ledger = new FakeLedger();
    const env = makeEnv(ledger);
    const provider = providerStub();
    const { amount, fields: baseFields } = validResidentialInput(serviceType);
    const fields = withHold(baseFields, ledger);
    const response = await withFetch(provider.stub, () =>
      onRequestPost({
        request: jsonRequest({ fields, returnPath: serviceType === 'str_turnover' ? '/estimate/str/' : '/estimate/residential/' }),
        env,
      } as never),
    );
    assert.equal(response.status, 200);
    assert.equal(provider.postCount(), 1);
    assert.equal(amount > 0, true);
  });
}

test('a Stripe parameter failure is retained so a retry advances the idempotency key', async () => {
  const ledger = new FakeLedger();
  const env = makeEnv(ledger);
  const provider = providerStub();
  const keys: string[] = [];
  let posts = 0;
  const { fields: baseFields } = validResidentialInput('standard');
  const fields = withHold(baseFields, ledger);
  const fetcher = async (url: string | URL, init?: RequestInit) => {
    if (String(url).includes('/v1/checkout/sessions') && !String(url).includes('/v1/checkout/sessions/')) {
      posts += 1;
      keys.push(new Headers(init?.headers).get('Idempotency-Key') ?? '');
      if (posts === 1) {
        return jsonResponse({
          error: {
            code: 'parameter_unknown',
            type: 'invalid_request_error',
            param: 'customer_update[email]',
            message: 'Received unknown parameter: customer_update[email]',
          },
        }, 400);
      }
      return jsonResponse({ id: 'cs_retry', url: 'https://checkout.stripe.test/retry' });
    }
    return provider.stub(url, init);
  };
  const first = await withFetch(fetcher, () =>
    onRequestPost({
      request: jsonRequest({ fields, returnPath: '/estimate/residential/' }),
      env,
    } as never),
  );
  assert.equal(first.status, 502);
  const second = await withFetch(fetcher, () =>
    onRequestPost({
      request: jsonRequest({ fields, returnPath: '/estimate/residential/' }),
      env,
    } as never),
  );
  const secondBody = await second.json();
  assert.equal(second.status, 200, JSON.stringify(secondBody));
  assert.equal(posts, 2);
  assert.match(keys[0] ?? '', /-1$/);
  assert.match(keys[1] ?? '', /-2$/, 'the retry must not reuse Stripe cached failure idempotency');
});

test('a residential route without a driving duration cannot create checkout', async () => {
  const ledger = new FakeLedger();
  const env = makeEnv(ledger);
  const provider = providerStub({ includeDuration: false });
  const { fields: baseFields } = validResidentialInput('standard');
  const fields = withHold(baseFields, ledger);
  const response = await withFetch(provider.stub, () =>
    onRequestPost({
      request: jsonRequest({ fields, returnPath: '/estimate/residential/' }),
      env,
    } as never),
  );
  assert.equal(response.status, 400);
  const data = (await response.json()) as { error?: string; reason?: string };
  assert.equal(data.error, 'quote_not_payable');
  assert.equal(data.reason, 'quote_not_verified');
  assert.equal(provider.postCount(), 0);
});

test('church Tier A uses the discounted server total and creates checkout', async () => {
  const ledger = new FakeLedger();
  const env = makeEnv(ledger);
  const provider = providerStub();
  const { price, fields: baseFields } = validFacilityInput('church');
  const fields = withHold(baseFields, ledger);
  const response = await withFetch(provider.stub, () =>
    onRequestPost({
      request: jsonRequest({ fields, returnPath: '/estimate/church/' }),
      env,
    } as never),
  );
  assert.equal(response.status, 200);
  assert.equal(provider.postCount(), 1);
  assert.ok(price.total < price.cleaningSubtotal);
});

test('a preliminary residential quote cannot be paid', async () => {
  const ledger = new FakeLedger();
  const env = makeEnv(ledger);
  const { fields: baseFields } = validResidentialInput('standard');
  const fields = withHold(baseFields, ledger);
  const provider = providerStub();
  const response = await withFetch(
    async (url, init) => {
      if (String(url).includes('/route/v1/')) {
        return jsonResponse({ code: 'quota-exceeded' }, 429);
      }
      return provider.stub(url, init);
    },
    () =>
      onRequestPost({
        request: jsonRequest({ fields, returnPath: '/estimate/residential/' }),
        env,
      } as never),
  );
  assert.equal(response.status, 400);
  const data = (await response.json()) as { reason?: string };
  assert.equal(data.reason, 'quote_not_verified');
  assert.equal(provider.postCount(), 0);
});
test('concurrent Pay Now requests cannot create two Checkout Sessions', async () => {
  const ledger = new FakeLedger();
  const env = makeEnv(ledger);
  const provider = providerStub();
  const { fields: baseFields } = validFacilityInput();
  const fields = withHold(baseFields, ledger);
  const call = () =>
    onRequestPost({
      request: jsonRequest({ fields, returnPath: '/estimate/commercial/' }),
      env,
    } as never);

  const responses = await withFetch(provider.stub, () => Promise.all([call(), call()]));
  assert.equal(provider.postCount(), 1, 'only one Stripe Checkout Session may be created');
  const statuses = responses.map((response) => response.status).sort();
  assert.ok(statuses.includes(200), 'one request returns the session');
  assert.ok(statuses.every((status) => status === 200 || status === 409));
});
test('a gift certificate reduces the Stripe charge and reserves its balance', async () => {
  const ledger = new FakeLedger();
  const env = { ...makeEnv(ledger), WEB3FORMS_ENDPOINT: 'https://notify.test/submit' };
  await activeGift(ledger);
  const provider = providerStub();
  const { price, tax, fields: baseFields } = validFacilityInput();
  const fields = withHold(baseFields, ledger);
  const totalCents = Math.round((tax.total ?? price.total) * 100);
  let unitAmount = '';

  const response = await withFetch(
    async (url, init) => {
      if (String(url) === 'https://notify.test/submit') return jsonResponse({ success: true });
      if (String(url).includes('/v1/checkout/sessions') && !String(url).includes('/v1/checkout/sessions/')) {
        const body = init?.body as URLSearchParams;
        unitAmount = body.get('line_items[0][price_data][unit_amount]') ?? '';
        assert.equal(body.get('metadata[gift_applied_cents]'), '5000');
        assert.equal(body.get('metadata[total_amount_cents]'), String(totalCents));
      }
      return provider.stub(url, init);
    },
    () =>
      onRequestPost({
        request: jsonRequest({
          fields: { ...fields, gift_code: 'ssgc-test-2345', gift_apply_amount: '50' },
          returnPath: '/estimate/commercial/',
        }),
        env,
      } as never),
  );

  assert.equal(response.status, 200);
  assert.equal(provider.postCount(), 1);
  assert.equal(unitAmount, String(totalCents - 5000));
  const gift = await lookupGiftCertificate(ledger, 'SSGC-TEST-2345');
  assert.ok(gift);
  assert.equal(gift.reservations?.[0]?.amountCents, 5000);
  assert.equal(gift.reservations?.[0]?.status, 'reserved');
  assert.equal(remainingCents(gift), 45_000);
});

test('a gift certificate covering the full total completes without a card charge', async () => {
  const ledger = new FakeLedger();
  const env = { ...makeEnv(ledger), WEB3FORMS_ENDPOINT: 'https://notify.test/submit' };
  await activeGift(ledger, 500_000);
  const provider = providerStub();
  const { fields: baseFields } = validFacilityInput();
  const fields = withHold(baseFields, ledger);
  let ownerNotified = false;

  const response = await withFetch(
    async (url, init) => {
      if (String(url) === 'https://notify.test/submit') {
        ownerNotified = true;
        return jsonResponse({ success: true });
      }
      return provider.stub(url, init);
    },
    () =>
      onRequestPost({
        request: jsonRequest({ fields: { ...fields, gift_code: 'SSGC-TEST-2345' }, returnPath: '/estimate/commercial/' }),
        env,
      } as never),
  );

  assert.equal(response.status, 200);
  const data = (await response.json()) as { giftOrder?: boolean; url?: string; pricePaidByGift?: number };
  assert.equal(data.giftOrder, true);
  assert.ok(data.pricePaidByGift && data.pricePaidByGift > 0);
  assert.equal(provider.postCount(), 0, 'no Stripe session is created for a gift-covered order');
  assert.equal(ownerNotified, true);

  const gift = await lookupGiftCertificate(ledger, 'SSGC-TEST-2345');
  assert.ok(gift);
  assert.equal(gift.status, 'active');
  assert.ok(gift.redeemedCents > 0);
  assert.equal(gift.reservations?.[0]?.status, 'committed');

  const attempt = new URL(data.url ?? '').searchParams.get('gift_order');
  assert.match(attempt ?? '', /^[a-f0-9]{64}$/);
  const checkout = ledger.json<{ status?: string; gift?: { paidByGift?: boolean } }>(
    `payments/checkouts/${attempt}`,
  );
  assert.equal(checkout?.status, 'completed');
  assert.equal(checkout?.gift?.paidByGift, true);

  const status = await onRequestGet({
    request: new Request(
      `https://example.test/api/estimate-checkout?gift_order=${attempt}`,
    ),
    env,
  } as never);
  assert.equal(status.status, 200);
  const statusData = (await status.json()) as {
    paid?: boolean;
    giftOrder?: boolean;
    giftApplied?: number;
    photosOutstanding?: boolean;
  };
  assert.equal(statusData.paid, true);
  assert.equal(statusData.giftOrder, true);
  assert.equal(statusData.photosOutstanding, false);

  const invalid = await onRequestGet({
    request: new Request('https://example.test/api/estimate-checkout?gift_order=not-a-hash'),
    env,
  } as never);
  assert.equal(invalid.status, 400);
});

test('an unknown gift code is rejected before any Stripe session or reservation', async () => {
  const ledger = new FakeLedger();
  const env = makeEnv(ledger);
  const provider = providerStub();
  const { fields: baseFields } = validFacilityInput();
  const fields = withHold(baseFields, ledger);
  const response = await withFetch(provider.stub, () =>
    onRequestPost({
      request: jsonRequest({ fields: { ...fields, gift_code: 'SSGC-AAAA-2222' }, returnPath: '/estimate/commercial/' }),
      env,
    } as never),
  );
  assert.equal(response.status, 404);
  assert.equal(((await response.json()) as { error?: string }).error, 'gift_not_found');
  assert.equal(provider.postCount(), 0);
});


test('checkout accepts a confirmed property pin for structural payment eligibility', async () => {
  const ledger = new FakeLedger();
  const env = makeEnv(ledger);
  const provider = providerStub();
  const { fields: baseFields } = validResidentialInput('standard');
  const fields = withHold(baseFields, ledger);
  const pinFields = {
    ...fields,
    service_address: '12345 Rural Lane',
    address_city: 'Pensacola',
    address_state: 'FL',
    zip: '32502',
    pin_latitude: '30.719000',
    pin_longitude: '-87.442800',
    pin_precision: 'pin',
    pin_adjusted: 'yes',
  };
  const response = await withFetch(provider.stub, () =>
    onRequestPost({
      request: jsonRequest({ fields: pinFields, returnPath: '/estimate/residential/' }),
      env,
    } as never),
  );
  const data = (await response.json()) as { ok?: boolean; reason?: string };
  assert.equal(response.status, 200);
  assert.equal(data.ok, true, 'the confirmed property pin passes structural checkout verification');
  assert.equal(provider.postCount(), 1, 'a server-priced checkout session is created');
});

async function activeCheckoutPromotion(
  db: TestD1,
  input: {
    code: string;
    name: string;
    valueCents: number;
    percent?: number;
    kind?: 'fixed' | 'percent';
    supportiveStackable?: boolean;
    minPurchaseCents?: number;
  },
): Promise<void> {
  db.raw
    .prepare(
      `INSERT INTO promotions
        (id, name, code, kind, value_cents, percent, services_json, branches_json,
         min_purchase_cents, max_discount_cents, starts_at, expires_at, max_redemptions,
         per_customer_limit, first_visit_only, combinable, status, scope, supportive_stackable)
       VALUES (?, ?, ?, ?, ?, ?, '["standard"]', '["branch_pensacola"]', ?, ?, '2026-01-01T00:00:00Z',
               '2027-12-31T23:59:59Z', 100, 1, 1, 0, 'active', 'cleaning', ?)
       ON CONFLICT(code) DO UPDATE SET
         name = excluded.name,
         kind = excluded.kind,
         value_cents = excluded.value_cents,
         percent = excluded.percent,
         services_json = excluded.services_json,
         branches_json = excluded.branches_json,
         min_purchase_cents = excluded.min_purchase_cents,
         max_discount_cents = excluded.max_discount_cents,
         starts_at = excluded.starts_at,
         expires_at = excluded.expires_at,
         max_redemptions = excluded.max_redemptions,
         per_customer_limit = 1,
         first_visit_only = 1,
         combinable = 0,
         supportive_stackable = excluded.supportive_stackable,
         status = 'active',
         scope = 'cleaning',
         booking_deadline_at = NULL,
         service_deadline_at = NULL`,
    )
    .run(
      `promo_${input.code.toLowerCase()}`,
      input.name,
      input.code,
      input.kind ?? 'fixed',
      input.valueCents,
      input.percent ?? 0,
      input.minPurchaseCents ?? 0,
      input.valueCents,
      input.supportiveStackable ? 1 : 0,
    );
}

test('a promotion and Community Support never compound on the same charge', async () => {
  const ledger = new FakeLedger();
  const db = checkoutDb();
  await activeCheckoutPromotion(db, {
    code: 'THANKS75',
    name: 'Thanksgiving Deep Clean Special',
    valueCents: 7500,
    supportiveStackable: true,
    minPurchaseCents: 20000,
  });
  const env = { ...makeEnv(ledger), DB: db };
  const provider = providerStub();
  const { amount, result, fields: baseFields } = validResidentialInput('standard', { supportive: true });
  const fields = withHold(baseFields, ledger);
  const automaticCents = Math.round((result.pricing.discount?.amount ?? 0) * 100);
  const promotionBaseCents = Math.round(amount * 100) + automaticCents;
  let unitAmount = '';
  let promotionCode = '';
  let receiptDiscount = '';

  const response = await withFetch(
    async (url, init) => {
      if (String(url).includes('/v1/checkout/sessions') && !String(url).includes('/v1/checkout/sessions/')) {
        const body = init?.body as URLSearchParams;
        unitAmount = body.get('line_items[0][price_data][unit_amount]') ?? '';
        promotionCode = body.get('metadata[promotion_code]') ?? '';
        receiptDiscount = body.get('metadata[promotion_discount_cents]') ?? '';
      }
      return provider.stub(url, init);
    },
    () =>
      onRequestPost({
        request: jsonRequest({
          fields: { ...fields, promotion_code: 'THANKS75' },
          returnPath: '/estimate/residential/',
        }),
        env,
      } as never),
  );

  assert.equal(response.status, 200, JSON.stringify(await response.clone().json()));
  assert.equal(unitAmount, String(promotionBaseCents - 7500), 'the larger promotion replaces—not stacks on—the same line');
  assert.equal(promotionCode, 'THANKS75');
  assert.equal(receiptDiscount, '7500');
});

test('a displayed promotion total is accepted against the matching server promotion', async () => {
  const ledger = new FakeLedger();
  const db = checkoutDb();
  await activeCheckoutPromotion(db, {
    code: 'THANKS75',
    name: 'Thanksgiving Deep Clean Special',
    valueCents: 7500,
    supportiveStackable: true,
    minPurchaseCents: 20000,
  });
  const env = { ...makeEnv(ledger), DB: db };
  const provider = providerStub();
  const { amount, result, fields: baseFields } = validResidentialInput('standard', { supportive: true });
  const fields = withHold(baseFields, ledger);
  const automaticCents = Math.round((result.pricing.discount?.amount ?? 0) * 100);
  const finalCents = Math.round(amount * 100) + automaticCents - 7500;
  let unitAmount = '';
  const response = await withFetch(
    async (url, init) => {
      if (String(url).includes('/v1/checkout/sessions') && !String(url).includes('/v1/checkout/sessions/')) {
        const body = init?.body as URLSearchParams;
        unitAmount = body.get('line_items[0][price_data][unit_amount]') ?? '';
      }
      return provider.stub(url, init);
    },
    () =>
      onRequestPost({
        request: jsonRequest({
          fields: {
            ...fields,
            promotion_code: 'THANKS75',
            quoted_total: (finalCents / 100).toFixed(2),
          },
          acceptedAmount: finalCents / 100,
          acceptRecalculated: true,
          returnPath: '/estimate/residential/',
        }),
        env,
      } as never),
  );
  assert.equal(response.status, 200, JSON.stringify(await response.clone().json()));
  assert.equal(unitAmount, String(finalCents));
});

test('FRIENDS15 never stacks with Community Support and replaces it only when larger', async () => {
  const ledger = new FakeLedger();
  const db = checkoutDb();
  await activeCheckoutPromotion(db, {
    code: 'FRIENDS15',
    name: 'Friends',
    valueCents: 0,
    percent: 15,
    kind: 'percent',
    supportiveStackable: false,
  });
  const env = { ...makeEnv(ledger), DB: db };
  const provider = providerStub();
  const { amount, result, fields: baseFields } = validResidentialInput('standard', { supportive: true });
  const fields = withHold(baseFields, ledger);
  const automaticCents = Math.round((result.pricing.discount?.amount ?? 0) * 100);
  const promotionBaseCents = Math.round(amount * 100) + automaticCents;
  const expectedDiscount = Math.round((promotionBaseCents * 15) / 100);
  let unitAmount = '';
  let promotionCode = '';

  const response = await withFetch(
    async (url, init) => {
      if (String(url).includes('/v1/checkout/sessions') && !String(url).includes('/v1/checkout/sessions/')) {
        const body = init?.body as URLSearchParams;
        unitAmount = body.get('line_items[0][price_data][unit_amount]') ?? '';
        promotionCode = body.get('metadata[promotion_code]') ?? '';
      }
      return provider.stub(url, init);
    },
    () =>
      onRequestPost({
        request: jsonRequest({
          fields: { ...fields, promotion_code: 'FRIENDS15' },
          returnPath: '/estimate/residential/',
        }),
        env,
      } as never),
  );

  assert.equal(response.status, 200, JSON.stringify(await response.clone().json()));
  assert.equal(promotionCode, 'FRIENDS15');
  assert.equal(unitAmount, String(promotionBaseCents - expectedDiscount));
});

test('HOLIDAY15 applies to the first visit while Community Support stays on future recurring visits', async () => {
  const ledger = new FakeLedger();
  const db = checkoutDb();
  await activeCheckoutPromotion(db, {
    code: 'HOLIDAY15',
    name: 'Holidays',
    valueCents: 0,
    percent: 15,
    kind: 'percent',
    supportiveStackable: true,
  });
  const env = { ...makeEnv(ledger), DB: db, RECURRING_SCHEDULING_ENABLED: 'true' };
  const provider = providerStub();
  const { amount, result, fields: baseFields } = validResidentialInput('standard', {
    supportive: true,
    frequency: 'weekly',
  });
  assert.ok(result.ongoing, 'the recurring rate is present');
  assert.equal(result.pricing.discount, null, 'Community Support is not taken off the first visit');
  const ongoingDiscount = result.ongoing.pricing.discounts.find((discount) => discount.source === 'supportive');
  assert.ok(ongoingDiscount && ongoingDiscount.amount > 0, 'Community Support is allocated to ongoing visits');
  assert.ok(result.ongoing.regularPerVisitPrice > result.ongoing.perVisitPrice);
  const fields = withHold(baseFields, ledger);
  const promotionBaseCents = Math.round(amount * 100);
  const expectedDiscount = Math.round((promotionBaseCents * 15) / 100);
  let unitAmount = '';
  let promotionCode = '';
  let receiptDiscount = '';

  const response = await withFetch(
    async (url, init) => {
      if (String(url).includes('/v1/checkout/sessions') && !String(url).includes('/v1/checkout/sessions/')) {
        const body = init?.body as URLSearchParams;
        unitAmount = body.get('line_items[0][price_data][unit_amount]') ?? '';
        promotionCode = body.get('metadata[promotion_code]') ?? '';
        receiptDiscount = body.get('metadata[promotion_discount_cents]') ?? '';
      }
      return provider.stub(url, init);
    },
    () =>
      onRequestPost({
        request: jsonRequest({
          fields: { ...fields, promotion_code: 'HOLIDAY15' },
          returnPath: '/estimate/residential/',
        }),
        env,
      } as never),
  );

  assert.equal(response.status, 200, JSON.stringify(await response.clone().json()));
  assert.equal(promotionCode, 'HOLIDAY15');
  assert.equal(receiptDiscount, String(expectedDiscount));
  assert.equal(unitAmount, String(promotionBaseCents - expectedDiscount), 'only HOLIDAY15 reduces the first-visit charge');
});

test('a valid but smaller submitted promotion never removes the better automatic discount', async () => {
  const ledger = new FakeLedger();
  const db = checkoutDb();
  await activeCheckoutPromotion(db, {
    code: 'SMALL15',
    name: 'Small synthetic promotion',
    valueCents: 1500,
  });
  const env = { ...makeEnv(ledger), DB: db };
  const provider = providerStub();
  const { amount, fields: baseFields } = validResidentialInput('standard', { supportive: true });
  const fields = withHold(baseFields, ledger);
  let unitAmount = '';

  const response = await withFetch(
    async (url, init) => {
      if (String(url).includes('/v1/checkout/sessions') && !String(url).includes('/v1/checkout/sessions/')) {
        const body = init?.body as URLSearchParams;
        unitAmount = body.get('line_items[0][price_data][unit_amount]') ?? '';
        assert.equal(body.get('metadata[promotion_code]'), null, 'the smaller code is not applied');
      }
      return provider.stub(url, init);
    },
    () =>
      onRequestPost({
        request: jsonRequest({
          fields: { ...fields, promotion_code: 'SMALL15' },
          returnPath: '/estimate/residential/',
        }),
        env,
      } as never),
  );

  assert.equal(response.status, 200, JSON.stringify(await response.clone().json()));
  assert.equal(unitAmount, String(Math.round(amount * 100)));
});

test('a promotion is applied before gift-certificate value at checkout', async () => {
  const ledger = new FakeLedger();
  const db = checkoutDb();
  await activeCheckoutPromotion(db, {
    code: 'THANKS75',
    name: 'Thanksgiving Deep Clean Special',
    valueCents: 7500,
    supportiveStackable: true,
    minPurchaseCents: 20000,
  });
  await activeGift(ledger, 10_000);
  const env = { ...makeEnv(ledger), DB: db, WEB3FORMS_ENDPOINT: 'https://notify.test/submit' };
  const provider = providerStub();
  const { amount, result, fields: baseFields } = validResidentialInput('standard', { supportive: true });
  const fields = withHold(baseFields, ledger);
  const automaticCents = Math.round((result.pricing.discount?.amount ?? 0) * 100);
  const promotionBaseCents = Math.round(amount * 100) + automaticCents;
  let unitAmount = '';
  let giftApplied = '';

  const response = await withFetch(
    async (url, init) => {
      if (String(url) === 'https://notify.test/submit') return jsonResponse({ success: true });
      if (String(url).includes('/v1/checkout/sessions') && !String(url).includes('/v1/checkout/sessions/')) {
        const body = init?.body as URLSearchParams;
        unitAmount = body.get('line_items[0][price_data][unit_amount]') ?? '';
        giftApplied = body.get('metadata[gift_applied_cents]') ?? '';
      }
      return provider.stub(url, init);
    },
    () =>
      onRequestPost({
        request: jsonRequest({
          fields: {
            ...fields,
            promotion_code: 'THANKS75',
            gift_code: 'SSGC-TEST-2345',
            gift_apply_amount: '100',
          },
          returnPath: '/estimate/residential/',
        }),
        env,
      } as never),
  );

  assert.equal(response.status, 200, JSON.stringify(await response.clone().json()));
  assert.equal(giftApplied, '10000');
  assert.equal(unitAmount, String(promotionBaseCents - 7500 - 10_000));
});

test('pre-payment signing blocks checkout, then the resume token completes the same session without a duplicate Stripe call', async () => {
  const ledger = new FakeLedger();
  const db = checkoutDb();
  const env = { ...makeEnv(ledger), DB: db };
  const provider = providerStub();
  const { fields: baseFields } = validResidentialInput('standard');
  const fields = withHold(baseFields, ledger);
  const customerId = `cust_${randomUUID()}`;
  const propertyId = `prop_${randomUUID()}`;
  const requestId = `request_${randomUUID()}`;
  const templateId = `tmpl_${randomUUID()}`;
  const bundleId = `bundle_${randomUUID()}`;
  const email = `docusign-${randomUUID()}@example.test`;
  db.raw.prepare("INSERT INTO customers (id, primary_branch_id, first_name, last_name, status) VALUES (?, 'branch_pensacola', 'Synthetic', 'Checkout Customer', 'active')").run(customerId);
  db.raw.prepare("INSERT INTO customer_contacts (id, customer_id, kind, value, normalized_value, is_primary) VALUES (?, ?, 'email', ?, ?, 1)").run(`cc_${randomUUID()}`, customerId, email, email);
  db.raw.prepare("INSERT INTO properties (id, customer_id, branch_id, label, line1, city, state, postal_code, status) VALUES (?, ?, 'branch_pensacola', 'Home', '100 S Baylen St', 'Pensacola', 'FL', '32502', 'active')").run(propertyId, customerId);
  db.raw.prepare(
    `INSERT INTO booking_requests
     (id, hold_id, branch_id, customer_id, property_id, status, quote_reference, requested_date, start_at, end_at, duration_minutes, payload_json)
     VALUES (?, ?, 'branch_pensacola', ?, ?, 'pending', ?, '2026-11-03', ?, ?, 120, ?)`,
  ).run(requestId, fields.booking_hold_id, customerId, propertyId, fields.quote_reference, fields.booking_slot_start, fields.booking_slot_end, JSON.stringify({ ...fields, email }));
  const content = 'Service agreement for {{customer.legal_name}} at {{property.address}}. Price: {{price.summary}}.';
  db.raw.prepare(
    `INSERT INTO document_templates (id, title, category, version, status, source_kind, content_text, content_sha256, signer_party)
     VALUES (?, 'Checkout Agreement', 'residential', '1.0', 'approved', 'text', ?, ?, 'customer')`,
  ).run(templateId, content, await sha256Hex(content));
  db.raw.prepare(
    `INSERT INTO document_bundles (id, code, name, service_category, subject_type, status, version, is_system)
     VALUES (?, 'customer.residential', 'Residential agreement', 'residential', 'customer', 'active', 1, 0)`,
  ).run(bundleId);
  db.raw.prepare(
    `INSERT INTO document_bundle_items (bundle_id, template_id, sort_order, required, enforcement_stage)
     VALUES (?, ?, 0, 1, 'before_payment')`,
  ).run(bundleId, templateId);

  const blocked = await withFetch(provider.stub, () =>
    onRequestPost({
      request: jsonRequest({ fields: { ...fields, email }, returnPath: '/estimate/residential/' }),
      env,
    } as never),
  );
  assert.equal(blocked.status, 409);
  const blockedBody = (await blocked.json()) as { error?: string; signingUrl?: string };
  assert.equal(blockedBody.error, 'documents_required');
  assert.ok(blockedBody.signingUrl?.startsWith('/document-sign/?token='));
  assert.equal(provider.postCount(), 0, 'no Stripe call while the agreement is unsigned');

  const signingUrl = new URL(blockedBody.signingUrl ?? '', 'https://example.test');
  const token = signingUrl.searchParams.get('token') ?? '';
  const resume = signingUrl.searchParams.get('resume') ?? '';
  assert.ok(token);
  assert.ok(resume);
  await signSigningRequest(db, token, {
    signerName: 'Synthetic Checkout Customer',
    signerEmail: email,
    consent: true,
    signatures: { [templateId]: { value: 'Synthetic Checkout Customer' } },
    request: new Request('https://example.test/api/document-sign', {
      headers: { 'CF-Connecting-IP': '203.0.113.77', 'User-Agent': 'synthetic-test' },
    }),
  });

  const resumed = await withFetch(provider.stub, () =>
    onRequestPost({
      request: jsonRequest({ resume_token: resume }),
      env,
    } as never),
  );
  assert.equal(resumed.status, 200, JSON.stringify(await resumed.clone().json()));
  const resumedBody = (await resumed.json()) as { ok?: boolean; url?: string };
  assert.equal(resumedBody.ok, true);
  assert.equal(resumedBody.url, 'https://checkout.stripe.test/session');
  assert.equal(provider.postCount(), 1);

  const repeated = await withFetch(provider.stub, () =>
    onRequestPost({
      request: jsonRequest({ resume_token: resume }),
      env,
    } as never),
  );
  assert.equal(repeated.status, 200);
  assert.equal(provider.postCount(), 1, 'a repeated resume reuses the existing session');

  const holdKey = `booking/holds/${fields.booking_hold_id}.json`;
  const hold = JSON.parse(ledger.values.get(holdKey) ?? '{}') as { expiresAt?: string };
  hold.expiresAt = '2020-01-01T00:00:00.000Z';
  ledger.values.set(holdKey, JSON.stringify(hold));
  const expiredHold = await withFetch(provider.stub, () =>
    onRequestPost({
      request: jsonRequest({ resume_token: resume }),
      env,
    } as never),
  );
  assert.equal(expiredHold.status, 400);
  assert.equal(((await expiredHold.json()) as { error?: string }).error, 'booking_hold_expired');
  assert.equal(provider.postCount(), 1, 'hold expiration is checked before any new Stripe session');
});

test('public commercial checkout fails closed when the owner policy flag is off', async () => {
  const ledger = new FakeLedger();
  const env = makeEnv(ledger);
  const provider = providerStub();
  const { fields } = validFacilityInput();
  const config = commercialTierConfig as { facilityOnlinePaymentEnabled: boolean };
  const previous = config.facilityOnlinePaymentEnabled;
  config.facilityOnlinePaymentEnabled = false;
  try {
    const response = await withFetch(provider.stub, () =>
      onRequestPost({
        request: jsonRequest({ fields, returnPath: '/estimate/commercial/' }),
        env,
      } as never),
    );
    assert.equal(response.status, 409);
    assert.equal(
      ((await response.json()) as { error?: string }).error,
      'commercial_checkout_disabled',
    );
    assert.equal(provider.postCount(), 0, 'no Stripe session is created');
  } finally {
    config.facilityOnlinePaymentEnabled = previous;
  }
});
