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
} from './resources.ts';
import type { AdminDbEnv, D1Database } from '../admin/d1.ts';
import { formatLocalTime } from './time.ts';
import {
  bookingStore,
  listActiveHolds,
  listActiveHoldsForRange,
  type BookingStorageEnv,
} from './holds.ts';
import { resolveAddress, type GeocodeEnv } from '../location/server-geocode.ts';
import {
  parseLatLng,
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
  const origin = parseLatLng(env.TRAVEL_ORIGIN);
  if (!origin) {
    return { ok: false, enabled: false, reason: 'travel_origin_not_configured', slots: [] };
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
  const staff = await loadStaffResources(env.DB, input.date);
  const resources: BookingResourceWindow[] = toBookingResourceWindows(
    input.planningCapacity ? withPlanningCapacity(staff) : staff,
    origin,
  );
  const availability = await calculateAvailability(
    {
      date: input.date,
      timeZone,
      workdayStart: bookingConfig.workdayStart,
      workdayEnd: bookingConfig.workdayEnd,
      workdays: bookingConfig.workdays,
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
  const origin = parseLatLng(env.TRAVEL_ORIGIN);
  if (!origin) return empty('travel_origin_not_configured');
  const status = await calendarStatus(calendarEnv);
  if (!status.connected) return empty(status.reason ?? 'calendar_unavailable');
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
  const staffByDate = await loadStaffResourcesForRange(env.DB, dates);
  const holdsByDate = await listActiveHoldsForRange(bucket, input.from, input.to);
  const slotTimeFormatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  for (const date of dates) {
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
    const staff = staffByDate.get(date) ?? [];
    const resources: BookingResourceWindow[] = toBookingResourceWindows(
      withPlanningCapacity(staff),
      origin,
    );
    const availability = await calculateAvailability(
      {
        date,
        timeZone,
        workdayStart: bookingConfig.workdayStart,
        workdayEnd: bookingConfig.workdayEnd,
        workdays: bookingConfig.workdays,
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
  const status = await calendarStatus(calendarEnv);
  if (!status.connected) return empty(status.reason ?? 'calendar_unavailable');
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
  const staffByDate = await loadStaffResourcesForRange(env.DB, dates);
  const holdsByDate = await listActiveHoldsForRange(bucket, input.from, input.to);
  const slotTimeFormatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  for (const date of dates) {
    const holds = holdsByDate.get(date) ?? [];
    const jobs = holds.map((hold) => ({ start: new Date(hold.start), end: new Date(hold.end), location: null, ...(hold.resourceIds?.length ? { resourceIds: hold.resourceIds } : {}) }));
    for (const job of jobsByDay.get(date) ?? []) {
      jobs.push({ start: job.start, end: job.end, location: null, ...(job.blocksDay ? { blocksDay: true } : {}), ...(job.resourceIds?.length ? { resourceIds: job.resourceIds } : {}) });
    }
    const staff = staffByDate.get(date) ?? [];
    const resources: BookingResourceWindow[] = toBookingResourceWindows(
      withPlanningCapacity(staff),
      { lat: 0, lng: 0 },
    );
    const availability = calculateScheduleAvailability({
      date,
      timeZone,
      workdayStart: bookingConfig.workdayStart,
      workdayEnd: bookingConfig.workdayEnd,
      workdays: bookingConfig.workdays,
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
