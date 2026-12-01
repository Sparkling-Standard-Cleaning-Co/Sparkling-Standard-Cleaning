// POST /api/booking-hold — create an atomic, expiring hold for one available
// slot. A hold is never a confirmed booking.
import { bookingConfig, isPublicBookingStartMinutes } from '../../src/config/booking.ts';
import { availabilityForDate, type BookingEnv } from '../../src/lib/booking/service.ts';
import {
  availabilityFailureCategory,
  recordAvailabilityFailure,
  recordAvailabilitySuccess,
} from '../../src/lib/booking/availability-monitor.ts';
import type { CommunicationEnv } from '../../src/lib/admin/communications.ts';
import { localMinutesOfDay } from '../../src/lib/booking/time.ts';
import { bookingStore, createBookingHold, type BookingStorageEnv } from '../../src/lib/booking/holds.ts';
import { resolveServiceBranchStrict } from '../../src/lib/branches/registry.ts';
import { reverseGeocode } from '../../src/lib/location/server-geocode.ts';
import { findBlockingRestriction, recordRestrictionAttempt } from '../../src/lib/restrictions/service.ts';
import { hasDemoCookie, readDemoSession } from '../../src/lib/demo/session.ts';
import {
  PUBLIC_RATE_LIMITS,
  checkPublicRateLimit,
  clientIp,
  consumePublicRateLimit,
} from '../../src/lib/public-rate-limit.ts';

interface Env extends BookingEnv, BookingStorageEnv, CommunicationEnv {}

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
  return entry.count > 12;
}

export async function onRequestPost(context: { request: Request; env: Env }): Promise<Response> {
  const { request, env } = context;
  if (throttled(request)) return json({ ok: false, error: 'rate_limited' }, 429);
  const ip = clientIp(request);
  const ipStatus = await checkPublicRateLimit(env.DB, 'booking-hold', ip, PUBLIC_RATE_LIMITS.holdIp);
  if (ipStatus.limited) {
    return json({ ok: false, error: 'rate_limited', retryAfterSeconds: ipStatus.retryAfterSeconds }, 429);
  }
  await consumePublicRateLimit(env.DB, 'booking-hold', ip, PUBLIC_RATE_LIMITS.holdIp);
  if (!bookingConfig.enabled) return json({ ok: false, error: 'booking_not_enabled' }, 403);
  let payload: Record<string, unknown>;
  try {
    payload = (await request.json()) as Record<string, unknown>;
  } catch {
    return json({ ok: false, error: 'invalid_request' }, 400);
  }
  const date = typeof payload.date === 'string' ? payload.date : '';
  const start = typeof payload.start === 'string' ? payload.start : '';
  const end = typeof payload.end === 'string' ? payload.end : '';
  const reference = typeof payload.reference === 'string' ? payload.reference : '';
  const locationText = typeof payload.location === 'string' ? payload.location : '';
  const durationMinutes = Number(payload.durationMinutes);
  const laborHoursRaw = Number(payload.laborHours);
  const laborHours =
    Number.isFinite(laborHoursRaw) && laborHoursRaw > 0
      ? Math.min(laborHoursRaw, 24)
      : undefined;
  const destination = payload.destination as { lat?: unknown; lng?: unknown } | undefined;
  const lat = Number(destination?.lat);
  const lng = Number(destination?.lng);
  let zip = typeof payload.zip === 'string' ? payload.zip.trim() : '';
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    !Number.isFinite(Date.parse(start)) ||
    !Number.isFinite(Date.parse(end)) ||
    !Number.isFinite(durationMinutes) ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lng) ||
    !reference.trim() ||
    locationText.trim().length < 5
  ) {
    return json({ ok: false, error: 'invalid_request' }, 400);
  }

  const demoAttempted = hasDemoCookie(request);
  const demo = await readDemoSession(env.DB ?? null, request).catch(() => null);
  if (demoAttempted && !demo) {
    return json({ ok: false, error: 'demo_session_expired' }, 409);
  }
  if (demo) {
    return json({
      ok: true,
      demo: true,
      holdId: `demo_hold_${crypto.randomUUID()}`,
      expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
      start,
      end,
      status: 'held',
      staffingPending: false,
      requiredCrewSize: 1,
      notice: 'Demonstration hold only. No capacity was reserved.',
    });
  }
  const bucket = bookingStore(env);
  if (!bucket) return json({ ok: false, error: 'booking_store_not_configured' }, 503);

  const requestedStart = new Date(start).toISOString();
  const requestedEnd = new Date(end).toISOString();
  if (!/^\d{5}$/.test(zip)) {
    const reverse = await reverseGeocode(env, lat, lng).catch(() => null);
    zip = reverse?.zip?.trim() ?? '';
  }
  const resolved = await resolveServiceBranchStrict(env.DB ?? null, { zip, state: null });
  if (!resolved.branch) {
    return json({ ok: false, error: 'service_area_inquiry_required' }, 409);
  }
  if (!resolved.branch.bookable) {
    return json({ ok: false, error: 'branch_not_bookable' }, 409);
  }

  const restriction = await findBlockingRestriction(env.DB ?? null, {
    address: { line1: locationText, postalCode: zip },
    branchId: resolved.branch.id,
  }).catch(() => 'unavailable' as const);
  if (restriction === 'unavailable') {
    return json({ ok: false, error: 'online_booking_unavailable' }, 503);
  }
  if (restriction) {
    await recordRestrictionAttempt(env.DB ?? null, restriction, {
      source: 'booking_hold',
      reference,
    });
    return json({ ok: false, error: 'online_booking_unavailable' }, 409);
  }

  // Two customers can select the same time in the same instant. The first hold  // takes one cleaner; a conflicting second request re-reads availability so
  // the other cleaner can still be offered instead of failing the customer.
  let lastError = 'slot_unavailable';
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let availability: Awaited<ReturnType<typeof availabilityForDate>>;
    try {
      availability = await availabilityForDate(env, {
        date,
        durationMinutes,
        ...(laborHours ? { laborHours } : {}),
        destination: { lat, lng },
        branchId: resolved.branch.id,
        planningCapacity: true,
      });
    } catch (error) {
      console.error('[booking-hold] availability_internal_error', {
        name: error instanceof Error ? error.name : 'unknown',
      });
      await recordAvailabilityFailure(env.DB ?? null, env, {
        branchId: resolved.branch.id,
        category: 'internal_error',
      }).catch(() => undefined);
      return json({ ok: false, error: 'availability_unavailable' }, 503);
    }
    if (!availability.ok) {
      const category = availabilityFailureCategory(availability.reason);
      if (category) {
        await recordAvailabilityFailure(env.DB ?? null, env, {
          branchId: resolved.branch.id,
          category,
        }).catch(() => undefined);
      }
      return json({ ok: false, error: availability.reason }, 409);
    }
    await recordAvailabilitySuccess(env.DB ?? null, env, {
      branchId: resolved.branch.id,
    }).catch(() => undefined);
    if (
      !isPublicBookingStartMinutes(
        localMinutesOfDay(new Date(requestedStart), availability.timeZone),
      )
    ) {
      return json({ ok: false, error: 'slot_outside_public_window' }, 409);
    }
    const exact = availability.availability.slots.find(
      (slot) => slot.start === requestedStart && slot.end === requestedEnd,
    );
    if (!exact || exact.resourceIds.length === 0) {
      return json({ ok: false, error: 'slot_unavailable' }, 409);
    }
    const requiredCrewSize = Math.max(1, Math.round(exact.crewSize ?? exact.resourceIds.length));
    const planningPending = exact.planning === true;
    const staffingPending =
      exact.resourceIds.length < requiredCrewSize || planningPending;
    if (staffingPending && !bookingConfig.allowStaffingPendingReservation) {
      return json({ ok: false, error: 'crew_unavailable' }, 409);
    }
    const created = await createBookingHold(bucket, {
      date,
      start: requestedStart,
      end: requestedEnd,
      durationMinutes: Math.round(
        (Date.parse(requestedEnd) - Date.parse(requestedStart)) / 60_000,
      ),
      destination: { lat, lng },
      locationText,
      reference,
      branchId: resolved.branch.id,
      resourceIds: exact.resourceIds,
      crewSize: exact.resourceIds.length,
      requiredCrewSize,
      staffingPending,
      planningPending,
    });
    if (created.ok) {
      return json({
        ok: true,
        holdId: created.hold.id,
        expiresAt: created.hold.expiresAt,
        start: created.hold.start,
        end: created.hold.end,
        timeZone: availability.timeZone,
        status: 'held',
        staffingPending,
        requiredCrewSize,
        ...(staffingPending
          ? {
              staffingNote: planningPending
                ? 'This time is held for you. Our team will assign the cleaning crew before your service. Your appointment time is preserved.'
                : 'This time is held for you. The cleaning needs a crew of ' +
                  requiredCrewSize +
                  ' cleaners; our team will confirm the crew before your service. Your appointment time is preserved.',
            }
          : {}),
        notice:
          'Temporary hold - not a confirmed appointment. Sparkling Standard confirms the booking personally.',
      });
    }
    lastError = created.error === 'overlap' ? 'slot_unavailable' : created.error;
    if (created.error === 'busy') break;
  }
  return json({ ok: false, error: lastError }, lastError === 'busy' ? 503 : 409);
}

export async function onRequestGet(): Promise<Response> {
  return json({ ok: false, error: 'method_not_allowed' }, 405);
}
