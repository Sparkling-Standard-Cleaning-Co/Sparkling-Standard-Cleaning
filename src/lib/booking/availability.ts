/**
 * Pure, server-testable resource-aware availability rules.
 *
 * Google Calendar provides busy jobs; this module turns them into conservative
 * start times for the actual cleaning resources, including origin travel,
 * travel between jobs, buffer time, per-resource working windows and conflict
 * prevention.
 *
 * A job is assigned to one resource by default. A joint job (crewSize 2) must
 * fit both resources. Calendar events created before resource tracking existed
 * carry no resource id and conservatively block every resource.
 *
 * Availability is never inferred from a browser clock or a missing calendar
 * event. If a route cannot be calculated for a required resource, the slot is
 * withheld.
 */
import {
  addDays,
  addMinutes,
  localMinutesOfDay,
  localWeekday,
  zonedTimeToUtc,
} from './time.ts';
import { planCrew } from './crew.ts';
import type { LatLng } from '../travel/server-routing.ts';

export interface SchedulingWindowBounds {
  earliest: Date;
  latest: Date;
}

/**
 * Shared rolling scheduling window used by both public availability and
 * recurring occurrence generation. A local slot is eligible only inside these
 * exact timestamp bounds; a date label alone is not an eligibility test.
 */
export function schedulingWindowBounds(
  now: Date,
  maxAdvanceDays: number,
  minimumNoticeHours: number,
): SchedulingWindowBounds {
  return {
    earliest: addMinutes(now, minimumNoticeHours * 60),
    latest: addMinutes(now, maxAdvanceDays * 24 * 60),
  };
}

export interface BookingResourceWindow {
  id: string;
  workdays: ReadonlyArray<number>;
  workdayStart: string;
  workdayEnd: string;
  origin: LatLng;
  /**
   * A lead- or solo-qualified cleaner anchors an independent crew. Helpers may
   * fill a crew seat but cannot create a bookable slot on their own. Legacy
   * resources default to anchor so historical configuration keeps working.
   */
  anchor?: boolean;
  /** Non-personnel planning capacity; the booking must stay staffing-pending. */
  planning?: boolean;
}

export interface ExistingJob {
  start: Date;
  end: Date;
  location: LatLng | null;
  /** All-day/owner-blocked events block the day for the resources they cover. */
  blocksDay?: boolean;
  /**
   * Resources assigned to this job. An empty/absent list means the job blocks
   * every resource (legacy calendar events are treated conservatively).
   */
  resourceIds?: ReadonlyArray<string>;
}

export interface AvailabilityRequest {
  date: string;
  timeZone: string;
  workdayStart: string;
  workdayEnd: string;
  workdays: ReadonlyArray<number>;
  slotMinutes: number;
  minimumNoticeHours: number;
  maxAdvanceDays: number;
  travelBufferMinutes: number;
  jobBufferMinutes: number;
  /** The real cleaning resources. */
  resources: ReadonlyArray<BookingResourceWindow>;
  /** How many resources this job needs (1 normally, 2 for a joint job). */
  crewSize: number;
  /** Upper bound for the labor-hour planner. */
  maxCrewSize?: number;
  /** Force a specific owner-selected assignment instead of auto-selecting. */
  requiredResourceIds?: ReadonlyArray<string>;
  minimumJobMinutes: number;
  maximumJobMinutes: number;
  durationMinutes: number;
  /**
   * When supplied, the planner converts total person-hours into the smallest
   * crew and on-site duration that fit the requested start before closing.
   * `durationMinutes` is then used only as a legacy fallback.
   */
  laborHours?: number;
  crewEfficiency?: number;
  destination: LatLng;
  jobs: ExistingJob[];
  now: Date;
  travelMinutes: (from: LatLng, to: LatLng) => Promise<number | null>;
}

export interface AvailableSlot {
  start: string;
  end: string;
  startLabel: string;
  endLabel: string;
  /** Server-owned resource assignment. Never sent to the public picker. */
  resourceIds: string[];
  /**
   * Crew required to finish inside the operating window. When the current
   * roster cannot seat the whole crew, `resourceIds` is smaller and the slot
   * is offered as a staffing-pending reservation.
   */
  crewSize?: number;
  /** True when the slot relies on non-personnel planning capacity. */
  planning?: boolean;
}

export interface AvailabilityResult {
  available: boolean;
  enabled: boolean;
  reason?:
    | 'day_closed'
    | 'past_cutoff'
    | 'beyond_window'
    | 'crew_unavailable'
    | 'duration_invalid'
    | 'fully_booked'
    | 'insufficient_resources'
    | 'travel_unavailable'
    | 'resource_unavailable';
  slots: AvailableSlot[];
}

function localPartsToIso(date: Date): string {
  return date.toISOString();
}

function overlaps(startA: Date, endA: Date, startB: Date, endB: Date): boolean {
  return startA < endB && startB < endA;
}

function jobAppliesToResource(job: ExistingJob, resourceId: string): boolean {
  if (!job.resourceIds || job.resourceIds.length === 0) return true;
  return job.resourceIds.includes(resourceId);
}

function minutesBetween(start: Date, end: Date): number {
  return Math.max(0, Math.round((end.getTime() - start.getTime()) / 60_000));
}

interface ResourceEvaluation {
  resourceId: string;
  feasible: boolean;
  busyMinutes: number;
  reason?: 'day_closed' | 'past_cutoff' | 'beyond_window' | 'travel_unavailable' | 'blocked';
}

function isAnchor(resource: BookingResourceWindow | undefined): boolean {
  return resource?.anchor !== false;
}

/**
 * Forms a valid crew. Every crew needs at least one independent anchor
 * (lead/solo). Helpers are preferred for the remaining seats so anchors stay
 * available for a second simultaneous job.
 */
function chooseCrew(
  feasible: ReadonlyArray<ResourceEvaluation>,
  crewSize: number,
  resourcesById: ReadonlyMap<string, BookingResourceWindow>,
  resourceOrder: ReadonlyMap<string, number>,
): ResourceEvaluation[] | null {
  const order = (entry: ResourceEvaluation): number =>
    entry.busyMinutes * 1000 + (resourceOrder.get(entry.resourceId) ?? 0);
  const sorted = [...feasible].sort((a, b) => order(a) - order(b));
  const anchor = sorted.find((entry) => isAnchor(resourcesById.get(entry.resourceId)));
  if (!anchor) return null;
  if (crewSize === 1) return [anchor];
  const rest = sorted
    .filter((entry) => entry.resourceId !== anchor.resourceId)
    .sort((a, b) => {
      const anchorDelta =
        Number(isAnchor(resourcesById.get(a.resourceId))) -
        Number(isAnchor(resourcesById.get(b.resourceId)));
      return anchorDelta || order(a) - order(b);
    });
  if (rest.length < crewSize - 1) return null;
  return [anchor, ...rest.slice(0, crewSize - 1)];
}

function chooseCrewResources(
  feasible: ReadonlyArray<BookingResourceWindow>,
  crewSize: number,
  resourceOrder: ReadonlyMap<string, number>,
): BookingResourceWindow[] | null {
  const sorted = [...feasible].sort(
    (a, b) => (resourceOrder.get(a.id) ?? 0) - (resourceOrder.get(b.id) ?? 0),
  );
  const anchor = sorted.find((resource) => isAnchor(resource));
  if (!anchor) return null;
  if (crewSize === 1) return [anchor];
  const rest = sorted
    .filter((resource) => resource.id !== anchor.id)
    .sort((a, b) => Number(isAnchor(a)) - Number(isAnchor(b)));
  if (rest.length < crewSize - 1) return null;
  return [anchor, ...rest.slice(0, crewSize - 1)];
}

async function evaluateResource(
  request: AvailabilityRequest,
  resource: BookingResourceWindow,
  candidateStart: Date,
  candidateEnd: Date,
  dayStart: Date,
  dayEnd: Date,
  bufferMinutes: number,
  travel: (from: LatLng, to: LatLng) => Promise<number | null>,
): Promise<ResourceEvaluation> {
  const busyMinutes = request.jobs
    .filter((job) => jobAppliesToResource(job, resource.id))
    .reduce((sum, job) => sum + minutesBetween(job.start, job.end), 0);

  if (!resource.workdays.includes(localWeekday(request.date, request.timeZone))) {
    return { resourceId: resource.id, feasible: false, busyMinutes, reason: 'day_closed' };
  }
  if (dayEnd <= request.now) {
    return { resourceId: resource.id, feasible: false, busyMinutes, reason: 'past_cutoff' };
  }
  if (candidateStart < dayStart || candidateEnd > dayEnd) {
    return { resourceId: resource.id, feasible: false, busyMinutes, reason: 'blocked' };
  }

  const jobs = request.jobs
    .filter((job) => jobAppliesToResource(job, resource.id))
    .sort((a, b) => a.start.getTime() - b.start.getTime());
  if (jobs.some((job) => job.blocksDay)) {
    return { resourceId: resource.id, feasible: false, busyMinutes, reason: 'day_closed' };
  }

  let previousJob: ExistingJob | null = null;
  let nextJob: ExistingJob | null = null;
  for (const job of jobs) {
    if (overlaps(candidateStart, candidateEnd, job.start, job.end)) {
      return { resourceId: resource.id, feasible: false, busyMinutes, reason: 'blocked' };
    }
    if (job.end <= candidateStart) previousJob = job;
    if (job.start >= candidateEnd) {
      nextJob = job;
      break;
    }
  }

  // The first appointment uses the employee's applicable starting origin
  // (default branch origin, verified employee address, alternate or temporary
  // override). Subsequent appointments use the previous appointment's location.
  let earliestStart = dayStart;
  if (previousJob) {
    if (!previousJob.location) {
      return { resourceId: resource.id, feasible: false, busyMinutes, reason: 'travel_unavailable' };
    }
    const fromTravel = await travel(previousJob.location, request.destination);
    if (fromTravel === null) {
      return { resourceId: resource.id, feasible: false, busyMinutes, reason: 'travel_unavailable' };
    }
    earliestStart = addMinutes(previousJob.end, bufferMinutes + fromTravel);
  } else {
    const startTravel = await travel(resource.origin, request.destination);
    if (startTravel === null) {
      return { resourceId: resource.id, feasible: false, busyMinutes, reason: 'travel_unavailable' };
    }
    earliestStart = addMinutes(dayStart, startTravel);
  }
  if (candidateStart < earliestStart) {
    return { resourceId: resource.id, feasible: false, busyMinutes, reason: 'blocked' };
  }

  if (nextJob) {
    if (!nextJob.location) {
      return { resourceId: resource.id, feasible: false, busyMinutes, reason: 'travel_unavailable' };
    }
    const toTravel = await travel(request.destination, nextJob.location);
    if (toTravel === null) {
      return { resourceId: resource.id, feasible: false, busyMinutes, reason: 'travel_unavailable' };
    }
    const latestEnd = addMinutes(nextJob.start, -(bufferMinutes + toTravel));
    if (candidateEnd > latestEnd) {
      return { resourceId: resource.id, feasible: false, busyMinutes, reason: 'blocked' };
    }
  }

  return { resourceId: resource.id, feasible: true, busyMinutes };
}

export async function calculateAvailability(
  request: AvailabilityRequest,
  formatTime: (date: Date, timeZone: string) => string,
): Promise<AvailabilityResult> {
  if (request.resources.length === 0 || request.crewSize < 1) {
    return { available: false, enabled: true, reason: 'crew_unavailable', slots: [] };
  }
  if (request.crewSize > request.resources.length) {
    return { available: false, enabled: true, reason: 'crew_unavailable', slots: [] };
  }
  if (request.requiredResourceIds && request.requiredResourceIds.length !== request.crewSize) {
    return { available: false, enabled: true, reason: 'insufficient_resources', slots: [] };
  }
  if (
    request.durationMinutes < request.minimumJobMinutes ||
    request.durationMinutes > request.maximumJobMinutes
  ) {
    return { available: false, enabled: true, reason: 'duration_invalid', slots: [] };
  }

  const { earliest, latest } = schedulingWindowBounds(
    request.now,
    request.maxAdvanceDays,
    request.minimumNoticeHours,
  );
  const overallStart = zonedTimeToUtc(request.date, request.workdayStart, request.timeZone);
  const overallEnd = zonedTimeToUtc(request.date, request.workdayEnd, request.timeZone);
  if (overallEnd <= earliest) {
    return { available: false, enabled: true, reason: 'past_cutoff', slots: [] };
  }
  if (overallStart > latest) {
    return { available: false, enabled: true, reason: 'beyond_window', slots: [] };
  }

  const weekday = localWeekday(request.date, request.timeZone);
  const openResources = request.resources.filter(
    (resource) =>
      request.workdays.includes(weekday) && resource.workdays.includes(weekday),
  );
  if (openResources.length === 0) {
    return { available: false, enabled: true, reason: 'day_closed', slots: [] };
  }

  const travelCache = new Map<string, Promise<number | null>>();
  const travel = (from: LatLng, to: LatLng): Promise<number | null> => {
    const key = `${from.lat.toFixed(5)},${from.lng.toFixed(5)}|${to.lat.toFixed(5)},${to.lng.toFixed(5)}`;
    const cached = travelCache.get(key);
    if (cached) return cached;
    const pending = request.travelMinutes(from, to);
    travelCache.set(key, pending);
    return pending;
  };

  const resourcesById = new Map(openResources.map((resource) => [resource.id, resource]));
  const resourceOrder = new Map(request.resources.map((resource, index) => [resource.id, index]));
  const candidateResources =
    request.requiredResourceIds && request.requiredResourceIds.length > 0
      ? request.requiredResourceIds
          .map((id) => resourcesById.get(id))
          .filter((resource): resource is BookingResourceWindow => Boolean(resource))
      : openResources;
  if (request.requiredResourceIds && candidateResources.length !== request.requiredResourceIds.length) {
    return { available: false, enabled: true, reason: 'resource_unavailable', slots: [] };
  }

  const buffer = request.travelBufferMinutes + request.jobBufferMinutes;
  const windowStart = new Date(Math.max(overallStart.getTime(), earliest.getTime()));
  const windowEnd = new Date(Math.min(overallEnd.getTime(), latest.getTime()));
  const slots: AvailableSlot[] = [];
  let sawTravelFailure = false;
  let cursor = new Date(windowStart);
  const laborHours =
    Number.isFinite(request.laborHours) && (request.laborHours ?? 0) > 0
      ? (request.laborHours as number)
      : null;

  // Align to the owner's local slot grid, not the UTC clock.
  const slotMs = request.slotMinutes * 60_000;
  const offset = cursor.getTime() - overallStart.getTime();
  const remainder = ((offset % slotMs) + slotMs) % slotMs;
  if (remainder !== 0) cursor = new Date(cursor.getTime() + (slotMs - remainder));
  const workdayEndMinutes =
    Number(request.workdayEnd.slice(0, 2)) * 60 + Number(request.workdayEnd.slice(3, 5));

  while (cursor.getTime() < windowEnd.getTime()) {
    const candidateStart = new Date(cursor);
    let crewSize = request.crewSize;
    let candidateDurationMs = request.durationMinutes * 60_000;
    if (laborHours !== null) {
      const plan = planCrew({
        laborHours,
        startMinutes: localMinutesOfDay(candidateStart, request.timeZone),
        workdayEndMinutes,
        minimumJobMinutes: request.minimumJobMinutes,
        maximumJobMinutes: request.maximumJobMinutes,
        maxCrewSize: request.maxCrewSize ?? 2,
        efficiency: request.crewEfficiency ?? 1,
        slotMinutes: request.slotMinutes,
      });
      if (!plan.feasible) {
        cursor = new Date(cursor.getTime() + slotMs);
        continue;
      }
      crewSize = plan.crewSize;
      candidateDurationMs = plan.durationMinutes * 60_000;
    }
    const candidateEnd = new Date(candidateStart.getTime() + candidateDurationMs);
    if (candidateEnd.getTime() > windowEnd.getTime()) {
      cursor = new Date(cursor.getTime() + slotMs);
      continue;
    }
    const evaluations: ResourceEvaluation[] = [];

    for (const resource of candidateResources) {
      const localStart = zonedTimeToUtc(
        request.date,
        resource.workdayStart || request.workdayStart,
        request.timeZone,
      );
      const localEnd = zonedTimeToUtc(
        request.date,
        resource.workdayEnd || request.workdayEnd,
        request.timeZone,
      );
      const evaluation = await evaluateResource(
        request,
        resource,
        candidateStart,
        candidateEnd,
        localStart,
        localEnd,
        buffer,
        travel,
      );
      evaluations.push(evaluation);
      if (evaluation.reason === 'travel_unavailable') sawTravelFailure = true;
    }

    const feasible = evaluations.filter((evaluation) => evaluation.feasible);
    // A partially staffable slot is still operationally feasible: the customer
    // may reserve it as staffing-pending while management secures the second
    // seat. Never offer a slot with no anchor cleaner at all.
    const assignable = Math.max(1, Math.min(crewSize, candidateResources.length));
    const chosen =
      chooseCrew(feasible, assignable, resourcesById, resourceOrder) ??
      (laborHours !== null && assignable > 1
        ? chooseCrew(feasible, 1, resourcesById, resourceOrder)
        : null);
    if (chosen) {
      const planning = chosen.some(
        (evaluation) => resourcesById.get(evaluation.resourceId)?.planning === true,
      );
      slots.push({
        start: localPartsToIso(candidateStart),
        end: localPartsToIso(candidateEnd),
        startLabel: formatTime(candidateStart, request.timeZone),
        endLabel: formatTime(candidateEnd, request.timeZone),
        resourceIds: chosen.map((evaluation) => evaluation.resourceId),
        crewSize,
        ...(planning ? { planning: true } : {}),
      });
    }
    cursor = new Date(cursor.getTime() + slotMs);
  }

  if (slots.length === 0) {
    let reason: AvailabilityResult['reason'] = sawTravelFailure ? 'travel_unavailable' : 'fully_booked';
    if (request.crewSize > 1 && !sawTravelFailure) reason = 'insufficient_resources';
    return { available: false, enabled: true, reason, slots };
  }

  return { available: true, enabled: true, slots };
}

export function bookingDateWindow(now: Date, maxAdvanceDays: number): string[] {
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Chicago',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
  const dates: string[] = [];
  for (let index = 0; index <= maxAdvanceDays; index += 1) dates.push(addDays(today, index));
  return dates;
}

export interface ScheduleAvailabilityRequest {
  date: string;
  timeZone: string;
  workdayStart: string;
  workdayEnd: string;
  workdays: ReadonlyArray<number>;
  slotMinutes: number;
  minimumNoticeHours: number;
  maxAdvanceDays: number;
  resources: ReadonlyArray<BookingResourceWindow>;
  crewSize: number;
  minimumJobMinutes: number;
  maximumJobMinutes: number;
  durationMinutes: number;
  jobs: ExistingJob[];
  now: Date;
}

/** Location-independent schedule preview. Travel is intentionally absent. */
export function calculateScheduleAvailability(
  request: ScheduleAvailabilityRequest,
  formatTime: (date: Date, timeZone: string) => string,
): AvailabilityResult {
  if (request.resources.length === 0 || request.crewSize < 1 || request.crewSize > request.resources.length) {
    return { available: false, enabled: true, reason: 'crew_unavailable', slots: [] };
  }
  if (request.durationMinutes < request.minimumJobMinutes || request.durationMinutes > request.maximumJobMinutes) {
    return { available: false, enabled: true, reason: 'duration_invalid', slots: [] };
  }
  const { earliest, latest } = schedulingWindowBounds(
    request.now,
    request.maxAdvanceDays,
    request.minimumNoticeHours,
  );
  const dayStart = zonedTimeToUtc(request.date, request.workdayStart, request.timeZone);
  const dayEnd = zonedTimeToUtc(request.date, request.workdayEnd, request.timeZone);
  if (dayEnd <= earliest) return { available: false, enabled: true, reason: 'past_cutoff', slots: [] };
  if (dayStart > latest) return { available: false, enabled: true, reason: 'beyond_window', slots: [] };
  if (!request.workdays.includes(localWeekday(request.date, request.timeZone))) {
    return { available: false, enabled: true, reason: 'day_closed', slots: [] };
  }
  const jobs = request.jobs.some((job) => job.blocksDay)
    ? []
    : request.jobs;
  if (request.jobs.some((job) => job.blocksDay)) {
    return { available: false, enabled: true, reason: 'day_closed', slots: [] };
  }
  const resourceOrder = new Map(request.resources.map((resource, index) => [resource.id, index]));
  const slots: AvailableSlot[] = [];
  const startFloor = Math.max(dayStart.getTime(), earliest.getTime());
  for (let cursor = startFloor; cursor + request.durationMinutes * 60_000 <= dayEnd.getTime(); cursor += request.slotMinutes * 60_000) {
    const candidateStart = new Date(cursor);
    const candidateEnd = addMinutes(candidateStart, request.durationMinutes);
    const feasibleResources = request.resources.filter((resource) => {
      if (!resource.workdays.includes(localWeekday(request.date, request.timeZone))) return false;
      return !jobs
        .filter((job) => jobAppliesToResource(job, resource.id))
        .some((job) => overlaps(candidateStart, candidateEnd, job.start, job.end));
    });
    const chosen = chooseCrewResources(feasibleResources, request.crewSize, resourceOrder);
    if (!chosen) continue;
    slots.push({
      start: localPartsToIso(candidateStart),
      end: localPartsToIso(candidateEnd),
      startLabel: formatTime(candidateStart, request.timeZone),
      endLabel: formatTime(candidateEnd, request.timeZone),
      resourceIds: chosen.map((resource) => resource.id),
      ...(chosen.some((resource) => resource.planning === true) ? { planning: true } : {}),
    });
  }
  return { available: slots.length > 0, enabled: true, ...(slots.length === 0 ? { reason: 'fully_booked' as const } : {}), slots };
}
