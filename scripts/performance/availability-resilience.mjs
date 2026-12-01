// Randomized and fault-injected isolated availability probe.
import { performance } from 'node:perf_hooks';
import { bookingConfig } from '../../src/config/booking.ts';
import { onRequestGet as availabilityGet } from '../../functions/api/availability.ts';

const jsonResponse = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const originalFetch = globalThis.fetch;
const originalEnabled = bookingConfig.enabled;
bookingConfig.enabled = true;
const env = {
  GOOGLE_CLIENT_ID: 'client', GOOGLE_CLIENT_SECRET: 'secret', GOOGLE_REFRESH_TOKEN: 'refresh',
  GOOGLE_CALENDAR_ID: 'synthetic@example.test', TRAVEL_ORIGIN: '30.6100,-87.3400',
  ROUTES_PROVIDER: 'mapmap', ROUTES_API_KEY: 'synthetic',
};
function date(offset) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(new Date(Date.now() + offset * 86_400_000));
}
function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1)] ?? 0;
}
async function call(url) {
  const started = performance.now();
  const response = await availabilityGet({ request: new Request(url), env });
  const body = await response.json().catch(() => ({}));
  return { status: response.status, body, ms: performance.now() - started };
}
try {
  globalThis.fetch = (async (input) => {
    const url = String(input);
    if (url.includes('oauth2.googleapis.com/token')) return jsonResponse({ access_token: 'access', expires_in: 3600 });
    if (url.includes('/calendar/v3/calendars/') && url.includes('/events')) return jsonResponse({ items: [] });
    if (url.includes('/calendar/v3/calendars/')) return jsonResponse({ summary: 'Synthetic calendar', timeZone: 'America/Chicago' });
    if (url.includes('api.mapmap.ai/route/v1/')) return jsonResponse({ routes: [{ distance: 16093, duration: 1200 }] });
    throw new Error(`unexpected fetch: ${url}`);
  });
  const randomized = [];
  for (let index = 0; index < 200; index += 1) {
    randomized.push(await call(`https://example.test/api/availability?date=${date(1 + (index * 17) % 60)}&durationMinutes=${[60, 120, 180, 240, 480][index % 5]}&lat=30.4111&lng=-87.2164`));
  }
  globalThis.fetch = (async (input) => {
    const url = String(input);
    if (url.includes('oauth2.googleapis.com/token')) return jsonResponse({ access_token: 'access', expires_in: 3600 });
    if (url.includes('/calendar/v3/calendars/') && url.includes('/events')) return jsonResponse({ items: [] });
    if (url.includes('/calendar/v3/calendars/')) return jsonResponse({ summary: 'Synthetic calendar', timeZone: 'America/Chicago' });
    if (url.includes('api.mapmap.ai/route/v1/')) return jsonResponse({ error: 'synthetic provider outage' }, 500);
    throw new Error(`unexpected fetch: ${url}`);
  });
  const faulted = [];
  for (let index = 0; index < 20; index += 1) {
    faulted.push(await call(`https://example.test/api/availability?date=${date(10)}&durationMinutes=120&lat=30.4111&lng=-87.2164`));
  }
  console.log(JSON.stringify({
    probe: 'isolated-availability-resilience',
    randomized: {
      requests: randomized.length,
      http200: randomized.filter((entry) => entry.status === 200).length,
      p50Ms: Math.round(percentile(randomized.map((entry) => entry.ms), 0.5) * 100) / 100,
      p95Ms: Math.round(percentile(randomized.map((entry) => entry.ms), 0.95) * 100) / 100,
    },
    routeOutage: {
      requests: faulted.length,
      http200: faulted.filter((entry) => entry.status === 200).length,
      availableTrue: faulted.filter((entry) => entry.body?.available === true).length,
      reason: faulted[0]?.body?.reason ?? faulted[0]?.body?.error ?? '',
    },
  }, null, 2));
} finally {
  bookingConfig.enabled = originalEnabled;
  globalThis.fetch = originalFetch;
}