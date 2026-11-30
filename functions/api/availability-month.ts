import { availabilityForRange, scheduleAvailabilityForRange, type BookingEnv } from '../../src/lib/booking/service.ts';
import {
  availabilityFailureCategory,
  recordAvailabilityFailure,
  recordAvailabilitySuccess,
} from '../../src/lib/booking/availability-monitor.ts';
import type { CommunicationEnv } from '../../src/lib/admin/communications.ts';
import { resolveServiceBranchForPoint, resolveServiceBranchStrict } from '../../src/lib/branches/registry.ts';
import { reverseGeocode } from '../../src/lib/location/server-geocode.ts';

type MonthResult = Awaited<ReturnType<typeof availabilityForRange>>;
const MONTH_CACHE_MS = 15_000;
const monthCache = new Map<string, { at: number; result: MonthResult }>();
const monthInFlight = new Map<string, Promise<MonthResult>>();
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
  if (!entry || entry.reset < now) { hits.set(ip, { count: 1, reset: now + 60_000 }); return false; }
  entry.count += 1;
  return entry.count > 12;
}
function validDate(value: string | null): string | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  return Number.isFinite(Date.parse(`${value}T12:00:00Z`)) ? value : null;
}
export async function onRequestGet(context: {
  request: Request;
  env: BookingEnv & CommunicationEnv;
}): Promise<Response> {
  const { request, env } = context;
  if (throttled(request)) return json({ ok: false, error: 'rate_limited', reason: 'rate_limited' }, 429);
  const url = new URL(request.url);
  const from = validDate(url.searchParams.get('from'));
  const to = validDate(url.searchParams.get('to'));
  if (!from || !to || to < from) return json({ ok: false, error: 'invalid_range' }, 400);
  if (Math.round((Date.parse(to + 'T12:00:00Z') - Date.parse(from + 'T12:00:00Z')) / 86_400_000) > 42) {
    return json({ ok: false, error: 'range_too_large' }, 400);
  }
  const durationRaw = Number(url.searchParams.get('durationMinutes'));
  const latRaw = url.searchParams.get('lat');
  const lngRaw = url.searchParams.get('lng');
  const lat = Number(latRaw);
  const lng = Number(lngRaw);
  const hasPoint = latRaw !== null && lngRaw !== null && Number.isFinite(lat) && Number.isFinite(lng);
  if (!Number.isFinite(durationRaw)) return json({ ok: false, error: 'invalid_request' }, 400);
  let zip = (url.searchParams.get('zip') ?? '').trim();
  if (!/^\d{5}$/.test(zip) && hasPoint) {
    const reverse = await reverseGeocode(env, lat, lng).catch(() => null);
    zip = reverse?.zip?.trim() ?? '';
  }
  let resolved = await resolveServiceBranchStrict(env.DB ?? null, { zip, state: null });
  if (!resolved.branch && !zip && hasPoint) {
    resolved = await resolveServiceBranchForPoint(env.DB ?? null, { lat, lng });
  }
  if (!resolved.branch) {
    return json({ ok: true, enabled: false, reason: 'service_area_inquiry_required', days: [] });
  }
  if (!resolved.branch.bookable) {
    return json({ ok: true, enabled: false, reason: 'branch_not_bookable', days: [] });
  }
  const pointKey = hasPoint ? `${lat.toFixed(5)},${lng.toFixed(5)}` : 'schedule';
  const cacheKey = `${resolved.branch.id}|${from}|${to}|${durationRaw}|${pointKey}`;
  let result: MonthResult;
  try {
    const cached = monthCache.get(cacheKey);
    if (cached && Date.now() - cached.at < MONTH_CACHE_MS) {
      result = cached.result;
    } else {
      let pending = monthInFlight.get(cacheKey);
      if (!pending) {
        pending = hasPoint
          ? availabilityForRange(env, {
              from,
              to,
              durationMinutes: durationRaw,
              destination: { lat, lng },
              branchId: resolved.branch.id,
            })
          : scheduleAvailabilityForRange(env, {
              from,
              to,
              durationMinutes: durationRaw,
              branchId: resolved.branch.id,
            });
        monthInFlight.set(cacheKey, pending);
        void pending
          .finally(() => monthInFlight.delete(cacheKey))
          .catch(() => undefined);
      }
      result = await pending;
      if (result.ok) {
        monthCache.set(cacheKey, { at: Date.now(), result });
        if (monthCache.size > 40) {
          const oldest = monthCache.keys().next().value;
          if (oldest) monthCache.delete(oldest);
        }
      }
    }
  } catch (error) {
    console.error('[availability-month] internal_error', {
      name: error instanceof Error ? error.name : 'unknown',
    });
    await recordAvailabilityFailure(env.DB ?? null, env, {
      branchId: resolved.branch.id,
      category: 'internal_error',
    }).catch(() => undefined);
    return json(
      { ok: true, enabled: false, reason: 'availability_unavailable', days: [] },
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
    return json({ ok: true, enabled: false, reason: result.reason, days: [] });
  }
  const systemicDays = result.days
    .map((day) => ({ day, category: day.reason ? availabilityFailureCategory(day.reason) : null }))
    .filter((entry) => !entry.day.known && entry.category);
  if (result.days.length > 0 && systemicDays.length === result.days.length) {
    const category = systemicDays[0]?.category;
    if (category) {
      await recordAvailabilityFailure(env.DB ?? null, env, {
        branchId: resolved.branch.id,
        category,
      }).catch(() => undefined);
    }
  } else {
    await recordAvailabilitySuccess(env.DB ?? null, env, {
      branchId: resolved.branch.id,
    }).catch(() => undefined);
  }
  return json({
    ok: true,
    enabled: true,
    timeZone: result.timeZone,
    timeZoneLabel: result.timeZone === 'America/New_York' ? 'Eastern Time' : 'Central Time',
    branch: resolved.branch.id,
    from,
    to,
    days: result.days,
  });
}
