import { adminDb, type AdminDbEnv } from '../../../src/lib/admin/d1.ts';
import { AdminAuthError, audit, requireActor, requireCsrf } from '../../../src/lib/admin/operations.ts';
import { employeeProfile, employeeRoleAllowed } from '../../../src/lib/employee/server.ts';
import {
  consumeRevealToken,
  requestEmployeeReveal,
  type AccessVaultEnv,
} from '../../../src/lib/admin/access-vault.ts';

interface Env extends AdminDbEnv, AccessVaultEnv {}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

const ISSUE_CATEGORIES = new Set(['access', 'safety', 'damage', 'supply', 'scope', 'general']);

async function requireEmployee(db: NonNullable<ReturnType<typeof adminDb>>, request: Request) {
  const actor = await requireActor(db, request);
  if (!employeeRoleAllowed(actor)) throw new AdminAuthError(403, 'employee_portal_not_available_for_role');
  const profile = await employeeProfile(db, actor.id);
  if (!profile) throw new AdminAuthError(403, 'employee_profile_missing');
  if (profile.status !== 'active') throw new AdminAuthError(403, 'employee_profile_inactive');
  return { actor, profile };
}

async function assignedAppointment(
  db: NonNullable<ReturnType<typeof adminDb>>,
  teamMemberId: string,
  appointmentId: string,
): Promise<{
  id: string;
  customer_id: string;
  property_id: string;
  branch_id: string | null;
  reference: string;
  status: string;
  start_at: string;
  end_at: string;
  customer_first_name: string;
}> {
  const row = await db
    .prepare(
      `SELECT a.id, a.customer_id, a.property_id, a.branch_id, a.reference, a.status,
              a.start_at, a.end_at, c.first_name AS customer_first_name
       FROM appointments a
       JOIN appointment_resources ar ON ar.appointment_id = a.id AND ar.team_member_id = ?
       LEFT JOIN customers c ON c.id = a.customer_id
       WHERE a.id = ? LIMIT 1`,
    )
    .bind(teamMemberId, appointmentId)
    .first<{
      id: string;
      customer_id: string;
      property_id: string;
      branch_id: string | null;
      reference: string;
      status: string;
      start_at: string;
      end_at: string;
      customer_first_name: string;
    }>();
  if (!row) throw new AdminAuthError(403, 'job_not_assigned');
  return row;
}

export async function onRequestPost(context: { request: Request; env: Env }): Promise<Response> {
  const db = adminDb(context.env);
  if (!db) return json({ ok: false, error: 'database_not_configured' }, 503);
  try {
    const { actor, profile } = await requireEmployee(db, context.request);
    requireCsrf(context.request, actor);
    const body = (await context.request.json().catch(() => ({}))) as Record<string, unknown>;
    const action = text(body.action, 40);
    if (action === 'toggle_checklist_item') {
      const itemId = text(body.itemId, 140);
      if (!itemId) throw new AdminAuthError(400, 'checklist_item_required');
      const row = await db
        .prepare(
          `SELECT jci.id, jci.checklist_id, jci.completed, jc.appointment_id, jc.status AS checklist_status
           FROM job_checklist_items jci
           JOIN job_checklists jc ON jc.id = jci.checklist_id
           JOIN appointments a ON a.id = jc.appointment_id
           JOIN appointment_resources ar ON ar.appointment_id = a.id AND ar.team_member_id = ?
           WHERE jci.id = ? LIMIT 1`,
        )
        .bind(profile.teamMemberId, itemId)
        .first<{ id: string; checklist_id: string; completed: number; appointment_id: string; checklist_status: string }>();
      if (!row) throw new AdminAuthError(404, 'checklist_item_not_found');
      const completed = Number(row.completed) === 1 ? 0 : 1;
      const now = new Date().toISOString();
      await db
        .prepare(
          `UPDATE job_checklist_items
           SET completed = ?, completed_at = CASE WHEN ? = 1 THEN ? ELSE NULL END,
               completed_by_team_member_id = CASE WHEN ? = 1 THEN ? ELSE NULL END
           WHERE id = ?`,
        )
        .bind(completed, completed, now, completed, profile.teamMemberId, itemId)
        .run();
      const counts = await db
        .prepare(
          `SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN completed = 1 THEN 1 ELSE 0 END), 0) AS done
           FROM job_checklist_items WHERE checklist_id = ?`,
        )
        .bind(row.checklist_id)
        .first<{ total: number; done: number }>();
      const total = Number(counts?.total ?? 0);
      const done = Number(counts?.done ?? 0);
      const checklistStatus = total > 0 && done === total ? 'completed' : done > 0 ? 'in_progress' : 'pending';
      await db
        .prepare(
          `UPDATE job_checklists
           SET status = ?,
               completed_at = CASE WHEN ? = 'completed' THEN ? ELSE NULL END,
               completed_by_team_member_id = CASE WHEN ? = 'completed' THEN ? ELSE NULL END
           WHERE id = ?`,
        )
        .bind(checklistStatus, checklistStatus, now, checklistStatus, profile.teamMemberId, row.checklist_id)
        .run();
      await audit(db, {
        actorUserId: actor.id,
        action: 'employee.checklist_item_updated',
        entityType: 'job_checklist',
        entityId: row.checklist_id,
        detail: `item=${itemId};completed=${completed};status=${checklistStatus}`,
      });
      return json({ ok: true, completed: completed === 1, checklistStatus, done, total });
    }
    if (action === 'report_issue') {
      const appointmentId = text(body.appointmentId, 140);
      const category = text(body.category, 30) || 'general';
      const description = text(body.description, 2000);
      if (!appointmentId) throw new AdminAuthError(400, 'appointment_required');
      if (!ISSUE_CATEGORIES.has(category)) throw new AdminAuthError(400, 'issue_category_invalid');
      if (description.length < 5) throw new AdminAuthError(400, 'issue_description_required');
      const assigned = await db
        .prepare(
          `SELECT a.id FROM appointments a
           JOIN appointment_resources ar ON ar.appointment_id = a.id AND ar.team_member_id = ?
           WHERE a.id = ? LIMIT 1`,
        )
        .bind(profile.teamMemberId, appointmentId)
        .first<{ id: string }>();
      if (!assigned) throw new AdminAuthError(403, 'job_not_assigned');
      const id = `issue_${crypto.randomUUID()}`;
      const now = new Date().toISOString();
      await db
        .prepare(
          `INSERT INTO job_issue_reports (id, appointment_id, team_member_id, category, description, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'open', ?, ?)`,
        )
        .bind(id, appointmentId, profile.teamMemberId, category, description, now, now)
        .run();
      await audit(db, {
        actorUserId: actor.id,
        action: 'employee.job_issue_reported',
        entityType: 'job_issue_report',
        entityId: id,
        detail: `appointment=${appointmentId};category=${category}`,
      });
      return json({ ok: true, id });
    }
    if (action === 'start_job') {
      const appointmentId = text(body.appointmentId, 140);
      if (!appointmentId) throw new AdminAuthError(400, 'appointment_required');
      const job = await assignedAppointment(db, profile.teamMemberId, appointmentId);
      if (['cancelled', 'no_show', 'completed'].includes(job.status)) {
        throw new AdminAuthError(409, 'job_not_startable');
      }
      const now = new Date().toISOString();
      const existing = await db
        .prepare('SELECT id, status FROM employee_job_progress WHERE appointment_id = ? AND team_member_id = ? LIMIT 1')
        .bind(appointmentId, profile.teamMemberId)
        .first<{ id: string; status: string }>();
      if (!existing) {
        await db
          .prepare(
            `INSERT INTO employee_job_progress
             (id, appointment_id, team_member_id, status, started_at, created_at, updated_at)
             VALUES (?, ?, ?, 'in_progress', ?, ?, ?)`,
          )
          .bind(`ejp_${crypto.randomUUID()}`, appointmentId, profile.teamMemberId, now, now, now)
          .run();
      } else if (existing.status === 'completed') {
        return json({ ok: true, status: 'completed', alreadyCompleted: true });
      }
      if (job.status !== 'in_progress') {
        await db
          .prepare("UPDATE appointments SET status = 'in_progress', updated_at = ? WHERE id = ? AND status IN ('pending','confirmed')")
          .bind(now, appointmentId)
          .run();
      }
      await audit(db, {
        actorUserId: actor.id,
        action: 'employee.job_started',
        entityType: 'appointment',
        entityId: appointmentId,
        detail: job.reference,
      });
      return json({ ok: true, status: 'in_progress', startedAt: now });
    }
    if (action === 'complete_job') {
      const appointmentId = text(body.appointmentId, 140);
      const note = text(body.note, 1000);
      if (!appointmentId) throw new AdminAuthError(400, 'appointment_required');
      const job = await assignedAppointment(db, profile.teamMemberId, appointmentId);
      if (job.status === 'cancelled' || job.status === 'no_show') {
        throw new AdminAuthError(409, 'job_not_completable');
      }
      const progress = await db
        .prepare('SELECT id, status, started_at FROM employee_job_progress WHERE appointment_id = ? AND team_member_id = ? LIMIT 1')
        .bind(appointmentId, profile.teamMemberId)
        .first<{ id: string; status: string; started_at: string }>();
      if (!progress) throw new AdminAuthError(409, 'job_not_started');
      if (progress.status === 'completed') {
        return json({ ok: true, status: 'completed', alreadyCompleted: true, invoiceReady: true });
      }
      const checklist = await db
        .prepare('SELECT id, status FROM job_checklists WHERE appointment_id = ? LIMIT 1')
        .bind(appointmentId)
        .first<{ id: string; status: string }>();
      if (checklist) {
        const counts = await db
          .prepare('SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN completed = 1 THEN 1 ELSE 0 END),0) AS done FROM job_checklist_items WHERE checklist_id = ?')
          .bind(checklist.id)
          .first<{ total: number; done: number }>();
        if (Number(counts?.total ?? 0) > 0 && Number(counts?.done ?? 0) < Number(counts?.total ?? 0)) {
          throw new AdminAuthError(409, 'checklist_incomplete');
        }
      }
      const now = new Date().toISOString();
      await db
        .prepare(
          `UPDATE employee_job_progress
           SET status = 'completed', completed_at = ?, completion_note = ?, updated_at = ?
           WHERE id = ?`,
        )
        .bind(now, note, now, progress.id)
        .run();
      await db
        .prepare("UPDATE appointments SET status = 'completed', updated_at = ? WHERE id = ? AND status NOT IN ('cancelled','no_show')")
        .bind(now, appointmentId)
        .run();
      const existingTask = await db
        .prepare(
          "SELECT id FROM admin_tasks WHERE appointment_id = ? AND title = ? AND status IN ('open','in_progress') LIMIT 1",
        )
        .bind(appointmentId, `Review completed job ${job.reference}`)
        .first<{ id: string }>()
        .catch(() => null);
      if (existingTask === null) {
        const today = new Intl.DateTimeFormat('en-CA', {
          timeZone: 'America/Chicago',
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        }).format(new Date());
        await db
          .prepare(
            `INSERT INTO admin_tasks
             (id, branch_id, customer_id, appointment_id, title, detail, category, priority, status, due_date, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, 'operations', 'normal', 'open', ?, ?, ?)`,
          )
          .bind(
            `task_${crypto.randomUUID()}`,
            job.branch_id,
            job.customer_id,
            appointmentId,
            `Review completed job ${job.reference}`,
            `Field crew marked the job complete${note ? `: ${note}` : '.'} Review the job file, photos and checklist, then create or confirm the invoice.`,
            today,
            now,
            now,
          )
          .run()
          .catch(() => undefined);
      }
      await audit(db, {
        actorUserId: actor.id,
        action: 'employee.job_completed',
        entityType: 'appointment',
        entityId: appointmentId,
        detail: `${job.reference}${note ? `;note=${note.slice(0, 120)}` : ''}`,
      });
      return json({ ok: true, status: 'completed', completedAt: now, invoiceReady: true });
    }
    if (action === 'request_access_reveal') {
      const token = await requestEmployeeReveal(
        db,
        profile,
        text(body.appointmentId, 140),
        text(body.vaultId, 140),
        context.env,
        context.request,
      );
      return json({ ok: true, ...token });
    }
    if (action === 'reveal_access') {
      const appointmentId = text(body.appointmentId, 140);
      if (!appointmentId) throw new AdminAuthError(400, 'appointment_required');
      await assignedAppointment(db, profile.teamMemberId, appointmentId);
      const result = await consumeRevealToken(
        db,
        { kind: 'employee', profile, appointmentId },
        text(body.token, 200),
        context.env,
        context.request,
      );
      return json({ ok: true, ...result });
    }
    return json({ ok: false, error: 'invalid_action' }, 400);
  } catch (error) {
    return json(
      { ok: false, error: error instanceof AdminAuthError ? error.code : 'employee_job_action_failed' },
      error instanceof AdminAuthError ? error.status : 500,
    );
  }
}

export async function onRequestGet(): Promise<Response> {
  return json({ ok: false, error: 'method_not_allowed' }, 405);
}
