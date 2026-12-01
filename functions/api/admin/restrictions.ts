// Owner-controlled restrictions for future online submissions.
// No restriction changes existing bookings, agreements, gifts or payments.
import { adminDb, type AdminDbEnv } from '../../../src/lib/admin/d1.ts';
import { AdminAuthError, audit, requireActor, requireCsrf } from '../../../src/lib/admin/operations.ts';
import {
  RESTRICTION_IDENTIFIER_TYPES,
  RESTRICTION_TYPES,
  normalizeRestrictionAddress,
  normalizeRestrictionValue,
  type RestrictionIdentifierType,
  type RestrictionType,
} from '../../../src/lib/restrictions/service.ts';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function text(value: unknown, max = 500): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function optionalDate(value: unknown): string | null {
  const raw = text(value, 40);
  if (!raw) return null;
  const parsed = Date.parse(raw);
  if (!Number.isFinite(parsed) || parsed <= Date.now()) return null;
  return new Date(parsed).toISOString();
}

function branchScope(actor: { role: string; branchId?: string | null }): string {
  return actor.role === 'owner' ? '' : String(actor.branchId ?? '__none__');
}

export async function onRequestGet(context: { request: Request; env: AdminDbEnv }): Promise<Response> {
  const db = adminDb(context.env);
  if (!db) return json({ ok: false, error: 'database_not_configured' }, 503);
  try {
    const actor = await requireActor(db, context.request, 'customer.read');
    const url = new URL(context.request.url);
    const status = text(url.searchParams.get('status'), 20);
    const customerId = text(url.searchParams.get('customerId'), 100);
    const branch = branchScope(actor);
    const rows = await db
      .prepare(
        `SELECT r.*, c.first_name, c.last_name, c.company_name,
                (SELECT COUNT(*) FROM booking_restriction_attempts a WHERE a.restriction_id = r.id) AS attempt_count,
                (SELECT COUNT(*) FROM booking_restriction_overrides o
                  WHERE o.restriction_id = r.id
                    AND o.expires_at > ? AND o.revoked_at IS NULL) AS active_overrides
         FROM booking_restrictions r
         LEFT JOIN customers c ON c.id = r.customer_id
         WHERE (? = '' OR r.status = ?)
           AND (? = '' OR r.customer_id = ?)
           AND (? = '' OR r.branch_id = ?)
         ORDER BY r.created_at DESC LIMIT 200`,
      )
      .bind(
        new Date().toISOString(),
        status,
        status,
        customerId,
        customerId,
        branch,
        branch,
      )
      .all<Record<string, unknown>>();
    const attempts = await db
      .prepare(
        `SELECT a.*, r.identifier_type AS restriction_identifier_type
         FROM booking_restriction_attempts a
         LEFT JOIN booking_restrictions r ON r.id = a.restriction_id
         WHERE (? = '' OR a.restriction_id = ?)
         ORDER BY a.created_at DESC LIMIT 100`,
      )
      .bind(text(url.searchParams.get('restrictionId'), 120), text(url.searchParams.get('restrictionId'), 120))
      .all<Record<string, unknown>>();
    const reviews = await db
      .prepare(
        `SELECT br.*, r.identifier_type AS restriction_identifier_type,
                r.identifier_display, r.restriction_type, r.branch_id
         FROM booking_review_requests br
         LEFT JOIN booking_restrictions r ON r.id = br.restriction_id
         WHERE (? = '' OR r.branch_id IS NULL OR r.branch_id = ?)
         ORDER BY CASE br.status WHEN 'open' THEN 0 WHEN 'reviewing' THEN 1 ELSE 2 END,
                  br.last_seen_at DESC LIMIT 100`,
      )
      .bind(branch, branch)
      .all<Record<string, unknown>>();
    return json({
      ok: true,
      restrictions: rows.results ?? [],
      attempts: attempts.results ?? [],
      reviews: reviews.results ?? [],
    });
  } catch (error) {
    return json(
      { ok: false, error: error instanceof AdminAuthError ? error.code : 'restrictions_failed' },
      error instanceof AdminAuthError ? error.status : 500,
    );
  }
}

export async function onRequestPost(context: { request: Request; env: AdminDbEnv }): Promise<Response> {
  const db = adminDb(context.env);
  if (!db) return json({ ok: false, error: 'database_not_configured' }, 503);
  try {
    const actor = await requireActor(db, context.request, 'customer.write');
    requireCsrf(context.request, actor);
    const body = (await context.request.json().catch(() => ({}))) as Record<string, unknown>;
    const action = text(body.action, 40);
    const now = new Date().toISOString();
    const branchId = actor.role === 'owner'
      ? (text(body.branchId, 100) || null)
      : (actor.branchId ?? null);
    if (action === 'create') {
      if (body.confirmed !== true) return json({ ok: false, error: 'confirmation_required' }, 400);
      const identifierType = text(body.identifierType, 20) as RestrictionIdentifierType;
      const restrictionType = text(body.restrictionType, 30) as RestrictionType;
      if (!RESTRICTION_IDENTIFIER_TYPES.includes(identifierType)) {
        return json({ ok: false, error: 'identifier_type_invalid' }, 400);
      }
      if (!RESTRICTION_TYPES.includes(restrictionType)) {
        return json({ ok: false, error: 'restriction_type_invalid' }, 400);
      }
      const expiresAt = optionalDate(body.expiresAt);
      if (restrictionType === 'temporary' && !expiresAt) {
        return json({ ok: false, error: 'expiration_required' }, 400);
      }
      const customerId = text(body.customerId, 100) || null;
      const propertyId = text(body.propertyId, 100) || null;
      let identifierNormalized = '';
      let identifierDisplay = '';
      if (identifierType === 'address') {
        identifierNormalized = normalizeRestrictionAddress({
          line1: body.line1,
          line2: body.line2,
          city: body.city,
          postalCode: body.postalCode,
        });
        identifierDisplay = [
          text(body.line1, 300),
          text(body.line2, 80),
          text(body.city, 120),
          text(body.state, 2),
          text(body.postalCode, 12),
        ].filter(Boolean).join(', ');
      } else {
        identifierNormalized = normalizeRestrictionValue(identifierType, body.identifier);
        identifierDisplay = text(body.identifier, 500);
      }
      if (!identifierNormalized) return json({ ok: false, error: 'identifier_required' }, 400);
      if (identifierType === 'customer' && !customerId) {
        return json({ ok: false, error: 'customer_required' }, 400);
      }
      if (identifierType === 'customer' && identifierNormalized !== customerId) {
        return json({ ok: false, error: 'customer_mismatch' }, 400);
      }
      const existing = await db
        .prepare(
          `SELECT id FROM booking_restrictions
           WHERE identifier_type = ? AND identifier_normalized = ? AND status = 'active'
             AND (branch_id IS NULL OR ? = '' OR branch_id = ?)
           LIMIT 1`,
        )
        .bind(identifierType, identifierNormalized, branchId ?? '', branchId ?? '')
        .first<{ id: string }>();
      if (existing?.id) return json({ ok: false, error: 'restriction_exists', id: existing.id }, 409);
      const id = `res_${crypto.randomUUID()}`;
      await db
        .prepare(
          `INSERT INTO booking_restrictions
           (id, branch_id, identifier_type, identifier_normalized, identifier_display, customer_id,
            property_id, restriction_type, reason_internal, status, expires_at,
            created_by_admin_user_id, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`,
        )
        .bind(
          id,
          branchId,
          identifierType,
          identifierNormalized,
          identifierDisplay,
          customerId,
          propertyId,
          restrictionType,
          text(body.reason, 3000),
          expiresAt,
          actor.id,
          now,
        )
        .run();
      await audit(db, {
        actorUserId: actor.id,
        action: 'booking_restriction.created',
        entityType: 'booking_restriction',
        entityId: id,
        detail: `${identifierType}:${restrictionType}`,
      });
      return json({ ok: true, id });
    }

    const id = text(body.id, 120);
    if (!id) return json({ ok: false, error: 'restriction_required' }, 400);
    const restriction = await db
      .prepare('SELECT * FROM booking_restrictions WHERE id = ? LIMIT 1')
      .bind(id)
      .first<Record<string, unknown>>();
    if (!restriction) return json({ ok: false, error: 'restriction_not_found' }, 404);
    if (actor.role !== 'owner' && restriction.branch_id && restriction.branch_id !== actor.branchId) {
      return json({ ok: false, error: 'forbidden' }, 403);
    }

    if (action === 'release') {
      if (body.confirmed !== true) return json({ ok: false, error: 'confirmation_required' }, 400);
      await db
        .prepare(
          `UPDATE booking_restrictions SET status = 'released', released_by_admin_user_id = ?,
             released_at = ?, release_reason = ?, updated_at = ?
           WHERE id = ? AND status = 'active'`,
        )
        .bind(actor.id, now, text(body.reason, 2000), now, id)
        .run();
      await audit(db, {
        actorUserId: actor.id,
        action: 'booking_restriction.released',
        entityType: 'booking_restriction',
        entityId: id,
      });
      return json({ ok: true });
    }

    if (action === 'update') {
      const restrictionType = text(body.restrictionType, 30) as RestrictionType;
      if (!RESTRICTION_TYPES.includes(restrictionType)) {
        return json({ ok: false, error: 'restriction_type_invalid' }, 400);
      }
      const expiresAt = optionalDate(body.expiresAt);
      if (restrictionType === 'temporary' && !expiresAt) {
        return json({ ok: false, error: 'expiration_required' }, 400);
      }
      await db
        .prepare(
          `UPDATE booking_restrictions SET restriction_type = ?, reason_internal = ?,
             expires_at = ?, updated_at = ? WHERE id = ? AND status = 'active'`,
        )
        .bind(restrictionType, text(body.reason, 3000), expiresAt, now, id)
        .run();
      await audit(db, {
        actorUserId: actor.id,
        action: 'booking_restriction.updated',
        entityType: 'booking_restriction',
        entityId: id,
        detail: restrictionType,
      });
      return json({ ok: true });
    }

    if (action === 'review_update') {
      const reviewId = text(body.reviewId, 120);
      const reviewStatus = text(body.reviewStatus, 20);
      if (!reviewId || !['open', 'reviewing', 'resolved', 'dismissed'].includes(reviewStatus)) {
        return json({ ok: false, error: 'review_status_invalid' }, 400);
      }
      const review = await db
        .prepare('SELECT restriction_id FROM booking_review_requests WHERE id = ? LIMIT 1')
        .bind(reviewId)
        .first<{ restriction_id: string | null }>();
      if (!review || String(review.restriction_id ?? '') !== id) {
        return json({ ok: false, error: 'review_not_found' }, 404);
      }
      await db
        .prepare('UPDATE booking_review_requests SET status = ?, updated_at = ? WHERE id = ?')
        .bind(reviewStatus, now, reviewId)
        .run();
      await audit(db, {
        actorUserId: actor.id,
        action: 'booking_restriction.review_updated',
        entityType: 'booking_review_request',
        entityId: reviewId,
        detail: reviewStatus,
      });
      return json({ ok: true });
    }

    if (action === 'override') {
      if (body.confirmed !== true) return json({ ok: false, error: 'confirmation_required' }, 400);
      const expiresAt = optionalDate(body.expiresAt);
      if (!expiresAt) return json({ ok: false, error: 'expiration_required' }, 400);
      const overrideId = `resoverride_${crypto.randomUUID()}`;
      await db
        .prepare(
          `INSERT INTO booking_restriction_overrides
           (id, restriction_id, identifier_type, identifier_normalized, reason_internal,
            expires_at, created_by_admin_user_id)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          overrideId,
          id,
          String(restriction.identifier_type),
          String(restriction.identifier_normalized),
          text(body.reason, 3000),
          expiresAt,
          actor.id,
        )
        .run();
      await audit(db, {
        actorUserId: actor.id,
        action: 'booking_restriction.override_created',
        entityType: 'booking_restriction',
        entityId: id,
        detail: expiresAt,
      });
      return json({ ok: true, id: overrideId });
    }

    if (action === 'revoke_override') {
      const overrideId = text(body.overrideId, 120);
      await db
        .prepare(
          `UPDATE booking_restriction_overrides SET revoked_at = ?, revoked_by_admin_user_id = ?
           WHERE id = ? AND revoked_at IS NULL`,
        )
        .bind(now, actor.id, overrideId)
        .run();
      await audit(db, {
        actorUserId: actor.id,
        action: 'booking_restriction.override_revoked',
        entityType: 'booking_restriction',
        entityId: id,
        detail: overrideId,
      });
      return json({ ok: true });
    }

    return json({ ok: false, error: 'action_invalid' }, 400);
  } catch (error) {
    return json(
      { ok: false, error: error instanceof AdminAuthError ? error.code : 'restriction_action_failed' },
      error instanceof AdminAuthError ? error.status : 500,
    );
  }
}