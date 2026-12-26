// Monthly availability must survive one transient edge failure without losing context.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';

const PORT = 4546;
const BASE = `http://localhost:${PORT}`;
const DAY = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);

let server;
let browser;

before(async () => {
  server = spawn(process.execPath, ['node_modules/astro/bin/astro.mjs', 'preview', '--port', String(PORT)], {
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

test('month availability retries once after a transient gateway failure', async () => {
  let monthRequests = 0;
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  try {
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
          result: { label: '100 S Baylen St, Pensacola, FL 32502', lat: 30.4111, lng: -87.2164, zip: '32502', city: 'Pensacola', state: 'FL', source: 'mapmap', precise: true },
        }),
      });
    });
    await page.route('**/api/availability-month**', async (route) => {
      monthRequests += 1;
      if (monthRequests === 1) {
        await route.fulfill({ status: 504, contentType: 'application/json', body: '{"ok":false,"error":"gateway_timeout"}' });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          enabled: true,
          timeZone: 'America/Chicago',
          days: [{ date: DAY, enabled: true, morningAvailable: true, afternoonAvailable: true, morningSlots: 1, afternoonSlots: 1, available: true, known: true, slotCount: 2 }],
        }),
      });
    });
    await page.route('**tiles.openfreemap.org/**', (route) => route.abort());
    await page.goto(BASE + '/estimate/residential/', { waitUntil: 'load' });
    await page.addStyleTag({ content: '.mobile-action-bar,.consent-banner,.promo-popup{display:none!important}' });
    await page.locator('[data-address-card]').waitFor({ state: 'visible' });
    await page.fill('#est-address', '100 S Baylen St');
    await page.fill('#est-address-city', 'Pensacola');
    await page.fill('#est-zip', '32502');
    await page.click('[data-address-resolve]');
    await page.locator('[data-address-map]').waitFor({ state: 'visible' });
    await page.locator('[data-address-confirm]').click();
    await page.waitForFunction(() => document.querySelector('[data-address-finder]')?.getAttribute('data-state') === 'confirmed');
    await page.waitForFunction(
      () => {
        const loading = document.querySelector('[data-calendar-month-loading]');
        const status = document.querySelector('[data-calendar-month-status]');
        return (!loading || loading.hidden) && (!status || status.hidden);
      },
      undefined,
      { timeout: 20000 },
    );
    assert.ok(monthRequests >= 2, 'the first 504 was retried automatically');
    assert.equal(await page.locator('[data-calendar-month-status]').textContent(), '');
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});