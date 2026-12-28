import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import type { D1Database, D1PreparedStatement, D1Result } from '../src/lib/admin/d1.ts';
import { FakeLedger } from './helpers/payment-fakes.ts';
import { calculateEstimate, type EstimateContext } from '../src/lib/estimate/calculate.ts';
import type { EstimateInput } from '../src/lib/estimate/types.ts';
import { branchTravelPolicy, travelWarningForPolicy } from '../src/lib/branches/operations.ts';
import {
  isApprovedTampaServiceCounty,
  resolveServiceBranchStrict,
} from '../src/lib/branches/registry.ts';
import {
  assessBookingReview,
  escalateBookingReviewAlerts,
  readBookingReviewAlerts,
  recordBookingReviewAlert,
  resolveBookingReviewAlert,
} from '../src/lib/booking/operational-review.ts';
import { onRequestPost as leadPost } from '../functions/api/lead.ts';
import { onRequestPost as adminRequestsPost } from '../functions/api/admin/requests.ts';
import { enrollOwner, createOpsSession, readOpsActor } from '../src/lib/admin/operations.ts';
import { legalTerms } from '../src/config/legal.ts';
import { BRANCH_PENSACOLA, BRANCH_TAMPA } from '../src/config/branches.ts';
import { availabilityForDate } from '../src/lib/booking/service.ts';
import { listBranchSettings, saveBranchSettings } from '../src/lib/branches/settings.ts';
import {
  createPricingDraft,
  publishPricingVersion,
} from '../src/lib/pricing/store.ts';
import { normalizePricingSnapshot } from '../src/lib/pricing/snapshot.ts';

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
  async batch(statements: D1PreparedStatement[]): Promise<D1Result[]> {
    const results: D1Result[] = [];
    for (const statement of statements) results.push(await statement.run());
    return results;
  }
}

function migratedDb(): TestD1 {
  const db = new TestD1();
  db.raw.exec('PRAGMA foreign_keys = ON');
  for (const file of fs.readdirSync(path.join('migrations')).filter((name) => name.endsWith('.sql')).sort()) {
    db.raw.exec(fs.readFileSync(path.join('migrations', file), 'utf8'));
  }
  return db;
}

async function withFetch<T>(
  stub: (url: string, init?: RequestInit) => Promise<Response>,
  run: () => Promise<T>,
): Promise<T> {
  const original = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
    stub(String(input), init)) as typeof fetch;
  try {
    return await run();
  } finally {
    globalThis.fetch = original;
  }
}

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function futureDate(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(Date.now() + 12 * 86_400_000));
}

function estimateInput(): EstimateInput {
  return {
    serviceType: 'standard',
    propertyType: 'house',
    squareFeet: 1600,
    bedrooms: 3,
    fullBaths: 2,
    halfBaths: 0,
    frequency: 'one_time',
    condition: 'maintained',
    lastClean: 'within_month',
    addonIds: [],
    zip: '33602',
    pets: 'none',
  };
}

function travelContext(
  oneWayMiles: number,
  durationMinutes: number,
  policy: Partial<EstimateContext['travel']> = {},
): EstimateContext {
  return {
    travel: {
      routed: {
        oneWayMiles,
        durationMinutes,
        gasPrice: 3.1,
        gasPriceSource: 'configured_reference',
        provider: 'mock',
        method: 'route',
        verified: true,
      },
      includedOneWayMiles: 17.5,
      mpg: 24,
      wearPerMile: 0.12,
      referenceGasPrice: 3.1,
      zoneAdjustments: { core: 0, surrounding: 15 },
      maxInstantDistanceMiles: 45,
      maxDrivingMinutes: 60,
      reviewBandMinutes: 15,
      ...policy,
    },
  };
}

test('Tampa advisory travel policy keeps eligible addresses estimable and records distance warnings', () => {
  const warning = calculateEstimate(
    estimateInput(),
    travelContext(32, 48, {
      travelEnforcementMode: 'warn',
      travelWarningMiles: 25,
      travelCriticalMiles: 50,
    }),
  );
  assert.equal(warning.status, 'estimated');
  assert.equal(warning.travel.requiresManualConfirmation, false);
  assert.equal(warning.travel.operationalTravelWarning, 'warning');
  assert.match(warning.travel.operationalTravelWarningReason ?? '', /32 miles|25-mile/i);

  const critical = calculateEstimate(
    estimateInput(),
    travelContext(56, 95, {
      travelEnforcementMode: 'warn',
      travelWarningMiles: 25,
      travelCriticalMiles: 50,
    }),
  );
  assert.equal(critical.status, 'estimated');
  assert.equal(critical.travel.requiresManualConfirmation, false);
  assert.equal(critical.travel.operationalTravelWarning, 'critical');
  assert.equal(critical.travel.drivingTimeStatus, 'beyond');

  const legacy = calculateEstimate(
    estimateInput(),
    travelContext(24, 30, { maxOneWayMiles: 20 }),
  );
  assert.equal(legacy.status, 'custom_confirmation_required', 'Pensacola blocking policy remains intact');
  assert.equal(legacy.travel.requiresManualConfirmation, true);
});

test('Tampa service-area eligibility uses approved counties/ZCTAs and rejects unrelated counties', async () => {
  const db = migratedDb();
  const pasco = await resolveServiceBranchStrict(db, { zip: '34668' });
  assert.equal(pasco.branch?.id, BRANCH_TAMPA);
  const pinellas = await resolveServiceBranchStrict(db, { zip: '33710' });
  assert.equal(pinellas.branch?.id, BRANCH_TAMPA);
  const hillsborough = await resolveServiceBranchStrict(db, { zip: '33602' });
  assert.equal(hillsborough.branch?.id, BRANCH_TAMPA);
  const hernando = await resolveServiceBranchStrict(db, { zip: '34609' });
  assert.equal(hernando.branch, null);
  assert.equal(hernando.reason, 'outside_service_area');
  const polkDominated = await resolveServiceBranchStrict(db, { zip: '33810' });
  assert.equal(polkDominated.branch, null);
  const wrongCounty = await resolveServiceBranchStrict(db, { zip: '33602', county: 'Polk' });
  assert.equal(wrongCounty.branch, null);
  assert.equal(wrongCounty.reason, 'outside_service_area');
  assert.equal(isApprovedTampaServiceCounty('Hillsborough County'), true);
  assert.equal(isApprovedTampaServiceCounty('Polk County'), false);

  const policy = await branchTravelPolicy(db, BRANCH_TAMPA);
  assert.equal(policy.mode, 'warn');
  assert.equal(policy.limitMiles, 0);
  assert.equal(policy.warningMiles, 25);
  assert.equal(policy.criticalMiles, 50);
  assert.equal(travelWarningForPolicy(policy, 26), 'warning');
  assert.equal(travelWarningForPolicy(policy, 51), 'critical');
});

test('owner branch settings persist configurable travel warning thresholds', async () => {
  const db = migratedDb();
  const owner = await enrollOwner(db, {
    email: 'owner-settings@example.test',
    name: 'Owner Settings',
    password: 'SyntheticOwner!2026',
  });
  const snapshot = normalizePricingSnapshot({}).snapshot;
  const draft = await createPricingDraft(db, {
    branchId: BRANCH_TAMPA,
    snapshot,
    note: 'Tampa settings test baseline',
    actor: { id: owner.id, email: owner.email },
  });
  await publishPricingVersion(db, {
    id: draft.id,
    branchId: BRANCH_TAMPA,
    actor: { id: owner.id, email: owner.email },
  });
  const settings = (await listBranchSettings(db)).find((branch) => branch.id === BRANCH_TAMPA);
  assert.ok(settings);
  const saved = await saveBranchSettings(
    db,
    { id: owner.id, email: owner.email },
    BRANCH_TAMPA,
    {
      ...settings,
      travelEnforcementMode: 'warn',
      travelWarningMiles: 30,
      travelCriticalMiles: 60,
      lifecycle: 'live',
    },
    { GOOGLE_CALENDAR_ID_TAMPA: 'tampa-calendar@example.test' },
  );
  assert.equal(saved.travelEnforcementMode, 'warn');
  assert.equal(saved.travelWarningMiles, 30);
  assert.equal(saved.travelCriticalMiles, 60);
  const policy = await branchTravelPolicy(db, BRANCH_TAMPA);
  assert.deepEqual(policy, {
    mode: 'warn',
    limitMiles: 0,
    warningMiles: 30,
    criticalMiles: 60,
  });
});

test('Tampa availability keeps a distant eligible address bookable while Pensacola preserves its hard limit', async () => {
  const db = migratedDb();
  const ledger = new FakeLedger();
  const date = futureDate();
  const env = {
    DB: db,
    PAYMENT_LEDGER: ledger,
    TRAVEL_ORIGIN: '30.4213,-87.2169',
    GOOGLE_CLIENT_ID: 'client',
    GOOGLE_CLIENT_SECRET: 'secret',
    GOOGLE_REFRESH_TOKEN: 'refresh',
    GOOGLE_CALENDAR_ID_TAMPA: 'tampa-calendar@example.test',
    GOOGLE_CALENDAR_ID_PENSACOLA: 'pensacola-calendar@example.test',
    ROUTES_PROVIDER: 'mapmap',
    ROUTES_API_KEY: 'routes',
  };
  const stub = async (url: string): Promise<Response> => {
    if (url.includes('oauth2.googleapis.com/token')) {
      return jsonResponse({ access_token: 'access', expires_in: 3600 });
    }
    if (url.includes('/calendar/v3/calendars/') && url.includes('/events')) {
      return jsonResponse({ items: [] });
    }
    if (url.includes('/calendar/v3/calendars/')) {
      return jsonResponse({ summary: 'Branch Calendar', timeZone: 'America/New_York' });
    }
    if (url.includes('api.mapmap.ai/route/v1/')) {
      return jsonResponse({ routes: [{ distance: 88513, duration: 4200 }] });
    }
    throw new Error(`unexpected availability fetch ${url}`);
  };
  await withFetch(stub, async () => {
    const tampa = await availabilityForDate(env as never, {
      date,
      durationMinutes: 120,
      destination: { lat: 27.95, lng: -82.45 },
      branchId: BRANCH_TAMPA,
      planningCapacity: true,
    });
    assert.equal(tampa.ok, true, tampa.ok ? '' : tampa.reason);
    if (tampa.ok) {
      assert.equal(tampa.availability.slots.length > 0, true, 'eligible Tampa address beyond 20 miles still offers real staffing capacity');
    }
    const pensacola = await availabilityForDate(env as never, {
      date,
      durationMinutes: 120,
      destination: { lat: 30.4213, lng: -87.2169 },
      branchId: BRANCH_PENSACOLA,
      planningCapacity: true,
    });
    assert.equal(pensacola.ok, false);
    if (!pensacola.ok) assert.equal(pensacola.reason, 'outside_travel_limit');
  });
});

function pendingReservationFields(date: string, time = '1:30 PM'): Record<string, string> {
  return {
    request_type: 'reservation_request',
    service_type: 'deep',
    property_type: 'house',
    square_feet: '1600',
    bedrooms: '3',
    full_baths: '2',
    half_baths: '0',
    frequency: 'one_time',
    condition: 'maintained',
    last_cleaned: 'within_month',
    pets: 'none',
    service_address: '100 Test Bay Way',
    address_city: 'New Port Richey',
    address_state: 'FL',
    zip: '34668',
    pin_latitude: '28.250000',
    pin_longitude: '-82.720000',
    address_confirmed: 'yes',
    address_method: 'manual',
    preferred_date: date,
    preferred_time: time,
    quote_reference: 'SS-20261227-TAMPA1',
    name: 'Synthetic Tampa Customer',
    phone: '8135550100',
    email: `tampa-${Date.now()}@example.test`,
    terms_accepted: 'yes',
    terms_version: legalTerms.termsVersion,
  };
}

test('a Tampa reservation with no confirmed staffing is captured as pending assignment with an urgent alert', async () => {
  const db = migratedDb();
  const ledger = new FakeLedger();
  const date = futureDate();
  let providerPayload: Record<string, unknown> | null = null;
  const response = await withFetch(
    async (url, init) => {
      if (url === 'https://notify.test/submit') {
        providerPayload = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        return jsonResponse({ success: true });
      }
      throw new Error(`unexpected fetch ${url}`);
    },
    () =>
      leadPost({
        request: new Request('https://example.test/api/lead', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.60' },
          body: JSON.stringify({
            subject: 'Reservation request — Tampa Bay',
            fields: pendingReservationFields(date),
          }),
        }),
        env: {
          DB: db,
          PAYMENT_LEDGER: ledger,
          WEB3FORMS_ACCESS_KEY: 'synthetic-server-key',
          WEB3FORMS_ENDPOINT: 'https://notify.test/submit',
        } as never,
      }),
  );
  assert.equal(response.status, 200, await response.clone().text());
  const body = (await response.json()) as { ok?: boolean };
  assert.equal(body.ok, true);
  assert.ok(providerPayload);

  const request = db.raw
    .prepare(
      `SELECT id, hold_id, branch_id, status, assignment_status, review_reason, requested_date,
              start_at, end_at, duration_minutes
       FROM booking_requests LIMIT 1`,
    )
    .get() as Record<string, unknown>;
  assert.ok(request.id);
  assert.equal(request.branch_id, BRANCH_TAMPA);
  assert.equal(request.status, 'pending');
  assert.equal(request.assignment_status, 'pending_assignment');
  assert.match(String(request.review_reason), /staffing|capacity|assignment/i);
  assert.equal(request.requested_date, date);
  assert.match(String(request.hold_id), new RegExp(`^${date}__[a-f0-9-]{36}$`));
  assert.equal(Number(request.duration_minutes) >= 60, true);

  const appointments = db.raw.prepare('SELECT COUNT(*) AS count FROM appointments').get() as { count: number };
  assert.equal(Number(appointments.count), 0, 'no appointment is falsely confirmed');

  const r2Request = ledger.json<{
    id: string;
    branchId: string;
    assignmentStatus: string;
    status: string;
    crewSize: number;
  }>(`booking/requests/${String(request.id)}.json`);
  assert.ok(r2Request);
  assert.equal(r2Request?.branchId, BRANCH_TAMPA);
  assert.equal(r2Request?.assignmentStatus, 'pending_assignment');
  assert.equal(r2Request?.status, 'pending');

  const alerts = await readBookingReviewAlerts(db, BRANCH_TAMPA);
  assert.equal(alerts.length, 1);
  const alert = alerts[0]!;
  assert.equal(alert.severity, 'urgent');
  assert.equal(alert.detail.branchId, BRANCH_TAMPA);
  assert.equal(alert.detail.customer, 'Synthetic Tampa Customer');
  assert.equal(alert.detail.requestedDate, date);
  assert.equal(alert.detail.requestedWindow, '1:30 PM');
  assert.equal(alert.detail.reference, 'SS-20261227-TAMPA1');
  assert.equal(alert.detail.requestId, request.id);
  assert.match(String(alert.detail.link), /^https:\/\/sparkling-standard\.com\/admin\/\?view=calendar&request=/);
  assert.match(String(alert.detail.problem), /employee|staffing|capacity/i);
  assert.match(String(alert.detail.recommendation), /employee|confirm|reschedule/i);

  const deliveryBefore = db.raw
    .prepare("SELECT COUNT(*) AS count FROM notification_delivery_events WHERE event_key = 'booking_request'")
    .get() as { count: number };
  assert.ok(Number(deliveryBefore.count) > 0, 'internal notification attempt was recorded');
});

test('operational review assessment distinguishes one-person, two-person and no-staff cases', async () => {
  const db = migratedDb();
  const date = futureDate();
  const twoPerson = await assessBookingReview(db, {
    reference: 'SS-TWO-PERSON',
    branchId: BRANCH_TAMPA,
    requestedDate: date,
    hasConfirmedSlot: false,
    assignmentStatus: 'pending_assignment',
    requiredCrewSize: 2,
    travelOneWayMiles: 30,
  });
  assert.ok(twoPerson.issues.some((issue) => issue.code === 'crew_size_exceeds_capacity'));
  assert.ok(twoPerson.issues.some((issue) => issue.code === 'dispatch_profile_incomplete'));
  assert.ok(twoPerson.issues.some((issue) => issue.code === 'travel_distance_warning'));
  assert.equal(twoPerson.issues.some((issue) => issue.code === 'no_available_employee'), false);

  const noStaff = await assessBookingReview(db, {
    reference: 'SS-NO-STAFF',
    branchId: BRANCH_TAMPA,
    requestedDate: date,
    hasConfirmedSlot: false,
    assignmentStatus: 'pending_assignment',
    requiredCrewSize: 1,
  });
  db.raw.prepare("DELETE FROM team_member_branches WHERE branch_id = 'branch_tampa'").run();
  db.raw.prepare("UPDATE team_members SET branch_id = 'branch_pensacola' WHERE id = 'team_hayli'").run();
  const empty = await assessBookingReview(db, {
    reference: 'SS-EMPTY',
    branchId: BRANCH_TAMPA,
    requestedDate: date,
    hasConfirmedSlot: false,
    assignmentStatus: 'pending_assignment',
    requiredCrewSize: 1,
  });
  assert.ok(empty.issues.some((issue) => issue.code === 'no_available_employee' && issue.severity === 'critical'));
  assert.notEqual(noStaff.severity, null);
});

test('booking review alerts deduplicate, resolve, and escalate unresolved upcoming appointments', async () => {
  const db = migratedDb();
  const date = futureDate();
  const reference = 'SS-ALERT-DEDUPE';
  const first = await recordBookingReviewAlert(db, {}, {
    reference,
    requestId: 'BR-DEDUPE',
    branchId: BRANCH_TAMPA,
    customerName: 'Alert Customer',
    service: 'Deep cleaning',
    requestedDate: date,
    requestedWindow: '7:00 AM',
    requestedStartAt: new Date(Date.now() + 2 * 3_600_000).toISOString(),
    hasConfirmedSlot: false,
    assignmentStatus: 'pending_assignment',
    requiredCrewSize: 2,
    bookingStatus: 'pending',
  });
  assert.ok(first.key.startsWith('booking.review.'));
  assert.equal(first.issues.some((issue) => issue.code === 'crew_size_exceeds_capacity'), true);
  const deliveryAfterFirst = db.raw
    .prepare("SELECT COUNT(*) AS count FROM notification_delivery_events WHERE event_key = 'booking_request'")
    .get() as { count: number };
  assert.ok(Number(deliveryAfterFirst.count) > 0);

  const second = await recordBookingReviewAlert(db, {}, {
    reference,
    requestId: 'BR-DEDUPE',
    branchId: BRANCH_TAMPA,
    customerName: 'Alert Customer',
    service: 'Deep cleaning',
    requestedDate: date,
    requestedWindow: '7:00 AM',
    requestedStartAt: new Date(Date.now() + 2 * 3_600_000).toISOString(),
    hasConfirmedSlot: false,
    assignmentStatus: 'pending_assignment',
    requiredCrewSize: 2,
    bookingStatus: 'pending',
  });
  assert.equal(second.notified, false, 'same unresolved issue is not notified again');
  const rowCount = db.raw
    .prepare("SELECT COUNT(*) AS count FROM operational_alerts WHERE kind = 'booking_review'")
    .get() as { count: number };
  assert.equal(Number(rowCount.count), 1, 'one deduplicated alert is maintained per booking');

  const escalation = await escalateBookingReviewAlerts(db, {});
  assert.equal(escalation.escalated >= 1, true);
  const alertRow = db.raw
    .prepare("SELECT severity, status, title, detail_json FROM operational_alerts WHERE alert_key = ?")
    .get(first.key) as { severity: string; status: string; title: string; detail_json: string };
  assert.equal(alertRow.severity, 'critical');
  assert.match(alertRow.title, /ESCALATION/i);
  assert.match(alertRow.detail_json, /escalated_for/);

  const resolved = await resolveBookingReviewAlert(db, {
    reference,
    requestId: 'BR-DEDUPE',
    note: 'Crew assigned and appointment confirmed.',
    actorUserId: null,
  });
  assert.equal(resolved, true);
  const afterResolve = db.raw
    .prepare("SELECT status, resolution_note FROM operational_alerts WHERE alert_key = ?")
    .get(first.key) as { status: string; resolution_note: string };
  assert.equal(afterResolve.status, 'resolved');
  assert.match(afterResolve.resolution_note, /Crew assigned/);
});

test('management can convert a pending Tampa review request into a confirmed appointment', async () => {
  const db = migratedDb();
  const ledger = new FakeLedger();
  const date = futureDate();
  const leadResponse = await withFetch(
    async (url) => {
      if (url === 'https://notify.test/submit') return jsonResponse({ success: true });
      throw new Error(`unexpected lead fetch ${url}`);
    },
    () =>
      leadPost({
        request: new Request('https://example.test/api/lead', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.61' },
          body: JSON.stringify({
            subject: 'Reservation request — Tampa Bay',
            fields: pendingReservationFields(date),
          }),
        }),
        env: {
          DB: db,
          PAYMENT_LEDGER: ledger,
          WEB3FORMS_ACCESS_KEY: 'synthetic-server-key',
          WEB3FORMS_ENDPOINT: 'https://notify.test/submit',
        } as never,
      }),
  );
  assert.equal(leadResponse.status, 200);
  const requestRow = db.raw
    .prepare('SELECT id, quote_reference FROM booking_requests LIMIT 1')
    .get() as { id: string; quote_reference: string };
  assert.ok(requestRow.id);

  const owner = await enrollOwner(db, {
    email: 'owner-tampa@example.test',
    name: 'Tampa Owner',
    password: 'SyntheticOwner!2026',
  });
  const session = await createOpsSession(db, owner.id, new Request('https://example.test/api/admin/requests'));
  const actor = await readOpsActor(
    db,
    new Request('https://example.test/api/admin/requests', {
      headers: { Cookie: `ss_ops=${session.token}` },
    }),
  );
  assert.ok(actor);

  let createdEventTimeZone = '';
  let createdEventStart = '';
  let createdEventCalendar = '';
  const googleStub = async (url: string, init?: RequestInit): Promise<Response> => {
    if (url.includes('oauth2.googleapis.com/token')) {
      return jsonResponse({ access_token: 'access', expires_in: 3600 });
    }
    if (url.includes('/calendar/v3/calendars/') && url.includes('/events') && init?.method === 'POST') {
      createdEventCalendar = decodeURIComponent(
        /\/calendar\/v3\/calendars\/([^/]+)\/events/.exec(url)?.[1] ?? '',
      );
      const body = JSON.parse(String(init.body ?? '{}')) as {
        start?: { dateTime?: string; timeZone?: string };
      };
      createdEventTimeZone = String(body.start?.timeZone ?? '');
      createdEventStart = String(body.start?.dateTime ?? '');
      return jsonResponse({ id: 'event-tampa-confirm' });
    }
    if (url.includes('/calendar/v3/calendars/') && url.includes('/events')) {
      if (init?.method === 'PATCH') return jsonResponse({ id: 'event-tampa-confirm' });
      return jsonResponse({ items: [] });
    }
    if (url.includes('/calendar/v3/calendars/')) {
      return jsonResponse({ summary: 'Sparkling Standard - Tampa Bookings', timeZone: 'America/New_York' });
    }
    if (url.includes('api.mapmap.ai/route/v1/')) {
      return jsonResponse({ routes: [{ distance: 11265, duration: 1200 }] });
    }
    throw new Error(`unexpected management fetch ${url} ${init?.method ?? 'GET'}`);
  };

  const confirmResponse = await withFetch(googleStub, () =>
    adminRequestsPost({
      request: new Request('https://example.test/api/admin/requests', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `ss_ops=${session.token}`,
          'X-CSRF-Token': actor.csrf,
          Origin: 'https://example.test',
        },
        body: JSON.stringify({ action: 'confirm', requestId: requestRow.id, notify: false }),
      }),
      env: {
        DB: db,
        PAYMENT_LEDGER: ledger,
        BOOKING_OWNER_TOKEN: 'booking-owner-token',
        GOOGLE_CLIENT_ID: 'client',
        GOOGLE_CLIENT_SECRET: 'secret',
        GOOGLE_REFRESH_TOKEN: 'refresh',
        GOOGLE_CALENDAR_ID_TAMPA: 'tampa-calendar@example.test',
        GOOGLE_CALENDAR_ID_PENSACOLA: 'pensacola-calendar@example.test',
        ROUTES_PROVIDER: 'mapmap',
        ROUTES_API_KEY: 'routes',
      } as never,
    }),
  );
  const confirmBody = (await confirmResponse.json().catch(() => ({}))) as {
    ok?: boolean;
    error?: string;
    appointmentId?: string;
  };
  assert.equal(confirmResponse.status, 200, JSON.stringify(confirmBody));
  assert.equal(confirmBody.ok, true);
  assert.equal(createdEventTimeZone, 'America/New_York', 'Tampa confirmation writes to Tampa calendar timezone');
  assert.equal(createdEventCalendar, 'tampa-calendar@example.test', 'Tampa confirmation uses the Tampa calendar');
  assert.match(createdEventStart, new RegExp(`^${date}T`));

  const appointment = db.raw
    .prepare('SELECT id, status, branch_id, timezone FROM appointments WHERE id = ?')
    .get(confirmBody.appointmentId) as Record<string, unknown>;
  assert.equal(appointment.status, 'confirmed');
  assert.equal(appointment.branch_id, BRANCH_TAMPA);
  assert.equal(appointment.timezone, 'America/New_York');

  const requestAfter = db.raw
    .prepare(
      `SELECT r.status, r.assignment_status, a.id AS appointment_id
       FROM booking_requests r LEFT JOIN appointments a ON a.booking_request_id = r.id
       WHERE r.id = ?`,
    )
    .get(requestRow.id) as Record<string, unknown>;
  assert.equal(requestAfter.status, 'confirmed');
  assert.equal(requestAfter.assignment_status, 'confirmed');
  assert.ok(requestAfter.appointment_id);

  const alertsAfter = await readBookingReviewAlerts(db, BRANCH_TAMPA);
  assert.equal(alertsAfter.length >= 1, true);
  assert.equal(alertsAfter.every((alert) => alert.status === 'resolved'), true);
});
