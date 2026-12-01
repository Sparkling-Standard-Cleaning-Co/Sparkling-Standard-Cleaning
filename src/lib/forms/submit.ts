// Lead submission adapter (client-side).
//
// Honesty rules (directive §24, §84, §21):
//  - Success is shown ONLY after the provider (or our serverless relay)
//    confirms receipt. A request is a REQUEST — never "confirmed booking".
//  - If nothing is configured or the provider fails, the customer gets an
//    honest message and a direct contact path — never a fake success.
//  - The serverless relay (/api/lead) is preferred when the site is deployed
//    with its Cloudflare functions; a direct provider submission is the
//    static fallback. The public Web3Forms key is client-safe by design.

import { business } from '../../config/business';
import type { AnalyticsEventName } from '../analytics/events';
import { track } from '../analytics/events';
import type { FailureReason } from './failure-copy';
import { customerEmailProblem, normalizeCustomerEmail } from './contact-email.ts';
import { directFallbackFields } from './fallback-fields.ts';

export type SubmitOutcome =
  | { ok: true; via: 'relay' | 'provider'; verification?: LeadVerification; photoCount?: number; demo?: boolean }
  | { ok: false; reason: FailureReason };

/**
 * The server's verdict for a priced reservation. There is deliberately no
 * price here: the browser must never present an unverified price as accepted.
 */
export interface LeadVerification {
  status: 'verified' | 'preliminary' | 'mismatch' | 'unverifiable';
  travel_verified: boolean;
  travel_method: string;
  config_match: string;
}

function parseVerification(value: unknown): LeadVerification | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  const status = record.status;
  if (status !== 'verified' && status !== 'preliminary' && status !== 'mismatch' && status !== 'unverifiable') {
    return undefined;
  }
  return {
    status,
    travel_verified: record.travel_verified === true,
    travel_method: typeof record.travel_method === 'string' ? record.travel_method : 'none',
    config_match: typeof record.config_match === 'string' ? record.config_match : 'unknown',
  };
}

export function turnstileToken(): string | undefined {
  const input = document.querySelector<HTMLInputElement>('input[name="cf-turnstile-response"]');
  return input?.value || undefined;
}

/** True only when the build configured a Turnstile site key. */
function turnstileConfigured(): boolean {
  return (import.meta.env.PUBLIC_TURNSTILE_SITE_KEY ?? '') !== '';
}

/**
 * A Turnstile token is single-use and expires (~5 minutes). After any failed
 * attempt the widget is reset so the customer's retry receives a fresh token
 * instead of reusing a consumed/expired one.
 */
export function resetTurnstile(): void {
  try {
    const widget = (window as unknown as { turnstile?: { reset?: () => void } }).turnstile;
    widget?.reset?.();
  } catch {
    // Best effort — the retry path still works with a fresh page load.
  }
}

/**
 * Waits briefly for the Turnstile widget to produce a token before sending.
 * Never bypasses verification: when a site key is configured but no token
 * appears, the submission is reported as a verification failure so the
 * customer can retry with honest copy.
 */
export async function waitForTurnstileToken(timeoutMs = 10_000): Promise<string | undefined> {
  const existing = turnstileToken();
  if (existing) return existing;
  if (!turnstileConfigured()) return undefined;
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    const token = turnstileToken();
    if (token) return token;
  }
  return undefined;
}

/** Maps a relay error body/status to a distinct, actionable failure reason. */
function relayFailureReason(status: number, error: string): FailureReason {
  if (error === 'verification_failed') return 'verification_failed';
  if (error === 'email_required') return 'email_required';
  if (error === 'email_invalid') return 'email_invalid';
  if (error === 'deep_clean_required') return 'deep_clean_required';
  if (error === 'terms_required') return 'terms_required';
  if (error === 'terms_outdated') return 'terms_outdated';
  if (error === 'acceptance_storage_failed') return 'acceptance_storage_failed';
  if (error === 'online_booking_unavailable') return 'online_booking_unavailable';
  if (error === 'demo_session_expired') return 'demo_session_expired';
  if (error === 'spam_rejected' || status === 403) return 'spam_rejected';
  if (error === 'invalid_request' || status === 400 || status === 422) return 'invalid_request';
  return 'server_error';
}

/** Records a conversion honestly: fires now with consent, is replayed only
 *  once if the visitor later grants consent in the same session, and is
 *  dropped entirely after an explicit refusal. */
export function recordConversion<K extends AnalyticsEventName>(
  event: K,
  payload?: Record<string, unknown>,
): void {
  if (document.cookie.includes('ss_demo_hint=1')) return;
  const consent = window.pccConsent;
  if (!consent) return;
  if (consent.granted()) {
    track(event, payload as never);
    return;
  }
  if (consent.choice() === null) {
    try {
      const raw = window.sessionStorage.getItem('pcc-lead-receipt');
      const queued = raw ? (JSON.parse(raw) as Array<Record<string, unknown>>) : [];
      const list = Array.isArray(queued) ? queued : [];
      if (!list.some((item) => item.event === event)) {
        list.push({ event, ...(payload ?? {}) });
      }
      window.sessionStorage.setItem('pcc-lead-receipt', JSON.stringify(list));
    } catch {
      // Storage failure only loses the deferred event — never the submission.
    }
  }
}

/**
 * Direct-provider fallback: priced submissions are degraded to nonbinding
 * inquiries with explicitly unverified figures (see fallback-fields.ts).
 */

export async function submitLead(
  fields: Record<string, string>,
  subject: string,
): Promise<SubmitOutcome> {
  // The owner requires a customer email for every submission. Enforce it here
  // as well as in the relay/backend so the static provider fallback cannot
  // become a phone-only bypass.
  const emailProblem = customerEmailProblem(fields.email);
  if (emailProblem) return { ok: false, reason: emailProblem };
  fields.email = normalizeCustomerEmail(fields.email);

  // A configured Turnstile widget must produce a token first; submitting
  // without one would just be rejected by the server and confuse the customer.
  const token = await waitForTurnstileToken();
  if (turnstileConfigured() && !token) {
    resetTurnstile();
    return { ok: false, reason: 'verification_failed' };
  }
  const payload = { subject, fields, turnstileToken: token };

  // 1) Preferred path: serverless relay with server-side validation and
  //    authoritative quote verification for priced reservations.
  try {
    const response = await fetch(business.forms.serverSubmitPath, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(payload),
    });
    if (response.ok) {
      const data = (await response.json().catch(() => ({}))) as {
        verification?: unknown;
        photoCount?: unknown;
        demo?: unknown;
      };
      const verification = parseVerification(data.verification);
      const photoCount = typeof data.photoCount === 'number' && Number.isInteger(data.photoCount)
        ? data.photoCount
        : 0;
      return { ok: true, via: 'relay', photoCount, ...(verification ? { verification } : {}), ...(data.demo === true ? { demo: true } : {}) };
    }
    const data = (await response.json().catch(() => ({}))) as { error?: string };
    const error = typeof data.error === 'string' ? data.error : '';
    if (response.status === 503 && error === 'not_configured') {
      // The relay is deployed but its server key is not configured. It tells
      // the client to use the static fallback — do exactly that instead of
      // reporting a server error.
      // fall through to the direct provider path
    } else if ([404, 405, 501].includes(response.status)) {
      // The function is not deployed here; fall through to the direct provider.
    } else {
      // Distinguish real rejection causes so the customer gets honest,
      // actionable copy instead of a blanket "could not be verified".
      if (token) resetTurnstile();
      return { ok: false, reason: relayFailureReason(response.status, error) };
    }
  } catch {
    // Network failure → fall through to the direct provider.
    if (token) resetTurnstile();
  }

  // 2) Static fallback: direct provider submission with the public key. This
  //    path has no server to verify a quote, so a PRICED submission is
  //    degraded to a nonbinding estimate request: every quote-claim field is
  //    stripped, the client's figures are re-labeled as unverified, and the
  //    subject/request type can never read as a reservation. The browser
  //    price is NEVER presented as a validated quote (directive 4.0 §3A).
  if (!business.forms.web3formsAccessKey) {
    return { ok: false, reason: 'not_configured' };
  }
  const fallbackFields = directFallbackFields(fields);
  const fallbackSubject =
    fallbackFields === fields
      ? subject
      : subject.replace(/^reservation request/i, 'Estimate request (unverified price)');
  try {
    const response = await fetch(business.forms.web3formsEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        access_key: business.forms.web3formsAccessKey,
        subject: fallbackSubject,
        botcheck: '',
        ...fallbackFields,
        verification_path: 'direct_provider',
        verification_status: 'unverified_direct_submission',
        verification_note:
          'UNVERIFIED: submitted directly to the form provider -- no authoritative server verification was available for this estimate.',
        submitted_at_client: new Date().toISOString(),
      }),
    });
    const data = (await response.json().catch(() => ({}))) as { success?: boolean };
    if (response.ok && data.success === true) return { ok: true, via: 'provider' };
    return { ok: false, reason: 'provider_error' };
  } catch {
    return { ok: false, reason: 'network_error' };
  }
}
