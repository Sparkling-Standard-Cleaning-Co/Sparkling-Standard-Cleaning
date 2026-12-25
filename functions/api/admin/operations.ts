import { adminDb, type AdminDbEnv } from '../../../src/lib/admin/d1.ts';
import {
  applyRecurringScheduleChange,
  listRecurringOccurrences,
  setRecurringStatus,
  syncRecurringPlan,
  updateRecurringOccurrence,
  type RecurringEnv,
} from '../../../src/lib/admin/recurring-schedule.ts';
import type { BookingEnv } from '../../../src/lib/booking/service.ts';
import { recurringSchedulingEnabled } from '../../../src/lib/booking/recurring-gate.ts';
import { refreshStaffingPendingState } from '../../../src/lib/booking/staffing.ts';
import { queueReviewForAppointment } from '../../../src/lib/reviews/service.ts';
import { AdminAuthError, requireActor, requireCsrf } from '../../../src/lib/admin/operations.ts';
import {
  assignTeam,
  createChecklist,
  createRecurring,
  createTeamMember,
  getChecklist,
  getRecurringPlanForEdit,
  listAppointments,
  listRecurring,
  listTeam,
  normalizeTeamMemberIds,
  recurringAssignedTeamMemberIds,
  removeTeamMember,
  setAppointmentTeam,
  syncAppointmentCalendarResources,
  updateAppointmentStatus,
  updateChecklistItem,
  updateRecurring,
  updateTeamMember,
} from '../../../src/lib/admin/scheduling.ts';
import {
  addRecurringPlanAddon,
  removeRecurringPlanAddon,
  replaceRecurringPlanAddon,
} from '../../../src/lib/admin/recurring-addons.ts';

interface Env extends AdminDbEnv, BookingEnv {}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

export async function onRequestGet(context: { request: Request; env: Env }): Promise<Response> {
  const db = adminDb(context.env);
  if (!db) return json({ ok: false, error: 'database_not_configured' }, 503);
  try {
    const actor = await requireActor(db, context.request, 'job.read');
    const url = new URL(context.request.url);
    const view = url.searchParams.get('view') ?? 'jobs';
    if (view === 'recurring') {
      return json({
        ok: true,
        recurring: await listRecurring(db, actor),
        team: await listTeam(db, actor),
        recurringEnabled: recurringSchedulingEnabled(context.env),
        workerRuns: (
          await db.prepare(
            `SELECT run_key, status, started_at, finished_at, plans_scanned, plans_synced, errors, detail_json
             FROM recurring_worker_runs ORDER BY started_at DESC LIMIT 30`,
          ).all<Record<string, unknown>>()
        ).results ?? [],
      });
    }
    if (view === 'occurrences') {
      const planId = url.searchParams.get('planId') ?? '';
      if (!planId) return json({ ok: false, error: 'plan_required' }, 400);
      return json({
        ok: true,
        occurrences: await listRecurringOccurrences(db, actor, planId, {
          ...(url.searchParams.get('from') ? { from: url.searchParams.get('from')! } : {}),
        }),
      });
    }
    if (view === 'team') {
      return json({ ok: true, team: await listTeam(db, actor) });
    }
    if (view === 'checklist') {
      return json({ ok: true, checklist: await getChecklist(db, actor, url.searchParams.get('appointmentId') ?? '') });
    }
    const [jobs, team] = await Promise.all([
      listAppointments(db, actor, {
        from: url.searchParams.get('from') ?? '',
        to: url.searchParams.get('to') ?? '',
        status: url.searchParams.get('status') ?? '',
      }),
      listTeam(db, actor),
    ]);
    return json({ ok: true, jobs, team });
  } catch (error) {
    return json(
      { ok: false, error: error instanceof AdminAuthError ? error.code : 'operations_failed' },
      error instanceof AdminAuthError ? error.status : 500,
    );
  }
}

function planSyncResponse(planId: string, sync: Awaited<ReturnType<typeof syncRecurringPlan>>): Response {
  return json(
    {
      ok: true,
      saved: true,
      planId,
      scheduling: sync.ok ? 'scheduled' : 'needs_attention',
      sync,
    },
    200,
  );
}

function recurringConflictResponse(
  applied: Awaited<ReturnType<typeof applyRecurringScheduleChange>>,
): Response {
  const conflicts = applied.conflicts ?? [];
  const code = conflicts.some((conflict) => conflict.reason === 'past_start_unscheduled')
    ? 'recurring_anchor_in_past_unscheduled'
    : conflicts.some((conflict) => conflict.reason === 'assigned_crew_count')
      ? 'recurring_assigned_crew_count'
      : conflicts.some((conflict) => conflict.reason === 'assigned_crew_unavailable')
        ? 'recurring_assigned_crew_unavailable'
        : 'recurring_schedule_conflict';
  const messages: Record<string, string> = {
    recurring_anchor_in_past_unscheduled:
      'The saved start date is in the past and no visit was scheduled for it. Choose the next intended future service date and save again. Historical visits, invoices and payments are preserved.',
    recurring_assigned_crew_count:
      'Select exactly the assigned crew size, or leave every crew member unchecked to auto-assign the bookable roster.',
    recurring_assigned_crew_unavailable:
      'One or more selected crew members are not active and bookable for this branch. Choose active crew or leave the selection empty.',
    recurring_schedule_conflict:
      'The requested schedule could not be established without a conflict. Review the conflict detail; no existing future visit was removed.',
  };
  return json(
    {
      ...applied,
      ok: false,
      error: code,
      message: messages[code],
      details: conflicts.map((conflict) => `${conflict.date}:${conflict.reason}`),
    },
    409,
  );
}

export async function onRequestPost(context: { request: Request; env: Env }): Promise<Response> {
  const db = adminDb(context.env);
  if (!db) return json({ ok: false, error: 'database_not_configured' }, 503);
  try {
    const actor = await requireActor(db, context.request, 'job.write');
    requireCsrf(context.request, actor);
    const body = (await context.request.json().catch(() => ({}))) as Record<string, unknown>;
    const recurringWriteEnabled = recurringSchedulingEnabled(context.env);
    const recurringAction = [
      'create_recurring',
      'update_recurring',
      'add_recurring_addon',
      'replace_recurring_addon',
      'remove_recurring_addon',
    ].includes(String(body.action ?? ''));
    if (recurringAction && !recurringWriteEnabled) {
      return json({ ok: false, error: 'recurring_scheduling_gated' }, 503);
    }
    const action = String(body.action ?? '');
    if (action === 'create_recurring') {
      const created = await createRecurring(db, actor, body);
      let sync: Awaited<ReturnType<typeof syncRecurringPlan>>;
      try {
        sync = await syncRecurringPlan(context.env as RecurringEnv, db, actor, created.id);
      } catch (error) {
        return json(
          {
            ok: true,
            saved: true,
            planId: created.id,
            scheduling: 'needs_attention',
            error: error instanceof AdminAuthError ? error.code : 'sync_failed',
          },
          200,
        );
      }
      return planSyncResponse(created.id, sync);
    }
    if (action === 'update_recurring') {
      const planId = String(body.planId ?? '');
      const current = await getRecurringPlanForEdit(db, actor, planId);
      const currentStatus = String(current.status ?? 'active');
      const rawStatus = String(body.status ?? '').trim();
      if (rawStatus && !['active', 'paused', 'cancelled', 'completed'].includes(rawStatus)) {
        throw new AdminAuthError(400, 'status_invalid');
      }
      const requestedStatus = rawStatus || currentStatus;
      const statusChanged = requestedStatus !== currentStatus;
      const teamMemberIds =
        body.teamMemberIds !== undefined ? normalizeTeamMemberIds(body.teamMemberIds) : undefined;
      const hasValue = (key: string) => body[key] !== undefined && body[key] !== '';
      const currentDuration = Math.round(Number(current.duration_minutes ?? 0));
      const currentFirstDuration = Math.round(Number(current.first_duration_minutes ?? 0));
      const currentCrewSize = Math.round(Number(current.crew_size ?? 1));
      const currentTeam = recurringAssignedTeamMemberIds(current.assigned_team_member_ids);
      const changesSchedule =
        (hasValue('frequency') && String(body.frequency) !== String(current.frequency ?? '')) ||
        (hasValue('startDate') &&
          String(body.startDate).slice(0, 10) !== String(current.start_date ?? '').slice(0, 10)) ||
        (hasValue('window') && String(body.window) !== String(current.window ?? '')) ||
        (hasValue('startTime') && String(body.startTime) !== String(current.start_time ?? '')) ||
        (hasValue('durationMinutes') && Math.round(Number(body.durationMinutes)) !== currentDuration) ||
        (hasValue('firstDurationMinutes') &&
          Math.round(Number(body.firstDurationMinutes)) !== currentFirstDuration) ||
        (hasValue('crewSize') && Math.round(Number(body.crewSize)) !== currentCrewSize) ||
        (teamMemberIds !== undefined && JSON.stringify(teamMemberIds) !== JSON.stringify(currentTeam));
      if (requestedStatus !== 'active') {
        await updateRecurring(db, actor, planId, body);
        if (!statusChanged) return json({ ok: true, saved: true, planId });
        const sync = await setRecurringStatus(
          context.env as RecurringEnv,
          db,
          actor,
          planId,
          requestedStatus as 'paused' | 'cancelled' | 'completed',
        );
        return planSyncResponse(planId, sync);
      }
      if (changesSchedule) {
        const applied = await applyRecurringScheduleChange(
          context.env as RecurringEnv,
          db,
          actor,
          planId,
          {
            ...(hasValue('frequency') ? { frequency: String(body.frequency) } : {}),
            ...(hasValue('startDate') ? { startDate: String(body.startDate) } : {}),
            ...(hasValue('window') ? { window: String(body.window) } : {}),
            ...(hasValue('startTime') ? { startTime: String(body.startTime) } : {}),
            ...(hasValue('durationMinutes') ? { durationMinutes: Number(body.durationMinutes) } : {}),
            ...(hasValue('firstDurationMinutes')
              ? { firstDurationMinutes: Number(body.firstDurationMinutes) }
              : {}),
            ...(hasValue('crewSize') ? { crewSize: Number(body.crewSize) } : {}),
            ...(teamMemberIds !== undefined ? { assignedTeamMemberIds: teamMemberIds } : {}),
            ...(body.ongoingPrice !== undefined && body.ongoingPrice !== ''
              ? { ongoingPriceCents: Math.max(0, Math.round(Number(body.ongoingPrice) * 100) || 0) }
              : {}),
          },
        );
        if (!applied.ok) return recurringConflictResponse(applied);
        if (statusChanged) {
          const status = await setRecurringStatus(
            context.env as RecurringEnv,
            db,
            actor,
            planId,
            'active',
          );
          return planSyncResponse(planId, status);
        }
        return json({
          ...applied,
          ok: true,
          saved: true,
          planId,
          scheduling: applied.sync?.ok ? 'scheduled' : 'needs_attention',
          sync: applied.sync,
        });
      }
      await updateRecurring(db, actor, planId, body);
      if (statusChanged) {
        const sync = await setRecurringStatus(
          context.env as RecurringEnv,
          db,
          actor,
          planId,
          'active',
        );
        return planSyncResponse(planId, sync);
      }
      const healthy = ['fully_scheduled', 'synced', 'deferred'].includes(
        String(current.sync_status ?? ''),
      );
      return json({
        ok: true,
        saved: true,
        planId,
        scheduling: healthy ? 'scheduled' : 'needs_attention',
      });
    }
    if (
      action === 'add_recurring_addon' ||
      action === 'replace_recurring_addon' ||
      action === 'remove_recurring_addon'
    ) {
      const result =
        action === 'add_recurring_addon'
          ? await addRecurringPlanAddon(db, actor, body)
          : action === 'replace_recurring_addon'
            ? await replaceRecurringPlanAddon(db, actor, body)
            : await removeRecurringPlanAddon(db, actor, body);
      const planId = result.planId;
      let sync: Awaited<ReturnType<typeof syncRecurringPlan>> | null = null;
      try {
        sync = await syncRecurringPlan(context.env as RecurringEnv, db, actor, planId, {
          cancelSuperseded: false,
        });
      } catch (error) {
        return json({
          ok: true,
          ...result,
          planId,
          sync: null,
          scheduling: 'needs_attention',
          error: error instanceof AdminAuthError ? error.code : 'sync_failed',
        });
      }
      return json({
        ok: true,
        ...result,
        planId,
        sync,
        scheduling: sync.ok ? 'scheduled' : 'needs_attention',
      });
    }
    if (action === 'sync_recurring') {
      const planId = String(body.planId ?? '');
      const sync = await syncRecurringPlan(context.env as RecurringEnv, db, actor, planId, {
        cancelSuperseded: body.cancelSuperseded === true,
      });
      return planSyncResponse(planId, sync);
    }
    if (action === 'update_occurrence') {
      const occurrenceAction = String(body.occurrenceAction ?? '');
      if (occurrenceAction !== 'skip' && occurrenceAction !== 'reschedule') {
        return json({ ok: false, error: 'occurrence_action_invalid' }, 400);
      }
      const result = await updateRecurringOccurrence(
        context.env as RecurringEnv,
        db,
        actor,
        String(body.planId ?? ''),
        String(body.occurrenceId ?? ''),
        {
          action: occurrenceAction,
          ...(body.date ? { date: String(body.date) } : {}),
          ...(body.startTime ? { startTime: String(body.startTime) } : {}),
        },
      );
      return json(result);
    }
    if (action === 'create_team') return json({ ok: true, ...(await createTeamMember(db, actor, body)) });
    if (action === 'update_team') {
      await updateTeamMember(db, actor, String(body.memberId ?? ''), body);
      return json({ ok: true });
    }
    if (action === 'assign_team') {
      const memberIds = Array.isArray(body.teamMemberIds)
        ? body.teamMemberIds.map((value) => String(value)).filter(Boolean).slice(0, 12)
        : [];
      const appointmentId = String(body.appointmentId ?? '');
      await assignTeam(db, actor, appointmentId, memberIds);
      await syncAppointmentCalendarResources(context.env, db, appointmentId).catch(() => undefined);
      const staffing = await refreshStaffingPendingState(db, appointmentId).catch(() => null);
      return json({ ok: true, ...(staffing ? { staffing } : {}) });
    }
    if (action === 'set_team') {
      const memberIds = Array.isArray(body.teamMemberIds)
        ? body.teamMemberIds.map((value) => String(value)).filter(Boolean).slice(0, 12)
        : [];
      const appointmentId = String(body.appointmentId ?? '');
      const result = await setAppointmentTeam(db, actor, appointmentId, memberIds);
      await syncAppointmentCalendarResources(context.env, db, appointmentId).catch(() => undefined);
      await refreshStaffingPendingState(db, appointmentId).catch(() => undefined);
      return json({ ok: true, ...result });
    }
    if (action === 'remove_team') {
      const appointmentId = String(body.appointmentId ?? '');
      await removeTeamMember(db, actor, appointmentId, String(body.teamMemberId ?? ''));
      await syncAppointmentCalendarResources(context.env, db, appointmentId).catch(() => undefined);
      await refreshStaffingPendingState(db, appointmentId).catch(() => undefined);
      return json({ ok: true });
    }
    if (action === 'job_status') {
      const appointmentId = String(body.appointmentId ?? '');
      const status = String(body.status ?? '');
      await updateAppointmentStatus(db, actor, appointmentId, status);
      if (status === 'completed') {
        await queueReviewForAppointment(db, appointmentId).catch(() => undefined);
      }
      return json({ ok: true });
    }
    if (action === 'create_checklist') {
      return json({ ok: true, ...(await createChecklist(db, actor, String(body.appointmentId ?? ''))) });
    }
    if (action === 'checklist_item') {
      await updateChecklistItem(
        db,
        actor,
        String(body.itemId ?? ''),
        body.completed === true,
        String(body.notes ?? ''),
      );
      return json({ ok: true });
    }
    return json({ ok: false, error: 'invalid_action' }, 400);
  } catch (error) {
    return json(
      { ok: false, error: error instanceof AdminAuthError ? error.code : 'operation_failed' },
      error instanceof AdminAuthError ? error.status : 500,
    );
  }
}
