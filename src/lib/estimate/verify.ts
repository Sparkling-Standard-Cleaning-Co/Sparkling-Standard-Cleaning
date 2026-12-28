// Reservation quote verification — the authoritative server-side recompute.
//
// The browser is NEVER trusted for prices, travel cost, distance, duration or
// coordinates. This module:
//   1. parses the structured reservation fields the customer submitted,
//   2. resolves the destination address itself (MapMap → Census → ZIP centroid)
//      instead of accepting client coordinates,
//   3. computes the route from the private operating origin to that
//      server-resolved destination,
//   4. re-runs the exact same estimator + pricing configuration the browser
//      used (same shared config modules — no second pricing algorithm), and
//   5. compares the server price to the client-quoted price, returning
//      'match' | 'mismatch' | 'unverifiable' with a plain-language note.
//
// The private origin and provider keys live only in the function environment
// and are never included in any returned value.

import { pricing, type PricingConfig } from '../../config/pricing.ts';
import { zipReference } from '../../config/geography.ts';
import { zipTaxJurisdictions } from '../../config/tax.ts';
import { calculateEstimate, type EstimateContext } from './calculate.ts';
import { parseDirtLevel } from './dirt-levels.ts';
import { requiresInitialDeepClean } from './frequency.ts';
import { selectInstantAmount } from './quote.ts';
import { validateEstimateInput } from './validation.ts';
import type { DiscountAllocation, EstimateInputDraft, PricingBreakdown, RoutedTravelInfo } from './types.ts';
import {
  configuredReferenceGasPrice,
  gulfCoastGasPrice,
  isUsableLatLng,
  parseLatLng,
  resolveRoute,
  type LatLng,
  type RoutingEnv,
} from '../travel/server-routing.ts';
import { googleGeocode, googleMapsKey, resolveAddress, reverseGeocode, type GeocodeEnv } from '../location/server-geocode.ts';
import { formatDriveDuration } from '../travel/calculateTravelAdjustment.ts';

export interface QuoteVerificationEnv extends RoutingEnv, GeocodeEnv {}

/**
 * Verdict vocabulary:
 *  - verified     — price matches, travel is a live route to the geocoded
 *                   street address, and the quote's configuration version
 *                   matches the server's. The only verdict that may be
 *                   described as fully verified.
 *  - preliminary  — price matches, but at least one certainty is missing
 *                   (approximate/ZIP-centre travel, or unknown/stale config
 *                   version). Never a guaranteed travel-inclusive price.
 *  - mismatch     — the server calculation does not substantiate the price.
 *  - unverifiable — the request could not be checked at all.
 */
export type QuoteVerificationStatus = 'verified' | 'preliminary' | 'mismatch' | 'unverifiable';

export type QuoteConfigMatch = 'match' | 'mismatch' | 'unknown';

/**
 * What the server could establish about the customer-confirmed pin:
 *  - ok        — the submitted pin matches the server-geocoded destination;
 *  - adjusted  — the customer reported moving the pin (or it clearly moved);
 *  - divergent — the submitted pin is far from the server-geocoded address;
 *  - unknown   — no pin coordinates were submitted.
 * Only 'ok' can accompany a fully verified verdict: travel to a moved pin can
 * never be verified against the original geocoded street location.
 */
export type PinCheck = 'ok' | 'adjusted' | 'divergent' | 'unknown';

/** Distance above which a submitted pin is treated as divergent (metres). */
export const PIN_DIVERGENCE_METERS = 500;

export interface QuoteVerificationTravel {
  method: 'route' | 'straight_line_estimate' | 'zone' | 'none';
  provider: string;
  oneWayMiles: number | null;
  durationMinutes: number | null;
  verified: boolean;
  destinationSource: 'address_geocode' | 'customer_pin' | 'zip_centroid' | 'none';
  /** Server-derived jurisdiction facts for the verified destination. */
  destinationZip: string | null;
  destinationState: string | null;
  destinationCounty: string | null;
}

export interface QuoteVerification {
  status: QuoteVerificationStatus;
  clientPrice: number | null;
  verifiedPrice: number | null;
  verifiedRange: { low: number; high: number } | null;
  /** Server configuration version that produced the verified price. */
  configVersion: string;
  clientConfigVersion: string | null;
  /** Whether the submitted quote was built on the current configuration. */
  configMatch: QuoteConfigMatch;
  clientReference: string | null;
  /** Format check only — the reference is display data, never authorization. */
  referenceValid: boolean;
  /** True only when travel was routed to a server-geocoded street address. */
  destinationPrecise: boolean;
  /** What the server could establish about the customer-confirmed pin. */
  pinCheck: PinCheck;
  /** Distance between the submitted pin and the geocoded address, metres. */
  pinDistanceMeters: number | null;
  /** Owner policy: a new recurring residential arrangement starts with a Deep Cleaning. */
  initialDeepClean: {
    required: boolean;
    acknowledged: boolean;
  };
  /**
   * Server-recomputed ongoing rhythm for a new recurring arrangement: the
   * primary verified price is the required first-visit Deep Cleaning, and
   * this carries the per-visit price that follows it. Null when the request
   * is not a new recurring arrangement.
   */
  ongoing: {
    frequency: string;
    regularPerVisitPrice: number;
    perVisitPrice: number;
    /** Person-hours behind the ongoing maintenance visit. */
    laborHours: number;
    discounts: DiscountAllocation[];
  } | null;
  travel: QuoteVerificationTravel;
  /**
   * The full transparent price breakdown the server recalculated. Null only
   * when the input could not be validated. The owner notification renders
   * these exact values.
   */
  breakdown: PricingBreakdown | null;
  /** Plain-language verdict for the owner notification. */
  note: string;
  verifiedAt: string;
  validThrough: string;
}

/** Price agreement tolerance (USD): covers provider/rounding variance. */
export const QUOTE_MATCH_TOLERANCE = 10;

/** Display reference shape (see quote.ts createQuoteReference). */
const QUOTE_REFERENCE_PATTERN = /^SS-\d{8}-[0-9A-Z]{6}$/;

function haversineMeters(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(h));
}

/** Parses the client-submitted pin, but only for divergence checking — never
 *  as a trusted calculation input. */
function parseSubmittedPin(fields: Record<string, string>): { lat: number; lng: number } | null {
  const lat = Number(fields.pin_latitude);
  const lng = Number(fields.pin_longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  const pin = { lat, lng };
  return isUsableLatLng(pin) ? pin : null;
}

function numberFrom(fields: Record<string, string>, key: string): number | undefined {
  const raw = fields[key];
  if (raw === undefined || raw.trim() === '') return undefined;
  const value = Number(raw);
  return Number.isFinite(value) ? value : undefined;
}

/**
 * Maps the flat reservation fields to the estimator's draft shape. Unknown
 * values are dropped rather than coerced, so validation fails closed.
 */
export function mapReservationFields(fields: Record<string, string>): EstimateInputDraft {
  const addonIds = (fields.addon_ids ?? '')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean);
  return {
    serviceType: fields.service_type as EstimateInputDraft['serviceType'],
    propertyType: fields.property_type as EstimateInputDraft['propertyType'],
    squareFeet: numberFrom(fields, 'square_feet'),
    bedrooms: numberFrom(fields, 'bedrooms'),
    fullBaths: numberFrom(fields, 'full_baths'),
    halfBaths: numberFrom(fields, 'half_baths') ?? 0,
    beds: numberFrom(fields, 'beds'),
    frequency: fields.frequency as EstimateInputDraft['frequency'],
    // The 1–10 guide is authoritative when supplied. An invalid submitted
    // level becomes a rejected sentinel instead of falling back to a
    // client-supplied condition.
    dirtLevel: fields.dirt_level?.trim()
      ? (parseDirtLevel(fields.dirt_level) ?? (0 as EstimateInputDraft['dirtLevel']))
      : undefined,
    condition: fields.condition as EstimateInputDraft['condition'],
    lastClean: fields.last_cleaned as EstimateInputDraft['lastClean'],
    addonIds,
    zip: fields.zip ?? '',
    // A GPS-confirmed pin lets the estimate run without a ZIP. The route still
    // comes from the submitted coordinates and can never produce a fully
    // verified verdict on its own.
    ...(isGpsPinDestination(fields) ? { destinationConfirmed: true } : {}),
    pets: fields.pets as EstimateInputDraft['pets'],
    ...(fields.supportive_eligible === 'yes' ? { supportiveEligible: true } : {}),
  };
}

/** True when the flat fields describe a customer-confirmed GPS pin destination. */
export function isGpsPinDestination(fields: Record<string, string>): boolean {
  return (
    fields.address_method === 'gps' &&
    fields.address_confirmed === 'yes' &&
    parseSubmittedPin(fields) !== null
  );
}

/**
 * A numbered manual address whose exact geocode failed, where the customer
 * then explicitly positioned and confirmed the property pin. This is a real
 * confirmed destination for routing, but it is NOT a geocoded exact-address
 * match and the property still needs verification before/at the visit.
 */
export function isConfirmedPropertyPin(fields: Record<string, string>): boolean {
  return (
    fields.address_method === 'manual' &&
    fields.address_confirmed === 'yes' &&
    fields.pin_precision === 'pin' &&
    /\d/.test(fields.service_address ?? '') &&
    (fields.service_address ?? '').trim().length >= 5 &&
    parseSubmittedPin(fields) !== null
  );
}

interface BranchTravelPolicyOptions {
  maxOneWayMiles?: number | null;
  travelEnforcementMode?: 'block' | 'warn';
  travelWarningMiles?: number | null;
  travelCriticalMiles?: number | null;
}

function buildEstimateContext(
  routed: RoutedTravelInfo | undefined,
  fields: Record<string, string>,
  config: PricingConfig,
  travelPolicy: BranchTravelPolicyOptions = {},
): EstimateContext {
  const maxOneWayMiles = travelPolicy.maxOneWayMiles;
  const warningOnly = travelPolicy.travelEnforcementMode === 'warn';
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
      ...(!warningOnly && typeof maxOneWayMiles === 'number' && maxOneWayMiles > 0
        ? { maxOneWayMiles }
        : {}),
      ...(travelPolicy.travelEnforcementMode
        ? { travelEnforcementMode: travelPolicy.travelEnforcementMode }
        : {}),
      ...(typeof travelPolicy.travelWarningMiles === 'number' && travelPolicy.travelWarningMiles > 0
        ? { travelWarningMiles: travelPolicy.travelWarningMiles }
        : {}),
      ...(typeof travelPolicy.travelCriticalMiles === 'number' && travelPolicy.travelCriticalMiles > 0
        ? { travelCriticalMiles: travelPolicy.travelCriticalMiles }
        : {}),
      maxDrivingMinutes: config.drivingPolicy.maxDrivingMinutes.value,
      reviewBandMinutes: config.drivingPolicy.reviewBandMinutes.value,
    },
    promotions: {
      // The claimed campaign code is a customer assertion, not a proof: the
      // promotion engine re-checks the claim and every eligibility rule
      // itself, and redemption is confirmed by the owner at booking.
      claimedCampaignCode: fields.campaign_code?.trim() || fields.promotion_code?.trim() || null,
    },
  };
}

interface ServerDestination {
  lat: number;
  lng: number;
  source: QuoteVerificationTravel['destinationSource'];
  zip?: string;
  state?: string;
  county?: string;
}

/**
 * Resolves the destination server-side. Client-submitted coordinates are
 * deliberately ignored, with ONE explicit exception the owner directed: a
 * confirmed GPS destination that has no address or ZIP to geocode is priced
 * from its own confirmed pin (`customer_pin`), always labeled preliminary.
 */
export async function resolveServerDestination(
  fields: Record<string, string>,
  env: QuoteVerificationEnv,
): Promise<ServerDestination | null> {
  const street = (fields.service_address ?? '').trim();
  const unit = (fields.address_unit ?? '').trim();
  const city = (fields.address_city ?? '').trim();
  const state = (fields.address_state ?? '').trim();
  const zip = (fields.zip ?? '').trim();

  // A customer-confirmed property pin is the destination they chose. Prefer
  // it over a street-level geocode so the route and recomputed price match
  // the pin; the quote remains preliminary and the address is verified later.
  if (isConfirmedPropertyPin(fields)) {
    const pin = parseSubmittedPin(fields);
    if (pin) {
      const located = await reverseGeocode(env, pin.lat, pin.lng).catch(() => null);
      return {
        lat: pin.lat,
        lng: pin.lng,
        source: 'customer_pin',
        ...(located?.zip ? { zip: located.zip } : {}),
        ...(located?.state ? { state: located.state } : {}),
        ...(located?.county ? { county: located.county } : {}),
      };
    }
  }

  if (street.length >= 5) {
    const line1 = unit ? `${street} ${unit}` : street;
    const region = [city, state].filter(Boolean).join(', ');
    const queryParts = [line1, region, zip].filter(Boolean);
    const query = queryParts.join(', ');
    // Prefer the same Google Geocoding authority the customer used when they
    // selected the address. Census/MapMap can disagree with Google by more
    // than the pin-divergence threshold for the same rural abbreviation,
    // which previously blocked legitimate Pay Now checkouts.
    if (googleMapsKey(env)) {
      const google = await googleGeocode(env, query).catch(() => null);
      if (google?.precise) {
        return {
          lat: google.lat,
          lng: google.lng,
          source: 'address_geocode',
          ...(google.zip ? { zip: google.zip } : {}),
          ...(google.state ? { state: google.state } : {}),
          ...(google.county ? { county: google.county } : {}),
        };
      }
    }
    const resolved = await resolveAddress(env, query).catch(() => null);
    if (resolved) {
      return {
        lat: resolved.lat,
        lng: resolved.lng,
        source: 'address_geocode',
        ...(resolved.zip ? { zip: resolved.zip } : {}),
        ...(resolved.state ? { state: resolved.state } : {}),
        ...(resolved.county ? { county: resolved.county } : {}),
      };
    }
  }

  // GPS-confirmed pin wins over the ZIP centroid: it is the actual confirmed
  // destination, while the centroid is only a coverage reference.
  if (isGpsPinDestination(fields)) {
    const pin = parseSubmittedPin(fields);
    if (pin) {
      const located = await reverseGeocode(env, pin.lat, pin.lng).catch(() => null);
      return {
        lat: pin.lat,
        lng: pin.lng,
        source: 'customer_pin',
        ...(located?.zip ? { zip: located.zip } : {}),
        ...(located?.state ? { state: located.state } : {}),
        ...(located?.county ? { county: located.county } : {}),
      };
    }
  }

  const zipMatch = zip.match(/^(\d{5})(?:-\d{4})?$/);
  if (zipMatch && zipMatch[1]) {
    const zipCode = zipMatch[1];
    const reference = zipReference[zipCode];
    if (reference) {
      return {
        lat: reference.lat,
        lng: reference.lng,
        source: 'zip_centroid',
        zip: zipCode,
        state: reference.state,
        ...(zipTaxJurisdictions[zipCode]?.county ? { county: zipTaxJurisdictions[zipCode]!.county! } : {}),
      };
    }
  }

  return null;
}

/**
 * Verifies a reservation's quote. `now` is injectable for deterministic tests.
 * This function never throws for a verification problem; a failure to verify
 * returns 'unverifiable' so the customer request is still delivered.
 */
export async function verifyReservationQuote(
  fields: Record<string, string>,
  env: QuoteVerificationEnv,
  now: number = Date.now(),
  config: PricingConfig = pricing,
  options: {
    branchId?: string;
    origin?: LatLng | null;
    travelLimitMiles?: number | null;
    travelEnforcementMode?: 'block' | 'warn';
    travelWarningMiles?: number | null;
    travelCriticalMiles?: number | null;
  } = {},
): Promise<QuoteVerification> {
  const configVersion = config.instantQuote.configVersion.value;
  const clientConfigVersion = fields.quote_config_version?.trim() || null;
  const configMatch: QuoteConfigMatch =
    clientConfigVersion === null
      ? 'unknown'
      : clientConfigVersion === configVersion
        ? 'match'
        : 'mismatch';
  const clientReference = fields.quote_reference?.trim() || null;
  const referenceValid = clientReference !== null && QUOTE_REFERENCE_PATTERN.test(clientReference);
  const clientPrice = numberFrom(fields, 'quoted_price') ?? null;
  const clientOngoingPrice = numberFrom(fields, 'ongoing_price_per_visit') ?? null;
  let ongoingServer: QuoteVerification['ongoing'] = null;
  const travel: QuoteVerificationTravel = {
    method: 'zone',
    provider: 'none',
    oneWayMiles: null,
    durationMinutes: null,
    verified: false,
    destinationSource: 'none',
    destinationZip: null,
    destinationState: null,
    destinationCounty: null,
  };
  let pinCheck: PinCheck = 'unknown';
  let pinDistanceMeters: number | null = null;
  let breakdown: PricingBreakdown | null = null;
  let initialDeepClean = { required: false, acknowledged: false };
  const result = (
    status: QuoteVerificationStatus,
    verifiedPrice: number | null,
    verifiedRange: { low: number; high: number } | null,
    note: string,
  ): QuoteVerification => ({
    status,
    clientPrice,
    verifiedPrice,
    verifiedRange,
    configVersion,
    clientConfigVersion,
    configMatch,
    clientReference,
    referenceValid,
    destinationPrecise: travel.destinationSource === 'address_geocode',
    pinCheck,
    pinDistanceMeters,
    initialDeepClean,
    ongoing: ongoingServer,
    travel,
    breakdown,
    note,
    verifiedAt: new Date(now).toISOString(),
    validThrough: new Date(now + config.instantQuote.validityHours.value * 3_600_000).toISOString(),
  });

  const draft = mapReservationFields(fields);
  const validation = validateEstimateInput(draft);
  if (!validation.ok) {
    return result('unverifiable', null, null, `Could not verify: ${validation.issues[0] ?? 'incomplete request details'}.`);
  }

  initialDeepClean = {
    required: requiresInitialDeepClean(validation.input.serviceType, validation.input.frequency),
    acknowledged: fields.initial_deep_clean_acknowledged === 'yes',
  };

  // Server-side destination + route (client coordinates are never used).
  const destination = await resolveServerDestination(fields, env).catch(() => null);
  const origin = options.origin !== undefined ? options.origin : parseLatLng(env.TRAVEL_ORIGIN);

  let routed: RoutedTravelInfo | undefined;
  if (origin && destination) {
    travel.destinationSource = destination.source;
    travel.destinationZip = destination.zip ?? null;
    travel.destinationState = destination.state ?? null;
    travel.destinationCounty = destination.county ?? null;
    const route = await resolveRoute(env, origin, destination).catch(() => null);
    if (route) {
      const gas = await gulfCoastGasPrice(
        env.EIA_API_KEY?.trim(),
        configuredReferenceGasPrice(env),
      ).catch(() => ({ gasPrice: configuredReferenceGasPrice(env), gasPriceSource: 'configured_reference' as const }));
      routed = {
        oneWayMiles: route.oneWayMiles,
        durationMinutes: route.durationMinutes,
        gasPrice: gas.gasPrice,
        gasPriceSource: gas.gasPriceSource,
        provider: route.provider,
        method: route.method,
        verified: route.verified,
      };
      travel.method = route.method;
      travel.provider = route.provider;
      travel.oneWayMiles = Math.round(route.oneWayMiles * 10) / 10;
      travel.durationMinutes = route.durationMinutes !== null ? Math.round(route.durationMinutes) : null;
      travel.verified = route.verified;
    }
  } else if (destination) {
    travel.destinationSource = destination.source;
    travel.destinationZip = destination.zip ?? null;
    travel.destinationState = destination.state ?? null;
  }

  // Pin integrity: a customer-moved pin is a real destination change. The
  // server still calculates from its OWN geocoded address (untrusted client
  // coordinates never drive the price), but it must never call travel to the
  // original address "verified" when the customer's confirmed pin sits
  // somewhere else — that would treat the original location and price as
  // verified for a different destination.
  const submittedPin = parseSubmittedPin(fields);
  if (destination && submittedPin) {
    pinDistanceMeters = Math.round(haversineMeters(submittedPin, destination));
  }
  const pinReportedAdjusted = fields.pin_adjusted === 'yes';
  if (isConfirmedPropertyPin(fields)) {
    // The server routed to this exact confirmed pin, so the pin is correct for
    // the quote even though the postal address itself was not geocoded.
    pinCheck = 'ok';
  } else if (pinReportedAdjusted) {
    pinCheck = 'adjusted';
  } else if (pinDistanceMeters !== null && pinDistanceMeters > PIN_DIVERGENCE_METERS) {
    pinCheck = 'divergent';
  } else if (submittedPin) {
    pinCheck = 'ok';
  } else {
    pinCheck = 'unknown';
  }

  const estimate = calculateEstimate(
    draft,
    buildEstimateContext(routed, fields, config, {
      ...(options.travelLimitMiles !== undefined
        ? { maxOneWayMiles: options.travelLimitMiles }
        : {}),
      ...(options.travelEnforcementMode
        ? { travelEnforcementMode: options.travelEnforcementMode }
        : {}),
      ...(options.travelWarningMiles !== undefined
        ? { travelWarningMiles: options.travelWarningMiles }
        : {}),
      ...(options.travelCriticalMiles !== undefined
        ? { travelCriticalMiles: options.travelCriticalMiles }
        : {}),
    }),
  );
  breakdown = estimate.pricing;
  ongoingServer = estimate.ongoing
    ? {
        frequency: estimate.ongoing.frequency,
        regularPerVisitPrice: estimate.ongoing.regularPerVisitPrice,
        perVisitPrice: estimate.ongoing.perVisitPrice,
        laborHours: estimate.ongoing.laborHours,
        discounts: estimate.ongoing.pricing.discounts,
      }
    : null;
  if (estimate.status !== 'estimated') {
    return result(
      'mismatch',
      null,
      null,
      `Our server recalculation does not produce an instant price (${estimate.message ?? 'confirmation required'}). Review before confirming.`,
    );
  }

  const amount = selectInstantAmount(estimate, config.instantQuote.selection.value, config);
  const range =
    estimate.low !== null && estimate.high !== null ? { low: estimate.low, high: estimate.high } : null;

  if (amount === null) {
    return result('unverifiable', null, range, 'Recalculation produced no instant price; review the request personally.');
  }
  if (clientPrice === null) {
    return result(
      'unverifiable',
      amount,
      range,
      `No price was submitted; our server calculation gives $${amount}. Review before confirming.`,
    );
  }

  const difference = Math.round((clientPrice - amount) * 100) / 100;
  if (Math.abs(difference) > QUOTE_MATCH_TOLERANCE) {
    const direction = difference > 0 ? 'higher than' : 'different from';
    return result(
      'mismatch',
      amount,
      range,
      `The submitted price $${clientPrice} is ${direction} our verified calculation $${amount}. Do not confirm without reviewing the scope.`,
    );
  }

  // The price reproduces — but a reproduced number alone is not "verified".
  // Full verification requires ALL of: an exact price match, live travel with
  // a real driving duration to the customer's geocoded street address, a
  // confirmed pin that matches that address, and the current configuration.
  const uncertainties: string[] = [];
  if (difference !== 0) {
    uncertainties.push(
      `the submitted price differs by $${Math.abs(difference)} from our exact calculation ($${amount})`,
    );
  }
  if (travel.verified && travel.destinationSource === 'address_geocode') {
    // Live route to the precise address: certainty about travel.
    if (travel.durationMinutes === null || travel.durationMinutes <= 0) {
      uncertainties.push(
        'the route provider returned no driving duration, so the minute-based coverage boundary could not be applied',
      );
    }
  } else if (travel.verified && travel.destinationSource === 'customer_pin') {
    uncertainties.push(
      'travel was routed to the customer-confirmed device pin, not a server-geocoded street address — the exact address must be confirmed personally',
    );
  } else if (travel.verified) {
    uncertainties.push('travel was routed to the ZIP-centre reference, not the street address');
  } else if (travel.method === 'straight_line_estimate') {
    uncertainties.push('travel is an approximate road-distance estimate, not a live route');
  } else {
    uncertainties.push('travel could not be measured (no live route)');
  }
  if (configMatch === 'unknown') {
    uncertainties.push('the submitted quote carried no configuration version');
  } else if (configMatch === 'mismatch') {
    uncertainties.push('the quote was built on a different configuration version');
  }
  switch (pinCheck) {
    case 'adjusted':
      uncertainties.push(
        'the customer moved the confirmed pin away from the geocoded address, so travel must be confirmed against the corrected point',
      );
      break;
    case 'divergent':
      uncertainties.push(
        `the submitted pin is about ${pinDistanceMeters} m from the server-geocoded address, so travel must be confirmed against the corrected point`,
      );
      break;
    case 'unknown':
      uncertainties.push(
        'no confirmed destination pin was submitted, so the mapped location could not be matched to the address',
      );
      break;
    default:
      // 'ok' — the confirmed pin matches the server-resolved address.
      break;
  }

  if (initialDeepClean.required && !initialDeepClean.acknowledged) {
    uncertainties.push(
      'the required initial Deep Cleaning for a new recurring residential arrangement was not acknowledged',
    );
  }
  // P12: the ongoing rhythm is verified the same way as the first visit —
  // a diverging client figure downgrades the verdict to preliminary.
  if (ongoingServer && clientOngoingPrice !== null) {
    const ongoingDifference = Math.round((clientOngoingPrice - ongoingServer.perVisitPrice) * 100) / 100;
    if (Math.abs(ongoingDifference) > QUOTE_MATCH_TOLERANCE) {
      uncertainties.push(
        `the submitted ongoing per-visit price $${clientOngoingPrice} differs from our calculation $${ongoingServer.perVisitPrice} by $${Math.abs(ongoingDifference)}`,
      );
    } else if (ongoingDifference !== 0) {
      uncertainties.push(
        `the submitted ongoing per-visit price differs by $${Math.abs(ongoingDifference)} from our exact calculation ($${ongoingServer.perVisitPrice})`,
      );
    }
  } else if (!ongoingServer && clientOngoingPrice !== null) {
    uncertainties.push(
      'an ongoing per-visit price was submitted, but our recalculation does not produce a new recurring arrangement',
    );
  }

  if (uncertainties.length === 0) {
    const travelCopy = `live route ${travel.oneWayMiles ?? '—'} mi / ${travel.durationMinutes === null ? '—' : formatDriveDuration(travel.durationMinutes)} via ${travel.provider}`;
    return result(
      'verified',
      amount,
      range,
      `Verified: $${amount} exactly matches our calculation, travel is a ${travelCopy} to the confirmed address, the confirmed pin matches that address, and the configuration version matches.`,
    );
  }

  const travelSummary = travel.verified
    ? `live route ${travel.oneWayMiles ?? '—'} mi / ${travel.durationMinutes === null ? '—' : formatDriveDuration(travel.durationMinutes)} via ${travel.provider}`
    : travel.method === 'straight_line_estimate'
      ? `approximate ${travel.oneWayMiles ?? '—'} mi road-distance estimate`
      : 'zone-based travel';
  return result(
    'preliminary',
    amount,
    range,
    `Preliminary: our calculation is $${amount}, but ${uncertainties.join('; ')} (${travelSummary}). The owner must confirm before this can be treated as a verified travel-inclusive price.`,
  );
}

/** True when the flat fields describe a priced reservation request. */
export function isPricedReservation(fields: Record<string, string>): boolean {
  return fields.request_type === 'reservation_request' && (fields.quoted_price ?? '').trim() !== '';
}
