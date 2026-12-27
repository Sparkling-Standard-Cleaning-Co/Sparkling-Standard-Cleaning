import { adminDb, type AdminDbEnv } from '../../../src/lib/admin/d1.ts';
import { AdminAuthError, audit, requireActor, requireCsrf, requireStepUp } from '../../../src/lib/admin/operations.ts';
import { verifyPassword } from '../../../src/lib/admin/auth.ts';
import {
  createPaymentAuthorization,
  listPaymentAuthorizations,
  regeneratePaymentAuthorizationLink,
  revokePaymentAuthorization,
  type AuthorizationKind,
  type CollectionTiming,
} from '../../../src/lib/admin/payment-authorization.ts';
import {
  chargeCard,
  chargeInvoiceWithAuthorization,
  previewCardCharge,
  reconcileCardChargeRequest,
  type CardChargeInput,
} from '../../../src/lib/admin/card-charges.ts';
import {
  createCustomerCardSetupSession,
  type StripeBillingEnv,
} from '../../../src/lib/admin/stripe-billing.ts';
import { loadAutomaticPaymentState, setAutomaticPaymentsEnabled } from '../../../src/lib/admin/automatic-payments.ts';
import {
  revokeSavedPaymentMethod,
  setDefaultSavedPaymentMethod,
} from '../../../src/lib/admin/payment-methods.ts';
import {
  inspectStripeCustomerPaymentMethods,
  linkSignedAuthorization,
  reconcileStripeCustomerPaymentMethod,
  reviewSignedAuthorizations,
} from '../../../src/lib/admin/authorization-reconciliation.ts';
import { loadBillingWorkspace } from '../../../src/lib/admin/billing-workspace.ts';
import {
  resolveRecurringVisitTax,
  setRecurringPlanAddonTaxTreatment,
} from '../../../src/lib/admin/recurring-addons.ts';
import { deliverInvoiceReceipt, type InvoiceReceiptEnv } from '../../../src/lib/invoicing/invoice-receipt.ts';

interface Env extends AdminDbEnv, StripeBillingEnv, InvoiceReceiptEnv {}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

async function verifyActorPassword(
  db: NonNullable<ReturnType<typeof adminDb>>,
  actorId: string,
  password: unknown,
): Promise<boolean> {
  const stored = await db
    .prepare('SELECT password_hash FROM admin_users WHERE id = ? LIMIT 1')
    .bind(actorId)
    .first<{ password_hash: string }>();
  return Boolean(stored && (await verifyPassword(String(password ?? ''), stored.password_hash)));
}

function cardChargeInput(body: Record<string, unknown>): CardChargeInput {
  const mode = body.mode === 'new_charge' ? 'new_charge' : 'invoice';
  return {
    customerId: String(body.customerId ?? ''),
    paymentMethodId: String(body.paymentMethodId ?? ''),
    authorizationId: String(body.authorizationId ?? ''),
    mode,
    ...(body.invoiceId ? { invoiceId: String(body.invoiceId) } : {}),
    ...(body.amountCents !== undefined ? { amountCents: Number(body.amountCents) } : {}),
    ...(body.description !== undefined ? { description: String(body.description) } : {}),
    ...(body.serviceCode !== undefined ? { serviceCode: String(body.serviceCode) } : {}),
    ...(body.propertyId !== undefined
      ? { propertyId: body.propertyId ? String(body.propertyId) : null }
      : {}),
    ...(body.appointmentId !== undefined
      ? { appointmentId: body.appointmentId ? String(body.appointmentId) : null }
      : {}),
    ...(body.serviceDate !== undefined ? { serviceDate: String(body.serviceDate) } : {}),
    ...(body.taxCents !== undefined ? { taxCents: Number(body.taxCents) } : {}),
    ...(body.taxLabel !== undefined ? { taxLabel: String(body.taxLabel) } : {}),
    ...(body.idempotencyKey !== undefined ? { idempotencyKey: String(body.idempotencyKey) } : {}),
    ...(body.expectedTotalCents !== undefined
      ? { expectedTotalCents: Number(body.expectedTotalCents) }
      : {}),
  };
}

export async function onRequestGet(context: { request: Request; env: Env }): Promise<Response> {
  const db = adminDb(context.env);
  if (!db) return json({ ok: false, error: 'database_not_configured' }, 503);
  try {
    const actor = await requireActor(db, context.request, 'finance.read');
    const customerId = new URL(context.request.url).searchParams.get('customerId') ?? '';
    if (!customerId) return json({ ok: false, error: 'customer_required' }, 400);
    const customer = await db
      .prepare(
        "SELECT id, primary_branch_id FROM customers WHERE id = ? AND source <> 'financial_system' LIMIT 1",
      )
      .bind(customerId)
      .first<{ id: string; primary_branch_id: string | null }>();
    if (!customer) return json({ ok: false, error: 'customer_not_found' }, 404);
    if (
      actor.role !== 'owner' &&
      (!actor.branchId || customer.primary_branch_id !== actor.branchId)
    ) {
      return json({ ok: false, error: 'forbidden' }, 403);
    }
    const view = new URL(context.request.url).searchParams.get('view') ?? '';
    if (view === 'signed-authorization-review') {
      const review = await reviewSignedAuthorizations(db, customerId, {
        ...(new URL(context.request.url).searchParams.get('planId')
          ? { planId: new URL(context.request.url).searchParams.get('planId')! }
          : {}),
        ...(new URL(context.request.url).searchParams.get('collectionTiming')
          ? { collectionTiming: new URL(context.request.url).searchParams.get('collectionTiming')! }
          : {}),
      });
      return json({ ok: true, ...review });
    }
    if (view === 'stripe-payment-methods') {
      const reconciliation = await inspectStripeCustomerPaymentMethods(
        db,
        actor,
        customerId,
        context.env,
      );
      return json({ ok: true, reconciliation });
    }
    const [authorizations, automaticPayments, billingWorkspace] = await Promise.all([
      listPaymentAuthorizations(db, customerId),
      loadAutomaticPaymentState(db, customerId),
      loadBillingWorkspace(db, customerId),
    ]);
    return json({
      ok: true,
      authorizations,
      automaticPayments: {
        ...automaticPayments,
        savedCardsEnabled: context.env.ADMIN_STRIPE_SAVED_CARDS_ENABLED === 'true',
        offSessionEnabled: context.env.ADMIN_STRIPE_OFF_SESSION_ENABLED === 'true',
        automaticCollectionEnabled:
          context.env.ADMIN_STRIPE_AUTOMATIC_COLLECTION_ENABLED === 'true',
      },
      billingWorkspace: {
        ...billingWorkspace,
        deployment: {
          savedCardsEnabled: context.env.ADMIN_STRIPE_SAVED_CARDS_ENABLED === 'true',
          offSessionEnabled: context.env.ADMIN_STRIPE_OFF_SESSION_ENABLED === 'true',
          automaticCollectionEnabled:
            context.env.ADMIN_STRIPE_AUTOMATIC_COLLECTION_ENABLED === 'true',
        },
      },
    });
  } catch (error) {
    return json(
      { ok: false, error: error instanceof AdminAuthError ? error.code : 'authorizations_failed' },
      error instanceof AdminAuthError ? error.status : 500,
    );
  }
}

export async function onRequestPost(context: { request: Request; env: Env }): Promise<Response> {
  const db = adminDb(context.env);
  if (!db) return json({ ok: false, error: 'database_not_configured' }, 503);
  try {
    const actor = await requireActor(db, context.request, 'finance.write');
    requireCsrf(context.request, actor);
    const body = (await context.request.json().catch(() => ({}))) as Record<string, unknown>;
    const action = String(body.action ?? '');
    if (action === 'create') {
      const result = await createPaymentAuthorization(db, actor, {
        customerId: String(body.customerId ?? ''),
        ...(body.propertyId ? { propertyId: String(body.propertyId) } : {}),
        serviceCode: String(body.serviceCode ?? 'residential-cleaning'),
        amountCents: Number(body.amountCents) || 0,
        maxAmountCents: Number(body.maxAmountCents) || 0,
        chargeAfterService: body.chargeAfterService !== false,
        ...(body.authorizationKind === 'recurring' ? { authorizationKind: 'recurring' as AuthorizationKind } : {}),
        ...(body.frequency ? { frequency: String(body.frequency) } : {}),
        ...(body.collectionTiming
          ? { collectionTiming: String(body.collectionTiming) as CollectionTiming }
          : {}),
        ...(body.expiresAt ? { expiresAt: String(body.expiresAt) } : {}),
        ...(body.recurringPlanId ? { recurringPlanId: String(body.recurringPlanId) } : {}),
        ...(body.firstChargeDate ? { firstChargeDate: String(body.firstChargeDate) } : {}),
      });
      const origin = (context.env.PUBLIC_SITE_URL?.trim() || new URL(context.request.url).origin).replace(/\/+$/, '');
      const link = `${origin}/payment-authorization/?token=${encodeURIComponent(result.token)}`;
      return json({ ok: true, ...result, link });
    }
    if (action === 'regenerate_link') {
      const result = await regeneratePaymentAuthorizationLink(
        db,
        actor,
        String(body.authorizationId ?? ''),
      );
      const origin = (context.env.PUBLIC_SITE_URL?.trim() || new URL(context.request.url).origin).replace(/\/+$/, '');
      const link = `${origin}/payment-authorization/?token=${encodeURIComponent(result.token)}`;
      return json({ ok: true, id: result.id, expiresAt: result.expiresAt, link });
    }
    if (action === 'link_signed_authorization') {
      const result = await linkSignedAuthorization(db, actor, {
        customerId: String(body.customerId ?? ''),
        signingRequestId: String(body.signingRequestId ?? ''),
        signatureId: String(body.signatureId ?? ''),
        planId: String(body.planId ?? ''),
        ...(body.collectionTiming ? { collectionTiming: String(body.collectionTiming) } : {}),
        ...(body.savedPaymentMethodId
          ? { savedPaymentMethodId: String(body.savedPaymentMethodId) }
          : {}),
      });
      if (!result.ok) return json(result, 409);
      return json(result);
    }
    if (action === 'reconcile_payment_method') {
      requireStepUp(actor);
      const result = await reconcileStripeCustomerPaymentMethod(
        db,
        actor,
        String(body.customerId ?? ''),
        String(body.paymentMethodId ?? ''),
        context.env,
        {
          ...(body.authorizationId ? { authorizationId: String(body.authorizationId) } : {}),
        },
      );
      return json({ ok: true, ...result });
    }
    if (action === 'revoke_authorization') {
      requireStepUp(actor);
      const result = await revokePaymentAuthorization(
        db,
        actor,
        String(body.authorizationId ?? ''),
        String(body.reason ?? ''),
      );
      return json({ ok: true, authorization: result });
    }
    if (
      action === 'set_automatic_payments' ||
      action === 'enable_automatic_payments' ||
      action === 'disable_automatic_payments'
    ) {
      const enabled =
        action === 'enable_automatic_payments' ||
        (action === 'set_automatic_payments' && body.enabled === true);
      if (action === 'disable_automatic_payments' && body.enabled === true) {
        return json({ ok: false, error: 'invalid_action' }, 400);
      }
      if (enabled) requireStepUp(actor);
      const state = await setAutomaticPaymentsEnabled(
        db,
        actor,
        String(body.customerId ?? ''),
        enabled,
        {
          ...(body.authorizationId ? { authorizationId: String(body.authorizationId) } : {}),
        },
      );
      return json({
        ok: true,
        automaticPayments: {
          ...state,
          savedCardsEnabled: context.env.ADMIN_STRIPE_SAVED_CARDS_ENABLED === 'true',
          offSessionEnabled: context.env.ADMIN_STRIPE_OFF_SESSION_ENABLED === 'true',
          automaticCollectionEnabled:
            context.env.ADMIN_STRIPE_AUTOMATIC_COLLECTION_ENABLED === 'true',
        },
      });
    }
    if (action === 'resolve_recurring_addon_tax') {
      const result = await setRecurringPlanAddonTaxTreatment(db, actor, body);
      return json({ ok: true, ...result });
    }
    if (action === 'resolve_recurring_visit_tax') {
      const result = await resolveRecurringVisitTax(db, actor, body);
      return json({ ok: true, ...result });
    }
    if (action === 'preview_charge') {
      const preview = await previewCardCharge(db, actor, cardChargeInput(body), context.env);
      return json({ ok: true, preview });
    }
    if (action === 'charge_card') {
      requireStepUp(actor);
      if (!(await verifyActorPassword(db, actor.id, body.password))) {
        return json({ ok: false, error: 'reauth_failed' }, 401);
      }
      if (
        body.expectedTotalCents === undefined ||
        body.expectedTotalCents === null ||
        !Number.isInteger(Number(body.expectedTotalCents)) ||
        Number(body.expectedTotalCents) < 0
      ) {
        return json({ ok: false, error: 'preview_required' }, 400);
      }
      const charge = await chargeCard(db, actor, cardChargeInput(body), context.env);
      if (charge.status === 'succeeded' && charge.invoiceId && charge.paymentId) {
        await deliverInvoiceReceipt(db, context.env, {
          invoiceId: charge.invoiceId,
          paymentId: charge.paymentId,
          actorUserId: actor.id,
        }).catch(() => undefined);
      }
      await audit(db, {
        actorUserId: actor.id,
        action: 'card_charge.requested',
        entityType: charge.requestId ? 'card_charge_request' : 'customer',
        entityId: charge.requestId ?? String(body.customerId ?? ''),
        detail: `${charge.status}:${charge.paymentId ?? ''}:${charge.invoiceId ?? ''}`,
      }).catch(() => undefined);
      return json({ ok: true, charge });
    }
    if (action === 'reconcile_card_charge') {
      requireStepUp(actor);
      const charge = await reconcileCardChargeRequest(
        db,
        actor,
        String(body.requestId ?? ''),
        context.env,
      );
      return json({ ok: true, charge });
    }
    if (action === 'charge_invoice') {
      if (!(await verifyActorPassword(db, actor.id, body.password))) {
        return json({ ok: false, error: 'reauth_failed' }, 401);
      }
      const charge = await chargeInvoiceWithAuthorization(
        db,
        actor,
        String(body.invoiceId ?? ''),
        String(body.authorizationId ?? ''),
        context.env,
      );
      if (charge.status === 'succeeded' && charge.paymentId) {
        await deliverInvoiceReceipt(db, context.env, {
          invoiceId: String(body.invoiceId ?? ''),
          paymentId: charge.paymentId,
          actorUserId: actor.id,
        }).catch(() => undefined);
      }
      return json({ ok: true, ...charge });
    }
    if (action === 'create_card_setup') {
      const setup = await createCustomerCardSetupSession(
        db,
        actor,
        String(body.customerId ?? ''),
        context.env,
        {
          ...(body.authorizationId ? { authorizationId: String(body.authorizationId) } : {}),
        },
      );
      return json({ ok: true, ...setup });
    }
    if (action === 'set_default_payment_method') {
      requireStepUp(actor);
      const result = await setDefaultSavedPaymentMethod(
        db,
        actor,
        String(body.customerId ?? ''),
        String(body.paymentMethodId ?? ''),
      );
      return json({ ok: true, ...result });
    }
    if (action === 'remove_payment_method') {
      requireStepUp(actor);
      const result = await revokeSavedPaymentMethod(
        db,
        actor,
        String(body.customerId ?? ''),
        String(body.paymentMethodId ?? ''),
      );
      return json({ ok: true, ...result });
    }
    return json({ ok: false, error: 'invalid_action' }, 400);
  } catch (error) {
    return json(
      {
        ok: false,
        error: error instanceof AdminAuthError ? error.code : 'authorization_update_failed',
      },
      error instanceof AdminAuthError ? error.status : 500,
    );
  }
}
