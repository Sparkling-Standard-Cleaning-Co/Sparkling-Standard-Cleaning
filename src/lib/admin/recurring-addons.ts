import type { D1Database } from './d1.ts';
import type { AdminActor } from './operations.ts';
import { AdminAuthError, audit } from './operations.ts';

export type AddonTaxTreatment = 'unresolved' | 'taxable' | 'exempt';

export interface RecurringPlanAddonRow extends Record<string, unknown> {
  id: string;
  plan_id: string;
  service_code: string;
  name: string;
  quantity: number;
  unit_price_cents: number;
  duration_minutes: number;
  tax_treatment: AddonTaxTreatment;
  active: number;
  replaced_addon_id: string | null;
  created_by_admin_user_id: string | null;
  created_at: string;
  updated_at: string;
  removed_at: string | null;
}

interface ScopedPlanRow extends Record<string, unknown> {
  id: string;
  customer_id: string;
  property_id: string;
  branch_id: string | null;
  service_code: string | null;
  frequency: string;
  status: string;
  ongoing_price_cents: number;
  duration_minutes: number | null;
  first_duration_minutes: number | null;
}

function text(value: unknown, max = 200): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function integer(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isInteger(parsed) ? parsed : null;
}

function scope(actor: AdminActor, column: string): { sql: string; bind: unknown[] } {
  if (actor.role === 'owner') return { sql: '', bind: [] };
  if (actor.branchId) return { sql: ` AND ${column} = ?`, bind: [actor.branchId] };
  return { sql: ' AND 1 = 0', bind: [] };
}

function normalizeTaxTreatment(value: unknown): AddonTaxTreatment {
  return value === 'taxable' || value === 'exempt' ? value : 'unresolved';
}

export function addonTotalCents(addons: ReadonlyArray<Record<string, unknown>>): number {
  return addons.reduce((total, addon) => {
    if (Number(addon.active ?? 1) !== 1) return total;
    return total + Math.max(0, Number(addon.quantity) || 0) * Math.max(0, Number(addon.unit_price_cents) || 0);
  }, 0);
}

export function addonTotalDurationMinutes(addons: ReadonlyArray<Record<string, unknown>>): number {
  return addons.reduce((total, addon) => {
    if (Number(addon.active ?? 1) !== 1) return total;
    return total + Math.max(0, Number(addon.quantity) || 0) * Math.max(0, Number(addon.duration_minutes) || 0);
  }, 0);
}

export async function listRecurringPlanAddons(
  db: D1Database,
  planId: string,
  options: { includeRemoved?: boolean } = {},
): Promise<RecurringPlanAddonRow[]> {
  const result = await db
    .prepare(
      `SELECT * FROM recurring_plan_addons
       WHERE plan_id = ? ${options.includeRemoved ? '' : 'AND active = 1'}
       ORDER BY active DESC, created_at ASC, id ASC`,
    )
    .bind(planId)
    .all<RecurringPlanAddonRow>();
  return result.results ?? [];
}

export async function listRecurringAddonsForPlans(
  db: D1Database,
  planIds: ReadonlyArray<string>,
): Promise<Map<string, RecurringPlanAddonRow[]>> {
  const grouped = new Map<string, RecurringPlanAddonRow[]>();
  const ids = [...new Set(planIds.filter(Boolean))].slice(0, 200);
  if (ids.length === 0) return grouped;
  const placeholders = ids.map(() => '?').join(', ');
  const result = await db
    .prepare(
      `SELECT * FROM recurring_plan_addons
       WHERE active = 1 AND plan_id IN (${placeholders})
       ORDER BY created_at ASC, id ASC`,
    )
    .bind(...ids)
    .all<RecurringPlanAddonRow>();
  for (const row of result.results ?? []) {
    const list = grouped.get(row.plan_id) ?? [];
    list.push(row);
    grouped.set(row.plan_id, list);
  }
  return grouped;
}

async function scopedPlan(
  db: D1Database,
  actor: AdminActor,
  planId: string,
): Promise<ScopedPlanRow> {
  const branch = scope(actor, 'r.branch_id');
  const plan = await db
    .prepare(
      `SELECT r.id, r.customer_id, r.property_id, r.branch_id, r.service_code, r.frequency,
              r.status, r.ongoing_price_cents, r.duration_minutes, r.first_duration_minutes
       FROM recurring_plans r WHERE r.id = ? ${branch.sql} LIMIT 1`,
    )
    .bind(planId, ...branch.bind)
    .first<ScopedPlanRow>();
  if (!plan) throw new AdminAuthError(404, 'recurring_not_found');
  if (!['active', 'paused'].includes(plan.status)) {
    throw new AdminAuthError(409, 'recurring_plan_not_editable');
  }
  return plan;
}

function validateInput(
  input: Record<string, unknown>,
  plan: ScopedPlanRow,
  otherAddonDurationMinutes: number,
): {
  serviceCode: string;
  name: string;
  quantity: number;
  unitPriceCents: number;
  durationMinutes: number;
  taxTreatment: AddonTaxTreatment;
} {
  const name = text(input.name, 160);
  if (name.length < 2) throw new AdminAuthError(400, 'recurring_addon_name_required');
  const serviceCode = text(input.serviceCode, 80).toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
  const quantity = integer(input.quantity ?? 1);
  if (quantity === null || quantity < 1 || quantity > 20) {
    throw new AdminAuthError(400, 'recurring_addon_quantity_invalid');
  }
  const unitPriceCents = integer(input.unitPriceCents);
  if (unitPriceCents === null || unitPriceCents < 0 || unitPriceCents > 10_000_000) {
    throw new AdminAuthError(400, 'recurring_addon_price_invalid');
  }
  const durationMinutes = integer(input.durationMinutes ?? 0);
  if (durationMinutes === null || durationMinutes < 0 || durationMinutes > 600) {
    throw new AdminAuthError(400, 'recurring_addon_duration_invalid');
  }
  const baseDuration = Math.max(30, Number(plan.duration_minutes) || 120);
  const firstDuration = Math.max(30, Number(plan.first_duration_minutes) || baseDuration);
  const totalAddonDuration = otherAddonDurationMinutes + quantity * durationMinutes;
  if (Math.max(baseDuration, firstDuration) + totalAddonDuration > 600) {
    throw new AdminAuthError(400, 'recurring_addon_duration_exceeded');
  }
  const taxTreatment = normalizeTaxTreatment(input.taxTreatment);
  return { serviceCode, name, quantity, unitPriceCents, durationMinutes, taxTreatment };
}

export async function addRecurringPlanAddon(
  db: D1Database,
  actor: AdminActor,
  input: Record<string, unknown>,
): Promise<{ addon: RecurringPlanAddonRow; planId: string; totalPriceCents: number; totalDurationMinutes: number }> {
  const planId = text(input.planId, 100);
  if (!planId) throw new AdminAuthError(400, 'recurring_plan_required');
  const plan = await scopedPlan(db, actor, planId);
  const existing = await listRecurringPlanAddons(db, planId);
  const normalized = validateInput(input, plan, addonTotalDurationMinutes(existing));
  const id = `recaddon_${crypto.randomUUID()}`;
  const now = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO recurring_plan_addons
       (id, plan_id, service_code, name, quantity, unit_price_cents, duration_minutes,
        tax_treatment, active, created_by_admin_user_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
    )
    .bind(
      id,
      planId,
      normalized.serviceCode,
      normalized.name,
      normalized.quantity,
      normalized.unitPriceCents,
      normalized.durationMinutes,
      normalized.taxTreatment,
      actor.id,
      now,
      now,
    )
    .run();
  const addon = await db
    .prepare('SELECT * FROM recurring_plan_addons WHERE id = ? LIMIT 1')
    .bind(id)
    .first<RecurringPlanAddonRow>();
  if (!addon) throw new AdminAuthError(500, 'recurring_addon_create_failed');
  const all = [...existing, addon];
  await audit(db, {
    actorUserId: actor.id,
    action: 'recurring.addon_added',
    entityType: 'recurring_plan',
    entityId: planId,
    detail: `${addon.id}:${addon.name}:qty=${addon.quantity}:unit=${addon.unit_price_cents}:duration=${addon.duration_minutes}:tax=${addon.tax_treatment}`,
  });
  return {
    addon,
    planId,
    totalPriceCents: Math.max(0, Number(plan.ongoing_price_cents) || 0) + addonTotalCents(all),
    totalDurationMinutes: Math.max(0, Number(plan.duration_minutes) || 0) + addonTotalDurationMinutes(all),
  };
}

export async function replaceRecurringPlanAddon(
  db: D1Database,
  actor: AdminActor,
  input: Record<string, unknown>,
): Promise<{ addon: RecurringPlanAddonRow; planId: string; previousAddonId: string; totalPriceCents: number }> {
  const addonId = text(input.addonId, 100);
  if (!addonId) throw new AdminAuthError(400, 'recurring_addon_required');
  const current = await db
    .prepare(
      `SELECT a.*, r.branch_id FROM recurring_plan_addons a
       JOIN recurring_plans r ON r.id = a.plan_id
       WHERE a.id = ? AND a.active = 1 LIMIT 1`,
    )
    .bind(addonId)
    .first<RecurringPlanAddonRow & { branch_id: string | null }>();
  if (!current) throw new AdminAuthError(404, 'recurring_addon_not_found');
  if (actor.role !== 'owner' && (!actor.branchId || current.branch_id !== actor.branchId)) {
    throw new AdminAuthError(403, 'forbidden');
  }
  const plan = await scopedPlan(db, actor, current.plan_id);
  const existing = await listRecurringPlanAddons(db, plan.id);
  const others = existing.filter((addon) => addon.id !== addonId);
  const normalized = validateInput(
    {
      name: input.name ?? current.name,
      serviceCode: input.serviceCode ?? current.service_code,
      quantity: input.quantity ?? current.quantity,
      unitPriceCents: input.unitPriceCents ?? current.unit_price_cents,
      durationMinutes: input.durationMinutes ?? current.duration_minutes,
      taxTreatment: input.taxTreatment ?? current.tax_treatment,
    },
    plan,
    addonTotalDurationMinutes(others),
  );
  const id = `recaddon_${crypto.randomUUID()}`;
  const now = new Date().toISOString();
  const statements = [
    db
      .prepare('UPDATE recurring_plan_addons SET active = 0, removed_at = ?, updated_at = ? WHERE id = ? AND active = 1')
      .bind(now, now, addonId),
    db
      .prepare(
        `INSERT INTO recurring_plan_addons
         (id, plan_id, service_code, name, quantity, unit_price_cents, duration_minutes,
          tax_treatment, active, replaced_addon_id, created_by_admin_user_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
      )
      .bind(
        id,
        plan.id,
        normalized.serviceCode,
        normalized.name,
        normalized.quantity,
        normalized.unitPriceCents,
        normalized.durationMinutes,
        normalized.taxTreatment,
        addonId,
        actor.id,
        now,
        now,
      ),
  ];
  if (db.batch) await db.batch(statements);
  else for (const statement of statements) await statement.run();
  const addon = await db
    .prepare('SELECT * FROM recurring_plan_addons WHERE id = ? LIMIT 1')
    .bind(id)
    .first<RecurringPlanAddonRow>();
  if (!addon) throw new AdminAuthError(500, 'recurring_addon_update_failed');
  await audit(db, {
    actorUserId: actor.id,
    action: 'recurring.addon_replaced',
    entityType: 'recurring_plan',
    entityId: plan.id,
    detail: `${addonId}->${id}:${addon.name}:qty=${addon.quantity}:unit=${addon.unit_price_cents}:duration=${addon.duration_minutes}`,
  });
  return {
    addon,
    planId: plan.id,
    previousAddonId: addonId,
    totalPriceCents: Math.max(0, Number(plan.ongoing_price_cents) || 0) + addonTotalCents([...others, addon]),
  };
}

export async function removeRecurringPlanAddon(
  db: D1Database,
  actor: AdminActor,
  input: Record<string, unknown>,
): Promise<{ id: string; planId: string; removedAt: string; totalPriceCents: number }> {
  const addonId = text(input.addonId, 100);
  if (!addonId) throw new AdminAuthError(400, 'recurring_addon_required');
  const current = await db
    .prepare(
      `SELECT a.*, r.branch_id FROM recurring_plan_addons a
       JOIN recurring_plans r ON r.id = a.plan_id
       WHERE a.id = ? LIMIT 1`,
    )
    .bind(addonId)
    .first<RecurringPlanAddonRow & { branch_id: string | null }>();
  if (!current) throw new AdminAuthError(404, 'recurring_addon_not_found');
  if (actor.role !== 'owner' && (!actor.branchId || current.branch_id !== actor.branchId)) {
    throw new AdminAuthError(403, 'forbidden');
  }
  const plan = await scopedPlan(db, actor, current.plan_id);
  const existing = await listRecurringPlanAddons(db, plan.id);
  if (Number(current.active) === 0) {
    return {
      id: addonId,
      planId: current.plan_id,
      removedAt: text(current.removed_at),
      totalPriceCents: Math.max(0, Number(plan.ongoing_price_cents) || 0) + addonTotalCents(existing),
    };
  }
  const now = new Date().toISOString();
  await db
    .prepare('UPDATE recurring_plan_addons SET active = 0, removed_at = ?, updated_at = ? WHERE id = ?')
    .bind(now, now, addonId)
    .run();
  await audit(db, {
    actorUserId: actor.id,
    action: 'recurring.addon_removed',
    entityType: 'recurring_plan',
    entityId: plan.id,
    detail: `${addonId}:${current.name}:prospective-only`,
  });
  return {
    id: addonId,
    planId: current.plan_id,
    removedAt: now,
    totalPriceCents:
      Math.max(0, Number(plan.ongoing_price_cents) || 0) +
      addonTotalCents(existing.filter((addon) => addon.id !== addonId)),
  };
}

export function recurringPlanInvoiceLines(input: {
  plan: Record<string, unknown>;
  addons: ReadonlyArray<RecurringPlanAddonRow>;
  serviceName: string;
  serviceDate: string;
  reference: string;
}): { baseCents: number; totalCents: number; lines: Array<Record<string, unknown>> } {
  const baseCents = Math.max(0, Number(input.plan.ongoing_price_cents) || 0);
  const lines: Array<Record<string, unknown>> = [];
  if (baseCents > 0) {
    lines.push({
      kind: 'service',
      description: `${input.serviceName} - ${input.serviceDate} - ${input.reference}`,
      quantity: 1,
      unitAmountCents: baseCents,
      totalCents: baseCents,
    });
  }
  for (const addon of input.addons) {
    const quantity = Math.max(1, Number(addon.quantity) || 1);
    const unitAmountCents = Math.max(0, Number(addon.unit_price_cents) || 0);
    lines.push({
      kind: 'extra',
      description: `${text(addon.name, 160)}${quantity > 1 ? ` (x${quantity})` : ''}`,
      quantity,
      unitAmountCents,
      totalCents: quantity * unitAmountCents,
    });
  }
  return { baseCents, totalCents: baseCents + addonTotalCents(input.addons), lines };
}
