import { AdminAuthError, audit, type AdminActor } from './operations.ts';
import type { D1Database } from './d1.ts';
import { beginRefund, completeRefund, failRefund } from './refunds.ts';
import { customerStripeAssociation } from './automatic-payments.ts';
import { createInvoicePayUrl, verifyInvoicePayToken } from '../tips/token.ts';
import { normalizeTipCents, tipsEnabled } from '../../config/tips.ts';

export interface StripeBillingEnv {
  STRIPE_SECRET_KEY?: string;
  PUBLIC_SITE_URL?: string;
  ADMIN_STRIPE_BILLING_ENABLED?: string;
  ADMIN_STRIPE_REFUNDS_ENABLED?: string;
  ADMIN_STRIPE_SAVED_CARDS_ENABLED?: string;
  ADMIN_STRIPE_OFF_SESSION_ENABLED?: string;
  ADMIN_STRIPE_AUTOMATIC_COLLECTION_ENABLED?: string;
  ADMIN_STRIPE_PORTAL_ENABLED?: string;
  PORTAL_BILLING_ENABLED?: string;
  STRIPE_BILLING_PORTAL_CONFIGURATION_ID?: string;
  TIPS_LINK_SECRET?: string;
  TIPS_ENABLED?: string;
}

export interface StripeBillingResult {
  url: string;
  sessionId: string;
}

export async function stripeRequestDetailed(
  env: StripeBillingEnv,
  path: string,
  form: URLSearchParams,
  idempotencyKey: string,
): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
  const key = env.STRIPE_SECRET_KEY?.trim();
  if (!key) throw new AdminAuthError(503, 'stripe_not_configured');
  const response = await fetch(`https://api.stripe.com/v1/${path}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      'Idempotency-Key': idempotencyKey,
    } as HeadersInit,
    body: form,
    signal: AbortSignal.timeout(15_000),
  });
  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: response.ok, status: response.status, data };
}

async function stripeRequest(
  env: StripeBillingEnv,
  path: string,
  form: URLSearchParams,
  idempotencyKey: string,
): Promise<Record<string, unknown>> {
  const result = await stripeRequestDetailed(env, path, form, idempotencyKey);
  if (!result.ok) {
    const error = result.data.error as Record<string, unknown> | undefined;
    throw new AdminAuthError(502, String(error?.code ?? error?.message ?? 'stripe_failed'));
  }
  return result.data;
}

export async function createCustomerBillingPortalSession(
  db: D1Database,
  actor: AdminActor,
  customerId: string,
  env: StripeBillingEnv,
): Promise<{ url: string; sessionId: string }> {
  if (env.ADMIN_STRIPE_PORTAL_ENABLED !== 'true') {
    throw new AdminAuthError(503, 'stripe_billing_portal_disabled');
  }
  const customer = await db
    .prepare("SELECT id, primary_branch_id, stripe_customer_id FROM customers WHERE id = ? AND source <> 'financial_system' LIMIT 1")
    .bind(customerId)
    .first<{ id: string; primary_branch_id: string | null; stripe_customer_id: string | null }>();
  if (!customer) throw new AdminAuthError(404, 'customer_not_found');
  if (agentScope(actor) && customer.primary_branch_id !== actor.branchId) {
    throw new AdminAuthError(403, 'forbidden');
  }
  if (!customer.stripe_customer_id) {
    throw new AdminAuthError(409, 'stripe_customer_required');
  }
  const origin = (env.PUBLIC_SITE_URL?.trim() || 'https://sparkling-standard.com').replace(/\/+$/, '');
  const form = new URLSearchParams();
  form.set('customer', customer.stripe_customer_id);
  form.set('return_url', `${origin}/admin/`);
  const configuration = env.STRIPE_BILLING_PORTAL_CONFIGURATION_ID?.trim();
  if (configuration) form.set('configuration', configuration);
  const session = await stripeRequest(
    env,
    'billing_portal/sessions',
    form,
    `billing-portal-${customerId}-${Date.now()}`,
  );
  const url = String(session.url ?? '');
  const sessionId = String(session.id ?? '');
  if (!url || !sessionId) throw new AdminAuthError(502, 'stripe_portal_session_failed');
  await audit(db, {
    actorUserId: actor.id,
    action: 'customer.billing_portal_opened',
    entityType: 'customer',
    entityId: customerId,
  });
  return { url, sessionId };
}

export async function createPortalBillingSession(
  db: D1Database,
  customerId: string,
  verifiedEmail: string,
  env: StripeBillingEnv,
): Promise<{ url: string; sessionId: string }> {
  if (env.PORTAL_BILLING_ENABLED !== 'true') {
    throw new AdminAuthError(503, 'portal_billing_disabled');
  }
  const customer = await db
    .prepare("SELECT id, first_name, last_name, company_name, stripe_customer_id FROM customers WHERE id = ? AND status = 'active' AND source <> 'financial_system' LIMIT 1")
    .bind(customerId)
    .first<{
      id: string;
      first_name: string;
      last_name: string;
      company_name: string;
      stripe_customer_id: string | null;
    }>();
  if (!customer) throw new AdminAuthError(404, 'customer_not_found');
  const name = [customer.first_name, customer.last_name].filter(Boolean).join(' ') || customer.company_name || verifiedEmail;
  const stripeCustomerId = customer.stripe_customer_id || await reusableStripeCustomer(
    db,
    customerId,
    verifiedEmail,
    name,
    env,
  );
  const origin = (env.PUBLIC_SITE_URL?.trim() || 'https://sparkling-standard.com').replace(/\/+$/, '');
  const form = new URLSearchParams();
  form.set('customer', stripeCustomerId);
  form.set('return_url', `${origin}/portal/`);
  const configuration = env.STRIPE_BILLING_PORTAL_CONFIGURATION_ID?.trim();
  if (configuration) form.set('configuration', configuration);
  const session = await stripeRequest(
    env,
    'billing_portal/sessions',
    form,
    `portal-billing-${customerId}-${Date.now()}`,
  );
  const url = String(session.url ?? '');
  const sessionId = String(session.id ?? '');
  if (!url || !sessionId) throw new AdminAuthError(502, 'stripe_portal_session_failed');
  await audit(db, {
    actorUserId: null,
    action: 'customer.portal_billing_session_created',
    entityType: 'customer',
    entityId: customerId,
  });
  return { url, sessionId };
}

async function customerForInvoice(
  db: D1Database,
  invoice: Record<string, unknown>,
  env: StripeBillingEnv,
): Promise<string> {
  const existing = await db
    .prepare('SELECT stripe_customer_id FROM customers WHERE id = ? LIMIT 1')
    .bind(String(invoice.customer_id ?? ''))
    .first<{ stripe_customer_id: string | null }>();
  if (existing?.stripe_customer_id) return existing.stripe_customer_id;
  const contact = await db
    .prepare("SELECT value FROM customer_contacts WHERE customer_id = ? AND kind = 'email' ORDER BY is_primary DESC LIMIT 1")
    .bind(String(invoice.customer_id ?? ''))
    .first<{ value: string }>();
  if (!contact?.value) throw new AdminAuthError(400, 'customer_email_required');
  const form = new URLSearchParams();
  form.set('email', contact.value);
  form.set('name', [invoice.first_name, invoice.last_name].filter(Boolean).join(' ') || contact.value);
  form.set('metadata[customer_id]', String(invoice.customer_id ?? ''));
  const customer = await stripeRequest(env, 'customers', form, `invoice-customer-${String(invoice.customer_id ?? '')}`);
  const stripeCustomerId = String(customer.id ?? '');
  if (!stripeCustomerId) throw new AdminAuthError(502, 'stripe_customer_failed');
  await db
    .prepare('UPDATE customers SET stripe_customer_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
    .bind(stripeCustomerId, String(invoice.customer_id ?? ''))
    .run();
  return stripeCustomerId;
}

export async function createInvoicePaymentLink(
  db: D1Database,
  actor: AdminActor,
  invoiceId: string,
  env: StripeBillingEnv,
): Promise<StripeBillingResult> {
  if (env.ADMIN_STRIPE_BILLING_ENABLED !== 'true') {
    throw new AdminAuthError(503, 'stripe_billing_disabled');
  }
  const result = await db
    .prepare(
      `SELECT i.*, c.first_name, c.last_name FROM invoices i
       JOIN customers c ON c.id = i.customer_id WHERE i.id = ? LIMIT 1`,
    )
    .bind(invoiceId)
    .first<Record<string, unknown>>();
  if (!result) throw new AdminAuthError(404, 'invoice_not_found');
  if (agentScope(actor) && result.branch_id !== actor.branchId) throw new AdminAuthError(403, 'forbidden');
  if (!['open', 'partially_paid', 'overdue'].includes(String(result.status))) {
    throw new AdminAuthError(409, 'invoice_not_payable');
  }
  const balance = Number(result.balance_cents) || 0;
  if (balance <= 0) throw new AdminAuthError(409, 'invoice_paid');
  if (result.payment_url) {
    const existingSessionId = String(result.stripe_checkout_session_id ?? '');
    if (!existingSessionId) throw new AdminAuthError(502, 'invoice_session_unverified');
    const session = await stripeGet(env, `checkout/sessions/${encodeURIComponent(existingSessionId)}`).catch(
      () => null,
    );
    if (!session) throw new AdminAuthError(502, 'invoice_session_unverified');
    const status = String(session.status ?? '');
    const sessionAmount = Number(session.amount_total);
    if (status === 'open' && sessionAmount === balance) {
      return { url: String(result.payment_url), sessionId: existingSessionId };
    }
    if (status === 'complete') throw new AdminAuthError(409, 'invoice_payment_processing');
    if (status === 'open') {
      const expired = await expireInvoiceCheckoutSession(env, existingSessionId);
      if (!expired) throw new AdminAuthError(502, 'invoice_session_unverified');
    } else if (status !== 'expired') {
      throw new AdminAuthError(502, 'invoice_session_unverified');
    }
    await db
      .prepare(
        'UPDATE invoices SET payment_url = NULL, stripe_checkout_session_id = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
      )
      .bind(invoiceId)
      .run();
  }
  const origin = (env.PUBLIC_SITE_URL?.trim() || 'https://sparkling-standard.com').replace(/\/+$/, '');
  const stripeCustomerId = await customerForInvoice(db, result, env);
  const form = new URLSearchParams();
  form.set('mode', 'payment');
  form.set('customer', stripeCustomerId);
  form.set('client_reference_id', invoiceId);
  form.set('success_url', `${origin}/invoice-payment/?status=success&session_id={CHECKOUT_SESSION_ID}`);
  form.set('cancel_url', `${origin}/invoice-payment/?status=cancelled`);
  form.set('line_items[0][quantity]', '1');
  form.set('line_items[0][price_data][currency]', 'usd');
  form.set('line_items[0][price_data][unit_amount]', String(balance));
  form.set('line_items[0][price_data][product_data][name]', `Sparkling Standard invoice ${String(result.number ?? '')}`);
  form.set('metadata[checkout_kind]', 'invoice_payment');
  form.set('metadata[invoice_id]', invoiceId);
  form.set('metadata[customer_id]', String(result.customer_id ?? ''));
  form.set('payment_intent_data[metadata][invoice_id]', invoiceId);
  const session = await stripeRequest(env, 'checkout/sessions', form, `invoice-checkout-${invoiceId}-${balance}`);
  const url = String(session.url ?? '');
  const sessionId = String(session.id ?? '');
  if (!url || !sessionId) throw new AdminAuthError(502, 'stripe_session_failed');
  await db
    .prepare('UPDATE invoices SET payment_url = ?, stripe_checkout_session_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
    .bind(url, sessionId, invoiceId)
    .run();
  await audit(db, { actorUserId: actor.id, action: 'invoice.payment_link_created', entityType: 'invoice', entityId: invoiceId });
  return { url, sessionId };
}

function agentScope(actor: AdminActor): boolean {
  return actor.role !== 'owner' && Boolean(actor.branchId);
}

async function invoiceForCheckout(
  db: D1Database,
  invoiceId: string,
): Promise<Record<string, unknown>> {
  const invoice = await db
    .prepare(
      `SELECT i.*, c.first_name, c.last_name, c.company_name,
              a.status AS appointment_status
       FROM invoices i
       JOIN customers c ON c.id = i.customer_id
       LEFT JOIN appointments a ON a.id = i.appointment_id
       WHERE i.id = ? LIMIT 1`,
    )
    .bind(invoiceId)
    .first<Record<string, unknown>>();
  if (!invoice) throw new AdminAuthError(404, 'invoice_not_found');
  return invoice;
}

function invoiceCheckoutMode(
  invoice: Record<string, unknown>,
  mode: 'invoice' | 'tip',
  balance: number,
): 'invoice' | 'tip' {
  if (mode === 'tip') {
    if (balance > 0) throw new AdminAuthError(409, 'invoice_balance_outstanding');
    if (String(invoice.status) !== 'paid') throw new AdminAuthError(409, 'invoice_payment_required');
    if (
      invoice.appointment_id &&
      String(invoice.appointment_status ?? '') !== 'completed'
    ) {
      throw new AdminAuthError(409, 'service_not_completed');
    }
    return 'tip';
  }
  if (balance > 0) return 'invoice';
  if (String(invoice.status) === 'paid') {
    if (
      invoice.appointment_id &&
      String(invoice.appointment_status ?? '') !== 'completed'
    ) {
      throw new AdminAuthError(409, 'service_not_completed');
    }
    return 'tip';
  }
  throw new AdminAuthError(409, 'invoice_not_payable');
}

export interface InvoiceCheckoutResult {
  url: string;
  sessionId: string;
  serviceCents: number;
  tipCents: number;
  totalCents: number;
  mode: 'invoice' | 'tip';
}

/**
 * Creates (or safely reuses) the Stripe Checkout session for an invoice. The
 * service amount comes only from the invoice balance; the gratuity is a
 * separate, validated line item. Tip-only sessions never include service.
 */
export async function createInvoiceCheckoutSession(
  db: D1Database,
  invoiceId: string,
  env: StripeBillingEnv,
  options: { tipCents?: unknown; mode?: 'invoice' | 'tip'; token?: string } = {},
): Promise<InvoiceCheckoutResult> {
  if (env.ADMIN_STRIPE_BILLING_ENABLED !== 'true') {
    throw new AdminAuthError(503, 'stripe_billing_disabled');
  }
  if (!tipsEnabled(env)) throw new AdminAuthError(503, 'tips_disabled');
  const invoice = await invoiceForCheckout(db, invoiceId);
  if (String(invoice.status) === 'void') throw new AdminAuthError(409, 'invoice_void');
  const balance = Math.max(0, Number(invoice.balance_cents) || 0);
  const mode = invoiceCheckoutMode(invoice, options.mode === 'tip' ? 'tip' : 'invoice', balance);
  const serviceCents = mode === 'tip' ? 0 : balance;
  const tipCents = normalizeTipCents(options.tipCents);
  if (tipCents === 0 && serviceCents === 0) {
    throw new AdminAuthError(400, 'tip_or_balance_required');
  }
  const total = serviceCents + tipCents;
  const existingSessionId = String(invoice.stripe_checkout_session_id ?? '');
  if (existingSessionId) {
    const existing = await stripeGet(env, `checkout/sessions/${encodeURIComponent(existingSessionId)}`).catch(
      () => null,
    );
    if (existing) {
      const status = String(existing.status ?? '');
      const metadata = (existing.metadata ?? {}) as Record<string, string>;
      const existingTotal = Number(existing.amount_total);
      const existingTip = Number(metadata.tip_cents ?? -1);
      if (
        status === 'open' &&
        existingTotal === total &&
        existingTip === tipCents &&
        metadata.checkout_kind === (serviceCents > 0 ? 'invoice_payment' : 'invoice_tip')
      ) {
        const existingUrl = String(existing.url ?? '');
        if (!existingUrl) throw new AdminAuthError(502, 'invoice_session_unverified');
        return {
          url: existingUrl,
          sessionId: existingSessionId,
          serviceCents,
          tipCents,
          totalCents: total,
          mode,
        };
      }
      if (status === 'complete') throw new AdminAuthError(409, 'invoice_payment_processing');
      if (status === 'open') {
        const expired = await expireInvoiceCheckoutSession(env, existingSessionId);
        if (!expired) throw new AdminAuthError(502, 'invoice_session_unverified');
      }
      await db
        .prepare('UPDATE invoices SET stripe_checkout_session_id = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
        .bind(invoiceId)
        .run();
    } else {
      await db
        .prepare('UPDATE invoices SET stripe_checkout_session_id = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
        .bind(invoiceId)
        .run();
    }
  }
  const origin = (env.PUBLIC_SITE_URL?.trim() || 'https://sparkling-standard.com').replace(/\/+$/, '');
  const stripeCustomerId = await customerForInvoice(db, invoice, env);
  const redirect = options.token
    ? `${origin}/invoice-pay/?token=${encodeURIComponent(options.token)}`
    : `${origin}/invoice-payment/`;
  const form = new URLSearchParams();
  form.set('mode', 'payment');
  form.set('customer', stripeCustomerId);
  form.set('client_reference_id', invoiceId);
  form.set('success_url', `${redirect}${redirect.includes('?') ? '&' : '?'}status=success&session_id={CHECKOUT_SESSION_ID}`);
  form.set('cancel_url', `${redirect}${redirect.includes('?') ? '&' : '?'}status=cancelled`);
  let index = 0;
  if (serviceCents > 0) {
    form.set(`line_items[${index}][quantity]`, '1');
    form.set(`line_items[${index}][price_data][currency]`, 'usd');
    form.set(`line_items[${index}][price_data][unit_amount]`, String(serviceCents));
    form.set(`line_items[${index}][price_data][product_data][name]`, `Cleaning service — invoice ${String(invoice.number ?? '')}`);
    index += 1;
  }
  if (tipCents > 0) {
    form.set(`line_items[${index}][quantity]`, '1');
    form.set(`line_items[${index}][price_data][currency]`, 'usd');
    form.set(`line_items[${index}][price_data][unit_amount]`, String(tipCents));
    form.set(`line_items[${index}][price_data][product_data][name]`, 'Optional gratuity for your cleaning team');
    index += 1;
  }
  const checkoutKind = serviceCents > 0 ? 'invoice_payment' : 'invoice_tip';
  form.set('metadata[checkout_kind]', checkoutKind);
  form.set('metadata[invoice_id]', invoiceId);
  form.set('metadata[customer_id]', String(invoice.customer_id ?? ''));
  form.set('metadata[service_amount_cents]', String(serviceCents));
  form.set('metadata[tip_cents]', String(tipCents));
  form.set('payment_intent_data[metadata][invoice_id]', invoiceId);
  form.set('payment_intent_data[metadata][checkout_kind]', checkoutKind);
  form.set('payment_intent_data[metadata][tip_cents]', String(tipCents));
  const session = await stripeRequest(
    env,
    'checkout/sessions',
    form,
    `invoice-checkout-${invoiceId}-${serviceCents}-${tipCents}`,
  );
  const url = String(session.url ?? '');
  const sessionId = String(session.id ?? '');
  if (!url || !sessionId) throw new AdminAuthError(502, 'stripe_session_failed');
  await db
    .prepare('UPDATE invoices SET stripe_checkout_session_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
    .bind(sessionId, invoiceId)
    .run();
  await audit(db, {
    actorUserId: null,
    action: 'invoice.tip_checkout_created',
    entityType: 'invoice',
    entityId: invoiceId,
    detail: `${checkoutKind}:${serviceCents}:${tipCents}`,
  });
  return { url, sessionId, serviceCents, tipCents, totalCents: total, mode };
}

export async function createInvoicePaymentPageLink(
  db: D1Database,
  actor: AdminActor,
  invoiceId: string,
  env: StripeBillingEnv,
  mode: 'invoice' | 'tip' = 'invoice',
): Promise<{ url: string; sessionId: '' }> {
  if (env.ADMIN_STRIPE_BILLING_ENABLED !== 'true') {
    throw new AdminAuthError(503, 'stripe_billing_disabled');
  }
  if (!tipsEnabled(env)) throw new AdminAuthError(503, 'tips_disabled');
  const invoice = await invoiceForCheckout(db, invoiceId);
  if (agentScope(actor) && invoice.branch_id !== actor.branchId) throw new AdminAuthError(403, 'forbidden');
  const balance = Math.max(0, Number(invoice.balance_cents) || 0);
  if (mode === 'invoice' && !['open', 'partially_paid', 'overdue'].includes(String(invoice.status))) {
    throw new AdminAuthError(409, 'invoice_not_payable');
  }
  if (mode === 'invoice' && balance <= 0) throw new AdminAuthError(409, 'invoice_paid');
  if (mode === 'tip') {
    invoiceCheckoutMode(invoice, 'tip', balance);
  }
  const url = await createInvoicePayUrl(env, invoiceId, mode);
  await db
    .prepare('UPDATE invoices SET payment_url = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
    .bind(url, invoiceId)
    .run();
  await audit(db, {
    actorUserId: actor.id,
    action: 'invoice.payment_page_link_created',
    entityType: 'invoice',
    entityId: invoiceId,
    detail: mode,
  });
  return { url, sessionId: '' };
}

export async function tipLinkForInvoice(
  db: D1Database,
  invoiceId: string,
  env: StripeBillingEnv,
): Promise<{ url: string; expiresAt: string }> {
  if (!tipsEnabled(env)) throw new AdminAuthError(503, 'tips_disabled');
  const invoice = await invoiceForCheckout(db, invoiceId);
  invoiceCheckoutMode(invoice, 'tip', Math.max(0, Number(invoice.balance_cents) || 0));
  const token = await createInvoicePayUrl(env, invoiceId, 'tip');
  const verified = await verifyInvoicePayToken(env, new URL(token).searchParams.get('token') ?? '');
  return { url: token, expiresAt: verified?.expiresAt ?? '' };
}

export async function refundStripePayment(
  db: D1Database,
  actor: AdminActor,
  paymentId: string,
  amountCents: number,
  env: StripeBillingEnv,
  idempotencyKey?: string,
): Promise<{ refundId: string; status: 'succeeded' | 'pending' }> {
  if (env.ADMIN_STRIPE_REFUNDS_ENABLED !== 'true') throw new AdminAuthError(503, 'stripe_refunds_disabled');
  const payment = await db
    .prepare("SELECT * FROM payments WHERE id = ? AND provider = 'stripe' LIMIT 1")
    .bind(paymentId)
    .first<Record<string, unknown>>();
  if (!payment) throw new AdminAuthError(404, 'stripe_payment_not_found');
  if (agentScope(actor) && payment.branch_id !== actor.branchId) throw new AdminAuthError(403, 'forbidden');
  const intent = String(payment.stripe_payment_intent_id ?? '');
  if (!intent) throw new AdminAuthError(400, 'stripe_payment_intent_missing');
  const amount = Math.round(amountCents);
  if (amount <= 0) throw new AdminAuthError(400, 'refund_amount_invalid');
  const requestId = idempotencyKey?.trim() || `stripe-refund-${crypto.randomUUID()}`;
  const local = await beginRefund(db, actor, {
    paymentId,
    amountCents: amount,
    reason: 'admin stripe refund',
    idempotencyKey: requestId,
    status: 'pending',
  });
  if (local.status === 'succeeded') {
    const stored = await db
      .prepare('SELECT stripe_refund_id FROM refunds WHERE id = ? LIMIT 1')
      .bind(local.id)
      .first<{ stripe_refund_id: string | null }>();
    return { refundId: stored?.stripe_refund_id || local.id, status: 'succeeded' };
  }
  if (local.status === 'failed') throw new AdminAuthError(409, 'refund_failed');

  const form = new URLSearchParams();
  form.set('payment_intent', intent);
  form.set('amount', String(amount));
  const refund = await stripeRequest(env, 'refunds', form, `invoice-refund-${requestId}`);
  const stripeRefundId = String(refund.id ?? '');
  if (!stripeRefundId) throw new AdminAuthError(502, 'stripe_refund_failed');
  const stripeStatus = String(refund.status ?? 'succeeded').toLowerCase();
  if (stripeStatus === 'failed' || stripeStatus === 'canceled') {
    await failRefund(db, actor, local.id, `stripe:${stripeStatus}`);
    throw new AdminAuthError(502, 'refund_failed');
  }
  if (stripeStatus === 'pending') {
    return { refundId: local.id, status: 'pending' };
  }
  await completeRefund(db, actor, local.id, stripeRefundId);
  await audit(db, {
    actorUserId: actor.id,
    action: 'refund.stripe_succeeded',
    entityType: 'payment',
    entityId: paymentId,
    detail: stripeRefundId,
  });
  return { refundId: stripeRefundId, status: 'succeeded' };
}

export async function expireInvoiceCheckoutSession(env: StripeBillingEnv, sessionId: string): Promise<boolean> {
  const key = env.STRIPE_SECRET_KEY?.trim();
  if (!key || !sessionId) return false;
  try {
    const current = await stripeGet(env, `checkout/sessions/${encodeURIComponent(sessionId)}`);
    const status = String(current.status ?? '');
    // Already expired is safe; complete/in-progress payment must never be
    // hidden by voiding the invoice.
    if (status === 'expired') return true;
    if (status !== 'open') return false;
    const response = await fetch(
      `https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sessionId)}/expire`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(15_000),
      },
    );
    return response.ok;
  } catch {
    return false;
  }
}

export async function stripeGet(env: StripeBillingEnv, path: string): Promise<Record<string, unknown>> {
  const key = env.STRIPE_SECRET_KEY?.trim();
  if (!key) throw new AdminAuthError(503, 'stripe_not_configured');
  const response = await fetch(`https://api.stripe.com/v1/${path}`, {
    headers: { Authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(15_000),
  });
  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) throw new AdminAuthError(502, 'stripe_lookup_failed');
  return data;
}

async function reusableStripeCustomer(
  db: D1Database,
  customerId: string,
  email: string,
  name: string,
  env: StripeBillingEnv,
): Promise<string> {
  const existing = await db
    .prepare('SELECT stripe_customer_id FROM customers WHERE id = ? LIMIT 1')
    .bind(customerId)
    .first<{ stripe_customer_id: string | null }>();
  if (existing?.stripe_customer_id) return existing.stripe_customer_id;
  const form = new URLSearchParams();
  form.set('email', email);
  form.set('name', name);
  form.set('metadata[customer_id]', customerId);
  const customer = await stripeRequest(env, 'customers', form, `customer-${customerId}`);
  const id = String(customer.id ?? '');
  if (!id) throw new AdminAuthError(502, 'stripe_customer_failed');
  await db.prepare('UPDATE customers SET stripe_customer_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').bind(id, customerId).run();
  return id;
}

async function createHostedSetupSession(
  db: D1Database,
  actor: AdminActor | null,
  input: {
    customerId: string;
    email: string;
    name: string;
    authorizationId?: string | null;
    successPath?: string;
    cancelPath?: string;
  },
  env: StripeBillingEnv,
  idempotencyKey: string,
): Promise<{ url: string; sessionId: string; enrollmentId: string; stripeCustomerId: string }> {
  if (env.ADMIN_STRIPE_SAVED_CARDS_ENABLED !== 'true') {
    throw new AdminAuthError(503, 'saved_cards_disabled');
  }
  const stripeCustomerId = await reusableStripeCustomer(
    db,
    input.customerId,
    input.email,
    input.name,
    env,
  );
  const origin = (env.PUBLIC_SITE_URL?.trim() || 'https://sparkling-standard.com').replace(/\/+$/, '');
  const enrollmentId = `pmenr_${crypto.randomUUID()}`;
  const successPath = input.successPath ?? '/payment-authorization/';
  const cancelPath = input.cancelPath ?? '/payment-authorization/';
  const form = new URLSearchParams();
  form.set('mode', 'setup');
  form.set('customer', stripeCustomerId);
  form.set('payment_method_types[0]', 'card');
  form.set('success_url', `${origin}${successPath}?status=card_saved&session_id={CHECKOUT_SESSION_ID}`);
  form.set('cancel_url', `${origin}${cancelPath}?status=card_cancelled`);
  form.set('metadata[checkout_kind]', 'saved_card_setup');
  form.set('metadata[customer_id]', input.customerId);
  form.set('metadata[enrollment_id]', enrollmentId);
  if (input.authorizationId) form.set('metadata[authorization_id]', input.authorizationId);
  const session = await stripeRequest(env, 'checkout/sessions', form, idempotencyKey);
  const url = String(session.url ?? '');
  const sessionId = String(session.id ?? '');
  if (!url || !sessionId) throw new AdminAuthError(502, 'stripe_session_failed');
  await db
    .prepare(
      `INSERT INTO payment_method_enrollments
       (id, customer_id, stripe_customer_id, stripe_checkout_session_id, status, authorization_id,
        created_by_admin_user_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, ?)`,
    )
    .bind(
      enrollmentId,
      input.customerId,
      stripeCustomerId,
      sessionId,
      input.authorizationId ?? null,
      actor?.id ?? null,
      new Date().toISOString(),
      new Date().toISOString(),
    )
    .run();
  await audit(db, {
    actorUserId: actor?.id ?? null,
    action: 'customer.payment_method_enrollment_created',
    entityType: 'customer',
    entityId: input.customerId,
    detail: `${enrollmentId}:${input.authorizationId ?? ''}`,
  });
  return { url, sessionId, enrollmentId, stripeCustomerId };
}

export async function createSavedCardSetupSession(
  db: D1Database,
  actor: AdminActor | null,
  authorizationId: string,
  env: StripeBillingEnv,
): Promise<{ url: string; sessionId: string }> {
  if (env.ADMIN_STRIPE_SAVED_CARDS_ENABLED !== 'true') throw new AdminAuthError(503, 'saved_cards_disabled');
  const auth = await db
    .prepare(
      `SELECT pa.*, c.first_name, c.last_name,
              (SELECT value FROM customer_contacts cc WHERE cc.customer_id = pa.customer_id AND cc.kind = 'email' ORDER BY cc.is_primary DESC LIMIT 1) AS email
       FROM payment_authorizations pa JOIN customers c ON c.id = pa.customer_id
       WHERE pa.id = ? LIMIT 1`,
    )
    .bind(authorizationId)
    .first<Record<string, unknown>>();
  if (!auth) throw new AdminAuthError(404, 'authorization_not_found');
  if (auth.status !== 'pending_card') throw new AdminAuthError(409, 'authorization_not_ready_for_card');
  if (!auth.email) throw new AdminAuthError(400, 'customer_email_required');
  const name = [auth.first_name, auth.last_name].filter(Boolean).join(' ') || 'Customer';
  const setup = await createHostedSetupSession(
    db,
    actor,
    {
      customerId: String(auth.customer_id),
      email: String(auth.email),
      name,
      authorizationId,
    },
    env,
    `saved-card-setup-${authorizationId}`,
  );
  await db
    .prepare("UPDATE payment_authorizations SET stripe_setup_session_id = ?, setup_url = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?")
    .bind(setup.sessionId, setup.url, authorizationId)
    .run();
  if (actor) {
    await audit(db, { actorUserId: actor.id, action: 'payment_authorization.card_setup_created', entityType: 'payment_authorization', entityId: authorizationId });
  }
  return { url: setup.url, sessionId: setup.sessionId };
}

export async function createCustomerCardSetupSession(
  db: D1Database,
  actor: AdminActor,
  customerId: string,
  env: StripeBillingEnv,
  options: { authorizationId?: string } = {},
): Promise<{ url: string; sessionId: string; enrollmentId: string }> {
  if (actor.role !== 'owner' && !actor.permissions.includes('finance.write')) {
    throw new AdminAuthError(403, 'forbidden');
  }
  const customer = await db
    .prepare(
      `SELECT c.id, c.primary_branch_id, c.first_name, c.last_name, c.company_name,
              (SELECT value FROM customer_contacts cc WHERE cc.customer_id = c.id AND cc.kind = 'email' ORDER BY cc.is_primary DESC, cc.created_at ASC LIMIT 1) AS email
       FROM customers c WHERE c.id = ? AND c.source <> 'financial_system' LIMIT 1`,
    )
    .bind(customerId)
    .first<Record<string, unknown>>();
  if (!customer) throw new AdminAuthError(404, 'customer_not_found');
  if (actor.role !== 'owner') {
    if (!actor.branchId || String(customer.primary_branch_id ?? '') !== actor.branchId) {
      throw new AdminAuthError(403, 'forbidden');
    }
  }
  if (!customer.email) throw new AdminAuthError(400, 'customer_email_required');
  const authorizationId = options.authorizationId?.trim() || null;
  if (authorizationId) {
    const authorization = await db
      .prepare('SELECT id, status FROM payment_authorizations WHERE id = ? AND customer_id = ? LIMIT 1')
      .bind(authorizationId, customerId)
      .first<{ id: string; status: string }>();
    if (!authorization) throw new AdminAuthError(404, 'authorization_not_found');
    if (authorization.status !== 'pending_card') {
      throw new AdminAuthError(409, 'authorization_not_ready_for_card');
    }
  }
  const name =
    [customer.first_name, customer.last_name].filter(Boolean).join(' ') ||
    String(customer.company_name ?? '') ||
    'Customer';
  const setup = await createHostedSetupSession(
    db,
    actor,
    { customerId, email: String(customer.email), name, authorizationId },
    env,
    `customer-card-setup-${customerId}-${crypto.randomUUID()}`,
  );
  return { url: setup.url, sessionId: setup.sessionId, enrollmentId: setup.enrollmentId };
}

/**
 * Customer-initiated saved-card enrollment from the customer portal. Uses the
 * same Stripe-hosted setup session and webhook reconciliation as the
 * administrator workflow; no raw card data touches this application.
 */
export async function createPortalSavedCardSetupSession(
  db: D1Database,
  customerId: string,
  env: StripeBillingEnv,
): Promise<{ url: string; sessionId: string; enrollmentId: string }> {
  if (env.ADMIN_STRIPE_SAVED_CARDS_ENABLED !== 'true') {
    throw new AdminAuthError(503, 'saved_cards_disabled');
  }
  const customer = await db
    .prepare(
      `SELECT c.id, c.first_name, c.last_name, c.company_name,
              (SELECT value FROM customer_contacts cc WHERE cc.customer_id = c.id AND cc.kind = 'email' ORDER BY cc.is_primary DESC, cc.created_at ASC LIMIT 1) AS email
       FROM customers c WHERE c.id = ? AND c.status = 'active' AND c.source <> 'financial_system' LIMIT 1`,
    )
    .bind(customerId)
    .first<Record<string, unknown>>();
  if (!customer) throw new AdminAuthError(404, 'customer_not_found');
  if (!customer.email) throw new AdminAuthError(400, 'customer_email_required');
  const name =
    [customer.first_name, customer.last_name].filter(Boolean).join(' ') ||
    String(customer.company_name ?? '') ||
    'Customer';
  const setup = await createHostedSetupSession(
    db,
    null,
    {
      customerId,
      email: String(customer.email),
      name,
      successPath: '/portal/',
      cancelPath: '/portal/',
    },
    env,
    `portal-card-setup-${customerId}-${crypto.randomUUID()}`,
  );
  await audit(db, {
    actorUserId: null,
    action: 'portal.payment_method_enrollment_created',
    entityType: 'customer',
    entityId: customerId,
    detail: setup.enrollmentId,
  }).catch(() => undefined);
  return { url: setup.url, sessionId: setup.sessionId, enrollmentId: setup.enrollmentId };
}

export async function recordSavedCardSetup(
  db: D1Database,
  session: { id?: string; customer?: string; setup_intent?: string; metadata?: Record<string, string> },
  env: StripeBillingEnv,
): Promise<{ saved: boolean; savedPaymentMethodId?: string; isDefault?: boolean }> {
  const metadata = session.metadata ?? {};
  const authorizationId = String(metadata.authorization_id ?? '');
  const enrollmentId = String(metadata.enrollment_id ?? '');
  const customerId = String(metadata.customer_id ?? '');
  if (!customerId || !session.setup_intent) return { saved: false };
  if (!authorizationId && !enrollmentId) return { saved: false };
  const sessionCustomerId = String(session.customer ?? '');
  if (!sessionCustomerId) return { saved: false };
  const enrollment = enrollmentId
    ? await db
        .prepare('SELECT * FROM payment_method_enrollments WHERE id = ? AND customer_id = ? LIMIT 1')
        .bind(enrollmentId, customerId)
        .first<Record<string, unknown>>()
    : null;
  if (enrollmentId && !enrollment) return { saved: false };
  if (enrollment && enrollment.status === 'completed' && enrollment.stripe_checkout_session_id === String(session.id ?? '')) {
    const enrollmentMethodId = String(enrollment.saved_payment_method_id ?? '');
    return {
      saved: true,
      ...(enrollmentMethodId ? { savedPaymentMethodId: enrollmentMethodId } : {}),
    };
  }
  const customer = await db
    .prepare("SELECT id FROM customers WHERE id = ? AND source <> 'financial_system' LIMIT 1")
    .bind(customerId)
    .first<{ id: string }>();
  if (!customer) return { saved: false };
  let customerStripeId = await customerStripeAssociation(db, customerId);
  if (customerStripeId && customerStripeId !== sessionCustomerId) {
    throw new AdminAuthError(409, 'payment_method_customer_mismatch');
  }
  if (!customerStripeId) {
    await db
      .prepare('UPDATE customers SET stripe_customer_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
      .bind(sessionCustomerId, customerId)
      .run();
    customerStripeId = sessionCustomerId;
  }
  const intent = await stripeGet(env, `setup_intents/${encodeURIComponent(session.setup_intent)}`);
  const intentCustomer = String(intent.customer ?? '');
  if (intentCustomer && intentCustomer !== sessionCustomerId) {
    throw new AdminAuthError(409, 'payment_method_customer_mismatch');
  }
  const paymentMethodId = String(intent.payment_method ?? '');
  if (!paymentMethodId) return { saved: false };
  const method = await stripeGet(env, `payment_methods/${encodeURIComponent(paymentMethodId)}`);
  const methodCustomer = String(method.customer ?? '');
  if (methodCustomer && methodCustomer !== sessionCustomerId) {
    throw new AdminAuthError(409, 'payment_method_customer_mismatch');
  }
  const card = (method.card ?? {}) as Record<string, unknown>;
  const billingDetails =
    method.billing_details && typeof method.billing_details === 'object'
      ? (method.billing_details as Record<string, unknown>)
      : {};
  const billingName = String(billingDetails.name ?? '').trim().slice(0, 200);
  const now = new Date().toISOString();
  const consentId = `consent_${crypto.randomUUID()}`;
  await db
    .prepare(
      `INSERT INTO payment_method_consents (id, customer_id, version, accepted_at, evidence_r2_key, ip_hash)
       VALUES (?, ?, '2026-12-19.payment-method-enrollment.v1', ?, NULL, NULL)`,
    )
    .bind(consentId, customerId, now)
    .run();
  const existing = await db
    .prepare('SELECT * FROM saved_payment_methods WHERE stripe_payment_method_id = ? LIMIT 1')
    .bind(paymentMethodId)
    .first<Record<string, unknown>>();
  if (existing && String(existing.customer_id) !== customerId) {
    throw new AdminAuthError(409, 'payment_method_customer_mismatch');
  }
  const activeRows = await db
    .prepare("SELECT id, is_default FROM saved_payment_methods WHERE customer_id = ? AND status = 'active'")
    .bind(customerId)
    .all<{ id: string; is_default: number }>();
  const otherActive = (activeRows.results ?? []).filter((row) => String(row.id) !== String(existing?.id ?? ''));
  const hasOtherDefault = otherActive.some((row) => Number(row.is_default) === 1);
  let isDefault = 0;
  if (existing && Number(existing.is_default) === 1 && !hasOtherDefault) isDefault = 1;
  else if (otherActive.length === 0 && !hasOtherDefault) isDefault = 1;
  const savedId = String(existing?.id ?? `pm_${crypto.randomUUID()}`);
  await db
    .prepare(
      `INSERT INTO saved_payment_methods
       (id, customer_id, stripe_customer_id, stripe_payment_method_id, brand, last4,
        exp_month, exp_year, billing_name, is_default, status, consent_id, created_at,
        updated_at, revoked_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, NULL)
       ON CONFLICT(stripe_payment_method_id) DO UPDATE SET
         status = 'active', brand = excluded.brand, last4 = excluded.last4,
         exp_month = excluded.exp_month, exp_year = excluded.exp_year,
         billing_name = excluded.billing_name, is_default = excluded.is_default,
         consent_id = excluded.consent_id, updated_at = excluded.updated_at, revoked_at = NULL`,
    )
    .bind(
      savedId,
      customerId,
      sessionCustomerId,
      paymentMethodId,
      String(card.brand ?? ''),
      String(card.last4 ?? ''),
      Number(card.exp_month) || null,
      Number(card.exp_year) || null,
      billingName,
      isDefault,
      consentId,
      now,
      now,
    )
    .run();
  const saved = await db
    .prepare('SELECT id, is_default FROM saved_payment_methods WHERE stripe_payment_method_id = ? LIMIT 1')
    .bind(paymentMethodId)
    .first<{ id: string; is_default: number }>();
  const savedMethodId = saved?.id ?? savedId;
  if (authorizationId) {
    await db
      .prepare(
        `UPDATE payment_authorizations
         SET saved_payment_method_id = ?,
             status = CASE WHEN status = 'pending_card' THEN 'active' ELSE status END,
             stripe_setup_session_id = ?, setup_url = NULL, updated_at = ?
         WHERE id = ? AND customer_id = ?`,
      )
      .bind(savedMethodId, String(session.id ?? ''), now, authorizationId, customerId)
      .run();
    await audit(db, {
      actorUserId: null,
      action: 'payment_authorization.card_saved',
      entityType: 'payment_authorization',
      entityId: authorizationId,
    });
  }
  if (enrollmentId) {
    await db
      .prepare(
        `UPDATE payment_method_enrollments
         SET status = 'completed', completed_at = ?, updated_at = ?, error_detail = '',
             saved_payment_method_id = ?
         WHERE id = ? AND customer_id = ?`,
      )
      .bind(now, now, savedMethodId, enrollmentId, customerId)
      .run();
  }
  await audit(db, {
    actorUserId: null,
    action: 'customer.payment_method_enrolled',
    entityType: 'customer',
    entityId: customerId,
    detail: `${savedMethodId}:${String(card.brand ?? '')}:${String(card.last4 ?? '')}:default=${saved?.is_default === 1 ? 'yes' : 'no'};enrollment=${enrollmentId};authorization=${authorizationId}`,
  });
  return { saved: true, savedPaymentMethodId: savedMethodId, isDefault: saved?.is_default === 1 };
}
