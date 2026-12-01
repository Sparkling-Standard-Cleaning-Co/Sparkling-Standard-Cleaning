import type { D1Database } from '../admin/d1.ts';
import { addressKey, normalizeEmail, phoneKey } from '../address/address-key.ts';
import { paymentHash } from '../payments/ledger.ts';

export type RestrictionIdentifierType = 'email' | 'phone' | 'address' | 'customer';
export type RestrictionType = 'temporary' | 'permanent' | 'manual_approval' | 'online_prohibited';

export interface RestrictionAddress {
  line1?: unknown;
  line2?: unknown;
  city?: unknown;
  postalCode?: unknown;
}

export interface RestrictionCheckInput {
  email?: unknown;
  phone?: unknown;
  address?: RestrictionAddress | null;
  customerId?: unknown;
  branchId?: unknown;
}

export interface RestrictionIdentifier {
  type: RestrictionIdentifierType;
  normalized: string;
}

export interface BlockingRestriction {
  id: string;
  identifierType: RestrictionIdentifierType;
  identifierNormalized: string;
  restrictionType: RestrictionType;
}

export function restrictionIdentifiers(input: RestrictionCheckInput): RestrictionIdentifier[] {
  const result: RestrictionIdentifier[] = [];
  const email = normalizeEmail(input.email);
  if (email) result.push({ type: 'email', normalized: email });
  const phone = phoneKey(input.phone);
  if (phone.length === 10) result.push({ type: 'phone', normalized: phone });
  if (input.address?.line1 && String(input.address.line1).trim()) {
    const address = addressKey(input.address);
    if (address) result.push({ type: 'address', normalized: address });
  }
  const customerId = String(input.customerId ?? '').trim();
  if (customerId) result.push({ type: 'customer', normalized: customerId });
  return result;
}

export function normalizeRestrictionValue(type: RestrictionIdentifierType, value: unknown): string {
  if (type === 'email') return normalizeEmail(value);
  if (type === 'phone') {
    const key = phoneKey(value);
    return key.length === 10 ? key : '';
  }
  if (type === 'customer') return String(value ?? '').trim();
  return '';
}

export function normalizeRestrictionAddress(address: RestrictionAddress): string {
  return addressKey(address);
}

export async function findBlockingRestriction(
  db: D1Database | null | undefined,
  input: RestrictionCheckInput,
  now = new Date(),
): Promise<BlockingRestriction | null> {
  if (!db) return null;
  const nowIso = now.toISOString();
  const branchId = String(input.branchId ?? '').trim();
  for (const identifier of restrictionIdentifiers(input)) {
    const rows = await db
      .prepare(
        `SELECT id, restriction_type FROM booking_restrictions
         WHERE identifier_type = ? AND identifier_normalized = ? AND status = 'active'
           AND (expires_at IS NULL OR expires_at > ?)
           AND (branch_id IS NULL OR branch_id = ?)
         ORDER BY CASE WHEN branch_id IS NULL THEN 1 ELSE 0 END, created_at DESC
         LIMIT 10`,
      )
      .bind(identifier.type, identifier.normalized, nowIso, branchId)
      .all<{ id: string; restriction_type: RestrictionType }>();
    for (const row of rows.results ?? []) {
      const override = await db
        .prepare(
          `SELECT id FROM booking_restriction_overrides
           WHERE restriction_id = ? AND expires_at > ? AND revoked_at IS NULL
           ORDER BY created_at DESC LIMIT 1`,
        )
        .bind(row.id, nowIso)
        .first<{ id: string }>();
      if (override?.id) continue;
      return {
        id: String(row.id),
        identifierType: identifier.type,
        identifierNormalized: identifier.normalized,
        restrictionType: row.restriction_type,
      };
    }
  }
  return null;
}

export async function recordRestrictionAttempt(
  db: D1Database | null | undefined,
  restriction: BlockingRestriction,
  input: { source: string; reference?: string },
  now = new Date(),
): Promise<void> {
  if (!db) return;
  try {
    const nowIso = now.toISOString();
    const identifierHash = await paymentHash(
      `${restriction.identifierType}:${restriction.identifierNormalized}`,
    );
    await db
      .prepare(
        `INSERT INTO booking_restriction_attempts
         (id, restriction_id, identifier_type, identifier_hash, source, reference)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        `resattempt_${crypto.randomUUID()}`,
        restriction.id,
        restriction.identifierType,
        identifierHash,
        input.source.slice(0, 80),
        String(input.reference ?? '').slice(0, 160),
      )
      .run();
    if (restriction.restrictionType === 'manual_approval') {
      const day = nowIso.slice(0, 10);
      await db
        .prepare(
          `INSERT INTO booking_review_requests
           (id, restriction_id, dedupe_key, identifier_type, identifier_hash, source, reference,
            attempts, status, first_seen_at, last_seen_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 1, 'open', ?, ?, ?)
           ON CONFLICT(dedupe_key) DO UPDATE SET
             attempts = attempts + 1,
             source = excluded.source,
             reference = excluded.reference,
             last_seen_at = excluded.last_seen_at,
             updated_at = excluded.updated_at`,
        )
        .bind(
          `review_${crypto.randomUUID()}`,
          restriction.id,
          `${restriction.id}:${day}`,
          restriction.identifierType,
          identifierHash,
          input.source.slice(0, 80),
          String(input.reference ?? '').slice(0, 160),
          nowIso,
          nowIso,
          nowIso,
        )
        .run();
    }
  } catch {
    // Attempt/review evidence is useful but must never turn a blocked submission into a success.
  }
}

export const RESTRICTION_TYPES: RestrictionType[] = [
  'temporary',
  'permanent',
  'manual_approval',
  'online_prohibited',
];

export const RESTRICTION_IDENTIFIER_TYPES: RestrictionIdentifierType[] = [
  'email',
  'phone',
  'address',
  'customer',
];