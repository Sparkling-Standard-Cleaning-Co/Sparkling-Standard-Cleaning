import type { D1Database } from './d1.ts';
import { hashToken } from './auth.ts';
import { zonedTimeToUtc } from '../booking/time.ts';
import { bookingConfig } from '../../config/booking.ts';
import { isUsableLatLng } from '../travel/server-routing.ts';
import { resolveServiceBranchStrict } from '../branches/registry.ts';
import { claimPrimaryContact, findCustomerByContact, findCustomerProperty } from '../customers/identity.ts';
import { effectivePropertyPrecision } from './property-profile.ts';

function storedCoordinates(latValue: unknown, lngValue: unknown): { lat: number; lng: number } | null {
  if (typeof latValue !== 'string' && typeof latValue !== 'number') return null;
  if (typeof lngValue !== 'string' && typeof lngValue !== 'number') return null;
  if (typeof latValue === 'string' && latValue.trim() === '') return null;
  if (typeof lngValue === 'string' && lngValue.trim() === '') return null;
  const lat = Number(latValue);
  const lng = Number(lngValue);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const coordinates = { lat, lng };
  return isUsableLatLng(coordinates) ? coordinates : null;
}

function splitName(name: string): { first: string; last: string } {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return { first: parts[0] ?? '', last: parts.slice(1).join(' ') };
}

function normalizedPhone(value: string): string {
  return value.replace(/\D/g, '').slice(0, 15);
}

function serviceCode(requestType: string, fields: Record<string, string>): string {
  if (requestType.includes('church')) return 'church-cleaning';
  if (requestType.includes('commercial')) return 'commercial-cleaning';
  return fields.service_type || 'residential-cleaning';
}

export interface PersistedLead {
  leadId: string;
  customerId: string;
  propertyId: string | null;
}

/**
 * Best-effort durable lead capture. The notification pipeline remains
 * authoritative for delivery; a D1 failure never discards the request.
 */
export async function persistLeadSubmission(
  db: D1Database | null,
  fields: Record<string, string>,
): Promise<PersistedLead | null> {
  if (!db) return null;
  const requestType = (fields.request_type ?? 'residential_estimate').trim();
  const facilityRequest = requestType === 'facility_estimate';
  const email = (fields.email ?? '').trim().toLowerCase();
  const phone = normalizedPhone(fields.phone ?? '');
  const name = (fields.name ?? '').trim();
  const organization = (fields.organization ?? '').trim();
  if (!email && !phone) return null;

  const resolution = await resolveServiceBranchStrict(db, {
    requestedBranchId: (fields.branch_id ?? '').trim() || null,
    zip: fields.zip ?? null,
    state: fields.address_state ?? null,
  });
  if (!resolution.branch) return null;
  const branchId = resolution.branch.id;

  const idempotencyKey =
    (fields.quote_reference ?? '').trim() ||
    `lead_${await hashToken(`${email}|${phone}|${requestType}|${fields.preferred_date ?? ''}|${fields.quote_reference ?? ''}`)}`;

  const existing = await db
    .prepare('SELECT id, customer_id, property_id FROM leads WHERE idempotency_key = ? LIMIT 1')
    .bind(idempotencyKey)
    .first<{ id: string; customer_id: string | null; property_id: string | null }>();
  if (existing?.id) {
    return {
      leadId: existing.id,
      customerId: existing.customer_id ?? '',
      propertyId: existing.property_id ?? null,
    };
  }

  let customerId = await findCustomerByContact(db, { email, phone, name });

  const nameParts = splitName(name);
  if (!customerId) {
    customerId = `cust_${crypto.randomUUID()}`;
    await db
      .prepare(
        `INSERT INTO customers
         (id, primary_branch_id, first_name, last_name, company_name, status, source)
         VALUES (?, ?, ?, ?, ?, 'active', ?)`,
      )
      .bind(customerId, branchId, nameParts.first, nameParts.last, organization, fields.first_utm_source ?? 'website')
      .run();
  }

  if (email) {
    const contactId = `ct_${crypto.randomUUID()}`;
    await db
      .prepare(
        `INSERT INTO customer_contacts (id, customer_id, kind, value, normalized_value, is_primary)
         VALUES (?, ?, 'email', ?, ?, 0)
         ON CONFLICT DO NOTHING`,
      )
      .bind(contactId, customerId, email, email)
      .run();
    const stored = await db
      .prepare("SELECT id FROM customer_contacts WHERE customer_id = ? AND kind = 'email' AND normalized_value = ? LIMIT 1")
      .bind(customerId, email)
      .first<{ id: string }>();
    if (stored?.id) await claimPrimaryContact(db, customerId, 'email', stored.id);
  }
  if (phone) {
    const contactId = `ct_${crypto.randomUUID()}`;
    await db
      .prepare(
        `INSERT INTO customer_contacts (id, customer_id, kind, value, normalized_value, is_primary)
         VALUES (?, ?, 'phone', ?, ?, 0)
         ON CONFLICT DO NOTHING`,
      )
      .bind(contactId, customerId, fields.phone ?? '', phone)
      .run();
    const stored = await db
      .prepare("SELECT id FROM customer_contacts WHERE customer_id = ? AND kind = 'phone' AND normalized_value = ? LIMIT 1")
      .bind(customerId, phone)
      .first<{ id: string }>();
    if (stored?.id) await claimPrimaryContact(db, customerId, 'phone', stored.id);
  }

  let propertyId: string | null = null;
  const line1 = (fields.service_address ?? '').trim();
  if (line1) {
    const existingProperty = await findCustomerProperty(db, customerId, {
      line1,
      line2: fields.address_unit ?? '',
      postalCode: fields.zip ?? '',
    });
    propertyId = existingProperty?.id ?? `prop_${crypto.randomUUID()}`;
    if (!existingProperty) {
      const coordinates = storedCoordinates(fields.pin_latitude, fields.pin_longitude);
      const insertProperty = async (includeUsageType: boolean): Promise<void> => {
        const columns = includeUsageType
          ? `(id, customer_id, branch_id, label, line1, line2, city, state, postal_code,
             latitude, longitude, precision, is_primary, status, usage_type)`
          : `(id, customer_id, branch_id, label, line1, line2, city, state, postal_code,
             latitude, longitude, precision, is_primary, status)`;
        const values = includeUsageType
          ? `(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'active', ?)`
          : `(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'active')`;
        const binds: unknown[] = [
          propertyId,
          customerId,
          branchId,
          facilityRequest ? 'Facility' : 'Service property',
          line1,
          fields.address_unit ?? '',
          fields.address_city ?? '',
          fields.address_state ?? 'FL',
          fields.zip ?? '',
          coordinates?.lat ?? null,
          coordinates?.lng ?? null,
          effectivePropertyPrecision(
            fields.pin_precision,
            coordinates !== null,
            fields.zip ?? '',
          ),
        ];
        if (includeUsageType) binds.push(facilityRequest ? 'facility' : 'residential');
        await db.prepare(`INSERT INTO properties ${columns} VALUES ${values}`).bind(...binds).run();
      };
      try {
        await insertProperty(true);
      } catch (error) {
        if (!(error instanceof Error) || !/no column named usage_type/i.test(error.message)) {
          throw error;
        }
        await insertProperty(false);
      }
    } else if (facilityRequest) {
      try {
        await db
          .prepare(
            "UPDATE properties SET usage_type = 'facility', label = CASE WHEN label = 'Service property' THEN 'Facility' ELSE label END, updated_at = ? WHERE id = ?",
          )
          .bind(new Date().toISOString(), propertyId)
          .run();
      } catch (error) {
        if (!(error instanceof Error) || !/no column named usage_type/i.test(error.message)) {
          throw error;
        }
      }
    }
  }

  const holdId = (fields.booking_hold_id ?? '').trim();
  const requestedDate = (fields.preferred_date ?? '').trim();
  if (requestType === 'reservation_request' && holdId && /^\d{4}-\d{2}-\d{2}$/.test(requestedDate)) {
    // The durable hold is the authoritative selected slot. Never replace it
    // with a loosely typed preferred time in the operational record.
    const rawTime = (fields.preferred_time ?? '').trim();
    const timeMatch = /^(\d{1,2}):(\d{2})\s*(AM|PM)?$/i.exec(rawTime);
    let hour = 9;
    let minute = 0;
    if (timeMatch) {
      hour = Number(timeMatch[1]);
      minute = Number(timeMatch[2]);
      const meridiem = (timeMatch[3] ?? '').toUpperCase();
      if (meridiem === 'PM' && hour < 12) hour += 12;
      if (meridiem === 'AM' && hour === 12) hour = 0;
    }
    const fallbackStart = zonedTimeToUtc(
      requestedDate,
      `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
      fields.branch_id === 'branch_tampa' ? 'America/New_York' : bookingConfig.timeZone,
    ).toISOString();
    const slotStart = (fields.booking_slot_start ?? '').trim();
    const slotEnd = (fields.booking_slot_end ?? '').trim();
    const startAt =
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}.*Z$/.test(slotStart) && Number.isFinite(Date.parse(slotStart))
        ? new Date(slotStart).toISOString()
        : fallbackStart;
    const endAt =
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}.*Z$/.test(slotEnd) &&
      Number.isFinite(Date.parse(slotEnd)) &&
      Date.parse(slotEnd) > Date.parse(startAt)
        ? new Date(slotEnd).toISOString()
        : new Date(Date.parse(startAt) + 120 * 60_000).toISOString();
    const durationMinutes = Math.max(30, Math.round((Date.parse(endAt) - Date.parse(startAt)) / 60_000));
    const requestId = (fields.booking_request_id ?? '').trim() || `request_${holdId}`;
    const assignmentStatus = fields.assignment_status === 'pending_assignment'
      ? 'pending_assignment'
      : fields.assignment_status === 'assigned'
        ? 'assigned'
        : '';
    const travelMilesRaw = Number(fields.travel_distance_miles ?? '');
    const travelMinutesRaw = Number(fields.travel_duration_minutes ?? '');
    await db
      .prepare(
        `INSERT OR IGNORE INTO booking_requests
         (id, hold_id, branch_id, customer_id, property_id, status, quote_reference, requested_date,
          start_at, end_at, duration_minutes, payload_json, assignment_status, review_reason,
          travel_distance_miles, travel_duration_minutes, travel_warning_level)
         VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        requestId,
        holdId,
        branchId,
        customerId,
        propertyId,
        fields.quote_reference ?? '',
        startAt.slice(0, 10),
        startAt,
        endAt,
        durationMinutes,
        JSON.stringify(fields),
        assignmentStatus,
        (fields.review_reason ?? '').slice(0, 500),
        Number.isFinite(travelMilesRaw) && travelMilesRaw > 0 ? travelMilesRaw : null,
        Number.isFinite(travelMinutesRaw) && travelMinutesRaw > 0 ? Math.round(travelMinutesRaw) : null,
        (fields.travel_warning_level ?? '').slice(0, 20),
      )
      .run();
    if (assignmentStatus !== 'pending_assignment' && fields.booking_hold_status === 'held') {
      await db
        .prepare(
          `INSERT OR IGNORE INTO booking_holds
           (id, request_id, status, quote_reference, start_at, end_at, expires_at, payload_json)
           VALUES (?, ?, 'held', ?, ?, ?, ?, ?)`,
        )
        .bind(
          holdId,
          requestId,
          fields.quote_reference ?? '',
          startAt,
          endAt,
          fields.booking_hold_expires_at ?? new Date(Date.parse(startAt) + 30 * 60_000).toISOString(),
          JSON.stringify(fields),
        )
        .run();
    }
  }

  const leadId = `lead_${crypto.randomUUID()}`;
  const outstanding =
    fields.photos_outstanding === 'yes'
      ? 'Required photos outstanding'
      : fields.quote_reference
        ? ''
        : 'Quote review';
  await db
    .prepare(
      `INSERT INTO leads
       (id, branch_id, customer_id, property_id, request_type, status, source, quote_reference,
        payload_json, delivery_status, outstanding_requirement, idempotency_key)
       VALUES (?, ?, ?, ?, ?, 'new', ?, ?, ?, 'pending', ?, ?)`,
    )
    .bind(
      leadId,
      branchId,
      customerId,
      propertyId,
      requestType,
      fields.first_utm_source ?? 'website',
      fields.quote_reference ?? '',
      JSON.stringify(fields),
      outstanding,
      idempotencyKey,
    )
    .run();

  if (fields.quote_reference) {
    const totalCents = Math.round(Number(fields.quoted_price ?? fields.first_visit_total ?? 0) * 100);
    if (Number.isFinite(totalCents) && totalCents > 0) {
      await db
        .prepare(
          `INSERT OR IGNORE INTO estimates
           (id, customer_id, property_id, branch_id, service_code, status, source,
            quote_reference, input_snapshot_json, total_cents, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'quoted', 'website', ?, ?, ?, ?, ?)`,
        )
        .bind(
          `est_${await hashToken(`${fields.quote_reference}|${customerId}`)}`.slice(0, 80),
          customerId,
          propertyId,
          branchId,
          serviceCode(requestType, fields),
          fields.quote_reference,
          JSON.stringify(fields),
          totalCents,
          new Date().toISOString(),
          new Date().toISOString(),
        )
        .run();
    }
  }

  return { leadId, customerId, propertyId };
}

export async function updateLeadDelivery(
  db: D1Database | null,
  leadId: string | null,
  deliveryStatus: 'pending' | 'sent' | 'failed',
  errorCode = '',
): Promise<void> {
  if (!db || !leadId) return;
  await db
    .prepare(
      `UPDATE leads SET delivery_status = ?,
         delivery_attempts = delivery_attempts + CASE WHEN ? IN ('sent','failed') THEN 1 ELSE 0 END,
         last_delivery_error = CASE WHEN ? = 'failed' THEN ? ELSE '' END,
         updated_at = ?
       WHERE id = ?`,
    )
    .bind(deliveryStatus, deliveryStatus, deliveryStatus, errorCode, new Date().toISOString(), leadId)
    .run()
    .catch(() => undefined);
}
