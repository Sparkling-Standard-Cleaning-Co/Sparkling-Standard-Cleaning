import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { openAdminView } from './admin-nav.mjs';

const PORT = 4614;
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

const snapshot = [
  {
    templateId: 'doc_core',
    title: 'Core Cleaning Service Terms',
    version: '2026-11-23.customer-release.v1',
    contentText:
      '# Core Cleaning Service Terms\n\nThese are the exact terms issued with this signing request. '.repeat(20),
    required: true,
  },
  {
    templateId: 'doc_commercial',
    title: 'Commercial Cleaning Service Agreement',
    version: '2026-11-23.customer-release.v1',
    contentText:
      '# Commercial Cleaning Service Agreement\n\nThe facility schedule and commercial scope are attached. '.repeat(20),
    required: true,
  },
  {
    templateId: 'doc_keys',
    title: 'Commercial Key Custody and Access Authorization',
    version: '2026-11-23.customer-release.v1',
    contentText: '# Commercial Key Custody and Access Authorization\n\nConditional access terms. '.repeat(20),
    required: true,
    conditionKey: 'access_authorization',
    conditionValue: 'yes',
  },
];

const listRows = [
  {
    id: 'req_pending',
    status: 'pending',
    subject_type: 'customer',
    first_name: 'Pending',
    last_name: 'Prospect',
    packet_name: 'Commercial Packet',
    bundle_code: 'customer.commercial',
    signer_email: 'pending@example.test',
    signed_count: 0,
    awaiting_verification: 0,
    created_at: '2026-12-01T12:00:00.000Z',
  },
  {
    id: 'req_signed',
    status: 'signed',
    subject_type: 'customer',
    first_name: 'Signed',
    last_name: 'Customer',
    packet_name: 'Recurring Residential Packet',
    bundle_code: 'customer.recurring',
    signer_email: 'signed@example.test',
    signed_count: 4,
    awaiting_verification: 0,
    created_at: '2026-11-30T12:00:00.000Z',
  },
  {
    id: 'req_void',
    status: 'void',
    subject_type: 'customer',
    first_name: 'Voided',
    last_name: 'Request',
    packet_name: 'Church / Facility Packet',
    bundle_code: 'customer.church',
    signer_email: 'void@example.test',
    signed_count: 0,
    awaiting_verification: 0,
    created_at: '2026-11-29T12:00:00.000Z',
  },
  {
    id: 'req_employee',
    status: 'partially_signed',
    subject_type: 'employee',
    display_name: 'Employee Onboarding',
    packet_name: 'Employee Onboarding Packet',
    bundle_code: 'employee.onboarding',
    signer_email: 'employee@example.test',
    signed_count: 1,
    awaiting_verification: 1,
    created_at: '2026-11-28T12:00:00.000Z',
  },
  {
    id: 'req_forbidden',
    status: 'pending',
    subject_type: 'customer',
    first_name: 'Forbidden',
    last_name: 'Record',
    packet_name: 'Commercial Packet',
    bundle_code: 'customer.commercial',
    signer_email: 'forbidden@example.test',
    signed_count: 0,
    awaiting_verification: 0,
    created_at: '2026-11-27T12:00:00.000Z',
  },
];

function detailFor(id) {
  const row = listRows.find((entry) => entry.id === id);
  if (!row) return null;
  const isEmployee = row.subject_type === 'employee';
  const signatures = row.signed_count
    ? snapshot.slice(0, row.signed_count).map((item, index) => ({
        id: `sig_${id}_${index}`,
        signing_request_id: id,
        template_id: item.templateId,
        title: item.title,
        template_version: item.version,
        signer_name: isEmployee ? 'Employee Onboarding' : 'Signed Customer',
        signer_email: row.signer_email,
        status: index === row.signed_count - 1 && row.awaiting_verification ? 'awaiting_verification' : 'signed',
        signed_at: '2026-12-01T13:00:00.000Z',
        signed_content_text: item.contentText,
      }))
    : [];
  const executed = row.status === 'signed';
  return {
    ok: true,
    request: {
      id,
      packet_name: row.packet_name,
      bundle_code: row.bundle_code,
      bundle_version: 3,
      status: row.status,
      subject_type: row.subject_type,
      branch_id: 'branch_pensacola',
      customer_id: isEmployee ? null : `cust_${id}`,
      team_member_id: isEmployee ? 'team_employee' : null,
      property_id: isEmployee ? null : 'prop_test',
      signer_email: row.signer_email,
      booking_reference: isEmployee ? '' : `REF-${id}`,
      requirement_snapshot_json: JSON.stringify(snapshot),
      pricing_snapshot_json: isEmployee
        ? '{}'
        : JSON.stringify({ totalCents: 32500, amountDueNowCents: 32500, remainingBalanceCents: 0 }),
      created_at: row.created_at,
      updated_at: row.created_at,
      token_expires_at: '2026-12-20T12:00:00.000Z',
      executed_at: executed ? '2026-12-01T14:00:00.000Z' : null,
      counter_signature_name: executed ? 'Owner' : null,
      counter_signed_at: executed ? '2026-12-01T14:00:00.000Z' : null,
      packet_instructions: 'Review every document before signing.',
    },
    signatures,
    subject: {
      customerId: isEmployee ? null : `cust_${id}`,
      customerName: isEmployee ? '' : `${row.first_name} ${row.last_name}`,
      companyName: '',
      teamMemberId: isEmployee ? 'team_employee' : null,
      teamMemberName: isEmployee ? 'Employee Onboarding' : '',
      propertyId: isEmployee ? null : 'prop_test',
      propertyLabel: isEmployee ? '' : 'Main Facility',
      propertyAddress: isEmployee ? '' : '100 S Baylen St, Pensacola, FL 32502',
    },
    commercial: row.bundle_code === 'customer.commercial'
      ? { proposalId: 'proposal_1', proposalNumber: 'CMP-2026-0001', contractId: null }
      : null,
    ownerEmail: executed
      ? { status: 'completed', attempts: 1, lastError: '' }
      : null,
  };
}

async function openDocuments(page) {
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
  await page.route('**/api/admin/documents**', (route) => {
    const url = new URL(route.request().url());
    const view = url.searchParams.get('view');
    let body = { ok: true };
    if (view === 'library') body.library = { families: [], drafts: [], totals: {} };
    else if (view === 'bundles') body.bundles = [];
    else if (view === 'requests') body.requests = listRows;
    else if (view === 'request') {
      const id = url.searchParams.get('id') ?? '';
      if (id === 'req_forbidden') {
        return route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'forbidden' }) });
      }
      const detail = detailFor(id);
      if (!detail) {
        return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'signing_request_not_found' }) });
      }
      body = detail;
    } else if (view === 'reminder-settings') body.settings = { enabled: false, firstHours: 24, secondHours: 72 };
    else if (view === 'updates') body.updates = [];
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });
  await page.goto(BASE + '/admin/', { waitUntil: 'load' });
  await openAdminView(page, 'documents');
  await page.locator('[data-document-tab="requests"]').first().click();
  await page.locator('[data-document-request-status]').selectOption('');
  await page.locator('[data-admin-documents-requests]').getByText('Pending Prospect').waitFor({ state: 'visible' });
}

async function openRow(page, name) {
  const row = page.locator('[data-admin-documents-requests] tr', { hasText: name });
  await row.locator('button[data-admin-action="document-request-open"]').click();
  await page.locator('[data-document-request-detail]').getByRole('heading').first().waitFor({ state: 'visible' });
}

test('signing request detail loads the real API shape and exposes complete history and preview', async () => {
  const context = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  try {
    await openDocuments(page);
    await openRow(page, 'Pending Prospect');
    const detail = page.locator('[data-document-request-detail]');
    const text = (await detail.innerText()) ?? '';
    assert.doesNotMatch(text, /could not be loaded\. It may have been removed/i);
    assert.match(text, /Commercial Packet/);
    assert.match(text, /Pending Prospect/);
    assert.match(text, /Core Cleaning Service Terms/);
    assert.match(text, /Commercial Cleaning Service Agreement/);
    assert.equal(await detail.getByRole('button', { name: 'Preview included agreements' }).isVisible(), true);
    assert.equal(await detail.getByRole('button', { name: 'Resend' }).isVisible(), true);
    assert.equal(await detail.getByRole('button', { name: 'Revoke' }).isVisible(), true);
    assert.equal(await detail.getByRole('button', { name: 'Open customer' }).isVisible(), true);
    assert.equal(await detail.getByRole('button', { name: 'Open proposal' }).isVisible(), true);
    await detail.getByRole('button', { name: 'Preview included agreements' }).click();
    const dialog = page.locator('[data-admin-packet-preview]');
    await dialog.waitFor({ state: 'visible' });
    const previewText = (await dialog.innerText()) ?? '';
    assert.match(previewText, /Historical signing snapshot/i);
    assert.match(previewText, /Core Cleaning Service Terms/);
    assert.match(previewText, /Conditional: access_authorization = yes/);
    await dialog.getByRole('button', { name: 'Close' }).click();
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(pageErrors.length, 0, pageErrors.join('\n'));
  } finally {
    await context.close();
  }
});

test('completed, voided and employee requests expose the right actions', async () => {
  const context = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const page = await context.newPage();
  try {
    await openDocuments(page);
    await openRow(page, 'Signed Customer');
    let detail = page.locator('[data-document-request-detail]');
    let text = (await detail.innerText()) ?? '';
    assert.match(text, /Executed copy/);
    assert.match(text, /Completed/i);
    assert.equal(await detail.getByRole('button', { name: 'Resend' }).count(), 0);
    assert.equal(await detail.getByRole('button', { name: 'Revoke' }).count(), 0);

    await openRow(page, 'Voided Request');
    detail = page.locator('[data-document-request-detail]');
    text = (await detail.innerText()) ?? '';
    assert.match(text, /Void/i);
    assert.equal(await detail.getByRole('button', { name: 'Resend' }).count(), 0);
    assert.equal(await detail.getByRole('button', { name: 'Revoke' }).count(), 0);

    await openRow(page, 'Employee Onboarding');
    detail = page.locator('[data-document-request-detail]');
    text = (await detail.innerText()) ?? '';
    assert.match(text, /Employee/);
    assert.match(text, /Partially Signed/i);
    assert.equal(await detail.getByRole('button', { name: 'Open customer' }).count(), 0);
  } finally {
    await context.close();
  }
});

test('a permission failure produces a specific recovery message, not a missing-record message', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  try {
    await openDocuments(page);
    await openRow(page, 'Forbidden Record');
    const text = (await page.locator('[data-document-request-detail]').innerText()) ?? '';
    assert.match(text, /does not have access/i);
    assert.doesNotMatch(text, /genuinely was not found/i);
    assert.equal(await page.getByRole('button', { name: 'Try again' }).isVisible(), true);
  } finally {
    await context.close();
  }
});
