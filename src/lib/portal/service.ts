// Customer portal service: passwordless email verification, hashed sessions,
// customer-scoped data and service requests.
//
// Security rules:
// - The browser cookie contains a random token; only its SHA-256 hash is stored.
// - Magic links expire after 15 minutes and are single use.
// - Portal requests always return a generic response, so account existence is
//   never disclosed.
// - Every read is scoped by the session's customer_id. A customer can never
//   request another customer's booking, invoice or document by changing an id.
// - CSRF is required for state-changing actions.

import type { D1Database } from '../admin/d1.ts';
import { AdminAuthError, audit, type AdminActor } from '../admin/operations.ts';
import { readCommunicationSettings, recordNotificationDelivery } from '../admin/communications.ts';
import { loadAutomaticPaymentState } from '../admin/automatic-payments.ts';
import { createPortalSavedCardSetupSession } from '../admin/stripe-billing.ts';

export const PORTAL_COOKIE = '__Host-ss_portal';
export const PORTAL_TOKEN_TTL_MINUTES = 15;
export const PORTAL_SESSION_TTL_DAYS = 7;

export interface PortalEnv {
  RESEND_API_KEY?: string;
  RESEND_FROM_EMAIL?: string;
  PUBLIC_SITE_URL?: string;
  PORTAL_BILLING_ENABLED?: string;
  STRIPE_SECRET_KEY?: string;
  STRIPE_BILLING_PORTAL_CONFIGURATION_ID?: string;
  ADMIN_STRIPE_SAVED_CARDS_ENABLED?: string;
  ADMIN_STRIPE_OFF_SESSION_ENABLED?: string;
  ADMIN_STRIPE_AUTOMATIC_COLLECTION_ENABLED?: string;
}

export interface PortalSession {
  sessionId: string;
  customerId: string;
  csrf: string;
  email: string;
  name: string;
}

function now(): Date {
  return new Date();
}

function iso(date: Date): string {
  return date.toISOString();
}

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function randomToken(bytes = 32): string {
  const buffer = new Uint8Array(bytes);
  crypto.getRandomValues(buffer);
  let binary = '';
  for (const byte of buffer) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

export async function hashPortalToken(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function normalizePortalEmail(value: unknown): string {
  const email = text(value, 254).toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : '';
}

export function portalCookieHeader(token: string): string {
  const maxAge = PORTAL_SESSION_TTL_DAYS * 86_400;
  return `${PORTAL_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}

export function clearPortalCookieHeader(): string {
  return `${PORTAL_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}

export function readPortalCookie(request: Request): string {
  const header = request.headers.get('Cookie') ?? '';
  for (const part of header.split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name === PORTAL_COOKIE) return rest.join('=');
  }
  return '';
}

export function sameOriginRequest(request: Request): boolean {
  const origin = request.headers.get('Origin');
  if (origin) {
    try {
      return new URL(origin).origin === new URL(request.url).origin;
    } catch {
      return false;
    }
  }
  const referer = request.headers.get('Referer');
  if (referer) {
    try {
      return new URL(referer).origin === new URL(request.url).origin;
    } catch {
      return false;
    }
  }
  const fetchSite = request.headers.get('Sec-Fetch-Site');
  if (fetchSite) return fetchSite === 'same-origin' || fetchSite === 'none';
  return true;
}

function siteUrl(env: PortalEnv): string {
  return (env.PUBLIC_SITE_URL?.trim() || 'https://sparkling-standard.com').replace(/\/+$/, '');
}

async function portalCustomer(db: D1Database, email: string): Promise<{ id: string; name: string } | null> {
  const rows = await db
    .prepare(
      `SELECT DISTINCT c.id, c.first_name, c.last_name FROM customers c
       JOIN customer_contacts cc ON cc.customer_id = c.id AND cc.kind = 'email'
       WHERE c.status = 'active' AND c.source <> 'financial_system'
         AND (cc.normalized_value = ? OR LOWER(cc.value) = ?)
       LIMIT 2`,
    )
    .bind(email, email)
    .all<{ id: string; first_name: string; last_name: string }>();
  const matches = rows.results ?? [];
  if (matches.length !== 1) return null;
  const row = matches[0];
  if (!row) return null;
  return { id: row.id, name: [row.first_name, row.last_name].filter(Boolean).join(' ') || 'Customer' };
}

async function sendPortalEmail(env: PortalEnv, to: string, firstName: string, link: string, replyTo: string): Promise<'sent' | 'failed' | 'suppressed'> {
  const key = env.RESEND_API_KEY?.trim();
  if (!key) return 'suppressed';
  const plain = `Hello ${firstName || 'there'},\n\nUse this secure link to sign in to your Sparkling Standard customer portal. It expires in ${PORTAL_TOKEN_TTL_MINUTES} minutes and can be used once:\n\n${link}\n\nIf you did not request this, you can ignore this message. No one can access your account without this link.\n\nSparkling Standard\n${siteUrl(env)}`;
  const html = `<!doctype html><html><body style="margin:0;background:#f8f1ec;color:#2c2421;font-family:Georgia,serif">
    <div style="max-width:560px;margin:0 auto;padding:32px 20px">
      <p style="font-size:13px;letter-spacing:.16em;text-transform:uppercase;color:#9a5b61;margin:0 0 12px">Sparkling Standard</p>
      <h1 style="font-size:26px;line-height:1.2;margin:0 0 18px">Sign in to your customer portal</h1>
      <p style="font-size:16px;line-height:1.6">Hello ${escapeHtml(firstName || 'there')},</p>
      <p style="font-size:16px;line-height:1.6">Use the secure link below to view your bookings, recurring plan, invoices and signed documents. It expires in ${PORTAL_TOKEN_TTL_MINUTES} minutes and can be used once.</p>
      <p><a href="${escapeHtml(link)}" style="display:inline-block;background:#9a5b61;color:#fff;text-decoration:none;padding:12px 18px;border-radius:8px">Open my portal</a></p>
      <p style="font-size:13px;line-height:1.6;color:#756963">If you did not request this, you can ignore this message. No one can access your account without this link.</p>
    </div></body></html>`;
  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': `portal-access-${await hashPortalToken(`${to}:${link}`)}`.slice(0, 200),
      },
      body: JSON.stringify({
        from: env.RESEND_FROM_EMAIL?.trim() || 'Sparkling Standard <notifications@sparkling-standard.com>',
        to: [to],
        reply_to: replyTo,
        subject: 'Your Sparkling Standard customer portal link',
        text: plain,
        html,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    return response.ok ? 'sent' : 'failed';
  } catch {
    return 'failed';
  }
}

export async function requestPortalAccess(
  db: D1Database,
  env: PortalEnv,
  input: { email: unknown; ipHash?: string; userAgentHash?: string },
): Promise<{ ok: true }> {
  const email = normalizePortalEmail(input.email);
  if (!email) return { ok: true };
  const customer = await portalCustomer(db, email);
  if (!customer) return { ok: true };
  const token = randomToken();
  const tokenHash = await hashPortalToken(token);
  const expires = new Date(now().getTime() + PORTAL_TOKEN_TTL_MINUTES * 60_000);
  await db
    .prepare(
      `UPDATE customer_portal_tokens SET used_at = ? WHERE customer_id = ? AND used_at IS NULL`,
    )
    .bind(iso(now()), customer.id)
    .run()
    .catch(() => undefined);
  await db
    .prepare(
      `INSERT INTO customer_portal_tokens
       (id, customer_id, email, token_hash, purpose, expires_at, created_at, ip_hash, user_agent_hash)
       VALUES (?, ?, ?, ?, 'login', ?, ?, ?, ?)`,
    )
    .bind(
      `ptok_${crypto.randomUUID()}`,
      customer.id,
      email,
      tokenHash,
      iso(expires),
      iso(now()),
      text(input.ipHash, 80),
      text(input.userAgentHash, 80),
    )
    .run();
  const link = `${siteUrl(env)}/portal/?token=${encodeURIComponent(token)}`;
  const communication = await readCommunicationSettings(db).catch(() => null);
  const contactReplyTo = communication
    ? communication.settings.departments[communication.settings.replyTo.contact]?.address
    : undefined;
  const delivery = await sendPortalEmail(
    env,
    email,
    customer.name.split(' ')[0] ?? '',
    link,
    contactReplyTo || 'customer-service@sparkling-standard.com',
  );
  await recordNotificationDelivery(db, {
    eventKey: 'portal_access',
    department: 'customerService',
    recipient: email,
    status: delivery === 'sent' ? 'sent' : delivery === 'suppressed' ? 'suppressed' : 'failed',
    errorCode: delivery === 'sent' ? '' : delivery === 'suppressed' ? 'resend_not_configured' : 'provider_rejected',
    relatedType: 'customer',
    relatedId: customer.id,
  }).catch(() => undefined);
  await db
    .prepare(
      'INSERT INTO customer_portal_audit (id, customer_id, action, detail, ip_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .bind(
      `paud_${crypto.randomUUID()}`,
      customer.id,
      'portal.access_requested',
      delivery,
      text(input.ipHash, 80),
      iso(now()),
    )
    .run()
    .catch(() => undefined);
  return { ok: true };
}

export async function verifyPortalToken(
  db: D1Database,
  tokenInput: unknown,
  input: { ipHash?: string; userAgentHash?: string; deviceLabel?: string } = {},
): Promise<{ sessionToken: string; csrf: string; customerId: string; name: string } | null> {
  const token = text(tokenInput, 200);
  if (!token) return null;
  const tokenHash = await hashPortalToken(token);
  const row = await db
    .prepare(
      `SELECT t.id, t.customer_id, t.email, t.expires_at, t.used_at, c.status, c.first_name, c.last_name
       FROM customer_portal_tokens t JOIN customers c ON c.id = t.customer_id
       WHERE t.token_hash = ? LIMIT 1`,
    )
    .bind(tokenHash)
    .first<{
      id: string;
      customer_id: string;
      email: string;
      expires_at: string;
      used_at: string | null;
      status: string;
      first_name: string;
      last_name: string;
    }>();
  if (!row || row.used_at || row.status !== 'active' || new Date(row.expires_at).getTime() <= now().getTime()) {
    return null;
  }
  const usedAt = iso(now());
  await db.prepare('UPDATE customer_portal_tokens SET used_at = ? WHERE id = ?').bind(usedAt, row.id).run();
  const sessionToken = randomToken(32);
  const sessionHash = await hashPortalToken(sessionToken);
  const csrf = randomToken(24);
  const expires = new Date(now().getTime() + PORTAL_SESSION_TTL_DAYS * 86_400_000);
  await db
    .prepare(
      `INSERT INTO customer_portal_sessions
       (id, customer_id, token_hash, csrf_token, verified_email, expires_at, last_seen_at, created_at, ip_hash, user_agent_hash, device_label)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      `psess_${crypto.randomUUID()}`,
      row.customer_id,
      sessionHash,
      csrf,
      row.email,
      iso(expires),
      usedAt,
      usedAt,
      text(input.ipHash, 80),
      text(input.userAgentHash, 80),
      text(input.deviceLabel, 80),
    )
    .run();
  await db
    .prepare(
      'INSERT INTO customer_portal_audit (id, customer_id, action, detail, ip_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .bind(`paud_${crypto.randomUUID()}`, row.customer_id, 'portal.session_created', '', text(input.ipHash, 80), usedAt)
    .run()
    .catch(() => undefined);
  return {
    sessionToken,
    csrf,
    customerId: row.customer_id,
    name: [row.first_name, row.last_name].filter(Boolean).join(' ') || 'Customer',
  };
}

export async function readPortalSession(
  db: D1Database,
  request: Request,
): Promise<PortalSession | null> {
  const raw = readPortalCookie(request);
  if (!raw) return null;
  const hash = await hashPortalToken(raw);
  const row = await db
    .prepare(
      `SELECT s.id, s.customer_id, s.csrf_token, s.verified_email, s.expires_at, s.revoked_at,
              c.status, c.first_name, c.last_name
       FROM customer_portal_sessions s JOIN customers c ON c.id = s.customer_id
       WHERE s.token_hash = ? LIMIT 1`,
    )
    .bind(hash)
    .first<{
      id: string;
      customer_id: string;
      csrf_token: string;
      verified_email: string;
      expires_at: string;
      revoked_at: string | null;
      status: string;
      first_name: string;
      last_name: string;
    }>();
  if (!row || row.revoked_at || row.status !== 'active' || new Date(row.expires_at).getTime() <= now().getTime()) {
    return null;
  }
  await db
    .prepare('UPDATE customer_portal_sessions SET last_seen_at = ? WHERE id = ?')
    .bind(iso(now()), row.id)
    .run()
    .catch(() => undefined);
  return {
    sessionId: row.id,
    customerId: row.customer_id,
    csrf: row.csrf_token,
    email: row.verified_email,
    name: [row.first_name, row.last_name].filter(Boolean).join(' ') || 'Customer',
  };
}

export async function revokePortalSession(db: D1Database, request: Request): Promise<void> {
  const raw = readPortalCookie(request);
  if (!raw) return;
  const hash = await hashPortalToken(raw);
  await db
    .prepare('UPDATE customer_portal_sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL')
    .bind(iso(now()), hash)
    .run()
    .catch(() => undefined);
}

export function requirePortalCsrf(session: PortalSession, header: string | null): void {
  if (!header || header !== session.csrf) throw new AdminAuthError(403, 'csrf_invalid');
}

export function parsePortalDetails(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export async function portalSnapshot(
  db: D1Database,
  session: PortalSession,
  env: PortalEnv = {},
): Promise<Record<string, unknown>> {
  const customerId = session.customerId;
  const snapshotNow = iso(now());
  const [customer, contacts, properties, appointments, recurring, invoices, signing, signatures, requests, estimates, bookingRequests, sessions, payments, savedMethods, paymentAuthorizations, paymentState] = await Promise.all([
    db
      .prepare(
        `SELECT c.id, c.first_name, c.last_name, c.company_name, c.primary_branch_id, c.created_at,
                c.marketing_consent, c.do_not_contact, b.name AS branch_name
         FROM customers c LEFT JOIN branches b ON b.id = c.primary_branch_id
         WHERE c.id = ? AND c.status = 'active' LIMIT 1`,
      )
      .bind(customerId)
      .first<Record<string, unknown>>(),
    db
      .prepare("SELECT kind, value, is_primary FROM customer_contacts WHERE customer_id = ? ORDER BY is_primary DESC, created_at")
      .bind(customerId)
      .all<Record<string, unknown>>(),
    db
      .prepare(
        `SELECT id, label, line1, line2, city, state, postal_code, property_type, is_primary
         FROM properties WHERE customer_id = ? AND status = 'active' ORDER BY is_primary DESC, created_at`,
      )
      .bind(customerId)
      .all<Record<string, unknown>>(),
    db
      .prepare(
        `SELECT id, reference, status, start_at, end_at, duration_minutes
         FROM appointments WHERE customer_id = ? ORDER BY start_at DESC LIMIT 50`,
      )
      .bind(customerId)
      .all<Record<string, unknown>>(),
    db
      .prepare(
        `SELECT id, frequency, status, next_visit_date, ongoing_price_cents, start_date
         FROM recurring_plans WHERE customer_id = ? ORDER BY created_at DESC LIMIT 50`,
      )
      .bind(customerId)
      .all<Record<string, unknown>>(),
    db
      .prepare(
        `SELECT id, number, status, total_cents, amount_paid_cents, balance_cents, due_date, issue_date,
                payment_url
         FROM invoices WHERE customer_id = ? ORDER BY created_at DESC LIMIT 50`,
      )
      .bind(customerId)
      .all<Record<string, unknown>>(),
    db
      .prepare(
        `SELECT id, bundle_code, packet_name, status, executed_at, executed_sha256, token_expires_at, created_at
         FROM signing_requests WHERE customer_id = ? ORDER BY created_at DESC LIMIT 50`,
      )
      .bind(customerId)
      .all<Record<string, unknown>>(),
    db
      .prepare(
        `SELECT s.id, s.status, s.signed_at, t.title, t.category, s.r2_key
         FROM document_signatures s
         JOIN signing_requests sr ON sr.id = s.signing_request_id
         JOIN document_templates t ON t.id = s.template_id
         WHERE sr.customer_id = ? AND s.status IN ('signed','verified')
         ORDER BY s.signed_at DESC LIMIT 50`,
      )
      .bind(customerId)
      .all<Record<string, unknown>>(),
    db
      .prepare(
        `SELECT id, kind, status, message, details_json, created_at, updated_at, resolved_at,
                customer_visible_resolution
         FROM customer_portal_requests
         WHERE customer_id = ? ORDER BY created_at DESC LIMIT 25`,
      )
      .bind(customerId)
      .all<Record<string, unknown>>(),
    db
      .prepare(
        `SELECT id, quote_reference, status, total_cents, created_at FROM estimates
         WHERE customer_id = ? ORDER BY created_at DESC LIMIT 25`,
      )
      .bind(customerId)
      .all<Record<string, unknown>>()
      .catch(() => ({ results: [] as Array<Record<string, unknown>> })),
    db
      .prepare(
        `SELECT id, quote_reference, status, requested_date, start_at, created_at FROM booking_requests
         WHERE customer_id = ? ORDER BY created_at DESC LIMIT 25`,
      )
      .bind(customerId)
      .all<Record<string, unknown>>()
      .catch(() => ({ results: [] as Array<Record<string, unknown>> })),
    db
      .prepare(
        `SELECT id, created_at, last_seen_at, expires_at, device_label,
                CASE WHEN id = ? THEN 1 ELSE 0 END AS current
         FROM customer_portal_sessions
         WHERE customer_id = ? AND revoked_at IS NULL AND expires_at > ?
         ORDER BY last_seen_at DESC, created_at DESC LIMIT 20`,
      )
      .bind(session.sessionId, customerId, snapshotNow)
      .all<Record<string, unknown>>()
      .catch(() => ({ results: [] as Array<Record<string, unknown>> })),
    db
      .prepare(
        `SELECT id, invoice_id, appointment_id, amount_cents, status, received_at, created_at
         FROM payments WHERE customer_id = ? ORDER BY COALESCE(received_at, created_at) DESC LIMIT 25`,
      )
      .bind(customerId)
      .all<Record<string, unknown>>()
      .catch(() => ({ results: [] as Array<Record<string, unknown>> })),
    db
      .prepare(
        `SELECT id, brand, last4, exp_month, exp_year, is_default, created_at
         FROM saved_payment_methods WHERE customer_id = ? AND status = 'active'
         ORDER BY is_default DESC, created_at DESC LIMIT 10`,
      )
      .bind(customerId)
      .all<Record<string, unknown>>()
      .catch(() => ({ results: [] as Array<Record<string, unknown>> })),
    db
      .prepare(
        `SELECT id, authorization_kind, frequency, status, amount_cents, max_amount_cents,
                collection_timing, charge_after_service, expires_at, signed_at, service_code,
                property_id, recurring_plan_id, first_charge_date, created_at
         FROM payment_authorizations WHERE customer_id = ? ORDER BY created_at DESC LIMIT 10`,
      )
      .bind(customerId)
      .all<Record<string, unknown>>()
      .catch(() => ({ results: [] as Array<Record<string, unknown>> })),
    loadAutomaticPaymentState(db, customerId).catch(() => null),
  ]);
  const signedDocuments = (signatures.results ?? []).map((row) => ({
    id: row.id,
    title: row.title,
    category: row.category,
    status: row.status,
    signed_at: row.signed_at,
    downloadable: Boolean(row.r2_key),
  }));
  const executed = (signing.results ?? []).filter((row) => Boolean(row.executed_at));
  const automaticState = paymentState
    ? {
        enabled: paymentState.enabled,
        enabledAt: paymentState.enabledAt,
        disabledAt: paymentState.disabledAt,
        updatedAt: paymentState.updatedAt,
        authorizationStatus: paymentState.authorizationStatus,
        paymentMethodStatus: paymentState.paymentMethodStatus,
        paymentMethod: paymentState.paymentMethod,
        authorization: paymentState.authorization,
        scope: paymentState.scope,
        prerequisites: paymentState.prerequisites,
        ready: paymentState.ready,
        collectionBlockedReason: paymentState.collectionBlockedReason,
        lastPayment: paymentState.lastPayment,
        outstandingInvoices: paymentState.outstandingInvoices,
        processingPayment: paymentState.processingPayment,
        activeRecurringPlans: paymentState.activeRecurringPlans,
      }
    : null;
  const savedCardsGated = env.ADMIN_STRIPE_SAVED_CARDS_ENABLED === 'true';
  const stripeReady = Boolean(env.STRIPE_SECRET_KEY?.trim());
  const gatesReady =
    savedCardsGated &&
    stripeReady &&
    env.ADMIN_STRIPE_OFF_SESSION_ENABLED === 'true' &&
    env.ADMIN_STRIPE_AUTOMATIC_COLLECTION_ENABLED === 'true';
  return {
    customer,
    contacts: contacts.results ?? [],
    properties: properties.results ?? [],
    appointments: appointments.results ?? [],
    recurring: recurring.results ?? [],
    invoices: invoices.results ?? [],
    documents: { signingRequests: signing.results ?? [], executed, signatures: signedDocuments },
    requests: (requests.results ?? []).map((row) => ({
      id: row.id,
      kind: row.kind,
      status: row.status,
      message: row.message,
      details: parsePortalDetails(row.details_json),
      created_at: row.created_at,
      updated_at: row.updated_at,
      resolved_at: row.resolved_at,
      customer_visible_resolution: row.customer_visible_resolution ?? '',
    })),
    estimates: estimates.results ?? [],
    bookingRequests: bookingRequests.results ?? [],
    sessions: sessions.results ?? [],
    payments: payments.results ?? [],
    paymentSetup: {
      savedCards: (savedMethods.results ?? []).map((row) => ({
        id: row.id,
        brand: row.brand,
        last4: row.last4,
        expMonth: row.exp_month,
        expYear: row.exp_year,
        isDefault: Number(row.is_default) === 1,
        createdAt: row.created_at,
      })),
      authorizations: paymentAuthorizations.results ?? [],
      automaticPayments: automaticState,
      savedCardEnrollmentEnabled: savedCardsGated && stripeReady,
      automaticCollectionGatesReady: gatesReady,
    },
    billingPortalEnabled: env.PORTAL_BILLING_ENABLED === 'true',
  };
}

export async function updatePortalCommunicationPreferences(
  db: D1Database,
  session: PortalSession,
  input: { marketingConsent?: unknown },
  ipHash?: string,
): Promise<{ marketingConsent: boolean }> {
  const marketingConsent = input.marketingConsent === true;
  await db
    .prepare('UPDATE customers SET marketing_consent = ?, updated_at = ? WHERE id = ?')
    .bind(marketingConsent ? 1 : 0, iso(now()), session.customerId)
    .run();
  const changedAt = iso(now());
  await db
    .prepare(
      'INSERT INTO customer_consents (id, customer_id, kind, version, accepted_at, ip_hash) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .bind(
      `consent_${crypto.randomUUID()}`,
      session.customerId,
      marketingConsent ? 'marketing_email_opt_in' : 'marketing_email_opt_out',
      'portal-preference-2026-12-25',
      changedAt,
      text(ipHash, 80) || null,
    )
    .run()
    .catch(() => undefined);
  await db
    .prepare(
      'INSERT INTO customer_portal_audit (id, customer_id, action, detail, ip_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .bind(
      `paud_${crypto.randomUUID()}`,
      session.customerId,
      'portal.communication_preferences_updated',
      `marketing_consent=${marketingConsent ? 'yes' : 'no'}`,
      text(ipHash, 80),
      changedAt,
    )
    .run()
    .catch(() => undefined);
  return { marketingConsent };
}

export async function revokePortalSessionById(
  db: D1Database,
  session: PortalSession,
  sessionIdInput: unknown,
  ipHash?: string,
): Promise<{ revoked: boolean; signedOut: boolean }> {
  const sessionId = text(sessionIdInput, 140);
  if (!sessionId) throw new AdminAuthError(400, 'session_required');
  const row = await db
    .prepare(
      'SELECT id FROM customer_portal_sessions WHERE id = ? AND customer_id = ? AND revoked_at IS NULL LIMIT 1',
    )
    .bind(sessionId, session.customerId)
    .first<{ id: string }>();
  if (!row) throw new AdminAuthError(404, 'session_not_found');
  const revokedAt = iso(now());
  await db
    .prepare('UPDATE customer_portal_sessions SET revoked_at = ? WHERE id = ? AND customer_id = ?')
    .bind(revokedAt, sessionId, session.customerId)
    .run();
  await db
    .prepare(
      'INSERT INTO customer_portal_audit (id, customer_id, action, detail, ip_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .bind(
      `paud_${crypto.randomUUID()}`,
      session.customerId,
      'portal.session_revoked',
      sessionId === session.sessionId ? 'current_session' : 'other_session',
      text(ipHash, 80),
      revokedAt,
    )
    .run()
    .catch(() => undefined);
  return { revoked: true, signedOut: sessionId === session.sessionId };
}

export async function createPortalServiceRequest(
  db: D1Database,
  env: PortalEnv,
  session: PortalSession,
  input: { kind?: unknown; message?: unknown; appointmentId?: unknown; details?: unknown },
  ipHash?: string,
): Promise<{ id: string }> {
  const kinds = new Set([
    'question',
    'reschedule',
    'cancellation',
    'billing',
    'service',
    'documents',
    'profile',
  ]);
  const kind = text(input.kind, 20);
  if (!kinds.has(kind)) throw new AdminAuthError(400, 'request_kind_invalid');
  const message = text(input.message, 2000);
  if (message.length < 5) throw new AdminAuthError(400, 'request_message_required');
  let appointmentId: string | null = null;
  const requestedAppointment = text(input.appointmentId, 120);
  if (requestedAppointment) {
    const owned = await db
      .prepare('SELECT id FROM appointments WHERE id = ? AND customer_id = ? LIMIT 1')
      .bind(requestedAppointment, session.customerId)
      .first<{ id: string }>();
    if (!owned) throw new AdminAuthError(403, 'appointment_not_found');
    appointmentId = owned.id;
  } else if (kind === 'reschedule' || kind === 'cancellation') {
    throw new AdminAuthError(400, 'appointment_required');
  }
  const rawDetails =
    input.details && typeof input.details === 'object' && !Array.isArray(input.details)
      ? (input.details as Record<string, unknown>)
      : {};
  const details: Record<string, string> = {};
  const preferredDate = text(rawDetails.preferredDate, 10);
  if (preferredDate) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(preferredDate) || !Number.isFinite(Date.parse(`${preferredDate}T12:00:00Z`))) {
      throw new AdminAuthError(400, 'preferred_date_invalid');
    }
    details.preferredDate = preferredDate;
  }
  const preferredTime = text(rawDetails.preferredTime, 20).toLowerCase();
  if (preferredTime) {
    if (!['morning', 'afternoon', 'any'].includes(preferredTime)) {
      throw new AdminAuthError(400, 'preferred_time_invalid');
    }
    details.preferredTime = preferredTime;
  }
  const correctionField = text(rawDetails.correctionField, 30).toLowerCase();
  if (correctionField) {
    if (!['name', 'email', 'phone', 'address', 'property_notes', 'other'].includes(correctionField)) {
      throw new AdminAuthError(400, 'correction_field_invalid');
    }
    details.correctionField = correctionField;
  }
  const requestType = text(rawDetails.requestType, 40).toLowerCase();
  if (requestType) {
    if (
      ![
        'payment_authorization',
        'reschedule',
        'cancellation',
        'profile_correction',
        'property_correction',
        'general',
      ].includes(requestType)
    ) {
      throw new AdminAuthError(400, 'request_type_invalid');
    }
    details.requestType = requestType;
  }
  const requestedProperty = text(rawDetails.propertyId, 140);
  if (requestedProperty) {
    const ownedProperty = await db
      .prepare("SELECT id FROM properties WHERE id = ? AND customer_id = ? AND status = 'active' LIMIT 1")
      .bind(requestedProperty, session.customerId)
      .first<{ id: string }>();
    if (!ownedProperty) throw new AdminAuthError(403, 'property_not_found');
    details.propertyId = ownedProperty.id;
  }
  const id = `preq_${crypto.randomUUID()}`;
  await db
    .prepare(
      `INSERT INTO customer_portal_requests
       (id, customer_id, appointment_id, kind, message, details_json, status, department, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'received', 'customerService', ?, ?)`,
    )
    .bind(id, session.customerId, appointmentId, kind, message, JSON.stringify(details), iso(now()), iso(now()))
    .run();
  await db
    .prepare(
      'INSERT INTO customer_portal_audit (id, customer_id, action, detail, ip_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .bind(`paud_${crypto.randomUUID()}`, session.customerId, 'portal.request_created', kind, text(ipHash, 80), iso(now()))
    .run()
    .catch(() => undefined);

  const communication = await readCommunicationSettings(db).catch(() => null);
  const recipients = [...new Set(
    (communication?.settings.routing.contact_inquiry ?? ['customerService']).map(
      (department) => communication?.settings.departments[department]?.address,
    ).filter((address): address is string => Boolean(address)),
  )];
  const key = env.RESEND_API_KEY?.trim();
  for (const recipient of recipients) {
    let status: 'sent' | 'failed' | 'suppressed' = 'suppressed';
    let errorCode = 'resend_not_configured';
    if (key) {
      try {
        const response = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${key}`,
            'Content-Type': 'application/json',
            'Idempotency-Key': `portal-request-${id}-${recipient}`.slice(0, 200),
          },
          body: JSON.stringify({
            from: env.RESEND_FROM_EMAIL?.trim() || 'Sparkling Standard <notifications@sparkling-standard.com>',
            to: [recipient],
            reply_to: session.email,
            subject: `Customer portal request - ${session.name}`,
            text: `A customer submitted a portal ${kind} request.\n\nCustomer: ${session.name}\nVerified email: ${session.email}\nRequest: ${id}\n\n${message}${Object.keys(details).length ? `\n\nRequest details: ${JSON.stringify(details)}` : ''}\n\nReview in Admin -> Customers and follow up through the appropriate department.`,
          }),
          signal: AbortSignal.timeout(10_000),
        });
        status = response.ok ? 'sent' : 'failed';
        errorCode = response.ok ? '' : `http_${response.status}`;
      } catch {
        status = 'failed';
        errorCode = 'network_error';
      }
    }
    await recordNotificationDelivery(db, {
      eventKey: 'portal_request',
      department: 'customerService',
      recipient,
      status,
      errorCode,
      relatedType: 'portal_request',
      relatedId: id,
    }).catch(() => undefined);
  }
  return { id };
}

export function portalPaymentStateView(
  state: Awaited<ReturnType<typeof loadAutomaticPaymentState>>,
): Record<string, unknown> {
  return {
    enabled: state.enabled,
    enabledAt: state.enabledAt,
    disabledAt: state.disabledAt,
    updatedAt: state.updatedAt,
    authorizationStatus: state.authorizationStatus,
    paymentMethodStatus: state.paymentMethodStatus,
    paymentMethod: state.paymentMethod,
    authorization: state.authorization,
    scope: state.scope,
    prerequisites: state.prerequisites,
    ready: state.ready,
    collectionBlockedReason: state.collectionBlockedReason,
    lastPayment: state.lastPayment,
    outstandingInvoices: state.outstandingInvoices,
    processingPayment: state.processingPayment,
    activeRecurringPlans: state.activeRecurringPlans,
  };
}

async function portalAudit(
  db: D1Database,
  customerId: string,
  action: string,
  detail: string,
  ipHash?: string,
): Promise<void> {
  await db
    .prepare(
      'INSERT INTO customer_portal_audit (id, customer_id, action, detail, ip_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .bind(`paud_${crypto.randomUUID()}`, customerId, action, detail.slice(0, 300), text(ipHash, 80), iso(now()))
    .run()
    .catch(() => undefined);
}

export async function createPortalSavedCardLink(
  db: D1Database,
  env: PortalEnv,
  session: PortalSession,
  ipHash?: string,
): Promise<{ url: string; sessionId: string; enrollmentId: string }> {
  if (env.ADMIN_STRIPE_SAVED_CARDS_ENABLED !== 'true' || !env.STRIPE_SECRET_KEY?.trim()) {
    throw new AdminAuthError(503, 'saved_cards_disabled');
  }
  const setup = await createPortalSavedCardSetupSession(db, session.customerId, env);
  await portalAudit(db, session.customerId, 'portal.saved_card_setup_started', setup.enrollmentId, ipHash);
  return setup;
}

export async function setPortalDefaultSavedPaymentMethod(
  db: D1Database,
  session: PortalSession,
  paymentMethodIdInput: unknown,
  ipHash?: string,
): Promise<{ ok: true; paymentMethodId: string }> {
  const paymentMethodId = text(paymentMethodIdInput, 140);
  if (!paymentMethodId) throw new AdminAuthError(400, 'payment_method_required');
  const method = await db
    .prepare(
      `SELECT id, brand, last4, exp_month, exp_year FROM saved_payment_methods
       WHERE id = ? AND customer_id = ? AND status = 'active' LIMIT 1`,
    )
    .bind(paymentMethodId, session.customerId)
    .first<{ id: string; brand: string; last4: string; exp_month: number | null; exp_year: number | null }>();
  if (!method) throw new AdminAuthError(404, 'payment_method_not_found');
  if (method.exp_month && method.exp_year) {
    const expiry = new Date(Date.UTC(method.exp_year, method.exp_month, 1));
    if (expiry.getTime() <= Date.now()) throw new AdminAuthError(409, 'payment_method_expired');
  }
  const changedAt = iso(now());
  await db
    .prepare("UPDATE saved_payment_methods SET is_default = 0, updated_at = ? WHERE customer_id = ? AND status = 'active'")
    .bind(changedAt, session.customerId)
    .run();
  await db
    .prepare('UPDATE saved_payment_methods SET is_default = 1, updated_at = ? WHERE id = ? AND customer_id = ?')
    .bind(changedAt, paymentMethodId, session.customerId)
    .run();
  await portalAudit(
    db,
    session.customerId,
    'portal.default_payment_method_changed',
    `${method.brand} ${method.last4}`,
    ipHash,
  );
  return { ok: true, paymentMethodId };
}

export async function revokePortalSavedPaymentMethod(
  db: D1Database,
  session: PortalSession,
  paymentMethodIdInput: unknown,
  ipHash?: string,
): Promise<{ ok: true; revoked: boolean; automaticPaymentsDisabled: boolean }> {
  const paymentMethodId = text(paymentMethodIdInput, 140);
  if (!paymentMethodId) throw new AdminAuthError(400, 'payment_method_required');
  const method = await db
    .prepare(
      `SELECT id, brand, last4 FROM saved_payment_methods
       WHERE id = ? AND customer_id = ? AND status = 'active' LIMIT 1`,
    )
    .bind(paymentMethodId, session.customerId)
    .first<{ id: string; brand: string; last4: string }>();
  if (!method) throw new AdminAuthError(404, 'payment_method_not_found');
  const changedAt = iso(now());
  await db
    .prepare(
      `UPDATE saved_payment_methods
       SET status = 'revoked', is_default = 0, revoked_at = ?, updated_at = ?
       WHERE id = ? AND customer_id = ?`,
    )
    .bind(changedAt, changedAt, paymentMethodId, session.customerId)
    .run();
  let automaticPaymentsDisabled = false;
  const preference = await db
    .prepare('SELECT automatic_payments_enabled FROM customer_payment_preferences WHERE customer_id = ? LIMIT 1')
    .bind(session.customerId)
    .first<{ automatic_payments_enabled: number }>()
    .catch(() => null);
  if (Number(preference?.automatic_payments_enabled ?? 0) === 1) {
    await db
      .prepare(
        `UPDATE customer_payment_preferences
         SET automatic_payments_enabled = 0, disabled_at = ?, updated_at = ?
         WHERE customer_id = ?`,
      )
      .bind(changedAt, changedAt, session.customerId)
      .run();
    automaticPaymentsDisabled = true;
  }
  await portalAudit(
    db,
    session.customerId,
    'portal.payment_method_removed',
    `${method.brand} ${method.last4}${automaticPaymentsDisabled ? ';automatic_payments_disabled' : ''}`,
    ipHash,
  );
  await audit(db, {
    actorUserId: null,
    action: 'portal.payment_method_removed',
    entityType: 'customer',
    entityId: session.customerId,
    detail: `${method.brand}:${method.last4}`,
  }).catch(() => undefined);
  return { ok: true, revoked: true, automaticPaymentsDisabled };
}

export async function updatePortalAutomaticPayments(
  db: D1Database,
  env: PortalEnv,
  session: PortalSession,
  input: { enabled?: unknown; consent?: unknown },
  ipHash?: string,
): Promise<Record<string, unknown>> {
  const enabled = input.enabled === true;
  const changedAt = iso(now());
  if (!enabled) {
    const before = await loadAutomaticPaymentState(db, session.customerId);
    if (!before.enabled) return portalPaymentStateView(before);
    await db
      .prepare(
        `UPDATE customer_payment_preferences
         SET automatic_payments_enabled = 0, disabled_at = ?, disabled_by_admin_user_id = NULL, updated_at = ?
         WHERE customer_id = ?`,
      )
      .bind(changedAt, changedAt, session.customerId)
      .run();
    await db
      .prepare(
        'INSERT INTO customer_consents (id, customer_id, kind, version, accepted_at, ip_hash) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .bind(
        `consent_${crypto.randomUUID()}`,
        session.customerId,
        'automatic_payments_withdrawal',
        'portal-autopay-2026-12-26.v1',
        changedAt,
        text(ipHash, 80) || null,
      )
      .run()
      .catch(() => undefined);
    await portalAudit(db, session.customerId, 'portal.automatic_payments_disabled', '', ipHash);
    await audit(db, {
      actorUserId: null,
      action: 'portal.automatic_payments_disabled',
      entityType: 'customer',
      entityId: session.customerId,
    }).catch(() => undefined);
    return portalPaymentStateView(await loadAutomaticPaymentState(db, session.customerId));
  }
  const gatesReady =
    env.ADMIN_STRIPE_SAVED_CARDS_ENABLED === 'true' &&
    Boolean(env.STRIPE_SECRET_KEY?.trim()) &&
    env.ADMIN_STRIPE_OFF_SESSION_ENABLED === 'true' &&
    env.ADMIN_STRIPE_AUTOMATIC_COLLECTION_ENABLED === 'true';
  if (!gatesReady) throw new AdminAuthError(409, 'automatic_payments_unavailable');
  if (input.consent !== true) throw new AdminAuthError(400, 'autopay_consent_required');
  const state = await loadAutomaticPaymentState(db, session.customerId);
  if (state.enabled && state.ready) return portalPaymentStateView(state);
  if (!state.ready || !state.authorization) {
    throw new AdminAuthError(409, state.prerequisites[0] ?? 'automatic_payment_prerequisites_missing');
  }
  if (state.authorization.authorizationKind !== 'recurring') {
    throw new AdminAuthError(409, 'recurring_authorization_required');
  }
  const authorization = await db
    .prepare(
      `SELECT id FROM payment_authorizations
       WHERE id = ? AND customer_id = ? AND status = 'active'
         AND authorization_kind = 'recurring'
         AND recurring_plan_id IS NOT NULL AND recurring_plan_id <> ''
         AND first_charge_date IS NOT NULL AND first_charge_date <> ''
         AND (expires_at IS NULL OR expires_at > ?) LIMIT 1`,
    )
    .bind(state.authorization.id, session.customerId, changedAt)
    .first<{ id: string }>();
  if (!authorization) throw new AdminAuthError(409, 'recurring_authorization_required');
  await db
    .prepare(
      `INSERT INTO customer_payment_preferences
       (customer_id, automatic_payments_enabled, authorization_id, enabled_at,
        enabled_by_admin_user_id, disabled_at, disabled_by_admin_user_id, updated_at)
       VALUES (?, 1, ?, ?, NULL, NULL, NULL, ?)
       ON CONFLICT(customer_id) DO UPDATE SET
         automatic_payments_enabled = 1,
         authorization_id = excluded.authorization_id,
         enabled_at = excluded.enabled_at,
         enabled_by_admin_user_id = NULL,
         disabled_at = NULL,
         disabled_by_admin_user_id = NULL,
         updated_at = excluded.updated_at`,
    )
    .bind(session.customerId, authorization.id, changedAt, changedAt)
    .run();
  await db
    .prepare(
      'INSERT INTO customer_consents (id, customer_id, kind, version, accepted_at, ip_hash) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .bind(
      `consent_${crypto.randomUUID()}`,
      session.customerId,
      'automatic_payments_enrollment',
      'portal-autopay-2026-12-26.v1',
      changedAt,
      text(ipHash, 80) || null,
    )
    .run()
    .catch(() => undefined);
  await portalAudit(
    db,
    session.customerId,
    'portal.automatic_payments_enabled',
    `authorization=${authorization.id}`,
    ipHash,
  );
  await audit(db, {
    actorUserId: null,
    action: 'portal.automatic_payments_enabled',
    entityType: 'customer',
    entityId: session.customerId,
    detail: authorization.id,
  }).catch(() => undefined);
  return portalPaymentStateView(await loadAutomaticPaymentState(db, session.customerId));
}

export async function listCustomerPortalRequests(
  db: D1Database,
  input: { customerId?: string; status?: string; limit?: number; branchId?: string | null } = {},
): Promise<Array<Record<string, unknown>>> {
  const status = text(input.status, 20);
  const where: string[] = [];
  const bind: unknown[] = [];
  if (input.customerId) {
    where.push('r.customer_id = ?');
    bind.push(text(input.customerId, 140));
  }
  if (input.branchId) {
    where.push('c.primary_branch_id = ?');
    bind.push(input.branchId);
  }
  if (status && ['received', 'reviewing', 'resolved', 'closed'].includes(status)) {
    where.push('r.status = ?');
    bind.push(status);
  }
  const limit = Math.max(1, Math.min(100, Math.round(Number(input.limit) || 50)));
  const rows = await db
    .prepare(
      `SELECT r.id, r.customer_id, r.appointment_id, r.kind, r.message, r.details_json, r.status,
              r.department, r.created_at, r.updated_at, r.resolved_at, r.resolved_by_admin_user_id,
              r.resolution_note, r.customer_visible_resolution,
              c.first_name, c.last_name, c.company_name,
              au.display_name AS resolved_by_name
       FROM customer_portal_requests r
       JOIN customers c ON c.id = r.customer_id
       LEFT JOIN admin_users au ON au.id = r.resolved_by_admin_user_id
       ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY CASE r.status WHEN 'received' THEN 0 WHEN 'reviewing' THEN 1 WHEN 'resolved' THEN 2 ELSE 3 END,
                r.created_at DESC
       LIMIT ?`,
    )
    .bind(...bind, limit)
    .all<Record<string, unknown>>();
  return (rows.results ?? []).map((row) => ({
    id: row.id,
    customerId: row.customer_id,
    customerName:
      [row.first_name, row.last_name].filter(Boolean).join(' ') ||
      String(row.company_name ?? '') ||
      'Customer',
    appointmentId: row.appointment_id,
    kind: row.kind,
    message: row.message,
    details: parsePortalDetails(row.details_json),
    status: row.status,
    department: row.department,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    resolvedAt: row.resolved_at,
    resolvedBy: row.resolved_by_name ?? '',
    resolutionNote: row.resolution_note ?? '',
    customerVisibleResolution: row.customer_visible_resolution ?? '',
  }));
}

export async function updateCustomerPortalRequest(
  db: D1Database,
  actor: AdminActor,
  input: {
    id?: unknown;
    status?: unknown;
    resolutionNote?: unknown;
    customerVisibleResolution?: unknown;
  },
): Promise<Record<string, unknown>> {
  const id = text(input.id, 140);
  if (!id) throw new AdminAuthError(400, 'request_required');
  const row = await db
    .prepare(
      `SELECT r.id, r.customer_id, r.status, c.primary_branch_id
       FROM customer_portal_requests r JOIN customers c ON c.id = r.customer_id
       WHERE r.id = ? LIMIT 1`,
    )
    .bind(id)
    .first<{ id: string; customer_id: string; status: string; primary_branch_id: string | null }>();
  if (!row) throw new AdminAuthError(404, 'request_not_found');
  if (actor.role !== 'owner') {
    if (!actor.branchId || row.primary_branch_id !== actor.branchId) {
      throw new AdminAuthError(403, 'forbidden');
    }
  }
  const status = text(input.status, 20);
  if (!['received', 'reviewing', 'resolved', 'closed'].includes(status)) {
    throw new AdminAuthError(400, 'request_status_invalid');
  }
  const note = text(input.resolutionNote, 2000);
  const visible = text(input.customerVisibleResolution, 1000);
  const changedAt = iso(now());
  const closing = status === 'resolved' || status === 'closed';
  await db
    .prepare(
      `UPDATE customer_portal_requests
       SET status = ?, resolution_note = ?, customer_visible_resolution = ?,
           updated_at = ?,
           resolved_at = CASE WHEN ? = 1 THEN COALESCE(resolved_at, ?) ELSE NULL END,
           resolved_by_admin_user_id = CASE WHEN ? = 1 THEN ? ELSE resolved_by_admin_user_id END
       WHERE id = ?`,
    )
    .bind(status, note, visible, changedAt, closing ? 1 : 0, changedAt, closing ? 1 : 0, actor.id, id)
    .run();
  await audit(db, {
    actorUserId: actor.id,
    action: 'portal.request_updated',
    entityType: 'customer_portal_request',
    entityId: id,
    detail: `${row.status}->${status}${visible ? ';customer_visible' : ''}`,
  });
  return { id, status, resolvedAt: closing ? changedAt : null };
}
