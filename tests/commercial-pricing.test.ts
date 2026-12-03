import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  calculateCommercialMargin,
  calculateCommercialPricing,
  normalizeCommercialDiscountRules,
  type CommercialDiscountRule,
  type CommercialPricingInput,
} from '../src/lib/commercial/pricing.ts';
import type { ProposalScope } from '../src/lib/commercial/service.ts';

function scope(overrides: Partial<ProposalScope> = {}): ProposalScope {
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
              { name: 'Routine clean', frequency: 'weekly', monthlyCents: 80000, visitsPerMonth: 4 },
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
    ...overrides,
  };
}

function rules(...entries: Array<Partial<CommercialDiscountRule> & { offer: CommercialDiscountRule['offer'] }>): CommercialDiscountRule[] {
  return entries.map((entry) => ({
    rateBps:
      entry.offer === 'first_cleaning_10' || entry.offer === 'church_10'
        ? 1000
        : entry.offer === 'six_month_5'
          ? 500
          : entry.offer === 'annual_7_5'
            ? 750
            : 0,
    scope: entry.offer === 'first_cleaning_10' ? 'first_cleaning' : 'recurring_term',
    ...entry,
  }));
}

function pricing(overrides: Partial<CommercialPricingInput> = {}) {
  return calculateCommercialPricing({
    scope: scope(),
    serviceType: 'commercial',
    taxRateBps: 0,
    agreementTerm: 'month_to_month',
    agreementStartDate: '2026-12-01',
    agreementEndDate: '',
    discountRules: [],
    legacyDiscountCents: 0,
    firstInvoice: true,
    periodStart: '2026-12-01',
    ...overrides,
  });
}

test('first-cleaning 10% applies only to the first occurrence, not the whole invoice', () => {
  const result = pricing({
    discountRules: rules({ offer: 'first_cleaning_10' }),
  });
  // $800 monthly / 4 weekly visits = $200 first occurrence.
  assert.equal(result.firstCleaningBaseCents, 20000);
  assert.equal(result.firstInvoiceDiscountCents, 2000);
  assert.equal(result.ongoingInvoiceTotalCents, 80000);
});

test('six-month 5% transitions from first-cleaning 10% to recurring 5%', () => {
  const first = pricing({
    agreementTerm: 'six_month',
    agreementEndDate: '2027-06-01',
    discountRules: rules({ offer: 'first_cleaning_10' }, { offer: 'six_month_5' }),
    firstInvoice: true,
  });
  // First occurrence $200 at 10% = $20; remaining $600 at 5% = $30.
  assert.equal(first.firstInvoiceDiscountCents, 5000);
  assert.equal(first.discountCents, 5000);
  const ongoing = pricing({
    agreementTerm: 'six_month',
    agreementEndDate: '2027-06-01',
    discountRules: rules({ offer: 'first_cleaning_10' }, { offer: 'six_month_5' }),
    firstInvoice: false,
    periodStart: '2027-01-01',
  });
  assert.equal(ongoing.recurringDiscountCents, 4000);
  assert.equal(ongoing.appliedDiscounts[0]?.offer, 'six_month_5');
});

test('annual 7.5% beats six-month only when the annual term is selected', () => {
  const annual = pricing({
    agreementTerm: 'annual',
    agreementEndDate: '2027-12-01',
    discountRules: rules({ offer: 'annual_7_5' }),
    firstInvoice: false,
    periodStart: '2027-01-01',
  });
  assert.equal(annual.recurringDiscountCents, 6000);
  assert.equal(annual.ongoingInvoiceTotalCents, 74000);
});

test('church 10% wins over an annual agreement on the same charge', () => {
  const result = pricing({
    serviceType: 'church',
    agreementTerm: 'annual',
    agreementEndDate: '2027-12-01',
    discountRules: rules({ offer: 'church_10' }, { offer: 'annual_7_5' }),
    firstInvoice: false,
    periodStart: '2027-01-01',
  });
  assert.equal(result.recurringDiscountCents, 8000);
  assert.deepEqual(result.appliedOfferLabels, ['10% church cleaning']);
});

test('discounts do not apply to add-ons, one-time fees or travel', () => {
  const result = pricing({
    scope: scope({
      oneTimeCharges: [
        { label: 'Travel', amountCents: 5000, category: 'travel' },
        { label: 'Deep clean', amountCents: 30000, category: 'cleaning' },
      ],
      addOns: [{ label: 'Window cleaning', amountCents: 10000, recurring: true }],
    }),
    agreementTerm: 'six_month',
    agreementEndDate: '2027-06-01',
    discountRules: rules({ offer: 'six_month_5' }),
    firstInvoice: false,
    periodStart: '2027-01-01',
  });
  // Recurring tasks 80000 + recurring add-on 10000; 5% on both.
  assert.equal(result.recurringBaseCents, 90000);
  assert.equal(result.recurringDiscountCents, 4500);
  assert.equal(result.oneTimeBaseCents, 35000);
});

test('agreement discount stops after the term end', () => {
  const result = pricing({
    agreementTerm: 'six_month',
    agreementEndDate: '2027-06-01',
    discountRules: rules({ offer: 'six_month_5' }),
    firstInvoice: false,
    periodStart: '2027-07-01',
  });
  assert.equal(result.recurringDiscountCents, 0);
  assert.equal(result.ongoingInvoiceTotalCents, 80000);
});

test('an invoice starting on the term end date receives no agreement discount', () => {
  const result = pricing({
    agreementTerm: 'six_month',
    agreementEndDate: '2027-06-01',
    discountRules: rules({ offer: 'six_month_5' }),
    firstInvoice: false,
    periodStart: '2027-06-01',
  });
  assert.equal(result.recurringDiscountCents, 0);
});

test('tax is applied to the discounted taxable amount', () => {
  const result = pricing({
    taxRateBps: 750,
    agreementTerm: 'six_month',
    agreementEndDate: '2027-06-01',
    discountRules: rules({ offer: 'six_month_5' }),
    firstInvoice: false,
    periodStart: '2027-01-01',
  });
  assert.equal(result.ongoingTaxCents, Math.round((76000 * 750) / 10000));
  assert.equal(result.ongoingInvoiceTotalCents, 76000 + result.ongoingTaxCents);
});

test('legacy manual discount remains first-invoice-only', () => {
  const first = pricing({ legacyDiscountCents: 5000, discountRules: [] });
  assert.equal(first.firstInvoiceDiscountCents, 5000);
  assert.equal(first.legacyManualDiscount, true);
  const ongoing = pricing({
    legacyDiscountCents: 5000,
    discountRules: [],
    firstInvoice: false,
  });
  assert.equal(ongoing.firstInvoiceDiscountCents, 0);
  assert.equal(ongoing.ongoingInvoiceTotalCents, 80000);
});

test('named discount rates cannot be supplied by a client', () => {
  const normalized = normalizeCommercialDiscountRules(
    [{ offer: 'annual_7_5', rateBps: 5000 }],
    { serviceType: 'commercial', agreementTerm: 'annual' },
  );
  assert.equal(normalized[0]?.rateBps, 750);
});

test('mismatched agreement term fails closed', () => {
  assert.throws(
    () =>
      normalizeCommercialDiscountRules(
        [{ offer: 'annual_7_5' }],
        { serviceType: 'commercial', agreementTerm: 'six_month' },
      ),
    /discount_offer_requires_matching_agreement_term/,
  );
});

test('margin flags incomplete costs and below-target operating margin', () => {
  const result = pricing({
    agreementTerm: 'six_month',
    agreementEndDate: '2027-06-01',
    discountRules: rules({ offer: 'six_month_5' }),
    firstInvoice: false,
    periodStart: '2027-01-01',
  });
  const margin = calculateCommercialMargin({
    pricing: result,
    internalCost: {
      laborHours: 30,
      laborCostPerHourCents: 1800,
      payrollBurdenBps: 1200,
      workersCompBps: 500,
      suppliesCents: 3000,
      travelCents: 2000,
    },
  });
  assert.equal(margin.complete, true);
  assert.equal(margin.netRevenueCents, 76000);
  assert.ok(margin.warnings.includes('operating_margin_below_exceptional_approval'));
});
