import type { D1Database } from './d1.ts';
import type { AdminActor } from './operations.ts';
import { AdminAuthError, audit } from './operations.ts';
import { isSavedMethodExpired } from './automatic-payments.ts';

export type EffectiveSavedMethodStatus = 'active' | 'expired' | 'revoked' | 'unavailable';

export interface SavedMethodRow extends Record<string, unknown> {
  id: string;
  customer_id: string;
  stripe_customer_id: string;
  stripe_payment_method_id: string;
  brand: string;
  last4: string;
  exp_month: number | null;
  exp_year: number | null;
  billing_name: string;
  is_default: number;
  status: string;
  consent_id: string | null;
  created_at: string | null;
  updated_at: string | null;
  revoked_at: string | null;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export async function loadScopedCustomer(
  db: D1Database,
  actor: AdminActor,
  customerId: string,
): Promise<{ id: string; primary_branch_id: string | null }> {
  if (!customerId) throw new AdminAuthError(400, 'customer_required');
  const customer = await db
    .prepare(
      "SELECT id, primary_branch_id FROM customers WHERE id = ? AND source <> 'financial_system' LIMIT 1",
    )
    .bind(customerId)
    .first<{ id: string; primary_branch_id: string | null }>();
  if (!customer) throw new AdminAuthError(404, 'customer_not_found');
  if (actor.role !== 'owner') {
    if (!actor.branchId || customer.primary_branch_id !== actor.branchId) {
      throw new AdminAuthError(403, 'forbidden');
    }
  }
  return customer;
}

export function effectiveSavedMethodStatus(
  row: Pick<SavedMethodRow, 'status' | 'stripe_customer_id' | 'stripe_payment_method_id' | 'exp_month' | 'exp_year'>,
  customerStripeId: string,
  now = new Date(),
): EffectiveSavedMethodStatus {
  if (text(row.status) === 'revoked') return 'revoked';
  if (isSavedMethodExpired(row.exp_month, row.exp_year, now)) return 'expired';
  if (
    !text(row.stripe_payment_method_id) ||
    !text(row.stripe_customer_id) ||
    !text(customerStripeId) ||
    text(row.stripe_customer_id) !== text(customerStripeId)
  ) {
    return 'unavailable';
  }
  return 'active';
}

export async function setDefaultSavedPaymentMethod(
  db: D1Database,
  actor: AdminActor,
  customerId: string,
  methodId: string,
): Promise<{ id: string; isDefault: true }> {
  if (actor.role !== 'owner' && !actor.permissions.includes('finance.write')) {
    throw new AdminAuthError(403, 'forbidden');
  }
  await loadScopedCustomer(db, actor, customerId);
  if (!methodId) throw new AdminAuthError(400, 'payment_method_required');
  const method = await db
    .prepare('SELECT * FROM saved_payment_methods WHERE id = ? AND customer_id = ? LIMIT 1')
    .bind(methodId, customerId)
    .first<SavedMethodRow>();
  if (!method) throw new AdminAuthError(404, 'payment_method_not_found');
  const customerStripe = await db
    .prepare('SELECT stripe_customer_id FROM customers WHERE id = ? LIMIT 1')
    .bind(customerId)
    .first<{ stripe_customer_id: string | null }>();
  const effective = effectiveSavedMethodStatus(method, text(customerStripe?.stripe_customer_id));
  if (effective !== 'active') {
    throw new AdminAuthError(
      409,
      effective === 'expired'
        ? 'payment_method_expired'
        : effective === 'revoked'
          ? 'payment_method_removed'
          : 'payment_method_unavailable',
    );
  }
  const now = new Date().toISOString();
  const statements = [
    db
      .prepare(
        `UPDATE saved_payment_methods
         SET is_default = 0, updated_at = ?
         WHERE customer_id = ? AND is_default = 1 AND id <> ?`,
      )
      .bind(now, customerId, methodId),
    db
      .prepare(
        `UPDATE saved_payment_methods
         SET is_default = 1, updated_at = ?
         WHERE id = ? AND customer_id = ?`,
      )
      .bind(now, methodId, customerId),
  ];
  if (db.batch) await db.batch(statements);
  else for (const statement of statements) await statement.run();
  await audit(db, {
    actorUserId: actor.id,
    action: 'customer.default_payment_method_changed',
    entityType: 'customer',
    entityId: customerId,
    detail: `${method.id}:${text(method.brand)}:${text(method.last4)}`,
  });
  return { id: method.id, isDefault: true };
}

export async function revokeSavedPaymentMethod(
  db: D1Database,
  actor: AdminActor,
  customerId: string,
  methodId: string,
): Promise<{ id: string; status: 'revoked' }> {
  if (actor.role !== 'owner' && !actor.permissions.includes('finance.write')) {
    throw new AdminAuthError(403, 'forbidden');
  }
  await loadScopedCustomer(db, actor, customerId);
  if (!methodId) throw new AdminAuthError(400, 'payment_method_required');
  const method = await db
    .prepare('SELECT * FROM saved_payment_methods WHERE id = ? AND customer_id = ? LIMIT 1')
    .bind(methodId, customerId)
    .first<SavedMethodRow>();
  if (!method) throw new AdminAuthError(404, 'payment_method_not_found');
  if (text(method.status) === 'revoked') {
    return { id: method.id, status: 'revoked' };
  }
  const now = new Date().toISOString();
  await db
    .prepare(
      `UPDATE saved_payment_methods
       SET status = 'revoked', is_default = 0, revoked_at = ?, updated_at = ?
       WHERE id = ? AND customer_id = ?`,
    )
    .bind(now, now, methodId, customerId)
    .run();
  await audit(db, {
    actorUserId: actor.id,
    action: 'customer.payment_method_removed',
    entityType: 'customer',
    entityId: customerId,
    detail: `${method.id}:${text(method.brand)}:${text(method.last4)}`,
  });
  return { id: method.id, status: 'revoked' };
}
