import type { AdminActor } from './operations.ts';
import { AdminAuthError, audit } from './operations.ts';
import type { D1Database, D1PreparedStatement } from './d1.ts';
import { beginRefund, recomputeInvoiceFinancials } from './refunds.ts';
import { listInvoiceTips } from '../tips/service.ts';

function now(): string {
  return new Date().toISOString();
}

function text(value: unknown, max = 500): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function cents(value: unknown): number {
  return Math.max(0, Math.round(Number(value) * 100) || 0);
}

function scope(actor: AdminActor, column: string): { sql: string; bind: unknown[] } {
  if (actor.role === 'owner') return { sql: '', bind: [] };
  if (actor.branchId) return { sql: ` AND ${column} = ?`, bind: [actor.branchId] };
  return { sql: ' AND 1 = 0', bind: [] };
}

function id(prefix: string): string {
  return `${prefix}_${crypto.randomUUID()}`;
}

function dueDateFor(issueDate: string, serviceCode: string): string {
  if (!/(commercial|church)/i.test(serviceCode)) return issueDate;
  const date = new Date(`${issueDate}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 15);
  return date.toISOString().slice(0, 10);
}

function invoiceNumber(): string {
  const date = new Date();
  const stamp = date.toISOString().slice(0, 10).replaceAll('-', '');
  return `INV-${stamp}-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
}

export interface InvoiceListInput {
  status?: string;
  q?: string;
  limit?: number;
  offset?: number;
  sort?: string;
}

const INVOICE_SORTS: Record<string, string> = {
  created_at: 'i.created_at DESC, i.id ASC',
  due_date: 'i.due_date ASC, i.created_at DESC, i.id ASC',
  balance: 'i.balance_cents DESC, i.created_at DESC, i.id ASC',
  status: 'i.status ASC, i.created_at DESC, i.id ASC',
};

function invoiceFilters(actor: AdminActor, input: InvoiceListInput): { sql: string; bind: unknown[] } {
  const status = text(input.status, 20);
  const q = text(input.q, 120);
  const branch = scope(actor, 'i.branch_id');
  return {
    sql: `WHERE (? = '' OR i.status = ?)
         AND (? = '' OR i.number LIKE ? OR c.first_name LIKE ? OR c.last_name LIKE ?)
         ${branch.sql}`,
    bind: [status, status, q, `%${q}%`, `%${q}%`, `%${q}%`, ...branch.bind],
  };
}

export function invoicePageBounds(input: InvoiceListInput): { limit: number; offset: number; sort: string } {
  const limit = Math.min(Math.max(Number(input.limit) || 25, 1), 200);
  const offset = Math.max(Number(input.offset) || 0, 0);
  const sort = INVOICE_SORTS[input.sort ?? ''] ? String(input.sort) : 'created_at';
  return { limit, offset, sort };
}

export async function listInvoices(
  db: D1Database,
  actor: AdminActor,
  input: InvoiceListInput = {},
): Promise<Array<Record<string, unknown>>> {
  const bounds = invoicePageBounds(input);
  const filter = invoiceFilters(actor, input);
  const result = await db
    .prepare(
      `SELECT i.*, c.first_name, c.last_name, p.line1, p.city
       FROM invoices i JOIN customers c ON c.id = i.customer_id
       LEFT JOIN properties p ON p.id = i.property_id
       ${filter.sql}
       ORDER BY ${INVOICE_SORTS[bounds.sort]} LIMIT ? OFFSET ?`,
    )
    .bind(...filter.bind, bounds.limit, bounds.offset)
    .all();
  return result.results ?? [];
}

export async function countInvoices(
  db: D1Database,
  actor: AdminActor,
  input: InvoiceListInput = {},
): Promise<number> {
  const filter = invoiceFilters(actor, input);
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS count FROM invoices i JOIN customers c ON c.id = i.customer_id
       ${filter.sql}`,
    )
    .bind(...filter.bind)
    .first<{ count: number }>();
  return Number(row?.count ?? 0);
}

export async function getInvoice(
  db: D1Database,
  actor: AdminActor,
  invoiceId: string,
): Promise<Record<string, unknown> | null> {
  const branch = scope(actor, 'i.branch_id');
  const invoice = await db
    .prepare(
      `SELECT i.*, c.first_name, c.last_name, c.company_name,
              COALESCE(NULLIF(i.service_label, ''), s.name) AS service_name,
              (SELECT value FROM customer_contacts
               WHERE customer_contacts.customer_id = c.id AND customer_contacts.kind = 'email'
               ORDER BY is_primary DESC, created_at ASC LIMIT 1) AS customer_email,
              (SELECT value FROM customer_contacts
               WHERE customer_contacts.customer_id = c.id AND customer_contacts.kind = 'phone'
               ORDER BY is_primary DESC, created_at ASC LIMIT 1) AS customer_phone,
              p.line1, p.line2, p.city, p.state, p.postal_code
       FROM invoices i JOIN customers c ON c.id = i.customer_id
       LEFT JOIN services s ON s.code = i.service_code
       LEFT JOIN properties p ON p.id = i.property_id
       WHERE i.id = ? ${branch.sql} LIMIT 1`,
    )
    .bind(invoiceId, ...branch.bind)
    .first();
  if (!invoice) return null;
  const [lines, payments, refunds, credits, receipts, tips] = await Promise.all([
    db.prepare('SELECT * FROM invoice_lines WHERE invoice_id = ? ORDER BY sort_order').bind(invoiceId).all(),
    db.prepare('SELECT id, provider, status, amount_cents, service_cents, tip_cents, received_at, created_at FROM payments WHERE invoice_id = ? ORDER BY created_at DESC').bind(invoiceId).all(),
    db.prepare('SELECT r.* FROM refunds r JOIN payments p ON p.id = r.payment_id WHERE p.invoice_id = ? ORDER BY r.created_at DESC').bind(invoiceId).all(),
    db.prepare('SELECT * FROM credits WHERE customer_id = ? ORDER BY created_at DESC').bind(invoice.customer_id).all(),
    db.prepare('SELECT * FROM payment_receipts WHERE invoice_id = ? ORDER BY created_at DESC LIMIT 10').bind(invoiceId).all(),
    listInvoiceTips(db, invoiceId),
  ]);
  return { invoice, lines: lines.results ?? [], payments: payments.results ?? [], refunds: refunds.results ?? [], credits: credits.results ?? [], receipts: receipts.results ?? [], tips };
}

export async function createInvoice(
  db: D1Database,
  actor: AdminActor,
  input: Record<string, unknown>,
): Promise<{ id: string; number: string; totalCents: number }> {
  const customerId = text(input.customerId, 100);
  if (!customerId) throw new AdminAuthError(400, 'customer_required');
  const customer = await db
    .prepare(`SELECT c.id, c.primary_branch_id FROM customers c WHERE c.id = ? ${scope(actor, 'c.primary_branch_id').sql} LIMIT 1`)
    .bind(customerId, ...scope(actor, 'c.primary_branch_id').bind)
    .first<{ id: string; primary_branch_id: string | null }>();
  if (!customer) throw new AdminAuthError(404, 'customer_not_found');
  const propertyId = text(input.propertyId, 100) || null;
  const appointmentId = text(input.appointmentId, 100) || null;
  const bookingRequestId = text(input.bookingRequestId, 120) || null;
  const invoiceRole = input.invoiceRole === 'supplemental' ? 'supplemental' : 'primary';
  const relatedInvoiceId = text(input.relatedInvoiceId, 100) || null;
  if (bookingRequestId) {
    const existing = await db
      .prepare('SELECT id, number, total_cents FROM invoices WHERE booking_request_id = ? LIMIT 1')
      .bind(bookingRequestId)
      .first<{ id: string; number: string; total_cents: number }>();
    if (existing) {
      return { id: existing.id, number: existing.number, totalCents: Number(existing.total_cents) };
    }
  }
  if (appointmentId && invoiceRole === 'primary') {
    const existing = await db
      .prepare("SELECT id, number, total_cents FROM invoices WHERE appointment_id = ? AND invoice_role = 'primary' LIMIT 1")
      .bind(appointmentId)
      .first<{ id: string; number: string; total_cents: number }>();
    if (existing) {
      return { id: existing.id, number: existing.number, totalCents: Number(existing.total_cents) };
    }
  }
  if (relatedInvoiceId) {
    const related = await db
      .prepare('SELECT id, customer_id, appointment_id FROM invoices WHERE id = ? LIMIT 1')
      .bind(relatedInvoiceId)
      .first<{ id: string; customer_id: string; appointment_id: string | null }>();
    if (!related || related.customer_id !== customerId) {
      throw new AdminAuthError(400, 'invoice_related_invalid');
    }
    if (appointmentId && related.appointment_id && related.appointment_id !== appointmentId) {
      throw new AdminAuthError(400, 'invoice_related_appointment_mismatch');
    }
  }
  if (propertyId) {
    const property = await db.prepare('SELECT id FROM properties WHERE id = ? AND customer_id = ? LIMIT 1').bind(propertyId, customerId).first();
    if (!property) throw new AdminAuthError(400, 'invoice_property_invalid');
  }
  if (appointmentId) {
    const appointment = await db.prepare('SELECT id FROM appointments WHERE id = ? AND customer_id = ? LIMIT 1').bind(appointmentId, customerId).first();
    if (!appointment) throw new AdminAuthError(400, 'invoice_appointment_invalid');
  }
  if (bookingRequestId) {
    const request = await db.prepare('SELECT id FROM booking_requests WHERE id = ? AND customer_id = ? LIMIT 1').bind(bookingRequestId, customerId).first();
    if (!request) throw new AdminAuthError(400, 'invoice_booking_request_invalid');
  }
  const lines = Array.isArray(input.lines) ? input.lines : [];
  if (lines.length === 0) throw new AdminAuthError(400, 'invoice_lines_required');
  const issueDate = text(input.issueDate, 10) || new Date().toISOString().slice(0, 10);
  const serviceCode = text(input.serviceCode, 80);
  const serviceDate = text(input.serviceDate, 10);
  const serviceLabel = text(input.serviceLabel, 120);
  if (serviceCode) {
    const service = await db
      .prepare('SELECT code FROM services WHERE code = ? AND active = 1 LIMIT 1')
      .bind(serviceCode)
      .first();
    if (!service) throw new AdminAuthError(400, 'invoice_service_invalid');
  }
  if (serviceDate) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(serviceDate)) throw new AdminAuthError(400, 'invoice_service_date_invalid');
    const timeZone = customer.primary_branch_id === 'branch_tampa' ? 'America/New_York' : 'America/Chicago';
    const today = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
    if (serviceDate > today) throw new AdminAuthError(400, 'invoice_service_date_future');
  }
  const dueDate = text(input.dueDate, 10) || dueDateFor(issueDate, serviceCode);
  let subtotal = 0;
  let discount = 0;
  let tax = 0;
  const normalized: Array<{ description: string; quantity: number; unit: number; total: number; kind: string }> = [];
  for (const line of lines.slice(0, 50)) {
    const record = line as Record<string, unknown>;
    const quantity = Math.max(0, Number(record.quantity) || 1);
    const unit = Math.round(Number(record.unitAmountCents) || 0);
    const total = Math.round(Number(record.totalCents) || quantity * unit);
    const kind = ['service', 'extra', 'discount', 'tax', 'credit', 'adjustment'].includes(String(record.kind))
      ? String(record.kind)
      : 'service';
    const description = text(record.description, 300);
    if (!description) throw new AdminAuthError(400, 'invoice_line_description_required');
    if (total < 0 || unit < 0) throw new AdminAuthError(400, 'invoice_amount_invalid');
    if (kind === 'discount') discount += total;
    else if (kind === 'tax') tax += total;
    else subtotal += total;
    normalized.push({ description, quantity, unit, total, kind });
  }
  const totalCents = Math.max(0, subtotal - discount + tax);
  const invoiceId = id('invoice');
  const number = invoiceNumber();
  const recurringSnapshotJson = text(input.recurringSnapshotJson, 20000) || '{}';
  const taxSnapshotJson = text(input.taxSnapshotJson, 20000) || '{}';
  const statements = [
    db
      .prepare(
        `INSERT INTO invoices
         (id, branch_id, customer_id, property_id, appointment_id, number, status, issue_date, due_date,
          service_code, service_label, service_date, subtotal_cents, discount_cents, tax_cents, total_cents, amount_paid_cents, balance_cents,
          booking_request_id, invoice_role, related_invoice_id, created_by_admin_user_id,
          recurring_snapshot_json, tax_snapshot_json)
         VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        invoiceId,
        customer.primary_branch_id,
        customerId,
        propertyId,
        appointmentId,
        number,
        issueDate,
        dueDate,
        serviceCode,
        serviceLabel || null,
        serviceDate || null,
        subtotal,
        discount,
        tax,
        totalCents,
        totalCents,
        bookingRequestId,
        invoiceRole,
        relatedInvoiceId,
        actor.id,
        recurringSnapshotJson,
        taxSnapshotJson,
      ),
  ];
  for (const [index, line] of normalized.entries()) {
    statements.push(
      db
        .prepare(
          `INSERT INTO invoice_lines (id, invoice_id, kind, description, quantity, unit_amount_cents, total_cents, sort_order)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(id('line'), invoiceId, line.kind, line.description, line.quantity, line.unit, line.total, index),
    );
  }
  const additional = input.additionalStatements;
  if (typeof additional === 'function') {
    const extra = (
      additional as (invoice: {
        id: string;
        number: string;
        totalCents: number;
      }) => D1PreparedStatement[]
    )({ id: invoiceId, number, totalCents });
    if (Array.isArray(extra)) statements.push(...extra);
  }
  // One transaction keeps the invoice, its lines and any caller-owned linkage
  // (for example a commercial contract period) from partially committing.
  if (db.batch) await db.batch(statements);
  else for (const statement of statements) await statement.run();
  await audit(db, { actorUserId: actor.id, action: 'invoice.created', entityType: 'invoice', entityId: invoiceId });
  return { id: invoiceId, number, totalCents };
}

export async function updateInvoiceStatus(
  db: D1Database,
  actor: AdminActor,
  invoiceId: string,
  status: string,
): Promise<void> {
  if (!['draft', 'open', 'void', 'overdue'].includes(status)) throw new AdminAuthError(400, 'invoice_status_invalid');
  const invoice = await db
    .prepare(`SELECT * FROM invoices WHERE id = ? ${scope(actor, 'branch_id').sql} LIMIT 1`)
    .bind(invoiceId, ...scope(actor, 'branch_id').bind)
    .first<Record<string, unknown>>();
  if (!invoice) throw new AdminAuthError(404, 'invoice_not_found');
  if (Number(invoice.amount_paid_cents) > 0 && status === 'void') throw new AdminAuthError(409, 'invoice_has_payments');
  if (status === 'void') {
    await db
      .prepare(
        'UPDATE invoices SET status = ?, payment_url = NULL, stripe_checkout_session_id = NULL, updated_at = ? WHERE id = ?',
      )
      .bind(status, now(), invoiceId)
      .run();
  } else {
    await db.prepare('UPDATE invoices SET status = ?, updated_at = ? WHERE id = ?').bind(status, now(), invoiceId).run();
  }
  await audit(db, { actorUserId: actor.id, action: 'invoice.status_updated', entityType: 'invoice', entityId: invoiceId, detail: status });
}

export async function recordPayment(
  db: D1Database,
  actor: AdminActor,
  input: Record<string, unknown>,
): Promise<{ id: string }> {
  const invoiceId = text(input.invoiceId, 100);
  const provider = text(input.provider, 20);
  if (!['cash', 'check', 'external'].includes(provider)) throw new AdminAuthError(400, 'payment_provider_invalid');
  const amount = cents(input.amount);
  if (amount <= 0) throw new AdminAuthError(400, 'payment_amount_invalid');
  const invoice = await db
    .prepare(`SELECT * FROM invoices WHERE id = ? ${scope(actor, 'branch_id').sql} LIMIT 1`)
    .bind(invoiceId, ...scope(actor, 'branch_id').bind)
    .first<Record<string, unknown>>();
  if (!invoice) throw new AdminAuthError(404, 'invoice_not_found');
  const paymentId = id('payment');
  const idempotency = text(input.idempotencyKey, 200) || id('idem');
  const previous = await db
    .prepare('SELECT id, invoice_id, amount_cents FROM payments WHERE idempotency_key = ? LIMIT 1')
    .bind(idempotency)
    .first<{ id: string; invoice_id: string | null; amount_cents: number }>();
  if (previous) {
    if (previous.invoice_id !== invoiceId || Number(previous.amount_cents) !== amount) {
      throw new AdminAuthError(409, 'payment_idempotency_conflict');
    }
    return { id: previous.id };
  }
  const balance = Number(invoice.balance_cents) || 0;
  if (amount > balance) throw new AdminAuthError(400, 'payment_exceeds_balance');
  await db
    .prepare(
      `INSERT INTO payments
       (id, branch_id, customer_id, invoice_id, provider, status, amount_cents, idempotency_key,
        received_at, created_by_admin_user_id, metadata_json)
       VALUES (?, ?, ?, ?, ?, 'succeeded', ?, ?, ?, ?, ?)`,
    )
    .bind(paymentId, invoice.branch_id, invoice.customer_id, invoiceId, provider, amount, idempotency, now(), actor.id, JSON.stringify({ note: text(input.note, 500), reference: text(input.reference, 120) }))
    .run();
  await recomputeInvoiceFinancials(db, invoiceId);
  await audit(db, { actorUserId: actor.id, action: 'payment.recorded', entityType: 'payment', entityId: paymentId, detail: `${provider}:${amount}` });
  return { id: paymentId };
}

export async function recordRefund(
  db: D1Database,
  actor: AdminActor,
  input: Record<string, unknown>,
): Promise<{ id: string }> {
  const paymentId = text(input.paymentId, 100);
  const payment = await db
    .prepare(`SELECT p.* FROM payments p WHERE p.id = ? AND p.provider <> 'stripe' ${scope(actor, 'p.branch_id').sql} LIMIT 1`)
    .bind(paymentId, ...scope(actor, 'p.branch_id').bind)
    .first<Record<string, unknown>>();
  if (!payment) throw new AdminAuthError(404, 'manual_payment_not_found');
  const amount = cents(input.amount);
  if (amount <= 0) throw new AdminAuthError(400, 'refund_amount_invalid');
  const idempotencyKey = text(input.idempotencyKey, 200) || id('refund-idem');
  const refund = await beginRefund(db, actor, {
    paymentId,
    amountCents: amount,
    reason: text(input.reason, 500),
    idempotencyKey,
    status: 'succeeded',
  });
  if (!refund.duplicate) {
    await audit(db, {
      actorUserId: actor.id,
      action: 'refund.recorded',
      entityType: 'refund',
      entityId: refund.id,
      detail: String(amount),
    });
  }
  return { id: refund.id };
}

export async function createCredit(
  db: D1Database,
  actor: AdminActor,
  input: Record<string, unknown>,
): Promise<{ id: string }> {
  const customerId = text(input.customerId, 100);
  const amount = cents(input.amount);
  if (!customerId || amount <= 0) throw new AdminAuthError(400, 'credit_fields_required');
  const customer = await db
    .prepare(`SELECT id FROM customers WHERE id = ? ${scope(actor, 'primary_branch_id').sql} LIMIT 1`)
    .bind(customerId, ...scope(actor, 'primary_branch_id').bind)
    .first();
  if (!customer) throw new AdminAuthError(404, 'customer_not_found');
  const creditId = id('credit');
  await db
    .prepare(
      `INSERT INTO credits (id, customer_id, source, original_amount_cents, remaining_cents, status, expires_at)
       VALUES (?, ?, ?, ?, ?, 'active', ?)`,
    )
    .bind(creditId, customerId, text(input.source, 80) || 'manual', amount, amount, text(input.expiresAt, 30) || null)
    .run();
  await audit(db, { actorUserId: actor.id, action: 'credit.created', entityType: 'credit', entityId: creditId });
  return { id: creditId };
}

export async function applyCreditToInvoice(
  db: D1Database,
  actor: AdminActor,
  input: Record<string, unknown>,
): Promise<{ id: string; appliedCents: number; remainingCents: number }> {
  const invoiceId = text(input.invoiceId, 100);
  const creditId = text(input.creditId, 100);
  if (!invoiceId || !creditId) throw new AdminAuthError(400, 'credit_fields_required');
  const invoice = await db
    .prepare(`SELECT * FROM invoices WHERE id = ? ${scope(actor, 'branch_id').sql} LIMIT 1`)
    .bind(invoiceId, ...scope(actor, 'branch_id').bind)
    .first<Record<string, unknown>>();
  if (!invoice) throw new AdminAuthError(404, 'invoice_not_found');
  const credit = await db
    .prepare('SELECT * FROM credits WHERE id = ? AND customer_id = ? LIMIT 1')
    .bind(creditId, String(invoice.customer_id ?? ''))
    .first<Record<string, unknown>>();
  if (!credit) throw new AdminAuthError(404, 'credit_not_found');
  if (String(credit.status) !== 'active') throw new AdminAuthError(409, 'credit_not_active');
  if (credit.expires_at && Date.parse(String(credit.expires_at)) <= Date.now()) {
    await db.prepare("UPDATE credits SET status = 'expired' WHERE id = ?").bind(creditId).run();
    throw new AdminAuthError(409, 'credit_expired');
  }
  const balance = Math.max(0, Number(invoice.balance_cents) || 0);
  if (balance <= 0) throw new AdminAuthError(409, 'invoice_already_paid');
  const remaining = Math.max(0, Number(credit.remaining_cents) || 0);
  const requested = input.amountCents === undefined ? balance : Math.round(Number(input.amountCents) || 0);
  const applied = Math.min(balance, remaining, requested);
  if (applied <= 0) throw new AdminAuthError(400, 'credit_amount_invalid');
  const applicationId = id('creditapp');
  const paymentId = id('payment');
  const nextRemaining = remaining - applied;
  const statements = [
    db
      .prepare(
        `INSERT INTO payments
         (id, branch_id, customer_id, invoice_id, provider, status, amount_cents, idempotency_key,
          received_at, created_by_admin_user_id, metadata_json)
         VALUES (?, ?, ?, ?, 'external', 'succeeded', ?, ?, ?, ?, ?)`,
      )
      .bind(
        paymentId,
        invoice.branch_id,
        invoice.customer_id,
        invoiceId,
        applied,
        `credit:${creditId}:${invoiceId}`,
        now(),
        actor.id,
        JSON.stringify({ payment_method: 'customer_credit', credit_id: creditId }),
      ),
    db
      .prepare(
        `INSERT INTO credit_applications (id, credit_id, invoice_id, payment_id, amount_cents, applied_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .bind(applicationId, creditId, invoiceId, paymentId, applied, now()),
    db
      .prepare('UPDATE credits SET remaining_cents = ?, status = ? WHERE id = ?')
      .bind(nextRemaining, nextRemaining === 0 ? 'used' : 'active', creditId),
  ];
  if (db.batch) await db.batch(statements);
  else for (const statement of statements) await statement.run();
  await recomputeInvoiceFinancials(db, invoiceId);
  await audit(db, {
    actorUserId: actor.id,
    action: 'credit.applied',
    entityType: 'credit_application',
    entityId: applicationId,
    detail: `${creditId}:${invoiceId}:${applied}`,
  });
  return { id: applicationId, appliedCents: applied, remainingCents: nextRemaining };
}

export async function listCustomerCredits(
  db: D1Database,
  actor: AdminActor,
  customerId: string,
): Promise<Array<Record<string, unknown>>> {
  const customer = await db
    .prepare(`SELECT id FROM customers WHERE id = ? ${scope(actor, 'primary_branch_id').sql} LIMIT 1`)
    .bind(customerId, ...scope(actor, 'primary_branch_id').bind)
    .first();
  if (!customer) throw new AdminAuthError(404, 'customer_not_found');
  const rows = await db
    .prepare(
      `SELECT id, source, original_amount_cents, remaining_cents, status, expires_at, created_at
       FROM credits WHERE customer_id = ? ORDER BY created_at DESC LIMIT 100`,
    )
    .bind(customerId)
    .all();
  return rows.results ?? [];
}

export async function financeSummary(
  db: D1Database,
  actor: AdminActor,
): Promise<Record<string, unknown>> {
  const branch = scope(actor, 'branch_id');
  const [invoices, payments, outstanding, gifts] = await Promise.all([
    db.prepare(`SELECT COUNT(*) AS count, COALESCE(SUM(total_cents),0) AS total FROM invoices WHERE 1=1 ${branch.sql}`).bind(...branch.bind).first<Record<string, number>>(),
    db.prepare(`SELECT COUNT(*) AS count, COALESCE(SUM(amount_cents),0) AS total FROM payments WHERE status = 'succeeded' ${branch.sql}`).bind(...branch.bind).first<Record<string, number>>(),
    db.prepare(`SELECT COALESCE(SUM(balance_cents),0) AS total FROM invoices WHERE status IN ('open','partially_paid','overdue') ${branch.sql}`).bind(...branch.bind).first<Record<string, number>>(),
    db.prepare(`SELECT COUNT(*) AS count, COALESCE(SUM(balance_cents),0) AS balance FROM gift_certificates WHERE status = 'active' ${branch.sql}`).bind(...branch.bind).first<Record<string, number>>(),
  ]);
  return { invoices, payments, outstanding, gifts };
}
