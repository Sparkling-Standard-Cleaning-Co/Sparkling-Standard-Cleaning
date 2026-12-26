import { bookingConfig } from '../../config/booking.ts';
import { availabilityForDate, type BookingEnv } from '../booking/service.ts';
import { schedulingWindowBounds, type SchedulingWindowBounds } from '../booking/availability.ts';
import {
  createCalendarEvent,
  deleteCalendarEvent,
  findCalendarEventByReference,
  getCalendarEvent,
  inspectCalendarEvent,
  updateCalendarEvent,
  type CalendarEventState,
} from '../booking/google-calendar.ts';
import { addDays, zonedTimeToUtc } from '../booking/time.ts';
import { resolveAddress } from '../location/server-geocode.ts';
import {
  effectivePropertyPrecision,
  usableCoordinates,
} from './property-profile.ts';
import type { AdminActor } from './operations.ts';
import { AdminAuthError, audit } from './operations.ts';
import type { D1Database } from './d1.ts';
import type { AdminDbEnv } from './d1.ts';
import {
  buildRecurringVisitSnapshot,
  captureRecurringPlanAppointmentSnapshots,
  listRecurringPlanAddons,
  parseRecurringVisitSnapshot,
  serializeRecurringVisitSnapshot,
} from './recurring-addons.ts';

export interface RecurringDependencies {
  availability: typeof availabilityForDate;
  findEvent: typeof findCalendarEventByReference;
  getEvent: typeof getCalendarEvent;
  inspectEvent: typeof inspectCalendarEvent;
  createEvent: typeof createCalendarEvent;
  updateEvent: typeof updateCalendarEvent;
  deleteEvent: typeof deleteCalendarEvent;
  geocode: typeof resolveAddress;
}

export interface RecurringEnv extends BookingEnv, AdminDbEnv {}

interface PlanRow extends Record<string, unknown> {
  id: string;
  customer_id: string;
  property_id: string;
  branch_id: string | null;
  frequency: string;
  status: string;
  service_code?: string | null;
  ongoing_price_cents?: number | null;
  start_date: string;
  window: string | null;
  start_time: string | null;
  duration_minutes: number | null;
  first_duration_minutes: number | null;
  crew_size: number | null;
  assigned_team_member_ids?: string | null;
  booking_reference?: string | null;
  commercial_schedule_id?: string | null;
  scope_notes?: string | null;
  access_instructions?: string | null;
  required_qualifications?: string | null;
  next_visit_date?: string | null;
  sync_status?: string;
  sync_error?: string;
  addon_duration_minutes?: number | null;
  addon_summary?: string | null;
  line1: string;
  city: string | null;
  state: string | null;
  postal_code: string | null;
  latitude: number | null;
  longitude: number | null;
  geocode_attempts?: number | null;
  geocode_last_attempt_at?: string | null;
  geocode_next_attempt_at?: string | null;
  geocode_last_error?: string | null;
  first_name: string | null;
  last_name: string | null;
}

function localToday(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: bookingConfig.timeZone,
    year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());
}

function planningCapacityForPlan(plan: Pick<PlanRow, 'booking_reference'>): boolean {
  // A plan created from a real customer booking follows the same public
  // planning-capacity policy as the first visit. Owner-created plans keep
  // real-roster scheduling so an administrator sees genuine conflicts.
  return Boolean(plan.booking_reference?.trim());
}

function timeZoneForPlan(plan: { branch_id?: string | null }): string {
  return plan.branch_id === 'branch_tampa' ? 'America/New_York' : bookingConfig.timeZone;
}

function todayForTimeZone(timeZone: string, now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(now);
}

export interface RecurringOccurrenceWindow {
  today: string;
  bounds: SchedulingWindowBounds;
  candidates: string[];
  eligibleDates: string[];
  deferredDates: string[];
}

/**
 * The single occurrence-window predicate used by recurring generation and
 * commercial scheduling. Date labels are filtered through the same exact
 * timestamp bounds as public availability, so the far edge of the rolling
 * horizon is deferred rather than reported as a capacity conflict.
 */
export function recurringOccurrenceWindow(
  schedule: Pick<EffectiveRecurringSchedule, 'startDate' | 'frequency' | 'startTime'>,
  timeZone: string,
  now = new Date(),
): RecurringOccurrenceWindow {
  const bounds = schedulingWindowBounds(
    now,
    bookingConfig.maxAdvanceDays,
    bookingConfig.minimumNoticeHours,
  );
  const today = todayForTimeZone(timeZone, now);
  const horizonEnd = addDays(today, bookingConfig.maxAdvanceDays + 1);
  const candidates = occurrenceDatesWithin(
    schedule.startDate,
    schedule.frequency,
    today,
    horizonEnd,
  );
  if (candidates.length === 0 && schedule.startDate > horizonEnd) {
    candidates.push(schedule.startDate);
  }
  const eligibleDates: string[] = [];
  const deferredDates: string[] = [];
  for (const date of candidates) {
    const start = zonedTimeToUtc(date, schedule.startTime, timeZone);
    if (start.getTime() > bounds.latest.getTime()) deferredDates.push(date);
    else eligibleDates.push(date);
  }
  return { today, bounds, candidates, eligibleDates, deferredDates };
}

export type RecurringDestinationFailureReason =
  | 'property_location_missing'
  | 'property_coordinates_invalid'
  | 'property_address_incomplete'
  | 'geocoder_unavailable'
  | 'geocoder_invalid_response'
  | 'geocoder_backoff'
  | 'property_address_changed';

export type RecurringDestinationResult =
  | { ok: true; destination: { lat: number; lng: number }; source: 'stored' | 'geocoded' }
  | { ok: false; reason: RecurringDestinationFailureReason };

export interface RecurringLocationProperty {
  id: string;
  line1: string;
  city: string | null;
  state: string | null;
  postal_code: string | null;
  latitude: number | null;
  longitude: number | null;
  geocode_attempts?: number | null;
  geocode_last_attempt_at?: string | null;
  geocode_next_attempt_at?: string | null;
  geocode_last_error?: string | null;
}

/**
 * Bounded retry delay for unresolved recurring locations. A transient provider
 * failure backs off from hours to one week so daily worker runs cannot consume
 * repeated geocoding allowance while the address remains unresolved.
 */
export function geocodeRetryDelayMs(attempt: number): number {
  const normalized = Math.max(1, Math.floor(attempt));
  if (normalized <= 1) return 6 * 60 * 60 * 1000;
  if (normalized === 2) return 24 * 60 * 60 * 1000;
  if (normalized === 3) return 72 * 60 * 60 * 1000;
  return 7 * 24 * 60 * 60 * 1000;
}

async function recordGeocodeFailure(
  db: D1Database,
  property: RecurringLocationProperty,
  reason: RecurringDestinationFailureReason,
  now: Date,
): Promise<void> {
  const attempt = Math.max(0, Math.floor(Number(property.geocode_attempts) || 0)) + 1;
  const nextAttemptAt = new Date(now.getTime() + geocodeRetryDelayMs(attempt)).toISOString();
  try {
    await db
      .prepare(
        `UPDATE properties
         SET geocode_attempts = ?, geocode_last_attempt_at = ?, geocode_next_attempt_at = ?,
             geocode_last_error = ?
         WHERE id = ?`,
      )
      .bind(attempt, now.toISOString(), nextAttemptAt, reason, property.id)
      .run();
  } catch {
    // The failure reason is still returned to the plan synchronization record.
  }
}

function textValue(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Reuses valid stored coordinates, geocodes only when they are absent, and
 * persists a successful lookup on the property so later worker runs do not
 * consume repeated provider requests. Precision labels never substitute for
 * actual coordinates.
 */
export async function resolveRecurringDestination(
  env: RecurringEnv | BookingEnv,
  db: D1Database,
  property: RecurringLocationProperty,
  geocode: typeof resolveAddress = resolveAddress,
  now = new Date(),
): Promise<RecurringDestinationResult> {
  const hasLatitude =
    property.latitude !== null &&
    property.latitude !== undefined &&
    String(property.latitude).trim() !== '';
  const hasLongitude =
    property.longitude !== null &&
    property.longitude !== undefined &&
    String(property.longitude).trim() !== '';
  if (hasLatitude || hasLongitude) {
    const stored =
      hasLatitude && hasLongitude
        ? usableCoordinates(property.latitude, property.longitude)
        : null;
    if (!stored) return { ok: false, reason: 'property_coordinates_invalid' };
    return {
      ok: true,
      destination: { lat: stored.latitude, lng: stored.longitude },
      source: 'stored',
    };
  }
  const line1 = textValue(property.line1);
  const city = textValue(property.city);
  const state = textValue(property.state);
  const postal = textValue(property.postal_code);
  if (!line1 || !state || (!city && !postal)) {
    return { ok: false, reason: 'property_address_incomplete' };
  }
  const nextAttemptAt = textValue(property.geocode_next_attempt_at);
  if (
    nextAttemptAt &&
    Number.isFinite(Date.parse(nextAttemptAt)) &&
    Date.parse(nextAttemptAt) > now.getTime()
  ) {
    return { ok: false, reason: 'geocoder_backoff' };
  }
  const address = [line1, city, state, postal].filter(Boolean).join(', ');
  let resolved: Awaited<ReturnType<typeof resolveAddress>>;
  try {
    resolved = await geocode(env as never, address);
  } catch {
    await recordGeocodeFailure(db, property, 'geocoder_unavailable', now);
    return { ok: false, reason: 'geocoder_unavailable' };
  }
  if (!resolved) {
    await recordGeocodeFailure(db, property, 'property_location_missing', now);
    return { ok: false, reason: 'property_location_missing' };
  }
  const valid = usableCoordinates(
    (resolved as { lat?: unknown }).lat,
    (resolved as { lng?: unknown }).lng,
  );
  if (!valid) {
    await recordGeocodeFailure(db, property, 'geocoder_invalid_response', now);
    return { ok: false, reason: 'geocoder_invalid_response' };
  }
  const precision = effectivePropertyPrecision(
    (resolved as { precise?: boolean }).precise === false ? 'street' : 'exact',
    true,
    postal,
  );
  try {
    await db
      .prepare(
        `UPDATE properties
         SET latitude = ?, longitude = ?, precision = ?,
             geocode_attempts = 0, geocode_last_attempt_at = ?,
             geocode_next_attempt_at = NULL, geocode_last_error = '', updated_at = ?
         WHERE id = ?`,
      )
      .bind(
        valid.latitude,
        valid.longitude,
        precision,
        now.toISOString(),
        now.toISOString(),
        property.id,
      )
      .run();
  } catch {
    // Scheduling can continue with the resolved coordinates; the next run may retry persistence.
  }
  const current = await db
    .prepare(
      'SELECT line1, city, state, postal_code, latitude, longitude FROM properties WHERE id = ? LIMIT 1',
    )
    .bind(property.id)
    .first<{
      line1: string | null;
      city: string | null;
      state: string | null;
      postal_code: string | null;
      latitude: number | null;
      longitude: number | null;
    }>()
    .catch(() => null);
  if (current) {
    const sameAddress =
      textValue(current.line1) === line1 &&
      textValue(current.city) === city &&
      textValue(current.state).toUpperCase() === state.toUpperCase() &&
      textValue(current.postal_code) === postal;
    if (!sameAddress) return { ok: false, reason: 'property_address_changed' };
    const persisted = usableCoordinates(current.latitude, current.longitude);
    if (persisted) {
      return {
        ok: true,
        destination: { lat: persisted.latitude, lng: persisted.longitude },
        source: 'geocoded',
      };
    }
  }
  return {
    ok: true,
    destination: { lat: valid.latitude, lng: valid.longitude },
    source: 'geocoded',
  };
}

function localPlanProperty(plan: PlanRow): RecurringLocationProperty {
  return {
    id: plan.property_id,
    line1: plan.line1,
    city: plan.city,
    state: plan.state,
    postal_code: plan.postal_code,
    latitude: plan.latitude,
    longitude: plan.longitude,
    geocode_attempts: plan.geocode_attempts ?? null,
    geocode_last_attempt_at: plan.geocode_last_attempt_at ?? null,
    geocode_next_attempt_at: plan.geocode_next_attempt_at ?? null,
    geocode_last_error: plan.geocode_last_error ?? null,
  };
}

async function pastStartUnscheduled(
  db: D1Database,
  planId: string,
  schedule: EffectiveRecurringSchedule,
  timeZone: string,
  now: Date,
  today: string,
): Promise<boolean> {
  const anchorStart = zonedTimeToUtc(schedule.startDate, schedule.startTime, timeZone);
  const anchorIsPast =
    schedule.startDate < today || anchorStart.getTime() < now.getTime();
  if (!anchorIsPast) return false;
  const existing = await db
    .prepare(
      'SELECT id FROM recurring_occurrences WHERE plan_id = ? AND occurrence_date = ? LIMIT 1',
    )
    .bind(planId, schedule.startDate)
    .first<{ id: string }>();
  if (existing?.id) return false;
  // An owner-approved future occurrence resolves the historical anchor for
  // horizon synchronization. The missed anchor itself is never backfilled;
  // existing future commitments are preserved while the remaining horizon can
  // continue to be scheduled.
  const approvedFuture = await db
    .prepare(
      `SELECT id FROM recurring_occurrences
       WHERE plan_id = ? AND status = 'scheduled' AND occurrence_date >= ?
       ORDER BY occurrence_date ASC LIMIT 1`,
    )
    .bind(planId, today)
    .first<{ id: string }>();
  return !approvedFuture?.id;
}

async function nextScheduledVisitDate(
  db: D1Database,
  planId: string,
  today: string,
): Promise<string | null> {
  const row = await db
    .prepare(
      `SELECT occurrence_date FROM recurring_occurrences
       WHERE plan_id = ? AND status = 'scheduled' AND occurrence_date >= ?
       ORDER BY occurrence_date ASC LIMIT 1`,
    )
    .bind(planId, today)
    .first<{ occurrence_date: string }>();
  return row?.occurrence_date ?? null;
}

async function scheduledOccurrenceCount(
  db: D1Database,
  planId: string,
  today: string,
): Promise<number> {
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS n FROM recurring_occurrences
       WHERE plan_id = ? AND status = 'scheduled' AND occurrence_date >= ?`,
    )
    .bind(planId, today)
    .first<{ n: number }>();
  return Number(row?.n ?? 0);
}

export function availabilityConflictReason(
  result: Awaited<ReturnType<typeof availabilityForDate>>,
  start: Date,
  bounds: SchedulingWindowBounds,
): string {
  const availability = result.ok ? result.availability : null;
  if (availability?.reason) return availability.reason;
  if (start.getTime() > bounds.latest.getTime()) return 'beyond_window';
  if (start.getTime() < bounds.earliest.getTime()) return 'past_cutoff';
  return 'slot_unavailable';
}

function appointmentNotes(
  plan: Pick<PlanRow, 'scope_notes' | 'access_instructions' | 'required_qualifications' | 'addon_summary'>,
  addonSummary = plan.addon_summary ?? '',
): string {
  const parts = ['Recurring cleaning'];
  if (addonSummary.trim()) parts.push(`Add-ons: ${addonSummary.trim()}`);
  if (plan.scope_notes?.trim()) parts.push(`Scope: ${plan.scope_notes.trim()}`);
  if (plan.access_instructions?.trim()) parts.push(`Access: ${plan.access_instructions.trim()}`);
  if (plan.required_qualifications?.trim()) {
    parts.push(`Required qualifications: ${plan.required_qualifications.trim()}`);
  }
  return parts.join('\n').slice(0, 2000);
}

export function monthAnchored(startDate: string, months: number): string {
  const [year, month, day] = startDate.slice(0, 10).split('-').map(Number);
  const targetMonth = (month ?? 1) - 1 + months;
  const targetYear = (year ?? 1970) + Math.floor(targetMonth / 12);
  const normalizedMonth = ((targetMonth % 12) + 12) % 12;
  const days = new Date(Date.UTC(targetYear, normalizedMonth + 1, 0, 12)).getUTCDate();
  const targetDay = Math.min(day ?? 1, days);
  return `${targetYear}-${String(normalizedMonth + 1).padStart(2, '0')}-${String(targetDay).padStart(2, '0')}`;
}

export function occurrenceDate(startDate: string, frequency: string, index: number): string {
  if (frequency === 'weekly') return addDays(startDate, index * 7);
  if (frequency === 'biweekly') return addDays(startDate, index * 14);
  return monthAnchored(startDate, index);
}

export function occurrenceDatesWithin(startDate: string, frequency: string, fromDate: string, toDate: string): string[] {
  if (!['weekly', 'biweekly', 'monthly'].includes(frequency)) return [];
  const dates: string[] = [];
  let index = 0;
  if (frequency === 'weekly' || frequency === 'biweekly') {
    const step = frequency === 'weekly' ? 7 : 14;
    const days = Math.floor((Date.parse(fromDate + 'T12:00:00Z') - Date.parse(startDate + 'T12:00:00Z')) / 86_400_000);
    index = Math.max(0, Math.floor(days / step));
    while (occurrenceDate(startDate, frequency, index) < fromDate) index += 1;
  } else {
    const [sy = 1970, sm = 1] = startDate.split('-').map(Number);
    const [fy = 1970, fm = 1] = fromDate.split('-').map(Number);
    index = Math.max(0, (fy - sy) * 12 + (fm - sm) - 1);
    while (occurrenceDate(startDate, frequency, index) < fromDate) index += 1;
  }
  for (let i = index; i < index + 200; i += 1) {
    const date = occurrenceDate(startDate, frequency, i);
    if (date > toDate) break;
    dates.push(date);
  }
  return dates;
}

function occurrenceId(planId: string, date: string): string {
  return `occ_${planId}_${date}`;
}

function snapshotAddonSummary(snapshot: ReturnType<typeof parseRecurringVisitSnapshot>): string {
  if (!snapshot) return '';
  return snapshot.addons
    .map((addon) => `${addon.name}${addon.quantity > 1 ? ` x${addon.quantity}` : ''}`)
    .join(', ');
}

function reference(planId: string, date: string): string {
  return `RECURRING-${planId}-${date}`;
}

async function loadPlan(db: D1Database, actor: AdminActor, planId: string): Promise<PlanRow> {  const branch = actor.role === 'owner' ? { sql: '', bind: [] as unknown[] }
    : actor.branchId ? { sql: ' AND r.branch_id = ?', bind: [actor.branchId] } : { sql: ' AND 1 = 0', bind: [] as unknown[] };
  const row = await db.prepare(
    `SELECT r.*, p.line1, p.city, p.state, p.postal_code, p.latitude, p.longitude,
            p.geocode_attempts, p.geocode_last_attempt_at, p.geocode_next_attempt_at,
            p.geocode_last_error, c.first_name, c.last_name,
            COALESCE((SELECT SUM(a.duration_minutes * a.quantity)
                      FROM recurring_plan_addons a
                      WHERE a.plan_id = r.id AND a.active = 1), 0) AS addon_duration_minutes,
            COALESCE((SELECT GROUP_CONCAT(a.name || CASE WHEN a.quantity > 1 THEN ' x' || a.quantity ELSE '' END, ', ')
                      FROM recurring_plan_addons a
                      WHERE a.plan_id = r.id AND a.active = 1), '') AS addon_summary
     FROM recurring_plans r
     JOIN properties p ON p.id = r.property_id
     JOIN customers c ON c.id = r.customer_id
     WHERE r.id = ? ${branch.sql} LIMIT 1`,
  ).bind(planId, ...branch.bind).first<PlanRow>();
  if (!row) throw new AdminAuthError(404, 'recurring_not_found');
  return row;
}

async function recurringDestination(
  env: RecurringEnv,
  db: D1Database,
  plan: PlanRow,
  geocode: typeof resolveAddress,
  now = new Date(),
): Promise<RecurringDestinationResult> {
  return resolveRecurringDestination(env, db, localPlanProperty(plan), geocode, now);
}

async function cancelFutureOccurrences(
  env: RecurringEnv,
  db: D1Database,
  planId: string,
  deleter: typeof deleteCalendarEvent = deleteCalendarEvent,
  reason = '',
): Promise<string[]> {
  const today = localToday();
  const rows = await db.prepare(
    `SELECT o.id, o.calendar_event_id, o.appointment_id
     FROM recurring_occurrences o
     WHERE o.plan_id = ? AND o.occurrence_date >= ? AND o.status = 'scheduled'`,
  ).bind(planId, today).all<{ id: string; calendar_event_id: string | null; appointment_id: string | null }>();
  const errors: string[] = [];
  for (const row of rows.results ?? []) {
    if (row.calendar_event_id) {
      const deleted = await deleter(env, row.calendar_event_id);
      if (!deleted.ok) {
        errors.push(`${row.id}:calendar_cancel_failed`);
        continue;
      }
    }
    await db.prepare("UPDATE recurring_occurrences SET status = 'cancelled', sync_error = ? WHERE id = ?").bind(reason, row.id).run();
    if (row.appointment_id) {
      await db.prepare(
        "UPDATE appointments SET status = 'cancelled', cancelled_at = ?, updated_at = ? WHERE id = ? AND status IN ('pending','confirmed')",
      ).bind(new Date().toISOString(), new Date().toISOString(), row.appointment_id).run();
    }
  }
  return errors;
}

export interface RecurringSyncResult {
  ok: boolean;
  status:
    | 'fully_scheduled'
    | 'partially_scheduled'
    | 'conflict'
    | 'sync_failed'
    | 'deferred'
    | 'paused'
    | 'cancelled'
    | 'completed';
  created: number;
  updated: number;
  skipped: number;
  conflicts: Array<{ date: string; reason: string }>;
  deferred: string[];
  errors: string[];
}

export interface ProposedRecurringSchedule {
  frequency?: string;
  startDate?: string;
  window?: string;
  startTime?: string;
  durationMinutes?: number;
  firstDurationMinutes?: number;
  crewSize?: number;
  assignedTeamMemberIds?: string[];
  ongoingPriceCents?: number;
}

export interface EffectiveRecurringSchedule {
  frequency: string;
  startDate: string;
  window: string;
  startTime: string;
  durationMinutes: number;
  firstDurationMinutes: number;
  baseDurationMinutes: number;
  baseFirstDurationMinutes: number;
  crewSize: number;
  assignedTeamMemberIds: string[];
}

function storedAssignedTeamMemberIds(value: unknown): string[] {
  if (typeof value !== 'string' || !value.trim()) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!Array.isArray(parsed)) return [];
    return [...new Set(parsed.map((entry) => String(entry).trim()).filter(Boolean))].slice(
      0,
      bookingConfig.maxCrewSize,
    );
  } catch {
    return [];
  }
}

async function resolvePlanCrewResources(
  db: D1Database,
  plan: Pick<PlanRow, 'branch_id'>,
  teamMemberIds: string[],
  crewSize: number,
): Promise<{ ok: true; resourceIds: string[] } | { ok: false; reason: string }> {
  if (teamMemberIds.length === 0) return { ok: true, resourceIds: [] };
  if (teamMemberIds.length !== crewSize) {
    return { ok: false, reason: 'assigned_crew_count' };
  }
  const placeholders = teamMemberIds.map(() => '?').join(', ');
  const rows = await db
    .prepare(
      `SELECT id, branch_id, status, is_bookable, booking_resource_id
       FROM team_members WHERE id IN (${placeholders})`,
    )
    .bind(...teamMemberIds)
    .all<{
      id: string;
      branch_id: string | null;
      status: string;
      is_bookable: number;
      booking_resource_id: string | null;
    }>();
  const members = rows.results ?? [];
  if (members.length !== teamMemberIds.length) {
    return { ok: false, reason: 'assigned_crew_unavailable' };
  }
  const byId = new Map(members.map((member) => [member.id, member]));
  const resourceIds: string[] = [];
  for (const id of teamMemberIds) {
    const member = byId.get(id);
    if (
      !member ||
      member.status !== 'active' ||
      Number(member.is_bookable) !== 1 ||
      !String(member.booking_resource_id ?? '').trim() ||
      (plan.branch_id && member.branch_id && member.branch_id !== plan.branch_id)
    ) {
      return { ok: false, reason: 'assigned_crew_unavailable' };
    }
    resourceIds.push(String(member.booking_resource_id).trim());
  }
  return { ok: true, resourceIds: [...new Set(resourceIds)] };
}

export interface PreparedRecurringSchedule {
  ok: boolean;
  conflicts: Array<{ date: string; reason: string }>;
  dates: Array<{ date: string; start: string; end: string; resourceIds: string[] }>;
  deferredDates: string[];
  schedule?: EffectiveRecurringSchedule;
}

export function effectiveRecurringSchedule(
  plan: Pick<PlanRow, 'frequency' | 'start_date' | 'window' | 'start_time' | 'duration_minutes' | 'first_duration_minutes' | 'crew_size' | 'addon_duration_minutes' | 'assigned_team_member_ids'>,
  proposed: ProposedRecurringSchedule = {},
): EffectiveRecurringSchedule {
  const frequency = proposed.frequency ?? plan.frequency;
  const startDate = (proposed.startDate ?? plan.start_date ?? '').slice(0, 10);
  const window = proposed.window ?? plan.window ?? '';
  const startTime = proposed.startTime ?? plan.start_time ?? '';
  const baseDurationMinutes = Math.round(Number(proposed.durationMinutes ?? plan.duration_minutes));
  const addonDurationMinutes = Math.max(0, Math.round(Number(plan.addon_duration_minutes) || 0));
  const durationMinutes = baseDurationMinutes + addonDurationMinutes;
  const baseFirstDurationMinutes = Math.round(
    Number(proposed.firstDurationMinutes ?? plan.first_duration_minutes ?? baseDurationMinutes),
  );
  const firstDurationMinutes = baseFirstDurationMinutes + addonDurationMinutes;
  const crewSize = Math.max(1, Math.round(Number(proposed.crewSize ?? plan.crew_size ?? 1)));
  const assignedTeamMemberIds =
    proposed.assignedTeamMemberIds !== undefined
      ? [...new Set(proposed.assignedTeamMemberIds.map((id) => String(id).trim()).filter(Boolean))].slice(
          0,
          bookingConfig.maxCrewSize,
        )
      : storedAssignedTeamMemberIds(plan.assigned_team_member_ids);
  if (!['weekly', 'biweekly', 'monthly'].includes(frequency)) {
    throw new AdminAuthError(400, 'frequency_invalid');
  }
  if (!['morning', 'afternoon'].includes(window)) {
    throw new AdminAuthError(400, 'recurring_window_invalid');
  }
  const timeMatch = /^(\d{2}):(\d{2})$/.exec(startTime);
  const minutes = timeMatch ? Number(timeMatch[1]) * 60 + Number(timeMatch[2]) : Number.NaN;
  const insideWindow = window === 'morning'
    ? minutes >= 7 * 60 && minutes <= 8 * 60 + 30
    : minutes >= 12 * 60 + 30 && minutes <= 14 * 60 + 30;
  if (!Number.isFinite(minutes) || minutes % 15 !== 0 || !insideWindow) {
    throw new AdminAuthError(400, 'recurring_start_outside_window');
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate)) throw new AdminAuthError(400, 'recurring_start_date_invalid');
  if (!Number.isFinite(durationMinutes) || durationMinutes < 30 || durationMinutes > 600) {
    throw new AdminAuthError(400, 'recurring_duration_invalid');
  }
  if (!Number.isFinite(firstDurationMinutes) || firstDurationMinutes < 30 || firstDurationMinutes > 600) {
    throw new AdminAuthError(400, 'recurring_duration_invalid');
  }
  if (crewSize > bookingConfig.maxCrewSize) throw new AdminAuthError(400, 'recurring_crew_invalid');
  return {
    frequency,
    startDate,
    window,
    startTime,
    durationMinutes,
    firstDurationMinutes,
    baseDurationMinutes,
    baseFirstDurationMinutes,
    crewSize,
    assignedTeamMemberIds,
  };
}

async function occurrenceEventIds(db: D1Database, planId: string): Promise<string[]> {
  const rows = await db
    .prepare(
      "SELECT calendar_event_id FROM recurring_occurrences WHERE plan_id = ? AND status = 'scheduled' AND calendar_event_id IS NOT NULL",
    )
    .bind(planId)
    .all<{ calendar_event_id: string }>();
  return (rows.results ?? []).map((row) => row.calendar_event_id).filter(Boolean);
}

export async function prepareRecurringScheduleChange(
  env: RecurringEnv,
  db: D1Database,
  actor: AdminActor,
  planId: string,
  proposed: ProposedRecurringSchedule,
  deps: Partial<RecurringDependencies> = {},
): Promise<PreparedRecurringSchedule> {
  const plan = await loadPlan(db, actor, planId);
  const schedule = effectiveRecurringSchedule(plan, proposed);
  const planTimeZone = timeZoneForPlan(plan);
  const now = new Date();
  const window = recurringOccurrenceWindow(schedule, planTimeZone, now);
  const conflicts: PreparedRecurringSchedule['conflicts'] = [];
  const prepared: PreparedRecurringSchedule['dates'] = [];
  const scheduleAnchorStart = zonedTimeToUtc(schedule.startDate, schedule.startTime, planTimeZone);
  if (
    (schedule.startDate < window.today || scheduleAnchorStart.getTime() < now.getTime()) &&
    (await pastStartUnscheduled(db, planId, schedule, planTimeZone, now, window.today))
  ) {
    conflicts.push({ date: schedule.startDate, reason: 'past_start_unscheduled' });
  }
  const crew = await resolvePlanCrewResources(
    db,
    plan,
    schedule.assignedTeamMemberIds,
    schedule.crewSize,
  );
  if (!crew.ok) {
    conflicts.push({ date: schedule.startDate, reason: crew.reason });
  }
  if (window.eligibleDates.length > 0) {
    const destination = await recurringDestination(env, db, plan, deps.geocode ?? resolveAddress, now);
    if (!destination.ok) {
      conflicts.push({ date: schedule.startDate, reason: destination.reason });
    } else if (crew.ok) {
      const availability = deps.availability ?? availabilityForDate;
      const excludeEventIds = await occurrenceEventIds(db, planId);
      for (const date of window.eligibleDates) {
        const duration = date === schedule.startDate ? schedule.firstDurationMinutes : schedule.durationMinutes;
        const start = zonedTimeToUtc(date, schedule.startTime, planTimeZone);
        if (start.getTime() < now.getTime()) {
          conflicts.push({ date, reason: 'past_cutoff' });
          continue;
        }
        const result = await availability(env, {
          date,
          durationMinutes: duration,
          destination: destination.destination,
          crewSize: schedule.crewSize,
          planningCapacity: planningCapacityForPlan(plan),
          ...(crew.resourceIds.length > 0 ? { requiredResourceIds: crew.resourceIds } : {}),
          ...(plan.branch_id ? { branchId: plan.branch_id as 'branch_pensacola' | 'branch_tampa' } : {}),
          excludeEventIds,
          now,
        });
        if (!result.ok) {
          conflicts.push({ date, reason: result.reason });
          continue;
        }
        const exact = result.availability.slots.find((slot) => slot.start === start.toISOString());
        if (!exact) {
          conflicts.push({
            date,
            reason: availabilityConflictReason(result, start, window.bounds),
          });
          continue;
        }
        prepared.push({ date, start: exact.start, end: exact.end, resourceIds: exact.resourceIds });
      }
    }
  }
  return {
    ok: conflicts.length === 0 && prepared.length === window.eligibleDates.length,
    conflicts,
    dates: prepared,
    deferredDates: window.deferredDates,
    schedule,
  };
}

/**
 * Applies a prepared schedule without destroying confirmed visits first.
 * New commitments are written and verified before the plan row changes; if any
 * external write fails, the previous schedule is reconciled and reported.
 */
export async function applyRecurringScheduleChange(
  env: RecurringEnv,
  db: D1Database,
  actor: AdminActor,
  planId: string,
  proposed: ProposedRecurringSchedule,
  deps: Partial<RecurringDependencies> = {},
): Promise<PreparedRecurringSchedule & { sync?: RecurringSyncResult; rolledBack?: boolean }> {
  const prepared = await prepareRecurringScheduleChange(env, db, actor, planId, proposed, deps);
  if (!prepared.ok || !prepared.schedule) return prepared;
  const planBefore = await loadPlan(db, actor, planId);
  const snapshot = await occurrenceSnapshot(db, planId);
  const nextPriceCents =
    proposed.ongoingPriceCents !== undefined &&
    Number.isFinite(Number(proposed.ongoingPriceCents)) &&
    Number(proposed.ongoingPriceCents) >= 0
      ? Math.round(Number(proposed.ongoingPriceCents))
      : null;
  if (nextPriceCents !== null) {
    await captureRecurringPlanAppointmentSnapshots(db, planId);
    await db
      .prepare('UPDATE recurring_plans SET ongoing_price_cents = ?, updated_at = ? WHERE id = ?')
      .bind(nextPriceCents, new Date().toISOString(), planId)
      .run();
  }
  const sync = await syncRecurringPlan(env, db, actor, planId, {
    schedule: {
      frequency: prepared.schedule.frequency,
      startDate: prepared.schedule.startDate,
      window: prepared.schedule.window,
      startTime: prepared.schedule.startTime,
      durationMinutes: prepared.schedule.baseDurationMinutes,
      firstDurationMinutes: prepared.schedule.baseFirstDurationMinutes,
      crewSize: prepared.schedule.crewSize,
      assignedTeamMemberIds: prepared.schedule.assignedTeamMemberIds,
    },
    cancelSuperseded: true,
    deps,
  });
  if (!sync.ok) {
    const restored = await restoreRecurringSnapshot(env, db, planId, planBefore, snapshot, deps);
    return {
      ...prepared,
      ok: false,
      sync: {
        ...sync,
        errors: [
          ...sync.errors,
          `rollback:${restored.ok ? 'restored' : 'failed'}`,
          ...restored.errors,
        ],
      },
      rolledBack: restored.ok,
    };
  }
  const schedule = prepared.schedule;
  await db.prepare(
    `UPDATE recurring_plans SET frequency = ?, start_date = ?, window = ?, start_time = ?,
       duration_minutes = ?, first_duration_minutes = ?, crew_size = ?, assigned_team_member_ids = ?,
       next_visit_date = ?, ongoing_price_cents = COALESCE(?, ongoing_price_cents),
       sync_status = ?, sync_error = '', updated_at = ? WHERE id = ?`,
  ).bind(
    schedule.frequency,
    schedule.startDate,
    schedule.window,
    schedule.startTime,
    schedule.baseDurationMinutes,
    schedule.baseFirstDurationMinutes,
    schedule.crewSize,
    JSON.stringify(schedule.assignedTeamMemberIds),
    prepared.dates[0]?.date ?? null,
    nextPriceCents,
    sync.status,
    new Date().toISOString(),
    planId,
  ).run();
  return { ...prepared, sync };
}

export async function setRecurringStatus(
  env: RecurringEnv,
  db: D1Database,
  actor: AdminActor,
  planId: string,
  status: 'active' | 'paused' | 'cancelled' | 'completed',
  deps: Partial<RecurringDependencies> = {},
): Promise<RecurringSyncResult> {
  const plan = await loadPlan(db, actor, planId);
  await db
    .prepare('UPDATE recurring_plans SET status = ?, next_visit_date = ?, updated_at = ? WHERE id = ?')
    .bind(status, status === 'active' ? plan.start_date : null, new Date().toISOString(), planId)
    .run();
  if (status === 'active') {
    // Occurrences cancelled by a pause are not owner decisions. Clear those
    // rows so resuming can recreate the remaining horizon. A single occurrence
    // the owner deliberately skipped keeps its cancelled state and is skipped.
    await db
      .prepare(
        "DELETE FROM recurring_occurrences WHERE plan_id = ? AND status = 'cancelled' AND sync_error = 'paused_by_plan'",
      )
      .bind(planId)
      .run();
    return syncRecurringPlan(env, db, actor, planId, { cancelSuperseded: true, deps });
  }
  return syncRecurringPlan(env, db, actor, planId, {
    replaceFuture: true,
    cancelReason: status === 'paused' ? 'paused_by_plan' : 'plan_cancelled',
    deps,
  });
}

async function persistRecurringResources(
  db: D1Database,
  appointmentId: string,
  resourceIds: ReadonlyArray<string>,
): Promise<void> {
  const unique = [...new Set(resourceIds.map((value) => value.trim()).filter(Boolean))];
  await db.prepare('DELETE FROM appointment_resources WHERE appointment_id = ?').bind(appointmentId).run();
  if (unique.length === 0) return;
  const placeholders = unique.map(() => '?').join(',');
  const members = await db
    .prepare(
      `SELECT id, is_solo, is_lead FROM team_members
       WHERE booking_resource_id IN (${placeholders})`,
    )
    .bind(...unique)
    .all<{ id: string; is_solo: number; is_lead: number }>();
  for (const member of members.results ?? []) {
    const role = Number(member.is_solo) === 1 ? 'solo' : Number(member.is_lead) === 1 ? 'lead' : 'cleaner';
    await db
      .prepare(
        'INSERT OR REPLACE INTO appointment_resources (appointment_id, team_member_id, role) VALUES (?, ?, ?)',
      )
      .bind(appointmentId, member.id, role)
      .run();
  }
}

export async function syncRecurringPlan(
  env: RecurringEnv,
  db: D1Database,
  actor: AdminActor,
  planId: string,
  options: {
    replaceFuture?: boolean;
    cancelReason?: string;
    cancelSuperseded?: boolean;
    schedule?: ProposedRecurringSchedule;
    deps?: Partial<RecurringDependencies>;
    now?: Date;
  } = {},
): Promise<RecurringSyncResult> {
  const deps: RecurringDependencies = {
    availability: availabilityForDate,
    findEvent: findCalendarEventByReference,
    getEvent: getCalendarEvent,
    inspectEvent: inspectCalendarEvent,
    createEvent: createCalendarEvent,
    updateEvent: updateCalendarEvent,
    deleteEvent: deleteCalendarEvent,
    geocode: resolveAddress,
    ...options.deps,
  };
  const plan = await loadPlan(db, actor, planId);
  const planTimeZone = timeZoneForPlan(plan);
  const now = options.now ?? new Date();
  await captureRecurringPlanAppointmentSnapshots(db, planId, now);
  const planAddons = await listRecurringPlanAddons(db, planId);
  const result: RecurringSyncResult = {
    ok: false,
    status: 'sync_failed',
    created: 0,
    updated: 0,
    skipped: 0,
    conflicts: [],
    deferred: [],
    errors: [],
  };
  try {
  if (options.replaceFuture) {
    result.errors.push(
      ...(await cancelFutureOccurrences(env, db, planId, deps.deleteEvent, options.cancelReason ?? '')),
    );
  }
  if (plan.status !== 'active') {
    result.ok = result.errors.length === 0;
    result.status =
      plan.status === 'paused'
        ? 'paused'
        : plan.status === 'cancelled'
          ? 'cancelled'
          : plan.status === 'completed'
            ? 'completed'
            : 'sync_failed';
    return result;
  }

  const schedule = effectiveRecurringSchedule(plan, options.schedule);
  const window = recurringOccurrenceWindow(schedule, planTimeZone, now);
  const today = window.today;
  result.deferred = window.deferredDates;
  const crew = await resolvePlanCrewResources(
    db,
    plan,
    schedule.assignedTeamMemberIds,
    schedule.crewSize,
  );
  if (!crew.ok) {
    result.conflicts.push({ date: schedule.startDate, reason: crew.reason });
  }

  const anchorIsPast =
    schedule.startDate < today ||
    zonedTimeToUtc(schedule.startDate, schedule.startTime, planTimeZone).getTime() < now.getTime();
  if (
    anchorIsPast &&
    (await pastStartUnscheduled(db, planId, schedule, planTimeZone, now, today))
  ) {
    result.conflicts.push({ date: schedule.startDate, reason: 'past_start_unscheduled' });
  }

  // A missed anchor date must be reviewed by the owner; never silently move
  // the recurrence sequence to the next available date.
  let eligibleDates = [...window.eligibleDates];
  if (result.conflicts.some((conflict) => conflict.reason === 'past_start_unscheduled')) {
    // A missed anchor suppresses future generation until the owner resolves it.
    // Do not add unrelated property-location errors here: location validation
    // only applies when there are eligible dates to schedule.
    eligibleDates = [];
  }

  let destination: { lat: number; lng: number } | null = null;
  const location = [plan.line1, plan.city, plan.state, plan.postal_code].filter(Boolean).join(', ');
  if (eligibleDates.length > 0 && crew.ok) {
    const resolved = await recurringDestination(env, db, plan, deps.geocode, now);
    if (!resolved.ok) {
      result.errors.push(resolved.reason);
    } else {
      destination = resolved.destination;
    }
  }
  const desiredSet = new Set(window.candidates);
  const ownEventIds = await occurrenceEventIds(db, planId);

  for (const date of eligibleDates) {
    if (!destination) continue;
    const duration = date === schedule.startDate ? schedule.firstDurationMinutes : schedule.durationMinutes;
    const start = zonedTimeToUtc(date, schedule.startTime, planTimeZone);
    const occurrenceReference = reference(planId, date);
    const expectedEnd = new Date(start.getTime() + duration * 60_000).toISOString();
    const existing = await db
      .prepare(
        `SELECT ro.id, ro.status, ro.appointment_id, ro.calendar_event_id,
                a.status AS appointment_status, a.start_at AS appointment_start_at,
                a.end_at AS appointment_end_at, a.duration_minutes AS appointment_duration_minutes,
                a.crew_size AS appointment_crew_size, a.staffing_pending AS appointment_staffing_pending,
                a.recurring_snapshot_json AS appointment_recurring_snapshot_json,
                COALESCE((SELECT GROUP_CONCAT(tm.booking_resource_id, ',')
                          FROM appointment_resources ar
                          JOIN team_members tm ON tm.id = ar.team_member_id
                          WHERE ar.appointment_id = ro.appointment_id), '') AS appointment_resource_keys
         FROM recurring_occurrences ro
         LEFT JOIN appointments a ON a.id = ro.appointment_id
         WHERE ro.plan_id = ? AND ro.occurrence_date = ? LIMIT 1`,
      )
      .bind(planId, date)
      .first<{
        id: string;
        status: string;
        appointment_id: string | null;
        calendar_event_id: string | null;
        appointment_status: string | null;
        appointment_start_at: string | null;
        appointment_end_at: string | null;
        appointment_duration_minutes: number | null;
        appointment_crew_size: number | null;
        appointment_staffing_pending: number | null;
        appointment_recurring_snapshot_json: string | null;
        appointment_resource_keys: string | null;
      }>();
    const existingResources = String(existing?.appointment_resource_keys ?? '')
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean)
      .sort();
    const requiredResources = crew.ok ? [...crew.resourceIds].sort() : [];
    const sameAssignedResources =
      requiredResources.length === 0 ||
      JSON.stringify(existingResources) === JSON.stringify(requiredResources);

    // A cancelled/completed occurrence or appointment is an owner decision,
    // not a missing event. Never resurrect it during a later sync.
    if (
      existing &&
      (['cancelled', 'completed'].includes(existing.status) ||
        (existing.appointment_status !== null &&
          ['cancelled', 'completed'].includes(existing.appointment_status)))
    ) {
      result.skipped += 1;
      continue;
    }

    // Routine synchronization (including the daily worker) must not silently
    // reschedule or overbook an existing confirmed appointment when an add-on
    // or plan pricing/scope edit changes the desired duration, crew or time.
    // Explicit schedule changes through applyRecurringScheduleChange pass a
    // proposed schedule and are validated separately before updating.
    if (
      existing &&
      !options.schedule &&
      existing.appointment_status !== null &&
      ['confirmed', 'in_progress'].includes(existing.appointment_status) &&
      (
        existing.appointment_start_at !== start.toISOString() ||
        existing.appointment_end_at !== expectedEnd ||
        Number(existing.appointment_duration_minutes) !== duration ||
        Number(existing.appointment_crew_size) !== schedule.crewSize ||
        !sameAssignedResources
      )
    ) {
      result.skipped += 1;
      continue;
    }

    // Existing confirmed occurrences that already match the requested plan
    // need no capacity allocation, geocoding or calendar call. This preserves
    // established customer appointments and does not treat routine same-day
    // notice limits as a false failure.
    if (
      existing &&
      existing.status === 'scheduled' &&
      Boolean(existing.calendar_event_id) &&
      existing.appointment_status !== null &&
      ['confirmed', 'in_progress'].includes(existing.appointment_status) &&
      existing.appointment_start_at === start.toISOString() &&
      existing.appointment_end_at === expectedEnd &&
      Number(existing.appointment_duration_minutes) === duration &&
      Number(existing.appointment_crew_size) === schedule.crewSize &&
      Number(existing.appointment_staffing_pending ?? 0) === 0 &&
      sameAssignedResources
    ) {
      result.skipped += 1;
      continue;
    }

    if (!crew.ok) continue;
    if (start.getTime() < now.getTime()) {
      result.conflicts.push({ date, reason: 'past_cutoff' });
      continue;
    }

    const availability = await deps.availability(env, {
      date,
      durationMinutes: duration,
      destination,
      crewSize: schedule.crewSize,
      planningCapacity: planningCapacityForPlan(plan),
      ...(crew.resourceIds.length > 0 ? { requiredResourceIds: crew.resourceIds } : {}),
      ...(plan.branch_id ? { branchId: plan.branch_id as 'branch_pensacola' | 'branch_tampa' } : {}),
      excludeEventIds: ownEventIds,
      now,
    });
    if (!availability.ok) {
      result.conflicts.push({ date, reason: availability.reason });
      continue;
    }
    const exact = availability.availability.slots.find((slot) => slot.start === start.toISOString());
    if (!exact) {
      result.conflicts.push({
        date,
        reason: availabilityConflictReason(availability, start, window.bounds),
      });
      continue;
    }
    const resourceIds = exact.resourceIds;
    const endIso = exact.end;
    const planningPending = exact.planning === true;
    const staffingReason = planningPending
      ? `Reserved on planning capacity; assign ${schedule.crewSize} real cleaner(s) before service.`
      : '';

    let eventId = existing?.calendar_event_id ?? (await deps.findEvent(env, occurrenceReference));
    let createdEvent = false;
    let updatedEvent = false;
    if (eventId) {
      const inspection = await deps
        .inspectEvent(env, eventId)
        .catch((): CalendarEventState => ({ state: 'unavailable' }));
      if (inspection.state === 'auth_failed' || inspection.state === 'unavailable') {
        result.errors.push(`${date}:calendar_unverified`);
        await recordOccurrenceFailure(db, planId, date, `${inspection.state}:calendar_unverified`);
        continue;
      }
      if (inspection.state === 'missing' || inspection.state === 'cancelled') {
        result.conflicts.push({ date, reason: 'calendar_event_missing' });
        await recordOccurrenceFailure(db, planId, date, 'calendar_event_missing');
        continue;
      } else {
        const event = inspection.event;
        const sameTime =
          event.start === start.toISOString() && event.end === endIso;
        const sameResources =
          JSON.stringify([...(event.resourceIds ?? [])].sort()) ===
          JSON.stringify([...resourceIds].sort());
        if (!sameTime || !sameResources) {
          const patched = await deps.updateEvent(env, eventId, {
            start: start.toISOString(),
            end: endIso,
            timeZone: planTimeZone,
            resourceIds,
          });
          if (!patched.ok) {
            result.errors.push(`${date}:calendar_update_failed`);
            await recordOccurrenceFailure(db, planId, date, 'calendar_update_failed');
            continue;
          }
          updatedEvent = true;
        }
      }
    }

    if (!eventId) {
      const created = await deps.createEvent(env, {
        summary: `Sparkling Standard Recurring Cleaning - ${[plan.first_name, plan.last_name].filter(Boolean).join(' ') || planId}`,
        description: [
          `Recurring plan ${planId}. ${schedule.frequency} service. ${schedule.crewSize} cleaner(s).`,
          plan.addon_summary?.trim() ? `Add-ons: ${plan.addon_summary.trim()}` : '',
          plan.scope_notes?.trim() ? `Scope: ${plan.scope_notes.trim()}` : '',
          plan.access_instructions?.trim() ? `Access: ${plan.access_instructions.trim()}` : '',
          plan.required_qualifications?.trim()
            ? `Required qualifications: ${plan.required_qualifications.trim()}`
            : '',
        ]
          .filter(Boolean)
          .join('\n')
          .slice(0, 2000),
        location,
        start: start.toISOString(),
        end: endIso,
        timeZone: planTimeZone,
        reference: occurrenceReference,
        resourceIds,
      });
      if (!created.ok || !created.eventId) {
        result.errors.push(`${date}:calendar_write_failed`);
        await recordOccurrenceFailure(db, planId, date, 'calendar_write_failed');
        continue;
      }
      eventId = created.eventId;
      createdEvent = true;
    }

    const priorAppointment = await db
      .prepare('SELECT id FROM appointments WHERE reference = ? LIMIT 1')
      .bind(occurrenceReference)
      .first<{ id: string }>();
    const appointmentId = existing?.appointment_id ?? priorAppointment?.id ?? `appt_${crypto.randomUUID()}`;
    const appointmentExists = await db
      .prepare('SELECT id FROM appointments WHERE id = ? LIMIT 1')
      .bind(appointmentId)
      .first<{ id: string }>();
    const existingSnapshot = parseRecurringVisitSnapshot(
      existing?.appointment_recurring_snapshot_json ?? null,
    );
    const appointmentScopeNotes = existingSnapshot
      ? appointmentNotes(plan, snapshotAddonSummary(existingSnapshot))
      : appointmentNotes(plan);
    const currentSnapshotJson = serializeRecurringVisitSnapshot(
      buildRecurringVisitSnapshot(plan, planAddons, {
        capturedAt: now.toISOString(),
        totalDurationMinutes: duration,
      }),
    );
    try {
      if (appointmentExists) {
        await db
          .prepare(
            `UPDATE appointments
             SET status = 'confirmed', start_at = ?, end_at = ?, timezone = ?, duration_minutes = ?,
                 crew_size = ?, staffing_pending = ?, staffing_reason = ?, notes = ?,
                 recurring_snapshot_json = CASE
                   WHEN recurring_snapshot_json IS NULL OR recurring_snapshot_json IN ('', '{}')
                   THEN ? ELSE recurring_snapshot_json END,
                 cancelled_at = NULL, updated_at = ?
             WHERE id = ?`,
          )
          .bind(
            start.toISOString(),
            endIso,
            planTimeZone,
            duration,
            schedule.crewSize,
            planningPending ? 1 : 0,
            staffingReason,
            appointmentScopeNotes,
            currentSnapshotJson,
            new Date().toISOString(),
            appointmentId,
          )
          .run();
      } else {
        await db
          .prepare(
            `INSERT INTO appointments
             (id, branch_id, customer_id, property_id, recurring_plan_id, status, start_at, end_at,
              timezone, duration_minutes, crew_size, staffing_pending, staffing_reason,
              source, reference, notes, recurring_snapshot_json)
             VALUES (?, ?, ?, ?, ?, 'confirmed', ?, ?, ?, ?, ?, ?, ?, 'recurring', ?, ?, ?)`,
          )
          .bind(
            appointmentId,
            plan.branch_id,
            plan.customer_id,
            plan.property_id,
            planId,
            start.toISOString(),
            endIso,
            planTimeZone,
            duration,
            schedule.crewSize,
            planningPending ? 1 : 0,
            staffingReason,
            occurrenceReference,
            appointmentNotes(plan),
            currentSnapshotJson,
          )
          .run();
      }
      await persistRecurringResources(db, appointmentId, resourceIds);
      await db
        .prepare(
          `INSERT OR REPLACE INTO recurring_occurrences
           (id, plan_id, occurrence_date, appointment_id, calendar_event_id, status, resource_ids, sync_error)
           VALUES (?, ?, ?, ?, ?, 'scheduled', ?, '')`,
        )
        .bind(occurrenceId(planId, date), planId, date, appointmentId, eventId, JSON.stringify(resourceIds))
        .run();
      const link = await db
        .prepare('SELECT id FROM calendar_links WHERE provider = ? AND provider_event_id = ? LIMIT 1')
        .bind('google', eventId)
        .first<{ id: string }>();
      if (!link) {
        await db
          .prepare(
            `INSERT INTO calendar_links (id, appointment_id, provider, provider_event_id, sync_status, last_synced_at)
             VALUES (?, ?, 'google', ?, 'synced', ?)`,
          )
          .bind(`cal_${crypto.randomUUID()}`, appointmentId, eventId, new Date().toISOString())
          .run();
      }
      if (createdEvent) result.created += 1;
      else if (updatedEvent) result.updated += 1;
      else result.skipped += 1;
    } catch (error) {
      if (createdEvent && eventId) await deps.deleteEvent(env, eventId);
      result.errors.push(`${date}:d1_write_failed:${(error as Error).message}`);
      await recordOccurrenceFailure(db, planId, date, `d1_write_failed:${(error as Error).message}`);
    }
  }

  // Only remove superseded commitments after every desired occurrence has been
  // written successfully. A failure preserves the previous schedule.
  if (options.cancelSuperseded && result.errors.length === 0 && result.conflicts.length === 0) {
    const stale = await db
      .prepare(
        `SELECT id, occurrence_date, calendar_event_id, appointment_id
         FROM recurring_occurrences
         WHERE plan_id = ? AND status = 'scheduled' AND occurrence_date >= ?`,
      )
      .bind(planId, today)
      .all<{
        id: string;
        occurrence_date: string;
        calendar_event_id: string | null;
        appointment_id: string | null;
      }>();
    for (const row of stale.results ?? []) {
      if (desiredSet.has(row.occurrence_date)) continue;
      if (row.calendar_event_id) {
        const deleted = await deps.deleteEvent(env, row.calendar_event_id);
        if (!deleted.ok) {
          result.errors.push(`${row.id}:calendar_cancel_failed`);
          continue;
        }
      }
    await db.prepare("UPDATE recurring_occurrences SET status = 'cancelled' WHERE id = ?").bind(row.id).run();
    if (row.appointment_id) {
        await db
          .prepare(
            "UPDATE appointments SET status = 'cancelled', cancelled_at = ?, updated_at = ? WHERE id = ? AND status IN ('pending','confirmed')",
          )
          .bind(new Date().toISOString(), new Date().toISOString(), row.appointment_id)
          .run();
      }
    }
  }

  const conflictDetail = result.conflicts
    .map((conflict) => `${conflict.date}:${conflict.reason}`)
    .join('; ');
  const syncDetail = [...result.errors, conflictDetail]
    .filter((entry) => entry.length > 0)
    .join('; ')
    .slice(0, 1000);
  const nextVisitDate = await nextScheduledVisitDate(db, planId, today);
  const scheduledCount = await scheduledOccurrenceCount(db, planId, today);
  const finalStatus: RecurringSyncResult['status'] =
    result.errors.length > 0
      ? 'sync_failed'
      : result.conflicts.length > 0
        ? result.created + result.updated > 0
          ? 'partially_scheduled'
          : 'conflict'
        : scheduledCount === 0 && result.deferred.length > 0
          ? 'deferred'
          : 'fully_scheduled';
  await db
    .prepare(
      'UPDATE recurring_plans SET next_visit_date = ?, sync_status = ?, sync_error = ?, updated_at = ? WHERE id = ?',
    )
    .bind(
      nextVisitDate,
      finalStatus,
      syncDetail,
      new Date().toISOString(),
      planId,
    )
    .run();
  await audit(db, {
    actorUserId: actor.id === 'system' ? null : actor.id,
    action: 'recurring.occurrences_synced',
    entityType: 'recurring_plan',
    entityId: planId,
    detail: `created=${result.created} updated=${result.updated} skipped=${result.skipped} conflicts=${result.conflicts.length} deferred=${result.deferred.length} errors=${result.errors.length}`,
  });
  result.ok = result.errors.length === 0 && result.conflicts.length === 0;
  result.status = finalStatus;
  return result;
  } catch (error) {
    const code = error instanceof AdminAuthError ? error.code : '';
    const reason =
      code === 'recurring_property_location_missing'
        ? 'property_location_missing'
        : code === 'recurring_property_coordinates_missing'
          ? 'property_coordinates_invalid'
          : 'sync_failed';
    result.errors.push(reason);
    result.ok = false;
    result.status = 'sync_failed';
    const todayForFailure = todayForTimeZone(planTimeZone, now);
    const failureDetail = [...result.errors, ...result.conflicts.map((conflict) => `${conflict.date}:${conflict.reason}`)]
      .filter(Boolean)
      .join('; ')
      .slice(0, 1000);
    try {
      const nextVisit = await nextScheduledVisitDate(db, planId, todayForFailure);
      await db
        .prepare(
          'UPDATE recurring_plans SET next_visit_date = ?, sync_status = ?, sync_error = ?, updated_at = ? WHERE id = ?',
        )
        .bind(
          nextVisit,
          'sync_failed',
          failureDetail,
          new Date().toISOString(),
          planId,
        )
        .run();
    } catch {
      result.errors.push('plan_failure_persistence_failed');
    }
    return result;
  }
}

async function recordOccurrenceFailure(
  db: D1Database,
  planId: string,
  date: string,
  error: string,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO recurring_occurrences (id, plan_id, occurrence_date, status, sync_error)
       VALUES (?, ?, ?, 'failed', ?)
       ON CONFLICT(plan_id, occurrence_date) DO UPDATE SET status = 'failed', sync_error = excluded.sync_error`,
    )
    .bind(occurrenceId(planId, date), planId, date, error.slice(0, 500))
    .run();
}

interface OccurrenceSnapshotRow {
  id: string;
  occurrence_date: string;
  calendar_event_id: string | null;
  appointment_id: string | null;
  resource_ids: string;
  start_at: string | null;
  end_at: string | null;
  duration_minutes: number | null;
  crew_size: number | null;
}

async function occurrenceSnapshot(
  db: D1Database,
  planId: string,
): Promise<OccurrenceSnapshotRow[]> {
  const today = localToday();
  const rows = await db
    .prepare(
      `SELECT o.id, o.occurrence_date, o.calendar_event_id, o.appointment_id, o.resource_ids,
              a.start_at, a.end_at, a.duration_minutes, a.crew_size
       FROM recurring_occurrences o
       LEFT JOIN appointments a ON a.id = o.appointment_id
       WHERE o.plan_id = ? AND o.status = 'scheduled' AND o.occurrence_date >= ?
       ORDER BY o.occurrence_date`,
    )
    .bind(planId, today)
    .all<OccurrenceSnapshotRow>();
  return rows.results ?? [];
}

async function restoreRecurringSnapshot(
  env: RecurringEnv,
  db: D1Database,
  planId: string,
  planBefore: PlanRow,
  snapshot: OccurrenceSnapshotRow[],
  deps: Partial<RecurringDependencies>,
): Promise<{ ok: boolean; errors: string[] }> {
  const errors: string[] = [];
  const today = localToday();
  const snapshotIds = new Set(snapshot.map((row) => row.id));
  const current = await db
    .prepare(
      `SELECT id, calendar_event_id, appointment_id FROM recurring_occurrences
       WHERE plan_id = ? AND status = 'scheduled' AND occurrence_date >= ?`,
    )
    .bind(planId, today)
    .all<{ id: string; calendar_event_id: string | null; appointment_id: string | null }>();
  for (const row of current.results ?? []) {
    if (snapshotIds.has(row.id)) continue;
    if (row.calendar_event_id) {
      const deleted = await deps.deleteEvent!(env, row.calendar_event_id);
      if (!deleted.ok) errors.push(`${row.id}:rollback_calendar_cancel_failed`);
    }
    await db.prepare("UPDATE recurring_occurrences SET status = 'cancelled' WHERE id = ?").bind(row.id).run();
    if (row.appointment_id) {
      await db
        .prepare(
          "UPDATE appointments SET status = 'cancelled', cancelled_at = ?, updated_at = ? WHERE id = ? AND status IN ('pending','confirmed')",
        )
        .bind(new Date().toISOString(), new Date().toISOString(), row.appointment_id)
        .run();
    }
  }
  for (const row of snapshot) {
    if (!row.start_at || !row.end_at) {
      errors.push(`${row.id}:rollback_appointment_missing`);
      continue;
    }
    const resourceIds = (() => {
      try {
        const parsed = JSON.parse(row.resource_ids || '[]') as unknown;
        return Array.isArray(parsed) ? parsed.map((value) => String(value)).filter(Boolean) : [];
      } catch {
        return [];
      }
    })();
    if (row.calendar_event_id) {
      const patched = await deps.updateEvent!(env, row.calendar_event_id, {
        start: row.start_at,
        end: row.end_at,
        timeZone: timeZoneForPlan(planBefore),
        resourceIds,
      });
      if (!patched.ok) errors.push(`${row.id}:rollback_calendar_failed`);
    }
    if (row.appointment_id) {
      await db
        .prepare(
          `UPDATE appointments SET status = 'confirmed', start_at = ?, end_at = ?, duration_minutes = ?,
             crew_size = ?, cancelled_at = NULL, updated_at = ? WHERE id = ?`,
        )
        .bind(
          row.start_at,
          row.end_at,
          Number(row.duration_minutes) || 120,
          Math.max(1, Number(row.crew_size) || 1),
          new Date().toISOString(),
          row.appointment_id,
        )
        .run();
    }
    await db
      .prepare(
        `UPDATE recurring_occurrences
         SET status = 'scheduled', calendar_event_id = ?, appointment_id = ?, resource_ids = ?, sync_error = ''
         WHERE id = ?`,
      )
      .bind(row.calendar_event_id, row.appointment_id, row.resource_ids, row.id)
      .run();
  }
  await db
    .prepare(
      `UPDATE recurring_plans SET frequency = ?, start_date = ?, window = ?, start_time = ?,
         duration_minutes = ?, first_duration_minutes = ?, crew_size = ?, assigned_team_member_ids = ?,
         next_visit_date = ?, ongoing_price_cents = ?, sync_status = ?, sync_error = ?, updated_at = ? WHERE id = ?`,
    )
    .bind(
      planBefore.frequency,
      planBefore.start_date,
      planBefore.window,
      planBefore.start_time,
      planBefore.duration_minutes,
      planBefore.first_duration_minutes,
      planBefore.crew_size,
      planBefore.assigned_team_member_ids ?? '',
      planBefore.next_visit_date ?? null,
      Number(planBefore.ongoing_price_cents) || 0,
      planBefore.sync_status ?? 'pending',
      planBefore.sync_error ?? '',
      new Date().toISOString(),
      planId,
    )
    .run();
  return { ok: errors.length === 0, errors };
}
export interface RecurringOccurrenceRow extends Record<string, unknown> {
  id: string;
  plan_id: string;
  occurrence_date: string;
  appointment_id: string | null;
  calendar_event_id: string | null;
  status: string;
  sync_error: string;
}

export async function listRecurringOccurrences(
  db: D1Database,
  actor: AdminActor,
  planId: string,
  input: { from?: string; limit?: number } = {},
): Promise<Array<Record<string, unknown>>> {
  const branch = actor.role === 'owner'
    ? { sql: '', bind: [] as unknown[] }
    : actor.branchId
      ? { sql: ' AND r.branch_id = ?', bind: [actor.branchId] }
      : { sql: ' AND 1 = 0', bind: [] as unknown[] };
  const from = /^\d{4}-\d{2}-\d{2}$/.test(input.from ?? '') ? input.from! : addDays(localToday(), -30);
  const limit = Math.min(200, Math.max(1, Math.round(input.limit ?? 60)));
  const rows = await db
    .prepare(
      `SELECT o.*, a.start_at, a.end_at, a.status AS appointment_status, a.reference AS appointment_reference
       FROM recurring_occurrences o
       JOIN recurring_plans r ON r.id = o.plan_id
       LEFT JOIN appointments a ON a.id = o.appointment_id
       WHERE o.plan_id = ? AND o.occurrence_date >= ? ${branch.sql}
       ORDER BY o.occurrence_date ASC LIMIT ?`,
    )
    .bind(planId, from, ...branch.bind, limit)
    .all();
  return rows.results ?? [];
}

async function refreshPlanNextVisit(db: D1Database, planId: string): Promise<void> {
  const next = await db
    .prepare(
      `SELECT occurrence_date FROM recurring_occurrences
       WHERE plan_id = ? AND status = 'scheduled' AND occurrence_date >= ?
       ORDER BY occurrence_date ASC LIMIT 1`,
    )
    .bind(planId, localToday())
    .first<{ occurrence_date: string }>();
  await db
    .prepare('UPDATE recurring_plans SET next_visit_date = ?, updated_at = ? WHERE id = ?')
    .bind(next?.occurrence_date ?? null, new Date().toISOString(), planId)
    .run();
}

export interface RecurringOccurrenceUpdate {
  action: 'skip' | 'reschedule';
  date?: string;
  startTime?: string;
}

export async function updateRecurringOccurrence(
  env: RecurringEnv,
  db: D1Database,
  actor: AdminActor,
  planId: string,
  occurrenceId: string,
  input: RecurringOccurrenceUpdate,
  depsOverride: Partial<RecurringDependencies> = {},
): Promise<{ ok: boolean; action: string; occurrenceDate?: string; error?: string }> {
  const deps: RecurringDependencies = {
    availability: availabilityForDate,
    findEvent: findCalendarEventByReference,
    getEvent: getCalendarEvent,
    inspectEvent: inspectCalendarEvent,
    createEvent: createCalendarEvent,
    updateEvent: updateCalendarEvent,
    deleteEvent: deleteCalendarEvent,
    geocode: resolveAddress,
    ...depsOverride,
  };
  const plan = await loadPlan(db, actor, planId);
  const occurrence = await db
    .prepare(
      `SELECT o.*, a.start_at, a.end_at, a.status AS appointment_status
       FROM recurring_occurrences o
       LEFT JOIN appointments a ON a.id = o.appointment_id
       WHERE o.id = ? AND o.plan_id = ? LIMIT 1`,
    )
    .bind(occurrenceId, planId)
    .first<RecurringOccurrenceRow & { start_at: string | null; end_at: string | null; appointment_status: string | null }>();
  if (!occurrence) throw new AdminAuthError(404, 'recurring_occurrence_not_found');
  if (occurrence.status !== 'scheduled') throw new AdminAuthError(409, 'recurring_occurrence_not_scheduled');

  if (input.action === 'skip') {
    if (occurrence.calendar_event_id) {
      const deleted = await deps.deleteEvent(env, occurrence.calendar_event_id);
      if (!deleted.ok) throw new AdminAuthError(502, deleted.reason ?? 'calendar_delete_failed');
    }
    const statements = [
      db.prepare("UPDATE recurring_occurrences SET status = 'cancelled', sync_error = 'skipped_by_owner' WHERE id = ?").bind(occurrenceId),
      ...(occurrence.appointment_id
        ? [
            db
              .prepare("UPDATE appointments SET status = 'cancelled', cancelled_at = ?, updated_at = ? WHERE id = ? AND status IN ('pending','confirmed')")
              .bind(new Date().toISOString(), new Date().toISOString(), occurrence.appointment_id),
          ]
        : []),
    ];
    if (db.batch) await db.batch(statements);
    else for (const statement of statements) await statement.run();
    await refreshPlanNextVisit(db, planId);
    await audit(db, {
      actorUserId: actor.id,
      action: 'recurring.occurrence_skipped',
      entityType: 'recurring_occurrence',
      entityId: occurrenceId,
      detail: occurrence.occurrence_date,
    });
    return { ok: true, action: 'skip', occurrenceDate: occurrence.occurrence_date };
  }

  const date = (input.date ?? '').trim();
  const startTime = (input.startTime ?? plan.start_time ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(startTime)) {
    throw new AdminAuthError(400, 'recurring_occurrence_time_required');
  }
  const planTimeZone = timeZoneForPlan(plan);
  if (date < todayForTimeZone(planTimeZone)) throw new AdminAuthError(400, 'recurring_occurrence_in_past');
  const existing = await db
    .prepare('SELECT id FROM recurring_occurrences WHERE plan_id = ? AND occurrence_date = ? LIMIT 1')
    .bind(planId, date)
    .first<{ id: string }>();
  if (existing) throw new AdminAuthError(409, 'recurring_occurrence_date_conflict');
  const destinationResult = await recurringDestination(env, db, plan, deps.geocode);
  if (!destinationResult.ok) {
    const code =
      destinationResult.reason === 'property_coordinates_invalid'
        ? 'recurring_property_coordinates_missing'
        : destinationResult.reason === 'geocoder_unavailable'
          ? 'recurring_geocoder_unavailable'
          : 'recurring_property_location_missing';
    throw new AdminAuthError(400, code);
  }
  const destination = destinationResult.destination;
  const addonDurationMinutes = Math.max(0, Math.round(Number(plan.addon_duration_minutes) || 0));
  const duration =
    (occurrence.occurrence_date === plan.start_date
      ? Number(plan.first_duration_minutes) || Number(plan.duration_minutes) || 120
      : Number(plan.duration_minutes) || 120) + addonDurationMinutes;
  const start = zonedTimeToUtc(date, startTime, planTimeZone);
  const now = new Date();
  const bounds = schedulingWindowBounds(
    now,
    bookingConfig.maxAdvanceDays,
    bookingConfig.minimumNoticeHours,
  );
  const assignedResources = occurrence.appointment_id
    ? (
        await db
          .prepare(
            `SELECT tm.booking_resource_id FROM appointment_resources ar
             JOIN team_members tm ON tm.id = ar.team_member_id
             WHERE ar.appointment_id = ? AND tm.booking_resource_id <> ''`,
          )
          .bind(occurrence.appointment_id)
          .all<{ booking_resource_id: string }>()
      ).results?.map((row) => row.booking_resource_id).filter(Boolean) ?? []
    : [];
  const availability = await deps.availability(env, {
    date,
    durationMinutes: duration,
    destination,
    crewSize: Number(plan.crew_size) || 1,
    planningCapacity: planningCapacityForPlan(plan),
    ...(plan.branch_id ? { branchId: plan.branch_id as 'branch_pensacola' | 'branch_tampa' } : {}),
    ...(assignedResources.length > 0 ? { requiredResourceIds: assignedResources } : {}),
    ...(occurrence.calendar_event_id ? { excludeEventIds: [occurrence.calendar_event_id] } : {}),
    now,
  });
  if (!availability.ok) throw new AdminAuthError(409, availability.reason);
  const exact = availability.availability.slots.find((slot) => slot.start === start.toISOString());
  if (!exact) {
    throw new AdminAuthError(409, availabilityConflictReason(availability, start, bounds));
  }
  if (occurrence.calendar_event_id) {
    const updated = await deps.updateEvent(env, occurrence.calendar_event_id, {
      start: exact.start,
      end: exact.end,
      timeZone: planTimeZone,
      resourceIds: exact.resourceIds,
    });
    if (!updated.ok) throw new AdminAuthError(502, updated.reason ?? 'calendar_write_failed');
  }
  const newOccurrenceId = occurrenceIdFor(planId, date);
  const statements = [
    db.prepare("UPDATE recurring_occurrences SET status = 'cancelled', sync_error = 'rescheduled_by_owner' WHERE id = ?").bind(occurrenceId),
    db
      .prepare(
        `INSERT INTO recurring_occurrences
         (id, plan_id, occurrence_date, appointment_id, calendar_event_id, status, resource_ids, sync_error)
         VALUES (?, ?, ?, ?, ?, 'scheduled', ?, '')`,
      )
      .bind(
        newOccurrenceId,
        planId,
        date,
        occurrence.appointment_id,
        occurrence.calendar_event_id,
        JSON.stringify(exact.resourceIds),
      ),
    ...(occurrence.appointment_id
      ? [
          db
            .prepare(
              `UPDATE appointments
               SET start_at = ?, end_at = ?, duration_minutes = ?, staffing_pending = ?,
                   staffing_reason = ?, updated_at = ?
               WHERE id = ?`,
            )
            .bind(
              exact.start,
              exact.end,
              duration,
              exact.planning === true ? 1 : 0,
              exact.planning === true
                ? `Reserved on planning capacity; assign ${Number(plan.crew_size) || 1} real cleaner(s) before service.`
                : '',
              new Date().toISOString(),
              occurrence.appointment_id,
            ),
        ]
      : []),
  ];
  try {
    if (db.batch) await db.batch(statements);
    else for (const statement of statements) await statement.run();
  } catch {
    if (occurrence.calendar_event_id && occurrence.start_at && occurrence.end_at) {
      await deps.updateEvent(env, occurrence.calendar_event_id, {
        start: occurrence.start_at,
        end: occurrence.end_at,
        timeZone: planTimeZone,
      }).catch(() => undefined);
    }
    throw new AdminAuthError(502, 'recurring_occurrence_recovery_required');
  }
  await refreshPlanNextVisit(db, planId);
  await audit(db, {
    actorUserId: actor.id,
    action: 'recurring.occurrence_rescheduled',
    entityType: 'recurring_occurrence',
    entityId: newOccurrenceId,
    detail: `${occurrence.occurrence_date} -> ${date} ${startTime}`,
  });
  return { ok: true, action: 'reschedule', occurrenceDate: date };
}

function occurrenceIdFor(planId: string, date: string): string {
  return `occ_${planId}_${date}`;
}
