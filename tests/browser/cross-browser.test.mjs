// Cross-browser critical workflow coverage (Firefox and WebKit).
// All API responses are mocked; no live services or production records are used.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { firefox, webkit } from 'playwright';

const PORT = 4491;
const BASE = `http://localhost:${PORT}`;
let server;

before(async () => {
  server = spawn(process.execPath, ['tests/browser/preview-server.mjs', 'preview', '--port', String(PORT)], {
    stdio: 'ignore',
    windowsHide: true,
  });
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      if ((await fetch(BASE + '/', { signal: AbortSignal.timeout(1500) })).ok) return;
    } catch {
      // not ready
    }
    await delay(500);
  }
  throw new Error('preview server did not become ready');
});

after(async () => {
  server?.kill();
});

function attachErrors(page) {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  return errors;
}

async function mockAdmin(page) {
  await page.route('**/api/admin/auth*', (route) => {
    if (route.request().method() === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          configured: true,
          setupRequired: false,
          authenticated: true,
          actor: { id: 'admin_cross', email: 'owner@example.test', name: 'Cross Owner', role: 'owner', branchId: null, permissions: ['*'], mfaEnabled: false },
          csrf: 'csrf-cross',
        }),
      });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
  });
  await page.route('**/api/admin/overview*', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        counts: { todayJobs: 1, tomorrowJobs: 0, requests: 0, unassignedJobs: 0, leads: 1, unsignedAgreements: 0, customers: 1 },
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
  await page.route('**/api/admin/customers**', (route) => {
    const url = new URL(route.request().url());
    const id = url.searchParams.get('id');
    if (id) {
      const tab = url.searchParams.get('tab') ?? 'overview';
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          tab,
          customer: { id, first_name: 'Cross', last_name: 'Browser', status: 'active', primary_branch_id: 'branch_pensacola', branch_name: 'Pensacola' },
          contacts: [{ id: 'c1', kind: 'email', value: 'cross@example.test', is_primary: 1 }],
          header: {
            nextAppointment: null,
            recurring: { activeCount: 0, pausedCount: 0 },
            finance: { canView: false },
            pendingDocuments: 0,
          },
          timeline: [],
          tasks: [],
          upcomingAppointments: [],
          recurringPlans: [],
          propertiesSummary: [],
          properties:
            tab === 'properties'
              ? [{ id: 'prop_cross', label: 'Home', line1: '100 Cross Way', line2: '', city: 'Pensacola', state: 'FL', postal_code: '32502', status: 'active', is_primary: 1 }]
              : [],
          reviewState: null,
          portalRequests: [],
        }),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        total: 1,
        limit: 25,
        offset: 0,
        customers: [
          {
            id: 'cust_cross',
            first_name: 'Cross',
            last_name: 'Browser',
            status: 'active',
            email: 'cross@example.test',
            branch_name: 'Pensacola',
            recurring_frequency: 'weekly',
            next_appointment_at: '2027-01-05T15:00:00.000Z',
            last_service_at: '2026-12-20T15:00:00.000Z',
            unsigned_document_count: 0,
            due_task_count: 0,
          },
        ],
      }),
    });
  });
  await page.route('**/api/admin/tasks**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, tasks: [], total: 0, summary: { open: 0, overdue: 0, dueToday: 0 }, canWrite: true }) }),
  );
}

async function mockPortal(page, posts) {
  await page.route('**/api/portal/auth*', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true, authenticated: true, csrf: 'portal-csrf', name: 'Cross Browser' }),
    }),
  );
  await page.route('**/api/portal/data', (route) => {
    if (route.request().method() === 'POST') {
      posts.push(route.request().postDataJSON());
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, marketingConsent: true }) });
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        csrf: 'portal-csrf',
        customer: { id: 'cust_portal', first_name: 'Cross', last_name: 'Browser', company_name: '', branch_name: 'Pensacola', marketing_consent: 0, do_not_contact: 0 },
        contacts: [{ kind: 'email', value: 'cross@example.test', is_primary: 1 }],
        properties: [{ id: 'prop_1', label: 'Home', line1: '100 Browser Way', line2: '', city: 'Pensacola', state: 'FL', postal_code: '32502' }],
        appointments: [{ id: 'appt_1', reference: 'CROSS-1', status: 'confirmed', start_at: '2027-01-05T15:00:00.000Z', end_at: '2027-01-05T17:00:00.000Z', duration_minutes: 120 }],
        recurring: [{ id: 'rp_1', frequency: 'weekly', status: 'active', next_visit_date: '2027-01-05', ongoing_price_cents: 15000 }],
        invoices: [],
        payments: [],
        paymentSetup: {
          savedCards: [{ id: 'spm_1', brand: 'visa', last4: '4242', expMonth: 12, expYear: 2030, isDefault: true }],
          authorizations: [],
          automaticPayments: { enabled: false, ready: false, authorizationStatus: 'unverified', paymentMethodStatus: 'available', prerequisites: ['verified_authorization_required'] },
          savedCardEnrollmentEnabled: false,
          automaticCollectionGatesReady: false,
        },
        documents: { executed: [], signatures: [] },
        requests: [],
        estimates: [],
        bookingRequests: [],
        sessions: [{ id: 'psess_1', created_at: '2026-12-20T12:00:00.000Z', last_seen_at: '2026-12-20T12:30:00.000Z', expires_at: '2027-01-01T12:00:00.000Z', device_label: 'Firefox on Windows', current: 1 }],
        billingPortalEnabled: false,
      }),
    });
  });
}

async function mockEmployee(page, state) {
  await page.route('**/api/admin/auth', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        configured: true,
        setupRequired: false,
        authenticated: true,
        actor: { id: 'admin_cleaner', name: 'Cross Cleaner', role: 'cleaner', permissions: ['job.read'] },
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
        actor: { name: 'Cross Cleaner', role: 'cleaner', id: 'admin_cleaner' },
        profile: { displayName: 'Cross Cleaner', defaultRateType: 'regular', rates: { regular: 1800, lead: 2200, solo: 2500 } },
        clock: { state: 'out', since: null, appointmentId: null, rateType: null },
        today: { workLabel: '0h 00m' },
        week: { workLabel: '0h 00m', overtimeLabel: '0h 00m', grossLabel: '$0.00' },
        jobs: [
          {
            id: 'appt_cross',
            status: state.progress === 'completed' ? 'completed' : state.progress === 'in_progress' ? 'in_progress' : 'confirmed',
            startAt: new Date(Date.now() + 30 * 60_000).toISOString(),
            endAt: new Date(Date.now() + 150 * 60_000).toISOString(),
            durationMinutes: 120,
            crewSize: 1,
            reference: 'CROSS-JOB-1',
            service: 'Residential cleaning',
            address: '100 Browser Way, Pensacola, FL 32502',
            customerFirstName: 'Cross',
            instructions: 'Use side entrance only.',
            crew: ['Cross Cleaner'],
            progress: state.progress ? { status: state.progress, startedAt: new Date().toISOString(), completedAt: state.progress === 'completed' ? new Date().toISOString() : null, completionNote: '' } : null,
            accessVault: [],
            media: [],
            checklist: { id: 'cl_1', status: 'pending', items: [{ id: 'i1', label: 'Clean bathrooms', completed: false }] },
            issues: [],
          },
        ],
        windowDays: [],
      }),
    }),
  );
  await page.route('**/api/employee/jobs', (route) => {
    const body = route.request().postDataJSON();
    if (body.action === 'start_job') state.progress = 'in_progress';
    if (body.action === 'complete_job') state.progress = 'completed';
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, status: body.action === 'complete_job' ? 'completed' : 'in_progress' }) });
  });
  await page.route('**/api/employee/time', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, intervals: [], corrections: [] }) }),
  );
  await page.route('**/api/employee/requests', (route) => {
    if (route.request().method() === 'POST') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true, training: [], shifts: [], earnings: [], timeOff: [], documents: {} }),
    });
  });
}

for (const [name, browserType] of [
  ['firefox', firefox],
  ['webkit', webkit],
]) {
  test(`${name}: public estimator, admin Customer 360, portal and employee job flow work end to end`, async () => {
    const browser = await browserType.launch();
    try {
      // Public estimator
      const publicContext = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      const publicPage = await publicContext.newPage();
      const publicErrors = attachErrors(publicPage);
      await publicPage.goto(BASE + '/estimate/residential/', { waitUntil: 'load' });
      await publicPage.locator('[data-estimate-form]').waitFor({ state: 'visible' });
      assert.equal(await publicPage.locator('h1').count(), 1);
      assert.equal(await publicPage.locator('main#main').count(), 1);
      assert.equal(await publicPage.locator('#est-address').getAttribute('role'), 'combobox');
      assert.equal(await publicPage.locator('[data-step-jump]').count(), 5);
      assert.equal(publicErrors.length, 0, publicErrors.join('\n'));
      await publicContext.close();

      // Admin Today + Customer 360 dedicated workspace
      const adminContext = await browser.newContext({ viewport: { width: 1440, height: 950 } });
      const adminPage = await adminContext.newPage();
      const adminErrors = attachErrors(adminPage);
      await mockAdmin(adminPage);
      await adminPage.goto(BASE + '/admin/', { waitUntil: 'load' });
      await adminPage.locator('[data-admin-app]').waitFor({ state: 'visible' });
      await adminPage.locator('[data-admin-kpis] .admin-kpi').first().waitFor({ state: 'visible' });
      assert.match((await adminPage.locator('[data-admin-kpis]').innerText()) ?? '', /today's jobs/i);
      await adminPage.locator('[data-admin-primary="customers"]').click();
      await adminPage.locator('[data-admin-view="customers"]:not([hidden])').waitFor({ state: 'visible' });
      await adminPage.locator('[data-admin-customers]').getByText('Cross Browser').first().waitFor();
      assert.match((await adminPage.locator('[data-admin-customers]').innerText()) ?? '', /Recurring \(Weekly\)/);
      await adminPage.locator('[data-admin-customers] button[data-admin-action="customer-open"]').first().click();
      await adminPage.locator('[data-customer-header]').getByText('Cross Browser').waitFor({ state: 'visible' });
      assert.equal(await adminPage.locator('[data-customer-directory]').isHidden(), true, 'customer workspace occupies the primary workspace');
      assert.equal(await adminPage.locator('[data-customer-tab]').count(), 8);
      await adminPage.locator('[data-customer-tab="properties"]').click();
      await adminPage.waitForFunction(() => document.querySelector('[data-customer-tab="properties"]')?.getAttribute('aria-selected') === 'true');
      await adminPage.locator('[data-customer-tabpanel]').getByText('100 Cross Way').waitFor({ state: 'visible' });
      await adminPage.locator('[data-admin-customer-detail] [data-admin-action="customer-close"]').click();
      await adminPage.locator('[data-customer-directory]').waitFor({ state: 'visible' });
      assert.equal(adminErrors.length, 0, adminErrors.join('\n'));
      await adminContext.close();

      // Mobile admin (phone drawer, record cards, Customer 360 tabs)
      const mobileAdminContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
      const mobileAdminPage = await mobileAdminContext.newPage();
      const mobileAdminErrors = attachErrors(mobileAdminPage);
      await mockAdmin(mobileAdminPage);
      await mobileAdminPage.goto(BASE + '/admin/', { waitUntil: 'load' });
      await mobileAdminPage.locator('[data-admin-app]:not([hidden])').waitFor({ state: 'visible' });
      assert.ok((await mobileAdminPage.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) <= 1, 'mobile admin overview does not overflow');
      await mobileAdminPage.locator('[data-admin-menu-toggle]').click();
      await mobileAdminPage.waitForFunction(() => document.querySelector('.admin-sidebar')?.classList.contains('is-open'));
      await mobileAdminPage.locator('[data-admin-primary="customers"]').click();
      await mobileAdminPage.locator('[data-admin-view="customers"]:not([hidden])').waitFor({ state: 'visible' });
      await mobileAdminPage.locator('[data-admin-customers]').getByText('Cross Browser').first().waitFor({ state: 'visible' });
      assert.ok((await mobileAdminPage.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) <= 1, 'mobile admin customer cards do not overflow');
      await mobileAdminPage.locator('[data-admin-customers] button[data-admin-action="customer-open"]').first().click();
      await mobileAdminPage.locator('[data-customer-header]').waitFor({ state: 'visible' });
      assert.equal(await mobileAdminPage.locator('[data-customer-tab]').count(), 8);
      await mobileAdminPage.locator('[data-customer-tab="properties"]').click();
      await mobileAdminPage.locator('[data-customer-tabpanel]').getByText('100 Cross Way').waitFor({ state: 'visible' });
      assert.ok((await mobileAdminPage.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) <= 1, 'mobile Customer 360 does not overflow');
      assert.equal(mobileAdminErrors.length, 0, mobileAdminErrors.join('\n'));
      await mobileAdminContext.close();

      // Customer portal
      const portalContext = await browser.newContext({ viewport: { width: 390, height: 900 } });
      const portalPage = await portalContext.newPage();
      const portalErrors = attachErrors(portalPage);
      const posts = [];
      await mockPortal(portalPage, posts);
      await portalPage.goto(BASE + '/portal/', { waitUntil: 'load' });
      await portalPage.locator('[data-portal-dashboard]:not([hidden])').waitFor({ state: 'visible' });
      assert.match((await portalPage.locator('[data-portal-payments]').innerText()) ?? '', /Visa ending 4242/);
      await portalPage.locator('[data-portal-preferences-form] input[name="marketingConsent"]').check();
      await portalPage.locator('[data-portal-preferences-form] button[type="submit"]').click();
      await portalPage.waitForFunction(() => (document.querySelector('[data-portal-action-status]')?.textContent ?? '').includes('saved'));
      assert.ok(posts.some((post) => post.action === 'preferences' && post.marketingConsent === true));
      const overflow = await portalPage.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.ok(overflow <= 1, `portal overflow at 390px: ${overflow}`);
      assert.ok(await portalPage.locator('.portal-section-nav').isVisible());
      assert.equal(portalErrors.length, 0, portalErrors.join('\n'));
      await portalContext.close();

      // Employee job lifecycle
      const employeeContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
      const employeePage = await employeeContext.newPage();
      const employeeErrors = attachErrors(employeePage);
      const state = { progress: '' };
      await mockEmployee(employeePage, state);
      await employeePage.goto(BASE + '/employee/', { waitUntil: 'load' });
      await employeePage.locator('[data-employee-app]').waitFor({ state: 'visible' });
      await employeePage.locator('[data-employee-job="appt_cross"]').waitFor({ state: 'visible' });
      await employeePage.locator('[data-employee-job-action="start_job"]').click();
      await employeePage.locator('[data-employee-job-action="complete_job"]').waitFor({ state: 'visible' });
      await employeePage.locator('[data-employee-job-action="complete_job"]').click();
      await employeePage.waitForFunction(() => (document.querySelector('[data-employee-jobs]')?.textContent ?? '').includes('ready for office review'));
      assert.equal(await employeePage.locator('[data-employee-job-action="complete_job"]').count(), 0);
      const mobileOverflow = await employeePage.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.ok(mobileOverflow <= 1, `employee overflow at 390px: ${mobileOverflow}`);
      assert.equal(employeeErrors.length, 0, employeeErrors.join('\n'));
      await employeeContext.close();
    } finally {
      await browser.close();
    }
  });
}
