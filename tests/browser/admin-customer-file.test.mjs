// Customer File and Job File: connected customer context, payments,
// communications, activity timeline, change orders and job finance.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { openAdminView } from './admin-nav.mjs';

const PORT = 4608;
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
          authorizationKind: 'recurring',
          frequency: 'weekly',
          collectionTiming: 'after_service',
          expiresAt: '2027-12-31T00:00:00.000Z',
          revokedAt: null,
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
          authorizationKind: 'recurring',
          frequency: 'weekly',
          collectionTiming: 'after_service',
          expiresAt: '2027-12-31T00:00:00.000Z',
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
    savedCardsEnabled: true,
    offSessionEnabled: true,
  });
  const billingWorkspaceState = () => ({
    profile: {
      customerId: customer.id,
      billingName: 'File Customer',
      billingEmail: 'file@example.test',
      billingAddress: '9 File Way, Pensacola, FL, 32502',
      branchId: 'branch_pensacola',
      branchName: 'Pensacola',
      stripeCustomerId: 'cus_file',
      financialParty: {
        id: 'party_file',
        kind: 'service_payer',
        displayName: 'File Customer',
        email: 'file@example.test',
        stripeCustomerId: 'cus_file',
        customerId: customer.id,
      },
    },
    paymentMethods: [
      {
        id: 'spm_visa',
        brand: 'visa',
        last4: '1234',
        expMonth: 12,
        expYear: 2030,
        billingName: 'File Customer',
        isDefault: true,
        storedStatus: 'active',
        status: 'active',
        statusLabel: 'Active',
        createdAt: '2026-11-22T20:00:00.000Z',
        revokedAt: null,
        readyForManualCharge: true,
        authorizationIds: ['payauth_file'],
      },
      {
        id: 'spm_mastercard',
        brand: 'mastercard',
        last4: '5678',
        expMonth: 11,
        expYear: 2029,
        billingName: 'File Customer',
        isDefault: false,
        storedStatus: 'active',
        status: 'active',
        statusLabel: 'Active',
        createdAt: '2026-11-22T20:01:00.000Z',
        revokedAt: null,
        readyForManualCharge: true,
        authorizationIds: [],
      },
    ],
    authorizations: [
      {
        id: 'payauth_file',
        agreementId: 'agreement_file',
        authorizationKind: 'recurring',
        frequency: 'weekly',
        status: 'active',
        effectiveStatus: 'active',
        statusLabel: 'Active',
        amountCents: 15000,
        maxAmountCents: 20000,
        serviceCode: 'residential-cleaning',
        propertyId: 'prop_file',
        propertyAddress: '9 File Way, Pensacola, FL, 32502',
        collectionTiming: 'after_service',
        chargeAfterService: true,
        expiresAt: '2027-12-31T00:00:00.000Z',
        signedAt: '2026-11-22T20:00:00.000Z',
        usedAt: null,
        revokedAt: null,
        savedPaymentMethodId: 'spm_visa',
        savedPaymentMethodLabel: 'visa ending 1234',
        documentTitle: 'Payment Method Authorization',
        signedContentText: 'SPARKLING STANDARD - PAYMENT METHOD AUTHORIZATION\nAuthorized recurring service.',
        documentSha256: 'abc123',
        usageCount: 0,
        usageTotalCents: 0,
        lastUsedAt: null,
        lastPaymentId: null,
        lastInvoiceId: null,
      },
    ],
    services: [
      { code: 'residential-cleaning', name: 'Residential Cleaning', category: 'residential', taxable: false },
    ],
    outstandingInvoices: [
      {
        id: 'inv_open',
        number: 'INV-OPEN-001',
        status: 'open',
        issueDate: '2026-12-19',
        dueDate: '2026-12-19',
        totalCents: 15000,
        balanceCents: 15000,
        serviceCode: 'residential-cleaning',
        serviceLabel: 'Residential Cleaning',
        serviceDate: '2026-12-19',
        propertyId: 'prop_file',
        appointmentId: null,
      },
    ],
    deployment: { savedCardsEnabled: true, offSessionEnabled: true },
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
          invoices: [
            { id: 'inv_file', number: 'INV-FILE-001', status: 'paid', total_cents: 27500, balance_cents: 0, due_date: '2026-11-22', appointment_id: 'appt_file', invoice_role: 'primary', created_at: '2026-11-22T20:10:00.000Z' },
            { id: 'inv_open', number: 'INV-OPEN-001', status: 'open', total_cents: 15000, balance_cents: 15000, due_date: '2026-12-19', appointment_id: null, invoice_role: 'primary', created_at: '2026-12-19T12:00:00.000Z' },
          ],
          paymentAuthorizations: [],
          automaticPayments: automaticPaymentState(),
          billingWorkspace: billingWorkspaceState(),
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
      if (post.action === 'set_automatic_payments') {
        autoPayEnabled = post.enabled === true;
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true, automaticPayments: automaticPaymentState() }),
        });
      }
      if (post.action === 'create_card_setup') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true, url: 'https://checkout.stripe.test/setup/customer', sessionId: 'cs_setup_file', enrollmentId: 'pmenr_file' }),
        });
      }
      if (post.action === 'preview_charge') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: true,
            preview: {
              mode: post.mode,
              permitted: true,
              reasons: [],
              customer: { id: customer.id, name: 'File Customer', email: 'file@example.test' },
              paymentMethod: { id: 'spm_visa', brand: 'visa', last4: '1234', billingName: 'File Customer', isDefault: true, status: 'active' },
              authorization: { id: 'payauth_file', authorizationKind: 'recurring', frequency: 'weekly', maxAmountCents: 20000, serviceCode: 'residential-cleaning', propertyId: 'prop_file', collectionTiming: 'after_service', expiresAt: '2027-12-31T00:00:00.000Z', effectiveStatus: 'active' },
              service: { code: 'residential-cleaning', description: 'Residential Cleaning', propertyId: 'prop_file', propertyAddress: '9 File Way, Pensacola, FL, 32502', appointmentId: null, appointmentStatus: null, serviceDate: '2026-12-19' },
              amounts: { subtotalCents: 15000, taxCents: 0, discountCents: 0, totalCents: 15000 },
              invoice: { id: 'inv_open', number: 'INV-OPEN-001', status: 'open', balanceCents: 15000, totalCents: 15000, subtotalCents: 15000, taxCents: 0, discountCents: 0 },
              willCreateInvoice: false,
              deployment: { offSessionEnabled: true },
            },
          }),
        });
      }
      if (post.action === 'charge_card') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: true,
            charge: { requestId: 'charge_ui_test', paymentId: 'payment_ui_test', invoiceId: 'inv_open', invoiceNumber: 'INV-OPEN-001', status: 'succeeded' },
          }),
        });
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true, authorizations: [], automaticPayments: automaticPaymentState(), billingWorkspace: billingWorkspaceState() }),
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
    await openAdminView(page, 'customers');
    await page.locator('[data-admin-customers]').getByText('File Customer').first().waitFor();
    await page.locator('[data-admin-customers] button[data-admin-action="customer-open"]').first().click();
    const detail = page.locator('[data-admin-customer-detail]');
    await detail.getByText('Activity timeline').waitFor();
    const headerText = (await detail.locator('[data-customer-header]').textContent()) ?? '';
    assert.match(headerText, /File Customer/);
    await detail.locator('[data-customer-tab="activity"]').click();
    const activity = detail.locator('[data-customer-tabpanel]');
    await activity.getByText('Payment Succeeded').waitFor();
    const activityText = (await activity.textContent()) ?? '';
    assert.match(activityText, /\$300\.00/);
    assert.match(activityText, /\$25\.00 gratuity/);
    assert.match(activityText, /Your cleaning receipt/);
    assert.match(activityText, /Photo added/);

    await detail.locator('[data-customer-tab="jobs"]').click();
    await detail.getByText('HC-FILE-001').waitFor();
    await detail.locator('[data-customer-tab="billing"]').click();
    const billing = page.locator('[data-automatic-payments]');
    const workspaceCard = page.locator('[data-billing-workspace]');
    await workspaceCard.getByText('Billing profile').waitFor();
    const workspaceText = (await workspaceCard.textContent()) ?? '';
    assert.match(workspaceText, /Billing profile/);
    assert.match(workspaceText, /Financial party/);
    assert.match(workspaceText, /Visa ending in 1234/);
    assert.match(workspaceText, /Default/);
    assert.match(workspaceText, /Mastercard ending in 5678/);
    assert.match(workspaceText, /Recurring authorization \(Weekly\)/);
    assert.match(workspaceText, /INV-OPEN-001/);
    assert.match(workspaceText, /\$150\.00/);
    assert.match(workspaceText, /Charge card/);
    assert.match(workspaceText, /Add payment method/);
    await workspaceCard.getByRole('button', { name: 'Add payment method', exact: true }).click();
    await page.waitForFunction(() => /Open secure hosted card setup/.test(document.querySelector('[data-payment-method-result]')?.textContent ?? ''));
    assert.ok(paymentPosts.some((post) => post.action === 'create_card_setup'));
    let billingText = (await billing.textContent()) ?? '';
    assert.match(billingText, /Automatic payments\s*OFF/);
    assert.match(billingText, /Authorization\s*Unverified/);
    assert.match(billingText, /Payment method\s*Missing/);
    assert.match(billingText, /No active saved payment method on file/);
    assert.match(billingText, /Saved-card setup enabled; off-session charging enabled/);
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

    await workspaceCard.getByRole('button', { name: 'Collect invoice payment' }).first().click();
    const chargeDialog = page.locator('[data-admin-charge-dialog][open]');
    await chargeDialog.waitFor({ state: 'visible' });
    await chargeDialog.getByRole('button', { name: 'Preview charge' }).click();
    await page.waitForFunction(() => /Visa ending in 1234/.test(document.querySelector('[data-charge-preview]')?.textContent ?? ''));
    const previewText = (await chargeDialog.locator('[data-charge-preview]').textContent()) ?? '';
    assert.match(previewText, /\$150\.00/);
    assert.match(previewText, /INV-OPEN-001/);
    assert.match(previewText, /max \$200\.00 per charge/);
    await chargeDialog.locator('[data-charge-confirm-check]').check();
    await chargeDialog.locator('[data-charge-password]').fill('synthetic-password');
    await chargeDialog.locator('[data-charge-submit]').click();
    await page.waitForFunction(() => /Payment succeeded/.test(document.querySelector('[data-charge-result]')?.textContent ?? ''));
    assert.ok(paymentPosts.some((post) => post.action === 'charge_card' && post.password === 'synthetic-password'));
    await chargeDialog.locator('[data-charge-close]').click();
    await page.waitForFunction(() => !document.querySelector('[data-admin-charge-dialog]')?.hasAttribute('open'));
    await detail.locator('[data-customer-tabpanel]').waitFor({ state: 'visible' });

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

    await detail.locator('[data-customer-tab="jobs"]').click();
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
