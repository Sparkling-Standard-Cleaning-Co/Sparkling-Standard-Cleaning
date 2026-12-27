/**
 * Authoritative, database-driven cleaning capacity.
 *
 * The roster in team_members decides who can receive work. Logging into the
 * website is authentication only; a resource is bookable only when the staff
 * profile is active, marked bookable and carries a stable booking resource id.
 *
 * A lead- or solo-qualified cleaner anchors an independent crew. A helper can
 * fill the second seat of a crew but never creates a bookable slot alone.
 */
import type { D1Database } from '../admin/d1.ts';
import { activeBookingResources, bookingConfig, type BookingResource } from '../../config/booking.ts';
import { branchConfig } from '../../config/branches.ts';
import type { BookingResourceWindow } from './availability.ts';
import { zonedTimeToUtc } from './time.ts';
import { isUsableLatLng, type LatLng } from '../travel/server-routing.ts';

export interface StaffBookingResource {
  teamMemberId: string;
  bookingResourceId: string;
  displayName: string;
  adminUserId: string | null;
  branchId: string | null;
  isSolo: boolean;
  isLead: boolean;
  /** A lead or solo cleaner can anchor an independent job. */
  anchor: boolean;
  /**
   * A planning crew is a non-personnel capacity placeholder used only when
   * the real roster cannot provide the owner-authorized minimum. It is never
   * written to team_members and every booking that uses it stays
   * staffing-pending until a real cleaner is assigned.
   */
  planning?: boolean;
  workdays: ReadonlyArray<number>;
  workdayStart: string;
  workdayEnd: string;
  /** Verified/documented personal dispatch origin, when configured. */
  personalOrigin?: LatLng | null;
  /** Employee-specific alternate dispatch origin (optionally temporary window). */
  altOrigin?: LatLng | null;
  altStartsAt?: string | null;
  altEndsAt?: string | null;
  preferredOrigin?: 'branch' | 'registered' | 'alternate';
  personalOriginEligible?: boolean;
  addressVerifiedAt?: string | null;
}

interface TeamRow extends Record<string, unknown> {
  id: string;
  booking_resource_id: string;
  display_name: string;
  admin_user_id: string | null;
  branch_id: string | null;
  is_solo: number;
  is_lead: number;
  workdays: string;
  workday_start: string;
  workday_end: string;
  dispatch_origin_lat?: number | null;
  dispatch_origin_lng?: number | null;
  dispatch_alt_origin_lat?: number | null;
  dispatch_alt_origin_lng?: number | null;
  dispatch_alt_origin_starts_at?: string | null;
  dispatch_alt_origin_ends_at?: string | null;
  dispatch_preferred_origin?: string | null;
  dispatch_personal_origin_eligible?: number | null;
  dispatch_address_verified_at?: string | null;
}

function parseWorkdays(raw: unknown): ReadonlyArray<number> {
  const values = String(raw ?? '')
    .split(',')
    .map((value) => Number(value.trim()))
    .filter((value) => Number.isInteger(value) && value >= 0 && value <= 6);
  return values.length > 0 ? [...new Set(values)] : bookingConfig.workdays;
}

function safeTime(raw: unknown, fallback: string): string {
  const value = String(raw ?? '').trim();
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(value) ? value : fallback;
}

function fallbackResources(): StaffBookingResource[] {
  return activeBookingResources().map((resource: BookingResource) => ({
    teamMemberId: resource.id === 'hayli' ? 'team_hayli' : resource.id,
    bookingResourceId: resource.id,
    displayName: resource.name,
    adminUserId: null,
    branchId: null,
    isSolo: resource.id === 'hayli',
    isLead: resource.id === 'hayli',
    anchor: true,
    workdays: resource.workdays ?? bookingConfig.workdays,
    workdayStart: resource.workdayStart ?? bookingConfig.workdayStart,
    workdayEnd: resource.workdayEnd ?? bookingConfig.workdayEnd,
  }));
}

/**
 * Links the existing owner account to Hayli's staff profile without creating a
 * second login. Idempotent and safe on a fresh install where the owner has not
 * enrolled yet.
 */
export async function ensureOwnerStaffLink(db: D1Database | null | undefined): Promise<void> {
  if (!db) return;
  try {
    const owner = await db
      .prepare("SELECT id, branch_id FROM admin_users WHERE lower(email) = 'owner@sparkling-standard.com' LIMIT 1")
      .first<{ id: string; branch_id: string | null }>();
    if (!owner) return;
    const existing = await db
      .prepare(
        `SELECT id FROM team_members
         WHERE (booking_resource_id = 'hayli' OR lower(email) = 'owner@sparkling-standard.com')
           AND (admin_user_id IS NULL OR admin_user_id = ?)
         LIMIT 1`,
      )
      .bind(owner.id)
      .first<{ id: string }>();
    if (existing) {
      await db
        .prepare(
          `UPDATE team_members
           SET admin_user_id = ?,
               booking_resource_id = CASE WHEN booking_resource_id = '' THEN 'hayli' ELSE booking_resource_id END,
               updated_at = CURRENT_TIMESTAMP
           WHERE id = ? AND admin_user_id IS NULL`,
        )
        .bind(owner.id, existing.id)
        .run();
      return;
    }
    const email = await db
      .prepare("SELECT id FROM team_members WHERE lower(email) = 'owner@sparkling-standard.com' LIMIT 1")
      .first<{ id: string }>();
    if (email) return;
    await db
      .prepare(
        `INSERT INTO team_members
         (id, branch_id, admin_user_id, display_name, email, status, is_bookable,
          booking_resource_id, is_solo, is_lead, workday_start, workday_end)
         VALUES ('team_hayli', ?, ?, 'Hayli', 'owner@sparkling-standard.com', 'active', 1,
                 'hayli', 1, 1, '07:00', '19:00')`,
      )
      .bind(owner.branch_id, owner.id)
      .run();
  } catch {
    // A legacy database without the qualification columns keeps the static
    // fallback until the additive migration is applied.
  }
}

function safeOrigin(lat: unknown, lng: unknown): LatLng | null {
  if (lat === null || lat === undefined || lat === '') return null;
  if (lng === null || lng === undefined || lng === '') return null;
  const point = { lat: Number(lat), lng: Number(lng) };
  return isUsableLatLng(point) ? point : null;
}

function mapStaffRow(row: TeamRow): StaffBookingResource {
  const isSolo = Number(row.is_solo) === 1;
  const isLead = Number(row.is_lead) === 1;
  return {
    teamMemberId: row.id,
    bookingResourceId: row.booking_resource_id,
    displayName: row.display_name,
    adminUserId: row.admin_user_id,
    branchId: row.branch_id,
    isSolo,
    isLead,
    anchor: isSolo || isLead,
    workdays: parseWorkdays(row.workdays),
    workdayStart: safeTime(row.workday_start, bookingConfig.workdayStart),
    workdayEnd: safeTime(row.workday_end, bookingConfig.workdayEnd),
    personalOrigin: safeOrigin(row.dispatch_origin_lat, row.dispatch_origin_lng),
    altOrigin: safeOrigin(row.dispatch_alt_origin_lat, row.dispatch_alt_origin_lng),
    altStartsAt: row.dispatch_alt_origin_starts_at || null,
    altEndsAt: row.dispatch_alt_origin_ends_at || null,
    preferredOrigin: row.dispatch_preferred_origin === 'branch' || row.dispatch_preferred_origin === 'alternate'
      ? row.dispatch_preferred_origin
      : 'registered',
    personalOriginEligible: row.dispatch_personal_origin_eligible === null || row.dispatch_personal_origin_eligible === undefined
      ? true
      : Number(row.dispatch_personal_origin_eligible) === 1,
    addressVerifiedAt: row.dispatch_address_verified_at || null,
  };
}

const STAFF_COLUMNS = `id, booking_resource_id, display_name, admin_user_id, branch_id,
  is_solo, is_lead, workdays, workday_start, workday_end,
  dispatch_origin_lat, dispatch_origin_lng, dispatch_alt_origin_lat, dispatch_alt_origin_lng,
  dispatch_alt_origin_starts_at, dispatch_alt_origin_ends_at, dispatch_preferred_origin,
  dispatch_personal_origin_eligible, dispatch_address_verified_at`;
export async function loadStaffResources(
  db: D1Database | null | undefined,
  date?: string,
  branchId?: string,
): Promise<StaffBookingResource[]> {
  if (!db) return fallbackResources();
  await ensureOwnerStaffLink(db);
  let rows: TeamRow[] = [];
  try {
    const total = await db
      .prepare('SELECT COUNT(*) AS count FROM team_members')
      .first<{ count: number }>();
    // The static fallback exists only for a genuinely legacy/empty roster.
    // A roster whose staff are all inactive or unbookable must produce zero
    // capacity, never resurrect a placeholder cleaner.
    if (Number(total?.count ?? 0) === 0) return fallbackResources();
    const branchFilter = branchId
      ? ' AND (branch_id = ? OR EXISTS (SELECT 1 FROM team_member_branches mb WHERE mb.team_member_id = team_members.id AND mb.branch_id = ?))'
      : '';
    const result = branchId
      ? await db
          .prepare(
            `SELECT ${STAFF_COLUMNS} FROM team_members
             WHERE status = 'active' AND is_bookable = 1 AND booking_resource_id <> ''${branchFilter}
             ORDER BY display_name`,
          )
          .bind(branchId, branchId)
          .all<TeamRow>()
      : await db
          .prepare(
            `SELECT ${STAFF_COLUMNS} FROM team_members
             WHERE status = 'active' AND is_bookable = 1 AND booking_resource_id <> ''
             ORDER BY display_name`,
          )
          .all<TeamRow>();
    rows = result.results ?? [];
  } catch {
    // A transient D1/schema failure must never resurrect a placeholder
    // cleaner. No roster means no bookable capacity.
    return [];
  }
  if (rows.length === 0) return [];

  let unavailable = new Set<string>();
  if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
    try {
      const start = zonedTimeToUtc(date, '00:00', branchTimeZone(branchId));
      const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
      const timeOff = await db
        .prepare('SELECT team_member_id FROM team_time_off WHERE start_at < ? AND end_at > ?')
        .bind(end.toISOString(), start.toISOString())
        .all<{ team_member_id: string }>();
      unavailable = new Set((timeOff.results ?? []).map((row) => row.team_member_id));
    } catch {
      // Unreadable time-off storage means we cannot prove who is available.
      // Fail closed rather than allowing a booking into an unknown gap.
      return [];
    }
  }

  return rows.filter((row) => !unavailable.has(row.id)).map(mapStaffRow);
}

/**
 * Loads the roster and per-date time-off exclusions once for a date range.
 * The monthly availability endpoint previously repeated the roster, time-off
 * and owner-link work for every day, which made a normal month request
 * expensive enough to risk the Pages CPU limit. This preserves the same
 * fail-closed behavior while removing the repeated setup.
 */
function branchTimeZone(branchId?: string): string {
  return (branchId && branchConfig(branchId)?.timezone) || bookingConfig.timeZone;
}

export async function loadStaffResourcesForRange(
  db: D1Database | null | undefined,
  dates: ReadonlyArray<string>,
  branchId?: string,
): Promise<Map<string, StaffBookingResource[]>> {
  const result = new Map<string, StaffBookingResource[]>();
  const validDates = [...new Set(dates.filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date)))].sort();
  if (validDates.length === 0) return result;
  if (!db) {
    for (const date of validDates) result.set(date, fallbackResources());
    return result;
  }
  await ensureOwnerStaffLink(db);
  let rows: TeamRow[] = [];
  try {
    const total = await db
      .prepare('SELECT COUNT(*) AS count FROM team_members')
      .first<{ count: number }>();
    if (Number(total?.count ?? 0) === 0) {
      for (const date of validDates) result.set(date, fallbackResources());
      return result;
    }
    const roster = branchId
      ? await db
          .prepare(
            `SELECT ${STAFF_COLUMNS} FROM team_members
             WHERE status = 'active' AND is_bookable = 1 AND booking_resource_id <> ''
               AND (branch_id = ? OR EXISTS (SELECT 1 FROM team_member_branches mb WHERE mb.team_member_id = team_members.id AND mb.branch_id = ?))
             ORDER BY display_name`,
          )
          .bind(branchId, branchId)
          .all<TeamRow>()
      : await db
          .prepare(
            `SELECT ${STAFF_COLUMNS} FROM team_members
             WHERE status = 'active' AND is_bookable = 1 AND booking_resource_id <> ''
             ORDER BY display_name`,
          )
          .all<TeamRow>();
    rows = roster.results ?? [];
  } catch {
    for (const date of validDates) result.set(date, []);
    return result;
  }
  if (rows.length === 0) {
    for (const date of validDates) result.set(date, []);
    return result;
  }

  const first = validDates[0]!;
  const last = validDates[validDates.length - 1]!;
  const timeZone = branchTimeZone(branchId);
  const rangeStart = zonedTimeToUtc(first, '00:00', timeZone);
  const rangeEnd = new Date(
    zonedTimeToUtc(last, '00:00', timeZone).getTime() + 24 * 60 * 60 * 1000,
  );
  let timeOffRows: Array<{ team_member_id: string; start_at: string; end_at: string }> = [];
  try {
    const timeOff = await db
      .prepare('SELECT team_member_id, start_at, end_at FROM team_time_off WHERE start_at < ? AND end_at > ?')
      .bind(rangeEnd.toISOString(), rangeStart.toISOString())
      .all<{ team_member_id: string; start_at: string; end_at: string }>();
    timeOffRows = timeOff.results ?? [];
  } catch {
    // Unreadable time-off storage means we cannot prove who is available.
    for (const date of validDates) result.set(date, []);
    return result;
  }

  const base = rows.map(mapStaffRow);
  for (const date of validDates) {
    const start = zonedTimeToUtc(date, '00:00', branchTimeZone(branchId));
    const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
    const unavailable = new Set(
      timeOffRows
        .filter((row) => {
          const rowStart = Date.parse(row.start_at);
          const rowEnd = Date.parse(row.end_at);
          return Number.isFinite(rowStart) && Number.isFinite(rowEnd) && rowStart < end.getTime() && rowEnd > start.getTime();
        })
        .map((row) => row.team_member_id),
    );
    result.set(date, base.filter((resource) => !unavailable.has(resource.teamMemberId)));
  }
  return result;
}

/**
 * Applies the owner-authorized minimum planning capacity.
 *
 * The owner wants two concurrently operating crews available for customer
 * reservations even while real employees are still onboarding or unassigned.
 * Planning crews are added only up to the minimum; they are never stacked on
 * top of two real anchor cleaners. A planning crew is not an employee record
 * and any reservation that uses one remains staffing-pending.
 */
export function resourceStartOrigin(
  resource: StaffBookingResource,
  branchOrigin: LatLng,
  date?: string,
): LatLng {
  if (resource.planning) return branchOrigin;
  let altActive = false;
  if (resource.altOrigin) {
    const hasWindow = Boolean(resource.altStartsAt || resource.altEndsAt);
    altActive = hasWindow
      ? (!resource.altStartsAt || !date || date >= resource.altStartsAt.slice(0, 10)) &&
        (!resource.altEndsAt || !date || date <= resource.altEndsAt.slice(0, 10))
      : resource.preferredOrigin === 'alternate';
  }
  if (altActive && resource.altOrigin) return resource.altOrigin;
  if (
    resource.preferredOrigin !== 'branch' &&
    resource.personalOriginEligible !== false &&
    resource.personalOrigin
  ) {
    return resource.personalOrigin;
  }
  return branchOrigin;
}

export function withPlanningCapacity(
  resources: ReadonlyArray<StaffBookingResource>,
  minimumCrews: number = bookingConfig.minimumPlanningCrews,
): StaffBookingResource[] {
  const existing = [...resources];
  const anchors = existing.filter((resource) => resource.anchor).length;
  const requiredAnchors = Math.max(Math.max(0, Math.round(minimumCrews)), anchors);
  if (anchors >= requiredAnchors) return existing;
  const result = [...existing];
  let index = 1;
  while (result.filter((resource) => resource.anchor).length < requiredAnchors) {
    let id = `planning-crew-${index}`;
    while (result.some((resource) => resource.bookingResourceId === id)) {
      index += 1;
      id = `planning-crew-${index}`;
    }
    result.push({
      teamMemberId: id,
      bookingResourceId: id,
      displayName: `Planning Crew ${index}`,
      adminUserId: null,
      branchId: null,
      isSolo: false,
      isLead: true,
      anchor: true,
      planning: true,
      workdays: bookingConfig.workdays,
      workdayStart: bookingConfig.workdayStart,
      workdayEnd: bookingConfig.workdayEnd,
    });
    index += 1;
  }
  return result;
}

export function toBookingResourceWindows(
  resources: ReadonlyArray<StaffBookingResource>,
  branchOrigin: LatLng,
  options: { date?: string } = {},
): BookingResourceWindow[] {
  return resources.map((resource) => ({
    id: resource.bookingResourceId,
    workdays: resource.workdays,
    workdayStart: resource.workdayStart,
    workdayEnd: resource.workdayEnd,
    origin: resourceStartOrigin(resource, branchOrigin, options.date),
    anchor: resource.anchor,
    ...(resource.planning ? { planning: true } : {}),
  }));
}

export async function teamMemberQualification(
  db: D1Database,
  teamMemberId: string,
): Promise<{ isSolo: boolean; isLead: boolean; anchor: boolean; active: boolean; bookable: boolean } | null> {
  const row = await db
    .prepare(
      `SELECT status, is_bookable, is_solo, is_lead FROM team_members WHERE id = ? LIMIT 1`,
    )
    .bind(teamMemberId)
    .first<{ status: string; is_bookable: number; is_solo: number; is_lead: number }>();
  if (!row) return null;
  const isSolo = Number(row.is_solo) === 1;
  const isLead = Number(row.is_lead) === 1;
  return {
    isSolo,
    isLead,
    anchor: isSolo || isLead,
    active: row.status === 'active',
    bookable: Number(row.is_bookable) === 1,
  };
}

export function bookingResourceIds(resources: ReadonlyArray<StaffBookingResource>): string[] {
  return resources.map((resource) => resource.bookingResourceId);
}
