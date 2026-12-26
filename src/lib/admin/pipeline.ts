import type { AdminActor } from './operations.ts';
import { AdminAuthError, audit } from './operations.ts';
import type { D1Database } from './d1.ts';
import { bookingConfig } from '../../config/booking.ts';
import { listTasks } from './tasks.ts';

export const PIPELINE_STAGES = [
  'new',
  'contacted',
  'estimate_preparing',
  'estimate_sent',
  'follow_up',
  'won',
  'lost',
  'nurture',
] as const;
export type PipelineStage = (typeof PIPELINE_STAGES)[number];

export const PIPELINE_STAGE_LABELS: Record<PipelineStage, string> = {
  new: 'New inquiry',
  contacted: 'Contacted',
  estimate_preparing: 'Estimate in preparation',
  estimate_sent: 'Estimate sent',
  follow_up: 'Follow-up required',
  won: 'Won',
  lost: 'Lost',
  nurture: 'Nurture',
};

const STAGE_SET = new Set<string>(PIPELINE_STAGES);
const CLOSED_STAGES = new Set<string>(['won', 'lost']);

export interface PipelineListInput {
  stage?: string;
  owner?: string;
  followUp?: string;
  q?: string;
}

function text(value: unknown, max = 500): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function nowIso(): string {
  return new Date().toISOString();
}

function todayKey(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: bookingConfig.timeZone,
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

function scope(actor: AdminActor, column: string): { sql: string; bind: unknown[] } {
  if (actor.role === 'owner') return { sql: '', bind: [] };
  if (actor.branchId) return { sql: ` AND ${column} = ?`, bind: [actor.branchId] };
  return { sql: ' AND 1 = 0', bind: [] };
}

export function normalizePipelineStage(value: unknown): PipelineStage | null {
  const raw = text(value, 40);
  return STAGE_SET.has(raw) ? (raw as PipelineStage) : null;
}

export function pipelineStageForStatus(status: unknown): PipelineStage {
  const raw = text(status, 30);
  if (raw === 'contacted') return 'contacted';
  if (raw === 'quoted') return 'estimate_sent';
  if (raw === 'converted') return 'won';
  if (raw === 'lost') return 'lost';
  if (raw === 'archived') return 'nurture';
  return 'new';
}

export function pipelineStatusForStage(stage: PipelineStage): string {
  if (stage === 'new') return 'new';
  if (stage === 'contacted' || stage === 'nurture') return 'contacted';
  if (stage === 'won') return 'converted';
  if (stage === 'lost') return 'lost';
  return 'quoted';
}

function parsePayload(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'string' || !raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function human(value: unknown): string {
  const raw = String(value ?? '').replaceAll('_', ' ').trim();
  return raw ? raw.charAt(0).toUpperCase() + raw.slice(1) : '';
}

function serviceLabel(requestType: unknown, payload: Record<string, unknown>): string {
  const direct = [
    payload.service_label,
    payload.serviceLabel,
    payload.service_type,
    payload.serviceType,
    payload.service,
    payload.service_code,
  ]
    .map((value) => String(value ?? '').trim())
    .find(Boolean);
  if (direct) return human(direct);
  const type = String(requestType ?? '').trim();
  if (!type) return 'Cleaning inquiry';
  const labels: Record<string, string> = {
    residential_estimate: 'Residential cleaning',
    reservation_request: 'Reservation request',
    commercial_estimate: 'Commercial cleaning',
    church_estimate: 'Church cleaning',
    str_estimate: 'STR turnover',
    contact: 'General inquiry',
  };
  return labels[type] ?? human(type);
}

function numericCents(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const num = typeof value === 'number' ? value : Number(String(value).replace(/[^0-9.-]/g, ''));
  if (!Number.isFinite(num) || num <= 0) return null;
  return Math.round(num * 100);
}

function payloadEstimatedCents(payload: Record<string, unknown>): number | null {
  for (const key of [
    'total_due',
    'verified_price',
    'proposed_total',
    'quoted_price',
    'first_visit_total',
    'total',
    'price',
    'base_price',
  ]) {
    const cents = numericCents(payload[key]);
    if (cents) return cents;
  }
  for (const key of ['estimated_value_cents', 'total_cents', 'quote_total_cents']) {
    const value = Number(payload[key]);
    if (Number.isFinite(value) && value > 0) return Math.round(value);
  }
  return null;
}

export function resolveEstimatedValueCents(
  stored: unknown,
  latestEstimateCents: unknown,
  payload: Record<string, unknown>,
): number | null {
  if (stored !== null && stored !== undefined && stored !== '') {
    const value = Number(stored);
    if (Number.isFinite(value) && value >= 0) return Math.round(value);
  }
  const estimate = Number(latestEstimateCents ?? 0);
  if (Number.isFinite(estimate) && estimate > 0) return Math.round(estimate);
  return payloadEstimatedCents(payload);
}

function pipelineFilters(actor: AdminActor, input: PipelineListInput): { sql: string; bind: unknown[] } {
  const branch = scope(actor, 'l.branch_id');
  const conditions: string[] = ["l.is_test = 0", "l.is_duplicate = 0", "l.status <> 'archived'"];
  const bind: unknown[] = [];
  const stage = text(input.stage, 40);
  if (stage === 'open') {
    conditions.push("l.pipeline_stage NOT IN ('won','lost')");
  } else if (stage && STAGE_SET.has(stage)) {
    conditions.push('l.pipeline_stage = ?');
    bind.push(stage);
  }
  const owner = text(input.owner, 140);
  if (owner === 'unassigned') {
    conditions.push('l.opportunity_owner_admin_user_id IS NULL');
  } else if (owner) {
    conditions.push('l.opportunity_owner_admin_user_id = ?');
    bind.push(owner);
  }
  const followUp = text(input.followUp, 20);
  const today = todayKey();
  if (followUp === 'overdue') {
    conditions.push("l.pipeline_stage NOT IN ('won','lost') AND l.follow_up_at IS NOT NULL AND l.follow_up_at <> '' AND l.follow_up_at < ?");
    bind.push(today);
  } else if (followUp === 'today') {
    conditions.push('l.follow_up_at = ?');
    bind.push(today);
  } else if (followUp === 'week') {
    conditions.push("l.follow_up_at IS NOT NULL AND l.follow_up_at >= ? AND l.follow_up_at <= ?");
    bind.push(today, addDays(today, 7));
  } else if (followUp === 'none') {
    conditions.push("(l.follow_up_at IS NULL OR l.follow_up_at = '')");
  }
  const q = text(input.q, 120).toLowerCase();
  if (q) {
    conditions.push(
      `(instr(lower(COALESCE(l.quote_reference,'')), ?) > 0
        OR instr(lower(COALESCE(l.payload_json,'')), ?) > 0
        OR instr(lower(COALESCE(c.first_name,'') || ' ' || COALESCE(c.last_name,'')), ?) > 0
        OR instr(lower(COALESCE(c.company_name,'')), ?) > 0
        OR instr(lower(COALESCE(p.line1,'') || ' ' || COALESCE(p.city,'')), ?) > 0)`,
    );
    bind.push(q, q, q, q, q);
  }
  return {
    sql: `WHERE ${conditions.join(' AND ')}${branch.sql}`,
    bind: [...bind, ...branch.bind],
  };
}

export async function listPipelineLeads(
  db: D1Database,
  actor: AdminActor,
  input: PipelineListInput = {},
): Promise<Array<Record<string, unknown>>> {
  const filter = pipelineFilters(actor, input);
  const today = todayKey();
  const rows = await db
    .prepare(
      `SELECT l.id, l.branch_id, l.customer_id, l.property_id, l.request_type, l.status,
              l.source, l.quote_reference, l.payload_json, l.created_at, l.updated_at,
              l.pipeline_stage, l.opportunity_owner_admin_user_id, l.next_action, l.follow_up_at,
              l.estimated_value_cents, l.lost_reason, l.last_contact_at, l.pipeline_stage_changed_at,
              c.first_name, c.last_name, c.company_name,
              p.line1, p.city, p.state, p.postal_code,
              u.display_name AS owner_name,
              (SELECT e.id FROM estimates e WHERE e.customer_id = l.customer_id ORDER BY e.created_at DESC LIMIT 1) AS latest_estimate_id,
              (SELECT e.quote_reference FROM estimates e WHERE e.customer_id = l.customer_id ORDER BY e.created_at DESC LIMIT 1) AS latest_estimate_reference,
              (SELECT e.total_cents FROM estimates e WHERE e.customer_id = l.customer_id ORDER BY e.created_at DESC LIMIT 1) AS latest_estimate_total_cents,
              (SELECT e.status FROM estimates e WHERE e.customer_id = l.customer_id ORDER BY e.created_at DESC LIMIT 1) AS latest_estimate_status,
              (SELECT MAX(comm.created_at) FROM communications comm WHERE comm.customer_id = l.customer_id) AS last_communication_at,
              (SELECT COUNT(*) FROM admin_tasks t WHERE t.lead_id = l.id AND t.status IN ('open','in_progress')) AS open_task_count,
              (SELECT MIN(t.due_date) FROM admin_tasks t WHERE t.lead_id = l.id AND t.status IN ('open','in_progress') AND t.due_date IS NOT NULL AND t.due_date <> '') AS next_task_due
       FROM leads l
       LEFT JOIN customers c ON c.id = l.customer_id
       LEFT JOIN properties p ON p.id = l.property_id
       LEFT JOIN admin_users u ON u.id = l.opportunity_owner_admin_user_id
       ${filter.sql}
       ORDER BY
         CASE WHEN l.follow_up_at IS NOT NULL AND l.follow_up_at <> '' THEN 0 ELSE 1 END,
         l.follow_up_at ASC,
         l.updated_at DESC
       LIMIT 300`,
    )
    .bind(...filter.bind)
    .all<Record<string, unknown>>();
  return (rows.results ?? []).map((row) => {
    const payload = parsePayload(row.payload_json);
    const stage = (normalizePipelineStage(row.pipeline_stage) ?? pipelineStageForStatus(row.status)) as PipelineStage;
    const estimatedValueCents = resolveEstimatedValueCents(
      row.estimated_value_cents,
      row.latest_estimate_total_cents,
      payload,
    );
    const lastContactAt = String(row.last_contact_at ?? '') || String(row.last_communication_at ?? '') || null;
    const followUpAt = String(row.follow_up_at ?? '') || null;
    const overdue =
      followUpAt !== null &&
      !CLOSED_STAGES.has(stage) &&
      followUpAt < today;
    return {
      id: row.id,
      branch_id: row.branch_id,
      customer_id: row.customer_id,
      property_id: row.property_id,
      request_type: row.request_type,
      status: row.status,
      source: row.source,
      quote_reference: row.quote_reference,
      created_at: row.created_at,
      updated_at: row.updated_at,
      pipeline_stage: stage,
      stage_label: PIPELINE_STAGE_LABELS[stage],
      owner_admin_user_id: row.opportunity_owner_admin_user_id ?? null,
      owner_name: row.owner_name ?? null,
      next_action: row.next_action ?? '',
      follow_up_at: followUpAt,
      follow_up_overdue: overdue,
      estimated_value_cents: estimatedValueCents,
      lost_reason: row.lost_reason ?? '',
      last_contact_at: lastContactAt,
      last_communication_at: row.last_communication_at ?? null,
      pipeline_stage_changed_at: row.pipeline_stage_changed_at ?? null,
      service_label: serviceLabel(row.request_type, payload),
      customer_name:
        [row.first_name, row.last_name].filter(Boolean).join(' ').trim() ||
        String(row.company_name ?? '').trim() ||
        '',
      property_address: [row.line1, row.city, row.state, row.postal_code].filter(Boolean).join(', '),
      latest_estimate_id: row.latest_estimate_id ?? null,
      latest_estimate_reference: row.latest_estimate_reference ?? null,
      latest_estimate_total_cents: row.latest_estimate_total_cents ?? null,
      latest_estimate_status: row.latest_estimate_status ?? null,
      open_task_count: Number(row.open_task_count ?? 0),
      next_task_due: row.next_task_due ?? null,
    };
  });
}

export async function pipelineSummary(leads: Array<Record<string, unknown>>): Promise<Record<string, unknown>> {
  const byStage: Record<string, { count: number; valueCents: number }> = {};
  for (const stage of PIPELINE_STAGES) byStage[stage] = { count: 0, valueCents: 0 };
  let openCount = 0;
  let openValueCents = 0;
  let overdueFollowUps = 0;
  let unassigned = 0;
  for (const lead of leads) {
    const stage = String(lead.pipeline_stage ?? 'new');
    const value = Number(lead.estimated_value_cents ?? 0) || 0;
    byStage[stage] ??= { count: 0, valueCents: 0 };
    byStage[stage].count += 1;
    byStage[stage].valueCents += value;
    if (!CLOSED_STAGES.has(stage)) {
      openCount += 1;
      openValueCents += value;
      if (!lead.owner_admin_user_id) unassigned += 1;
      if (lead.follow_up_overdue === true) overdueFollowUps += 1;
    }
  }
  return { total: leads.length, openCount, openValueCents, overdueFollowUps, unassigned, byStage };
}

export async function listPipelineOwners(db: D1Database, actor: AdminActor): Promise<Array<Record<string, unknown>>> {
  const branch = scope(actor, 'u.branch_id');
  const rows = await db
    .prepare(
      `SELECT u.id, u.display_name, u.role_id, u.branch_id
       FROM admin_users u
       WHERE u.status = 'active'${branch.sql}
       ORDER BY u.display_name`,
    )
    .bind(...branch.bind)
    .all<Record<string, unknown>>()
    .catch(() => ({ results: [] as Array<Record<string, unknown>> }));
  return rows.results ?? [];
}

async function scopedLead(
  db: D1Database,
  actor: AdminActor,
  leadId: string,
): Promise<Record<string, unknown>> {
  const branch = scope(actor, 'l.branch_id');
  const lead = await db
    .prepare(
      `SELECT l.*, c.first_name, c.last_name, c.company_name
       FROM leads l LEFT JOIN customers c ON c.id = l.customer_id
       WHERE l.id = ?${branch.sql} LIMIT 1`,
    )
    .bind(leadId, ...branch.bind)
    .first<Record<string, unknown>>();
  if (!lead) throw new AdminAuthError(404, 'lead_not_found');
  return lead;
}

export async function getPipelineDetail(
  db: D1Database,
  actor: AdminActor,
  leadId: string,
): Promise<Record<string, unknown>> {
  const lead = await scopedLead(db, actor, leadId);
  const [history, tasks, estimates, communications, appointments] = await Promise.all([
    db
      .prepare(
        `SELECT h.id, h.from_stage, h.to_stage, h.note, h.lost_reason, h.created_at,
                u.display_name AS changed_by_name
         FROM lead_stage_history h LEFT JOIN admin_users u ON u.id = h.changed_by_admin_user_id
         WHERE h.lead_id = ? ORDER BY h.created_at DESC LIMIT 50`,
      )
      .bind(leadId)
      .all<Record<string, unknown>>()
      .catch(() => ({ results: [] as Array<Record<string, unknown>> })),
    listTasks(db, actor, { leadId, status: 'all', limit: 20 }).catch(() => []),
    lead.customer_id
      ? db
          .prepare(
            'SELECT id, quote_reference, status, total_cents, created_at FROM estimates WHERE customer_id = ? ORDER BY created_at DESC LIMIT 10',
          )
          .bind(String(lead.customer_id))
          .all<Record<string, unknown>>()
          .catch(() => ({ results: [] as Array<Record<string, unknown>> }))
      : Promise.resolve({ results: [] as Array<Record<string, unknown>> }),
    lead.customer_id
      ? db
          .prepare(
            `SELECT id, channel, direction, status, subject, template, created_at
             FROM communications WHERE customer_id = ? ORDER BY created_at DESC LIMIT 20`,
          )
          .bind(String(lead.customer_id))
          .all<Record<string, unknown>>()
          .catch(() => ({ results: [] as Array<Record<string, unknown>> }))
      : Promise.resolve({ results: [] as Array<Record<string, unknown>> }),
    lead.customer_id
      ? db
          .prepare(
            `SELECT a.id, a.reference, a.status, a.start_at, a.end_at, a.branch_id
             FROM appointments a WHERE a.customer_id = ? ORDER BY a.start_at DESC LIMIT 10`,
          )
          .bind(String(lead.customer_id))
          .all<Record<string, unknown>>()
          .catch(() => ({ results: [] as Array<Record<string, unknown>> }))
      : Promise.resolve({ results: [] as Array<Record<string, unknown>> }),
  ]);
  const payload = parsePayload(lead.payload_json);
  return {
    lead: {
      ...lead,
      payload,
      pipeline_stage: normalizePipelineStage(lead.pipeline_stage) ?? pipelineStageForStatus(lead.status),
      estimated_value_cents: resolveEstimatedValueCents(
        lead.estimated_value_cents,
        null,
        payload,
      ),
      service_label: serviceLabel(lead.request_type, payload),
    },
    history: history.results ?? [],
    tasks,
    estimates: estimates.results ?? [],
    communications: communications.results ?? [],
    appointments: appointments.results ?? [],
  };
}

async function verifyOwner(db: D1Database, value: unknown): Promise<string | null> {
  const id = text(value, 140);
  if (!id) return null;
  const row = await db
    .prepare("SELECT id FROM admin_users WHERE id = ? AND status = 'active' LIMIT 1")
    .bind(id)
    .first<{ id: string }>();
  if (!row) throw new AdminAuthError(400, 'owner_invalid');
  return row.id;
}

function optionalDate(value: unknown, field: string): string | null {
  const raw = text(value, 32);
  if (!raw) return null;
  const day = raw.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new AdminAuthError(400, `${field}_invalid`);
  const parsed = Date.parse(`${day}T12:00:00Z`);
  if (!Number.isFinite(parsed) || new Date(parsed).toISOString().slice(0, 10) !== day) {
    throw new AdminAuthError(400, `${field}_invalid`);
  }
  return day;
}

export async function updateLeadPipelineStage(
  db: D1Database,
  actor: AdminActor,
  input: { leadId?: unknown; stage?: unknown; note?: unknown; lostReason?: unknown },
): Promise<Record<string, unknown>> {
  const leadId = text(input.leadId, 140);
  if (!leadId) throw new AdminAuthError(400, 'lead_required');
  const stage = normalizePipelineStage(input.stage);
  if (!stage) throw new AdminAuthError(400, 'pipeline_stage_invalid');
  const lead = await scopedLead(db, actor, leadId);
  const fromStage =
    (normalizePipelineStage(lead.pipeline_stage) ?? pipelineStageForStatus(lead.status)) as PipelineStage;
  const note = text(input.note, 2000);
  const lostReason = text(input.lostReason, 1000);
  if (stage === 'lost' && !lostReason) throw new AdminAuthError(400, 'lost_reason_required');
  const now = nowIso();
  const nextStatus = pipelineStatusForStage(stage);
  const contactNow = ['contacted', 'estimate_preparing', 'estimate_sent', 'follow_up', 'won'].includes(stage);
  await db
    .prepare(
      `UPDATE leads SET
         pipeline_stage = ?,
         status = ?,
         lost_reason = ?,
         pipeline_stage_changed_at = ?,
         last_contact_at = CASE WHEN ? = 1 THEN ? ELSE last_contact_at END,
         updated_at = ?
       WHERE id = ?`,
    )
    .bind(stage, nextStatus, stage === 'lost' ? lostReason : '', now, contactNow ? 1 : 0, now, now, leadId)
    .run();
  if (fromStage !== stage || note || lostReason) {
    await db
      .prepare(
        `INSERT INTO lead_stage_history
         (id, lead_id, from_stage, to_stage, note, lost_reason, changed_by_admin_user_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        `lsh_${crypto.randomUUID()}`,
        leadId,
        fromStage,
        stage,
        note,
        stage === 'lost' ? lostReason : '',
        actor.id,
        now,
      )
      .run();
  }
  await audit(db, {
    actorUserId: actor.id,
    action: 'lead.stage_changed',
    entityType: 'lead',
    entityId: leadId,
    detail: `${fromStage}->${stage}${stage === 'lost' ? ';lost_reason_recorded' : ''}`,
  });
  return { fromStage, stage, status: nextStatus };
}

export async function updateLeadPipelineDetails(
  db: D1Database,
  actor: AdminActor,
  input: Record<string, unknown>,
): Promise<void> {
  const leadId = text(input.leadId, 140);
  if (!leadId) throw new AdminAuthError(400, 'lead_required');
  const existing = await scopedLead(db, actor, leadId);
  const has = (key: string): boolean => Object.prototype.hasOwnProperty.call(input, key);
  const fields: string[] = [];
  const bind: unknown[] = [];
  if (has('ownerAdminUserId')) {
    const ownerId = await verifyOwner(db, input.ownerAdminUserId);
    if (ownerId) {
      const owner = await db
        .prepare('SELECT branch_id FROM admin_users WHERE id = ? LIMIT 1')
        .bind(ownerId)
        .first<{ branch_id: string | null }>();
      const leadBranch = text(existing.branch_id, 80);
      if (owner?.branch_id && leadBranch && owner.branch_id !== leadBranch) {
        throw new AdminAuthError(400, 'assignee_branch_mismatch');
      }
    }
    fields.push('opportunity_owner_admin_user_id = ?');
    bind.push(ownerId);
  }
  if (has('nextAction')) {
    fields.push('next_action = ?');
    bind.push(text(input.nextAction, 500));
  }
  if (has('followUpAt')) {
    fields.push('follow_up_at = ?');
    bind.push(optionalDate(input.followUpAt, 'follow_up'));
  }
  if (has('estimatedValueCents')) {
    const rawValue = input.estimatedValueCents;
    if (rawValue === null || rawValue === undefined || rawValue === '') {
      fields.push('estimated_value_cents = NULL');
    } else {
      const cents = Math.round(Number(rawValue));
      if (!Number.isFinite(cents) || cents < 0) throw new AdminAuthError(400, 'estimated_value_invalid');
      fields.push('estimated_value_cents = ?');
      bind.push(cents);
    }
  }
  if (has('lostReason')) {
    fields.push('lost_reason = ?');
    bind.push(text(input.lostReason, 1000));
  }
  if (fields.length === 0) return;
  fields.push('updated_at = ?');
  bind.push(nowIso());
  await db
    .prepare(`UPDATE leads SET ${fields.join(', ')} WHERE id = ?`)
    .bind(...bind, leadId)
    .run();
  await audit(db, {
    actorUserId: actor.id,
    action: 'lead.pipeline_updated',
    entityType: 'lead',
    entityId: leadId,
    detail: `fields=${fields.length - 1}`,
  });
}

export async function logLeadContact(
  db: D1Database,
  actor: AdminActor,
  input: { leadId?: unknown; note?: unknown },
): Promise<void> {
  const leadId = text(input.leadId, 140);
  if (!leadId) throw new AdminAuthError(400, 'lead_required');
  const lead = await scopedLead(db, actor, leadId);
  const stage =
    (normalizePipelineStage(lead.pipeline_stage) ?? pipelineStageForStatus(lead.status)) as PipelineStage;
  const note = text(input.note, 2000);
  const now = nowIso();
  await db
    .prepare('UPDATE leads SET last_contact_at = ?, updated_at = ? WHERE id = ?')
    .bind(now, now, leadId)
    .run();
  await db
    .prepare(
      `INSERT INTO lead_stage_history
       (id, lead_id, from_stage, to_stage, note, lost_reason, changed_by_admin_user_id, created_at)
       VALUES (?, ?, ?, ?, ?, '', ?, ?)`,
    )
    .bind(`lsh_${crypto.randomUUID()}`, leadId, stage, stage, note || 'Contact logged', actor.id, now)
    .run();
  await audit(db, {
    actorUserId: actor.id,
    action: 'lead.contact_logged',
    entityType: 'lead',
    entityId: leadId,
    detail: note ? 'note_recorded' : 'contact_logged',
  });
}
