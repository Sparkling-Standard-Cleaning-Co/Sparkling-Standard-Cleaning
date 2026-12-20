import type { D1Database } from './d1.ts';
import { AdminAuthError, audit } from './operations.ts';
import type { StripeBillingEnv } from './stripe-billing.ts';
import {
  collectAuthorizedInvoiceAutomatically,
  type CardChargeResult,
} from './card-charges.ts';
import { deliverInvoiceReceipt, type InvoiceReceiptEnv } from '../invoicing/invoice-receipt.ts';

export interface AutomaticCollectionEnv extends StripeBillingEnv, InvoiceReceiptEnv {}

export interface AutomaticCollectionAttempt {
  attempted: boolean;
  invoiceId: string;
  reason?: string;
  charge?: CardChargeResult;
  receiptStatus?: string;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Lifecycle hook after a completed recurring visit's itemized invoice is
 * finalized. Deliberately gated by ADMIN_STRIPE_AUTOMATIC_COLLECTION_ENABLED
 * (default off) in addition to the existing saved-card/off-session gates and
 * the customer's automatic-payment preference. Never called by schedule
 * generation or for previously-created invoices.
 */
export async function attemptAutomaticInvoiceCollection(
  db: D1Database,
  invoiceId: string,
  env: AutomaticCollectionEnv,
): Promise<AutomaticCollectionAttempt> {
  if (env.ADMIN_STRIPE_AUTOMATIC_COLLECTION_ENABLED !== 'true') {
    return { attempted: false, invoiceId, reason: 'automatic_collection_disabled' };
  }
  if (env.ADMIN_STRIPE_OFF_SESSION_ENABLED !== 'true') {
    return { attempted: false, invoiceId, reason: 'off_session_disabled' };
  }
  const invoice = await db
    .prepare('SELECT id, customer_id, status, appointment_id, balance_cents FROM invoices WHERE id = ? LIMIT 1')
    .bind(invoiceId)
    .first<{
      id: string;
      customer_id: string;
      status: string;
      appointment_id: string | null;
      balance_cents: number;
    }>();
  if (!invoice) return { attempted: false, invoiceId, reason: 'invoice_not_found' };
  if (!['open', 'partially_paid', 'overdue'].includes(text(invoice.status))) {
    return { attempted: false, invoiceId, reason: 'invoice_not_payable' };
  }
  if (!text(invoice.appointment_id)) {
    return { attempted: false, invoiceId, reason: 'service_occurrence_required' };
  }
  const preference = await db
    .prepare('SELECT automatic_payments_enabled, authorization_id FROM customer_payment_preferences WHERE customer_id = ? LIMIT 1')
    .bind(invoice.customer_id)
    .first<{ automatic_payments_enabled: number; authorization_id: string | null }>()
    .catch(() => null);
  if (!preference || Number(preference.automatic_payments_enabled) !== 1) {
    return { attempted: false, invoiceId, reason: 'automatic_payments_disabled' };
  }
  const authorizationId = text(preference.authorization_id);
  if (!authorizationId) {
    return { attempted: false, invoiceId, reason: 'verified_authorization_required' };
  }
  try {
    const charge = await collectAuthorizedInvoiceAutomatically(db, invoiceId, authorizationId, env);
    let receiptStatus: string | undefined;
    if (charge.status === 'succeeded' && charge.invoiceId) {
      const receipt = await deliverInvoiceReceipt(db, env, {
        invoiceId: charge.invoiceId,
        ...(charge.paymentId ? { paymentId: charge.paymentId } : {}),
      }).catch(() => ({ status: 'failed' as const }));
      receiptStatus = receipt.status;
    }
    await audit(db, {
      actorUserId: null,
      action: 'automatic_collection.attempted',
      entityType: 'invoice',
      entityId: invoiceId,
      detail: `${charge.status}:${charge.paymentId ?? ''}:${charge.requestId ?? ''}:receipt=${receiptStatus ?? 'pending'}`,
    }).catch(() => undefined);
    return {
      attempted: true,
      invoiceId,
      charge,
      ...(receiptStatus ? { receiptStatus } : {}),
    };
  } catch (error) {
    const reason = error instanceof AdminAuthError ? error.code : 'automatic_collection_failed';
    await audit(db, {
      actorUserId: null,
      action: 'automatic_collection.skipped',
      entityType: 'invoice',
      entityId: invoiceId,
      detail: reason.slice(0, 120),
    }).catch(() => undefined);
    return { attempted: false, invoiceId, reason };
  }
}
