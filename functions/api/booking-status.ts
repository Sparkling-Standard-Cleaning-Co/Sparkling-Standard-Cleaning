// GET /api/booking-status — non-secret operational probe for the owner and
// deployment verification. It reports only presence/connection booleans, the
// calendar display name/timezone and event counts. It never returns credentials,
// calendar IDs, customer names, addresses or event details.
import { bookingConfig } from '../../src/config/booking.ts';
import { BRANCH_PENSACOLA } from '../../src/config/branches.ts';
import {
  availabilityForDate,
  type BookingEnv,
} from '../../src/lib/booking/service.ts';
import {
  calendarJobsForDate,
  calendarStatus,
  googleConfigured,
  type GoogleCalendarEnv,
} from '../../src/lib/booking/google-calendar.ts';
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

function localDate(offsetDays: number): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: bookingConfig.timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(Date.now() + offsetDays * 86_400_000));
}

export async function onRequestGet(context: { request: Request; env: Env }): Promise<Response> {
  const { request, env } = context;
  if (throttled(request)) return json({ ok: false, error: 'rate_limited' }, 429);

  const configured = {
    GOOGLE_CALENDAR_ID: Boolean(env.GOOGLE_CALENDAR_ID?.trim()),
    GOOGLE_CLIENT_ID: Boolean(env.GOOGLE_CLIENT_ID?.trim()),
    GOOGLE_CLIENT_SECRET: Boolean(env.GOOGLE_CLIENT_SECRET?.trim()),
    GOOGLE_REFRESH_TOKEN: Boolean(env.GOOGLE_REFRESH_TOKEN?.trim()),
    BOOKING_OWNER_TOKEN: Boolean(env.BOOKING_OWNER_TOKEN?.trim()),
    booking_store: Boolean(bookingStore(env)),
    travel_origin: Boolean(env.TRAVEL_ORIGIN?.trim()),
  };
  const roster = env.DB
    ? await env.DB
        .prepare(
          `SELECT COUNT(*) AS total,
                  SUM(CASE WHEN status = 'active' AND is_bookable = 1 AND booking_resource_id <> '' THEN 1 ELSE 0 END) AS bookable,
                  SUM(CASE WHEN status = 'active' AND is_bookable = 1 AND booking_resource_id <> ''
                            AND (is_solo = 1 OR is_lead = 1) THEN 1 ELSE 0 END) AS anchors
           FROM team_members`,
        )
        .first<{ total: number; bookable: number; anchors: number }>()
        .catch(() => null)
    : null;
  const realAnchors = Math.max(0, Number(roster?.anchors ?? 0));
  const scheduling = {
    realBookableResources: Math.max(0, Number(roster?.bookable ?? 0)),
    realAnchorCrews: realAnchors,
    minimumPlanningCrews: bookingConfig.minimumPlanningCrews,
    planningCrews: Math.max(bookingConfig.minimumPlanningCrews, realAnchors),
    rosterReadable: Boolean(roster),
  };
  if (!googleConfigured(env)) {
    return json({
      ok: true,
      enabled: bookingConfig.enabled,
      configured,
      scheduling,
      calendar: { connected: false, reason: 'not_configured' },
    });
  }
  const status = await calendarStatus(env);
  if (!status.connected) {
    return json({
      ok: true,
      enabled: bookingConfig.enabled,
      configured,
      scheduling,
      calendar: { connected: false, reason: status.reason ?? 'calendar_unavailable' },
    });
  }
  const today = localDate(0);
  const tomorrow = localDate(1);
  const [todayEvents, tomorrowEvents] = await Promise.all([
    calendarJobsForDate(env, today, bookingConfig.timeZone),
    calendarJobsForDate(env, tomorrow, bookingConfig.timeZone),
  ]);
  const probeRequested = new URL(request.url).searchParams.get('probe') === '1';
  let probe: Record<string, unknown> | null = null;
  if (probeRequested) {
    const probeDate = localDate(2);
    try {
      const result = await availabilityForDate(env as BookingEnv, {
        date: probeDate,
        durationMinutes: 120,
        laborHours: 8,
        destination: { lat: 30.4213, lng: -87.2169 },
        branchId: BRANCH_PENSACOLA,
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
    configured,
    scheduling,
    calendar: {
      connected: true,
      name: status.calendarName ?? bookingConfig.calendarName,
      timeZone: status.timeZone ?? null,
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
