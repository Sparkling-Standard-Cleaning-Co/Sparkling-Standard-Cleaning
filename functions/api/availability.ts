// GET /api/availability — genuine owner-calendar availability for one date.
//
// Never invents slots. Returns enabled:false until the dedicated Google
// Calendar is connected and booking is enabled. Calendar, geocode and route
// failures withhold slots rather than guessing.

import { bookingConfig, isPublicBookingStartMinutes } from '../../src/config/booking.ts';
import { availabilityForDate, type BookingEnv } from '../../src/lib/booking/service.ts';
import {
  availabilityFailureCategory,
  recordAvailabilityFailure,
  recordAvailabilitySuccess,
} from '../../src/lib/booking/availability-monitor.ts';
import type { CommunicationEnv } from '../../src/lib/admin/communications.ts';
import { localMinutesOfDay } from '../../src/lib/booking/time.ts';
import { resolveServiceBranchForPoint, resolveServiceBranchStrict } from '../../src/lib/branches/registry.ts';
import { reverseGeocode } from '../../src/lib/location/server-geocode.ts';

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
  return entry.count > 30;
}

function validDate(value: string | null): string | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const parsed = Date.parse(`${value}T12:00:00Z`);
  return Number.isFinite(parsed) ? value : null;
}

export async function onRequestGet(context: {
  request: Request;
  env: BookingEnv & CommunicationEnv;
}): Promise<Response> {
  const { request, env } = context;
  if (throttled(request)) return json({ ok: false, error: 'rate_limited' }, 429);
  const url = new URL(request.url);
  const date = validDate(url.searchParams.get('date'));
  if (!date) return json({ ok: false, error: 'invalid_date' }, 400);
  if (!bookingConfig.enabled) {
    return json({ ok: true, enabled: false, reason: 'booking_not_enabled', slots: [] });
  }
  const durationRaw = Number(url.searchParams.get('durationMinutes'));
  if (!Number.isFinite(durationRaw)) return json({ ok: false, error: 'invalid_duration' }, 400);
  const laborRaw = Number(url.searchParams.get('laborHours'));
  const laborHours = Number.isFinite(laborRaw) && laborRaw > 0 ? Math.min(laborRaw, 24) : undefined;
  const lat = Number(url.searchParams.get('lat'));
  const lng = Number(url.searchParams.get('lng'));
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    return json({ ok: false, error: 'destination_required' }, 400);
  }
  let zip = (url.searchParams.get('zip') ?? '').trim();
  if (!/^\d{5}$/.test(zip)) {
    const reverse = await reverseGeocode(env, lat, lng).catch(() => null);
    zip = reverse?.zip?.trim() ?? '';
  }
  let resolved = await resolveServiceBranchStrict(env.DB ?? null, { zip, state: null });
  if (!resolved.branch && !zip) {
    resolved = await resolveServiceBranchForPoint(env.DB ?? null, { lat, lng });
  }
  if (!resolved.branch) {
    return json({
      ok: true,
      enabled: false,
      reason: 'service_area_inquiry_required',
      branchReason: resolved.reason,
      slots: [],
    });
  }
  if (!resolved.branch.bookable) {
    return json({
      ok: true,
      enabled: false,
      reason: 'branch_not_bookable',
      branch: resolved.branch.id,
      slots: [],
    });
  }

  let result: Awaited<ReturnType<typeof availabilityForDate>>;
  try {
    result = await availabilityForDate(env, {
      date,
      durationMinutes: durationRaw,
      ...(laborHours ? { laborHours } : {}),
      destination: { lat, lng },
      branchId: resolved.branch.id,
      planningCapacity: true,
    });
  } catch (error) {
    console.error('[availability] internal_error', {
      name: error instanceof Error ? error.name : 'unknown',
    });
    await recordAvailabilityFailure(env.DB ?? null, env, {
      branchId: resolved.branch.id,
      category: 'internal_error',
    }).catch(() => undefined);
    return json(
      { ok: true, enabled: false, reason: 'availability_unavailable', slots: [] },
      503,
    );
  }
  if (!result.ok) {
    const category = availabilityFailureCategory(result.reason);
    if (category) {
      await recordAvailabilityFailure(env.DB ?? null, env, {
        branchId: resolved.branch.id,
        category,
      }).catch(() => undefined);
    }
    return json({ ok: true, enabled: false, reason: result.reason, slots: [] });
  }
  await recordAvailabilitySuccess(env.DB ?? null, env, {
    branchId: resolved.branch.id,
  }).catch(() => undefined);
  // The public estimator offers morning and afternoon start windows only.
  // Times outside those windows remain valid for owner/admin scheduling but
  // are not customer-selectable here.
  const publicSlots = result.availability.slots.filter((slot) =>
    isPublicBookingStartMinutes(localMinutesOfDay(new Date(slot.start), result.timeZone)),
  );
  return json({
    ok: true,
    timeZone: result.timeZone,
    timeZoneLabel: result.timeZone === 'America/New_York' ? 'Eastern Time' : 'Central Time',
    branch: result.branchId,
    date,
    durationMinutes: result.durationMinutes,
    confirmationMode: bookingConfig.confirmationMode,
    available: result.availability.available && publicSlots.length > 0,
    enabled: result.availability.enabled,
    ...(result.availability.reason ? { reason: result.availability.reason } : {}),
    ...(result.availability.available && publicSlots.length === 0
      ? { reason: 'no_public_start_window' }
      : {}),
    // Staffing assignments are server-owned; the public picker receives only
    // the times a customer may choose.
    slots: publicSlots.map(({ start, end, startLabel, endLabel }) => ({
      start,
      end,
      startLabel,
      endLabel,
    })),
  });
}
