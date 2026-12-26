import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { openAdminView } from './admin-nav.mjs';

const PORT = 4641;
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

const signedPacketRow = {
  id: 'signreq_doc_ui',
  packet_name: 'Recurring Residential Packet',
  bundle_code: 'customer.recurring',
  bundle_version: 1,
  status: 'signed',
  first_name: 'Eva',
  last_name: '',
  signer_email: 'eva@example.test',
  signed_count: 1,
  awaiting_verification: 0,
  executed_at: '2026-12-14T20:24:19.956Z',
  executed_sha256: '4cca61cd744ceeeb64f33d4037710b47c5823738732e48f81b9596a312b969ec',
  created_at: '2026-12-12T03:09:00.000Z',
};

const signedContent = `# SPARKLING STANDARD CLEANING CO.

## Recurring Payment Authorization

## 2. Authorization Elements

2.1 The signed authorization states the customer, property, covered recurring service, frequency, per-charge maximum, total authorization period or expiration, and the first charge date.
`;

const detail = {
  ok: true,
  request: {
    id: signedPacketRow.id,
    packet_name: signedPacketRow.packet_name,
    bundle_code: signedPacketRow.bundle_code,
    bundle_version: 1,
    status: 'signed',
    subject_type: 'customer',
    branch_id: 'branch_pensacola',
    customer_id: 'cust_doc',
    signer_email: 'eva@example.test',
    created_at: '2026-12-12T03:09:00.000Z',
    updated_at: '2026-12-14T20:24:19.956Z',
    executed_at: '2026-12-14T20:24:19.956Z',
    executed_sha256: '4cca61cd744ceeeb64f33d4037710b47c5823738732e48f81b9596a312b969ec',
    requirement_snapshot_json: JSON.stringify([
      {
        templateId: 'doc_auth',
        title: 'Recurring Payment Authorization',
        version: '2026-11-23.customer-release.v1',
        required: true,
        contentText: signedContent,
      },
    ]),
    pricing_snapshot_json: '{}',
  },
  signatures: [
    {
      id: 'sig_doc_auth',
      signing_request_id: signedPacketRow.id,
      template_id: 'doc_auth',
      title: 'Recurring Payment Authorization',
      template_version: '2026-11-23.customer-release.v1',
      version_label: '2026-11-23.customer-release.v1',
      status: 'signed',
      signer_name: 'Eva',
      signer_email: 'eva@example.test',
      signed_at: '2026-12-14T20:24:19.804Z',
      document_sha256: '63a3bc7b18ab4d831678ef53fc94dceeb03e9a998905cf497a7c4d0a12f1fd6f',
      consent_version: '2026-10-30.esign-consent.v1',
    },
  ],
  audit: [
    {
      action: 'documents.signed',
      entity_type: 'signing_request',
      entity_id: signedPacketRow.id,
      success: 1,
      detail_json: '{"detail":"11/7"}',
      created_at: '2026-12-14T20:24:20.000Z',
    },
  ],
  subject: {
    customerId: 'cust_doc',
    customerName: 'Eva',
    companyName: '',
    teamMemberId: null,
    teamMemberName: '',
    propertyId: 'prop_doc',
    propertyLabel: 'Home',
    propertyAddress: '8801 Pathstone Blvd, 2407, Pensacola, FL, 32526',
  },
  commercial: null,
  ownerEmail: { status: 'completed', attempts: 1, lastError: '' },
};

const customer = {
  id: 'cust_doc',
  first_name: 'Eva',
  last_name: '',
  company_name: '',
  status: 'active',
  source: 'website',
  primary_branch_id: 'branch_pensacola',
  branch_name: 'Pensacola',
  stripe_customer_id: 'cus_doc_reference',
};

const reviewResponse = {
  ok: true,
  customerId: 'cust_doc',
  plans: [
    {
      id: 'rec_doc_plan',
      status: 'active',
      frequency: 'weekly',
      serviceCode: 'residential-cleaning',
      serviceLabel: 'Residential Cleaning',
      ongoingPriceCents: 18000,
      propertyId: 'prop_doc',
      propertyAddress: '8801 Pathstone Blvd, 2407, Pensacola, FL, 32526',
      startDate: '2027-01-01',
      nextVisitDate: '2027-01-01',
      firstChargeDate: '2027-01-01',
    },
  ],
  selectedPlanId: 'rec_doc_plan',
  collectionTiming: 'after_service',
  paymentMethods: [],
  candidates: [
    {
      signingRequestId: 'signreq_doc_ui',
      signatureId: 'sig_doc_auth',
      templateId: 'doc_auth',
      title: 'Recurring Payment Authorization',
      category: 'Customer - Payment Authorization',
      version: '2026-11-23.customer-release.v1',
      signedAt: '2026-12-14T20:24:19.804Z',
      signerName: 'Eva',
      status: 'signed',
      documentSha256: '63a3bc7b18ab4d831678ef53fc94dceeb03e9a998905cf497a7c4d0a12f1fd6f',
      packetName: 'Recurring Residential Packet',
      executedAt: '2026-12-14T20:24:19.956Z',
      executedSha256: '4cca61cd744ceeeb64f33d4037710b47c5823738732e48f81b9596a312b969ec',
      authorizationKind: 'recurring',
      evaluation: {
        ok: false,
        reasons: [
          {
            code: 'maximum_missing',
            field: 'maxAmount',
            message: 'The signed authorization does not state an explicit per-charge maximum.',
          },
          {
            code: 'collection_timing_missing',
            field: 'collectionTiming',
            message: 'The signed authorization does not state an unambiguous collection timing.',
          },
        ],
        requirements: {
          customer: { ok: false, expected: 'Eva', detected: '', excerpt: '' },
          maxAmount: {
            ok: false,
            expected: 'At least $180.00 per charge',
            detected: '',
            excerpt: '',
          },
        },
      },
    },
  ],
};

test('customer workspace signed documents open, preview and download; reconciliation explains the legacy gap without duplicate signatures', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 1000 } });
  const page = await context.newPage();
  const pageErrors = [];
  const paymentPosts = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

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
          name: 'Owner',
          role: 'owner',
          branchId: null,
          permissions: ['*'],
          mfaEnabled: false,
        },
        csrf: 'csrf-doc-test',
      }),
    }),
  );
  await page.route('**/api/admin/overview*', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true, counts: {}, alerts: [], recentLeads: [] }),
    }),
  );
  await page.route('**/api/admin/entitlements?**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true, entitlements: [], history: [] }),
    }),
  );
  await page.route('**/api/admin/customers**', async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === 'POST') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true }),
      });
      return;
    }
    if (url.searchParams.get('id')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          customer,
          contacts: [{ id: 'ct_1', kind: 'email', value: 'eva@example.test', is_primary: 1 }],
          properties: [
            {
              id: 'prop_doc',
              label: 'Home',
              line1: '8801 Pathstone Blvd',
              line2: '2407',
              city: 'Pensacola',
              state: 'FL',
              postal_code: '32526',
              is_primary: 1,
              status: 'active',
            },
          ],
          notes: [],
          leads: [],
          estimates: [],
          appointments: [],
          invoices: [],
          recurringPlans: [
            {
              id: 'rec_doc_plan',
              status: 'active',
              frequency: 'weekly',
              ongoing_price_cents: 18000,
              start_date: '2027-01-01',
              next_visit_date: '2027-01-01',
              property_id: 'prop_doc',
            },
          ],
          quickEstimates: [],
          gifts: [],
          reviewState: null,
          payments: [],
          communications: [],
          jobMedia: [],
          timeline: [],
          commercialProposals: [],
          commercialContracts: [],
          signingRequests: [signedPacketRow],
          automaticPayments: {
            customerId: 'cust_doc',
            enabled: false,
            authorizationStatus: 'unverified',
            paymentMethodStatus: 'missing',
            paymentMethod: null,
            authorization: null,
            scope: null,
            prerequisites: ['verified_authorization_required', 'payment_method_required'],
            ready: false,
            collectionBlockedReason: null,
            lastPayment: null,
            outstandingInvoices: { count: 0, balanceCents: 0 },
            processingPayment: null,
            activeRecurringPlans: [],
            savedCardsEnabled: true,
            offSessionEnabled: true,
            automaticCollectionEnabled: true,
          },
          billingWorkspace: {
            profile: {
              customerId: 'cust_doc',
              billingName: 'Eva',
              billingEmail: 'eva@example.test',
              billingAddress: '8801 Pathstone Blvd, 2407, Pensacola, FL, 32526',
              branchId: 'branch_pensacola',
              branchName: 'Pensacola',
              stripeCustomerId: 'cus_doc_reference',
              financialParty: null,
            },
            paymentMethods: [],
            authorizations: [],
            services: [],
            outstandingInvoices: [],
          },
        }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        customers: [
          {
            id: 'cust_doc',
            first_name: 'Eva',
            last_name: '',
            email: 'eva@example.test',
            phone: '',
            property_count: 1,
            branch_name: 'Pensacola',
            status: 'active',
          },
        ],
        total: 1,
        limit: 25,
        offset: 0,
      }),
    });
  });
  await page.route('**/api/admin/payment-authorizations**', async (route) => {
    const request = route.request();
    if (request.method() === 'POST') {
      const body = request.postDataJSON();
      paymentPosts.push(body);
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true }),
      });
      return;
    }
    const url = new URL(request.url());
    if (url.searchParams.get('view') === 'signed-authorization-review') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(reviewResponse),
      });
      return;
    }
    if (url.searchParams.get('view') === 'stripe-payment-methods') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          reconciliation: {
            customerId: 'cust_doc',
            stripeCustomerId: 'cus_doc_reference',
            stripeConfigured: true,
            checkStatus: 'checked',
            error: '',
            associationMatched: true,
            methods: [],
            previousSuccessfulPayments: [
              {
                id: 'pay_doc_1',
                status: 'succeeded',
                amountCents: 19000,
                serviceCents: 18000,
                tipCents: 1000,
                receivedAt: '2026-12-24T22:51:30.000Z',
              },
            ],
            stripePaymentIntents: [],
          },
        }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true, authorizations: [], automaticPayments: {}, billingWorkspace: {} }),
    });
  });
  await page.route('**/api/admin/documents**', async (route) => {
    const url = new URL(route.request().url());
    const view = url.searchParams.get('view');
    if (view === 'library') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, library: { families: [], drafts: [], totals: {} } }),
      });
      return;
    }
    if (view === 'bundles') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, bundles: [] }),
      });
      return;
    }
    if (view === 'requests') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, requests: [signedPacketRow] }),
      });
      return;
    }
    if (view === 'request') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(detail),
      });
      return;
    }
    if (view === 'signature-document') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          signature: {
            id: 'sig_doc_auth',
            title: 'Recurring Payment Authorization',
            templateVersion: '2026-11-23.customer-release.v1',
            status: 'signed',
            signedAt: '2026-12-14T20:24:19.804Z',
            signerName: 'Eva',
            documentSha256: '63a3bc7b18ab4d831678ef53fc94dceeb03e9a998905cf497a7c4d0a12f1fd6f',
          },
          request: { id: signedPacketRow.id, packetName: signedPacketRow.packet_name, executedAt: signedPacketRow.executed_at },
          contentText: signedContent,
        }),
      });
      return;
    }
    if (view === 'executed') {
      await route.fulfill({
        status: 200,
        contentType: 'application/pdf',
        headers: {
          'Content-Disposition': 'attachment; filename="executed-signreq_doc_ui.pdf"',
        },
        body: Buffer.from('%PDF-1.7\nsynthetic executed pdf fixture\n'),
      });
      return;
    }
    if (view === 'reminder-settings') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, settings: { enabled: false, firstHours: 24, secondHours: 72 } }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true }),
    });
  });

  try {
    await page.goto(BASE + '/admin/', { waitUntil: 'load' });
    await openAdminView(page, 'customers');
    await page.locator('[data-admin-customers]').getByText('Eva').first().waitFor();
    await page.locator('[data-admin-customers] button[data-admin-action="customer-open"]').first().click();
    const customerDetail = page.locator('[data-admin-customer-detail]');
    await customerDetail.locator('[data-customer-tab="billing"]').click();
    await customerDetail.getByText('Executed signed documents').waitFor({ state: 'visible' });

    const reviewPanel = customerDetail.locator('[data-billing-reconciliation="cust_doc"]');
    await reviewPanel.getByRole('button', { name: 'Review signed authorizations' }).click();
    await reviewPanel.getByText('Does not cover current plan').waitFor({ state: 'visible' });
    assert.match((await reviewPanel.innerText()) ?? '', /per-charge maximum/i);
    assert.match((await reviewPanel.innerText()) ?? '', /No new request is created or sent/i);

    await reviewPanel.getByRole('button', { name: 'Prefill revised authorization request' }).click();
    const requestForm = customerDetail.locator('form[data-payment-auth-form]');
    assert.equal(await requestForm.locator('[name="authorizationKind"]').inputValue(), 'recurring');
    assert.equal(await requestForm.locator('[name="frequency"]').inputValue(), 'weekly');
    assert.equal(await requestForm.locator('[name="amount"]').inputValue(), '180.00');
    assert.equal(await requestForm.locator('[name="recurringPlanId"]').inputValue(), 'rec_doc_plan');
    assert.equal(await requestForm.locator('[name="firstChargeDate"]').inputValue(), '2027-01-01');
    assert.equal(await requestForm.locator('[name="maxAmount"]').inputValue(), '');
    assert.equal(await requestForm.locator('[name="expiresAt"]').inputValue(), '');
    assert.equal(paymentPosts.filter((entry) => entry.action === 'create').length, 0);

    await reviewPanel.getByRole('button', { name: 'Inspect Stripe saved cards (read-only)' }).click();
    await reviewPanel.getByText('No eligible reusable saved payment method was found').waitFor({
      state: 'visible',
    });
    assert.match((await reviewPanel.innerText()) ?? '', /Historical payments are evidence of payment only/i);
    assert.equal(
      await reviewPanel.getByRole('button', { name: 'Add payment method (Stripe-hosted)' }).isVisible(),
      true,
    );

    await customerDetail.getByRole('button', { name: 'View signed documents' }).first().click();
    const documentsView = page.locator('[data-admin-view="documents"]:not([hidden])');
    await documentsView.waitFor({ state: 'visible' });
    const requestDetail = page.locator('[data-document-request-detail]');
    await requestDetail.getByRole('heading', { name: 'Recurring Residential Packet' }).waitFor({ state: 'visible' });
    const requestText = (await requestDetail.innerText()) ?? '';
    assert.match(requestText, /Signature and execution audit record/i);
    await requestDetail.getByText('Execution and signature audit trail (1)').click();
    assert.match((await requestDetail.innerText()) ?? '', /documents\.signed/);
    assert.match(requestText, /Preview executed PDF/);
    assert.match(requestText, /Executed copy PDF/);
    assert.match(requestText, /Recurring Payment Authorization/);
    assert.equal(
      await requestDetail.getByRole('button', { name: 'Preview signed document' }).isVisible(),
      true,
    );

    await requestDetail.getByRole('button', { name: 'Preview signed document' }).click();
    const previewDialog = page.locator('[data-admin-packet-preview]');
    await previewDialog.waitFor({ state: 'visible' });
    const previewText = (await previewDialog.innerText()) ?? '';
    assert.match(previewText, /Recurring Payment Authorization/);
    assert.match(previewText, /Signed by Eva/);
    const originalPdfLink = previewDialog.locator('[data-admin-packet-preview-download]');
    assert.match((await originalPdfLink.getAttribute('href')) ?? '', /view=executed.*disposition=attachment/);
    await previewDialog.getByRole('button', { name: 'Close' }).click();
    await previewDialog.waitFor({ state: 'hidden' });

    const [download] = await Promise.all([
      page.waitForEvent('download'),
      requestDetail.getByRole('link', { name: 'Download signed PDF' }).first().click(),
    ]);
    assert.match(download.suggestedFilename(), /\.pdf$/i);
    assert.equal(pageErrors.length, 0, pageErrors.join('\n'));
  } finally {
    await context.close();
  }
});
