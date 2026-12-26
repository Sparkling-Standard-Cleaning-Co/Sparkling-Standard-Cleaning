import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { openAdminView } from './admin-nav.mjs';

const PORT = 4613;
const BASE = `http://localhost:${PORT}`;
const LONG_BODY = Array.from(
  { length: 24 },
  (_, index) =>
    `Paragraph ${index + 1}. Sparkling Standard confirms the facility scope, schedule, access rules, supplies and exclusions in writing before service begins. This paragraph intentionally exercises a realistic multi-page agreement reading experience.`,
).join('\n\n');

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
    approved_document_count: 4,
    document_count: 4,
    required_document_count: 2,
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

const preview = {
  bundleId: 'bundle_commercial',
  bundleCode: 'customer.commercial',
  bundleName: 'Commercial Packet',
  bundleVersion: 3,
  instructions: 'Review the commercial scope, access and signature terms before sending.',
  approvedDocumentCount: 4,
  totalDocuments: 4,
  requiredDocuments: 2,
  ready: true,
  missingVariables: [],
  contentProblems: [],
  requirements: [
    {
      templateId: 'doc_terms',
      title: 'Core Cleaning Service Terms',
      version: '2026-11-23.customer-release.v1',
      contentText: `# Core Cleaning Service Terms\n\n${LONG_BODY}`,
      required: true,
      conditionApplies: true,
    },
    {
      templateId: 'doc_commercial',
      title: 'Commercial Cleaning Service Agreement',
      version: '2026-11-23.customer-release.v1',
      contentText: `# Commercial Cleaning Service Agreement\n\n${LONG_BODY}\n\n| Area | Frequency |\n| --- | --- |\n| Offices | Weekly |\n| Restrooms | Daily |`,
      required: true,
      conditionApplies: true,
    },
    {
      templateId: 'doc_keys',
      title: 'Commercial Key Custody and Access Authorization',
      version: '2026-11-23.customer-release.v1',
      contentText: `# Commercial Key Custody and Access Authorization\n\n${LONG_BODY}`,
      required: true,
      conditionKey: 'access_authorization',
      conditionValue: 'yes',
      conditionApplies: false,
    },
    {
      templateId: 'doc_photo',
      title: 'Customer Photo and Marketing Consent',
      version: '2026-11-23.customer-release.v1',
      contentText: `# Customer Photo and Marketing Consent\n\n${LONG_BODY}`,
      required: false,
      conditionApplies: true,
    },
  ],
};

async function openAdminPreview(page) {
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
          body: JSON.stringify({ ok: true, preview }),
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
  await page.goto(BASE + '/admin/', { waitUntil: 'load' });
  const menuToggle = page.locator('[data-admin-menu-toggle]');
  if (await menuToggle.isVisible()) await menuToggle.click();
  await openAdminView(page, 'documents');
  await page.locator('[data-document-tab="packets"]').first().click();
  await page.getByText('Commercial Packet', { exact: true }).first().waitFor({ state: 'visible' });
  await page.locator('[data-admin-documents-bundles] button[data-admin-action="document-packet-preview"]').first().click();
  const dialog = page.locator('[data-admin-packet-preview]');
  await dialog.waitFor({ state: 'visible' });
  return dialog;
}

async function iframeMetrics(page) {
  const handle = await page.locator('[data-admin-packet-preview-frame]').elementHandle();
  const frame = await handle.contentFrame();
  assert.ok(frame, 'document frame is available');
  return frame.evaluate(() => ({
    innerWidth: window.innerWidth,
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
    bodyScrollWidth: document.body.scrollWidth,
    textLength: document.body.innerText.length,
  }));
}

test('desktop packet preview uses a wide readable review workspace', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  try {
    const dialog = await openAdminPreview(page);
    const dialogBox = await dialog.boundingBox();
    assert.ok(dialogBox, 'dialog has a bounding box');
    assert.ok(dialogBox.width >= 1280 * 0.9, `dialog uses at least 90% width (${dialogBox.width})`);
    assert.ok(dialogBox.height >= 900 * 0.88, `dialog uses at least 88% height (${dialogBox.height})`);
    const navBox = await page.locator('[data-admin-packet-preview-nav]').boundingBox();
    const frameBox = await page.locator('[data-admin-packet-preview-frame]').boundingBox();
    assert.ok(navBox && frameBox, 'navigation and document are visible');
    assert.ok(frameBox.width > dialogBox.width * 0.62, `document receives the majority of the workspace (${frameBox.width}/${dialogBox.width})`);
    assert.equal(await page.locator('[data-admin-packet-preview-selector-toggle]').isVisible(), false);
    assert.match((await page.locator('[data-admin-packet-preview-list]').innerText()) ?? '', /Conditional: access_authorization = yes/);
    assert.match((await page.locator('[data-admin-packet-preview-list]').innerText()) ?? '', /Required/);
    const frame = page.frameLocator('[data-admin-packet-preview-frame]');
    await frame.getByText('Core Cleaning Service Terms').first().waitFor({ state: 'visible' });
    const metrics = await iframeMetrics(page);
    assert.ok(metrics.textLength > 1000, 'multi-page content is present');
    assert.ok(metrics.scrollWidth <= metrics.clientWidth + 1, 'no horizontal overflow in the document frame');
    await page.locator('[data-admin-packet-preview-next]').click();
    await page.waitForFunction(() =>
      (document.querySelector('[data-admin-packet-preview-position]')?.textContent ?? '').includes('Document 2 of 4'),
    );
    assert.match((await page.locator('[data-admin-packet-preview-doc-status]').innerText()) ?? '', /Commercial Cleaning Service Agreement/);
    assert.equal(await page.locator('[data-admin-packet-preview-download]').getAttribute('href'), '/api/admin/documents?view=template-download&id=doc_commercial');
    await page.locator('[data-admin-packet-preview-zoom]').selectOption('1.25');
    const zoomed = await iframeMetrics(page);
    assert.ok(zoomed.scrollWidth >= metrics.scrollWidth, 'zoom remains usable');
    const frameHandle = await page.locator('[data-admin-packet-preview-frame]').elementHandle();
    const frameObject = await frameHandle.contentFrame();
    await frameObject.evaluate(() => {
      window.__ssPreviewPrinted = false;
      window.print = () => {
        window.__ssPreviewPrinted = true;
      };
    });
    await page.locator('[data-admin-packet-preview-print]').click();
    assert.equal(await frameObject.evaluate(() => window.__ssPreviewPrinted === true), true);
    await page.locator('[data-admin-packet-preview-close]').click();
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(pageErrors.length, 0, pageErrors.join('\n'));
  } finally {
    await context.close();
  }
});

test('mobile packet preview is full-screen with a collapsible document selector', async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  try {
    const dialog = await openAdminPreview(page);
    const box = await dialog.boundingBox();
    assert.ok(box, 'dialog has a bounding box');
    assert.ok(box.width >= 389 && box.height >= 843, 'dialog fills the phone viewport');
    const toggle = page.locator('[data-admin-packet-preview-selector-toggle]');
    const nav = page.locator('[data-admin-packet-preview-nav]');
    assert.equal(await toggle.isVisible(), true);
    assert.equal(await nav.isVisible(), false);
    await toggle.click();
    await page.waitForFunction(() =>
      document.querySelector('[data-admin-packet-preview-nav]')?.classList.contains('is-open') === true,
    );
    assert.equal(await nav.isVisible(), true);
    await page.locator('[data-admin-packet-preview-jump="2"]').click();
    await page.waitForFunction(() =>
      (document.querySelector('[data-admin-packet-preview-position]')?.textContent ?? '').includes('Document 3 of 4'),
    );
    assert.equal(await nav.isVisible(), false);
    const metrics = await iframeMetrics(page);
    assert.ok(metrics.scrollWidth <= metrics.clientWidth + 1, `mobile document has no horizontal overflow (${metrics.scrollWidth}/${metrics.clientWidth})`);
    assert.ok(metrics.textLength > 1000, 'mobile preview renders the document');
    assert.equal(await page.locator('[data-admin-packet-preview-close]').isVisible(), true);
    assert.equal(await page.locator('[data-admin-packet-preview-print]').isVisible(), true);
    await page.locator('[data-admin-packet-preview-close]').click();
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(pageErrors.length, 0, pageErrors.join('\n'));
  } finally {
    await context.close();
  }
});
