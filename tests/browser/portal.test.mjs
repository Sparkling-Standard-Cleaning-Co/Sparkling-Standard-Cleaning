import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';

const PORT = 4578;
const BASE = 'http://localhost:' + PORT;
let server; let browser;
before(async () => {
  server = spawn(process.execPath, ['tests/browser/preview-server.mjs', 'preview', '--port', String(PORT)], { stdio: 'ignore', windowsHide: true });
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try { if ((await fetch(BASE + '/')).ok) { browser = await chromium.launch(); return; } } catch {}
    await delay(500);
  }
  throw new Error('preview server did not become ready');
});
after(async () => { await browser?.close(); server?.kill(); });

test('the customer portal requests a passwordless link without disclosing account existence', async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 900 } });
  const page = await context.newPage();
  const posts = [];
  await page.route('**/api/portal/auth', async (route) => {
    if (route.request().method() === 'POST') {
      posts.push(route.request().postDataJSON());
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, message: 'If that email belongs to an active Sparkling Standard customer, a secure sign-in link is on its way.' }) });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, authenticated: false }) });
  });
  try {
    await page.goto(BASE + '/portal/', { waitUntil: 'networkidle' });
    await page.waitForSelector('[data-portal-login]:not([hidden])');
    await page.fill('[data-portal-login-form] input[name="email"]', 'unknown@example.test');
    await page.click('[data-portal-login-form] button[type="submit"]');
    await page.waitForFunction(() => (document.querySelector('[data-portal-login-status]')?.textContent ?? '').includes('secure sign-in link'));
    assert.ok(posts.some((body) => body.action === 'request_access' && body.email === 'unknown@example.test'));
    assert.equal(await page.locator('[data-portal-dashboard]').isVisible(), false);
  } finally { await context.close(); }
});

test('a verified portal session renders only the customer appointments, invoices and documents', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 1000 } });
  const page = await context.newPage();
  await page.route('**/api/portal/auth*', async (route) => {
    if (route.request().method() === 'POST') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, authenticated: true, csrf: 'csrf-portal', name: 'Jordan Customer' }) });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, authenticated: false }) });
  });
  await page.route('**/api/portal/data', async (route) => {
    if (route.request().method() === 'POST') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, requestId: 'preq_1', message: 'Your request was received.' }) });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
      ok: true, csrf: 'csrf-portal',
      customer: { id: 'cust_1', first_name: 'Jordan', last_name: 'Customer', company_name: '', branch_name: 'Pensacola' },
      contacts: [{ kind: 'email', value: 'jordan@example.test', is_primary: 1 }],
      properties: [{ id: 'prop_1', label: 'Home', line1: '100 Synthetic Street', line2: '', city: 'Pensacola', state: 'FL', postal_code: '32502' }],
      appointments: [{ id: 'appt_1', reference: 'SS-1001', status: 'confirmed', start_at: '2026-12-01T15:00:00.000Z', end_at: '2026-12-01T17:00:00.000Z', duration_minutes: 120 }],
      recurring: [{ id: 'rp_1', frequency: 'biweekly', status: 'active', next_visit_date: '2026-12-15', ongoing_price_cents: 14500 }],
      invoices: [{ id: 'inv_1', number: 'INV-1001', status: 'open', total_cents: 14500, balance_cents: 14500, due_date: '2026-12-05', payment_url: null }],
      documents: { executed: [{ id: 'sr_1', bundle_code: 'packet.residential', packet_name: 'Residential packet', executed_at: '2026-11-20T12:00:00.000Z', executed_sha256: 'a'.repeat(64) }], signatures: [] },
      requests: [{ id: 'preq_0', kind: 'question', status: 'received', created_at: '2026-11-20T12:00:00.000Z' }],
      billingPortalEnabled: false,
    }) });
  });
  try {
    await page.goto(BASE + '/portal/?token=synthetic-token', { waitUntil: 'networkidle' });
    await page.waitForSelector('[data-portal-dashboard]:not([hidden])');
    assert.match(await page.textContent('[data-portal-appointments]') ?? '', /SS-1001/);
    assert.match(await page.textContent('[data-portal-invoices]') ?? '', /INV-1001/);
    assert.match(await page.textContent('[data-portal-documents]') ?? '', /Residential packet/);
    assert.match(await page.textContent('[data-portal-recurring]') ?? '', /Biweekly/);
    assert.equal(await page.locator('[data-portal-action="billing"]').isDisabled(), true);
    await page.fill('[data-portal-request-form] textarea[name="message"]', 'Please confirm the arrival window.');
    await page.click('[data-portal-request-form] button[type="submit"]');
    await page.waitForFunction(() => (document.querySelector('[data-portal-request-status]')?.textContent ?? '').includes('received'));
  } finally { await context.close(); }
});

test('the customer portal dashboard is usable on a phone without horizontal overflow', async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 900 } });
  const page = await context.newPage();
  await page.route('**/api/portal/auth*', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, authenticated: true, csrf: 'csrf-portal', name: 'Jordan Customer' }) });
  });
  await page.route('**/api/portal/data', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
      ok: true, csrf: 'csrf-portal',
      customer: { id: 'cust_1', first_name: 'Jordan', last_name: 'Customer', company_name: '', branch_name: 'Pensacola' },
      contacts: [{ kind: 'email', value: 'jordan@example.test', is_primary: 1 }],
      properties: [{ id: 'prop_1', label: 'Home', line1: '100 Synthetic Street', line2: '', city: 'Pensacola', state: 'FL', postal_code: '32502' }],
      appointments: [{ id: 'appt_1', reference: 'SS-1001', status: 'confirmed', start_at: '2026-12-01T15:00:00.000Z', end_at: '2026-12-01T17:00:00.000Z', duration_minutes: 120 }],
      recurring: [{ id: 'rp_1', frequency: 'biweekly', status: 'active', next_visit_date: '2026-12-15', ongoing_price_cents: 14500 }],
      invoices: [{ id: 'inv_1', number: 'INV-1001', status: 'open', total_cents: 14500, balance_cents: 14500, due_date: '2026-12-05', payment_url: null }],
      documents: { executed: [{ id: 'sr_1', bundle_code: 'packet.residential', packet_name: 'Residential packet', executed_at: '2026-11-20T12:00:00.000Z', executed_sha256: 'a'.repeat(64) }], signatures: [] },
      requests: [{ id: 'preq_0', kind: 'question', status: 'received', created_at: '2026-11-20T12:00:00.000Z' }],
      billingPortalEnabled: false,
    }) });
  });
  try {
    await page.goto(BASE + '/portal/?token=synthetic-token', { waitUntil: 'networkidle' });
    await page.waitForSelector('[data-portal-dashboard]:not([hidden])');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(overflow <= 1, `no horizontal overflow at 390px (got ${overflow})`);
    assert.match(await page.textContent('[data-portal-documents]') ?? '', /Residential packet/);
    assert.match(await page.textContent('[data-portal-invoices]') ?? '', /INV-1001/);
    const messageBox = await page.locator('[data-portal-request-form] textarea[name="message"]').boundingBox();
    assert.ok(messageBox && messageBox.width <= 390, 'the customer request field stays inside the phone viewport');
  } finally { await context.close(); }
});

test('the portal manages estimates, preferences, session revocation and cancellation requests', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 1000 } });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  const posts = [];
  await page.route('**/api/portal/auth*', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, authenticated: true, csrf: 'csrf-portal', name: 'Jordan Customer' }) });
  });
  await page.route('**/api/portal/data', async (route) => {
    if (route.request().method() === 'POST') {
      const body = route.request().postDataJSON();
      posts.push(body);
      if (body.action === 'preferences') {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, marketingConsent: body.marketingConsent === true }) });
        return;
      }
      if (body.action === 'revoke_session') {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, revoked: true, signedOut: false }) });
        return;
      }
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, requestId: 'preq_new', message: 'Your request was received.' }) });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
      ok: true, csrf: 'csrf-portal',
      customer: { id: 'cust_1', first_name: 'Jordan', last_name: 'Customer', company_name: '', branch_name: 'Pensacola', marketing_consent: 0, do_not_contact: 0 },
      contacts: [{ kind: 'email', value: 'jordan@example.test', is_primary: 1 }],
      properties: [{ id: 'prop_1', label: 'Home', line1: '100 Synthetic Street', line2: '', city: 'Pensacola', state: 'FL', postal_code: '32502' }],
      appointments: [{ id: 'appt_1', reference: 'SS-1001', status: 'confirmed', start_at: '2026-12-14T15:00:00.000Z', end_at: '2026-12-14T17:00:00.000Z', duration_minutes: 120 }],
      recurring: [],
      invoices: [],
      estimates: [{ id: 'est_1', quote_reference: 'EST-2001', status: 'quoted', total_cents: 27500, created_at: '2026-12-01T12:00:00.000Z' }],
      bookingRequests: [{ id: 'req_1', quote_reference: 'REQ-2001', status: 'pending', requested_date: '2026-12-20', start_at: '2026-12-20T15:00:00.000Z', created_at: '2026-12-01T12:00:00.000Z' }],
      documents: { executed: [], signatures: [] },
      requests: [],
      sessions: [
        { id: 'psess_current', created_at: '2026-12-01T12:00:00.000Z', last_seen_at: '2026-12-05T12:00:00.000Z', expires_at: '2026-12-12T12:00:00.000Z', current: 1 },
        { id: 'psess_other', created_at: '2026-12-02T12:00:00.000Z', last_seen_at: '2026-12-04T12:00:00.000Z', expires_at: '2026-12-12T12:00:00.000Z', current: 0 },
      ],
      billingPortalEnabled: false,
    }) });
  });
  try {
    await page.goto(BASE + '/portal/?token=synthetic-token', { waitUntil: 'networkidle' });
    await page.waitForSelector('[data-portal-dashboard]:not([hidden])');

    const estimatesText = (await page.locator('[data-portal-estimates]').innerText()) ?? '';
    assert.match(estimatesText, /EST-2001/);
    assert.match(estimatesText, /REQ-2001/);
    assert.match(estimatesText, /Pending/);

    // Request form includes the customer's appointments and new request kinds.
    await page.locator('[data-portal-request-form] select[name="kind"]').selectOption('cancellation');
    await page.locator('[data-portal-request-form] select[name="appointmentId"]').selectOption('appt_1');
    await page.fill('[data-portal-request-form] textarea[name="message"]', 'Please cancel this appointment.');
    await page.locator('[data-portal-request-form] button[type="submit"]').click();
    await page.waitForFunction(() => (document.querySelector('[data-portal-request-status]')?.textContent ?? '').includes('received'));
    const requestPost = posts.find((body) => body.action === 'service_request');
    assert.equal(requestPost?.kind, 'cancellation');
    assert.equal(requestPost?.appointmentId, 'appt_1');

    // Communication preference save sends the current checkbox value.
    await page.locator('[data-portal-preferences-form] input[name="marketingConsent"]').check();
    await page.locator('[data-portal-preferences-form] button[type="submit"]').click();
    await page.waitForFunction(() => (document.querySelector('[data-portal-action-status]')?.textContent ?? '').includes('saved'));
    assert.ok(posts.some((body) => body.action === 'preferences' && body.marketingConsent === true));

    // Session list shows current vs other sessions; other sessions can be revoked.
    const sessionsText = (await page.locator('[data-portal-sessions]').innerText()) ?? '';
    assert.match(sessionsText, /This device/);
    assert.match(sessionsText, /Other device/);
    await page.locator('[data-portal-revoke-session="psess_other"]').click();
    await page.waitForFunction(() => (document.querySelector('[data-portal-action-status]')?.textContent ?? '').includes('revoked'));
    assert.ok(posts.some((body) => body.action === 'revoke_session' && body.sessionId === 'psess_other'));
    assert.equal(pageErrors.length, 0, pageErrors.join('\n'));
  } finally { await context.close(); }
});
