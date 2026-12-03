/**
 * Structured commercial savings, agreement-term and margin rules.
 *
 * Business policy (owner delegated 2026-12-02):
 *   * first commercial cleaning 10% — first eligible cleaning occurrence only
 *   * six-month agreement 5% — eligible routine recurring charges in term
 *   * annual agreement 7.5% — eligible routine recurring charges in term
 *   * church cleaning 10% — eligible church cleaning charges
 *   * competitive price matching — owner-approved comparable adjustment
 *
 * At most one discount applies to the same service charge. The largest
 * eligible rate controls. Taxes, travel, unrelated fees, gifts and
 * cancellation charges are never discounted. Integer cents are used
 * throughout. The historical manual `discount_cents` path is retained for
 * proposals and contracts created before structured rules existed.
 */
import { AdminAuthError } from '../admin/operations.ts';
import { pricing } from '../../config/pricing.ts';
import { commercialTaxClassIsTaxable } from './tax.ts';
import type { ProposalScope } from './service.ts';

export type AgreementTerm = 'month_to_month' | 'six_month' | 'annual' | 'custom';

export type CommercialDiscountOffer =
  | 'first_cleaning_10'
  | 'six_month_5'
  | 'annual_7_5'
  | 'church_10'
  | 'price_match'
  | 'custom';

export type CommercialDiscountScope =
  | 'first_cleaning'
  | 'recurring_term'
  | 'whole_proposal';

export interface CommercialPriceMatchRecord {
  id: string;
  competitorName: string;
  proposalDate: string;
  scopeSummary: string;
  frequency: string;
  quotedAmountCents: number;
  comparableAmountCents: number;
  approvedRateBps: number;
  approvedAmountCents: number;
  notes: string;
  status: 'draft' | 'approved' | 'rejected';
  approvedByAdminUserId: string;
  approvedAt: string;
}

export interface CommercialDiscountRule {
  offer: CommercialDiscountOffer;
  rateBps: number;
  scope: CommercialDiscountScope;
  amountCents?: number;
  priceMatchId?: string;
  eligibility?: Record<string, unknown>;
}

export interface CommercialInternalCost {
  laborHours?: number;
  laborCostPerHourCents?: number;
  payrollBurdenBps?: number;
  workersCompBps?: number;
  suppliesCents?: number;
  equipmentCents?: number;
  travelCents?: number;
  supervisionCents?: number;
  qualityAllowanceBps?: number;
  paymentProcessingBps?: number;
  adminOverheadBps?: number;
}

export interface CommercialMarginResult {
  complete: boolean;
  netRevenueCents: number;
  directCostCents: number;
  overheadCents: number;
  totalCostCents: number;
  grossMarginBps: number;
  operatingMarginBps: number;
  warnings: string[];
  missingInputs: string[];
}

export interface CommercialDiscountApplication {
  offer: CommercialDiscountOffer;
  rateBps: number;
  scope: CommercialDiscountScope;
  pool: string;
  baseCents: number;
  taxableBaseCents: number;
  nontaxableBaseCents: number;
  amountCents: number;
  taxableDiscountCents: number;
  nontaxableDiscountCents: number;
  label: string;
}

export interface CommercialPricingResult {
  recurringBaseCents: number;
  oneTimeBaseCents: number;
  firstCleaningBaseCents: number;
  recurringTotalCents: number;
  oneTimeTotalCents: number;
  taxableSubtotalCents: number;
  nontaxableSubtotalCents: number;
  firstInvoiceTaxableBaseCents: number;
  ongoingTaxableBaseCents: number;
  taxableDiscountCents: number;
  nontaxableDiscountCents: number;
  discountCents: number;
  firstInvoiceDiscountCents: number;
  recurringDiscountCents: number;
  taxCents: number;
  firstInvoiceTotalCents: number;
  ongoingTaxCents: number;
  ongoingInvoiceTotalCents: number;
  appliedDiscounts: CommercialDiscountApplication[];
  appliedOfferLabels: string[];
  ruleVersion: string;
  agreementTerm: AgreementTerm;
  agreementStartDate: string;
  agreementEndDate: string;
  legacyManualDiscount: boolean;
}

export const COMMERCIAL_RULE_VERSION = '2026-12-02.commercial-savings.v1';

export const AGREEMENT_TERM_LABELS: Record<AgreementTerm, string> = {
  month_to_month: 'Month-to-month',
  six_month: 'Six-month agreement',
  annual: 'Annual agreement',
  custom: 'Custom agreement',
};

export const DISCOUNT_OFFER_LABELS: Record<CommercialDiscountOffer, string> = {
  first_cleaning_10: '10% first commercial cleaning',
  six_month_5: '5% six-month agreement',
  annual_7_5: '7.5% annual agreement',
  church_10: '10% church cleaning',
  price_match: 'Competitive price adjustment',
  custom: 'Owner-approved manual adjustment',
};

const TERMS = new Set<AgreementTerm>(['month_to_month', 'six_month', 'annual', 'custom']);
const OFFERS = new Set<CommercialDiscountOffer>([
  'first_cleaning_10',
  'six_month_5',
  'annual_7_5',
  'church_10',
  'price_match',
  'custom',
]);

function int(value: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  const parsed = Math.round(Number(value));
  if (!Number.isFinite(parsed)) return min;
  return Math.min(max, Math.max(min, parsed));
}

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

export function normalizedAgreementTerm(value: unknown): AgreementTerm {
  const term = text(value, 20).toLowerCase() as AgreementTerm;
  return TERMS.has(term) ? term : 'month_to_month';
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

export function agreementEndDate(
  startDate: string,
  term: AgreementTerm,
  explicitEndDate = '',
): string {
  if (explicitEndDate && /^\d{4}-\d{2}-\d{2}$/.test(explicitEndDate)) return explicitEndDate;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate)) return '';
  const anchorDay = Number(startDate.slice(8, 10)) || 1;
  if (term === 'six_month') return addMonthsAnchored(startDate, 6, anchorDay);
  if (term === 'annual') return addMonthsAnchored(startDate, 12, anchorDay);
  return '';
}

export function ruleAppliesToTerm(
  term: AgreementTerm,
  offer: CommercialDiscountOffer,
): boolean {
  if (offer === 'six_month_5') return term === 'six_month';
  if (offer === 'annual_7_5') return term === 'annual';
  return true;
}

/**
 * Server normalization. Named rates are authoritative and cannot be supplied
 * by a client. Invalid combinations fail closed.
 */
export function normalizeCommercialDiscountRules(
  raw: unknown,
  context: { serviceType: string; agreementTerm: AgreementTerm },
): CommercialDiscountRule[] {
  if (!Array.isArray(raw)) return [];
  const rules: CommercialDiscountRule[] = [];
  const seen = new Set<string>();
  for (const entry of raw.slice(0, 12)) {
    if (!entry || typeof entry !== 'object') continue;
    const record = entry as Record<string, unknown>;
    const offer = text(record.offer, 40) as CommercialDiscountOffer;
    if (!OFFERS.has(offer) || seen.has(offer)) continue;
    seen.add(offer);
    if (!ruleAppliesToTerm(context.agreementTerm, offer)) {
      throw new AdminAuthError(400, 'discount_offer_requires_matching_agreement_term');
    }
    if (offer === 'church_10' && context.serviceType !== 'church') {
      throw new AdminAuthError(400, 'church_discount_requires_church_service');
    }
    const base = {
      offer,
      eligibility:
        record.eligibility && typeof record.eligibility === 'object'
          ? (record.eligibility as Record<string, unknown>)
          : {},
    };
    if (offer === 'first_cleaning_10') {
      rules.push({ ...base, rateBps: 1000, scope: 'first_cleaning' });
    } else if (offer === 'six_month_5') {
      rules.push({ ...base, rateBps: 500, scope: 'recurring_term' });
    } else if (offer === 'annual_7_5') {
      rules.push({ ...base, rateBps: 750, scope: 'recurring_term' });
    } else if (offer === 'church_10') {
      rules.push({ ...base, rateBps: 1000, scope: 'recurring_term' });
    } else if (offer === 'price_match') {
      const priceMatchId = text(record.priceMatchId, 100);
      if (!priceMatchId) throw new AdminAuthError(400, 'price_match_record_required');
      rules.push({
        ...base,
        rateBps: int(record.rateBps, 0, 10000),
        scope: 'recurring_term',
        priceMatchId,
      });
    } else {
      const amountCents = int(record.amountCents, 0, 1_000_000_00);
      const rateBps = int(record.rateBps, 0, 10000);
      if (amountCents === 0 && rateBps === 0) continue;
      rules.push({ ...base, rateBps, scope: 'whole_proposal', amountCents });
    }
  }
  return rules;
}

interface TaskLine {
  monthlyCents: number;
  visitsPerMonth: number;
  firstOccurrenceCents: number;
  taxable: boolean;
}

interface PoolAmounts {
  total: number;
  taxable: number;
  nontaxable: number;
}

function amounts(total: number, taxable: number): PoolAmounts {
  return { total, taxable, nontaxable: total - taxable };
}

function addPool(left: PoolAmounts, right: PoolAmounts): PoolAmounts {
  return amounts(left.total + right.total, left.taxable + right.taxable);
}

function subtractPool(left: PoolAmounts, right: PoolAmounts): PoolAmounts {
  return amounts(
    Math.max(0, left.total - right.total),
    Math.max(0, left.taxable - right.taxable),
  );
}

function pools(scope: ProposalScope): {
  tasks: TaskLine[];
  recurringTasks: PoolAmounts;
  firstOccurrences: PoolAmounts;
  recurringAddOns: PoolAmounts;
  oneTimeCleaning: PoolAmounts;
  oneTimeOther: PoolAmounts;
} {
  const tasks: TaskLine[] = [];
  for (const location of scope.locations ?? []) {
    for (const area of location.areas ?? []) {
      for (const task of area.tasks ?? []) {
        const monthlyCents = int(task.monthlyCents);
        if (monthlyCents <= 0) continue;
        const visitsPerMonth = int((task as { visitsPerMonth?: number }).visitsPerMonth ?? 1, 1, 31);
        tasks.push({
          monthlyCents,
          visitsPerMonth,
          firstOccurrenceCents: Math.round(monthlyCents / visitsPerMonth),
          taxable: commercialTaxClassIsTaxable(task.taxClass) !== false,
        });
      }
    }
  }
  let recurringAddOnTotal = 0;
  let recurringAddOnTaxable = 0;
  let oneTimeAddOnTotal = 0;
  let oneTimeAddOnTaxable = 0;
  for (const addOn of scope.addOns ?? []) {
    const amount = int(addOn.amountCents);
    if (amount <= 0) continue;
    const taxable = commercialTaxClassIsTaxable(addOn.taxClass) !== false;
    if (addOn.recurring) {
      recurringAddOnTotal += amount;
      if (taxable) recurringAddOnTaxable += amount;
    } else {
      oneTimeAddOnTotal += amount;
      if (taxable) oneTimeAddOnTaxable += amount;
    }
  }
  let oneTimeCleaningTotal = 0;
  let oneTimeCleaningTaxable = 0;
  let oneTimeOtherTotal = oneTimeAddOnTotal;
  let oneTimeOtherTaxable = oneTimeAddOnTaxable;
  for (const charge of scope.oneTimeCharges ?? []) {
    const amount = int(charge.amountCents);
    if (amount <= 0) continue;
    const category = (charge as { category?: string }).category ?? 'other';
    const taxable = commercialTaxClassIsTaxable(charge.taxClass) !== false;
    if (category === 'cleaning') {
      oneTimeCleaningTotal += amount;
      if (taxable) oneTimeCleaningTaxable += amount;
    } else {
      oneTimeOtherTotal += amount;
      if (taxable) oneTimeOtherTaxable += amount;
    }
  }
  return {
    tasks,
    recurringTasks: amounts(
      tasks.reduce((sum, task) => sum + task.monthlyCents, 0),
      tasks.reduce((sum, task) => sum + (task.taxable ? task.monthlyCents : 0), 0),
    ),
    firstOccurrences: amounts(
      tasks.reduce((sum, task) => sum + task.firstOccurrenceCents, 0),
      tasks.reduce((sum, task) => sum + (task.taxable ? task.firstOccurrenceCents : 0), 0),
    ),
    recurringAddOns: amounts(recurringAddOnTotal, recurringAddOnTaxable),
    oneTimeCleaning: amounts(oneTimeCleaningTotal, oneTimeCleaningTaxable),
    oneTimeOther: amounts(oneTimeOtherTotal, oneTimeOtherTaxable),
  };
}

function splitDiscount(amountCents: number, base: PoolAmounts): {
  taxableDiscountCents: number;
  nontaxableDiscountCents: number;
} {
  if (amountCents <= 0 || base.total <= 0) {
    return { taxableDiscountCents: 0, nontaxableDiscountCents: 0 };
  }
  const taxableDiscountCents = Math.min(
    base.taxable,
    Math.round((amountCents * base.taxable) / base.total),
  );
  return {
    taxableDiscountCents,
    nontaxableDiscountCents: amountCents - taxableDiscountCents,
  };
}

function bestRate(
  baseCents: number,
  candidates: Array<{ rule: CommercialDiscountRule; label: string }>,
): { rule: CommercialDiscountRule; label: string; amountCents: number } | null {
  if (baseCents <= 0 || candidates.length === 0) return null;
  let best: { rule: CommercialDiscountRule; label: string; amountCents: number } | null = null;
  for (const candidate of candidates) {
    const amount = Math.round((baseCents * candidate.rule.rateBps) / 10000);
    if (!best || candidate.rule.rateBps > best.rule.rateBps) {
      best = { rule: candidate.rule, label: candidate.label, amountCents: amount };
    }
  }
  return best;
}

function termIsActive(
  input: CommercialPricingInput,
  periodStart: string,
): boolean {
  if (input.agreementTerm === 'month_to_month') return false;
  const start = input.agreementStartDate ?? '';
  const end = input.agreementEndDate ?? '';
  if (start && periodStart < start) return false;
  if (end && periodStart >= end) return false;
  return true;
}

export interface CommercialPricingInput {
  scope: ProposalScope;
  serviceType: string;
  taxRateBps: number;
  agreementTerm: AgreementTerm;
  agreementStartDate?: string;
  agreementEndDate?: string;
  discountRules?: CommercialDiscountRule[];
  legacyDiscountCents?: number;
  firstInvoice?: boolean;
  periodStart?: string;
}

export function calculateCommercialPricing(
  input: CommercialPricingInput,
): CommercialPricingResult {
  const scope = input.scope;
  const base = pools(scope);
  const recurring = addPool(base.recurringTasks, base.recurringAddOns);
  const oneTime = addPool(base.oneTimeCleaning, base.oneTimeOther);
  const recurringBase = recurring.total;
  const oneTimeBase = oneTime.total;
  const subtotal = recurringBase + oneTimeBase;
  const taxableSubtotal = recurring.taxable + oneTime.taxable;
  const nontaxableSubtotal = subtotal - taxableSubtotal;
  const taxRateBps = int(input.taxRateBps, 0, 10000);
  const term = normalizedAgreementTerm(input.agreementTerm);
  const start = text(input.agreementStartDate, 10);
  const end = text(input.agreementEndDate, 10);
  const firstInvoice = input.firstInvoice !== false;
  const periodStart = text(input.periodStart, 10) || start || new Date().toISOString().slice(0, 10);
  const rules = input.discountRules ?? [];
  const custom = rules.find((rule) => rule.offer === 'custom');
  const legacyCents = int(input.legacyDiscountCents);
  const legacyManualDiscount = rules.length === 0 && legacyCents > 0;

  const result: CommercialPricingResult = {
    recurringBaseCents: recurringBase,
    oneTimeBaseCents: oneTimeBase,
    firstCleaningBaseCents: 0,
    recurringTotalCents: recurringBase,
    oneTimeTotalCents: oneTimeBase,
    taxableSubtotalCents: taxableSubtotal,
    nontaxableSubtotalCents: nontaxableSubtotal,
    firstInvoiceTaxableBaseCents: 0,
    ongoingTaxableBaseCents: 0,
    taxableDiscountCents: 0,
    nontaxableDiscountCents: 0,
    discountCents: 0,
    firstInvoiceDiscountCents: 0,
    recurringDiscountCents: 0,
    taxCents: 0,
    firstInvoiceTotalCents: 0,
    ongoingTaxCents: 0,
    ongoingInvoiceTotalCents: 0,
    appliedDiscounts: [],
    appliedOfferLabels: [],
    ruleVersion: COMMERCIAL_RULE_VERSION,
    agreementTerm: term,
    agreementStartDate: start,
    agreementEndDate: end,
    legacyManualDiscount,
  };

  const applySplit = (amount: number, pool: PoolAmounts) => {
    const split = splitDiscount(amount, pool);
    result.taxableDiscountCents += split.taxableDiscountCents;
    result.nontaxableDiscountCents += split.nontaxableDiscountCents;
    return split;
  };

  if (legacyManualDiscount) {
    const discount = firstInvoice ? Math.min(subtotal, legacyCents) : 0;
    const split = firstInvoice ? applySplit(discount, amounts(subtotal, taxableSubtotal)) : {
      taxableDiscountCents: 0,
      nontaxableDiscountCents: 0,
    };
    const taxable = Math.max(0, taxableSubtotal - split.taxableDiscountCents);
    const tax = Math.round((taxable * taxRateBps) / 10000);
    const ongoingTax = Math.round((recurring.taxable * taxRateBps) / 10000);
    result.discountCents = discount;
    result.firstInvoiceDiscountCents = discount;
    result.recurringDiscountCents = 0;
    result.taxCents = tax;
    result.firstInvoiceTaxableBaseCents = taxable;
    result.firstInvoiceTotalCents = subtotal - discount + tax;
    result.ongoingTaxableBaseCents = recurring.taxable;
    result.ongoingTaxCents = ongoingTax;
    result.ongoingInvoiceTotalCents = recurringBase + ongoingTax;
    if (discount > 0) {
      result.appliedDiscounts.push({
        offer: 'custom',
        rateBps: 0,
        scope: 'whole_proposal',
        pool: 'whole_proposal',
        baseCents: subtotal,
        taxableBaseCents: taxableSubtotal,
        nontaxableBaseCents: nontaxableSubtotal,
        amountCents: discount,
        taxableDiscountCents: split.taxableDiscountCents,
        nontaxableDiscountCents: split.nontaxableDiscountCents,
        label: DISCOUNT_OFFER_LABELS.custom,
      });
      result.appliedOfferLabels.push(DISCOUNT_OFFER_LABELS.custom);
    }
    return result;
  }

  if (custom) {
    const byRate = Math.round((subtotal * custom.rateBps) / 10000);
    const amount = Math.min(subtotal, Math.max(byRate, int(custom.amountCents)));
    const split = applySplit(amount, amounts(subtotal, taxableSubtotal));
    const taxable = Math.max(0, taxableSubtotal - split.taxableDiscountCents);
    const tax = Math.round((taxable * taxRateBps) / 10000);
    const ongoingTax = Math.round((recurring.taxable * taxRateBps) / 10000);
    result.discountCents = amount;
    result.firstInvoiceDiscountCents = amount;
    result.taxCents = tax;
    result.firstInvoiceTaxableBaseCents = taxable;
    result.firstInvoiceTotalCents = subtotal - amount + tax;
    result.ongoingTaxableBaseCents = recurring.taxable;
    result.ongoingTaxCents = ongoingTax;
    result.ongoingInvoiceTotalCents = recurringBase + ongoingTax;
    if (amount > 0) {
      result.appliedDiscounts.push({
        offer: 'custom',
        rateBps: custom.rateBps,
        scope: 'whole_proposal',
        pool: 'whole_proposal',
        baseCents: subtotal,
        taxableBaseCents: taxableSubtotal,
        nontaxableBaseCents: nontaxableSubtotal,
        amountCents: amount,
        taxableDiscountCents: split.taxableDiscountCents,
        nontaxableDiscountCents: split.nontaxableDiscountCents,
        label: DISCOUNT_OFFER_LABELS.custom,
      });
      result.appliedOfferLabels.push(DISCOUNT_OFFER_LABELS.custom);
    }
    return result;
  }

  const firstCleaningRule = rules.find((rule) => rule.offer === 'first_cleaning_10');
  const churchRule = rules.find((rule) => rule.offer === 'church_10');
  const priceMatchRule = rules.find((rule) => rule.offer === 'price_match');
  const termRule = rules.find(
    (rule) => rule.offer === 'six_month_5' || rule.offer === 'annual_7_5',
  );
  const agreementActive = termRule ? termIsActive(input, periodStart) : false;

  const recurringCandidates: Array<{ rule: CommercialDiscountRule; label: string }> = [];
  if (churchRule) recurringCandidates.push({ rule: churchRule, label: DISCOUNT_OFFER_LABELS.church_10 });
  if (termRule && agreementActive) {
    recurringCandidates.push({ rule: termRule, label: DISCOUNT_OFFER_LABELS[termRule.offer] });
  }
  if (priceMatchRule) {
    recurringCandidates.push({ rule: priceMatchRule, label: DISCOUNT_OFFER_LABELS.price_match });
  }

  const pushDiscount = (
    poolName: string,
    best: { rule: CommercialDiscountRule; label: string; amountCents: number } | null,
    pool: PoolAmounts,
  ) => {
    if (!best || best.amountCents <= 0) return;
    const split = splitDiscount(best.amountCents, pool);
    result.appliedDiscounts.push({
      offer: best.rule.offer,
      rateBps: best.rule.rateBps,
      scope: best.rule.scope,
      pool: poolName,
      baseCents: pool.total,
      taxableBaseCents: pool.taxable,
      nontaxableBaseCents: pool.nontaxable,
      amountCents: best.amountCents,
      taxableDiscountCents: split.taxableDiscountCents,
      nontaxableDiscountCents: split.nontaxableDiscountCents,
      label: best.label,
    });
    if (!result.appliedOfferLabels.includes(best.label)) {
      result.appliedOfferLabels.push(best.label);
    }
    result.taxableDiscountCents += split.taxableDiscountCents;
    result.nontaxableDiscountCents += split.nontaxableDiscountCents;
  };

  if (firstInvoice) {
    const firstCandidates: Array<{ rule: CommercialDiscountRule; label: string }> = [];
    if (firstCleaningRule) {
      firstCandidates.push({ rule: firstCleaningRule, label: DISCOUNT_OFFER_LABELS.first_cleaning_10 });
    }
    firstCandidates.push(...recurringCandidates);

    const firstPool = base.tasks.length > 0 ? base.firstOccurrences : base.oneTimeCleaning;
    const remainingTasks = subtractPool(base.recurringTasks, base.firstOccurrences);
    result.firstCleaningBaseCents = firstPool.total;

    pushDiscount(
      base.tasks.length > 0 ? 'first_occurrence' : 'one_time_cleaning',
      bestRate(firstPool.total, firstCandidates),
      firstPool,
    );
    pushDiscount('remaining_tasks', bestRate(remainingTasks.total, recurringCandidates), remainingTasks);
    pushDiscount(
      'recurring_addons',
      bestRate(base.recurringAddOns.total, recurringCandidates),
      base.recurringAddOns,
    );
    if (base.tasks.length === 0) {
      // The first-cleaning pool already covers one-time cleaning. Do not apply
      // a second church/price-match discount to the same charge.
    } else {
      pushDiscount(
        'one_time_cleaning',
        bestRate(base.oneTimeCleaning.total, recurringCandidates),
        base.oneTimeCleaning,
      );
    }

    const firstDiscount = result.appliedDiscounts.reduce((sum, item) => sum + item.amountCents, 0);
    const firstTaxableDiscount = result.appliedDiscounts.reduce(
      (sum, item) => sum + item.taxableDiscountCents,
      0,
    );
    const taxable = Math.max(0, taxableSubtotal - firstTaxableDiscount);
    const tax = Math.round((taxable * taxRateBps) / 10000);
    result.discountCents = firstDiscount;
    result.firstInvoiceDiscountCents = firstDiscount;
    result.taxCents = tax;
    result.firstInvoiceTaxableBaseCents = taxable;
    result.firstInvoiceTotalCents = subtotal - firstDiscount + tax;
  }

  const ongoingCandidates: Array<{ rule: CommercialDiscountRule; label: string }> = [];
  if (churchRule) ongoingCandidates.push({ rule: churchRule, label: DISCOUNT_OFFER_LABELS.church_10 });
  if (termRule && agreementActive) {
    ongoingCandidates.push({ rule: termRule, label: DISCOUNT_OFFER_LABELS[termRule.offer] });
  }
  if (priceMatchRule) {
    ongoingCandidates.push({ rule: priceMatchRule, label: DISCOUNT_OFFER_LABELS.price_match });
  }
  const ongoingBest = bestRate(base.recurringTasks.total, ongoingCandidates);
  const ongoingAddOnBest = bestRate(base.recurringAddOns.total, ongoingCandidates);
  const ongoingDiscount =
    (ongoingBest?.amountCents ?? 0) + (ongoingAddOnBest?.amountCents ?? 0);
  const ongoingSplitTask = ongoingBest
    ? splitDiscount(ongoingBest.amountCents, base.recurringTasks)
    : { taxableDiscountCents: 0, nontaxableDiscountCents: 0 };
  const ongoingSplitAddOn = ongoingAddOnBest
    ? splitDiscount(ongoingAddOnBest.amountCents, base.recurringAddOns)
    : { taxableDiscountCents: 0, nontaxableDiscountCents: 0 };
  const ongoingTaxableDiscount =
    ongoingSplitTask.taxableDiscountCents + ongoingSplitAddOn.taxableDiscountCents;
  const ongoingTaxable = Math.max(0, recurring.taxable - ongoingTaxableDiscount);
  const ongoingTax = Math.round((ongoingTaxable * taxRateBps) / 10000);
  result.recurringDiscountCents = ongoingDiscount;
  result.ongoingTaxableBaseCents = ongoingTaxable;
  result.ongoingTaxCents = ongoingTax;
  result.ongoingInvoiceTotalCents = recurringBase - ongoingDiscount + ongoingTax;
  if (!firstInvoice) {
    result.appliedDiscounts = [];
    result.appliedOfferLabels = [];
    result.taxableDiscountCents = 0;
    result.nontaxableDiscountCents = 0;
    const pushOngoing = (
      poolName: string,
      best: { rule: CommercialDiscountRule; label: string; amountCents: number } | null,
      pool: PoolAmounts,
    ) => {
      if (!best || best.amountCents <= 0) return;
      const split = splitDiscount(best.amountCents, pool);
      result.appliedDiscounts.push({
        offer: best.rule.offer,
        rateBps: best.rule.rateBps,
        scope: best.rule.scope,
        pool: poolName,
        baseCents: pool.total,
        taxableBaseCents: pool.taxable,
        nontaxableBaseCents: pool.nontaxable,
        amountCents: best.amountCents,
        taxableDiscountCents: split.taxableDiscountCents,
        nontaxableDiscountCents: split.nontaxableDiscountCents,
        label: best.label,
      });
      if (!result.appliedOfferLabels.includes(best.label)) {
        result.appliedOfferLabels.push(best.label);
      }
      result.taxableDiscountCents += split.taxableDiscountCents;
      result.nontaxableDiscountCents += split.nontaxableDiscountCents;
    };
    pushOngoing('recurring_tasks', ongoingBest, base.recurringTasks);
    pushOngoing('recurring_addons', ongoingAddOnBest, base.recurringAddOns);
    result.discountCents = ongoingDiscount;
    result.firstInvoiceDiscountCents = 0;
    result.firstInvoiceTaxableBaseCents = 0;
    result.firstInvoiceTotalCents = 0;
    result.taxCents = 0;
  }
  return result;
}
export function calculateCommercialMargin(input: {
  pricing: CommercialPricingResult;
  internalCost?: CommercialInternalCost;
}): CommercialMarginResult {
  const cost = input.internalCost ?? {};
  const revenue =
    input.pricing.ongoingInvoiceTotalCents > 0
      ? input.pricing.recurringBaseCents - input.pricing.recurringDiscountCents
      : input.pricing.firstInvoiceTotalCents;
  const netRevenueCents = Math.max(0, revenue);
  const missingInputs: string[] = [];
  const laborHours = Number(cost.laborHours);
  const hasLaborHours = Number.isFinite(laborHours) && laborHours > 0;
  if (!hasLaborHours) missingInputs.push('laborHours');
  const defaultLabor = Math.round(
    pricing.laborEconomics.ownerLaborTargetPerHour.value * 100,
  );
  const laborCostPerHourCents =
    int(cost.laborCostPerHourCents) > 0 ? int(cost.laborCostPerHourCents) : defaultLabor;
  const laborCents = hasLaborHours ? Math.round(laborHours * laborCostPerHourCents) : 0;
  const payrollBurdenCents = Math.round(
    (laborCents * int(cost.payrollBurdenBps, 0, 10000)) / 10000,
  );
  const workersCompCents = Math.round(
    (laborCents * int(cost.workersCompBps, 0, 10000)) / 10000,
  );
  const supplies = int(cost.suppliesCents);
  const equipment = int(cost.equipmentCents);
  const travel = int(cost.travelCents);
  const supervision = int(cost.supervisionCents);
  const qualityAllowance = Math.round(
    (netRevenueCents * int(cost.qualityAllowanceBps, 0, 10000)) / 10000,
  );
  const paymentProcessing = Math.round(
    (netRevenueCents * int(cost.paymentProcessingBps, 0, 10000)) / 10000,
  );
  const adminOverheadBps =
    cost.adminOverheadBps === undefined
      ? Math.round(pricing.commercialPricing.overheadRatePercent.value * 100)
      : int(cost.adminOverheadBps, 0, 10000);
  const adminOverhead = Math.round((netRevenueCents * adminOverheadBps) / 10000);
  const directCostCents =
    laborCents +
    payrollBurdenCents +
    workersCompCents +
    supplies +
    equipment +
    travel +
    supervision +
    qualityAllowance;
  const overheadCents = paymentProcessing + adminOverhead;
  const totalCostCents = directCostCents + overheadCents;
  const grossMarginBps =
    netRevenueCents > 0
      ? Math.round(((netRevenueCents - directCostCents - paymentProcessing) * 10000) / netRevenueCents)
      : 0;
  const operatingMarginBps =
    netRevenueCents > 0
      ? Math.round(((netRevenueCents - totalCostCents) * 10000) / netRevenueCents)
      : 0;
  const warnings: string[] = [];
  if (!hasLaborHours) warnings.push('cost_model_incomplete');
  if (grossMarginBps < 2500) warnings.push('gross_margin_below_review_threshold');
  if (operatingMarginBps < 1000) warnings.push('operating_margin_below_exceptional_approval');
  if (netRevenueCents - totalCostCents < 0) warnings.push('below_cost');
  return {
    complete: hasLaborHours,
    netRevenueCents,
    directCostCents,
    overheadCents,
    totalCostCents,
    grossMarginBps,
    operatingMarginBps,
    warnings,
    missingInputs,
  };
}

export function normalizeInternalCost(raw: unknown): CommercialInternalCost {
  if (!raw || typeof raw !== 'object') return {};
  const record = raw as Record<string, unknown>;
  const output: CommercialInternalCost = {};
  const numeric = [
    'laborHours',
    'laborCostPerHourCents',
    'payrollBurdenBps',
    'workersCompBps',
    'suppliesCents',
    'equipmentCents',
    'travelCents',
    'supervisionCents',
    'qualityAllowanceBps',
    'paymentProcessingBps',
    'adminOverheadBps',
  ] as const;
  for (const key of numeric) {
    if (record[key] !== undefined && record[key] !== null && record[key] !== '') {
      const value = Number(record[key]);
      if (Number.isFinite(value) && value >= 0) {
        (output as Record<string, number>)[key] = key === 'laborHours' ? value : Math.round(value);
      }
    }
  }
  return output;
}

export function normalizePriceMatch(raw: unknown): CommercialPriceMatchRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const id = text(record.id, 100);
  const competitorName = text(record.competitorName, 200);
  if (!competitorName) return null;
  return {
    id,
    competitorName,
    proposalDate: text(record.proposalDate, 10),
    scopeSummary: text(record.scopeSummary, 2000),
    frequency: text(record.frequency, 120),
    quotedAmountCents: int(record.quotedAmountCents),
    comparableAmountCents: int(record.comparableAmountCents),
    approvedRateBps: int(record.approvedRateBps, 0, 10000),
    approvedAmountCents: int(record.approvedAmountCents),
    notes: text(record.notes, 2000),
    status: record.status === 'approved' || record.status === 'rejected' ? record.status : 'draft',
    approvedByAdminUserId: text(record.approvedByAdminUserId, 100),
    approvedAt: text(record.approvedAt, 40),
  };
}
