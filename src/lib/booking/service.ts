/**
 * Shared booking availability service. Both the read-only availability API and
 * the atomic hold endpoint must use exactly the same calendar/travel rules.
 *
 * Scheduling is resource-aware: the configured cleaning resources each have
 * their own working window, travel origin and busy timeline. A job consumes
 * one resource by default; a joint job consumes two.
 */
import { bookingConfig } from '../../config/booking.ts';
import {
  calendarEnvForBranchWithDb,
  calendarJobsForDate,
  calendarJobsForRange,
  calendarStatus,
  calendarTimeZoneForBranch,
  googleConfigured,
  type GoogleCalendarEnv,
} from './google-calendar.ts';
import { BRANCH_PENSACOLA, branchConfig, type BranchId } from '../../config/branches.ts';
import {
  branchOperatingHours,
  branchPlanningCrews,
  branchTravelOrigin,
  branchTravelPolicy,
} from '../branches/operations.ts';
import {
  calculateAvailability,
  calculateScheduleAvailability,
  type AvailabilityResult,
  type BookingResourceWindow,
  type ExistingJob,
} from './availability.ts';
import {
  loadStaffResources,
  loadStaffResourcesForRange,
  toBookingResourceWindows,
  withPlanningCapacity,
  type StaffBookingResource,
} from './resources.ts';
import type { AdminDbEnv, D1Database } from '../admin/d1.ts';
import { formatLocalTime, zonedTimeToUtc } from './time.ts';
import {
  bookingStore,
  listActiveHolds,
  listActiveHoldsForRange,
  type BookingStorageEnv,
} from './holds.ts';
import { resolveAddress, type GeocodeEnv } from '../location/server-geocode.ts';
import {
  resolveRoute,
  type LatLng,
  type RoutingEnv,
} from '../travel/server-routing.ts';

export interface BookingEnv extends GoogleCalendarEnv, GeocodeEnv, RoutingEnv, BookingStorageEnv, AdminDbEnv {
  DB?: D1Database;
  RECURRING_SCHEDULING_ENABLED?: string;
}

export type AvailabilityServiceResult =
  | { ok: false; enabled: false; reason: string; slots: AvailabilityResult['slots'] }
  | {
      ok: true;
      enabled: true;
      date: string;
      durationMinutes: number;
      crewSize: number;
      timeZone: string;
      branchId: BranchId;
      origin: LatLng;
      destination: LatLng;
      availability: AvailabilityResult;
    };

/**
 * Cross-branch conflicts for employees shared between locations. Each branch
 * has its own calendar, so a Pensacola appointment for an employee who also
 * works Tampa Bay must still block that employee's Tampa availability. Only
 * other-branch appointments are added here; the current branch calendar
 * remains the primary busy source for its own events.
 */
async function exceedsBranchTravelLimit(
  env: BookingEnv,
  branchId: BranchId,
  origin: LatLng,
  destination: LatLng,
): Promise<boolean> {
  const policy = await branchTravelPolicy(env.DB, branchId);
  if (policy.mode !== 'block') return false;
  const limit = policy.limitMiles;
  if (!(limit > 0)) return false;
  const route = await resolveRoute(env, origin, destination).catch(() => null);
  return Boolean(route?.verified && route.oneWayMiles > limit);
}

async function crossBranchAppointmentJobs(
  env: BookingEnv,
  branchId: BranchId,
  fromDate: string,
  toDate: string,
  timeZone: string,
  staff: ReadonlyArray<StaffBookingResource>,
): Promise<ExistingJob[]> {
  if (!env.DB || staff.length === 0) return [];
  const staffByMember = new Map(staff.map((member) => [member.teamMemberId, member.bookingResourceId]));
  const ids = [...staffByMember.keys()];
  if (ids.length === 0) return [];
  const start = zonedTimeToUtc(fromDate, '00:00', timeZone);
  const nextDate = new Date(Date.parse(`${toDate}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  const end = zonedTimeToUtc(nextDate, '00:00', timeZone);
  const placeholders = ids.map(() => '?').join(',');
  try {
    const rows = await env.DB
      .prepare(
        `SELECT a.id, a.start_at, a.end_at, p.latitude, p.longitude,
                GROUP_CONCAT(ar.team_member_id) AS member_ids
         FROM appointments a
         JOIN appointment_resources ar ON ar.appointment_id = a.id
         LEFT JOIN properties p ON p.id = a.property_id
         WHERE (a.branch_id IS NULL OR a.branch_id <> ?)
           AND a.status IN ('pending','confirmed','in_progress')
           AND a.start_at < ? AND a.end_at > ?
           AND ar.team_member_id IN (${placeholders})
         GROUP BY a.id
         ORDER BY a.start_at`,
      )
      .bind(branchId, end.toISOString(), start.toISOString(), ...ids)
      .all<Record<string, unknown>>();
    return (rows.results ?? []).flatMap((row) => {
      const resourceIds = String(row.member_ids ?? '')
        .split(',')
        .map((memberId) => staffByMember.get(memberId))
        .filter((value): value is string => Boolean(value));
      if (resourceIds.length === 0) return [];
      const lat = Number(row.latitude);
      const lng = Number(row.longitude);
      const location = Number.isFinite(lat) && Number.isFinite(lng) && (Math.abs(lat) > 0.000001 || Math.abs(lng) > 0.000001)
        ? { lat, lng }
        : null;
      return [{
        start: new Date(String(row.start_at)),
        end: new Date(String(row.end_at)),
        location,
        resourceIds: [...new Set(resourceIds)],
      }];
    });
  } catch {
    return [];
  }
}

async function calendarEnvForBranchRecord(
  env: BookingEnv,
  branchId: BranchId,
): Promise<GoogleCalendarEnv | null> {
  return calendarEnvForBranchWithDb(env, env.DB, branchId);
}

export interface AvailabilityInput {
  date: string;
  durationMinutes: number;
  destination: LatLng;
  /** Server-resolved branch. Defaults to the live Pensacola branch for legacy callers. */
  branchId?: BranchId;
  /** Defaults to one cleaning resource. */
  crewSize?: number;
  /** Total person-hours from the verified quote; enables crew planning. */
  laborHours?: number;
  /**
   * Apply the owner-authorized minimum planning capacity. Enabled only for
   * public customer availability and the hold/commitment revalidation path;
   * owner manual booking and recurring administration keep real-roster rules.
   */
  planningCapacity?: boolean;
  /** Force an owner-selected resource assignment. */
  requiredResourceIds?: ReadonlyArray<string>;
  now?: Date;
  ignoreHoldId?: string;
  /** Calendar events that belong to the operation being revalidated. */
  excludeEventIds?: ReadonlyArray<string>;
}

export async function availabilityForDate(
  env: BookingEnv,
  input: AvailabilityInput,
): Promise<AvailabilityServiceResult> {
  if (!bookingConfig.enabled) {
    return { ok: false, enabled: false, reason: 'booking_not_enabled', slots: [] };
  }
  const branchId = input.branchId ?? BRANCH_PENSACOLA;
  const calendarEnv = await calendarEnvForBranchRecord(env, branchId);
  const timeZone = branchConfig(branchId)?.timezone ?? calendarTimeZoneForBranch(branchId);
  if (!calendarEnv || !googleConfigured(calendarEnv)) {
    return { ok: false, enabled: false, reason: 'calendar_not_configured', slots: [] };
  }
  const resolvedOrigin = await branchTravelOrigin(env.DB, branchId, env);
  const origin = resolvedOrigin.origin;
  if (!origin) {
    return { ok: false, enabled: false, reason: 'travel_origin_not_configured', slots: [] };
  }
  if (await exceedsBranchTravelLimit(env, branchId, origin, input.destination)) {
    return { ok: false, enabled: false, reason: 'outside_travel_limit', slots: [] };
  }
  const hours = await branchOperatingHours(env.DB, branchId, branchConfig(branchId)?.hoursLabel ?? '');
  if (hours.holidays.includes(input.date)) {
    return { ok: false, enabled: false, reason: 'holiday_closed', slots: [] };
  }
  const status = await calendarStatus(calendarEnv);
  if (!status.connected) {
    return { ok: false, enabled: false, reason: status.reason ?? 'calendar_unavailable', slots: [] };
  }
  const calendar = await calendarJobsForDate(calendarEnv, input.date, timeZone);
  if (!calendar.ok) {
    return {
      ok: false,
      enabled: false,
      reason: calendar.reason ?? 'calendar_unavailable',
      slots: [],
    };
  }
  const bucket = bookingStore(env);
  if (!bucket) {
    return { ok: false, enabled: false, reason: 'booking_store_not_configured', slots: [] };
  }
  const holds = (await listActiveHolds(bucket, input.date)).filter(
    (hold) => hold.id !== input.ignoreHoldId,
  );
  const jobs: ExistingJob[] = holds.map((hold) => ({
    start: new Date(hold.start),
    end: new Date(hold.end),
    location: hold.destination,
    // A planning hold reserves its own planning crew and leaves the second
    // crew available. A real staffing-pending hold blocks every resource
    // because the missing seat could be any cleaner.
    ...((hold.planningPending || !hold.staffingPending) &&
    hold.resourceIds &&
    hold.resourceIds.length > 0
      ? { resourceIds: hold.resourceIds }
      : {}),
  }));
  const excludedEvents = new Set(input.excludeEventIds ?? []);
  for (const job of calendar.jobs) {
    if (excludedEvents.has(job.id)) continue;
    if (job.blocksDay) {
      jobs.push({
        start: job.start,
        end: job.end,
        location: null,
        blocksDay: true,
        ...(job.resourceIds && job.resourceIds.length > 0 ? { resourceIds: job.resourceIds } : {}),
      });
      continue;
    }
    const location = job.locationText
      ? await resolveAddress(env, job.locationText).catch(() => null)
      : null;
    jobs.push({
      start: job.start,
      end: job.end,
      location: location ? { lat: location.lat, lng: location.lng } : null,
      ...(job.resourceIds && job.resourceIds.length > 0 ? { resourceIds: job.resourceIds } : {}),
    });
  }
  const travelMinutes = async (from: LatLng, to: LatLng): Promise<number | null> => {
    // A hold/job at the same destination has zero travel; providers may return
    // a zero-distance route that resolveRoute treats as unverified.
    if (Math.abs(from.lat - to.lat) < 0.00002 && Math.abs(from.lng - to.lng) < 0.00002) return 0;
    const route = await resolveRoute(env, from, to).catch(() => null);
    if (!route || !route.verified || route.durationMinutes === null) return null;
    return Math.ceil(route.durationMinutes);
  };
  const durationMinutes = Math.min(
    bookingConfig.maximumJobMinutes,
    Math.max(bookingConfig.minimumJobMinutes, Math.round(input.durationMinutes)),
  );
  const crewSize = Math.min(
    bookingConfig.maxCrewSize,
    Math.max(1, Math.round(input.crewSize ?? bookingConfig.defaultCrewSize)),
  );
  const staff = await loadStaffResources(env.DB, input.date, branchId);
  const planningCrews = await branchPlanningCrews(env.DB, branchId);
  jobs.push(
    ...(await crossBranchAppointmentJobs(env, branchId, input.date, input.date, timeZone, staff)),
  );
  const resources: BookingResourceWindow[] = toBookingResourceWindows(
    input.planningCapacity ? withPlanningCapacity(staff, planningCrews) : staff,
    origin,
    { date: input.date },
  );
  const availability = await calculateAvailability(
    {
      date: input.date,
      timeZone,
      workdayStart: hours.workdayStart,
      workdayEnd: hours.workdayEnd,
      workdays: hours.workdays,
      slotMinutes: bookingConfig.slotMinutes,
      minimumNoticeHours: bookingConfig.minimumNoticeHours,
      maxAdvanceDays: bookingConfig.maxAdvanceDays,
      travelBufferMinutes: bookingConfig.travelBufferMinutes,
      jobBufferMinutes: bookingConfig.jobBufferMinutes,
      resources,
      crewSize,
      maxCrewSize: bookingConfig.maxCrewSize,
      ...(input.laborHours && input.laborHours > 0
        ? { laborHours: input.laborHours, crewEfficiency: bookingConfig.crewEfficiency }
        : {}),
      ...(input.requiredResourceIds ? { requiredResourceIds: input.requiredResourceIds } : {}),
      minimumJobMinutes: bookingConfig.minimumJobMinutes,
      maximumJobMinutes: bookingConfig.maximumJobMinutes,
      durationMinutes,
      destination: input.destination,
      jobs,
      now: input.now ?? new Date(),
      travelMinutes,
    },
    formatLocalTime,
  );
  return {
    ok: true,
    enabled: true,
    date: input.date,
    durationMinutes,
    crewSize,
    timeZone,
    branchId,
    origin,
    destination: input.destination,
    availability,
  };
}

export interface MonthAvailability {
  date: string;
  enabled: boolean;
  morningAvailable: boolean;
  afternoonAvailable: boolean;
  morningSlots: number;
  afternoonSlots: number;
  available: boolean;
  known: boolean;
  slotCount: number;
  reason?: string;
}

function localDateKey(value: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(value);
}

const KNOWN_MONTH_REASONS = new Set<string>([
  'fully_booked',
  'day_closed',
  'past_cutoff',
  'beyond_window',
  'insufficient_resources',
]);
export async function availabilityForRange(
  env: BookingEnv,
  input: {
    from: string;
    to: string;
    durationMinutes: number;
    destination: LatLng;
    branchId?: BranchId;
    crewSize?: number;
    laborHours?: number;
    now?: Date;
    ignoreHoldId?: string;
    excludeEventIds?: ReadonlyArray<string>;
  },
): Promise<{ ok: true; timeZone: string; days: MonthAvailability[] } | { ok: false; reason: string; days: MonthAvailability[] }> {
  const empty = (reason: string): { ok: false; reason: string; days: MonthAvailability[] } => ({ ok: false, reason, days: [] });
  if (!bookingConfig.enabled) return empty('booking_not_enabled');
  const branchId = input.branchId ?? BRANCH_PENSACOLA;
  const calendarEnv = await calendarEnvForBranchRecord(env, branchId);
  const timeZone = branchConfig(branchId)?.timezone ?? calendarTimeZoneForBranch(branchId);
  if (!calendarEnv || !googleConfigured(calendarEnv)) return empty('calendar_not_configured');
  const resolvedOrigin = await branchTravelOrigin(env.DB, branchId, env);
  const origin = resolvedOrigin.origin;
  if (!origin) return empty('travel_origin_not_configured');
  if (await exceedsBranchTravelLimit(env, branchId, origin, input.destination)) {
    return empty('outside_travel_limit');
  }
  const hours = await branchOperatingHours(env.DB, branchId, branchConfig(branchId)?.hoursLabel ?? '');
  // The range read is itself the connection proof; a separate calendar-status
  // request doubled the Google latency without adding a distinct failure mode.
  const calendar = await calendarJobsForRange(calendarEnv, input.from, input.to, timeZone);
  if (!calendar.ok) return empty(calendar.reason ?? 'calendar_unavailable');
  const bucket = bookingStore(env);
  if (!bucket) return empty('booking_store_not_configured');

  const dates: string[] = [];
  for (let cursor = input.from; cursor <= input.to; cursor = new Date(Date.parse(cursor + 'T12:00:00Z') + 86_400_000).toISOString().slice(0, 10)) {
    dates.push(cursor);
  }
  const excludedEvents = new Set(input.excludeEventIds ?? []);
  const jobsByDay = new Map<string, typeof calendar.jobs>();
  for (const job of calendar.jobs) {
    if (excludedEvents.has(job.id)) continue;
    const key = localDateKey(job.start, timeZone);
    const list = jobsByDay.get(key) ?? [];
    list.push(job);
    jobsByDay.set(key, list);
  }
  const locationCache = new Map<string, LatLng | null>();
  const travelCache = new Map<string, number | null>();
  const durations = Math.min(
    bookingConfig.maximumJobMinutes,
    Math.max(bookingConfig.minimumJobMinutes, Math.round(input.durationMinutes)),
  );
  const crewSize = Math.min(
    bookingConfig.maxCrewSize,
    Math.max(1, Math.round(input.crewSize ?? bookingConfig.defaultCrewSize)),
  );
  const travelMinutes = async (from: LatLng, to: LatLng): Promise<number | null> => {
    const key = `${from.lat.toFixed(5)},${from.lng.toFixed(5)}>${to.lat.toFixed(5)},${to.lng.toFixed(5)}`;
    if (travelCache.has(key)) return travelCache.get(key) ?? null;
    let value: number | null;
    if (Math.abs(from.lat - to.lat) < 0.00002 && Math.abs(from.lng - to.lng) < 0.00002) value = 0;
    else {
      const route = await resolveRoute(env, from, to).catch(() => null);
      value = route && route.verified && route.durationMinutes !== null ? Math.ceil(route.durationMinutes) : null;
    }
    travelCache.set(key, value);
    return value;
  };
  const resolveJobLocation = async (text: string): Promise<LatLng | null> => {
    if (!text) return null;
    if (locationCache.has(text)) return locationCache.get(text) ?? null;
    const resolved = await resolveAddress(env, text).catch(() => null);
    const value = resolved ? { lat: resolved.lat, lng: resolved.lng } : null;
    locationCache.set(text, value);
    return value;
  };

  const days: MonthAvailability[] = [];
  const staffByDate = await loadStaffResourcesForRange(env.DB, dates, branchId);
  const planningCrews = await branchPlanningCrews(env.DB, branchId);
  const allStaff = [...new Map([...staffByDate.values()].flat().map((member) => [member.teamMemberId, member])).values()];
  const crossBranchJobs = await crossBranchAppointmentJobs(env, branchId, input.from, input.to, timeZone, allStaff);
  const crossBranchByDay = new Map<string, ExistingJob[]>();
  for (const job of crossBranchJobs) {
    const key = localDateKey(job.start, timeZone);
    const list = crossBranchByDay.get(key) ?? [];
    list.push(job);
    crossBranchByDay.set(key, list);
  }
  const holdsByDate = await listActiveHoldsForRange(bucket, input.from, input.to);
  const slotTimeFormatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  for (const date of dates) {
    if (hours.holidays.includes(date)) {
      days.push({
        date,
        enabled: false,
        morningAvailable: false,
        afternoonAvailable: false,
        morningSlots: 0,
        afternoonSlots: 0,
        available: false,
        known: true,
        slotCount: 0,
        reason: 'day_closed',
      });
      continue;
    }
    const holds = (holdsByDate.get(date) ?? []).filter((hold) => hold.id !== input.ignoreHoldId);
    const jobs: ExistingJob[] = holds.map((hold) => ({
      start: new Date(hold.start),
      end: new Date(hold.end),
      location: hold.destination,
      ...((hold.planningPending || !hold.staffingPending) &&
      hold.resourceIds &&
      hold.resourceIds.length > 0
        ? { resourceIds: hold.resourceIds }
        : {}),
    }));
    for (const job of jobsByDay.get(date) ?? []) {
      if (job.blocksDay) {
        jobs.push({ start: job.start, end: job.end, location: null, blocksDay: true, ...(job.resourceIds?.length ? { resourceIds: job.resourceIds } : {}) });
        continue;
      }
      const location = await resolveJobLocation(job.locationText);
      jobs.push({ start: job.start, end: job.end, location, ...(job.resourceIds?.length ? { resourceIds: job.resourceIds } : {}) });
    }
    jobs.push(...(crossBranchByDay.get(date) ?? []));
    const staff = staffByDate.get(date) ?? [];
    const resources: BookingResourceWindow[] = toBookingResourceWindows(
      withPlanningCapacity(staff, planningCrews),
      origin,
      { date },
    );
    const availability = await calculateAvailability(
      {
        date,
        timeZone,
        workdayStart: hours.workdayStart,
        workdayEnd: hours.workdayEnd,
        workdays: hours.workdays,
        slotMinutes: bookingConfig.slotMinutes,
        minimumNoticeHours: bookingConfig.minimumNoticeHours,
        maxAdvanceDays: bookingConfig.maxAdvanceDays,
        travelBufferMinutes: bookingConfig.travelBufferMinutes,
        jobBufferMinutes: bookingConfig.jobBufferMinutes,
        resources,
        crewSize,
        maxCrewSize: bookingConfig.maxCrewSize,
        ...(input.laborHours && input.laborHours > 0
          ? { laborHours: input.laborHours, crewEfficiency: bookingConfig.crewEfficiency }
          : {}),
        minimumJobMinutes: bookingConfig.minimumJobMinutes,
        maximumJobMinutes: bookingConfig.maximumJobMinutes,
        durationMinutes: durations,
        destination: input.destination,
        jobs,
        now: input.now ?? new Date(),
        travelMinutes,
      },
      formatLocalTime,
    );
    let morning = false;
    let afternoon = false;
    let morningSlots = 0;
    let afternoonSlots = 0;
    for (const slot of availability.slots) {
      const local = slotTimeFormatter.format(new Date(slot.start));
      const [hour = 0, minute = 0] = local.split(':').map(Number);
      const minutes = hour * 60 + minute;
      if (minutes >= 7 * 60 && minutes <= 8 * 60 + 30) { morning = true; morningSlots += 1; }
      if (minutes >= 12 * 60 + 30 && minutes <= 14 * 60 + 30) { afternoon = true; afternoonSlots += 1; }
    }
    days.push({
      date,
      enabled: availability.enabled,
      morningAvailable: morning,
      afternoonAvailable: afternoon,
      morningSlots,
      afternoonSlots,
      available: availability.available && (morning || afternoon),
      known: availability.enabled && (!availability.reason || KNOWN_MONTH_REASONS.has(availability.reason)),
      slotCount: availability.slots.length,
      ...(availability.reason ? { reason: availability.reason } : {}),
    });
  }
  return { ok: true, timeZone, days };
}

export async function scheduleAvailabilityForRange(
  env: BookingEnv,
  input: {
    from: string;
    to: string;
    durationMinutes: number;
    branchId?: BranchId;
    crewSize?: number;
    now?: Date;
  },
): Promise<{ ok: true; timeZone: string; days: MonthAvailability[] } | { ok: false; reason: string; days: MonthAvailability[] }> {
  const empty = (reason: string): { ok: false; reason: string; days: MonthAvailability[] } => ({ ok: false, reason, days: [] });
  if (!bookingConfig.enabled) return empty('booking_not_enabled');
  const branchId = input.branchId ?? BRANCH_PENSACOLA;
  const calendarEnv = await calendarEnvForBranchRecord(env, branchId);
  const timeZone = branchConfig(branchId)?.timezone ?? calendarTimeZoneForBranch(branchId);
  if (!calendarEnv || !googleConfigured(calendarEnv)) return empty('calendar_not_configured');
  const hours = await branchOperatingHours(env.DB, branchId, branchConfig(branchId)?.hoursLabel ?? '');
  const resolvedOrigin = await branchTravelOrigin(env.DB, branchId, env);
  const origin = resolvedOrigin.origin ?? { lat: 0, lng: 0 };
  const calendar = await calendarJobsForRange(calendarEnv, input.from, input.to, timeZone);
  if (!calendar.ok) return empty(calendar.reason ?? 'calendar_unavailable');
  const bucket = bookingStore(env);
  if (!bucket) return empty('booking_store_not_configured');
  const dates: string[] = [];
  for (let cursor = input.from; cursor <= input.to; cursor = new Date(Date.parse(cursor + 'T12:00:00Z') + 86_400_000).toISOString().slice(0, 10)) dates.push(cursor);
  const jobsByDay = new Map<string, typeof calendar.jobs>();
  for (const job of calendar.jobs) {
    const key = localDateKey(job.start, timeZone);
    const list = jobsByDay.get(key) ?? [];
    list.push(job); jobsByDay.set(key, list);
  }
  const durations = Math.min(bookingConfig.maximumJobMinutes, Math.max(bookingConfig.minimumJobMinutes, Math.round(input.durationMinutes)));
  const crewSize = Math.min(bookingConfig.maxCrewSize, Math.max(1, Math.round(input.crewSize ?? bookingConfig.defaultCrewSize)));
  const days: MonthAvailability[] = [];
  const staffByDate = await loadStaffResourcesForRange(env.DB, dates, branchId);
  const planningCrews = await branchPlanningCrews(env.DB, branchId);
  const allStaff = [...new Map([...staffByDate.values()].flat().map((member) => [member.teamMemberId, member])).values()];
  const crossBranchJobs = await crossBranchAppointmentJobs(env, branchId, input.from, input.to, timeZone, allStaff);
  const crossBranchByDay = new Map<string, ExistingJob[]>();
  for (const job of crossBranchJobs) {
    const key = localDateKey(job.start, timeZone);
    const list = crossBranchByDay.get(key) ?? [];
    list.push(job);
    crossBranchByDay.set(key, list);
  }
  const holdsByDate = await listActiveHoldsForRange(bucket, input.from, input.to);
  const slotTimeFormatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  for (const date of dates) {
    if (hours.holidays.includes(date)) {
      days.push({
        date,
        enabled: false,
        morningAvailable: false,
        afternoonAvailable: false,
        morningSlots: 0,
        afternoonSlots: 0,
        available: false,
        known: true,
        slotCount: 0,
        reason: 'day_closed',
      });
      continue;
    }
    const holds = holdsByDate.get(date) ?? [];
    const jobs: ExistingJob[] = holds.map((hold) => ({ start: new Date(hold.start), end: new Date(hold.end), location: null, ...(hold.resourceIds?.length ? { resourceIds: hold.resourceIds } : {}) }));
    for (const job of jobsByDay.get(date) ?? []) {
      jobs.push({ start: job.start, end: job.end, location: null, ...(job.blocksDay ? { blocksDay: true } : {}), ...(job.resourceIds?.length ? { resourceIds: job.resourceIds } : {}) });
    }
    jobs.push(...(crossBranchByDay.get(date) ?? []));
    const staff = staffByDate.get(date) ?? [];
    const resources: BookingResourceWindow[] = toBookingResourceWindows(
      withPlanningCapacity(staff, planningCrews),
      origin,
      { date },
    );
    const availability = calculateScheduleAvailability({
      date,
      timeZone,
      workdayStart: hours.workdayStart,
      workdayEnd: hours.workdayEnd,
      workdays: hours.workdays,
      slotMinutes: bookingConfig.slotMinutes,
      minimumNoticeHours: bookingConfig.minimumNoticeHours,
      maxAdvanceDays: bookingConfig.maxAdvanceDays,
      resources,
      crewSize,
      minimumJobMinutes: bookingConfig.minimumJobMinutes,
      maximumJobMinutes: bookingConfig.maximumJobMinutes,
      durationMinutes: durations,
      jobs,
      now: input.now ?? new Date(),
    }, formatLocalTime);
    let morning = false, afternoon = false, morningSlots = 0, afternoonSlots = 0;
    for (const slot of availability.slots) {
      const local = slotTimeFormatter.format(new Date(slot.start));
      const [hour = 0, minute = 0] = local.split(':').map(Number);
      const minutes = hour * 60 + minute;
      if (minutes >= 7 * 60 && minutes <= 8 * 60 + 30) { morning = true; morningSlots += 1; }
      if (minutes >= 12 * 60 + 30 && minutes <= 14 * 60 + 30) { afternoon = true; afternoonSlots += 1; }
    }
    days.push({ date, enabled: true, morningAvailable: morning, afternoonAvailable: afternoon, morningSlots, afternoonSlots, available: availability.available, known: true, slotCount: availability.slots.length });
  }
  return { ok: true, timeZone, days };
}
