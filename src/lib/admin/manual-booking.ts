// Admin manual estimate and one-time booking creator (BOOK-09).
//
// This module is the single server-side path for an owner-created booking. It
// deliberately reuses the SAME calculators, pricing snapshot, availability
// engine, document gate and D1 tables as the public estimator. It never trusts
// a browser-supplied price, and a manual job is never confirmed unless the
// document gate, resource availability and provider calendar write all succeed.

import { bookingConfig, validResourceIds } from '../../config/booking.ts';
import { zipReference } from '../../config/geography.ts';
import type { PricingConfig } from '../../config/pricing.ts';
import type { D1Database, D1PreparedStatement } from './d1.ts';
import { AdminAuthError, audit, type AdminActor } from './operations.ts';
import { markBookingCommitment } from '../booking/commitments.ts';
import { zonedTimeToUtc } from '../booking/time.ts';
import { requestPricingConfig } from '../pricing/server.ts';
import { activeEntitlementForCustomer, FRIENDS15_CODE } from '../promotions/entitlements.ts';
import { evaluatePromotionForQuote } from '../promotions/service.ts';
import { calculateEstimate, type EstimateContext } from '../estimate/calculate.ts';
import {
  calculateFacilityPrice,
  calculateFacilityWorkload,
  type FacilityTraffic,
  type FacilityType,
  type FlooringType,
} from '../estimate/commercial.ts';
import { selectInstantAmount } from '../estimate/quote.ts';
import { scheduledMinutesForCrew } from '../booking/crew.ts';
import { validateEstimateInput } from '../estimate/validation.ts';
import type {
  Condition,
  EstimateInputDraft,
  Frequency,
  LastProfessionalClean,
  PricingBreakdown,
  PropertyType,
  PetSituation,
} from '../estimate/types.ts';
import { evaluateDocumentGate } from '../documents/service.ts';
import { queueReviewForAppointment } from '../reviews/service.ts';
import { availabilityForDate, type BookingEnv } from '../booking/service.ts';
import {
  calendarEnvForBranchWithDb,
  createCalendarEvent,
  deleteCalendarEvent,
  findCalendarEventByReference,
  getCalendarEvent,
  updateCalendarEvent,
} from '../booking/google-calendar.ts';
import { loadStaffResources } from '../booking/resources.ts';
import { resolveAddress, type GeocodeEnv } from '../location/server-geocode.ts';
import {
  configuredReferenceGasPrice,
  gulfCoastGasPrice,
  isUsableLatLng,
  resolveRoute,
  type RoutingEnv,
} from '../travel/server-routing.ts';
import { branchTravelOrigin, branchTravelPolicy } from '../branches/operations.ts';

export type ManualEngine = 'residential' | 'str' | 'commercial' | 'church';

export interface ManualFacilityInput {
  cleanableSqft?: number | undefined;
  restroomFixtures?: number | undefined;
  breakroom?: boolean | undefined;
  facilityType?: FacilityType | undefined;
  condition?: Condition | undefined;
  traffic?: FacilityTraffic | undefined;
  flooring?: FlooringType | undefined;
  firstClean?: boolean | undefined;
  specialty?: boolean | undefined;
  frequency?: 'daily' | 'weekly' | 'biweekly' | 'monthly' | 'one_time' | undefined;
  otherDiscountApplied?: boolean | undefined;
}

export interface ManualEstimateInput {
  engine: ManualEngine;
  serviceType?: 'standard' | 'deep' | 'move_in_out' | 'str_turnover' | 'move_out' | 'move_in' | undefined;
  serviceLabel?: string | undefined;
  propertyType?: PropertyType | undefined;
  squareFeet?: number | undefined;
  bedrooms?: number | undefined;
  fullBaths?: number | undefined;
  halfBaths?: number | undefined;
  beds?: number | undefined;
  frequency?: Frequency | undefined;
  condition?: Condition | undefined;
  lastClean?: LastProfessionalClean | undefined;
  addonIds?: string[] | undefined;
  pets?: PetSituation | undefined;
  supportiveEligible?: boolean | undefined;
  promotionCode?: string | undefined;
  crewSize?: number | undefined;
  pricingMethod?: 'estimated' | 'custom' | undefined;
  customPrice?: number | undefined;
  discountType?: 'none' | 'percent' | 'fixed' | undefined;
  discountValue?: number | undefined;
  discountReason?: string | undefined;
  facility?: ManualFacilityInput | undefined;
}

export interface ManualQuoteTravel {
  oneWayMiles: number | null;
  durationMinutes: number | null;
  verified: boolean;
  provider: string;
  method: 'route' | 'straight_line_estimate' | 'zone' | 'none';
  destinationSource: 'property' | 'address_geocode' | 'zip_centroid' | 'none';
}

export interface ManualQuote {
  engine: ManualEngine;
  status: 'priced' | 'custom_confirmation_required' | 'pricing_disabled' | 'invalid';
  totalCents: number | null;
  range: { low: number; high: number } | null;
  laborHours: number | null;
  durationMinutes: number | null;
  breakdown: PricingBreakdown | null;
  cleaningSubtotalCents: number | null;
  travelAdjustmentCents: number | null;
  extrasSubtotalCents: number | null;
  discountAmountCents: number | null;
  discountLabel: string | null;
  ongoingPerVisitCents: number | null;
  ongoingFrequency: string | null;
  crewSize: number | null;
  ongoingLaborHours: number | null;
  ongoingDurationMinutes: number | null;
  tier: 'A' | 'B' | 'C' | null;
  pricingVersion: string;
  serviceCode: string;
  travel: ManualQuoteTravel;
  message: string | null;
  entitlement: { code: string; percent: number; discountCents: number; label: string } | null;
  fields: Record<string, string>;
  documentsRequired: Array<{ templateId: string; title: string; stage: string }>;
}

export interface ManualBookingContext {
  customerId: string;
  propertyId: string;
  branchId: string | null;
  customerName: string;
  customerEmail: string;
  propertyLabel: string;
  propertyAddress: string;
  property: Record<string, unknown>;
}

export interface ManualBookingEnv extends BookingEnv, GeocodeEnv, RoutingEnv {
  DB?: D1Database;
}

export interface ManualBookingDependencies {
  quote: typeof quoteManualBooking;
  availability: typeof availabilityForDate;
  findEvent: typeof findCalendarEventByReference;
  getEvent: typeof getCalendarEvent;
  createEvent: typeof createCalendarEvent;
  updateEvent: typeof updateCalendarEvent;
  deleteEvent: typeof deleteCalendarEvent;
}

const MAX_REFERENCE = 120;

function now(): string {
  return new Date().toISOString();
}

function text(value: unknown, max = 300): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function numberOrUndefined(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function flag(value: unknown): boolean {
  return value === true || value === 1 || value === '1' || value === 'yes';
}

function cents(amount: number | null | undefined): number | null {
  return amount === null || amount === undefined ? null : Math.round(amount * 100);
}

function serviceCodeForEngine(engine: ManualEngine, serviceType: string): string {
  if (engine === 'commercial') return 'commercial-cleaning';
  if (engine === 'church') return 'church-cleaning';
  if (serviceType === 'move_out' || serviceType === 'move_in') return 'move_in_out';
  return serviceType;
}

function normalizedAddons(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((entry): entry is string => typeof entry === 'string').map((entry) => entry.trim()).filter(Boolean))].slice(0, 30);
}

function engineIsFacility(engine: ManualEngine): boolean {
  return engine === 'commercial' || engine === 'church';
}

export function normalizeInput(raw: Record<string, unknown>): ManualEstimateInput {
  const engine = text(raw.engine, 20) as ManualEngine;
  if (!['residential', 'str', 'commercial', 'church'].includes(engine)) {
    throw new AdminAuthError(400, 'manual_engine_invalid');
  }
  const facilityRaw = (raw.facility ?? {}) as Record<string, unknown>;
  return {
    engine,
    serviceType: text(raw.serviceType, 20) as ManualEstimateInput['serviceType'] || (engine === 'str' ? 'str_turnover' : 'standard'),
    serviceLabel: text(raw.serviceLabel, 120),
    propertyType: text(raw.propertyType, 20) as PropertyType,
    squareFeet: numberOrUndefined(raw.squareFeet),
    bedrooms: numberOrUndefined(raw.bedrooms),
    fullBaths: numberOrUndefined(raw.fullBaths),
    halfBaths: numberOrUndefined(raw.halfBaths),
    beds: numberOrUndefined(raw.beds),
    frequency: text(raw.frequency, 20) as Frequency,
    condition: text(raw.condition, 30) as Condition,
    lastClean: text(raw.lastClean, 40) as LastProfessionalClean,
    addonIds: normalizedAddons(raw.addonIds),
    pets: text(raw.pets, 30) as PetSituation,
    supportiveEligible: flag(raw.supportiveEligible),
    promotionCode: text(raw.promotionCode, 40),
    crewSize: numberOrUndefined(raw.crewSize),
    pricingMethod: raw.pricingMethod === 'custom' ? 'custom' : 'estimated',
    customPrice: numberOrUndefined(raw.customPrice),
    discountType: raw.discountType === 'percent' || raw.discountType === 'fixed' ? raw.discountType : 'none',
    discountValue: numberOrUndefined(raw.discountValue),
    discountReason: text(raw.discountReason, 300),
    facility: {
      cleanableSqft: numberOrUndefined(facilityRaw.cleanableSqft),
      restroomFixtures: numberOrUndefined(facilityRaw.restroomFixtures),
      breakroom: flag(facilityRaw.breakroom),
      facilityType: text(facilityRaw.facilityType, 30) as FacilityType,
      condition: (text(facilityRaw.condition, 30) || 'average') as Condition,
      traffic: (text(facilityRaw.traffic, 20) || 'average') as FacilityTraffic,
      flooring: (text(facilityRaw.flooring, 20) || 'mixed') as FlooringType,
      firstClean: flag(facilityRaw.firstClean),
      specialty: flag(facilityRaw.specialty),
      frequency: (text(facilityRaw.frequency, 20) || 'weekly') as ManualFacilityInput['frequency'],
      otherDiscountApplied: flag(facilityRaw.otherDiscountApplied),
    },
  };
}

async function scopedCustomerProperty(
  db: D1Database,
  actor: AdminActor,
  customerId: string,
  propertyId: string,
): Promise<ManualBookingContext> {
  const customerScope = actor.role === 'owner' ? { sql: '', bind: [] as unknown[] } : actor.branchId
    ? { sql: ' AND c.primary_branch_id = ?', bind: [actor.branchId] }
    : { sql: ' AND 1 = 0', bind: [] as unknown[] };
  const row = await db
    .prepare(
      `SELECT c.id AS customer_id, c.primary_branch_id, c.first_name, c.last_name, c.company_name,
              p.*
       FROM customers c
       JOIN properties p ON p.customer_id = c.id AND p.status = 'active'
       WHERE c.id = ? AND p.id = ? ${customerScope.sql} LIMIT 1`,
    )
    .bind(customerId, propertyId, ...customerScope.bind)
    .first<Record<string, unknown>>();
  if (!row) throw new AdminAuthError(404, 'customer_property_not_found');
  const contact = await db
    .prepare("SELECT value FROM customer_contacts WHERE customer_id = ? AND kind = 'email' ORDER BY is_primary DESC LIMIT 1")
    .bind(customerId)
    .first<{ value: string }>();
  const propertyAddress = [row.line1, row.line2, row.city, row.state, row.postal_code]
    .filter((value) => typeof value === 'string' && value.trim().length > 0)
    .join(', ');
  return {
    customerId,
    propertyId,
    branchId: (row.primary_branch_id as string | null) ?? actor.branchId,
    customerName: [row.first_name, row.last_name].filter(Boolean).join(' ').trim() || String(row.company_name ?? ''),
    customerEmail: contact?.value ?? '',
    propertyLabel: String(row.label ?? 'Service property'),
    propertyAddress,
    property: row,
  };
}

function savedPropertyCoordinates(property: Record<string, unknown>): { lat: number; lng: number } | null {
  const rawLat = property.latitude;
  const rawLng = property.longitude;
  if (rawLat === null || rawLat === undefined || rawLng === null || rawLng === undefined) return null;
  if (typeof rawLat === 'string' && rawLat.trim() === '') return null;
  if (typeof rawLng === 'string' && rawLng.trim() === '') return null;
  const lat = Number(rawLat);
  const lng = Number(rawLng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const coordinates = { lat, lng };
  return isUsableLatLng(coordinates) ? coordinates : null;
}

export type EstimateDestination = { lat: number; lng: number; source: ManualQuoteTravel['destinationSource'] } | null;

/** Resolves a saved property or a typed address to a routable destination. */
export async function addressDestination(
  env: ManualBookingEnv,
  property: Record<string, unknown>,
): Promise<EstimateDestination> {
  const saved = savedPropertyCoordinates(property);
  if (saved) return { ...saved, source: 'property' };
  const address = [property.line1, property.line2, property.city, property.state, property.postal_code]
    .filter((value) => typeof value === 'string' && value.trim().length >= 2)
    .join(', ');
  if (text(property.line1, 200).length >= 5) {
    const resolved = await resolveAddress(env, address).catch(() => null);
    if (resolved) return { lat: resolved.lat, lng: resolved.lng, source: 'address_geocode' };
  }
  const zip = String(property.postal_code ?? '').match(/^(\d{5})/)?.[1];
  const reference = zip ? zipReference[zip] : null;
  if (reference) return { lat: reference.lat, lng: reference.lng, source: 'zip_centroid' };
  return null;
}

async function propertyDestination(
  env: ManualBookingEnv,
  property: Record<string, unknown>,
): Promise<EstimateDestination> {
  return addressDestination(env, property);
}

async function travelFor(
  env: ManualBookingEnv,
  db: D1Database,
  branchId: string,
  destination: { lat: number; lng: number; source: ManualQuoteTravel['destinationSource'] } | null,
): Promise<{ travel: ManualQuoteTravel; routed: EstimateContext['travel']['routed'] }> {
  const fallback: ManualQuoteTravel = {
    oneWayMiles: null,
    durationMinutes: null,
    verified: false,
    provider: 'none',
    method: destination ? 'zone' : 'none',
    destinationSource: destination?.source ?? 'none',
  };
  if (!destination) return { travel: fallback, routed: undefined };
  const origin = (await branchTravelOrigin(db, branchId, env)).origin;
  if (!origin) return { travel: fallback, routed: undefined };
  const route = await resolveRoute(env, origin, destination).catch(() => null);
  if (!route) return { travel: fallback, routed: undefined };
  if (route.method !== 'route' || route.verified !== true) {
    return {
      travel: {
        ...fallback,
        provider: route.provider,
        destinationSource: destination.source,
      },
      routed: undefined,
    };
  }
  const gas = await gulfCoastGasPrice(
    env.EIA_API_KEY?.trim(),
    configuredReferenceGasPrice(env),
  ).catch(() => ({ gasPrice: configuredReferenceGasPrice(env), gasPriceSource: 'configured_reference' as const }));
  return {
    travel: {
      oneWayMiles: Math.round(route.oneWayMiles * 10) / 10,
      durationMinutes: route.durationMinutes === null ? null : Math.round(route.durationMinutes),
      verified: route.verified,
      provider: route.provider,
      method: route.method,
      destinationSource: destination.source,
    },
    routed: {
      oneWayMiles: route.oneWayMiles,
      durationMinutes: route.durationMinutes,
      gasPrice: gas.gasPrice,
      gasPriceSource: gas.gasPriceSource,
      provider: route.provider,
      method: route.method,
      verified: route.verified,
    },
  };
}

function estimateContext(
  config: PricingConfig,
  routed: EstimateContext['travel']['routed'],
  promotionCode: string,
  travelPolicy?: Awaited<ReturnType<typeof branchTravelPolicy>>,
): EstimateContext {
  return {
    pricingConfig: config,
    travel: {
      ...(routed ? { routed } : {}),
      includedOneWayMiles: config.travel.includedOneWayMiles.value,
      mpg: config.travel.clientDefaults.mpg.value,
      wearPerMile: config.travel.perMileWearCost.value,
      referenceGasPrice: config.travel.fallbackGasPrice.value,
      zoneAdjustments: {
        core: config.travel.zoneAdjustments.core.value,
        surrounding: config.travel.zoneAdjustments.surrounding.value,
      },
      maxInstantDistanceMiles: config.travel.clientDefaults.maxInstantDistanceMiles.value,
      ...(travelPolicy
        ? {
            travelEnforcementMode: travelPolicy.mode,
            travelWarningMiles: travelPolicy.warningMiles,
            travelCriticalMiles: travelPolicy.criticalMiles,
            ...(travelPolicy.mode === 'block' && travelPolicy.limitMiles > 0
              ? { maxOneWayMiles: travelPolicy.limitMiles }
              : {}),
          }
        : {}),
      maxDrivingMinutes: config.drivingPolicy.maxDrivingMinutes.value,
      reviewBandMinutes: config.drivingPolicy.reviewBandMinutes.value,
    },
    promotions: {
      claimedCampaignCode: promotionCode.trim() || null,
    },
  };
}

function residentialDraft(input: ManualEstimateInput, property: Record<string, unknown>): EstimateInputDraft {
  const propertyType = input.propertyType || (text(property.property_type, 20) as PropertyType) || 'house';
  return {
    serviceType: input.serviceType === 'move_out' || input.serviceType === 'move_in'
      ? 'move_in_out'
      : input.serviceType ?? (input.engine === 'str' ? 'str_turnover' : 'standard'),
    propertyType,
    squareFeet: input.squareFeet ?? numberOrUndefined(property.square_feet),
    bedrooms: input.bedrooms ?? numberOrUndefined(property.bedrooms),
    fullBaths: input.fullBaths ?? numberOrUndefined(property.full_baths),
    halfBaths: input.halfBaths ?? numberOrUndefined(property.half_baths),
    beds: input.beds ?? numberOrUndefined(property.beds),
    frequency: input.frequency ?? (input.engine === 'str' ? 'one_time' : 'one_time'),
    condition: input.condition ?? 'maintained',
    lastClean: input.lastClean ?? 'within_month',
    addonIds: input.addonIds ?? [],
    zip: text(property.postal_code, 12),
    pets: input.pets ?? ((text(property.pets, 30) as PetSituation) || 'none'),
    supportiveEligible: input.supportiveEligible === true,
  };
}

function snapshotFields(
  input: ManualEstimateInput,
  context: ManualBookingContext,
  quote: Omit<ManualQuote, 'fields' | 'documentsRequired'>,
): Record<string, string> {
  const fields: Record<string, string> = {
    request_type: 'reservation_request',
    booking_source: 'admin_manual',
    service_type: input.serviceType === 'move_out' || input.serviceType === 'move_in'
      ? 'move_in_out'
      : input.serviceType ?? (input.engine === 'str' ? 'str_turnover' : 'standard'),
    service_address: text(context.property.line1, 200),
    ...(input.serviceLabel ? { service_label: input.serviceLabel } : {}),
    address_city: text(context.property.city, 120),
    address_state: text(context.property.state, 20),
    zip: text(context.property.postal_code, 12),
    property_id: context.propertyId,
    customer_id: context.customerId,
    quote_reference: '',
    quote_config_version: quote.pricingVersion,
    quote_status: quote.status,
    admin_engine: input.engine,
    preferred_date: '',
    preferred_time: '',
  };
  if (input.engine === 'residential' || input.engine === 'str') {
    fields.property_type = String(input.propertyType ?? context.property.property_type ?? '');
    fields.square_feet = String(input.squareFeet ?? context.property.square_feet ?? '');
    fields.bedrooms = String(input.bedrooms ?? context.property.bedrooms ?? '');
    fields.full_baths = String(input.fullBaths ?? context.property.full_baths ?? '');
    fields.half_baths = String(input.halfBaths ?? context.property.half_baths ?? '');
    fields.beds = String(input.beds ?? context.property.beds ?? '');
    fields.frequency = String(input.frequency ?? 'one_time');
    fields.condition = String(input.condition ?? 'maintained');
    fields.last_cleaned = String(input.lastClean ?? 'within_month');
    fields.addon_ids = (input.addonIds ?? []).join(',');
    fields.pets = String(input.pets ?? context.property.pets ?? 'none');
    if (input.supportiveEligible) fields.supportive_eligible = 'yes';
    if (input.promotionCode) fields.promotion_code = input.promotionCode;
  } else {
    const facility = input.facility ?? {};
    fields.facility_type = String(facility.facilityType ?? (input.engine === 'church' ? 'church' : 'office'));
    fields.cleanable_sqft = String(facility.cleanableSqft ?? '');
    fields.restroom_fixtures = String(facility.restroomFixtures ?? '');
    fields.breakroom = facility.breakroom ? 'breakroom' : 'none';
    fields.condition = String(facility.condition ?? 'average');
    fields.traffic = String(facility.traffic ?? 'average');
    fields.flooring = String(facility.flooring ?? 'mixed');
    fields.first_clean = facility.firstClean ? 'yes' : 'no';
    fields.specialty_services = facility.specialty ? 'yes' : '';
    fields.frequency = String(facility.frequency ?? 'weekly');
  }
  if (quote.totalCents !== null) fields.quoted_price = (quote.totalCents / 100).toFixed(2);
  if (input.pricingMethod === 'custom') {
    fields.pricing_method = 'custom';
    fields.custom_price = Number(input.customPrice ?? 0).toFixed(2);
  } else {
    fields.pricing_method = 'estimated';
  }
  if (input.discountType && input.discountType !== 'none' && Number(input.discountValue ?? 0) > 0) {
    fields.admin_discount_type = input.discountType;
    fields.admin_discount_value = String(input.discountValue);
    if (input.discountReason) fields.admin_discount_reason = input.discountReason;
    if (quote.discountAmountCents) fields.admin_discount_cents = String(quote.discountAmountCents);
  }
  if (quote.totalCents !== null) fields.admin_agreed_price = (quote.totalCents / 100).toFixed(2);
  if (quote.laborHours !== null) fields.labor_hours = String(quote.laborHours);
  if (quote.ongoingPerVisitCents !== null) fields.ongoing_price_per_visit = (quote.ongoingPerVisitCents / 100).toFixed(2);
  if (quote.travel.oneWayMiles !== null) fields.travel_one_way_miles = String(quote.travel.oneWayMiles);
  return fields;
}

async function documentRequirements(
  db: D1Database,
  input: ManualEstimateInput,
  context: ManualBookingContext,
  reference: string,
): Promise<ManualQuote['documentsRequired']> {
  const gate = await evaluateDocumentGate(
    db,
    {
      subjectType: 'customer',
      customerId: context.customerId,
      propertyId: context.propertyId,
      serviceCode: serviceCodeForEngine(input.engine, input.serviceType ?? 'standard'),
      frequency: input.engine === 'residential' ? input.frequency ?? 'one_time' : input.facility?.frequency ?? input.frequency ?? '',
      bookingReference: reference,
      accessAuthorization: false,
      customerProducts: false,
    },
    'before_confirmation',
  );
  return gate.missing.map((item) => ({ templateId: item.templateId, title: item.title, stage: item.stage }));
}

/**
 * Produces an itemized manual quote using the active published pricing. No
 * booking, hold, invoice, email or calendar event is created here.
 */
interface PriceContext {
  branchId: string;
  customerId?: string;
  propertyId?: string;
  reference: string;
  serviceDate?: string;
}

/**
 * Shared server-side pricing for an owner-created estimate. Manual bookings and
 * Quick Estimates both call this function, so the four engines, promotion
 * rules, travel economics and service history rules can never diverge.
 */
export function scheduledOnSiteMinutes(laborHours: number, crewSize: number): number {
  return scheduledMinutesForCrew(laborHours, crewSize, {
    minimumJobMinutes: bookingConfig.minimumJobMinutes,
    maximumJobMinutes: bookingConfig.maximumJobMinutes,
    efficiency: bookingConfig.crewEfficiency,
    slotMinutes: bookingConfig.slotMinutes,
  });
}

export async function priceEstimateInput(
  env: ManualBookingEnv,
  db: D1Database,
  input: ManualEstimateInput,
  destination: Awaited<ReturnType<typeof propertyDestination>>,
  priceContext: PriceContext,
  property: Record<string, unknown> = {},
): Promise<Omit<ManualQuote, 'fields' | 'documentsRequired'>> {
  const customPricing = input.pricingMethod === 'custom';
  const entitlement = !customPricing &&
    input.engine === 'residential' &&
    ['standard', 'deep'].includes(input.serviceType ?? '') &&
    priceContext.customerId
    ? await activeEntitlementForCustomer(db, priceContext.customerId, FRIENDS15_CODE)
    : null;
  const config = await requestPricingConfig(db, priceContext.branchId ?? undefined);
  const { travel, routed } = await travelFor(env, db, priceContext.branchId, destination);
  const reference = priceContext.reference;
  const serviceCode = serviceCodeForEngine(input.engine, input.serviceType ?? 'standard');
  const base = {
    engine: input.engine,
    serviceCode,
    travel,
    pricingVersion: engineIsFacility(input.engine)
      ? config.commercialPricing.configVersion.value
      : config.instantQuote.configVersion.value,
    documentsRequired: [] as ManualQuote['documentsRequired'],
  };

  if (engineIsFacility(input.engine)) {
    const facility = input.facility ?? {};
    if (!facility.cleanableSqft || facility.cleanableSqft <= 0) {
      throw new AdminAuthError(400, 'manual_cleanable_sqft_required');
    }
    const workload = calculateFacilityWorkload(
      {
        cleanableSqft: facility.cleanableSqft,
        restroomFixtures: facility.restroomFixtures ?? 0,
        breakroom: facility.breakroom === true,
        facilityType: input.engine === 'church' ? 'church' : facility.facilityType ?? 'office',
        condition: facility.condition ?? 'average',
        traffic: facility.traffic ?? 'average',
        flooring: facility.flooring ?? 'mixed',
        firstClean: facility.firstClean === true,
        specialty: facility.specialty === true,
      },
      config,
    );
    const price = calculateFacilityPrice(workload, facility.frequency ?? 'weekly', {
      oneWayMiles: travel.oneWayMiles,
      church: input.engine === 'church',
      otherDiscountApplied: facility.otherDiscountApplied === true,
      pricingConfig: config,
    });
    const priced = price.priced && Number.isFinite(price.total);
    const totalCents = priced ? cents(price.total) : null;
    return {
      ...base,
      status: priced ? 'priced' as const : 'custom_confirmation_required' as const,
      totalCents,
      range: priced ? price.range : null,
      laborHours: workload.laborHours,
      durationMinutes: workload.laborHours > 0
        ? Math.min(bookingConfig.maximumJobMinutes, Math.max(bookingConfig.minimumJobMinutes, Math.ceil((workload.laborHours * 60) / bookingConfig.defaultCrewSize)))
        : null,
      breakdown: null,
      cleaningSubtotalCents: priced ? cents(price.cleaningSubtotal) : null,
      travelAdjustmentCents: priced ? cents(price.travelAdjustment) : null,
      extrasSubtotalCents: null,
      discountAmountCents: price.discount?.applied ? cents(price.discount.amount) : null,
      discountLabel: price.discount?.applied ? price.discount.label : null,
      ongoingPerVisitCents: null,
      ongoingFrequency: null,
      crewSize: null,
      ongoingLaborHours: null,
      ongoingDurationMinutes: null,
      tier: workload.tier,
      message: priced ? null : 'This facility scope requires personal review.',
      entitlement: null,
    };
  }

  const pricingInput = input.serviceType === 'move_out' || input.serviceType === 'move_in'
    ? { ...input, serviceType: 'move_in_out' as const }
    : input;
  const draft = residentialDraft(pricingInput, property);
  const validation = validateEstimateInput(draft);
  if (!validation.ok) {
    return {
      ...base,
      status: 'invalid' as const,
      totalCents: null,
      range: null,
      laborHours: null,
      durationMinutes: null,
      breakdown: null,
      cleaningSubtotalCents: null,
      travelAdjustmentCents: null,
      extrasSubtotalCents: null,
      discountAmountCents: null,
      discountLabel: null,
      ongoingPerVisitCents: null,
      ongoingFrequency: null,
      crewSize: null,
      ongoingLaborHours: null,
      ongoingDurationMinutes: null,
      tier: null,
      message: validation.issues[0] ?? 'Complete the estimate inputs.',
      entitlement: null,
    };
  }
  const travelPolicy = await branchTravelPolicy(db, priceContext.branchId ?? 'branch_pensacola');
  const estimate = calculateEstimate(
    draft,
    estimateContext(config, routed, input.promotionCode ?? '', travelPolicy),
  );
  const amount = selectInstantAmount(estimate, config.instantQuote.selection.value, config);
  const priced = estimate.status === 'estimated' && amount !== null;
  const eligibleCleaningCents = Math.max(0, Math.round((estimate.pricing.basePrice + estimate.pricing.extrasSubtotal) * 100));
  const selectedPromotionCode = (input.promotionCode ?? '').trim().toUpperCase();
  const persistentSelected = Boolean(entitlement && selectedPromotionCode === entitlement.code);
  const oneTimeSelected = Boolean(selectedPromotionCode && !persistentSelected);
  let promotionDiscountCents = 0;
  let promotionLabel = '';
  if (priced && oneTimeSelected && !customPricing) {
    if (estimate.pricing.discount) throw new AdminAuthError(409, 'promotion_not_combinable');
    const evaluation = await evaluatePromotionForQuote(db, {
      code: selectedPromotionCode,
      cleaningAmountCents: eligibleCleaningCents,
      serviceType: pricingInput.serviceType ?? 'standard',
      branchId: priceContext.branchId || 'branch_pensacola',
      frequency: input.frequency ?? 'one_time',
      quoteReference: reference,
      holdId: '',
      customerId: priceContext.customerId ?? '',
      ...(priceContext.serviceDate ? { serviceDate: priceContext.serviceDate } : {}),
      hasExistingDiscount: false,
    });
    if (!evaluation.ok || !evaluation.discountCents) {
      throw new AdminAuthError(409, evaluation.reason || 'promotion_ineligible');
    }
    promotionDiscountCents = evaluation.discountCents;
    promotionLabel = evaluation.promotion?.name ? `Promotion - ${evaluation.promotion.name}` : selectedPromotionCode;
  }
  const canApplyEntitlement = Boolean(
    !customPricing &&
    priced &&
    entitlement &&
    !estimate.pricing.discount &&
    !oneTimeSelected,
  );
  const entitlementDiscountCents = canApplyEntitlement
    ? Math.max(0, Math.round((eligibleCleaningCents * (entitlement?.percent ?? 0)) / 100))
    : 0;
  const appliedDiscountCents = entitlementDiscountCents > 0 ? entitlementDiscountCents : promotionDiscountCents;
  const appliedDiscountLabel = entitlementDiscountCents > 0 ? 'FRIENDS15' : promotionLabel || null;
  const effectiveAmount = amount === null
    ? null
    : Math.max(0, Math.round((amount * 100 - appliedDiscountCents)) / 100);
  const effectiveBreakdown = appliedDiscountCents > 0
    ? {
        ...estimate.pricing,
        discount: {
          id: entitlementDiscountCents > 0 ? entitlement?.id ?? 'friends15-entitlement' : `promotion-${selectedPromotionCode}`,
          source: entitlementDiscountCents > 0 ? 'entitlement' : 'promotion',
          percent: entitlementDiscountCents > 0 ? entitlement?.percent ?? 0 : 0,
          amount: appliedDiscountCents / 100,
          label: appliedDiscountLabel ?? 'Discount',
        },
        subtotal: Math.max(0, Math.round((estimate.pricing.subtotal * 100 - appliedDiscountCents) / 100)),
      }
    : estimate.pricing;
  const selectedCrewSize = Math.min(
    bookingConfig.maxCrewSize,
    Math.max(1, Math.round(Number(input.crewSize) || bookingConfig.defaultCrewSize)),
  );
  const durationMinutes = estimate.pricing.totalLaborHours > 0
    ? scheduledOnSiteMinutes(estimate.pricing.totalLaborHours, selectedCrewSize)
    : null;
  const ongoingLaborHours = estimate.ongoing?.laborHours ?? null;
  const ongoingDurationMinutes =
    ongoingLaborHours !== null && ongoingLaborHours > 0
      ? scheduledOnSiteMinutes(ongoingLaborHours, selectedCrewSize)
      : null;
  return {
    ...base,
    status: priced ? 'priced' as const : 'custom_confirmation_required' as const,
    totalCents: priced ? cents(effectiveAmount ?? amount ?? 0) : null,
    range: priced && estimate.low !== null && estimate.high !== null
      ? {
          low: Math.max(0, estimate.low - appliedDiscountCents / 100),
          high: Math.max(0, estimate.high - appliedDiscountCents / 100),
        }
      : null,
    laborHours: estimate.laborHours,
    durationMinutes,
    breakdown: effectiveBreakdown,
    cleaningSubtotalCents: priced ? cents(estimate.pricing.basePrice) : null,
    travelAdjustmentCents: cents(estimate.pricing.travelAdjustment),
    extrasSubtotalCents: cents(estimate.pricing.extrasSubtotal),
    discountAmountCents: appliedDiscountCents > 0
      ? appliedDiscountCents
      : estimate.pricing.discount
        ? cents(estimate.pricing.discount.amount)
        : null,
    discountLabel: appliedDiscountLabel ?? estimate.pricing.discount?.label ?? null,
    ongoingPerVisitCents: estimate.ongoing
      ? cents(
          Math.max(
            0,
            estimate.ongoing.perVisitPrice *
              (1 - (entitlementDiscountCents > 0 ? (entitlement?.percent ?? 0) / 100 : 0)),
          ),
        )
      : null,
    ongoingFrequency: estimate.ongoing?.frequency ?? null,
    crewSize: selectedCrewSize,
    ongoingLaborHours,
    ongoingDurationMinutes,
    tier: null,
    message: priced ? null : estimate.message ?? 'This scope requires personal confirmation.',
    entitlement: entitlement
      ? {
          code: entitlement.code,
          percent: entitlement.percent,
          discountCents: appliedDiscountCents,
          label: 'FRIENDS15',
        }
      : null,
  };
}

function customDiscountCents(baseCents: number, input: ManualEstimateInput): number {
  const type = input.discountType ?? 'none';
  const value = Number(input.discountValue ?? 0);
  if (type === 'none' || !Number.isFinite(value) || value <= 0) return 0;
  if (type === 'percent') {
    if (value > 100) throw new AdminAuthError(400, 'discount_percent_invalid');
    return Math.round((baseCents * value) / 100);
  }
  return Math.round(value * 100);
}

function applyManualPricing(
  core: Omit<ManualQuote, 'fields' | 'documentsRequired'>,
  input: ManualEstimateInput,
): Omit<ManualQuote, 'fields' | 'documentsRequired'> {
  const custom = input.pricingMethod === 'custom';
  const baseCents = custom
    ? Math.round(Number(input.customPrice ?? 0) * 100)
    : core.totalCents;
  if (baseCents === null || !Number.isFinite(baseCents) || baseCents <= 0) {
    if (custom) throw new AdminAuthError(400, 'custom_price_invalid');
    return core;
  }
  let discountCents = customDiscountCents(baseCents, input);
  if (!custom && discountCents > 0 && (core.discountAmountCents ?? 0) > 0) {
    throw new AdminAuthError(409, 'discount_not_combinable');
  }
  discountCents = Math.min(discountCents, baseCents);
  const totalCents = baseCents - discountCents;
  if (totalCents <= 0) throw new AdminAuthError(400, 'custom_price_invalid');
  if (!custom && discountCents === 0) return core;
  const discountLabel = discountCents > 0
    ? `Administrator discount${input.discountReason ? ` — ${input.discountReason}` : ''}`
    : null;
  const breakdown = core.breakdown
    ? {
        ...core.breakdown,
        basePrice: custom ? baseCents / 100 : core.breakdown.basePrice,
        extrasSubtotal: custom ? 0 : core.breakdown.extrasSubtotal,
        addonPrices: custom ? [] : core.breakdown.addonPrices,
        selectedExtras: custom ? [] : core.breakdown.selectedExtras,
        travelAdjustment: custom ? 0 : core.breakdown.travelAdjustment,
        discount: discountCents > 0
          ? {
              id: 'admin-discount',
              source: 'admin',
              percent: input.discountType === 'percent' ? Number(input.discountValue ?? 0) : 0,
              amount: discountCents / 100,
              label: discountLabel ?? 'Administrator discount',
            }
          : custom
            ? null
            : core.breakdown.discount,
        subtotal: totalCents / 100,
      }
    : null;
  return {
    ...core,
    status: 'priced',
    totalCents,
    range: custom ? null : core.range,
    breakdown,
    cleaningSubtotalCents: custom ? baseCents : core.cleaningSubtotalCents,
    travelAdjustmentCents: custom ? 0 : core.travelAdjustmentCents,
    extrasSubtotalCents: custom ? 0 : core.extrasSubtotalCents,
    discountAmountCents: discountCents > 0 ? discountCents : core.discountAmountCents,
    discountLabel: discountCents > 0 ? discountLabel : core.discountLabel,
    message: null,
  };
}

/**
 * Produces an itemized manual quote using the active published pricing. No
 * booking, hold, invoice, email or calendar event is created here.
 */
export async function quoteManualBooking(
  env: ManualBookingEnv,
  db: D1Database,
  actor: AdminActor,
  raw: Record<string, unknown>,
): Promise<ManualQuote> {
  const input = normalizeInput(raw);
  const customerId = text(raw.customerId, 100);
  const propertyId = text(raw.propertyId, 100);
  if (!customerId || !propertyId) throw new AdminAuthError(400, 'customer_property_required');
  const context = await scopedCustomerProperty(db, actor, customerId, propertyId);
  const reference = text(raw.reference, MAX_REFERENCE) || 'ADMIN-DRAFT';
  const docs = await documentRequirements(db, input, context, reference);
  const destination = await propertyDestination(env, context.property);
  const core = await priceEstimateInput(env, db, input, destination, {
    branchId: context.branchId ?? actor.branchId ?? 'branch_pensacola',
    customerId,
    propertyId,
    reference,
    ...(text(raw.date, 10) ? { serviceDate: text(raw.date, 10) } : {}),
  }, context.property);
  const pricedCore = applyManualPricing(core, input);
  const quoteWithoutFields = { ...pricedCore, documentsRequired: docs };
  return {
    ...quoteWithoutFields,
    fields: snapshotFields(input, context, quoteWithoutFields),
  };
}
function slotEnd(start: string, durationMinutes: number): string {
  return new Date(Date.parse(start) + durationMinutes * 60_000).toISOString();
}

async function staffResourceSelection(
  db: D1Database,
  teamMemberIds: string[],
  branchId?: string,
): Promise<{ bookingResourceIds: string[]; teamRows: Array<Record<string, unknown>> }> {
  if (teamMemberIds.length === 0) return { bookingResourceIds: [], teamRows: [] };
  const unique = [...new Set(teamMemberIds)];
  if (unique.length !== teamMemberIds.length) throw new AdminAuthError(400, 'team_duplicate');
  if (unique.length > bookingConfig.maxCrewSize) throw new AdminAuthError(400, 'team_too_large');
  const branchFilter = branchId
    ? ` AND (tm.branch_id = ? OR EXISTS (SELECT 1 FROM team_member_branches mb WHERE mb.team_member_id = tm.id AND mb.branch_id = ?))`
    : '';
  const rows = await db
    .prepare(
      `SELECT tm.id, tm.booking_resource_id, tm.display_name, tm.status, tm.is_bookable, tm.is_solo, tm.is_lead
       FROM team_members tm WHERE tm.id IN (${unique.map(() => '?').join(',')})${branchFilter}`,
    )
    .bind(...unique, ...(branchId ? [branchId, branchId] : []))
    .all<Record<string, unknown>>();
  const resolved = rows.results ?? [];
  if (resolved.length !== unique.length) throw new AdminAuthError(400, 'team_member_invalid');
  for (const row of resolved) {
    if (String(row.status) !== 'active' || Number(row.is_bookable) !== 1) {
      throw new AdminAuthError(409, 'team_member_inactive');
    }
  }
  const bookingResourceIds = resolved.map((row) => String(row.booking_resource_id ?? '')).filter(Boolean);
  if (!validResourceIds(bookingResourceIds)) throw new AdminAuthError(400, 'team_assignment_invalid');
  return { bookingResourceIds, teamRows: resolved };
}

async function resolveCrew(
  db: D1Database,
  teamMemberIds: string[],
  availabilityResourceIds: string[],
): Promise<string[]> {
  if (teamMemberIds.length > 0) return teamMemberIds;
  if (availabilityResourceIds.length === 0) return [];
  const rows = await db
    .prepare(
      `SELECT id, booking_resource_id FROM team_members
       WHERE status = 'active' AND is_bookable = 1
         AND booking_resource_id IN (${availabilityResourceIds.map(() => '?').join(',')})`,
    )
    .bind(...availabilityResourceIds)
    .all<{ id: string; booking_resource_id: string }>();
  const byResource = new Map((rows.results ?? []).map((row) => [row.booking_resource_id, row.id]));
  return availabilityResourceIds.map((resourceId) => byResource.get(resourceId)).filter((id): id is string => Boolean(id));
}

export interface CreateManualBookingInput extends ManualEstimateInput {
  customerId: string;
  propertyId: string;
  date: string;
  start: string;
  crewSize?: number;
  teamMemberIds?: string[];
  notes?: string;
}

export interface CreateManualBookingResult {
  requestId: string;
  holdId: string;
  reference: string;
  quote: ManualQuote;
  appointmentId: null;
}

/** Creates a durable PENDING manual request. It never blocks calendar capacity. */
export async function createManualBooking(
  env: ManualBookingEnv,
  db: D1Database,
  actor: AdminActor,
  raw: Record<string, unknown>,
  overrides: Partial<ManualBookingDependencies> = {},
): Promise<CreateManualBookingResult> {
  const deps: ManualBookingDependencies = {
    quote: quoteManualBooking,
    availability: availabilityForDate,
    findEvent: findCalendarEventByReference,
    getEvent: getCalendarEvent,
    createEvent: createCalendarEvent,
    updateEvent: updateCalendarEvent,
    deleteEvent: deleteCalendarEvent,
    ...overrides,
  };
  const input = normalizeInput(raw) as CreateManualBookingInput;
  input.customerId = text(raw.customerId, 100);
  input.propertyId = text(raw.propertyId, 100);
  input.date = text(raw.date, 10);
  input.start = text(raw.start, 40);
  input.crewSize = Math.min(bookingConfig.maxCrewSize, Math.max(1, Math.round(Number(raw.crewSize) || 1)));
  input.teamMemberIds = Array.isArray(raw.teamMemberIds)
    ? [...new Set(raw.teamMemberIds.filter((value): value is string => typeof value === 'string'))].slice(0, bookingConfig.maxCrewSize)
    : [];
  input.notes = text(raw.notes, 2000);
  if (!input.customerId || !input.propertyId) throw new AdminAuthError(400, 'customer_property_required');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) throw new AdminAuthError(400, 'date_required');
  if (!Number.isFinite(Date.parse(input.start))) throw new AdminAuthError(400, 'start_required');

  const context = await scopedCustomerProperty(db, actor, input.customerId, input.propertyId);
  const quote = await deps.quote(env, db, actor, { ...raw, reference: 'ADMIN-DRAFT' });
  if (quote.status !== 'priced' || quote.totalCents === null) {
    throw new AdminAuthError(409, 'quote_not_priced');
  }
  const destination = await propertyDestination(env, context.property);
  if (!destination) throw new AdminAuthError(400, 'property_destination_missing');
  const crewSize = Math.max(1, input.teamMemberIds?.length || input.crewSize || 1);
  const branchId = context.branchId === 'branch_tampa' ? 'branch_tampa' : 'branch_pensacola';
  const crew = await staffResourceSelection(db, input.teamMemberIds ?? [], branchId);
  const duration = quote.durationMinutes ?? Math.min(
    bookingConfig.maximumJobMinutes,
    Math.max(bookingConfig.minimumJobMinutes, Math.ceil((quote.laborHours ?? 1) * 60 / crewSize)),
  );
  const end = slotEnd(input.start, duration);
  const availability = await deps.availability(env, {
    date: input.date,
    durationMinutes: duration,
    destination,
    branchId,
    crewSize,
    ...(crew.bookingResourceIds.length > 0 ? { requiredResourceIds: crew.bookingResourceIds } : {}),
  });
  if (!availability.ok) throw new AdminAuthError(409, availability.reason);
  const exact = availability.availability.slots.find(
    (slot) => slot.start === new Date(input.start).toISOString() && slot.end === end,
  );
  if (!exact) throw new AdminAuthError(409, 'slot_unavailable');
  const teamMemberIds = await resolveCrew(db, input.teamMemberIds ?? [], exact.resourceIds);
  if (teamMemberIds.length === 0) throw new AdminAuthError(409, 'crew_unresolved');

  const existing = await db
    .prepare(
      `SELECT id, hold_id, quote_reference FROM booking_requests
       WHERE customer_id = ? AND property_id = ? AND start_at = ? AND status = 'pending'
         AND hold_id LIKE 'manual_%' AND created_at >= datetime('now', '-15 minutes')
       ORDER BY created_at DESC LIMIT 1`,
    )
    .bind(input.customerId, input.propertyId, exact.start)
    .first<{ id: string; hold_id: string; quote_reference: string }>();
  if (existing) {
    await audit(db, {
      actorUserId: actor.id,
      action: 'booking.manual_duplicate_suppressed',
      entityType: 'booking_request',
      entityId: existing.id,
      detail: existing.quote_reference,
    });
    return {
      requestId: existing.id,
      holdId: existing.hold_id,
      reference: existing.quote_reference,
      quote,
      appointmentId: null,
    };
  }

  const reference = `MB-${input.date.replaceAll('-', '')}-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
  quote.fields.preferred_date = input.date;
  quote.fields.preferred_time = new Intl.DateTimeFormat('en-US', {
    timeZone: branchId === 'branch_tampa' ? 'America/New_York' : 'America/Chicago',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(new Date(exact.start));
  quote.fields.booking_slot_start = exact.start;
  quote.fields.booking_slot_end = exact.end;
  quote.fields.booked_crew_size = String(teamMemberIds.length);
  quote.fields.admin_team_member_ids = teamMemberIds.join(',');
  quote.fields.admin_notes = input.notes ?? '';
  quote.fields.quote_reference = reference;

  const requestId = `request_admin_${crypto.randomUUID()}`;
  const holdId = `manual_${crypto.randomUUID()}`;
  const estimateId = `est_${crypto.randomUUID()}`;
  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO estimates
         (id, customer_id, property_id, branch_id, service_code, status, source, quote_reference,
          input_snapshot_json, pricing_version, labor_hours, subtotal_cents, discount_cents, tax_cents,
          total_cents, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'quoted', 'admin_manual', ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
      )
      .bind(
        estimateId,
        context.customerId,
        context.propertyId,
        context.branchId,
        quote.serviceCode,
        reference,
        JSON.stringify(quote.fields),
        quote.pricingVersion,
        quote.laborHours,
        quote.totalCents,
        quote.discountAmountCents ?? 0,
        quote.totalCents,
        now(),
        now(),
      ),
    db
      .prepare(
        `INSERT INTO booking_requests
         (id, hold_id, branch_id, customer_id, property_id, status, quote_reference, requested_date,
          start_at, end_at, duration_minutes, payload_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        requestId,
        holdId,
        context.branchId,
        context.customerId,
        context.propertyId,
        reference,
        input.date,
        exact.start,
        exact.end,
        duration,
        JSON.stringify(quote.fields),
        now(),
        now(),
      ),
    db
      .prepare(
        `INSERT INTO booking_holds
         (id, request_id, status, quote_reference, start_at, end_at, expires_at, payload_json, created_at)
         VALUES (?, ?, 'held', ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        holdId,
        requestId,
        reference,
        exact.start,
        exact.end,
        new Date(Date.parse(exact.end) + 30 * 60_000).toISOString(),
        JSON.stringify(quote.fields),
        now(),
      ),
    db
      .prepare(
        `INSERT INTO booking_commitments
         (id, booking_request_id, reference, state, payload_json, created_at, updated_at)
         VALUES (?, ?, ?, 'pending', ?, ?, ?)`,
      )
      .bind(
        `commit_${crypto.randomUUID()}`,
        requestId,
        reference,
        JSON.stringify({ fields: quote.fields, teamMemberIds, resourceIds: exact.resourceIds }),
        now(),
        now(),
      ),
  ];
  if (db.batch) await db.batch(statements);
  else for (const statement of statements) await statement.run();
  await audit(db, {
    actorUserId: actor.id,
    action: 'booking.manual_created',
    entityType: 'booking_request',
    entityId: requestId,
    detail: `${reference}:${quote.totalCents}:${teamMemberIds.join(',')}`,
  });
  return { requestId, holdId, reference, quote, appointmentId: null };
}

export interface CreateCompletedServiceResult {
  appointmentId: string;
  estimateId: string;
  reference: string;
  serviceCode: string;
  serviceDate: string;
  totalCents: number;
  discountCents: number;
  linkedSigningRequestId: string | null;
  existing?: boolean;
}

/**
 * Records a cleaning that has already been performed. It never checks future
 * availability, never writes Google Calendar and never creates an active
 * reservation. The completed appointment is the job record used for invoicing.
 */
export async function createCompletedService(
  _env: ManualBookingEnv,
  db: D1Database,
  actor: AdminActor,
  raw: Record<string, unknown>,
): Promise<CreateCompletedServiceResult> {
  const input = normalizeInput(raw) as CreateManualBookingInput;
  input.customerId = text(raw.customerId, 100);
  input.propertyId = text(raw.propertyId, 100);
  input.date = text(raw.completedDate, 10) || text(raw.date, 10);
  input.teamMemberIds = Array.isArray(raw.teamMemberIds)
    ? [...new Set(raw.teamMemberIds.filter((value): value is string => typeof value === 'string'))].slice(0, bookingConfig.maxCrewSize)
    : [];
  input.notes = text(raw.notes, 2000);
  if (!input.customerId || !input.propertyId) throw new AdminAuthError(400, 'customer_property_required');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) throw new AdminAuthError(400, 'completed_date_required');
  if (input.pricingMethod !== 'custom' || Number(input.customPrice ?? 0) <= 0) {
    throw new AdminAuthError(400, 'completed_custom_price_required');
  }
  if (input.teamMemberIds.length === 0) throw new AdminAuthError(400, 'completed_crew_required');
  const context = await scopedCustomerProperty(db, actor, input.customerId, input.propertyId);
  const timeZone = context.branchId === 'branch_tampa' ? 'America/New_York' : 'America/Chicago';
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  if (input.date > today) throw new AdminAuthError(400, 'completed_date_in_future');
  const serviceCode = serviceCodeForEngine(input.engine, input.serviceType ?? 'standard');
  const service = await db
    .prepare('SELECT name FROM services WHERE code = ? AND active = 1 LIMIT 1')
    .bind(serviceCode)
    .first<{ name: string }>();
  if (!service) throw new AdminAuthError(400, 'service_type_invalid');
  const baseCents = Math.round(Number(input.customPrice) * 100);
  const discountCents = Math.min(baseCents - 1, customDiscountCents(baseCents, input));
  const totalCents = baseCents - discountCents;
  if (totalCents <= 0) throw new AdminAuthError(400, 'custom_price_invalid');
  const crew = await staffResourceSelection(db, input.teamMemberIds, context.branchId === 'branch_tampa' ? 'branch_tampa' : 'branch_pensacola');
  const duplicate = await db
    .prepare(
      `SELECT a.id, a.estimate_id, a.reference, a.start_at, a.timezone,
              e.total_cents, e.service_code, e.discount_cents, e.input_snapshot_json
       FROM appointments a
       LEFT JOIN estimates e ON e.id = a.estimate_id
       WHERE a.customer_id = ? AND a.property_id = ? AND a.source = 'admin_completed'
         AND date(a.start_at) = ? AND a.status = 'completed' AND e.service_code = ?
       ORDER BY a.created_at DESC LIMIT 1`,
    )
    .bind(input.customerId, input.propertyId, input.date, serviceCode)
    .first<Record<string, unknown>>();
  if (duplicate) {
    const duplicateFields = (() => {
      try {
        return JSON.parse(String(duplicate.input_snapshot_json ?? '{}')) as Record<string, unknown>;
      } catch {
        return {} as Record<string, unknown>;
      }
    })();
    await audit(db, {
      actorUserId: actor.id,
      action: 'booking.completed_service_reused',
      entityType: 'appointment',
      entityId: String(duplicate.id),
      detail: String(duplicate.reference ?? ''),
    });
    return {
      appointmentId: String(duplicate.id),
      estimateId: String(duplicate.estimate_id ?? ''),
      reference: String(duplicate.reference ?? ''),
      serviceCode: String(duplicate.service_code ?? serviceCode),
      serviceDate: String(duplicateFields.completed_service_date ?? input.date),
      totalCents: Number(duplicate.total_cents ?? totalCents),
      discountCents: Number(duplicate.discount_cents ?? 0),
      linkedSigningRequestId: null,
      existing: true,
    };
  }
  const reference = `HC-${input.date.replaceAll('-', '')}-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
  const duration = 120;
  const start = zonedTimeToUtc(input.date, '12:00', timeZone);
  const end = new Date(start.getTime() + duration * 60_000);
  const discountLabel = discountCents > 0
    ? `Administrator discount${input.discountReason ? ` — ${input.discountReason}` : ''}`
    : null;
  const quote: ManualQuote = {
    engine: input.engine,
    status: 'priced',
    totalCents,
    range: null,
    laborHours: null,
    durationMinutes: duration,
    breakdown: null,
    cleaningSubtotalCents: baseCents,
    travelAdjustmentCents: 0,
    extrasSubtotalCents: 0,
    discountAmountCents: discountCents || null,
    discountLabel,
    ongoingPerVisitCents: null,
    ongoingFrequency: null,
    crewSize: null,
    ongoingLaborHours: null,
    ongoingDurationMinutes: null,
    tier: null,
    pricingVersion: 'admin-completed.v1',
    serviceCode,
    travel: {
      oneWayMiles: null,
      durationMinutes: null,
      verified: false,
      provider: 'none',
      method: 'none',
      destinationSource: 'property',
    },
    message: null,
    entitlement: null,
    fields: {},
    documentsRequired: [],
  };
  const fields = {
    ...snapshotFields(input, context, quote),
    request_type: 'completed_service',
    booking_source: 'admin_completed',
    completed_service_date: input.date,
    appointment_type: 'completed',
    service_label: input.serviceLabel || service.name,
    preferred_date: input.date,
    preferred_time: '',
    booked_crew_size: String(input.teamMemberIds.length),
    admin_team_member_ids: input.teamMemberIds.join(','),
    admin_notes: input.notes ?? '',
    quote_reference: reference,
    admin_agreed_price: (totalCents / 100).toFixed(2),
    pricing_method: 'custom',
    custom_price: (baseCents / 100).toFixed(2),
    ...(discountCents > 0 ? {
      admin_discount_type: input.discountType ?? 'none',
      admin_discount_value: String(input.discountValue ?? 0),
      admin_discount_reason: input.discountReason ?? '',
      admin_discount_cents: String(discountCents),
    } : {}),
  };
  quote.fields = fields;
  const signingRequestId = text(raw.signingRequestId, 100);
  if (signingRequestId) {
    const signing = await db
      .prepare(
        `SELECT id, property_id FROM signing_requests
         WHERE id = ? AND customer_id = ? AND status = 'signed' LIMIT 1`,
      )
      .bind(signingRequestId, context.customerId)
      .first<{ id: string; property_id: string | null }>();
    if (!signing) throw new AdminAuthError(400, 'signing_request_not_eligible');
    if (signing.property_id && signing.property_id !== context.propertyId) {
      throw new AdminAuthError(400, 'signing_request_property_mismatch');
    }
  }
  const estimateId = `est_${crypto.randomUUID()}`;
  const appointmentId = `appt_${crypto.randomUUID()}`;
  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO estimates
         (id, customer_id, property_id, branch_id, service_code, status, source, quote_reference,
          input_snapshot_json, pricing_version, labor_hours, subtotal_cents, discount_cents, tax_cents,
          total_cents, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'accepted', 'admin_completed', ?, ?, ?, NULL, ?, ?, 0, ?, ?, ?)`,
      )
      .bind(
        estimateId,
        context.customerId,
        context.propertyId,
        context.branchId,
        serviceCode,
        reference,
        JSON.stringify(fields),
        quote.pricingVersion,
        baseCents,
        discountCents,
        totalCents,
        now(),
        now(),
      ),
    db
      .prepare(
        `INSERT INTO appointments
         (id, branch_id, customer_id, property_id, estimate_id, booking_request_id, status,
          start_at, end_at, timezone, duration_minutes, crew_size, source, reference, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, NULL, 'completed', ?, ?, ?, ?, ?, 'admin_completed', ?, ?, ?, ?)`,
      )
      .bind(
        appointmentId,
        context.branchId,
        context.customerId,
        context.propertyId,
        estimateId,
        start.toISOString(),
        end.toISOString(),
        timeZone,
        duration,
        input.teamMemberIds.length,
        reference,
        `Historical completed service. Service date ${input.date}; time not verified.`,
        now(),
        now(),
      ),
    ...crew.teamRows.map((member) =>
      db
        .prepare('INSERT INTO appointment_resources (appointment_id, team_member_id, role) VALUES (?, ?, ?)')
        .bind(
          appointmentId,
          String(member.id),
          Number(member.is_solo) === 1 ? 'solo' : Number(member.is_lead) === 1 ? 'lead' : 'cleaner',
        ),
    ),
  ];
  if (db.batch) await db.batch(statements);
  else for (const statement of statements) await statement.run();
  let linkedSigningRequestId: string | null = null;
  if (signingRequestId) {
    await db
      .prepare('UPDATE signing_requests SET appointment_id = ?, updated_at = ? WHERE id = ?')
      .bind(appointmentId, now(), signingRequestId)
      .run();
    linkedSigningRequestId = signingRequestId;
  }
  await queueReviewForAppointment(db, appointmentId).catch(() => undefined);
  await audit(db, {
    actorUserId: actor.id,
    action: 'booking.completed_service_recorded',
    entityType: 'appointment',
    entityId: appointmentId,
    detail: `${reference}:${totalCents}:${input.teamMemberIds.join(',')}${linkedSigningRequestId ? `:signed:${linkedSigningRequestId}` : ''}`,
  });
  return {
    appointmentId,
    estimateId,
    reference,
    serviceCode,
    serviceDate: input.date,
    totalCents,
    discountCents,
    linkedSigningRequestId,
  };
}

export interface ConfirmManualBookingResult {
  appointmentId: string;
  eventId: string;
  reference: string;
  resources: string[];
}

/** Confirms a pending manual request after re-validating every requirement. */
export async function confirmManualBooking(
  env: ManualBookingEnv,
  db: D1Database,
  actor: AdminActor,
  requestId: string,
  teamMemberIdsInput: string[] = [],
  overrides: Partial<ManualBookingDependencies> = {},
): Promise<ConfirmManualBookingResult> {
  const deps: ManualBookingDependencies = {
    quote: quoteManualBooking,
    availability: availabilityForDate,
    findEvent: findCalendarEventByReference,
    getEvent: getCalendarEvent,
    createEvent: createCalendarEvent,
    updateEvent: updateCalendarEvent,
    deleteEvent: deleteCalendarEvent,
    ...overrides,
  };
  const row = await db
    .prepare(
      `SELECT r.*, a.id AS existing_appointment, a.status AS existing_status,
              e.pricing_version, e.total_cents AS estimate_total, e.service_code
       FROM booking_requests r
       LEFT JOIN appointments a ON a.booking_request_id = r.id
       LEFT JOIN estimates e ON e.quote_reference = r.quote_reference
       WHERE r.id = ? LIMIT 1`,
    )
    .bind(requestId)
    .first<Record<string, unknown>>();
  if (!row) throw new AdminAuthError(404, 'request_not_found');
  const branchId = (row.branch_id as string | null) ?? actor.branchId;
  if (actor.role !== 'owner' && branchId && actor.branchId && branchId !== actor.branchId) {
    throw new AdminAuthError(403, 'forbidden');
  }
  const status = String(row.status ?? '');
  if (status !== 'pending') throw new AdminAuthError(409, 'request_not_pending');
  if (!row.customer_id || !row.property_id) throw new AdminAuthError(400, 'request_customer_incomplete');
  const context = await scopedCustomerProperty(
    db,
    actor,
    String(row.customer_id),
    String(row.property_id),
  );
  const fields = parseFields(row.payload_json);
  const gate = await evaluateDocumentGate(
    db,
    {
      subjectType: 'customer',
      customerId: context.customerId,
      propertyId: context.propertyId,
      serviceCode: String(row.service_code ?? fields.service_type ?? 'residential-cleaning'),
      frequency: fields.frequency ?? '',
      bookingReference: String(row.quote_reference ?? ''),
      bookingRequestId: requestId,
      accessAuthorization: fields.access_authorization === 'yes',
      customerProducts: fields.customer_products === 'yes',
    },
    'before_confirmation',
  );
  if (!gate.satisfied) {
    throw new AdminAuthError(409, 'documents_required');
  }
  const startAt = String(row.start_at ?? '');
  const endAt = String(row.end_at ?? '');
  const duration = Number(row.duration_minutes) || Math.round((Date.parse(endAt) - Date.parse(startAt)) / 60_000);
  const destination = await propertyDestination(env, context.property);
  if (!destination) throw new AdminAuthError(400, 'property_destination_missing');
  const storedTeamMembers = (fields.admin_team_member_ids ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  const teamMemberIds = Array.isArray(teamMemberIdsInput) && teamMemberIdsInput.length > 0
    ? [...new Set(teamMemberIdsInput.filter((value) => typeof value === 'string'))].slice(0, bookingConfig.maxCrewSize)
    : storedTeamMembers.slice(0, bookingConfig.maxCrewSize);
  const crew = await staffResourceSelection(db, teamMemberIds, branchId ?? undefined);
  const availability = await deps.availability(env, {
    date: startAt.slice(0, 10),
    durationMinutes: duration,
    destination,
    branchId: branchId === 'branch_tampa' ? 'branch_tampa' : 'branch_pensacola',
    crewSize: Math.max(1, teamMemberIds.length || Number(fields.booked_crew_size) || 1),
    ...(crew.bookingResourceIds.length > 0 ? { requiredResourceIds: crew.bookingResourceIds } : {}),
  });
  if (!availability.ok) throw new AdminAuthError(409, availability.reason);
  const exact = availability.availability.slots.find(
    (slot) => slot.start === new Date(startAt).toISOString() && slot.end === new Date(endAt).toISOString(),
  );
  if (!exact) throw new AdminAuthError(409, 'slot_unavailable');
  const assigned = teamMemberIds.length > 0
    ? teamMemberIds
    : await resolveCrew(db, [], exact.resourceIds);
  if (assigned.length === 0) throw new AdminAuthError(409, 'crew_unresolved');

  const reference = String(row.quote_reference ?? '').trim();
  if (!reference) throw new AdminAuthError(400, 'reference_required');
  const calendarEnv =
    (await calendarEnvForBranchWithDb(env, db, branchId ?? 'branch_pensacola')) ?? env;
  const commitment = await db
    .prepare('SELECT * FROM booking_commitments WHERE reference = ? LIMIT 1')
    .bind(reference)
    .first<Record<string, unknown>>();
  const commitmentId = commitment?.id ? String(commitment.id) : `commit_${crypto.randomUUID()}`;
  if (!commitment) {
    await db
      .prepare(
        `INSERT INTO booking_commitments
         (id, booking_request_id, reference, state, payload_json, created_at, updated_at)
         VALUES (?, ?, ?, 'pending', ?, ?, ?)`,
      )
      .bind(commitmentId, requestId, reference, JSON.stringify({ fields, assigned }), now(), now())
      .run();
  }

  let eventId = await deps.findEvent(calendarEnv, reference);
  let eventOwned = false;
  if (eventId) {
    const event = await deps.getEvent(calendarEnv, eventId).catch(() => null);
    if (!event || event.status === 'cancelled') eventId = null;
  }
  const oldAppointmentId = String(row.existing_appointment ?? '');
  if (!eventId) {
    const created = await deps.createEvent(calendarEnv, {
      summary: `Sparkling Standard Cleaning - ${reference}`,
      description: `Owner-created booking ${reference}. Resources: ${exact.resourceIds.join(', ')}.`,
      location: context.propertyAddress,
      start: exact.start,
      end: exact.end,
      timeZone: branchId === 'branch_tampa' ? 'America/New_York' : 'America/Chicago',
      reference,
      resourceIds: exact.resourceIds,
    });
    if (!created.ok || !created.eventId) {
      await markBookingCommitment(db, commitmentId, 'failed', {
        error: created.reason ?? 'calendar_write_failed',
        attempts: Number(commitment?.attempts ?? 0) + 1,
      }).catch(() => undefined);
      throw new AdminAuthError(502, created.reason ?? 'calendar_write_failed');
    }
    eventId = created.eventId;
    eventOwned = true;
    await markBookingCommitment(db, commitmentId, 'calendar_created', {
      eventId,
      owned: true,
      attempts: Number(commitment?.attempts ?? 0) + 1,
    }).catch(() => undefined);
  }

  const appointmentId = oldAppointmentId || `appt_${crypto.randomUUID()}`;
  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO appointments
         (id, branch_id, customer_id, property_id, booking_request_id, status, start_at, end_at,
          timezone, duration_minutes, crew_size, source, reference, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'confirmed', ?, ?, ?, ?, ?, 'admin_manual', ?, ?, ?, ?)
         ON CONFLICT(reference) DO UPDATE SET
           status = 'confirmed', start_at = excluded.start_at, end_at = excluded.end_at,
           duration_minutes = excluded.duration_minutes, crew_size = excluded.crew_size,
           cancelled_at = NULL, updated_at = excluded.updated_at`,
      )
      .bind(
        appointmentId,
        branchId,
        context.customerId,
        context.propertyId,
        requestId,
        exact.start,
        exact.end,
        branchId === 'branch_tampa' ? 'America/New_York' : 'America/Chicago',
        duration,
        assigned.length,
        reference,
        fields.admin_notes ?? '',
        now(),
        now(),
      ),
    db.prepare('DELETE FROM appointment_resources WHERE appointment_id = ?').bind(appointmentId),
    ...assigned.map((memberId) =>
      db
        .prepare(
          `INSERT INTO appointment_resources (appointment_id, team_member_id, role)
           VALUES (?, ?, (SELECT CASE WHEN is_solo = 1 THEN 'solo' WHEN is_lead = 1 THEN 'lead' ELSE 'cleaner' END
                           FROM team_members WHERE id = ?))`,
        )
        .bind(appointmentId, memberId, memberId),
    ),
    db
      .prepare(
        `INSERT INTO calendar_links (id, appointment_id, provider, provider_event_id, sync_status, last_synced_at)
         VALUES (?, ?, 'google', ?, 'synced', ?)
         ON CONFLICT(provider, provider_event_id) DO UPDATE SET
           appointment_id = excluded.appointment_id, sync_status = 'synced',
           last_synced_at = excluded.last_synced_at, error_detail = ''`,
      )
      .bind(`cal_${crypto.randomUUID()}`, appointmentId, eventId, now()),
    db
      .prepare("UPDATE booking_requests SET status = 'confirmed', assignment_status = 'confirmed', updated_at = ? WHERE id = ?")
      .bind(now(), requestId),
    db
      .prepare("UPDATE booking_holds SET status = 'confirmed' WHERE request_id = ?")
      .bind(requestId),
    db
      .prepare("UPDATE estimates SET status = 'accepted', updated_at = ? WHERE quote_reference = ?")
      .bind(now(), reference),
    db
      .prepare(
        `UPDATE booking_commitments
         SET appointment_id = ?, calendar_event_id = ?, calendar_owned = ?, state = 'confirmed',
             last_error = '', updated_at = ?
         WHERE id = ?`,
      )
      .bind(appointmentId, eventId, eventOwned ? 1 : 0, now(), commitmentId),
  ];
  try {
    if (db.batch) await db.batch(statements);
    else for (const statement of statements) await statement.run();
  } catch (error) {
    let compensated = false;
    if (eventOwned && eventId) {
      compensated = await deps.deleteEvent(calendarEnv, eventId).then((result) => result.ok).catch(() => false);
    }
    await markBookingCommitment(db, commitmentId, compensated ? 'compensated' : 'failed', {
      eventId,
      owned: eventOwned,
      error: (error as Error).message,
    }).catch(() => undefined);
    throw new AdminAuthError(502, compensated ? 'appointment_write_failed' : 'booking_recovery_required');
  }
  await audit(db, {
    actorUserId: actor.id,
    action: 'booking.manual_confirmed',
    entityType: 'appointment',
    entityId: appointmentId,
    detail: `${reference}:${eventId}:${assigned.join(',')}`,
  });
  return { appointmentId, eventId, reference, resources: exact.resourceIds };
}

function parseFields(value: unknown): Record<string, string> {
  try {
    const parsed = JSON.parse(String(value ?? '{}')) as Record<string, unknown>;
    return Object.fromEntries(
      Object.entries(parsed).filter(([, entry]) => typeof entry === 'string'),
    ) as Record<string, string>;
  } catch {
    return {};
  }
}

export interface ManualAvailability {
  ok: boolean;
  reason?: string;
  date: string;
  durationMinutes: number;
  crewSize: number;
  slots: Array<{ start: string; end: string; label: string; resourceIds: string[] }>;
  staff: Array<{ id: string; name: string; resourceId: string; isSolo: boolean; isLead: boolean }>;
}

/** Returns real server-side availability for the admin scheduler. */
export async function manualAvailability(
  env: ManualBookingEnv,
  db: D1Database,
  actor: AdminActor,
  raw: Record<string, unknown>,
  overrides: Partial<ManualBookingDependencies> = {},
): Promise<ManualAvailability> {
  const availability = overrides.availability ?? availabilityForDate;
  const customerId = text(raw.customerId, 100);
  const propertyId = text(raw.propertyId, 100);
  const date = text(raw.date, 10);
  if (!customerId || !propertyId || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new AdminAuthError(400, 'availability_fields_required');
  }
  const context = await scopedCustomerProperty(db, actor, customerId, propertyId);
  const destination = await propertyDestination(env, context.property);
  if (!destination) throw new AdminAuthError(400, 'property_destination_missing');
  const duration = Math.min(
    bookingConfig.maximumJobMinutes,
    Math.max(bookingConfig.minimumJobMinutes, Math.round(Number(raw.durationMinutes) || 120)),
  );
  const crewSize = Math.min(bookingConfig.maxCrewSize, Math.max(1, Math.round(Number(raw.crewSize) || 1)));
  const teamMemberIds = Array.isArray(raw.teamMemberIds)
    ? raw.teamMemberIds.filter((value): value is string => typeof value === 'string')
    : [];
  const branchId = context.branchId === 'branch_tampa' ? 'branch_tampa' : 'branch_pensacola';
  const crew = await staffResourceSelection(db, teamMemberIds, branchId);
  const result = await availability(env, {
    date,
    durationMinutes: duration,
    destination,
    branchId,
    crewSize: Math.max(1, crew.bookingResourceIds.length || crewSize),
    ...(crew.bookingResourceIds.length > 0 ? { requiredResourceIds: crew.bookingResourceIds } : {}),
  });
  const staffRows = await loadStaffResources(db, date, branchId);
  const staff = staffRows.map((member) => ({
    id: member.teamMemberId,
    name: member.displayName,
    resourceId: member.bookingResourceId,
    isSolo: member.isSolo,
    isLead: member.isLead,
  }));
  if (!result.ok) {
    return { ok: false, reason: result.reason, date, durationMinutes: duration, crewSize, slots: [], staff };
  }
  return {
    ok: true,
    date,
    durationMinutes: result.durationMinutes,
    crewSize: result.crewSize,
    slots: result.availability.slots.map((slot) => ({
      start: slot.start,
      end: slot.end,
      label: new Intl.DateTimeFormat('en-US', {
        timeZone: branchId === 'branch_tampa' ? 'America/New_York' : 'America/Chicago',
        hour: 'numeric',
        minute: '2-digit',
      }).format(new Date(slot.start)),
      resourceIds: slot.resourceIds,
    })),
    staff,
  };
}

export interface CancelManualBookingResult {
  ok: boolean;
  calendarEventId: string | null;
  appointmentId: string | null;
}

/** Cancels a manual booking, removing the provider event before local state. */
export async function cancelManualBooking(
  env: ManualBookingEnv,
  db: D1Database,
  actor: AdminActor,
  requestId: string,
  reason: string,
  overrides: Partial<ManualBookingDependencies> = {},
): Promise<CancelManualBookingResult> {
  const deps: ManualBookingDependencies = {
    quote: quoteManualBooking,
    availability: availabilityForDate,
    findEvent: findCalendarEventByReference,
    getEvent: getCalendarEvent,
    createEvent: createCalendarEvent,
    updateEvent: updateCalendarEvent,
    deleteEvent: deleteCalendarEvent,
    ...overrides,
  };
  const row = await db
    .prepare('SELECT * FROM booking_requests WHERE id = ? LIMIT 1')
    .bind(requestId)
    .first<Record<string, unknown>>();
  if (!row) throw new AdminAuthError(404, 'request_not_found');
  if (actor.role !== 'owner' && row.branch_id && actor.branchId && row.branch_id !== actor.branchId) {
    throw new AdminAuthError(403, 'forbidden');
  }
  const appointment = await db
    .prepare('SELECT id FROM appointments WHERE booking_request_id = ? LIMIT 1')
    .bind(requestId)
    .first<{ id: string }>();
  const link = appointment
    ? await db
        .prepare("SELECT provider_event_id FROM calendar_links WHERE appointment_id = ? AND provider = 'google' ORDER BY last_synced_at DESC LIMIT 1")
        .bind(appointment.id)
        .first<{ provider_event_id: string }>()
    : null;
  const eventId = link?.provider_event_id ?? '';
  if (eventId) {
    const branchId = row.branch_id === 'branch_tampa' ? 'branch_tampa' : 'branch_pensacola';
    const calendarEnv = (await calendarEnvForBranchWithDb(env, db, branchId)) ?? env;
    const deleted = await deps.deleteEvent(calendarEnv, eventId);
    if (!deleted.ok) throw new AdminAuthError(502, deleted.reason ?? 'calendar_delete_failed');
  }
  const statements: D1PreparedStatement[] = [
    db
      .prepare("UPDATE booking_requests SET status = 'released', decline_reason = ?, updated_at = ? WHERE id = ?")
      .bind(text(reason, 500), now(), requestId),
    db.prepare("UPDATE booking_holds SET status = 'released' WHERE request_id = ?").bind(requestId),
    db
      .prepare("UPDATE estimates SET status = 'void', updated_at = ? WHERE quote_reference = ?")
      .bind(now(), String(row.quote_reference ?? '')),
    db
      .prepare("UPDATE booking_commitments SET state = 'cancelled', last_error = '', updated_at = ? WHERE reference = ?")
      .bind(now(), String(row.quote_reference ?? '')),
  ];
  if (appointment) {
    statements.splice(
      1,
      0,
      db
        .prepare("UPDATE appointments SET status = 'cancelled', cancelled_at = ?, updated_at = ? WHERE id = ?")
        .bind(now(), now(), appointment.id),
      db
        .prepare("UPDATE calendar_links SET sync_status = 'deleted', last_synced_at = ? WHERE appointment_id = ?")
        .bind(now(), appointment.id),
    );
  }
  if (db.batch) await db.batch(statements);
  else for (const statement of statements) await statement.run();
  await audit(db, {
    actorUserId: actor.id,
    action: 'booking.manual_cancelled',
    entityType: 'booking_request',
    entityId: requestId,
    detail: `${eventId}:${text(reason, 300)}`,
  });
  return { ok: true, calendarEventId: eventId || null, appointmentId: appointment?.id ?? null };
}

export interface RescheduleManualBookingResult {
  ok: boolean;
  start: string;
  end: string;
  calendarEventId: string | null;
}

/** Reschedules a manual booking calendar-first with compensating rollback. */
export async function rescheduleManualBooking(
  env: ManualBookingEnv,
  db: D1Database,
  actor: AdminActor,
  requestId: string,
  input: { date: string; start: string; end: string; durationMinutes?: number; teamMemberIds?: string[] },
  overrides: Partial<ManualBookingDependencies> = {},
): Promise<RescheduleManualBookingResult> {
  const deps: ManualBookingDependencies = {
    quote: quoteManualBooking,
    availability: availabilityForDate,
    findEvent: findCalendarEventByReference,
    getEvent: getCalendarEvent,
    createEvent: createCalendarEvent,
    updateEvent: updateCalendarEvent,
    deleteEvent: deleteCalendarEvent,
    ...overrides,
  };
  const row = await db
    .prepare(
      `SELECT r.*, a.id AS appointment_id FROM booking_requests r
       LEFT JOIN appointments a ON a.booking_request_id = r.id WHERE r.id = ? LIMIT 1`,
    )
    .bind(requestId)
    .first<Record<string, unknown>>();
  if (!row) throw new AdminAuthError(404, 'request_not_found');
  if (actor.role !== 'owner' && row.branch_id && actor.branchId && row.branch_id !== actor.branchId) {
    throw new AdminAuthError(403, 'forbidden');
  }
  if (String(row.status) !== 'pending' && String(row.status) !== 'confirmed') {
    throw new AdminAuthError(409, 'request_not_reschedulable');
  }
  if (!row.customer_id || !row.property_id) throw new AdminAuthError(400, 'request_customer_incomplete');
  const context = await scopedCustomerProperty(db, actor, String(row.customer_id), String(row.property_id));
  const destination = await propertyDestination(env, context.property);
  if (!destination) throw new AdminAuthError(400, 'property_destination_missing');
  const oldStart = String(row.start_at ?? '');
  const oldEnd = String(row.end_at ?? '');
  const branchId = row.branch_id === 'branch_tampa' ? 'branch_tampa' : 'branch_pensacola';
  const branchTimeZone = branchId === 'branch_tampa' ? 'America/New_York' : 'America/Chicago';
  const duration = Number(input.durationMinutes) || Number(row.duration_minutes) || Math.round((Date.parse(oldEnd) - Date.parse(oldStart)) / 60_000);
  const teamMemberIds = Array.isArray(input.teamMemberIds)
    ? [...new Set(input.teamMemberIds.filter((value) => typeof value === 'string'))].slice(0, bookingConfig.maxCrewSize)
    : [];
  const crew = await staffResourceSelection(db, teamMemberIds, branchId);
  const calendarEventId = row.appointment_id
    ? (await db
        .prepare("SELECT provider_event_id FROM calendar_links WHERE appointment_id = ? AND provider = 'google' ORDER BY last_synced_at DESC LIMIT 1")
        .bind(String(row.appointment_id))
        .first<{ provider_event_id: string }>())?.provider_event_id ?? ''
    : '';
  const availability = await deps.availability(env, {
    date: input.date,
    durationMinutes: duration,
    destination,
    branchId,
    crewSize: Math.max(1, teamMemberIds.length || Number(parseFields(row.payload_json).booked_crew_size) || 1),
    ...(crew.bookingResourceIds.length > 0 ? { requiredResourceIds: crew.bookingResourceIds } : {}),
    ...(calendarEventId ? { excludeEventIds: [calendarEventId] } : {}),
  });
  if (!availability.ok) throw new AdminAuthError(409, availability.reason);
  const exact = availability.availability.slots.find(
    (slot) => slot.start === new Date(input.start).toISOString() && slot.end === new Date(input.end).toISOString(),
  );
  if (!exact) throw new AdminAuthError(409, 'slot_unavailable');
  const assigned = teamMemberIds.length > 0
    ? teamMemberIds
    : await resolveCrew(db, [], exact.resourceIds);
  if (assigned.length === 0) throw new AdminAuthError(409, 'crew_unresolved');

  const calendarEnv = (await calendarEnvForBranchWithDb(env, db, branchId)) ?? env;
  if (calendarEventId) {
    const updated = await deps.updateEvent(calendarEnv, calendarEventId, {
      start: exact.start,
      end: exact.end,
      timeZone: branchTimeZone,
      resourceIds: exact.resourceIds,
    });
    if (!updated.ok) throw new AdminAuthError(502, updated.reason ?? 'calendar_write_failed');
  }
  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `UPDATE booking_requests SET requested_date = ?, start_at = ?, end_at = ?, duration_minutes = ?, updated_at = ?
         WHERE id = ?`,
      )
      .bind(input.date, exact.start, exact.end, duration, now(), requestId),
    db
      .prepare('UPDATE booking_holds SET start_at = ?, end_at = ?, expires_at = ? WHERE request_id = ?')
      .bind(exact.start, exact.end, new Date(Date.parse(exact.end) + 30 * 60_000).toISOString(), requestId),
  ];
  if (row.appointment_id) {
    statements.push(
      db
        .prepare(
          `UPDATE appointments SET start_at = ?, end_at = ?, duration_minutes = ?, crew_size = ?, updated_at = ?
           WHERE id = ?`,
        )
        .bind(exact.start, exact.end, duration, assigned.length, now(), String(row.appointment_id)),
      db.prepare('DELETE FROM appointment_resources WHERE appointment_id = ?').bind(String(row.appointment_id)),
      ...assigned.map((memberId) =>
        db
          .prepare(
            `INSERT INTO appointment_resources (appointment_id, team_member_id, role)
             VALUES (?, ?, (SELECT CASE WHEN is_solo = 1 THEN 'solo' WHEN is_lead = 1 THEN 'lead' ELSE 'cleaner' END
                             FROM team_members WHERE id = ?))`,
          )
          .bind(String(row.appointment_id), memberId, memberId),
      ),
    );
  }
  try {
    if (db.batch) await db.batch(statements);
    else for (const statement of statements) await statement.run();
  } catch (error) {
    if (calendarEventId) {
      await deps.updateEvent(calendarEnv, calendarEventId, {
        start: oldStart,
        end: oldEnd,
        timeZone: branchTimeZone,
      }).catch(() => undefined);
    }
    throw new AdminAuthError(502, 'reschedule_recovery_required');
  }
  await audit(db, {
    actorUserId: actor.id,
    action: 'booking.manual_rescheduled',
    entityType: 'booking_request',
    entityId: requestId,
    detail: `${oldStart} -> ${exact.start}`,
  });
  return { ok: true, start: exact.start, end: exact.end, calendarEventId: calendarEventId || null };
}
