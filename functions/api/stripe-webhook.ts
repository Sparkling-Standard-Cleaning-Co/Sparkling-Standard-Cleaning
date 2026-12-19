// POST /api/stripe-webhook — authoritative payment confirmation for estimate
// payments and gift certificates.
//
// Reliability:
//  - Stripe signature is verified before any state change.
//  - A paid event is claimed in the durable R2 ledger before fulfillment.
//    Cloudflare isolates can run in parallel; process memory is never the only
//    record of a payment.
//  - Duplicate event deliveries return success without sending/fulfilling
//    twice. If a notification provider fails, the paid record remains in the
//    ledger and Stripe's retry can safely resume the notification.
//  - Cleaning payments never issue gift certificates and gift payments never
//    create cleaning reservations.
//
// Responses: 200 | 400 | 405 | 500 | 503

import { verifyStripeSignature } from '../../src/lib/gift/stripe-signature.ts';
import {
  resolveStripeSecret,
  resolveStripeWebhookSecret,
} from '../../src/lib/payments/stripe-secret.ts';
import { buildGiftFulfillment, giftCertificateCodeFor } from '../../src/lib/gift/fulfillment.ts';
import { commitGiftReservation, giftBucket, issueGiftCertificate, releaseGiftReservation, remainingCents } from '../../src/lib/gift/ledger.ts';
import { buildGiftCertificateEmail } from '../../src/lib/gift/delivery.ts';
import { DEPARTMENT_ADDRESSES, readCommunicationSettings, sendOperationalNotification } from '../../src/lib/admin/communications.ts';
import { activationInstant, centralToday, isValidCalendarDate } from '../../src/lib/gift/activation.ts';
import {
  completePaymentEvent,
  failPaymentEvent,
  incompletePaymentEvent,
  claimPaymentEvent,
  type PaymentEventRecord,
} from '../../src/lib/payments/event-ledger.ts';
import {
  ledgerKey,
  paymentLedger,
  readLedgerJson,
  writeLedgerJson,
  type PaymentStorageEnv,
} from '../../src/lib/payments/ledger.ts';
import { sendCustomerReceipt, describeReceiptOutcome } from '../../src/lib/forms/customer-receipt.ts';
import { autoConfirmPaidBooking } from '../../src/lib/booking/auto-confirm.ts';
import type { BookingEnv } from '../../src/lib/booking/service.ts';
import type { D1Database } from '../../src/lib/admin/d1.ts';
import { applyInvoiceCheckoutPayment } from '../../src/lib/admin/stripe-reconcile.ts';
import { deliverInvoiceReceipt } from '../../src/lib/invoicing/invoice-receipt.ts';
import { queueReviewForAppointment } from '../../src/lib/reviews/service.ts';
import { completeCheckoutSlotByAttempt, expireCheckoutSlotByAttempt } from '../../src/lib/payments/checkout-registry.ts';
import { sendSigningEmail } from '../../src/lib/documents/service.ts';
import { reconcileOffSessionPaymentIntent } from '../../src/lib/admin/card-charges.ts';
import { recordSavedCardSetup } from '../../src/lib/admin/stripe-billing.ts';
import { redeemPromotionRedemption, releasePromotionRedemption } from '../../src/lib/promotions/service.ts';
import {
  projectStripeDispute,
  projectStripeRefund,
  recordReconciliationIssue,
} from '../../src/lib/admin/refunds.ts';
import {
  claimBookingPayment,
  projectEstimatePayment,
  projectGiftSale,
} from '../../src/lib/payments/d1-projection.ts';
import type { ReceiptData, ReceiptLine } from '../../src/lib/payments/receipt.ts';

interface Env extends PaymentStorageEnv, BookingEnv {
  DB?: D1Database;
  STRIPE_SECRET_KEY?: string;
  STRIPE_TEST_SECRET?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  STRIPE_TEST_WEBHOOK_SECRET?: string;
  WEB3FORMS_ACCESS_KEY?: string;
  WEB3FORMS_ENDPOINT?: string;
  PUBLIC_SITE_URL?: string;
  RESEND_API_KEY?: string;
  RESEND_FROM_EMAIL?: string;
  RESEND_REPLY_TO?: string;
  RESEND_BILLING_REPLY_TO?: string;
}

interface StripeEvent {
  id?: string;
  type?: string;
  created?: number;
  data?: {
    object?: {
      id?: string;
      payment_status?: string;
      amount_total?: number;
      currency?: string;
      customer_details?: { email?: string; name?: string };
      metadata?: Record<string, string>;
      customer?: string;
      payment_intent?: string;
      mode?: string;
      setup_intent?: string;
      charge?: string;
      amount_refunded?: number;
      amount?: number;
      status?: string;
      reason?: string;
      dispute?: string;
      last_payment_error?: { code?: string };
      evidence_details?: { due_by?: number };
      refunds?: { data?: Array<{ id?: string; amount?: number; status?: string; reason?: string }> };
    };
  };
}

type StripeObject = NonNullable<NonNullable<StripeEvent['data']>['object']>;

async function paymentForProviderObject(
  db: D1Database,
  object: StripeObject,
): Promise<Record<string, unknown> | null> {
  const paymentIntent = String(object?.payment_intent ?? '');
  const chargeId = String(object?.charge ?? (String(object?.id ?? '').startsWith('ch_') ? object?.id : ''));
  if (!paymentIntent && !chargeId) return null;
  return db
    .prepare(
      'SELECT * FROM payments WHERE (stripe_payment_intent_id = ? AND ? <> \'\') OR (stripe_charge_id = ? AND ? <> \'\') LIMIT 1',
    )
    .bind(paymentIntent, paymentIntent, chargeId, chargeId)
    .first<Record<string, unknown>>();
}

async function reconcileProviderFinancialEvent(
  env: Env,
  event: StripeEvent,
): Promise<Response | null> {
  const type = String(event.type ?? '');
  if (
    !type.startsWith('charge.refund') &&
    !type.startsWith('charge.dispute.') &&
    !type.startsWith('refund.')
  ) {
    return null;
  }
  if (!env.DB) return json({ ok: false, error: 'database_not_configured' }, 503);
  const object = event.data?.object;
  if (!object) return json({ ok: true, received: true, unmatched: true });
  const eventId = String(event.id ?? '');
  if (type.startsWith('charge.dispute.')) {
    const payment = await paymentForProviderObject(env.DB, object);
    const disputeId = String(object.dispute ?? object.id ?? '');
    if (!disputeId) return json({ ok: true, received: true, unmatched: true });
    await projectStripeDispute(env.DB, {
      paymentId: payment ? String(payment.id) : null,
      disputeId,
      status: String(object.status ?? 'unknown'),
      amountCents: Number(object.amount) || 0,
      currency: object.currency ?? 'USD',
      reason: object.reason ?? '',
      evidenceDueBy: object.evidence_details?.due_by
        ? new Date(object.evidence_details.due_by * 1000).toISOString()
        : null,
    });
    if (!payment) {
      await recordReconciliationIssue(env.DB, {
        eventId,
        kind: 'dispute_payment_unmatched',
        detail: 'Stripe dispute did not match a projected D1 payment.',
        payload: { disputeId, chargeId: object.charge ?? '', amount: object.amount ?? 0 },
      });
    }
    return json({ ok: true, received: true, dispute: true });
  }

  const payment = await paymentForProviderObject(env.DB, object);
  if (!payment) {
    await recordReconciliationIssue(env.DB, {
      eventId,
      kind: 'refund_payment_unmatched',
      detail: 'Stripe refund did not match a projected D1 payment.',
      payload: {
        eventType: type,
        paymentIntent: object.payment_intent ?? '',
        chargeId: object.charge ?? '',
        amount: object.amount ?? object.amount_refunded ?? 0,
      },
    });
    return json({ ok: true, received: true, unmatched: true });
  }
  const refunds = Array.isArray(object.refunds?.data) ? object.refunds.data : [];
  const rows =
    refunds.length > 0
      ? refunds
      : object.id?.startsWith('re_')
        ? [{ id: object.id, amount: object.amount, status: object.status, reason: object.reason }]
        : [];
  if (rows.length === 0) {
    await recordReconciliationIssue(env.DB, {
      eventId,
      kind: 'refund_rows_missing',
      detail: 'Stripe refund event had no refund row to project.',
      payload: { eventType: type, paymentId: payment.id },
    });
    return json({ ok: true, received: true, unmatched: true });
  }
  for (const row of rows) {
    const stripeRefundId = String(row.id ?? '');
    if (!stripeRefundId) continue;
    const status =
      row.status === 'succeeded' ? 'succeeded' : row.status === 'failed' || row.status === 'canceled' ? 'failed' : 'pending';
    await projectStripeRefund(env.DB, {
      paymentId: String(payment.id),
      stripeRefundId,
      amountCents: Number(row.amount) || 0,
      status,
      reason: row.reason ?? '',
    });
  }
  return json({ ok: true, received: true, refunds: rows.length });
}

interface CheckoutReceiptSnapshot {
  service: string;
  serviceLocation: string;
  customerName?: string;
  customerEmail: string;
  lines: ReceiptLine[];
  subtotalCents: number;
  taxCents: number;
  taxRatePercent: number | null;
  taxJurisdiction: string | null;
  totalCents: number;
}

interface CheckoutLedgerRecord {
  version?: number;
  status?: string;
  generation?: number;
  createdAt?: string;
  updatedAt?: string;
  reference?: string;
  amountCents?: number;
  serviceType?: string;
  sessionId?: string;
  sessionUrl?: string;
  receipt?: CheckoutReceiptSnapshot;
  gift?: {
    code: string;
    reservationId: string;
    appliedCents: number;
    totalCents: number;
    paidByGift: boolean;
  };
  chargeAmountCents?: number;
  photosOutstanding?: boolean;
  bookingStatus?: 'confirmed' | 'pending_owner_review';
  bookingEventId?: string;
  recurringPlanId?: string;
  recurringStatus?: string;
}

async function readCheckoutRecord(
  env: Env,
  attempt: string,
): Promise<CheckoutLedgerRecord | null> {
  if (!/^[a-f0-9]{64}$/i.test(attempt)) return null;
  const bucket = paymentLedger(env);
  if (!bucket) return null;
  try {
    const stored = await readLedgerJson<CheckoutLedgerRecord>(
      bucket,
      ledgerKey('checkouts', attempt.toLowerCase()),
    );
    return stored?.value ?? null;
  } catch {
    return null;
  }
}

const processedEvents = new Set<string>();
const MAX_TRACKED_EVENTS = 500;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function amountCentsFrom(value: number | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.round(value)
    : null;
}

function markInMemory(eventId: string): void {
  processedEvents.add(eventId);
  if (processedEvents.size > MAX_TRACKED_EVENTS) {
    const oldest = processedEvents.values().next().value;
    if (oldest) processedEvents.delete(oldest);
  }
}

async function updateCheckoutRecord(
  env: Env,
  attempt: string,
  session: NonNullable<StripeEvent['data']>['object'],
  booking?: {
    status: CheckoutLedgerRecord['bookingStatus'];
    eventId?: string;
    recurringPlanId?: string;
    recurringStatus?: string;
  },
): Promise<void> {
  if (!/^[a-f0-9]{64}$/i.test(attempt)) return;
  const bucket = paymentLedger(env);
  if (!bucket) return;
  const key = ledgerKey('checkouts', attempt.toLowerCase());
  try {
    const existing = await readLedgerJson<CheckoutLedgerRecord>(bucket, key);
    const now = new Date().toISOString();
    const record: CheckoutLedgerRecord = {
      ...(existing?.value ?? {}),
      version: 1,
      status: 'completed',
      generation: existing?.value.generation ?? 0,
      createdAt: existing?.value.createdAt ?? now,
      updatedAt: now,
      reference: existing?.value.reference ?? session?.metadata?.quote_reference ?? '',
      amountCents:
        Number(session?.metadata?.total_amount_cents) ||
        existing?.value.amountCents ||
        amountCentsFrom(session?.amount_total) ||
        0,
      chargeAmountCents:
        existing?.value.chargeAmountCents ??
        amountCentsFrom(session?.amount_total) ??
        0,
      serviceType:
        existing?.value.serviceType ?? session?.metadata?.service_type ?? 'cleaning',
      ...(booking?.status ? { bookingStatus: booking.status } : {}),
      ...(booking?.eventId ? { bookingEventId: booking.eventId } : {}),
      ...(booking?.recurringPlanId ? { recurringPlanId: booking.recurringPlanId } : {}),
      ...(booking?.recurringStatus ? { recurringStatus: booking.recurringStatus } : {}),
      ...(session?.id ? { sessionId: session.id } : {}),
    };
    await writeLedgerJson(bucket, key, record);
  } catch (error) {
    console.error('[stripe-webhook] checkout_record_update_failed', {
      name: error instanceof Error ? error.name : 'unknown',
    });
  }
}

async function notifyOwner(
  env: Env,
  subject: string,
  fields: Record<string, string>,
): Promise<boolean> {
  if (!env.WEB3FORMS_ACCESS_KEY) return false;
  try {
    const response = await fetch(env.WEB3FORMS_ENDPOINT ?? 'https://api.web3forms.com/submit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        access_key: env.WEB3FORMS_ACCESS_KEY,
        subject,
        from_name: 'Sparkling Standard Website',
        botcheck: '',
        ...fields,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    const data = (await response.json().catch(() => ({}))) as { success?: boolean };
    return response.ok && data.success === true;
  } catch {
    return false;
  }
}

async function sendCustomerGiftEmail(
  env: Env,
  to: string,
  subject: string,
  html: string,
  text: string,
  idempotencyKey: string,
  replyTo = 'customer-service@sparkling-standard.com',
): Promise<boolean> {
  if (!env.RESEND_API_KEY?.trim()) return false;
  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY.trim()}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify({
        from: env.RESEND_FROM_EMAIL?.trim() || 'Sparkling Standard <notifications@sparkling-standard.com>',
        to: [to],
        reply_to: replyTo,
        subject,
        html,
        text,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    return response.ok;
  } catch {
    return false;
  }
}
async function deliverEstimateReceipt(
  env: Env,
  eventId: string,
  session: NonNullable<StripeEvent['data']>['object'],
  amountCents: number | null,
  paidAt: string,
  reference: string,
  staffingPending = false,
): Promise<{ status: string; sent: boolean }> {
  const attempt = session?.metadata?.checkout_attempt ?? '';
  const record = await readCheckoutRecord(env, attempt);
  const snapshot = record?.receipt;
  if (!snapshot) return { status: 'not_available', sent: false };
  const customerEmail =
    (session?.customer_details?.email ?? '').trim() || snapshot.customerEmail;
  const customerName =
    (session?.customer_details?.name ?? '').trim() || snapshot.customerName;
  const totalCents = snapshot.totalCents;
  const giftAppliedCents = record?.gift?.appliedCents ?? 0;
  const paidCents =
    (amountCents ?? record?.chargeAmountCents ?? record?.amountCents ?? totalCents) +
    giftAppliedCents;
  const photosOutstanding = session?.metadata?.photos_outstanding === 'yes';
  const bookingConfirmed = session?.metadata?.booking_status === 'confirmed';
  const data: ReceiptData = {
    receiptNumber: `SSR-${reference || record?.reference || eventId.slice(-8)}`,
    reference: reference || record?.reference || '',
    paidAt,
    service: snapshot.service,
    ...(snapshot.serviceLocation ? { serviceLocation: snapshot.serviceLocation } : {}),
    ...(customerName ? { customerName } : {}),
    ...(customerEmail ? { customerEmail } : {}),
    lines: snapshot.lines,
    subtotalCents: snapshot.subtotalCents,
    taxCents: snapshot.taxCents,
    taxRatePercent: snapshot.taxRatePercent,
    taxJurisdiction: snapshot.taxJurisdiction,
    totalCents,
    paidCents,
    ...(giftAppliedCents > 0
      ? {
          giftCents: giftAppliedCents,
          giftCode: record?.gift?.code ?? '',
          cardPaidCents: Math.max(0, paidCents - giftAppliedCents),
        }
      : {}),
    balanceCents: Math.max(0, totalCents - paidCents),
    paymentStatus: paidCents >= totalCents ? 'paid' : 'partially_paid',
    ...(session?.id ? { stripeSessionId: session.id } : {}),
    ...(staffingPending
      ? {
          notes:
            'Payment received and your appointment time is reserved. This cleaning requires a crew of more than one cleaner; we are confirming the additional crew now. Your time and payment are preserved, and we will contact you with the confirmed crew or a reschedule or refund option if needed. This receipt is your paid confirmation.',
        }
      : bookingConfirmed
      ? {
          notes:
            'Payment received and the requested appointment is confirmed. Sparkling Standard will send the final arrival details before the cleaning. This receipt is your paid confirmation.',
        }
      : giftAppliedCents > 0
      ? {
          notes: photosOutstanding
            ? 'Payment received with gift-certificate credit. Required photos are still outstanding, so appointment confirmation is pending those photos. Upload them so we can finish confirming.'
            : 'Payment received with gift-certificate credit. Appointment confirmation is pending final eligibility or manual review; we will follow up.',
        }
      : photosOutstanding
        ? {
            notes:
              'Payment received. Required photos are still outstanding, so appointment confirmation is pending those photos. Upload them so we can finish confirming.',
          }
        : {
            notes:
              'Payment received. Appointment confirmation is pending final eligibility or manual review; we will follow up.',
          }),
  };
  const outcome = await sendCustomerReceipt(data, env, `receipt-${eventId}`);
  return { status: describeReceiptOutcome(outcome), sent: outcome.status === 'sent' };
}

export async function onRequestPost(context: { request: Request; env: Env }): Promise<Response> {
  const { request, env } = context;
  const production =
    (env.PUBLIC_SITE_URL?.trim() || 'https://sparkling-standard.com').replace(/\/+$/, '') ===
    'https://sparkling-standard.com';
  const secret = resolveStripeWebhookSecret(env, production);
  if (!secret) return json({ ok: false, error: 'not_configured' }, 503);

  const payload = await request.text();
  const verified = await verifyStripeSignature(payload, request.headers.get('stripe-signature'), secret);
  if (!verified.ok) return json({ ok: false, error: 'invalid_signature', reason: verified.reason }, 400);

  let event: StripeEvent;
  try {
    event = JSON.parse(payload) as StripeEvent;
  } catch {
    return json({ ok: false, error: 'invalid_request' }, 400);
  }

  const providerFinancial = await reconcileProviderFinancialEvent(env, event);
  if (providerFinancial) return providerFinancial;

  if (
    event.type === 'payment_intent.succeeded' ||
    event.type === 'payment_intent.payment_failed' ||
    event.type === 'payment_intent.canceled'
  ) {
    const object = event.data?.object;
    if (String(object?.metadata?.source ?? '') !== 'off_session') {
      return json({ ok: true, received: true, ignored: true });
    }
    if (!env.DB) return json({ ok: false, error: 'database_not_configured' }, 503);
    try {
      const result = await reconcileOffSessionPaymentIntent(env.DB, event.type, {
        ...(object?.id ? { id: object.id } : {}),
        ...(object?.status ? { status: object.status } : {}),
        ...(object?.metadata ? { metadata: object.metadata } : {}),
        ...(object?.last_payment_error ? { last_payment_error: object.last_payment_error } : {}),
      });
      if (result.matched && result.status === 'succeeded' && !result.duplicate) {
        const metadata = object?.metadata ?? {};
        const invoiceId = String(metadata.invoice_id ?? '');
        const paymentId = String(metadata.payment_id ?? '');
        if (invoiceId) {
          await deliverInvoiceReceipt(env.DB, env, {
            invoiceId,
            ...(paymentId ? { paymentId } : {}),
          }).catch(() => undefined);
        }
      }
      return json({ ok: true, received: true, offSession: result });
    } catch {
      return json({ ok: false, error: 'off_session_reconciliation_failed' }, 500);
    }
  }

  if (event.type === 'checkout.session.expired') {
    const expired = event.data?.object;
    const attempt = expired?.metadata?.checkout_attempt ?? '';
    const expiredKind = expired?.metadata?.checkout_kind;
    if (
      (expiredKind === 'invoice_payment' || expiredKind === 'invoice_tip') &&
      env.DB &&
      expired?.metadata?.invoice_id
    ) {
      await env.DB
        .prepare('UPDATE invoices SET stripe_checkout_session_id = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND stripe_checkout_session_id = ?')
        .bind(expired.metadata.invoice_id, String(expired.id ?? ''))
        .run()
        .catch(() => undefined);
      return json({ ok: true, received: true, expired: true });
    }
    if (expiredKind === 'gift_certificate' && env.DB && /^[a-f0-9]{64}$/i.test(attempt)) {
      await releasePromotionRedemption(env.DB, attempt.toLowerCase()).catch(() => undefined);
      return json({ ok: true, received: true, expired: true });
    }
    if (expiredKind === 'estimate_payment' && /^[a-f0-9]{64}$/i.test(attempt)) {
      const record = await readCheckoutRecord(env, attempt);
      const bucket = paymentLedger(env);
      const ledger = giftBucket(env);
      if (record?.gift && !record.gift.paidByGift && ledger) {
        await releaseGiftReservation(ledger, record.gift.code, record.gift.reservationId).catch(
          () => undefined,
        );
      }
      if (env.DB && /^[a-f0-9]{64}$/i.test(attempt)) {
        await releasePromotionRedemption(env.DB, attempt.toLowerCase()).catch(() => undefined);
      }
      if (record && bucket && record.status !== 'completed' && record.status !== 'failed') {
        await writeLedgerJson(bucket, ledgerKey('checkouts', attempt.toLowerCase()), {
          ...record,
          status: 'failed',
          updatedAt: new Date().toISOString(),
        }).catch(() => undefined);
      }
      if (env.DB) await expireCheckoutSlotByAttempt(env.DB, attempt).catch(() => undefined);
    }
    return json({ ok: true, received: true, expired: true });
  }

  const checkoutObject = event.data?.object;
  if (
    event.type === 'checkout.session.completed' &&
    checkoutObject?.metadata?.checkout_kind === 'saved_card_setup'
  ) {
    if (!env.DB || !resolveStripeSecret(env, production)) {
      return json({ ok: false, error: 'saved_card_setup_not_configured' }, 503);
    }
    try {
      const saved = await recordSavedCardSetup(env.DB, {
        ...(checkoutObject.id ? { id: checkoutObject.id } : {}),
        ...(checkoutObject.customer ? { customer: checkoutObject.customer } : {}),
        ...(checkoutObject.setup_intent ? { setup_intent: checkoutObject.setup_intent } : {}),
        ...(checkoutObject.metadata ? { metadata: checkoutObject.metadata } : {}),
      }, env);
      return json({ ok: true, received: true, savedCard: saved.saved });
    } catch {
      return json({ ok: false, error: 'saved_card_setup_failed' }, 500);
    }
  }

  // Only a completed, actually-paid Checkout Session authorizes anything.
  if (event.type !== 'checkout.session.completed' || event.data?.object?.payment_status !== 'paid') {
    return json({ ok: true, received: true, ignored: true });
  }
  const session = event.data.object ?? {};
  const eventId = event.id ?? '';
  if (!eventId) return json({ ok: false, error: 'invalid_request' }, 400);
  if (processedEvents.has(eventId)) {
    return json({ ok: true, received: true, duplicate: true });
  }

  const metadata = session.metadata ?? {};
  if (metadata.checkout_kind === 'invoice_payment' || metadata.checkout_kind === 'invoice_tip') {
    if (!env.DB) return json({ ok: false, error: 'database_not_configured' }, 503);
    try {
      const result = await applyInvoiceCheckoutPayment(env.DB, {
        ...(session.id ? { id: session.id } : {}),
        ...(session.payment_intent ? { payment_intent: session.payment_intent } : {}),
        ...(session.customer ? { customer: session.customer } : {}),
        ...(session.amount_total ? { amount_total: session.amount_total } : {}),
        metadata,
      });
      const receipt = await deliverInvoiceReceipt(env.DB, env, { invoiceId: result.invoiceId }).catch(() => ({
        status: "failed" as const,
      }));
      if (result.kind === 'invoice_payment') {
        const paidInvoice = await env.DB
          .prepare('SELECT appointment_id FROM invoices WHERE id = ? LIMIT 1')
          .bind(result.invoiceId)
          .first<{ appointment_id: string | null }>();
        const appointmentId = String(paidInvoice?.appointment_id ?? '');
        if (appointmentId) {
          const appointment = await env.DB
            .prepare('SELECT status FROM appointments WHERE id = ? LIMIT 1')
            .bind(appointmentId)
            .first<{ status: string }>();
          if (appointment?.status === 'completed') {
            await queueReviewForAppointment(env.DB, appointmentId).catch(() => undefined);
          }
        }
      }
      return json({ ok: true, received: true, invoice: result, receipt: receipt.status });
    } catch {
      return json({ ok: false, error: 'invoice_payment_reconciliation_failed' }, 500);
    }
  }
  const amountCents = amountCentsFrom(session.amount_total);
  const giftValueUsd = (() => {
    const value = Number(metadata.gift_value_usd);
    return Number.isFinite(value) && value > 0 ? Math.round(value * 100) / 100 : 0;
  })();
  const kind = metadata.checkout_kind === 'estimate_payment' ? 'estimate' : 'gift';
  const reference = (metadata.quote_reference ?? '').trim();
  const customerName = (session.customer_details?.name ?? '').trim();
  const customerEmail = (session.customer_details?.email ?? '').trim();
  const paidAt = event.created
    ? new Date(event.created * 1000).toISOString()
    : new Date().toISOString();
  const validFromDate = isValidCalendarDate(metadata.valid_from_date ?? '')
    ? metadata.valid_from_date!
    : centralToday(new Date(paidAt));

  const seed: Omit<
    PaymentEventRecord,
    'version' | 'status' | 'attempts' | 'firstSeenAt' | 'updatedAt'
  > = {
    eventId,
    kind,
    sessionId: session.id ?? '',
    amountCents,
    reference,
    serviceType: metadata.service_type ?? (kind === 'gift' ? 'gift_certificate' : 'cleaning'),
    ...(customerName ? { customerName } : {}),
    ...(customerEmail ? { customerEmail } : {}),
    ...(kind === 'gift'
      ? {
          gift: {
            valueUsd: giftValueUsd,
            ...(metadata.gift_purchase_amount_usd
              ? { purchaseAmountUsd: Number(metadata.gift_purchase_amount_usd) }
              : {}),
            ...(metadata.promotion_code ? { promotionCode: metadata.promotion_code } : {}),
            ...(metadata.promotion_discount_cents
              ? { promotionDiscountCents: Number(metadata.promotion_discount_cents) }
              : {}),
            recipientName: (metadata.recipient_name ?? '').trim(),
            purchaserName: (metadata.purchaser_name ?? '').trim(),
            purchaserEmail: customerEmail,
            ...(metadata.recipient_email ? { recipientEmail: metadata.recipient_email } : {}),
            ...(metadata.gift_message ? { message: metadata.gift_message } : {}),
            validFromDate,
            activatesAt: activationInstant(validFromDate),
            ...(metadata.delivery_method === 'recipient_email' || metadata.delivery_method === 'print'
              ? { deliveryMethod: metadata.delivery_method }
              : metadata.recipient_email
                ? { deliveryMethod: 'recipient_email' as const }
                : { deliveryMethod: 'print' as const }),

          },
        }
      : {}),
  };

  const bucket = paymentLedger(env);
  let record: PaymentEventRecord | null = null;
  if (bucket) {
    try {
      const claim = await claimPaymentEvent(bucket, eventId, seed);
      if (claim.action === 'duplicate') {
        markInMemory(eventId);
        return json({ ok: true, received: true, duplicate: true });
      }
      if (claim.action === 'busy') {
        return json({ ok: false, error: 'event_in_progress' }, 503);
      }
      record = claim.record;
    } catch (error) {
      console.error('[stripe-webhook] ledger_claim_failed', {
        name: error instanceof Error ? error.name : 'unknown',
      });
      // Do not lose a paid event because durable storage is temporarily
      // unavailable. The readiness gate prevents new payments in this state;
      // existing payments still reach the owner.
    }
  } else {
    console.error('[stripe-webhook] durable_ledger_not_configured');
  }

  if (kind === 'estimate') {
    const checkout = metadata.checkout_attempt
      ? await readCheckoutRecord(env, metadata.checkout_attempt)
      : null;
    const holdId = metadata.booking_hold_id ?? '';
    const quoteReference = metadata.quote_reference ?? checkout?.reference ?? '';
    let duplicateBookingPayment = false;
    let staffingPending = false;
    if (env.DB && /^[0-9]{4}-[0-9]{2}-[0-9]{2}__[a-f0-9-]{36}$/.test(holdId)) {
      const bookingRow = await env.DB
        .prepare('SELECT id FROM booking_requests WHERE hold_id = ? LIMIT 1')
        .bind(holdId)
        .first<{ id: string }>()
        .catch(() => null);
      if (bookingRow) {
        const claim = await claimBookingPayment(env.DB, {
          bookingRequestId: bookingRow.id,
          sessionId: session.id ?? '',
          ...(session.payment_intent ? { paymentIntentId: session.payment_intent } : {}),
          amountCents: amountCents ?? 0,
        }).catch(() => null);
        if (claim?.duplicate) {
          duplicateBookingPayment = true;
          metadata.duplicate_payment = 'yes';
          metadata.primary_payment_session_id = claim.primarySessionId;
          await recordReconciliationIssue(env.DB, {
            eventId,
            kind: 'duplicate_booking_payment',
            detail: 'A second successful Stripe payment was received for one booking request.',
            payload: {
              holdId,
              quoteReference,
              sessionId: session.id ?? '',
              primarySessionId: claim.primarySessionId,
              amountCents,
            },
          }).catch(() => undefined);
        }
      }
    }
    if (session.id && metadata.checkout_attempt) {
      const giftAppliedCents = Number(metadata.gift_applied_cents) || 0;
      if (giftAppliedCents > 0) {
        if (!checkout?.gift) {
          if (bucket && record) {
            await failPaymentEvent(bucket, eventId, record, 'gift_reservation_missing');
          }
          return json({ ok: false, error: 'gift_reservation_missing' }, 500);
        }
        if (!checkout.gift.paidByGift) {
          const ledger = giftBucket(env);
          if (!ledger) {
            if (bucket && record) await failPaymentEvent(bucket, eventId, record, 'gift_ledger_not_configured');
            return json({ ok: false, error: 'gift_ledger_not_configured' }, 503);
          }
          const committed = await commitGiftReservation(
            ledger,
            checkout.gift.code,
            checkout.gift.reservationId,
            `Gift credit used for cleaning ${reference || checkout.reference}`,
          );
          if (!committed.ok) {
            console.error('[stripe-webhook] gift_commit_failed', { error: committed.error });
            if (bucket && record) await failPaymentEvent(bucket, eventId, record, 'gift_commit_failed');
            return json({ ok: false, error: 'gift_commit_failed' }, 500);
          }
        }
      }
      let booking:
        | {
            status: CheckoutLedgerRecord['bookingStatus'];
            eventId?: string;
            reason?: string;
            recurringPlanId?: string;
            recurringStatus?: string;
          }
        | undefined;
      if (/^[0-9]{4}-[0-9]{2}-[0-9]{2}__[a-f0-9-]{36}$/.test(holdId)) {
        if (!checkout) {
          booking = { status: 'pending_owner_review', reason: 'checkout_record_missing' };
        } else if (checkout.reference !== quoteReference) {
          booking = { status: 'pending_owner_review', reason: 'quote_reference_mismatch' };
        } else if (checkout.photosOutstanding === true || metadata.photos_outstanding === 'yes') {
          booking = { status: 'pending_owner_review', reason: 'photos_outstanding' };
        } else {
          const requestDetails = env.DB
            ? await env.DB
                .prepare('SELECT payload_json FROM booking_requests WHERE hold_id = ? LIMIT 1')
                .bind(holdId)
                .first<{ payload_json: string }>()
                .catch(() => null)
            : null;
          let fields: Record<string, string> = {};
          try {
            const parsed = JSON.parse(requestDetails?.payload_json ?? '{}') as Record<string, unknown>;
            fields = Object.fromEntries(
              Object.entries(parsed).filter(([, value]) => typeof value === 'string'),
            ) as Record<string, string>;
          } catch {
            fields = {};
          }
          const confirmed = await autoConfirmPaidBooking(env, holdId, quoteReference, {
            customerName: fields.name ?? '',
            customerEmail: fields.email ?? customerEmail ?? '',
            customerPhone: fields.phone ?? '',
            serviceCode: fields.service_type ?? metadata.service_type ?? 'residential-cleaning',
            frequency: fields.ongoing_frequency ?? fields.frequency ?? '',
            ongoingPriceCents: Math.round(Number(fields.ongoing_price_per_visit || 0) * 100),
            ...(Number(fields.ongoing_duration_minutes) > 0
              ? { ongoingDurationMinutes: Number(fields.ongoing_duration_minutes) }
              : {}),
            termsVersion: fields.terms_version ?? '',
          });
          booking = confirmed.ok
            ? {
                status: 'confirmed',
                eventId: confirmed.eventId,
                ...(confirmed.planId ? { recurringPlanId: confirmed.planId } : {}),
                ...(confirmed.recurringStatus ? { recurringStatus: confirmed.recurringStatus } : {}),
              }
            : { status: 'pending_owner_review', reason: confirmed.reason };
          if (confirmed.ok && confirmed.hold.staffingPending) {
            staffingPending = true;
          }
          if (!confirmed.ok && confirmed.reason === 'documents_required' && confirmed.documentRequest) {
            const recipient = confirmed.documentRequest.email.trim();
            if (recipient) {
              await sendSigningEmail(
                env,
                recipient,
                confirmed.documentRequest.token,
                confirmed.documentRequest.bundleCode,
                `documents-post-payment-${eventId}-${confirmed.documentRequest.token.slice(0, 12)}`,
              ).catch(() => false);
            }
            const site = (env.PUBLIC_SITE_URL?.trim() || 'https://sparkling-standard.com').replace(/\/+$/, '');
            metadata.documents_signing_url = `${site}/document-sign/?token=${encodeURIComponent(confirmed.documentRequest.token)}`;
          }
        }
      }
      if (env.DB && /^[0-9]{4}-[0-9]{2}-[0-9]{2}__[a-f0-9-]{36}$/.test(holdId)) {
        const paymentStatus =
          duplicateBookingPayment
            ? 'paid_duplicate_review'
            : booking?.status === 'confirmed'
              ? 'paid_confirmed'
              : checkout?.photosOutstanding === true || metadata.photos_outstanding === 'yes'
                ? 'paid_awaiting_photos'
                : 'paid_awaiting_confirmation';
        if (duplicateBookingPayment) {
          await env.DB
            .prepare(
              `UPDATE booking_requests
               SET payment_status = ?,
                   payment_amount_cents = COALESCE(payment_amount_cents, 0) + ?,
                   paid_at = COALESCE(paid_at, CURRENT_TIMESTAMP),
                   updated_at = CURRENT_TIMESTAMP
               WHERE hold_id = ?`,
            )
            .bind(paymentStatus, Number(session.amount_total) || 0, holdId)
            .run()
            .catch(() => undefined);
        } else {
          await env.DB
            .prepare(
              `UPDATE booking_requests SET payment_status = ?, payment_reference = ?,
                 payment_amount_cents = ?, paid_at = COALESCE(paid_at, CURRENT_TIMESTAMP),
                 updated_at = CURRENT_TIMESTAMP WHERE hold_id = ?`,
            )
            .bind(
              paymentStatus,
              String(session.payment_intent ?? session.id ?? '').slice(0, 200),
              Number(session.amount_total) || 0,
              holdId,
            )
            .run()
            .catch(() => undefined);
        }
      }
      if (env.DB) {
        try {
          await projectEstimatePayment(env.DB, {
            sessionId: String(session.id ?? ''),
            ...(session.payment_intent ? { paymentIntentId: String(session.payment_intent) } : {}),
            amountCents: amountCents ?? 0,
            ...(session.currency ? { currency: String(session.currency) } : {}),
            ...(holdId ? { holdId } : {}),
            ...(quoteReference ? { quoteReference } : {}),
            ...(metadata.checkout_attempt ? { checkoutAttempt: metadata.checkout_attempt } : {}),
            ...(metadata.promotion_code
              ? { metadata: { promotion_code: metadata.promotion_code, promotion_discount_cents: metadata.promotion_discount_cents ?? '0' } }
              : {}),
            giftAppliedCents: Number(metadata.gift_applied_cents) || 0,
            totalCents: Number(checkout?.amountCents) || amountCents || 0,
            customerName: customerName || '',
            customerEmail: customerEmail || '',
            ...(session.customer ? { stripeCustomerId: String(session.customer) } : {}),
            ...(metadata.customer_id ? { customerId: String(metadata.customer_id) } : {}),
            paidAt,
            duplicateBookingPayment,
          });
        } catch (error) {
          console.error('[stripe-webhook] estimate_projection_failed', {
            name: error instanceof Error ? error.name : 'unknown',
          });
          if (bucket && record) await failPaymentEvent(bucket, eventId, record, 'd1_projection_failed');
          return json({ ok: false, error: 'd1_projection_failed' }, 500);
        }
      }
      if (env.DB && metadata.checkout_attempt) {
        await redeemPromotionRedemption(
          env.DB,
          metadata.checkout_attempt,
          String(session.id ?? ''),
        ).catch(() => undefined);
      }
      await updateCheckoutRecord(env, metadata.checkout_attempt, session, booking);
      if (env.DB) {
        await completeCheckoutSlotByAttempt(
          env.DB,
          metadata.checkout_attempt,
          session.id ?? null,
        ).catch(() => undefined);
      }
      if (booking?.status === 'confirmed') {
        metadata.booking_status = 'confirmed';
        metadata.booking_event_id = booking.eventId ?? '';
        if (staffingPending) metadata.staffing_pending = 'yes';
        if (booking.recurringPlanId) {
          metadata.recurring_plan_id = booking.recurringPlanId;
          metadata.recurring_status = booking.recurringStatus ?? 'pending';
        }
      } else if (booking) {
        metadata.booking_status = 'pending_owner_review';
        metadata.booking_status_reason = booking.reason ?? 'manual_review';
      }
    }

    const amount = amountCents === null ? 'unknown' : (amountCents / 100).toFixed(2);
    const fields: Record<string, string> = {
      'Payment status': duplicateBookingPayment
        ? 'DUPLICATE PAYMENT - review and refund the second charge in Stripe'
        : 'PAID - verify in Stripe before scheduling',
      'Amount paid': `$${amount} USD${checkout?.gift ? ' (card remainder after gift credit)' : ''}`,
      ...(duplicateBookingPayment
        ? {
            'Duplicate payment warning':
              'A second successful Stripe payment was received for this booking. Do not schedule or confirm a second job. Refund the duplicate in Stripe.',
            'Primary payment session': metadata.primary_payment_session_id ?? '',
          }
        : {}),
      ...(checkout?.gift
        ? {
            'Gift credit applied': `$${((checkout.gift.appliedCents ?? 0) / 100).toFixed(2)}`,
            'Gift code': checkout.gift.code,
            'Total including gift': `$${((checkout.amountCents ?? 0) / 100).toFixed(2)}`,
          }
        : {}),
      'Quote reference': reference || 'reference unavailable',
      Service: metadata.service_type ?? 'cleaning',
      Customer: customerName || 'name not supplied by Stripe',
      Email: customerEmail || 'email not supplied by Stripe',
      'Stripe event': eventId,
      'Stripe session': session.id ?? '',
      'Checkout attempt': metadata.checkout_attempt ?? '',
      ...(metadata.documents_signing_url
        ? { 'Documents signing link': metadata.documents_signing_url }
        : {}),
      ...(metadata.booking_status
        ? {
            'Booking status':
              metadata.booking_status === 'confirmed'
                ? 'CONFIRMED automatically (verified slot, complete details, paid)'
                : `Pending owner review (${metadata.booking_status_reason ?? 'manual review'})`,
            ...(metadata.booking_event_id
              ? { 'Calendar event id': metadata.booking_event_id }
              : {}),
            ...(metadata.recurring_plan_id
              ? {
                  'Recurring plan': metadata.recurring_plan_id,
                  'Recurring schedule status': metadata.recurring_status ?? 'pending',
                }
              : {}),
          }
        : {}),
      'Paid at': paidAt,
      Note: staffingPending
        ? 'CRITICAL: The paid appointment time is reserved, but the mandatory additional cleaner is not yet assigned. Secure the crew or contact the customer with a reschedule or refund option.'
        : metadata.booking_status === 'confirmed'
          ? 'The paid booking was confirmed automatically against the live calendar and resource schedule. Review the scope and arrival details before the visit.'
          : 'The cleaning request was delivered separately by the website lead relay. Confirm the requested date, scope and final details personally before scheduling.',
    };
    const receipt = await deliverEstimateReceipt(
      env,
      eventId,
      session,
      amountCents,
      paidAt,
      reference,
      staffingPending,
    );
    fields['Receipt email'] = receipt.status;
    if (!receipt.sent && receipt.status.startsWith('failed')) {
      console.error(receipt.status);
    }
    const paymentNotice = await sendOperationalNotification(env.DB ?? null, env, {
      eventKey: duplicateBookingPayment ? 'payment_failed' : 'booking_paid',
      subject: `PAID estimate - $${amount} - ${reference || 'reference unavailable'}`,
      text: Object.entries(fields)
        .map(([label, value]) => `${label}: ${value}`)
        .join('\n'),
      replyTo: DEPARTMENT_ADDRESSES.admin,
      idempotencyKey: `stripe-paid-estimate-${eventId}`,
      relatedType: 'stripe_event',
      relatedId: eventId,
    }).catch(() => ({ sent: 0 }));
    const sent =
      (await notifyOwner(
        env,
        `PAID estimate - $${amount} - ${reference || 'reference unavailable'}`,
        fields,
      )) || paymentNotice.sent > 0;
    if (!sent) {
      if (bucket && record) await failPaymentEvent(bucket, eventId, record, 'notification_failed');
      return json({ ok: false, error: 'notification_failed' }, 500);
    }
    markInMemory(eventId);
    if (bucket && record) {
      await completePaymentEvent(bucket, eventId, record).catch((error) => {
        console.error('[stripe-webhook] event_complete_failed', {
          name: error instanceof Error ? error.name : 'unknown',
        });
      });
    }
    return json({ ok: true, received: true });
  }

  // Gift certificate path (sales remain disabled until owner approval).
  if (!seed.gift || !seed.gift.valueUsd || !seed.gift.recipientName || !seed.gift.purchaserName || !seed.gift.purchaserEmail) {
    if (bucket && record) {
      await incompletePaymentEvent(bucket, eventId, record, 'missing_gift_metadata').catch(() => undefined);
    }
    return json({ ok: true, received: true, incomplete: true });
  }

  const giftLedger = giftBucket(env);
  if (!giftLedger) {
    if (bucket && record) await failPaymentEvent(bucket, eventId, record, 'gift_ledger_not_configured');
    return json({ ok: false, error: 'gift_ledger_not_configured' }, 503);
  }
  const code = giftCertificateCodeFor({ eventId });
  let issued;
  try {
    issued = await issueGiftCertificate(giftLedger, {
      version: 1,
      code,
      status: 'active',
      valueCents: Math.round(seed.gift.valueUsd * 100),
      redeemedCents: 0,
      recipientName: seed.gift.recipientName,
      purchaserName: seed.gift.purchaserName,
      purchaserEmail: seed.gift.purchaserEmail,
      ...(seed.gift.recipientEmail ? { recipientEmail: seed.gift.recipientEmail } : {}),
      ...(seed.gift.message ? { message: seed.gift.message } : {}),
      validFromDate,
      activatesAt: activationInstant(validFromDate),
      activationTimezone: 'America/Chicago',
      stripeEventId: eventId,
      stripeSessionId: session.id ?? '',
      issuedAt: paidAt,
      ...(seed.gift.deliveryMethod ? { deliveryMethod: seed.gift.deliveryMethod } : {}),
      ...(seed.gift.purchaseAmountUsd ? { purchaseAmountCents: Math.round(seed.gift.purchaseAmountUsd * 100) } : {}),
      ...(seed.gift.promotionCode ? { promotionCode: seed.gift.promotionCode } : {}),
      ...(seed.gift.promotionDiscountCents ? { promotionDiscountCents: seed.gift.promotionDiscountCents } : {}),
      deliveryStatus: 'pending',
      history: [],
    });
  } catch {
    if (bucket && record) await failPaymentEvent(bucket, eventId, record, 'gift_issue_failed');
    return json({ ok: false, error: 'gift_issue_failed' }, 500);
  }
  if (env.DB) {
    try {
      await projectGiftSale(env.DB, {
        code,
        sessionId: String(session.id ?? ''),
        ...(session.payment_intent ? { paymentIntentId: String(session.payment_intent) } : {}),
        amountCents: amountCents ?? 0,
        ...(session.currency ? { currency: String(session.currency) } : {}),
        valueCents: Math.round(seed.gift.valueUsd * 100),
        purchaserName: seed.gift.purchaserName,
        purchaserEmail: seed.gift.purchaserEmail,
        recipientName: seed.gift.recipientName,
        ...(seed.gift.recipientEmail ? { recipientEmail: seed.gift.recipientEmail } : {}),
        ...(seed.gift.message ? { message: seed.gift.message } : {}),
        deliveryMethod: seed.gift.deliveryMethod ?? 'print',
        ...(validFromDate ? { validFromDate } : {}),
        ...(activationInstant(validFromDate) ? { activatesAt: activationInstant(validFromDate) } : {}),
        eventId,
        paidAt,
      });
    } catch (error) {
      console.error('[stripe-webhook] gift_projection_failed', {
        name: error instanceof Error ? error.name : 'unknown',
      });
      if (bucket && record) await failPaymentEvent(bucket, eventId, record, 'd1_projection_failed');
      return json({ ok: false, error: 'd1_projection_failed' }, 500);
    }
  }
  const fulfillment = buildGiftFulfillment({
    eventId,
    sessionId: session.id ?? '',
    valueUsd: seed.gift.valueUsd,
    recipientName: seed.gift.recipientName,
    purchaserName: seed.gift.purchaserName,
    purchaserEmail: seed.gift.purchaserEmail,
    ...(seed.gift.recipientEmail ? { recipientEmail: seed.gift.recipientEmail } : {}),
    ...(seed.gift.message ? { message: seed.gift.message } : {}),
    validFromDate,
    ...(seed.gift.deliveryMethod ? { deliveryMethod: seed.gift.deliveryMethod } : {}),
    paidAtIso: paidAt,
    ...(env.PUBLIC_SITE_URL ? { siteUrl: env.PUBLIC_SITE_URL } : {}),
  });
  fulfillment['Ledger status'] = issued.created ? 'Created once' : 'Existing record reused';
  fulfillment['Remaining value'] = `$${(remainingCents(issued.record) / 100).toFixed(2)}`;
  const siteUrl = env.PUBLIC_SITE_URL?.replace(/\/+$/, '') || 'https://sparkling-standard.com';
  const communication = env.DB ? await readCommunicationSettings(env.DB).catch(() => null) : null;
  const giftReplyTo = communication
    ? DEPARTMENT_ADDRESSES[communication.settings.replyTo.contact]
    : 'customer-service@sparkling-standard.com';
  const email = buildGiftCertificateEmail({
    code,
    valueUsd: seed.gift.valueUsd,
    recipientName: seed.gift.recipientName,
    purchaserName: seed.gift.purchaserName,
    ...(seed.gift.message ? { message: seed.gift.message } : {}),
    validFromDate,
    paidAtIso: paidAt,
    siteUrl,
    recipient: 'purchaser',
  });
  const purchaserDelivered = await sendCustomerGiftEmail(
    env,
    seed.gift.purchaserEmail,
    email.subject,
    email.html,
    email.text,
    `gift-${eventId}-purchaser`,
    giftReplyTo,
  );
  let recipientDelivered = true;
  if (seed.gift.deliveryMethod === 'recipient_email' && seed.gift.recipientEmail) {
    const recipientEmail = buildGiftCertificateEmail({
      code,
      valueUsd: seed.gift.valueUsd,
      recipientName: seed.gift.recipientName,
      purchaserName: seed.gift.purchaserName,
      ...(seed.gift.message ? { message: seed.gift.message } : {}),
      validFromDate,
      paidAtIso: paidAt,
      siteUrl,
      recipient: 'recipient',
    });
    recipientDelivered = await sendCustomerGiftEmail(
      env,
      seed.gift.recipientEmail,
      recipientEmail.subject,
      recipientEmail.html,
      recipientEmail.text,
      `gift-${eventId}-recipient`,
      giftReplyTo,
    );
  }
  fulfillment['Customer delivery'] =
    purchaserDelivered && recipientDelivered
      ? 'Sent to purchaser' +
        (seed.gift.deliveryMethod === 'recipient_email' && seed.gift.recipientEmail ? ' and recipient' : '')
      : 'FAILED - retry via Stripe or deliver manually';
  if (env.DB) {
    await env.DB
      .prepare('UPDATE gift_certificates SET delivery_status = ?, delivered_at = ?, updated_at = CURRENT_TIMESTAMP WHERE code = ?')
      .bind(
        purchaserDelivered && recipientDelivered ? 'sent' : 'failed',
        purchaserDelivered && recipientDelivered ? new Date().toISOString() : null,
        code,
      )
      .run()
      .catch(() => undefined);
  }
  if (env.DB && metadata.promotion_code && metadata.checkout_attempt) {
    await redeemPromotionRedemption(env.DB, metadata.checkout_attempt.toLowerCase(), session.id ?? '').catch(
      () => undefined,
    );
  }
  if (!purchaserDelivered || !recipientDelivered) {
    if (bucket && record) await failPaymentEvent(bucket, eventId, record, 'customer_delivery_failed');
    return json({ ok: false, error: 'customer_delivery_failed' }, 500);
  }

  const giftNotice = await sendOperationalNotification(env.DB ?? null, env, {
    eventKey: 'payment_received',
    subject: `PAID gift certificate - ${fulfillment['Gift value']} - ${seed.gift.recipientName}`,
    text: Object.entries(fulfillment)
      .map(([label, value]) => `${label}: ${value}`)
      .join('\n'),
    replyTo: DEPARTMENT_ADDRESSES.admin,
    idempotencyKey: `stripe-gift-paid-${eventId}`,
    relatedType: 'stripe_event',
    relatedId: eventId,
  }).catch(() => ({ sent: 0 }));
  const sent =
    (await notifyOwner(
      env,
      `PAID gift certificate - ${fulfillment['Gift value']} - ${seed.gift.recipientName}`,
      fulfillment,
    )) || giftNotice.sent > 0;
  if (!sent) {
    if (bucket && record) await failPaymentEvent(bucket, eventId, record, 'notification_failed');
    return json({ ok: false, error: 'notification_failed' }, 500);
  }
  if (bucket && metadata.checkout_attempt) {
    const attemptKey = ledgerKey('gift-checkouts', metadata.checkout_attempt.toLowerCase());
    const stored = await readLedgerJson<Record<string, unknown>>(bucket, attemptKey).catch(() => null);
    if (stored?.value) {
      await writeLedgerJson(bucket, attemptKey, {
        ...stored.value,
        status: 'completed',
        code,
        sessionId: session.id ?? '',
        completedAt: paidAt,
      }).catch(() => undefined);
    }
  }
  markInMemory(eventId);
  if (bucket && record) {
    await completePaymentEvent(bucket, eventId, record).catch((error) => {
      console.error('[stripe-webhook] event_complete_failed', {
        name: error instanceof Error ? error.name : 'unknown',
      });
    });
  }
  return json({ ok: true, received: true });
}

export async function onRequestGet(): Promise<Response> {
  return json({ ok: false, error: 'method_not_allowed' }, 405);
}
