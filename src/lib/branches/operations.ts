// Server-owned branch operating profile derived from the durable branch row.
// This is the single source for branch travel origins, branch hours and
// branch capacity so public and administrative paths cannot drift.
import type { D1Database } from '../admin/d1.ts';
import {
  BRANCH_PENSACOLA,
  branchConfig,
  type BranchId,
  type TravelEnforcementMode,
} from '../../config/branches.ts';
import { parseLatLng, type LatLng } from '../travel/server-routing.ts';

export const DEFAULT_WORKDAYS: ReadonlyArray<number> = [0, 1, 2, 3, 4, 5, 6];
export const DEFAULT_OPEN_TIME = '07:00';
export const DEFAULT_CLOSE_TIME = '19:00';

export interface BranchOperatingHours {
  label: string;
  workdayStart: string;
  workdayEnd: string;
  workdays: number[];
  holidays: string[];
}

export type TravelOriginSource = 'branch_settings' | 'environment' | 'not_configured';

export interface BranchTravelOrigin {
  origin: LatLng | null;
  source: TravelOriginSource;
}

function validTime(value: unknown, fallback: string): string {
  const text = typeof value === 'string' ? value.trim() : '';
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(text) ? text : fallback;
}

function validHoliday(value: unknown): string | null {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const parsed = new Date(`${text}T12:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === text ? text : null;
}

export function normalizeBranchHours(
  hoursInput: unknown,
  holidayInput?: unknown,
  fallbackLabel = '',
): BranchOperatingHours {
  let parsed: Record<string, unknown> = {};
  if (typeof hoursInput === 'string' && hoursInput.trim()) {
    try {
      const value = JSON.parse(hoursInput) as unknown;
      if (value && typeof value === 'object' && !Array.isArray(value)) parsed = value as Record<string, unknown>;
    } catch {
      parsed = {};
    }
  } else if (hoursInput && typeof hoursInput === 'object' && !Array.isArray(hoursInput)) {
    parsed = hoursInput as Record<string, unknown>;
  }
  const workdays = Array.isArray(parsed.workdays)
    ? parsed.workdays
        .map(Number)
        .filter((day) => Number.isInteger(day) && day >= 0 && day <= 6)
    : [...DEFAULT_WORKDAYS];
  let holidayValues: unknown = parsed.holidays;
  if (typeof holidayInput === 'string' && holidayInput.trim()) {
    try {
      holidayValues = JSON.parse(holidayInput);
    } catch {
      holidayValues = holidayInput.split(/[\s,]+/);
    }
  } else if (Array.isArray(holidayInput)) {
    holidayValues = holidayInput;
  }
  const holidays = (Array.isArray(holidayValues) ? holidayValues : [])
    .map(validHoliday)
    .filter((entry): entry is string => Boolean(entry));
  return {
    label: typeof parsed.label === 'string' && parsed.label.trim() ? parsed.label.trim() : fallbackLabel,
    workdayStart: validTime(parsed.workdayStart, DEFAULT_OPEN_TIME),
    workdayEnd: validTime(parsed.workdayEnd, DEFAULT_CLOSE_TIME),
    workdays: workdays.length ? [...new Set(workdays)].sort() : [...DEFAULT_WORKDAYS],
    holidays: [...new Set(holidays)].sort(),
  };
}

export async function branchOperatingHours(
  db: D1Database | null | undefined,
  branchId: string,
  fallbackLabel = '',
): Promise<BranchOperatingHours> {
  if (!db) return normalizeBranchHours({}, undefined, fallbackLabel);
  try {
    const row = await db
      .prepare('SELECT hours_json, holidays_json FROM branches WHERE id = ? LIMIT 1')
      .bind(branchId)
      .first<{ hours_json?: string; holidays_json?: string }>();
    return normalizeBranchHours(row?.hours_json, row?.holidays_json, fallbackLabel);
  } catch {
    try {
      const row = await db
        .prepare('SELECT hours_json FROM branches WHERE id = ? LIMIT 1')
        .bind(branchId)
        .first<{ hours_json?: string }>();
      return normalizeBranchHours(row?.hours_json, undefined, fallbackLabel);
    } catch {
      return normalizeBranchHours({}, undefined, fallbackLabel);
    }
  }
}

/**
 * Resolves the travel origin for a branch. The saved branch dispatch origin is
 * authoritative for every branch. The legacy TRAVEL_ORIGIN environment value
 * is a Pensacola-only compatibility fallback; Tampa Bay must never borrow the
 * Pensacola operating origin.
 */
export async function branchTravelOrigin(
  db: D1Database | null | undefined,
  branchId: string,
  env: { TRAVEL_ORIGIN?: string } = {},
): Promise<BranchTravelOrigin> {
  if (db) {
    try {
      const row = await db
        .prepare('SELECT origin_lat, origin_lng FROM branches WHERE id = ? LIMIT 1')
        .bind(branchId)
        .first<{ origin_lat?: number | null; origin_lng?: number | null }>();
      if (
        row?.origin_lat !== null &&
        row?.origin_lat !== undefined &&
        row?.origin_lng !== null &&
        row?.origin_lng !== undefined
      ) {
        const origin = parseLatLng(`${Number(row.origin_lat)},${Number(row.origin_lng)}`);
        if (origin) return { origin, source: 'branch_settings' };
      }
    } catch {
      // Fall through to compatibility environment handling below.
    }
  }
  if (branchId === BRANCH_PENSACOLA) {
    const origin = parseLatLng(env.TRAVEL_ORIGIN);
    if (origin) return { origin, source: 'environment' };
  }
  return { origin: null, source: 'not_configured' };
}

export interface BranchTravelPolicy {
  mode: TravelEnforcementMode;
  /** Legacy hard one-way limit used only while mode is `block`. */
  limitMiles: number;
  /** One-way mileage threshold that raises an internal operational warning. */
  warningMiles: number;
  /** One-way mileage threshold that raises an elevated travel warning. */
  criticalMiles: number;
}

function positiveNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.min(500, number) : null;
}

export async function branchTravelLimit(
  db: D1Database | null | undefined,
  branchId: string,
): Promise<number> {
  if (db) {
    try {
      const row = await db
        .prepare('SELECT travel_limit_miles FROM branches WHERE id = ? LIMIT 1')
        .bind(branchId)
        .first<{ travel_limit_miles?: number | null }>();
      const value = positiveNumber(row?.travel_limit_miles);
      if (value !== null) return value;
    } catch {
      // Older database before the branch travel limit column was populated.
    }
  }
  return branchConfig(branchId)?.travelLimitMiles ?? 0;
}

/**
 * Single branch travel policy. Service-area geography determines public
 * eligibility; `block` preserves the legacy Pensacola hard travel limit while
 * `warn` records internal operational warnings without rejecting eligible
 * addresses.
 */
export async function branchTravelPolicy(
  db: D1Database | null | undefined,
  branchId: string,
): Promise<BranchTravelPolicy> {
  const base = branchConfig(branchId);
  let mode: TravelEnforcementMode =
    base?.travelEnforcementMode ?? (branchId === BRANCH_PENSACOLA ? 'block' : 'warn');
  let limitMiles = base?.travelLimitMiles ?? 0;
  let warningMiles = base?.travelWarningMiles ?? 0;
  let criticalMiles = base?.travelCriticalMiles ?? 0;
  if (db) {
    try {
      const row = await db
        .prepare(
          `SELECT travel_limit_miles, travel_enforcement_mode, travel_warning_miles,
                  travel_critical_miles
           FROM branches WHERE id = ? LIMIT 1`,
        )
        .bind(branchId)
        .first<{
          travel_limit_miles?: number | null;
          travel_enforcement_mode?: string | null;
          travel_warning_miles?: number | null;
          travel_critical_miles?: number | null;
        }>();
      if (row?.travel_enforcement_mode === 'warn' || row?.travel_enforcement_mode === 'block') {
        mode = row.travel_enforcement_mode;
      }
      const limit = positiveNumber(row?.travel_limit_miles);
      if (limit !== null) limitMiles = limit;
      const warning = positiveNumber(row?.travel_warning_miles);
      if (warning !== null) warningMiles = warning;
      const critical = positiveNumber(row?.travel_critical_miles);
      if (critical !== null) criticalMiles = critical;
    } catch {
      // Older database before the warning-policy columns were added.
    }
  }
  if (!(warningMiles > 0)) warningMiles = mode === 'block' ? limitMiles : 25;
  if (!(criticalMiles > 0)) criticalMiles = Math.max(warningMiles, mode === 'block' ? limitMiles : 50);
  return {
    mode,
    limitMiles: mode === 'block' ? limitMiles : 0,
    warningMiles,
    criticalMiles: Math.max(warningMiles, criticalMiles),
  };
}

export function travelWarningForPolicy(
  policy: Pick<BranchTravelPolicy, 'warningMiles' | 'criticalMiles'>,
  oneWayMiles: number | null | undefined,
): 'none' | 'warning' | 'critical' {
  if (oneWayMiles === null || oneWayMiles === undefined || !Number.isFinite(oneWayMiles)) {
    return 'none';
  }
  if (policy.criticalMiles > 0 && oneWayMiles > policy.criticalMiles) return 'critical';
  if (policy.warningMiles > 0 && oneWayMiles > policy.warningMiles) return 'warning';
  return 'none';
}

export async function branchPlanningCrews(
  db: D1Database | null | undefined,
  branchId: BranchId | string,
): Promise<number> {
  if (!db) return branchId === BRANCH_PENSACOLA ? 2 : 1;
  try {
    const row = await db
      .prepare('SELECT planning_crews FROM branches WHERE id = ? LIMIT 1')
      .bind(branchId)
      .first<{ planning_crews?: number | null }>();
    const value = Number(row?.planning_crews);
    if (Number.isFinite(value) && value >= 0) return Math.min(20, Math.round(value));
  } catch {
    // Older database before the multi-location migration: use safe defaults.
  }
  return branchId === BRANCH_PENSACOLA ? 2 : 1;
}

export async function branchHoliday(
  db: D1Database | null | undefined,
  branchId: string,
  date: string,
): Promise<boolean> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const hours = await branchOperatingHours(db, branchId);
  return hours.holidays.includes(date);
}
