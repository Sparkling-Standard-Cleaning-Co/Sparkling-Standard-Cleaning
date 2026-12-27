import { adminDb, type AdminDbEnv } from '../../../src/lib/admin/d1.ts';
import { AdminAuthError } from '../../../src/lib/admin/operations.ts';
import { createPortalBillingSession } from '../../../src/lib/admin/stripe-billing.ts';
import { checkPublicRateLimit, clientIp, consumePublicRateLimit, PUBLIC_RATE_LIMITS } from '../../../src/lib/public-rate-limit.ts';
import {
  clearPortalCookieHeader,
  createPortalSavedCardLink,
  createPortalServiceRequest,
  hashPortalToken,
  portalSnapshot,
  readPortalSession,
  requirePortalCsrf,
  revokePortalSavedPaymentMethod,
  revokePortalSessionById,
  sameOriginRequest,
  setPortalDefaultSavedPaymentMethod,
  updatePortalAutomaticPayments,
  updatePortalCommunicationPreferences,
  type PortalEnv,
} from '../../../src/lib/portal/service.ts';

interface Env extends AdminDbEnv, PortalEnv {}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers },
  });
}

export async function onRequestGet(context: { request: Request; env: Env }): Promise<Response> {
  const db = adminDb(context.env);
  if (!db) return json({ ok: false, error: 'database_not_configured' }, 503);
  try {
    const session = await readPortalSession(db, context.request);
    if (!session) return json({ ok: false, error: 'authentication_required' }, 401);
    const snapshot = await portalSnapshot(db, session, context.env);
    return json({ ok: true, csrf: session.csrf, ...snapshot });
  } catch {
    return json({ ok: false, error: 'portal_data_failed' }, 500);
  }
}

export async function onRequestPost(context: { request: Request; env: Env }): Promise<Response> {
  const db = adminDb(context.env);
  if (!db) return json({ ok: false, error: 'database_not_configured' }, 503);
  if (!sameOriginRequest(context.request)) return json({ ok: false, error: 'origin_invalid' }, 403);
  try {
    const session = await readPortalSession(db, context.request);
    if (!session) return json({ ok: false, error: 'authentication_required' }, 401);
    requirePortalCsrf(session, context.request.headers.get('X-Portal-CSRF'));
    const ip = clientIp(context.request);
    const status = await checkPublicRateLimit(db, 'portal-action-ip', ip, PUBLIC_RATE_LIMITS.portalActionIp);
    if (status.limited) return json({ ok: false, error: 'rate_limited', retryAfterSeconds: status.retryAfterSeconds }, 429);
    await consumePublicRateLimit(db, 'portal-action-ip', ip, PUBLIC_RATE_LIMITS.portalActionIp);
    const body = (await context.request.json().catch(() => ({}))) as Record<string, unknown>;
    const action = String(body.action ?? '');
    const ipHash = await hashPortalToken(ip);
    if (action === 'service_request') {
      const result = await createPortalServiceRequest(
        db,
        context.env,
        session,
        {
          kind: body.kind,
          message: body.message,
          ...(body.appointmentId ? { appointmentId: body.appointmentId } : {}),
          ...(body.details !== undefined ? { details: body.details } : {}),
        },
        ipHash,
      );
      return json({ ok: true, requestId: result.id, message: 'Your request was received. Our customer-service team will follow up.' });
    }
    if (action === 'request_payment_authorization') {
      const result = await createPortalServiceRequest(
        db,
        context.env,
        session,
        {
          kind: 'billing',
          message:
            typeof body.message === 'string' && body.message.trim().length >= 5
              ? body.message
              : 'Please send me a new customer-specific payment authorization for my recurring service.',
          details: { requestType: 'payment_authorization' },
        },
        ipHash,
      );
      return json({
        ok: true,
        requestId: result.id,
        message: 'Your request for a new payment authorization was received. Our team will prepare and send the customer-specific document for signature.',
      });
    }
    if (action === 'create_card_setup') {
      const result = await createPortalSavedCardLink(db, context.env, session, ipHash);
      return json({ ok: true, url: result.url });
    }
    if (action === 'set_default_card') {
      const result = await setPortalDefaultSavedPaymentMethod(db, session, body.paymentMethodId, ipHash);
      return json(result);
    }
    if (action === 'remove_card') {
      const result = await revokePortalSavedPaymentMethod(db, session, body.paymentMethodId, ipHash);
      return json(result);
    }
    if (action === 'set_autopay') {
      const state = await updatePortalAutomaticPayments(
        db,
        context.env,
        session,
        { enabled: body.enabled === true, consent: body.consent === true },
        ipHash,
      );
      return json({ ok: true, automaticPayments: state });
    }
    if (action === 'billing_portal') {
      const result = await createPortalBillingSession(db, session.customerId, session.email, context.env);
      return json({ ok: true, url: result.url });
    }
    if (action === 'preferences') {
      const result = await updatePortalCommunicationPreferences(
        db,
        session,
        { marketingConsent: body.marketingConsent === true },
        ipHash,
      );
      return json({ ok: true, ...result });
    }
    if (action === 'revoke_session') {
      const result = await revokePortalSessionById(db, session, body.sessionId, ipHash);
      return result.signedOut
        ? json({ ok: true, ...result }, 200, { 'Set-Cookie': clearPortalCookieHeader() })
        : json({ ok: true, ...result });
    }
    return json({ ok: false, error: 'invalid_action' }, 400);
  } catch (error) {
    if (error instanceof AdminAuthError) return json({ ok: false, error: error.code }, error.status);
    return json({ ok: false, error: 'portal_action_failed' }, 500);
  }
}
