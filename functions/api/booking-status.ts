// GET /api/booking-status — non-secret operational probe for the owner and
// deployment verification. It reports only presence/connection booleans, the
// calendar display name/timezone and event counts. It never returns credentials,
// calendar IDs, customer names, addresses or event details.
import { bookingConfig } from '../../src/config/booking.ts';
import { BRANCH_PENSACOLA, BRANCH_TAMPA, branchByPublicSlug, branchConfig, type BranchId } from '../../src/config/branches.ts';
import {
  availabilityForDate,
  type BookingEnv,
} from '../../src/lib/booking/service.ts';
import {
  calendarEnvForBranchWithDb,
  calendarJobsForDate,
  calendarStatus,
  calendarTimeZoneForBranch,
  googleConfigured,
  type GoogleCalendarEnv,
} from '../../src/lib/booking/google-calendar.ts';
import { branchPlanningCrews, branchTravelOrigin } from '../../src/lib/branches/operations.ts';
import { bookingStore, type BookingStorageEnv } from '../../src/lib/booking/holds.ts';
import type { RoutingEnv } from '../../src/lib/travel/server-routing.ts';
import type { D1Database } from '../../src/lib/admin/d1.ts';

interface Env extends GoogleCalendarEnv, BookingStorageEnv, RoutingEnv {
  DB?: D1Database;
  BOOKING_OWNER_TOKEN?: string;
}

const hits = new Map<string, { count: number; reset: number }>();

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function throttled(request: Request): boolean {
  const now = Date.now();
  const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
  const entry = hits.get(ip);
  if (!entry || entry.reset < now) {
    hits.set(ip, { count: 1, reset: now + 60_000 });
    return false;
  }
  entry.count += 1;
  return entry.count > 20;
}

function localDate(offsetDays: number, timeZone: string = bookingConfig.timeZone): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(Date.now() + offsetDays * 86_400_000));
}

export async function onRequestGet(context: { request: Request; env: Env }): Promise<Response> {
  const { request, env } = context;
  if (throttled(request)) return json({ ok: false, error: 'rate_limited' }, 429);

  const requestedBranch = new URL(request.url).searchParams.get('branch')?.trim() ?? '';
  const branch: BranchId = requestedBranch === BRANCH_TAMPA || branchByPublicSlug(requestedBranch)?.id === BRANCH_TAMPA
    ? BRANCH_TAMPA
    : BRANCH_PENSACOLA;
  const branchMeta = branchConfig(branch);
  const timeZone = branchMeta?.timezone ?? calendarTimeZoneForBranch(branch);
  const boundCalendarEnv = await calendarEnvForBranchWithDb(env, env.DB, branch);
  const effectiveCalendarEnv = boundCalendarEnv ?? env;
  const origin = (await branchTravelOrigin(env.DB ?? null, branch, env)).origin;

  const configured = {
    GOOGLE_CALENDAR_ID: Boolean(
      branch === BRANCH_TAMPA
        ? env.GOOGLE_CALENDAR_ID_TAMPA?.trim()
        : env.GOOGLE_CALENDAR_ID_PENSACOLA?.trim() || env.GOOGLE_CALENDAR_ID?.trim(),
    ),
    branch_calendar_bound: Boolean(boundCalendarEnv),
    GOOGLE_CLIENT_ID: Boolean(env.GOOGLE_CLIENT_ID?.trim()),
    GOOGLE_CLIENT_SECRET: Boolean(env.GOOGLE_CLIENT_SECRET?.trim()),
    GOOGLE_REFRESH_TOKEN: Boolean(env.GOOGLE_REFRESH_TOKEN?.trim()),
    BOOKING_OWNER_TOKEN: Boolean(env.BOOKING_OWNER_TOKEN?.trim()),
    booking_store: Boolean(bookingStore(env)),
    travel_origin: Boolean(origin),
  };
  const roster = env.DB
    ? await env.DB
        .prepare(
          `SELECT COUNT(*) AS total,
                  SUM(CASE WHEN tm.status = 'active' AND tm.is_bookable = 1 AND tm.booking_resource_id <> '' THEN 1 ELSE 0 END) AS bookable,
                  SUM(CASE WHEN tm.status = 'active' AND tm.is_bookable = 1 AND tm.booking_resource_id <> ''
                            AND (tm.is_solo = 1 OR tm.is_lead = 1) THEN 1 ELSE 0 END) AS anchors
           FROM team_members tm
           WHERE tm.branch_id = ? OR EXISTS (
             SELECT 1 FROM team_member_branches mb
             WHERE mb.team_member_id = tm.id AND mb.branch_id = ?
           )`,
        )
        .bind(branch, branch)
        .first<{ total: number; bookable: number; anchors: number }>()
        .catch(() => null)
    : null;
  const realAnchors = Math.max(0, Number(roster?.anchors ?? 0));
  const plannedCrews = await branchPlanningCrews(env.DB ?? null, branch);
  const scheduling = {
    branch,
    timezone: timeZone,
    realBookableResources: Math.max(0, Number(roster?.bookable ?? 0)),
    realAnchorCrews: realAnchors,
    minimumPlanningCrews: plannedCrews,
    planningCrews: Math.max(plannedCrews, realAnchors),
    rosterReadable: Boolean(roster),
  };
  if (!googleConfigured(effectiveCalendarEnv)) {
    return json({
      ok: true,
      enabled: bookingConfig.enabled,
      branch,
      configured,
      scheduling,
      calendar: { connected: false, configured: false, reason: 'not_configured' },
    });
  }
  const status = await calendarStatus(effectiveCalendarEnv);
  if (!status.connected) {
    return json({
      ok: true,
      enabled: bookingConfig.enabled,
      branch,
      configured,
      scheduling,
      calendar: { connected: false, configured: true, reason: status.reason ?? 'calendar_unavailable' },
    });
  }
  const today = localDate(0, timeZone);
  const tomorrow = localDate(1, timeZone);
  const [todayEvents, tomorrowEvents] = await Promise.all([
    calendarJobsForDate(effectiveCalendarEnv, today, timeZone),
    calendarJobsForDate(effectiveCalendarEnv, tomorrow, timeZone),
  ]);
  const probeRequested = new URL(request.url).searchParams.get('probe') === '1';
  let probe: Record<string, unknown> | null = null;
  if (probeRequested) {
    const probeDate = localDate(2, timeZone);
    try {
      const result = await availabilityForDate(env as BookingEnv, {
        date: probeDate,
        durationMinutes: 120,
        laborHours: 8,
        destination: branch === BRANCH_TAMPA ? { lat: 28.28, lng: -82.72 } : { lat: 30.4213, lng: -87.2169 },
        branchId: branch,
        planningCapacity: true,
      });
      probe = {
        date: probeDate,
        ok: result.ok,
        reason: result.ok ? null : result.reason,
        slotCount: result.ok ? result.availability.slots.length : 0,
        available: result.ok ? result.availability.available : false,
        planningCapacityUsed: result.ok
          ? result.availability.slots.some((slot) => slot.planning === true)
          : false,
      };
    } catch (error) {
      probe = {
        date: probeDate,
        ok: false,
        reason: 'internal_error',
        slotCount: 0,
        available: false,
        errorName: error instanceof Error ? error.name : 'unknown',
      };
    }
  }
  return json({
    ok: true,
    enabled: bookingConfig.enabled,
    branch,
    configured,
    scheduling,
    calendar: {
      connected: true,
      configured: true,
      name: status.calendarName ?? branchMeta?.publicName ?? bookingConfig.calendarName,
      timeZone: status.timeZone ?? null,
      expectedTimeZone: timeZone,
      today,
      tomorrow,
      todayEventCount: todayEvents.ok ? todayEvents.jobs.length : null,
      tomorrowEventCount: tomorrowEvents.ok ? tomorrowEvents.jobs.length : null,
      eventReadOk: todayEvents.ok && tomorrowEvents.ok,
    },
    ...(probe ? { probe } : {}),
    confirmationMode: bookingConfig.confirmationMode,
    autoConfirmAllowed: bookingConfig.autoConfirmAllowed,
    holdsMinutes: bookingConfig.holdMinutes,
  });
}
