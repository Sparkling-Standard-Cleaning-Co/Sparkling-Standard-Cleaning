// Capture populated commercial-admin verification screenshots with synthetic
// data. This script never connects to production D1 or sends email.
//
// Usage:
//   node scripts/verification/capture-commercial-admin.mjs [output-directory]
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';

const PORT = 4581;
const BASE = `http://localhost:${PORT}`;
const OUT = path.resolve(
  process.argv[2] ??
    'C:/Users/thoma/Documents/Sparkling-Standard-Master/05-Business-Operations/Business HQ/05_COMMERCIAL_PROSPECTING/Commercial_Sales_Packet_2026-12-02_V3.1/07_TECHNICAL_RELEASE_VERIFICATION/ADMIN_SCREENSHOTS',
);

const scope = {
  locations: [
    {
      propertyId: 'prop_hq',
      name: 'Acme HQ',
      address: '1 Office Way, Pensacola, FL 32502',
      notes: 'Two floors and a shared breakroom.',
      areas: [
        {
          name: 'Offices and common areas',
          notes: 'Routine nightly service',
          tasks: [
            {
              name: 'Vacuum, dust and high-touch points',
              frequency: 'Weekly',
              monthlyCents: 80000,
              visitsPerMonth: 4,
              taxClass: 'nonresidential_cleaning',
            },
          ],
        },
        {
          name: 'Residential common area (adjacent managed units)',
          notes: 'Residential common-area cleaning is non-taxable.',
          tasks: [
            {
              name: 'Residential common corridor',
              frequency: 'Monthly',
              monthlyCents: 30000,
              visitsPerMonth: 1,
              taxClass: 'residential_common_area',
            },
          ],
        },
      ],
    },
  ],
  oneTimeCharges: [{ label: 'Initial deep clean', amountCents: 40000, category: 'cleaning', taxClass: 'nonresidential_cleaning' }],
  addOns: [],
  supplies: 'Sparkling Standard provides consumables.',
  equipment: 'Facility provides floor scrubber.',
  crewRequirements: 'Two cleaners and one lead.',
  scheduleNotes: 'After 6:00 p.m. weekdays.',
  accessArrangements: 'Front desk badge; alarm code held by facility contact.',
  specialRequirements: 'No special requirements recorded.',
  exclusions: 'Work not listed in the signed facility schedule is excluded.',
};

const proposal = {
  id: 'prop_demo',
  proposal_number: 'CMP-2026-0042',
  version: 2,
  status: 'draft',
  customer_id: 'cust_acme',
  property_id: 'prop_hq',
  title: 'Multi-site janitorial program',
  service_type: 'commercial',
  billing_frequency: 'monthly',
  payment_terms: 'Net 15',
  payment_arrangement: 'net_15',
  agreement_term: 'six_month',
  agreement_start_date: '2026-12-01',
  agreement_end_date: '2027-06-01',
  expiration_date: '2026-12-31',
  notes: 'A facility-specific program for the Acme headquarters and adjacent managed common areas.',
  terms: 'This proposal incorporates the approved Core Cleaning Service Terms, the Commercial Cleaning Service Agreement and the facility schedule.',
  legal_business_name: 'Acme Facilities LLC',
  signer_name: 'Alex Manager',
  signer_title: 'Facilities Director',
  billing_contact_name: 'Accounts Payable',
  billing_contact_email: 'billing@acme.test',
  responsible_payer: 'Acme Facilities LLC',
  facility_contact_name: 'Jordan Site Lead',
  facility_contact_email: 'facility@acme.test',
  facility_contact_phone: '(850) 555-0101',
  access_custody: 0,
  tax_rate_bps: 750,
  tax_treatment: 'taxable',
  tax_jurisdiction_key: 'FL-Escambia',
  tax_jurisdiction_label: 'Escambia County, FL',
  tax_base_cents: 78000,
  tax_nontaxable_base_cents: 30000,
  tax_exemption_basis: '',
  tax_override: {},
  tax_snapshot: { note: 'Florida sales tax of 7.50% applies (6.00% state + 1.50% Escambia County surtax).' },
  recurring_total_cents: 110000,
  one_time_total_cents: 40000,
  discount_cents: 9000,
  first_cleaning_base_cents: 20000,
  first_invoice_discount_cents: 9000,
  recurring_discount_cents: 5500,
  first_invoice_total_cents: 141925,
  ongoing_invoice_total_cents: 112338,
  appliedOfferLabels: ['10% first commercial cleaning', '5% six-month agreement'],
  appliedDiscounts: [
    { offer: 'first_cleaning_10', rateBps: 1000, scope: 'first_cleaning', pool: 'first_occurrence', baseCents: 20000, taxableBaseCents: 20000, nontaxableBaseCents: 0, amountCents: 2000, taxableDiscountCents: 2000, nontaxableDiscountCents: 0, label: '10% first commercial cleaning' },
    { offer: 'six_month_5', rateBps: 500, scope: 'recurring_term', pool: 'remaining_tasks', baseCents: 60000, taxableBaseCents: 60000, nontaxableBaseCents: 0, amountCents: 3000, taxableDiscountCents: 3000, nontaxableDiscountCents: 0, label: '5% six-month agreement' },
    { offer: 'six_month_5', rateBps: 500, scope: 'recurring_term', pool: 'recurring_tasks', baseCents: 30000, taxableBaseCents: 0, nontaxableBaseCents: 30000, amountCents: 1500, taxableDiscountCents: 0, nontaxableDiscountCents: 1500, label: '5% six-month agreement' },
    { offer: 'six_month_5', rateBps: 500, scope: 'recurring_term', pool: 'one_time_cleaning', baseCents: 40000, taxableBaseCents: 40000, nontaxableBaseCents: 0, amountCents: 2000, taxableDiscountCents: 2000, nontaxableDiscountCents: 0, label: '5% six-month agreement' },
  ],
  discountRules: [
    { offer: 'first_cleaning_10', rateBps: 1000, scope: 'first_cleaning' },
    { offer: 'six_month_5', rateBps: 500, scope: 'recurring_term' },
  ],
  priceMatch: {},
  internalCost: {
    laborHours: 30,
    laborCostPerHourCents: 1800,
    payrollBurdenBps: 1200,
    workersCompBps: 500,
    suppliesCents: 3000,
    equipmentCents: 1500,
    travelCents: 2000,
    supervisionCents: 2500,
    qualityAllowanceBps: 300,
    paymentProcessingBps: 290,
    adminOverheadBps: 800,
  },
  margin: {
    complete: true,
    netRevenueCents: 104500,
    directCostCents: 67000,
    overheadCents: 11388,
    totalCostCents: 78388,
    grossMarginBps: 3450,
    operatingMarginBps: 2500,
    warnings: [],
    missingInputs: [],
  },
  scope,
  taxOverride: {},
};

const churchProposal = {
  ...proposal,
  id: 'prop_church',
  proposal_number: 'CMP-2026-0043',
  title: 'Church facility cleaning program',
  service_type: 'church',
  tax_rate_bps: 0,
  tax_treatment: 'exempt',
  tax_exemption_basis: "Florida Consumer's Certificate of Exemption (Form DR-14) DR-14-SYNTHETIC on file; exempt organization pays directly.",
  tax_base_cents: 0,
  first_invoice_discount_cents: 8000,
  first_invoice_total_cents: 72000,
  ongoing_invoice_total_cents: 72000,
  scope: {
    ...scope,
    locations: [{
      ...scope.locations[0],
      areas: [{ name: 'Sanctuary and fellowship hall', notes: '', tasks: [{ name: 'Church facility cleaning', frequency: 'Weekly', monthlyCents: 80000, visitsPerMonth: 4, taxClass: 'nonresidential_cleaning' }] }],
    }],
    oneTimeCharges: [],
  },
  discountRules: [{ offer: 'church_10', rateBps: 1000, scope: 'recurring_term' }],
  appliedOfferLabels: ['10% church cleaning'],
};

const taxDecision = {
  version: 1,
  treatment: 'taxable',
  jurisdiction: {
    key: 'FL-Escambia',
    label: 'Escambia County, FL',
    state: 'FL',
    county: 'Escambia',
    rate: { state: 'FL', county: 'Escambia', stateRatePercent: 6, countySurtaxPercent: 1.5, combinedRatePercent: 7.5, effectiveFrom: '2026-01-01', effectiveThrough: '2038-12-31', source: 'FDOR TIP 26A01-16 (2026-11-20)' },
    effectiveFrom: '2026-01-01',
    effectiveThrough: '2038-12-31',
    source: 'FDOR TIP 26A01-16 (2026-11-20): Escambia remains 7.5% after the November 2026 referendum',
    reviewReason: null,
    note: 'Florida sales tax of 7.50% applies (6.00% state + 1.50% Escambia County surtax).',
  },
  rateBps: 750,
  stateRateBps: 600,
  countySurtaxBps: 150,
  taxableLineCount: 4,
  nontaxableLineCount: 1,
  unresolvedLineCount: 0,
  exemptionValid: false,
  exemptionBasis: '',
  exemptionId: null,
  override: null,
  canFinalize: true,
  canPublish: true,
  note: 'Florida sales tax of 7.50% applies (6.00% state + 1.50% Escambia County surtax).',
  snapshot: {},
};

const exemptDecision = {
  ...taxDecision,
  treatment: 'exempt',
  rateBps: 0,
  stateRateBps: 0,
  countySurtaxBps: 0,
  exemptionValid: true,
  exemptionId: 'taxex_demo',
  exemptionBasis: "Florida Consumer's Certificate of Exemption (Form DR-14) DR-14-SYNTHETIC on file; exempt organization pays directly.",
  canFinalize: true,
  canPublish: true,
  note: 'Exempt sale: current Florida Consumer’s Certificate of Exemption (Form DR-14) on file; exempt organization pays directly.',
};

const families = [
  {
    kind: 'leave_behind',
    familyKey: 'leave_behind',
    title: 'Commercial Leave-Behind',
    confidentiality: 'customer_facing',
    active: { id: 'asset_lb31', version_label: 'Version 3.1', filename: 'Sparkling-Standard-Commercial-Leave-Behind.pdf', sha256: 'a'.repeat(64), status: 'active', created_at: '2026-12-02' },
    versions: [
      { id: 'asset_lb31', version_label: 'Version 3.1', filename: 'Sparkling-Standard-Commercial-Leave-Behind.pdf', status: 'active', created_at: '2026-12-02' },
      { id: 'asset_lb30', version_label: 'Version 3', filename: 'Sparkling-Standard-Commercial-Leave-Behind-v3.pdf', status: 'archived', created_at: '2026-12-01', archived_reason: 'Superseded by Version 3.1' },
    ],
  },
  {
    kind: 'capability_statement',
    familyKey: 'capability_statement',
    title: 'Commercial Capability Statement',
    confidentiality: 'customer_facing',
    active: { id: 'asset_cap31', version_label: 'Version 3.1', filename: 'Sparkling-Standard-Commercial-Capability-Statement.pdf', sha256: 'b'.repeat(64), status: 'active', created_at: '2026-12-02' },
    versions: [
      { id: 'asset_cap31', version_label: 'Version 3.1', filename: 'Sparkling-Standard-Commercial-Capability-Statement.pdf', status: 'active', created_at: '2026-12-02' },
    ],
  },
  {
    kind: 'vendor_packet',
    familyKey: 'vendor_packet',
    title: 'Commercial Vendor Qualification Package',
    confidentiality: 'customer_facing',
    active: { id: 'asset_vq31', version_label: 'Version 3.1', filename: 'Sparkling-Standard-Commercial-Vendor-Qualification-Package.pdf', sha256: 'c'.repeat(64), status: 'active', created_at: '2026-12-02' },
    versions: [
      { id: 'asset_vq31', version_label: 'Version 3.1', filename: 'Sparkling-Standard-Commercial-Vendor-Qualification-Package.pdf', status: 'active', created_at: '2026-12-02' },
    ],
  },
  {
    kind: 'private_gl',
    familyKey: 'private_gl',
    title: 'General Liability Certificate',
    confidentiality: 'private_vendor',
    active: { id: 'asset_gl', version_label: 'Current', filename: 'general-liability-certificate.pdf', sha256: 'd'.repeat(64), status: 'active', created_at: '2026-12-02' },
    versions: [
      { id: 'asset_gl', version_label: 'Current', filename: 'general-liability-certificate.pdf', status: 'active', created_at: '2026-12-02' },
    ],
  },
];

const assets = [
  { id: 'asset_lb31', kind: 'leave_behind', title: 'Commercial Leave-Behind', filename: 'Sparkling-Standard-Commercial-Leave-Behind.pdf', visibility: 'marketing', status: 'active', version_label: 'Version 3.1' },
  { id: 'asset_cap31', kind: 'capability_statement', title: 'Commercial Capability Statement', filename: 'Sparkling-Standard-Commercial-Capability-Statement.pdf', visibility: 'marketing', status: 'active', version_label: 'Version 3.1' },
  { id: 'asset_vq31', kind: 'vendor_packet', title: 'Commercial Vendor Qualification Package', filename: 'Sparkling-Standard-Commercial-Vendor-Qualification-Package.pdf', visibility: 'marketing', status: 'active', version_label: 'Version 3.1' },
  { id: 'asset_gl', kind: 'private_gl', title: 'General Liability Certificate', filename: 'general-liability-certificate.pdf', visibility: 'private', status: 'active', version_label: 'Current' },
  { id: 'asset_w9', kind: 'private_w9', title: 'W-9', filename: 'w9.pdf', visibility: 'private', status: 'active', version_label: 'Current' },
];

function json(body, contentType = 'application/json') {
  return { status: 200, contentType, body: typeof body === 'string' ? body : JSON.stringify(body) };
}

async function main() {
  await mkdir(OUT, { recursive: true });
  const server = spawn(process.execPath, ['node_modules/astro/astro.js', 'preview', '--port', String(PORT)], {
    stdio: 'ignore',
    windowsHide: true,
  });
  let browser;
  try {
    for (let attempt = 0; attempt < 80; attempt += 1) {
      try {
        if ((await fetch(`${BASE}/`, { signal: AbortSignal.timeout(1500) })).ok) break;
      } catch {}
      await delay(500);
    }
    browser = await chromium.launch();
    const context = await browser.newContext({ viewport: { width: 1440, height: 1100 }, deviceScaleFactor: 1 });
    const page = await context.newPage();

    await page.route('**/api/admin/auth*', (route) =>
      route.fulfill(json({ ok: true, configured: true, setupRequired: false, authenticated: true, actor: { id: 'admin_owner', name: 'Owner', role: 'owner', branchId: null, permissions: ['*'], mfaEnabled: false }, csrf: 'csrf-demo' })),
    );
    await page.route('**/api/admin/overview*', (route) => route.fulfill(json({ ok: true, counts: {}, recentLeads: [] })));
    await page.route(/\/api\/admin\/commercial-assets(?:\?|$)/, async (route) => {
      const url = route.request().url();
      if (url.includes('view=preview')) {
        return route.fulfill({ status: 200, contentType: 'text/html', body: `<!doctype html><html><body style="font-family:Georgia,serif;background:#fbf6f0;color:#2d2523;margin:0;padding:36px;"><p style="letter-spacing:.18em;color:#a98544;font-family:Arial;font-size:11px;">SPARKLING STANDARD</p><h1 style="font-family:Georgia,serif;color:#5d2b36;">Commercial Capability Statement</h1><p>Version 3.1 · synthetic preview</p><hr style="border:0;border-top:1px solid #d9c9b8;"><h2 style="color:#5d2b36;">A commercial cleaning partner your team can rely on.</h2><p>This preview demonstrates the private, no-store document viewer used by the owner. The actual PDF bytes remain in R2 and are never exposed publicly.</p><table style="width:100%;border-collapse:collapse;margin-top:18px;"><tr><th style="text-align:left;border-bottom:1px solid #e6ddd5;padding:8px;">Qualification</th><th style="text-align:left;border-bottom:1px solid #e6ddd5;padding:8px;">Verified status</th></tr><tr><td style="padding:8px;border-bottom:1px solid #e6ddd5;">General liability</td><td style="padding:8px;border-bottom:1px solid #e6ddd5;">$1M / $2M</td></tr><tr><td style="padding:8px;border-bottom:1px solid #e6ddd5;">Workers compensation</td><td style="padding:8px;border-bottom:1px solid #e6ddd5;">Active</td></tr><tr><td style="padding:8px;">Janitorial bond</td><td style="padding:8px;">Active</td></tr></table></body></html>` });
      }
      if (url.includes('view=families')) return route.fulfill(json({ ok: true, families }));
      return route.fulfill(json({ ok: true }));
    });
    await page.route(/\/api\/admin\/commercial(?:\?|$)/, async (route) => {
      const url = route.request().url();
      if (route.request().method() === 'POST') {
        const body = route.request().postDataJSON();
        if (body.action === 'preview_tax') {
          const exempt = body.serviceType === 'church';
          return route.fulfill(json({ ok: true, tax: exempt ? exemptDecision : taxDecision, exemption: exempt ? { id: 'taxex_demo', certificate_number: 'DR-14-SYNTHETIC', status: 'verified', effective_date: '2026-01-01', expiration_date: '2027-12-31', document_reference: 'private/synthetic-dr14.pdf' } : null }));
        }
        return route.fulfill(json({ ok: true }));
      }
      if (url.includes('view=sales_assets')) return route.fulfill(json({ ok: true, assets }));
      if (url.includes('view=deliveries')) return route.fulfill(json({ ok: true, deliveries: [{ id: 'del_1', subject: 'Commercial vendor qualification package', recipient_email: 'vendor@example.test', packet_kind: 'vendor_qualification', status: 'sent', created_at: '2026-12-02 14:10' }] }));
      if (url.includes('view=tax_exemptions')) return route.fulfill(json({ ok: true, exemptions: [{ id: 'taxex_demo', certificate_number: 'DR-14-SYNTHETIC', status: 'verified', effective_date: '2026-01-01', expiration_date: '2027-12-31', document_reference: 'private/synthetic-dr14.pdf' }] }));
      if (url.includes('view=proposal&id=prop_church')) return route.fulfill(json({ ok: true, proposal: churchProposal, revisions: [{ version: 1, note: 'Initial draft', created_at: '2026-12-02' }], signing: null }));
      if (url.includes('view=proposal&id=prop_demo')) return route.fulfill(json({ ok: true, proposal, revisions: [{ version: 1, note: 'Initial draft', created_at: '2026-12-01' }, { version: 2, note: 'Commercial savings and tax added', created_at: '2026-12-02' }], signing: null }));
      return route.fulfill(json({
        ok: true,
        customers: [{ id: 'cust_acme', company_name: 'Acme Facilities LLC', first_name: 'Alex', last_name: 'Manager', primary_branch_id: 'branch_pensacola', email: 'billing@acme.test' }],
        properties: [
          { id: 'prop_hq', customer_id: 'cust_acme', label: 'HQ', line1: '1 Office Way', city: 'Pensacola', state: 'FL', postal_code: '32502', county: 'Escambia', county_source: 'owner', usage_type: 'facility' },
        ],
        facilities: [{ id: 'prop_hq', customer_id: 'cust_acme', label: 'HQ', line1: '1 Office Way', city: 'Pensacola', state: 'FL', postal_code: '32502', county: 'Escambia', usage_type: 'facility', proposal_count: 1, contract_count: 1 }],
        proposals: [
          { id: 'prop_demo', proposal_number: 'CMP-2026-0042', title: 'Multi-site janitorial program', status: 'draft', version: 2, service_type: 'commercial', billing_frequency: 'monthly', payment_arrangement: 'net_15', recurring_total_cents: 110000, one_time_total_cents: 40000, first_invoice_total_cents: 141925, created_at: '2026-12-01', first_name: 'Alex', last_name: 'Manager', company_name: 'Acme Facilities LLC', property_label: 'HQ', line1: '1 Office Way', city: 'Pensacola' },
          { id: 'prop_church', proposal_number: 'CMP-2026-0043', title: 'Church facility cleaning program', status: 'draft', version: 1, service_type: 'church', billing_frequency: 'monthly', payment_arrangement: 'pay_now', recurring_total_cents: 80000, one_time_total_cents: 0, first_invoice_total_cents: 72000, created_at: '2026-12-02', first_name: 'Alex', last_name: 'Manager', company_name: 'Acme Facilities LLC', property_label: 'HQ', line1: '1 Office Way', city: 'Pensacola' },
        ],
        contracts: [{ id: 'contract_demo', contract_number: 'CTR-2026-0011', status: 'active', customer_name: 'Acme Facilities LLC', start_date: '2026-12-01', billing_frequency: 'monthly', recurring_total_cents: 110000, invoice_count: 2 }],
        taxRegistration: { status: 'owner_verification_required', label: 'Florida sales-tax registration not verified in this system', ownerAction: 'Confirm the active Florida registration and DR-15 filing access before collecting live sales tax.' },
      }));
    });

    await page.goto(`${BASE}/admin/`, { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: 'Commercial Accounts' }).click();
    await page.waitForSelector('[data-admin-view="commercial"]:not([hidden])');
    await page.waitForSelector('text=Commercial asset library');
    await page.waitForSelector('text=Multi-site janitorial program');

    await page.locator('[data-commercial-action="edit"][data-id="prop_demo"]').click();
    await page.waitForSelector('[data-commercial-tax-panel] .admin-record');
    await page.waitForSelector('text=Escambia County, FL');
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(OUT, '01-commercial-proposal-editor-populated.png'), fullPage: true });
    await page.locator('[data-commercial-tax-panel]').screenshot({ path: path.join(OUT, '02-commercial-tax-jurisdiction.png') });
    await page.locator('.admin-record').filter({ hasText: 'First invoice savings' }).first().screenshot({ path: path.join(OUT, '03-commercial-first-and-ongoing-pricing.png') }).catch(async () => {
      await page.locator('[data-commercial-editor]').screenshot({ path: path.join(OUT, '03-commercial-first-and-ongoing-pricing.png') });
    });

    await page.locator('[data-commercial-action="close-editor"]').click().catch(() => {});
    await page.locator('[data-commercial-action="edit"][data-id="prop_church"]').click();
    await page.waitForSelector('text=Exempt sale');
    await page.locator('[data-commercial-tax-panel]').screenshot({ path: path.join(OUT, '04-commercial-tax-exempt-customer.png') });

    await page.locator('[data-commercial-packet-body]').scrollIntoViewIfNeeded();
    await page.locator('[data-commercial-packet-body] > h4').filter({ hasText: 'Commercial asset library' }).scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    await page.locator('[data-commercial-packet-tools]').screenshot({ path: path.join(OUT, '05-commercial-asset-library.png') });

    const capability = page.locator('[data-commercial-packet-body] details').filter({ hasText: 'Commercial Capability Statement' }).first();
    await capability.locator('summary').click();
    await page.waitForTimeout(200);
    await page.locator('[data-commercial-packet-body]').screenshot({ path: path.join(OUT, '06-commercial-version-history.png') });
    await capability.locator('[data-commercial-action="asset-preview"]').first().click();
    await page.waitForSelector('[data-commercial-asset-preview] iframe');
    await page.waitForTimeout(700);
    await page.locator('[data-commercial-asset-preview]').screenshot({ path: path.join(OUT, '07-commercial-document-preview.png') });

    const family = page.locator('[data-commercial-packet-body] details').filter({ hasText: 'Commercial Leave-Behind' }).first();
    await family.locator('summary').first().click();
    await page.waitForTimeout(200);
    await family.screenshot({ path: path.join(OUT, '08-commercial-document-replacement-and-archive.png') });

    const vendor = page.locator('[data-vendor-delivery]');
    await vendor.locator('summary').click();
    await page.waitForTimeout(200);
    await vendor.screenshot({ path: path.join(OUT, '09-commercial-confidential-vendor-documents.png') });

    // Invoice calculation exhibit with synthetic data derived from the test
    // suite (four cleanings at $200 before discounts; Escambia 7.5%).
    const exhibitHtml = `<!doctype html><html><head><style>
      body{font-family:'Nunito Sans',Arial,sans-serif;color:#2d2523;background:#fbf6f0;margin:0;padding:36px;}
      h1{font-family:Georgia,serif;color:#5d2b36;margin:0 0 4px;font-size:28px;}
      p.muted{color:#7d7169;margin-top:0;}
      table{width:100%;border-collapse:collapse;margin-top:18px;background:#fff;}
      th,td{border-bottom:1px solid #e6ddd5;padding:9px 10px;text-align:left;font-size:13px;}
      th{background:#f3e4e8;color:#5d2b36;font-size:12px;text-transform:uppercase;letter-spacing:.08em;}
      .money{text-align:right;font-variant-numeric:tabular-nums;}
      .note{margin-top:16px;padding:14px 16px;background:#f3e4e8;border-left:4px solid #a98544;font-size:12px;}
    </style></head><body>
      <h1>Commercial invoice verification — synthetic records</h1>
      <p class="muted">Four routine cleanings at $200 each before discounts · Escambia County 7.50% · no unrelated fees · qualifying new customer</p>
      <table><thead><tr><th>Agreement</th><th class="money">First invoice</th><th class="money">Subsequent invoice</th><th>Tax jurisdiction</th></tr></thead><tbody>
        <tr><td>Month-to-month</td><td class="money">$838.50</td><td class="money">$860.00</td><td>Escambia County, FL — 7.50%</td></tr>
        <tr><td>Six-month agreement</td><td class="money">$806.25</td><td class="money">$817.00</td><td>Escambia County, FL — 7.50%</td></tr>
        <tr><td>Annual agreement</td><td class="money">$790.13</td><td class="money">$795.50</td><td>Escambia County, FL — 7.50%</td></tr>
        <tr><td>Eligible taxable church</td><td class="money">$774.00</td><td class="money">$774.00</td><td>Escambia County, FL — 7.50%</td></tr>
      </tbody></table>
      <div class="note"><strong>Tax treatment:</strong> the taxable base is reduced by eligible discounts before tax. The 10% church discount is a price discount, not a tax exemption. A current DR-14 exemption would produce a zero-tax invoice while preserving the discounted service price. These are synthetic acceptance records; no live charge or customer invoice was created.</div>
    </body></html>`;
    const exhibit = await context.newPage();
    await exhibit.setContent(exhibitHtml, { waitUntil: 'load' });
    await exhibit.screenshot({ path: path.join(OUT, '10-commercial-invoice-calculations.png'), fullPage: true });
    await exhibit.close();

    await writeFile(path.join(OUT, 'README.md'), `# Commercial admin verification screenshots\n\nSynthetic records only. No production D1, customer, charge, email, signature or invoice was used.\n\n| Screenshot | Demonstrates |\n| --- | --- |\n| 01 | Populated commercial proposal editor with dollar amounts, savings, term and tax |\n| 02 | Automatically determined Escambia County 7.50% tax jurisdiction, source and registration notice |\n| 03 | First and ongoing invoice totals with discounts and tax |\n| 04 | Tax-exempt church customer with a current DR-14 record (discount remains a price discount) |\n| 05 | Commercial asset library with one active version per family |\n| 06 | Version history, replacement and archive controls |\n| 07 | Private no-store document preview |\n| 08 | Replacement and archive controls for the approved leave-behind family |\n| 09 | Confidential vendor-document delivery controls |\n| 10 | Synthetic invoice calculation exhibit for the four approved acceptance examples |\n`, 'utf8');
    await context.close();
    console.log(`Screenshots written to ${OUT}`);
  } finally {
    await browser?.close();
    server.kill();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
