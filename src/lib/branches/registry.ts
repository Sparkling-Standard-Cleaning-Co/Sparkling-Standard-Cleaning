// Server-authoritative branch registry.
//
// The static configuration defines the lawful branch identities and public
// safety defaults. D1 may advance lifecycle/setup details, but it can never
// turn a branch into a bookable, indexable or payable branch contrary to the
// code-level launch gates.

import type { D1Database } from '../admin/d1.ts';
import {
  BRANCH_PENSACOLA,
  BRANCH_TAMPA,
  branchConfig,
  branchConfigs,
  type BranchId,
  type BranchLifecycle,
  type BranchPublicConfig,
} from '../../config/branches.ts';
import { normalizeZip, zipReference, zipReferenceFor } from '../../config/geography.ts';

export interface BranchRow {
  id: string;
  name: string;
  status: 'active' | 'inactive';
  lifecycle_status: BranchLifecycle;
  public_slug: string | null;
  public_name: string;
  region_label: string;
  timezone: string;
  address_line1: string;
  city: string;
  state: string;
  postal_code: string;
  origin_lat: number | null;
  origin_lng: number | null;
  origin_place_id: string;
  travel_limit_miles: number | null;
  travel_enforcement_mode?: 'block' | 'warn' | null;
  travel_warning_miles?: number | null;
  travel_critical_miles?: number | null;
  public_phone: string;
  public_email: string;
  gbp_status: BranchPublicConfig['gbpStatus'];
  gbp_url: string;
  review_url: string;
  review_requests_enabled: number;
  review_request_delay_hours: number;
  review_request_max_per_customer: number;
  calendar_id: string;
  calendar_name: string;
  launch_note: string;
  service_area_json: string;
  hours_json: string;
  services_json: string;
  manager_admin_user_id?: string | null;
  gbp_profile_id?: string;
  gbp_maps_url?: string;
  planning_crews?: number;
  holidays_json?: string;
  origin_verified_at?: string | null;
  launch_ready_at?: string | null;
}

const BRANCH_COLUMNS = `id, name, status, lifecycle_status, public_slug, public_name,
  region_label, timezone, address_line1, city, state, postal_code, origin_lat, origin_lng,
  origin_place_id, travel_limit_miles, travel_enforcement_mode, travel_warning_miles,
  travel_critical_miles, public_phone, public_email, gbp_status,
  gbp_url, review_url, review_requests_enabled, review_request_delay_hours,
  review_request_max_per_customer, calendar_id, calendar_name, launch_note,
  service_area_json, hours_json, services_json, manager_admin_user_id, gbp_profile_id,
  gbp_maps_url, planning_crews, holidays_json, origin_verified_at, launch_ready_at`;

const LEGACY_BRANCH_COLUMNS = `id, name, status, lifecycle_status, public_slug, public_name,
  region_label, timezone, address_line1, city, state, postal_code, origin_lat, origin_lng,
  origin_place_id, travel_limit_miles, public_phone, public_email, gbp_status,
  gbp_url, launch_note, service_area_json, hours_json, services_json`;

function isBranchId(value: string): value is BranchId {
  return value === BRANCH_PENSACOLA || value === BRANCH_TAMPA;
}

function safeJson<T>(value: string, fallback: T): T {
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

export function branchRowToConfig(row: BranchRow): BranchPublicConfig | null {
  if (!isBranchId(row.id)) return null;
  const base = branchConfigs[row.id];
  const serviceArea = safeJson<{ zips?: unknown; states?: unknown }>(row.service_area_json, {});
  const zips = Array.isArray(serviceArea.zips)
    ? serviceArea.zips.filter((zip): zip is string => typeof zip === 'string' && /^\d{5}$/.test(zip))
    : base.serviceAreaZips;
  const parsedServices = safeJson<Record<string, unknown>>(row.services_json, {});
  const services: BranchPublicConfig['services'] = {
    residential: ['disabled', 'request_only', 'estimate_enabled', 'bookable'].includes(String(parsedServices.residential))
      ? (parsedServices.residential as BranchPublicConfig['services']['residential'])
      : base.services.residential,
    str: ['disabled', 'request_only', 'estimate_enabled', 'bookable'].includes(String(parsedServices.str))
      ? (parsedServices.str as BranchPublicConfig['services']['str'])
      : base.services.str,
    commercial: ['disabled', 'request_only', 'estimate_enabled', 'bookable'].includes(String(parsedServices.commercial))
      ? (parsedServices.commercial as BranchPublicConfig['services']['commercial'])
      : base.services.commercial,
    church: ['disabled', 'request_only', 'estimate_enabled', 'bookable'].includes(String(parsedServices.church))
      ? (parsedServices.church as BranchPublicConfig['services']['church'])
      : base.services.church,
  };
  const lifecycle = row.lifecycle_status ?? base.lifecycle;
  const live = lifecycle === 'live' && row.status === 'active';
  const hasPublicService = Object.values(services).some(
    (mode) => mode === 'bookable' || mode === 'estimate_enabled',
  );
  return {
    ...base,
    name: row.name || base.name,
    publicName: row.public_name || base.publicName,
    publicSlug: row.public_slug || base.publicSlug,
    regionLabel: row.region_label || base.regionLabel,
    timezone: row.timezone || base.timezone,
    lifecycle,
    publicPage: base.publicPage,
    indexable: live,
    bookable: live && hasPublicService,
    paymentsEnabled: live,
    publishedPricingAllowed: base.publishedPricingAllowed,
    services,
    capabilities: live
      ? {
          ...base.capabilities,
          pricingConfigured: true,
          publicEstimates: true,
          scheduling: true,
          payments: true,
          fulfillmentVerified: true,
          googleProfileVerified: row.gbp_status === 'verified',
        }
      : {
          ...base.capabilities,
          googleProfileVerified: row.gbp_status === 'verified',
        },
    serviceAreaZips: zips,
    travelLimitMiles:
      row.travel_limit_miles === null || row.travel_limit_miles === undefined
        ? base.travelLimitMiles
        : Number(row.travel_limit_miles),
    travelEnforcementMode:
      row.travel_enforcement_mode === 'warn' || row.travel_enforcement_mode === 'block'
        ? row.travel_enforcement_mode
        : base.travelEnforcementMode,
    travelWarningMiles:
      row.travel_warning_miles === null || row.travel_warning_miles === undefined
        ? base.travelWarningMiles
        : Number(row.travel_warning_miles),
    travelCriticalMiles:
      row.travel_critical_miles === null || row.travel_critical_miles === undefined
        ? base.travelCriticalMiles
        : Number(row.travel_critical_miles),
    publicPhone: row.public_phone || base.publicPhone,
    publicEmail: row.public_email || base.publicEmail,
    gbpStatus: row.gbp_status || base.gbpStatus,
    gbpUrl: row.gbp_url || base.gbpUrl,
    reviewUrl: row.review_url || base.reviewUrl,
    launchNote: row.launch_note || base.launchNote,
  };
}

export async function listBranchRows(db: D1Database | null | undefined): Promise<BranchRow[]> {
  if (!db) return [];
  try {
    const result = await db.prepare(`SELECT ${BRANCH_COLUMNS} FROM branches ORDER BY id`).all<BranchRow>();
    return result.results ?? [];
  } catch {
    try {
      const result = await db
        .prepare(`SELECT ${LEGACY_BRANCH_COLUMNS} FROM branches ORDER BY id`)
        .all<BranchRow>();
      return result.results ?? [];
    } catch {
      return [];
    }
  }
}

export async function getBranchRow(db: D1Database | null | undefined, id: string): Promise<BranchRow | null> {
  if (!db || !isBranchId(id)) return null;
  try {
    return await db
      .prepare(`SELECT ${BRANCH_COLUMNS} FROM branches WHERE id = ? LIMIT 1`)
      .bind(id)
      .first<BranchRow>();
  } catch {
    try {
      return await db
        .prepare(`SELECT ${LEGACY_BRANCH_COLUMNS} FROM branches WHERE id = ? LIMIT 1`)
        .bind(id)
        .first<BranchRow>();
    } catch {
      return null;
    }
  }
}

export async function effectiveBranches(db: D1Database | null | undefined): Promise<BranchPublicConfig[]> {
  const rows = await listBranchRows(db);
  const byId = new Map(rows.map((row) => [row.id, row]));
  return Object.values(branchConfigs).map((base) => {
    const row = byId.get(base.id);
    return row ? branchRowToConfig(row) ?? base : base;
  });
}

export async function effectiveBranch(
  db: D1Database | null | undefined,
  id: string | null | undefined,
): Promise<BranchPublicConfig | null> {
  if (!id || !isBranchId(id)) return null;
  const row = await getBranchRow(db, id);
  return row ? branchRowToConfig(row) ?? branchConfig(id) : branchConfig(id);
}

export async function assertBookableBranch(
  db: D1Database | null | undefined,
  id: string | null | undefined,
): Promise<BranchPublicConfig> {
  const branch = await effectiveBranch(db, id);
  if (!branch || !branch.bookable || !branch.paymentsEnabled) {
    throw new Error('branch_not_bookable');
  }
  return branch;
}

export type BranchResolutionReason =
  | 'matched_zip'
  | 'matched_requested'
  | 'outside_service_area'
  | 'ambiguous_service_area'
  | 'location_missing';

export interface BranchResolution {
  branch: BranchPublicConfig | null;
  reason: BranchResolutionReason;
}

/**
 * Resolve a public lead's service location to a branch, never trusting a raw
 * browser value and never silently defaulting an unknown location to
 * Pensacola. An unknown ZIP or an unrecognised state is an out-of-area
 * inquiry, not a Pensacola booking.
 */
const TAMPA_SERVICE_COUNTIES = new Set(['pasco', 'pinellas', 'hillsborough']);

function normalizedCounty(value: string | null | undefined): string {
  return String(value ?? '').trim().replace(/\s+County$/i, '').toLowerCase();
}

export function isApprovedTampaServiceCounty(value: string | null | undefined): boolean {
  const county = normalizedCounty(value);
  return !county || TAMPA_SERVICE_COUNTIES.has(county);
}

export async function resolveServiceBranchStrict(
  db: D1Database | null | undefined,
  input: {
    requestedBranchId?: string | null;
    zip?: string | null;
    state?: string | null;
    county?: string | null;
  },
): Promise<BranchResolution> {
  const zip = normalizeZip(input.zip ?? null);
  const county = normalizedCounty(input.county);
  const tampaCountyAllowed = !county || TAMPA_SERVICE_COUNTIES.has(county);
  const pensacola = await effectiveBranch(db, BRANCH_PENSACOLA);
  const tampa = await effectiveBranch(db, BRANCH_TAMPA);
  if (zip) {
    const inPensacola = Boolean(
      pensacola &&
        (zipReferenceFor(zip) ||
          pensacola.serviceAreaZips.includes(zip) ||
          branchConfigs[BRANCH_PENSACOLA].serviceAreaZips.includes(zip)),
    );
    const inTampa = Boolean(
      tampa &&
        tampaCountyAllowed &&
        (tampa.serviceAreaZips.includes(zip) ||
          branchConfigs[BRANCH_TAMPA].serviceAreaZips.includes(zip)),
    );
    if (inPensacola && inTampa) {
      return { branch: null, reason: 'ambiguous_service_area' };
    }
    if (inPensacola) return { branch: pensacola, reason: 'matched_zip' };
    if (inTampa) return { branch: tampa, reason: 'matched_zip' };
    return { branch: null, reason: 'outside_service_area' };
  }
  const state = (input.state ?? '').trim().toUpperCase();
  if (state) {
    return { branch: null, reason: 'outside_service_area' };
  }
  const requested = input.requestedBranchId?.trim() ?? '';
  if (isBranchId(requested)) {
    if (requested === BRANCH_TAMPA && !tampaCountyAllowed) {
      return { branch: null, reason: 'outside_service_area' };
    }
    const branch = await effectiveBranch(db, requested);
    if (branch) return { branch, reason: 'matched_requested' };
  }
  return { branch: null, reason: 'location_missing' };
}

/** Conservative coordinate fallback used only when a reverse geocode has no ZIP. */
export async function resolveServiceBranchForPoint(
  db: D1Database | null | undefined,
  input: { lat: number; lng: number },
): Promise<BranchResolution> {
  if (!Number.isFinite(input.lat) || !Number.isFinite(input.lng)) {
    return { branch: null, reason: 'location_missing' };
  }
  const tampa = await effectiveBranch(db, BRANCH_TAMPA);
  const pensacola = await effectiveBranch(db, BRANCH_PENSACOLA);
  const distance = (lat: number, lng: number): number =>
    Math.hypot(lat - input.lat, (lng - input.lng) * Math.cos((input.lat * Math.PI) / 180));
  if (tampa && distance(27.95, -82.45) <= 0.75) {
    return { branch: tampa, reason: 'matched_zip' };
  }
  if (pensacola) {
    let nearest = Number.POSITIVE_INFINITY;
    for (const reference of Object.values(zipReference)) {
      nearest = Math.min(nearest, distance(reference.lat, reference.lng));
    }
    if (nearest <= 0.75) return { branch: pensacola, reason: 'matched_zip' };
  }
  return { branch: null, reason: 'outside_service_area' };
}

/** Backward-compatible wrapper. Callers that need an out-of-area result must use the strict resolver. */
export async function resolveServiceBranch(
  db: D1Database | null | undefined,
  input: { requestedBranchId?: string | null; zip?: string | null; state?: string | null },
): Promise<BranchPublicConfig> {
  const resolved = await resolveServiceBranchStrict(db, input);
  return resolved.branch ?? branchConfigs[BRANCH_PENSACOLA];
}

export function branchPublicPayload(branch: BranchPublicConfig): Record<string, unknown> {
  return {
    id: branch.id,
    name: branch.publicName,
    slug: branch.publicSlug,
    region: branch.regionLabel,
    timezone: branch.timezone,
    lifecycle: branch.lifecycle,
    bookable: branch.bookable,
    paymentsEnabled: branch.paymentsEnabled,
    services: branch.services,
    serviceCounties: branch.serviceCounties,
    travelLimitMiles: branch.travelLimitMiles,
    travelEnforcementMode: branch.travelEnforcementMode,
    travelWarningMiles: branch.travelWarningMiles,
    travelCriticalMiles: branch.travelCriticalMiles,
    capabilities: branch.capabilities,
    hours: branch.hoursLabel,
    phone: branch.publicPhone,
    email: branch.publicEmail,
    gbp: { status: branch.gbpStatus, url: branch.gbpUrl },
    ...(branch.reviewUrl ? { reviewUrl: branch.reviewUrl } : {}),
    launchNote: branch.launchNote,
  };
}
