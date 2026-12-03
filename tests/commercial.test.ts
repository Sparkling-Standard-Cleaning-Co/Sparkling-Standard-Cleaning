import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import type { D1Database, D1PreparedStatement, D1Result } from '../src/lib/admin/d1.ts';
import type { AdminActor } from '../src/lib/admin/operations.ts';
import {
  activeRequirements,
  evaluateDocumentGate,
} from '../src/lib/documents/service.ts';
import { buildFacilityScheduleHtml } from '../src/lib/commercial/facility-schedule.ts';
import { previewCommercialPacket } from '../src/lib/commercial/delivery.ts';
import {
  addPropertyContact,
  addWalkthrough,
  calculateProposalTotals,
  createCommercialContract,
  saveCommercialPriceMatch,
  listCommercialPriceMatches,
  approveCommercialInvoiceArrangement,
  saveCommercialTaxExemption,
  createCommercialProposal,
  generateContractInvoice,
  getCommercialProposal,
  publishCommercialProposal,
  sendCommercialProposal,
  syncProposalSigningStatus,
  updateCommercialProposal,
} from '../src/lib/commercial/service.ts';
import {
  approveCommercialSchedule,
  previewCommercialSchedule,
  setCommercialScheduleStatus,
} from '../src/lib/commercial/scheduling.ts';
import { zonedTimeToUtc } from '../src/lib/booking/time.ts';

class SqlStatement implements D1PreparedStatement {
  private values: unknown[] = [];
  private readonly db: DatabaseSync;
  private readonly sql: string;
  constructor(db: DatabaseSync, sql: string) { this.db = db; this.sql = sql; }
  bind(...values: unknown[]): D1PreparedStatement { this.values = values; return this; }
  async first<T = Record<string, unknown>>(): Promise<T | null> {
    return (this.db.prepare(this.sql).get(...(this.values as never[])) as T | undefined) ?? null;
  }
  async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    return { success: true, results: this.db.prepare(this.sql).all(...(this.values as never[])) as T[] };
  }
  async run(): Promise<D1Result> {
    this.db.prepare(this.sql).run(...(this.values as never[]));
    return { success: true };
  }
}
class TestD1 implements D1Database {
  readonly raw = new DatabaseSync(':memory:');
  prepare(query: string): D1PreparedStatement { return new SqlStatement(this.raw, query); }
}

function seedCommercialPacket(database: TestD1): void {
  database.raw.prepare(
    "INSERT INTO document_templates (id, title, category, version, status, source_kind, content_text, content_sha256, signer_party, legal_review_status) VALUES ('doc_core_terms', 'Core Cleaning Service Terms', 'Customer - Core', '2026-11-23.customer-release.v1', 'approved', 'text', 'Approved core terms.', 'hash-core', 'customer', 'owner_approved')",
  ).run();
  database.raw.prepare(
    "INSERT INTO document_bundles (id, code, name, subject_type, status, service_category, is_system) VALUES ('bundle_commercial', 'customer.commercial', 'Commercial Packet', 'customer', 'active', 'commercial', 0)",
  ).run();
  database.raw.prepare(
    "INSERT INTO document_templates (id, title, category, version, status, source_kind, content_text, content_sha256, signer_party, legal_review_status) VALUES ('doc_key_custody', 'Commercial Key Custody and Access Authorization', 'Customer - Commercial Access', '2026-11-23.customer-release.v1', 'approved', 'text', 'Approved key custody terms.', 'hash-key', 'customer', 'owner_approved')",
  ).run();
  database.raw.prepare(
    "INSERT INTO document_bundle_items (bundle_id, template_id, sort_order, required, enforcement_stage, per_booking) VALUES ('bundle_commercial', 'doc_core_terms', 0, 1, 'before_payment', 0)",
  ).run();
  database.raw.prepare(
    "INSERT INTO document_bundle_items (bundle_id, template_id, sort_order, required, enforcement_stage, per_booking, condition_key, condition_value) VALUES ('bundle_commercial', 'doc_key_custody', 10, 1, 'before_payment', 1, 'access_authorization', 'yes')",
  ).run();
}

const actor: AdminActor = {
  id: 'admin_owner',
  email: 'owner@sparkling-standard.com',
  name: 'Owner',
  role: 'owner',
  branchId: null,
  csrf: '',
  permissions: [],
  mfaEnabled: true,
};

function db(): TestD1 {
  const database = new TestD1();
  database.raw.exec('PRAGMA foreign_keys = ON');
  for (const file of fs.readdirSync('migrations').filter((name) => name.endsWith('.sql')).sort()) {
    database.raw.exec(fs.readFileSync(path.join('migrations', file), 'utf8'));
  }
  database.raw.prepare(
    "INSERT INTO admin_users (id, role_id, email, password_hash, display_name, status) VALUES ('admin_owner', 'owner', 'owner@sparkling-standard.com', 'synthetic', 'Owner', 'active')",
  ).run();
  database.raw.prepare(
    "INSERT INTO customers (id, primary_branch_id, company_name, first_name, last_name, status) VALUES ('cust_commercial', 'branch_pensacola', 'Acme Facilities', 'Alex', 'Manager', 'active')",
  ).run();
  database.raw.prepare(
    "INSERT INTO customer_contacts (id, customer_id, kind, value, normalized_value, is_primary) VALUES ('cc_email', 'cust_commercial', 'email', 'billing@acme.test', 'billing@acme.test', 1)",
  ).run();
  database.raw.prepare(
    "INSERT INTO properties (id, customer_id, branch_id, label, line1, city, state, postal_code) VALUES ('prop_a', 'cust_commercial', 'branch_pensacola', 'HQ', '1 Office Way', 'Pensacola', 'FL', '32502')",
  ).run();
  database.raw.prepare(
    "INSERT INTO properties (id, customer_id, branch_id, label, line1, city, state, postal_code) VALUES ('prop_b', 'cust_commercial', 'branch_pensacola', 'Warehouse', '2 Depot Rd', 'Pensacola', 'FL', '32503')",
  ).run();
  return database;
}

function proposalInput(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    customerId: 'cust_commercial',
    propertyId: 'prop_a',
    title: 'Multi-site janitorial',
    billingFrequency: 'monthly',
    paymentTerms: 'Net 15',
    taxRateBps: 750,
    discountCents: 5000,
    expirationDate: '2026-12-31',
    terms: 'Standard commercial terms apply.',
    scope: {
      locations: [
        {
          propertyId: 'prop_a',
          name: 'HQ',
          address: '1 Office Way',
          notes: '',
          areas: [
            {
              name: 'Offices',
              notes: '',
              tasks: [
                { name: 'Vacuum and dust', frequency: '3x weekly', monthlyCents: 120000 },
                { name: 'Restroom sanitizing', frequency: '5x weekly', monthlyCents: 80000 },
              ],
            },
          ],
        },
        {
          propertyId: 'prop_b',
          name: 'Warehouse',
          address: '2 Depot Rd',
          notes: '',
          areas: [
            {
              name: 'Warehouse floor',
              notes: '',
              tasks: [{ name: 'Auto-scrub floors', frequency: 'weekly', monthlyCents: 50000 }],
            },
          ],
        },
      ],
      oneTimeCharges: [{ label: 'Initial deep clean', amountCents: 40000 }],
      addOns: [{ label: 'Window cleaning', amountCents: 10000, recurring: true }],
      supplies: 'Sparkling Standard provides consumables',
      equipment: 'Facility provides floor scrubber',
      crewRequirements: 'Two cleaners, one lead',
      scheduleNotes: 'After 6pm weekdays',
      exclusions: 'Biohazard cleanup excluded',
    },
    ...overrides,
  };
}

test('sending a published proposal creates an approved agreement and signing request', async () => {
  const database = db();
  seedCommercialPacket(database);
  const created = await createCommercialProposal(database, actor, proposalInput());
  await publishCommercialProposal(database, actor, created.id);
  const sent = await sendCommercialProposal(database, actor, created.id, {});
  assert.ok(sent.signingRequestId);
  const proposal = await getCommercialProposal(database, actor, created.id);
  assert.equal(String(proposal.status), 'sent');
  const template = database.raw
    .prepare("SELECT id, status, signer_party FROM document_templates WHERE family_key = ?")
    .get(`commercial-proposal-${String(proposal.proposal_number).toLowerCase()}`) as
    | { id: string; status: string; signer_party: string }
    | undefined;
  assert.ok(template);
  assert.equal(template.status, 'approved');
  assert.equal(template.signer_party, 'customer');
  const request = database.raw
    .prepare('SELECT status, customer_id, signer_email FROM signing_requests WHERE id = ?')
    .get(sent.signingRequestId) as
    | { status: string; customer_id: string; signer_email: string }
    | undefined;
  assert.ok(request);
  assert.equal(request.customer_id, 'cust_commercial');
  assert.equal(request.signer_email, 'billing@acme.test');
});

test('commercial proposal totals are server-calculated and scope is structured', async () => {
  const database = db();
  const created = await createCommercialProposal(database, actor, proposalInput());
  const proposal = await getCommercialProposal(database, actor, created.id);
  assert.equal(proposal.recurring_total_cents, 260000);
  assert.equal(proposal.one_time_total_cents, 40000);
  assert.equal(proposal.discount_cents, 5000);
  const tax = Math.round(((260000 + 40000 - 5000) * 750) / 10000);
  assert.equal(proposal.first_invoice_total_cents, 295000 + tax);
  assert.equal((proposal.scope as { locations: unknown[] }).locations.length, 2);
  assert.equal(String(proposal.status), 'draft');
  assert.match(String(proposal.proposal_number), /^CMP-\d{4}-\d{4}$/);
});

test('proposal validation rejects missing scope, prices and invalid tax data', async () => {
  const database = db();
  await assert.rejects(
    createCommercialProposal(database, actor, proposalInput({
      scope: { locations: [], oneTimeCharges: [], addOns: [] },
    })),
    /proposal_scope_required/,
  );
  await assert.rejects(
    createCommercialProposal(database, actor, proposalInput({
      scope: {
        locations: [{ name: 'HQ', areas: [{ name: 'Offices', tasks: [{ name: 'Clean', frequency: 'daily', monthlyCents: 0 }] }] }],
        oneTimeCharges: [],
        addOns: [],
      },
    })),
    /proposal_price_required/,
  );
});

test('publishing freezes a revision snapshot and content hash', async () => {
  const database = db();
  const created = await createCommercialProposal(database, actor, proposalInput());
  await publishCommercialProposal(database, actor, created.id);
  const proposal = await getCommercialProposal(database, actor, created.id);
  assert.equal(String(proposal.status), 'published');
  assert.match(String(proposal.content_sha256), /^[a-f0-9]{64}$/);
  assert.ok(String(proposal.snapshot_json).includes('Multi-site janitorial'));
  const revision = database.raw
    .prepare('SELECT version, note FROM commercial_proposal_revisions WHERE proposal_id = ?')
    .get(created.id) as { version: number; note: string };
  assert.equal(revision.version, 1);
  assert.equal(revision.note, 'Published');
});

test('accepted signing marks the proposal accepted and supports contract billing', async () => {
  const database = db();
  const created = await createCommercialProposal(database, actor, proposalInput());
  await publishCommercialProposal(database, actor, created.id);
  database.raw.prepare(
    "INSERT INTO document_templates (id, title, category, version, status, source_kind, content_text) VALUES ('doc_test', 'Commercial proposal', 'commercial-proposal', '1.0', 'approved', 'text', 'Agreement')",
  ).run();
  database.raw.prepare(
    "INSERT INTO signing_requests (id, bundle_code, bundle_version, subject_type, customer_id, property_id, booking_reference, service_code, status, requirement_snapshot_json, signer_email) VALUES ('sr_commercial', 'commercial-proposal', 1, 'customer', 'cust_commercial', 'prop_a', 'CMP-TEST', 'commercial-cleaning', 'signed', '[]', 'billing@acme.test')",
  ).run();
  database.raw.prepare(
    "INSERT INTO document_signatures (id, signing_request_id, template_id, template_version, document_sha256, signed_content_text, signer_party, signer_name, signer_email, signature_json, consent_version, signed_at) VALUES ('sig_commercial', 'sr_commercial', 'doc_test', '1.0', 'hash', 'content', 'customer', 'Alex Manager', 'billing@acme.test', '{}', 'v1', '2026-11-25T12:00:00.000Z')",
  ).run();
  database.raw
    .prepare("UPDATE commercial_proposals SET signing_request_id = 'sr_commercial', status = 'sent' WHERE id = ?")
    .run(created.id);
  assert.equal(await syncProposalSigningStatus(database, created.id), 'accepted');
  const proposal = await getCommercialProposal(database, actor, created.id);
  assert.equal(String(proposal.status), 'accepted');
  assert.equal(String(proposal.accepted_by_name), 'Alex Manager');

  const contract = await createCommercialContract(database, actor, created.id, { startDate: '2026-12-01' });
  const invoice = await generateContractInvoice(database, actor, contract.id);
  assert.ok(invoice.invoiceId);
  const row = database.raw
    .prepare('SELECT status, total_cents, commercial_contract_id, issue_date, due_date FROM invoices WHERE id = ?')
    .get(invoice.invoiceId) as {
    status: string;
    total_cents: number;
    commercial_contract_id: string;
    issue_date: string;
    due_date: string;
  };
  assert.equal(row.status, 'open');
  assert.equal(row.commercial_contract_id, contract.id);
  assert.equal(row.total_cents, 317125, 'first invoice must equal the signed first-invoice total');
  assert.equal(
    row.due_date,
    row.issue_date,
    'the first invoice is due immediately; Net 15 applies only to subsequent invoices',
  );
  const lines = database.raw
    .prepare('SELECT kind, total_cents FROM invoice_lines WHERE invoice_id = ? ORDER BY sort_order')
    .all(invoice.invoiceId) as Array<{ kind: string; total_cents: number }>;
  assert.ok(lines.some((line) => line.kind === 'extra' && line.total_cents === 40000));
  assert.ok(lines.some((line) => line.kind === 'discount' && line.total_cents === 5000));
  assert.ok(lines.some((line) => line.kind === 'tax' && line.total_cents === 22125));
  const nextPeriod = database.raw
    .prepare('SELECT next_invoice_date FROM commercial_contracts WHERE id = ?')
    .get(contract.id) as { next_invoice_date: string };
  assert.equal(nextPeriod.next_invoice_date, '2027-01-01');
  const second = await generateContractInvoice(database, actor, contract.id);
  assert.equal(second.totalCents, 279500, 'subsequent invoice is recurring service plus tax');
  const secondRow = database.raw
    .prepare('SELECT issue_date, due_date FROM invoices WHERE id = ?')
    .get(second.invoiceId) as { issue_date: string; due_date: string };
  assert.equal(
    secondRow.due_date,
    new Date(Date.parse(`${secondRow.issue_date}T12:00:00Z`) + 15 * 86_400_000)
      .toISOString()
      .slice(0, 10),
    'subsequent Net 15 invoice uses the branch-local issue date plus 15 days',
  );
  database.raw
    .prepare("UPDATE commercial_contracts SET next_invoice_date = '2026-12-01' WHERE id = ?")
    .run(contract.id);
  await assert.rejects(generateContractInvoice(database, actor, contract.id), /contract_period_already_invoiced/);
});

test('facility contacts and walkthroughs are recorded against the facility', async () => {
  const database = db();
  await addPropertyContact(database, actor, {
    propertyId: 'prop_b',
    name: 'Billing Contact',
    role: 'billing',
    email: 'ap@acme.test',
    phone: '8505550100',
    isPrimary: true,
  });
  await addWalkthrough(database, actor, {
    propertyId: 'prop_b',
    walkedAt: '2026-11-20',
    attendees: 'Owner, facility manager',
    findings: 'Loading dock needs daily attention.',
    scopeNotes: 'Add dock sweep.',
  });
  const contact = database.raw
    .prepare("SELECT role, email FROM property_contacts WHERE property_id = 'prop_b'")
    .get() as { role: string; email: string };
  assert.equal(contact.role, 'billing');
  assert.equal(contact.email, 'ap@acme.test');
  const walk = database.raw
    .prepare("SELECT findings FROM commercial_walkthroughs WHERE property_id = 'prop_b'")
    .get() as { findings: string };
  assert.match(walk.findings, /dock/);
});

test('pure totals never trust client-submitted amounts and clamp discounts', () => {
  const scope = {
    locations: [{ propertyId: '', name: 'A', address: '', notes: '', areas: [{ name: 'Area', notes: '', tasks: [{ name: 'Task', frequency: 'daily', monthlyCents: 10000 }] }] }],
    oneTimeCharges: [{ label: 'Setup', amountCents: 5000 }],
    addOns: [],
    supplies: '',
    equipment: '',
    crewRequirements: '',
    scheduleNotes: '',
    exclusions: '',
  };
  const totals = calculateProposalTotals({ scope, taxRateBps: 1000, discountCents: 999999 });
  assert.equal(totals.discountCents, 15000);
  assert.equal(totals.firstInvoiceTotalCents, 0);
});

async function acceptedContract(database: TestD1, startDate: string, proposal: Record<string, unknown> = proposalInput()) {
  const created = await createCommercialProposal(database, actor, proposal);
  await publishCommercialProposal(database, actor, created.id);
  database.raw.prepare(
    "INSERT INTO document_templates (id, title, category, version, status, source_kind, content_text) VALUES ('doc_test', 'Commercial proposal', 'commercial-proposal', '1.0', 'approved', 'text', 'Agreement')",
  ).run();
  database.raw.prepare(
    "INSERT INTO signing_requests (id, bundle_code, bundle_version, subject_type, customer_id, property_id, booking_reference, service_code, status, requirement_snapshot_json, signer_email) VALUES ('sr_commercial', 'commercial-proposal', 1, 'customer', 'cust_commercial', 'prop_a', 'CMP-TEST', 'commercial-cleaning', 'signed', '[]', 'billing@acme.test')",
  ).run();
  database.raw.prepare(
    "INSERT INTO document_signatures (id, signing_request_id, template_id, template_version, document_sha256, signed_content_text, signer_party, signer_name, signer_email, signature_json, consent_version, signed_at) VALUES ('sig_commercial', 'sr_commercial', 'doc_test', '1.0', 'hash', 'content', 'customer', 'Alex Manager', 'billing@acme.test', '{}', 'v1', '2026-11-25T12:00:00.000Z')",
  ).run();
  database.raw
    .prepare("UPDATE commercial_proposals SET signing_request_id = 'sr_commercial', status = 'sent' WHERE id = ?")
    .run(created.id);
  await syncProposalSigningStatus(database, created.id);
  const contract = await createCommercialContract(database, actor, created.id, { startDate });
  return { proposalId: created.id, contractId: contract.id };
}

test('month-end billing anchors and advances without skipping a period', async () => {
  const database = db();
  const { contractId } = await acceptedContract(database, '2026-01-31');
  const first = await generateContractInvoice(database, actor, contractId);
  const firstPeriod = database.raw
    .prepare('SELECT period_start, period_end FROM commercial_contract_invoices WHERE contract_id = ?')
    .get(contractId) as { period_start: string; period_end: string };
  assert.equal(firstPeriod.period_start, '2026-01-31');
  assert.equal(firstPeriod.period_end, '2026-02-28');
  const second = await generateContractInvoice(database, actor, contractId);
  const periods = database.raw
    .prepare('SELECT period_start, period_end FROM commercial_contract_invoices WHERE contract_id = ? ORDER BY period_start')
    .all(contractId) as Array<{ period_start: string; period_end: string }>;
  assert.deepEqual(periods.map((period) => period.period_start), ['2026-01-31', '2026-02-28']);
  assert.equal(periods[1]?.period_end, '2026-03-31');
  assert.ok(second.totalCents > 0);
  assert.ok(first.invoiceId !== second.invoiceId);
});

function smallScope(taxClass: string, monthlyCents = 80000): Record<string, unknown> {
  return {
    locations: [
      {
        propertyId: 'prop_a',
        name: 'HQ',
        address: '1 Office Way',
        notes: '',
        areas: [
          {
            name: 'Offices',
            notes: '',
            tasks: [
              {
                name: 'Routine clean',
                frequency: 'weekly',
                monthlyCents,
                visitsPerMonth: 4,
                taxClass,
              },
            ],
          },
        ],
      },
    ],
    oneTimeCharges: [],
    addOns: [],
    supplies: '',
    equipment: '',
    crewRequirements: '',
    scheduleNotes: '',
    accessArrangements: '',
    specialRequirements: '',
    exclusions: '',
  };
}

test('a mixed taxable and residential-common-area proposal taxes only the taxable line', async () => {
  const database = db();
  const proposal = proposalInput({
    discountCents: 0,
    paymentArrangement: 'pay_now',
    scope: {
      locations: [
        {
          propertyId: 'prop_a',
          name: 'Mixed facility',
          address: '1 Office Way',
          notes: '',
          areas: [
            {
              name: 'Lines',
              notes: '',
              tasks: [
                {
                  name: 'Office interior',
                  frequency: 'monthly',
                  monthlyCents: 40000,
                  visitsPerMonth: 1,
                  taxClass: 'nonresidential_cleaning',
                },
                {
                  name: 'Residential common areas',
                  frequency: 'monthly',
                  monthlyCents: 40000,
                  visitsPerMonth: 1,
                  taxClass: 'residential_common_area',
                },
              ],
            },
          ],
        },
      ],
      oneTimeCharges: [],
      addOns: [],
      supplies: '',
      equipment: '',
      crewRequirements: '',
      scheduleNotes: '',
      exclusions: '',
    },
  });
  const { contractId } = await acceptedContract(database, '2026-12-01', proposal);
  const invoice = await generateContractInvoice(database, actor, contractId);
  assert.equal(invoice.totalCents, 83000);
  const stored = database.raw
    .prepare('SELECT tax_cents, tax_snapshot_json FROM invoices WHERE id = ?')
    .get(invoice.invoiceId) as { tax_cents: number; tax_snapshot_json: string };
  assert.equal(stored.tax_cents, 3000);
  const snapshot = JSON.parse(stored.tax_snapshot_json) as Record<string, unknown>;
  assert.equal(snapshot.treatment, 'taxable');
  assert.match(String(snapshot.jurisdictionLabel), /Escambia/);
});

test('an ambiguous service ZIP cannot publish until the county or override is documented', async () => {
  const database = db();
  database.raw.prepare(
    "INSERT INTO properties (id, customer_id, branch_id, label, line1, city, state, postal_code) VALUES ('prop_ambiguous', 'cust_commercial', 'branch_pensacola', 'Beach', '9 Beach Rd', 'Gulf Breeze', 'FL', '32561')",
  ).run();
  const base = proposalInput({
    propertyId: 'prop_ambiguous',
    scope: smallScope('nonresidential_cleaning'),
  });
  const created = await createCommercialProposal(database, actor, base);
  await assert.rejects(
    publishCommercialProposal(database, actor, created.id),
    /tax_review_required/,
  );
  await updateCommercialProposal(database, actor, created.id, {
    ...base,
    taxOverride: {
      zeroTax: true,
      reason: 'Owner documented a tax treatment confirmed by the tax adviser.',
      evidence: 'Private advisory reference 2026-12-03',
    },
  });
  await publishCommercialProposal(database, actor, created.id);
  const row = database.raw
    .prepare('SELECT tax_treatment, tax_override_json FROM commercial_proposals WHERE id = ?')
    .get(created.id) as { tax_treatment: string; tax_override_json: string };
  assert.equal(row.tax_treatment, 'override_zero_tax');
  assert.match(row.tax_override_json, /tax adviser/);
});

test('a current church exemption produces a zero-tax invoice while the 10% discount remains a price discount', async () => {
  const database = db();
  await saveCommercialTaxExemption(database, actor, {
    customerId: 'cust_commercial',
    certificateNumber: 'DR-14-SYNTHETIC',
    status: 'verified',
    effectiveDate: '2026-01-01',
    expirationDate: '2027-12-31',
    documentReference: 'private/synthetic-dr14.pdf',
  });
  const proposal = proposalInput({
    serviceType: 'church',
    discountCents: 0,
    discountRules: [{ offer: 'church_10' }],
    scope: smallScope('nonresidential_cleaning'),
  });
  const { contractId } = await acceptedContract(database, '2026-12-01', proposal);
  const invoice = await generateContractInvoice(database, actor, contractId);
  assert.equal(invoice.totalCents, 72000);
  const stored = database.raw
    .prepare('SELECT tax_cents, tax_snapshot_json FROM invoices WHERE id = ?')
    .get(invoice.invoiceId) as { tax_cents: number; tax_snapshot_json: string };
  assert.equal(stored.tax_cents, 0);
  const snapshot = JSON.parse(stored.tax_snapshot_json) as Record<string, unknown>;
  assert.equal(snapshot.treatment, 'exempt');
  const lines = database.raw
    .prepare("SELECT kind, total_cents FROM invoice_lines WHERE invoice_id = ? AND kind IN ('discount','tax')")
    .all(invoice.invoiceId) as Array<{ kind: string; total_cents: number }>;
  assert.equal(lines.filter((line) => line.kind === 'discount').reduce((sum, line) => sum + line.total_cents, 0), 8000);
  assert.ok(!lines.some((line) => line.kind === 'tax'));
});
test('a commercial contract can preview and generate a recurring service schedule', async () => {
  const database = db();
  database.raw.prepare("UPDATE properties SET latitude = 30.4, longitude = -87.2 WHERE id = 'prop_a'").run();
  const { contractId } = await acceptedContract(database, '2026-12-01');
  const availability = (async (_env: unknown, input: { date: string; startTime?: string; durationMinutes: number }) => {
    const start = zonedTimeToUtc(input.date, '08:00', 'America/Chicago').toISOString();
    return {
      ok: true,
      availability: {
        slots: [
          {
            start,
            end: new Date(Date.parse(start) + input.durationMinutes * 60_000).toISOString(),
            resourceIds: ['res_1'],
          },
        ],
      },
    };
  }) as never;
  const deps = {
    availability,
    geocode: (async () => ({ lat: 30.4, lng: -87.2 })) as never,
    findEvent: (async () => null) as never,
    createEvent: (async () => ({ ok: true, eventId: `evt_${crypto.randomUUID()}` })) as never,
    updateEvent: (async () => ({ ok: true })) as never,
    deleteEvent: (async () => ({ ok: true })) as never,
  };
  const input = {
    contractId,
    propertyId: 'prop_a',
    frequency: 'monthly',
    startDate: '2026-12-01',
    window: 'morning',
    startTime: '08:00',
    durationMinutes: 120,
    firstDurationMinutes: 120,
    crewSize: 2,
    scopeNotes: 'Lobby, restrooms, break room',
    accessInstructions: 'Front desk key; alarm code held by facility',
    requiredQualifications: 'Lead cleaner, floor scrubber',
  };
  const preview = await previewCommercialSchedule({ DB: database } as never, database, actor, input, deps);
  assert.equal(preview.ok, true);
  assert.ok(preview.dates.length >= 1);
  const approved = await approveCommercialSchedule({ DB: database } as never, database, actor, input, deps);
  assert.ok(approved.planId);
  assert.equal(approved.sync.created + approved.sync.skipped, preview.dates.length);
  const schedule = database.raw
    .prepare('SELECT id, status, recurring_plan_id, scope_notes, access_instructions, required_qualifications FROM commercial_contract_schedules WHERE contract_id = ?')
    .get(contractId) as {
    id: string;
    status: string;
    recurring_plan_id: string;
    scope_notes: string;
    access_instructions: string;
    required_qualifications: string;
  };
  assert.equal(schedule.status, 'active');
  assert.equal(schedule.recurring_plan_id, approved.planId);
  assert.equal(schedule.scope_notes, 'Lobby, restrooms, break room');
  assert.equal(schedule.access_instructions, 'Front desk key; alarm code held by facility');
  assert.match(schedule.required_qualifications, /floor scrubber/i);
  const plan = database.raw
    .prepare('SELECT status, branch_id, commercial_schedule_id, frequency FROM recurring_plans WHERE id = ?')
    .get(approved.planId) as { status: string; branch_id: string; commercial_schedule_id: string; frequency: string };
  assert.equal(plan.status, 'active');
  assert.equal(plan.branch_id, 'branch_pensacola');
  assert.equal(plan.frequency, 'monthly');
  const appointments = database.raw
    .prepare("SELECT notes, timezone, crew_size FROM appointments WHERE recurring_plan_id = ? ORDER BY start_at")
    .all(approved.planId) as Array<{ notes: string; timezone: string; crew_size: number }>;
  assert.equal(appointments.length, preview.dates.length);
  assert.match(appointments[0]!.notes, /Lobby, restrooms/);
  assert.match(appointments[0]!.notes, /Front desk key/);
  assert.equal(appointments[0]!.timezone, 'America/Chicago');
  assert.equal(appointments[0]!.crew_size, 2);
  await assert.rejects(
    approveCommercialSchedule({ DB: database } as never, database, actor, input, deps),
    /commercial_schedule_exists/,
  );
  const paused = await setCommercialScheduleStatus(
    { DB: database } as never,
    database,
    actor,
    schedule.id,
    'paused',
    deps,
  );
  assert.equal(paused.status, 'paused');
});


test('new commercial proposals receive approved standard terms and identity fields', async () => {
  const database = db();
  const created = await createCommercialProposal(database, actor, proposalInput({
    terms: '',
    serviceType: 'church',
    legalBusinessName: 'Grace Community Church LLC',
    signerName: 'Jordan Pastor',
    signerTitle: 'Church Administrator',
    billingContactName: 'Finance Office',
    billingContactEmail: 'billing@grace.test',
    responsiblePayer: 'Grace Community Church LLC',
    facilityContactName: 'Jordan Pastor',
    facilityContactEmail: 'jordan@grace.test',
    facilityContactPhone: '8505550100',
    accessCustody: true,
    paymentArrangement: 'net_15',
  }));
  const proposal = await getCommercialProposal(database, actor, created.id);
  assert.match(String(proposal.terms), /Church and Facility Cleaning Agreement/);
  assert.equal(String(proposal.service_type), 'church');
  assert.equal(String(proposal.legal_business_name), 'Grace Community Church LLC');
  assert.equal(String(proposal.signer_name), 'Jordan Pastor');
  assert.equal(String(proposal.signer_title), 'Church Administrator');
  assert.equal(String(proposal.payment_arrangement), 'net_15');
  assert.equal(String(proposal.invoice_arrangement_status), 'requested');
  assert.equal(Number(proposal.access_custody), 1);
});

test('commercial document gate fails closed when the approved packet is missing', async () => {
  const database = db();
  const gate = await evaluateDocumentGate(database, {
    subjectType: 'customer',
    customerId: 'cust_commercial',
    serviceCode: 'commercial-cleaning',
  }, 'before_payment');
  assert.equal(gate.satisfied, false);
});

test('commercial key custody is conditional on the access arrangement', async () => {
  const database = db();
  seedCommercialPacket(database);
  const withoutCustody = await activeRequirements(database, {
    subjectType: 'customer',
    customerId: 'cust_commercial',
    serviceCode: 'commercial-cleaning',
    accessAuthorization: false,
  });
  assert.deepEqual(withoutCustody.requirements.map((item) => item.templateId), ['doc_core_terms']);
  const withCustody = await activeRequirements(database, {
    subjectType: 'customer',
    customerId: 'cust_commercial',
    serviceCode: 'commercial-cleaning',
    accessAuthorization: true,
  });
  const key = withCustody.requirements.find((item) => item.templateId === 'doc_key_custody');
  assert.ok(key);
  assert.equal(key?.required, true);
  assert.equal(key?.stage, 'before_payment');
});

test('facility schedule carries the customer, signer title, price and standard terms', () => {
  const html = buildFacilityScheduleHtml({
    fields: {
      organization: 'Acme Facilities LLC',
      name: 'Alex Manager',
      authorized_representative_title: 'Facilities Director',
      email: 'alex@acme.test',
      phone: '8505550101',
      service_address: '1 Office Way',
      address_city: 'Pensacola',
      address_state: 'FL',
      zip: '32502',
      facility_type: 'office',
      cleanable_sqft: '2500',
      restroom_fixtures: '6',
      frequency: 'weekly',
      condition: 'average',
      flooring: 'mixed',
      access_notes: 'Front desk check-in.',
      quote_reference: 'FAC-CO-TEST',
    },
    amountCents: 35000,
    cleaningAmountCents: 32600,
    taxCents: 2400,
    taxRatePercent: 7.5,
    serviceType: 'commercial',
    customerName: 'Acme Facilities LLC',
    legalBusinessName: 'Acme Facilities LLC',
    propertyLine: '1 Office Way, Pensacola, FL 32502',
  });
  assert.match(html, /Acme Facilities LLC/);
  assert.match(html, /Facilities Director/);
  assert.match(html, /Commercial Cleaning Service Agreement/);
  assert.match(html, /First invoice total/);
  assert.match(html, /\$350\.00/);
});

test('private packet assets require explicit owner approval', async () => {
  const database = db();
  database.raw.prepare(
    "INSERT INTO commercial_sales_assets (id, kind, title, r2_key, filename, size_bytes, sha256, visibility) VALUES ('asset_private', 'private_w9', 'W-9', 'commercial-assets/private/w9.pdf', 'w9.pdf', 1000, 'hash', 'private')",
  ).run();
  await assert.rejects(
    previewCommercialPacket(database, {
      packetKind: 'private_vendor_documents',
      assetIds: ['asset_private'],
      recipient: 'client@example.test',
      includePrivate: false,
    }),
    /private_asset_requires_approval/,
  );
  const preview = await previewCommercialPacket(database, {
    packetKind: 'private_vendor_documents',
    assetIds: ['asset_private'],
    recipient: 'client@example.test',
    includePrivate: true,
  });
  assert.equal(preview.attachments.length, 1);
  assert.equal(preview.attachments[0]?.private, true);
});

test('internal inspection and walkthrough forms are private even when stored as marketing', async () => {
  const database = db();
  database.raw.prepare(
    "INSERT INTO commercial_sales_assets (id, kind, title, r2_key, filename, size_bytes, sha256, visibility) VALUES ('asset_internal', 'inspection_form', 'Inspection form', 'commercial-assets/inspection.pdf', 'inspection.pdf', 1000, 'hash', 'marketing')",
  ).run();
  await assert.rejects(
    previewCommercialPacket(database, {
      packetKind: 'marketing',
      assetIds: ['asset_internal'],
      recipient: 'client@example.test',
      includePrivate: false,
    }),
    /private_asset_requires_approval/,
  );
});


test('a Net 15 invoice arrangement must be approved before invoice generation', async () => {
  const database = db();
  const created = await createCommercialProposal(database, actor, proposalInput({
    paymentArrangement: 'net_15',
  }));
  await publishCommercialProposal(database, actor, created.id);
  await approveCommercialInvoiceArrangement(database, actor, created.id);
  const proposal = await getCommercialProposal(database, actor, created.id);
  assert.equal(String(proposal.invoice_arrangement_status), 'approved');

  const input = proposalInput({ paymentArrangement: 'net_15' });
  const totals = calculateProposalTotals({
    scope: input.scope,
    taxRateBps: input.taxRateBps,
    discountCents: input.discountCents,
  });
  database.raw.prepare(
    "INSERT INTO commercial_contracts (id, proposal_id, branch_id, customer_id, property_id, status, start_date, billing_frequency, payment_terms, recurring_total_cents, one_time_total_cents, discount_cents, first_invoice_total_cents, tax_rate_bps, next_invoice_date, scope_json, snapshot_json, invoice_arrangement_status, created_by_admin_user_id) VALUES ('contract_net15', ?, 'branch_pensacola', 'cust_commercial', 'prop_a', 'active', '2026-12-01', 'monthly', 'Net 15', ?, ?, ?, ?, 750, '2026-12-01', ?, ?, 'requested', 'admin_owner')",
  ).run(
    created.id,
    totals.recurringTotalCents,
    totals.oneTimeTotalCents,
    totals.discountCents,
    totals.firstInvoiceTotalCents,
    JSON.stringify(input.scope),
    JSON.stringify({ scope: input.scope, totals }),
  );
  await assert.rejects(
    generateContractInvoice(database, actor, 'contract_net15'),
    /invoice_arrangement_not_approved/,
  );
  database.raw.prepare("UPDATE commercial_contracts SET invoice_arrangement_status = 'approved' WHERE id = 'contract_net15'").run();
  const invoice = await generateContractInvoice(database, actor, 'contract_net15');
  assert.ok(invoice.invoiceId);
});

function structuredProposalInput(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return proposalInput({
    discountCents: 0,
    agreementTerm: 'six_month',
    agreementStartDate: '2026-12-01',
    agreementEndDate: '2027-06-01',
    discountRules: [
      { offer: 'first_cleaning_10' },
      { offer: 'six_month_5' },
    ],
    scope: {
      locations: [
        {
          propertyId: 'prop_a',
          name: 'HQ',
          address: '1 Office Way',
          notes: '',
          areas: [
            {
              name: 'Offices',
              notes: '',
              tasks: [
                { name: 'Vacuum and dust', frequency: 'weekly', monthlyCents: 120000, visitsPerMonth: 4 },
                { name: 'Restroom sanitizing', frequency: 'weekly', monthlyCents: 80000, visitsPerMonth: 4 },
                { name: 'Warehouse floor', frequency: 'monthly', monthlyCents: 50000, visitsPerMonth: 1 },
              ],
            },
          ],
        },
      ],
      oneTimeCharges: [{ label: 'Initial deep clean', amountCents: 40000, category: 'other' }],
      addOns: [{ label: 'Window cleaning', amountCents: 10000, recurring: true }],
      supplies: '',
      equipment: '',
      crewRequirements: '',
      scheduleNotes: '',
      accessArrangements: '',
      specialRequirements: '',
      exclusions: '',
    },
    ...overrides,
  });
}

function markProposalSigned(database: TestD1, proposalId: string, suffix: string): void {
  database.raw.prepare(
    "INSERT INTO document_templates (id, title, category, version, status, source_kind, content_text) VALUES (?, ?, 'commercial-proposal', ?, 'approved', 'text', 'Agreement')",
  ).run(`doc_test_${suffix}`, `Commercial proposal ${suffix}`, `1.0-${suffix}`);
  database.raw.prepare(
    "INSERT INTO signing_requests (id, bundle_code, bundle_version, subject_type, customer_id, property_id, booking_reference, service_code, status, requirement_snapshot_json, signer_email) VALUES (?, 'commercial-proposal', 1, 'customer', 'cust_commercial', 'prop_a', 'CMP-TEST', 'commercial-cleaning', 'signed', '[]', 'billing@acme.test')",
  ).run(`sr_${suffix}`);
  database.raw.prepare(
    "INSERT INTO document_signatures (id, signing_request_id, template_id, template_version, document_sha256, signed_content_text, signer_party, signer_name, signer_email, signature_json, consent_version, signed_at) VALUES (?, ?, ?, '1.0', 'hash', 'content', 'customer', 'Alex Manager', 'billing@acme.test', '{}', 'v1', '2026-11-25T12:00:00.000Z')",
  ).run(`sig_${suffix}`, `sr_${suffix}`, `doc_test_${suffix}`);
  database.raw
    .prepare("UPDATE commercial_proposals SET signing_request_id = ?, status = 'sent' WHERE id = ?")
    .run(`sr_${suffix}`, proposalId);
}

test('structured commercial savings apply per occurrence and transition across invoices', async () => {
  const database = db();
  seedCommercialPacket(database);
  const created = await createCommercialProposal(database, actor, structuredProposalInput());
  const proposal = await getCommercialProposal(database, actor, created.id);
  assert.equal(proposal.recurring_total_cents, 260000);
  assert.equal(proposal.first_cleaning_base_cents, 100000);
  assert.equal(proposal.first_invoice_discount_cents, 18000);
  assert.equal(proposal.discount_cents, 18000);
  await publishCommercialProposal(database, actor, created.id);
  markProposalSigned(database, created.id, 'structured');
  assert.equal(await syncProposalSigningStatus(database, created.id), 'accepted');
  const contract = await createCommercialContract(database, actor, created.id, { startDate: '2026-12-01' });
  const first = await generateContractInvoice(database, actor, contract.id);
  const firstRow = database.raw
    .prepare('SELECT total_cents FROM invoices WHERE id = ?')
    .get(first.invoiceId) as { total_cents: number };
  assert.equal(firstRow.total_cents, Number(proposal.first_invoice_total_cents));
  const applications = database.raw
    .prepare('SELECT offer, scope, pool, base_cents, amount_cents FROM commercial_discount_applications WHERE invoice_id = ? ORDER BY pool')
    .all(first.invoiceId) as Array<Record<string, unknown>>;
  assert.ok(applications.some((row) => row.offer === 'first_cleaning_10' && row.pool === 'first_occurrence' && row.amount_cents === 10000));
  assert.ok(applications.some((row) => row.offer === 'six_month_5' && row.pool === 'remaining_tasks' && row.amount_cents === 7500));
  assert.ok(applications.some((row) => row.offer === 'six_month_5' && row.pool === 'recurring_addons' && row.amount_cents === 500));
  const second = await generateContractInvoice(database, actor, contract.id);
  const secondApplications = database.raw
    .prepare('SELECT offer, scope, amount_cents FROM commercial_discount_applications WHERE invoice_id = ?')
    .all(second.invoiceId) as Array<Record<string, unknown>>;
  assert.equal(secondApplications.length, 2);
  assert.ok(secondApplications.every((row) => row.offer === 'six_month_5'));
  assert.equal(second.totalCents, Number(proposal.ongoing_invoice_total_cents));
});

test('first-cleaning redemption is once per customer with documented owner exception', async () => {
  const database = db();
  seedCommercialPacket(database);
  const first = await createCommercialProposal(database, actor, structuredProposalInput());
  await publishCommercialProposal(database, actor, first.id);
  markProposalSigned(database, first.id, 'first');
  await syncProposalSigningStatus(database, first.id);
  const contract = await createCommercialContract(database, actor, first.id, { startDate: '2026-12-01' });
  await generateContractInvoice(database, actor, contract.id);

  const second = await createCommercialProposal(database, actor, structuredProposalInput());
  await publishCommercialProposal(database, actor, second.id);
  markProposalSigned(database, second.id, 'second');
  await syncProposalSigningStatus(database, second.id);
  await assert.rejects(
    createCommercialContract(database, actor, second.id, { startDate: '2026-12-01' }),
    /first_cleaning_already_redeemed/,
  );
  const exception = await createCommercialContract(database, actor, second.id, {
    startDate: '2026-12-01',
    firstCleaningExceptionReason: 'Owner-approved retention exception documented for competitive account.',
  });
  assert.ok(exception.id);
});

test('an approved price match competes with agreement savings without stacking', async () => {
  const database = db();
  const created = await createCommercialProposal(database, actor, proposalInput({
    discountCents: 0,
    agreementTerm: 'month_to_month',
    agreementStartDate: '2026-12-01',
  }));
  const match = await saveCommercialPriceMatch(database, actor, created.id, {
    competitorName: 'Comparable Facilities Co.',
    proposalDate: '2026-11-30',
    scopeSummary: 'Equivalent weekly office cleaning for 4,200 sq ft.',
    frequency: 'weekly',
    quotedAmountCents: 240000,
    comparableAmountCents: 260000,
    approvedRateBps: 400,
    notes: 'Comparable scope, supplies and service window verified.',
  });
  assert.ok(match.id);
  await updateCommercialProposal(database, actor, created.id, proposalInput({
    discountCents: 0,
    agreementTerm: 'month_to_month',
    agreementStartDate: '2026-12-01',
    discountRules: [{ offer: 'price_match', rateBps: 40, priceMatchId: match.id }],
  }));
  const proposal = await getCommercialProposal(database, actor, created.id);
  assert.equal(proposal.first_invoice_discount_cents, 10400);
  assert.equal((proposal.discountRules as Array<Record<string, unknown>>)[0]?.rateBps, 400);
  assert.equal((proposal.priceMatch as Record<string, unknown>).id, match.id);
});

test('a one-time commercial cleaning receives the first-cleaning savings once', async () => {
  const database = db();
  seedCommercialPacket(database);
  const created = await createCommercialProposal(database, actor, proposalInput({
    discountCents: 0,
    agreementTerm: 'month_to_month',
    agreementStartDate: '2026-12-01',
    discountRules: [{ offer: 'first_cleaning_10' }],
    scope: {
      locations: [
        { propertyId: 'prop_a', name: 'HQ', address: '1 Office Way', notes: '', areas: [] },
      ],
      oneTimeCharges: [
        { label: 'One-time commercial deep clean', amountCents: 100000, category: 'cleaning' },
      ],
      addOns: [],
      supplies: '',
      equipment: '',
      crewRequirements: '',
      scheduleNotes: '',
      accessArrangements: '',
      specialRequirements: '',
      exclusions: '',
    },
  }));
  const proposal = await getCommercialProposal(database, actor, created.id);
  assert.equal(proposal.first_cleaning_base_cents, 100000);
  assert.equal(proposal.first_invoice_discount_cents, 10000);
  assert.equal(proposal.first_invoice_total_cents, 90000 + Math.round((90000 * 750) / 10000));
  await publishCommercialProposal(database, actor, created.id);
  markProposalSigned(database, created.id, 'onetime');
  await syncProposalSigningStatus(database, created.id);
  const contract = await createCommercialContract(database, actor, created.id, { startDate: '2026-12-01' });
  const invoice = await generateContractInvoice(database, actor, contract.id);
  const application = database.raw
    .prepare('SELECT offer, pool, base_cents, amount_cents FROM commercial_discount_applications WHERE invoice_id = ? LIMIT 1')
    .get(invoice.invoiceId) as Record<string, unknown>;
  assert.equal(application.offer, 'first_cleaning_10');
  assert.equal(application.pool, 'one_time_cleaning');
  assert.equal(application.base_cents, 100000);
  assert.equal(application.amount_cents, 10000);
});

test('internal margin, competitor pricing and signed snapshots stay owner-only', async () => {
  const database = db();
  const created = await createCommercialProposal(database, actor, proposalInput({
    discountCents: 0,
    agreementTerm: 'six_month',
    agreementStartDate: '2026-12-01',
    discountRules: [{ offer: 'six_month_5' }],
    internalCost: {
      laborHours: 12,
      laborCostPerHourCents: 1800,
      payrollBurdenBps: 1200,
      workersCompBps: 500,
      suppliesCents: 3000,
      travelCents: 2000,
    },
  }));
  const match = await saveCommercialPriceMatch(database, actor, created.id, {
    competitorName: 'Confidential Competitor',
    proposalDate: '2026-11-30',
    scopeSummary: 'Comparable weekly office cleaning',
    frequency: 'weekly',
    quotedAmountCents: 240000,
    comparableAmountCents: 260000,
    approvedRateBps: 400,
    notes: 'Owner comparison notes.',
  });
  await updateCommercialProposal(database, actor, created.id, proposalInput({
    discountCents: 0,
    agreementTerm: 'six_month',
    agreementStartDate: '2026-12-01',
    discountRules: [
      { offer: 'six_month_5' },
      { offer: 'price_match', rateBps: 400, priceMatchId: match.id },
    ],
    internalCost: {
      laborHours: 12,
      laborCostPerHourCents: 1800,
      payrollBurdenBps: 1200,
      workersCompBps: 500,
      suppliesCents: 3000,
      travelCents: 2000,
    },
  }));
  const manager = {
    ...actor,
    id: 'admin_manager',
    email: 'manager@sparkling-standard.com',
    role: 'manager' as const,
    branchId: 'branch_pensacola',
  };
  const ownerView = await getCommercialProposal(database, actor, created.id);
  assert.ok(ownerView.internalCost);
  assert.ok(ownerView.margin);
  assert.ok(ownerView.snapshot);
  await publishCommercialProposal(database, actor, created.id);
  const published = await getCommercialProposal(database, actor, created.id);
  assert.doesNotMatch(String(published.snapshot_json), /internalCost|margin|competitorName|supporting_notes/i);
  const managerView = await getCommercialProposal(database, manager, created.id);
  assert.equal(managerView.internalCost, undefined);
  assert.equal(managerView.margin, undefined);
  assert.equal(managerView.snapshot, undefined);
  assert.equal(managerView.price_match_json, undefined);
  await assert.rejects(
    listCommercialPriceMatches(database, manager, created.id),
    /owner_required/,
  );
});
