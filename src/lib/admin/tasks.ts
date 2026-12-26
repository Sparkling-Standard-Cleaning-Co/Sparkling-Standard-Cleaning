import type { AdminActor } from './operations.ts';
import { AdminAuthError, audit } from './operations.ts';
import type { D1Database } from './d1.ts';
import { bookingConfig } from '../../config/booking.ts';

export const TASK_STATUSES = ['open', 'in_progress', 'completed', 'cancelled'] as const;
export const TASK_CATEGORIES = [
  'follow_up',
  'customer',
  'sales',
  'scheduling',
  'billing',
  'documents',
  'operations',
  'other',
] as const;
export const TASK_PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;

type TaskStatus = (typeof TASK_STATUSES)[number];
type TaskCategory = (typeof TASK_CATEGORIES)[number];
type TaskPriority = (typeof TASK_PRIORITIES)[number];

const STATUS_SET = new Set<string>(TASK_STATUSES);
const CATEGORY_SET = new Set<string>(TASK_CATEGORIES);
const PRIORITY_SET = new Set<string>(TASK_PRIORITIES);

export interface TaskListInput {
  status?: string;
  due?: string;
  customerId?: string;
  leadId?: string;
  appointmentId?: string;
  invoiceId?: string;
  assigned?: string;
  q?: string;
  limit?: number;
  offset?: number;
}

function nowIso(): string {
  return new Date().toISOString();
}

function text(value: unknown, max = 500): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function has(input: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(input, key);
}

function scope(actor: AdminActor, column: string): { sql: string; bind: unknown[] } {
  if (actor.role === 'owner') return { sql: '', bind: [] };
  if (actor.branchId) return { sql: ` AND ${column} = ?`, bind: [actor.branchId] };
  return { sql: ' AND 1 = 0', bind: [] };
}

export function taskToday(timeZone: string = bookingConfig.timeZone): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function addDays(day: string, days: number): string {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function optionalDueDate(value: unknown): string | null {
  const raw = text(value, 32);
  if (!raw) return null;
  const day = raw.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new AdminAuthError(400, 'due_date_invalid');
  const parsed = Date.parse(`${day}T12:00:00Z`);
  if (!Number.isFinite(parsed) || new Date(parsed).toISOString().slice(0, 10) !== day) {
    throw new AdminAuthError(400, 'due_date_invalid');
  }
  return day;
}

export function taskPageBounds(input: TaskListInput): { limit: number; offset: number } {
  const limit = Math.min(Math.max(Number(input.limit) || 25, 1), 100);
  const offset = Math.max(Number(input.offset) || 0, 0);
  return { limit, offset };
}

function taskFilters(actor: AdminActor, input: TaskListInput): { sql: string; bind: unknown[] } {
  const branch = scope(actor, 't.branch_id');
  const conditions: string[] = [];
  const bind: unknown[] = [];

  const statusRaw = text(input.status, 24).toLowerCase() || 'active';
  if (statusRaw === 'active') conditions.push("t.status IN ('open','in_progress')");
  else if (statusRaw === 'all') {
    // No status restriction.
  } else if (STATUS_SET.has(statusRaw)) {
    conditions.push('t.status = ?');
    bind.push(statusRaw);
  } else {
    conditions.push("t.status IN ('open','in_progress')");
  }

  const due = text(input.due, 24).toLowerCase();
  const today = taskToday();
  if (due === 'overdue') {
    conditions.push("t.status IN ('open','in_progress') AND t.due_date IS NOT NULL AND t.due_date <> '' AND t.due_date < ?");
    bind.push(today);
  } else if (due === 'today') {
    conditions.push('t.due_date = ?');
    bind.push(today);
  } else if (due === 'upcoming') {
    conditions.push('t.due_date IS NOT NULL AND t.due_date >= ?');
    bind.push(today);
  } else if (due === 'week') {
    conditions.push('t.due_date IS NOT NULL AND t.due_date >= ? AND t.due_date <= ?');
    bind.push(today, addDays(today, 7));
  } else if (due === 'none') {
    conditions.push('t.due_date IS NULL');
  }

  const linked: Array<[keyof TaskListInput, string]> = [
    ['customerId', 't.customer_id'],
    ['leadId', 't.lead_id'],
    ['appointmentId', 't.appointment_id'],
    ['invoiceId', 't.invoice_id'],
    ['assigned', 't.assigned_admin_user_id'],
  ];
  for (const [key, column] of linked) {
    const value = text(input[key], 140);
    if (value) {
      conditions.push(`${column} = ?`);
      bind.push(value);
    }
  }

  const q = text(input.q, 120).toLowerCase();
  if (q) {
    conditions.push('(instr(lower(t.title), ?) > 0 OR instr(lower(t.detail), ?) > 0)');
    bind.push(q, q);
  }

  const where = `WHERE 1 = 1 ${branch.sql}${conditions.length ? ` AND ${conditions.join(' AND ')}` : ''}`;
  return { sql: where, bind: [...branch.bind, ...bind] };
}

export async function listTasks(
  db: D1Database,
  actor: AdminActor,
  input: TaskListInput = {},
): Promise<Array<Record<string, unknown>>> {
  const bounds = taskPageBounds(input);
  const filter = taskFilters(actor, input);
  const result = await db
    .prepare(
      `SELECT t.*,
              c.first_name, c.last_name, c.company_name,
              l.quote_reference, l.request_type AS lead_request_type, l.status AS lead_status,
              u.display_name AS assigned_name,
              cu.display_name AS created_by_name
       FROM admin_tasks t
       LEFT JOIN customers c ON c.id = t.customer_id
       LEFT JOIN leads l ON l.id = t.lead_id
       LEFT JOIN admin_users u ON u.id = t.assigned_admin_user_id
       LEFT JOIN admin_users cu ON cu.id = t.created_by_admin_user_id
       ${filter.sql}
       ORDER BY
         CASE t.status WHEN 'open' THEN 0 WHEN 'in_progress' THEN 0 ELSE 1 END,
         CASE WHEN t.due_date IS NULL OR t.due_date = '' THEN 1 ELSE 0 END,
         t.due_date ASC,
         CASE t.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END,
         t.created_at DESC
       LIMIT ? OFFSET ?`,
    )
    .bind(...filter.bind, bounds.limit, bounds.offset)
    .all<Record<string, unknown>>();
  return result.results ?? [];
}

export async function countTasks(
  db: D1Database,
  actor: AdminActor,
  input: TaskListInput = {},
): Promise<number> {
  const filter = taskFilters(actor, input);
  const row = await db
    .prepare(`SELECT COUNT(*) AS count FROM admin_tasks t ${filter.sql}`)
    .bind(...filter.bind)
    .first<{ count: number }>();
  return Number(row?.count ?? 0);
}

export async function taskSummary(
  db: D1Database,
  actor: AdminActor,
): Promise<{ open: number; overdue: number; dueToday: number }> {
  const branch = scope(actor, 't.branch_id');
  const today = taskToday();
  const row = await db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN t.status IN ('open','in_progress') THEN 1 ELSE 0 END), 0) AS open,
         COALESCE(SUM(CASE WHEN t.status IN ('open','in_progress') AND t.due_date IS NOT NULL AND t.due_date <> '' AND t.due_date < ? THEN 1 ELSE 0 END), 0) AS overdue,
         COALESCE(SUM(CASE WHEN t.status IN ('open','in_progress') AND t.due_date = ? THEN 1 ELSE 0 END), 0) AS due_today
       FROM admin_tasks t WHERE 1 = 1 ${branch.sql}`,
    )
    .bind(today, today, ...branch.bind)
    .first<{ open: number; overdue: number; due_today: number }>()
    .catch(() => null);
  return {
    open: Number(row?.open ?? 0),
    overdue: Number(row?.overdue ?? 0),
    dueToday: Number(row?.due_today ?? 0),
  };
}

async function verifyAssignee(db: D1Database, value: unknown): Promise<string | null> {
  const id = text(value, 140);
  if (!id) return null;
  const row = await db
    .prepare("SELECT id FROM admin_users WHERE id = ? AND status = 'active' LIMIT 1")
    .bind(id)
    .first<{ id: string }>();
  if (!row) throw new AdminAuthError(400, 'assignee_invalid');
  return row.id;
}

async function resolveLinkedBranch(
  db: D1Database,
  actor: AdminActor,
  input: Record<string, unknown>,
): Promise<string | null> {
  let branchId: string | null = null;
  const customerId = text(input.customerId, 140);
  if (customerId) {
    const row = await db
      .prepare("SELECT id, primary_branch_id FROM customers WHERE id = ? AND source <> 'financial_system' LIMIT 1")
      .bind(customerId)
      .first<{ id: string; primary_branch_id: string | null }>();
    if (!row) throw new AdminAuthError(400, 'customer_invalid');
    branchId = row.primary_branch_id ?? null;
  }
  const leadId = text(input.leadId, 140);
  if (leadId) {
    const row = await db
      .prepare('SELECT id, branch_id FROM leads WHERE id = ? LIMIT 1')
      .bind(leadId)
      .first<{ id: string; branch_id: string | null }>();
    if (!row) throw new AdminAuthError(400, 'lead_invalid');
    branchId = branchId ?? row.branch_id ?? null;
  }
  const appointmentId = text(input.appointmentId, 140);
  if (appointmentId) {
    const row = await db
      .prepare('SELECT id, branch_id FROM appointments WHERE id = ? LIMIT 1')
      .bind(appointmentId)
      .first<{ id: string; branch_id: string | null }>();
    if (!row) throw new AdminAuthError(400, 'appointment_invalid');
    branchId = branchId ?? row.branch_id ?? null;
  }
  const invoiceId = text(input.invoiceId, 140);
  if (invoiceId) {
    const row = await db
      .prepare('SELECT id, branch_id FROM invoices WHERE id = ? LIMIT 1')
      .bind(invoiceId)
      .first<{ id: string; branch_id: string | null }>();
    if (!row) throw new AdminAuthError(400, 'invoice_invalid');
    branchId = branchId ?? row.branch_id ?? null;
  }
  if (actor.role !== 'owner') {
    if (!actor.branchId) throw new AdminAuthError(403, 'forbidden');
    if (branchId && branchId !== actor.branchId) throw new AdminAuthError(403, 'forbidden');
    return branchId ?? actor.branchId;
  }
  if (!branchId) {
    const requested = text(input.branchId, 80);
    if (requested) {
      const row = await db
        .prepare('SELECT id FROM branches WHERE id = ? LIMIT 1')
        .bind(requested)
        .first<{ id: string }>();
      if (!row) throw new AdminAuthError(400, 'branch_invalid');
      branchId = row.id;
    }
  }
  return branchId;
}

export async function createTask(
  db: D1Database,
  actor: AdminActor,
  input: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const title = text(input.title, 200);
  if (!title) throw new AdminAuthError(400, 'task_title_required');
  const detail = text(input.detail, 4000);
  const categoryRaw = text(input.category, 30) || 'follow_up';
  const category: TaskCategory = CATEGORY_SET.has(categoryRaw) ? (categoryRaw as TaskCategory) : 'follow_up';
  const priorityRaw = text(input.priority, 20) || 'normal';
  const priority: TaskPriority = PRIORITY_SET.has(priorityRaw) ? (priorityRaw as TaskPriority) : 'normal';
  const dueDate = optionalDueDate(input.dueDate);
  const assigned = await verifyAssignee(db, input.assignedAdminUserId);
  const branchId = await resolveLinkedBranch(db, actor, input);
  const id = `task_${crypto.randomUUID()}`;
  const now = nowIso();
  await db
    .prepare(
      `INSERT INTO admin_tasks
       (id, branch_id, customer_id, lead_id, appointment_id, invoice_id, title, detail,
        category, priority, status, due_date, assigned_admin_user_id, created_by_admin_user_id,
        created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      branchId,
      text(input.customerId, 140) || null,
      text(input.leadId, 140) || null,
      text(input.appointmentId, 140) || null,
      text(input.invoiceId, 140) || null,
      title,
      detail,
      category,
      priority,
      dueDate,
      assigned,
      actor.id,
      now,
      now,
    )
    .run();
  await audit(db, {
    actorUserId: actor.id,
    action: 'task.created',
    entityType: 'task',
    entityId: id,
    detail: `${category};${priority};${dueDate ?? 'no_due_date'}`,
  });
  return {
    id,
    branchId,
    title,
    detail,
    category,
    priority,
    status: 'open',
    dueDate,
    assignedAdminUserId: assigned,
    createdAt: now,
  };
}

export async function updateTask(
  db: D1Database,
  actor: AdminActor,
  taskId: string,
  input: Record<string, unknown>,
): Promise<void> {
  const id = text(taskId, 140);
  if (!id) throw new AdminAuthError(400, 'task_required');
  const taskScope = scope(actor, 't.branch_id');
  const existing = await db
    .prepare(`SELECT * FROM admin_tasks t WHERE t.id = ? ${taskScope.sql} LIMIT 1`)
    .bind(id, ...taskScope.bind)
    .first<Record<string, unknown>>();
  if (!existing) throw new AdminAuthError(404, 'task_not_found');

  const fields: string[] = [];
  const bind: unknown[] = [];
  if (has(input, 'title')) {
    const title = text(input.title, 200);
    if (!title) throw new AdminAuthError(400, 'task_title_required');
    fields.push('title = ?');
    bind.push(title);
  }
  if (has(input, 'detail')) {
    fields.push('detail = ?');
    bind.push(text(input.detail, 4000));
  }
  if (has(input, 'category')) {
    const category = text(input.category, 30);
    if (!CATEGORY_SET.has(category)) throw new AdminAuthError(400, 'task_category_invalid');
    fields.push('category = ?');
    bind.push(category);
  }
  if (has(input, 'priority')) {
    const priority = text(input.priority, 20);
    if (!PRIORITY_SET.has(priority)) throw new AdminAuthError(400, 'task_priority_invalid');
    fields.push('priority = ?');
    bind.push(priority);
  }
  if (has(input, 'dueDate')) {
    fields.push('due_date = ?');
    bind.push(optionalDueDate(input.dueDate));
  }
  if (has(input, 'assignedAdminUserId')) {
    fields.push('assigned_admin_user_id = ?');
    bind.push(await verifyAssignee(db, input.assignedAdminUserId));
  }
  if (has(input, 'status')) {
    const status = text(input.status, 24) as TaskStatus;
    if (!STATUS_SET.has(status)) throw new AdminAuthError(400, 'task_status_invalid');
    fields.push('status = ?');
    bind.push(status);
    if (status === 'completed') {
      fields.push('completed_at = ?', 'completed_by_admin_user_id = ?');
      bind.push(nowIso(), actor.id);
    } else {
      fields.push('completed_at = NULL', 'completed_by_admin_user_id = NULL');
    }
  }
  if (fields.length === 0) return;
  fields.push('updated_at = ?');
  bind.push(nowIso());
  await db
    .prepare(`UPDATE admin_tasks SET ${fields.join(', ')} WHERE id = ?`)
    .bind(...bind, id)
    .run();
  await audit(db, {
    actorUserId: actor.id,
    action: 'task.updated',
    entityType: 'task',
    entityId: id,
    detail: has(input, 'status') ? `status=${text(input.status, 24)}` : 'updated',
  });
}
