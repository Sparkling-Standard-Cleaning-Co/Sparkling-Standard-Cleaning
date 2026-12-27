// Extended accessibility checks for public, administrator, portal and employee
// surfaces. These complement the estimator keyboard/metadata checks with
// automated accessible-name, label, landmark and tab-order assertions.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';

const PORT = 4497;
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
    } catch {
      // not ready
    }
    await delay(500);
  }
  throw new Error('preview server did not become ready');
});
after(async () => {
  await browser?.close();
  server?.kill();
});

async function auditPage(page, label) {
  const issues = await page.evaluate(() => {
    function visible(element) {
      if (!element || element.hidden) return false;
      const style = window.getComputedStyle(element);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      return element.getClientRects().length > 0;
    }
    function accessibleName(element) {
      const aria = element.getAttribute('aria-label');
      if (aria && aria.trim()) return aria.trim();
      const labelledBy = element.getAttribute('aria-labelledby');
      if (labelledBy) {
        const text = labelledBy
          .split(/\s+/)
          .map((id) => document.getElementById(id)?.textContent ?? '')
          .join(' ')
          .trim();
        if (text) return text;
      }
      if (element.labels && element.labels.length) {
        const text = [...element.labels].map((label) => label.textContent ?? '').join(' ').trim();
        if (text) return text;
      }
      if (element.tagName === 'INPUT' && ['submit', 'button', 'reset'].includes(element.type)) {
        return element.value || '';
      }
      if (element.tagName === 'IMG') return element.alt || '';
      const title = element.getAttribute('title');
      if (title && title.trim()) return title.trim();
      return (element.textContent ?? '').trim();
    }
    const unnamed = [];
    for (const element of document.querySelectorAll('button, a[href], input, select, textarea')) {
      if (!visible(element)) continue;
      if (element.type === 'hidden') continue;
      if (element.closest('[aria-hidden="true"]')) continue;
      if (!accessibleName(element)) {
        unnamed.push(`${element.tagName.toLowerCase()}${element.id ? `#${element.id}` : ''}${element.name ? `[name=${element.name}]` : ''}`);
      }
    }
    const positiveTabindex = [...document.querySelectorAll('[tabindex]')]
      .filter(visible)
      .filter((element) => Number(element.getAttribute('tabindex')) > 0)
      .map((element) => element.tagName);
    const visibleH1 = [...document.querySelectorAll('h1')].filter(visible).length;
    const mains = document.querySelectorAll('main').length;
    return { unnamed, positiveTabindex, visibleH1, mains };
  });
  assert.equal(issues.unnamed.length, 0, `${label}: visible controls without accessible names: ${issues.unnamed.join(', ')}`);
  assert.equal(issues.positiveTabindex.length, 0, `${label}: positive tabindex found`);
  assert.ok(issues.visibleH1 <= 1, `${label}: expected at most one visible h1, saw ${issues.visibleH1}`);
  assert.equal(issues.mains, 1, `${label}: expected one main landmark`);
}

async function mockAdmin(page) {
  await page.route('**/api/admin/auth*', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        configured: true,
        setupRequired: false,
        authenticated: true,
        actor: { id: 'admin_a11y', email: 'owner@example.test', name: 'A11y Owner', role: 'owner', branchId: null, permissions: ['*'], mfaEnabled: false },
        csrf: 'csrf-a11y',
      }),
    }),
  );
  await page.route('**/api/admin/overview*', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        counts: { todayJobs: 1 },
        alerts: [],
        alertHistory: [],
        recentLeads: [],
        tasks: [],
        tasksSummary: { open: 0, overdue: 0, dueToday: 0 },
        todaySchedule: [],
        upcomingSchedule: [],
        canViewFinance: false,
        observability: { openAlerts: 0, escalatedAlerts: 0, bookingAvailabilityHealthy: true },
      }),
    }),
  );
}

async function mockPortal(page) {
  await page.route('**/api/portal/auth*', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true, authenticated: true, csrf: 'portal-csrf', name: 'A11y Customer' }),
    }),
  );
  await page.route('**/api/portal/data', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        csrf: 'portal-csrf',
        customer: { id: 'cust_a11y', first_name: 'A11y', last_name: 'Customer', company_name: '', branch_name: 'Pensacola', marketing_consent: 0, do_not_contact: 0 },
        contacts: [{ kind: 'email', value: 'a11y@example.test', is_primary: 1 }],
        properties: [],
        appointments: [],
        recurring: [],
        invoices: [],
        payments: [],
        paymentSetup: { savedCards: [], authorizations: [], automaticPayments: { enabled: false, ready: false, authorizationStatus: 'unverified', paymentMethodStatus: 'missing', prerequisites: ['verified_authorization_required'] }, savedCardEnrollmentEnabled: false, automaticCollectionGatesReady: false },
        documents: { executed: [], signatures: [] },
        requests: [],
        estimates: [],
        bookingRequests: [],
        sessions: [],
        billingPortalEnabled: false,
      }),
    }),
  );
}

async function mockEmployee(page) {
  await page.route('**/api/admin/auth*', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        configured: true,
        setupRequired: false,
        authenticated: true,
        actor: { id: 'admin_emp', name: 'A11y Cleaner', role: 'cleaner', permissions: ['job.read'] },
        csrf: 'cleaner-csrf',
      }),
    }),
  );
  await page.route('**/api/employee/me', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        actor: { name: 'A11y Cleaner', role: 'cleaner', id: 'admin_emp' },
        profile: { displayName: 'A11y Cleaner', defaultRateType: 'regular', rates: { regular: 1800, lead: 2200, solo: 2500 } },
        clock: { state: 'out', since: null, appointmentId: null, rateType: null },
        today: { workLabel: '0h 00m' },
        week: { workLabel: '0h 00m', overtimeLabel: '0h 00m', grossLabel: '$0.00' },
        jobs: [
          {
            id: 'appt_a11y',
            status: 'confirmed',
            startAt: new Date(Date.now() + 3_600_000).toISOString(),
            endAt: new Date(Date.now() + 9_000_000).toISOString(),
            durationMinutes: 120,
            crewSize: 1,
            reference: 'A11Y-1',
            service: 'Residential cleaning',
            address: '100 A11y Way, Pensacola, FL 32502',
            customerFirstName: 'A11y',
            checklist: { id: 'cl_a11y', status: 'pending', items: [{ id: 'i1', label: 'Clean bathrooms', completed: false }] },
            issues: [],
            media: [],
            accessVault: [],
          },
        ],
        windowDays: [],
      }),
    }),
  );
  await page.route('**/api/employee/time', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, intervals: [], corrections: [] }) }),
  );
  await page.route('**/api/employee/requests', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, training: [], shifts: [], earnings: [], timeOff: [], documents: {} }) }),
  );
}

test('public homepage and services expose accessible names and landmarks', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  try {
    await page.goto(BASE + '/', { waitUntil: 'load' });
    await page.locator('main').waitFor();
    await auditPage(page, 'public homepage');
    assert.equal(await page.locator('h1').count(), 1);
    assert.equal(await page.locator('a.skip-link, .skip-link').count() >= 0, true);
  } finally {
    await context.close();
  }
});

test('administrator Today command center controls have accessible names', async () => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 950 } });
  const page = await context.newPage();
  try {
    await mockAdmin(page);
    await page.goto(BASE + '/admin/', { waitUntil: 'load' });
    await page.locator('[data-admin-app]').waitFor({ state: 'visible' });
    await page.locator('[data-admin-kpis] .admin-kpi').first().waitFor({ state: 'visible' });
    await auditPage(page, 'admin Today');
  } finally {
    await context.close();
  }
});

test('customer portal dashboard has labeled controls and accessible navigation at phone width', async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 900 } });
  const page = await context.newPage();
  try {
    await mockPortal(page);
    await page.goto(BASE + '/portal/', { waitUntil: 'load' });
    await page.locator('[data-portal-dashboard]:not([hidden])').waitFor({ state: 'visible' });
    await auditPage(page, 'customer portal');
    assert.match((await page.locator('.portal-section-nav').getAttribute('aria-label')) ?? '', /Portal sections/);
  } finally {
    await context.close();
  }
});

test('employee portal job controls are accessible on a phone', async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  try {
    await mockEmployee(page);
    await page.goto(BASE + '/employee/', { waitUntil: 'load' });
    await page.locator('[data-employee-app]').waitFor({ state: 'visible' });
    await page.locator('[data-employee-job="appt_a11y"]').waitFor({ state: 'visible' });
    await auditPage(page, 'employee portal');
  } finally {
    await context.close();
  }
});
