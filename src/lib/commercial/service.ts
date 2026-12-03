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
import {
  COMMERCIAL_RULE_VERSION,
  AGREEMENT_TERM_LABELS,
  agreementEndDate as resolveAgreementEndDate,
  calculateCommercialMargin,
  calculateCommercialPricing,
  normalizeCommercialDiscountRules,
  normalizeInternalCost,
  normalizePriceMatch,
  normalizedAgreementTerm,
  type AgreementTerm,
  type CommercialDiscountApplication,
  type CommercialDiscountRule,
  type CommercialInternalCost,
  type CommercialMarginResult,
  type CommercialPriceMatchRecord,
  type CommercialPricingResult,
} from './pricing.ts';
import {
  normalizedCommercialTaxClass,
  resolveCommercialTaxDecision,
  type CommercialTaxDecision,
  type CommercialTaxExemptionRecord,
  type CommercialZeroTaxOverride,
} from './tax.ts';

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
  visitsPerMonth?: number;
  taxClass?: string;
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
  oneTimeCharges: Array<{ label: string; amountCents: number; category?: string; taxClass?: string }>;
  addOns: Array<{ label: string; amountCents: number; recurring: boolean; taxClass?: string }>;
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
  agreementTerm: AgreementTerm;
  agreementStartDate: string;
  agreementEndDate: string;
  discountRules: CommercialDiscountRule[];
  priceMatch: CommercialPriceMatchRecord | null;
  internalCost: CommercialInternalCost;
  scope: ProposalScope;
  taxTreatment: string;
  taxJurisdictionKey: string;
  taxJurisdictionLabel: string;
  taxState: string;
  taxCounty: string;
  taxBaseCents: number;
  taxNontaxableBaseCents: number;
  taxExemptionId: string | null;
  taxExemptionBasis: string;
  taxOverride: CommercialZeroTaxOverride | null;
  taxSnapshot: Record<string, unknown>;
}

export interface ProposalTotals {
  recurringTotalCents: number;
  oneTimeTotalCents: number;
  taxCents: number;
  discountCents: number;
  firstInvoiceTotalCents: number;
  firstCleaningBaseCents: number;
  firstInvoiceDiscountCents: number;
  recurringDiscountCents: number;
  ongoingInvoiceTotalCents: number;
  taxableBaseCents?: number;
  nontaxableBaseCents?: number;
  ongoingTaxableBaseCents?: number;
  taxRateBps?: number;
  taxTreatment?: string;
  taxJurisdictionLabel?: string;
  taxExemptionBasis?: string;
  taxNote?: string;
  appliedDiscounts: CommercialDiscountApplication[];
  appliedOfferLabels: string[];
  ruleVersion: string;
  agreementTerm: AgreementTerm;
  agreementStartDate: string;
  agreementEndDate: string;
  legacyManualDiscount: boolean;
  margin: CommercialMarginResult | null;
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
                      visitsPerMonth: Number.isFinite(Number(task.visitsPerMonth))
                        ? Math.min(31, Math.max(1, Math.round(Number(task.visitsPerMonth))))
                        : 1,
                      taxClass: normalizedCommercialTaxClass(task.taxClass),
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
        const category = text(charge.category, 20).toLowerCase();
        return {
          label: text(charge.label, 200),
          amountCents: cents(charge.amountCents),
          category: ['cleaning', 'addon', 'fee', 'travel', 'other'].includes(category)
            ? category
            : 'other',
          taxClass: normalizedCommercialTaxClass(charge.taxClass),
        };
      }).filter((charge) => charge.label && charge.amountCents > 0)
    : [];
  const addOns = Array.isArray(input.addOns)
    ? input.addOns.slice(0, 40).map((entry) => {
        const addOn = entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : {};
        return {
          label: text(addOn.label, 200),
          amountCents: cents(addOn.amountCents),
          recurring: addOn.recurring === true,
          taxClass: normalizedCommercialTaxClass(addOn.taxClass),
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

function pricingToTotals(
  pricing: CommercialPricingResult,
  margin: CommercialMarginResult | null = null,
  tax: Partial<ProposalTotals> = {},
): ProposalTotals {
  return {
    recurringTotalCents: pricing.recurringTotalCents,
    oneTimeTotalCents: pricing.oneTimeTotalCents,
    taxCents: pricing.taxCents,
    discountCents: pricing.discountCents,
    firstInvoiceTotalCents: pricing.firstInvoiceTotalCents,
    firstCleaningBaseCents: pricing.firstCleaningBaseCents,
    firstInvoiceDiscountCents: pricing.firstInvoiceDiscountCents,
    recurringDiscountCents: pricing.recurringDiscountCents,
    ongoingInvoiceTotalCents: pricing.ongoingInvoiceTotalCents,
    taxableBaseCents: pricing.firstInvoiceTaxableBaseCents,
    nontaxableBaseCents: pricing.nontaxableSubtotalCents,
    ongoingTaxableBaseCents: pricing.ongoingTaxableBaseCents,
    ...tax,
    appliedDiscounts: pricing.appliedDiscounts,
    appliedOfferLabels: pricing.appliedOfferLabels,
    ruleVersion: pricing.ruleVersion,
    agreementTerm: pricing.agreementTerm,
    agreementStartDate: pricing.agreementStartDate,
    agreementEndDate: pricing.agreementEndDate,
    legacyManualDiscount: pricing.legacyManualDiscount,
    margin,
  };
}

/**
 * Compatibility surface for historical callers. When structured discount
 * rules are supplied, they replace the legacy manual discount. Otherwise the
 * original whole-proposal manual discount behavior is preserved.
 */
export function calculateProposalTotals(input: {
  scope: ProposalScope;
  taxRateBps: number;
  discountCents: number;
  serviceType?: string;
  agreementTerm?: AgreementTerm;
  agreementStartDate?: string;
  agreementEndDate?: string;
  discountRules?: CommercialDiscountRule[];
  firstInvoice?: boolean;
  periodStart?: string;
  internalCost?: CommercialInternalCost;
  tax?: Partial<ProposalTotals>;
}): ProposalTotals {
  const result = calculateCommercialPricing({
    scope: input.scope,
    serviceType: input.serviceType ?? 'commercial',
    taxRateBps: input.taxRateBps,
    agreementTerm: input.agreementTerm ?? 'month_to_month',
    agreementStartDate: input.agreementStartDate ?? '',
    agreementEndDate: input.agreementEndDate ?? '',
    discountRules: input.discountRules ?? [],
    legacyDiscountCents: input.discountCents,
    ...(input.firstInvoice !== undefined ? { firstInvoice: input.firstInvoice } : {}),
    ...(input.periodStart ? { periodStart: input.periodStart } : {}),
  });
  const margin = input.internalCost
    ? calculateCommercialMargin({ pricing: result, internalCost: input.internalCost })
    : null;
  return pricingToTotals(result, margin, input.tax);
}

interface ProposalTaxContext {
  address: {
    state: string;
    county: string;
    zip: string;
    city: string;
    countyVerified: boolean;
    facilityUse: string;
  };
  exemption: CommercialTaxExemptionRecord | null;
}

const EMPTY_TAX_CONTEXT: ProposalTaxContext = {
  address: {
    state: '',
    county: '',
    zip: '',
    city: '',
    countyVerified: false,
    facilityUse: '',
  },
  exemption: null,
};

function exemptionRecord(row: Record<string, unknown> | null): CommercialTaxExemptionRecord | null {
  if (!row) return null;
  const expirationDate = String(row.expiration_date ?? '');
  const today = new Date().toISOString().slice(0, 10);
  const storedStatus = String(row.status ?? 'missing');
  const status =
    storedStatus === 'verified' && expirationDate && expirationDate < today
      ? 'expired'
      : (storedStatus as CommercialTaxExemptionRecord['status']);
  return {
    id: String(row.id),
    certificateNumber: String(row.certificate_number ?? ''),
    status,
    effectiveDate: String(row.effective_date ?? ''),
    expirationDate,
    documentReference: String(row.document_reference ?? ''),
    verifiedAt: String(row.verified_at ?? ''),
  };
}

async function proposalTaxContext(
  db: D1Database,
  input: Record<string, unknown>,
  customerId: string,
): Promise<ProposalTaxContext> {
  const rawScope = input.scope && typeof input.scope === 'object'
    ? (input.scope as Record<string, unknown>)
    : {};
  const rawLocations = Array.isArray(rawScope.locations) ? rawScope.locations : [];
  const firstLocation =
    rawLocations[0] && typeof rawLocations[0] === 'object'
      ? (rawLocations[0] as Record<string, unknown>)
      : {};
  const propertyId = text(input.propertyId, 100) || text(firstLocation.propertyId, 100);
  let address: ProposalTaxContext['address'] = {
    state: '',
    county: '',
    zip: '',
    city: '',
    countyVerified: false,
    facilityUse: '',
  };
  if (propertyId) {
    const property = await db
      .prepare(
        `SELECT state, city, postal_code, county, county_source, usage_type
         FROM properties WHERE id = ? AND customer_id = ? LIMIT 1`,
      )
      .bind(propertyId, customerId)
      .first<Record<string, unknown>>();
    if (property) {
      address = {
        state: String(property.state ?? ''),
        county: String(property.county ?? ''),
        zip: String(property.postal_code ?? ''),
        city: String(property.city ?? ''),
        countyVerified: String(property.county_source ?? '').trim().length > 0,
        facilityUse: String(property.usage_type ?? ''),
      };
    }
  }
  let exemption: CommercialTaxExemptionRecord | null = null;
  try {
    const row = await db
      .prepare(
        `SELECT * FROM commercial_tax_exemptions
         WHERE customer_id = ? ORDER BY created_at DESC LIMIT 1`,
      )
      .bind(customerId)
      .first<Record<string, unknown>>();
    exemption = exemptionRecord(row);
  } catch {
    exemption = null;
  }
  return { address, exemption };
}

function normalizeCommercialZeroTaxOverride(
  raw: unknown,
  actor: AdminActor,
): CommercialZeroTaxOverride | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  if (record.zeroTax !== true) return null;
  if (actor.role !== 'owner') throw new AdminAuthError(403, 'tax_override_owner_required');
  const reason = text(record.reason, 2000);
  const evidence = text(record.evidence, 2000);
  if (reason.length < 10) throw new AdminAuthError(400, 'tax_override_reason_required');
  if (evidence.length < 3) throw new AdminAuthError(400, 'tax_override_evidence_required');
  return {
    zeroTax: true,
    reason,
    evidence,
    approvedByAdminUserId: actor.id,
    approvedAt: new Date().toISOString(),
  };
}

function normalizeInput(
  input: Record<string, unknown>,
  actor: AdminActor,
  taxContext: ProposalTaxContext = EMPTY_TAX_CONTEXT,
): {
  value: ProposalInput;
  totals: ProposalTotals;
  pricing: CommercialPricingResult;
  tax: CommercialTaxDecision;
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
  const discountCents = Math.min(1_000_000_00, Math.max(0, Math.round(Number(input.discountCents) || 0)));
  const expirationDate = text(input.expirationDate, 10);
  if (expirationDate && !/^\d{4}-\d{2}-\d{2}$/.test(expirationDate)) {
    throw new AdminAuthError(400, 'proposal_expiration_invalid');
  }
  const agreementTerm = normalizedAgreementTerm(input.agreementTerm);
  const agreementStartDate = text(input.agreementStartDate, 10) || today();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(agreementStartDate)) {
    throw new AdminAuthError(400, 'agreement_start_invalid');
  }
  const explicitEnd = text(input.agreementEndDate, 10);
  if (explicitEnd && !/^\d{4}-\d{2}-\d{2}$/.test(explicitEnd)) {
    throw new AdminAuthError(400, 'agreement_end_invalid');
  }
  const agreementEnd = resolveAgreementEndDate(agreementStartDate, agreementTerm, explicitEnd);
  const discountRules = normalizeCommercialDiscountRules(input.discountRules, {
    serviceType,
    agreementTerm,
  });
  const priceMatch = normalizePriceMatch(input.priceMatch);
  const internalCost = normalizeInternalCost(input.internalCost);
  const scope = normalizeScope(input.scope);
  if (scope.locations.length === 0) throw new AdminAuthError(400, 'proposal_scope_required');
  const taxOverride = normalizeCommercialZeroTaxOverride(input.taxOverride, actor);
  const taxDecision = resolveCommercialTaxDecision({
    serviceType,
    scope,
    address: {
      state: taxContext.address.state,
      county: taxContext.address.county,
      zip: taxContext.address.zip,
      city: taxContext.address.city,
      countyVerified: taxContext.address.countyVerified,
    },
    exemption: taxContext.exemption,
    override: taxOverride,
    facilityUse: taxContext.address.facilityUse,
  });
  const taxRateBps = taxDecision.treatment === 'taxable' ? taxDecision.rateBps : 0;
  const pricing = calculateCommercialPricing({
    scope,
    serviceType,
    taxRateBps,
    agreementTerm,
    agreementStartDate,
    agreementEndDate: agreementEnd,
    discountRules,
    legacyDiscountCents: discountCents,
  });
  const margin = calculateCommercialMargin({ pricing, internalCost });
  const taxSnapshot: Record<string, unknown> = {
    ...taxDecision.snapshot,
    firstInvoice: {
      taxableBaseCents: pricing.firstInvoiceTaxableBaseCents,
      nontaxableBaseCents: pricing.nontaxableSubtotalCents,
      taxCents: pricing.taxCents,
      totalCents: pricing.firstInvoiceTotalCents,
    },
    ongoing: {
      taxableBaseCents: pricing.ongoingTaxableBaseCents,
      taxCents: pricing.ongoingTaxCents,
      totalCents: pricing.ongoingInvoiceTotalCents,
    },
  };
  const totals = pricingToTotals(pricing, margin, {
    taxRateBps,
    taxTreatment: taxDecision.treatment,
    taxJurisdictionLabel: taxDecision.jurisdiction.label ?? '',
    taxExemptionBasis: taxDecision.exemptionBasis,
    taxNote: taxDecision.note,
    taxableBaseCents: pricing.firstInvoiceTaxableBaseCents,
    nontaxableBaseCents: pricing.nontaxableSubtotalCents,
    ongoingTaxableBaseCents: pricing.ongoingTaxableBaseCents,
  });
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
      paymentTerms:
        text(input.paymentTerms, 120) ||
        (paymentArrangement === 'net_15' ? 'Net 15' : 'Due on receipt'),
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
      agreementTerm,
      agreementStartDate,
      agreementEndDate: agreementEnd,
      discountRules,
      priceMatch,
      internalCost,
      scope,
      taxTreatment: taxDecision.treatment,
      taxJurisdictionKey: taxDecision.jurisdiction.key ?? '',
      taxJurisdictionLabel: taxDecision.jurisdiction.label ?? '',
      taxState: taxDecision.jurisdiction.state ?? '',
      taxCounty: taxDecision.jurisdiction.county ?? '',
      taxBaseCents: pricing.firstInvoiceTaxableBaseCents,
      taxNontaxableBaseCents: pricing.nontaxableSubtotalCents,
      taxExemptionId: taxDecision.exemptionId,
      taxExemptionBasis: taxDecision.exemptionBasis,
      taxOverride: taxDecision.override,
      taxSnapshot,
    },
    totals,
    pricing,
    tax: taxDecision,
  };
}

function money(value: number): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(value / 100);
}

async function persistPriceMatch(
  db: D1Database,
  actor: AdminActor,
  proposalId: string,
  customerId: string,
  priceMatch: CommercialPriceMatchRecord,
): Promise<string> {
  if (actor.role !== 'owner') throw new AdminAuthError(403, 'owner_required');
  if (priceMatch.status !== 'approved') {
    throw new AdminAuthError(400, 'price_match_approval_required');
  }
  const timestamp = new Date().toISOString();
  if (priceMatch.id) {
    const existing = await db
      .prepare(
        'SELECT id, status FROM commercial_price_matches WHERE id = ? AND proposal_id = ? AND customer_id = ? LIMIT 1',
      )
      .bind(priceMatch.id, proposalId, customerId)
      .first<{ id: string; status: string }>();
    if (!existing) throw new AdminAuthError(404, 'price_match_not_found');
    if (existing.status !== 'approved') throw new AdminAuthError(409, 'price_match_not_approved');
    await db
      .prepare(
        `UPDATE commercial_price_matches SET competitor_name = ?, competitor_proposal_date = ?,
           scope_summary = ?, frequency = ?, quoted_amount_cents = ?, comparable_amount_cents = ?,
           approved_rate_bps = ?, approved_amount_cents = ?, supporting_notes = ?,
           status = 'approved', approved_by_admin_user_id = ?, approved_at = COALESCE(approved_at, ?),
           updated_at = ? WHERE id = ?`,
      )
      .bind(
        priceMatch.competitorName,
        priceMatch.proposalDate || null,
        priceMatch.scopeSummary,
        priceMatch.frequency,
        priceMatch.quotedAmountCents,
        priceMatch.comparableAmountCents,
        priceMatch.approvedRateBps,
        priceMatch.approvedAmountCents,
        priceMatch.notes,
        actor.id,
        timestamp,
        timestamp,
        priceMatch.id,
      )
      .run();
    return priceMatch.id;
  }
  const id = `pm_${crypto.randomUUID()}`;
  await db
    .prepare(
      `INSERT INTO commercial_price_matches
       (id, proposal_id, customer_id, competitor_name, competitor_proposal_date, scope_summary,
        frequency, quoted_amount_cents, comparable_amount_cents, approved_rate_bps,
        approved_amount_cents, supporting_notes, status, approved_by_admin_user_id, approved_at,
        created_by_admin_user_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'approved', ?, ?, ?)`,
    )
    .bind(
      id,
      proposalId,
      customerId,
      priceMatch.competitorName,
      priceMatch.proposalDate || null,
      priceMatch.scopeSummary,
      priceMatch.frequency,
      priceMatch.quotedAmountCents,
      priceMatch.comparableAmountCents,
      priceMatch.approvedRateBps,
      priceMatch.approvedAmountCents,
      priceMatch.notes,
      actor.id,
      timestamp,
      actor.id,
    )
    .run();
  return id;
}

function marginJson(totals: ProposalTotals): string {
  return JSON.stringify(totals.margin ?? {});
}

async function verifiedDiscountRules(
  db: D1Database,
  proposalId: string,
  customerId: string,
  rules: CommercialDiscountRule[],
): Promise<CommercialDiscountRule[]> {
  const output: CommercialDiscountRule[] = [];
  for (const rule of rules) {
    if (rule.offer !== 'price_match') {
      output.push(rule);
      continue;
    }
    if (!rule.priceMatchId) throw new AdminAuthError(400, 'price_match_record_required');
    const record = await db
      .prepare(
        `SELECT id, status, approved_rate_bps FROM commercial_price_matches
         WHERE id = ? AND proposal_id = ? AND customer_id = ? LIMIT 1`,
      )
      .bind(rule.priceMatchId, proposalId, customerId)
      .first<{ id: string; status: string; approved_rate_bps: number }>();
    if (!record) throw new AdminAuthError(404, 'price_match_not_found');
    if (record.status !== 'approved') throw new AdminAuthError(409, 'price_match_not_approved');
    const rate = Math.min(10000, Math.max(0, Number(record.approved_rate_bps) || 0));
    output.push({ ...rule, rateBps: rate });
  }
  return output;
}

function pricingSummary(totals: ProposalTotals): Record<string, unknown> {
  return {
    firstCleaningBaseCents: totals.firstCleaningBaseCents,
    firstInvoiceDiscountCents: totals.firstInvoiceDiscountCents,
    recurringDiscountCents: totals.recurringDiscountCents,
    ongoingInvoiceTotalCents: totals.ongoingInvoiceTotalCents,
    appliedDiscounts: totals.appliedDiscounts,
    appliedOfferLabels: totals.appliedOfferLabels,
    ruleVersion: totals.ruleVersion,
    agreementTerm: totals.agreementTerm,
    agreementStartDate: totals.agreementStartDate,
    agreementEndDate: totals.agreementEndDate,
    legacyManualDiscount: totals.legacyManualDiscount,
  };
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
  agreementTerm?: AgreementTerm;
  agreementStartDate?: string;
  agreementEndDate?: string;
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
    ? `The first invoice is due immediately. Subsequent invoices may use ${escapeHtml(input.paymentTerms)} terms only after written administrative approval; Net 30 is not available.`
    : `The first invoice is due immediately through the secure payment option. Future invoices follow the approved billing schedule; a payment does not authorize future recurring charges.`;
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
<p><span>Recurring service total (per billing period)</span><strong>${money(input.totals.recurringTotalCents)}</strong></p>
${input.totals.firstCleaningBaseCents > 0 ? `<p><span>First cleaning eligible service charge</span><strong>${money(input.totals.firstCleaningBaseCents)}</strong></p>` : ''}
${input.totals.appliedDiscounts.length
  ? input.totals.appliedDiscounts
      .map(
        (discount) =>
          `<p><span>${escapeHtml(discount.label)} (${(discount.rateBps / 100).toFixed(2)}%)</span><strong>-${money(discount.amountCents)}</strong></p>`,
      )
      .join('')
  : '<p><span>Commercial savings</span><strong>$0.00</strong></p>'}
<p><span>One-time charges</span><strong>${money(input.totals.oneTimeTotalCents)}</strong></p>
<p><span>First invoice commercial savings</span><strong>-${money(input.totals.firstInvoiceDiscountCents)}</strong></p>
${input.totals.taxableBaseCents !== undefined ? `<p><span>Taxable service amount</span><strong>${money(input.totals.taxableBaseCents)}</strong></p>` : ''}
${input.totals.taxTreatment === 'exempt'
  ? `<p><span>Sales tax</span><strong>Exempt — certificate on file</strong></p>`
  : input.totals.taxTreatment === 'not_taxable'
    ? `<p><span>Sales tax</span><strong>No sales tax applicable</strong></p>`
    : input.totals.taxTreatment === 'override_zero_tax'
      ? `<p><span>Sales tax</span><strong>Owner-approved documented override</strong></p>`
      : input.totals.taxTreatment === 'review_required'
        ? `<p><span>Sales tax</span><strong>Review required before finalizing</strong></p>`
        : `<p><span>Sales tax${input.totals.taxRateBps !== undefined ? ` (${(input.totals.taxRateBps / 100).toFixed(2)}%)` : ''}${input.totals.taxJurisdictionLabel ? ` — ${escapeHtml(input.totals.taxJurisdictionLabel)}` : ''}</span><strong>${money(input.totals.taxCents)}</strong></p>`}
<p><span>First invoice total</span><strong>${money(input.totals.firstInvoiceTotalCents)}</strong></p>
<p><span>Ongoing recurring invoice (after savings and tax)</span><strong>${money(input.totals.ongoingInvoiceTotalCents)}</strong></p>
</div>
<p class="muted">Commercial savings: ${escapeHtml(input.totals.appliedOfferLabels.join(', ') || 'none applied')}. At most one discount applies to each eligible service charge; the largest eligible discount controls. Taxes, travel, unrelated fees and non-service charges are never discounted.</p>
${input.totals.taxExemptionBasis ? `<p class="muted">${escapeHtml(input.totals.taxExemptionBasis)}</p>` : ''}
${input.totals.taxNote ? `<p class="muted">${escapeHtml(input.totals.taxNote)}</p>` : ''}
<h3>Agreement term</h3>
<p>${escapeHtml(input.agreementTerm ? AGREEMENT_TERM_LABELS[input.agreementTerm] : 'Month-to-month')}${input.agreementStartDate ? `  - starts ${escapeHtml(input.agreementStartDate)}` : ''}${input.agreementEndDate ? `  - ends ${escapeHtml(input.agreementEndDate)}` : ''}. Billing frequency is independent of agreement duration.</p>
<h3>Payment arrangement</h3><p>${payment}</p>
${input.accessCustody ? '<p><strong>Access custody:</strong> The approved Commercial Key Custody and Access Authorization is required before keys, fobs, badges or access cards are retained.</p>' : ''}
${terms}
<h3>Acceptance</h3>
<p>By signing electronically, the customer accepts this proposal and the incorporated approved terms and facility schedule. The signed copy, pricing snapshot and document hash are retained as the executed agreement.</p>
<p class="muted">Sparkling Standard Cleaning Co. ? Standards That Sparkle. ? (850) 426-8479</p>
</body></html>`;
}

function rowToProposal(row: Record<string, unknown>): Record<string, unknown> {
  const output: Record<string, unknown> = {
    ...row,
    scope: JSON.parse(String(row.scope_json ?? '{}')),
    snapshot: JSON.parse(String(row.snapshot_json ?? '{}')),
    discountRules: JSON.parse(String(row.discount_rules_json ?? '[]')),
    priceMatch: JSON.parse(String(row.price_match_json ?? '{}')),
    taxOverride: JSON.parse(String(row.tax_override_json ?? '{}')),
    taxSnapshot: JSON.parse(String(row.tax_snapshot_json ?? '{}')),
  };
  return output;
}

function rowToProposalForActor(
  row: Record<string, unknown>,
  actor: AdminActor,
): Record<string, unknown> {
  const output = rowToProposal(row);
  if (actor.role !== 'owner') {
    delete output.internal_cost_json;
    delete output.margin_snapshot_json;
    delete output.internalCost;
    delete output.margin;
    delete output.snapshot;
    delete output.price_match_json;
    delete output.discount_rules_json;
    output.discountRules = Array.isArray(output.discountRules)
      ? (output.discountRules as Array<Record<string, unknown>>).map((rule) => ({
          offer: rule.offer,
          rateBps: rule.rateBps,
          scope: rule.scope,
        }))
      : [];
  } else {
    output.internalCost = JSON.parse(String(row.internal_cost_json ?? '{}'));
    output.margin = JSON.parse(String(row.margin_snapshot_json ?? '{}'));
  }
  return output;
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
              pr.label AS property_label, pr.line1, pr.city, pr.state, pr.postal_code,
              pr.county AS property_county, pr.county_source AS property_county_source,
              pr.usage_type AS property_usage_type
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
  return rowToProposalForActor(fresh ?? row, actor);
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
  const customerId = text(input.customerId, 100);
  if (!customerId) throw new AdminAuthError(400, 'customer_required');
  const customer = await db
    .prepare('SELECT id, primary_branch_id, company_name FROM customers WHERE id = ? LIMIT 1')
    .bind(customerId)
    .first<{ id: string; primary_branch_id: string | null; company_name: string | null }>();
  if (!customer) throw new AdminAuthError(404, 'customer_not_found');
  const taxContext = await proposalTaxContext(db, input, customerId);
  const { value, totals } = normalizeInput(input, actor, taxContext);
  if (value.discountRules.some((rule) => rule.offer === 'price_match')) {
    throw new AdminAuthError(409, 'price_match_requires_saved_proposal');
  }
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
        service_type, billing_frequency, payment_terms, payment_arrangement, tax_rate_bps,
        tax_treatment, tax_jurisdiction_key, tax_jurisdiction_label, tax_state, tax_county,
        tax_base_cents, tax_nontaxable_base_cents, tax_exemption_id, tax_exemption_basis,
        tax_override_json, tax_snapshot_json, discount_cents,
        recurring_total_cents, one_time_total_cents, first_invoice_total_cents,
        expiration_date, notes, terms, exclusions, scope_json, legal_business_name, signer_title,
        billing_contact_name, billing_contact_email, responsible_payer, facility_contact_name,
        facility_contact_email, facility_contact_phone, access_custody, signer_name,
        agreement_term, agreement_start_date, agreement_end_date, discount_rules_json,
        discount_rule_version, first_cleaning_base_cents, first_invoice_discount_cents,
        recurring_discount_cents, ongoing_invoice_total_cents, internal_cost_json,
        margin_snapshot_json, discount_approved_by_admin_user_id, discount_approved_at,
        created_by_admin_user_id)
       VALUES (?, ?, ?, ?, ?, ?, 'draft', 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
      value.taxTreatment,
      value.taxJurisdictionKey,
      value.taxJurisdictionLabel,
      value.taxState,
      value.taxCounty,
      value.taxBaseCents,
      value.taxNontaxableBaseCents,
      value.taxExemptionId,
      value.taxExemptionBasis,
      value.taxOverride ? JSON.stringify(value.taxOverride) : '{}',
      JSON.stringify(value.taxSnapshot),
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
      value.agreementTerm,
      value.agreementStartDate,
      value.agreementEndDate || null,
      JSON.stringify(value.discountRules),
      COMMERCIAL_RULE_VERSION,
      totals.firstCleaningBaseCents,
      totals.firstInvoiceDiscountCents,
      totals.recurringDiscountCents,
      totals.ongoingInvoiceTotalCents,
      JSON.stringify(value.internalCost),
      marginJson(totals),
      value.discountRules.length > 0 ? actor.id : null,
      value.discountRules.length > 0 ? new Date().toISOString() : null,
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
  const taxContext = await proposalTaxContext(db, input, String(existing.customer_id));
  const normalized = normalizeInput(input, actor, taxContext);
  const value = normalized.value;
  let totals = normalized.totals;
  if (value.customerId !== String(existing.customer_id)) {
    throw new AdminAuthError(400, 'proposal_customer_locked');
  }
  if (value.discountRules.some((rule) => rule.offer === 'price_match')) {
    value.discountRules = await verifiedDiscountRules(
      db,
      id,
      value.customerId,
      value.discountRules,
    );
    totals = calculateProposalTotals({
      scope: value.scope,
      taxRateBps: value.taxRateBps,
      discountCents: value.discountCents,
      serviceType: value.serviceType,
      agreementTerm: value.agreementTerm,
      agreementStartDate: value.agreementStartDate,
      agreementEndDate: value.agreementEndDate,
      discountRules: value.discountRules,
      internalCost: value.internalCost,
    });
  }
  const priceMatchJson = value.priceMatch
    ? JSON.stringify(value.priceMatch)
    : value.discountRules.some((rule) => rule.offer === 'price_match')
      ? String(existing.price_match_json ?? '{}')
      : '{}';
  const customerSafeValue: Record<string, unknown> = { ...value };
  delete customerSafeValue.internalCost;
  delete customerSafeValue.priceMatch;
  delete customerSafeValue.discountRules;
  const customerSafeTotals: Record<string, unknown> = { ...totals };
  delete customerSafeTotals.margin;
  const snapshot = canonical({
    ...customerSafeValue,
    totals: customerSafeTotals,
  });
  await db
    .prepare(
      `UPDATE commercial_proposals SET
         property_id = ?, title = ?, status = 'draft', service_type = ?, billing_frequency = ?,
         payment_terms = ?, payment_arrangement = ?, tax_rate_bps = ?,
         tax_treatment = ?, tax_jurisdiction_key = ?, tax_jurisdiction_label = ?, tax_state = ?,
         tax_county = ?, tax_base_cents = ?, tax_nontaxable_base_cents = ?, tax_exemption_id = ?,
         tax_exemption_basis = ?, tax_override_json = ?, tax_snapshot_json = ?, discount_cents = ?,
         recurring_total_cents = ?, one_time_total_cents = ?, first_invoice_total_cents = ?,
         expiration_date = ?, notes = ?, terms = ?, exclusions = ?, scope_json = ?,
         legal_business_name = ?, signer_title = ?, billing_contact_name = ?, billing_contact_email = ?,
         responsible_payer = ?, facility_contact_name = ?, facility_contact_email = ?,
         facility_contact_phone = ?, access_custody = ?, signer_name = ?, snapshot_json = ?, content_sha256 = ?,
         agreement_term = ?, agreement_start_date = ?, agreement_end_date = ?,
         discount_rules_json = ?, price_match_json = ?, discount_rule_version = ?,
         first_cleaning_base_cents = ?, first_invoice_discount_cents = ?, recurring_discount_cents = ?,
         ongoing_invoice_total_cents = ?, internal_cost_json = ?, margin_snapshot_json = ?,
         discount_approved_by_admin_user_id = ?, discount_approved_at = ?,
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
      value.taxTreatment,
      value.taxJurisdictionKey,
      value.taxJurisdictionLabel,
      value.taxState,
      value.taxCounty,
      value.taxBaseCents,
      value.taxNontaxableBaseCents,
      value.taxExemptionId,
      value.taxExemptionBasis,
      value.taxOverride ? JSON.stringify(value.taxOverride) : '{}',
      JSON.stringify(value.taxSnapshot),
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
      value.agreementTerm,
      value.agreementStartDate,
      value.agreementEndDate || null,
      JSON.stringify(value.discountRules),
      priceMatchJson,
      COMMERCIAL_RULE_VERSION,
      totals.firstCleaningBaseCents,
      totals.firstInvoiceDiscountCents,
      totals.recurringDiscountCents,
      totals.ongoingInvoiceTotalCents,
      JSON.stringify(value.internalCost),
      marginJson(totals),
      value.discountRules.length > 0 ? actor.id : null,
      value.discountRules.length > 0 ? new Date().toISOString() : null,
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

function storedPricing(row: Record<string, unknown>): ProposalTotals {
  let scope: ProposalScope;
  try {
    scope = JSON.parse(String(row.scope_json ?? '{}')) as ProposalScope;
  } catch {
    scope = normalizeScope({});
  }
  let rules: CommercialDiscountRule[] = [];
  try {
    rules = JSON.parse(String(row.discount_rules_json ?? '[]')) as CommercialDiscountRule[];
  } catch {
    rules = [];
  }
  let internalCost: CommercialInternalCost = {};
  try {
    internalCost = JSON.parse(String(row.internal_cost_json ?? '{}')) as CommercialInternalCost;
  } catch {
    internalCost = {};
  }
  let taxSnapshot: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(String(row.tax_snapshot_json ?? '{}')) as unknown;
    if (parsed && typeof parsed === 'object') taxSnapshot = parsed as Record<string, unknown>;
  } catch {
    taxSnapshot = {};
  }
  return calculateProposalTotals({
    scope,
    taxRateBps: Number(row.tax_rate_bps) || 0,
    discountCents: Number(row.discount_cents) || 0,
    serviceType: String(row.service_type ?? 'commercial'),
    agreementTerm: normalizedAgreementTerm(row.agreement_term),
    agreementStartDate: String(row.agreement_start_date ?? ''),
    agreementEndDate: String(row.agreement_end_date ?? ''),
    discountRules: rules,
    internalCost,
    tax: {
      taxTreatment: String(row.tax_treatment ?? ''),
      taxJurisdictionLabel: String(row.tax_jurisdiction_label ?? ''),
      taxExemptionBasis: String(row.tax_exemption_basis ?? ''),
      taxNote: String(taxSnapshot.note ?? ''),
    },
  });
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
  if (String(row.tax_treatment ?? '') === 'review_required') {
    throw new AdminAuthError(409, 'tax_review_required');
  }
  const scope = JSON.parse(String(row.scope_json ?? '{}')) as ProposalScope;
  const totals = storedPricing(row);
  const snapshotTotals: Record<string, unknown> = { ...totals };
  delete snapshotTotals.margin;
  const snapshot = {
    proposalNumber: String(row.proposal_number),
    title: String(row.title),
    customerName: customerName(row),
    propertyLine: propertyLine(row),
    billingFrequency: String(row.billing_frequency),
    paymentTerms: String(row.payment_terms),
    agreementTerm: String(row.agreement_term ?? 'month_to_month'),
    agreementStartDate: String(row.agreement_start_date ?? ''),
    agreementEndDate: String(row.agreement_end_date ?? ''),
    expirationDate: String(row.expiration_date ?? ''),
    notes: String(row.notes ?? ''),
    terms: String(row.terms ?? ''),
    scope,
    pricing: pricingSummary(totals),
    totals: snapshotTotals,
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
         discount_cents = ?, first_cleaning_base_cents = ?, first_invoice_discount_cents = ?,
         recurring_discount_cents = ?, ongoing_invoice_total_cents = ?, margin_snapshot_json = ?,
         updated_at = ? WHERE id = ?`,
    )
    .bind(
      snapshotJson,
      await sha256(snapshotJson),
      totals.recurringTotalCents,
      totals.oneTimeTotalCents,
      totals.firstInvoiceTotalCents,
      totals.discountCents,
      totals.firstCleaningBaseCents,
      totals.firstInvoiceDiscountCents,
      totals.recurringDiscountCents,
      totals.ongoingInvoiceTotalCents,
      marginJson(totals),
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
  if (String(row.tax_treatment ?? '') === 'review_required') {
    throw new AdminAuthError(409, 'tax_review_required');
  }
  if (row.expiration_date && String(row.expiration_date) < new Date().toISOString().slice(0, 10)) {
    throw new AdminAuthError(409, 'proposal_expired');
  }
  const email = await customerEmail(db, String(row.customer_id));
  if (!email) throw new AdminAuthError(409, 'customer_email_required');
  const scope = JSON.parse(String(row.scope_json ?? '{}')) as ProposalScope;
  const totals = storedPricing(row);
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
    agreementTerm: normalizedAgreementTerm(row.agreement_term),
    agreementStartDate: String(row.agreement_start_date ?? ''),
    agreementEndDate: String(row.agreement_end_date ?? ''),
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
  let rules: CommercialDiscountRule[] = [];
  try {
    rules = JSON.parse(String(row.discount_rules_json ?? '[]')) as CommercialDiscountRule[];
  } catch {
    rules = [];
  }
  let internalCost: CommercialInternalCost = {};
  try {
    internalCost = JSON.parse(String(row.internal_cost_json ?? '{}')) as CommercialInternalCost;
  } catch {
    internalCost = {};
  }
  const totals = calculateProposalTotals({
    scope,
    taxRateBps: Number(row.tax_rate_bps) || 0,
    discountCents: Number(row.discount_cents) || 0,
    serviceType: String(row.service_type ?? 'commercial'),
    agreementTerm: normalizedAgreementTerm(row.agreement_term),
    agreementStartDate: String(row.agreement_start_date ?? ''),
    agreementEndDate: String(row.agreement_end_date ?? ''),
    discountRules: rules,
    internalCost,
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
  input: { startDate?: string; notes?: string; firstCleaningExceptionReason?: string } = {},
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
  const term = normalizedAgreementTerm(row.agreement_term);
  const proposalEnd = String(row.agreement_end_date ?? '');
  const agreementEnd =
    term === 'custom'
      ? resolveAgreementEndDate(startDate, term, proposalEnd)
      : resolveAgreementEndDate(startDate, term);
  const accepted = acceptedContractTerms(row);
  let rules: CommercialDiscountRule[] = [];
  try {
    rules = JSON.parse(String(row.discount_rules_json ?? '[]')) as CommercialDiscountRule[];
  } catch {
    rules = [];
  }
  const firstCleaningRule = rules.find((rule) => rule.offer === 'first_cleaning_10');
  const exceptionReason = text(input.firstCleaningExceptionReason, 500);
  if (exceptionReason && actor.role !== 'owner') {
    throw new AdminAuthError(403, 'owner_required');
  }
  if (firstCleaningRule) {
    const existing = await db
      .prepare(
        `SELECT id FROM commercial_discount_applications
         WHERE customer_id = ? AND offer = 'first_cleaning_10'
           AND scope = 'first_cleaning' AND status = 'applied'
           AND exception_approved_by_admin_user_id IS NULL
         LIMIT 1`,
      )
      .bind(String(row.customer_id))
      .first<{ id: string }>();
    if (existing) {
      if (!exceptionReason) throw new AdminAuthError(409, 'first_cleaning_already_redeemed');
      firstCleaningRule.eligibility = {
        ...(firstCleaningRule.eligibility ?? {}),
        exceptionApprovedByAdminUserId: actor.id,
        exceptionReason,
      };
    }
  }
  if (String(row.tax_treatment ?? '') === 'review_required') {
    throw new AdminAuthError(409, 'tax_review_required');
  }
  const totals = calculateProposalTotals({
    scope: accepted.scope,
    taxRateBps: Number(row.tax_rate_bps) || 0,
    discountCents: Number(row.discount_cents) || 0,
    serviceType: String(row.service_type ?? 'commercial'),
    agreementTerm: term,
    agreementStartDate: startDate,
    agreementEndDate: agreementEnd,
    discountRules: rules,
  });
  let proposalTaxSnapshot: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(String(row.tax_snapshot_json ?? '{}')) as unknown;
    if (parsed && typeof parsed === 'object') proposalTaxSnapshot = parsed as Record<string, unknown>;
  } catch {
    proposalTaxSnapshot = {};
  }
  const contractTaxSnapshot = {
    ...proposalTaxSnapshot,
    firstInvoice: {
      taxableBaseCents: totals.taxableBaseCents ?? 0,
      taxCents: totals.taxCents,
      totalCents: totals.firstInvoiceTotalCents,
    },
    ongoing: {
      taxableBaseCents: totals.ongoingTaxableBaseCents ?? 0,
      taxCents: totals.ongoingInvoiceTotalCents - (totals.recurringTotalCents - totals.recurringDiscountCents),
      totalCents: totals.ongoingInvoiceTotalCents,
    },
  };
  await db
    .prepare(
      `INSERT INTO commercial_contracts
       (id, proposal_id, branch_id, customer_id, property_id, status, start_date,
        billing_frequency, payment_terms, recurring_total_cents, one_time_total_cents,
        discount_cents, first_invoice_total_cents, tax_rate_bps,
        tax_treatment, tax_jurisdiction_key, tax_jurisdiction_label, tax_state, tax_county,
        tax_base_cents, tax_nontaxable_base_cents, tax_exemption_id, tax_exemption_basis,
        tax_override_json, tax_snapshot_json,
        next_invoice_date, scope_json, snapshot_json, notes, invoice_arrangement_status,
        invoice_arrangement_approved_at, agreement_term, agreement_start_date, agreement_end_date,
        discount_rules_json, price_match_json, discount_rule_version, first_cleaning_base_cents,
        first_invoice_discount_cents, recurring_discount_cents, ongoing_invoice_total_cents,
        discount_approved_by_admin_user_id, discount_approved_at, created_by_admin_user_id)
       VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
      totals.recurringTotalCents,
      totals.oneTimeTotalCents,
      totals.discountCents,
      totals.firstInvoiceTotalCents,
      Number(row.tax_rate_bps) || 0,
      String(row.tax_treatment ?? ''),
      String(row.tax_jurisdiction_key ?? ''),
      String(row.tax_jurisdiction_label ?? ''),
      String(row.tax_state ?? ''),
      String(row.tax_county ?? ''),
      totals.taxableBaseCents ?? 0,
      totals.nontaxableBaseCents ?? 0,
      row.tax_exemption_id ?? null,
      String(row.tax_exemption_basis ?? ''),
      String(row.tax_override_json ?? '{}'),
      JSON.stringify(contractTaxSnapshot),
      startDate,
      JSON.stringify(accepted.scope),
      accepted.snapshotJson,
      text(input.notes, 1000),
      String(row.invoice_arrangement_status ?? 'not_requested'),
      row.invoice_arrangement_approved_at ?? null,
      term,
      startDate,
      agreementEnd || null,
      JSON.stringify(rules),
      String(row.price_match_json ?? '{}'),
      COMMERCIAL_RULE_VERSION,
      totals.firstCleaningBaseCents,
      totals.firstInvoiceDiscountCents,
      totals.recurringDiscountCents,
      totals.ongoingInvoiceTotalCents,
      rules.length > 0 ? actor.id : null,
      rules.length > 0 ? new Date().toISOString() : null,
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

export async function saveCommercialPriceMatch(
  db: D1Database,
  actor: AdminActor,
  proposalId: string,
  input: Record<string, unknown>,
): Promise<{ id: string }> {
  if (actor.role !== 'owner') throw new AdminAuthError(403, 'owner_required');
  const row = await proposalRow(db, actor, proposalId);
  if (!row) throw new AdminAuthError(404, 'proposal_not_found');
  const priceMatch = normalizePriceMatch(input);
  if (!priceMatch) throw new AdminAuthError(400, 'price_match_fields_required');
  priceMatch.status = 'approved';
  const id = await persistPriceMatch(
    db,
    actor,
    proposalId,
    String(row.customer_id),
    priceMatch,
  );
  const stored = await db
    .prepare('SELECT * FROM commercial_price_matches WHERE id = ? LIMIT 1')
    .bind(id)
    .first<Record<string, unknown>>();
  const normalized = stored
    ? {
        id: String(stored.id ?? ''),
        competitorName: String(stored.competitor_name ?? ''),
        proposalDate: String(stored.competitor_proposal_date ?? ''),
        scopeSummary: String(stored.scope_summary ?? ''),
        frequency: String(stored.frequency ?? ''),
        quotedAmountCents: Number(stored.quoted_amount_cents ?? 0),
        comparableAmountCents: Number(stored.comparable_amount_cents ?? 0),
        approvedRateBps: Number(stored.approved_rate_bps ?? 0),
        approvedAmountCents: Number(stored.approved_amount_cents ?? 0),
        notes: String(stored.supporting_notes ?? ''),
        status: String(stored.status ?? 'approved'),
        approvedByAdminUserId: String(stored.approved_by_admin_user_id ?? ''),
        approvedAt: String(stored.approved_at ?? ''),
      }
    : {};
  await db
    .prepare('UPDATE commercial_proposals SET price_match_json = ?, updated_at = ? WHERE id = ?')
    .bind(JSON.stringify(normalized), new Date().toISOString(), proposalId)
    .run();
  await audit(db, {
    actorUserId: actor.id,
    action: 'commercial.price_match_approved',
    entityType: 'commercial_price_match',
    entityId: id,
    detail: proposalId,
  });
  return { id };
}

export async function listCommercialPriceMatches(
  db: D1Database,
  actor: AdminActor,
  proposalId: string,
): Promise<Array<Record<string, unknown>>> {
  if (actor.role !== 'owner') throw new AdminAuthError(403, 'owner_required');
  const row = await proposalRow(db, actor, proposalId);
  if (!row) throw new AdminAuthError(404, 'proposal_not_found');
  const result = await db
    .prepare(
      'SELECT * FROM commercial_price_matches WHERE proposal_id = ? ORDER BY created_at DESC LIMIT 20',
    )
    .bind(proposalId)
    .all<Record<string, unknown>>();
  return result.results ?? [];
}

export async function listCommercialTaxExemptions(
  db: D1Database,
  actor: AdminActor,
  customerId: string,
): Promise<Array<Record<string, unknown>>> {
  if (actor.role !== 'owner') throw new AdminAuthError(403, 'owner_required');
  const result = await db
    .prepare(
      `SELECT id, customer_id, certificate_number, status, effective_date, expiration_date,
              document_reference, notes, verified_by_admin_user_id, verified_at, created_at, updated_at
       FROM commercial_tax_exemptions WHERE customer_id = ? ORDER BY created_at DESC LIMIT 20`,
    )
    .bind(customerId)
    .all<Record<string, unknown>>();
  return result.results ?? [];
}

export async function saveCommercialTaxExemption(
  db: D1Database,
  actor: AdminActor,
  input: Record<string, unknown>,
): Promise<{ id: string }> {
  if (actor.role !== 'owner') throw new AdminAuthError(403, 'owner_required');
  const customerId = text(input.customerId, 100);
  if (!customerId) throw new AdminAuthError(400, 'customer_required');
  const customer = await db
    .prepare('SELECT id FROM customers WHERE id = ? LIMIT 1')
    .bind(customerId)
    .first();
  if (!customer) throw new AdminAuthError(404, 'customer_not_found');
  const certificateNumber = text(input.certificateNumber, 120);
  const status = ['verified', 'pending', 'expired', 'missing', 'revoked'].includes(
    text(input.status, 20),
  )
    ? text(input.status, 20)
    : 'pending';
  const effectiveDate = text(input.effectiveDate, 10);
  const expirationDate = text(input.expirationDate, 10);
  if (effectiveDate && !/^\d{4}-\d{2}-\d{2}$/.test(effectiveDate)) {
    throw new AdminAuthError(400, 'exemption_effective_date_invalid');
  }
  if (expirationDate && !/^\d{4}-\d{2}-\d{2}$/.test(expirationDate)) {
    throw new AdminAuthError(400, 'exemption_expiration_date_invalid');
  }
  if (status === 'verified' && !certificateNumber) {
    throw new AdminAuthError(400, 'exemption_certificate_required');
  }
  if (status === 'verified' && !expirationDate) {
    throw new AdminAuthError(400, 'exemption_expiration_required');
  }
  const timestamp = new Date().toISOString();
  const id = `taxex_${crypto.randomUUID()}`;
  await db
    .prepare(
      `INSERT INTO commercial_tax_exemptions
       (id, customer_id, certificate_number, status, effective_date, expiration_date,
        document_reference, notes, verified_by_admin_user_id, verified_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      customerId,
      certificateNumber,
      status,
      effectiveDate || null,
      expirationDate || null,
      text(input.documentReference, 500),
      text(input.notes, 2000),
      status === 'verified' ? actor.id : null,
      status === 'verified' ? timestamp : null,
    )
    .run();
  await audit(db, {
    actorUserId: actor.id,
    action: 'commercial.tax_exemption_saved',
    entityType: 'commercial_tax_exemption',
    entityId: id,
    detail: customerId,
  });
  return { id };
}

export async function revokeCommercialTaxExemption(
  db: D1Database,
  actor: AdminActor,
  id: string,
): Promise<void> {
  if (actor.role !== 'owner') throw new AdminAuthError(403, 'owner_required');
  const existing = await db
    .prepare('SELECT id FROM commercial_tax_exemptions WHERE id = ? LIMIT 1')
    .bind(id)
    .first();
  if (!existing) throw new AdminAuthError(404, 'exemption_not_found');
  const timestamp = new Date().toISOString();
  await db
    .prepare(
      "UPDATE commercial_tax_exemptions SET status = 'revoked', updated_at = ? WHERE id = ?",
    )
    .bind(timestamp, id)
    .run();
  await audit(db, {
    actorUserId: actor.id,
    action: 'commercial.tax_exemption_revoked',
    entityType: 'commercial_tax_exemption',
    entityId: id,
  });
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
  const rows = result.results ?? [];
  if (actor.role === 'owner') return rows;
  return rows.map((row) => {
    const sanitized = { ...row };
    delete sanitized.price_match_json;
    return sanitized;
  });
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

  let storedScope: unknown = {};
  try {
    storedScope = JSON.parse(String(contract.scope_json ?? '{}'));
  } catch {
    storedScope = {};
  }
  const scope = normalizeScope(storedScope);
  let rules: CommercialDiscountRule[] = [];
  try {
    rules = JSON.parse(String(contract.discount_rules_json ?? '[]')) as CommercialDiscountRule[];
  } catch {
    rules = [];
  }
  const taxRateBps = Math.min(10000, Math.max(0, Math.round(Number(contract.tax_rate_bps) || 0)));
  const pricing = calculateCommercialPricing({
    scope,
    serviceType: 'commercial',
    taxRateBps,
    agreementTerm: normalizedAgreementTerm(contract.agreement_term),
    agreementStartDate: String(contract.agreement_start_date ?? contract.start_date ?? ''),
    agreementEndDate: String(contract.agreement_end_date ?? ''),
    discountRules: rules,
    legacyDiscountCents: Number(contract.discount_cents) || 0,
    firstInvoice,
    periodStart,
  });
  let contractTaxSnapshot: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(String(contract.tax_snapshot_json ?? '{}')) as unknown;
    if (parsed && typeof parsed === 'object') contractTaxSnapshot = parsed as Record<string, unknown>;
  } catch {
    contractTaxSnapshot = {};
  }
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
  for (const discount of pricing.appliedDiscounts) {
    if (discount.amountCents <= 0) continue;
    lines.push({
      description:
        discount.offer === 'custom'
          ? 'Approved proposal discount'
          : `${discount.label} (${(discount.rateBps / 100).toFixed(2)}%)`,
      quantity: 1,
      unitAmountCents: discount.amountCents,
      kind: 'discount',
    });
  }
  const tax = firstInvoice ? pricing.taxCents : pricing.ongoingTaxCents;
  const taxLabel = String(contract.tax_jurisdiction_label ?? '');
  if (tax > 0) {
    lines.push({
      description: `Sales tax (${(taxRateBps / 100).toFixed(2)}%${taxLabel ? ` ${taxLabel}` : ''})`,
      quantity: 1,
      unitAmountCents: tax,
      kind: 'tax',
    });
  }
  const expectedTotalCents = firstInvoice
    ? pricing.firstInvoiceTotalCents
    : pricing.ongoingInvoiceTotalCents;
  if (
    firstInvoice &&
    Number(contract.first_invoice_total_cents) > 0 &&
    expectedTotalCents !== Number(contract.first_invoice_total_cents)
  ) {
    throw new AdminAuthError(409, 'contract_snapshot_mismatch');
  }
  if (
    !firstInvoice &&
    Number(contract.ongoing_invoice_total_cents) > 0 &&
    expectedTotalCents !== Number(contract.ongoing_invoice_total_cents)
  ) {
    throw new AdminAuthError(409, 'contract_snapshot_mismatch');
  }
  const issueDate = branchToday(contract.branch_id ? String(contract.branch_id) : null);
  // The first invoice is due immediately. Net 15 (only when approved) applies
  // to subsequent invoices, so a proposal screenshot cannot create two
  // contradictory deadlines.
  const dueDate = firstInvoice
    ? issueDate
    : paymentTermsDueDate(issueDate, String(contract.payment_terms ?? 'Net 15'));
  const timestamp = new Date().toISOString();
  const firstCleaningRule = rules.find((rule) => rule.offer === 'first_cleaning_10');
  const firstCleaningApplied = pricing.appliedDiscounts.some(
    (discount) => discount.offer === 'first_cleaning_10' && discount.scope === 'first_cleaning',
  );
  const exceptionApprovedBy =
    firstCleaningRule?.eligibility &&
    typeof firstCleaningRule.eligibility.exceptionApprovedByAdminUserId === 'string'
      ? firstCleaningRule.eligibility.exceptionApprovedByAdminUserId
      : null;
  const exceptionReason =
    firstCleaningRule?.eligibility &&
    typeof firstCleaningRule.eligibility.exceptionReason === 'string'
      ? firstCleaningRule.eligibility.exceptionReason
      : '';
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
          .prepare('UPDATE invoices SET tax_snapshot_json = ? WHERE id = ?')
          .bind(
            JSON.stringify({
              ...(contractTaxSnapshot as Record<string, unknown>),
              invoice: {
                firstInvoice,
                rateBps: taxRateBps,
                taxableBaseCents: firstInvoice
                  ? pricing.firstInvoiceTaxableBaseCents
                  : pricing.ongoingTaxableBaseCents,
                taxCents: tax,
                treatment: String(contract.tax_treatment ?? ''),
                jurisdictionLabel: taxLabel,
              },
            }),
            created.id,
          ),
        db
          .prepare(
            `INSERT INTO commercial_contract_invoices (id, contract_id, invoice_id, period_start, period_end)
             VALUES (?, ?, ?, ?, ?)`,
          )
          .bind(`ci_${crypto.randomUUID()}`, contractId, created.id, periodStart, periodEnd),
        ...pricing.appliedDiscounts.map((discount) =>
          db
            .prepare(
              `INSERT INTO commercial_discount_applications
               (id, customer_id, proposal_id, contract_id, invoice_id, offer, rate_bps, scope, pool,
                base_cents, amount_cents, service_period_start, service_period_end, eligibility_json,
                rule_version, status, exception_approved_by_admin_user_id, exception_reason)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'applied', ?, ?)`,
            )
            .bind(
              `cda_${crypto.randomUUID()}`,
              contract.customer_id,
              contract.proposal_id,
              contractId,
              created.id,
              discount.offer,
              discount.rateBps,
              discount.scope,
              discount.pool,
              discount.baseCents,
              discount.amountCents,
              periodStart,
              periodEnd,
              JSON.stringify({
                ...(discount.offer === 'first_cleaning_10' && firstCleaningRule?.eligibility
                  ? firstCleaningRule.eligibility
                  : {}),
                ruleVersion: pricing.ruleVersion,
              }),
              pricing.ruleVersion,
              discount.offer === 'first_cleaning_10' && discount.scope === 'first_cleaning'
                ? exceptionApprovedBy
                : null,
              discount.offer === 'first_cleaning_10' && discount.scope === 'first_cleaning'
                ? exceptionReason
                : '',
            ),
        ),
        ...(firstCleaningApplied
          ? [
              db
                .prepare(
                  `UPDATE commercial_contracts SET first_cleaning_redeemed_at = COALESCE(first_cleaning_redeemed_at, ?),
                     updated_at = ? WHERE id = ?`,
                )
                .bind(timestamp, timestamp, contractId),
            ]
          : []),
        db
          .prepare(
            `UPDATE commercial_contracts SET last_invoice_at = ?, next_invoice_date = ?, updated_at = ?
             WHERE id = ?`,
          )
          .bind(timestamp, periodEnd, timestamp, contractId),
      ],
    });
  } catch (error) {
    const message = (error as Error).message ?? '';
    if (/idx_commercial_first_cleaning_once|commercial_discount_applications.*first_cleaning/i.test(message)) {
      throw new AdminAuthError(409, 'first_cleaning_already_redeemed');
    }
    if (/unique|constraint/i.test(message)) {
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
