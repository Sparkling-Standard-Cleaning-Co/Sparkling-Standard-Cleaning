import type { D1Database } from './d1.ts';
import type { AdminActor } from './operations.ts';
import { AdminAuthError, audit } from './operations.ts';
import type { StripeBillingEnv } from './stripe-billing.ts';
import { stripeGet, stripeRequestDetailed } from './stripe-billing.ts';
import { createInvoice } from './billing.ts';
import { recomputeInvoiceFinancials } from './refunds.ts';
import {
  customerStripeAssociation,
  effectiveAuthorizationStatus,
} from './automatic-payments.ts';
import { effectiveSavedMethodStatus, loadScopedCustomer } from './payment-methods.ts';
import { parseRecurringVisitSnapshot } from './recurring-addons.ts';

export type CardChargeMode = 'invoice' | 'new_charge';
export type CardChargeInitiator = 'manual' | 'automatic';
export type CardChargeOutcomeStatus =
  | 'pending'
  | 'processing'
  | 'requires_action'
  | 'succeeded'
  | 'declined'
  | 'failed'
  | 'uncertain'
  | 'cancelled';

export interface CardChargeInput {
  customerId: string;
  paymentMethodId: string;
  authorizationId: string;
  mode: CardChargeMode;
  invoiceId?: string;
  amountCents?: number;
  description?: string;
  serviceCode?: string;
  propertyId?: string | null;
  appointmentId?: string | null;
  serviceDate?: string;
  taxCents?: number;
  taxLabel?: string;
  idempotencyKey?: string;
  expectedTotalCents?: number;
}

export interface CardChargePreview {
  mode: CardChargeMode;
  permitted: boolean;
  reasons: string[];
  customer: {
    id: string;
    name: string;
    email: string;
  };
  paymentMethod: {
    id: string;
    brand: string;
    last4: string;
    expMonth: number | null;
    expYear: number | null;
    billingName: string;
    isDefault: boolean;
    status: string;
  };
  authorization: {
    id: string;
    authorizationKind: 'one_time' | 'recurring';
    frequency: string | null;
    status: string;
    effectiveStatus: string;
    amountCents: number;
    maxAmountCents: number;
    serviceCode: string;
    propertyId: string | null;
    collectionTiming: 'before_service' | 'after_service' | 'on_billing_date';
    expiresAt: string | null;
    recurringPlanId: string | null;
    firstChargeDate: string | null;
    signedAt: string | null;
    usedAt: string | null;
  };
  service: {
    code: string;
    description: string;
    propertyId: string | null;
    propertyAddress: string;
    appointmentId: string | null;
    appointmentStatus: string | null;
    serviceDate: string;
    occurrenceKey: string | null;
  };
  amounts: {
    currency: string;
    subtotalCents: number;
    taxCents: number;
    discountCents: number;
    totalCents: number;
  };
  invoice: {
    id: string;
    number: string;
    status: string;
    balanceCents: number;
    totalCents: number;
    subtotalCents: number;
    taxCents: number;
    discountCents: number;
  } | null;
  willCreateInvoice: boolean;
  deployment: { offSessionEnabled: boolean };
}

export interface CardChargeResult {
  requestId?: string;
  paymentId?: string;
  invoiceId?: string;
  invoiceNumber?: string;
  status: CardChargeOutcomeStatus;
  providerStatus?: string;
  clientSecret?: string;
  errorCode?: string;
  duplicate?: boolean;
}

interface CardChargeRow extends Record<string, unknown> {
  id: string;
  idempotency_key: string;
  customer_id: string;
  branch_id: string | null;
  mode: CardChargeMode;
  initiator: CardChargeInitiator;
  invoice_id: string | null;
  authorization_id: string | null;
  saved_payment_method_id: string | null;
  amount_cents: number;
  service_code: string;
  description: string;
  property_id: string | null;
  appointment_id: string | null;
  service_date: string;
  service_occurrence_key: string;
  tax_cents: number;
  tax_label: string;
  payment_id: string | null;
  status: CardChargeOutcomeStatus;
  error_code: string;
  provider_status: string;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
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

function collectionTimingOf(row: Record<string, unknown>): 'before_service' | 'after_service' | 'on_billing_date' {
  const value = text(row.collection_timing);
  if (value === 'before_service' || value === 'after_service' || value === 'on_billing_date') {
    return value;
  }
  return Number(row.charge_after_service) === 1 ? 'after_service' : 'on_billing_date';
}

function branchToday(branchId: string | null, now = new Date()): string {
  const timeZone = branchId === 'branch_tampa' ? 'America/New_York' : 'America/Chicago';
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

function validDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = Date.parse(`${value}T12:00:00Z`);
  return Number.isFinite(parsed);
}

function minimumFrequencyGapDays(frequency: string): number {
  if (frequency === 'weekly') return 5;
  if (frequency === 'biweekly') return 12;
  if (frequency === 'monthly') return 27;
  return 0;
}

function daysBetween(left: string, right: string): number {
  const a = Date.parse(`${left}T12:00:00Z`);
  const b = Date.parse(`${right}T12:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return Number.NaN;
  return Math.round(Math.abs(a - b) / 86_400_000);
}

function propertyAddress(row: Record<string, unknown> | null): string {
  if (!row) return '';
  return [row.line1, row.line2, row.city, row.state, row.postal_code]
    .map(text)
    .filter(Boolean)
    .join(', ');
}

function unique(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))];
}

function mapProviderStatus(status: string): CardChargeOutcomeStatus {
  if (status === 'succeeded') return 'succeeded';
  if (status === 'processing') return 'processing';
  if (status === 'requires_action') return 'requires_action';
  if (status === 'requires_payment_method' || status === 'canceled' || status === 'cancelled') return 'failed';
  if (status === 'declined') return 'declined';
  if (status === 'uncertain') return 'uncertain';
  if (status === 'failed') return 'failed';
  return 'pending';
}

function assertManualFinanceActor(actor: AdminActor | null): AdminActor {
  if (!actor) throw new AdminAuthError(403, 'forbidden');
  if (actor.role !== 'owner' && !actor.permissions.includes('finance.write')) {
    throw new AdminAuthError(403, 'forbidden');
  }
  return actor;
}

interface ChargePlan {
  preview: CardChargePreview;
  input: CardChargeInput;
  customer: Record<string, unknown>;
  branchId: string | null;
  method: Record<string, unknown>;
  authorization: Record<string, unknown>;
  appointment: Record<string, unknown> | null;
  invoice: Record<string, unknown> | null;
  serviceCode: string;
  description: string;
  propertyId: string | null;
  appointmentId: string | null;
  serviceDate: string;
  serviceOccurrenceKey: string;
  taxCents: number;
  taxLabel: string;
  subtotalCents: number;
  discountCents: number;
  totalCents: number;
}

async function buildChargePlan(
  db: D1Database,
  actor: AdminActor | null,
  input: CardChargeInput,
  initiator: CardChargeInitiator,
  now: Date,
  env?: StripeBillingEnv,
): Promise<ChargePlan> {
  if (!input.customerId) throw new AdminAuthError(400, 'customer_required');
  let customer: Record<string, unknown> | null = null;
  if (initiator === 'manual') {
    const manualActor = assertManualFinanceActor(actor);
    const scoped = await loadScopedCustomer(db, manualActor, input.customerId);
    customer = await db
      .prepare(
        `SELECT c.*, b.name AS branch_name FROM customers c
         LEFT JOIN branches b ON b.id = c.primary_branch_id
         WHERE c.id = ? AND c.source <> 'financial_system' LIMIT 1`,
      )
      .bind(scoped.id)
      .first<Record<string, unknown>>();
  } else {
    customer = await db
      .prepare(
        `SELECT c.*, b.name AS branch_name FROM customers c
         LEFT JOIN branches b ON b.id = c.primary_branch_id
         WHERE c.id = ? AND c.source <> 'financial_system' LIMIT 1`,
      )
      .bind(input.customerId)
      .first<Record<string, unknown>>();
  }
  if (!customer) throw new AdminAuthError(404, 'customer_not_found');
  const customerId = String(customer.id);
  const branchId = text(customer.primary_branch_id) || null;
  const customerStripeId = await customerStripeAssociation(db, customerId);
  const contact = await db
    .prepare(
      `SELECT value FROM customer_contacts
       WHERE customer_id = ? AND kind = 'email'
       ORDER BY is_primary DESC, created_at ASC LIMIT 1`,
    )
    .bind(customerId)
    .first<{ value: string }>();
  const customerName =
    [customer.first_name, customer.last_name].filter(Boolean).join(' ').trim() ||
    text(customer.company_name) ||
    text(contact?.value) ||
    'Customer';

  if (!input.paymentMethodId) throw new AdminAuthError(400, 'payment_method_required');
  const method = await db
    .prepare('SELECT * FROM saved_payment_methods WHERE id = ? AND customer_id = ? LIMIT 1')
    .bind(input.paymentMethodId, customerId)
    .first<Record<string, unknown>>();
  if (!method) throw new AdminAuthError(404, 'payment_method_not_found');
  if (!input.authorizationId) throw new AdminAuthError(400, 'authorization_required');
  const authorization = await db
    .prepare('SELECT * FROM payment_authorizations WHERE id = ? AND customer_id = ? LIMIT 1')
    .bind(input.authorizationId, customerId)
    .first<Record<string, unknown>>();
  if (!authorization) throw new AdminAuthError(404, 'authorization_not_found');

  const reasons: string[] = [];
  const methodStatus = effectiveSavedMethodStatus(
    {
      status: text(method.status),
      stripe_customer_id: text(method.stripe_customer_id),
      stripe_payment_method_id: text(method.stripe_payment_method_id),
      exp_month: method.exp_month === null || method.exp_month === undefined ? null : Number(method.exp_month),
      exp_year: method.exp_year === null || method.exp_year === undefined ? null : Number(method.exp_year),
    },
    customerStripeId,
    now,
  );
  if (methodStatus === 'revoked') reasons.push('payment_method_removed');
  else if (methodStatus === 'expired') reasons.push('payment_method_expired');
  else if (methodStatus === 'unavailable') reasons.push('payment_method_unavailable');

  const authEffectiveStatus = effectiveAuthorizationStatus(
    text(authorization.status),
    text(authorization.expires_at) || null,
    now,
  );
  if (authEffectiveStatus === 'revoked') reasons.push('authorization_revoked');
  else if (authEffectiveStatus === 'expired') reasons.push('authorization_expired');
  else if (authEffectiveStatus === 'used') reasons.push('authorization_used');
  else if (authEffectiveStatus !== 'active') reasons.push('verified_authorization_required');
  if (!text(authorization.saved_payment_method_id)) {
    reasons.push('authorization_payment_method_required');
  } else if (text(authorization.saved_payment_method_id) !== text(method.id)) {
    reasons.push('authorization_payment_method_mismatch');
  }
  const authKind = text(authorization.authorization_kind) === 'recurring' ? 'recurring' : 'one_time';
  const authPlanId = text(authorization.recurring_plan_id);
  const authFirstChargeDate = text(authorization.first_charge_date);
  const authFrequency = text(authorization.frequency);
  if (authKind === 'recurring') {
    if (!authPlanId) reasons.push('recurring_authorization_plan_required');
    if (!authFirstChargeDate || !validDate(authFirstChargeDate)) {
      reasons.push('recurring_authorization_first_charge_required');
    }
    if (!['weekly', 'biweekly', 'monthly'].includes(authFrequency)) {
      reasons.push('recurring_frequency_required');
    }
  }
  if (initiator === 'automatic' && authKind !== 'recurring') {
    reasons.push('recurring_authorization_required');
  }

  let invoice: Record<string, unknown> | null = null;
  let appointmentId: string | null = text(input.appointmentId) || null;
  let propertyId: string | null = text(input.propertyId) || null;
  let serviceCode = '';
  let description = '';
  let serviceDate = text(input.serviceDate);
  let subtotalCents = 0;
  let taxCents = 0;
  let discountCents = 0;
  let totalCents = 0;
  let taxLabel = '';
  let serviceOccurrenceKey = '';
  const mode: CardChargeMode = input.mode === 'new_charge' ? 'new_charge' : 'invoice';

  if (mode === 'invoice') {
    if (!input.invoiceId) throw new AdminAuthError(400, 'invoice_required');
    invoice = await db
      .prepare('SELECT * FROM invoices WHERE id = ? AND customer_id = ? LIMIT 1')
      .bind(input.invoiceId, customerId)
      .first<Record<string, unknown>>();
    if (!invoice) throw new AdminAuthError(404, 'invoice_not_found');
    if (parseRecurringVisitSnapshot(text(invoice.recurring_snapshot_json))?.taxResolutionRequired) {
      reasons.push('recurring_addon_tax_unresolved');
    }
    if (actor && actor.role !== 'owner') {
      const invoiceBranch = text(invoice.branch_id) || branchId;
      if (!actor.branchId || invoiceBranch !== actor.branchId) {
        throw new AdminAuthError(403, 'forbidden');
      }
    }
    const status = text(invoice.status);
    const balance = Math.max(0, Number(invoice.balance_cents) || 0);
    if (status === 'paid' || balance <= 0) reasons.push('invoice_paid');
    else if (!['open', 'partially_paid', 'overdue'].includes(status)) reasons.push('invoice_not_payable');
    const pendingAttempt = await db
      .prepare(
        `SELECT id, metadata_json FROM payments
         WHERE invoice_id = ? AND provider = 'stripe' AND status = 'pending'
         ORDER BY created_at DESC, rowid DESC LIMIT 1`,
      )
      .bind(input.invoiceId)
      .first<Record<string, unknown>>();
    if (pendingAttempt) {
      const providerStatus = parseJsonObject(pendingAttempt.metadata_json).provider_status;
      if (providerStatus === 'uncertain') reasons.push('payment_outcome_uncertain');
      else if (providerStatus === 'requires_action') reasons.push('payment_requires_customer_action');
      else reasons.push('invoice_payment_processing');
    }
    appointmentId = text(invoice.appointment_id) || null;
    propertyId = text(invoice.property_id) || null;
    serviceCode = text(invoice.service_code);
    description =
      text(invoice.service_label) ||
      serviceCode.replaceAll(/[-_]+/g, ' ') ||
      `Invoice ${text(invoice.number)}`;
    serviceDate = text(invoice.service_date) || '';
    subtotalCents = Math.max(0, Number(invoice.subtotal_cents) || 0);
    taxCents = Math.max(0, Number(invoice.tax_cents) || 0);
    discountCents = Math.max(0, Number(invoice.discount_cents) || 0);
    totalCents = balance;
    taxLabel = 'Included on invoice';
  } else {
    const amountCents = Number(input.amountCents);
    if (!Number.isInteger(amountCents) || amountCents <= 0 || amountCents > 100_000_000) {
      reasons.push('charge_amount_invalid');
    } else {
      subtotalCents = amountCents;
    }
    const rawTax = input.taxCents === undefined || input.taxCents === null ? 0 : Number(input.taxCents);
    if (!Number.isInteger(rawTax) || rawTax < 0 || rawTax > 100_000_000) {
      reasons.push('tax_amount_invalid');
    } else {
      taxCents = rawTax;
    }
    taxLabel = text(input.taxLabel).slice(0, 120) || (taxCents > 0 ? 'Tax' : '');
    description = text(input.description).slice(0, 300);
    if (!description) reasons.push('charge_description_required');
    serviceCode = text(input.serviceCode).slice(0, 80);
    if (serviceCode) {
      const service = await db
        .prepare('SELECT code FROM services WHERE code = ? AND active = 1 LIMIT 1')
        .bind(serviceCode)
        .first<{ code: string }>();
      if (!service) reasons.push('service_invalid');
    }
    if (!serviceDate) serviceDate = branchToday(branchId, now);
    if (!validDate(serviceDate)) reasons.push('service_date_invalid');
    totalCents = subtotalCents + taxCents;
    if (!Number.isSafeInteger(totalCents) || totalCents <= 0) reasons.push('charge_amount_invalid');
  }

  let appointment: Record<string, unknown> | null = null;
  if (appointmentId) {
    appointment = await db
      .prepare(
        `SELECT id, customer_id, property_id, status, start_at, recurring_plan_id, reference,
                recurring_snapshot_json
         FROM appointments WHERE id = ? AND customer_id = ? LIMIT 1`,
      )
      .bind(appointmentId, customerId)
      .first<Record<string, unknown>>();
    if (!appointment) {
      reasons.push('appointment_invalid');
    } else {
      if (parseRecurringVisitSnapshot(text(appointment.recurring_snapshot_json))?.taxResolutionRequired) {
        reasons.push('recurring_addon_tax_unresolved');
      }
      if (
        propertyId &&
        text(appointment.property_id) &&
        propertyId !== text(appointment.property_id)
      ) {
        reasons.push('appointment_property_mismatch');
      }
      if (!propertyId) propertyId = text(appointment.property_id) || null;
      if (!serviceDate && text(appointment.start_at)) {
        serviceDate = branchToday(branchId, new Date(text(appointment.start_at)));
      }
      if (authKind === 'recurring') {
        const appointmentPlanId = text(appointment.recurring_plan_id);
        if (!appointmentPlanId) {
          reasons.push('appointment_recurring_plan_mismatch');
        } else if (authPlanId && appointmentPlanId !== authPlanId) {
          reasons.push('appointment_recurring_plan_mismatch');
        }
        if (authPlanId) {
          const plan = await db
            .prepare(
              `SELECT id, customer_id, property_id, frequency, service_code, status
               FROM recurring_plans WHERE id = ? AND customer_id = ? LIMIT 1`,
            )
            .bind(authPlanId, customerId)
            .first<Record<string, unknown>>();
          if (!plan) {
            reasons.push('recurring_plan_invalid');
          } else {
            if (text(plan.status) !== 'active') reasons.push('recurring_plan_not_active');
            if (text(plan.frequency) !== authFrequency) {
              reasons.push('authorization_frequency_mismatch');
            }
            if (
              text(plan.property_id) &&
              propertyId &&
              text(plan.property_id) !== propertyId
            ) {
              reasons.push('authorization_property_mismatch');
            }
            if (
              text(plan.service_code) &&
              serviceCode &&
              text(plan.service_code) !== serviceCode
            ) {
              reasons.push('authorization_service_mismatch');
            }
          }
        }
        const occurrence = await db
          .prepare(
            `SELECT id FROM recurring_occurrences
             WHERE plan_id = ? AND appointment_id = ? LIMIT 1`,
          )
          .bind(appointmentPlanId, appointmentId)
          .first<{ id: string }>();
        serviceOccurrenceKey = occurrence?.id
          ? `recurring:${occurrence.id}`
          : `appointment:${text(appointment.id)}`;
      }
    }
  }

  let property: Record<string, unknown> | null = null;
  if (propertyId) {
    property = await db
      .prepare(
        `SELECT id, customer_id, line1, line2, city, state, postal_code, status
         FROM properties WHERE id = ? AND customer_id = ? LIMIT 1`,
      )
      .bind(propertyId, customerId)
      .first<Record<string, unknown>>();
    if (!property || text(property.status) === 'archived') {
      reasons.push('property_invalid');
      property = null;
    }
  }

  const timing = collectionTimingOf(authorization);
  const today = branchToday(branchId, now);
  const requiresCompletedService =
    initiator === 'automatic' || timing === 'after_service' || timing === 'on_billing_date';
  if (requiresCompletedService) {
    if (appointment) {
      if (text(appointment.status) !== 'completed') reasons.push('service_not_completed');
    } else if (!serviceDate || serviceDate > today) {
      reasons.push('service_not_completed');
    }
  }

  if (authorization.property_id) {
    if (!propertyId || propertyId !== text(authorization.property_id)) {
      reasons.push('authorization_property_mismatch');
    }
  }
  if (authorization.service_code) {
    if (serviceCode !== text(authorization.service_code)) {
      reasons.push('authorization_service_mismatch');
    }
  }
  if (authKind === 'recurring' && !serviceOccurrenceKey) {
    reasons.push('service_occurrence_required');
  }
  if (totalCents > Math.max(0, Number(authorization.max_amount_cents) || 0)) {
    reasons.push('authorization_amount_exceeded');
  }
  if (authKind === 'recurring') {
    if (authFirstChargeDate && serviceDate && validDate(serviceDate) && serviceDate < authFirstChargeDate) {
      reasons.push('authorization_before_first_charge_date');
    }
    if (serviceOccurrenceKey) {
      const existingPayment = await db
        .prepare(
          `SELECT id FROM payments
           WHERE service_occurrence_key = ? AND provider = 'stripe'
             AND status IN ('pending', 'succeeded', 'refunded', 'partially_refunded')
           LIMIT 1`,
        )
        .bind(serviceOccurrenceKey)
        .first<{ id: string }>();
      if (existingPayment) reasons.push('service_occurrence_already_charged');
      const existingRequest = await db
        .prepare(
          `SELECT id FROM card_charge_requests
           WHERE service_occurrence_key = ?
             AND status IN ('pending', 'processing', 'requires_action', 'succeeded', 'uncertain')
           LIMIT 1`,
        )
        .bind(serviceOccurrenceKey)
        .first<{ id: string }>();
      if (existingRequest) reasons.push('service_occurrence_already_charged');
    }
    const minimumGap = minimumFrequencyGapDays(authFrequency);
    if (minimumGap > 0 && serviceDate && validDate(serviceDate)) {
      const priorPayments = await db
        .prepare(
          `SELECT id, service_date, metadata_json FROM payments
           WHERE customer_id = ? AND provider = 'stripe'
             AND status IN ('pending', 'succeeded', 'refunded', 'partially_refunded')
             AND service_date <> ''`,
        )
        .bind(customerId)
        .all<Record<string, unknown>>();
      for (const prior of priorPayments.results ?? []) {
        const metadata = parseJsonObject(prior.metadata_json);
        if (text(metadata.authorization_id) !== text(authorization.id)) continue;
        const priorDate = text(prior.service_date);
        const gap = daysBetween(serviceDate, priorDate);
        if (Number.isFinite(gap) && gap < minimumGap) {
          reasons.push('authorization_frequency_violation');
          break;
        }
      }
    }
  }

  const normalizedReasons = unique(reasons);
  const preview: CardChargePreview = {
    mode,
    permitted: normalizedReasons.length === 0,
    reasons: normalizedReasons,
    customer: {
      id: customerId,
      name: customerName,
      email: text(contact?.value),
    },
    paymentMethod: {
      id: text(method.id),
      brand: text(method.brand),
      last4: text(method.last4),
      expMonth: method.exp_month === null || method.exp_month === undefined ? null : Number(method.exp_month),
      expYear: method.exp_year === null || method.exp_year === undefined ? null : Number(method.exp_year),
      billingName: text(method.billing_name),
      isDefault: Number(method.is_default) === 1,
      status: methodStatus,
    },
    authorization: {
      id: text(authorization.id),
      authorizationKind: authKind,
      frequency: text(authorization.frequency) || null,
      status: text(authorization.status),
      effectiveStatus: authEffectiveStatus,
      amountCents: Math.max(0, Number(authorization.amount_cents) || 0),
      maxAmountCents: Math.max(0, Number(authorization.max_amount_cents) || 0),
      serviceCode: text(authorization.service_code),
      propertyId: text(authorization.property_id) || null,
      collectionTiming: timing,
      expiresAt: text(authorization.expires_at) || null,
      recurringPlanId: authPlanId || null,
      firstChargeDate: authFirstChargeDate || null,
      signedAt: text(authorization.signed_at) || null,
      usedAt: text(authorization.used_at) || null,
    },
    service: {
      code: serviceCode,
      description,
      propertyId,
      propertyAddress: propertyAddress(property),
      appointmentId,
      appointmentStatus: appointment ? text(appointment.status) : null,
      serviceDate,
      occurrenceKey: serviceOccurrenceKey || null,
    },
    amounts: {
      currency: 'USD',
      subtotalCents: Math.max(0, subtotalCents),
      taxCents: Math.max(0, taxCents),
      discountCents: Math.max(0, discountCents),
      totalCents: Math.max(0, totalCents),
    },
    invoice: invoice
      ? {
          id: text(invoice.id),
          number: text(invoice.number),
          status: text(invoice.status),
          balanceCents: Math.max(0, Number(invoice.balance_cents) || 0),
          totalCents: Math.max(0, Number(invoice.total_cents) || 0),
          subtotalCents: Math.max(0, Number(invoice.subtotal_cents) || 0),
          taxCents: Math.max(0, Number(invoice.tax_cents) || 0),
          discountCents: Math.max(0, Number(invoice.discount_cents) || 0),
        }
      : null,
    willCreateInvoice: mode === 'new_charge',
    deployment: { offSessionEnabled: env?.ADMIN_STRIPE_OFF_SESSION_ENABLED === 'true' },
  };

  return {
    preview,
    input,
    customer,
    branchId,
    method,
    authorization,
    appointment,
    invoice,
    serviceCode,
    description,
    propertyId,
    appointmentId,
    serviceDate,
    serviceOccurrenceKey,
    taxCents: Math.max(0, taxCents),
    taxLabel,
    subtotalCents: Math.max(0, subtotalCents),
    discountCents: Math.max(0, discountCents),
    totalCents: Math.max(0, totalCents),
  };
}

export async function previewCardCharge(
  db: D1Database,
  actor: AdminActor,
  input: CardChargeInput,
  env?: StripeBillingEnv,
  now = new Date(),
): Promise<CardChargePreview> {
  assertManualFinanceActor(actor);
  const plan = await buildChargePlan(db, actor, input, 'manual', now, env);
  return plan.preview;
}

async function updatePendingOffSession(
  db: D1Database,
  paymentId: string,
  providerStatus: string,
  paymentIntentId: string,
): Promise<void> {
  const payment = await db
    .prepare('SELECT id, metadata_json FROM payments WHERE id = ? LIMIT 1')
    .bind(paymentId)
    .first<Record<string, unknown>>();
  if (!payment) return;
  const metadata = parseJsonObject(payment.metadata_json);
  metadata.provider_status = providerStatus;
  if (paymentIntentId) metadata.payment_intent_id = paymentIntentId;
  await db
    .prepare(
      `UPDATE payments
       SET stripe_payment_intent_id = COALESCE(NULLIF(stripe_payment_intent_id, ''), ?),
           metadata_json = ?
       WHERE id = ? AND status = 'pending'`,
    )
    .bind(paymentIntentId, JSON.stringify(metadata), paymentId)
    .run();
}

async function syncChargeRequest(
  db: D1Database,
  chargeRequestId: string | null,
  input: {
    status: CardChargeOutcomeStatus;
    paymentId?: string | null;
    providerStatus?: string;
    errorCode?: string;
  },
): Promise<void> {
  if (!chargeRequestId) return;
  const now = new Date().toISOString();
  await db
    .prepare(
      `UPDATE card_charge_requests
       SET status = ?,
           payment_id = COALESCE(?, payment_id),
           provider_status = ?,
           error_code = ?,
           updated_at = ?
       WHERE id = ?`,
    )
    .bind(
      input.status,
      input.paymentId ?? null,
      input.providerStatus ?? '',
      input.errorCode ?? '',
      now,
      chargeRequestId,
    )
    .run()
    .catch(() => undefined);
}

async function markOffSessionPaymentFailed(
  db: D1Database,
  paymentId: string,
  errorCode: string,
  actorUserId: string | null,
  paymentIntentId = '',
  outcomeStatus: 'declined' | 'failed' = 'failed',
): Promise<void> {
  const payment = await db
    .prepare('SELECT * FROM payments WHERE id = ? LIMIT 1')
    .bind(paymentId)
    .first<Record<string, unknown>>();
  if (!payment) return;
  const currentStatus = String(payment.status ?? '');
  if (currentStatus === 'succeeded' || currentStatus === 'failed') return;
  const metadata = parseJsonObject(payment.metadata_json);
  metadata.provider_status = outcomeStatus;
  metadata.error_code = errorCode.slice(0, 120);
  metadata.failed_at = new Date().toISOString();
  await db
    .prepare(
      `UPDATE payments
       SET status = 'failed',
           stripe_payment_intent_id = COALESCE(NULLIF(stripe_payment_intent_id, ''), ?),
           metadata_json = ?
       WHERE id = ? AND status = 'pending'`,
    )
    .bind(paymentIntentId, JSON.stringify(metadata), paymentId)
    .run();
  const invoiceId = String(payment.invoice_id ?? metadata.invoice_id ?? '');
  const requestId = text(metadata.charge_request_id) || null;
  if (invoiceId) {
    await audit(db, {
      actorUserId,
      action: 'invoice.off_session_failed',
      entityType: 'invoice',
      entityId: invoiceId,
      detail: `${paymentId}:${metadata.error_code}`,
    });
  }
  await syncChargeRequest(db, requestId, {
    status: outcomeStatus,
    paymentId,
    providerStatus: outcomeStatus,
    errorCode: text(metadata.error_code),
  });
  if (requestId) {
    await audit(db, {
      actorUserId,
      action: 'card_charge.failed',
      entityType: 'card_charge_request',
      entityId: requestId,
      detail: `${paymentId}:${metadata.error_code}`,
    });
  }
}

async function markOffSessionPaymentUncertain(
  db: D1Database,
  paymentId: string,
  errorCode: string,
  actorUserId: string | null,
): Promise<void> {
  const payment = await db
    .prepare('SELECT * FROM payments WHERE id = ? LIMIT 1')
    .bind(paymentId)
    .first<Record<string, unknown>>();
  if (!payment) return;
  if (String(payment.status) !== 'pending') return;
  const metadata = parseJsonObject(payment.metadata_json);
  metadata.provider_status = 'uncertain';
  metadata.error_code = errorCode.slice(0, 120);
  metadata.uncertain_at = new Date().toISOString();
  await db
    .prepare('UPDATE payments SET metadata_json = ? WHERE id = ? AND status = ?')
    .bind(JSON.stringify(metadata), paymentId, 'pending')
    .run();
  const invoiceId = String(payment.invoice_id ?? metadata.invoice_id ?? '');
  const requestId = text(metadata.charge_request_id) || null;
  if (invoiceId) {
    await audit(db, {
      actorUserId,
      action: 'invoice.off_session_uncertain',
      entityType: 'invoice',
      entityId: invoiceId,
      detail: `${paymentId}:${errorCode}`,
    });
  }
  await syncChargeRequest(db, requestId, {
    status: 'uncertain',
    paymentId,
    providerStatus: 'uncertain',
    errorCode,
  });
  if (requestId) {
    await audit(db, {
      actorUserId,
      action: 'card_charge.uncertain',
      entityType: 'card_charge_request',
      entityId: requestId,
      detail: `${paymentId}:${errorCode}`,
    });
  }
}

async function completeOffSessionPayment(
  db: D1Database,
  payment: Record<string, unknown>,
  paymentIntentId: string,
  actorUserId: string | null,
  source: 'admin' | 'webhook' | 'automatic',
): Promise<{ paymentId: string; duplicate: boolean }> {
  const paymentId = String(payment.id ?? '');
  const currentStatus = String(payment.status ?? '');
  if (currentStatus === 'succeeded' || !['pending', 'failed'].includes(currentStatus)) {
    return { paymentId, duplicate: true };
  }
  const metadata = parseJsonObject(payment.metadata_json);
  metadata.provider_status = 'succeeded';
  metadata.reconciled_by = source;
  metadata.reconciled_at = new Date().toISOString();
  const receivedAt = String(payment.received_at ?? '') || new Date().toISOString();
  const amount = Math.max(0, Number(payment.amount_cents) || 0);
  await db
    .prepare(
      `UPDATE payments
       SET status = 'succeeded',
           service_cents = CASE WHEN service_cents > 0 THEN service_cents ELSE ? END,
           stripe_payment_intent_id = COALESCE(NULLIF(stripe_payment_intent_id, ''), ?),
           received_at = COALESCE(received_at, ?),
           metadata_json = ?
       WHERE id = ? AND status IN ('pending', 'failed')`,
    )
    .bind(amount, paymentIntentId, receivedAt, JSON.stringify(metadata), paymentId)
    .run();
  const invoiceId = String(payment.invoice_id ?? metadata.invoice_id ?? '');
  if (invoiceId) {
    await recomputeInvoiceFinancials(db, invoiceId);
  }
  const authorizationId = String(metadata.authorization_id ?? '');
  if (authorizationId) {
    const now = new Date().toISOString();
    const auth = await db
      .prepare('SELECT id, status, authorization_kind FROM payment_authorizations WHERE id = ? LIMIT 1')
      .bind(authorizationId)
      .first<{ id: string; status: string; authorization_kind: string }>();
    if (auth && auth.status === 'active') {
      if (auth.authorization_kind === 'one_time') {
        await db
          .prepare(
            `UPDATE payment_authorizations
             SET status = 'used', used_at = COALESCE(used_at, ?), updated_at = ?
             WHERE id = ? AND status = 'active'`,
          )
          .bind(now, now, authorizationId)
          .run();
      } else {
        await db
          .prepare('UPDATE payment_authorizations SET updated_at = ? WHERE id = ?')
          .bind(now, authorizationId)
          .run();
      }
    }
  }
  const requestId = text(metadata.charge_request_id) || null;
  if (requestId) {
    await syncChargeRequest(db, requestId, {
      status: 'succeeded',
      paymentId,
      providerStatus: 'succeeded',
    });
  }
  if (invoiceId) {
    await audit(db, {
      actorUserId,
      action: 'invoice.off_session_paid',
      entityType: 'invoice',
      entityId: invoiceId,
      detail: `${authorizationId || paymentId}:${source}`,
    });
  }
  if (requestId) {
    await audit(db, {
      actorUserId,
      action: 'card_charge.succeeded',
      entityType: 'card_charge_request',
      entityId: requestId,
      detail: `${paymentId}:${amount}:${source}`,
    });
  }
  return { paymentId, duplicate: false };
}

interface OffSessionAttemptParams {
  db: D1Database;
  env: StripeBillingEnv;
  invoice: Record<string, unknown>;
  authorization: Record<string, unknown>;
  method: Record<string, unknown>;
  actorUserId: string | null;
  initiator: CardChargeInitiator;
  chargeRequestId?: string | null;
  serviceOccurrenceKey?: string;
  serviceDate?: string;
}

async function runOffSessionAttempt(params: OffSessionAttemptParams): Promise<CardChargeResult> {
  const { db, env, invoice, authorization, method, actorUserId, initiator } = params;
  const chargeRequestId = params.chargeRequestId ?? null;
  const serviceOccurrenceKey = text(params.serviceOccurrenceKey);
  const serviceDate = text(params.serviceDate) || text(invoice.service_date);
  const invoiceId = text(invoice.id);
  const customerId = text(invoice.customer_id);
  const authorizationId = text(authorization.id);
  const existing = await db
    .prepare(
      `SELECT id, status, stripe_payment_intent_id, metadata_json
       FROM payments
       WHERE invoice_id = ? AND provider = 'stripe' AND idempotency_key LIKE ?
       ORDER BY created_at DESC, rowid DESC`,
    )
    .bind(invoiceId, `stripe-offsession:${invoiceId}:%`)
    .all<Record<string, unknown>>();
  const existingRows = existing.results ?? [];
  const existingSucceeded = existingRows.find((row) => String(row.status) === 'succeeded');
  if (existingSucceeded) {
    const paymentId = String(existingSucceeded.id);
    await syncChargeRequest(db, chargeRequestId, {
      status: 'succeeded',
      paymentId,
      providerStatus: 'succeeded',
    });
    return {
      ...(chargeRequestId ? { requestId: chargeRequestId } : {}),
      paymentId,
      invoiceId,
      status: 'succeeded',
      providerStatus: 'succeeded',
      duplicate: true,
    };
  }
  const existingPending = existingRows.find((row) => String(row.status) === 'pending');
  if (existingPending) {
    const metadata = parseJsonObject(existingPending.metadata_json);
    const providerStatus = text(metadata.provider_status) || 'pending';
    const status = mapProviderStatus(providerStatus);
    const paymentId = String(existingPending.id);
    await syncChargeRequest(db, chargeRequestId, {
      status,
      paymentId,
      providerStatus,
      ...(text(metadata.error_code) ? { errorCode: text(metadata.error_code) } : {}),
    });
    return {
      ...(chargeRequestId ? { requestId: chargeRequestId } : {}),
      paymentId,
      invoiceId,
      status,
      providerStatus,
      ...(text(metadata.error_code) ? { errorCode: text(metadata.error_code) } : {}),
      duplicate: true,
    };
  }

  const freshInvoice = await db
    .prepare('SELECT * FROM invoices WHERE id = ? LIMIT 1')
    .bind(invoiceId)
    .first<Record<string, unknown>>();
  if (!freshInvoice) throw new AdminAuthError(404, 'invoice_not_found');
  const freshStatus = text(freshInvoice.status);
  if (freshStatus === 'paid') throw new AdminAuthError(409, 'invoice_paid');
  if (!['open', 'partially_paid', 'overdue'].includes(freshStatus)) {
    throw new AdminAuthError(409, 'invoice_not_payable');
  }
  const balance = Math.max(0, Number(freshInvoice.balance_cents) || 0);
  if (balance <= 0) throw new AdminAuthError(409, 'invoice_paid');
  const stripeCustomerId = text(method.stripe_customer_id);
  const stripePaymentMethodId = text(method.stripe_payment_method_id);
  if (!stripeCustomerId || !stripePaymentMethodId) {
    throw new AdminAuthError(409, 'payment_method_unavailable');
  }
  const attemptNumber = existingRows.filter((row) => String(row.status) === 'failed').length + 1;
  const suffix = chargeRequestId ? `request:${chargeRequestId}` : String(attemptNumber);
  const idempotencyKey = `stripe-offsession:${invoiceId}:${balance}:${authorizationId}:${suffix}`;
  const paymentId = `payment_${crypto.randomUUID()}`;
  const initialMetadata = {
    source: 'off_session',
    initiator,
    provider_status: 'pending',
    invoice_id: invoiceId,
    authorization_id: authorizationId,
    saved_payment_method_id: text(method.id),
    payment_id: paymentId,
    charge_request_id: chargeRequestId || '',
    attempt: chargeRequestId ? 1 : attemptNumber,
    service_amount_cents: balance,
    tip_cents: 0,
    service_date: serviceDate,
    service_occurrence_key: serviceOccurrenceKey,
  };
  try {
    await db
      .prepare(
        `INSERT INTO payments
         (id, branch_id, customer_id, invoice_id, appointment_id, provider, status, amount_cents,
          service_cents, tip_cents, currency, stripe_customer_id, idempotency_key,
          created_by_admin_user_id, metadata_json, service_occurrence_key, service_date)
         VALUES (?, ?, ?, ?, ?, 'stripe', 'pending', ?, ?, 0, 'USD', ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        paymentId,
        freshInvoice.branch_id ?? null,
        customerId,
        invoiceId,
        freshInvoice.appointment_id ?? null,
        balance,
        balance,
        stripeCustomerId,
        idempotencyKey,
        actorUserId,
        JSON.stringify(initialMetadata),
        serviceOccurrenceKey,
        serviceDate,
      )
      .run();
  } catch {
    const raced = await db
      .prepare(
        `SELECT id, status, metadata_json FROM payments
         WHERE invoice_id = ? AND provider = 'stripe' AND idempotency_key LIKE ?
         ORDER BY created_at DESC, rowid DESC`,
      )
      .bind(invoiceId, `stripe-offsession:${invoiceId}:%`)
      .all<Record<string, unknown>>();
    const rows = raced.results ?? [];
    const winner =
      rows.find((row) => String(row.status) === 'succeeded') ??
      rows.find((row) => String(row.status) === 'pending');
    if (winner) {
      const status = String(winner.status) === 'succeeded'
        ? 'succeeded'
        : mapProviderStatus(text(parseJsonObject(winner.metadata_json).provider_status) || 'pending');
      await syncChargeRequest(db, chargeRequestId, {
        status,
        paymentId: String(winner.id),
      });
      return {
        ...(chargeRequestId ? { requestId: chargeRequestId } : {}),
        paymentId: String(winner.id),
        invoiceId,
        status,
        duplicate: true,
      };
    }
    if (serviceOccurrenceKey) {
      const occurrence = await db
        .prepare(
          `SELECT id, status FROM payments
           WHERE service_occurrence_key = ? AND provider = 'stripe'
             AND status IN ('pending', 'succeeded', 'refunded', 'partially_refunded')
           LIMIT 1`,
        )
        .bind(serviceOccurrenceKey)
        .first<{ id: string; status: string }>();
      if (occurrence) {
        await syncChargeRequest(db, chargeRequestId, {
          status: 'failed',
          providerStatus: 'failed',
          errorCode: 'service_occurrence_already_charged',
        });
        throw new AdminAuthError(409, 'service_occurrence_already_charged');
      }
    }
    throw new AdminAuthError(409, 'payment_attempt_conflict');
  }
  await syncChargeRequest(db, chargeRequestId, {
    status: 'processing',
    paymentId,
    providerStatus: 'pending',
  });

  const form = new URLSearchParams();
  form.set('amount', String(balance));
  form.set('currency', 'usd');
  form.set('customer', stripeCustomerId);
  form.set('payment_method', stripePaymentMethodId);
  form.set('off_session', 'true');
  form.set('confirm', 'true');
  form.set('metadata[invoice_id]', invoiceId);
  form.set('metadata[authorization_id]', authorizationId);
  form.set('metadata[payment_id]', paymentId);
  form.set('metadata[source]', 'off_session');
  form.set('metadata[initiator]', initiator);
  form.set('metadata[attempt]', String(initialMetadata.attempt));
  if (chargeRequestId) form.set('metadata[charge_request_id]', chargeRequestId);

  let response: { ok: boolean; status: number; data: Record<string, unknown> };
  try {
    response = await stripeRequestDetailed(env, 'payment_intents', form, idempotencyKey);
  } catch (error) {
    if (error instanceof AdminAuthError && error.code === 'stripe_not_configured') {
      await markOffSessionPaymentFailed(db, paymentId, 'stripe_not_configured', actorUserId);
      throw error;
    }
    await markOffSessionPaymentUncertain(db, paymentId, 'provider_unreachable', actorUserId);
    return {
      ...(chargeRequestId ? { requestId: chargeRequestId } : {}),
      paymentId,
      invoiceId,
      status: 'uncertain',
      providerStatus: 'uncertain',
      errorCode: 'provider_unreachable',
    };
  }
  if (!response.ok) {
    const error = (response.data.error ?? {}) as Record<string, unknown>;
    const code = String(error.code ?? error.message ?? 'stripe_failed').slice(0, 120);
    const errorIntent =
      error.payment_intent && typeof error.payment_intent === 'object'
        ? (error.payment_intent as Record<string, unknown>)
        : null;
    const intentId = String(errorIntent?.id ?? '');
    if (code === 'authentication_required') {
      await updatePendingOffSession(db, paymentId, 'requires_action', intentId);
      await syncChargeRequest(db, chargeRequestId, {
        status: 'requires_action',
        paymentId,
        providerStatus: 'requires_action',
      });
      await audit(db, {
        actorUserId,
        action: 'invoice.off_session_authentication_required',
        entityType: 'invoice',
        entityId: invoiceId,
        detail: `${paymentId}:${authorizationId}`,
      });
      const clientSecret = String(errorIntent?.client_secret ?? '');
      return {
        ...(chargeRequestId ? { requestId: chargeRequestId } : {}),
        paymentId,
        invoiceId,
        status: 'requires_action',
        providerStatus: 'requires_action',
        ...(clientSecret ? { clientSecret } : {}),
      };
    }
    if (response.status >= 500 || response.status === 429) {
      await markOffSessionPaymentUncertain(db, paymentId, code, actorUserId);
      return {
        ...(chargeRequestId ? { requestId: chargeRequestId } : {}),
        paymentId,
        invoiceId,
        status: 'uncertain',
        providerStatus: 'uncertain',
        errorCode: code,
      };
    }
    const declined = response.status === 402 || /declined|insufficient_funds|expired_card|incorrect_cvc|processing_error/i.test(code);
    await markOffSessionPaymentFailed(
      db,
      paymentId,
      code,
      actorUserId,
      intentId,
      declined ? 'declined' : 'failed',
    );
    return {
      ...(chargeRequestId ? { requestId: chargeRequestId } : {}),
      paymentId,
      invoiceId,
      status: declined ? 'declined' : 'failed',
      providerStatus: declined ? 'declined' : 'failed',
      errorCode: code,
    };
  }

  const status = String(response.data.status ?? '');
  const paymentIntentId = String(response.data.id ?? '');
  const clientSecret = String(response.data.client_secret ?? '');
  if (status === 'succeeded') {
    const pending = await db
      .prepare('SELECT * FROM payments WHERE id = ? LIMIT 1')
      .bind(paymentId)
      .first<Record<string, unknown>>();
    if (pending) {
      await completeOffSessionPayment(
        db,
        pending,
        paymentIntentId,
        actorUserId,
        initiator === 'automatic' ? 'automatic' : 'admin',
      );
    }
    return {
      ...(chargeRequestId ? { requestId: chargeRequestId } : {}),
      paymentId,
      invoiceId,
      status: 'succeeded',
      providerStatus: 'succeeded',
    };
  }
  if (status === 'requires_action') {
    await updatePendingOffSession(db, paymentId, 'requires_action', paymentIntentId);
    await syncChargeRequest(db, chargeRequestId, {
      status: 'requires_action',
      paymentId,
      providerStatus: 'requires_action',
    });
    await audit(db, {
      actorUserId,
      action: 'invoice.off_session_authentication_required',
      entityType: 'invoice',
      entityId: invoiceId,
      detail: `${paymentId}:${authorizationId}`,
    });
    return {
      ...(chargeRequestId ? { requestId: chargeRequestId } : {}),
      paymentId,
      invoiceId,
      status: 'requires_action',
      providerStatus: 'requires_action',
      ...(clientSecret ? { clientSecret } : {}),
    };
  }
  if (status === 'processing') {
    await updatePendingOffSession(db, paymentId, 'processing', paymentIntentId);
    await syncChargeRequest(db, chargeRequestId, {
      status: 'processing',
      paymentId,
      providerStatus: 'processing',
    });
    await audit(db, {
      actorUserId,
      action: 'invoice.off_session_processing',
      entityType: 'invoice',
      entityId: invoiceId,
      detail: `${paymentId}:${authorizationId}`,
    });
    return {
      ...(chargeRequestId ? { requestId: chargeRequestId } : {}),
      paymentId,
      invoiceId,
      status: 'processing',
      providerStatus: 'processing',
    };
  }
  await markOffSessionPaymentFailed(
    db,
    paymentId,
    status || 'failed',
    actorUserId,
    paymentIntentId,
    'failed',
  );
  return {
    ...(chargeRequestId ? { requestId: chargeRequestId } : {}),
    paymentId,
    invoiceId,
    status: 'failed',
    providerStatus: status || 'failed',
    errorCode: status || 'failed',
  };
}

async function outcomeFromRequest(
  db: D1Database,
  row: CardChargeRow,
): Promise<CardChargeResult> {
  const paymentId = text(row.payment_id) || undefined;
  let invoiceNumber: string | undefined;
  if (row.invoice_id) {
    const invoice = await db
      .prepare('SELECT number FROM invoices WHERE id = ? LIMIT 1')
      .bind(row.invoice_id)
      .first<{ number: string }>();
    invoiceNumber = invoice?.number;
  }
  let clientSecret: string | undefined;
  if (paymentId) {
    const payment = await db
      .prepare('SELECT stripe_payment_intent_id, metadata_json FROM payments WHERE id = ? LIMIT 1')
      .bind(paymentId)
      .first<{ stripe_payment_intent_id: string | null; metadata_json: string | null }>();
    if (text(row.status) === 'requires_action' && payment) {
      // Client secret is never persisted; surface only the actionable status.
      clientSecret = undefined;
    }
  }
  return {
    requestId: row.id,
    ...(paymentId ? { paymentId } : {}),
    ...(row.invoice_id ? { invoiceId: row.invoice_id } : {}),
    ...(invoiceNumber ? { invoiceNumber } : {}),
    status: row.status === 'pending' ? 'processing' : row.status,
    ...(row.provider_status ? { providerStatus: row.provider_status } : {}),
    ...(row.error_code ? { errorCode: row.error_code } : {}),
    ...(clientSecret ? { clientSecret } : {}),
    duplicate: true,
  };
}

function requestMatchesInput(row: CardChargeRow, input: CardChargeInput): boolean {
  if (row.customer_id !== input.customerId) return false;
  if (row.mode !== (input.mode === 'new_charge' ? 'new_charge' : 'invoice')) return false;
  if (row.authorization_id !== input.authorizationId) return false;
  if (row.saved_payment_method_id !== input.paymentMethodId) return false;
  if (row.mode === 'invoice') {
    return row.invoice_id === (input.invoiceId ?? null);
  }
  const expectedTotal =
    Number(input.amountCents) > 0
      ? Number(input.amountCents) + (Number(input.taxCents) || 0)
      : null;
  if (expectedTotal !== null && Number(row.amount_cents) !== expectedTotal) return false;
  if (row.description !== text(input.description).slice(0, 300)) return false;
  if (row.service_code !== text(input.serviceCode).slice(0, 80)) return false;
  if (text(input.propertyId) && (row.property_id ?? null) !== text(input.propertyId)) return false;
  if (text(input.appointmentId) && (row.appointment_id ?? null) !== text(input.appointmentId)) return false;
  if (text(input.serviceDate) && row.service_date !== text(input.serviceDate)) return false;
  if (Number(row.tax_cents) !== (Number(input.taxCents) || 0)) return false;
  return true;
}

async function executeCardCharge(
  db: D1Database,
  actor: AdminActor | null,
  input: CardChargeInput,
  env: StripeBillingEnv,
  initiator: CardChargeInitiator,
): Promise<CardChargeResult> {
  if (env.ADMIN_STRIPE_OFF_SESSION_ENABLED !== 'true') {
    throw new AdminAuthError(503, 'off_session_disabled');
  }
  if (
    initiator === 'automatic' &&
    env.ADMIN_STRIPE_AUTOMATIC_COLLECTION_ENABLED !== 'true'
  ) {
    throw new AdminAuthError(503, 'automatic_collection_disabled');
  }
  if (initiator === 'manual') assertManualFinanceActor(actor);
  if (initiator === 'automatic' && input.mode !== 'invoice') {
    throw new AdminAuthError(400, 'automatic_invoice_only');
  }
  const idempotencyKey = text(input.idempotencyKey);
  if (!idempotencyKey || idempotencyKey.length > 200) {
    throw new AdminAuthError(400, 'idempotency_key_required');
  }
  if (initiator === 'automatic') {
    const preference = await db
      .prepare('SELECT * FROM customer_payment_preferences WHERE customer_id = ? LIMIT 1')
      .bind(input.customerId)
      .first<Record<string, unknown>>()
      .catch(() => null);
    if (!preference || Number(preference.automatic_payments_enabled) !== 1) {
      throw new AdminAuthError(409, 'automatic_payments_disabled');
    }
    if (
      text(preference.authorization_id) &&
      text(preference.authorization_id) !== input.authorizationId
    ) {
      throw new AdminAuthError(409, 'automatic_payments_disabled');
    }
  }
  const existing = await db
    .prepare('SELECT * FROM card_charge_requests WHERE idempotency_key = ? LIMIT 1')
    .bind(idempotencyKey)
    .first<CardChargeRow>();
  if (existing) {
    if (!requestMatchesInput(existing, input)) {
      throw new AdminAuthError(409, 'charge_idempotency_conflict');
    }
    return outcomeFromRequest(db, existing);
  }
  const now = new Date();
  const plan = await buildChargePlan(db, actor, input, initiator, now, env);
  if (!plan.preview.permitted) {
    throw new AdminAuthError(
      409,
      plan.preview.reasons[0] ?? 'charge_not_permitted',
    );
  }
  if (
    input.expectedTotalCents !== undefined &&
    Number(input.expectedTotalCents) !== plan.totalCents
  ) {
    throw new AdminAuthError(409, 'preview_changed');
  }
  const requestId = `charge_${crypto.randomUUID()}`;
  const createdAt = now.toISOString();
  try {
    await db
      .prepare(
        `INSERT INTO card_charge_requests
         (id, idempotency_key, customer_id, branch_id, mode, initiator, invoice_id,
          authorization_id, saved_payment_method_id, amount_cents, service_code, description,
          property_id, appointment_id, service_date, service_occurrence_key, tax_cents, tax_label,
          status, created_by_admin_user_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
      )
      .bind(
        requestId,
        idempotencyKey,
        input.customerId,
        plan.branchId,
        plan.preview.mode,
        initiator,
        plan.preview.mode === 'invoice' ? plan.invoice?.id ?? null : null,
        input.authorizationId,
        input.paymentMethodId,
        plan.totalCents,
        plan.serviceCode,
        plan.description,
        plan.propertyId,
        plan.appointmentId,
        plan.serviceDate,
        plan.serviceOccurrenceKey,
        plan.taxCents,
        plan.taxLabel,
        actor?.id ?? null,
        createdAt,
        createdAt,
      )
      .run();
  } catch {
    const raced = await db
      .prepare('SELECT * FROM card_charge_requests WHERE idempotency_key = ? LIMIT 1')
      .bind(idempotencyKey)
      .first<CardChargeRow>();
    if (raced && requestMatchesInput(raced, input)) return outcomeFromRequest(db, raced);
    if (plan.serviceOccurrenceKey) {
      const occurrence = await db
        .prepare(
          `SELECT id FROM card_charge_requests
           WHERE service_occurrence_key = ?
             AND status IN ('pending', 'processing', 'requires_action', 'succeeded', 'uncertain')
           LIMIT 1`,
        )
        .bind(plan.serviceOccurrenceKey)
        .first<{ id: string }>();
      if (occurrence) throw new AdminAuthError(409, 'service_occurrence_already_charged');
    }
    throw new AdminAuthError(409, 'charge_idempotency_conflict');
  }

  let invoice = plan.invoice;
  let invoiceNumber = invoice ? text(invoice.number) : '';
  try {
    if (plan.preview.mode === 'new_charge') {
      const created = await createInvoice(db, actor!, {
        customerId: String(plan.customer.id),
        ...(plan.propertyId ? { propertyId: plan.propertyId } : {}),
        ...(plan.appointmentId ? { appointmentId: plan.appointmentId } : {}),
        serviceCode: plan.serviceCode || undefined,
        serviceLabel: plan.description,
        serviceDate: plan.serviceDate,
        lines: [
          {
            kind: 'service',
            description: plan.description,
            quantity: 1,
            unitAmountCents: plan.subtotalCents,
            totalCents: plan.subtotalCents,
          },
          ...(plan.taxCents > 0
            ? [
                {
                  kind: 'tax',
                  description: plan.taxLabel || 'Tax',
                  quantity: 1,
                  unitAmountCents: plan.taxCents,
                  totalCents: plan.taxCents,
                },
              ]
            : []),
        ],
        additionalStatements: ({ id: createdInvoiceId }: { id: string; number: string; totalCents: number }) => [
          db
            .prepare(
              `UPDATE card_charge_requests
               SET invoice_id = ?, status = 'processing', updated_at = ?
               WHERE id = ?`,
            )
            .bind(createdInvoiceId, new Date().toISOString(), requestId),
        ],
      });
      invoiceNumber = created.number;
      invoice = await db
        .prepare('SELECT * FROM invoices WHERE id = ? LIMIT 1')
        .bind(created.id)
        .first<Record<string, unknown>>();
      if (!invoice) throw new AdminAuthError(500, 'invoice_creation_failed');
    } else if (invoice) {
      await db
        .prepare(
          `UPDATE card_charge_requests
           SET status = 'processing', updated_at = ?
           WHERE id = ?`,
        )
        .bind(new Date().toISOString(), requestId)
        .run();
    }
  } catch (error) {
    await syncChargeRequest(db, requestId, {
      status: 'failed',
      providerStatus: 'failed',
      errorCode: error instanceof AdminAuthError ? error.code : 'invoice_creation_failed',
    });
    throw error;
  }
  if (!invoice) throw new AdminAuthError(404, 'invoice_not_found');
  try {
    const result = await runOffSessionAttempt({
      db,
      env,
      invoice,
      authorization: plan.authorization,
      method: plan.method,
      actorUserId: actor?.id ?? null,
      initiator,
      chargeRequestId: requestId,
      serviceOccurrenceKey: plan.serviceOccurrenceKey,
      serviceDate: plan.serviceDate,
    });
    return {
      ...result,
      requestId,
      invoiceId: result.invoiceId ?? String(invoice.id),
      ...(invoiceNumber ? { invoiceNumber } : {}),
    };
  } catch (error) {
    const code = error instanceof AdminAuthError ? error.code : 'charge_failed';
    const current = await db
      .prepare('SELECT status FROM card_charge_requests WHERE id = ? LIMIT 1')
      .bind(requestId)
      .first<{ status: string }>();
    if (!current || ['pending', 'processing'].includes(current.status)) {
      await syncChargeRequest(db, requestId, {
        status: 'failed',
        providerStatus: 'failed',
        errorCode: code,
      });
    }
    throw error;
  }
}

export async function chargeCard(
  db: D1Database,
  actor: AdminActor,
  input: CardChargeInput,
  env: StripeBillingEnv,
): Promise<CardChargeResult> {
  return executeCardCharge(db, actor, input, env, 'manual');
}

export async function collectAuthorizedInvoiceAutomatically(
  db: D1Database,
  invoiceId: string,
  authorizationId: string,
  env: StripeBillingEnv,
): Promise<CardChargeResult> {
  const invoice = await db
    .prepare('SELECT id, customer_id, balance_cents FROM invoices WHERE id = ? LIMIT 1')
    .bind(invoiceId)
    .first<{ id: string; customer_id: string; balance_cents: number }>();
  if (!invoice) throw new AdminAuthError(404, 'invoice_not_found');
  const authorization = await db
    .prepare(
      'SELECT id, saved_payment_method_id FROM payment_authorizations WHERE id = ? AND customer_id = ? LIMIT 1',
    )
    .bind(authorizationId, invoice.customer_id)
    .first<{ id: string; saved_payment_method_id: string | null }>();
  if (!authorization?.saved_payment_method_id) {
    throw new AdminAuthError(409, 'valid_authorization_not_found');
  }
  return executeCardCharge(
    db,
    null,
    {
      customerId: invoice.customer_id,
      paymentMethodId: authorization.saved_payment_method_id,
      authorizationId,
      mode: 'invoice',
      invoiceId,
      idempotencyKey: `automatic:${invoiceId}:${authorizationId}`,
    },
    env,
    'automatic',
  );
}

export async function chargeInvoiceWithAuthorization(
  db: D1Database,
  actor: AdminActor,
  invoiceId: string,
  authorizationId: string,
  env: StripeBillingEnv,
): Promise<{ paymentId: string; status: string; clientSecret?: string }> {
  if (env.ADMIN_STRIPE_OFF_SESSION_ENABLED !== 'true') {
    throw new AdminAuthError(503, 'off_session_disabled');
  }
  assertManualFinanceActor(actor);
  const invoice = await db
    .prepare('SELECT * FROM invoices WHERE id = ? LIMIT 1')
    .bind(invoiceId)
    .first<Record<string, unknown>>();
  if (!invoice) throw new AdminAuthError(404, 'invoice_not_found');
  if (actor.role !== 'owner') {
    if (!actor.branchId || String(invoice.branch_id ?? '') !== actor.branchId) {
      throw new AdminAuthError(403, 'forbidden');
    }
  }
  const existing = await db
    .prepare(
      `SELECT id, status, metadata_json FROM payments
       WHERE invoice_id = ? AND provider = 'stripe' AND idempotency_key LIKE ?
       ORDER BY created_at DESC, rowid DESC`,
    )
    .bind(invoiceId, `stripe-offsession:${invoiceId}:%`)
    .all<Record<string, unknown>>();
  const rows = existing.results ?? [];
  const succeeded = rows.find((row) => String(row.status) === 'succeeded');
  if (succeeded) return { paymentId: String(succeeded.id), status: 'succeeded' };
  const pending = rows.find((row) => String(row.status) === 'pending');
  if (pending) {
    const providerStatus = text(parseJsonObject(pending.metadata_json).provider_status) || 'pending';
    return {
      paymentId: String(pending.id),
      status:
        providerStatus === 'requires_action'
          ? 'requires_action'
          : providerStatus === 'processing'
            ? 'processing'
            : providerStatus === 'uncertain'
              ? 'uncertain'
              : 'pending',
    };
  }
  const authorization = await db
    .prepare(
      `SELECT id, saved_payment_method_id FROM payment_authorizations
       WHERE id = ? AND customer_id = ? LIMIT 1`,
    )
    .bind(authorizationId, invoice.customer_id)
    .first<{ id: string; saved_payment_method_id: string | null }>();
  if (!authorization?.saved_payment_method_id) {
    throw new AdminAuthError(409, 'valid_authorization_not_found');
  }
  const plan = await buildChargePlan(
    db,
    actor,
    {
      customerId: text(invoice.customer_id),
      paymentMethodId: authorization.saved_payment_method_id,
      authorizationId,
      mode: 'invoice',
      invoiceId,
    },
    'manual',
    new Date(),
    env,
  );
  if (!plan.preview.permitted) {
    throw new AdminAuthError(409, plan.preview.reasons[0] ?? 'charge_not_permitted');
  }
  const result = await runOffSessionAttempt({
    db,
    env,
    invoice: plan.invoice!,
    authorization: plan.authorization,
    method: plan.method,
    actorUserId: actor.id,
    initiator: 'manual',
    chargeRequestId: null,
    serviceOccurrenceKey: plan.serviceOccurrenceKey,
    serviceDate: plan.serviceDate,
  });
  if (result.status === 'succeeded') {
    return { paymentId: result.paymentId!, status: 'succeeded' };
  }
  if (result.status === 'requires_action') {
    return {
      paymentId: result.paymentId!,
      status: 'requires_action',
      ...(result.clientSecret ? { clientSecret: result.clientSecret } : {}),
    };
  }
  if (result.status === 'processing' || result.status === 'pending') {
    return { paymentId: result.paymentId!, status: result.status };
  }
  if (result.status === 'uncertain') {
    throw new AdminAuthError(502, 'payment_outcome_uncertain');
  }
  if (result.status === 'declined') {
    throw new AdminAuthError(402, result.errorCode || 'off_session_failed');
  }
  throw new AdminAuthError(502, result.errorCode || 'off_session_failed');
}

export async function reconcileCardChargeRequest(
  db: D1Database,
  actor: AdminActor,
  requestId: string,
  env: StripeBillingEnv,
): Promise<CardChargeResult> {
  assertManualFinanceActor(actor);
  const row = await db
    .prepare('SELECT * FROM card_charge_requests WHERE id = ? LIMIT 1')
    .bind(requestId)
    .first<CardChargeRow>();
  if (!row) throw new AdminAuthError(404, 'charge_request_not_found');
  const invoice = row.invoice_id
    ? await db.prepare('SELECT customer_id, branch_id FROM invoices WHERE id = ? LIMIT 1').bind(row.invoice_id).first<{ customer_id: string; branch_id: string | null }>()
    : null;
  if (actor.role !== 'owner') {
    if (!actor.branchId || (row.branch_id ?? invoice?.branch_id ?? '') !== actor.branchId) {
      throw new AdminAuthError(403, 'forbidden');
    }
  }
  if (['succeeded', 'failed', 'declined', 'cancelled'].includes(text(row.status))) {
    return outcomeFromRequest(db, row);
  }
  if (!row.payment_id) return outcomeFromRequest(db, row);
  const payment = await db
    .prepare('SELECT * FROM payments WHERE id = ? LIMIT 1')
    .bind(row.payment_id)
    .first<Record<string, unknown>>();
  if (!payment) return outcomeFromRequest(db, row);
  if (String(payment.status) === 'succeeded' || String(payment.status) === 'failed') {
    return outcomeFromRequest(db, row);
  }
  const paymentIntentId = text(payment.stripe_payment_intent_id);
  if (!paymentIntentId) {
    return outcomeFromRequest(db, row);
  }
  try {
    const intent = await stripeGet(env, `payment_intents/${encodeURIComponent(paymentIntentId)}`);
    const status = String(intent.status ?? '');
    const metadata = parseJsonObject(payment.metadata_json);
    if (status === 'succeeded') {
      await completeOffSessionPayment(db, payment, paymentIntentId, actor.id, 'admin');
      await audit(db, {
        actorUserId: actor.id,
        action: 'card_charge.reconciled',
        entityType: 'card_charge_request',
        entityId: requestId,
        detail: 'succeeded',
      });
      return {
        requestId,
        paymentId: String(payment.id),
        ...(row.invoice_id ? { invoiceId: row.invoice_id } : {}),
        status: 'succeeded',
        providerStatus: 'succeeded',
      };
    }
    if (status === 'requires_action') {
      await updatePendingOffSession(db, String(payment.id), 'requires_action', paymentIntentId);
      await syncChargeRequest(db, requestId, {
        status: 'requires_action',
        paymentId: String(payment.id),
        providerStatus: 'requires_action',
      });
    } else if (status === 'processing') {
      await updatePendingOffSession(db, String(payment.id), 'processing', paymentIntentId);
      await syncChargeRequest(db, requestId, {
        status: 'processing',
        paymentId: String(payment.id),
        providerStatus: 'processing',
      });
    } else if (status === 'canceled' || status === 'requires_payment_method') {
      const errorCode = text(metadata.error_code) || status;
      await markOffSessionPaymentFailed(
        db,
        String(payment.id),
        errorCode,
        actor.id,
        paymentIntentId,
        'failed',
      );
    }
    await audit(db, {
      actorUserId: actor.id,
      action: 'card_charge.reconciled',
      entityType: 'card_charge_request',
      entityId: requestId,
      detail: status || 'unknown',
    });
  } catch {
    // Provider lookup failure leaves the uncertain outcome intact; no new charge is submitted.
  }
  const refreshed = await db
    .prepare('SELECT * FROM card_charge_requests WHERE id = ? LIMIT 1')
    .bind(requestId)
    .first<CardChargeRow>();
  return refreshed ? outcomeFromRequest(db, refreshed) : outcomeFromRequest(db, row);
}

export async function reconcileOffSessionPaymentIntent(
  db: D1Database,
  eventType: string,
  object: {
    id?: string;
    status?: string;
    metadata?: Record<string, string>;
    last_payment_error?: { code?: string };
  },
): Promise<{ matched: boolean; status: string; duplicate?: boolean }> {
  const metadata = object.metadata ?? {};
  if (String(metadata.source ?? '') !== 'off_session') {
    return { matched: false, status: 'ignored' };
  }
  const paymentId = String(metadata.payment_id ?? '');
  const paymentIntentId = String(object.id ?? '');
  let payment = paymentId
    ? await db
        .prepare('SELECT * FROM payments WHERE id = ? LIMIT 1')
        .bind(paymentId)
        .first<Record<string, unknown>>()
    : null;
  if (!payment && paymentIntentId) {
    payment = await db
      .prepare(
        "SELECT * FROM payments WHERE stripe_payment_intent_id = ? AND provider = 'stripe' LIMIT 1",
      )
      .bind(paymentIntentId)
      .first<Record<string, unknown>>();
  }
  if (!payment) return { matched: false, status: 'unmatched' };
  if (eventType === 'payment_intent.succeeded') {
    if (String(payment.status) === 'succeeded') {
      return { matched: true, status: 'succeeded', duplicate: true };
    }
    const result = await completeOffSessionPayment(db, payment, paymentIntentId, null, 'webhook');
    return { matched: true, status: 'succeeded', duplicate: result.duplicate };
  }
  if (eventType === 'payment_intent.payment_failed' || eventType === 'payment_intent.canceled') {
    const current = String(payment.status ?? '');
    if (current === 'succeeded') return { matched: true, status: 'succeeded', duplicate: true };
    if (current === 'failed') return { matched: true, status: 'failed', duplicate: true };
    const errorCode = String(object.last_payment_error?.code ?? object.status ?? 'failed');
    await markOffSessionPaymentFailed(db, String(payment.id), errorCode, null, paymentIntentId, 'failed');
    return { matched: true, status: 'failed' };
  }
  return { matched: true, status: 'ignored' };
}
