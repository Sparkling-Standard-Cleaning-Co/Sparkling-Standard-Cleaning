// Isolated application-level availability concurrency probe.
// Run with: node --experimental-strip-types scripts/performance/availability-concurrency.mjs
import { performance } from 'node:perf_hooks';
import { bookingConfig } from '../../src/config/booking.ts';
import { onRequestGet as availabilityGet } from '../../functions/api/availability.ts';

const jsonResponse = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const originalFetch = globalThis.fetch;
globalThis.fetch = (async (input) => {
  const url = String(input);
  if (url.includes('oauth2.googleapis.com/token')) return jsonResponse({ access_token: 'access', expires_in: 3600 });
  if (url.includes('/calendar/v3/calendars/') && url.includes('/events')) return jsonResponse({ items: [] });
  if (url.includes('/calendar/v3/calendars/')) return jsonResponse({ summary: 'Synthetic calendar', timeZone: 'America/Chicago' });
  if (url.includes('api.mapmap.ai/route/v1/')) return jsonResponse({ routes: [{ distance: 16093, duration: 1200 }] });
  throw new Error(`unexpected fetch: ${url}`);
});
const config = bookingConfig;
const originalEnabled = config.enabled;
config.enabled = true;
const env = {
  GOOGLE_CLIENT_ID: 'client', GOOGLE_CLIENT_SECRET: 'secret', GOOGLE_REFRESH_TOKEN: 'refresh',
  GOOGLE_CALENDAR_ID: 'synthetic@example.test', TRAVEL_ORIGIN: '30.6100,-87.3400',
  ROUTES_PROVIDER: 'mapmap', ROUTES_API_KEY: 'synthetic',
};
const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' })
  .format(new Date(Date.now() + 10 * 86_400_000));
function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1)] ?? 0;
}
async function run(count) {
  const durations = [];
  const statuses = [];
  await Promise.all(Array.from({ length: count }, async () => {
    const started = performance.now();
    const response = await availabilityGet({
      request: new Request(`https://example.test/api/availability?date=${date}&durationMinutes=120&lat=30.4111&lng=-87.2164`),
      env,
    });
    statuses.push(response.status);
    durations.push(performance.now() - started);
  }));
  return {
    customers: count,
    ok: statuses.filter((status) => status === 200).length,
    failures: statuses.filter((status) => status !== 200).length,
    wallMs: Math.round(Math.max(...durations) * 100) / 100,
    p50Ms: Math.round(percentile(durations, 0.5) * 100) / 100,
    p95Ms: Math.round(percentile(durations, 0.95) * 100) / 100,
    maxMs: Math.round(Math.max(...durations) * 100) / 100,
  };
}
try {
  const results = [];
  for (const count of [50, 100]) results.push(await run(count));
  console.log(JSON.stringify({ probe: 'isolated-availability-concurrency', date, results }, null, 2));
} finally {
  config.enabled = originalEnabled;
  globalThis.fetch = originalFetch;
}