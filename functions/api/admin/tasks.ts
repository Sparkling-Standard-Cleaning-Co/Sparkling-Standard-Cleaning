import { adminDb, type AdminDbEnv } from '../../../src/lib/admin/d1.ts';
import {
  AdminAuthError,
  requireActor,
  requireCsrf,
  type AdminActor,
} from '../../../src/lib/admin/operations.ts';
import {
  countTasks,
  createTask,
  listTasks,
  taskSummary,
  updateTask,
  type TaskListInput,
} from '../../../src/lib/admin/tasks.ts';

interface Env extends AdminDbEnv {}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function canWriteTasks(actor: AdminActor): boolean {
  if (actor.role === 'owner') return true;
  return ['lead.write', 'customer.write', 'finance.write'].some((permission) =>
    actor.permissions.includes(permission),
  );
}

export async function onRequestGet(context: { request: Request; env: Env }): Promise<Response> {
  const db = adminDb(context.env);
  if (!db) return json({ ok: false, error: 'database_not_configured' }, 503);
  try {
    const actor = await requireActor(db, context.request, 'lead.read');
    const url = new URL(context.request.url);
    const input: TaskListInput = {
      status: url.searchParams.get('status') ?? 'active',
      due: url.searchParams.get('due') ?? '',
      customerId: url.searchParams.get('customerId') ?? '',
      leadId: url.searchParams.get('leadId') ?? '',
      appointmentId: url.searchParams.get('appointmentId') ?? '',
      invoiceId: url.searchParams.get('invoiceId') ?? '',
      assigned: url.searchParams.get('assigned') ?? '',
      q: url.searchParams.get('q') ?? '',
      limit: Number(url.searchParams.get('limit') ?? 25),
      offset: Number(url.searchParams.get('offset') ?? 0),
    };
    const [tasks, total, summary] = await Promise.all([
      listTasks(db, actor, input),
      countTasks(db, actor, input),
      taskSummary(db, actor).catch(() => ({ open: 0, overdue: 0, dueToday: 0 })),
    ]);
    return json({ ok: true, tasks, total, summary, canWrite: canWriteTasks(actor) });
  } catch (error) {
    return json(
      { ok: false, error: error instanceof AdminAuthError ? error.code : 'tasks_failed' },
      error instanceof AdminAuthError ? error.status : 500,
    );
  }
}

export async function onRequestPost(context: { request: Request; env: Env }): Promise<Response> {
  const db = adminDb(context.env);
  if (!db) return json({ ok: false, error: 'database_not_configured' }, 503);
  try {
    const actor = await requireActor(db, context.request);
    if (!canWriteTasks(actor)) throw new AdminAuthError(403, 'forbidden');
    requireCsrf(context.request, actor);
    const body = (await context.request.json().catch(() => ({}))) as Record<string, unknown>;
    const action = String(body.action ?? '');
    if (action === 'create') {
      const created = await createTask(db, actor, body);
      return json({ ok: true, task: created });
    }
    const taskId = String(body.taskId ?? '');
    if (action === 'update') {
      await updateTask(db, actor, taskId, body);
      return json({ ok: true });
    }
    if (action === 'complete' || action === 'reopen' || action === 'start') {
      const status = action === 'complete' ? 'completed' : action === 'start' ? 'in_progress' : 'open';
      await updateTask(db, actor, taskId, { status });
      return json({ ok: true, status });
    }
    return json({ ok: false, error: 'invalid_action' }, 400);
  } catch (error) {
    return json(
      { ok: false, error: error instanceof AdminAuthError ? error.code : 'task_update_failed' },
      error instanceof AdminAuthError ? error.status : 500,
    );
  }
}
