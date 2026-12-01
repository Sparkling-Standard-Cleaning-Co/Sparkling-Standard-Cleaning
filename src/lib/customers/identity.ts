/**
 * Canonical customer/property identity helpers for checkout-style intake.
 *
 * Repeated attempts with +1/10-digit phone variants, email casing or harmless
 * street-suffix differences must reuse the existing record. Units remain
 * distinct: a different apartment is a different property.
 */
import type { D1Database } from '../admin/d1.ts';
import { normalizeEmail, phoneKey, samePropertyAddress } from '../address/address-key.ts';

function nameKey(value: unknown): string {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

interface ContactCandidate {
  customer_id: string;
  first_name: string | null;
  last_name: string | null;
  company_name: string | null;
}

export interface CustomerContactResolution {
  customerId: string;
  ambiguous: boolean;
  reason: 'none' | 'email' | 'phone' | 'email_phone' | 'shared_email' | 'shared_phone' | 'conflict' | 'name_conflict';
}

function candidateName(candidate: ContactCandidate | undefined): string {
  return nameKey(
    String(candidate?.company_name ?? '').trim() ||
    [candidate?.first_name, candidate?.last_name].filter(Boolean).join(' '),
  );
}

function nameConflicts(candidate: ContactCandidate | undefined, suppliedName: unknown): boolean {
  const supplied = nameKey(suppliedName);
  const stored = candidateName(candidate);
  return Boolean(supplied && stored && supplied !== stored);
}

async function emailCandidates(db: D1Database, email: string): Promise<ContactCandidate[]> {
  if (!email) return [];
  const rows = await db
    .prepare(
      `SELECT DISTINCT cc.customer_id, c.first_name, c.last_name, c.company_name
       FROM customer_contacts cc JOIN customers c ON c.id = cc.customer_id
       WHERE cc.kind = 'email' AND cc.normalized_value = ?
       LIMIT 25`,
    )
    .bind(email)
    .all<ContactCandidate>();
  return rows.results ?? [];
}

async function phoneCandidates(db: D1Database, key: string): Promise<ContactCandidate[]> {
  if (key.length !== 10) return [];
  const rows = await db
    .prepare(
      `SELECT DISTINCT cc.customer_id, c.first_name, c.last_name, c.company_name
       FROM customer_contacts cc JOIN customers c ON c.id = cc.customer_id
       WHERE cc.kind = 'phone'
         AND (cc.normalized_value = ? OR cc.normalized_value = ? OR cc.normalized_value = ?)
       LIMIT 25`,
    )
    .bind(key, `1${key}`, `+1${key}`)
    .all<ContactCandidate>();
  return rows.results ?? [];
}

/**
 * Resolves checkout-style contact identity conservatively.
 *
 * A shared email or phone, a conflicting email/phone pair, or a contact whose
 * stored name clearly differs from the supplied name is ambiguous. Ambiguous
 * submissions are separated into a new record for administrative review; they
 * never inherit historical account access. A unique exact email or phone may
 * reuse an account, but a supplied name that conflicts with the stored name is
 * still treated as ambiguous. A name by itself is never an identity.
 */
export async function resolveCustomerContact(
  db: D1Database,
  input: { email?: unknown; phone?: unknown; name?: unknown },
): Promise<CustomerContactResolution> {
  const email = normalizeEmail(input.email);
  const key = phoneKey(input.phone);
  const [emailRows, phoneRows] = await Promise.all([
    emailCandidates(db, email),
    phoneCandidates(db, key),
  ]);
  const emailIds = new Set(emailRows.map((row) => String(row.customer_id)));
  const phoneIds = new Set(phoneRows.map((row) => String(row.customer_id)));
  const byId = new Map<string, ContactCandidate>();
  for (const row of [...emailRows, ...phoneRows]) byId.set(String(row.customer_id), row);

  const choose = (id: string, reason: CustomerContactResolution['reason']): CustomerContactResolution => {
    const candidate = byId.get(id);
    if (nameConflicts(candidate, input.name)) {
      return { customerId: '', ambiguous: true, reason: 'name_conflict' };
    }
    return { customerId: id, ambiguous: false, reason };
  };

  if (email && key) {
    const shared = [...emailIds].filter((id) => phoneIds.has(id));
    if (shared.length === 1) return choose(shared[0] as string, 'email_phone');
    if (shared.length > 1) return { customerId: '', ambiguous: true, reason: 'conflict' };
    if (emailIds.size > 0 && phoneIds.size > 0) {
      return { customerId: '', ambiguous: true, reason: 'conflict' };
    }
    if (emailIds.size === 1 && phoneIds.size === 0) {
      return choose([...emailIds][0] as string, 'email');
    }
    if (phoneIds.size === 1 && emailIds.size === 0) {
      return choose([...phoneIds][0] as string, 'phone');
    }
    if (emailIds.size > 1) return { customerId: '', ambiguous: true, reason: 'shared_email' };
    if (phoneIds.size > 1) return { customerId: '', ambiguous: true, reason: 'shared_phone' };
    return { customerId: '', ambiguous: false, reason: 'none' };
  }

  if (email) {
    if (emailIds.size === 1) return choose([...emailIds][0] as string, 'email');
    if (emailIds.size > 1) return { customerId: '', ambiguous: true, reason: 'shared_email' };
    return { customerId: '', ambiguous: false, reason: 'none' };
  }

  if (key) {
    if (phoneIds.size === 1) return choose([...phoneIds][0] as string, 'phone');
    if (phoneIds.size > 1) return { customerId: '', ambiguous: true, reason: 'shared_phone' };
  }
  return { customerId: '', ambiguous: false, reason: 'none' };
}

/** Compatibility wrapper. Ambiguous identity always returns an empty match. */
export async function findCustomerByContact(
  db: D1Database,
  input: { email?: unknown; phone?: unknown; name?: unknown },
): Promise<string> {
  return (await resolveCustomerContact(db, input)).customerId;
}

export interface PropertyAddressInput {
  line1?: unknown;
  line2?: unknown;
  postalCode?: unknown;
}

export async function findCustomerProperty(
  db: D1Database,
  customerId: string,
  address: PropertyAddressInput,
): Promise<{ id: string } | null> {
  if (!customerId || !String(address.line1 ?? '').trim()) return null;
  const rows = await db
    .prepare(
      `SELECT id, line1, line2, postal_code FROM properties
       WHERE customer_id = ? AND status = 'active'
       ORDER BY is_primary DESC, created_at ASC LIMIT 100`,
    )
    .bind(customerId)
    .all<{ id: string; line1: string; line2: string; postal_code: string }>();
  for (const row of rows.results ?? []) {
    if (
      samePropertyAddress(
        { line1: row.line1, line2: row.line2, postalCode: row.postal_code },
        address,
      )
    ) {
      return { id: row.id };
    }
  }
  return null;
}
/**
 * Atomically claims the primary contact slot for one customer and kind.
 * The claim table is the arbiter, so simultaneous inserts cannot both create a
 * primary contact. Existing multiple-primary rows are demoted only when this
 * customer/kind is explicitly written again.
 */
export async function claimPrimaryContact(
  db: D1Database,
  customerId: string,
  kind: 'email' | 'phone',
  contactId: string,
): Promise<boolean> {
  if (!customerId || !contactId) return false;
  try {
    await db
      .prepare(
        `INSERT OR IGNORE INTO customer_primary_contact_claims
         (customer_id, kind, contact_id, claimed_at) VALUES (?, ?, ?, ?)`,
      )
      .bind(customerId, kind, contactId, new Date().toISOString())
      .run();
    const claim = await db
      .prepare('SELECT contact_id FROM customer_primary_contact_claims WHERE customer_id = ? AND kind = ? LIMIT 1')
      .bind(customerId, kind)
      .first<{ contact_id: string }>();
    await db
      .prepare(
        `UPDATE customer_contacts
         SET is_primary = CASE WHEN id = (
           SELECT contact_id FROM customer_primary_contact_claims
           WHERE customer_id = ? AND kind = ? LIMIT 1
         ) THEN 1 ELSE 0 END
         WHERE customer_id = ? AND kind = ?`,
      )
      .bind(customerId, kind, customerId, kind)
      .run();
    return String(claim?.contact_id ?? '') === contactId;
  } catch {
    // Legacy schema without the claim table: keep one primary and never add a second.
    await db
      .prepare(
        `UPDATE customer_contacts SET is_primary = 1
         WHERE id = ? AND NOT EXISTS (
           SELECT 1 FROM customer_contacts
           WHERE customer_id = ? AND kind = ? AND is_primary = 1 AND id <> ?
         )`,
      )
      .bind(contactId, customerId, kind, contactId)
      .run()
      .catch(() => undefined);
    return false;
  }
}
