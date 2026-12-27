// Owner/staff manual estimate and one-time booking API (BOOK-09).
//
// GET  /api/admin/bookings?view=context&customerId=<id>
// GET  /api/admin/bookings?view=availability&customerId=&propertyId=&date=&durationMinutes=&crewSize=
// GET  /api/admin/bookings?view=commitments
// POST /api/admin/bookings { action: 'quote' | 'create' | 'confirm' | 'cancel' | 'reschedule' | 'invoice' }
import { adminDb, type AdminDbEnv } from '../../../src/lib/admin/d1.ts';
import {
  AdminAuthError,
  audit,
  requireActor,
  requireCsrf,
  type AdminActor,
} from '../../../src/lib/admin/operations.ts';
import {
  cancelManualBooking,
  confirmManualBooking,
  createCompletedService,
  createManualBooking,
  manualAvailability,
  quoteManualBooking,
  rescheduleManualBooking,
  type ManualBookingEnv,
} from '../../../src/lib/admin/manual-booking.ts';
import { createInvoice } from '../../../src/lib/admin/billing.ts';
import { attemptAutomaticInvoiceCollection } from '../../../src/lib/admin/automatic-collection.ts';
import type { InvoiceReceiptEnv } from '../../../src/lib/invoicing/invoice-receipt.ts';
import { createInvoicePaymentLink, type StripeBillingEnv } from '../../../src/lib/admin/stripe-billing.ts';
import { assertRequestConfirmable, confirmRequest } from '../../../src/lib/admin/scheduling.ts';
import {
  getBookingCommitmentByReference,
  markBookingCommitment,
} from '../../../src/lib/booking/commitments.ts';
import { getCalendarEvent } from '../../../src/lib/booking/google-calendar.ts';
import { listChangeOrders } from '../../../src/lib/change-orders/service.ts';
import { buildPhotoViewUrl } from '../photo-auth.ts';
import {
  loadOrCaptureRecurringAppointmentSnapshot,
  recurringSnapshotInvoiceLines,
  recurringTaxSnapshotJson,
  serializeRecurringVisitSnapshot,
} from '../../../src/lib/admin/recurring-addons.ts';

interface Env extends AdminDbEnv, ManualBookingEnv, StripeBillingEnv, InvoiceReceiptEnv {
  PHOTO_OWNER_TOKEN?: string;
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

function scope(actor: AdminActor, column: string): { sql: string; bind: unknown[] } {
  if (actor.role === 'owner') return { sql: '', bind: [] };
  if (actor.branchId) return { sql: ` AND ${column} = ?`, bind: [actor.branchId] };
  return { sql: ' AND 1 = 0', bind: [] };
}

async function contextFor(
  db: NonNullable<ReturnType<typeof adminDb>>,
  actor: AdminActor,
  customerId: string,
): Promise<Record<string, unknown>> {
  const branch = scope(actor, 'c.primary_branch_id');
  const customer = await db
    .prepare(
      `SELECT c.id, c.first_name, c.last_name, c.company_name, c.status, c.primary_branch_id,
              (SELECT value FROM customer_contacts ct WHERE ct.customer_id = c.id AND ct.kind = 'email'
                ORDER BY ct.is_primary DESC LIMIT 1) AS email,
              (SELECT value FROM customer_contacts ct WHERE ct.customer_id = c.id AND ct.kind = 'phone'
                ORDER BY ct.is_primary DESC LIMIT 1) AS phone
       FROM customers c WHERE c.id = ? ${branch.sql} LIMIT 1`,
    )
    .bind(customerId, ...branch.bind)
    .first<Record<string, unknown>>();
  if (!customer) throw new AdminAuthError(404, 'customer_not_found');
  if (String(customer.status ?? '') !== 'active') throw new AdminAuthError(409, 'customer_archived');
  const properties = await db
    .prepare(
      `SELECT id, label, line1, line2, city, state, postal_code, latitude, longitude, precision,
              property_type, square_feet, bedrooms, full_baths, half_baths, stories, beds, pets,
              is_primary, status
       FROM properties WHERE customer_id = ? AND status = 'active'
       ORDER BY is_primary DESC, created_at ASC LIMIT 50`,
    )
    .bind(customerId)
    .all();
  return { customer, properties: properties.results ?? [] };
}

export async function onRequestGet(context: { request: Request; env: Env }): Promise<Response> {
  const db = adminDb(context.env);
  if (!db) return json({ ok: false, error: 'database_not_configured' }, 503);
  try {
    const url = new URL(context.request.url);
    const view = text(url.searchParams.get('view'), 30) || 'context';
    if (view === 'commitments') {
      const actor = await requireActor(db, context.request, 'booking.read');
      const branch = scope(actor, 'r.branch_id');
      const rows = await db
        .prepare(
          `SELECT bc.*, r.status AS request_status, r.quote_reference, r.start_at,
                  c.first_name, c.last_name
           FROM booking_commitments bc
           LEFT JOIN booking_requests r ON r.id = bc.booking_request_id
           LEFT JOIN customers c ON c.id = r.customer_id
           WHERE bc.state IN ('failed','calendar_created','pending') ${branch.sql.replace('r.branch_id', 'r.branch_id')}
           ORDER BY bc.updated_at DESC LIMIT 100`,
        )
        .bind(...branch.bind)
        .all();
      return json({ ok: true, commitments: rows.results ?? [] });
    }
    if (view === 'job') {
      const actor = await requireActor(db, context.request, 'job.read');
      const appointmentId = text(url.searchParams.get('appointmentId'), 120);
      if (!appointmentId) return json({ ok: false, error: 'appointment_required' }, 400);
      const branch = scope(actor, 'a.branch_id');
      const job = await db
        .prepare(
          `SELECT a.id, a.status, a.source, a.reference, a.start_at, a.end_at, a.timezone,
                  a.duration_minutes, a.crew_size, a.staffing_pending, a.staffing_reason,
                  a.notes, a.customer_id, a.property_id,
                  a.estimate_id, a.booking_request_id,
                  c.first_name, c.last_name, c.company_name,
                  p.label AS property_label, p.line1, p.city, p.state, p.postal_code,
                  e.total_cents, e.service_code, e.discount_cents, e.subtotal_cents, e.input_snapshot_json,
                  s.name AS service_name,
                  i.id AS invoice_id, i.number AS invoice_number, i.status AS invoice_status,
                  i.total_cents AS invoice_total_cents, i.balance_cents AS invoice_balance_cents,
                  (SELECT GROUP_CONCAT(tm.display_name, ', ')
                     FROM appointment_resources ar JOIN team_members tm ON tm.id = ar.team_member_id
                    WHERE ar.appointment_id = a.id) AS assigned_names
           FROM appointments a
           JOIN customers c ON c.id = a.customer_id
           LEFT JOIN properties p ON p.id = a.property_id
           LEFT JOIN estimates e ON e.id = a.estimate_id
           LEFT JOIN services s ON s.code = e.service_code
           LEFT JOIN invoices i ON i.appointment_id = a.id AND i.invoice_role = 'primary'
           WHERE a.id = ?${branch.sql} LIMIT 1`,
        )
        .bind(appointmentId, ...branch.bind)
        .first<Record<string, unknown>>();
      if (!job) return json({ ok: false, error: 'appointment_not_found' }, 404);
      const documents = await db
        .prepare(
          `SELECT id, packet_name, bundle_code, status, executed_at, created_at
           FROM signing_requests
           WHERE appointment_id = ? OR (customer_id = ? AND property_id = ?)
           ORDER BY created_at DESC LIMIT 10`,
        )
        .bind(appointmentId, String(job.customer_id ?? ''), String(job.property_id ?? ''))
        .all<Record<string, unknown>>();
      const [invoices, payments, photos, communications, crew, changeOrders, issueReports] = await Promise.all([
        db
          .prepare(
            `SELECT id, number, status, invoice_role, related_invoice_id, total_cents, balance_cents, due_date, created_at
             FROM invoices WHERE appointment_id = ? ORDER BY created_at`,
          )
          .bind(appointmentId)
          .all<Record<string, unknown>>(),
        db
          .prepare(
            `SELECT p.id, p.invoice_id, p.provider, p.status, p.amount_cents, p.service_cents,
                    p.tip_cents, p.tip_refunded_cents, p.received_at, p.created_at
             FROM payments p
             WHERE p.appointment_id = ?
                OR p.invoice_id IN (SELECT id FROM invoices WHERE appointment_id = ?)
             ORDER BY COALESCE(p.received_at, p.created_at) DESC`,
          )
          .bind(appointmentId, appointmentId)
          .all<Record<string, unknown>>(),
        db
          .prepare(
            `SELECT jm.id, jm.kind, jm.content_type, jm.caption, jm.captured_at, jm.created_at, jm.r2_key,
                    tm.display_name AS uploaded_by_name
             FROM job_media jm LEFT JOIN team_members tm ON tm.id = jm.uploaded_by_team_member_id
             WHERE jm.appointment_id = ? ORDER BY jm.created_at DESC LIMIT 100`,
          )
          .bind(appointmentId)
          .all<Record<string, unknown>>(),
        db
          .prepare(
            `SELECT id, channel, direction, status, subject, template, created_at
             FROM communications
             WHERE appointment_id = ? OR customer_id = ?
             ORDER BY created_at DESC LIMIT 50`,
          )
          .bind(appointmentId, String(job.customer_id ?? ''))
          .all<Record<string, unknown>>(),
        db
          .prepare(
            `SELECT tm.id, tm.display_name
             FROM appointment_resources ar JOIN team_members tm ON tm.id = ar.team_member_id
             WHERE ar.appointment_id = ? ORDER BY tm.display_name`,
          )
          .bind(appointmentId)
          .all<Record<string, unknown>>(),
        listChangeOrders(db, { appointmentId }).catch(() => []),
        db
          .prepare(
            `SELECT ji.id, ji.category, ji.description, ji.status, ji.created_at,
                    tm.display_name AS reporter_name
             FROM job_issue_reports ji LEFT JOIN team_members tm ON tm.id = ji.team_member_id
             WHERE ji.appointment_id = ? ORDER BY ji.created_at DESC LIMIT 20`,
          )
          .bind(appointmentId)
          .all<Record<string, unknown>>()
          .catch(() => ({ results: [] as Array<Record<string, unknown>> })),
      ]);
      const invoiceRows = invoices.results ?? [];
      const paymentRows = payments.results ?? [];
      const rawPhotoRows = photos.results ?? [];
      const photoToken = context.env.PHOTO_OWNER_TOKEN?.trim() ?? '';
      const photoOrigin = context.env.PUBLIC_SITE_URL?.trim() || new URL(context.request.url).origin;
      const photoRows: Array<Record<string, unknown>> = await Promise.all(
        rawPhotoRows.map(async (row) => {
          const r2Key = String(row.r2_key ?? '');
          const viewUrl =
            photoToken && r2Key
              ? await buildPhotoViewUrl(photoOrigin, r2Key, photoToken, 3600).catch(() => null)
              : null;
          const safe: Record<string, unknown> = { ...row };
          delete safe.r2_key;
          return { ...safe, viewUrl } as Record<string, unknown>;
        }),
      );
      const communicationRows = communications.results ?? [];
      const moneyText = (value: unknown): string => {
        const cents = Number(value);
        return Number.isFinite(cents) ? `$${(cents / 100).toFixed(2)}` : '$0.00';
      };
      const label = (value: unknown): string => {
        const raw = String(value ?? '').replaceAll('_', ' ').trim();
        return raw ? raw.charAt(0).toUpperCase() + raw.slice(1) : '';
      };
      const timeline = [
        {
          at: String(job.start_at ?? ''),
          kind: 'job',
          title: `Service ${label(job.status)}`,
          detail: `Job ${String(job.reference ?? '')}`,
        },
        ...invoiceRows.map((row) => ({
          at: String(row.created_at ?? ''),
          kind: 'invoice',
          title: `${row.invoice_role === 'supplemental' ? 'Supplemental invoice' : 'Invoice'} ${String(row.number ?? '')}`.trim(),
          detail: `${moneyText(row.total_cents)} · ${label(row.status)}`,
        })),
        ...paymentRows.map((row) => {
          const tip = Number(row.tip_cents ?? 0);
          return {
            at: String(row.received_at || row.created_at || ''),
            kind: 'payment',
            title: `Payment ${label(row.status)}`,
            detail: `${moneyText(row.amount_cents)}${tip > 0 ? ` including ${moneyText(tip)} gratuity` : ''} via ${label(row.provider)}`,
          };
        }),
        ...(documents.results ?? []).map((row) => ({
          at: String(row.executed_at || row.created_at || ''),
          kind: 'agreement',
          title: row.executed_at ? 'Agreement executed' : 'Agreement request',
          detail: `${String(row.packet_name || row.bundle_code || 'Agreement')} · ${label(row.status)}`,
        })),
        ...photoRows.map((row) => ({
          at: String(row.created_at ?? ''),
          kind: 'photo',
          title: 'Photo added',
          detail: label(row.kind),
        })),
        ...communicationRows.map((row) => ({
          at: String(row.created_at ?? ''),
          kind: 'communication',
          title: `${label(row.channel)} ${label(row.direction)}`,
          detail: `${label(row.status)}${row.subject ? ` · ${String(row.subject)}` : row.template ? ` · ${String(row.template)}` : ''}`,
        })),
      ]
        .filter((event) => event.at)
        .sort((left, right) => right.at.localeCompare(left.at));
      return json({
        ok: true,
        job,
        invoice: job.invoice_id
          ? {
              id: job.invoice_id,
              number: job.invoice_number,
              status: job.invoice_status,
              totalCents: job.invoice_total_cents,
              balanceCents: job.invoice_balance_cents,
            }
          : null,
        documents: documents.results ?? [],
        invoices: invoiceRows,
        payments: paymentRows,
        photos: photoRows,
        communications: communicationRows,
        crew: crew.results ?? [],
        changeOrders,
        issueReports: issueReports.results ?? [],
        timeline: [
          ...changeOrders.map((changeOrder) => ({
            at: String(changeOrder.created_at ?? ''),
            kind: 'change_order',
            title: `Change order ${String(changeOrder.reference ?? '')}`,
            detail: `${moneyText(changeOrder.adjustment_cents)} · ${label(changeOrder.effective_status)}`,
          })),
          ...timeline,
        ].sort((left, right) => right.at.localeCompare(left.at)),
      });
    }
    if (view === 'availability') {
      const actor = await requireActor(db, context.request, 'booking.write');
      const availability = await manualAvailability(context.env, db, actor, {
        customerId: url.searchParams.get('customerId') ?? '',
        propertyId: url.searchParams.get('propertyId') ?? '',
        date: url.searchParams.get('date') ?? '',
        durationMinutes: url.searchParams.get('durationMinutes') ?? '',
        crewSize: url.searchParams.get('crewSize') ?? '',
        teamMemberIds: (url.searchParams.get('teamMemberIds') ?? '').split(',').filter(Boolean),
      });
      return json({ ok: true, availability });
    }
    const actor = await requireActor(db, context.request, 'booking.read');
    const customerId = text(url.searchParams.get('customerId'), 100);
    if (!customerId) return json({ ok: false, error: 'customer_required' }, 400);
    return json({ ok: true, ...(await contextFor(db, actor, customerId)) });
  } catch (error) {
    return json(
      { ok: false, error: error instanceof AdminAuthError ? error.code : 'booking_context_failed' },
      error instanceof AdminAuthError ? error.status : 500,
    );
  }
}

async function invoiceForRequest(
  env: Env,
  db: NonNullable<ReturnType<typeof adminDb>>,
  actor: AdminActor,
  requestId: string,
  paymentLinkRequested: boolean,
): Promise<Record<string, unknown>> {
  const row = await db
    .prepare(
      `SELECT r.*, a.id AS appointment_id, e.total_cents, e.service_code, e.labor_hours,
              s.name AS service_name
       FROM booking_requests r
       LEFT JOIN appointments a ON a.booking_request_id = r.id
       LEFT JOIN estimates e ON e.quote_reference = r.quote_reference
       LEFT JOIN services s ON s.code = e.service_code
       WHERE r.id = ? LIMIT 1`,
    )
    .bind(requestId)
    .first<Record<string, unknown>>();
  if (!row) throw new AdminAuthError(404, 'request_not_found');
  if (!row.customer_id) throw new AdminAuthError(400, 'request_customer_incomplete');
  const total = Number(row.total_cents);
  if (!Number.isFinite(total) || total <= 0) throw new AdminAuthError(409, 'request_not_priced');
  const existing = await db
    .prepare('SELECT id, number FROM invoices WHERE booking_request_id = ? OR (booking_request_id IS NULL AND appointment_id = ?) LIMIT 1')
    .bind(requestId, String(row.appointment_id ?? ''))
    .first<{ id: string; number: string }>();
  const invoice = existing
    ? { id: existing.id, number: existing.number, totalCents: total }
      : await createInvoice(db, actor, {
        customerId: String(row.customer_id),
        propertyId: row.property_id ?? undefined,
        appointmentId: row.appointment_id ?? undefined,
        bookingRequestId: requestId,
        serviceCode: String(row.service_code ?? ''),
        issueDate: new Date().toISOString().slice(0, 10),
        lines: [
          {
            kind: 'service',
            description: `${String(row.service_name ?? 'Cleaning service')} — ${String(row.quote_reference ?? requestId)}`,
            quantity: 1,
            unitAmountCents: total,
            totalCents: total,
          },
        ],
        notes: 'Preliminary manual booking invoice. Tax and any final adjustment are confirmed on the final invoice.',
      });
  let paymentLink: Record<string, unknown> | null = null;
  let paymentLinkError = '';
  if (paymentLinkRequested) {
    try {
      paymentLink = { ...(await createInvoicePaymentLink(db, actor, invoice.id, env)) };
    } catch (error) {
      paymentLinkError = error instanceof AdminAuthError ? error.code : 'payment_link_failed';
    }
  }
  await audit(db, {
    actorUserId: actor.id,
    action: 'booking.manual_invoice',
    entityType: 'invoice',
    entityId: invoice.id,
    detail: `${requestId}:${paymentLinkRequested ? 'link' : 'no_link'}:${paymentLinkError}`,
  });
  return { invoice, ...(paymentLink ? { paymentLink } : {}), ...(paymentLinkError ? { paymentLinkError } : {}) };
}

async function invoiceForAppointment(
  env: Env,
  db: NonNullable<ReturnType<typeof adminDb>>,
  actor: AdminActor,
  appointmentId: string,
  paymentLinkRequested: boolean,
): Promise<Record<string, unknown>> {
  const row = await db
    .prepare(
      `SELECT a.*, e.total_cents, e.service_code, e.subtotal_cents, e.discount_cents, e.input_snapshot_json,
              s.name AS service_name
       FROM appointments a
       LEFT JOIN estimates e ON e.id = a.estimate_id
       LEFT JOIN services s ON s.code = e.service_code
       WHERE a.id = ? LIMIT 1`,
    )
    .bind(appointmentId)
    .first<Record<string, unknown>>();
  if (!row) throw new AdminAuthError(404, 'appointment_not_found');
  if (String(row.status) !== 'completed') throw new AdminAuthError(409, 'appointment_not_completed');
  const recurringPlanId = text(row.recurring_plan_id);
  const recurringSnapshot = recurringPlanId
    ? await loadOrCaptureRecurringAppointmentSnapshot(db, appointmentId)
    : null;
  const estimateTotal = Number(row.total_cents);
  const total = recurringSnapshot ? recurringSnapshot.totalPriceCents : estimateTotal;
  if (!Number.isFinite(total) || total <= 0) throw new AdminAuthError(409, 'appointment_not_priced');
  const existing = await db
    .prepare('SELECT id, number, total_cents FROM invoices WHERE appointment_id = ? LIMIT 1')
    .bind(appointmentId)
    .first<{ id: string; number: string; total_cents: number }>();
  let invoice: { id: string; number: string; totalCents: number };
  let createdNewInvoice = false;
  if (existing) {
    invoice = {
      id: existing.id,
      number: existing.number,
      totalCents: Math.max(0, Number(existing.total_cents) || total),
    };
  } else {
    if (recurringSnapshot?.taxResolutionRequired) {
      throw new AdminAuthError(409, 'recurring_addon_tax_unresolved');
    }
    const timeZone = String(row.timezone ?? 'America/Chicago');
    const serviceDate = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date(String(row.start_at)));
    let estimateFields: Record<string, unknown> = {};
    try {
      estimateFields = JSON.parse(String(row.input_snapshot_json ?? '{}')) as Record<string, unknown>;
    } catch {
      estimateFields = {};
    }
    const serviceCode = recurringSnapshot
      ? recurringSnapshot.serviceCode || 'residential-cleaning'
      : text(row.service_code);
    const serviceName = recurringSnapshot
      ? 'Residential cleaning'
      : String(estimateFields.service_label ?? row.service_name ?? 'Cleaning service');
    const lines: Array<Record<string, unknown>> = recurringSnapshot
      ? recurringSnapshotInvoiceLines(recurringSnapshot, {
          serviceName,
          serviceDate,
          reference: String(row.reference ?? appointmentId),
        }).lines
      : [];
    if (lines.length === 0) {
      lines.push({
        kind: 'service',
        description: `${serviceName} - ${serviceDate} - ${String(row.reference ?? appointmentId)}`,
        quantity: 1,
        unitAmountCents: total,
        totalCents: total,
      });
    }
    invoice = await createInvoice(db, actor, {
      customerId: String(row.customer_id),
      propertyId: row.property_id ?? undefined,
      appointmentId,
      serviceCode,
      serviceLabel: serviceName,
      serviceDate,
      issueDate: new Date().toISOString().slice(0, 10),
      lines,
      ...(recurringSnapshot
        ? {
            recurringSnapshotJson: serializeRecurringVisitSnapshot(recurringSnapshot),
            taxSnapshotJson: recurringTaxSnapshotJson(recurringSnapshot),
          }
        : {}),
      notes: recurringSnapshot
        ? 'Invoice generated from a completed recurring visit snapshot (plan base price and add-ons captured at scheduling/visit scope). Add-on tax treatment is explicit; no tax is calculated automatically.'
        : 'Invoice generated from a recorded completed service at the agreed price. Tax and any final adjustment are confirmed on the final invoice.',
    });
    createdNewInvoice = true;
  }
  let paymentLink: Record<string, unknown> | null = null;
  let paymentLinkError = '';
  if (paymentLinkRequested) {
    try {
      paymentLink = { ...(await createInvoicePaymentLink(db, actor, invoice.id, env)) };
    } catch (error) {
      paymentLinkError = error instanceof AdminAuthError ? error.code : 'payment_link_failed';
    }
  }
  await audit(db, {
    actorUserId: actor.id,
    action: 'booking.completed_invoice_created',
    entityType: 'invoice',
    entityId: invoice.id,
    detail: `${appointmentId}:${paymentLinkRequested ? 'link' : 'no_link'}:${paymentLinkError}`,
  });
  const automaticCollection =
    createdNewInvoice &&
    recurringSnapshot &&
    env.ADMIN_STRIPE_AUTOMATIC_COLLECTION_ENABLED === 'true'
      ? await attemptAutomaticInvoiceCollection(db, invoice.id, env)
      : null;
  return {
    invoice,
    ...(paymentLink ? { paymentLink } : {}),
    ...(paymentLinkError ? { paymentLinkError } : {}),
    ...(automaticCollection ? { automaticCollection } : {}),
  };
}

export async function onRequestPost(context: { request: Request; env: Env }): Promise<Response> {
  const db = adminDb(context.env);
  if (!db) return json({ ok: false, error: 'database_not_configured' }, 503);
  try {
    const body = (await context.request.json().catch(() => ({}))) as Record<string, unknown>;
    const action = text(body.action, 40);
    if (!['quote', 'create', 'create_completed', 'confirm', 'cancel', 'reschedule', 'invoice', 'invoice_job', 'reconcile'].includes(action)) {
      return json({ ok: false, error: 'invalid_action' }, 400);
    }
    const permission = action === 'invoice' || action === 'invoice_job' ? 'finance.write' : 'booking.write';
    const actor = await requireActor(db, context.request, permission);
    requireCsrf(context.request, actor);

    if (action === 'reconcile') {
      const requestId = text(body.requestId, 120);
      const row = await db
        .prepare(
          `SELECT r.*, a.id AS appointment_id FROM booking_requests r
           LEFT JOIN appointments a ON a.booking_request_id = r.id WHERE r.id = ? LIMIT 1`,
        )
        .bind(requestId)
        .first<Record<string, unknown>>();
      if (!row) throw new AdminAuthError(404, 'request_not_found');
      if (actor.role !== 'owner' && row.branch_id && actor.branchId && row.branch_id !== actor.branchId) {
        throw new AdminAuthError(403, 'forbidden');
      }
      const teamMemberIds = Array.isArray(body.teamMemberIds)
        ? body.teamMemberIds.filter((value): value is string => typeof value === 'string')
        : [];
      if (String(row.hold_id ?? '').startsWith('manual_')) {
        const result = await confirmManualBooking(context.env, db, actor, requestId, teamMemberIds);
        return json({ ok: true, ...result, reconciled: true });
      }
      const reference = String(row.quote_reference ?? '');
      const commitment = await getBookingCommitmentByReference(db, reference);
      if (row.appointment_id) {
        if (commitment) {
          await markBookingCommitment(db, commitment.id, 'confirmed', {
            appointmentId: String(row.appointment_id),
          });
        }
        return json({ ok: true, alreadyConfirmed: true, appointmentId: String(row.appointment_id), reference });
      }
      if (!commitment?.calendarEventId) {
        return json({ ok: false, error: 'nothing_to_reconcile' }, 409);
      }
      const event = await getCalendarEvent(context.env, commitment.calendarEventId).catch(() => null);
      if (!event || event.status === 'cancelled') {
        await markBookingCommitment(db, commitment.id, 'failed', {
          error: 'calendar_event_missing_or_cancelled',
        }).catch(() => undefined);
        return json({ ok: false, error: 'calendar_event_missing_or_cancelled' }, 409);
      }
      await assertRequestConfirmable(db, actor, requestId);
      const result = await confirmRequest(
        db,
        actor,
        requestId,
        teamMemberIds,
        commitment.calendarEventId,
      );
      await markBookingCommitment(db, commitment.id, 'confirmed', {
        eventId: commitment.calendarEventId,
        appointmentId: result.appointmentId,
        attempts: commitment.attempts + 1,
      });
      await audit(db, {
        actorUserId: actor.id,
        action: 'booking.reconciled',
        entityType: 'appointment',
        entityId: result.appointmentId,
        detail: reference,
      });
      return json({ ok: true, ...result, reconciled: true });
    }

    if (action === 'quote') {
      return json({ ok: true, quote: await quoteManualBooking(context.env, db, actor, body) });
    }
    if (action === 'create') {
      const created = await createManualBooking(context.env, db, actor, body);
      return json({ ok: true, ...created }, 201);
    }
    if (action === 'create_completed') {
      const created = await createCompletedService(context.env, db, actor, body);
      return json({ ok: true, ...created }, 201);
    }
    if (action === 'invoice_job') {
      return json({
        ok: true,
        ...(await invoiceForAppointment(
          context.env,
          db,
          actor,
          text(body.appointmentId, 120),
          body.paymentLink === true,
        )),
      });
    }
    if (action === 'confirm') {
      const teamMemberIds = Array.isArray(body.teamMemberIds)
        ? body.teamMemberIds.filter((value): value is string => typeof value === 'string')
        : [];
      const confirmed = await confirmManualBooking(
        context.env,
        db,
        actor,
        text(body.requestId, 120),
        teamMemberIds,
      );
      return json({ ok: true, ...confirmed });
    }
    if (action === 'cancel') {
      const cancelled = await cancelManualBooking(
        context.env,
        db,
        actor,
        text(body.requestId, 120),
        text(body.reason, 500),
      );
      return json({ ...cancelled, ok: true });
    }
    if (action === 'reschedule') {
      const rescheduled = await rescheduleManualBooking(context.env, db, actor, text(body.requestId, 120), {
        date: text(body.date, 10),
        start: text(body.start, 40),
        end: text(body.end, 40),
        ...(Number(body.durationMinutes) ? { durationMinutes: Number(body.durationMinutes) } : {}),
        teamMemberIds: Array.isArray(body.teamMemberIds)
          ? body.teamMemberIds.filter((value): value is string => typeof value === 'string')
          : [],
      });
      return json({ ...rescheduled, ok: true });
    }
    return json({
      ok: true,
      ...(await invoiceForRequest(
        context.env,
        db,
        actor,
        text(body.requestId, 120),
        body.paymentLink === true,
      )),
    });
  } catch (error) {
    return json(
      { ok: false, error: error instanceof AdminAuthError ? error.code : 'booking_failed' },
      error instanceof AdminAuthError ? error.status : 500,
    );
  }
}
