import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import type { D1Database, D1PreparedStatement, D1Result } from '../src/lib/admin/d1.ts';
import { BRANCH_PENSACOLA, BRANCH_TAMPA } from '../src/config/branches.ts';
import { branchTravelOrigin, normalizeBranchHours } from '../src/lib/branches/operations.ts';
import { effectiveBranch, resolveServiceBranchStrict } from '../src/lib/branches/registry.ts';
import { branchOperationalReadiness, listBranchSettings, saveBranchSettings } from '../src/lib/branches/settings.ts';
import { loadStaffResources, resourceStartOrigin, type StaffBookingResource } from '../src/lib/booking/resources.ts';
import { evaluateDispatchJob, type DispatchEmployee, type DispatchJob } from '../src/lib/dispatch/engine.ts';
import { loadDispatchEmployees, loadDispatchJob } from '../src/lib/dispatch/repository.ts';
import { createPricingDraft, publishPricingVersion } from '../src/lib/pricing/store.ts';
import { normalizePricingSnapshot } from '../src/lib/pricing/snapshot.ts';
import { requestPricingConfig } from '../src/lib/pricing/server.ts';
import { onRequestGet as publicPricingGet } from '../functions/api/pricing.ts';
import { reviewContextForAppointment } from '../src/lib/reviews/service.ts';
import { applyTampaPageVisibility } from '../src/lib/branches/public-visibility.ts';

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

function migratedDb(): TestD1 {
  const db = new TestD1();
  db.raw.exec('PRAGMA foreign_keys = ON');
  for (const file of fs.readdirSync('migrations').filter((name) => name.endsWith('.sql')).sort()) {
    db.raw.exec(fs.readFileSync(path.join('migrations', file), 'utf8'));
  }
  return db;
}

const actor = { id: 'admin_owner', email: 'owner@example.test' };
const calendarEnv = {
  GOOGLE_CALENDAR_ID_PENSACOLA: 'pensacola-calendar@example.test',
  GOOGLE_CALENDAR_ID_TAMPA: 'tampa-calendar@example.test',
};

function seedOwner(db: TestD1): void {
  db.raw.prepare(
    `INSERT OR IGNORE INTO admin_users (id, branch_id, role_id, email, password_hash, display_name, status)
     VALUES ('admin_owner', NULL, 'owner', 'owner@example.test', 'synthetic-hash', 'Owner', 'active')`,
  ).run();
  db.raw.prepare("UPDATE branches SET manager_admin_user_id = 'admin_owner' WHERE id = 'branch_tampa'").run();
}

async function publishTampaBaseline(db: TestD1): Promise<void> {
  const snapshot = normalizePricingSnapshot({}).snapshot;
  const draft = await createPricingDraft(db, { branchId: BRANCH_TAMPA, snapshot, note: 'Tampa baseline test', actor });
  await publishPricingVersion(db, { id: draft.id, branchId: BRANCH_TAMPA, actor });
}

test('Tampa migration seeds the verified private origin, contact, hours and owner-activated branch state', async () => {
  const db = migratedDb();
  const row = db.raw.prepare(
    `SELECT status, lifecycle_status, public_phone, public_email, address_line1, city, state, postal_code,
            origin_lat, origin_lng, travel_limit_miles, travel_enforcement_mode, travel_warning_miles,
            travel_critical_miles, planning_crews, hours_json, services_json,
            service_area_json, gbp_status, review_url, gbp_profile_id
     FROM branches WHERE id = ?`,
  ).get(BRANCH_TAMPA) as Record<string, unknown>;
  assert.equal(row.status, 'active');
  assert.equal(row.lifecycle_status, 'live');
  assert.equal(row.public_phone, '(850) 426-8479');
  assert.equal(row.public_email, 'customer-service@sparkling-standard.com');
  assert.equal(row.address_line1, 'Ridge Road & US Highway 19');
  assert.equal(row.city, 'Port Richey');
  assert.equal(row.postal_code, '34668');
  assert.ok(Math.abs(Number(row.origin_lat) - 28.2804511) < 0.0001);
  assert.ok(Math.abs(Number(row.origin_lng) - -82.7172131) < 0.0001);
  assert.equal(row.travel_limit_miles, null);
  assert.equal(row.travel_enforcement_mode, 'warn');
  assert.equal(Number(row.travel_warning_miles), 25);
  assert.equal(Number(row.travel_critical_miles), 50);
  assert.equal(Number(row.planning_crews), 0);
  assert.equal(row.gbp_status, 'prepared');
  assert.equal(row.gbp_profile_id, 'ChIJi_Vpj_skGSsRgFv1McDwZ8g');
  assert.equal(row.review_url, 'https://g.page/r/CYBb9THA8GfIEBM/review');
  const hours = normalizeBranchHours(String(row.hours_json));
  assert.equal(hours.workdayStart, '07:00');
  assert.equal(hours.workdayEnd, '19:00');
  assert.deepEqual(hours.workdays, [0, 1, 2, 3, 4, 5, 6]);
  const services = JSON.parse(String(row.services_json)) as Record<string, string>;
  assert.equal(services.residential, 'bookable');
  assert.equal(services.str, 'estimate_enabled');
  assert.equal(services.commercial, 'estimate_enabled');
  assert.equal(services.church, 'estimate_enabled');
  const zips = JSON.parse(String(row.service_area_json)).zips as string[];
  assert.equal(zips.length, 127);
  assert.equal(zips.includes('34609'), false, 'Hernando-only ZIP is not part of the approved three-county registry');
  assert.equal(zips.includes('33810'), false, 'Polk-dominated ZIP is not part of the approved three-county registry');
  const membership = db.raw
    .prepare("SELECT COUNT(*) AS count FROM team_member_branches WHERE team_member_id = 'team_hayli' AND branch_id = ?")
    .get(BRANCH_TAMPA) as { count: number };
  assert.equal(membership.count, 1, 'Hayli existing identity is seeded for Tampa without duplicating the employee');
  const employees = db.raw.prepare("SELECT COUNT(*) AS count FROM team_members WHERE lower(email) = 'owner@sparkling-standard.com'").get() as { count: number };
  assert.equal(employees.count, 1);
});

test('branch travel origins are independent; Tampa never borrows the global Pensacola environment origin', async () => {
  const db = migratedDb();
  const env = { TRAVEL_ORIGIN: '30.4213,-87.2169' };
  const tampa = await branchTravelOrigin(db, BRANCH_TAMPA, env);
  assert.equal(tampa.source, 'branch_settings');
  assert.ok(tampa.origin && Math.abs(tampa.origin.lat - 28.2804511) < 0.0001);
  const pensacola = await branchTravelOrigin(db, BRANCH_PENSACOLA, env);
  assert.equal(pensacola.source, 'environment');
  assert.equal(pensacola.origin?.lat, 30.4213);
  db.raw.prepare('UPDATE branches SET origin_lat = NULL, origin_lng = NULL WHERE id = ?').run(BRANCH_TAMPA);
  const missing = await branchTravelOrigin(db, BRANCH_TAMPA, env);
  assert.equal(missing.origin, null);
  assert.equal(missing.source, 'not_configured');
});

test('Tampa becomes launchable through branch settings only after real origin, staffing, published pricing, manager and calendar are ready; GBP is not a booking prerequisite', async () => {
  const db = migratedDb();
  seedOwner(db);
  await publishTampaBaseline(db);
  const tampa = (await listBranchSettings(db)).find((branch) => branch.id === BRANCH_TAMPA);
  assert.ok(tampa);
  const before = await branchOperationalReadiness(db, tampa, calendarEnv);
  assert.equal(before.ready, true);
  assert.ok(before.checklist.some((item) => item.key === 'branch_staffing_missing' && item.status === 'complete'));
  assert.ok(before.checklist.some((item) => item.key === 'branch_calendar_missing' && item.status === 'complete'));
  assert.ok(before.checklist.some((item) => item.key === 'branch_pricing_not_configured' && item.status === 'complete'));
  assert.ok(before.checklist.some((item) => item.key === 'branch_gbp_unverified' && item.status === 'warning'));

  await assert.rejects(
    () => saveBranchSettings(db, actor, BRANCH_TAMPA, { ...tampa, lifecycle: 'live' }, {}),
    (error: unknown) => error instanceof Error && /Missing: branch_calendar_missing/.test(error.message),
  );
  const saved = await saveBranchSettings(db, actor, BRANCH_TAMPA, { ...tampa, lifecycle: 'live' }, calendarEnv);
  assert.equal(saved.lifecycle, 'live');
  const effective = await effectiveBranch(db, BRANCH_TAMPA);
  assert.equal(effective?.bookable, true);
  assert.equal(effective?.paymentsEnabled, true);
  assert.equal(effective?.indexable, true);
  const resolve = await resolveServiceBranchStrict(db, { zip: '34668' });
  assert.equal(resolve.branch?.id, BRANCH_TAMPA);
  assert.equal(resolve.branch?.bookable, true);

  const pricing = await publicPricingGet({ request: new Request(`https://sparkling-standard.com/api/pricing?branch=${BRANCH_TAMPA}`), env: { DB: db } });
  assert.equal(pricing.status, 200);
  const pricingBody = (await pricing.json()) as { branch?: string; source?: boolean };
  assert.equal(pricingBody.branch, BRANCH_TAMPA);
  assert.equal(pricingBody.source, false);
  const config = await requestPricingConfig(db, BRANCH_TAMPA);
  assert.ok(config.instantQuote.configVersion.value.length > 0);
});

test('staffing, schedule resources and starting origins are branch-scoped and support personal, alternate and temporary origins', async () => {
  const db = migratedDb();
  db.raw.prepare(
    `INSERT INTO team_members
      (id, branch_id, display_name, email, status, is_bookable, booking_resource_id, is_solo, is_lead,
       workdays, workday_start, workday_end, dispatch_services_json, dispatch_equipment_json,
       dispatch_transport_mode, dispatch_can_drive, dispatch_vehicle_seats, dispatch_can_transport_equipment,
       dispatch_origin_lat, dispatch_origin_lng, dispatch_alt_origin_lat, dispatch_alt_origin_lng,
       dispatch_alt_origin_starts_at, dispatch_alt_origin_ends_at, dispatch_personal_origin_eligible,
       dispatch_preferred_origin)
     VALUES ('team_personal', 'branch_tampa', 'Tampa Personal', 'tp@example.test', 'active', 1, 'tampa-personal', 1, 1,
       '0,1,2,3,4,5,6', '07:00', '19:00', '["standard"]', '["standard-kit"]', 'independent', 1, 2, 1,
       28.1, -82.6, 28.2, -82.7, '2026-12-01', '2026-12-31', 1, 'registered')`,
  ).run();
  db.raw.prepare(
    `INSERT INTO team_members
      (id, branch_id, display_name, email, status, is_bookable, booking_resource_id, is_solo, is_lead)
     VALUES ('team_pensacola_only', 'branch_pensacola', 'Pensacola Only', 'po@example.test', 'active', 1, 'pensacola-only', 1, 0)`,
  ).run();
  db.raw.prepare("INSERT OR IGNORE INTO team_member_branches (team_member_id, branch_id) VALUES ('team_hayli', 'branch_pensacola')").run();
  const tampa = await loadStaffResources(db, '2026-12-27', BRANCH_TAMPA);
  const pensacola = await loadStaffResources(db, '2026-12-27', BRANCH_PENSACOLA);
  assert.deepEqual(tampa.map((member) => member.bookingResourceId).sort(), ['hayli', 'tampa-personal']);
  assert.deepEqual(pensacola.map((member) => member.bookingResourceId).sort(), ['hayli', 'pensacola-only']);

  const personal = tampa.find((member) => member.bookingResourceId === 'tampa-personal')!;
  const branchOrigin = { lat: 28.2804511, lng: -82.7172131 };
  assert.deepEqual(resourceStartOrigin(personal, branchOrigin, '2026-12-27'), { lat: 28.2, lng: -82.7 }, 'temporary alternate origin applies inside its window');
  assert.deepEqual(resourceStartOrigin(personal, branchOrigin, '2027-01-01'), { lat: 28.1, lng: -82.6 }, 'registered personal origin applies outside the temporary window');
  const branchPreferred: StaffBookingResource = { ...personal, preferredOrigin: 'branch', altOrigin: null };
  assert.deepEqual(resourceStartOrigin(branchPreferred, branchOrigin, '2026-12-27'), branchOrigin);
  const ineligible: StaffBookingResource = { ...personal, personalOriginEligible: false, altOrigin: null };
  assert.deepEqual(resourceStartOrigin(ineligible, branchOrigin, '2026-12-27'), branchOrigin);
});

test('dispatch evaluates shared employees across assigned branches, uses active alternate origins and sees cross-branch appointment conflicts', async () => {
  const db = migratedDb();
  seedOwner(db);
  db.raw.prepare(
    `INSERT INTO customers (id, primary_branch_id, first_name, last_name, status, source)
     VALUES ('cust_cross', 'branch_pensacola', 'Cross', 'Customer', 'active', 'website')`,
  ).run();
  db.raw.prepare(
    `INSERT INTO properties (id, customer_id, branch_id, label, line1, city, state, postal_code, latitude, longitude, status)
     VALUES ('prop_cross', 'cust_cross', 'branch_pensacola', 'Home', '1 Cross Way', 'Pensacola', 'FL', '32502', 30.42, -87.22, 'active')`,
  ).run();
  db.raw.prepare(
    `INSERT INTO appointments (id, branch_id, customer_id, property_id, status, start_at, end_at, timezone, duration_minutes, crew_size, reference, source)
     VALUES ('appt_cross_pensacola', 'branch_pensacola', 'cust_cross', 'prop_cross', 'confirmed',
             '2026-12-27T15:00:00.000Z', '2026-12-27T17:00:00.000Z', 'America/Chicago', 120, 1, 'HC-CROSS-1', 'website')`,
  ).run();
  db.raw.prepare("INSERT INTO appointment_resources (appointment_id, team_member_id, role) VALUES ('appt_cross_pensacola', 'team_hayli', 'solo')").run();
  db.raw.prepare(
    `INSERT INTO properties (id, customer_id, branch_id, label, line1, city, state, postal_code, latitude, longitude, status)
     VALUES ('prop_cross_tampa', 'cust_cross', 'branch_tampa', 'Tampa Home', '2 Cross Way', 'Port Richey', 'FL', '34668', 28.28, -82.72, 'active')`,
  ).run();
  db.raw.prepare(
    `INSERT INTO appointments (id, branch_id, customer_id, property_id, status, start_at, end_at, timezone, duration_minutes, crew_size, reference, source)
     VALUES ('appt_cross_tampa', 'branch_tampa', 'cust_cross', 'prop_cross_tampa', 'confirmed',
             '2026-12-27T15:00:00.000Z', '2026-12-27T17:00:00.000Z', 'America/New_York', 120, 1, 'HC-CROSS-2', 'website')`,
  ).run();
  const employees = await loadDispatchEmployees(db, BRANCH_TAMPA, '2026-12-27', '2026-12-27');
  const hayli = employees.find((employee) => employee.id === 'team_hayli');
  assert.ok(hayli, 'shared employee is available to Tampa dispatch through membership');
  assert.ok(hayli?.branchIds?.includes(BRANCH_TAMPA));
  const tampaJob = await loadDispatchJob(db, BRANCH_TAMPA, 'appt_cross_tampa');
  assert.ok(tampaJob);
  assert.ok(
    tampaJob?.existingTimeline.team_hayli?.some((entry) => entry.id === 'appt_cross_pensacola'),
    'a Pensacola appointment blocks the same shared employee in Tampa',
  );

  const routeStarts: string[] = [];
  const employee: DispatchEmployee = {
    id: 'team_hayli', name: 'Hayli', branchId: BRANCH_PENSACOLA, branchIds: [BRANCH_PENSACOLA, BRANCH_TAMPA],
    status: 'active', bookable: true, isSolo: true, isLead: true, services: ['standard'],
    equipment: ['standard-kit'], transportMode: 'independent', canDrive: true, seats: 2,
    canTransportEquipment: true, origin: { lat: 28.1, lng: -82.6 }, alternateOrigin: { lat: 28.3, lng: -82.8 },
    altStartsAt: '2026-12-27', altEndsAt: '2026-12-27', preferredOrigin: 'registered',
    shiftOverrides: [], timeOff: [], workdays: [0,1,2,3,4,5,6], workdayStart: '07:00', workdayEnd: '19:00',
    weeklyMinutes: 0, maxWeeklyMinutes: 2400, overtimeApproved: false, rateCents: 2000, customerHistory: [],
  };
  const job: DispatchJob = {
    id: 'job_tampa', branchId: BRANCH_TAMPA, start: '2026-12-27T15:00:00.000Z', end: '2026-12-27T17:00:00.000Z',
    timeZone: 'America/New_York', crewSize: 1, serviceCode: 'standard', requiredEquipment: ['standard-kit'],
    requiredLead: false, location: { lat: 28.28, lng: -82.72 }, customerId: 'cust_cross', assignedIds: [],
    status: 'confirmed', updatedAt: '2026-12-27T00:00:00.000Z', existingTimeline: {},
  };
  const settings = { weights: { travel: 1, miles: 0.2, labor: 0.1, workload: 0.5, continuity: 12, shared: 0 }, vehicleCostCentsPerMile: 0, travelPayPercent: 0, maxCandidates: 8, bufferMinutes: 15 };
  const result = await evaluateDispatchJob(job, [employee], settings, async (from, to) => {
    routeStarts.push(`${from.lat},${from.lng}>${to.lat},${to.lng}`);
    return { minutes: 20, miles: 12, verified: true };
  });
  assert.equal(result.feasible.length, 1);
  assert.match(routeStarts[0] ?? '', /^28\.3,-82\.8>/);
  assert.ok(result.feasible[0]?.employeeIds.includes('team_hayli'));

  const unauthorized = await evaluateDispatchJob(
    { ...job, branchId: BRANCH_PENSACOLA },
    [{ ...employee, branchId: BRANCH_TAMPA, branchIds: [BRANCH_TAMPA] }],
    settings,
    async () => ({ minutes: 20, miles: 12, verified: true }),
  );
  assert.equal(unauthorized.feasible.length, 0);
});

test('manual review-request context uses the Tampa branch profile link, not Pensacola', async () => {
  const db = migratedDb();
  db.raw.prepare(
    `INSERT INTO customers (id, primary_branch_id, first_name, last_name, status, source)
     VALUES ('cust_tampa_review', 'branch_tampa', 'Tampa', 'Guest', 'active', 'website')`,
  ).run();
  db.raw.prepare(
    `INSERT INTO customer_contacts (id, customer_id, kind, value, normalized_value, is_primary)
     VALUES ('contact_tampa_review', 'cust_tampa_review', 'email', 'guest@example.test', 'guest@example.test', 1)`,
  ).run();
  db.raw.prepare(
    `INSERT INTO properties (id, customer_id, branch_id, label, line1, city, state, postal_code, status)
     VALUES ('prop_tampa_review', 'cust_tampa_review', 'branch_tampa', 'Home', '2 Tampa Way', 'Port Richey', 'FL', '34668', 'active')`,
  ).run();
  db.raw.prepare(
    `INSERT INTO appointments (id, branch_id, customer_id, property_id, status, start_at, end_at, duration_minutes, reference, source)
     VALUES ('appt_tampa_review', 'branch_tampa', 'cust_tampa_review', 'prop_tampa_review', 'completed',
             '2026-12-20T15:00:00.000Z', '2026-12-20T17:00:00.000Z', 120, 'HC-TAMPA-REVIEW', 'website')`,
  ).run();
  db.raw.prepare("UPDATE branches SET review_url = 'https://g.page/r/tampa/review' WHERE id = 'branch_tampa'").run();
  const context = await reviewContextForAppointment(db, 'appt_tampa_review');
  assert.equal(context?.branchId, BRANCH_TAMPA);
  assert.equal(context?.branchName, 'Tampa Bay');
  assert.equal(context?.reviewUrl, 'https://g.page/r/tampa/review');
});

test('Tampa page middleware toggles prelaunch noindex content to live indexable content without a rebuild', () => {
  const html = `<!doctype html><html><head><title>Old</title><meta name="description" content="Old"><meta name="robots" content="noindex, nofollow"></head><body>
    <div data-tampa-prelaunch>Pre</div><div data-tampa-live hidden>Live</div></body></html>`;
  const prelaunch = applyTampaPageVisibility(html, false);
  assert.match(prelaunch, /noindex, nofollow/);
  assert.match(prelaunch, /<div>Pre<\/div>/);
  assert.match(prelaunch, /<div hidden>Live<\/div>/);
  const live = applyTampaPageVisibility(html, true);
  assert.match(live, /index, follow/);
  assert.match(live, /Tampa Bay Cleaning Services/);
  assert.doesNotMatch(live, /data-tampa-prelaunch/);
  assert.match(live, /<div>Live<\/div>/);
});
