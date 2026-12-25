import type { D1Database } from './d1.ts';
import type { AdminActor } from './operations.ts';
import { AdminAuthError, audit } from './operations.ts';
import { stripeGet } from './stripe-billing.ts';
import type { StripeBillingEnv } from './stripe-billing.ts';
import { customerStripeAssociation, isSavedMethodExpired } from './automatic-payments.ts';
import {
  effectiveSavedMethodStatus,
  loadScopedCustomer,
  type SavedMethodRow,
} from './payment-methods.ts';

export type ReconciliationCollectionTiming = 'before_service' | 'after_service' | 'on_billing_date';

export interface AuthorizationPlanOption {
  id: string;
  status: string;
  frequency: string;
  serviceCode: string;
  serviceLabel: string;
  ongoingPriceCents: number;
  propertyId: string | null;
  propertyAddress: string;
  startDate: string;
  nextVisitDate: string | null;
  firstChargeDate: string;
}

export interface RequirementEvidence {
  ok: boolean;
  expected: string;
  detected: string;
  excerpt: string;
}

export interface SignedAuthorizationEvaluation {
  ok: boolean;
  reasons: Array<{ code: string; field: string; message: string }>;
  detected: {
    customerName: string;
    propertyAddress: string;
    serviceLabel: string;
    frequency: string | null;
    maxAmountCents: number | null;
    collectionTiming: ReconciliationCollectionTiming | null;
    expiresAt: string | null;
    firstChargeDate: string | null;
  };
  requirements: {
    customer: RequirementEvidence;
    property: RequirementEvidence;
    service: RequirementEvidence;
    frequency: RequirementEvidence;
    maxAmount: RequirementEvidence;
    collectionTiming: RequirementEvidence;
    expiresAt: RequirementEvidence;
    firstChargeDate: RequirementEvidence;
  };
}

export interface SignedAuthorizationCandidate {
  signingRequestId: string;
  signatureId: string;
  templateId: string;
  title: string;
  category: string;
  version: string;
  signedAt: string;
  signerName: string;
  status: string;
  documentSha256: string;
  packetName: string;
  executedAt: string;
  executedSha256: string;
  authorizationKind: 'recurring' | 'one_time' | 'other';
  evaluation: SignedAuthorizationEvaluation;
}

export interface StripePaymentMethodCandidate {
  id: string;
  brand: string;
  last4: string;
  expMonth: number | null;
  expYear: number | null;
  billingName: string;
  expired: boolean;
  eligible: boolean;
  ineligibleReason: string;
  localSavedPaymentMethodId: string | null;
  localStatus: string;
}

const MONTHS: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function normalize(value: unknown): string {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function includesPhrase(documentNormalized: string, phrase: string): boolean {
  const normalized = normalize(phrase);
  if (!normalized) return false;
  return new RegExp(`(^|[^a-z0-9])${escapeRegExp(normalized)}([^a-z0-9]|$)`, 'i').test(
    documentNormalized,
  );
}

function excerptForLine(textValue: string, pattern: RegExp): string {
  for (const line of textValue.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed && pattern.test(trimmed)) return trimmed.slice(0, 400);
  }
  return '';
}

const DATE_TOKEN =
  /(?:\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})?)?|(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+\d{1,2},?\s+\d{4}|\d{1,2}\/\d{1,2}\/\d{4})/i;

function dateKeyFromToken(raw: string): string | null {
  const value = raw.trim();
  let match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (match) {
    const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
      return null;
    }
    return `${match[1]}-${match[2]}-${match[3]}`;
  }
  match = /^([A-Za-z]+)\.?\s+(\d{1,2}),?\s+(\d{4})$/.exec(value);
  if (match) {
    const month = MONTHS[String(match[1] ?? '').toLowerCase()];
    if (!month) return null;
    const day = Number(match[2]);
    const year = Number(match[3]);
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
      return null;
    }
    return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }
  match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value);
  if (match) {
    const month = Number(match[1]);
    const day = Number(match[2]);
    const year = Number(match[3]);
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
      return null;
    }
    return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }
  return null;
}

function expiryIsoFromToken(raw: string): string | null {
  const key = dateKeyFromToken(raw);
  if (!key) return null;
  if (/^\d{4}-\d{2}-\d{2}T/.test(raw.trim())) {
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed)) return new Date(parsed).toISOString();
  }
  return new Date(`${key}T23:59:59.999Z`).toISOString();
}

function expectedIsoDate(key: string): string {
  return new Date(`${key}T00:00:00.000Z`).toISOString();
}

function humanizeCode(code: string): string {
  return code.replace(/[-_]+/g, ' ').replace(/\b\w/g, (character) => character.toUpperCase()).trim();
}

function parsePricingSnapshot(raw: unknown): Record<string, unknown> {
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

function classifyPaymentAuthorization(
  title: string,
  category: string,
  content: string,
): 'recurring' | 'one_time' | 'other' {
  const label = normalize(`${title} ${category}`);
  if (!label.includes('payment authorization') && !label.includes('card authorization')) return 'other';
  if (
    label.includes('saved payment method') ||
    /does not authorize a recurring charge/i.test(content)
  ) {
    return 'one_time';
  }
  if (label.includes('recurring') || /recurring payment authorization/i.test(content)) return 'recurring';
  return 'other';
}

function detectFrequency(documentText: string): { value: string | null; excerpt: string } {
  const normalized = normalize(documentText);
  const found = new Set<string>();
  for (const match of normalized.matchAll(/\b(weekly|biweekly|monthly|every two weeks)\b/g)) {
    const value = match[1] === 'every two weeks' ? 'biweekly' : String(match[1] ?? '');
    if (value) found.add(value);
  }
  if (found.size !== 1) return { value: null, excerpt: '' };
  const value = [...found][0] ?? null;
  const excerpt = excerptForLine(documentText, /\b(?:weekly|biweekly|monthly|every two weeks)\b/i);
  return { value, excerpt };
}

function quantityToCents(raw: string): number | null {
  const parsed = Number(raw.replaceAll(',', ''));
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return Math.round(parsed * 100);
}

function detectMaxAmount(documentText: string): { value: number | null; excerpt: string } {
  const candidates: Array<{ cents: number; excerpt: string }> = [];
  const amountPattern = /\$\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/g;
  for (const match of documentText.matchAll(amountPattern)) {
    const index = match.index ?? 0;
    const end = index + match[0].length;
    const before = normalize(documentText.slice(Math.max(0, index - 120), index));
    const after = normalize(documentText.slice(end, end + 40));
    const maxBefore =
      /(?:up to|maximum|max|not to exceed|limit of|authorized up to|authorization limit)\s*(?:is|of|:)?\s*$/.test(
        before,
      ) ||
      /\b(?:maximum|max)\b[^.\n]{0,40}\b(?:is|of|:)\s*$/.test(before);
    const maxAfter = /^\s*(?:per charge|maximum|max\b)/.test(after);
    if (!maxBefore && !maxAfter) continue;
    const cents = quantityToCents(match[1] ?? '');
    if (cents === null) continue;
    const startLine = documentText.lastIndexOf('\n', index) + 1;
    const endLineRaw = documentText.indexOf('\n', end);
    const endLine = endLineRaw === -1 ? documentText.length : endLineRaw;
    candidates.push({ cents, excerpt: documentText.slice(startLine, endLine).trim().slice(0, 400) });
  }
  if (candidates.length === 0) return { value: null, excerpt: '' };
  const minimum = candidates.reduce((lowest, entry) => Math.min(lowest, entry.cents), candidates[0]!.cents);
  const chosen = candidates.find((entry) => entry.cents === minimum) ?? candidates[0]!;
  return { value: minimum, excerpt: chosen.excerpt };
}

function detectCollectionTiming(documentText: string): {
  value: ReconciliationCollectionTiming | null;
  excerpt: string;
  ambiguous: boolean;
} {
  const categories = new Map<ReconciliationCollectionTiming, string>();
  let sawAmbiguous = false;
  const sentences = documentText.split(/\r?\n|(?<=[.!?])\s+/);
  for (const raw of sentences) {
    const sentence = normalize(raw);
    if (!sentence) continue;
    if (!/\b(?:charge|charged|charges|collection|collect|collected)\b/.test(sentence)) continue;
    const matches = new Set<ReconciliationCollectionTiming>();
    if (
      /\b(?:before (?:the )?(?:scheduled )?(?:service|visit|cleaning)|before (?:the )?(?:cleaning|service|visit) (?:starts|begins)|in advance|prior to (?:the )?(?:service|visit|cleaning))\b/.test(
        sentence,
      )
    ) {
      matches.add('before_service');
    }
    if (
      /\b(?:after (?:the )?(?:(?:cleaning|service|visit) (?:is |has been )?)?completed|after (?:the )?(?:cleaning|service|visit)|after-service|upon completion|at completion)\b/.test(
        sentence,
      )
    ) {
      matches.add('after_service');
    }
    if (
      /\b(?:on (?:the |a )?(?:stated )?billing date|on (?:the )?invoice due date|on billing date)\b/.test(
        sentence,
      )
    ) {
      matches.add('on_billing_date');
    }
    if (matches.size === 0) continue;
    if (matches.size > 1) {
      sawAmbiguous = true;
      continue;
    }
    const only = [...matches][0]!;
    if (!categories.has(only)) categories.set(only, raw.trim().slice(0, 400));
  }
  if (categories.size === 1 && !sawAmbiguous) {
    const [value, excerpt] = [...categories.entries()][0]!;
    return { value, excerpt, ambiguous: false };
  }
  if (categories.size > 1 || sawAmbiguous) return { value: null, excerpt: '', ambiguous: true };
  return { value: null, excerpt: '', ambiguous: false };
}

function detectLabeledDate(
  documentText: string,
  label: RegExp,
): { raw: string; dateKey: string; excerpt: string } | null {
  for (const line of documentText.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || !label.test(trimmed)) continue;
    const match = DATE_TOKEN.exec(trimmed);
    if (!match) continue;
    const dateKey = dateKeyFromToken(match[0]);
    if (!dateKey) continue;
    return { raw: match[0], dateKey, excerpt: trimmed.slice(0, 400) };
  }
  return null;
}

export function evaluateSignedAuthorizationCoverage(input: {
  documentText: string;
  customer: Record<string, unknown>;
  property: Record<string, unknown> | null;
  plan: AuthorizationPlanOption;
  request: Record<string, unknown>;
  collectionTiming: ReconciliationCollectionTiming;
  now?: Date;
}): SignedAuthorizationEvaluation {
  const now = input.now ?? new Date();
  const documentText = String(input.documentText ?? '');
  const documentNormalized = normalize(documentText);
  const customerNames = [
    [input.customer.first_name, input.customer.last_name].filter(Boolean).join(' ').trim(),
    text(input.customer.company_name),
  ].filter((value) => value.length > 0);
  const matchedCustomer = customerNames.find((name) => includesPhrase(documentNormalized, name)) ?? '';
  const customerEvidence: RequirementEvidence = {
    ok: Boolean(matchedCustomer),
    expected: customerNames.join(' / ') || 'Customer name',
    detected: matchedCustomer,
    excerpt: matchedCustomer
      ? excerptForLine(documentText, new RegExp(escapeRegExp(matchedCustomer), 'i'))
      : '',
  };

  const property = input.property;
  const line1 = text(property?.line1);
  const city = text(property?.city);
  const postal = text(property?.postal_code);
  const propertyPresent =
    Boolean(line1) &&
    includesPhrase(documentNormalized, line1) &&
    ((Boolean(city) && includesPhrase(documentNormalized, city)) ||
      (Boolean(postal) && includesPhrase(documentNormalized, postal)));
  const propertyEvidence: RequirementEvidence = {
    ok: propertyPresent,
    expected: input.plan.propertyAddress,
    detected: propertyPresent ? input.plan.propertyAddress : '',
    excerpt: propertyPresent
      ? excerptForLine(documentText, new RegExp(escapeRegExp(line1), 'i'))
      : '',
  };

  const pricing = parsePricingSnapshot(input.request.pricing_snapshot_json);
  const serviceCandidates = [
    input.plan.serviceLabel,
    text(pricing.serviceLabel),
    humanizeCode(text(pricing.serviceCode)),
    humanizeCode(input.plan.serviceCode),
  ].filter((value) => value.length > 0);
  const matchedService =
    serviceCandidates.find((label) => includesPhrase(documentNormalized, label)) ?? '';
  const serviceEvidence: RequirementEvidence = {
    ok: Boolean(matchedService),
    expected: input.plan.serviceLabel,
    detected: matchedService,
    excerpt: matchedService
      ? excerptForLine(documentText, new RegExp(escapeRegExp(matchedService), 'i'))
      : '',
  };

  const frequency = detectFrequency(documentText);
  const frequencyEvidence: RequirementEvidence = {
    ok: frequency.value === input.plan.frequency,
    expected: input.plan.frequency,
    detected: frequency.value ?? '',
    excerpt: frequency.excerpt,
  };

  const maxAmount = detectMaxAmount(documentText);
  const maxAmountEvidence: RequirementEvidence = {
    ok: maxAmount.value !== null && maxAmount.value >= input.plan.ongoingPriceCents,
    expected: `At least $${(input.plan.ongoingPriceCents / 100).toFixed(2)} per charge`,
    detected:
      maxAmount.value === null ? '' : `$${(maxAmount.value / 100).toFixed(2)} per charge maximum`,
    excerpt: maxAmount.excerpt,
  };

  const timing = detectCollectionTiming(documentText);
  const timingEvidence: RequirementEvidence = {
    ok: timing.value === input.collectionTiming,
    expected:
      input.collectionTiming === 'before_service'
        ? 'Before service'
        : input.collectionTiming === 'on_billing_date'
          ? 'On billing date'
          : 'After service completed',
    detected: timing.value ?? (timing.ambiguous ? 'Ambiguous / lists multiple timings' : ''),
    excerpt: timing.excerpt,
  };

  const expiry = detectLabeledDate(
    documentText,
    /\b(?:expir(?:es|ation|y)|valid (?:through|until)|authorization period)\b/i,
  );
  const expiryDate = expiry ? dateKeyFromToken(expiry.raw) : null;
  const expiryIso = expiry ? expiryIsoFromToken(expiry.raw) : null;
  const expiryFuture = expiryIso ? Date.parse(expiryIso) > now.getTime() : false;
  const expiryCoversFirstVisit = expiryDate ? expiryDate >= input.plan.firstChargeDate : false;
  const expiryEvidence: RequirementEvidence = {
    ok: Boolean(expiryIso && expiryFuture && expiryCoversFirstVisit),
    expected: `A future expiration on or after ${input.plan.firstChargeDate}`,
    detected: expiryIso ?? '',
    excerpt: expiry?.excerpt ?? '',
  };

  const firstCharge = detectLabeledDate(
    documentText,
    /\b(?:first (?:eligible )?charge(?: date)?|first billing date|initial charge date)\b/i,
  );
  const firstChargeEvidence: RequirementEvidence = {
    ok: Boolean(firstCharge && firstCharge.dateKey <= input.plan.firstChargeDate),
    expected: `Earliest eligible charge date no later than ${input.plan.firstChargeDate}`,
    detected: firstCharge ? expectedIsoDate(firstCharge.dateKey) : '',
    excerpt: firstCharge?.excerpt ?? '',
  };

  const reasons: SignedAuthorizationEvaluation['reasons'] = [];
  const fail = (field: keyof SignedAuthorizationEvaluation['requirements'], code: string, message: string) => {
    reasons.push({ code, field, message });
  };
  if (!customerEvidence.ok) {
    fail('customer', 'customer_not_stated', 'The signed authorization does not explicitly state the customer name.');
  }
  if (!propertyEvidence.ok) {
    fail(
      'property',
      'property_not_stated',
      'The signed authorization does not explicitly state the covered property address.',
    );
  }
  if (!serviceEvidence.ok) {
    fail(
      'service',
      'service_not_stated',
      'The signed authorization does not explicitly state the covered recurring service.',
    );
  }
  if (!frequencyEvidence.ok) {
    fail(
      'frequency',
      'frequency_missing_or_mismatch',
      frequency.value
        ? `The signed authorization states ${frequency.value}, not the current ${input.plan.frequency} frequency.`
        : 'The signed authorization does not state a clear recurring frequency.',
    );
  }
  if (!maxAmountEvidence.ok) {
    fail(
      'maxAmount',
      maxAmount.value === null ? 'maximum_missing' : 'maximum_below_expected',
      maxAmount.value === null
        ? 'The signed authorization does not state an explicit per-charge maximum.'
        : `The signed maximum $${(maxAmount.value / 100).toFixed(2)} does not cover the current $${(input.plan.ongoingPriceCents / 100).toFixed(2)} per-visit amount.`,
    );
  }
  if (!timingEvidence.ok) {
    fail(
      'collectionTiming',
      timing.value ? 'collection_timing_mismatch' : 'collection_timing_missing',
      timing.value
        ? 'The signed collection timing does not match the proposed collection timing.'
        : 'The signed authorization does not state an unambiguous collection timing.',
    );
  }
  if (!expiryEvidence.ok) {
    fail(
      'expiresAt',
      expiryDate ? 'expiration_not_valid' : 'expiration_missing',
      expiryDate
        ? 'The signed authorization expiration is not valid for the proposed first charge date.'
        : 'The signed authorization does not state an explicit expiration or authorization period.',
    );
  }
  if (!firstChargeEvidence.ok) {
    fail(
      'firstChargeDate',
      firstCharge ? 'first_charge_after_proposed_date' : 'first_charge_date_missing',
      firstCharge
        ? 'The signed first eligible charge date is later than the proposed first charge date.'
        : 'The signed authorization does not state an explicit first eligible charge date.',
    );
  }

  const requirements = {
    customer: customerEvidence,
    property: propertyEvidence,
    service: serviceEvidence,
    frequency: frequencyEvidence,
    maxAmount: maxAmountEvidence,
    collectionTiming: timingEvidence,
    expiresAt: expiryEvidence,
    firstChargeDate: firstChargeEvidence,
  };
  return {
    ok: Object.values(requirements).every((requirement) => requirement.ok),
    reasons,
    detected: {
      customerName: customerEvidence.detected,
      propertyAddress: propertyEvidence.detected,
      serviceLabel: serviceEvidence.detected,
      frequency: frequency.value,
      maxAmountCents: maxAmount.value,
      collectionTiming: timing.value,
      expiresAt: expiryIso,
      firstChargeDate: firstCharge ? expectedIsoDate(firstCharge.dateKey) : null,
    },
    requirements,
  };
}

function planFromRow(row: Record<string, unknown>): AuthorizationPlanOption {
  const propertyAddress = [row.line1, row.line2, row.city, row.state, row.postal_code]
    .map(text)
    .filter(Boolean)
    .join(', ');
  const startDate = text(row.start_date).slice(0, 10);
  const nextVisitDate = text(row.next_visit_date).slice(0, 10) || null;
  return {
    id: text(row.id),
    status: text(row.status),
    frequency: text(row.frequency),
    serviceCode: text(row.service_code) || 'residential-cleaning',
    serviceLabel: humanizeCode(text(row.service_code) || 'residential-cleaning'),
    ongoingPriceCents: Math.max(0, Math.round(Number(row.ongoing_price_cents) || 0)),
    propertyId: text(row.property_id) || null,
    propertyAddress,
    startDate,
    nextVisitDate,
    firstChargeDate: nextVisitDate || startDate,
  };
}

async function loadPlans(db: D1Database, customerId: string): Promise<AuthorizationPlanOption[]> {
  const rows = await db
    .prepare(
      `SELECT r.id, r.status, r.frequency, r.service_code, r.ongoing_price_cents,
              r.property_id, r.start_date, r.next_visit_date,
              p.line1, p.line2, p.city, p.state, p.postal_code
       FROM recurring_plans r
       JOIN properties p ON p.id = r.property_id AND p.customer_id = r.customer_id
       WHERE r.customer_id = ? AND r.status IN ('active', 'paused')
       ORDER BY CASE WHEN r.status = 'active' THEN 0 ELSE 1 END, r.updated_at DESC, r.id`,
    )
    .bind(customerId)
    .all<Record<string, unknown>>();
  return (rows.results ?? []).map(planFromRow);
}

async function loadPlan(
  db: D1Database,
  customerId: string,
  planId: string,
): Promise<{ plan: AuthorizationPlanOption; property: Record<string, unknown> | null } | null> {
  const row = await db
    .prepare(
      `SELECT r.id, r.status, r.frequency, r.service_code, r.ongoing_price_cents,
              r.property_id, r.start_date, r.next_visit_date,
              p.line1, p.line2, p.city, p.state, p.postal_code
       FROM recurring_plans r
       JOIN properties p ON p.id = r.property_id AND p.customer_id = r.customer_id
       WHERE r.id = ? AND r.customer_id = ? LIMIT 1`,
    )
    .bind(planId, customerId)
    .first<Record<string, unknown>>();
  if (!row) return null;
  const property = await db
    .prepare('SELECT id, line1, line2, city, state, postal_code FROM properties WHERE id = ? LIMIT 1')
    .bind(text(row.property_id))
    .first<Record<string, unknown>>();
  return { plan: planFromRow(row), property };
}

async function loadCustomer(db: D1Database, customerId: string): Promise<Record<string, unknown>> {
  const customer = await db
    .prepare(
      `SELECT id, first_name, last_name, company_name, primary_branch_id, stripe_customer_id,
              status, source
       FROM customers WHERE id = ? LIMIT 1`,
    )
    .bind(customerId)
    .first<Record<string, unknown>>();
  if (!customer) throw new AdminAuthError(404, 'customer_not_found');
  return customer;
}

async function loadCandidateRows(
  db: D1Database,
  customerId: string,
): Promise<Array<Record<string, unknown>>> {
  const rows = await db
    .prepare(
      `SELECT sr.id AS signing_request_id, sr.packet_name, sr.bundle_code, sr.status AS request_status,
              sr.executed_at, sr.executed_sha256, sr.pricing_snapshot_json,
              s.id AS signature_id, s.template_id, s.template_version, s.signed_at,
              s.status AS signature_status, s.signer_name, s.document_sha256, s.signed_content_text,
              s.attempt, s.r2_key, s.signature_json, s.signer_email, s.signed_ip_hash,
              s.signed_user_agent_hash, s.consent_version,
              COALESCE(t.title, 'Document') AS title, COALESCE(t.category, '') AS category
       FROM signing_requests sr
       JOIN document_signatures s ON s.signing_request_id = sr.id
       LEFT JOIN document_templates t ON t.id = s.template_id
       WHERE sr.customer_id = ? AND sr.status = 'signed' AND sr.executed_at IS NOT NULL
         AND s.status IN ('signed', 'verified', 'awaiting_verification')
       ORDER BY sr.executed_at DESC, sr.id, s.template_id, s.attempt DESC, s.signed_at DESC`,
    )
    .bind(customerId)
    .all<Record<string, unknown>>();
  const deduped: Array<Record<string, unknown>> = [];
  const seen = new Set<string>();
  for (const row of rows.results ?? []) {
    const key = `${text(row.signing_request_id)}:${text(row.template_id)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(row);
  }
  return deduped;
}

export async function reviewSignedAuthorizations(
  db: D1Database,
  customerId: string,
  input: { planId?: string; collectionTiming?: string } = {},
): Promise<{
  customerId: string;
  plans: AuthorizationPlanOption[];
  selectedPlanId: string | null;
  collectionTiming: ReconciliationCollectionTiming;
  paymentMethods: Array<{ id: string; brand: string; last4: string; label: string }>;
  candidates: SignedAuthorizationCandidate[];
}> {
  const customer = await loadCustomer(db, customerId);
  const plans = await loadPlans(db, customerId);
  const methodRows = await db
    .prepare(
      `SELECT id, brand, last4 FROM saved_payment_methods
       WHERE customer_id = ? AND status = 'active'
       ORDER BY is_default DESC, created_at DESC LIMIT 20`,
    )
    .bind(customerId)
    .all<{ id: string; brand: string; last4: string }>()
    .catch(() => ({ results: [] as Array<{ id: string; brand: string; last4: string }> }));
  const paymentMethods = (methodRows.results ?? []).map((row) => ({
    id: text(row.id),
    brand: text(row.brand),
    last4: text(row.last4),
    label: `${text(row.brand) || 'Card'} ending ${text(row.last4)}`,
  }));
  const collectionTiming: ReconciliationCollectionTiming =
    input.collectionTiming === 'before_service' ||
    input.collectionTiming === 'on_billing_date' ||
    input.collectionTiming === 'after_service'
      ? input.collectionTiming
      : 'after_service';
  const selectedPlan =
    plans.find((plan) => plan.id === (input.planId ?? '')) ??
    plans.find((plan) => plan.status === 'active') ??
    plans[0] ??
    null;
  const selectedPlanId = selectedPlan?.id ?? null;
  const rows = await loadCandidateRows(db, customerId);
  let property: Record<string, unknown> | null = null;
  if (selectedPlan?.propertyId) {
    property = await db
      .prepare('SELECT id, line1, line2, city, state, postal_code FROM properties WHERE id = ? LIMIT 1')
      .bind(selectedPlan.propertyId)
      .first<Record<string, unknown>>();
  }
  const emptyEvaluation = (): SignedAuthorizationEvaluation => {
    const missing = (expected: string): RequirementEvidence => ({
      ok: false,
      expected,
      detected: '',
      excerpt: '',
    });
    return {
      ok: false,
      reasons: [
        {
          code: 'plan_required',
          field: 'plan',
          message: 'An active recurring plan is required to evaluate a recurring payment authorization.',
        },
      ],
      detected: {
        customerName: '',
        propertyAddress: '',
        serviceLabel: '',
        frequency: null,
        maxAmountCents: null,
        collectionTiming: null,
        expiresAt: null,
        firstChargeDate: null,
      },
      requirements: {
        customer: missing('Customer name'),
        property: missing('Property address'),
        service: missing('Covered service'),
        frequency: missing('Recurring frequency'),
        maxAmount: missing('Per-charge maximum'),
        collectionTiming: missing('Collection timing'),
        expiresAt: missing('Expiration'),
        firstChargeDate: missing('First eligible charge date'),
      },
    };
  };
  const candidates: SignedAuthorizationCandidate[] = rows.map((row) => {
    const title = text(row.title);
    const category = text(row.category);
    const content = text(row.signed_content_text);
    const authorizationKind = classifyPaymentAuthorization(title, category, content);
    let evaluation: SignedAuthorizationEvaluation;
    if (authorizationKind !== 'recurring') {
      evaluation = emptyEvaluation();
      evaluation.reasons = [
        {
          code:
            authorizationKind === 'one_time'
              ? 'one_time_authorization_only'
              : 'not_a_payment_authorization',
          field: 'document',
          message:
            authorizationKind === 'one_time'
              ? 'This is a one-time after-service authorization and does not cover recurring automatic payments.'
              : 'This executed document is not a payment authorization.',
        },
      ];
    } else if (!selectedPlan) {
      evaluation = emptyEvaluation();
    } else {
      evaluation = evaluateSignedAuthorizationCoverage({
        documentText: content,
        customer,
        property,
        plan: selectedPlan,
        request: row,
        collectionTiming,
      });
    }
    return {
      signingRequestId: text(row.signing_request_id),
      signatureId: text(row.signature_id),
      templateId: text(row.template_id),
      title,
      category,
      version: text(row.template_version),
      signedAt: text(row.signed_at),
      signerName: text(row.signer_name),
      status: text(row.signature_status),
      documentSha256: text(row.document_sha256),
      packetName: text(row.packet_name) || text(row.bundle_code) || 'Executed packet',
      executedAt: text(row.executed_at),
      executedSha256: text(row.executed_sha256),
      authorizationKind,
      evaluation,
    };
  });
  return {
    customerId,
    plans,
    selectedPlanId,
    collectionTiming,
    paymentMethods,
    candidates,
  };
}

export async function linkSignedAuthorization(
  db: D1Database,
  actor: AdminActor,
  input: {
    customerId: string;
    signingRequestId: string;
    signatureId: string;
    planId: string;
    collectionTiming?: string;
    savedPaymentMethodId?: string;
  },
): Promise<
  | { ok: true; authorizationId: string; agreementId: string; status: string; evaluation: SignedAuthorizationEvaluation }
  | { ok: false; error: string; evaluation: SignedAuthorizationEvaluation; existingAuthorizationId?: string }
> {
  await loadScopedCustomer(db, actor, input.customerId);
  const collectionTiming: ReconciliationCollectionTiming =
    input.collectionTiming === 'before_service' ||
    input.collectionTiming === 'on_billing_date' ||
    input.collectionTiming === 'after_service'
      ? input.collectionTiming
      : 'after_service';
  const customer = await loadCustomer(db, input.customerId);
  const loaded = await loadPlan(db, input.customerId, input.planId);
  if (!loaded) throw new AdminAuthError(404, 'recurring_plan_not_found');
  const { plan, property } = loaded;
  if (plan.status !== 'active') throw new AdminAuthError(409, 'recurring_plan_not_active');
  const signatureRow = await db
    .prepare(
      `SELECT sr.id AS signing_request_id, sr.packet_name, sr.bundle_code, sr.status AS request_status,
              sr.executed_at, sr.executed_sha256, sr.pricing_snapshot_json,
              s.id AS signature_id, s.template_id, s.template_version, s.signed_at,
              s.status AS signature_status, s.signer_name, s.signer_email, s.document_sha256,
              s.signed_content_text, s.r2_key, s.signature_json, s.signed_ip_hash,
              s.signed_user_agent_hash, s.consent_version,
              COALESCE(t.title, 'Document') AS title, COALESCE(t.category, '') AS category
       FROM signing_requests sr
       JOIN document_signatures s ON s.signing_request_id = sr.id
       LEFT JOIN document_templates t ON t.id = s.template_id
       WHERE sr.id = ? AND s.id = ? AND sr.customer_id = ? AND sr.status = 'signed'
       LIMIT 1`,
    )
    .bind(input.signingRequestId, input.signatureId, input.customerId)
    .first<Record<string, unknown>>();
  if (!signatureRow) throw new AdminAuthError(404, 'signed_authorization_not_found');
  const existing = await db
    .prepare(
      `SELECT id, status FROM payment_authorizations
       WHERE customer_id = ? AND source_signature_id = ? AND status <> 'revoked'
       ORDER BY created_at DESC LIMIT 1`,
    )
    .bind(input.customerId, input.signatureId)
    .first<{ id: string; status: string }>();
  const title = text(signatureRow.title);
  const category = text(signatureRow.category);
  const content = String(signatureRow.signed_content_text ?? '');
  const authorizationKind = classifyPaymentAuthorization(title, category, content);
  if (authorizationKind !== 'recurring') {
    const evaluation = emptyEvaluationForReason(
      authorizationKind === 'one_time' ? 'one_time_authorization_only' : 'not_a_payment_authorization',
      authorizationKind === 'one_time'
        ? 'This is a one-time after-service authorization and does not cover recurring automatic payments.'
        : 'This executed document is not a payment authorization.',
    );
    return { ok: false, error: 'signed_authorization_not_recurring', evaluation };
  }
  const evaluation = evaluateSignedAuthorizationCoverage({
    documentText: content,
    customer,
    property,
    plan,
    request: signatureRow,
    collectionTiming,
  });
  if (existing) {
    return {
      ok: false,
      error: 'signed_authorization_already_linked',
      existingAuthorizationId: existing.id,
      evaluation,
    };
  }
  if (!evaluation.ok) {
    return { ok: false, error: 'signed_authorization_insufficient', evaluation };
  }

  const savedMethodId = text(input.savedPaymentMethodId);
  if (savedMethodId) {
    const method = await db
      .prepare('SELECT * FROM saved_payment_methods WHERE id = ? AND customer_id = ? LIMIT 1')
      .bind(savedMethodId, input.customerId)
      .first<SavedMethodRow>();
    if (!method) throw new AdminAuthError(404, 'payment_method_not_found');
    const customerStripeId = await customerStripeAssociation(db, input.customerId);
    const methodStatus = effectiveSavedMethodStatus(method, customerStripeId);
    if (methodStatus !== 'active') {
      throw new AdminAuthError(
        409,
        methodStatus === 'expired'
          ? 'payment_method_expired'
          : methodStatus === 'revoked'
            ? 'payment_method_removed'
            : 'payment_method_unavailable',
      );
    }
  }

  const now = new Date().toISOString();
  const agreementId = `agreement_${crypto.randomUUID()}`;
  const authorizationId = `payauth_${crypto.randomUUID()}`;
  const signerName = text(signatureRow.signer_name) || 'Customer';
  const signerEmail = text(signatureRow.signer_email);
  const titleText = title || 'Recurring Payment Authorization';
  const sourceMetadata = {
    reconciledFromExecutedDocument: true,
    sourceSigningRequestId: input.signingRequestId,
    sourceSignatureId: input.signatureId,
    sourceTemplateId: text(signatureRow.template_id),
    sourceTemplateVersion: text(signatureRow.template_version),
    sourceSignedAt: text(signatureRow.signed_at),
    sourceExecutedAt: text(signatureRow.executed_at),
    sourceExecutedSha256: text(signatureRow.executed_sha256),
    sourceDocumentSha256: text(signatureRow.document_sha256),
    reconciledByAdminUserId: actor.id,
    reconciledAt: now,
  };
  const evidence = {
    source: sourceMetadata,
    selectedPlan: plan,
    collectionTiming,
    coverage: evaluation,
  };
  await db
    .prepare(
      `INSERT INTO agreements
       (id, customer_id, appointment_id, template_version, status, signed_at, signed_r2_key, sha256,
        created_at, document_id, document_title, service_code, property_id, signer_name, signer_email,
        signature_json, signed_content_sha256, signed_ip_hash, signed_user_agent_hash, metadata_json,
        signed_content_text)
       VALUES (?, ?, NULL, ?, 'signed', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      agreementId,
      input.customerId,
      text(signatureRow.template_version),
      text(signatureRow.signed_at),
      text(signatureRow.r2_key),
      text(signatureRow.document_sha256),
      now,
      text(signatureRow.template_id),
      titleText,
      plan.serviceCode,
      plan.propertyId,
      signerName,
      signerEmail,
      text(signatureRow.signature_json) || '{}',
      text(signatureRow.document_sha256),
      text(signatureRow.signed_ip_hash) || null,
      text(signatureRow.signed_user_agent_hash) || null,
      JSON.stringify(sourceMetadata),
      content,
    )
    .run();
  const status = savedMethodId ? 'active' : 'pending_card';
  const detected = evaluation.detected;
  if (!detected.expiresAt) {
    throw new AdminAuthError(409, 'signed_authorization_insufficient');
  }
  await db
    .prepare(
      `INSERT INTO payment_authorizations
       (id, agreement_id, customer_id, property_id, service_code, saved_payment_method_id,
        amount_cents, max_amount_cents, charge_after_service, terms_version, status,
        signing_token_hash, token_expires_at, signed_at, created_by_admin_user_id,
        authorization_kind, frequency, collection_timing, expires_at, recurring_plan_id,
        first_charge_date, source_signing_request_id, source_signature_id,
        source_document_sha256, reconciled_by_admin_user_id, reconciled_at,
        reconciliation_evidence_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, 'recurring', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      authorizationId,
      agreementId,
      input.customerId,
      plan.propertyId,
      plan.serviceCode,
      savedMethodId || null,
      plan.ongoingPriceCents,
      detected.maxAmountCents ?? plan.ongoingPriceCents,
      collectionTiming === 'after_service' ? 1 : 0,
      text(signatureRow.template_version) || 'reconciled-executed-document',
      status,
      text(signatureRow.signed_at),
      actor.id,
      plan.frequency,
      collectionTiming,
      detected.expiresAt,
      plan.id,
      detected.firstChargeDate ? detected.firstChargeDate.slice(0, 10) : null,
      input.signingRequestId,
      input.signatureId,
      text(signatureRow.document_sha256),
      actor.id,
      now,
      JSON.stringify(evidence),
    )
    .run();
  await audit(db, {
    actorUserId: actor.id,
    action: 'payment_authorization.reconciled',
    entityType: 'payment_authorization',
    entityId: authorizationId,
    detail: `${input.signingRequestId}:${input.signatureId}:${plan.id}:${savedMethodId ? 'card_linked' : 'awaiting_card'}`,
  });
  return { ok: true, authorizationId, agreementId, status, evaluation };
}

function emptyEvaluationForReason(code: string, message: string): SignedAuthorizationEvaluation {
  const missing = (expected: string): RequirementEvidence => ({
    ok: false,
    expected,
    detected: '',
    excerpt: '',
  });
  return {
    ok: false,
    reasons: [{ code, field: 'document', message }],
    detected: {
      customerName: '',
      propertyAddress: '',
      serviceLabel: '',
      frequency: null,
      maxAmountCents: null,
      collectionTiming: null,
      expiresAt: null,
      firstChargeDate: null,
    },
    requirements: {
      customer: missing('Customer name'),
      property: missing('Property address'),
      service: missing('Covered service'),
      frequency: missing('Recurring frequency'),
      maxAmount: missing('Per-charge maximum'),
      collectionTiming: missing('Collection timing'),
      expiresAt: missing('Expiration'),
      firstChargeDate: missing('First eligible charge date'),
    },
  };
}

export async function inspectStripeCustomerPaymentMethods(
  db: D1Database,
  actor: AdminActor,
  customerId: string,
  env: StripeBillingEnv,
): Promise<Record<string, unknown>> {
  await loadScopedCustomer(db, actor, customerId);
  const stripeCustomerId = await customerStripeAssociation(db, customerId);
  const localPayments = await db
    .prepare(
      `SELECT id, status, amount_cents, service_cents, tip_cents, invoice_id, received_at,
              stripe_payment_intent_id
       FROM payments WHERE customer_id = ? AND provider = 'stripe'
       ORDER BY COALESCE(received_at, created_at) DESC LIMIT 20`,
    )
    .bind(customerId)
    .all<Record<string, unknown>>()
    .catch(() => ({ results: [] as Array<Record<string, unknown>> }));
  const base = {
    customerId,
    stripeCustomerId: stripeCustomerId || null,
    stripeConfigured: Boolean(env.STRIPE_SECRET_KEY?.trim()),
    localSavedMethods: [] as SavedMethodRow[],
    previousSuccessfulPayments: (localPayments.results ?? [])
      .filter((row) => text(row.status) === 'succeeded')
      .map((row) => ({
        id: text(row.id),
        status: text(row.status),
        amountCents: Math.max(0, Number(row.amount_cents) || 0),
        serviceCents: Math.max(0, Number(row.service_cents) || 0),
        tipCents: Math.max(0, Number(row.tip_cents) || 0),
        invoiceId: text(row.invoice_id) || null,
        receivedAt: text(row.received_at) || null,
        stripePaymentIntentId: text(row.stripe_payment_intent_id) || null,
      })),
  };
  const savedRows = await db
    .prepare(
      `SELECT * FROM saved_payment_methods WHERE customer_id = ?
       ORDER BY is_default DESC, created_at DESC LIMIT 100`,
    )
    .bind(customerId)
    .all<SavedMethodRow>()
    .catch(() => ({ results: [] as SavedMethodRow[] }));
  base.localSavedMethods = savedRows.results ?? [];
  if (!base.stripeConfigured) {
    return {
      ...base,
      checkStatus: 'unavailable',
      error: 'stripe_not_configured',
      associationMatched: false,
      methods: [],
    };
  }
  if (!stripeCustomerId) {
    return {
      ...base,
      checkStatus: 'not_linked',
      error: 'stripe_customer_missing',
      associationMatched: false,
      methods: [],
    };
  }
  let stripeCustomer: Record<string, unknown>;
  try {
    stripeCustomer = await stripeGet(env, `customers/${encodeURIComponent(stripeCustomerId)}`);
  } catch (error) {
    return {
      ...base,
      checkStatus: 'failed',
      error: error instanceof AdminAuthError ? error.code : 'stripe_lookup_failed',
      associationMatched: false,
      methods: [],
    };
  }
  if (text(stripeCustomer.id) !== stripeCustomerId || stripeCustomer.deleted === true) {
    return {
      ...base,
      checkStatus: 'failed',
      error: 'stripe_customer_mismatch',
      associationMatched: false,
      methods: [],
    };
  }
  let methodList: Array<Record<string, unknown>> = [];
  try {
    const result = await stripeGet(
      env,
      `payment_methods?customer=${encodeURIComponent(stripeCustomerId)}&type=card&limit=100`,
    );
    methodList = Array.isArray(result.data) ? (result.data as Array<Record<string, unknown>>) : [];
  } catch (error) {
    return {
      ...base,
      checkStatus: 'failed',
      error: error instanceof AdminAuthError ? error.code : 'stripe_lookup_failed',
      associationMatched: true,
      methods: [],
    };
  }
  const now = new Date();
  const methods: StripePaymentMethodCandidate[] = [];
  for (const row of methodList) {
    const id = text(row.id);
    const type = text(row.type);
    const card = row.card && typeof row.card === 'object' ? (row.card as Record<string, unknown>) : {};
    const expMonth = Number(card.exp_month) || null;
    const expYear = Number(card.exp_year) || null;
    const expired = isSavedMethodExpired(expMonth, expYear, now);
    const billing = row.billing_details && typeof row.billing_details === 'object'
      ? (row.billing_details as Record<string, unknown>)
      : {};
    const linked = base.localSavedMethods.find(
      (entry) => text(entry.stripe_payment_method_id) === id,
    );
    let ineligibleReason = '';
    if (!id) ineligibleReason = 'missing_identifier';
    else if (type !== 'card' || !card.brand || !card.last4) ineligibleReason = 'not_a_card';
    else if (text(row.customer) !== stripeCustomerId) ineligibleReason = 'customer_mismatch';
    else if (expired) ineligibleReason = 'expired';
    if (!ineligibleReason && linked && text(linked.customer_id) !== customerId) {
      ineligibleReason = 'linked_to_another_customer';
    }
    if (!ineligibleReason && linked && text(linked.status) === 'revoked') {
      ineligibleReason = 'removed_locally';
    }
    methods.push({
      id,
      brand: text(card.brand),
      last4: text(card.last4),
      expMonth,
      expYear,
      billingName: text(billing.name),
      expired,
      eligible: !ineligibleReason,
      ineligibleReason,
      localSavedPaymentMethodId: linked ? text(linked.id) : null,
      localStatus: linked ? effectiveSavedMethodStatus(linked, stripeCustomerId, now) : 'not_recorded',
    });
  }
  let stripePaymentIntentSummary: Array<Record<string, unknown>> = [];
  try {
    const intentResult = await stripeGet(
      env,
      `payment_intents?customer=${encodeURIComponent(stripeCustomerId)}&limit=20`,
    );
    if (Array.isArray(intentResult.data)) {
      const savedIds = new Set(methods.map((method) => method.id));
      stripePaymentIntentSummary = (intentResult.data as Array<Record<string, unknown>>).map((intent) => {
        const charges = intent.charges && typeof intent.charges === 'object'
          ? (intent.charges as { data?: Array<Record<string, unknown>> }).data ?? []
          : [];
        const firstCharge = charges[0] ?? {};
        const details = firstCharge.payment_method_details && typeof firstCharge.payment_method_details === 'object'
          ? (firstCharge.payment_method_details as Record<string, unknown>)
          : {};
        const card = details.card && typeof details.card === 'object'
          ? (details.card as Record<string, unknown>)
          : {};
        const pmId =
          typeof intent.payment_method === 'string'
            ? intent.payment_method
            : text((intent.payment_method as Record<string, unknown> | undefined)?.id);
        return {
          id: text(intent.id),
          status: text(intent.status),
          amount: Number(intent.amount) || 0,
          currency: text(intent.currency),
          paymentMethodId: pmId || null,
          brand: text(card.brand),
          last4: text(card.last4),
          attachedAsSavedMethod: Boolean(pmId && savedIds.has(pmId)),
          created: Number(intent.created) || null,
        };
      });
    }
  } catch {
    stripePaymentIntentSummary = [];
  }
  return {
    ...base,
    checkStatus: 'checked',
    error: '',
    associationMatched: true,
    methods,
    stripePaymentIntents: stripePaymentIntentSummary,
  };
}

export async function reconcileStripeCustomerPaymentMethod(
  db: D1Database,
  actor: AdminActor,
  customerId: string,
  paymentMethodId: string,
  env: StripeBillingEnv,
  options: { authorizationId?: string } = {},
): Promise<{
  savedPaymentMethodId: string;
  isDefault: boolean;
  brand: string;
  last4: string;
  source: 'stripe_reconciliation';
  authorizationId: string | null;
}> {
  if (env.ADMIN_STRIPE_SAVED_CARDS_ENABLED !== 'true') {
    throw new AdminAuthError(503, 'saved_cards_disabled');
  }
  await loadScopedCustomer(db, actor, customerId);
  const stripeCustomerId = await customerStripeAssociation(db, customerId);
  if (!stripeCustomerId) throw new AdminAuthError(409, 'stripe_customer_missing');
  const stripeMethodId = paymentMethodId.trim();
  if (!stripeMethodId) throw new AdminAuthError(400, 'payment_method_required');
  const stripeCustomer = await stripeGet(env, `customers/${encodeURIComponent(stripeCustomerId)}`);
  if (text(stripeCustomer.id) !== stripeCustomerId || stripeCustomer.deleted === true) {
    throw new AdminAuthError(409, 'stripe_customer_mismatch');
  }
  const method = await stripeGet(env, `payment_methods/${encodeURIComponent(stripeMethodId)}`);
  if (text(method.id) !== stripeMethodId) throw new AdminAuthError(404, 'payment_method_not_found');
  if (text(method.type) !== 'card' || !method.card || typeof method.card !== 'object') {
    throw new AdminAuthError(409, 'not_a_card');
  }
  if (text(method.customer) !== stripeCustomerId) {
    throw new AdminAuthError(409, 'payment_method_customer_mismatch');
  }
  const card = method.card as Record<string, unknown>;
  const expMonth = Number(card.exp_month) || null;
  const expYear = Number(card.exp_year) || null;
  if (isSavedMethodExpired(expMonth, expYear)) {
    throw new AdminAuthError(409, 'payment_method_expired');
  }
  const billing = method.billing_details && typeof method.billing_details === 'object'
    ? (method.billing_details as Record<string, unknown>)
    : {};
  const brand = text(card.brand);
  const last4 = text(card.last4);
  if (!brand || !last4) throw new AdminAuthError(409, 'payment_method_unavailable');
  const existing = await db
    .prepare('SELECT * FROM saved_payment_methods WHERE stripe_payment_method_id = ? LIMIT 1')
    .bind(stripeMethodId)
    .first<SavedMethodRow>();
  if (existing && text(existing.customer_id) !== customerId) {
    throw new AdminAuthError(409, 'payment_method_customer_mismatch');
  }
  if (existing && text(existing.status) === 'revoked') {
    throw new AdminAuthError(409, 'payment_method_removed');
  }
  const now = new Date().toISOString();
  const activeRows = await db
    .prepare("SELECT id, is_default FROM saved_payment_methods WHERE customer_id = ? AND status = 'active'")
    .bind(customerId)
    .all<{ id: string; is_default: number }>();
  const otherActive = (activeRows.results ?? []).filter((row) => String(row.id) !== String(existing?.id ?? ''));
  const hasOtherDefault = otherActive.some((row) => Number(row.is_default) === 1);
  const isDefault = existing && Number(existing.is_default) === 1 && !hasOtherDefault
    ? 1
    : otherActive.length === 0 && !hasOtherDefault
      ? 1
      : 0;
  const savedId = String(existing?.id ?? `pm_${crypto.randomUUID()}`);
  const evidence = JSON.stringify({
    source: 'stripe_reconciliation',
    stripeCustomerId,
    stripePaymentMethodId: stripeMethodId,
    verifiedAt: now,
    verifiedByAdminUserId: actor.id,
    brand,
    last4,
    expMonth,
    expYear,
  });
  if (existing) {
    await db
      .prepare(
        `UPDATE saved_payment_methods
         SET status = 'active', brand = ?, last4 = ?, exp_month = ?, exp_year = ?,
             billing_name = ?, is_default = ?, updated_at = ?, revoked_at = NULL,
             source = 'stripe_reconciliation', reconciled_by_admin_user_id = ?,
             reconciled_at = ?, reconciliation_evidence_json = ?
         WHERE id = ? AND customer_id = ?`,
      )
      .bind(
        brand,
        last4,
        expMonth,
        expYear,
        text(billing.name),
        isDefault,
        now,
        actor.id,
        now,
        evidence,
        savedId,
        customerId,
      )
      .run();
  } else {
    await db
      .prepare(
        `INSERT INTO saved_payment_methods
         (id, customer_id, stripe_customer_id, stripe_payment_method_id, brand, last4,
          exp_month, exp_year, billing_name, is_default, status, consent_id, created_at,
          updated_at, revoked_at, source, reconciled_by_admin_user_id, reconciled_at,
          reconciliation_evidence_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', NULL, ?, ?, NULL,
                 'stripe_reconciliation', ?, ?, ?)`,
      )
      .bind(
        savedId,
        customerId,
        stripeCustomerId,
        stripeMethodId,
        brand,
        last4,
        expMonth,
        expYear,
        text(billing.name),
        isDefault,
        now,
        now,
        actor.id,
        now,
        evidence,
      )
      .run();
  }
  let attachedAuthorizationId: string | null = null;
  const authorizationId = text(options.authorizationId);
  if (authorizationId) {
    const authorization = await db
      .prepare(
        `SELECT id, status FROM payment_authorizations
         WHERE id = ? AND customer_id = ? LIMIT 1`,
      )
      .bind(authorizationId, customerId)
      .first<{ id: string; status: string }>();
    if (!authorization) throw new AdminAuthError(404, 'authorization_not_found');
    if (authorization.status === 'pending_card') {
      await db
        .prepare(
          `UPDATE payment_authorizations
           SET saved_payment_method_id = ?, status = 'active', updated_at = ?
           WHERE id = ? AND customer_id = ? AND status = 'pending_card'`,
        )
        .bind(savedId, now, authorizationId, customerId)
        .run();
      attachedAuthorizationId = authorizationId;
      await audit(db, {
        actorUserId: actor.id,
        action: 'payment_authorization.saved_method_reconciled',
        entityType: 'payment_authorization',
        entityId: authorizationId,
        detail: savedId,
      });
    }
  }
  await audit(db, {
    actorUserId: actor.id,
    action: 'customer.payment_method_reconciled',
    entityType: 'customer',
    entityId: customerId,
    detail: `${savedId}:${brand}:${last4}:source=existing_stripe_customer${attachedAuthorizationId ? `;authorization=${attachedAuthorizationId}` : ''}`,
  });
  return {
    savedPaymentMethodId: savedId,
    isDefault: isDefault === 1,
    brand,
    last4,
    source: 'stripe_reconciliation',
    authorizationId: attachedAuthorizationId,
  };
}
