// Commercial accounts, custom proposal builder, agreement sending and billing.
// Shared admin authentication is server-enforced; this module uses the CSRF
// token exposed by the main admin controller.
import { adminConfirm } from './admin-dialog';
import {
  COMMERCIAL_TAX_CLASS_LABELS,
  COMMERCIAL_TAX_REGISTRATION,
  type CommercialTaxClass,
} from '../lib/commercial/tax';
import {
  COMMERCIAL_SERVICE_LABELS,
  PAYMENT_ARRANGEMENT_LABELS,
  standardCommercialTerms,
  type CommercialServiceType,
  type PaymentArrangement,
} from '../config/commercial-terms';

interface CommercialScope {
  locations: Array<{
    propertyId: string;
    name: string;
    address: string;
    notes: string;
    areas: Array<{
      name: string;
      notes: string;
      tasks: Array<{
        name: string;
        frequency: string;
        monthlyCents: number;
        visitsPerMonth: number;
        taxClass?: string;
      }>;
    }>;
  }>;
  oneTimeCharges: Array<{ label: string; amountCents: number; category: string; taxClass?: string }>;
  addOns: Array<{ label: string; amountCents: number; recurring: boolean; taxClass?: string }>;
  supplies: string;
  equipment: string;
  crewRequirements: string;
  scheduleNotes: string;
  accessArrangements: string;
  specialRequirements: string;
  exclusions: string;
}

interface CommercialState {
  customers: Array<Record<string, unknown>>;
  properties: Array<Record<string, unknown>>;
  facilities: Array<Record<string, unknown>>;
  qualityGroups: Array<Record<string, unknown>>;
  qualityLoaded: boolean;
  proposals: Array<Record<string, unknown>>;
  contracts: Array<Record<string, unknown>>;
  editingId: string;
  editingProposal: Record<string, unknown> | null;
  scope: CommercialScope;
  propertyId: string;
  taxPreview: Record<string, unknown> | null;
  taxRegistration: Record<string, unknown> | null;
  exemptions: Array<Record<string, unknown>>;
}

function escUi(value: unknown): string {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function moneyUi(value: unknown): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(
    Number(value ?? 0) / 100,
  );
}

function titleUi(value: string): string {
  return value
    .replaceAll('_', ' ')
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function friendlyUi(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replaceAll('_', ' ').replace(/^\w/, (letter) => letter.toUpperCase());
}

function localTodayUi(days = 0): string {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
}

function emptyCommercialScope(): CommercialScope {
  return {
    locations: [],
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

interface CommercialScheduleContext {
  contractId: string;
  contract: Record<string, unknown>;
  properties: Array<Record<string, unknown>>;
  defaults: Record<string, { scopeNotes: string; accessInstructions: string }>;
  schedules: Array<Record<string, unknown>>;
}

let commercialScheduleState: CommercialScheduleContext | null = null;

let commercialPacketAssets: Array<Record<string, unknown>> = [];
let commercialAssetFamilies: Array<Record<string, unknown>> = [];
let commercialPacketDeliveries: Array<Record<string, unknown>> = [];
let commercialPacketLoaded = false;
let commercialPacketLoading = false;
let commercialPacketPreview: Record<string, unknown> | null = null;

const AGREEMENT_TERM_OPTIONS = [
  ['month_to_month', 'Month-to-month (0%)'],
  ['six_month', 'Six-month agreement (5%)'],
  ['annual', 'Annual agreement (7.5%)'],
  ['custom', 'Custom owner-approved term'],
] as const;

function commercialDiscountRuleFromForm(): Array<Record<string, unknown>> {
  const checked = (name: string): boolean =>
    document.querySelector<HTMLInputElement>(`[data-commercial-field="${name}"]`)?.checked ?? false;
  const proposal = commercialState.editingProposal ?? {};
  const rules: Array<Record<string, unknown>> = [];
  if (checked('discountFirstCleaning')) rules.push({ offer: 'first_cleaning_10' });
  if (checked('discountSixMonth')) rules.push({ offer: 'six_month_5' });
  if (checked('discountAnnual')) rules.push({ offer: 'annual_7_5' });
  if (checked('discountChurch')) rules.push({ offer: 'church_10' });
  if (checked('discountPriceMatch')) {
    const priceMatch = (proposal.priceMatch ?? {}) as Record<string, unknown>;
    if (priceMatch.id) {
      rules.push({
        offer: 'price_match',
        rateBps: Number(priceMatch.approved_rate_bps ?? priceMatch.approvedRateBps ?? 0),
        priceMatchId: String(priceMatch.id),
      });
    }
  }
  return rules;
}

function commercialInternalCostFromForm(): Record<string, number> {
  const value = (name: string): number | undefined => {
    const raw = document.querySelector<HTMLInputElement>(`[data-commercial-field="${name}"]`)?.value;
    if (raw === undefined || raw === '') return undefined;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : undefined;
  };
  const cost: Record<string, number> = {};
  const laborHours = value('costLaborHours');
  if (laborHours !== undefined) cost.laborHours = laborHours;
  const laborRate = value('costLaborRate');
  if (laborRate !== undefined) cost.laborCostPerHourCents = Math.round(laborRate * 100);
  for (const [field, key] of [
    ['costPayrollBurden', 'payrollBurdenBps'],
    ['costWorkersComp', 'workersCompBps'],
    ['costQualityAllowance', 'qualityAllowanceBps'],
    ['costPaymentProcessing', 'paymentProcessingBps'],
    ['costAdminOverhead', 'adminOverheadBps'],
  ] as const) {
    const parsed = value(field);
    if (parsed !== undefined) cost[key] = Math.round(parsed * 100);
  }
  for (const [field, key] of [
    ['costSupplies', 'suppliesCents'],
    ['costEquipment', 'equipmentCents'],
    ['costTravel', 'travelCents'],
    ['costSupervision', 'supervisionCents'],
  ] as const) {
    const parsed = value(field);
    if (parsed !== undefined) cost[key] = Math.round(parsed * 100);
  }
  return cost;
}

function commercialPriceMatchFromForm(): Record<string, unknown> | null {
  const value = (name: string): string =>
    document.querySelector<HTMLInputElement | HTMLTextAreaElement>(
      `[data-commercial-field="${name}"]`,
    )?.value.trim() ?? '';
  const competitorName = value('priceMatchCompetitor');
  if (!competitorName) return null;
  return {
    competitorName,
    proposalDate: value('priceMatchDate'),
    scopeSummary: value('priceMatchScope'),
    frequency: value('priceMatchFrequency'),
    quotedAmountCents: Math.round(Number(value('priceMatchQuoted') || 0) * 100),
    comparableAmountCents: Math.round(Number(value('priceMatchComparable') || 0) * 100),
    approvedRateBps: Math.round(Number(value('priceMatchRate') || 0) * 100),
    notes: value('priceMatchNotes'),
    status: 'approved',
  };
}

const COMMERCIAL_PACKET_PRESETS: Record<
  string,
  { label: string; kind: string; assetKinds: string[]; subject: string }
> = {
  company_introduction: {
    label: 'Company Introduction',
    kind: 'leave_behind',
    assetKinds: ['leave_behind'],
    subject: 'Sparkling Standard commercial cleaning introduction',
  },
  capability_statement: {
    label: 'Capability Statement',
    kind: 'capability_statement',
    assetKinds: ['capability_statement'],
    subject: 'Sparkling Standard commercial cleaning capability statement',
  },
  commercial_outreach: {
    label: 'Commercial Outreach Packet',
    kind: 'marketing',
    assetKinds: [
      'leave_behind',
      'capability_statement',
      'scope',
      'quality',
      'safety',
      'onboarding',
      'insurance_sheet',
    ],
    subject: 'Sparkling Standard commercial cleaning information',
  },
  vendor_qualification: {
    label: 'Full Vendor Qualification Package',
    kind: 'vendor_qualification',
    assetKinds: ['vendor_packet', 'insurance_sheet'],
    subject: 'Sparkling Standard commercial vendor qualification package',
  },
};

let commercialState: CommercialState = {
  customers: [],
  properties: [],
  facilities: [],
  qualityGroups: [],
  qualityLoaded: false,
  proposals: [],
  contracts: [],
  editingId: '',
  editingProposal: null,
  scope: emptyCommercialScope(),
  propertyId: '',
  taxPreview: null,
  taxRegistration: null,
  exemptions: [],
};

function commercialSetStatus(message: string, kind: 'info' | 'error' | 'success' = 'info'): void {
  const target = document.querySelector<HTMLElement>('[data-commercial-status]');
  if (!target) return;
  target.textContent = message;
  target.dataset.state = kind;
}

async function commercialApi<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('Accept', 'application/json');
  if (init.body) headers.set('Content-Type', 'application/json');
  const csrf = (window as unknown as { __ssAdminCsrf?: string }).__ssAdminCsrf ?? '';
  if (csrf && init.method && init.method !== 'GET') headers.set('X-CSRF-Token', csrf);
  const response = await fetch(path, { ...init, headers, credentials: 'same-origin' });
  const data = (await response.json().catch(() => ({}))) as T & {
    ok?: boolean;
    error?: string;
    details?: string[];
  };
  if (!response.ok || data.ok === false) {
    const error = new Error(data.error || `HTTP ${response.status}`) as Error & {
      details?: string[];
    };
    error.details = Array.isArray(data.details) ? data.details : [];
    throw error;
  }
  return data;
}

async function commercialPost(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  return commercialApi<Record<string, unknown>>('/api/admin/commercial', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

function commercialCustomerLabel(customer: Record<string, unknown>): string {
  return (
    String(customer.company_name ?? '').trim() ||
    [customer.first_name, customer.last_name].filter(Boolean).join(' ') ||
    String(customer.id ?? '')
  );
}

function commercialPropertyLabel(property: Record<string, unknown>): string {
  return (
    [property.label, property.line1, property.city, property.state].filter(Boolean).join(', ') ||
    String(property.id ?? '')
  );
}

function commercialDollars(value: unknown): string {
  return (Number(value ?? 0) / 100).toFixed(2);
}

export async function loadCommercial(): Promise<void> {
  commercialSetStatus('Loading commercial accounts…');
  const data = await commercialApi<{
    customers?: Array<Record<string, unknown>>;
    properties?: Array<Record<string, unknown>>;
    facilities?: Array<Record<string, unknown>>;
    proposals?: Array<Record<string, unknown>>;
    contracts?: Array<Record<string, unknown>>;
    taxRegistration?: Record<string, unknown>;
  }>('/api/admin/commercial');
  commercialState = {
    ...commercialState,
    customers: data.customers ?? [],
    properties: data.properties ?? [],
    facilities: data.facilities ?? data.properties ?? [],
    proposals: data.proposals ?? [],
    contracts: data.contracts ?? [],
    editingId: '',
    editingProposal: null,
    taxPreview: null,
    taxRegistration: (data.taxRegistration as Record<string, unknown> | undefined) ?? null,
    exemptions: [],
  };
  commercialSetStatus('');
  renderCommercial();
}

function commercialPropOptions(selected: string, customerId: string): string {
  const properties = commercialState.properties.filter(
    (property) => !customerId || String(property.customer_id) === customerId,
  );
  return `<option value="">No specific facility</option>${properties
    .map(
      (property) =>
        `<option value="${escUi(property.id)}"${String(property.id) === selected ? ' selected' : ''}>${escUi(commercialPropertyLabel(property))}</option>`,
    )
    .join('')}`;
}

function renderCommercial(): void {
  const target = document.querySelector<HTMLElement>('[data-commercial-workspace]');
  if (!target) return;
  const proposalRows = commercialState.proposals
    .map((proposal) => {
      const customer =
        [proposal.first_name, proposal.last_name].filter(Boolean).join(' ') ||
        proposal.company_name ||
        'Customer';
      const status = String(proposal.status ?? 'draft');
      const actions = [
        `<button class="btn btn--ghost btn--small" type="button" data-commercial-action="edit" data-id="${escUi(proposal.id)}">Open</button>`,
        `<button class="btn btn--ghost btn--small" type="button" data-commercial-action="proposal-preview" data-id="${escUi(proposal.id)}">Preview proposal</button>`,
        status === 'draft'
          ? `<button class="btn btn--secondary btn--small" type="button" data-commercial-action="publish" data-id="${escUi(proposal.id)}">Publish</button>`
          : '',
        status === 'published' || status === 'sent'
          ? `<button class="btn btn--ghost btn--small" type="button" data-commercial-action="preview-signing-packet" data-id="${escUi(proposal.id)}">Preview signing packet</button><button class="btn btn--primary btn--small" type="button" data-commercial-action="send" data-id="${escUi(proposal.id)}">Send for signature</button>`
          : '',
        proposal.signing_request_id
          ? `<button class="btn btn--ghost btn--small" type="button" data-commercial-action="signing-request" data-id="${escUi(proposal.signing_request_id)}">Review signing / executed copy</button>`
          : '',
        status === 'accepted' && !proposal.contract_id
          ? `<button class="btn btn--secondary btn--small" type="button" data-commercial-action="contract" data-id="${escUi(proposal.id)}">Activate contract</button>`
          : '',
        proposal.payment_arrangement === 'net_15' &&
        proposal.invoice_arrangement_status === 'requested'
          ? `<button class="btn btn--secondary btn--small" type="button" data-commercial-action="approve-invoice-arrangement" data-id="${escUi(proposal.id)}">Approve Net 15</button>`
          : '',
        proposal.contract_id
          ? `<button class="btn btn--ghost btn--small" type="button" data-commercial-action="open-contract" data-id="${escUi(proposal.contract_id)}">Contract</button>`
          : '',
        status !== 'accepted' && status !== 'archived'
          ? `<button class="btn btn--ghost btn--small" type="button" data-commercial-action="archive" data-id="${escUi(proposal.id)}">Archive</button>`
          : '',
      ]
        .filter(Boolean)
        .join('');
      return `<tr>
        <td>${escUi(proposal.proposal_number)}<br /><span class="admin-muted">${escUi(proposal.title)}</span></td>
        <td>${escUi(customer)}<br /><span class="admin-muted">${escUi(proposal.property_label || proposal.line1 || '')}</span></td>
        <td><span class="admin-status">${escUi(titleUi(status))}</span></td>
        <td>${escUi(moneyUi(proposal.recurring_total_cents))}<br /><span class="admin-muted">first ${escUi(moneyUi(proposal.first_invoice_total_cents))}</span></td>
        <td>${escUi(proposal.expiration_date || '—')}</td>
        <td><div class="admin-actions">${actions || '<span class="admin-muted">No action</span>'}</div></td>
      </tr>`;
    })
    .join('');
  const contractRows = commercialState.contracts
    .map((contract) => {
      const customer =
        [contract.first_name, contract.last_name].filter(Boolean).join(' ') ||
        contract.company_name ||
        'Customer';
      return `<tr>
        <td>${escUi(customer)}<br /><span class="admin-muted">${escUi(contract.property_label || contract.line1 || '')}</span></td>
        <td>${escUi(titleUi(String(contract.status ?? '')))}</td>
        <td>${escUi(titleUi(String(contract.billing_frequency ?? '')))} · ${escUi(contract.payment_terms)}</td>
        <td>${escUi(moneyUi(contract.recurring_total_cents))}</td>
        <td>${escUi(contract.next_invoice_date || '—')} <span class="admin-muted">(${escUi(contract.invoice_count ?? 0)} billed)</span></td>
        <td><div class="admin-actions">
          <button class="btn btn--secondary btn--small" type="button" data-commercial-action="schedule" data-id="${escUi(contract.id)}">Service schedule</button>
          <button class="btn btn--primary btn--small" type="button" data-commercial-action="invoice" data-id="${escUi(contract.id)}">Generate invoice</button>
          <button class="btn btn--ghost btn--small" type="button" data-commercial-action="send-checkout-link" data-id="${escUi(contract.id)}">Send first invoice link</button>
        </div></td>
      </tr>`;
    })
    .join('');
  const accountOptions = commercialState.customers
    .map(
      (customer) =>
        `<option value="${escUi(customer.id)}">${escUi(commercialCustomerLabel(customer))}</option>`,
    )
    .join('');
  const facilityMarkupById = new Map<string, string>();
  for (const facility of commercialState.facilities) {
    const customer = commercialState.customers.find((entry) => entry.id === facility.customer_id);
    const label = commercialPropertyLabel(facility);
    const search = [label, customer ? commercialCustomerLabel(customer) : ''].join(' ').toLowerCase();
    const proposalCount = Number(facility.proposal_count ?? 0);
    const contractCount = Number(facility.contract_count ?? 0);
    const contactCount = Number(facility.contact_count ?? 0);
    const walkthroughCount = Number(facility.walkthrough_count ?? 0);
    const jobCount = Number(facility.job_count ?? 0);
    const badges = [
      `${proposalCount} proposal${proposalCount === 1 ? '' : 's'}`,
      `${contractCount} contract${contractCount === 1 ? '' : 's'}`,
      `${contactCount} contact${contactCount === 1 ? '' : 's'}`,
      `${walkthroughCount} walkthrough${walkthroughCount === 1 ? '' : 's'}`,
      `${jobCount} job${jobCount === 1 ? '' : 's'}`,
    ];
    facilityMarkupById.set(String(facility.id), `<details class="admin-facility-row" data-facility-search="${escUi(search)}" data-facility-customer="${escUi(facility.customer_id)}">
        <summary>
          <span><strong>${escUi(label)}</strong><br /><span class="admin-muted">${escUi(String(facility.label || 'Facility'))}</span></span>
          <span class="admin-facility-row__badges">${badges.map((badge) => `<span class="admin-status">${escUi(badge)}</span>`).join('')}</span>
        </summary>
        <div class="admin-facility-row__body">
          <dl class="admin-definition">
            <dt>Account</dt><dd>${escUi(customer ? commercialCustomerLabel(customer) : 'Unlinked customer')}</dd>
            <dt>Access</dt><dd>${escUi(facility.access_notes || 'No access instructions recorded')}</dd>
            <dt>Parking</dt><dd>${escUi(facility.parking_notes || 'No parking notes recorded')}</dd>
            <dt>Usage</dt><dd>${escUi(String(facility.usage_type || 'residential'))}</dd>
          </dl>
          <div class="admin-actions">
            <button class="btn btn--ghost btn--small" type="button" data-commercial-action="property" data-id="${escUi(facility.id)}">Contacts &amp; walkthroughs</button>
            <button class="btn btn--secondary btn--small" type="button" data-commercial-action="new-for-facility" data-id="${escUi(facility.id)}" data-customer="${escUi(facility.customer_id)}">New proposal</button>
            <button class="btn btn--ghost btn--small" type="button" data-commercial-action="inspection-form" data-kind="walkthrough_form">Walkthrough form</button>
            <button class="btn btn--ghost btn--small" type="button" data-commercial-action="inspection-form" data-kind="inspection_form">Inspection form</button>
            <button class="btn btn--ghost btn--small" type="button" data-commercial-action="set-residential" data-id="${escUi(facility.id)}">Remove from facility view</button>
          </div>
        </div>
      </details>`);
  }
  const facilityGroups = new Map<string, { customer: Record<string, unknown> | undefined; facilities: Array<Record<string, unknown>> }>();
  for (const facility of commercialState.facilities) {
    const customerId = String(facility.customer_id ?? '');
    const group = facilityGroups.get(customerId) ?? {
      customer: commercialState.customers.find((entry) => entry.id === customerId),
      facilities: [],
    };
    group.facilities.push(facility);
    facilityGroups.set(customerId, group);
  }
  const facilityMarkup = [...facilityGroups.values()]
    .map((group) => {
      const customer = group.customer;
      const rows = group.facilities
        .map((facility) => facilityMarkupById.get(String(facility.id)) ?? '')
        .join('');
      return `<details class="admin-facility-account" data-facility-account data-facility-search="${escUi([customer ? commercialCustomerLabel(customer) : '', ...group.facilities.map((facility) => commercialPropertyLabel(facility))].join(' ').toLowerCase())}">
        <summary><strong>${escUi(customer ? commercialCustomerLabel(customer) : 'Unlinked customer')}</strong> <span class="admin-status">${group.facilities.length} facilit${group.facilities.length === 1 ? 'y' : 'ies'}</span></summary>
        <div class="admin-facility-account__body">${rows}</div>
      </details>`;
    })
    .join('');
  target.innerHTML = `
    <div class="admin-card">
      <h3>Proposals</h3>
      ${
        commercialState.proposals.length
          ? `<div class="admin-table-scroll"><table class="admin-table"><thead><tr><th>Proposal</th><th>Customer / facility</th><th>Status</th><th>Recurring / first invoice</th><th>Expires</th><th>Actions</th></tr></thead><tbody>${proposalRows}</tbody></table></div>`
          : '<p class="admin-muted">No commercial proposals yet.</p>'
      }
    </div>
    <div class="admin-card" style="margin-top:1rem;">
      <h3>Contracts and billing</h3>
      ${
        commercialState.contracts.length
          ? `<div class="admin-table-scroll"><table class="admin-table"><thead><tr><th>Customer / facility</th><th>Status</th><th>Billing / terms</th><th>Recurring</th><th>Next invoice</th><th>Action</th></tr></thead><tbody>${contractRows}</tbody></table></div>`
          : '<p class="admin-muted">No commercial contracts yet. A contract is created from an accepted proposal.</p>'
      }
    </div>
    <div class="admin-card" style="margin-top:1rem;">
      <h3>Facility accounts</h3>
      <p class="admin-muted">Only commercial, church and facility-based accounts appear here. Residential service properties are managed on each customer file. Each account can hold multiple facilities, contacts, walkthroughs, proposals and contracts.</p>
      <label>Find an account or facility <input type="search" data-commercial-facility-search placeholder="Customer, facility, address" /></label>
      <div class="admin-history" style="margin-top:.75rem;">${facilityMarkup || '<p class="admin-muted">No commercial or church facilities are recorded yet.</p>'}</div>
      <div data-commercial-property-panel style="margin-top:1rem;"></div>
      <details class="admin-detail-toggle" style="margin-top:1rem;">
        <summary>Add a facility to an existing commercial customer</summary>
        <form class="admin-form admin-form--grid" data-commercial-facility-form style="max-width:none;">
          <label>Customer <select name="customerId" required><option value="">Choose a customer</option>${accountOptions}</select></label>
          <label>Facility name <input name="label" maxlength="120" placeholder="HQ, Warehouse, Church campus" /></label>
          <label class="admin-field--wide">Street address <input name="line1" maxlength="300" required /></label>
          <label>Unit / suite <input name="line2" maxlength="60" /></label>
          <label>City <input name="city" maxlength="120" /></label>
          <label>State <select name="state"><option value="FL">Florida</option><option value="AL">Alabama</option></select></label>
          <label>ZIP <input name="postalCode" maxlength="10" /></label>
          <label class="admin-field--wide">Access instructions <textarea name="accessNotes" rows="2" maxlength="1000"></textarea></label>
          <label class="admin-field--wide">Parking notes <textarea name="parkingNotes" rows="2" maxlength="1000"></textarea></label>
          <div class="admin-field--wide admin-actions"><button class="btn btn--secondary btn--small" type="submit">Add facility</button></div>
        </form>
      </details>
      <details class="admin-detail-toggle" data-commercial-quality-wrap>
        <summary>Property data quality review</summary>
        <p class="admin-muted">Review normalized duplicate addresses, unlinked test records and safe consolidation. Nothing is merged or archived automatically.</p>
        <div class="admin-actions"><button class="btn btn--ghost btn--small" type="button" data-commercial-action="quality-load">Review duplicate properties</button></div>
        <div data-commercial-quality style="margin-top:.75rem;"></div>
      </details>
    </div>
    <div class="admin-card" style="margin-top:1rem;" data-commercial-packet-tools>
      <h3>Sales packets and vendor documents</h3>
      <p class="admin-muted">Select a prospect or account, preview the branded email and selected PDFs, then confirm the send. Private vendor documents require explicit owner approval.</p>
      <div data-commercial-packet-body><p class="admin-muted">Loading packet library...</p></div>
    </div>
    <div data-commercial-schedule-panel style="margin-top:1rem;"></div>
    <div data-commercial-editor style="margin-top:1rem;"></div>`;  if (commercialState.editingId) void renderCommercialEditor();
  void loadCommercialPacketTools();
}

async function loadCommercialPacketTools(force = false): Promise<void> {
  if (commercialPacketLoading || (commercialPacketLoaded && !force)) return;
  commercialPacketLoading = true;
  try {
    const [assets, deliveries, families] = await Promise.all([
      commercialApi<{ assets?: Array<Record<string, unknown>> }>(
        '/api/admin/commercial?view=sales_assets',
      ),
      commercialApi<{ deliveries?: Array<Record<string, unknown>> }>(
        '/api/admin/commercial?view=deliveries',
      ),
      commercialApi<{ families?: Array<Record<string, unknown>> }>(
        '/api/admin/commercial-assets?view=families',
      ),
    ]);
    commercialPacketAssets = assets.assets ?? [];
    commercialPacketDeliveries = deliveries.deliveries ?? [];
    commercialAssetFamilies = families.families ?? [];
    commercialPacketLoaded = true;
  } catch {
    commercialPacketAssets = [];
    commercialPacketDeliveries = [];
    commercialAssetFamilies = [];
  } finally {
    commercialPacketLoading = false;
    renderCommercialPacketTools();
  }
}

function renderCommercialPacketTools(): void {
  const target = document.querySelector<HTMLElement>('[data-commercial-packet-body]');
  if (!target) return;
  if (!commercialPacketAssets.length) {
    target.innerHTML = `<p class="admin-muted">No sales assets are registered yet. Upload the completed PDFs below or use Documents &amp; Agreements.</p>${commercialPacketUploadForm()}`;
    return;
  }
  const assetRows = commercialPacketAssets
    .filter((asset) => {
      const kind = String(asset.kind ?? '');
      return (
        String(asset.visibility ?? '') !== 'private' &&
        !kind.startsWith('private_') &&
        !['walkthrough_form', 'inspection_form'].includes(kind)
      );
    })
    .map((asset) => {
      const id = String(asset.id ?? '');
      const version = String(asset.version_label ?? '');
      return `<label class="admin-check"><input type="checkbox" data-packet-asset value="${escUi(id)}" /> <span>${escUi(asset.title)}${version ? ` <span class="admin-status">${escUi(version)}</span>` : ''}</span><br /><span class="admin-muted">${escUi(asset.kind)} - ${escUi(asset.filename)}</span></label>`;
    })
    .join('');
  const assetLibrary = commercialAssetFamilies
    .map((family) => {
      const active = (family.active ?? null) as Record<string, unknown> | null;
      const versions = Array.isArray(family.versions) ? (family.versions as Array<Record<string, unknown>>) : [];
      const familyKey = String(family.familyKey ?? '');
      const kind = String(family.kind ?? '');
      const confidentiality = String(family.confidentiality ?? '');
      const versionRows = versions
        .map((version) => {
          const isActive = String(version.status) === 'active';
          return `<tr>
            <td>${escUi(version.version_label || '(unlabelled)')}${isActive ? ' <span class="admin-status">Active</span>' : ''}<br /><span class="admin-muted">${escUi(version.filename)} · ${escUi(version.created_at)}</span></td>
            <td>${escUi(version.status)}${version.archived_reason ? `<br /><span class="admin-muted">${escUi(version.archived_reason)}</span>` : ''}</td>
            <td><div class="admin-actions">
              <button class="btn btn--ghost btn--small" type="button" data-commercial-action="asset-preview" data-id="${escUi(version.id)}">Preview</button>
              <a class="btn btn--ghost btn--small" href="/api/admin/commercial-assets?view=download&id=${encodeURIComponent(String(version.id))}">Download</a>
              ${isActive ? '' : `<button class="btn btn--ghost btn--small" type="button" data-commercial-action="asset-restore" data-id="${escUi(version.id)}" data-replace-current="${active ? 'true' : 'false'}">Restore</button>`}
            </div>
            ${isActive ? '' : `<details style="margin-top:.35rem;"><summary>Map to family / set version</summary><form class="admin-form admin-form--grid" data-commercial-asset-family data-id="${escUi(version.id)}" style="max-width:none;"><label>Family key <input name="familyKey" value="${escUi(familyKey)}" /></label><label>Version label <input name="versionLabel" value="${escUi(version.version_label ?? '')}" /></label><div class="admin-actions"><button class="btn btn--ghost btn--small" type="submit">Save mapping</button></div></form></details>`}
            </td>
          </tr>`;
        })
        .join('');
      return `<details class="admin-record" style="margin-bottom:.6rem;">
        <summary><strong>${escUi(family.title || kind)}</strong> <span class="admin-muted">${escUi(kind)} · ${escUi(familyKey)} · ${Array.isArray(family.versions) ? family.versions.length : 0} version(s)</span>${confidentiality !== 'customer_facing' ? ` <span class="admin-status">${escUi(confidentiality)}</span>` : ''}</summary>
        ${active ? `<p class="admin-muted">Active: ${escUi(active.version_label)} · ${escUi(active.filename)} · SHA-256 ${escUi(String(active.sha256 ?? '').slice(0, 16))}…</p>` : '<p class="admin-status">No active version.</p>'}
        <div class="admin-table-scroll"><table class="admin-table"><thead><tr><th>Version</th><th>Status</th><th>Actions</th></tr></thead><tbody>${versionRows}</tbody></table></div>
        <div class="admin-form admin-form--grid">
          <form class="admin-form admin-form--grid" data-commercial-asset-replace data-id="${escUi(active?.id ?? '')}" style="grid-column:1/-1;max-width:none;">
            <label>Replace active PDF <input type="file" name="file" accept="application/pdf" required /></label>
            <label>New version label <input name="versionLabel" placeholder="Version 3.1" required /></label>
            <label>Effective date <input name="effectiveDate" type="date" /></label>
            <label>Notes <input name="notes" placeholder="Reason for replacement" /></label>
            <div class="admin-field--wide admin-actions"><button class="btn btn--secondary btn--small" type="submit" ${active ? '' : 'disabled'}>Replace active version</button></div>
          </form>
          ${active ? `<form class="admin-form admin-form--grid" data-commercial-asset-archive data-id="${escUi(active.id)}" style="grid-column:1/-1;max-width:none;">
            <label>Archive reason <input name="reason" placeholder="Superseded, withdrawn, incorrect version" /></label>
            <div class="admin-actions"><button class="btn btn--ghost btn--small" type="submit">Archive active version</button></div>
          </form>` : ''}
        </div>
      </details>`;
    })
    .join('');
  const privateAssets = commercialPacketAssets.filter((asset) => {
    const kind = String(asset.kind ?? '');
    return String(asset.visibility ?? '') === 'private' || kind.startsWith('private_');
  });
  const vendorAssetRows = privateAssets
    .map((asset) => `<label class="admin-check"><input type="checkbox" data-vendor-asset value="${escUi(asset.id)}" /> <span>${escUi(asset.title)} <span class="admin-status">${escUi(asset.version_label || 'private')}</span></span><br /><span class="admin-muted">${escUi(asset.kind)} - ${escUi(asset.filename)}</span></label>`)
    .join('');
  const vendorPanel = `<details class="admin-detail-toggle" style="margin-top:1rem;" data-vendor-delivery>
    <summary>Authorized vendor credential delivery</summary>
    <p class="admin-muted">Certificates, W-9s, bonds and registration records are never added to a general marketing packet. Record the authorized recipient and purpose, then send only the selected private documents.</p>
    ${vendorAssetRows || '<p class="admin-muted">No private vendor documents are registered.</p>'}
    <div class="admin-form admin-form--grid">
      <label>Recipient name <input data-vendor-field="recipientName" /></label>
      <label>Recipient email <input type="email" data-vendor-field="recipientEmail" /></label>
      <label>Organization <input data-vendor-field="recipientOrganization" /></label>
      <label>Purpose <input data-vendor-field="purpose" placeholder="Vendor onboarding verification" /></label>
    </div>
    <div class="admin-actions"><button class="btn btn--secondary btn--small" type="button" data-commercial-action="send-vendor-documents">Send authorized vendor documents</button></div>
  </details>`;
  const assetPreview = '<div data-commercial-asset-preview style="margin-top:1rem;"></div>';
  const customerOptions = commercialState.customers
    .map((customer) => `<option value="${escUi(customer.id)}" data-email="${escUi(customer.email ?? '')}" data-name="${escUi(commercialCustomerLabel(customer))}">${escUi(commercialCustomerLabel(customer))}</option>`)
    .join('');
  const deliveryRows = commercialPacketDeliveries
    .slice(0, 10)
    .map((delivery) => `<div class="admin-record"><p><strong>${escUi(delivery.subject)}</strong> - ${escUi(delivery.recipient_email)}</p><p class="admin-muted">${escUi(delivery.packet_kind)} - ${escUi(delivery.status)} - ${escUi(delivery.created_at)}${delivery.provider_status ? ` - provider ${escUi(delivery.provider_status)}` : ''}</p></div>`)
    .join('');
  const preview = commercialPacketPreview
    ? `<div class="admin-record">
        <div class="admin-detail-head"><div><p><strong>${escUi(commercialPacketPreview.subject)}</strong></p><p class="admin-muted">To: ${escUi((commercialPacketPreview as Record<string, unknown>).recipient ?? '')}</p></div><span class="admin-status">Preview only</span></div>
        <p class="admin-muted">Attachments: ${Array.isArray(commercialPacketPreview.attachments) ? commercialPacketPreview.attachments.map((item) => escUi((item as Record<string, unknown>).title)).join(', ') : 'none'}</p>
        <iframe class="admin-preview-frame" data-commercial-packet-preview-frame title="Commercial packet email preview" sandbox="allow-same-origin" style="height:24rem;"></iframe>
      </div>`
    : '';
  target.innerHTML = `
    <div class="admin-card" style="background:#fbf7f1;margin-bottom:.85rem;">
      <h4 style="margin:0 0 .35rem;">Quick sales packets</h4>
      <p class="admin-muted" style="margin:0 0 .55rem;">Choose the approved customer-facing material, then review the recipient, subject, personalized introduction, attachments and email preview before confirming the send. Internal inspection forms, safety checklists, owner field guides and reference registers are never added automatically.</p>
      <div class="admin-actions">
        <button class="btn btn--secondary btn--small" type="button" data-commercial-action="packet-preset" data-preset="company_introduction">Company Introduction</button>
        <button class="btn btn--secondary btn--small" type="button" data-commercial-action="packet-preset" data-preset="capability_statement">Capability Statement</button>
        <button class="btn btn--secondary btn--small" type="button" data-commercial-action="packet-preset" data-preset="commercial_outreach">Commercial Outreach Packet</button>
        <button class="btn btn--secondary btn--small" type="button" data-commercial-action="packet-preset" data-preset="vendor_qualification">Full Vendor Qualification Package</button>
      </div>
    </div>
    <div class="admin-form admin-form--grid">
      <label>Customer / prospect <select data-packet-customer><option value="">Choose a customer</option>${customerOptions}</select></label>
      <label>Packet category <select data-packet-kind>
        <option value="vendor_qualification">Vendor qualification package</option>
        <option value="capability_statement">Capability statement</option>
        <option value="leave_behind">Commercial leave-behind</option>
        <option value="private_vendor_documents">Private vendor documents</option>
        <option value="marketing">Other marketing packet</option>
      </select></label>
      <label>Recipient email <input type="email" data-packet-recipient placeholder="recipient@company.com" /></label>
      <label class="admin-field--wide">Subject <input data-packet-subject maxlength="200" placeholder="Sparkling Standard commercial cleaning information" /></label>
      <label class="admin-field--wide">Personalized introduction <textarea rows="3" data-packet-introduction placeholder="A short, specific note for this business."></textarea></label>
    </div>
    <div class="admin-form admin-form--grid"><div class="admin-field--wide"><strong>Attachments</strong><div class="admin-history">${assetRows}</div></div></div>
    <label class="admin-check"><input type="checkbox" data-packet-private /> I approve including private vendor documents (certificates, W-9, registration) in this send.</label>
    <div class="admin-actions">
      <button class="btn btn--secondary btn--small" type="button" data-commercial-action="preview-packet">Preview recipient email and packet</button>
      <button class="btn btn--primary btn--small" type="button" data-commercial-action="send-packet">Confirm and send</button>
    </div>
    ${preview}
    <h4>Recent packet deliveries</h4>
    ${deliveryRows || '<p class="admin-muted">No packet deliveries recorded.</p>'}
    <h4 style="margin-top:1rem;">Commercial asset library</h4>
    <p class="admin-muted">One active version per logical document family. Replacement is atomic; historical versions and R2 bytes are preserved. Preview opens full-size in this workspace.</p>
    ${assetLibrary || '<p class="admin-muted">No asset families registered.</p>'}
    ${assetPreview}
    ${vendorPanel}
    ${commercialPacketUploadForm()}
  `;
  if (commercialPacketPreview?.html) {
    const frame = target.querySelector<HTMLIFrameElement>('[data-commercial-packet-preview-frame]');
    if (frame) frame.srcdoc = String(commercialPacketPreview.html);
  }
}

function commercialPacketUploadForm(): string {
  return `<details class="admin-detail-toggle" style="margin-top:1rem;"><summary>Upload a sales or vendor PDF</summary>
    <form class="admin-form admin-form--grid" data-commercial-asset-form enctype="multipart/form-data">
      <label>PDF file <input type="file" name="file" accept="application/pdf" required /></label>
      <label>Kind <select name="kind">
        <option value="capability_statement">Capability statement</option>
        <option value="leave_behind">Leave-behind</option>
        <option value="vendor_packet">Vendor qualification package</option>
        <option value="private_gl">Private general liability certificate</option>
        <option value="private_wc">Private workers' compensation certificate</option>
        <option value="private_bond">Private bond certificate</option>
        <option value="private_w9">Private W-9</option>
        <option value="private_registration">Private business registration</option>
        <option value="private_endorsement">Private additional-insured endorsement</option>
        <option value="other">Other</option>
      </select></label>
      <label>Title <input name="title" required /></label>
      <label>Family key <input name="familyKey" placeholder="leave_behind" /></label>
      <label>Version label <input name="versionLabel" placeholder="Version 3.1" /></label>
      <label>Packet role <input name="packetRole" placeholder="leave_behind, capability, vendor_packet" /></label>
      <label>Effective date <input name="effectiveDate" type="date" /></label>
      <label>Expiration date <input name="expirationDate" type="date" /></label>
      <label class="admin-field--wide">Notes <input name="notes" placeholder="Owner review notes" /></label>
      <div class="admin-field--wide admin-actions"><button class="btn btn--secondary btn--small" type="submit">Upload PDF</button></div>
    </form>
  </details>`;
}

function packetSelection(): { assetIds: string[]; includePrivate: boolean } {
  const assetIds = [...document.querySelectorAll<HTMLInputElement>('[data-packet-asset]:checked')].map((input) => input.value);
  const includePrivate = document.querySelector<HTMLInputElement>('[data-packet-private]')?.checked ?? false;
  return { assetIds, includePrivate };
}

function packetFormValues(): Record<string, unknown> {
  const customerSelect = document.querySelector<HTMLSelectElement>('[data-packet-customer]');
  const selected = customerSelect?.selectedOptions[0];
  const { assetIds, includePrivate } = packetSelection();
  return {
    customerId: customerSelect?.value ?? '',
    customerName: selected?.dataset.name ?? '',
    recipient: document.querySelector<HTMLInputElement>('[data-packet-recipient]')?.value.trim() ?? '',
    packetKind: document.querySelector<HTMLSelectElement>('[data-packet-kind]')?.value ?? 'marketing',
    subject: document.querySelector<HTMLInputElement>('[data-packet-subject]')?.value.trim() ?? '',
    introduction: document.querySelector<HTMLTextAreaElement>('[data-packet-introduction]')?.value.trim() ?? '',
    assetIds,
    includePrivate,
    ...(Array.isArray(commercialPacketPreview?.snapshot)
      ? { expectedSnapshot: commercialPacketPreview.snapshot }
      : {}),
  };
}

async function uploadCommercialAsset(form: HTMLFormElement): Promise<void> {
  const data = new FormData(form);
  const csrf = (window as unknown as { __ssAdminCsrf?: string }).__ssAdminCsrf ?? '';
  const response = await fetch('/api/admin/commercial-assets', {
    method: 'POST',
    headers: { 'X-CSRF-Token': csrf },
    body: data,
  });
  const payload = (await response.json().catch(() => ({}))) as { ok?: boolean; error?: string };
  if (!response.ok || !payload.ok) throw new Error(payload.error ?? 'asset_upload_failed');
  commercialSetStatus('PDF uploaded to the private sales library.', 'success');
  commercialPacketLoaded = false;
  await loadCommercialPacketTools(true);
}

async function replaceCommercialAssetUi(form: HTMLFormElement): Promise<void> {
  const data = new FormData(form);
  data.set('replacesId', form.dataset.id ?? '');
  const csrf = (window as unknown as { __ssAdminCsrf?: string }).__ssAdminCsrf ?? '';
  const response = await fetch('/api/admin/commercial-assets', {
    method: 'POST',
    headers: { 'X-CSRF-Token': csrf },
    body: data,
  });
  const payload = (await response.json().catch(() => ({}))) as { ok?: boolean; error?: string };
  if (!response.ok || !payload.ok) throw new Error(payload.error ?? 'asset_replace_failed');
  commercialSetStatus('Active document replaced. The prior version remains in history.', 'success');
  commercialPacketLoaded = false;
  await loadCommercialPacketTools(true);
}

async function archiveCommercialAssetUi(form: HTMLFormElement): Promise<void> {
  const reason = new FormData(form).get('reason')?.toString().trim() ?? '';
  await commercialApi('/api/admin/commercial-assets', {
    method: 'POST',
    body: JSON.stringify({ action: 'archive', id: form.dataset.id ?? '', reason }),
  });
  commercialSetStatus('Document version archived. Its bytes and history remain available.', 'success');
  commercialPacketLoaded = false;
  await loadCommercialPacketTools(true);
}

function commercialScopeFromProposal(proposal: Record<string, unknown>): CommercialScope {
  const scope = (proposal.scope ?? {}) as Partial<CommercialScope>;
  const locations = Array.isArray(scope.locations)
    ? scope.locations.map((location) => ({
        ...location,
        areas: Array.isArray(location.areas)
          ? location.areas.map((area) => ({
              ...area,
              tasks: Array.isArray(area.tasks)
                ? area.tasks.map((task) => ({
                    ...task,
                    visitsPerMonth: Number(task.visitsPerMonth) > 0 ? Number(task.visitsPerMonth) : 1,
                  }))
                : [],
            }))
          : [],
      }))
    : [];
  return {
    locations,
    oneTimeCharges: Array.isArray(scope.oneTimeCharges)
      ? scope.oneTimeCharges.map((charge) => ({
          ...charge,
          category: String(charge.category ?? 'other'),
        }))
      : [],
    addOns: Array.isArray(scope.addOns) ? scope.addOns : [],
    supplies: String(scope.supplies ?? ''),
    equipment: String(scope.equipment ?? ''),
    crewRequirements: String(scope.crewRequirements ?? ''),
    scheduleNotes: String(scope.scheduleNotes ?? ''),
    accessArrangements: String(scope.accessArrangements ?? ''),
    specialRequirements: String(scope.specialRequirements ?? ''),
    exclusions: String(scope.exclusions ?? ''),
  };
}

function commercialTaxClassOptions(selected: unknown): string {
  return (Object.keys(COMMERCIAL_TAX_CLASS_LABELS) as CommercialTaxClass[])
    .map(
      (value) =>
        `<option value="${escUi(value)}"${String(selected ?? '') === value ? ' selected' : ''}>${escUi(COMMERCIAL_TAX_CLASS_LABELS[value])}</option>`,
    )
    .join('');
}

function commercialTaskRow(
  taskIndex: number,
  task: {
    name: string;
    frequency: string;
    monthlyCents: number;
    visitsPerMonth: number;
    taxClass?: string;
  },
): string {
  return `<tr data-commercial-task data-task-index="${taskIndex}">
    <td><input data-task-field="name" value="${escUi(task.name)}" placeholder="Task" /></td>
    <td><input data-task-field="frequency" value="${escUi(task.frequency)}" placeholder="e.g. 3x weekly" /></td>
    <td><input data-task-field="visits" type="number" min="1" max="31" step="1" value="${escUi(task.visitsPerMonth || 1)}" /></td>
    <td><input data-task-field="monthly" type="number" min="0" step="0.01" value="${escUi(commercialDollars(task.monthlyCents))}" /></td>
    <td><select data-task-field="taxClass">${commercialTaxClassOptions(task.taxClass)}</select></td>
    <td><button class="btn btn--ghost btn--small" type="button" data-commercial-action="remove-task" data-task="${taskIndex}">Remove</button></td>
  </tr>`;
}

function commercialAreaBlock(
  areaIndex: number,
  area: {
    name: string;
    notes: string;
    tasks: Array<{
      name: string;
      frequency: string;
      monthlyCents: number;
      visitsPerMonth: number;
      taxClass?: string;
    }>;
  },
): string {
  const rows = area.tasks
    .map((task, taskIndex) => commercialTaskRow(taskIndex, task))
    .join('');
  return `<div class="admin-record" data-commercial-area data-area-index="${areaIndex}">
    <div class="admin-form admin-form--grid">
      <label>Area / room group <input data-area-field="name" value="${escUi(area.name)}" placeholder="Offices, restrooms, lobby" /></label>
      <label>Area notes <input data-area-field="notes" value="${escUi(area.notes)}" /></label>
    </div>
    <div class="admin-table-scroll"><table class="admin-table"><thead><tr><th>Task</th><th>Frequency</th><th>Visits / month</th><th>Price / period</th><th>Sales-tax treatment</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>
    <div class="admin-actions"><button class="btn btn--ghost btn--small" type="button" data-commercial-action="add-task">Add task</button><button class="btn btn--ghost btn--small" type="button" data-commercial-action="remove-area">Remove area</button></div>
  </div>`;
}

function commercialLocationBlock(
  location: CommercialScope['locations'][number],
): string {
  const areas = location.areas
    .map((area, areaIndex) => commercialAreaBlock(areaIndex, area))
    .join('');
  return `<div class="admin-record" data-commercial-location>
    <div class="admin-form admin-form--grid">
      <label>Facility <select data-location-field="propertyId">${commercialPropOptions(location.propertyId, String(commercialState.editingProposal?.customer_id ?? ''))}</select></label>
      <label>Location name <input data-location-field="name" value="${escUi(location.name)}" placeholder="Facility or site name" /></label>
      <label>Address / instructions <input data-location-field="address" value="${escUi(location.address)}" /></label>
      <label>Location notes <input data-location-field="notes" value="${escUi(location.notes)}" /></label>
    </div>
    ${areas}
    <div class="admin-actions"><button class="btn btn--ghost btn--small" type="button" data-commercial-action="add-area">Add area</button><button class="btn btn--ghost btn--small" type="button" data-commercial-action="remove-location">Remove location</button></div>
  </div>`;
}

function commercialChargeRow(
  index: number,
  charge: { label: string; amountCents: number; category: string; taxClass?: string },
): string {
  const categories = [
    ['cleaning', 'Cleaning service'],
    ['addon', 'Add-on'],
    ['fee', 'Fee'],
    ['travel', 'Travel'],
    ['other', 'Other / non-service'],
  ];
  return `<tr data-commercial-charge data-charge-index="${index}"><td><input data-charge-field="label" value="${escUi(charge.label)}" placeholder="Charge description" /></td><td><select data-charge-field="category">${categories.map(([value, label]) => `<option value="${value}"${charge.category === value ? ' selected' : ''}>${label}</option>`).join('')}</select></td><td><input data-charge-field="amount" type="number" min="0" step="0.01" value="${escUi(commercialDollars(charge.amountCents))}" /></td><td><select data-charge-field="taxClass">${commercialTaxClassOptions(charge.taxClass)}</select></td><td><button class="btn btn--ghost btn--small" type="button" data-commercial-action="remove-charge" data-charge="${index}">Remove</button></td></tr>`;
}

function commercialCurrentCustomerId(): string {
  return (
    commercialState.editingProposal?.customer_id?.toString() ??
    document.querySelector<HTMLSelectElement>('[data-commercial-field="customerId"]')?.value ??
    ''
  );
}

function commercialCurrentPropertyId(): string {
  return (
    document.querySelector<HTMLSelectElement>('[data-commercial-field="propertyId"]')?.value ??
    commercialState.editingProposal?.property_id?.toString() ??
    ''
  );
}

function commercialCurrentServiceType(): string {
  return (
    document.querySelector<HTMLSelectElement>('[data-commercial-field="serviceType"]')?.value ??
    commercialState.editingProposal?.service_type?.toString() ??
    'commercial'
  );
}

async function refreshCommercialTaxPreview(): Promise<void> {
  const customerId = commercialCurrentCustomerId();
  const target = document.querySelector<HTMLElement>('[data-commercial-tax-panel]');
  if (!target) return;
  if (!customerId) {
    target.textContent = 'Choose a customer and facility to determine the service-location tax jurisdiction.';
    return;
  }
  try {
    const [preview, exemptions] = await Promise.all([
      commercialPost({
        action: 'preview_tax',
        customerId,
        propertyId: commercialCurrentPropertyId(),
        serviceType: commercialCurrentServiceType(),
        scope: collectCommercialScope(),
      }),
      commercialApi<{ exemptions?: Array<Record<string, unknown>> }>(
        `/api/admin/commercial?view=tax_exemptions&customerId=${encodeURIComponent(customerId)}`,
      ).catch(() => ({ exemptions: [] as Array<Record<string, unknown>> })),
    ]);
    commercialState.taxPreview = (preview.tax as Record<string, unknown> | undefined) ?? null;
    commercialState.exemptions = exemptions.exemptions ?? [];
    renderCommercialTaxPanel();
  } catch (error) {
    target.textContent = friendlyUi(error);
    target.dataset.state = 'error';
  }
}

function renderCommercialTaxPanel(): void {
  const target = document.querySelector<HTMLElement>('[data-commercial-tax-panel]');
  if (!target) return;
  const tax = commercialState.taxPreview;
  const proposal = commercialState.editingProposal;
  const registration = commercialState.taxRegistration ?? { ...COMMERCIAL_TAX_REGISTRATION };
  const jurisdiction = (tax?.jurisdiction ?? {}) as Record<string, unknown>;
  const treatment = String(tax?.treatment ?? '');
  const ratePercent = Number(tax?.rateBps ?? 0) / 100;
  const canPublish = tax?.canPublish === true;
  const exemptionRows = commercialState.exemptions
    .map(
      (row) =>
        `<li><strong>${escUi(row.certificate_number || 'No certificate number')}</strong> — ${escUi(titleUi(String(row.status ?? 'pending')))}${row.expiration_date ? ` — expires ${escUi(row.expiration_date)}` : ''}${row.document_reference ? ` — ${escUi(row.document_reference)}` : ''} <button class="btn btn--ghost btn--small" type="button" data-commercial-action="revoke-tax-exemption" data-exemption="${escUi(row.id)}">Revoke</button></li>`,
    )
    .join('');
  const override = (proposal?.taxOverride ?? {}) as Record<string, unknown>;
  target.innerHTML = `<div class="admin-record" style="margin:0;">
    <h4 style="margin-top:0;">Service-location sales tax</h4>
    <p><strong>Jurisdiction:</strong> ${escUi(String(jurisdiction.label ?? 'Not established'))} &middot;
      <strong>Rate:</strong> ${ratePercent > 0 ? `${ratePercent.toFixed(2)}%` : '0.00%'} &middot;
      <strong>Status:</strong> ${escUi(titleUi(treatment || 'not calculated'))} &middot;
      <strong>Publishable:</strong> ${canPublish ? 'yes' : 'no'}</p>
    <p class="admin-muted">${escUi(String(tax?.note ?? 'Tax is determined from the verified facility address and the classification of each service line.'))}</p>
    ${jurisdiction.source ? `<p class="admin-muted">Rate source: ${escUi(String(jurisdiction.source))}${jurisdiction.effectiveThrough ? `; verified through ${escUi(String(jurisdiction.effectiveThrough))}` : ''}</p>` : ''}
    ${treatment === 'review_required' ? '<p class="admin-status" data-state="error">Tax review is required. Classify every service line or record a documented owner override before publishing.</p>' : ''}
    ${treatment === 'exempt' ? '<p class="admin-status" data-state="success">Exempt sale using a current certificate. Confirm the exempt organization pays directly.</p>' : ''}
    <p class="admin-muted"><strong>Registration:</strong> ${escUi(String(registration.label ?? 'Florida sales-tax registration not verified in this system'))}. ${escUi(String(registration.ownerAction ?? ''))}</p>
    <details class="admin-detail-toggle" style="margin-top:0.75rem;"><summary>Private exemption certificate (owner only)</summary>
      <p class="admin-muted">The 10% church discount is not a tax exemption. A current Florida Consumer's Certificate of Exemption (Form DR-14) is required, and the exempt organization must pay directly. Certificate data is private.</p>
      <ul>${exemptionRows || '<li>No exemption certificate recorded.</li>'}</ul>
      <div class="admin-form admin-form--grid">
        <label>Certificate number <input data-tax-exemption-field="certificateNumber" /></label>
        <label>Status <select data-tax-exemption-field="status"><option value="verified">Verified</option><option value="pending">Pending</option><option value="expired">Expired</option><option value="missing">Missing</option></select></label>
        <label>Effective date <input data-tax-exemption-field="effectiveDate" type="date" /></label>
        <label>Expiration date <input data-tax-exemption-field="expirationDate" type="date" /></label>
        <label class="admin-field--wide">Private document reference <input data-tax-exemption-field="documentReference" placeholder="Private R2 key or owner record reference" /></label>
        <label class="admin-field--wide">Notes <textarea data-tax-exemption-field="notes" rows="2"></textarea></label>
      </div>
      <div class="admin-actions"><button class="btn btn--secondary btn--small" type="button" data-commercial-action="save-tax-exemption">Save exemption certificate</button></div>
    </details>
    ${override.zeroTax ? '<p class="admin-muted">Documented owner override recorded. Reason and evidence are retained with the proposal.</p>' : ''}
  </div>`;
}
async function renderCommercialEditor(): Promise<void> {
  const target = document.querySelector<HTMLElement>('[data-commercial-editor]');
  if (!target) return;
  const proposal = commercialState.editingProposal;
  const scope = commercialState.scope;
  const locations = scope.locations.map(commercialLocationBlock).join('');
  const charges = scope.oneTimeCharges
    .map((charge, index) => commercialChargeRow(index, charge))
    .join('');
  const addOns = scope.addOns
    .map(
      (addOn, index) =>
        `<tr data-commercial-addon data-addon-index="${index}"><td><input data-addon-field="label" value="${escUi(addOn.label)}" /></td><td><input data-addon-field="amount" type="number" min="0" step="0.01" value="${escUi(commercialDollars(addOn.amountCents))}" /></td><td><label><input type="checkbox" data-addon-field="recurring"${addOn.recurring ? ' checked' : ''} /> Recurring</label></td><td><select data-addon-field="taxClass">${commercialTaxClassOptions(addOn.taxClass)}</select></td><td><button class="btn btn--ghost btn--small" type="button" data-commercial-action="remove-addon" data-addon="${index}">Remove</button></td></tr>`,
    )
    .join('');
  const customerOptions = commercialState.customers
    .map(
      (customer) =>
        `<option value="${escUi(customer.id)}"${String(proposal?.customer_id ?? '') === String(customer.id) ? ' selected' : ''}>${escUi(commercialCustomerLabel(customer))}</option>`,
    )
    .join('');
  const status = String(proposal?.status ?? 'draft');
  const revisionAllowed = Boolean(proposal) && status !== 'accepted' && status !== 'archived';
  const serviceType = (String(proposal?.service_type ?? 'commercial') as CommercialServiceType) || 'commercial';
  const defaultTerms = String(proposal?.terms ?? '') || standardCommercialTerms(serviceType);
  const agreementTerm = String(proposal?.agreement_term ?? 'month_to_month');
  const activeRules = Array.isArray(proposal?.discountRules)
    ? (proposal.discountRules as Array<Record<string, unknown>>)
    : [];
  const hasOffer = (offer: string): boolean =>
    activeRules.some((rule) => String(rule.offer) === offer);
  const priceMatch = (proposal?.priceMatch ?? {}) as Record<string, unknown>;
  const internalCost = (proposal?.internalCost ?? {}) as Record<string, unknown>;
  const margin = (proposal?.margin ?? {}) as Record<string, unknown>;
  const marginWarnings = Array.isArray(margin.warnings) ? (margin.warnings as string[]) : [];
  const marginPercent = (bps: unknown): string =>
    Number.isFinite(Number(bps)) ? `${(Number(bps) / 100).toFixed(1)}%` : 'not calculated';
  const pricingSummary = `<div class="admin-record" style="margin:0.75rem 0;">
    <p><strong>First invoice savings:</strong> ${moneyUi(proposal?.first_invoice_discount_cents ?? 0)} &middot;
    <strong>Ongoing savings:</strong> ${moneyUi(proposal?.recurring_discount_cents ?? 0)} &middot;
    <strong>First invoice:</strong> ${moneyUi(proposal?.first_invoice_total_cents ?? 0)} &middot;
    <strong>Ongoing invoice:</strong> ${moneyUi(proposal?.ongoing_invoice_total_cents ?? 0)}</p>
    <p class="admin-muted">Savings: ${escUi((proposal?.appliedOfferLabels as string[] | undefined)?.join(', ') || 'none applied')}. At most one discount applies to each eligible service charge; the largest eligible discount controls.</p>
  </div>`;
  const marginPanel = proposal
    ? `<details class="admin-detail-toggle" style="margin-top:0.75rem;"><summary>Internal profitability review (owner only)</summary>
      <p class="admin-muted">Net recurring revenue after savings: <strong>${moneyUi(margin.netRevenueCents ?? 0)}</strong>; gross margin: <strong>${marginPercent(margin.grossMarginBps)}</strong>; operating margin after allocated overhead: <strong>${marginPercent(margin.operatingMarginBps)}</strong>.</p>
      ${marginWarnings.length ? `<p class="admin-status" data-state="error">Review required: ${escUi(marginWarnings.join(', '))}</p>` : '<p class="admin-muted">No margin threshold warning recorded.</p>'}
      <div class="admin-form admin-form--grid">
        <label>Estimated labor hours <input data-commercial-field="costLaborHours" type="number" min="0" step="0.01" value="${escUi(internalCost.laborHours ?? '')}" /></label>
        <label>Labor cost / hour $ <input data-commercial-field="costLaborRate" type="number" min="0" step="0.01" value="${escUi(internalCost.laborCostPerHourCents ? Number(internalCost.laborCostPerHourCents) / 100 : '')}" /></label>
        <label>Payroll burden % <input data-commercial-field="costPayrollBurden" type="number" min="0" step="0.01" value="${escUi(internalCost.payrollBurdenBps ? Number(internalCost.payrollBurdenBps) / 100 : '')}" /></label>
        <label>Workers comp % <input data-commercial-field="costWorkersComp" type="number" min="0" step="0.01" value="${escUi(internalCost.workersCompBps ? Number(internalCost.workersCompBps) / 100 : '')}" /></label>
        <label>Supplies $ <input data-commercial-field="costSupplies" type="number" min="0" step="0.01" value="${escUi(internalCost.suppliesCents ? Number(internalCost.suppliesCents) / 100 : '')}" /></label>
        <label>Equipment allocation $ <input data-commercial-field="costEquipment" type="number" min="0" step="0.01" value="${escUi(internalCost.equipmentCents ? Number(internalCost.equipmentCents) / 100 : '')}" /></label>
        <label>Travel $ <input data-commercial-field="costTravel" type="number" min="0" step="0.01" value="${escUi(internalCost.travelCents ? Number(internalCost.travelCents) / 100 : '')}" /></label>
        <label>Supervision $ <input data-commercial-field="costSupervision" type="number" min="0" step="0.01" value="${escUi(internalCost.supervisionCents ? Number(internalCost.supervisionCents) / 100 : '')}" /></label>
        <label>Quality correction allowance % <input data-commercial-field="costQualityAllowance" type="number" min="0" step="0.01" value="${escUi(internalCost.qualityAllowanceBps ? Number(internalCost.qualityAllowanceBps) / 100 : '')}" /></label>
        <label>Payment processing % <input data-commercial-field="costPaymentProcessing" type="number" min="0" step="0.01" value="${escUi(internalCost.paymentProcessingBps ? Number(internalCost.paymentProcessingBps) / 100 : '')}" /></label>
        <label>Allocated admin overhead % <input data-commercial-field="costAdminOverhead" type="number" min="0" step="0.01" value="${escUi(internalCost.adminOverheadBps ? Number(internalCost.adminOverheadBps) / 100 : '')}" /></label>
      </div>
      <p class="admin-muted">These figures are internal only. Customer proposals and signed agreements never include cost or margin calculations.</p>
    </details>`
    : '';
  const priceMatchPanel = proposal
    ? `<details class="admin-detail-toggle" style="margin-top:0.75rem;"><summary>Competitive price match review</summary>
      <p class="admin-muted">Owner approval is required. A price match competes with other savings on the same charge; it is not stacked on top.</p>
      <div class="admin-form admin-form--grid">
        <label>Competitor <input data-commercial-field="priceMatchCompetitor" value="${escUi(priceMatch.competitor_name ?? priceMatch.competitorName ?? '')}" /></label>
        <label>Proposal date <input data-commercial-field="priceMatchDate" type="date" value="${escUi(priceMatch.competitor_proposal_date ?? priceMatch.proposalDate ?? '')}" /></label>
        <label>Frequency <input data-commercial-field="priceMatchFrequency" value="${escUi(priceMatch.frequency ?? '')}" /></label>
        <label>Competitor quoted $ <input data-commercial-field="priceMatchQuoted" type="number" min="0" step="0.01" value="${escUi(priceMatch.quoted_amount_cents ? Number(priceMatch.quoted_amount_cents) / 100 : '')}" /></label>
        <label>Comparable scope value $ <input data-commercial-field="priceMatchComparable" type="number" min="0" step="0.01" value="${escUi(priceMatch.comparable_amount_cents ? Number(priceMatch.comparable_amount_cents) / 100 : '')}" /></label>
        <label>Approved adjustment % <input data-commercial-field="priceMatchRate" type="number" min="0" step="0.01" value="${escUi(priceMatch.approved_rate_bps ? Number(priceMatch.approved_rate_bps) / 100 : '')}" /></label>
        <label class="admin-field--wide">Comparable scope summary <textarea data-commercial-field="priceMatchScope" rows="2">${escUi(priceMatch.scope_summary ?? priceMatch.scopeSummary ?? '')}</textarea></label>
        <label class="admin-field--wide">Owner notes <textarea data-commercial-field="priceMatchNotes" rows="2">${escUi(priceMatch.supporting_notes ?? priceMatch.notes ?? '')}</textarea></label>
      </div>
      <div class="admin-actions"><button class="btn btn--ghost btn--small" type="button" data-commercial-action="save-price-match">Save approved price match</button></div>
    </details>`
    : '<p class="admin-muted">Save the proposal draft before recording a competitive price match.</p>';
  target.innerHTML = `<div class="admin-card">
    <div class="admin-detail-head"><h3>${proposal ? `Proposal ${escUi(proposal.proposal_number)} (v${escUi(proposal.version)})` : 'New commercial proposal'}</h3><div class="admin-actions">${commercialState.editingId ? '<button class="btn btn--secondary btn--small" type="button" data-commercial-action="preview">Preview / print</button>' : ''}<button class="btn btn--ghost btn--small" type="button" data-commercial-action="close-editor">Close</button></div></div>
    <div class="admin-form admin-form--grid">
      <label>Customer <select data-commercial-field="customerId"${commercialState.editingId ? ' disabled' : ''}><option value="">Choose a customer</option>${customerOptions}</select></label>
      <label>Primary facility <select data-commercial-field="propertyId">${commercialPropOptions(String(proposal?.property_id ?? ''), String(proposal?.customer_id ?? ''))}</select></label>
      <label>Agreement type <select data-commercial-field="serviceType">${(Object.keys(COMMERCIAL_SERVICE_LABELS) as CommercialServiceType[]).map((value) => `<option value="${value}"${serviceType === value ? ' selected' : ''}>${escUi(COMMERCIAL_SERVICE_LABELS[value])}</option>`).join('')}</select></label>
      <label>Client legal business name <input data-commercial-field="legalBusinessName" value="${escUi(proposal?.legal_business_name ?? '')}" placeholder="Acme Facilities LLC" /></label>
      <label>Authorized representative <input data-commercial-field="signerName" value="${escUi(proposal?.signer_name ?? '')}" placeholder="Alex Manager" /></label>
      <label>Representative title <input data-commercial-field="signerTitle" value="${escUi(proposal?.signer_title ?? '')}" placeholder="Facilities Director" /></label>
      <label>Billing contact <input data-commercial-field="billingContactName" value="${escUi(proposal?.billing_contact_name ?? '')}" placeholder="Accounts payable contact" /></label>
      <label>Billing email <input data-commercial-field="billingContactEmail" type="email" value="${escUi(proposal?.billing_contact_email ?? '')}" placeholder="billing@company.com" /></label>
      <label>Responsible payer <input data-commercial-field="responsiblePayer" value="${escUi(proposal?.responsible_payer ?? '')}" placeholder="Who pays the invoice" /></label>
      <label>Facility contact <input data-commercial-field="facilityContactName" value="${escUi(proposal?.facility_contact_name ?? '')}" placeholder="Day-to-day site contact" /></label>
      <label>Facility contact email <input data-commercial-field="facilityContactEmail" type="email" value="${escUi(proposal?.facility_contact_email ?? '')}" /></label>
      <label>Facility contact phone <input data-commercial-field="facilityContactPhone" type="tel" value="${escUi(proposal?.facility_contact_phone ?? '')}" /></label>
      <label>Proposal title <input data-commercial-field="title" value="${escUi(proposal?.title ?? '')}" placeholder="Commercial cleaning scope" /></label>
      <label>Billing frequency <select data-commercial-field="billingFrequency">${['monthly', 'quarterly', 'semiannual', 'annual', 'per_visit'].map((value) => `<option value="${value}"${String(proposal?.billing_frequency ?? 'monthly') === value ? ' selected' : ''}>${escUi(titleUi(value))}</option>`).join('')}</select></label>
      <label>Payment terms <input data-commercial-field="paymentTerms" value="${escUi(proposal?.payment_terms ?? 'Net 15')}" /></label>
      <label>Payment arrangement <select data-commercial-field="paymentArrangement">${(Object.keys(PAYMENT_ARRANGEMENT_LABELS) as PaymentArrangement[]).map((value) => `<option value="${value}"${String(proposal?.payment_arrangement ?? 'pay_now') === value ? ' selected' : ''}>${escUi(PAYMENT_ARRANGEMENT_LABELS[value])}</option>`).join('')}</select></label>
      <label>Agreement term <select data-commercial-field="agreementTerm">${AGREEMENT_TERM_OPTIONS.map(([value, label]) => `<option value="${value}"${agreementTerm === value ? ' selected' : ''}>${label}</option>`).join('')}</select></label>
      <label>Agreement start <input data-commercial-field="agreementStartDate" type="date" value="${escUi(proposal?.agreement_start_date ?? '')}" /></label>
      <label>Custom term end <input data-commercial-field="agreementEndDate" type="date" value="${escUi(proposal?.agreement_end_date ?? '')}" /></label>
      <div class="admin-field--wide" data-commercial-tax-panel>Select a facility and service lines to determine the service-location tax jurisdiction.</div>
      <label>Expiration date <input data-commercial-field="expirationDate" type="date" value="${escUi(proposal?.expiration_date ?? '')}" /></label>
      <label class="admin-field--wide"><span><input type="checkbox" data-commercial-field="accessCustody"${Number(proposal?.access_custody ?? 0) === 1 ? ' checked' : ''} /> Sparkling Standard will retain keys, fobs, badges or access cards</span></label>
    </div>
    <h4>Commercial savings</h4>
    <p class="admin-muted">Select eligible offers. The server applies at most one discount to each service charge and uses the largest eligible rate. First cleaning applies to the first eligible cleaning occurrence, not the whole first invoice.</p>
    <div class="admin-form admin-form--grid">
      <label><span><input type="checkbox" data-commercial-field="discountFirstCleaning"${hasOffer('first_cleaning_10') ? ' checked' : ''} /> 10% first commercial cleaning</span></label>
      <label><span><input type="checkbox" data-commercial-field="discountSixMonth"${hasOffer('six_month_5') ? ' checked' : ''} /> 5% six-month agreement</span></label>
      <label><span><input type="checkbox" data-commercial-field="discountAnnual"${hasOffer('annual_7_5') ? ' checked' : ''} /> 7.5% annual agreement</span></label>
      <label><span><input type="checkbox" data-commercial-field="discountChurch"${hasOffer('church_10') ? ' checked' : ''} /> 10% church cleaning</span></label>
      <label><span><input type="checkbox" data-commercial-field="discountPriceMatch"${hasOffer('price_match') ? ' checked' : ''}${priceMatch.id ? '' : ' disabled'} /> Competitive price match</span></label>
      <label>Manual owner exception $ <input data-commercial-field="discount" type="number" min="0" step="0.01" value="${escUi(commercialDollars(proposal?.discount_cents ?? 0))}" /></label>
    </div>
    ${pricingSummary}
    <details class="admin-detail-toggle" style="margin-top:0.75rem;"><summary>Sales-tax override (owner only)</summary>
      <p class="admin-muted">A zero-tax override is only for a documented, legally justified exception. It requires a reason and supporting evidence. An unresolved classification cannot be published without this documented override.</p>
      <label><span><input type="checkbox" data-commercial-field="taxOverrideZero"${proposal?.taxOverride && (proposal.taxOverride as Record<string, unknown>).zeroTax === true ? ' checked' : ''} /> Apply a documented zero-tax override</span></label>
      <label>Override reason <textarea data-commercial-field="taxOverrideReason" rows="2">${escUi((proposal?.taxOverride as Record<string, unknown> | undefined)?.reason ?? '')}</textarea></label>
      <label>Supporting evidence / reference <textarea data-commercial-field="taxOverrideEvidence" rows="2">${escUi((proposal?.taxOverride as Record<string, unknown> | undefined)?.evidence ?? '')}</textarea></label>
    </details>
    ${marginPanel}
    ${priceMatchPanel}
    <label>Proposal introduction <textarea data-commercial-field="notes" rows="2">${escUi(proposal?.notes ?? '')}</textarea></label>
    <h4>Locations, areas and tasks</h4>
    <p class="admin-muted">Each task carries its own frequency, visits per month and price per billing period. One-time charges are added separately. The server recalculates all totals.</p>
    ${locations || '<p class="admin-muted">Add the first facility location.</p>'}
    <div class="admin-actions"><button class="btn btn--secondary btn--small" type="button" data-commercial-action="add-location">Add location</button></div>
    <h4>One-time charges</h4>
    <div class="admin-table-scroll"><table class="admin-table"><thead><tr><th>Description</th><th>Category</th><th>Amount</th><th>Sales-tax treatment</th><th></th></tr></thead><tbody>${charges}</tbody></table></div>
    <div class="admin-actions"><button class="btn btn--ghost btn--small" type="button" data-commercial-action="add-charge">Add one-time charge</button></div>
    <h4>Add-ons</h4>
    <div class="admin-table-scroll"><table class="admin-table"><thead><tr><th>Add-on</th><th>Amount</th><th>Recurring</th><th>Sales-tax treatment</th><th></th></tr></thead><tbody>${addOns}</tbody></table></div>
    <div class="admin-actions"><button class="btn btn--ghost btn--small" type="button" data-commercial-action="add-addon">Add add-on</button></div>
    <div class="admin-form admin-form--grid">
      <label>Supplies responsibility <input data-commercial-field="supplies" value="${escUi(scope.supplies)}" /></label>
      <label>Equipment responsibility <input data-commercial-field="equipment" value="${escUi(scope.equipment)}" /></label>
      <label>Crew requirements <input data-commercial-field="crewRequirements" value="${escUi(scope.crewRequirements)}" /></label>
      <label>Schedule notes <input data-commercial-field="scheduleNotes" value="${escUi(scope.scheduleNotes)}" /></label>
      <label>Access arrangements <input data-commercial-field="accessArrangements" value="${escUi(scope.accessArrangements)}" /></label>
      <label>Special facility requirements <input data-commercial-field="specialRequirements" value="${escUi(scope.specialRequirements)}" /></label>
    </div>
    <label>Exclusions <textarea data-commercial-field="exclusions" rows="2">${escUi(scope.exclusions)}</textarea></label>
    <label>Terms and conditions <textarea data-commercial-field="terms" rows="5">${escUi(defaultTerms)}</textarea></label>
    <p class="admin-muted">The approved legal terms are delivered as part of the signing packet. This field states which approved documents are incorporated and may add transaction-specific instructions; it does not replace the approved packet.</p>
    <div class="admin-actions">
      <button class="btn btn--primary btn--small" type="button" data-commercial-action="save">Save draft</button>
      <button class="btn btn--secondary btn--small" type="button" data-commercial-action="save-publish">Save and publish</button>
      ${revisionAllowed ? '<button class="btn btn--ghost btn--small" type="button" data-commercial-action="revision">Create revision</button>' : ''}
    </div>
  </div>`;
  void refreshCommercialTaxPreview();
}

function collectCommercialScope(): CommercialScope {
  const scope = emptyCommercialScope();
  document.querySelectorAll<HTMLElement>('[data-commercial-location]').forEach((locationEl) => {
    const field = (name: string): string =>
      locationEl.querySelector<HTMLInputElement | HTMLSelectElement>(
        `[data-location-field="${name}"]`,
      )?.value.trim() ?? '';
    const areas: CommercialScope['locations'][number]['areas'] = [];
    locationEl.querySelectorAll<HTMLElement>('[data-commercial-area]').forEach((areaEl) => {
      const areaField = (name: string): string =>
        areaEl.querySelector<HTMLInputElement>(`[data-area-field="${name}"]`)?.value.trim() ?? '';
      const tasks: Array<{
        name: string;
        frequency: string;
        monthlyCents: number;
        visitsPerMonth: number;
        taxClass?: string;
      }> = [];
      areaEl.querySelectorAll<HTMLElement>('[data-commercial-task]').forEach((taskEl) => {
        const taskField = (name: string): string =>
          taskEl.querySelector<HTMLInputElement | HTMLSelectElement>(
            `[data-task-field="${name}"]`,
          )?.value.trim() ?? '';
        const name = taskField('name');
        if (!name) return;
        tasks.push({
          name,
          frequency: taskField('frequency'),
          monthlyCents: Math.round(Number(taskField('monthly') || 0) * 100),
          visitsPerMonth: Math.max(1, Math.min(31, Math.round(Number(taskField('visits') || 1)))),
          taxClass: taskField('taxClass'),
        });
      });
      areas.push({ name: areaField('name'), notes: areaField('notes'), tasks });
    });
    scope.locations.push({
      propertyId: field('propertyId'),
      name: field('name'),
      address: field('address'),
      notes: field('notes'),
      areas,
    });
  });
  document.querySelectorAll<HTMLElement>('[data-commercial-charge]').forEach((row) => {
    const label = row.querySelector<HTMLInputElement>('[data-charge-field="label"]')?.value.trim() ?? '';
    const category =
      row.querySelector<HTMLSelectElement>('[data-charge-field="category"]')?.value ?? 'other';
    const amount = Math.round(
      Number(row.querySelector<HTMLInputElement>('[data-charge-field="amount"]')?.value ?? 0) * 100,
    );
    const taxClass = row.querySelector<HTMLSelectElement>('[data-charge-field="taxClass"]')?.value ?? '';
    if (label || amount > 0) scope.oneTimeCharges.push({ label, amountCents: amount, category, taxClass });
  });
  document.querySelectorAll<HTMLElement>('[data-commercial-addon]').forEach((row) => {
    const label = row.querySelector<HTMLInputElement>('[data-addon-field="label"]')?.value.trim() ?? '';
    const amount = Math.round(
      Number(row.querySelector<HTMLInputElement>('[data-addon-field="amount"]')?.value ?? 0) * 100,
    );
    const recurring = row.querySelector<HTMLInputElement>('[data-addon-field="recurring"]')?.checked ?? false;
    const taxClass = row.querySelector<HTMLSelectElement>('[data-addon-field="taxClass"]')?.value ?? '';
    if (label || amount > 0) scope.addOns.push({ label, amountCents: amount, recurring, taxClass });
  });
  const value = (name: string): string =>
    document.querySelector<HTMLInputElement | HTMLTextAreaElement>(
      `[data-commercial-field="${name}"]`,
    )?.value.trim() ?? '';
  scope.supplies = value('supplies');
  scope.equipment = value('equipment');
  scope.crewRequirements = value('crewRequirements');
  scope.scheduleNotes = value('scheduleNotes');
  scope.accessArrangements = value('accessArrangements');
  scope.specialRequirements = value('specialRequirements');
  scope.exclusions = value('exclusions');
  return scope;
}

function stashCommercialFields(): void {
  const value = (name: string): string =>
    document.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
      `[data-commercial-field="${name}"]`,
    )?.value.trim() ?? '';
  commercialState.editingProposal = {
    ...(commercialState.editingProposal ?? {}),
    customer_id: commercialState.editingProposal?.customer_id ?? value('customerId'),
    property_id: value('propertyId'),
    title: value('title'),
    service_type: value('serviceType'),
    billing_frequency: value('billingFrequency'),
    payment_terms: value('paymentTerms'),
    payment_arrangement: value('paymentArrangement'),
    tax_rate_bps: Math.round(Number(value('taxRateBps') || 0) * 100),
    discount_cents: Math.round(Number(value('discount') || 0) * 100),
    agreement_term: value('agreementTerm'),
    agreement_start_date: value('agreementStartDate'),
    agreement_end_date: value('agreementEndDate'),
    discountRules: commercialDiscountRuleFromForm(),
    expiration_date: value('expirationDate'),
    notes: value('notes'),
    terms: value('terms'),
    legal_business_name: value('legalBusinessName'),
    signer_name: value('signerName'),
    signer_title: value('signerTitle'),
    billing_contact_name: value('billingContactName'),
    billing_contact_email: value('billingContactEmail'),
    responsible_payer: value('responsiblePayer'),
    facility_contact_name: value('facilityContactName'),
    facility_contact_email: value('facilityContactEmail'),
    facility_contact_phone: value('facilityContactPhone'),
    access_custody: (document.querySelector<HTMLInputElement>('[data-commercial-field="accessCustody"]')?.checked ?? false) ? 1 : 0,
  };
}

function commercialTaxOverrideFromForm(): Record<string, unknown> | null {
  const zeroTax =
    document.querySelector<HTMLInputElement>('[data-commercial-field="taxOverrideZero"]')?.checked ??
    false;
  if (!zeroTax) return null;
  const value = (name: string): string =>
    document.querySelector<HTMLTextAreaElement>(`[data-commercial-field="${name}"]`)?.value.trim() ?? '';
  return {
    zeroTax: true,
    reason: value('taxOverrideReason'),
    evidence: value('taxOverrideEvidence'),
  };
}
function commercialPayload(): Record<string, unknown> {
  const value = (name: string): string =>
    document.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
      `[data-commercial-field="${name}"]`,
    )?.value.trim() ?? '';
  return {
    customerId: commercialState.editingProposal?.customer_id ?? value('customerId'),
    propertyId: value('propertyId'),
    title: value('title'),
    serviceType: value('serviceType') || 'commercial',
    billingFrequency: value('billingFrequency'),
    paymentTerms: value('paymentTerms'),
    paymentArrangement: value('paymentArrangement') || 'pay_now',
    taxOverride: commercialTaxOverrideFromForm(),
    discountCents: Math.round(Number(value('discount') || 0) * 100),
    agreementTerm: value('agreementTerm') || 'month_to_month',
    agreementStartDate: value('agreementStartDate'),
    agreementEndDate: value('agreementEndDate'),
    discountRules: commercialDiscountRuleFromForm(),
    ...(commercialState.editingProposal?.priceMatch
      ? { priceMatch: commercialState.editingProposal.priceMatch }
      : {}),
    internalCost: commercialInternalCostFromForm(),
    expirationDate: value('expirationDate'),
    notes: value('notes'),
    terms: value('terms'),
    legalBusinessName: value('legalBusinessName'),
    signerName: value('signerName'),
    signerTitle: value('signerTitle'),
    billingContactName: value('billingContactName'),
    billingContactEmail: value('billingContactEmail'),
    responsiblePayer: value('responsiblePayer'),
    facilityContactName: value('facilityContactName'),
    facilityContactEmail: value('facilityContactEmail'),
    facilityContactPhone: value('facilityContactPhone'),
    accessCustody: document.querySelector<HTMLInputElement>('[data-commercial-field="accessCustody"]')?.checked ?? false,
    scope: collectCommercialScope(),
  };
}

async function sendCommercialCheckoutLink(contractId: string): Promise<void> {
  const generated = await commercialPost({ action: 'generate_checkout_invoice', contractId });
  const invoice = (generated.invoice ?? {}) as Record<string, unknown>;
  const invoiceId = String(invoice.invoiceId ?? generated.invoiceId ?? '');
  if (!invoiceId) throw new Error('invoice_not_created');
  const csrf = (window as unknown as { __ssAdminCsrf?: string }).__ssAdminCsrf ?? '';
  const response = await fetch('/api/admin/finance', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'X-CSRF-Token': csrf,
    },
    body: JSON.stringify({
      action: 'email_invoice',
      invoiceId,
      idempotencyKey: `commercial-checkout-link-${invoiceId}`,
    }),
  });
  const payload = (await response.json().catch(() => ({}))) as { ok?: boolean; error?: string };
  if (!response.ok || !payload.ok) {
    throw new Error(payload.error ?? 'invoice_email_failed');
  }
  commercialSetStatus('Invoice email with secure payment link accepted by the provider.', 'success');
}

async function openCommercialProposal(id: string): Promise<void> {
  const data = await commercialApi<{ proposal?: Record<string, unknown> }>(
    `/api/admin/commercial?view=proposal&id=${encodeURIComponent(id)}`,
  );
  const proposal = data.proposal ?? null;
  if (!proposal) throw new Error('proposal_not_found');
  commercialState.editingId = id;
  commercialState.editingProposal = proposal;
  commercialState.scope = commercialScopeFromProposal(proposal);
  await renderCommercialEditor();
}

async function saveCommercialProposal(publish: boolean): Promise<void> {
  const payload = commercialPayload();
  if (commercialState.editingId) {
    await commercialPost({ action: 'update_proposal', id: commercialState.editingId, ...payload });
    if (publish) await commercialPost({ action: 'publish_proposal', id: commercialState.editingId });
    commercialSetStatus(publish ? 'Proposal saved and published.' : 'Proposal saved as draft.', 'success');
    await loadCommercial();
    await openCommercialProposal(commercialState.editingId);
  } else {
    const created = await commercialPost({ action: 'create_proposal', ...payload });
    if (publish && created.id) await commercialPost({ action: 'publish_proposal', id: created.id });
    commercialSetStatus(publish ? 'Proposal created and published.' : 'Proposal created as draft.', 'success');
    await loadCommercial();
  }
}

async function openCommercialProperty(propertyId: string): Promise<void> {
  const panel = document.querySelector<HTMLElement>('[data-commercial-property-panel]');
  if (!panel) return;
  panel.innerHTML = '<p class="admin-muted">Loading facility records…</p>';
  const data = await commercialApi<{
    contacts?: Array<Record<string, unknown>>;
    walkthroughs?: Array<Record<string, unknown>>;
  }>(`/api/admin/commercial?view=property&propertyId=${encodeURIComponent(propertyId)}`);
  const contacts = data.contacts ?? [];
  const walkthroughs = data.walkthroughs ?? [];
  panel.innerHTML = `<div class="admin-card">
    <h3>Facility records</h3>
    <h4>Billing and facility contacts</h4>
    ${contacts.length ? `<div class="admin-table-scroll"><table class="admin-table"><thead><tr><th>Name</th><th>Title</th><th>Role</th><th>Email</th><th>Phone</th></tr></thead><tbody>${contacts.map((contact) => `<tr><td>${escUi(contact.name)}${Number(contact.is_primary) === 1 ? ' (primary)' : ''}</td><td>${escUi(contact.title || '?')}</td><td>${escUi(titleUi(String(contact.role)))}</td><td>${escUi(contact.email || '—')}</td><td>${escUi(contact.phone || '—')}</td></tr>`).join('')}</tbody></table></div>` : '<p class="admin-muted">No facility contacts recorded.</p>'}
    <form class="admin-form admin-form--grid" data-commercial-contact-form>
      <input type="hidden" name="propertyId" value="${escUi(propertyId)}" />
      <label>Contact name <input name="name" required /></label>
      <label>Title <input name="title" placeholder="Facilities Director" /></label>
      <label>Role <select name="role"><option value="billing">Billing</option><option value="facility" selected>Facility</option><option value="manager">Manager</option><option value="authorized">Authorized signer</option><option value="other">Other</option></select></label>
      <label>Email <input name="email" type="email" /></label>
      <label>Phone <input name="phone" /></label>
      <label><input type="checkbox" name="isPrimary" /> Primary contact</label>
      <button class="btn btn--secondary btn--small" type="submit">Add contact</button>
    </form>
    <h4>Walkthrough records</h4>
    ${walkthroughs.length ? `<div class="admin-history">${walkthroughs.map((entry) => `<div class="admin-record"><p><strong>${escUi(entry.walked_at)}</strong> · ${escUi(entry.attendees || 'Attendees not recorded')}</p><p class="admin-muted">${escUi(entry.findings || '')}</p><p class="admin-muted">${escUi(entry.scope_notes || '')}</p></div>`).join('')}</div>` : '<p class="admin-muted">No walkthroughs recorded.</p>'}
    <form class="admin-form admin-form--grid" data-commercial-walkthrough-form>
      <input type="hidden" name="propertyId" value="${escUi(propertyId)}" />
      <label>Walkthrough date <input name="walkedAt" type="date" value="${localTodayUi(0)}" required /></label>
      <label>Attendees <input name="attendees" /></label>
      <label class="admin-field--wide">Findings <textarea name="findings" rows="2"></textarea></label>
      <label class="admin-field--wide">Scope notes <textarea name="scopeNotes" rows="2"></textarea></label>
      <label class="admin-field--wide">Follow-up <textarea name="followUp" rows="2"></textarea></label>
      <button class="btn btn--secondary btn--small" type="submit">Record walkthrough</button>
    </form>
  </div>`;
}

async function openCommercialSchedule(contractId: string): Promise<void> {
  const panel = document.querySelector<HTMLElement>('[data-commercial-schedule-panel]');
  if (!panel) return;
  panel.innerHTML = '<p class="admin-muted">Loading contract schedule...</p>';
  const data = await commercialApi<Omit<CommercialScheduleContext, 'contractId'>>(
    `/api/admin/commercial?view=contract_schedule&contractId=${encodeURIComponent(contractId)}`,
  );
  commercialScheduleState = { contractId, ...data };
  renderCommercialSchedule();
}

function scheduleTimeOptions(selected: string): string {
  const values: string[] = [];
  for (let minute = 7 * 60; minute <= 8 * 60 + 30; minute += 15) {
    values.push(`${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`);
  }
  for (let minute = 12 * 60 + 30; minute <= 14 * 60 + 30; minute += 15) {
    values.push(`${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`);
  }
  return values
    .map((value) => `<option value="${value}"${value === selected ? ' selected' : ''}>${value}</option>`)
    .join('');
}

function renderCommercialSchedule(): void {
  const panel = document.querySelector<HTMLElement>('[data-commercial-schedule-panel]');
  const context = commercialScheduleState;
  if (!panel || !context) return;
  const contractStart = String(context.contract.start_date ?? '');
  const defaultStart =
    /^\d{4}-\d{2}-\d{2}$/.test(contractStart) && contractStart >= localTodayUi(0)
      ? contractStart
      : localTodayUi(1);
  const propertyOptions = context.properties
    .map(
      (property) =>
        `<option value="${escUi(property.id)}">${escUi(commercialPropertyLabel(property))}</option>`,
    )
    .join('');
  const defaultProperty = String(
    context.contract.property_id ?? context.properties[0]?.id ?? '',
  );
  const scheduleRows = context.schedules
    .map((schedule) => {
      const status = String(schedule.status ?? '');
      const actions = [
        status === 'active' || status === 'approved'
          ? `<button class="btn btn--ghost btn--small" type="button" data-commercial-schedule-action="pause" data-id="${escUi(schedule.id)}">Pause</button>`
          : '',
        status === 'paused'
          ? `<button class="btn btn--secondary btn--small" type="button" data-commercial-schedule-action="resume" data-id="${escUi(schedule.id)}">Resume</button>`
          : '',
        status !== 'cancelled'
          ? `<button class="btn btn--ghost btn--small" type="button" data-commercial-schedule-action="cancel" data-id="${escUi(schedule.id)}">Cancel</button>`
          : '',
      ]
        .filter(Boolean)
        .join('');
      return `<div class="admin-record">
        <p><strong>${escUi(schedule.property_label || schedule.line1 || 'Facility')}</strong> ${escUi(titleUi(status))}</p>
        <p class="admin-muted">${escUi(titleUi(String(schedule.frequency ?? '')))} - ${escUi(String(schedule.start_time ?? ''))} - ${escUi(String(schedule.crew_size ?? ''))} cleaner(s) - next ${escUi(schedule.next_visit_date || 'pending')} - ${escUi(schedule.scheduled_count ?? 0)} scheduled</p>
        <p class="admin-muted">Scope: ${escUi(schedule.scope_notes || 'not recorded')}</p>
        <p class="admin-muted">Access: ${escUi(schedule.access_instructions || 'not recorded')}</p>
        ${schedule.sync_error ? `<p class="admin-muted">Sync: ${escUi(schedule.sync_error)}</p>` : ''}
        <div class="admin-actions">
          ${actions}
          <button class="btn btn--ghost btn--small" type="button" data-commercial-schedule-nav="jobs">Open Job Files</button>
          <button class="btn btn--ghost btn--small" type="button" data-commercial-schedule-nav="recurring">Open Recurring Plans</button>
        </div>
      </div>`;
    })
    .join('');
  panel.innerHTML = `<div class="admin-card">
    <div class="admin-detail-head"><h3>Commercial service schedule</h3><button class="btn btn--ghost btn--small" type="button" data-commercial-schedule-action="close">Close</button></div>
    <p class="admin-muted">Schedules are created only from structured, administrator-confirmed fields. Preview availability before approving; approving creates the recurring plan, Job Files and calendar events.</p>
    ${scheduleRows || '<p class="admin-muted">No service schedule exists for this contract.</p>'}
    <h4>Create or preview a service schedule</h4>
    <div class="admin-form admin-form--grid" data-commercial-schedule-form>
      <input type="hidden" data-schedule-field="contractId" value="${escUi(context.contractId)}" />
      <label>Facility <select data-schedule-field="propertyId">${propertyOptions}</select></label>
      <label>Frequency <select data-schedule-field="frequency"><option value="weekly">Weekly</option><option value="biweekly">Every two weeks</option><option value="monthly" selected>Monthly</option></select></label>
      <label>First service date <input type="date" data-schedule-field="startDate" value="${defaultStart}" /></label>
      <label>Time window <select data-schedule-field="window"><option value="morning">Morning</option><option value="afternoon">Afternoon</option></select></label>
      <label>Start time <select data-schedule-field="startTime">${scheduleTimeOptions('08:00')}</select></label>
      <label>Visit minutes <input type="number" min="30" max="600" step="15" data-schedule-field="durationMinutes" value="120" /></label>
      <label>First visit minutes <input type="number" min="30" max="600" step="15" data-schedule-field="firstDurationMinutes" value="120" /></label>
      <label>Crew size <input type="number" min="1" max="6" data-schedule-field="crewSize" value="1" /></label>
      <label class="admin-field--wide">Facility scope <textarea rows="3" data-schedule-field="scopeNotes">${escUi(context.defaults[defaultProperty]?.scopeNotes ?? '')}</textarea></label>
      <label class="admin-field--wide">Customer access instructions <textarea rows="2" data-schedule-field="accessInstructions">${escUi(context.defaults[defaultProperty]?.accessInstructions ?? '')}</textarea></label>
      <label class="admin-field--wide">Required crew qualifications <input data-schedule-field="requiredQualifications" placeholder="e.g. floor scrubber certified, lead cleaner" /></label>
    </div>
    <div class="admin-actions">
      <button class="btn btn--secondary btn--small" type="button" data-commercial-schedule-action="preview">Preview availability</button>
      <button class="btn btn--primary btn--small" type="button" data-commercial-schedule-action="approve">Approve and generate schedule</button>
    </div>
    <div data-commercial-schedule-preview style="margin-top:.75rem;"></div>
  </div>`;
  const select = panel.querySelector<HTMLSelectElement>('[data-schedule-field="propertyId"]');
  if (select && defaultProperty) select.value = defaultProperty;
}

function scheduleField(name: string): string {
  return (
    document.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
      `[data-commercial-schedule-form] [data-schedule-field="${name}"]`,
    )?.value.trim() ?? ''
  );
}

function schedulePayload(): Record<string, unknown> {
  return {
    contractId: scheduleField('contractId'),
    propertyId: scheduleField('propertyId'),
    frequency: scheduleField('frequency'),
    startDate: scheduleField('startDate'),
    window: scheduleField('window'),
    startTime: scheduleField('startTime'),
    durationMinutes: Number(scheduleField('durationMinutes')),
    firstDurationMinutes: Number(scheduleField('firstDurationMinutes')),
    crewSize: Number(scheduleField('crewSize')),
    scopeNotes: scheduleField('scopeNotes'),
    accessInstructions: scheduleField('accessInstructions'),
    requiredQualifications: scheduleField('requiredQualifications'),
  };
}

function renderSchedulePreview(preview: Record<string, unknown>): void {
  const target = document.querySelector<HTMLElement>('[data-commercial-schedule-preview]');
  if (!target) return;
  const conflicts = (preview.conflicts as Array<Record<string, unknown>>) ?? [];
  const dates = (preview.dates as Array<Record<string, unknown>>) ?? [];
  target.innerHTML = `<div class="admin-record">
    <p><strong>${preview.ok ? 'Preview ready' : 'Conflicts found'}</strong></p>
    ${
      conflicts.length
        ? `<p class="admin-muted">${conflicts
            .slice(0, 12)
            .map((conflict) => `${escUi(conflict.date)}: ${escUi(titleUi(String(conflict.reason ?? '')))}`)
            .join('<br />')}</p>`
        : `<p class="admin-muted">${dates.length} visit(s) can be scheduled in the current booking window. First: ${escUi(dates[0]?.date ?? '')}.</p>`
    }
  </div>`;
}

async function previewCommercialScheduleUi(): Promise<void> {
  const result = await commercialPost({ action: 'preview_schedule', ...schedulePayload() });
  renderSchedulePreview((result.preview ?? {}) as Record<string, unknown>);
}

async function approveCommercialScheduleUi(): Promise<void> {
  if (!(await adminConfirm({ title: 'Approve this service schedule?', body: '<p>This creates the recurring plan, Job Files and calendar events.</p>', confirmLabel: 'Approve schedule' }))) {
    return;
  }
  const result = await commercialPost({ action: 'approve_schedule', ...schedulePayload() });
  commercialSetStatus(
    `Service schedule approved. ${String((result.sync as Record<string, unknown> | undefined)?.created ?? 0)} visit(s) created.`,
    'success',
  );
  const contractId = commercialScheduleState?.contractId ?? '';
  await loadCommercial();
  if (contractId) await openCommercialSchedule(contractId);
}

async function setCommercialScheduleStatusUi(
  scheduleId: string,
  status: 'active' | 'paused' | 'cancelled',
): Promise<void> {
  if (status === 'cancelled' && !(await adminConfirm({ title: 'Cancel this service schedule?', body: '<p>Future visits for this schedule will be cancelled. Existing history is preserved.</p>', confirmLabel: 'Cancel schedule', danger: true }))) {
    return;
  }
  await commercialPost({ action: 'schedule_status', scheduleId, status });
  commercialSetStatus(`Service schedule ${status}.`, 'success');
  if (commercialScheduleState) await openCommercialSchedule(commercialScheduleState.contractId);
}

function commercialIndexFrom(target: HTMLElement | null, container: Element | null): number {
  if (!target || !container) return 0;
  const siblings = [...container.querySelectorAll(':scope > [data-commercial-location], :scope > [data-commercial-area], :scope > [data-commercial-task]')];
  return siblings.indexOf(target);
}

function renderCommercialQuality(groups: Array<Record<string, unknown>>): void {
  const target = document.querySelector<HTMLElement>('[data-commercial-quality]');
  if (!target) return;
  if (!groups.length) {
    target.innerHTML = '<p class="admin-muted">No normalized duplicate property records were found.</p>';
    return;
  }
  target.innerHTML = `<p class="admin-muted">${groups.length} duplicate group(s). Different customers and different units are never merged automatically.</p>${groups.map((group) => {
    const rows = (group.rows as Array<Record<string, unknown>>) ?? [];
    const sameCustomer = group.sameCustomer === true;
    const display = [group.street, group.unit ? `Unit ${String(group.unit)}` : '', group.locality].filter(Boolean).join(' · ');
    const rowMarkup = rows.map((row) => {
      const customer = String(row.customer_name || row.company_name || 'Unlinked customer');
      const status = String(row.customer_status || '');
      const active = ['active_appointments', 'active_recurring_plans', 'contract_schedules'].some((key) => Number(row[key] ?? 0) > 0);
      const targets = rows.filter((candidate) => candidate.id !== row.id);
      const targetOptions = targets.map((candidate) => `<option value="${escUi(candidate.id)}">${escUi([candidate.label, candidate.line1].filter(Boolean).join(' — '))}</option>`).join('');
      const links = [
        Number(row.appointments ?? 0) ? `${Number(row.appointments)} job(s)` : '',
        Number(row.recurring_plans ?? 0) ? `${Number(row.recurring_plans)} plan(s)` : '',
        Number(row.invoices ?? 0) ? `${Number(row.invoices)} invoice(s)` : '',
        Number(row.leads ?? 0) ? `${Number(row.leads)} inquiry(ies)` : '',
        Number(row.proposals ?? 0) ? `${Number(row.proposals)} proposal(s)` : '',
      ].filter(Boolean).join(' · ') || 'No operational links';
      const actions = [
        sameCustomer && targets.length
          ? `<select data-quality-target="${escUi(row.id)}" aria-label="Merge target">${targetOptions}</select><button class="btn btn--secondary btn--small" type="button" data-commercial-action="quality-merge" data-id="${escUi(row.id)}">Merge into selected</button>`
          : '',
        active
          ? '<span class="admin-muted">Active obligations prevent archiving.</span>'
          : `<button class="btn btn--ghost btn--small" type="button" data-commercial-action="quality-archive" data-id="${escUi(row.id)}">Archive duplicate</button>`,
      ].filter(Boolean).join('');
      const testFlag = /checkout diagnostic|your name here|placeholder customer|test record/i.test(`${customer} ${String(row.label ?? '')}`)
        ? ' <span class="admin-status">Possible test</span>'
        : '';
      return `<tr>
        <td>${escUi([row.label, row.line1, row.line2, row.city, row.state, row.postal_code].filter(Boolean).join(', '))}<br /><span class="admin-muted">${escUi(String(row.id)).slice(0, 18)}…</span></td>
        <td>${escUi(customer)}${testFlag}<br /><span class="admin-status">${escUi(String(row.status))}</span> <span class="admin-status">${escUi(String(row.usage_type || 'residential'))}</span><br /><span class="admin-muted">Customer ${escUi(status)}</span></td>
        <td>${escUi(links)}</td>
        <td><div class="admin-actions admin-quality-actions">${actions || '<span class="admin-muted">No safe action.</span>'}</div></td>
      </tr>`;
    }).join('');
    return `<div class="admin-quality-group">
      <h4>${escUi(display || 'Duplicate address')}</h4>
      ${sameCustomer ? '<p class="admin-muted">Same customer and same unit: safe to consolidate the selected record.</p>' : '<p class="admin-muted">Different customer associations. The records are not merged; archive only an unused test duplicate.</p>'}
      <div class="admin-table-scroll"><table class="admin-table"><thead><tr><th>Property</th><th>Customer</th><th>Linked history</th><th>Safe action</th></tr></thead><tbody>${rowMarkup}</tbody></table></div>
    </div>`;
  }).join('')}`;
}

async function loadCommercialQuality(): Promise<void> {
  commercialSetStatus('Reviewing duplicate property records…');
  try {
    const data = await commercialApi<{ groups?: Array<Record<string, unknown>>; scanned?: number }>('/api/admin/data-quality');
    commercialState.qualityGroups = data.groups ?? [];
    commercialState.qualityLoaded = true;
    renderCommercialQuality(commercialState.qualityGroups);
    commercialSetStatus(`${data.scanned ?? 0} property record(s) reviewed.`, 'success');
  } catch (error) {
    commercialSetStatus(friendlyUi(error), 'error');
  }
}
document.querySelector<HTMLElement>('[data-admin-view="commercial"]')?.addEventListener('change', (event) => {
  const select = (event.target as HTMLElement).closest<HTMLSelectElement>('[data-packet-customer]');
  if (!select) return;
  const recipient = document.querySelector<HTMLInputElement>('[data-packet-recipient]');
  if (recipient && !recipient.value.trim()) {
    recipient.value = select.selectedOptions[0]?.dataset.email ?? '';
  }
});

document.querySelector<HTMLElement>('[data-admin-view="commercial"]')?.addEventListener('click', (event) => {
  const target = (event.target as HTMLElement).closest<HTMLElement>('[data-commercial-action]');
  const action = target?.dataset.commercialAction ?? '';
  if (!action) return;
  const id = target?.dataset.id ?? '';
  const run = (work: Promise<unknown>): void => {
    work.catch((error) => commercialSetStatus(friendlyUi(error), 'error'));
  };
  if (action === 'refresh') run(loadCommercial());
  if (action === 'quality-load') run(loadCommercialQuality());
  if (action === 'quality-archive') {
    void adminConfirm({
      title: 'Archive this duplicate property?',
      body: '<p>The property leaves the active list. Its historical links are preserved, and any active future jobs or recurring plans block this action.</p>',
      confirmLabel: 'Archive duplicate',
      danger: true,
    }).then((ok) => {
      if (!ok) return;
      run(
        commercialApi('/api/admin/data-quality', {
          method: 'POST',
          body: JSON.stringify({ action: 'archive_property', propertyId: id }),
        }).then(() => {
          commercialSetStatus('Duplicate property archived. History was preserved.', 'success');
          return Promise.all([loadCommercial(), loadCommercialQuality()]);
        }),
      );
    });
  }
  if (action === 'quality-merge') {
    const targetSelect = document.querySelector<HTMLSelectElement>(`[data-quality-target="${CSS.escape(id)}"]`);
    const targetId = targetSelect?.value ?? '';
    if (!targetId) {
      commercialSetStatus('Choose the property to keep before merging.', 'error');
      return;
    }
    void adminConfirm({
      title: 'Consolidate these duplicate properties?',
      body: '<p>All leads, estimates, requests, appointments, plans, invoices, agreements, contacts and commercial records move to the selected property. The duplicate is archived, never deleted.</p>',
      confirmLabel: 'Consolidate records',
    }).then((ok) => {
      if (!ok) return;
      run(
        commercialApi('/api/admin/data-quality', {
          method: 'POST',
          body: JSON.stringify({ action: 'merge_property', sourcePropertyId: id, targetPropertyId: targetId }),
        }).then(() => {
          commercialSetStatus('Duplicate consolidated with its history preserved.', 'success');
          return Promise.all([loadCommercial(), loadCommercialQuality()]);
        }),
      );
    });
  }
  if (action === 'set-residential') {
    void adminConfirm({
      title: 'Remove this property from the facility view?',
      body: '<p>The property record and all of its history remain. It will be managed on the customer file as a residential property.</p>',
      confirmLabel: 'Remove from facility view',
    }).then((ok) => {
      if (!ok) return;
      run(
        commercialPost({ action: 'set_property_usage', propertyId: id, usageType: 'residential' }).then(() => {
          commercialSetStatus('Property returned to the residential customer file.', 'success');
          return loadCommercial();
        }),
      );
    });
  }
  if (action === 'new-for-facility') {
    const customerId = target?.dataset.customer ?? '';
    commercialState.editingId = '';
    commercialState.editingProposal = { customer_id: customerId, property_id: id };
    commercialState.scope = emptyCommercialScope();
    void renderCommercialEditor();
  }
  if (action === 'new') {
    commercialState.editingId = '';
    commercialState.editingProposal = null;
    commercialState.scope = emptyCommercialScope();
    void renderCommercialEditor();
  }
  if (action === 'new-for-customer') {
    const customerId =
      document.querySelector<HTMLSelectElement>('[data-commercial-customer-filter]')?.value ?? '';
    commercialState.editingId = '';
    commercialState.editingProposal = customerId
      ? { customer_id: customerId, property_id: '' }
      : null;
    commercialState.scope = emptyCommercialScope();
    void renderCommercialEditor();
  }
  if (action === 'edit') run(openCommercialProposal(id));
  if (action === 'preview') {
    window.open(
      `/api/admin/commercial?view=proposal_preview&id=${encodeURIComponent(commercialState.editingId)}`,
      '_blank',
      'noopener',
    );
  }
  if (action === 'close-editor') {
    commercialState.editingId = '';
    commercialState.editingProposal = null;
    const editor = document.querySelector<HTMLElement>('[data-commercial-editor]');
    if (editor) editor.innerHTML = '';
  }
  if (action === 'save-price-match') {
    if (!commercialState.editingId) {
      commercialSetStatus('Save the proposal draft before recording a price match.', 'error');
      return;
    }
    const match = commercialPriceMatchFromForm();
    if (!match) {
      commercialSetStatus('Enter the competitor and comparable scope before saving a price match.', 'error');
      return;
    }
    run(
      commercialPost({
        action: 'save_price_match',
        proposalId: commercialState.editingId,
        ...match,
      }).then(async () => {
        commercialSetStatus('Approved price match recorded. Select the price-match offer and save the proposal.', 'success');
        await openCommercialProposal(commercialState.editingId);
      }),
    );
  }
  if (action === 'save-tax-exemption') {
    const customerId = commercialCurrentCustomerId();
    const field = (name: string): string =>
      document.querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(
        `[data-tax-exemption-field="${name}"]`,
      )?.value.trim() ?? '';
    if (!customerId) {
      commercialSetStatus('Choose the customer before saving a tax-exemption certificate.', 'error');
      return;
    }
    run(
      commercialPost({
        action: 'save_tax_exemption',
        customerId,
        certificateNumber: field('certificateNumber'),
        status: field('status') || 'pending',
        effectiveDate: field('effectiveDate'),
        expirationDate: field('expirationDate'),
        documentReference: field('documentReference'),
        notes: field('notes'),
      }).then(async () => {
        commercialSetStatus('Private exemption certificate record saved.', 'success');
        await refreshCommercialTaxPreview();
      }),
    );
  }
  if (action === 'revoke-tax-exemption') {
    const exemptionId = target?.dataset.exemption ?? '';
    if (!exemptionId) return;
    run(
      commercialPost({ action: 'revoke_tax_exemption', id: exemptionId }).then(async () => {
        commercialSetStatus('Exemption certificate revoked. Tax will apply unless another current certificate is verified.', 'success');
        await refreshCommercialTaxPreview();
      }),
    );
  }
  if (action === 'save' || action === 'save-publish') {
    commercialState.scope = collectCommercialScope();
    run(saveCommercialProposal(action === 'save-publish'));
  }
  if (action === 'add-location') {
    stashCommercialFields();
    commercialState.scope = collectCommercialScope();
    commercialState.scope.locations.push({ propertyId: '', name: '', address: '', notes: '', areas: [] });
    void renderCommercialEditor();
  }
  if (action === 'add-area' || action === 'remove-location' || action === 'add-task' || action === 'remove-area' || action === 'remove-task') {
    stashCommercialFields();
    commercialState.scope = collectCommercialScope();
    const locationEl = target?.closest<HTMLElement>('[data-commercial-location]') ?? null;
    const areaEl = target?.closest<HTMLElement>('[data-commercial-area]') ?? null;
    const taskEl = target?.closest<HTMLElement>('[data-commercial-task]') ?? null;
    const locationIndex = commercialIndexFrom(locationEl, locationEl?.parentElement ?? null);
    const areaIndex = commercialIndexFrom(areaEl, areaEl?.parentElement ?? null);
    const taskIndex = commercialIndexFrom(taskEl, taskEl?.parentElement ?? null);
    const location = commercialState.scope.locations[locationIndex];
    if (action === 'remove-location') commercialState.scope.locations.splice(locationIndex, 1);
    if (action === 'add-area') location?.areas.push({ name: '', notes: '', tasks: [] });
    if (action === 'remove-area') location?.areas.splice(areaIndex, 1);
    if (action === 'add-task') location?.areas[areaIndex]?.tasks.push({ name: '', frequency: '', monthlyCents: 0, visitsPerMonth: 1 });
    if (action === 'remove-task') location?.areas[areaIndex]?.tasks.splice(taskIndex, 1);
    void renderCommercialEditor();
  }
  if (action === 'add-charge' || action === 'remove-charge' || action === 'add-addon' || action === 'remove-addon') {
    stashCommercialFields();
    commercialState.scope = collectCommercialScope();
    if (action === 'add-charge') commercialState.scope.oneTimeCharges.push({ label: '', amountCents: 0, category: 'other' });
    if (action === 'remove-charge') commercialState.scope.oneTimeCharges.splice(Number(target?.dataset.charge ?? 0), 1);
    if (action === 'add-addon') commercialState.scope.addOns.push({ label: '', amountCents: 0, recurring: true });
    if (action === 'remove-addon') commercialState.scope.addOns.splice(Number(target?.dataset.addon ?? 0), 1);
    void renderCommercialEditor();
  }
  if (action === 'asset-preview') {
    const previewPanel = document.querySelector<HTMLElement>('[data-commercial-asset-preview]');
    if (previewPanel) {
      previewPanel.innerHTML = `<div class="admin-record" style="padding:0;">
        <div class="admin-detail-head" style="padding:.65rem .8rem;"><strong>Full-size asset preview</strong><button class="btn btn--ghost btn--small" type="button" data-commercial-action="asset-preview-close">Close preview</button></div>
        <iframe title="Commercial asset full-size preview" src="/api/admin/commercial-assets?view=preview&id=${encodeURIComponent(id)}" style="width:100%;height:85vh;border:0;background:#fff;"></iframe>
      </div>`;
      previewPanel.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }
  if (action === 'asset-preview-close') {
    const previewPanel = document.querySelector<HTMLElement>('[data-commercial-asset-preview]');
    if (previewPanel) previewPanel.innerHTML = '';
  }
  if (action === 'asset-restore') {
    const replaceCurrent = target?.dataset.replaceCurrent === 'true';
    void adminConfirm({
      title: 'Restore this document version?',
      body: `<p>${replaceCurrent ? 'The current active version will be archived and this version will become active.' : 'This version will become the active version for its family.'}</p>`,
      confirmLabel: 'Restore version',
    }).then((ok) => {
      if (!ok) return;
      run(
        commercialApi('/api/admin/commercial-assets', {
          method: 'POST',
          body: JSON.stringify({ action: 'restore', id, replaceCurrent }),
        }).then(() => {
          commercialSetStatus('Document version restored. One active version remains.', 'success');
          commercialPacketLoaded = false;
          return loadCommercialPacketTools(true);
        }),
      );
    });
  }
  if (action === 'send-vendor-documents') {
    const field = (name: string): string =>
      document.querySelector<HTMLInputElement>(`[data-vendor-field="${name}"]`)?.value.trim() ?? '';
    const assetIds = [...document.querySelectorAll<HTMLInputElement>('[data-vendor-asset]:checked')].map((input) => input.value);
    if (!field('recipientEmail') || !field('purpose')) {
      commercialSetStatus('Enter the authorized recipient email and documented purpose.', 'error');
      return;
    }
    if (assetIds.length === 0) {
      commercialSetStatus('Select the private vendor documents to send.', 'error');
      return;
    }
    void adminConfirm({
      title: 'Send authorized vendor documents?',
      body: `<p>Send ${assetIds.length} private vendor document${assetIds.length === 1 ? '' : 's'} to <strong>${escUi(field('recipientEmail'))}</strong> for the recorded purpose.</p><p>This is not a marketing packet.</p>`,
      confirmLabel: 'Send documents',
    }).then((ok) => {
      if (!ok) return;
      run(
        commercialApi<{ status?: string; error?: string }>('/api/admin/commercial-assets', {
          method: 'POST',
          body: JSON.stringify({
            action: 'send_vendor_documents',
            recipientName: field('recipientName'),
            recipientEmail: field('recipientEmail'),
            recipientOrganization: field('recipientOrganization'),
            purpose: field('purpose'),
            assetIds,
          }),
        }).then((result) => {
          commercialSetStatus(
            result.status === 'sent'
              ? 'Vendor documents accepted by the email provider.'
              : `Vendor documents not sent: ${String(result.status ?? result.error ?? 'unknown')}.`,
            result.status === 'sent' ? 'success' : 'error',
          );
          return loadCommercialPacketTools(true);
        }),
      );
    });
  }
  if (action === 'packet-preset') {
    const preset = COMMERCIAL_PACKET_PRESETS[target?.dataset.preset ?? ''];
    if (!preset) return;
    const selectedKinds = new Set(preset.assetKinds);
    for (const input of document.querySelectorAll<HTMLInputElement>('[data-packet-asset]')) {
      const asset = commercialPacketAssets.find((entry) => String(entry.id) === input.value);
      const kind = String(asset?.kind ?? '');
      const privateAsset =
        String(asset?.visibility ?? '') === 'private' ||
        kind.startsWith('private_') ||
        ['walkthrough_form', 'inspection_form'].includes(kind);
      input.checked = !privateAsset && selectedKinds.has(kind);
    }
    const kindSelect = document.querySelector<HTMLSelectElement>('[data-packet-kind]');
    if (kindSelect) kindSelect.value = preset.kind;
    const subject = document.querySelector<HTMLInputElement>('[data-packet-subject]');
    if (subject) subject.value = preset.subject;
    commercialPacketPreview = null;
    commercialSetStatus(`${preset.label} prepared. Review the recipient, subject and attachments, then preview and confirm.`, 'info');
    document.querySelector<HTMLElement>('[data-packet-recipient]')?.focus();
  }
  if (action === 'proposal-preview') {
    window.open(
      `/api/admin/commercial?view=proposal_preview&id=${encodeURIComponent(id)}`,
      '_blank',
      'noopener',
    );
  }
  if (action === 'preview-signing-packet') {
    run(
      commercialPost({ action: 'preview_proposal_packet', id }).then((result) => {
        if (!result.preview) throw new Error('packet_not_found');
        window.dispatchEvent(
          new CustomEvent('ss:packet-preview', {
            detail: { ...(result.preview as Record<string, unknown>), customerSpecific: true },
          }),
        );
        commercialSetStatus('Signing packet prepared for preview. No email or signing request was sent.', 'success');
      }),
    );
  }
  if (action === 'signing-request') {
    window.dispatchEvent(new CustomEvent('ss:document-request', { detail: { id } }));
  }
  if (action === 'preview-packet') {
    const values = packetFormValues();
    run(
      commercialPost({ action: 'preview_packet', ...values }).then((result) => {
        commercialPacketPreview = result.preview
          ? { ...(result.preview as Record<string, unknown>), recipient: values.recipient }
          : null;
        renderCommercialPacketTools();
        commercialSetStatus('Packet preview ready. Review the recipient, subject and attachments before sending.', 'success');
      }),
    );
  }
  if (action === 'send-packet') {
    const values = packetFormValues();
    if (!String(values.recipient ?? '').trim()) {
      commercialSetStatus('Enter the recipient email before sending.', 'error');
      return;
    }
    if (!Array.isArray(values.assetIds) || values.assetIds.length === 0) {
      commercialSetStatus('Select at least one PDF to send.', 'error');
      return;
    }
    const attachmentCount = Array.isArray(values.assetIds) ? values.assetIds.length : 0;
    void adminConfirm({
      title: 'Send this commercial packet?',
      body: `<p>Send <strong>${escUi(String(values.subject || 'the selected packet'))}</strong> to <strong>${escUi(values.recipient)}</strong> with ${attachmentCount} approved attachment${attachmentCount === 1 ? '' : 's'}.</p><p>Private vendor documents are included only if you checked the approval box.</p>`,
      confirmLabel: 'Send packet',
    }).then((ok) => {
      if (!ok) return;
      run(
        commercialPost({ action: 'send_packet', ...values }).then((result) => {
          commercialSetStatus(
            result.status === 'sent'
              ? 'Packet accepted by the email provider.'
              : `Packet not sent: ${String(result.status ?? result.error ?? 'unknown')}.`,
            result.status === 'sent' ? 'success' : 'error',
          );
          commercialPacketLoaded = false;
          return loadCommercialPacketTools(true);
        }),
      );
    });
  }
  if (action === 'publish') {
    run(
      commercialPost({ action: 'publish_proposal', id }).then(() => {
        commercialSetStatus('Proposal published.', 'success');
        return loadCommercial();
      }),
    );
  }
  if (action === 'send') {
    void adminConfirm({ title: 'Send this proposal?', body: '<p>The customer will receive this proposal for electronic signature.</p>', confirmLabel: 'Send proposal' }).then((ok) => {
      if (!ok) return;
      run(
        commercialPost({ action: 'send_proposal', id }).then((result) => {
          commercialSetStatus(
            `Proposal sent for signature. Email: ${String(result.emailStatus ?? 'sent')}.`,
            'success',
          );
          return loadCommercial();
        }),
      );
    });
  }
  if (action === 'revision') {
    run(
      commercialPost({ action: 'revision', id }).then((result) => {
        commercialSetStatus(`Revision v${String(result.version)} created.`, 'success');
        return openCommercialProposal(id);
      }),
    );
  }
  if (action === 'contract') {
    run(
      (async () => {
        try {
          await commercialPost({ action: 'create_contract', proposalId: id });
        } catch (error) {
          if (!String((error as Error).message).includes('first_cleaning_already_redeemed')) {
            throw error;
          }
          const reason = window.prompt(
            'This customer already received the first-cleaning savings. Record the owner exception reason to activate this contract, or cancel.',
          );
          if (!reason?.trim()) {
            commercialSetStatus(
              'Contract not activated. The first-cleaning savings was already redeemed and no owner exception was recorded.',
              'error',
            );
            return;
          }
          await commercialPost({
            action: 'create_contract',
            proposalId: id,
            firstCleaningExceptionReason: reason.trim(),
          });
        }
        commercialSetStatus('Commercial contract created.', 'success');
        await loadCommercial();
      })(),
    );
  }
  if (action === 'approve-invoice-arrangement') {
    void adminConfirm({
      title: 'Approve Net 15 invoicing?',
      body: '<p>This approves the invoice arrangement for this account. It does not record a payment or authorize recurring card charges.</p>',
      confirmLabel: 'Approve Net 15',
    }).then((ok) => {
      if (!ok) return;
      run(
        commercialPost({ action: 'approve_invoice_arrangement', id }).then(() => {
          commercialSetStatus('Net 15 invoice arrangement approved.', 'success');
          return loadCommercial();
        }),
      );
    });
  }
  if (action === 'send-checkout-link') {
    void adminConfirm({
      title: 'Send the first invoice and secure payment link?',
      body: '<p>This generates the first invoice if needed, emails the PDF and includes a secure online payment link when the invoice provider is configured.</p>',
      confirmLabel: 'Send invoice link',
    }).then((ok) => {
      if (!ok) return;
      run(sendCommercialCheckoutLink(id));
    });
  }
  if (action === 'invoice') {
    void adminConfirm({ title: 'Generate the next contract invoice?', body: '<p>This creates the invoice for the current billing period.</p>', confirmLabel: 'Generate invoice' }).then((ok) => {
      if (!ok) return;
      run(
        commercialPost({ action: 'generate_invoice', contractId: id }).then((result) => {
          const invoice = (result.invoice ?? {}) as Record<string, unknown>;
          commercialSetStatus(
            `Invoice ${String(invoice.number)} created for ${moneyUi(invoice.totalCents)}.`,
            'success',
          );
          return loadCommercial();
        }),
      );
    });
  }
  if (action === 'archive') {
    void adminConfirm({ title: 'Archive this proposal?', body: '<p>It stays in history and cannot be edited.</p>', confirmLabel: 'Archive proposal', danger: true }).then((ok) => {
      if (!ok) return;
      run(
        commercialPost({ action: 'archive_proposal', id }).then(() => {
          commercialSetStatus('Proposal archived.', 'success');
          return loadCommercial();
        }),
      );
    });
  }
  if (action === 'inspection-form') {
    const kind = target?.dataset.kind ?? 'inspection_form';
    const asset = commercialPacketAssets.find((entry) => String(entry.kind) === kind);
    if (asset?.id) {
      window.open(`/api/admin/commercial-assets?view=download&id=${encodeURIComponent(String(asset.id))}`, '_blank', 'noopener');
    } else {
      commercialSetStatus('Loading the internal form library. Try again in a moment.', 'info');
      void loadCommercialPacketTools(true);
    }
  }
  if (action === 'property') run(openCommercialProperty(id));
  if (action === 'schedule' || action === 'open-contract') run(openCommercialSchedule(id));
});

document.querySelector<HTMLElement>('[data-admin-view="commercial"]')?.addEventListener('click', (event) => {
  const target = (event.target as HTMLElement).closest<HTMLElement>(
    '[data-commercial-schedule-action], [data-commercial-schedule-nav]',
  );
  if (!target) return;
  const nav = target.dataset.commercialScheduleNav;
  if (nav) {
    window.dispatchEvent(new CustomEvent('ss-admin-navigate', { detail: { view: nav } }));
    return;
  }
  const action = target.dataset.commercialScheduleAction ?? '';
  const id = target.dataset.id ?? '';
  const run = (work: Promise<unknown>): void => {
    work.catch((error) => commercialSetStatus(friendlyUi(error), 'error'));
  };
  if (action === 'close') {
    commercialScheduleState = null;
    const panel = document.querySelector<HTMLElement>('[data-commercial-schedule-panel]');
    if (panel) panel.innerHTML = '';
  }
  if (action === 'preview') run(previewCommercialScheduleUi());
  if (action === 'approve') run(approveCommercialScheduleUi());
  if (action === 'pause') run(setCommercialScheduleStatusUi(id, 'paused'));
  if (action === 'resume') run(setCommercialScheduleStatusUi(id, 'active'));
  if (action === 'cancel') run(setCommercialScheduleStatusUi(id, 'cancelled'));
});

document.querySelector<HTMLElement>('[data-admin-view="commercial"]')?.addEventListener('change', (event) => {
  const select = (event.target as HTMLElement).closest<HTMLSelectElement>(
    '[data-schedule-field="propertyId"]',
  );
  if (!select || !commercialScheduleState) return;
  const defaults = commercialScheduleState.defaults[select.value];
  if (!defaults) return;
  const scope = document.querySelector<HTMLTextAreaElement>('[data-schedule-field="scopeNotes"]');
  const access = document.querySelector<HTMLTextAreaElement>(
    '[data-schedule-field="accessInstructions"]',
  );
  if (scope) scope.value = defaults.scopeNotes;
  if (access) access.value = defaults.accessInstructions;
});

document.querySelector<HTMLElement>('[data-admin-view="commercial"]')?.addEventListener('change', (event) => {
  const select = (event.target as HTMLElement).closest<HTMLSelectElement>(
    '[data-commercial-field="customerId"]',
  );
  if (!select) return;
  const property = document.querySelector<HTMLSelectElement>('[data-commercial-field="propertyId"]');
  if (property) property.innerHTML = commercialPropOptions('', select.value);
  void refreshCommercialTaxPreview();
});

document.querySelector<HTMLElement>('[data-admin-view="commercial"]')?.addEventListener('change', (event) => {
  const target = event.target as HTMLElement;
  if (
    target.closest('[data-commercial-field="propertyId"]') ||
    target.closest('[data-commercial-field="serviceType"]') ||
    target.closest('[data-task-field="taxClass"]') ||
    target.closest('[data-charge-field="taxClass"]') ||
    target.closest('[data-addon-field="taxClass"]')
  ) {
    void refreshCommercialTaxPreview();
  }
});

document.querySelector<HTMLInputElement>('[data-commercial-facility-search]')?.addEventListener('input', (event) => {
  const term = (event.target as HTMLInputElement).value.trim().toLowerCase();
  for (const account of document.querySelectorAll<HTMLElement>('[data-facility-account]')) {
    const matches = !term || (account.dataset.facilitySearch ?? '').includes(term);
    account.hidden = !matches;
  }
});
document.querySelector<HTMLElement>('[data-admin-view="commercial"]')?.addEventListener('submit', (event) => {
  const form = event.target as HTMLFormElement;
  if (form.matches('[data-commercial-asset-form]')) {
    event.preventDefault();
    void uploadCommercialAsset(form).catch((error) => commercialSetStatus(friendlyUi(error), 'error'));
    return;
  }
  if (form.matches('[data-commercial-asset-replace]')) {
    event.preventDefault();
    void replaceCommercialAssetUi(form).catch((error) => commercialSetStatus(friendlyUi(error), 'error'));
    return;
  }
  if (form.matches('[data-commercial-asset-archive]')) {
    event.preventDefault();
    void archiveCommercialAssetUi(form).catch((error) => commercialSetStatus(friendlyUi(error), 'error'));
    return;
  }
  if (form.matches('[data-commercial-asset-family]')) {
    event.preventDefault();
    const data = new FormData(form);
    void commercialApi('/api/admin/commercial-assets', {
      method: 'POST',
      body: JSON.stringify({
        action: 'assign_family',
        id: form.dataset.id ?? '',
        familyKey: data.get('familyKey'),
        versionLabel: data.get('versionLabel'),
      }),
    })
      .then(() => {
        commercialSetStatus('Document family mapping saved.', 'success');
        commercialPacketLoaded = false;
        return loadCommercialPacketTools(true);
      })
      .catch((error) => commercialSetStatus(friendlyUi(error), 'error'));
    return;
  }
  if (form.matches('[data-commercial-facility-form]')) {
    event.preventDefault();
    const data = new FormData(form);
    commercialPost({
      action: 'create_facility',
      customerId: data.get('customerId'),
      label: data.get('label'),
      line1: data.get('line1'),
      line2: data.get('line2'),
      city: data.get('city'),
      state: data.get('state'),
      postalCode: data.get('postalCode'),
      accessNotes: data.get('accessNotes'),
      parkingNotes: data.get('parkingNotes'),
    })
      .then((result) => {
        commercialSetStatus(
          result.reused ? 'Existing facility reused; no duplicate property was created.' : 'Facility added.',
          'success',
        );
        return loadCommercial();
      })
      .catch((error) => commercialSetStatus(friendlyUi(error), 'error'));
    return;
  }
  if (form.matches('[data-commercial-contact-form]')) {
    event.preventDefault();
    const data = new FormData(form);
    commercialPost({
      action: 'add_contact',
      propertyId: data.get('propertyId'),
      name: data.get('name'),
      title: data.get('title'),
      role: data.get('role'),
      email: data.get('email'),
      phone: data.get('phone'),
      isPrimary: data.get('isPrimary') === 'on',
    })
      .then(() => {
        commercialSetStatus('Facility contact added.', 'success');
        return openCommercialProperty(String(data.get('propertyId')));
      })
      .catch((error) => commercialSetStatus(friendlyUi(error), 'error'));
  }
  if (form.matches('[data-commercial-walkthrough-form]')) {
    event.preventDefault();
    const data = new FormData(form);
    commercialPost({
      action: 'add_walkthrough',
      propertyId: data.get('propertyId'),
      walkedAt: data.get('walkedAt'),
      attendees: data.get('attendees'),
      findings: data.get('findings'),
      scopeNotes: data.get('scopeNotes'),
      followUp: data.get('followUp'),
    })
      .then(() => {
        commercialSetStatus('Walkthrough recorded.', 'success');
        return openCommercialProperty(String(data.get('propertyId')));
      })
      .catch((error) => commercialSetStatus(friendlyUi(error), 'error'));
  }
});

export async function openCommercialProposalFromCustomer(id: string): Promise<void> {
  await loadCommercial();
  await openCommercialProposal(id);
}

export async function openCommercialPacketForCustomer(
  customerId: string,
  email = '',
): Promise<void> {
  await loadCommercial();
  await loadCommercialPacketTools(true).catch(() => undefined);
  const select = document.querySelector<HTMLSelectElement>('[data-packet-customer]');
  if (select) {
    select.value = customerId;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  }
  const recipient = document.querySelector<HTMLInputElement>('[data-packet-recipient]');
  if (recipient && email && !recipient.value.trim()) recipient.value = email;
  document
    .querySelector<HTMLElement>('[data-commercial-packet-tools]')
    ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
