import type { D1Database } from './d1.ts';
import type { AdminActor } from './operations.ts';
import { AdminAuthError, audit } from './operations.ts';
import { hashToken, randomToken } from './auth.ts';
import { legalTerms } from '../../config/legal.ts';

export const PAYMENT_AUTHORIZATION_VERSION = '2026-10-30.payment-authorization.v1';
export const ESIGN_CONSENT_VERSION = '2026-10-30.esign-consent.v1';

export type AuthorizationKind = 'one_time' | 'recurring';
export type CollectionTiming = 'before_service' | 'after_service' | 'on_billing_date';

export interface PaymentAuthorizationInput {
  customerId: string;
  propertyId?: string;
  serviceCode: string;
  amountCents: number;
  maxAmountCents: number;
  chargeAfterService: boolean;
  authorizationKind?: AuthorizationKind;
  frequency?: string;
  collectionTiming?: CollectionTiming;
  expiresAt?: string;
  recurringPlanId?: string;
  firstChargeDate?: string;
  signerName?: string;
  signerEmail?: string;
}

export interface PaymentAuthorizationView {
  id: string;
  agreementId: string;
  customerId: string;
  customerName: string;
  customerEmail: string;
  propertyId: string | null;
  propertyAddress: string;
  serviceCode: string;
  amountCents: number;
  maxAmountCents: number;
  chargeAfterService: boolean;
  authorizationKind: AuthorizationKind;
  frequency: string | null;
  collectionTiming: CollectionTiming;
  authorizationExpiresAt: string | null;
  recurringPlanId: string | null;
  firstChargeDate: string | null;
  status: string;
  termsVersion: string;
  content: string;
  signedAt: string | null;
  expiresAt: string | null;
}

function money(cents: number): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100);
}

function textValue(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function paymentAuthorizationText(input: {
  customerName: string;
  customerEmail: string;
  propertyAddress: string;
  serviceCode: string;
  amountCents: number;
  maxAmountCents: number;
  chargeAfterService: boolean;
  authorizationKind?: AuthorizationKind;
  frequency?: string | null;
  collectionTiming?: CollectionTiming;
  expiresAt?: string | null;
  recurringPlanId?: string | null;
  firstChargeDate?: string | null;
}): string {
  const kind = input.authorizationKind ?? 'one_time';
  const timing =
    input.collectionTiming === 'before_service'
      ? 'The saved payment method may be charged before the scheduled service, only for the service described here and only up to the maximum stated below.'
      : input.collectionTiming === 'on_billing_date'
        ? 'The saved payment method may be charged on the stated billing date for the service described here, only after a customer-approved invoice or payment request is issued and only up to the maximum stated below.'
        : input.chargeAfterService
          ? 'The saved payment method may be charged after the cleaning is completed, only for the service described here and only up to the maximum stated below.'
          : 'The saved payment method may be charged only after a separate customer-approved invoice or payment request is issued for the service described here.';
  const serviceLabel = input.serviceCode.replace(/[-_]+/g, ' ').replace(/\b\w/g, (character) => character.toUpperCase());
  const scope =
    kind === 'recurring'
      ? `The customer authorizes Sparkling Standard to save a payment method with Stripe and to charge that reusable payment method for completed visits under the recurring service described above, up to ${money(input.maxAmountCents)} per charge, until this authorization expires or is revoked.`
      : `The customer authorizes Sparkling Standard to save a payment method with Stripe and to charge that payment method for the single service described above, up to ${money(input.maxAmountCents)}.`;
  const extras: string[] = [];
  extras.push(`Authorization type: ${kind === 'recurring' ? 'Recurring (reusable within the stated scope and validity period)' : 'One-time (single charge)'}`);
  if (input.frequency) extras.push(`Recurring frequency: ${input.frequency}`);
  if (input.firstChargeDate) extras.push(`First eligible charge date: ${input.firstChargeDate}`);
  if (kind === 'recurring') {
    extras.push('The authorization applies only to scheduled visits under this recurring arrangement. Only one charge is permitted per completed visit, within the stated frequency and maximum.');
  }
  if (input.expiresAt) extras.push(`Authorization expires: ${input.expiresAt}`);
  return `SPARKLING STANDARD - PAYMENT METHOD AUTHORIZATION

Customer: ${input.customerName}
Email: ${input.customerEmail}
Service address: ${input.propertyAddress}
Service: ${serviceLabel}

Authorization: ${scope} The expected service amount is ${money(input.amountCents)}.

${extras.join('\n')}

Timing: ${timing}

A charge above the maximum, a materially different service, or a materially different property requires a new signed authorization before charging. A saved card by itself does not authorize any charge.

Cancellation and withdrawal: The Sparkling Standard Terms and Conditions apply, including the cancellation and rescheduling terms at ${legalTerms.cancellationPath}. The customer may withdraw this authorization before a charge by contacting Sparkling Standard and requesting revocation of the saved payment method.

Electronic signature: By signing below, the customer confirms that they reviewed this authorization, consent to use an electronic signature and electronic records for this transaction, and agree that typing their legal name constitutes their signature.

Signature: ______________________________
Date: ______________________________
`;
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function customerRecord(db: D1Database, actor: AdminActor, customerId: string): Promise<Record<string, unknown>> {
  const scope = actor.role === 'owner' ? '' : actor.branchId ? ' AND primary_branch_id = ?' : ' AND 1 = 0';
  const row = await db
    .prepare(`SELECT * FROM customers WHERE id = ? ${scope} LIMIT 1`)
    .bind(customerId, ...(scope ? [actor.branchId] : []))
    .first<Record<string, unknown>>();
  if (!row) throw new AdminAuthError(404, 'customer_not_found');
  return row;
}

export async function createPaymentAuthorization(
  db: D1Database,
  actor: AdminActor,
  input: PaymentAuthorizationInput,
): Promise<{ id: string; token: string; expiresAt: string }> {
  const customer = await customerRecord(db, actor, input.customerId);
  const amount = Math.max(0, Math.round(input.amountCents));
  const max = Math.max(amount, Math.round(input.maxAmountCents));
  if (amount <= 0 || max <= 0) throw new AdminAuthError(400, 'authorization_amount_invalid');
  const authorizationKind: AuthorizationKind =
    input.authorizationKind === 'recurring' ? 'recurring' : 'one_time';
  const frequency = textValue(input.frequency).toLowerCase();
  if (authorizationKind === 'recurring') {
    if (!['weekly', 'biweekly', 'monthly'].includes(frequency)) {
      throw new AdminAuthError(400, 'recurring_frequency_required');
    }
  } else if (frequency && !['weekly', 'biweekly', 'monthly'].includes(frequency)) {
    throw new AdminAuthError(400, 'recurring_frequency_invalid');
  }
  const collectionTiming: CollectionTiming =
    input.collectionTiming === 'before_service' ||
    input.collectionTiming === 'on_billing_date' ||
    input.collectionTiming === 'after_service'
      ? input.collectionTiming
      : input.chargeAfterService
        ? 'after_service'
        : 'on_billing_date';
  const requestedExpiresAt = textValue(input.expiresAt);
  if (requestedExpiresAt && !Number.isFinite(Date.parse(requestedExpiresAt))) {
    throw new AdminAuthError(400, 'authorization_expiry_invalid');
  }
  if (authorizationKind === 'recurring' && !requestedExpiresAt) {
    throw new AdminAuthError(400, 'recurring_authorization_expiry_required');
  }
  if (requestedExpiresAt && Date.parse(requestedExpiresAt) <= Date.now()) {
    throw new AdminAuthError(400, 'authorization_expiry_in_past');
  }
  const normalizedExpiry = requestedExpiresAt ? new Date(requestedExpiresAt).toISOString() : null;
  const recurringPlanId = textValue(input.recurringPlanId) || null;
  const requestedFirstChargeDate = textValue(input.firstChargeDate);
  let firstChargeDate: string | null = null;
  let propertyId = input.propertyId;
  if (authorizationKind === 'recurring') {
    if (!recurringPlanId) throw new AdminAuthError(400, 'recurring_authorization_plan_required');
    const plan = await db
      .prepare(
        `SELECT id, customer_id, property_id, frequency, service_code, start_date
         FROM recurring_plans WHERE id = ? AND customer_id = ? LIMIT 1`,
      )
      .bind(recurringPlanId, input.customerId)
      .first<{
        id: string;
        customer_id: string;
        property_id: string;
        frequency: string;
        service_code: string | null;
        start_date: string;
      }>();
    if (!plan) throw new AdminAuthError(404, 'recurring_plan_not_found');
    if (plan.frequency !== frequency) {
      throw new AdminAuthError(400, 'recurring_authorization_frequency_mismatch');
    }
    if (plan.service_code && input.serviceCode && plan.service_code !== input.serviceCode) {
      throw new AdminAuthError(400, 'recurring_authorization_service_mismatch');
    }
    if (propertyId && plan.property_id !== propertyId) {
      throw new AdminAuthError(400, 'recurring_authorization_property_mismatch');
    }
    propertyId = propertyId || plan.property_id;
    if (!requestedFirstChargeDate || !/^\d{4}-\d{2}-\d{2}$/.test(requestedFirstChargeDate)) {
      throw new AdminAuthError(400, 'recurring_authorization_first_charge_required');
    }
    const parsedFirstCharge = Date.parse(`${requestedFirstChargeDate}T12:00:00Z`);
    if (!Number.isFinite(parsedFirstCharge)) {
      throw new AdminAuthError(400, 'recurring_authorization_first_charge_invalid');
    }
    const branchId = textValue(customer.primary_branch_id);
    const timeZone = branchId === 'branch_tampa' ? 'America/New_York' : 'America/Chicago';
    const today = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
    if (requestedFirstChargeDate < today) {
      throw new AdminAuthError(400, 'recurring_authorization_first_charge_in_past');
    }
    if (requestedFirstChargeDate < plan.start_date.slice(0, 10)) {
      throw new AdminAuthError(400, 'recurring_authorization_first_charge_before_plan');
    }
    firstChargeDate = requestedFirstChargeDate;
  }
  let propertyAddress = '';
  if (propertyId) {
    const property = await db
      .prepare('SELECT * FROM properties WHERE id = ? AND customer_id = ? LIMIT 1')
      .bind(propertyId, input.customerId)
      .first<Record<string, unknown>>();
    if (!property) throw new AdminAuthError(404, 'property_not_found');
    propertyAddress = [property.line1, property.city, property.state, property.postal_code].filter(Boolean).join(', ');
  }
  const email = await db
    .prepare("SELECT value FROM customer_contacts WHERE customer_id = ? AND kind = 'email' ORDER BY is_primary DESC LIMIT 1")
    .bind(input.customerId)
    .first<{ value: string }>();
  const customerName = [customer.first_name, customer.last_name].filter(Boolean).join(' ') || String(customer.company_name ?? '') || 'Customer';
  const content = paymentAuthorizationText({
    customerName,
    customerEmail: email?.value ?? '',
    propertyAddress,
    serviceCode: input.serviceCode,
    amountCents: amount,
    maxAmountCents: max,
    chargeAfterService: input.chargeAfterService,
    authorizationKind,
    frequency: frequency || null,
    collectionTiming,
    expiresAt: normalizedExpiry,
    recurringPlanId,
    firstChargeDate,
  });
  const token = randomToken(32);
  const expiresAt = new Date(Date.now() + 72 * 60 * 60 * 1000).toISOString();
  const agreementId = `agreement_${crypto.randomUUID()}`;
  const authorizationId = `payauth_${crypto.randomUUID()}`;
  await db
    .prepare(
      `INSERT INTO agreements
       (id, customer_id, property_id, template_version, status, document_id, document_title,
        service_code, signer_name, signer_email, signed_content_sha256, metadata_json, signed_content_text)
       VALUES (?, ?, ?, ?, 'sent', 'PAY-AUTH-001', 'Payment Method Authorization',
        ?, '', '', ?, ?, ?)`,
    )
    .bind(
      agreementId,
      input.customerId,
      propertyId ?? null,
      PAYMENT_AUTHORIZATION_VERSION,
      input.serviceCode,
      await sha256(content),
      JSON.stringify({
        amountCents: amount,
        maxAmountCents: max,
        chargeAfterService: input.chargeAfterService,
        authorizationKind,
        frequency: frequency || null,
        collectionTiming,
        expiresAt: normalizedExpiry,
        recurringPlanId,
        firstChargeDate,
      }),
      content,
    )
    .run();
  await db
    .prepare(
      `INSERT INTO payment_authorizations
       (id, agreement_id, customer_id, property_id, service_code, amount_cents, max_amount_cents,
        charge_after_service, terms_version, status, signing_token_hash, token_expires_at,
        created_by_admin_user_id, authorization_kind, frequency, collection_timing, expires_at,
        recurring_plan_id, first_charge_date)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending_signature', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      authorizationId,
      agreementId,
      input.customerId,
      propertyId ?? null,
      input.serviceCode,
      amount,
      max,
      collectionTiming === 'after_service' ? 1 : 0,
      legalTerms.termsVersion,
      await hashToken(token),
      expiresAt,
      actor.id,
      authorizationKind,
      frequency || null,
      collectionTiming,
      normalizedExpiry,
      recurringPlanId,
      firstChargeDate,
    )
    .run();
  await audit(db, { actorUserId: actor.id, action: 'payment_authorization.created', entityType: 'payment_authorization', entityId: authorizationId });
  return { id: authorizationId, token, expiresAt };
}

export async function regeneratePaymentAuthorizationLink(
  db: D1Database,
  actor: AdminActor,
  authorizationIdInput: string,
): Promise<{ id: string; token: string; expiresAt: string }> {
  const authorizationId = textValue(authorizationIdInput);
  if (!authorizationId) throw new AdminAuthError(400, 'authorization_required');
  const row = await db
    .prepare(
      `SELECT pa.id, pa.status, pa.customer_id, c.primary_branch_id
       FROM payment_authorizations pa JOIN customers c ON c.id = pa.customer_id
       WHERE pa.id = ? AND c.source <> 'financial_system' LIMIT 1`,
    )
    .bind(authorizationId)
    .first<{ id: string; status: string; customer_id: string; primary_branch_id: string | null }>();
  if (!row) throw new AdminAuthError(404, 'authorization_not_found');
  if (actor.role !== 'owner') {
    if (!actor.branchId || row.primary_branch_id !== actor.branchId) {
      throw new AdminAuthError(403, 'forbidden');
    }
  }
  if (row.status !== 'pending_signature') {
    throw new AdminAuthError(409, 'authorization_not_pending_signature');
  }
  const token = randomToken(32);
  const expiresAt = new Date(Date.now() + 72 * 60 * 60 * 1000).toISOString();
  const now = new Date().toISOString();
  await db
    .prepare(
      `UPDATE payment_authorizations
       SET signing_token_hash = ?, token_expires_at = ?, updated_at = ?
       WHERE id = ? AND status = 'pending_signature'`,
    )
    .bind(await hashToken(token), expiresAt, now, authorizationId)
    .run();
  await audit(db, {
    actorUserId: actor.id,
    action: 'payment_authorization.link_regenerated',
    entityType: 'payment_authorization',
    entityId: authorizationId,
  });
  return { id: authorizationId, token, expiresAt };
}

export async function getPaymentAuthorization(
  db: D1Database,
  token: string,
): Promise<PaymentAuthorizationView | null> {
  if (!token) return null;
  const row = await db
    .prepare(
      `SELECT pa.*, a.document_title, a.signed_content_text, a.signed_content_sha256,
              c.first_name, c.last_name, c.company_name,
              p.line1, p.city, p.state, p.postal_code
       FROM payment_authorizations pa
       JOIN agreements a ON a.id = pa.agreement_id
       JOIN customers c ON c.id = pa.customer_id
       LEFT JOIN properties p ON p.id = pa.property_id
       WHERE pa.signing_token_hash = ? LIMIT 1`,
    )
    .bind(await hashToken(token))
    .first<Record<string, unknown>>();
  if (!row) return null;
  if (row.token_expires_at && Date.parse(String(row.token_expires_at)) <= Date.now()) return null;
  const email = await db
    .prepare("SELECT value FROM customer_contacts WHERE customer_id = ? AND kind = 'email' ORDER BY is_primary DESC LIMIT 1")
    .bind(row.customer_id)
    .first<{ value: string }>();
  const collectionTiming: CollectionTiming =
    row.collection_timing === 'before_service' ||
    row.collection_timing === 'on_billing_date' ||
    row.collection_timing === 'after_service'
      ? row.collection_timing
      : Number(row.charge_after_service) === 1
        ? 'after_service'
        : 'on_billing_date';
  return {
    id: String(row.id),
    agreementId: String(row.agreement_id),
    customerId: String(row.customer_id),
    customerName: [row.first_name, row.last_name].filter(Boolean).join(' ') || String(row.company_name ?? '') || 'Customer',
    customerEmail: email?.value ?? '',
    propertyId: row.property_id ? String(row.property_id) : null,
    propertyAddress: [row.line1, row.city, row.state, row.postal_code].filter(Boolean).join(', '),
    serviceCode: String(row.service_code),
    amountCents: Number(row.amount_cents),
    maxAmountCents: Number(row.max_amount_cents),
    chargeAfterService: Number(row.charge_after_service) === 1,
    authorizationKind: row.authorization_kind === 'recurring' ? 'recurring' : 'one_time',
    frequency: textValue(row.frequency) || null,
    collectionTiming,
    authorizationExpiresAt: textValue(row.expires_at) || null,
    recurringPlanId: textValue(row.recurring_plan_id) || null,
    firstChargeDate: textValue(row.first_charge_date) || null,
    status: String(row.status),
    termsVersion: String(row.terms_version),
    content: String(row.signed_content_text || ''),
    signedAt: row.signed_at ? String(row.signed_at) : null,
    expiresAt: row.token_expires_at ? String(row.token_expires_at) : null,
  };
}

export async function signPaymentAuthorization(
  db: D1Database,
  token: string,
  input: { signerName: string; consent: boolean },
  request: Request,
): Promise<{ authorizationId: string }> {
  if (!input.consent) throw new AdminAuthError(400, 'esign_consent_required');
  const signerName = input.signerName.trim().slice(0, 160);
  if (signerName.length < 2) throw new AdminAuthError(400, 'signer_name_required');
  const row = await db
    .prepare('SELECT * FROM payment_authorizations WHERE signing_token_hash = ? LIMIT 1')
    .bind(await hashToken(token))
    .first<Record<string, unknown>>();
  if (!row) throw new AdminAuthError(404, 'authorization_not_found');
  if (row.status !== 'pending_signature') throw new AdminAuthError(409, 'authorization_not_signable');
  if (row.token_expires_at && Date.parse(String(row.token_expires_at)) <= Date.now()) {
    throw new AdminAuthError(409, 'authorization_expired');
  }
  const ip = request.headers.get('CF-Connecting-IP') ?? '';
  const ua = request.headers.get('User-Agent') ?? '';
  const agreement = await db
    .prepare('SELECT signed_content_text, signed_content_sha256 FROM agreements WHERE id = ? LIMIT 1')
    .bind(row.agreement_id)
    .first<{ signed_content_text: string; signed_content_sha256: string }>();
  if (!agreement) throw new AdminAuthError(404, 'agreement_not_found');
  const signature = { type: 'typed', value: signerName, esignVersion: ESIGN_CONSENT_VERSION };
  const signedAt = new Date().toISOString();
  await db
    .prepare(
      `UPDATE agreements SET status = 'signed', signed_at = ?, signer_name = ?, signature_json = ?,
         signed_ip_hash = ?, signed_user_agent_hash = ?, sha256 = ? WHERE id = ?`,
    )
    .bind(
      signedAt,
      signerName,
      JSON.stringify(signature),
      ip ? await hashToken(ip) : null,
      ua ? await hashToken(ua) : null,
      agreement.signed_content_sha256,
      row.agreement_id,
    )
    .run();
  await db
    .prepare(
      `UPDATE payment_authorizations SET status = 'pending_card', signed_at = ?,
         signing_token_hash = NULL, token_expires_at = NULL, updated_at = ? WHERE id = ?`,
    )
    .bind(signedAt, signedAt, row.id)
    .run();
  await db
    .prepare(
      `INSERT INTO payment_method_consents (id, customer_id, version, accepted_at, ip_hash)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .bind(`consent_${crypto.randomUUID()}`, row.customer_id, ESIGN_CONSENT_VERSION, signedAt, ip ? await hashToken(ip) : null)
    .run();
  return { authorizationId: String(row.id) };
}

export async function listPaymentAuthorizations(
  db: D1Database,
  customerId: string,
): Promise<Array<Record<string, unknown>>> {
  const result = await db
    .prepare(
      `SELECT pa.*, a.signed_at, a.sha256, a.signature_json, a.signed_content_text
       FROM payment_authorizations pa JOIN agreements a ON a.id = pa.agreement_id
       WHERE pa.customer_id = ? ORDER BY pa.created_at DESC LIMIT 50`,
    )
    .bind(customerId)
    .all();
  return result.results ?? [];
}

export async function revokePaymentAuthorization(
  db: D1Database,
  actor: AdminActor,
  authorizationId: string,
  reason = '',
): Promise<{ id: string; status: string }> {
  if (!authorizationId) throw new AdminAuthError(400, 'authorization_required');
  const row = await db
    .prepare(
      `SELECT pa.id, pa.customer_id, pa.status, c.primary_branch_id
       FROM payment_authorizations pa JOIN customers c ON c.id = pa.customer_id
       WHERE pa.id = ? AND c.source <> 'financial_system' LIMIT 1`,
    )
    .bind(authorizationId)
    .first<{ id: string; status: string; primary_branch_id: string | null }>();
  if (!row) throw new AdminAuthError(404, 'authorization_not_found');
  if (actor.role !== 'owner') {
    if (!actor.branchId || row.primary_branch_id !== actor.branchId) {
      throw new AdminAuthError(403, 'forbidden');
    }
  }
  if (row.status === 'used') throw new AdminAuthError(409, 'authorization_already_used');
  if (row.status === 'revoked') return { id: row.id, status: 'revoked' };
  const now = new Date().toISOString();
  await db
    .prepare(
      `UPDATE payment_authorizations
       SET status = 'revoked', revoked_at = ?, revoked_by_admin_user_id = ?, updated_at = ?
       WHERE id = ?`,
    )
    .bind(now, actor.id, now, authorizationId)
    .run();
  await audit(db, {
    actorUserId: actor.id,
    action: 'payment_authorization.revoked',
    entityType: 'payment_authorization',
    entityId: authorizationId,
    detail: reason.slice(0, 300),
  });
  return { id: authorizationId, status: 'revoked' };
}
