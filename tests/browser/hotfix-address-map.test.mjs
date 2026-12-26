// Focused five-step address tests — restored map/pin confirmation, ZIP
// fallback, and the strict FL/AL suggestion boundary.
//
// Run with: npm run test:browser on :4404.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { chooseAppointment } from '../helpers/estimator-step-one.mjs';

const PORT = 4404;
const BASE = `http://localhost:${PORT}`;
const BOOKING_DATE = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);

let server;
let browser;

before(async () => {
  server = spawn(process.execPath, ['node_modules/astro/bin/astro.mjs', 'preview', '--port', String(PORT)], {
    stdio: 'ignore',
    windowsHide: true,
  });
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const response = await fetch(BASE + '/', { signal: AbortSignal.timeout(1500) });
      if (response.ok) {
        browser = await chromium.launch();
        return;
      }
    } catch {
      // not ready yet
    }
    await delay(500);
  }
  throw new Error('preview server did not become ready on ' + BASE);
});

after(async () => {
  await browser?.close();
  server?.kill();
});

const travelBody = JSON.stringify({
  oneWayMiles: 15,
  durationMinutes: 30,
  gasPrice: 3.1,
  gasPriceSource: 'configured_reference',
  provider: 'mapmap',
  method: 'route',
  verified: true,
  zone: 'surrounding',
});

async function openWithMocks(page, handlers) {
  const captured = { suggest: [], resolve: [], lead: null };
  await page.route('**/api/geocode', async (route) => {
    const body = JSON.parse(route.request().postData() ?? '{}');
    if (body.action === 'suggest') {
      captured.suggest.push(body);
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, suggestions: handlers.suggestions ?? [] }),
      });
      return;
    }
    if (body.action === 'resolve') {
      captured.resolve.push(body);
      if (handlers.resolve) {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, result: handlers.resolve }) });
      } else {
        await route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'not_found' }) });
      }
      return;
    }
    await route.fulfill({ status: 400, contentType: 'application/json', body: '{"ok":false}' });
  });
  await page.route('**/api/travel', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: travelBody }),
  );
  await page.route('**/api/lead', (route) => {
    captured.lead = route.request().postDataJSON();
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        verification: { status: 'preliminary', travel_verified: true, travel_method: 'route', config_match: 'match' },
      }),
    });
  });
  await page.route('**tiles.openfreemap.org/**', (route) => route.abort());
  return captured;
}

async function openEstimate(page) {
  await page.goto(BASE + '/estimate/residential/', { waitUntil: 'load' });
  await page.addStyleTag({ content: '.mobile-action-bar,.consent-banner{display:none!important}' });
}

async function startAddressStep(page) {
  await page.locator('[data-address-card]').waitFor({ state: 'visible' });
}
const addressFilled = async (page) => page.locator('[data-address-finder]').getAttribute('data-state');

test('the five-step address card restores map and pin confirmation controls', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  try {
    await openEstimate(page);
    await startAddressStep(page);
    assert.equal(await page.locator('#est-address').isVisible(), true);
    assert.equal(await page.locator('#est-address-city').isVisible(), false, 'city waits for a street');
    await page.fill('#est-address', '100 S Baylen St');
    await page.locator('[data-address-details]').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#est-address-city').isVisible(), true);
    assert.equal(await page.locator('#est-zip').isVisible(), true);
    assert.equal(await page.locator('[data-address-map]').count(), 1);
    assert.equal(await page.locator('[data-address-map]').isVisible(), false);
    assert.equal(await page.locator('[data-address-confirm]').count(), 1);
    assert.equal(await page.locator('[data-address-resolve]').count(), 1);
    assert.equal(await page.locator('[data-address-manual-details]').count(), 0);
    assert.equal(await page.locator('[data-booking-calendar]').count(), 1);
  } finally {
    await context.close();
  }
});

test('a typed address opens the map and advances only after confirmation', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  try {
    await openEstimate(page);
    await openWithMocks(page, {
      resolve: { label: '100 S Baylen St, Pensacola, FL 32502', lat: 30.4111, lng: -87.2164, zip: '32502', city: 'Pensacola', state: 'FL', source: 'mapmap', precise: true },
    });
    await startAddressStep(page);
    await page.fill('#est-address', '100 S Baylen St');
    await page.fill('#est-address-city', 'Pensacola');
    await page.fill('#est-zip', '32502');
    await page.click('[data-address-resolve]');
    await page.locator('[data-address-map]').waitFor({ state: 'visible' });
    await page.locator('[data-address-confirm]').click();
    await page.locator('[data-schedule-section]').waitFor({ state: 'visible' });
    await chooseAppointment(page, BOOKING_DATE);
    await page.click('[data-next]');
    await page.waitForFunction(
      () => document.querySelector('.wizard__step[data-step="2"]')?.getAttribute('data-active') === 'true',
    );
    assert.equal(await page.locator('[data-address-confirm]').count(), 1);
  } finally {
    await context.close();
  }
});

test('a failed exact lookup keeps the typed address and uses the ZIP fallback', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  try {
    await openEstimate(page);
    await openWithMocks(page, {
      suggestions: [],
      resolve: {
        label: 'Milton area (ZIP 32570)',
        lat: 30.6324,
        lng: -87.0397,
        zip: '32570',
        city: 'Milton',
        state: 'FL',
        source: 'census',
        precise: false,
        approximate: true,
      },
    });
    await startAddressStep(page);
    await page.fill('#est-address', '777 Nowhere Road');
    await page.fill('#est-address-city', 'Milton');
    await page.fill('#est-zip', '32570');
    await page.click('[data-address-resolve]');
    await page.locator('[data-address-map]').waitFor({ state: 'visible' });
    await page.locator('[data-address-confirm]').click();
    await page.waitForFunction(
      () => document.querySelector('[data-address-finder]')?.getAttribute('data-state') === 'confirmed',
    );
    await page.locator('[data-schedule-section]').waitFor({ state: 'visible' });
    await chooseAppointment(page, BOOKING_DATE);
    await page.click('[data-next]');
    await page.waitForFunction(
      () => document.querySelector('.wizard__step[data-step="2"]')?.getAttribute('data-active') === 'true',
    );
    assert.equal(await page.inputValue('#est-address'), '777 Nowhere Road', 'the typed address is preserved');
    assert.equal(await page.inputValue('#est-zip'), '32570');
  } finally {
    await context.close();
  }
});

test('the suggestion provider only receives Florida and Alabama searches', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  try {
    await openEstimate(page);
    const captured = await openWithMocks(page, { suggestions: [] });
    await startAddressStep(page);
    await page.fill('#est-address', '100 S Baylen');
    await page.waitForFunction(() => true);
    await delay(600);
    assert.ok(captured.suggest.length > 0, 'a suggestion request was made');
    for (const request of captured.suggest) {
      assert.equal(request.state, 'FL');
    }
    assert.equal(await page.locator('[data-address-map]').count(), 1);
  } finally {
    await context.close();
  }
});
test('a street-only suggestion never puts the state into the city field', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  try {
    await openEstimate(page);
    await openWithMocks(page, {
      suggestions: [
        {
          id: 'osm:street-jacks',
          label: 'Jacks Branch Road, Florida, United States',
          kind: 'street',
          lat: 30.6,
          lng: -87.3,
        },
      ],
    });
    await startAddressStep(page);
    await page.fill('#est-address', '3370 Jacks Branch Rd');
    await page.waitForSelector('#est-address-suggestions li', { state: 'visible' });
    const suggestion = (await page.locator('#est-address-suggestions li').first().textContent()) ?? '';
    assert.match(suggestion, /street only/i);
    await page.locator('#est-address-suggestions li').first().click();
    await page.locator('[data-address-map]').waitFor({ state: 'visible' });
    assert.notEqual(await page.inputValue('#est-address-city'), 'Florida');
    assert.equal(await page.inputValue('#est-address-state'), 'FL');
    assert.equal(await page.inputValue('#est-zip'), '');
  } finally {
    await context.close();
  }
});