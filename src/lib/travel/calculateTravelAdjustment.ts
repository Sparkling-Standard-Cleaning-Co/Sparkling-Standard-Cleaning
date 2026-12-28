// Travel adjustment math — pure functions, no I/O. Used by the offline zone
// fallback in the browser and by the serverless route function when real
// routing data exists.
//
// PRESENTATION RULE (directive §34): the adjustment is incorporated into the
// estimate total. Customers are never shown a gas-surcharge line item.

import { zonePolicy } from '../../config/geography.ts';
import { travelConfig } from '../../config/estimators/travel.ts';
import type { ServiceZone, TravelEstimate, RoutedTravelInfo } from '../estimate/types.ts';

/** Customer-facing duration: 390 -> "6 hours and 30 minutes". */
export function formatDriveDuration(totalMinutes: number): string {
  const minutes = Math.max(0, Math.round(totalMinutes));
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  if (hours === 0) return `${remainder} minute${remainder === 1 ? '' : 's'}`;
  const hourLabel = `${hours} hour${hours === 1 ? '' : 's'}`;
  if (remainder === 0) return hourLabel;
  return `${hourLabel} and ${remainder} minute${remainder === 1 ? '' : 's'}`;
}

export interface TravelCalculationInput {
  zone: ServiceZone;
  /** Present only when the serverless routing function answered. */
  routed?: RoutedTravelInfo | undefined;
  includedOneWayMiles: number;
  /** Vehicle efficiency used by the server-side route calculation. */
  mpg: number;
  wearPerMile: number;
  referenceGasPrice: number;
  zoneAdjustments: { core: number; surrounding: number };
  maxInstantDistanceMiles: number;
  /** Branch-specific one-way travel limit (editable owner setting). */
  maxOneWayMiles?: number | undefined;
  /** Branch travel policy. `warn` keeps warnings internal and non-blocking. */
  travelEnforcementMode?: 'block' | 'warn' | undefined;
  /** Configurable branch warning threshold (one-way miles). */
  travelWarningMiles?: number | undefined;
  /** Configurable branch critical-warning threshold (one-way miles). */
  travelCriticalMiles?: number | undefined;
  /** Ordinary driving-time boundary in minutes (defaults to the shared config). */
  maxDrivingMinutes?: number | undefined;
  /** Additional review band beyond the boundary (defaults to the shared config). */
  reviewBandMinutes?: number | undefined;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Route-mode adjustment: round-trip fuel for the miles beyond the included
 * allowance, plus a per-mile wear allowance. Never negative.
 */
export function routedAdjustment(input: {
  oneWayMiles: number;
  includedOneWayMiles: number;
  mpg: number;
  gasPrice: number;
  wearPerMile: number;
}): number {
  const extraOneWay = Math.max(0, input.oneWayMiles - input.includedOneWayMiles);
  const roundTripMiles = extraOneWay * 2;
  const safeMpg = input.mpg > 0 ? input.mpg : 24;
  const fuel = (roundTripMiles / safeMpg) * input.gasPrice;
  const wear = roundTripMiles * input.wearPerMile;
  return round2(fuel + wear);
}

export function calculateTravelAdjustment(input: TravelCalculationInput): TravelEstimate {
  const policy = zonePolicy[input.zone];

  if (input.routed) {
    const gasPrice = input.routed.gasPrice ?? input.referenceGasPrice;
    const gasPriceSource =
      input.routed.gasPrice === null ? ('configured_reference' as const) : input.routed.gasPriceSource;
    const adjustment = routedAdjustment({
      oneWayMiles: input.routed.oneWayMiles,
      includedOneWayMiles: input.includedOneWayMiles,
      mpg: input.mpg,
      gasPrice,
      wearPerMile: input.wearPerMile,
    });

    // Driving-time policy (owner-approved boundary + review band). When the
    // provider answered with a duration, minutes decide eligibility — not the
    // provisional ZIP zone and not straight-line miles. In `warn` branch mode
    // (Tampa Bay) the configured service area controls eligibility and these
    // thresholds create internal operational warnings instead of blocking.
    const warningOnly = input.travelEnforcementMode === 'warn';
    const maxMinutes = input.maxDrivingMinutes ?? travelConfig.maxDrivingMinutes;
    const reviewBand = input.reviewBandMinutes ?? travelConfig.reviewBandMinutes;
    const durationMinutes =
      typeof input.routed.durationMinutes === 'number' && input.routed.durationMinutes > 0
        ? input.routed.durationMinutes
        : null;

    let drivingTimeStatus: TravelEstimate['drivingTimeStatus'];
    let requiresManualConfirmation = false;
    let reason: string | undefined;

    if (durationMinutes !== null) {
      if (durationMinutes <= maxMinutes) {
        drivingTimeStatus = 'within';
      } else if (durationMinutes <= maxMinutes + reviewBand) {
        drivingTimeStatus = 'review_band';
        requiresManualConfirmation = !warningOnly;
        reason = warningOnly
          ? `About ${formatDriveDuration(durationMinutes)} of driving is beyond the typical local travel time; our team will review travel operationally.`
          : `About ${formatDriveDuration(durationMinutes)} of driving is just beyond our usual instant-estimate boundary, so we confirm it personally before booking.`;
      } else {
        drivingTimeStatus = 'beyond';
        requiresManualConfirmation = !warningOnly;
        reason = warningOnly
          ? `About ${formatDriveDuration(durationMinutes)} of driving is a long trip; our team will review travel operationally.`
          : `About ${formatDriveDuration(durationMinutes)} of driving is beyond our usual service boundary — send a request anyway and we will tell you honestly whether we can help.`;
      }
    } else {
      // Distance-only provider answer: keep the hard safety cap only in the
      // legacy blocking policy.
      if (!warningOnly) {
        requiresManualConfirmation = input.routed.oneWayMiles > input.maxInstantDistanceMiles;
        if (requiresManualConfirmation) {
          reason = `Route distance (${Math.round(input.routed.oneWayMiles)} mi one way) exceeds the instant-estimate range; travel is confirmed personally.`;
        }
      }
    }
    if (
      !warningOnly &&
      typeof input.maxOneWayMiles === 'number' &&
      Number.isFinite(input.maxOneWayMiles) &&
      input.maxOneWayMiles > 0 &&
      input.routed.oneWayMiles > input.maxOneWayMiles
    ) {
      drivingTimeStatus = 'beyond';
      requiresManualConfirmation = true;
      reason = `This branch's current one-way travel limit is ${Math.round(input.maxOneWayMiles)} miles; this address is ${Math.round(input.routed.oneWayMiles)} miles away and needs personal confirmation.`;
    }

    const warningThreshold =
      typeof input.travelWarningMiles === 'number' && input.travelWarningMiles > 0
        ? input.travelWarningMiles
        : warningOnly
          ? 25
          : 0;
    const criticalThreshold =
      typeof input.travelCriticalMiles === 'number' && input.travelCriticalMiles > 0
        ? input.travelCriticalMiles
        : warningOnly
          ? Math.max(50, warningThreshold)
          : 0;
    let operationalTravelWarning: TravelEstimate['operationalTravelWarning'] = 'none';
    let operationalTravelWarningReason: string | undefined;
    const miles = input.routed.oneWayMiles;
    if (criticalThreshold > 0 && miles > criticalThreshold) {
      operationalTravelWarning = 'critical';
      operationalTravelWarningReason = `Estimated one-way travel is ${Math.round(miles)} miles, above the ${Math.round(criticalThreshold)}-mile elevated review threshold.`;
    } else if (warningThreshold > 0 && miles > warningThreshold) {
      operationalTravelWarning = 'warning';
      operationalTravelWarningReason = `Estimated one-way travel is ${Math.round(miles)} miles, above the ${Math.round(warningThreshold)}-mile warning threshold.`;
    } else if (
      warningOnly &&
      durationMinutes !== null &&
      durationMinutes > maxMinutes &&
      operationalTravelWarning === 'none'
    ) {
      operationalTravelWarning = 'warning';
      operationalTravelWarningReason = `Estimated driving time is about ${formatDriveDuration(durationMinutes)}.`;
    }

    return {
      mode: 'routed',
      zone: input.zone,
      oneWayMiles: input.routed.oneWayMiles,
      roundTripMiles: input.routed.oneWayMiles * 2,
      durationMinutes,
      ...(drivingTimeStatus ? { drivingTimeStatus } : {}),
      gasPricePerGallon: gasPrice,
      gasPriceSource,
      adjustment,
      requiresManualConfirmation,
      ...(operationalTravelWarning !== 'none'
        ? {
            operationalTravelWarning,
            ...(operationalTravelWarningReason
              ? { operationalTravelWarningReason }
              : {}),
          }
        : {}),
      method: input.routed.method === 'route' ? 'route' : 'straight_line_estimate',
      verified: input.routed.verified === true || input.routed.method === 'route',
      ...(reason ? { reason } : {}),
    };
  }

  if (input.zone === 'core' || input.zone === 'surrounding') {
    return {
      mode: 'zone',
      zone: input.zone,
      oneWayMiles: null,
      roundTripMiles: null,
      durationMinutes: null,
      gasPricePerGallon: null,
      gasPriceSource: 'none',
      adjustment: input.zoneAdjustments[input.zone],
      requiresManualConfirmation: false,
      method: 'zone',
      verified: false,
    };
  }

  return {
    mode: input.zone === 'extended' || input.zone === 'outside' ? 'zone' : 'unavailable',
    zone: input.zone,
    oneWayMiles: null,
    roundTripMiles: null,
    durationMinutes: null,
    gasPricePerGallon: null,
    gasPriceSource: 'none',
    adjustment: 0,
    requiresManualConfirmation: !policy.instantEstimate,
    method: 'none',
    verified: false,
    reason: policy.manualReason,
  };
}
