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

export async function findCustomerByContact(
  db: D1Database,
  input: { email?: unknown; phone?: unknown; name?: unknown },
): Promise<string> {
  const email = normalizeEmail(input.email);
  if (email) {
    const row = await db
      .prepare("SELECT customer_id FROM customer_contacts WHERE kind = 'email' AND normalized_value = ? LIMIT 1")
      .bind(email)
      .first<{ customer_id: string }>();
    if (row?.customer_id) return row.customer_id;
  }
  const key = phoneKey(input.phone);
  if (key.length === 10) {
    const rows = await db
      .prepare(
        `SELECT DISTINCT cc.customer_id, c.first_name, c.last_name, c.company_name
         FROM customer_contacts cc JOIN customers c ON c.id = cc.customer_id
         WHERE cc.kind = 'phone'
           AND (cc.normalized_value = ? OR cc.normalized_value = ? OR cc.normalized_value = ?)
         ORDER BY CASE WHEN cc.normalized_value = ? THEN 0 ELSE 1 END LIMIT 2`,
      )
      .bind(key, `1${key}`, `+1${key}`, key)
      .all<{ customer_id: string; first_name: string | null; last_name: string | null; company_name: string | null }>();
    const matches = rows.results ?? [];
    if (matches.length === 1) {
      const candidate = matches[0];
      const supplied = nameKey(input.name);
      const stored = nameKey(
        String(candidate?.company_name ?? '').trim() ||
        [candidate?.first_name, candidate?.last_name].filter(Boolean).join(' '),
      );
      if (!supplied || !stored || supplied === stored) return String(candidate?.customer_id ?? '');
    }
  }
  return '';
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
