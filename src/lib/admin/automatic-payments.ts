import type { D1Database } from './d1.ts';
import type { AdminActor } from './operations.ts';
import { AdminAuthError, audit } from './operations.ts';

export type AutomaticPaymentAuthorizationStatus =
  | 'verified'
  | 'unverified'
  | 'revoked'
  | 'expired'
  | 'used';

export type AutomaticPaymentMethodStatus = 'available' | 'missing' | 'requires_action';

export interface AutomaticPaymentState {
  customerId: string;
  enabled: boolean;
  enabledAt: string | null;
  enabledBy: string | null;
  disabledAt: string | null;
  disabledBy: string | null;
  updatedAt: string | null;
  authorizationStatus: AutomaticPaymentAuthorizationStatus;
  paymentMethodStatus: AutomaticPaymentMethodStatus;
  paymentMethod: {
    brand: string;
    last4: string;
    expMonth: number | null;
    expYear: number | null;
    isDefault: boolean;
  } | null;
  authorization: {
    id: string;
    serviceCode: string;
    propertyId: string | null;
    propertyAddress: string;
    amountCents: number;
    maxAmountCents: number;
    chargeAfterService: boolean;
    status: string;
    signedAt: string | null;
    usedAt: string | null;
  } | null;
  scope: {
    serviceCode: string;
    propertyId: string | null;
    propertyAddress: string;
    maxAmountCents: number;
    chargeAfterService: boolean;
  } | null;
  prerequisites: string[];
  ready: boolean;
  collectionBlockedReason: string | null;
  lastPayment: {
    id: string;
    invoiceId: string | null;
    status: string;
    provider: string;
    amountCents: number;
    serviceCents: number;
    tipCents: number;
    receivedAt: string | null;
    createdAt: string | null;
    source: string;
  } | null;
  outstandingInvoices: { count: number; balanceCents: number };
  processingPayment: {
    id: string;
    invoiceId: string | null;
    status: string;
    providerStatus: string;
    amountCents: number;
    createdAt: string | null;
  } | null;
  activeRecurringPlans: Array<{
    id: string;
    frequency: string;
    status: string;
    ongoingPriceCents: number;
    nextVisitDate: string | null;
  }>;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function numberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseJsonObject(value: unknown): Record<string, unknown> {
  if (typeof value !== 'string' || !value.trim()) return {};
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function propertyAddress(row: Record<string, unknown>): string {
  return [row.line1, row.line2, row.city, row.state, row.postal_code]
    .map(text)
    .filter(Boolean)
    .join(', ');
}

function authorizationStatusOf(status: string): AutomaticPaymentAuthorizationStatus {
  if (status === 'active') return 'verified';
  if (status === 'revoked') return 'revoked';
  if (status === 'expired') return 'expired';
  if (status === 'used') return 'used';
  return 'unverified';
}

function linkedMethodReady(
  authorization: Record<string, unknown> | null,
  customerId: string,
  customerStripeId: string,
): boolean {
  if (!authorization) return false;
  if (!text(authorization.saved_payment_method_id)) return false;
  if (text(authorization.method_status) !== 'active') return false;
  if (text(authorization.method_customer_id) !== customerId) return false;
  if (!text(authorization.method_stripe_payment_method_id)) return false;
  if (!customerStripeId) return false;
  return text(authorization.method_stripe_customer_id) === customerStripeId;
}

async function customerStripeAssociation(db: D1Database, customerId: string): Promise<string> {
  try {
    const customer = await db
      .prepare('SELECT stripe_customer_id FROM customers WHERE id = ? LIMIT 1')
      .bind(customerId)
      .first<{ stripe_customer_id: string | null }>();
    if (text(customer?.stripe_customer_id)) return text(customer?.stripe_customer_id);
  } catch {
    // Older local schemas may not have the column; the party lookup below still runs.
  }
  try {
    const party = await db
      .prepare(
        `SELECT stripe_customer_id FROM financial_parties
         WHERE customer_id = ? AND stripe_customer_id IS NOT NULL AND stripe_customer_id <> ''
         ORDER BY created_at LIMIT 1`,
      )
      .bind(customerId)
      .first<{ stripe_customer_id: string }>();
    if (text(party?.stripe_customer_id)) return text(party?.stripe_customer_id);
  } catch {
    // No financial-party association recorded.
  }
  return '';
}

export async function loadAutomaticPaymentState(
  db: D1Database,
  customerId: string,
  options: { authorizationId?: string } = {},
): Promise<AutomaticPaymentState> {
  const preference = await db
    .prepare('SELECT * FROM customer_payment_preferences WHERE customer_id = ? LIMIT 1')
    .bind(customerId)
    .first<Record<string, unknown>>()
    .catch(() => null);
  const customerStripeId = await customerStripeAssociation(db, customerId);
  const authorizations = await db
    .prepare(
      `SELECT pa.id, pa.agreement_id, pa.customer_id, pa.property_id, pa.service_code,
              pa.saved_payment_method_id, pa.amount_cents, pa.max_amount_cents,
              pa.charge_after_service, pa.status, pa.signed_at, pa.used_at, pa.created_at,
              spm.status AS method_status, spm.customer_id AS method_customer_id,
              spm.stripe_customer_id AS method_stripe_customer_id,
              spm.stripe_payment_method_id AS method_stripe_payment_method_id,
              spm.brand AS method_brand, spm.last4 AS method_last4,
              spm.exp_month AS method_exp_month, spm.exp_year AS method_exp_year,
              p.line1, p.line2, p.city, p.state, p.postal_code
       FROM payment_authorizations pa
       LEFT JOIN saved_payment_methods spm ON spm.id = pa.saved_payment_method_id
       LEFT JOIN properties p ON p.id = pa.property_id AND p.customer_id = pa.customer_id
       WHERE pa.customer_id = ?
       ORDER BY COALESCE(pa.signed_at, pa.created_at) DESC, pa.created_at DESC
       LIMIT 50`,
    )
    .bind(customerId)
    .all<Record<string, unknown>>()
    .catch(() => ({ results: [] as Array<Record<string, unknown>> }));
  const authorizationRows = authorizations.results ?? [];
  const savedMethods = await db
    .prepare(
      `SELECT id, customer_id, stripe_customer_id, brand, last4, exp_month, exp_year,
              is_default, status, created_at
       FROM saved_payment_methods
       WHERE customer_id = ? AND status = 'active'
       ORDER BY is_default DESC, created_at DESC LIMIT 10`,
    )
    .bind(customerId)
    .all<Record<string, unknown>>()
    .catch(() => ({ results: [] as Array<Record<string, unknown>> }));
  const savedMethodRows = savedMethods.results ?? [];
  const lastPaymentRows = await db
    .prepare(
      `SELECT id, invoice_id, status, provider, amount_cents, service_cents, tip_cents,
              received_at, created_at, metadata_json
       FROM payments WHERE customer_id = ?
       ORDER BY COALESCE(received_at, created_at) DESC, created_at DESC LIMIT 1`,
    )
    .bind(customerId)
    .all<Record<string, unknown>>()
    .catch(() => ({ results: [] as Array<Record<string, unknown>> }));
  const outstanding = await db
    .prepare(
      `SELECT COUNT(*) AS count, COALESCE(SUM(balance_cents), 0) AS balance_cents
       FROM invoices
       WHERE customer_id = ? AND status IN ('open', 'partially_paid', 'overdue') AND balance_cents > 0`,
    )
    .bind(customerId)
    .first<{ count: number; balance_cents: number }>()
    .catch(() => null);
  const pendingRows = await db
    .prepare(
      `SELECT id, invoice_id, status, amount_cents, created_at, metadata_json
       FROM payments
       WHERE customer_id = ? AND provider = 'stripe' AND status = 'pending'
       ORDER BY created_at DESC LIMIT 10`,
    )
    .bind(customerId)
    .all<Record<string, unknown>>()
    .catch(() => ({ results: [] as Array<Record<string, unknown>> }));
  const planRows = await db
    .prepare(
      `SELECT id, frequency, status, ongoing_price_cents, next_visit_date
       FROM recurring_plans
       WHERE customer_id = ? AND status IN ('active', 'paused')
       ORDER BY created_at DESC LIMIT 10`,
    )
    .bind(customerId)
    .all<Record<string, unknown>>()
    .catch(() => ({ results: [] as Array<Record<string, unknown>> }));

  const preferredAuthorizationId =
    text(options.authorizationId) || text(preference?.authorization_id);
  let selectedAuthorization: Record<string, unknown> | null = preferredAuthorizationId
    ? authorizationRows.find((row) => text(row.id) === preferredAuthorizationId) ?? null
    : null;
  if (!selectedAuthorization) {
    selectedAuthorization =
      authorizationRows.find(
        (row) =>
          text(row.status) === 'active' &&
          linkedMethodReady(row, customerId, customerStripeId),
      ) ??
      authorizationRows.find((row) => text(row.status) === 'active') ??
      authorizationRows[0] ??
      null;
  }
  const authorizationStatus = selectedAuthorization
    ? authorizationStatusOf(text(selectedAuthorization.status))
    : 'unverified';
  const linkedReady = linkedMethodReady(
    selectedAuthorization,
    customerId,
    customerStripeId,
  );
  const displayedMethod =
    selectedAuthorization && linkedReady
      ? {
          brand: text(selectedAuthorization.method_brand),
          last4: text(selectedAuthorization.method_last4),
          expMonth: numberOrNull(selectedAuthorization.method_exp_month),
          expYear: numberOrNull(selectedAuthorization.method_exp_year),
          isDefault: true,
        }
      : savedMethodRows[0]
        ? {
            brand: text(savedMethodRows[0].brand),
            last4: text(savedMethodRows[0].last4),
            expMonth: numberOrNull(savedMethodRows[0].exp_month),
            expYear: numberOrNull(savedMethodRows[0].exp_year),
            isDefault: Number(savedMethodRows[0].is_default) === 1,
          }
        : null;
  const customerSavedMethod = displayedMethod !== null;
  let paymentMethodStatus: AutomaticPaymentMethodStatus = 'missing';
  if (customerSavedMethod) {
    paymentMethodStatus =
      authorizationStatus === 'verified' && selectedAuthorization && !linkedReady
        ? 'requires_action'
        : 'available';
  }
  const prerequisites: string[] = [];
  if (authorizationStatus !== 'verified') {
    prerequisites.push(
      authorizationStatus === 'revoked'
        ? 'authorization_revoked'
        : authorizationStatus === 'expired'
          ? 'authorization_expired'
          : authorizationStatus === 'used'
            ? 'authorization_used'
            : 'verified_authorization_required',
    );
  }
  if (paymentMethodStatus === 'missing') prerequisites.push('payment_method_required');
  if (paymentMethodStatus === 'requires_action') {
    prerequisites.push('authorization_payment_method_required');
  }
  const scope = selectedAuthorization
    ? {
        serviceCode: text(selectedAuthorization.service_code),
        propertyId: text(selectedAuthorization.property_id) || null,
        propertyAddress: propertyAddress(selectedAuthorization),
        maxAmountCents: Math.max(0, Number(selectedAuthorization.max_amount_cents) || 0),
        chargeAfterService: Number(selectedAuthorization.charge_after_service) === 1,
      }
    : null;
  const lastPaymentRow = lastPaymentRows.results?.[0] ?? null;
  const lastPaymentMetadata = parseJsonObject(lastPaymentRow?.metadata_json);
  const pendingOffSession = (pendingRows.results ?? [])
    .map((row) => ({ row, metadata: parseJsonObject(row.metadata_json) }))
    .find(({ metadata }) => text(metadata.source) === 'off_session');
  const enabled = Number(preference?.automatic_payments_enabled ?? 0) === 1;

  return {
    customerId,
    enabled,
    enabledAt: text(preference?.enabled_at) || null,
    enabledBy: text(preference?.enabled_by_admin_user_id) || null,
    disabledAt: text(preference?.disabled_at) || null,
    disabledBy: text(preference?.disabled_by_admin_user_id) || null,
    updatedAt: text(preference?.updated_at) || null,
    authorizationStatus,
    paymentMethodStatus,
    paymentMethod: displayedMethod,
    authorization: selectedAuthorization
      ? {
          id: text(selectedAuthorization.id),
          serviceCode: text(selectedAuthorization.service_code),
          propertyId: text(selectedAuthorization.property_id) || null,
          propertyAddress: propertyAddress(selectedAuthorization),
          amountCents: Math.max(0, Number(selectedAuthorization.amount_cents) || 0),
          maxAmountCents: Math.max(0, Number(selectedAuthorization.max_amount_cents) || 0),
          chargeAfterService: Number(selectedAuthorization.charge_after_service) === 1,
          status: text(selectedAuthorization.status),
          signedAt: text(selectedAuthorization.signed_at) || null,
          usedAt: text(selectedAuthorization.used_at) || null,
        }
      : null,
    scope,
    prerequisites,
    ready: prerequisites.length === 0,
    collectionBlockedReason: enabled ? prerequisites[0] ?? null : null,
    lastPayment: lastPaymentRow
      ? {
          id: text(lastPaymentRow.id),
          invoiceId: text(lastPaymentRow.invoice_id) || null,
          status: text(lastPaymentRow.status),
          provider: text(lastPaymentRow.provider),
          amountCents: Math.max(0, Number(lastPaymentRow.amount_cents) || 0),
          serviceCents: Math.max(0, Number(lastPaymentRow.service_cents) || 0),
          tipCents: Math.max(0, Number(lastPaymentRow.tip_cents) || 0),
          receivedAt: text(lastPaymentRow.received_at) || null,
          createdAt: text(lastPaymentRow.created_at) || null,
          source: text(lastPaymentMetadata.source) || '',
        }
      : null,
    outstandingInvoices: {
      count: Number(outstanding?.count ?? 0),
      balanceCents: Math.abs(Number(outstanding?.balance_cents ?? 0)),
    },
    processingPayment: pendingOffSession
      ? {
          id: text(pendingOffSession.row.id),
          invoiceId: text(pendingOffSession.row.invoice_id) || null,
          status: text(pendingOffSession.row.status),
          providerStatus:
            text(pendingOffSession.metadata.provider_status) ||
            text(pendingOffSession.metadata.status) ||
            'pending',
          amountCents: Math.max(0, Number(pendingOffSession.row.amount_cents) || 0),
          createdAt: text(pendingOffSession.row.created_at) || null,
        }
      : null,
    activeRecurringPlans: (planRows.results ?? []).map((row) => ({
      id: text(row.id),
      frequency: text(row.frequency),
      status: text(row.status),
      ongoingPriceCents: Math.max(0, Number(row.ongoing_price_cents) || 0),
      nextVisitDate: text(row.next_visit_date) || null,
    })),
  };
}

export async function setAutomaticPaymentsEnabled(
  db: D1Database,
  actor: AdminActor,
  customerId: string,
  enabled: boolean,
  options: { authorizationId?: string; now?: Date } = {},
): Promise<AutomaticPaymentState> {
  if (!customerId) throw new AdminAuthError(400, 'customer_required');
  if (actor.role !== 'owner' && !actor.permissions.includes('finance.write')) {
    throw new AdminAuthError(403, 'forbidden');
  }
  const customer = await db
    .prepare(
      "SELECT id, primary_branch_id FROM customers WHERE id = ? AND source <> 'financial_system' LIMIT 1",
    )
    .bind(customerId)
    .first<{ id: string; primary_branch_id: string | null }>();
  if (!customer) throw new AdminAuthError(404, 'customer_not_found');
  if (actor.role !== 'owner') {
    if (!actor.branchId || String(customer.primary_branch_id ?? '') !== actor.branchId) {
      throw new AdminAuthError(403, 'forbidden');
    }
  }
  const before = await loadAutomaticPaymentState(
    db,
    customerId,
    options.authorizationId ? { authorizationId: options.authorizationId } : {},
  );
  if (enabled) {
    if (before.enabled && before.ready && !options.authorizationId) return before;
    if (!before.ready || !before.authorization) {
      throw new AdminAuthError(
        409,
        before.prerequisites[0] ?? 'automatic_payment_prerequisites_missing',
      );
    }
    const authorization = await db
      .prepare(
        "SELECT id FROM payment_authorizations WHERE id = ? AND customer_id = ? AND status = 'active' LIMIT 1",
      )
      .bind(before.authorization.id, customerId)
      .first<{ id: string }>();
    if (!authorization) throw new AdminAuthError(409, 'verified_authorization_required');
    const now = (options.now ?? new Date()).toISOString();
    await db
      .prepare(
        `INSERT INTO customer_payment_preferences
         (customer_id, automatic_payments_enabled, authorization_id, enabled_at,
          enabled_by_admin_user_id, disabled_at, disabled_by_admin_user_id, updated_at)
         VALUES (?, 1, ?, ?, ?, NULL, NULL, ?)
         ON CONFLICT(customer_id) DO UPDATE SET
           automatic_payments_enabled = 1,
           authorization_id = excluded.authorization_id,
           enabled_at = excluded.enabled_at,
           enabled_by_admin_user_id = excluded.enabled_by_admin_user_id,
           disabled_at = NULL,
           disabled_by_admin_user_id = NULL,
           updated_at = excluded.updated_at`,
      )
      .bind(customerId, authorization.id, now, actor.id, now)
      .run();
    await audit(db, {
      actorUserId: actor.id,
      action: 'customer.automatic_payments_enabled',
      entityType: 'customer',
      entityId: customerId,
      detail: `previous=${before.enabled ? 'on' : 'off'};new=on;authorization=${authorization.id}`,
    });
    return loadAutomaticPaymentState(db, customerId);
  }
  if (!before.enabled) return before;
  const now = (options.now ?? new Date()).toISOString();
  await db
    .prepare(
      `UPDATE customer_payment_preferences
       SET automatic_payments_enabled = 0, disabled_at = ?, disabled_by_admin_user_id = ?,
           updated_at = ?
       WHERE customer_id = ?`,
    )
    .bind(now, actor.id, now, customerId)
    .run();
  await audit(db, {
    actorUserId: actor.id,
    action: 'customer.automatic_payments_disabled',
    entityType: 'customer',
    entityId: customerId,
    detail: `previous=on;new=off;authorization=${before.authorization?.id ?? ''}`,
  });
  return loadAutomaticPaymentState(db, customerId);
}

export interface OffSessionChargeAuthorization {
  authorization: Record<string, unknown>;
  stripeCustomerId: string;
  stripePaymentMethodId: string;
}

export async function authorizeOffSessionCharge(
  db: D1Database,
  actor: AdminActor,
  invoice: Record<string, unknown>,
  authorizationId: string,
): Promise<OffSessionChargeAuthorization> {
  if (actor.role !== 'owner') {
    if (!actor.branchId || String(invoice.branch_id ?? '') !== actor.branchId) {
      throw new AdminAuthError(403, 'forbidden');
    }
  }
  const invoiceId = text(invoice.id);
  const customerId = text(invoice.customer_id);
  const balance = Math.max(0, Number(invoice.balance_cents) || 0);
  if (balance <= 0) throw new AdminAuthError(409, 'invoice_paid');
  if (!['open', 'partially_paid', 'overdue'].includes(text(invoice.status))) {
    throw new AdminAuthError(409, 'invoice_not_payable');
  }
  const preference = await db
    .prepare('SELECT * FROM customer_payment_preferences WHERE customer_id = ? LIMIT 1')
    .bind(customerId)
    .first<Record<string, unknown>>()
    .catch(() => null);
  if (!preference || Number(preference.automatic_payments_enabled) !== 1) {
    throw new AdminAuthError(409, 'automatic_payments_disabled');
  }
  if (
    text(preference.authorization_id) &&
    text(preference.authorization_id) !== authorizationId
  ) {
    throw new AdminAuthError(409, 'automatic_payments_disabled');
  }
  const authorization = await db
    .prepare(
      `SELECT pa.*, spm.status AS method_status, spm.customer_id AS method_customer_id,
              spm.stripe_customer_id AS method_stripe_customer_id,
              spm.stripe_payment_method_id AS method_stripe_payment_method_id
       FROM payment_authorizations pa
       LEFT JOIN saved_payment_methods spm ON spm.id = pa.saved_payment_method_id
       WHERE pa.id = ? AND pa.customer_id = ? AND pa.status = 'active' LIMIT 1`,
    )
    .bind(authorizationId, customerId)
    .first<Record<string, unknown>>();
  if (!authorization || text(authorization.method_status) !== 'active') {
    throw new AdminAuthError(409, 'valid_authorization_not_found');
  }
  if (text(authorization.method_customer_id) !== customerId) {
    throw new AdminAuthError(409, 'valid_authorization_not_found');
  }
  const customerStripeId = await customerStripeAssociation(db, customerId);
  const methodStripeCustomerId = text(authorization.method_stripe_customer_id);
  const methodStripePaymentMethodId = text(authorization.method_stripe_payment_method_id);
  if (
    !customerStripeId ||
    !methodStripeCustomerId ||
    methodStripeCustomerId !== customerStripeId ||
    !methodStripePaymentMethodId
  ) {
    throw new AdminAuthError(409, 'payment_method_customer_mismatch');
  }
  if (balance > Number(authorization.max_amount_cents)) {
    throw new AdminAuthError(409, 'authorization_amount_exceeded');
  }
  if (Number(authorization.charge_after_service) !== 1) {
    throw new AdminAuthError(409, 'authorization_not_for_after_service');
  }
  if (authorization.property_id) {
    if (!invoice.property_id || text(invoice.property_id) !== text(authorization.property_id)) {
      throw new AdminAuthError(409, 'authorization_property_mismatch');
    }
  }
  if (authorization.service_code) {
    if (text(invoice.service_code) !== text(authorization.service_code)) {
      throw new AdminAuthError(409, 'authorization_service_mismatch');
    }
  }
  if (!invoiceId) throw new AdminAuthError(404, 'invoice_not_found');
  return {
    authorization,
    stripeCustomerId: methodStripeCustomerId,
    stripePaymentMethodId: methodStripePaymentMethodId,
  };
}
