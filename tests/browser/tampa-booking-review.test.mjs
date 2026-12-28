// Customer booking intake when live staffing/capacity cannot confirm a slot.
// The customer must still be able to submit their preferred date/window for
// operational review, with no payment collected and no false confirmation.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';

const PORT = 4571;
const BASE = `http://localhost:${PORT}`;
const DATE = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
}).format(new Date(Date.now() + 30 * 86_400_000));

let server;
let browser;

before(async () => {
  server = spawn(process.execPath, ['tests/browser/preview-server.mjs', 'preview', '--port', String(PORT)], {
    stdio: 'ignore',
    windowsHide: true,
  });
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      if ((await fetch(BASE + '/', { signal: AbortSignal.timeout(1500) })).ok) {
        browser = await chromium.launch();
        return;
      }
    } catch {}
    await delay(500);
  }
  throw new Error('preview server did not become ready');
});

after(async () => {
  await browser?.close();
  server?.kill();
});

async function openScenario() {
  const context = await browser.newContext({ viewport: { width: 1280, height: 1000 } });
  const page = await context.newPage();
  const leadRequests = [];
  const holdRequests = [];
  const checkoutRequests = [];
  await page.addInitScript(() => {
    localStorage.setItem('pcc-consent-v1', JSON.stringify({ analytics: false, ads: false, v: 1 }));
    localStorage.setItem('pcc-promo-state', JSON.stringify({ state: 'dismissed', at: new Date().toISOString() }));
    sessionStorage.setItem('pcc-promo-shown-session', '1');
  });
  await page.route('**/api/geocode', async (route) => {
    const body = JSON.parse(route.request().postData() ?? '{}');
    if (body.action === 'suggest') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true,"suggestions":[]}' });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        result: {
          label: '100 Test Bay Way, New Port Richey, FL 34668',
          lat: 28.25,
          lng: -82.72,
          zip: '34668',
          city: 'New Port Richey',
          state: 'FL',
          source: 'mapmap',
          precise: true,
        },
      }),
    });
  });
  await page.route('**/api/travel', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        oneWayMiles: 32,
        durationMinutes: 48,
        gasPrice: 3.1,
        provider: 'mapmap',
        method: 'route',
        verified: true,
        zone: 'surrounding',
        branchId: 'branch_tampa',
        travelLimitMiles: 0,
        travelEnforcementMode: 'warn',
        travelWarningMiles: 25,
        travelCriticalMiles: 50,
      }),
    }),
  );
  await page.route('**/api/availability**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/availability-month')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          enabled: true,
          timeZone: 'America/New_York',
          timeZoneLabel: 'Eastern Time',
          branch: 'branch_tampa',
          days: [
            {
              date: DATE,
              enabled: true,
              morningAvailable: false,
              afternoonAvailable: false,
              morningSlots: 0,
              afternoonSlots: 0,
              available: false,
              known: true,
              slotCount: 0,
              reason: 'insufficient_resources',
            },
          ],
        }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        enabled: true,
        timeZone: 'America/New_York',
        timeZoneLabel: 'Eastern Time',
        branch: 'branch_tampa',
        date: DATE,
        available: false,
        reason: 'insufficient_resources',
        slots: [],
      }),
    });
  });
  await page.route('**/api/booking-hold', async (route) => {
    holdRequests.push(route.request().postDataJSON());
    await route.fulfill({
      status: 409,
      contentType: 'application/json',
      body: '{"ok":false,"error":"slot_unavailable"}',
    });
  });
  await page.route('**/api/lead', async (route) => {
    leadRequests.push(route.request().postDataJSON());
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        verification: {
          status: 'preliminary',
          travel_verified: true,
          travel_method: 'route',
          config_match: 'match',
        },
      }),
    });
  });
  await page.route('**/api/estimate-checkout', async (route) => {
    if (route.request().method() === 'GET') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: '{"ok":true,"enabled":true,"mode":"live"}',
      });
      return;
    }
    checkoutRequests.push(route.request().postDataJSON());
    await route.fulfill({
      status: 409,
      contentType: 'application/json',
      body: '{"ok":false,"error":"booking_hold_required"}',
    });
  });
  await page.route('https://checkout.stripe.com/**', (route) => route.abort());
  await page.route('**tiles.openfreemap.org/**', (route) => route.abort());
  await page.goto(BASE + '/estimate/residential/', { waitUntil: 'load' });
  await page.addStyleTag({ content: '.mobile-action-bar,.consent-banner,.promo-popup{display:none!important}' });
  return { context, page, leadRequests, holdRequests, checkoutRequests };
}

async function completeToFinal(page) {
  await page.locator('[data-address-card]').waitFor({ state: 'visible' });
  await page.fill('#est-address', '100 Test Bay Way');
  await page.fill('#est-address-city', 'New Port Richey');
  await page.fill('#est-zip', '34668');
  await page.click('[data-address-resolve]');
  await page.locator('[data-address-map]').waitFor({ state: 'visible' });
  await page.locator('[data-address-confirm]').click();
  await page.waitForFunction(() => document.querySelector('[data-address-finder]')?.getAttribute('data-state') === 'confirmed');
  await page.fill('#est-date', DATE);
  await page.waitForFunction(() =>
    /No automated appointment times|request this date/i.test(
      document.querySelector('[data-calendar-status]')?.textContent ?? '',
    ),
  );
  await page.waitForSelector('[data-period="afternoon"]:not([disabled])', { state: 'visible' });
  await page.click('[data-period="afternoon"]');
  await page.waitForSelector('[data-calendar-picker]', { state: 'visible' });
  await page.click('[data-next]');
  await page.waitForFunction(() => document.querySelector('.wizard__step[data-step="2"]')?.getAttribute('data-active') === 'true');
  await page.selectOption('#est-property', 'house');
  await page.fill('#est-sqft', '1600');
  await page.fill('#est-bedrooms', '3');
  await page.fill('#est-full-baths', '2');
  await page.fill('#est-half-baths', '0');
  await page.click('[data-next]');
  await page.selectOption('#est-frequency', 'one_time');
  await page.click('label.option:has(input[name="condition"][value="maintained"])');
  await page.selectOption('#est-last-clean', 'within_month');
  await page.selectOption('#est-pets', 'none');
  await page.click('[data-next]');
  await page.waitForTimeout(250);
  if (await page.locator('[data-photo-gate]').isVisible().catch(() => false)) {
    await page.click('[data-photo-pay-later]');
    await page.waitForTimeout(200);
  }
  await page.waitForFunction(() => document.querySelector('.wizard__step[data-step="4"]')?.getAttribute('data-active') === 'true');
  await page.fill('#est-name', 'Tampa Pending Review Customer');
  await page.fill('#est-phone', '8135550100');
  await page.fill('#est-email', 'tampa-review@example.test');
  await page.click('[data-next]');
  await page.waitForSelector('[data-reservation-summary]', { state: 'visible' });
  if (await page.locator('#est-terms').isVisible().catch(() => false)) await page.check('#est-terms');
}

test('a Tampa date without live staffing allows a pending review request and never starts payment', async () => {
  const { context, page, leadRequests, holdRequests, checkoutRequests } = await openScenario();
  try {
    await completeToFinal(page);
    assert.equal(await page.locator('[data-pay-now]').isVisible(), true);
    assert.equal(await page.locator('[data-submit]').isVisible(), true);
    await page.click('[data-pay-now]');
    await page.waitForFunction(() => {
      const status = document.querySelector('[data-form-status]');
      return /No payment has been taken/i.test(status?.textContent ?? '');
    });
    assert.equal(checkoutRequests.length, 0, 'no payment checkout starts for a pending-review request');
    assert.equal(holdRequests.length, 0, 'no fictitious hold or crew capacity is created');

    await page.click('[data-submit]');
    await page.waitForFunction(
      () => /request received/i.test(document.querySelector('[data-form-status]')?.textContent ?? ''),
      null,
      { timeout: 15000 },
    );
    assert.equal(leadRequests.length, 1);
    const fields = leadRequests[0].fields;
    assert.equal(fields.request_type, 'reservation_request');
    assert.equal(fields.preferred_date, DATE);
    assert.equal(fields.preferred_time, '12:30 PM');
    assert.equal(fields.booking_hold_id, undefined, 'no hold is represented as confirmed capacity');
    assert.equal(fields.zip, '34668');
  } finally {
    await context.close();
  }
});
