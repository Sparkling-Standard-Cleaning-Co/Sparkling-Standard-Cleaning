// Isolated monthly/day availability concurrency and content probe.
// Run: node --experimental-strip-types scripts/performance/availability-concurrency.mjs
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { performance } from 'node:perf_hooks';
import { bookingConfig } from '../../src/config/booking.ts';
import { onRequestGet as monthGet } from '../../functions/api/availability-month.ts';
import { onRequestGet as dayGet } from '../../functions/api/availability.ts';
import { createBookingHold, listActiveHolds } from '../../src/lib/booking/holds.ts';
import { FakeLedger } from '../../tests/helpers/payment-fakes.ts';

class Statement {
  constructor(db, sql) { this.db = db; this.sql = sql; this.values = []; }
  bind(...values) { this.values = values; return this; }
  async first() { return this.db.prepare(this.sql).get(...this.values) ?? null; }
  async all() { return { success: true, results: this.db.prepare(this.sql).all(...this.values) }; }
  async run() { this.db.prepare(this.sql).run(...this.values); return { success: true }; }
}
class TestD1 { constructor() { this.raw = new DatabaseSync(':memory:'); } prepare(sql) { return new Statement(this.raw, sql); } }
function db() {
  const database = new TestD1();
  database.raw.exec('PRAGMA foreign_keys = ON');
  for (const file of fs.readdirSync('migrations').filter((name) => name.endsWith('.sql')).sort()) {
    database.raw.exec(fs.readFileSync(path.join('migrations', file), 'utf8'));
  }
  const insert = database.raw.prepare("INSERT INTO team_members (id, branch_id, display_name, email, status, is_bookable, booking_resource_id, is_solo, is_lead, workdays, workday_start, workday_end) VALUES (?, 'branch_pensacola', ?, ?, 'active', 1, ?, ?, ?, '0,1,2,3,4,5,6', '07:00', '19:00')");
  insert.run('team_bench_a', 'Benchmark A', 'bench-a@example.test', 'bench-a', 1, 1);
  insert.run('team_bench_b', 'Benchmark B', 'bench-b@example.test', 'bench-b', 1, 1);
  return database;
}
function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1)] ?? 0;
}
const jsonResponse = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const originalFetch = globalThis.fetch;
const originalEnabled = bookingConfig.enabled;
bookingConfig.enabled = true;
let externalCalls = 0;
let providerMode = 'normal';
function installFetch() {
  globalThis.fetch = (async (input) => {
    externalCalls += 1;
    const url = String(input);
    if (providerMode === 'slow' && url.includes('/events')) await new Promise((resolve) => setTimeout(resolve, 75));
    if (providerMode === 'interrupt' && url.includes('/events')) return jsonResponse({ error: 'synthetic interruption' }, 503);
    if (url.includes('oauth2.googleapis.com/token')) return jsonResponse({ access_token: 'access', expires_in: 3600 });
    if (url.includes('/calendar/v3/calendars/') && url.includes('/events')) return jsonResponse({ items: [] });
    if (url.includes('/calendar/v3/calendars/')) return jsonResponse({ summary: 'Synthetic calendar', timeZone: 'America/Chicago' });
    if (url.includes('api.mapmap.ai/route/v1/')) return jsonResponse({ routes: [{ distance: 16093, duration: 1200 }] });
    throw new Error(`unexpected outbound request: ${url}`);
  });
}
installFetch();
const ledger = new FakeLedger();
const env = {
  DB: null, PAYMENT_LEDGER: ledger,
  GOOGLE_CLIENT_ID: 'client', GOOGLE_CLIENT_SECRET: 'secret', GOOGLE_REFRESH_TOKEN: 'refresh',
  GOOGLE_CALENDAR_ID: 'synthetic@example.test', TRAVEL_ORIGIN: '30.6100,-87.3400',
  ROUTES_PROVIDER: 'mapmap', ROUTES_API_KEY: 'synthetic',
};
function request(ip, from, to, duration = 120) {
  return new Request(`https://example.test/api/availability-month?from=${from}&to=${to}&durationMinutes=${duration}&zip=32502`, { headers: { 'CF-Connecting-IP': ip } });
}
async function callMonth(database, ip, from, to, duration = 120) {
  const started = performance.now();
  const response = await monthGet({ request: request(ip, from, to, duration), env: { ...env, DB: database } });
  const body = await response.json();
  return { status: response.status, body, ms: performance.now() - started, bytes: JSON.stringify(body).length };
}
function assertMonth(result, label) {
  if (result.status !== 200 || result.body?.ok !== true || result.body?.enabled !== true) {
    throw new Error(`${label}: expected enabled month response, got ${result.status} ${JSON.stringify(result.body)}`);
  }
  if (!Array.isArray(result.body.days) || result.body.days.length < 20) throw new Error(`${label}: expected month days`);
  if (!result.body.days.some((day) => day.known === true)) throw new Error(`${label}: no known days`);
}
try {
  const database = db();
  const from = '2026-12-15';
  const to = '2027-01-14';
  const cold = await callMonth(database, '198.51.100.1', from, to);
  assertMonth(cold, 'cold');
  const warm = await callMonth(database, '198.51.100.1', from, to);
  assertMonth(warm, 'warm');

  const results = [];
  for (const count of [50, 100]) {
    const calls = await Promise.all(Array.from({ length: count }, (_, index) => callMonth(database, `198.51.100.${100 + index}`, from, to)));
    calls.forEach((result, index) => assertMonth(result, `concurrency-${count}-${index}`));
    results.push({
      customers: count,
      ok: calls.filter((result) => result.status === 200).length,
      failures: calls.filter((result) => result.status !== 200).length,
      p50Ms: Math.round(percentile(calls.map((result) => result.ms), 0.5) * 100) / 100,
      p95Ms: Math.round(percentile(calls.map((result) => result.ms), 0.95) * 100) / 100,
      bytes: calls[0]?.bytes ?? 0,
      knownDays: calls[0]?.body?.days?.filter((day) => day.known === true).length ?? 0,
    });
  }

  const otherDuration = await callMonth(database, '198.51.100.220', from, to, 180);
  assertMonth(otherDuration, 'distinct-duration');
  const dayA = await dayGet({
    request: new Request('https://example.test/api/availability?date=2026-12-15&durationMinutes=120&lat=30.4111&lng=-87.2164&zip=32502', { headers: { 'CF-Connecting-IP': '198.51.100.221' } }),
    env: { ...env, DB: database },
  });
  const dayABody = await dayA.json();
  if (dayA.status !== 200 || dayABody.enabled !== true || !Array.isArray(dayABody.slots)) throw new Error(`day A failed: ${dayA.status}`);
  const dayB = await dayGet({
    request: new Request('https://example.test/api/availability?date=2026-12-15&durationMinutes=240&lat=30.4213&lng=-87.2169&zip=32502', { headers: { 'CF-Connecting-IP': '198.51.100.222' } }),
    env: { ...env, DB: database },
  });
  const dayBBody = await dayB.json();
  if (dayB.status !== 200 || dayBBody.enabled !== true || !Array.isArray(dayBBody.slots)) throw new Error(`day B failed: ${dayB.status}`);

  const beforeHoldDay = await dayGet({
    request: new Request('https://example.test/api/availability?date=2026-12-15&durationMinutes=120&lat=30.4111&lng=-87.2164&zip=32502', { headers: { 'CF-Connecting-IP': '198.51.100.224' } }),
    env: { ...env, DB: database },
  });
  const beforeHoldBody = await beforeHoldDay.json();
  const held = await createBookingHold(ledger, {
    date: '2026-12-15', start: '2026-12-15T14:00:00.000Z', end: '2026-12-15T16:00:00.000Z',
    durationMinutes: 120, destination: { lat: 30.4111, lng: -87.2164 }, locationText: 'Synthetic hold',
    reference: 'BENCH-HOLD', branchId: 'branch_pensacola', resourceIds: ['bench-a'], crewSize: 1, requiredCrewSize: 2, staffingPending: true,
  });
  if (!held.ok) throw new Error('synthetic hold failed');
  const heldDay = await dayGet({
    request: new Request('https://example.test/api/availability?date=2026-12-15&durationMinutes=120&lat=30.4111&lng=-87.2164&zip=32502', { headers: { 'CF-Connecting-IP': '198.51.100.223' } }),
    env: { ...env, DB: database },
  });
  const heldBody = await heldDay.json();
  if (heldDay.status !== 200 || !Array.isArray(heldBody.slots)) throw new Error('held day failed');
  if (heldBody.slots.length >= (beforeHoldBody.slots?.length ?? 0)) throw new Error(`hold did not reduce availability: before ${beforeHoldBody.slots?.length} after ${heldBody.slots.length}`);

  providerMode = 'slow';
  const slow = await callMonth(database, '198.51.100.230', '2027-01-20', '2027-02-18');
  providerMode = 'interrupt';
  const interrupted = await callMonth(database, '198.51.100.231', '2027-02-20', '2027-03-21');
  if (slow.status !== 200) throw new Error(`slow provider failed: ${slow.status}`);
  if (interrupted.status !== 200 || interrupted.body.enabled !== false) throw new Error('interruption was not reported safely');

  const shared = await Promise.all(Array.from({ length: 61 }, () => callMonth(database, '198.51.100.240', '2027-03-20', '2027-04-19')));
  const rateLimited = shared.filter((result) => result.status === 429).length;
  if (rateLimited < 1) throw new Error('shared rate limit did not engage');

  console.log(JSON.stringify({
    probe: 'isolated-monthly-availability',
    coldMs: Math.round(cold.ms * 100) / 100,
    warmMs: Math.round(warm.ms * 100) / 100,
    concurrency: results,
    distinctDuration: { status: otherDuration.status, days: otherDuration.body.days?.length ?? 0 },
    dayEndpoint: { statusA: dayA.status, slotsA: dayABody.slots.length, statusB: dayB.status, slotsB: dayBBody.slots.length },
    holdRemovedSlot: true,
    slowProviderMs: Math.round(slow.ms * 100) / 100,
    interrupted: { status: interrupted.status, enabled: interrupted.body.enabled, reason: interrupted.body.reason },
    sharedRateLimit: { requests: shared.length, rateLimited },
    externalCalls,
    note: 'All providers mocked; no production D1/R2/Google/Routes/Stripe/Resend calls.',
  }, null, 2));
} finally {
  bookingConfig.enabled = originalEnabled;
  globalThis.fetch = originalFetch;
}