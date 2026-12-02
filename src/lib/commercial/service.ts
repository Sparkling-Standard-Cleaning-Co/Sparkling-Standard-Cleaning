/**
 * Commercial accounts, custom proposals, agreements and contract billing.
 *
 * A commercial proposal is owner-authored structured scope. It is independent
 * of the public estimator's fixed service configuration, but it reuses the
 * existing customer/property, document-signing, invoice and audit systems.
 */
import type { D1Database } from '../admin/d1.ts';
import { AdminAuthError, audit, type AdminActor } from '../admin/operations.ts';
import { createInvoice } from '../admin/billing.ts';
import {
  bundleCodeFor,
  serviceCodeFor,
  standardCommercialTerms,
  type CommercialServiceType,
  type PaymentArrangement,
} from '../../config/commercial-terms.ts';
import {
  addBundleItem,
  approveTemplate,
  createSigningRequest,
  createTemplate,
  duplicateBundle,
  sendSigningEmail,
} from '../documents/service.ts';

export type ProposalStatus =
  | 'draft'
  | 'published'
  | 'sent'
  | 'accepted'
  | 'declined'
  | 'expired'
  | 'archived';

export type BillingFrequency = 'monthly' | 'quarterly' | 'semiannual' | 'annual' | 'per_visit';
export type InvoiceArrangementStatus = 'not_requested' | 'requested' | 'approved' | 'declined';

export interface ProposalTask {
  name: string;
  frequency: string;
  monthlyCents: number;
}

export interface ProposalArea {
  name: string;
  notes: string;
  tasks: ProposalTask[];
}

export interface ProposalLocation {
  propertyId: string;
  name: string;
  address: string;
  notes: string;
  areas: ProposalArea[];
}

export interface ProposalScope {
  locations: ProposalLocation[];
  oneTimeCharges: Array<{ label: string; amountCents: number }>;
  addOns: Array<{ label: string; amountCents: number; recurring: boolean }>;
  supplies: string;
  equipment: string;
  crewRequirements: string;
  scheduleNotes: string;
  accessArrangements: string;
  specialRequirements: string;
  exclusions: string;
}

export interface ProposalInput {
  customerId: string;
  propertyId?: string;
  branchId?: string;
  title: string;
  serviceType: CommercialServiceType;
  billingFrequency: BillingFrequency;
  paymentTerms: string;
  paymentArrangement: PaymentArrangement;
  taxRateBps: number;
  discountCents: number;
  expirationDate?: string;
  notes?: string;
  terms?: string;
  legalBusinessName: string;
  signerName: string;
  signerTitle: string;
  billingContactName: string;
  billingContactEmail: string;
  responsiblePayer: string;
  facilityContactName: string;
  facilityContactEmail: string;
  facilityContactPhone: string;
  accessCustody: boolean;
  scope: ProposalScope;
}

export interface ProposalTotals {
  recurringTotalCents: number;
  oneTimeTotalCents: number;
  taxCents: number;
  discountCents: number;
  firstInvoiceTotalCents: number;
}

const FREQUENCIES = new Set<BillingFrequency>([
  'monthly',
  'quarterly',
  'semiannual',
  'annual',
  'per_visit',
]);

const SERVICE_TYPES = new Set<CommercialServiceType>([
  'commercial',
  'church',
  'property_management',
]);

const PAYMENT_ARRANGEMENTS = new Set<PaymentArrangement>(['pay_now', 'net_15']);

export { bundleCodeFor, serviceCodeFor, standardCommercialTerms };

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function cents(value: unknown): number {
  const parsed = Math.round(Number(value));
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

export function billingIntervalMonths(frequency: BillingFrequency): number {
  switch (frequency) {
    case 'quarterly':
      return 3;
    case 'semiannual':
      return 6;
    case 'annual':
      return 12;
    default:
      return 1;
  }
}

function addMonthsAnchored(date: string, months: number, anchorDay: number): string {
  const [year, month] = date.split('-').map(Number);
  const targetMonth = (month ?? 1) - 1 + months;
  const targetYear = (year ?? 1970) + Math.floor(targetMonth / 12);
  const normalizedMonth = ((targetMonth % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(targetYear, normalizedMonth + 1, 0, 12)).getUTCDate();
  const day = Math.min(Math.max(1, anchorDay), lastDay);
  return `${targetYear}-${String(normalizedMonth + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function nextInvoiceDate(start: string, frequency: BillingFrequency): string {
  const anchor = Number(start.slice(8, 10)) || 1;
  return addMonthsAnchored(start, billingIntervalMonths(frequency), anchor);
}

function branchTimeZone(branchId: string | null | undefined): string {
  return branchId === 'branch_tampa' ? 'America/New_York' : 'America/Chicago';
}

function branchToday(branchId: string | null | undefined): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: branchTimeZone(branchId),
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function addCalendarDays(date: string, days: number): string {
  const value = Date.parse(`${date}T12:00:00Z`);
  return new Date(value + days * 86_400_000).toISOString().slice(0, 10);
}

export function paymentTermsDueDate(issueDate: string, paymentTerms: string): string {
  const terms = String(paymentTerms ?? '').trim();
  const net = /net\s*(\d+)/i.exec(terms);
  if (net) return addCalendarDays(issueDate, Math.max(0, Number(net[1])));
  if (/(due\s*(up)?on\s*receipt|upon\s*receipt|due\s*immediately|immediate)/i.test(terms)) {
    return issueDate;
  }
  // Commercial agreements historically default to Net 15.
  return addCalendarDays(issueDate, 15);
}

function normalizeScope(raw: unknown): ProposalScope {
  const input = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const locations = Array.isArray(input.locations)
    ? input.locations.slice(0, 40).map((entry) => {
        const location = entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : {};
        const areas = Array.isArray(location.areas)
          ? location.areas.slice(0, 80).map((areaEntry) => {
              const area = areaEntry && typeof areaEntry === 'object' ? (areaEntry as Record<string, unknown>) : {};
              const tasks = Array.isArray(area.tasks)
                ? area.tasks.slice(0, 100).map((taskEntry) => {
                    const task =
                      taskEntry && typeof taskEntry === 'object'
                        ? (taskEntry as Record<string, unknown>)
                        : {};
                    return {
                      name: text(task.name, 200),
                      frequency: text(task.frequency, 80),
                      monthlyCents: cents(task.monthlyCents),
                    };
                  }).filter((task) => task.name)
                : [];
              return {
                name: text(area.name, 160),
                notes: text(area.notes, 1000),
                tasks,
              };
            }).filter((area) => area.name || area.tasks.length > 0)
          : [];
        return {
          propertyId: text(location.propertyId, 100),
          name: text(location.name, 200),
          address: text(location.address, 300),
          notes: text(location.notes, 1000),
          areas,
        };
      }).filter((location) => location.name || location.address || location.areas.length > 0)
    : [];
  const charges = Array.isArray(input.oneTimeCharges)
    ? input.oneTimeCharges.slice(0, 40).map((entry) => {
        const charge = entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : {};
        return { label: text(charge.label, 200), amountCents: cents(charge.amountCents) };
      }).filter((charge) => charge.label && charge.amountCents > 0)
    : [];
  const addOns = Array.isArray(input.addOns)
    ? input.addOns.slice(0, 40).map((entry) => {
        const addOn = entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : {};
        return {
          label: text(addOn.label, 200),
          amountCents: cents(addOn.amountCents),
          recurring: addOn.recurring === true,
        };
      }).filter((addOn) => addOn.label && addOn.amountCents > 0)
    : [];
  return {
    locations,
    oneTimeCharges: charges,
    addOns,
    supplies: text(input.supplies, 300),
    equipment: text(input.equipment, 300),
    crewRequirements: text(input.crewRequirements, 500),
    scheduleNotes: text(input.scheduleNotes, 1000),
    accessArrangements: text(input.accessArrangements, 1000),
    specialRequirements: text(input.specialRequirements, 2000),
    exclusions: text(input.exclusions, 2000),
  };
}

export function calculateProposalTotals(input: {
  scope: ProposalScope;
  taxRateBps: number;
  discountCents: number;
}): ProposalTotals {
  let recurring = 0;
  for (const location of input.scope.locations) {
    for (const area of location.areas) {
      for (const task of area.tasks) recurring += task.monthlyCents;
    }
  }
  for (const addOn of input.scope.addOns) {
    if (addOn.recurring) recurring += addOn.amountCents;
  }
  let oneTime = 0;
  for (const charge of input.scope.oneTimeCharges) oneTime += charge.amountCents;
  for (const addOn of input.scope.addOns) {
    if (!addOn.recurring) oneTime += addOn.amountCents;
  }
  const subtotal = recurring + oneTime;
  const discount = Math.min(subtotal, Math.max(0, Math.round(input.discountCents)));
  const taxable = Math.max(0, subtotal - discount);
  const taxRate = Math.min(10000, Math.max(0, Math.round(input.taxRateBps)));
  const tax = Math.round((taxable * taxRate) / 10000);
  return {
    recurringTotalCents: recurring,
    oneTimeTotalCents: oneTime,
    discountCents: discount,
    taxCents: tax,
    firstInvoiceTotalCents: Math.max(0, taxable + tax),
  };
}

function normalizeInput(input: Record<string, unknown>): {
  value: ProposalInput;
  totals: ProposalTotals;
} {
  const customerId = text(input.customerId, 100);
  if (!customerId) throw new AdminAuthError(400, 'customer_required');
  const title = text(input.title, 200);
  if (!title) throw new AdminAuthError(400, 'proposal_title_required');
  const frequency = text(input.billingFrequency, 20) as BillingFrequency;
  if (!FREQUENCIES.has(frequency)) throw new AdminAuthError(400, 'billing_frequency_invalid');
  const serviceType = (text(input.serviceType, 40) || 'commercial') as CommercialServiceType;
  if (!SERVICE_TYPES.has(serviceType)) throw new AdminAuthError(400, 'service_type_invalid');
  const paymentArrangement = (text(input.paymentArrangement, 20) || 'pay_now') as PaymentArrangement;
  if (!PAYMENT_ARRANGEMENTS.has(paymentArrangement)) throw new AdminAuthError(400, 'payment_arrangement_invalid');
  const taxRateBps = Math.min(10000, Math.max(0, Math.round(Number(input.taxRateBps) || 0)));
  const discountCents = Math.min(1_000_000_00, Math.max(0, Math.round(Number(input.discountCents) || 0)));
  const expirationDate = text(input.expirationDate, 10);
  if (expirationDate && !/^\d{4}-\d{2}-\d{2}$/.test(expirationDate)) {
    throw new AdminAuthError(400, 'proposal_expiration_invalid');
  }
  const scope = normalizeScope(input.scope);
  if (scope.locations.length === 0) throw new AdminAuthError(400, 'proposal_scope_required');
  let taskCount = 0;
  for (const location of scope.locations) {
    for (const area of location.areas) taskCount += area.tasks.length;
  }
  if (taskCount === 0) throw new AdminAuthError(400, 'proposal_tasks_required');
  const totals = calculateProposalTotals({ scope, taxRateBps, discountCents });
  if (totals.recurringTotalCents === 0 && totals.oneTimeTotalCents === 0) {
    throw new AdminAuthError(400, 'proposal_price_required');
  }
  const terms = text(input.terms, 12000) || standardCommercialTerms(serviceType);
  return {
    value: {
      customerId,
      propertyId: text(input.propertyId, 100),
      branchId: text(input.branchId, 60),
      title,
      serviceType,
      billingFrequency: frequency,
      paymentTerms: text(input.paymentTerms, 120) || 'Net 15',
      paymentArrangement,
      taxRateBps,
      discountCents,
      expirationDate,
      notes: text(input.notes, 2000),
      terms,
      legalBusinessName: text(input.legalBusinessName, 200),
      signerName: text(input.signerName, 160),
      signerTitle: text(input.signerTitle, 120),
      billingContactName: text(input.billingContactName, 160),
      billingContactEmail: text(input.billingContactEmail, 200).toLowerCase(),
      responsiblePayer: text(input.responsiblePayer, 160),
      facilityContactName: text(input.facilityContactName, 160),
      facilityContactEmail: text(input.facilityContactEmail, 200).toLowerCase(),
      facilityContactPhone: text(input.facilityContactPhone, 40),
      accessCustody: input.accessCustody === true || input.accessCustody === 'true' || input.accessCustody === 'yes',
      scope,
    },
    totals,
  };
}

function money(value: number): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(value / 100);
}

function scopeHtml(scope: ProposalScope): string {
  return scope.locations
    .map((location) => {
      const areas = location.areas
        .map((area) => {
          const rows = area.tasks
            .map(
              (task) =>
                `<tr><td>${escapeHtml(task.name)}</td><td>${escapeHtml(task.frequency)}</td><td style="text-align:right">${money(task.monthlyCents)}</td></tr>`,
            )
            .join('');
          return `<h4>${escapeHtml(area.name)}</h4>${area.notes ? `<p>${escapeHtml(area.notes)}</p>` : ''}<table><thead><tr><th>Task</th><th>Frequency</th><th>Price / period</th></tr></thead><tbody>${rows}</tbody></table>`;
        })
        .join('');
      return `<section><h3>${escapeHtml(location.name || location.address || 'Location')}</h3>${location.address ? `<p>${escapeHtml(location.address)}</p>` : ''}${location.notes ? `<p>${escapeHtml(location.notes)}</p>` : ''}${areas}</section>`;
    })
    .join('');
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value as Record<string, unknown>)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function renderProposalHtml(input: {
  proposalNumber: string;
  title: string;
  customerName: string;
  propertyLine: string;
  serviceType: CommercialServiceType;
  billingFrequency: BillingFrequency;
  paymentTerms: string;
  paymentArrangement: PaymentArrangement;
  expirationDate: string;
  notes: string;
  terms: string;
  legalBusinessName: string;
  signerName: string;
  signerTitle: string;
  billingContactName: string;
  billingContactEmail: string;
  responsiblePayer: string;
  facilityContactName: string;
  facilityContactEmail: string;
  facilityContactPhone: string;
  accessCustody: boolean;
  scope: ProposalScope;
  totals: ProposalTotals;
}): string {
  const terms = input.terms ? `<h3>Terms and conditions</h3><p>${escapeHtml(input.terms).replaceAll('\n', '<br>')}</p>` : '';
  const exclusions = input.scope.exclusions
    ? `<h3>Exclusions</h3><p>${escapeHtml(input.scope.exclusions).replaceAll('\n', '<br>')}</p>`
    : '';
  const oneTime = input.scope.oneTimeCharges.length + input.scope.addOns.filter((entry) => !entry.recurring).length
    ? `<h3>One-time charges</h3><table><thead><tr><th>Item</th><th style="text-align:right">Amount</th></tr></thead><tbody>${[
        ...input.scope.oneTimeCharges,
        ...input.scope.addOns.filter((entry) => !entry.recurring),
      ]
        .map((entry) => `<tr><td>${escapeHtml(entry.label)}</td><td style="text-align:right">${money(entry.amountCents)}</td></tr>`)
        .join('')}</tbody></table>`
    : '';
  const responsibilities = [
    input.scope.supplies ? `Supplies: ${input.scope.supplies}` : '',
    input.scope.equipment ? `Equipment: ${input.scope.equipment}` : '',
    input.scope.crewRequirements ? `Crew: ${input.scope.crewRequirements}` : '',
    input.scope.scheduleNotes ? `Schedule: ${input.scope.scheduleNotes}` : '',
    input.scope.accessArrangements ? `Access: ${input.scope.accessArrangements}` : '',
    input.scope.specialRequirements ? `Special requirements: ${input.scope.specialRequirements}` : '',
  ].filter(Boolean);
  const contacts = [
    input.legalBusinessName ? `Client legal business name: ${input.legalBusinessName}` : '',
    input.customerName ? `Customer: ${input.customerName}` : '',
    input.signerName || input.signerTitle ? `Authorized representative: ${[input.signerName, input.signerTitle].filter(Boolean).join(' ? ')}` : '',
    input.billingContactName || input.billingContactEmail
      ? `Billing contact: ${input.billingContactName}${input.billingContactEmail ? ` ? ${input.billingContactEmail}` : ''}`
      : '',
    input.responsiblePayer ? `Responsible payer: ${input.responsiblePayer}` : '',
    input.facilityContactName || input.facilityContactEmail || input.facilityContactPhone
      ? `Day-to-day facility contact: ${[input.facilityContactName, input.facilityContactEmail, input.facilityContactPhone].filter(Boolean).join(' ? ')}`
      : '',
  ].filter(Boolean);
  const payment = input.paymentArrangement === 'net_15'
    ? `Monthly invoicing with ${escapeHtml(input.paymentTerms)} terms, subject to administrative approval before the first invoice is issued.`
    : `Pay Now for the first invoice total stated below. A payment does not authorize future recurring charges.`;
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(input.title)}</title><style>
body{font-family:Georgia,serif;color:#2d2523;line-height:1.55;max-width:900px;margin:0 auto;padding:40px}
h1,h2,h3,h4{font-family:Arial,Helvetica,sans-serif;color:#5d2b36} h1{font-size:28px;margin:0 0 4px}
.brand{font-family:Arial,Helvetica,sans-serif;font-weight:700;letter-spacing:.14em;color:#a98544}
table{width:100%;border-collapse:collapse;margin:8px 0 20px}th,td{border-bottom:1px solid #e6ddd5;padding:7px;text-align:left;font-size:14px}
.totals{background:#fbf6f0;border:1px solid #e6ddd5;padding:16px;border-radius:8px}
.totals p{display:flex;justify-content:space-between;margin:4px 0} .muted{color:#7d7169}
section{margin:18px 0}
</style></head><body>
<p class="brand">SPARKLING STANDARD</p>
<h1>${escapeHtml(input.title)}</h1>
<p class="muted">Proposal ${escapeHtml(input.proposalNumber)} ? ${escapeHtml(input.customerName)} ? ${escapeHtml(input.propertyLine)}</p>
<p><strong>Service:</strong> ${escapeHtml(input.serviceType.replaceAll('_', ' '))} ? <strong>Billing:</strong> ${escapeHtml(input.billingFrequency.replaceAll('_', ' '))} ? <strong>Terms:</strong> ${escapeHtml(input.paymentTerms)}${input.expirationDate ? ` ? <strong>Valid through:</strong> ${escapeHtml(input.expirationDate)}` : ''}</p>
${contacts.length ? `<h3>Client and facility contacts</h3><ul>${contacts.map((line) => `<li>${escapeHtml(line)}</li>`).join('')}</ul>` : ''}
${input.notes ? `<p>${escapeHtml(input.notes).replaceAll('\n', '<br>')}</p>` : ''}
${scopeHtml(input.scope)}
${responsibilities.length ? `<h3>Responsibilities and schedule</h3><ul>${responsibilities.map((line) => `<li>${escapeHtml(line)}</li>`).join('')}</ul>` : ''}
${oneTime}
${exclusions}
<div class="totals">
<p><span>Recurring service total</span><strong>${money(input.totals.recurringTotalCents)}</strong></p>
<p><span>One-time charges</span><strong>${money(input.totals.oneTimeTotalCents)}</strong></p>
<p><span>Discount</span><strong>-${money(input.totals.discountCents)}</strong></p>
<p><span>Tax</span><strong>${money(input.totals.taxCents)}</strong></p>
<p><span>First invoice total</span><strong>${money(input.totals.firstInvoiceTotalCents)}</strong></p>
</div>
<h3>Payment arrangement</h3><p>${payment}</p>
${input.accessCustody ? '<p><strong>Access custody:</strong> The approved Commercial Key Custody and Access Authorization is required before keys, fobs, badges or access cards are retained.</p>' : ''}
${terms}
<h3>Acceptance</h3>
<p>By signing electronically, the customer accepts this proposal and the incorporated approved terms and facility schedule. The signed copy, pricing snapshot and document hash are retained as the executed agreement.</p>
<p class="muted">Sparkling Standard Cleaning Co. ? Standards That Sparkle. ? (850) 426-8479</p>
</body></html>`;
}

function rowToProposal(row: Record<string, unknown>): Record<string, unknown> {
  return {
    ...row,
    scope: JSON.parse(String(row.scope_json ?? '{}')),
    snapshot: JSON.parse(String(row.snapshot_json ?? '{}')),
  };
}

async function proposalRow(
  db: D1Database,
  actor: AdminActor,
  id: string,
): Promise<Record<string, unknown> | null> {
  const scopeSql = actor.role === 'owner' || !actor.branchId ? '' : ' AND p.branch_id = ?';
  return db
    .prepare(
      `SELECT p.*, c.first_name, c.last_name, c.company_name,
              (SELECT value FROM customer_contacts WHERE customer_id = c.id AND kind = 'email' ORDER BY is_primary DESC LIMIT 1) AS customer_email,
              pr.label AS property_label, pr.line1, pr.city, pr.state, pr.postal_code
       FROM commercial_proposals p
       JOIN customers c ON c.id = p.customer_id
       LEFT JOIN properties pr ON pr.id = p.property_id
       WHERE p.id = ?${scopeSql} LIMIT 1`,
    )
    .bind(id, ...(scopeSql ? [actor.branchId] : []))
    .first<Record<string, unknown>>();
}

async function expireProposals(db: D1Database): Promise<void> {
  const today = new Date().toISOString().slice(0, 10);
  await db
    .prepare(
      `UPDATE commercial_proposals SET status = 'expired', updated_at = ?
       WHERE status IN ('published','sent') AND expiration_date IS NOT NULL AND expiration_date < ?`,
    )
    .bind(new Date().toISOString(), today)
    .run()
    .catch(() => undefined);
}

export async function listCommercialProposals(
  db: D1Database,
  actor: AdminActor,
  filters: { status?: string; customerId?: string } = {},
): Promise<Array<Record<string, unknown>>> {
  await expireProposals(db);
  const clauses = ['1 = 1'];
  const binds: unknown[] = [];
  if (actor.role !== 'owner' && actor.branchId) {
    clauses.push('p.branch_id = ?');
    binds.push(actor.branchId);
  } else if (actor.role !== 'owner' && !actor.branchId) {
    clauses.push('1 = 0');
  }
  if (filters.status) {
    clauses.push('p.status = ?');
    binds.push(filters.status);
  }
  if (filters.customerId) {
    clauses.push('p.customer_id = ?');
    binds.push(filters.customerId);
  }
  const result = await db
    .prepare(
      `SELECT p.id, p.proposal_number, p.title, p.status, p.version, p.service_type,
              p.billing_frequency, p.payment_arrangement, p.invoice_arrangement_status,
              p.recurring_total_cents, p.one_time_total_cents, p.first_invoice_total_cents,
              p.expiration_date, p.signing_request_id, p.contract_id, p.created_at, p.updated_at,
              c.first_name, c.last_name, c.company_name,
              pr.label AS property_label, pr.line1, pr.city
       FROM commercial_proposals p
       JOIN customers c ON c.id = p.customer_id
       LEFT JOIN properties pr ON pr.id = p.property_id
       WHERE ${clauses.join(' AND ')}
       ORDER BY p.created_at DESC LIMIT 200`,
    )
    .bind(...binds)
    .all<Record<string, unknown>>();
  return result.results ?? [];
}

export async function getCommercialProposal(
  db: D1Database,
  actor: AdminActor,
  id: string,
): Promise<Record<string, unknown>> {
  await expireProposals(db);
  const row = await proposalRow(db, actor, id);
  if (!row) throw new AdminAuthError(404, 'proposal_not_found');
  await syncProposalSigningStatus(db, id);
  const fresh = await proposalRow(db, actor, id);
  return rowToProposal(fresh ?? row);
}

async function nextProposalNumber(db: D1Database): Promise<string> {
  const year = new Date().getUTCFullYear();
  const row = await db
    .prepare("SELECT COUNT(*) AS count FROM commercial_proposals WHERE proposal_number LIKE ?")
    .bind(`CMP-${year}-%`)
    .first<{ count: number }>();
  const sequence = Number(row?.count ?? 0) + 1;
  return `CMP-${year}-${String(sequence).padStart(4, '0')}`;
}

export async function createCommercialProposal(
  db: D1Database,
  actor: AdminActor,
  input: Record<string, unknown>,
): Promise<{ id: string; proposalNumber: string }> {
  if (!['owner', 'manager'].includes(actor.role)) throw new AdminAuthError(403, 'admin_required');
  const { value, totals } = normalizeInput(input);
  const customer = await db
    .prepare('SELECT id, primary_branch_id, company_name FROM customers WHERE id = ? LIMIT 1')
    .bind(value.customerId)
    .first<{ id: string; primary_branch_id: string | null; company_name: string | null }>();
  if (!customer) throw new AdminAuthError(404, 'customer_not_found');
  if (!value.legalBusinessName) value.legalBusinessName = text(customer.company_name, 200);
  if (value.propertyId) {
    const property = await db
      .prepare('SELECT id FROM properties WHERE id = ? AND customer_id = ? LIMIT 1')
      .bind(value.propertyId, value.customerId)
      .first();
    if (!property) throw new AdminAuthError(400, 'property_invalid');
  }
  const branchId = value.branchId || customer.primary_branch_id || 'branch_pensacola';
  if (actor.role !== 'owner' && actor.branchId && branchId !== actor.branchId) {
    throw new AdminAuthError(403, 'branch_scope_denied');
  }
  const id = `prop_${crypto.randomUUID()}`;
  const proposalNumber = await nextProposalNumber(db);
  await db
    .prepare(
      `INSERT INTO commercial_proposals
       (id, branch_id, customer_id, property_id, proposal_number, title, status, version,
        service_type, billing_frequency, payment_terms, payment_arrangement, tax_rate_bps, discount_cents,
        recurring_total_cents, one_time_total_cents, first_invoice_total_cents,
        expiration_date, notes, terms, exclusions, scope_json, legal_business_name, signer_title,
        billing_contact_name, billing_contact_email, responsible_payer, facility_contact_name,
        facility_contact_email, facility_contact_phone, access_custody, signer_name, created_by_admin_user_id)
       VALUES (?, ?, ?, ?, ?, ?, 'draft', 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      branchId,
      value.customerId,
      value.propertyId || null,
      proposalNumber,
      value.title,
      value.serviceType,
      value.billingFrequency,
      value.paymentTerms,
      value.paymentArrangement,
      value.taxRateBps,
      totals.discountCents,
      totals.recurringTotalCents,
      totals.oneTimeTotalCents,
      totals.firstInvoiceTotalCents,
      value.expirationDate || null,
      value.notes ?? '',
      value.terms ?? '',
      value.scope.exclusions,
      JSON.stringify(value.scope),
      value.legalBusinessName,
      value.signerTitle,
      value.billingContactName,
      value.billingContactEmail,
      value.responsiblePayer,
      value.facilityContactName,
      value.facilityContactEmail,
      value.facilityContactPhone,
      value.accessCustody ? 1 : 0,
      value.signerName,
      actor.id,
    )
    .run();
  await db
    .prepare("UPDATE commercial_proposals SET invoice_arrangement_status = ? WHERE id = ?")
    .bind(value.paymentArrangement === 'net_15' ? 'requested' : 'not_requested', id)
    .run();
  await audit(db, {
    actorUserId: actor.id,
    action: 'commercial.proposal_created',
    entityType: 'commercial_proposal',
    entityId: id,
    detail: proposalNumber,
  });
  return { id, proposalNumber };
}

export async function updateCommercialProposal(
  db: D1Database,
  actor: AdminActor,
  id: string,
  input: Record<string, unknown>,
): Promise<void> {
  const existing = await proposalRow(db, actor, id);
  if (!existing) throw new AdminAuthError(404, 'proposal_not_found');
  if (String(existing.status) === 'accepted' || String(existing.status) === 'archived') {
    throw new AdminAuthError(409, 'proposal_not_editable');
  }
  const { value, totals } = normalizeInput(input);
  if (value.customerId !== String(existing.customer_id)) {
    throw new AdminAuthError(400, 'proposal_customer_locked');
  }
  const snapshot = canonical({ ...value, totals });
  await db
    .prepare(
      `UPDATE commercial_proposals SET
         property_id = ?, title = ?, status = 'draft', service_type = ?, billing_frequency = ?,
         payment_terms = ?, payment_arrangement = ?, tax_rate_bps = ?, discount_cents = ?,
         recurring_total_cents = ?, one_time_total_cents = ?, first_invoice_total_cents = ?,
         expiration_date = ?, notes = ?, terms = ?, exclusions = ?, scope_json = ?,
         legal_business_name = ?, signer_title = ?, billing_contact_name = ?, billing_contact_email = ?,
         responsible_payer = ?, facility_contact_name = ?, facility_contact_email = ?,
         facility_contact_phone = ?, access_custody = ?, signer_name = ?, snapshot_json = ?, content_sha256 = ?,
         signing_request_id = NULL, updated_at = ?
       WHERE id = ?`,
    )
    .bind(
      value.propertyId || null,
      value.title,
      value.serviceType,
      value.billingFrequency,
      value.paymentTerms,
      value.paymentArrangement,
      value.taxRateBps,
      totals.discountCents,
      totals.recurringTotalCents,
      totals.oneTimeTotalCents,
      totals.firstInvoiceTotalCents,
      value.expirationDate || null,
      value.notes ?? '',
      value.terms ?? '',
      value.scope.exclusions,
      JSON.stringify(value.scope),
      value.legalBusinessName,
      value.signerTitle,
      value.billingContactName,
      value.billingContactEmail,
      value.responsiblePayer,
      value.facilityContactName,
      value.facilityContactEmail,
      value.facilityContactPhone,
      value.accessCustody ? 1 : 0,
      value.signerName,
      snapshot,
      await sha256(snapshot),
      new Date().toISOString(),
      id,
    )
    .run();
  await db
    .prepare("UPDATE commercial_proposals SET invoice_arrangement_status = ? WHERE id = ?")
    .bind(value.paymentArrangement === 'net_15' ? 'requested' : 'not_requested', id)
    .run();
  await audit(db, {
    actorUserId: actor.id,
    action: 'commercial.proposal_updated',
    entityType: 'commercial_proposal',
    entityId: id,
  });
}

export async function approveCommercialInvoiceArrangement(
  db: D1Database,
  actor: AdminActor,
  proposalId: string,
): Promise<void> {
  if (actor.role !== 'owner') throw new AdminAuthError(403, 'owner_required');
  const row = await proposalRow(db, actor, proposalId);
  if (!row) throw new AdminAuthError(404, 'proposal_not_found');
  if (String(row.payment_arrangement ?? '') !== 'net_15') {
    throw new AdminAuthError(409, 'invoice_arrangement_not_requested');
  }
  const timestamp = new Date().toISOString();
  await db
    .prepare(
      `UPDATE commercial_proposals SET invoice_arrangement_status = 'approved',
         invoice_arrangement_approved_at = ?, invoice_arrangement_approved_by_admin_user_id = ?, updated_at = ?
       WHERE id = ?`,
    )
    .bind(timestamp, actor.id, timestamp, proposalId)
    .run();
  if (row.contract_id) {
    await db
      .prepare(
        `UPDATE commercial_contracts SET invoice_arrangement_status = 'approved',
           invoice_arrangement_approved_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .bind(timestamp, timestamp, String(row.contract_id))
      .run();
  }
  await audit(db, {
    actorUserId: actor.id,
    action: 'commercial.invoice_arrangement_approved',
    entityType: 'commercial_proposal',
    entityId: proposalId,
  });
}

function customerName(row: Record<string, unknown>): string {
  return (
    String(row.company_name ?? '').trim() ||
    [row.first_name, row.last_name].filter(Boolean).join(' ').trim() ||
    'Customer'
  );
}

function propertyLine(row: Record<string, unknown>): string {
  return [row.property_label, row.line1, row.city, row.state, row.postal_code]
    .filter(Boolean)
    .join(', ');
}

export async function publishCommercialProposal(
  db: D1Database,
  actor: AdminActor,
  id: string,
): Promise<void> {
  const row = await proposalRow(db, actor, id);
  if (!row) throw new AdminAuthError(404, 'proposal_not_found');
  if (!['draft', 'published', 'sent'].includes(String(row.status))) {
    throw new AdminAuthError(409, 'proposal_not_publishable');
  }
  const scope = JSON.parse(String(row.scope_json ?? '{}')) as ProposalScope;
  const totals = calculateProposalTotals({
    scope,
    taxRateBps: Number(row.tax_rate_bps) || 0,
    discountCents: Number(row.discount_cents) || 0,
  });
  const snapshot = {
    proposalNumber: String(row.proposal_number),
    title: String(row.title),
    customerName: customerName(row),
    propertyLine: propertyLine(row),
    billingFrequency: String(row.billing_frequency),
    paymentTerms: String(row.payment_terms),
    expirationDate: String(row.expiration_date ?? ''),
    notes: String(row.notes ?? ''),
    terms: String(row.terms ?? ''),
    scope,
    totals,
    publishedAt: new Date().toISOString(),
  };
  const snapshotJson = canonical(snapshot);
  await db
    .prepare(
      `INSERT INTO commercial_proposal_revisions
       (id, proposal_id, version, snapshot_json, note, created_by_admin_user_id)
       VALUES (?, ?, ?, ?, 'Published', ?)
       ON CONFLICT(proposal_id, version) DO UPDATE SET
         snapshot_json = excluded.snapshot_json,
         created_at = CURRENT_TIMESTAMP`,
    )
    .bind(
      `cprev_${crypto.randomUUID()}`,
      id,
      Number(row.version) || 1,
      snapshotJson,
      actor.id,
    )
    .run();
  await db
    .prepare(
      `UPDATE commercial_proposals SET status = 'published', snapshot_json = ?, content_sha256 = ?,
         recurring_total_cents = ?, one_time_total_cents = ?, first_invoice_total_cents = ?,
         updated_at = ? WHERE id = ?`,
    )
    .bind(
      snapshotJson,
      await sha256(snapshotJson),
      totals.recurringTotalCents,
      totals.oneTimeTotalCents,
      totals.firstInvoiceTotalCents,
      new Date().toISOString(),
      id,
    )
    .run();
  await audit(db, {
    actorUserId: actor.id,
    action: 'commercial.proposal_published',
    entityType: 'commercial_proposal',
    entityId: id,
    detail: `v${row.version}`,
  });
}

export async function createProposalRevision(
  db: D1Database,
  actor: AdminActor,
  id: string,
): Promise<{ version: number }> {
  const row = await proposalRow(db, actor, id);
  if (!row) throw new AdminAuthError(404, 'proposal_not_found');
  if (String(row.status) === 'accepted') throw new AdminAuthError(409, 'proposal_already_accepted');
  const version = (Number(row.version) || 1) + 1;
  await db
    .prepare(
      `INSERT INTO commercial_proposal_revisions
       (id, proposal_id, version, snapshot_json, note, created_by_admin_user_id)
       VALUES (?, ?, ?, ?, 'Revision for changes', ?)`,
    )
    .bind(
      `cprev_${crypto.randomUUID()}`,
      id,
      version,
      String(row.snapshot_json || '{}'),
      actor.id,
    )
    .run();
  await db
    .prepare(
      `UPDATE commercial_proposals SET version = ?, status = 'draft', signing_request_id = NULL,
         updated_at = ? WHERE id = ?`,
    )
    .bind(version, new Date().toISOString(), id)
    .run();
  await audit(db, {
    actorUserId: actor.id,
    action: 'commercial.proposal_revision_created',
    entityType: 'commercial_proposal',
    entityId: id,
    detail: `v${version}`,
  });
  return { version };
}

async function customerEmail(db: D1Database, customerId: string): Promise<string> {
  const row = await db
    .prepare(
      "SELECT value FROM customer_contacts WHERE customer_id = ? AND kind = 'email' ORDER BY is_primary DESC, created_at LIMIT 1",
    )
    .bind(customerId)
    .first<{ value: string }>();
  return String(row?.value ?? '').trim().toLowerCase();
}

export async function createCommercialSigningBundle(
  db: D1Database,
  actorId: string,
  serviceType: CommercialServiceType,
  proposalNumber: string,
  version: number,
  html: string,
): Promise<{ bundleId: string; templateId: string }> {
  const code = bundleCodeFor(serviceType);
  const base = await db
    .prepare(
      "SELECT id FROM document_bundles WHERE code = ? AND subject_type = 'customer' AND status = 'active' LIMIT 1",
    )
    .bind(code)
    .first<{ id: string }>();
  if (!base?.id) throw new AdminAuthError(409, 'commercial_packet_not_active');
  const bundleCode = `commercial-proposal-${proposalNumber.toLowerCase()}`;
  const existingBundle = await db
    .prepare("SELECT id FROM document_bundles WHERE code = ? LIMIT 1")
    .bind(bundleCode)
    .first<{ id: string }>();
  let bundleId = existingBundle?.id ?? '';
  if (!bundleId) {
    const duplicated = await duplicateBundle(db, actorId, base.id, {
      name: `Commercial proposal ${proposalNumber}`,
      code: bundleCode,
    });
    bundleId = duplicated.id;
  }
  const familyKey = `commercial-proposal-${proposalNumber.toLowerCase()}`;
  const existingSchedules = await db
    .prepare(
      `SELECT i.template_id, t.content_text
       FROM document_bundle_items i
       JOIN document_templates t ON t.id = i.template_id
       WHERE i.bundle_id = ? AND t.category = 'commercial-facility-schedule'`,
    )
    .bind(bundleId)
    .all<{ template_id: string; content_text: string }>();
  const existing = (existingSchedules.results ?? [])[0];
  let templateId = '';
  if (existing && String(existing.content_text ?? '') === html) {
    templateId = String(existing.template_id);
  } else {
    const created = await createTemplate(db, actorId, {
      title: `Commercial Facility Schedule - ${proposalNumber}`,
      category: 'commercial-facility-schedule',
      version: `v${version}.${Date.now()}`,
      contentText: html,
      signerParty: 'customer',
      familyKey,
      legalReviewStatus: 'owner_approved',
      ...(existing ? { supersedesTemplateId: String(existing.template_id) } : {}),
    });
    templateId = created.id;
    await approveTemplate(db, actorId, templateId);
    if (existing) {
      await db
        .prepare('DELETE FROM document_bundle_items WHERE bundle_id = ? AND template_id = ?')
        .bind(bundleId, String(existing.template_id))
        .run();
    }
  }
  await addBundleItem(db, actorId, {
    bundleId,
    templateId,
    sortOrder: 100,
    required: true,
    enforcementStage: 'before_payment',
    perBooking: true,
  });
  return { bundleId, templateId };
}

export async function sendCommercialProposal(
  db: D1Database,
  actor: AdminActor,
  id: string,
  env: { RESEND_API_KEY?: string; RESEND_FROM_EMAIL?: string; PUBLIC_SITE_URL?: string },
): Promise<{ signingRequestId: string; emailStatus: string }> {
  const row = await proposalRow(db, actor, id);
  if (!row) throw new AdminAuthError(404, 'proposal_not_found');
  if (!['published', 'sent'].includes(String(row.status))) {
    throw new AdminAuthError(409, 'publish_proposal_first');
  }
  if (row.expiration_date && String(row.expiration_date) < new Date().toISOString().slice(0, 10)) {
    throw new AdminAuthError(409, 'proposal_expired');
  }
  const email = await customerEmail(db, String(row.customer_id));
  if (!email) throw new AdminAuthError(409, 'customer_email_required');
  const scope = JSON.parse(String(row.scope_json ?? '{}')) as ProposalScope;
  const totals = calculateProposalTotals({
    scope,
    taxRateBps: Number(row.tax_rate_bps) || 0,
    discountCents: Number(row.discount_cents) || 0,
  });
  const html = renderProposalHtml({
    proposalNumber: String(row.proposal_number),
    title: String(row.title),
    customerName: String(row.legal_business_name ?? '').trim() || customerName(row),
    propertyLine: propertyLine(row),
    serviceType: (String(row.service_type ?? 'commercial') as CommercialServiceType) || 'commercial',
    billingFrequency: String(row.billing_frequency) as BillingFrequency,
    paymentTerms: String(row.payment_terms),
    paymentArrangement: (String(row.payment_arrangement ?? 'pay_now') as PaymentArrangement) || 'pay_now',
    expirationDate: String(row.expiration_date ?? ''),
    notes: String(row.notes ?? ''),
    terms: String(row.terms ?? ''),
    legalBusinessName: String(row.legal_business_name ?? ''),
    signerName: String(row.signer_name ?? ''),
    signerTitle: String(row.signer_title ?? ''),
    billingContactName: String(row.billing_contact_name ?? ''),
    billingContactEmail: String(row.billing_contact_email ?? ''),
    responsiblePayer: String(row.responsible_payer ?? ''),
    facilityContactName: String(row.facility_contact_name ?? ''),
    facilityContactEmail: String(row.facility_contact_email ?? ''),
    facilityContactPhone: String(row.facility_contact_phone ?? ''),
    accessCustody: Number(row.access_custody ?? 0) === 1,
    scope,
    totals,
  });
  const serviceType = (String(row.service_type ?? 'commercial') as CommercialServiceType) || 'commercial';
  const { bundleId } = await createCommercialSigningBundle(
    db,
    actor.id,
    serviceType,
    String(row.proposal_number),
    Number(row.version) || 1,
    html,
  );
  const request = await createSigningRequest(
    db,
    {
      subjectType: 'customer',
      customerId: String(row.customer_id),
      ...(row.property_id ? { propertyId: String(row.property_id) } : {}),
      serviceCode: serviceCodeFor(serviceType),
      frequency: String(row.billing_frequency ?? ''),
      bookingReference: String(row.proposal_number),
      email,
      customerLegalName: String(row.legal_business_name ?? '').trim() || customerName(row),
      signerTitle: String(row.signer_title ?? ''),
      accessAuthorization: Number(row.access_custody ?? 0) === 1,
    },
    {
      createdByAdminUserId: actor.id,
      bundleId,
      variables: {
        'customer.legal_name': String(row.legal_business_name ?? '').trim() || customerName(row),
        'property.address': propertyLine(row),
      },
    },
  );
  if (!request.required || !request.requestId || !request.token) {
    throw new AdminAuthError(409, 'signing_request_unavailable');
  }
  const emailSent = request.token
    ? await sendSigningEmail(
        env,
        email,
        request.token,
        request.bundleName ?? 'Commercial service agreement',
        `commercial-proposal-${id}-v${row.version}`,
      ).catch(() => false)
    : false;
  await db
    .prepare(
      `UPDATE commercial_proposals SET status = 'sent', signing_request_id = ?, updated_at = ?
       WHERE id = ?`,
    )
    .bind(request.requestId, new Date().toISOString(), id)
    .run();
  await audit(db, {
    actorUserId: actor.id,
    action: 'commercial.proposal_sent',
    entityType: 'commercial_proposal',
    entityId: id,
    detail: request.requestId,
  });
  return {
    signingRequestId: request.requestId,
    emailStatus: emailSent ? 'sent' : 'not_sent',
  };
}

/** Brings the proposal status in line with the existing signing system. */
export async function syncProposalSigningStatus(
  db: D1Database,
  proposalId: string,
): Promise<'unchanged' | 'accepted'> {
  const row = await db
    .prepare(
      "SELECT id, status, signing_request_id FROM commercial_proposals WHERE id = ? LIMIT 1",
    )
    .bind(proposalId)
    .first<{ id: string; status: string; signing_request_id: string | null }>();
  if (!row?.signing_request_id || row.status === 'accepted') return 'unchanged';
  const request = await db
    .prepare('SELECT status FROM signing_requests WHERE id = ? LIMIT 1')
    .bind(row.signing_request_id)
    .first<{ status: string }>();
  if (request?.status !== 'signed') return 'unchanged';
  const signer = await db
    .prepare(
      `SELECT signer_name, signer_email, signed_at FROM document_signatures
       WHERE signing_request_id = ? ORDER BY signed_at DESC LIMIT 1`,
    )
    .bind(row.signing_request_id)
    .first<{ signer_name: string; signer_email: string; signed_at: string }>();
  await db
    .prepare(
      `UPDATE commercial_proposals SET status = 'accepted', accepted_at = ?,
         accepted_by_name = ?, accepted_by_email = ?, updated_at = ?
       WHERE id = ?`,
    )
    .bind(
      signer?.signed_at ?? new Date().toISOString(),
      String(signer?.signer_name ?? ''),
      String(signer?.signer_email ?? ''),
      new Date().toISOString(),
      proposalId,
    )
    .run();
  await audit(db, {
    actorUserId: null,
    action: 'commercial.proposal_accepted',
    entityType: 'commercial_proposal',
    entityId: proposalId,
  });
  return 'accepted';
}

function acceptedContractTerms(row: Record<string, unknown>): {
  scope: ProposalScope;
  totals: ProposalTotals;
  snapshotJson: string;
} {
  let snapshot: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(String(row.snapshot_json ?? '{}')) as unknown;
    if (parsed && typeof parsed === 'object') snapshot = parsed as Record<string, unknown>;
  } catch {
    snapshot = {};
  }
  let storedScope: unknown = {};
  try {
    storedScope = JSON.parse(String(row.scope_json ?? '{}'));
  } catch {
    storedScope = {};
  }
  const scope = normalizeScope(snapshot.scope ?? storedScope);
  const totals = calculateProposalTotals({
    scope,
    taxRateBps: Number(row.tax_rate_bps) || 0,
    discountCents: Number(row.discount_cents) || 0,
  });
  return {
    scope,
    totals,
    snapshotJson:
      Object.keys(snapshot).length > 0 ? canonical(snapshot) : canonical({ scope, totals }),
  };
}

export async function createCommercialContract(
  db: D1Database,
  actor: AdminActor,
  proposalId: string,
  input: { startDate?: string; notes?: string } = {},
): Promise<{ id: string }> {
  const row = await proposalRow(db, actor, proposalId);
  if (!row) throw new AdminAuthError(404, 'proposal_not_found');
  await syncProposalSigningStatus(db, proposalId);
  const fresh = await db
    .prepare('SELECT status, version FROM commercial_proposals WHERE id = ? LIMIT 1')
    .bind(proposalId)
    .first<{ status: string; version: number }>();
  if (fresh?.status !== 'accepted') throw new AdminAuthError(409, 'proposal_not_accepted');
  if (row.contract_id) return { id: String(row.contract_id) };
  const startDate = text(input.startDate, 10) || today();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate)) throw new AdminAuthError(400, 'contract_start_invalid');
  const id = `contract_${crypto.randomUUID()}`;
  const frequency = String(row.billing_frequency) as BillingFrequency;
  const accepted = acceptedContractTerms(row);
  await db
    .prepare(
      `INSERT INTO commercial_contracts
       (id, proposal_id, branch_id, customer_id, property_id, status, start_date,
        billing_frequency, payment_terms, recurring_total_cents, one_time_total_cents,
        discount_cents, first_invoice_total_cents, tax_rate_bps,
        next_invoice_date, scope_json, snapshot_json, notes, invoice_arrangement_status,
        invoice_arrangement_approved_at, created_by_admin_user_id)
       VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      proposalId,
      row.branch_id,
      row.customer_id,
      row.property_id,
      startDate,
      frequency,
      String(row.payment_terms),
      accepted.totals.recurringTotalCents,
      accepted.totals.oneTimeTotalCents,
      accepted.totals.discountCents,
      accepted.totals.firstInvoiceTotalCents,
      Number(row.tax_rate_bps) || 0,
      startDate,
      JSON.stringify(accepted.scope),
      accepted.snapshotJson,
      text(input.notes, 1000),
      String(row.invoice_arrangement_status ?? 'not_requested'),
      row.invoice_arrangement_approved_at ?? null,
      actor.id,
    )
    .run();
  await db
    .prepare('UPDATE commercial_proposals SET contract_id = ?, updated_at = ? WHERE id = ?')
    .bind(id, new Date().toISOString(), proposalId)
    .run();
  await audit(db, {
    actorUserId: actor.id,
    action: 'commercial.contract_created',
    entityType: 'commercial_contract',
    entityId: id,
    detail: proposalId,
  });
  return { id };
}

export async function listCommercialContracts(
  db: D1Database,
  actor: AdminActor,
): Promise<Array<Record<string, unknown>>> {
  const scopeSql = actor.role === 'owner' || !actor.branchId ? '' : ' WHERE k.branch_id = ?';
  const result = await db
    .prepare(
      `SELECT k.*, c.first_name, c.last_name, c.company_name,
              pr.label AS property_label, pr.line1, pr.city,
              (SELECT COUNT(*) FROM commercial_contract_invoices ci WHERE ci.contract_id = k.id) AS invoice_count
       FROM commercial_contracts k
       JOIN customers c ON c.id = k.customer_id
       LEFT JOIN properties pr ON pr.id = k.property_id
       ${scopeSql}
       ORDER BY k.created_at DESC LIMIT 200`,
    )
    .bind(...(scopeSql ? [actor.branchId] : []))
    .all<Record<string, unknown>>();
  return result.results ?? [];
}

export async function generateContractInvoice(
  db: D1Database,
  actor: AdminActor,
  contractId: string,
): Promise<{ invoiceId: string; number: string; totalCents: number }> {
  const contract = await db
    .prepare('SELECT * FROM commercial_contracts WHERE id = ? LIMIT 1')
    .bind(contractId)
    .first<Record<string, unknown>>();
  if (!contract) throw new AdminAuthError(404, 'contract_not_found');
  if (String(contract.status) !== 'active') throw new AdminAuthError(409, 'contract_not_active');
  const arrangementStatus = String(contract.invoice_arrangement_status ?? 'not_requested');
  if (arrangementStatus === 'requested') {
    throw new AdminAuthError(409, 'invoice_arrangement_not_approved');
  }
  if (arrangementStatus === 'declined') {
    throw new AdminAuthError(409, 'invoice_arrangement_declined');
  }
  if (actor.role !== 'owner' && actor.branchId && String(contract.branch_id) !== actor.branchId) {
    throw new AdminAuthError(403, 'branch_scope_denied');
  }
  if (contract.property_id) {
    const property = await db
      .prepare('SELECT branch_id FROM properties WHERE id = ? AND customer_id = ? LIMIT 1')
      .bind(contract.property_id, contract.customer_id)
      .first<{ branch_id: string | null }>();
    if (!property) throw new AdminAuthError(409, 'contract_property_invalid');
    if (contract.branch_id && property.branch_id && property.branch_id !== contract.branch_id) {
      throw new AdminAuthError(409, 'contract_property_branch_mismatch');
    }
  }
  const frequency = String(contract.billing_frequency) as BillingFrequency;
  const invoiceCount = await db
    .prepare('SELECT COUNT(*) AS count FROM commercial_contract_invoices WHERE contract_id = ?')
    .bind(contractId)
    .first<{ count: number }>();
  const firstInvoice = Number(invoiceCount?.count ?? 0) === 0;
  const startDate = String(contract.start_date ?? '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate)) {
    throw new AdminAuthError(409, 'contract_billing_date_invalid');
  }
  const periodStart = firstInvoice
    ? startDate
    : String(contract.next_invoice_date ?? '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(periodStart) || periodStart < startDate) {
    throw new AdminAuthError(409, 'contract_billing_date_invalid');
  }
  const anchorDay = Number(startDate.slice(8, 10)) || 1;
  const periodEnd = addMonthsAnchored(
    periodStart,
    billingIntervalMonths(frequency),
    anchorDay,
  );
  if (periodEnd <= periodStart) throw new AdminAuthError(409, 'contract_billing_period_invalid');
  const overlap = await db
    .prepare(
      `SELECT invoice_id FROM commercial_contract_invoices
       WHERE contract_id = ? AND period_start < ? AND period_end > ? LIMIT 1`,
    )
    .bind(contractId, periodEnd, periodStart)
    .first<{ invoice_id: string }>();
  if (overlap) throw new AdminAuthError(409, 'contract_period_already_invoiced');

  let snapshot: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(String(contract.snapshot_json ?? '{}')) as unknown;
    if (parsed && typeof parsed === 'object') snapshot = parsed as Record<string, unknown>;
  } catch {
    snapshot = {};
  }
  let storedScope: unknown = {};
  try {
    storedScope = JSON.parse(String(contract.scope_json ?? '{}'));
  } catch {
    storedScope = {};
  }
  const scope = normalizeScope(snapshot.scope ?? storedScope);
  const lines: Array<Record<string, unknown>> = [];
  let recurringSubtotal = 0;
  for (const location of scope.locations) {
    for (const area of location.areas) {
      for (const task of area.tasks) {
        if (task.monthlyCents <= 0) continue;
        recurringSubtotal += task.monthlyCents;
        lines.push({
          description: `${location.name || location.address || 'Facility'} - ${area.name} - ${task.name} (${task.frequency})`,
          quantity: 1,
          unitAmountCents: task.monthlyCents,
          kind: 'service',
        });
      }
    }
  }
  for (const addOn of scope.addOns) {
    if (!addOn.recurring || addOn.amountCents <= 0) continue;
    recurringSubtotal += addOn.amountCents;
    lines.push({
      description: addOn.label,
      quantity: 1,
      unitAmountCents: addOn.amountCents,
      kind: 'service',
    });
  }
  let oneTimeSubtotal = 0;
  if (firstInvoice) {
    for (const charge of scope.oneTimeCharges) {
      if (charge.amountCents <= 0) continue;
      oneTimeSubtotal += charge.amountCents;
      lines.push({
        description: charge.label,
        quantity: 1,
        unitAmountCents: charge.amountCents,
        kind: 'extra',
      });
    }
    for (const addOn of scope.addOns) {
      if (addOn.recurring || addOn.amountCents <= 0) continue;
      oneTimeSubtotal += addOn.amountCents;
      lines.push({
        description: addOn.label,
        quantity: 1,
        unitAmountCents: addOn.amountCents,
        kind: 'extra',
      });
    }
  }
  if (!firstInvoice && recurringSubtotal === 0) {
    throw new AdminAuthError(409, 'contract_has_no_recurring_lines');
  }
  if (lines.length === 0) throw new AdminAuthError(409, 'contract_has_no_invoice_lines');
  const subtotal = recurringSubtotal + oneTimeSubtotal;
  const discount = firstInvoice
    ? Math.min(subtotal, Math.max(0, Math.round(Number(contract.discount_cents) || 0)))
    : 0;
  if (discount > 0) {
    lines.push({
      description: 'Approved proposal discount',
      quantity: 1,
      unitAmountCents: discount,
      kind: 'discount',
    });
  }
  const taxRateBps = Math.min(10000, Math.max(0, Math.round(Number(contract.tax_rate_bps) || 0)));
  const taxable = Math.max(0, subtotal - discount);
  const tax = Math.round((taxable * taxRateBps) / 10000);
  if (tax > 0) {
    lines.push({
      description: `Sales tax (${(taxRateBps / 100).toFixed(2)}%)`,
      quantity: 1,
      unitAmountCents: tax,
      kind: 'tax',
    });
  }
  const expectedTotalCents = taxable + tax;
  if (
    firstInvoice &&
    Number(contract.first_invoice_total_cents) > 0 &&
    expectedTotalCents !== Number(contract.first_invoice_total_cents)
  ) {
    throw new AdminAuthError(409, 'contract_snapshot_mismatch');
  }
  const issueDate = branchToday(contract.branch_id ? String(contract.branch_id) : null);
  const dueDate = paymentTermsDueDate(issueDate, String(contract.payment_terms ?? 'Net 15'));
  const timestamp = new Date().toISOString();
  let invoice: { id: string; number: string; totalCents: number };
  try {
    invoice = await createInvoice(db, actor, {
      customerId: contract.customer_id,
      ...(contract.property_id ? { propertyId: contract.property_id } : {}),
      serviceCode: 'commercial-cleaning',
      serviceLabel: 'Commercial cleaning - contract billing',
      issueDate,
      dueDate,
      lines,
      bookingRequestId: null,
      additionalStatements: (created: { id: string; number: string; totalCents: number }) => [
        db
          .prepare('UPDATE invoices SET commercial_contract_id = ?, updated_at = ? WHERE id = ?')
          .bind(contractId, timestamp, created.id),
        db
          .prepare(
            `INSERT INTO commercial_contract_invoices (id, contract_id, invoice_id, period_start, period_end)
             VALUES (?, ?, ?, ?, ?)`,
          )
          .bind(`ci_${crypto.randomUUID()}`, contractId, created.id, periodStart, periodEnd),
        db
          .prepare(
            `UPDATE commercial_contracts SET last_invoice_at = ?, next_invoice_date = ?, updated_at = ?
             WHERE id = ?`,
          )
          .bind(timestamp, periodEnd, timestamp, contractId),
      ],
    });
  } catch (error) {
    if (/unique|constraint/i.test((error as Error).message ?? '')) {
      throw new AdminAuthError(409, 'contract_period_already_invoiced');
    }
    throw error;
  }
  await audit(db, {
    actorUserId: actor.id,
    action: 'commercial.contract_invoice_created',
    entityType: 'commercial_contract',
    entityId: contractId,
    detail: `${invoice.id}:${periodStart}..${periodEnd}`,
  });
  return { invoiceId: invoice.id, number: invoice.number, totalCents: invoice.totalCents };
}

export async function listPropertyContacts(
  db: D1Database,
  propertyId: string,
): Promise<Array<Record<string, unknown>>> {
  const result = await db
    .prepare(
      'SELECT * FROM property_contacts WHERE property_id = ? ORDER BY is_primary DESC, name LIMIT 100',
    )
    .bind(propertyId)
    .all<Record<string, unknown>>();
  return result.results ?? [];
}

export async function addPropertyContact(
  db: D1Database,
  actor: AdminActor,
  input: Record<string, unknown>,
): Promise<{ id: string }> {
  const propertyId = text(input.propertyId, 100);
  const name = text(input.name, 160);
  if (!propertyId || !name) throw new AdminAuthError(400, 'contact_fields_required');
  const property = await db
    .prepare('SELECT customer_id FROM properties WHERE id = ? LIMIT 1')
    .bind(propertyId)
    .first<{ customer_id: string }>();
  if (!property) throw new AdminAuthError(404, 'property_not_found');
  const role = ['billing', 'facility', 'manager', 'authorized', 'other'].includes(String(input.role))
    ? String(input.role)
    : 'facility';
  const email = text(input.email, 200).toLowerCase();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    throw new AdminAuthError(400, 'contact_email_invalid');
  }
  const id = `pc_${crypto.randomUUID()}`;
  await db
    .prepare(
      `INSERT INTO property_contacts
       (id, customer_id, property_id, name, title, role, email, phone, is_primary, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      property.customer_id,
      propertyId,
      name,
      text(input.title, 120),
      role,
      email,
      text(input.phone, 40),
      input.isPrimary === true ? 1 : 0,
      text(input.notes, 500),
    )
    .run();
  await audit(db, {
    actorUserId: actor.id,
    action: 'commercial.property_contact_added',
    entityType: 'property',
    entityId: propertyId,
    detail: role,
  });
  return { id };
}

export async function listWalkthroughs(
  db: D1Database,
  propertyId: string,
): Promise<Array<Record<string, unknown>>> {
  const result = await db
    .prepare(
      'SELECT * FROM commercial_walkthroughs WHERE property_id = ? ORDER BY walked_at DESC LIMIT 100',
    )
    .bind(propertyId)
    .all<Record<string, unknown>>();
  return result.results ?? [];
}

export async function addWalkthrough(
  db: D1Database,
  actor: AdminActor,
  input: Record<string, unknown>,
): Promise<{ id: string }> {
  const propertyId = text(input.propertyId, 100);
  const walkedAt = text(input.walkedAt, 10) || today();
  if (!propertyId || !/^\d{4}-\d{2}-\d{2}$/.test(walkedAt)) {
    throw new AdminAuthError(400, 'walkthrough_fields_required');
  }
  const property = await db
    .prepare('SELECT customer_id, branch_id FROM properties WHERE id = ? LIMIT 1')
    .bind(propertyId)
    .first<{ customer_id: string; branch_id: string | null }>();
  if (!property) throw new AdminAuthError(404, 'property_not_found');
  const id = `walk_${crypto.randomUUID()}`;
  await db
    .prepare(
      `INSERT INTO commercial_walkthroughs
       (id, branch_id, customer_id, property_id, walked_at, attendees, findings, scope_notes, follow_up, created_by_admin_user_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      property.branch_id,
      property.customer_id,
      propertyId,
      walkedAt,
      text(input.attendees, 500),
      text(input.findings, 4000),
      text(input.scopeNotes, 4000),
      text(input.followUp, 2000),
      actor.id,
    )
    .run();
  await audit(db, {
    actorUserId: actor.id,
    action: 'commercial.walkthrough_recorded',
    entityType: 'property',
    entityId: propertyId,
    detail: walkedAt,
  });
  return { id };
}
