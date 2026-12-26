import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { openAdminView } from './admin-nav.mjs';

const PORT = 4590;
const BASE = `http://localhost:${PORT}`;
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

function json(route, body, status = 200) {
  return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
}

test('authenticated owner launch, active banner and exit are functional and isolated', async () => {
  const context = await browser.newContext({ viewport: { width: 1366, height: 1000 } });
  await context.addCookies([{ name: 'ss_demo_hint', value: '1', url: BASE }]);
  let launched = false;
  await context.route('**/api/admin/auth*', (route) => json(route, {
    ok: true, configured: true, setupRequired: false, authenticated: true,
    actor: { id: 'admin_owner', name: 'Owner', role: 'owner', branchId: null, permissions: ['*'], mfaEnabled: false },
    csrf: 'csrf-test',
  }));
  await context.route('**/api/admin/overview*', (route) => json(route, { ok: true, counts: {}, recentLeads: [] }));
  await context.route('**/api/admin/demo*', (route) => { launched = true; return json(route, { ok: true, url: '/demo/?token=synthetic' }); });
  await context.route('**/api/demo/session*', (route) => {
    if (route.request().method() === 'POST') return json(route, { ok: true, expiresAt: new Date(Date.now() + 3_600_000).toISOString() });
    if (route.request().method() === 'DELETE') return json(route, { ok: true, restartRequired: true });
    return json(route, { ok: true, active: true, expiresAt: new Date(Date.now() + 3_600_000).toISOString() });
  });
  const page = await context.newPage();
  try {
    await page.goto(BASE + '/admin/', { waitUntil: 'networkidle' });
    assert.equal(await page.locator('.admin-sidebar [data-admin-demo-launch]').count(), 0);
    await openAdminView(page, 'settings');
    const launch = page.locator('[data-admin-demo-launch]');
    await launch.waitFor({ state: 'visible' });
    const popupPromise = page.waitForEvent('popup');
    await launch.click();
    const popup = await popupPromise;
    await popup.waitForURL(/\/estimate\/\?demo=1/);
    assert.equal(launched, true);
    await popup.locator('[data-demo-banner]').waitFor({ state: 'visible' });
    assert.match(await popup.locator('[data-demo-banner]').innerText(), /Demonstration mode/i);
    await popup.locator('[data-demo-exit]').click();
    await popup.waitForURL(BASE + '/');
  } finally {
    await context.close();
  }
});

test('an expired demonstration cannot proceed from the simulated signing screen', async () => {
  const context = await browser.newContext({ viewport: { width: 1366, height: 1000 } });
  await context.addCookies([{ name: 'ss_demo_hint', value: '1', url: BASE }]);
  await context.route('**/api/demo/session*', (route) => json(route, { ok: true, active: false }));
  const page = await context.newPage();
  try {
    await page.goto(BASE + '/demo/signing/', { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: 'Simulate signing' }).click();
    await page.waitForFunction(() => document.querySelector('main')?.textContent?.includes('Demonstration session expired'));
    assert.equal(new URL(page.url()).pathname, '/demo/signing/');
    assert.match(await page.locator('main').innerText(), /No real booking, payment, signature or agreement was created/i);
  } finally {
    await context.close();
  }
});