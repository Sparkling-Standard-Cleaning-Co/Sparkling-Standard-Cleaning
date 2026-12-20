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
  await captureRecurringPlanAppointmentSnapshots(db, planId);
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
  await captureRecurringPlanAppointmentSnapshots(db, plan.id);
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
  await captureRecurringPlanAppointmentSnapshots(db, plan.id);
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


export interface RecurringVisitSnapshotAddon {
  id: string;
  serviceCode: string;
  name: string;
  quantity: number;
  unitPriceCents: number;
  totalCents: number;
  durationMinutes: number;
  totalDurationMinutes: number;
  taxTreatment: AddonTaxTreatment;
}

export interface RecurringVisitSnapshot {
  version: 1;
  capturedAt: string;
  planId: string;
  serviceCode: string;
  frequency: string;
  basePriceCents: number;
  baseDurationMinutes: number;
  addons: RecurringVisitSnapshotAddon[];
  addonTotalCents: number;
  totalPriceCents: number;
  addonDurationMinutes: number;
  totalDurationMinutes: number;
  taxResolutionRequired: boolean;
}

export interface UnresolvedRecurringTaxVisit {
  appointmentId: string;
  reference: string;
  startAt: string;
  addons: Array<{ id: string; name: string; taxTreatment: 'unresolved' }>;
}

interface SnapshotPlanSource extends Record<string, unknown> {
  id?: unknown;
  service_code?: unknown;
  frequency?: unknown;
  ongoing_price_cents?: unknown;
  duration_minutes?: unknown;
}

function moneyCents(value: unknown): number {
  return Math.max(0, Math.round(Number(value) || 0));
}

export function buildRecurringVisitSnapshot(
  plan: SnapshotPlanSource,
  addons: ReadonlyArray<RecurringPlanAddonRow>,
  options: { capturedAt?: string; totalDurationMinutes?: number } = {},
): RecurringVisitSnapshot {
  const active = addons.filter((addon) => Number(addon.active ?? 1) === 1);
  const snapshotAddons: RecurringVisitSnapshotAddon[] = active.map((addon) => {
    const quantity = Math.max(1, Math.round(Number(addon.quantity) || 1));
    const unitPriceCents = moneyCents(addon.unit_price_cents);
    const durationMinutes = Math.max(0, Math.round(Number(addon.duration_minutes) || 0));
    return {
      id: text(addon.id, 100),
      serviceCode: text(addon.service_code, 80),
      name: text(addon.name, 160) || 'Recurring add-on',
      quantity,
      unitPriceCents,
      totalCents: quantity * unitPriceCents,
      durationMinutes,
      totalDurationMinutes: quantity * durationMinutes,
      taxTreatment: normalizeTaxTreatment(addon.tax_treatment),
    };
  });
  const addonTotal = snapshotAddons.reduce((sum, addon) => sum + addon.totalCents, 0);
  const addonDuration = snapshotAddons.reduce((sum, addon) => sum + addon.totalDurationMinutes, 0);
  const basePrice = moneyCents(plan.ongoing_price_cents);
  const planBaseDuration = Math.max(0, Math.round(Number(plan.duration_minutes) || 0));
  const totalDurationOverride =
    options.totalDurationMinutes === undefined || !Number.isFinite(Number(options.totalDurationMinutes))
      ? null
      : Math.max(0, Math.round(Number(options.totalDurationMinutes)));
  const totalDuration = totalDurationOverride ?? planBaseDuration + addonDuration;
  const baseDuration = totalDurationOverride === null
    ? planBaseDuration
    : Math.max(0, totalDuration - addonDuration);
  return {
    version: 1,
    capturedAt: text(options.capturedAt, 40) || new Date().toISOString(),
    planId: text(plan.id, 100),
    serviceCode: text(plan.service_code, 80) || 'residential-cleaning',
    frequency: text(plan.frequency, 20),
    basePriceCents: basePrice,
    baseDurationMinutes: baseDuration,
    addons: snapshotAddons,
    addonTotalCents: addonTotal,
    totalPriceCents: basePrice + addonTotal,
    addonDurationMinutes: addonDuration,
    totalDurationMinutes: totalDuration,
    taxResolutionRequired: snapshotAddons.some((addon) => addon.taxTreatment === 'unresolved'),
  };
}

export function parseRecurringVisitSnapshot(raw: unknown): RecurringVisitSnapshot | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const value = parsed as Record<string, unknown>;
    if (Number(value.version) !== 1) return null;
    const rawAddons = Array.isArray(value.addons) ? value.addons : [];
    const addons: RecurringVisitSnapshotAddon[] = rawAddons
      .slice(0, 50)
      .map((entry) => {
        const addon = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>;
        const quantity = Math.max(1, Math.round(Number(addon.quantity) || 1));
        const unitPriceCents = moneyCents(addon.unitPriceCents);
        const durationMinutes = Math.max(0, Math.round(Number(addon.durationMinutes) || 0));
        return {
          id: text(addon.id, 100),
          serviceCode: text(addon.serviceCode, 80),
          name: text(addon.name, 160) || 'Recurring add-on',
          quantity,
          unitPriceCents,
          totalCents: quantity * unitPriceCents,
          durationMinutes,
          totalDurationMinutes: quantity * durationMinutes,
          taxTreatment: normalizeTaxTreatment(addon.taxTreatment),
        };
      })
      .filter((addon) => addon.id || addon.name);
    const addonTotal = addons.reduce((sum, addon) => sum + addon.totalCents, 0);
    const addonDuration = addons.reduce((sum, addon) => sum + addon.totalDurationMinutes, 0);
    const basePrice = moneyCents(value.basePriceCents);
    const totalPrice = Number.isFinite(Number(value.totalPriceCents))
      ? moneyCents(value.totalPriceCents)
      : basePrice + addonTotal;
    const baseDuration = Math.max(0, Math.round(Number(value.baseDurationMinutes) || 0));
    const totalDuration = Number.isFinite(Number(value.totalDurationMinutes))
      ? Math.max(0, Math.round(Number(value.totalDurationMinutes)))
      : baseDuration + addonDuration;
    return {
      version: 1,
      capturedAt: text(value.capturedAt, 40),
      planId: text(value.planId, 100),
      serviceCode: text(value.serviceCode, 80) || 'residential-cleaning',
      frequency: text(value.frequency, 20),
      basePriceCents: basePrice,
      baseDurationMinutes: baseDuration,
      addons,
      addonTotalCents: addonTotal,
      totalPriceCents: totalPrice,
      addonDurationMinutes: addonDuration,
      totalDurationMinutes: totalDuration,
      taxResolutionRequired: addons.some((addon) => addon.taxTreatment === 'unresolved'),
    };
  } catch {
    return null;
  }
}

export function serializeRecurringVisitSnapshot(snapshot: RecurringVisitSnapshot): string {
  return JSON.stringify(snapshot);
}

export function recurringTaxSnapshotJson(snapshot: RecurringVisitSnapshot): string {
  return JSON.stringify({
    version: 1,
    source: 'recurring_visit_snapshot',
    taxCalculated: false,
    taxResolutionRequired: snapshot.taxResolutionRequired,
    addons: snapshot.addons.map((addon) => ({
      id: addon.id,
      name: addon.name,
      quantity: addon.quantity,
      unitPriceCents: addon.unitPriceCents,
      taxTreatment: addon.taxTreatment,
    })),
  });
}

export function recurringSnapshotInvoiceLines(
  snapshot: RecurringVisitSnapshot,
  input: { serviceName: string; serviceDate: string; reference: string },
): { baseCents: number; totalCents: number; lines: Array<Record<string, unknown>> } {
  const lines: Array<Record<string, unknown>> = [];
  if (snapshot.basePriceCents > 0) {
    lines.push({
      kind: 'service',
      description: `${input.serviceName} - ${input.serviceDate} - ${input.reference}`,
      quantity: 1,
      unitAmountCents: snapshot.basePriceCents,
      totalCents: snapshot.basePriceCents,
    });
  }
  for (const addon of snapshot.addons) {
    lines.push({
      kind: 'extra',
      description: `${addon.name}${addon.quantity > 1 ? ` (x${addon.quantity})` : ''}`,
      quantity: addon.quantity,
      unitAmountCents: addon.unitPriceCents,
      totalCents: addon.totalCents,
    });
  }
  return {
    baseCents: snapshot.basePriceCents,
    totalCents: snapshot.totalPriceCents,
    lines,
  };
}

async function snapshotPlanRow(db: D1Database, planId: string): Promise<ScopedPlanRow | null> {
  return db
    .prepare(
      `SELECT id, customer_id, property_id, branch_id, service_code, frequency, status,
              ongoing_price_cents, duration_minutes, first_duration_minutes
       FROM recurring_plans WHERE id = ? LIMIT 1`,
    )
    .bind(planId)
    .first<ScopedPlanRow>();
}

export async function captureRecurringPlanAppointmentSnapshots(
  db: D1Database,
  planId: string,
  now = new Date(),
): Promise<number> {
  const plan = await snapshotPlanRow(db, planId);
  if (!plan) return 0;
  const addons = await listRecurringPlanAddons(db, planId);
  const rows = await db
    .prepare(
      `SELECT id, duration_minutes FROM appointments
       WHERE recurring_plan_id = ? AND status <> 'cancelled'
         AND (recurring_snapshot_json IS NULL OR recurring_snapshot_json = '' OR recurring_snapshot_json = '{}')`,
    )
    .bind(planId)
    .all<{ id: string; duration_minutes: number }>();
  let captured = 0;
  for (const row of rows.results ?? []) {
    const appointmentDuration = Number(row.duration_minutes);
    const snapshot = buildRecurringVisitSnapshot(plan, addons, {
      capturedAt: now.toISOString(),
      ...(Number.isFinite(appointmentDuration) && appointmentDuration > 0
        ? { totalDurationMinutes: appointmentDuration }
        : {}),
    });
    await db
      .prepare(
        `UPDATE appointments SET recurring_snapshot_json = ?
         WHERE id = ? AND (recurring_snapshot_json IS NULL OR recurring_snapshot_json = '' OR recurring_snapshot_json = '{}')`,
      )
      .bind(serializeRecurringVisitSnapshot(snapshot), row.id)
      .run();
    captured += 1;
  }
  return captured;
}

export async function loadOrCaptureRecurringAppointmentSnapshot(
  db: D1Database,
  appointmentId: string,
  now = new Date(),
): Promise<RecurringVisitSnapshot | null> {
  const appointment = await db
    .prepare(
      `SELECT id, recurring_plan_id, duration_minutes, recurring_snapshot_json
       FROM appointments WHERE id = ? LIMIT 1`,
    )
    .bind(appointmentId)
    .first<{
      id: string;
      recurring_plan_id: string | null;
      duration_minutes: number;
      recurring_snapshot_json: string | null;
    }>();
  if (!appointment?.recurring_plan_id) return null;
  const existing = parseRecurringVisitSnapshot(appointment.recurring_snapshot_json);
  if (existing) return existing;
  const plan = await snapshotPlanRow(db, appointment.recurring_plan_id);
  if (!plan) return null;
  const addons = await listRecurringPlanAddons(db, appointment.recurring_plan_id);
  const appointmentDuration = Number(appointment.duration_minutes);
  const snapshot = buildRecurringVisitSnapshot(plan, addons, {
    capturedAt: now.toISOString(),
    ...(Number.isFinite(appointmentDuration) && appointmentDuration > 0
      ? { totalDurationMinutes: appointmentDuration }
      : {}),
  });
  await db
    .prepare('UPDATE appointments SET recurring_snapshot_json = ? WHERE id = ?')
    .bind(serializeRecurringVisitSnapshot(snapshot), appointmentId)
    .run();
  return snapshot;
}

export async function listUnresolvedRecurringTaxesForPlans(
  db: D1Database,
  planIds: ReadonlyArray<string>,
): Promise<Map<string, UnresolvedRecurringTaxVisit[]>> {
  const grouped = new Map<string, UnresolvedRecurringTaxVisit[]>();
  const ids = [...new Set(planIds.filter(Boolean))].slice(0, 200);
  if (ids.length === 0) return grouped;
  const placeholders = ids.map(() => '?').join(', ');
  const result = await db
    .prepare(
      `SELECT id, recurring_plan_id, reference, start_at, recurring_snapshot_json
       FROM appointments
       WHERE recurring_plan_id IN (${placeholders}) AND status <> 'cancelled'
         AND recurring_snapshot_json IS NOT NULL AND recurring_snapshot_json NOT IN ('', '{}')
       ORDER BY start_at ASC, id ASC`,
    )
    .bind(...ids)
    .all<{
      id: string;
      recurring_plan_id: string;
      reference: string;
      start_at: string;
      recurring_snapshot_json: string;
    }>();
  for (const row of result.results ?? []) {
    const snapshot = parseRecurringVisitSnapshot(row.recurring_snapshot_json);
    if (!snapshot?.taxResolutionRequired) continue;
    const unresolvedAddons = snapshot.addons
      .filter((addon) => addon.taxTreatment === 'unresolved')
      .map((addon) => ({ id: addon.id, name: addon.name, taxTreatment: 'unresolved' as const }));
    if (unresolvedAddons.length === 0) continue;
    const list = grouped.get(row.recurring_plan_id) ?? [];
    list.push({
      appointmentId: row.id,
      reference: row.reference,
      startAt: row.start_at,
      addons: unresolvedAddons,
    });
    grouped.set(row.recurring_plan_id, list);
  }
  return grouped;
}

function snapshotWithResolvedAddon(
  snapshot: RecurringVisitSnapshot,
  addonId: string,
  taxTreatment: 'taxable' | 'exempt',
): { snapshot: RecurringVisitSnapshot; changed: boolean; wasResolved: boolean } {
  let changed = false;
  let wasResolved = false;
  const addons = snapshot.addons.map((addon) => {
    if (addon.id !== addonId) return addon;
    if (addon.taxTreatment !== 'unresolved') {
      wasResolved = true;
      return addon;
    }
    changed = true;
    return { ...addon, taxTreatment };
  });
  if (!changed) return { snapshot, changed: false, wasResolved };
  return {
    snapshot: {
      ...snapshot,
      addons,
      taxResolutionRequired: addons.some((addon) => addon.taxTreatment === 'unresolved'),
    },
    changed: true,
    wasResolved: false,
  };
}

async function updateInvoiceSnapshotsForAppointment(
  db: D1Database,
  appointmentId: string,
  addonId: string,
  taxTreatment: 'taxable' | 'exempt',
): Promise<number> {
  const invoices = await db
    .prepare(
      `SELECT id, recurring_snapshot_json FROM invoices
       WHERE appointment_id = ? AND recurring_snapshot_json IS NOT NULL
         AND recurring_snapshot_json NOT IN ('', '{}')`,
    )
    .bind(appointmentId)
    .all<{ id: string; recurring_snapshot_json: string }>();
  let updated = 0;
  for (const invoice of invoices.results ?? []) {
    const snapshot = parseRecurringVisitSnapshot(invoice.recurring_snapshot_json);
    if (!snapshot) continue;
    const result = snapshotWithResolvedAddon(snapshot, addonId, taxTreatment);
    if (!result.changed) continue;
    await db
      .prepare(
        `UPDATE invoices SET recurring_snapshot_json = ?, tax_snapshot_json = ?, updated_at = ?
         WHERE id = ?`,
      )
      .bind(
        serializeRecurringVisitSnapshot(result.snapshot),
        recurringTaxSnapshotJson(result.snapshot),
        new Date().toISOString(),
        invoice.id,
      )
      .run();
    updated += 1;
  }
  return updated;
}

export async function setRecurringPlanAddonTaxTreatment(
  db: D1Database,
  actor: AdminActor,
  input: Record<string, unknown>,
): Promise<{ addon: RecurringPlanAddonRow; planId: string; resolvedVisits: number }> {
  const addonId = text(input.addonId, 100);
  const taxTreatment = input.taxTreatment;
  if (!addonId) throw new AdminAuthError(400, 'recurring_addon_required');
  if (taxTreatment !== 'taxable' && taxTreatment !== 'exempt') {
    throw new AdminAuthError(400, 'recurring_addon_tax_treatment_invalid');
  }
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
  if (current.tax_treatment !== 'unresolved') {
    throw new AdminAuthError(409, 'recurring_addon_tax_already_resolved');
  }
  const now = new Date().toISOString();
  await db
    .prepare('UPDATE recurring_plan_addons SET tax_treatment = ?, updated_at = ? WHERE id = ?')
    .bind(taxTreatment, now, addonId)
    .run();
  const snapshotRows = await db
    .prepare(
      `SELECT id, recurring_snapshot_json FROM appointments
       WHERE recurring_plan_id = ? AND status <> 'cancelled'
         AND recurring_snapshot_json IS NOT NULL AND recurring_snapshot_json NOT IN ('', '{}')`,
    )
    .bind(current.plan_id)
    .all<{ id: string; recurring_snapshot_json: string }>();
  let resolvedVisits = 0;
  for (const row of snapshotRows.results ?? []) {
    const snapshot = parseRecurringVisitSnapshot(row.recurring_snapshot_json);
    if (!snapshot) continue;
    const result = snapshotWithResolvedAddon(snapshot, addonId, taxTreatment);
    if (!result.changed) continue;
    await db
      .prepare('UPDATE appointments SET recurring_snapshot_json = ? WHERE id = ?')
      .bind(serializeRecurringVisitSnapshot(result.snapshot), row.id)
      .run();
    await updateInvoiceSnapshotsForAppointment(db, row.id, addonId, taxTreatment);
    resolvedVisits += 1;
  }
  const addon = await db
    .prepare('SELECT * FROM recurring_plan_addons WHERE id = ? LIMIT 1')
    .bind(addonId)
    .first<RecurringPlanAddonRow>();
  if (!addon) throw new AdminAuthError(500, 'recurring_addon_tax_update_failed');
  await audit(db, {
    actorUserId: actor.id,
    action: 'recurring.addon_tax_resolved',
    entityType: 'recurring_plan',
    entityId: current.plan_id,
    detail: `${addonId}:${taxTreatment}:snapshots=${resolvedVisits}`,
  });
  return { addon, planId: current.plan_id, resolvedVisits };
}

export async function resolveRecurringVisitTax(
  db: D1Database,
  actor: AdminActor,
  input: Record<string, unknown>,
): Promise<{ appointmentId: string; planId: string; addonId: string; taxTreatment: 'taxable' | 'exempt'; resolvedAllVisits: boolean }> {
  const appointmentId = text(input.appointmentId, 100);
  const addonId = text(input.addonId, 100);
  const taxTreatment = input.taxTreatment;
  if (!appointmentId || !addonId) throw new AdminAuthError(400, 'recurring_snapshot_required');
  if (taxTreatment !== 'taxable' && taxTreatment !== 'exempt') {
    throw new AdminAuthError(400, 'recurring_addon_tax_treatment_invalid');
  }
  const appointment = await db
    .prepare(
      `SELECT a.id, a.recurring_plan_id, a.recurring_snapshot_json, r.branch_id
       FROM appointments a JOIN recurring_plans r ON r.id = a.recurring_plan_id
       WHERE a.id = ? LIMIT 1`,
    )
    .bind(appointmentId)
    .first<{
      id: string;
      recurring_plan_id: string;
      recurring_snapshot_json: string;
      branch_id: string | null;
    }>();
  if (!appointment) throw new AdminAuthError(404, 'recurring_appointment_not_found');
  if (actor.role !== 'owner' && (!actor.branchId || appointment.branch_id !== actor.branchId)) {
    throw new AdminAuthError(403, 'forbidden');
  }
  const activeAddon = await db
    .prepare(
      `SELECT id, tax_treatment FROM recurring_plan_addons
       WHERE id = ? AND plan_id = ? AND active = 1 LIMIT 1`,
    )
    .bind(addonId, appointment.recurring_plan_id)
    .first<{ id: string; tax_treatment: string }>();
  if (activeAddon && activeAddon.tax_treatment === 'unresolved') {
    const resolved = await setRecurringPlanAddonTaxTreatment(db, actor, { addonId, taxTreatment });
    return {
      appointmentId,
      planId: resolved.planId,
      addonId,
      taxTreatment,
      resolvedAllVisits: true,
    };
  }
  const snapshot = parseRecurringVisitSnapshot(appointment.recurring_snapshot_json);
  if (!snapshot) throw new AdminAuthError(404, 'recurring_snapshot_missing');
  const result = snapshotWithResolvedAddon(snapshot, addonId, taxTreatment);
  if (result.wasResolved) throw new AdminAuthError(409, 'recurring_addon_tax_already_resolved');
  if (!result.changed) throw new AdminAuthError(404, 'recurring_addon_snapshot_not_found');
  await db
    .prepare('UPDATE appointments SET recurring_snapshot_json = ? WHERE id = ?')
    .bind(serializeRecurringVisitSnapshot(result.snapshot), appointmentId)
    .run();
  await updateInvoiceSnapshotsForAppointment(db, appointmentId, addonId, taxTreatment);
  await audit(db, {
    actorUserId: actor.id,
    action: 'recurring.visit_tax_resolved',
    entityType: 'appointment',
    entityId: appointmentId,
    detail: `${appointment.recurring_plan_id}:${addonId}:${taxTreatment}`,
  });
  return {
    appointmentId,
    planId: appointment.recurring_plan_id,
    addonId,
    taxTreatment,
    resolvedAllVisits: false,
  };
}
