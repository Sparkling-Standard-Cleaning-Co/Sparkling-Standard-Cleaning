// Customer File and Job File: connected customer context, payments,
// communications, activity timeline, change orders and job finance.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';

const PORT = 4608;
const BASE = `http://localhost:${PORT}`;
let server;
let browser;

before(async () => {
  server = spawn(process.execPath, ['node_modules/astro/astro.js', 'preview', '--port', String(PORT)], {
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

test('the customer file and job file render connected activity, payments and change orders', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 1000 } });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  const customer = {
    id: 'cust_file',
    first_name: 'File',
    last_name: 'Customer',
    company_name: '',
    status: 'active',
    source: 'website',
    primary_branch_id: 'branch_pensacola',
    branch_name: 'Pensacola',
  };
  const paymentPosts = [];
  let autoPayEnabled = false;
  const automaticPaymentState = () => ({
    customerId: customer.id,
    enabled: autoPayEnabled,
    authorizationStatus: autoPayEnabled ? 'verified' : 'unverified',
    paymentMethodStatus: autoPayEnabled ? 'available' : 'missing',
    paymentMethod: autoPayEnabled
      ? { brand: 'visa', last4: '4242', expMonth: 12, expYear: 2030, isDefault: true }
      : null,
    authorization: autoPayEnabled
      ? {
          id: 'payauth_file',
          serviceCode: 'residential-cleaning',
          propertyId: 'prop_file',
          propertyAddress: '9 File Way, Pensacola, FL, 32502',
          amountCents: 20000,
          maxAmountCents: 20000,
          chargeAfterService: true,
          status: 'active',
          signedAt: '2026-11-22T20:00:00.000Z',
          usedAt: null,
        }
      : null,
    scope: autoPayEnabled
      ? {
          serviceCode: 'residential-cleaning',
          propertyId: 'prop_file',
          propertyAddress: '9 File Way, Pensacola, FL, 32502',
          maxAmountCents: 20000,
          chargeAfterService: true,
        }
      : null,
    prerequisites: autoPayEnabled ? [] : ['verified_authorization_required', 'payment_method_required'],
    ready: autoPayEnabled,
    collectionBlockedReason: null,
    lastPayment: {
      id: 'pay_file',
      invoiceId: 'inv_file',
      status: 'succeeded',
      provider: 'stripe',
      amountCents: 30000,
      serviceCents: 27500,
      tipCents: 2500,
      receivedAt: '2026-11-22T20:20:00.000Z',
      createdAt: '2026-11-22T20:20:00.000Z',
      source: 'stripe_webhook',
    },
    outstandingInvoices: { count: 0, balanceCents: 0 },
    processingPayment: null,
    activeRecurringPlans: [],
    savedCardsEnabled: false,
    offSessionEnabled: false,
  });

  await page.route('**/api/admin/auth*', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        configured: true,
        setupRequired: false,
        authenticated: true,
        actor: { id: 'admin_owner', name: 'Owner', role: 'owner', branchId: null, permissions: ['*'], mfaEnabled: false },
        csrf: 'csrf-test',
      }),
    }),
  );
  await page.route('**/api/admin/overview*', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, counts: {}, alerts: [], recentLeads: [] }) }),
  );
  await page.route('**/api/admin/entitlements?**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, entitlements: [], history: [] }) }),
  );
  await page.route('**/api/admin/customers?**', (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get('id')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          customer,
          contacts: [{ id: 'c1', kind: 'email', value: 'file@example.test', is_primary: 1 }],
          properties: [{ id: 'prop_file', label: 'Home', line1: '9 File Way', city: 'Pensacola', state: 'FL', postal_code: '32502', is_primary: 1, status: 'active' }],
          notes: [],
          leads: [],
          estimates: [],
          appointments: [{ id: 'appt_file', reference: 'HC-FILE-001', status: 'completed', start_at: '2026-11-22T18:00:00.000Z', property_id: 'prop_file' }],
          recurringPlans: [],
          invoices: [{ id: 'inv_file', number: 'INV-FILE-001', status: 'paid', total_cents: 27500, balance_cents: 0, due_date: '2026-11-22', appointment_id: 'appt_file', invoice_role: 'primary', created_at: '2026-11-22T20:10:00.000Z' }],
          paymentAuthorizations: [],
          automaticPayments: automaticPaymentState(),
          signingRequests: [],
          gifts: [],
          quickEstimates: [],
          reviewState: { status: 'reviewed', invitation_count: 1, last_invited_at: '2026-11-23T20:00:00.000Z' },
          payments: [{ id: 'pay_file', invoice_id: 'inv_file', appointment_id: 'appt_file', provider: 'stripe', status: 'succeeded', amount_cents: 30000, tip_cents: 2500, received_at: '2026-11-22T20:20:00.000Z', created_at: '2026-11-22T20:20:00.000Z' }],
          communications: [{ id: 'comm_file', channel: 'email', direction: 'outbound', status: 'delivered', subject: 'Your cleaning receipt', created_at: '2026-11-22T20:25:00.000Z' }],
          jobMedia: [{ id: 'media_file', appointment_id: 'appt_file', kind: 'after', created_at: '2026-11-22T20:30:00.000Z' }],
          tipAllocations: [],
          timeline: [
            { at: '2026-11-22T20:30:00.000Z', kind: 'photo', title: 'Photo added', detail: 'After', entityType: 'job_media', entityId: 'media_file', appointmentId: 'appt_file' },
            { at: '2026-11-22T20:20:00.000Z', kind: 'payment', title: 'Payment Succeeded', detail: '$300.00 including $25.00 gratuity via Stripe', entityType: 'payment', entityId: 'pay_file', invoiceId: 'inv_file', appointmentId: 'appt_file' },
            { at: '2026-11-22T20:10:00.000Z', kind: 'invoice', title: 'Invoice INV-FILE-001', detail: '$275.00 · Paid', entityType: 'invoice', entityId: 'inv_file', invoiceId: 'inv_file', appointmentId: 'appt_file' },
          ],
        }),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true, customers: [customer], total: 1, limit: 25, offset: 0 }),
    });
  });
  await page.route('**/api/admin/payment-authorizations**', (route) => {
    if (route.request().method() === 'POST') {
      const post = route.request().postDataJSON();
      paymentPosts.push(post);
      if (post.action === 'set_automatic_payments') autoPayEnabled = post.enabled === true;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, automaticPayments: automaticPaymentState() }),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true, authorizations: [], automaticPayments: automaticPaymentState() }),
    });
  });
  await page.route('**/api/admin/bookings?view=job**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        job: {
          id: 'appt_file', reference: 'HC-FILE-001', status: 'completed', source: 'website',
          start_at: '2026-11-22T18:00:00.000Z', end_at: '2026-11-22T20:00:00.000Z',
          branch_id: 'branch_pensacola', customer_id: 'cust_file', property_id: 'prop_file',
          first_name: 'File', last_name: 'Customer', company_name: '',
          property_label: 'Home', line1: '9 File Way', city: 'Pensacola', state: 'FL', postal_code: '32502',
          service_name: 'Deep Cleaning', service_code: 'deep', total_cents: 27500, assigned_names: 'Hayli',
        },
        invoice: { id: 'inv_file', number: 'INV-FILE-001', status: 'paid', totalCents: 27500, balanceCents: 0 },
        documents: [],
        invoices: [{ id: 'inv_file', number: 'INV-FILE-001', status: 'paid', invoice_role: 'primary', total_cents: 27500, balance_cents: 0, created_at: '2026-11-22T20:10:00.000Z' }],
        payments: [{ id: 'pay_file', provider: 'stripe', status: 'succeeded', amount_cents: 30000, tip_cents: 2500, received_at: '2026-11-22T20:20:00.000Z' }],
        photos: [{ id: 'media_file', kind: 'after', created_at: '2026-11-22T20:30:00.000Z' }],
        communications: [{ id: 'comm_file', channel: 'email', direction: 'outbound', status: 'delivered', subject: 'Your cleaning receipt', created_at: '2026-11-22T20:25:00.000Z' }],
        crew: [{ id: 'team_hayli', display_name: 'Hayli' }],
        changeOrders: [{
          id: 'change_file', reference: 'CO-20261124-AA1111', effective_status: 'signed',
          adjustment_cents: 5000, revised_price_cents: 32500, signing_request_id: 'sign_change',
          supplemental_invoice_id: null,
        }],
        timeline: [
          { at: '2026-11-24T12:00:00.000Z', kind: 'change_order', title: 'Change order CO-20261124-AA1111', detail: '$50.00 · Signed' },
          { at: '2026-11-22T20:20:00.000Z', kind: 'payment', title: 'Payment Succeeded', detail: '$300.00 including $25.00 gratuity via Stripe' },
        ],
      }),
    }),
  );

  try {
    await page.goto(BASE + '/admin/', { waitUntil: 'load' });
    await page.locator('[data-admin-nav="customers"]').click();
    await page.locator('[data-admin-customers]').getByText('File Customer').first().waitFor();
    await page.locator('[data-admin-customers] button[data-admin-action="customer-open"]').first().click();
    const detail = page.locator('[data-admin-customer-detail]');
    await detail.getByText('Activity timeline').waitFor();
    const detailText = (await detail.textContent()) ?? '';
    assert.match(detailText, /HC-FILE-001/);
    assert.match(detailText, /\$300\.00/);
    assert.match(detailText, /\$25\.00 gratuity/);
    assert.match(detailText, /Your cleaning receipt/);
    assert.match(detailText, /Payment Succeeded/);
    assert.match(detailText, /Photo added/);
    const billing = page.locator('[data-automatic-payments]');
    await detail.getByText('Billing & Payments').waitFor();
    let billingText = (await billing.textContent()) ?? '';
    assert.match(billingText, /Automatic payments\s*OFF/);
    assert.match(billingText, /Authorization\s*Unverified/);
    assert.match(billingText, /Payment method\s*Missing/);
    assert.match(billingText, /No active saved payment method on file/);
    assert.match(billingText, /Saved-card setup disabled; off-session charging disabled/);
    await billing.getByRole('button', { name: 'Enable automatic payments' }).click();
    await page.waitForFunction(
      () => document.querySelector('[data-automatic-payments] .admin-status')?.textContent?.trim() === 'ON',
    );
    billingText = (await billing.textContent()) ?? '';
    assert.match(billingText, /Authorization\s*Verified/);
    assert.match(billingText, /Visa/);
    assert.match(billingText, /4242/);
    assert.match(billingText, /maximum per charge/);
    assert.match(billingText, /After-service charges only/);
    assert.match(billingText, /Disable automatic payments/);
    assert.ok(paymentPosts.some((post) => post.action === 'set_automatic_payments' && post.enabled === true));
    await billing.getByRole('button', { name: 'Disable automatic payments' }).click();
    await page.waitForFunction(
      () => document.querySelector('[data-automatic-payments] .admin-status')?.textContent?.trim() === 'OFF',
    );
    assert.ok(paymentPosts.some((post) => post.action === 'set_automatic_payments' && post.enabled === false));

    await page.setViewportSize({ width: 390, height: 844 });
    await billing.scrollIntoViewIfNeeded();
    assert.equal(await billing.getByRole('button', { name: 'Enable automatic payments' }).isVisible(), true);
    const mobileBox = await billing.boundingBox();
    assert.ok(mobileBox && mobileBox.width <= 390, 'automatic payment card fits the mobile viewport');
    assert.ok(
      (await billing.evaluate((element) => element.scrollWidth - element.clientWidth)) <= 2,
      'automatic payment card has no horizontal overflow on mobile',
    );
    await page.setViewportSize({ width: 1280, height: 1000 });

    await detail.getByRole('button', { name: 'Open Job File' }).first().click();
    const dialog = page.locator('.admin-calendar-dialog-card');
    await dialog.getByText('Change orders').waitFor();
    const jobText = (await dialog.textContent()) ?? '';
    assert.match(jobText, /HC-FILE-001/);
    assert.match(jobText, /CO-20261124-AA1111/);
    assert.match(jobText, /Signed/);
    assert.match(jobText, /Create supplemental invoice/);
    assert.match(jobText, /Finance/);
    assert.match(jobText, /Deep Cleaning/);
    assert.match(jobText, /Hayli/);
    assert.match(jobText, /Create change order/);
    assert.equal(pageErrors.length, 0, pageErrors.join('\n'));
  } finally {
    await context.close();
  }
});
