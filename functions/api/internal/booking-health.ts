// Internal scheduled booking-health probe.
//
// GitHub Actions calls this endpoint with the existing OPS_ALERT_TOKEN. It
// performs one cheap availability lookup against a fixed, public Pensacola
// point, records the same operational alert used by customer availability
// failures, and resolves it after a successful probe. It never exposes a
// customer address, calendar event, credential or staffing detail publicly.

import { BRANCH_PENSACOLA } from '../../../src/config/branches.ts';
import { bookingConfig, isPublicBookingStartMinutes } from '../../../src/config/booking.ts';
import { adminDb, type AdminDbEnv, type D1Database } from '../../../src/lib/admin/d1.ts';
import {
  sendOperationalNotification,
  type CommunicationEnv,
} from '../../../src/lib/admin/communications.ts';
import {
  classifyAvailabilityProbe,
  recordAvailabilityFailure,
  recordAvailabilityProbe,
  type AvailabilityProbeInput,
} from '../../../src/lib/booking/availability-monitor.ts';
import { availabilityForDate, availabilityForRange, type BookingEnv } from '../../../src/lib/booking/service.ts';
import { localMinutesOfDay } from '../../../src/lib/booking/time.ts';
import { escalateBookingReviewAlerts } from '../../../src/lib/booking/operational-review.ts';

interface Env extends BookingEnv, CommunicationEnv, AdminDbEnv {
  OPS_ALERT_TOKEN?: string;
}

interface GuardState {
  last_at?: string;
  last_run_key?: string;
  last_status?: string;
  last_test_result?: {
    sent: number;
    failed: number;
    suppressed: number;
    departments: string[];
  };
}

const PROBE_DESTINATION = { lat: 30.4213, lng: -87.2169 } as const;
const PROBE_KEY = 'operations.booking_health_probe';
const TEST_KEY = 'operations.booking_health_test';
const PROBE_INTERVAL_MS = 5 * 60_000;
const TEST_INTERVAL_MS = 10 * 60_000;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function constantTimeEqual(left: string, right: string): boolean {
  const a = new TextEncoder().encode(left);
  const b = new TextEncoder().encode(right);
  let mismatch = a.length ^ b.length;
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    mismatch |= (a[index] ?? 0) ^ (b[index] ?? 0);
  }
  return mismatch === 0;
}

function localDate(offsetDays: number): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: bookingConfig.timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(Date.now() + offsetDays * 86_400_000));
}

function parseGuard(value: unknown): GuardState {
  try {
    const parsed = JSON.parse(String(value ?? '{}')) as GuardState;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

async function readGuard(db: D1Database, key: string): Promise<GuardState> {
  const row = await db
    .prepare('SELECT value_json FROM admin_settings WHERE key = ? LIMIT 1')
    .bind(key)
    .first<{ value_json: string }>()
    .catch(() => null);
  return parseGuard(row?.value_json);
}

async function writeGuard(db: D1Database, key: string, state: GuardState): Promise<void> {
  await db
    .prepare(
      `INSERT INTO admin_settings (key, value_json, updated_by_admin_user_id, updated_at)
       VALUES (?, ?, NULL, ?)
       ON CONFLICT(key) DO UPDATE SET
         value_json = excluded.value_json,
         updated_by_admin_user_id = NULL,
         updated_at = excluded.updated_at`,
    )
    .bind(key, JSON.stringify(state), new Date().toISOString())
    .run()
    .catch(() => undefined);
}

function rateLimited(state: GuardState, intervalMs: number, runKey: string): boolean {
  if (state.last_run_key === runKey) return true;
  const last = Date.parse(state.last_at ?? '');
  return Number.isFinite(last) && Date.now() - last < intervalMs;
}

async function runProbe(db: D1Database, env: Env, runKey: string): Promise<Record<string, unknown>> {
  const guard = await readGuard(db, PROBE_KEY);
  if (rateLimited(guard, PROBE_INTERVAL_MS, runKey)) {
    return { ok: true, skipped: 'duplicate_or_rate_limited', lastProbeAt: guard.last_at ?? null };
  }

  const date = localDate(2);
  let probe: {
    ok: boolean;
    reason: string | null;
    slotCount: number;
    publicSlotCount: number;
    planningCapacityUsed: boolean;
  };
  try {
    const result = await availabilityForDate(env, {
      date,
      durationMinutes: 120,
      destination: PROBE_DESTINATION,
      branchId: BRANCH_PENSACOLA,
      crewSize: 1,
      planningCapacity: true,
      now: new Date(),
    });
    if (!result.ok) {
      probe = {
        ok: false,
        reason: result.reason,
        slotCount: 0,
        publicSlotCount: 0,
        planningCapacityUsed: false,
      };
    } else {
      const publicSlots = result.availability.slots.filter((slot) =>
        isPublicBookingStartMinutes(localMinutesOfDay(new Date(slot.start), result.timeZone)),
      );
      probe = {
        ok: true,
        reason: result.availability.reason ?? null,
        slotCount: result.availability.slots.length,
        publicSlotCount: publicSlots.length,
        planningCapacityUsed: result.availability.slots.some((slot) => slot.planning === true),
      };
    }
  } catch (error) {
    console.error('[booking-health] probe_failed', {
      name: error instanceof Error ? error.name : 'unknown',
    });
    probe = {
      ok: false,
      reason: 'internal_error',
      slotCount: 0,
      publicSlotCount: 0,
      planningCapacityUsed: false,
    };
  }

  const monthFrom = localDate(2);
  const monthTo = localDate(32);
  const monthStarted = Date.now();
  let monthProbe: AvailabilityProbeInput & { days: number; publicDays: number; durationMs: number } = {
    ok: false,
    reason: 'availability_unavailable',
    slotCount: 0,
    publicSlotCount: 0,
    days: 0,
    publicDays: 0,
    durationMs: 0,
  };
  try {
    const result = await availabilityForRange(env, {
      from: monthFrom,
      to: monthTo,
      durationMinutes: 120,
      destination: PROBE_DESTINATION,
      branchId: BRANCH_PENSACOLA,
      crewSize: 1,
    });
    const durationMs = Date.now() - monthStarted;
    if (!result.ok) {
      monthProbe = {
        ok: false,
        reason: result.reason,
        slotCount: 0,
        publicSlotCount: 0,
        days: 0,
        publicDays: 0,
        durationMs,
      };
    } else {
      const publicDays = result.days.filter(
        (day) => day.morningAvailable || day.afternoonAvailable,
      ).length;
      const knownDays = result.days.filter((day) => day.known).length;
      const slotCount = result.days.reduce((total, day) => total + day.slotCount, 0);
      const slow = durationMs > 8_000;
      monthProbe = {
        ok: !slow && (publicDays > 0 || knownDays > 0),
        reason: slow
          ? 'availability_timeout'
          : publicDays > 0
            ? null
            : knownDays > 0
              ? 'fully_booked'
              : result.days.find((day) => day.reason)?.reason ?? 'availability_unavailable',
        slotCount,
        publicSlotCount: publicDays,
        days: result.days.length,
        publicDays,
        durationMs,
      };
    }
  } catch (error) {
    console.error('[booking-health] month_probe_failed', {
      name: error instanceof Error ? error.name : 'unknown',
    });
    monthProbe = {
      ok: false,
      reason: 'internal_error',
      slotCount: 0,
      publicSlotCount: 0,
      days: 0,
      publicDays: 0,
      durationMs: Date.now() - monthStarted,
    };
  }

  const dayClass = classifyAvailabilityProbe(probe);
  const monthClass = classifyAvailabilityProbe(monthProbe);
  const degraded = dayClass.outcome === 'degraded'
    ? dayClass
    : monthClass.outcome === 'degraded'
      ? monthClass
      : null;
  const capacityFull =
    !degraded && (dayClass.outcome === 'capacity_full' || monthClass.outcome === 'capacity_full');
  const combined: AvailabilityProbeInput = degraded
    ? { ok: false, reason: degraded.reason, slotCount: 0, publicSlotCount: 0 }
    : capacityFull
      ? { ok: true, reason: 'fully_booked', slotCount: 0, publicSlotCount: 0 }
      : {
          ok: true,
          slotCount: Math.max(probe.slotCount, monthProbe.slotCount),
          publicSlotCount: 1,
        };
  const monitored = await recordAvailabilityProbe(db, env, {
    branchId: BRANCH_PENSACOLA,
    probe: combined,
  });
  await writeGuard(db, PROBE_KEY, {
    last_at: new Date().toISOString(),
    last_run_key: runKey,
    last_status: monitored.outcome,
  });
  return {
    ok: true,
    probe: {
      date,
      serviceOk: probe.ok,
      reason: probe.reason,
      slotCount: probe.slotCount,
      publicSlotCount: probe.publicSlotCount,
      planningCapacityUsed: probe.planningCapacityUsed,
      outcome: dayClass.outcome,
    },
    monthProbe: {
      from: monthFrom,
      to: monthTo,
      serviceOk: monthProbe.ok,
      reason: monthProbe.reason,
      days: monthProbe.days,
      publicDays: monthProbe.publicDays,
      slotCount: monthProbe.slotCount,
      durationMs: monthProbe.durationMs,
      outcome: monthClass.outcome,
    },
    combined: {
      outcome: monitored.outcome,
      category: monitored.category,
      alerted: monitored.alerted,
      recovered: monitored.recovered,
    },
  };
}

async function sendTest(db: D1Database, env: Env, runKey: string): Promise<Response> {
  const guard = await readGuard(db, TEST_KEY);
  if (rateLimited(guard, TEST_INTERVAL_MS, runKey)) {
    if (guard.last_run_key === runKey && guard.last_test_result) {
      const cached = guard.last_test_result;
      const status = cached.sent > 0 ? 200 : cached.failed > 0 ? 502 : 503;
      return json(
        {
          ok: cached.sent > 0,
          skipped: 'duplicate_run',
          notification: cached,
          note: 'Cached provider result for this run key. Provider acceptance is not proof of inbox delivery.',
        },
        status,
      );
    }
    return json({ ok: false, error: 'test_notification_rate_limited' }, 429);
  }
  const now = new Date().toISOString();
  const result = await sendOperationalNotification(db, env, {
    eventKey: 'critical_operational_failure',
    subject: '[TEST] Sparkling Standard booking availability alerting',
    text: [
      'This is a controlled test of the Sparkling Standard booking availability alerting path.',
      '',
      `Sent: ${now}`,
      `Run: ${runKey}`,
      '',
      'The scheduled monitor performs one internal availability lookup and alerts admin@ and owner@ only when the booking service is degraded. Full-capacity days are reported as capacity, not outages.',
      '',
      'No customer data, address, calendar event, credential or payment information is included.',
      '',
      'Please acknowledge receipt of this message in the closeout ledger. Provider acceptance is not proof of inbox delivery.',
      '',
      'Sparkling Standard Operations',
    ].join('\n'),
    relatedType: 'operational_check',
    relatedId: 'booking-availability-monitor',
    branchId: BRANCH_PENSACOLA,
    idempotencyKey: `booking-health-test-${runKey}`,
  });
  const notification = {
    sent: result.sent,
    failed: result.failed,
    suppressed: result.suppressed,
    departments: result.departments,
  };
  await writeGuard(db, TEST_KEY, {
    last_at: now,
    last_run_key: runKey,
    last_status: result.sent > 0 ? 'sent' : result.failed > 0 ? 'failed' : 'suppressed',
    last_test_result: notification,
  });
  const status = result.sent > 0 ? 200 : result.failed > 0 ? 502 : 503;
  return json(
    {
      ok: result.sent > 0,
      notification,
      note: 'Provider acceptance is not confirmation of inbox delivery; owner acknowledgement is required.',
    },
    status,
  );
}

async function recordMonitorFailure(db: D1Database, env: Env): Promise<Response> {
  const failure = await recordAvailabilityFailure(db, env, {
    branchId: BRANCH_PENSACOLA,
    category: 'monitor_endpoint_failure',
    workflow: 'scheduled_availability_probe',
    immediate: true,
    notificationDedupeMinutes: 6 * 60,
  });
  return json({
    ok: true,
    recorded: {
      category: 'monitor_endpoint_failure',
      alerted: failure.alerted,
    },
  });
}

export async function onRequestPost(context: { request: Request; env: Env }): Promise<Response> {
  const expected = context.env.OPS_ALERT_TOKEN?.trim();
  if (!expected) return json({ ok: false, error: 'booking_health_not_configured' }, 503);
  const authorization = context.request.headers.get('Authorization') ?? '';
  const token = authorization.startsWith('Bearer ') ? authorization.slice(7).trim() : '';
  if (!token || !constantTimeEqual(token, expected)) {
    return json({ ok: false, error: 'unauthorized' }, 401);
  }
  const db = adminDb(context.env);
  if (!db) return json({ ok: false, error: 'database_not_configured' }, 503);
  const body = (await context.request.json().catch(() => ({}))) as Record<string, unknown>;
  const runKey = String(body.runKey ?? '').trim();
  if (!/^[A-Za-z0-9_.:-]{3,160}$/.test(runKey)) return json({ ok: false, error: 'run_key_invalid' }, 400);
  const action = String(body.action ?? 'probe');
  if (action === 'test_notification') {
    try {
      return await sendTest(db, context.env, runKey);
    } catch (error) {
      console.error('[booking-health] test_notification_failed', {
        name: error instanceof Error ? error.name : 'unknown',
      });
      return json({ ok: false, error: 'test_notification_failed' }, 502);
    }
  }
  if (action === 'monitor_failure') {
    try {
      return await recordMonitorFailure(db, context.env);
    } catch (error) {
      console.error('[booking-health] monitor_failure_record_failed', {
        name: error instanceof Error ? error.name : 'unknown',
      });
      return json({ ok: false, error: 'monitor_failure_record_failed' }, 502);
    }
  }
  if (action !== 'probe') return json({ ok: false, error: 'action_invalid' }, 400);
  try {
    const result = await runProbe(db, context.env, runKey);
    const bookingEscalation = await escalateBookingReviewAlerts(db, context.env).catch(() => ({
      escalated: 0,
      checked: 0,
    }));
    return json({ ...result, bookingEscalation });
  } catch (error) {
    console.error('[booking-health] probe_handler_failed', {
      name: error instanceof Error ? error.name : 'unknown',
    });
    return json({ ok: false, error: 'probe_failed' }, 503);
  }
}
