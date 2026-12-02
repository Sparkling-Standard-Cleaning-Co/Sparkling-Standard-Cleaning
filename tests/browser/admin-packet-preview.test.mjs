import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';

const PORT = 4593;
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
    } catch {}
    await delay(500);
  }
  throw new Error('preview server did not become ready');
});

after(async () => {
  await browser?.close();
  server?.kill();
});

test('packet Preview opens a real document preview from the Packets workspace', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 1000 } });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  const bundles = [
    {
      id: 'bundle_commercial',
      code: 'customer.commercial',
      name: 'Commercial Packet',
      status: 'active',
      is_system: 0,
      subject_type: 'customer',
      purpose: 'customer',
      packet_type: 'commercial_client',
      approved_document_count: 2,
      document_count: 2,
      required_document_count: 1,
    },
    {
      id: 'packet_first_time',
      code: 'packet.first_time_customer',
      name: 'First-Time Customer Packet',
      status: 'inactive',
      is_system: 1,
      subject_type: 'customer',
      purpose: 'customer',
      packet_type: 'first_time_customer',
      approved_document_count: 0,
      document_count: 0,
      required_document_count: 0,
    },
  ];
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
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === 'POST') {
      const body = JSON.parse(request.postData() || '{}');
      if (body.action === 'preview_packet') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: true,
            preview: {
              bundleId: 'bundle_commercial',
              bundleCode: 'customer.commercial',
              bundleName: 'Commercial Packet',
              bundleVersion: 3,
              instructions: 'Review the commercial scope and access terms.',
              approvedDocumentCount: 2,
              totalDocuments: 2,
              requiredDocuments: 1,
              ready: true,
              missingVariables: [],
              contentProblems: [],
              requirements: [
                {
                  templateId: 'doc_terms',
                  title: 'Core Cleaning Service Terms',
                  version: '2026-11-23.customer-release.v1',
                  contentText: '# Core Cleaning Service Terms\n\nThese approved terms apply to the commercial service.',
                  required: true,
                  conditionApplies: true,
                },
                {
                  templateId: 'doc_keys',
                  title: 'Commercial Key Custody and Access Authorization',
                  version: '2026-11-23.customer-release.v1',
                  contentText: '# Commercial Key Custody and Access Authorization\n\nRequired only when keys are retained.',
                  required: true,
                  conditionKey: 'access_authorization',
                  conditionValue: 'yes',
                  conditionApplies: false,
                },
              ],
            },
          }),
        });
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
    }
    const view = url.searchParams.get('view');
    let body = { ok: true };
    if (view === 'library') body.library = { families: [], drafts: [], totals: {} };
    else if (view === 'bundles') body.bundles = bundles;
    else if (view === 'requests') body.requests = [];
    else if (view === 'reminder-settings') body.settings = { enabled: false, firstHours: 24, secondHours: 72 };
    else if (view === 'updates') body.updates = [];
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });

  try {
    await page.goto(BASE + '/admin/', { waitUntil: 'load' });
    await page.locator('[data-admin-nav="documents"]').click();
    await page.locator('[data-document-tab="packets"]').first().click();
    await page.getByText('Commercial Packet', { exact: true }).first().waitFor({ state: 'visible' });
    await page.locator('[data-admin-documents-bundles] button[data-admin-action="document-packet-preview"]').first().click();
    const dialog = page.locator('[data-admin-packet-preview]');
    await dialog.waitFor({ state: 'visible' });
    const text = (await dialog.textContent()) ?? '';
    assert.match(text, /Commercial Packet/);
    assert.match(text, /Conditional: access_authorization = yes/);
    assert.match(text, /Reusable packet template preview/);
    const frame = page.frameLocator('[data-admin-packet-preview-frame]');
    await frame.getByText('Core Cleaning Service Terms').first().waitFor({ state: 'visible' });
    await page.locator('[data-admin-packet-preview-close]').click();
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(pageErrors.length, 0, pageErrors.join('\n'));
  } finally {
    await context.close();
  }
});
