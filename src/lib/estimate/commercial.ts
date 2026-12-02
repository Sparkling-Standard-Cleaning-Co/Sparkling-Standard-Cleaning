// Commercial / church facility pricing — evidence-based preliminary estimates
// (Initiative 6.1, 2026-10-25).
//
// Workloading follows the ISSA method: cleaning time = area ÷ production rate
// × 60, plus FIXTURE-based restroom time (3 minutes per fixture), breakroom
// detail and setup. This replaces the earlier 30-minutes-per-1,000-sqft model,
// which understated real work and confused per-restroom with per-fixture.
//
// Pricing uses a $60/hour provisional commercial rate (published local market
// range $50–75/hr) on top of the same $35/hour owner-labour target used by the
// residential engine, the shared $125 minimum job and $5 floor rounding.
//
// Tier A (≤ 3 labour hours) → single preliminary price.
// Tier B (≤ 8 labour hours) → preliminary range.
// Tier C (larger / specialty / high uncertainty) → custom scope review.
//
// All figures are NONBINDING preliminary estimates; final scope and price are
// confirmed personally. The church discount is applied after the minimum-job
// rule to the cleaning subtotal only (see church-discount.ts).
//
// The owner kill switch (`commercialTierConfig.numericEstimatesEnabled`) is
// enforced here and in facility-verify.ts: when false, no numeric facility
// price is produced for the customer, the request or the owner notification.

import type { Condition } from '../../config/pricing.ts';
import { pricing, resolveEstimatorCalibration, type PricingConfig } from '../../config/pricing.ts';
import { commercialTierConfig } from '../../config/estimators/commercial.ts';
import { calculateChurchDiscount, type ChurchDiscountResult } from './church-discount.ts';

export type FacilityType = 'office' | 'retail' | 'salon' | 'gym' | 'community' | 'church';
export type FacilityTraffic = 'low' | 'average' | 'high';
export type FlooringType = 'carpet' | 'hard' | 'mixed';

export interface FacilityWorkloadInput {
  cleanableSqft: number | null;
  /** TOTAL restroom fixtures (toilets + urinals + sinks), not room count. */
  restroomFixtures: number | null;
  breakroom: boolean;
  facilityType?: FacilityType;
  condition?: Condition;
  traffic?: FacilityTraffic;
  flooring?: FlooringType;
  firstClean?: boolean;
  specialty?: boolean;
}

export interface FacilityWorkload {
  productionRate: number;
  areaHours: number;
  fixtureHours: number;
  breakroomHours: number;
  setupHours: number;
  conditionFactor: number;
  trafficFactor: number;
  firstCleanFactor: number;
  flooringFactor: number;
  laborHours: number;
  tier: 'A' | 'B' | 'C';
  scopeReviewRequired: boolean;
  exclusions: string[];
}

const FACILITY_TYPES = new Set<FacilityType>(['office', 'retail', 'salon', 'gym', 'community', 'church']);

function finiteOrZero(value: number | null | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

export function calculateFacilityWorkload(input: FacilityWorkloadInput, config: PricingConfig = pricing): FacilityWorkload {
  const sqft = finiteOrZero(input.cleanableSqft);
  const fixtures = Math.min(40, finiteOrZero(input.restroomFixtures));
  const facilityType = FACILITY_TYPES.has(input.facilityType ?? 'office') ? (input.facilityType ?? 'office') : 'office';
  const condition = input.condition ?? 'average';
  const traffic = input.traffic ?? 'average';
  const flooring = input.flooring ?? 'mixed';

  const productionRates = config.commercialPricing.productionSqftPerHour as Record<string, { value: number }>;
  const productionRate = productionRates[facilityType]?.value ?? 4200;
  const areaHours = sqft > 0 ? sqft / productionRate : 0;
  const fixtureHours = (fixtures * config.commercialPricing.fixtureMinutes.value) / 60;
  const breakroomHours = input.breakroom ? config.commercialPricing.breakroomMinutes.value / 60 : 0;
  const setupHours = config.commercialPricing.setupMinutes.value / 60;

  const flooringFactor = flooring === 'carpet' ? 1.08 : flooring === 'mixed' ? 1.04 : 1;
  const conditionFactor = config.conditionFactors[condition].value;
  const trafficFactor = traffic === 'high' ? 1.15 : traffic === 'low' ? 0.95 : 1;
  const firstCleanFactor = input.firstClean ? config.commercialPricing.firstCleanFactor.value : 1;

  const laborHours =
    Math.round((areaHours + fixtureHours + breakroomHours + setupHours) * flooringFactor * conditionFactor * trafficFactor * firstCleanFactor * 100) / 100;

  const tier: 'A' | 'B' | 'C' =
    input.specialty || fixtures > 20 || laborHours > config.commercialPricing.tierBHours.value
      ? 'C'
      : laborHours > config.commercialPricing.tierAHours.value
        ? 'B'
        : 'A';

  return {
    productionRate,
    areaHours: Math.round(areaHours * 100) / 100,
    fixtureHours: Math.round(fixtureHours * 100) / 100,
    breakroomHours: Math.round(breakroomHours * 100) / 100,
    setupHours: Math.round(setupHours * 100) / 100,
    conditionFactor,
    trafficFactor,
    firstCleanFactor,
    flooringFactor,
    laborHours,
    tier,
    scopeReviewRequired: tier === 'C',
    exclusions: [
      'Specialty services (post-construction, floor stripping, biohazard, industrial kitchens) require a custom quote.',
      'Consumables and restocking are quoted separately unless agreed in writing.',
      'Travel is calculated from the confirmed destination; third-party costs and taxes are excluded.',
    ],
  };
}

export interface FacilityQuoteOptions {
  oneWayMiles?: number | null | undefined;
  church?: boolean | undefined;
  otherDiscountApplied?: boolean | undefined;
  /** Owner kill switch override for tests; defaults to the shared config. */
  numericEstimatesEnabled?: boolean | undefined;
  /** Test-only override for this engine calibration factor; production reads config. */
  globalFactorOverride?: number | undefined;
  /** Request-scoped pricing configuration (published snapshot). */
  pricingConfig?: PricingConfig | undefined;
}

export interface FacilityPrice {
  /** Cleaning subtotal after the minimum-job rule, before any discount. */
  cleaningSubtotal: number;
  /** Per-visit cleaning price. */
  perVisit: number;
  /** Tier B low/high band; null for Tier A. */
  range: { low: number; high: number } | null;
  /**
   * Customer-facing planning range for every priced facility estimate. Uses
   * the owner-configured range spread; it is not a negotiated or guaranteed
   * price. Tier C remains a personal scope review.
   */
  planningRange: { low: number; high: number } | null;
  /** Planning monthly range when the requested frequency has a known cadence. */
  planningMonthlyRange: { low: number; high: number } | null;
  /** Travel adjustment included in totals when a route is known. */
  travelAdjustment: number;
  travelIncluded: boolean;
  /** Per-visit total including travel. */
  total: number;
  monthly: number | null;
  visitsPerMonth: number | null;
  discount: ChurchDiscountResult | null;
  /** Commercial or church calibration factor applied to the cleaning subtotal. */
  globalFactor: number;
  /** Dollar effect of the calibration factor (negative = reduction). */
  globalAdjustment: number;
  tier: 'A' | 'B' | 'C';
  /** True when a numeric estimate can be shown (Tiers A/B and the owner switch on). */
  priced: boolean;
}

const VISITS_PER_MONTH: Record<string, number> = {
  daily: 21.7,
  weekly: 4.33,
  biweekly: 2.17,
  monthly: 1,
};

/** Travel uses the SAME shared economics as the residential engine. */
export function facilityTravelAdjustment(oneWayMiles: number | null | undefined, config: PricingConfig = pricing): number {
  if (!oneWayMiles || !Number.isFinite(oneWayMiles) || oneWayMiles <= 0) return 0;
  const included = config.travel.includedOneWayMiles.value;
  const extraMiles = Math.max(0, oneWayMiles - included) * 2;
  if (extraMiles <= 0) return 0;
  const perMileFuel = config.travel.fallbackGasPrice.value / config.travel.clientDefaults.mpg.value;
  const cost = extraMiles * (config.travel.perMileWearCost.value + perMileFuel);
  return Math.round(cost * 100) / 100;
}

function roundUpToStep(value: number, config: PricingConfig): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  const step = config.rounding.toNearest.value;
  return Math.ceil((value - 0.01) / step) * step;
}

function round2(value: number): number {
  return Math.round((value + 1e-9) * 100) / 100;
}

export function calculateFacilityPrice(
  workload: FacilityWorkload,
  frequency: string,
  options: FacilityQuoteOptions = {},
): FacilityPrice {
  const config = options.pricingConfig ?? pricing;
  const numericEnabled =
    options.numericEstimatesEnabled ?? commercialTierConfig.numericEstimatesEnabled;
  if (!numericEnabled) {
    return {
      cleaningSubtotal: 0,
      perVisit: 0,
      range: null,
      planningRange: null,
      planningMonthlyRange: null,
      travelAdjustment: 0,
      travelIncluded: false,
      total: 0,
      monthly: null,
      visitsPerMonth: null,
      discount: null,
      globalFactor: 1,
      globalAdjustment: 0,
      tier: workload.tier,
      priced: false,
    };
  }

  const rate = config.commercialPricing.grossRatePerHour.value;
  const rawCleaning = workload.laborHours * rate;
  const cleaningSubtotal = Math.max(config.minimumJob.value, roundUpToStep(rawCleaning, config));
  const church = options.church === true;
  const discount = church
    ? calculateChurchDiscount(cleaningSubtotal, { otherDiscountApplied: options.otherDiscountApplied === true, pricingConfig: config })
    : null;
  // The church discount is applied to the already-rounded cleaning subtotal and
  // is NOT rounded upward again; the full 10% benefit survives to the cent.
  const discountedSubtotal = discount?.applied ? discount.discountedSubtotal : cleaningSubtotal;
  const globalFactor = resolveEstimatorCalibration(church ? 'church' : 'commercial', options.globalFactorOverride, config);
  const adjustedService = round2(discountedSubtotal * globalFactor);
  const globalAdjustment = round2(adjustedService - discountedSubtotal);
  const perVisitCore = adjustedService;
  const travelAdjustment = round2(facilityTravelAdjustment(options.oneWayMiles ?? null, config));
  const total = round2(perVisitCore + travelAdjustment);

  const spread = config.commercialPricing.rangeSpreadPercent.value / 100;
  const priced = workload.tier !== 'C';
  // The low end of a planning range never undercuts the owner's minimum job
  // floor when the calculated per-visit total is already at or above it.
  const planningFloor = total >= config.minimumJob.value ? config.minimumJob.value : total;
  const planningRange = priced
    ? {
        low: Math.max(round2(total * (1 - spread)), planningFloor),
        high: round2(total * (1 + spread)),
      }
    : null;
  // The Tier B band remains available to the existing server verification and
  // historical callers. The customer-facing planning range applies to every
  // priced facility estimate.
  const range = workload.tier === 'B' ? planningRange : null;

  const visitsPerMonth = VISITS_PER_MONTH[frequency] ?? null;
  return {
    cleaningSubtotal,
    perVisit: perVisitCore,
    range,
    planningRange,
    planningMonthlyRange:
      planningRange && visitsPerMonth
        ? {
            low: round2(planningRange.low * visitsPerMonth),
            high: round2(planningRange.high * visitsPerMonth),
          }
        : null,
    travelAdjustment,
    travelIncluded: travelAdjustment > 0,
    total,
    monthly: visitsPerMonth ? round2(total * visitsPerMonth) : null,
    visitsPerMonth,
    discount,
    globalFactor,
    globalAdjustment,
    tier: workload.tier,
    priced,
  };
}

export interface ChurchEstimateInput extends FacilityWorkloadInput {
  frequency?: string;
  oneWayMiles?: number | null;
  otherDiscountApplied?: boolean;
  numericEstimatesEnabled?: boolean | undefined;
  globalFactorOverride?: number | undefined;
  pricingConfig?: PricingConfig | undefined;
}

export interface ChurchEstimateSummary {
  workload: FacilityWorkload;
  price: FacilityPrice;
}

/** Church estimate = facility workload + owner-directed 10% discount. */
export function calculateChurchEstimate(input: ChurchEstimateInput): ChurchEstimateSummary {
  const workload = calculateFacilityWorkload({ ...input, facilityType: 'church' }, input.pricingConfig);
  return {
    workload,
    price: calculateFacilityPrice(workload, input.frequency ?? 'weekly', {
      church: true,
      oneWayMiles: input.oneWayMiles,
      otherDiscountApplied: input.otherDiscountApplied,
      numericEstimatesEnabled: input.numericEstimatesEnabled,
      globalFactorOverride: input.globalFactorOverride,
      pricingConfig: input.pricingConfig,
    }),
  };
}
