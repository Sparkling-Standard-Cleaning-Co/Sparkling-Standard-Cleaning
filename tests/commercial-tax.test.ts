import { test } from 'node:test';
import assert from 'node:assert/strict';

import { calculateCommercialPricing, type CommercialDiscountRule } from '../src/lib/commercial/pricing.ts';
import {
  COMMERCIAL_TAX_REGISTRATION,
  commercialExemptionIsValid,
  resolveCommercialTaxDecision,
  resolveCommercialTaxJurisdiction,
  type CommercialTaxExemptionRecord,
} from '../src/lib/commercial/tax.ts';
import type { ProposalScope } from '../src/lib/commercial/service.ts';
import { floridaCountyTaxRates } from '../src/config/tax.ts';

function scope(overrides: Partial<ProposalScope> = {}): ProposalScope {
  return {
    locations: [
      {
        propertyId: 'prop_esco',
        name: 'Office',
        address: '1 Office Way, Pensacola, FL 32502',
        notes: '',
        areas: [
          {
            name: 'Offices',
            notes: '',
            tasks: [
              {
                name: 'Routine clean',
                frequency: 'weekly',
                monthlyCents: 80000,
                visitsPerMonth: 4,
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
    ...overrides,
  };
}

function rules(
  ...entries: Array<Partial<CommercialDiscountRule> & { offer: CommercialDiscountRule['offer'] }>
): CommercialDiscountRule[] {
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

function escambia(
  term: 'month_to_month' | 'six_month' | 'annual',
  discountRules: CommercialDiscountRule[],
  firstInvoice: boolean,
) {
  return calculateCommercialPricing({
    scope: scope(),
    serviceType: 'commercial',
    taxRateBps: 750,
    agreementTerm: term,
    agreementStartDate: '2026-12-01',
    agreementEndDate: term === 'six_month' ? '2027-06-01' : term === 'annual' ? '2027-12-01' : '',
    discountRules,
    firstInvoice,
    periodStart: firstInvoice ? '2026-12-01' : '2027-01-01',
  });
}

test('Escambia County acceptance totals match the approved commercial examples', () => {
  const monthFirst = escambia('month_to_month', rules({ offer: 'first_cleaning_10' }), true);
  assert.equal(monthFirst.firstInvoiceDiscountCents, 2000);
  assert.equal(monthFirst.taxCents, 5850);
  assert.equal(monthFirst.firstInvoiceTotalCents, 83850);

  const monthNext = escambia('month_to_month', rules({ offer: 'first_cleaning_10' }), false);
  assert.equal(monthNext.ongoingInvoiceTotalCents, 86000);

  const sixFirst = escambia(
    'six_month',
    rules({ offer: 'first_cleaning_10' }, { offer: 'six_month_5' }),
    true,
  );
  assert.equal(sixFirst.firstInvoiceDiscountCents, 5000);
  assert.equal(sixFirst.taxCents, 5625);
  assert.equal(sixFirst.firstInvoiceTotalCents, 80625);

  const sixNext = escambia('six_month', rules({ offer: 'six_month_5' }), false);
  assert.equal(sixNext.ongoingInvoiceTotalCents, 81700);

  const annualFirst = escambia(
    'annual',
    rules({ offer: 'first_cleaning_10' }, { offer: 'annual_7_5' }),
    true,
  );
  assert.equal(annualFirst.firstInvoiceDiscountCents, 6500);
  assert.equal(annualFirst.taxCents, 5513);
  assert.equal(annualFirst.firstInvoiceTotalCents, 79013);

  const annualNext = escambia('annual', rules({ offer: 'annual_7_5' }), false);
  assert.equal(annualNext.ongoingInvoiceTotalCents, 79550);

  const churchFirst = calculateCommercialPricing({
    scope: scope(),
    serviceType: 'church',
    taxRateBps: 750,
    agreementTerm: 'month_to_month',
    agreementStartDate: '2026-12-01',
    discountRules: rules({ offer: 'church_10' }),
    firstInvoice: true,
    periodStart: '2026-12-01',
  });
  assert.equal(churchFirst.firstInvoiceTotalCents, 77400);
  const churchNext = calculateCommercialPricing({
    scope: scope(),
    serviceType: 'church',
    taxRateBps: 750,
    agreementTerm: 'month_to_month',
    agreementStartDate: '2026-12-01',
    discountRules: rules({ offer: 'church_10' }),
    firstInvoice: false,
    periodStart: '2027-01-01',
  });
  assert.equal(churchNext.ongoingInvoiceTotalCents, 77400);
});

test('Santa Rosa County acceptance totals use the verified 7.0% combined rate', () => {
  const pricing = (term: 'month_to_month' | 'six_month' | 'annual', rulesList: CommercialDiscountRule[], firstInvoice: boolean) =>
    calculateCommercialPricing({
      scope: scope(),
      serviceType: 'commercial',
      taxRateBps: 700,
      agreementTerm: term,
      agreementStartDate: '2026-12-01',
      agreementEndDate: term === 'six_month' ? '2027-06-01' : term === 'annual' ? '2027-12-01' : '',
      discountRules: rulesList,
      firstInvoice,
      periodStart: firstInvoice ? '2026-12-01' : '2027-01-01',
    });

  assert.equal(pricing('month_to_month', rules({ offer: 'first_cleaning_10' }), true).firstInvoiceTotalCents, 83460);
  assert.equal(pricing('month_to_month', rules({ offer: 'first_cleaning_10' }), false).ongoingInvoiceTotalCents, 85600);
  assert.equal(pricing('six_month', rules({ offer: 'first_cleaning_10' }, { offer: 'six_month_5' }), true).firstInvoiceTotalCents, 80250);
  assert.equal(pricing('six_month', rules({ offer: 'six_month_5' }), false).ongoingInvoiceTotalCents, 81320);
  assert.equal(pricing('annual', rules({ offer: 'first_cleaning_10' }, { offer: 'annual_7_5' }), true).firstInvoiceTotalCents, 78645);
  assert.equal(pricing('annual', rules({ offer: 'annual_7_5' }), false).ongoingInvoiceTotalCents, 79180);
  assert.equal(
    calculateCommercialPricing({
      scope: scope(),
      serviceType: 'church',
      taxRateBps: 700,
      agreementTerm: 'month_to_month',
      agreementStartDate: '2026-12-01',
      discountRules: rules({ offer: 'church_10' }),
      firstInvoice: false,
      periodStart: '2027-01-01',
    }).ongoingInvoiceTotalCents,
    77040,
  );
});

test('mixed taxable and non-taxable lines tax only the nonresidential portion', () => {
  const mixedScope = scope({
    locations: [
      {
        propertyId: 'prop_mixed',
        name: 'Mixed use',
        address: '2 Mixed Way, Pensacola, FL 32502',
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
  });
  const result = calculateCommercialPricing({
    scope: mixedScope,
    serviceType: 'property_management',
    taxRateBps: 750,
    agreementTerm: 'month_to_month',
    agreementStartDate: '2026-12-01',
    discountRules: [],
    firstInvoice: true,
  });
  assert.equal(result.taxableSubtotalCents, 40000);
  assert.equal(result.nontaxableSubtotalCents, 40000);
  assert.equal(result.taxCents, 3000);
  assert.equal(result.firstInvoiceTotalCents, 83000);
});

test('exterior pressure washing is not taxable while exterior window cleaning is taxable', () => {
  const exteriorScope = scope({
    locations: [
      {
        propertyId: 'prop_ext',
        name: 'Exterior',
        address: '3 Exterior Way, Pensacola, FL 32502',
        notes: '',
        areas: [
          {
            name: 'Exterior services',
            notes: '',
            tasks: [
              {
                name: 'Pressure wash parking area',
                frequency: 'one-time',
                monthlyCents: 30000,
                visitsPerMonth: 1,
                taxClass: 'exterior_pressure_washing',
              },
              {
                name: 'Exterior windows',
                frequency: 'one-time',
                monthlyCents: 20000,
                visitsPerMonth: 1,
                taxClass: 'exterior_window_cleaning',
              },
            ],
          },
        ],
      },
    ],
  });
  const result = calculateCommercialPricing({
    scope: exteriorScope,
    serviceType: 'commercial',
    taxRateBps: 750,
    agreementTerm: 'month_to_month',
    agreementStartDate: '2026-12-01',
    discountRules: [],
    firstInvoice: true,
  });
  assert.equal(result.taxableSubtotalCents, 20000);
  assert.equal(result.taxCents, 1500);
  assert.equal(result.firstInvoiceTotalCents, 51500);
});

test('church discounts are not tax exemptions; a current DR-14 changes the result', () => {
  const exemption: CommercialTaxExemptionRecord = {
    id: 'taxex_test',
    certificateNumber: 'DR-14-TEST',
    status: 'verified',
    effectiveDate: '2026-01-01',
    expirationDate: '2027-12-31',
    documentReference: 'private/test.pdf',
    verifiedAt: '2026-12-01T12:00:00.000Z',
  };
  const taxable = resolveCommercialTaxDecision({
    serviceType: 'church',
    scope: scope(),
    address: { state: 'FL', county: 'Escambia', zip: '32502' },
    exemption: null,
    at: new Date('2026-12-03T12:00:00Z'),
  });
  assert.equal(taxable.treatment, 'taxable');
  assert.equal(taxable.rateBps, 750);

  const exempt = resolveCommercialTaxDecision({
    serviceType: 'church',
    scope: scope(),
    address: { state: 'FL', county: 'Escambia', zip: '32502' },
    exemption,
    at: new Date('2026-12-03T12:00:00Z'),
  });
  assert.equal(exempt.treatment, 'exempt');
  assert.equal(exempt.rateBps, 0);
  assert.equal(exempt.exemptionValid, true);

  const expired = { ...exemption, expirationDate: '2026-11-30' };
  assert.equal(commercialExemptionIsValid(expired, new Date('2026-12-03T12:00:00Z')), false);
  const expiredDecision = resolveCommercialTaxDecision({
    serviceType: 'church',
    scope: scope(),
    address: { state: 'FL', county: 'Escambia', zip: '32502' },
    exemption: expired,
    at: new Date('2026-12-03T12:00:00Z'),
  });
  assert.equal(expiredDecision.treatment, 'taxable');
});

test('an unresolved jurisdiction or tax class cannot be published without a documented owner override', () => {
  const ambiguous = resolveCommercialTaxDecision({
    serviceType: 'commercial',
    scope: scope(),
    address: { state: 'FL', county: '', zip: '32561' },
    at: new Date('2026-12-03T12:00:00Z'),
  });
  assert.equal(ambiguous.treatment, 'review_required');
  assert.equal(ambiguous.canPublish, false);

  const unresolvedClass = resolveCommercialTaxDecision({
    serviceType: 'property_management',
    scope: scope({
      locations: [
        {
          propertyId: 'prop_unknown',
          name: 'Unknown use',
          address: '4 Unknown Way, Pensacola, FL 32502',
          notes: '',
          areas: [
            {
              name: 'Cleaning',
              notes: '',
              tasks: [
                {
                  name: 'Clean',
                  frequency: 'monthly',
                  monthlyCents: 20000,
                  visitsPerMonth: 1,
                  taxClass: 'unresolved',
                },
              ],
            },
          ],
        },
      ],
    }),
    address: { state: 'FL', county: 'Escambia', zip: '32502' },
    at: new Date('2026-12-03T12:00:00Z'),
  });
  assert.equal(unresolvedClass.treatment, 'review_required');
  assert.equal(unresolvedClass.canPublish, false);

  const override = resolveCommercialTaxDecision({
    serviceType: 'commercial',
    scope: scope(),
    address: { state: 'FL', county: '', zip: '32561' },
    override: {
      zeroTax: true,
      reason: 'Owner documented a tax treatment confirmed by the companys tax adviser.',
      evidence: 'Private advisory reference 2026-12-03',
      approvedByAdminUserId: 'admin_owner',
      approvedAt: '2026-12-03T12:00:00.000Z',
    },
    at: new Date('2026-12-03T12:00:00Z'),
  });
  assert.equal(override.treatment, 'override_zero_tax');
  assert.equal(override.canPublish, true);
});

test('rates are effective-dated and fail closed after the verified period', () => {
  assert.equal(floridaCountyTaxRates['FL-Escambia']?.combinedRatePercent, 7.5);
  assert.equal(floridaCountyTaxRates['FL-Santa Rosa']?.combinedRatePercent, 7);

  const escambia2030 = resolveCommercialTaxJurisdiction(
    { state: 'FL', county: 'Escambia', zip: '32502' },
    new Date('2030-06-01T12:00:00Z'),
  );
  assert.equal(escambia2030.rate?.combinedRatePercent, 7.5);
  assert.equal(escambia2030.reviewReason, null);

  const santaRosa2032 = resolveCommercialTaxJurisdiction(
    { state: 'FL', county: 'Santa Rosa', zip: '32570' },
    new Date('2032-01-01T12:00:00Z'),
  );
  assert.equal(santaRosa2032.reviewReason, 'rate_not_verified_for_date');

  const escambia2039 = resolveCommercialTaxJurisdiction(
    { state: 'FL', county: 'Escambia', zip: '32502' },
    new Date('2039-01-01T12:00:00Z'),
  );
  assert.equal(escambia2039.reviewReason, 'rate_not_verified_for_date');
});

test('Alabama commercial tax is not assumed and registration status is not claimed', () => {
  const alabama = resolveCommercialTaxDecision({
    serviceType: 'commercial',
    scope: scope(),
    address: { state: 'AL', county: 'Baldwin', zip: '36526' },
    at: new Date('2026-12-03T12:00:00Z'),
  });
  assert.equal(alabama.treatment, 'review_required');
  assert.match(alabama.note, /Alabama/i);
  assert.equal(COMMERCIAL_TAX_REGISTRATION.status, 'owner_verification_required');
});
