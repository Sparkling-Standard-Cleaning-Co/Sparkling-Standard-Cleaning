// Modernization phase 1: contextual navigation, permission-filtered create
// actions, global search, Customer 360 tab routing/deep links, and Today tasks.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';

const PORT = 4657;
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

function overviewPayload() {
  return {
    ok: true,
    counts: {
      todayJobs: 1,
      tomorrowJobs: 0,
      requests: 0,
      unassignedJobs: 0,
      leads: 1,
      unsignedAgreements: 1,
      outstandingInvoices: 1,
    },
    today: '2026-12-25',
    canViewFinance: true,
    todaySchedule: [
      {
        id: 'appt_today',
        reference: 'HC-TODAY-1',
        status: 'confirmed',
        start_at: '2026-12-25T18:00:00.000Z',
        end_at: '2026-12-25T20:00:00.000Z',
        duration_minutes: 120,
        crew_size: 1,
        staffing_pending: 0,
        customer_id: 'cust_360',
        branch_id: 'branch_pensacola',
        first_name: 'File',
        last_name: 'Customer',
        service_name: 'Deep Cleaning',
        assigned_names: 'Hayli',
      },
    ],
    upcomingSchedule: [],
    financeSummary: {
      canView: true,
      outstandingCount: 1,
      outstandingBalanceCents: 15000,
      overdueCount: 1,
      overdueBalanceCents: 15000,
      failedPaymentEvents: 0,
      overdueInvoices: [
        { id: 'inv_360', number: 'INV-360-1', balance_cents: 15000, due_date: '2026-12-01', first_name: 'File', last_name: 'Customer' },
      ],
    },
    tasks: [
      {
        id: 'task_1',
        title: 'Call today customer',
        status: 'open',
        priority: 'high',
        category: 'follow_up',
        due_date: '2026-12-25',
        customer_id: 'cust_360',
        first_name: 'File',
        last_name: 'Customer',
      },
    ],
    tasksSummary: { open: 1, overdue: 0, dueToday: 1 },
    recentLeads: [],
    recentPayments: [],
    recentJobUpdates: [],
    alerts: [],
    alertHistory: [],
  };
}

test('contextual navigation, global search, Customer 360 routing and Today tasks work together', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 1000 } });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  const customer = {
    id: 'cust_360',
    first_name: 'File',
    last_name: 'Customer',
    company_name: '',
    status: 'active',
    source: 'website',
    primary_branch_id: 'branch_pensacola',
    branch_name: 'Pensacola',
  };
  const tabsRequested = [];
  const listQueries = [];
  const taskPosts = [];

  await page.route('**/api/admin/auth*', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        configured: true,
        setupRequired: false,
        authenticated: true,
        actor: {
          id: 'admin_owner',
          email: 'owner@example.test',
          name: 'Owner',
          role: 'owner',
          branchId: null,
          permissions: ['*'],
          mfaEnabled: false,
        },
        csrf: 'csrf-test',
      }),
    }),
  );
  await page.route('**/api/admin/overview*', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(overviewPayload()) }),
  );
  await page.route('**/api/admin/tasks**', (route) => {
    const request = route.request();
    if (request.method() === 'POST') {
      taskPosts.push(request.postDataJSON());
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true, tasks: overviewPayload().tasks, total: 1, summary: { open: 1, overdue: 0, dueToday: 1 }, canWrite: true }),
    });
  });
  await page.route('**/api/admin/search**', (route) => {
    const url = new URL(route.request().url());
    const q = (url.searchParams.get('q') ?? '').toLowerCase();
    const results = q.includes('file')
      ? [
          { type: 'customer', id: 'cust_360', title: 'File Customer', subtitle: 'Active · file@example.test', view: 'customers' },
          { type: 'lead', id: 'lead_1', title: 'SS-FILE-001', subtitle: 'File Customer · Residential estimate · New', view: 'leads' },
        ]
      : [];
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, query: q, results }) });
  });
  await page.route('**/api/admin/leads**', (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === 'GET' && url.searchParams.get('id')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          lead: { id: 'lead_1', request_type: 'residential_estimate', status: 'new', customer_id: 'cust_360', first_name: 'File', last_name: 'Customer', created_at: '2026-12-20T12:00:00.000Z', payload: {} },
          audit: [],
        }),
      });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, leads: [], total: 0, limit: 25, offset: 0 }) });
  });
  await page.route('**/api/admin/customers**', (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() !== 'GET') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
    }
    const id = url.searchParams.get('id');
    if (!id) {
      listQueries.push(url.searchParams.get('segment') ?? '');
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          customers: [
            {
              id: 'cust_360',
              first_name: 'File',
              last_name: 'Customer',
              status: 'active',
              email: 'file@example.test',
              phone: '8505550101',
              property_count: 1,
              branch_name: 'Pensacola',
              recurring_frequency: 'weekly',
              next_appointment_at: '2026-12-30T18:00:00.000Z',
              balance_cents: 15000,
            },
          ],
          total: 1,
          limit: 25,
          offset: 0,
        }),
      });
    }
    const tab = url.searchParams.get('tab') ?? 'overview';
    tabsRequested.push(tab);
    const base = {
      ok: true,
      customer,
      contacts: [{ id: 'c1', kind: 'email', value: 'file@example.test', is_primary: 1 }],
      propertiesSummary: [{ id: 'prop_1', label: 'Home', line1: '9 File Way', city: 'Pensacola', state: 'FL', postal_code: '32502', is_primary: 1, status: 'active' }],
      header: {
        nextAppointment: null,
        recurring: { activeCount: 1, pausedCount: 0, frequency: 'weekly', nextVisitDate: '2026-12-30' },
        pendingDocuments: 1,
        finance: { canView: true, outstandingCount: 1, outstandingBalanceCents: 15000, overdueCount: 1 },
        paymentReadiness: null,
      },
      tab,
    };
    if (tab === 'overview') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ...base,
          timeline: [{ at: '2026-12-20T12:00:00.000Z', kind: 'invoice', title: 'Invoice INV-360-1', detail: '$150.00 · Open', invoiceId: 'inv_360' }],
          tasks: [{ ...overviewPayload().tasks[0], detail: 'Follow up' }],
          upcomingAppointments: [],
          recurringPlans: [{ id: 'plan_1', frequency: 'weekly', status: 'active', ongoing_price_cents: 18000, next_visit_date: '2026-12-30' }],
          reviewState: { status: 'never_invited', invitation_count: 0 },
        }),
      });
    }
    if (tab === 'billing') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ...base,
          invoices: [{ id: 'inv_360', number: 'INV-360-1', status: 'open', total_cents: 15000, balance_cents: 15000, due_date: '2026-12-01' }],
          payments: [],
          gifts: [],
          documentRequests: [],
          signingRequests: [],
          properties: [],
          appointments: [],
          recurringPlans: [],
          billingWorkspace: null,
          automaticPayments: null,
        }),
      });
    }
    if (tab === 'documents') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ...base,
          signingRequests: [{ id: 'sr_1', packet_name: 'Residential packet', status: 'pending', created_at: '2026-12-20T12:00:00.000Z' }],
        }),
      });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...base, timeline: [], tasks: [] }) });
  });
  await page.route('**/api/admin/entitlements**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, entitlements: [], history: [] }) }),
  );

  try {
    await page.goto(BASE + '/admin/', { waitUntil: 'load' });
    await page.locator('[data-admin-app]').waitFor({ state: 'visible' });

    // Contextual navigation: only the active primary destination exposes its secondary views.
    assert.equal(await page.locator('[data-admin-nav-group="today"]').isVisible(), true);
    assert.equal(await page.locator('[data-admin-nav-group="sales"]').isVisible(), false);
    assert.equal(await page.locator('[data-admin-nav="documents"]').isVisible(), false);

    // Today dashboard renders schedule, tasks and permission-controlled finance snapshot.
    await page.locator('[data-admin-today-schedule]').getByText('HC-TODAY-1').waitFor();
    await page.locator('[data-admin-today-tasks]').getByText('Call today customer').waitFor();
    await page.locator('[data-admin-finance-summary]').getByText('$150.00').first().waitFor();
    await page.locator('[data-admin-recent-activity]').waitFor({ state: 'visible' });

    await page.locator('[data-admin-action="complete"][data-task-id="task_1"], [data-task-action="complete"][data-task-id="task_1"]').first().click();
    await page.waitForFunction(() => true);
    assert.ok(taskPosts.some((post) => post.action === 'complete' && post.taskId === 'task_1'));

    // Primary destination switches to the first permitted child and shows its contextual submenu.
    await page.locator('[data-admin-primary="sales"]').click();
    await page.locator('[data-admin-view="leads"]:not([hidden])').waitFor({ state: 'visible' });
    assert.equal(await page.locator('[data-admin-nav-group="sales"]').isVisible(), true);
    assert.equal(await page.locator('[data-admin-nav-group="today"]').isVisible(), false);
    assert.equal(await page.locator('[data-sales-tasks]').isVisible(), true);

    // Customer directory: segment filter is sent to the server and financial column is visible for finance roles.
    await page.locator('[data-admin-primary="customers"]').click();
    await page.locator('[data-admin-view="customers"]:not([hidden])').waitFor({ state: 'visible' });
    await page.locator('[data-admin-customers]').getByText('File Customer').first().waitFor();
    assert.equal(await page.locator('[data-admin-customers]').getByText('Recurring').count() > 0, true);
    await page.locator('[data-admin-customer-search] select[name="segment"]').selectOption('recurring');
    await page.locator('[data-admin-customer-search] button[type="submit"]').click();
    await page.waitForFunction(() => true);
    assert.ok(listQueries.includes('recurring'));

    // Customer 360 lazy tabs, persistent header, URL state and Back/Forward.
    tabsRequested.length = 0;
    await page.locator('[data-admin-customers] button[data-admin-action="customer-open"]').first().click();
    await page.locator('[data-customer-header]').getByText('File Customer').waitFor();
    assert.deepEqual(tabsRequested, ['overview']);
    assert.match(page.url(), /view=customers/);
    assert.match(page.url(), /customer=cust_360/);
    await page.locator('[data-customer-tab="billing"]').click();
    await page.locator('[data-customer-tabpanel]').getByText('INV-360-1').waitFor();
    assert.ok(tabsRequested.includes('billing'));
    assert.match(page.url(), /tab=billing/);
    assert.equal(await page.locator('[data-customer-header]').isVisible(), true);
    await page.locator('[data-customer-tab="documents"]').click();
    await page.locator('[data-customer-tabpanel]').getByText('Residential packet').waitFor();
    await page.goBack();
    await page.locator('[data-customer-tabpanel]').getByText('INV-360-1').waitFor();
    assert.equal(await page.locator('[data-customer-tab="billing"]').getAttribute('aria-selected'), 'true');

    // Deep link restores view, customer and tab after a full reload.
    const deepLink = page.url();
    await page.goto(deepLink, { waitUntil: 'load' });
    await page.locator('[data-admin-app]').waitFor({ state: 'visible' });
    await page.locator('[data-customer-tabpanel]').getByText('INV-360-1').waitFor();
    assert.equal(await page.locator('[data-customer-tab="billing"]').getAttribute('aria-selected'), 'true');

    // Global search finds permitted records and opens the selected record.
    await page.locator('[data-admin-global-search-input]').fill('File');
    await page.locator('[data-admin-global-search-results]').getByText('File Customer').first().waitFor();
    const searchText = (await page.locator('[data-admin-global-search-results]').innerText()) ?? '';
    assert.match(searchText, /Inquiry/i);
    await page.locator('[data-admin-global-search-results] .admin-search-result').last().click();
    await page.locator('[data-admin-lead-detail]').getByText('File Customer').waitFor();
    assert.match(page.url(), /view=leads/);

    // Contextual Create menu opens the customer form without a full page reload.
    await page.locator('[data-admin-create-toggle]').click();
    assert.equal(await page.locator('[data-admin-create-panel]').isVisible(), true);
    await page.locator('[data-admin-create="customer"]').click();
    await page.locator('[data-admin-view="customers"]:not([hidden]) form[data-form="customer-create"]').waitFor();

    // The contextual subnav no longer exposes another destination's child.
    assert.equal(await page.locator('[data-admin-nav="documents"]').isVisible(), false);
    assert.equal(pageErrors.length, 0, pageErrors.join('\n'));
  } finally {
    await context.close();
  }
});

test('role-aware navigation and create actions hide destinations the actor cannot use', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 1000 } });
  const page = await context.newPage();
  await page.route('**/api/admin/auth*', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        configured: true,
        setupRequired: false,
        authenticated: true,
        actor: {
          id: 'admin_limited',
          email: 'limited@example.test',
          name: 'Limited User',
          role: 'manager',
          branchId: 'branch_pensacola',
          permissions: ['customer.read', 'customer.write'],
          mfaEnabled: true,
        },
        csrf: 'csrf-test',
      }),
    }),
  );
  await page.route('**/api/admin/overview*', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, counts: {}, alerts: [], recentLeads: [] }) }),
  );
  await page.route('**/api/admin/customers**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, customers: [], total: 0, limit: 25, offset: 0 }) }),
  );
  try {
    await page.goto(BASE + '/admin/', { waitUntil: 'load' });
    await page.locator('[data-admin-app]').waitFor({ state: 'visible' });
    assert.equal(await page.locator('[data-admin-primary="customers"]').isVisible(), true);
    assert.equal(await page.locator('[data-admin-primary="sales"]').isVisible(), false);
    assert.equal(await page.locator('[data-admin-primary="settings"]').isVisible(), false);
    await page.locator('[data-admin-create-toggle]').click();
    assert.equal(await page.locator('[data-admin-create="customer"]').isVisible(), true);
    assert.equal(await page.locator('[data-admin-create="invoice"]').isVisible(), false);
    assert.equal(await page.locator('[data-admin-create="task"]').isVisible(), false);
  } finally {
    await context.close();
  }
});
