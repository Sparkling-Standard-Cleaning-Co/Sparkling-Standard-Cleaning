import { AdminAuthError, audit, requireActor, requireCsrf } from '../../../src/lib/admin/operations.ts';
import { verifyPassword } from '../../../src/lib/admin/auth.ts';
import type { AdminDbEnv } from '../../../src/lib/admin/d1.ts';
import {
  giftBucket,
  lookupGiftCertificate,
  redeemGiftCertificate,
  remainingCents,
  voidGiftCertificate,
  type GiftCertificateRecord,
  type GiftStorageEnv,
} from '../../../src/lib/gift/ledger.ts';
import { isGiftActive, activationDateFor } from '../../../src/lib/gift/activation.ts';
import { readLedgerJson } from '../../../src/lib/payments/ledger.ts';
import { applyGiftPaymentToInvoice } from '../../../src/lib/admin/gift-reconcile.ts';
import { projectGiftCleaningPayment } from '../../../src/lib/payments/d1-projection.ts';
import { refundGiftCertificate } from '../../../src/lib/gift/ledger.ts';
import { buildGiftCertificateEmail } from '../../../src/lib/gift/delivery.ts';
import { refundStripeGiftPayment } from '../../../src/lib/gift/stripe-refund.ts';

interface Env extends GiftStorageEnv, AdminDbEnv {
  STRIPE_SECRET_KEY?: string;
  RESEND_API_KEY?: string;
  RESEND_FROM_EMAIL?: string;
  RESEND_REPLY_TO?: string;
  PUBLIC_SITE_URL?: string;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function text(value: unknown, max = 300): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

export async function onRequestGet(context: { request: Request; env: Env }): Promise<Response> {
  try {
    if (!context.env.DB) return json({ ok: false, error: 'database_not_configured' }, 503);
    await requireActor(context.env.DB, context.request, 'finance.read');
    const bucket = giftBucket(context.env);
    if (!bucket) return json({ ok: true, configured: false, records: [], summary: null });
    const url = new URL(context.request.url);
    const query = text(url.searchParams.get('q'), 120).toLowerCase();
    const filter = text(url.searchParams.get('status'), 20);
    const listed = bucket.list ? await bucket.list({ prefix: 'gifts/certificates/' }) : { objects: [] };
    const records: Array<Record<string, unknown>> = [];
    let issued = 0;
    let active = 0;
    let partial = 0;
    let future = 0;
    let value = 0;
    let redeemed = 0;
    let outstanding = 0;
    let refunded = 0;
    let voided = 0;
    for (const item of listed.objects.slice(0, 500)) {
      const stored = await readLedgerJson<GiftCertificateRecord>(bucket, item.key).catch(() => null);
      if (!stored?.value) continue;
      const record = stored.value;
      issued += 1;
      value += Number(record.valueCents) || 0;
      redeemed += Number(record.redeemedCents) || 0;
      outstanding += remainingCents(record);
      const activeNow = record.status === 'active' && isGiftActive(record);
      if (activeNow) active += 1;
      if (record.status === 'active' && Number(record.redeemedCents) > 0 && Number(record.redeemedCents) < Number(record.valueCents)) partial += 1;
      if (record.status === 'active' && !isGiftActive(record)) future += 1;
      if (record.status === 'refunded') refunded += 1;
      if (record.status === 'void') voided += 1;
      const searchable = [
        record.code,
        record.purchaserName,
        record.purchaserEmail,
        record.recipientName,
        record.recipientEmail ?? '',
      ]
        .join(' ')
        .toLowerCase();
      if (query && !searchable.includes(query)) continue;
      const activationState = !isGiftActive(record) && record.status === 'active' ? 'scheduled' : record.status;
      if (filter && activationState !== filter) continue;
      records.push({
        code: record.code,
        status: record.status,
        activationState,
        active: activeNow,
        valueCents: record.valueCents,
        redeemedCents: record.redeemedCents,
        remainingCents: remainingCents(record),
        purchaserName: record.purchaserName,
        purchaserEmail: record.purchaserEmail,
        recipientName: record.recipientName,
        recipientEmail: record.recipientEmail ?? '',
        message: record.message ?? '',
        validFromDate: activationDateFor(record),
        issuedAt: record.issuedAt,
        stripeSessionId: record.stripeSessionId,
        history: record.history ?? [],
        adjustments: record.adjustments ?? [],
      });
    }
    records.sort((a, b) => String(b.issuedAt).localeCompare(String(a.issuedAt)));
    return json({
      ok: true,
      configured: true,
      summary: {
        issuedCount: issued,
        activeCount: active,
        partialCount: partial,
        futureCount: future,
        valueCents: value,
        redeemedCents: redeemed,
        outstandingCents: outstanding,
        refundedCount: refunded,
        voidedCount: voided,
      },
      records: records.slice(0, 200),
    });
  } catch (error) {
    return json(
      { ok: false, error: error instanceof AdminAuthError ? error.code : 'gifts_failed' },
      error instanceof AdminAuthError ? error.status : 500,
    );
  }
}

export async function onRequestPost(context: { request: Request; env: Env }): Promise<Response> {
  try {
    if (!context.env.DB) return json({ ok: false, error: 'database_not_configured' }, 503);
    const actor = await requireActor(context.env.DB, context.request, 'finance.write');
    requireCsrf(context.request, actor);
    const body = (await context.request.json().catch(() => ({}))) as Record<string, unknown>;
    const action = String(body.action ?? '');
    if (!['redeem', 'void', 'refund', 'resend'].includes(action)) {
      return json({ ok: false, error: 'invalid_action' }, 400);
    }
    const code = String(body.code ?? '').trim().toUpperCase();
    if (!/^SSGC-[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(code)) return json({ ok: false, error: 'invalid_code' }, 400);
    if (action !== 'resend') {
      const password = String(body.password ?? '');
      const stored = await context.env.DB
        .prepare('SELECT password_hash FROM admin_users WHERE id = ? LIMIT 1')
        .bind(actor.id)
        .first<{ password_hash: string }>();
      if (!stored || !(await verifyPassword(password, stored.password_hash))) {
        await audit(context.env.DB, { actorUserId: actor.id, action: 'gift.step_up_failed', success: false });
        return json({ ok: false, error: 'reauth_failed' }, 401);
      }
    }
    const bucket = giftBucket(context.env);
    if (!bucket) return json({ ok: false, error: 'gift_storage_not_configured' }, 503);
    if (action === 'resend') {
      const existing = await lookupGiftCertificate(bucket, code);
      if (!existing) return json({ ok: false, error: 'not_found' }, 404);
      if (existing.status !== 'active') return json({ ok: false, error: 'inactive' }, 409);
      const recipient = existing.recipientEmail || existing.purchaserEmail;
      if (!recipient) return json({ ok: false, error: 'recipient_email_required' }, 400);
      const key = context.env.RESEND_API_KEY?.trim();
      if (!key) return json({ ok: false, error: 'email_not_configured' }, 503);
      const siteUrl = (context.env.PUBLIC_SITE_URL?.trim() || 'https://sparkling-standard.com').replace(/\/+$/, '');
      const email = buildGiftCertificateEmail({
        code: existing.code,
        valueUsd: existing.valueCents / 100,
        recipientName: existing.recipientName,
        purchaserName: existing.purchaserName,
        ...(existing.message ? { message: existing.message } : {}),
        validFromDate: activationDateFor(existing),
        paidAtIso: existing.issuedAt,
        siteUrl,
        recipient: existing.recipientEmail ? 'recipient' : 'purchaser',
      });
      let sent = false;
      try {
        const response = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${key}`,
            'Content-Type': 'application/json',
            'Idempotency-Key': `gift-manual-${code}-${Date.now()}`,
          },
          body: JSON.stringify({
            from:
              context.env.RESEND_FROM_EMAIL?.trim() ||
              'Sparkling Standard <notifications@sparkling-standard.com>',
            ...(context.env.RESEND_REPLY_TO?.trim() ? { reply_to: context.env.RESEND_REPLY_TO.trim() } : {}),
            to: [recipient],
            subject: email.subject,
            html: email.html,
            text: email.text,
          }),
          signal: AbortSignal.timeout(10_000),
        });
        sent = response.ok;
      } catch {
        sent = false;
      }
      await audit(context.env.DB, {
        actorUserId: actor.id,
        action: 'gift.resent',
        entityType: 'gift_certificate',
        entityId: code,
        success: sent,
      });
      return json(
        { ok: sent, sent, to: recipient, ...(sent ? {} : { error: 'email_failed' }) },
        sent ? 200 : 502,
      );
    }
    if (action === 'refund') {
      const existing = await lookupGiftCertificate(bucket, code);
      if (!existing) return json({ ok: false, error: 'not_found' }, 404);
      if (existing.status === 'refunded') {
        return json({
          ok: true,
          already: true,
          certificate: { code: existing.code, status: existing.status, remainingCents: 0 },
        });
      }
      if (existing.status !== 'active') return json({ ok: false, error: 'inactive' }, 409);
      if (existing.redeemedCents > 0) return json({ ok: false, error: 'redeemed' }, 409);
      if (
        (existing.reservations ?? []).some(
          (entry) => entry.status === 'reserved' && Date.parse(entry.expiresAt) > Date.now(),
        )
      ) {
        return json({ ok: false, error: 'reserved' }, 409);
      }
      const secretKey = context.env.STRIPE_SECRET_KEY?.trim();
      if (!secretKey) return json({ ok: false, error: 'stripe_not_configured' }, 503);
      const refund = await refundStripeGiftPayment({
        secretKey,
        sessionId: existing.stripeSessionId,
        code,
      });
      if (!refund.ok) return json({ ok: false, error: refund.error }, 502);
      const result = await refundGiftCertificate(
        bucket,
        code,
        text(body.note, 500),
        text(body.reference, 120),
        refund.refundId,
      );
      await audit(context.env.DB, {
        actorUserId: actor.id,
        action: 'gift.refunded',
        entityType: 'gift_certificate',
        entityId: code,
        detail: refund.refundId,
        success: result.ok,
      });
      if (!result.ok) {
        return json(
          {
            ok: false,
            error: 'ledger_update_failed',
            refunded: true,
            refundId: refund.refundId,
            detail: result.error,
          },
          500,
        );
      }
      return json({
        ok: true,
        already: result.already,
        refundId: refund.refundId,
        certificate: {
          code: result.record.code,
          status: result.record.status,
          remainingCents: 0,
        },
      });
    }
    if (action === 'redeem') {
      const amountCents = Math.round(Number(body.amountCents) || 0);
      if (amountCents <= 0) return json({ ok: false, error: 'amount_invalid' }, 400);
      const invoiceId = text(body.invoiceId, 120);
      const reference =
        text(body.reference, 200) ||
        (invoiceId ? `invoice:${invoiceId}:${code}:${amountCents}` : `admin:${crypto.randomUUID()}`);
      const before = await lookupGiftCertificate(bucket, code);
      if (!before) return json({ ok: false, error: 'not_found' }, 404);
      const already = (before.history ?? []).find((entry) => entry.reference === reference);
      let record = before;
      if (!already) {
        const result = await redeemGiftCertificate(
          bucket,
          code,
          amountCents,
          String(body.note ?? ''),
          reference,
        );
        if (!result.ok) return json({ ok: false, error: result.error }, 409);
        record = result.record;
        await audit(context.env.DB, {
          actorUserId: actor.id,
          action: 'gift.redeemed',
          entityType: 'gift_certificate',
          entityId: code,
          detail: String(amountCents),
        });
      }

      let invoice: Record<string, unknown> | null = null;
      if (invoiceId) {
        try {
          const applied = await applyGiftPaymentToInvoice(context.env.DB, actor, {
            invoiceId,
            amountCents: already ? already.amountCents : amountCents,
            giftCode: code,
            reference,
          });
          invoice = { ...applied };
        } catch (error) {
          return json(
            {
              ok: false,
              error: error instanceof AdminAuthError ? error.code : 'invoice_gift_apply_failed',
              giftRedeemed: !already,
              reference,
              giftRemainingCents: remainingCents(record),
            },
            error instanceof AdminAuthError ? error.status : 502,
          );
        }
      }

      let booking: Record<string, unknown> | null = null;
      const bookingRequestId = text(body.bookingRequestId, 120);
      if (bookingRequestId) {
        const row = await context.env.DB
          .prepare('SELECT id, hold_id, quote_reference FROM booking_requests WHERE id = ? LIMIT 1')
          .bind(bookingRequestId)
          .first<{ id: string; hold_id: string; quote_reference: string }>();
        if (!row) return json({ ok: false, error: 'booking_request_not_found', giftRedeemed: !already, reference }, 404);
        try {
          const projected = await projectGiftCleaningPayment(context.env.DB, {
            code,
            sessionId: reference,
            holdId: row.hold_id,
            quoteReference: row.quote_reference,
            amountCents: already ? already.amountCents : amountCents,
            paidAt: new Date().toISOString(),
            metadata: { admin_gift_redemption: true },
          });
          booking = { ...row, ...projected };
          await audit(context.env.DB, {
            actorUserId: actor.id,
            action: 'gift.booking_payment_projected',
            entityType: 'booking_request',
            entityId: bookingRequestId,
            detail: `${code}:${amountCents}`,
          });
        } catch (error) {
          return json(
            {
              ok: false,
              error: error instanceof Error ? error.message : 'gift_booking_projection_failed',
              giftRedeemed: !already,
              reference,
            },
            502,
          );
        }
      }

      return json({
        ok: true,
        already: Boolean(already),
        redeemedCents: record.redeemedCents,
        certificate: {
          code: record.code,
          status: record.status,
          remainingCents: remainingCents(record),
          valueCents: record.valueCents,
          active: isGiftActive(record),
        },
        invoice,
        booking,
        reference,
      });
    }
    const existing = await lookupGiftCertificate(bucket, code);
    if (!existing) return json({ ok: false, error: 'not_found' }, 404);
    const result = await voidGiftCertificate(
      bucket,
      code,
      String(body.note ?? ''),
      String(body.reference ?? ''),
    );
    if (!result.ok) return json({ ok: false, error: result.error }, 409);
    await audit(context.env.DB, {
      actorUserId: actor.id,
      action: 'gift.voided',
      entityType: 'gift_certificate',
      entityId: code,
    });
    return json({ ok: true, already: result.already, certificate: { code: result.record.code, status: result.record.status } });
  } catch (error) {
    return json(
      { ok: false, error: error instanceof AdminAuthError ? error.code : 'gift_action_failed' },
      error instanceof AdminAuthError ? error.status : 500,
    );
  }
}
