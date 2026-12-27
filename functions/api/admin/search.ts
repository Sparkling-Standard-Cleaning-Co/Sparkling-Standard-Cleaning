import { adminDb, type AdminDbEnv } from '../../../src/lib/admin/d1.ts';
import {
  AdminAuthError,
  requireActor,
  type AdminActor,
} from '../../../src/lib/admin/operations.ts';

interface Env extends AdminDbEnv {}

interface SearchResult {
  type: 'customer' | 'lead' | 'job' | 'invoice' | 'document' | 'property' | 'estimate' | 'recurring_plan';
  id: string;
  title: string;
  subtitle: string;
  view: string;
  at?: string;
  amountCents?: number;
  customerId?: string;
  tab?: string;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function scope(actor: AdminActor, column: string): { sql: string; bind: unknown[] } {
  if (actor.role === 'owner') return { sql: '', bind: [] };
  if (actor.branchId) return { sql: ` AND ${column} = ?`, bind: [actor.branchId] };
  return { sql: ' AND 1 = 0', bind: [] };
}

function can(actor: AdminActor, permission: string): boolean {
  return actor.role === 'owner' || actor.permissions.includes(permission);
}

function label(value: unknown): string {
  const raw = String(value ?? '').replaceAll('_', ' ').trim();
  return raw ? raw.charAt(0).toUpperCase() + raw.slice(1) : '';
}

function customerName(row: Record<string, unknown>): string {
  return (
    [row.first_name, row.last_name].filter(Boolean).join(' ').trim() ||
    String(row.company_name ?? '').trim() ||
    'Customer'
  );
}

export async function onRequestGet(context: { request: Request; env: Env }): Promise<Response> {
  const db = adminDb(context.env);
  if (!db) return json({ ok: false, error: 'database_not_configured' }, 503);
  try {
    const actor = await requireActor(db, context.request);
    const url = new URL(context.request.url);
    const q = (url.searchParams.get('q') ?? '').trim().slice(0, 120);
    if (q.length < 2) return json({ ok: true, query: q, results: [] });
    const needle = q.toLowerCase();
    const results: SearchResult[] = [];

    const searches: Array<Promise<void>> = [];

    if (can(actor, 'customer.read')) {
      searches.push(
        (async () => {
          const branch = scope(actor, 'c.primary_branch_id');
          const rows = await db
            .prepare(
              `SELECT c.id, c.first_name, c.last_name, c.company_name, c.status,
                      (SELECT value FROM customer_contacts cc WHERE cc.customer_id = c.id AND cc.kind = 'email' ORDER BY cc.is_primary DESC LIMIT 1) AS email,
                      (SELECT value FROM customer_contacts cc WHERE cc.customer_id = c.id AND cc.kind = 'phone' ORDER BY cc.is_primary DESC LIMIT 1) AS phone
               FROM customers c
               WHERE c.source <> 'financial_system'
                 AND (
                   instr(lower(COALESCE(c.first_name, '') || ' ' || COALESCE(c.last_name, '')), ?) > 0
                   OR instr(lower(COALESCE(c.company_name, '')), ?) > 0
                   OR EXISTS (SELECT 1 FROM customer_contacts cc WHERE cc.customer_id = c.id AND instr(lower(cc.normalized_value), ?) > 0)
                   OR EXISTS (SELECT 1 FROM properties p WHERE p.customer_id = c.id AND instr(lower(COALESCE(p.line1, '') || ' ' || COALESCE(p.city, '') || ' ' || COALESCE(p.postal_code, '')), ?) > 0)
                 )${branch.sql}
               ORDER BY c.created_at DESC LIMIT 5`,
            )
            .bind(needle, needle, needle, needle, ...branch.bind)
            .all<Record<string, unknown>>()
            .catch(() => ({ results: [] as Array<Record<string, unknown>> }));
          for (const row of rows.results ?? []) {
            results.push({
              type: 'customer',
              id: String(row.id),
              title: customerName(row),
              subtitle: [label(row.status), String(row.email || row.phone || '')].filter(Boolean).join(' · '),
              view: 'customers',
            });
          }
        })(),
      );
    }

    if (can(actor, 'lead.read')) {
      searches.push(
        (async () => {
          const branch = scope(actor, 'l.branch_id');
          const rows = await db
            .prepare(
              `SELECT l.id, l.quote_reference, l.request_type, l.status, l.created_at,
                      c.first_name, c.last_name, c.company_name
               FROM leads l LEFT JOIN customers c ON c.id = l.customer_id
               WHERE l.is_test = 0 AND l.is_duplicate = 0 AND l.status <> 'archived'
                 AND (
                   instr(lower(COALESCE(l.quote_reference, '')), ?) > 0
                   OR instr(lower(COALESCE(l.payload_json, '')), ?) > 0
                   OR instr(lower(COALESCE(c.first_name, '') || ' ' || COALESCE(c.last_name, '')), ?) > 0
                   OR instr(lower(COALESCE(c.company_name, '')), ?) > 0
                 )${branch.sql}
               ORDER BY l.created_at DESC LIMIT 5`,
            )
            .bind(needle, needle, needle, needle, ...branch.bind)
            .all<Record<string, unknown>>()
            .catch(() => ({ results: [] as Array<Record<string, unknown>> }));
          for (const row of rows.results ?? []) {
            const name = [row.first_name, row.last_name].filter(Boolean).join(' ').trim();
            results.push({
              type: 'lead',
              id: String(row.id),
              title: String(row.quote_reference || name || 'Inquiry'),
              subtitle: [name && name !== row.quote_reference ? name : '', label(row.request_type), label(row.status)]
                .filter(Boolean)
                .join(' · '),
              view: 'leads',
              at: String(row.created_at ?? ''),
            });
          }
        })(),
      );
    }

    if (can(actor, 'customer.read')) {
      searches.push(
        (async () => {
          const branch = scope(actor, 'c.primary_branch_id');
          const rows = await db
            .prepare(
              `SELECT p.id, p.customer_id, p.label, p.line1, p.line2, p.city, p.state, p.postal_code, p.status,
                      c.first_name, c.last_name, c.company_name
               FROM properties p JOIN customers c ON c.id = p.customer_id
               WHERE p.status <> 'archived' AND c.source <> 'financial_system'
                 AND (
                   instr(lower(COALESCE(p.label, '')), ?) > 0
                   OR instr(lower(COALESCE(p.line1, '') || ' ' || COALESCE(p.line2, '') || ' ' || COALESCE(p.city, '') || ' ' || COALESCE(p.state, '') || ' ' || COALESCE(p.postal_code, '')), ?) > 0
                   OR instr(lower(COALESCE(c.first_name, '') || ' ' || COALESCE(c.last_name, '')), ?) > 0
                 )${branch.sql}
               ORDER BY p.updated_at DESC LIMIT 5`,
            )
            .bind(needle, needle, needle, ...branch.bind)
            .all<Record<string, unknown>>()
            .catch(() => ({ results: [] as Array<Record<string, unknown>> }));
          for (const row of rows.results ?? []) {
            results.push({
              type: 'property',
              id: String(row.id),
              title: `${String(row.label || 'Service property')} — ${String(row.line1 || '')}`.trim(),
              subtitle: `${customerName(row)} · ${[row.city, row.state, row.postal_code].filter(Boolean).join(' ')}`.trim(),
              view: 'customers',
              customerId: String(row.customer_id),
              tab: 'properties',
            });
          }
        })(),
      );
      searches.push(
        (async () => {
          const branch = scope(actor, 'c.primary_branch_id');
          const rows = await db
            .prepare(
              `SELECT rp.id, rp.customer_id, rp.frequency, rp.status, rp.ongoing_price_cents, rp.next_visit_date,
                      c.first_name, c.last_name, c.company_name
               FROM recurring_plans rp JOIN customers c ON c.id = rp.customer_id
               WHERE c.source <> 'financial_system'
                 AND (
                   instr(lower(COALESCE(rp.frequency, '')), ?) > 0
                   OR instr(lower(COALESCE(rp.service_code, '')), ?) > 0
                   OR instr(lower(COALESCE(c.first_name, '') || ' ' || COALESCE(c.last_name, '')), ?) > 0
                   OR instr(lower(COALESCE(c.company_name, '')), ?) > 0
                 )${branch.sql}
               ORDER BY rp.created_at DESC LIMIT 5`,
            )
            .bind(needle, needle, needle, needle, ...branch.bind)
            .all<Record<string, unknown>>()
            .catch(() => ({ results: [] as Array<Record<string, unknown>> }));
          for (const row of rows.results ?? []) {
            results.push({
              type: 'recurring_plan',
              id: String(row.id),
              title: `Recurring ${label(row.frequency)} plan`,
              subtitle: `${customerName(row)} · ${label(row.status)}${row.next_visit_date ? ` · next ${String(row.next_visit_date)}` : ''}`,
              view: 'customers',
              customerId: String(row.customer_id),
              tab: 'schedule',
            });
          }
        })(),
      );
    }

    if (can(actor, 'finance.read')) {
      searches.push(
        (async () => {
          const branch = scope(actor, 'c.primary_branch_id');
          const rows = await db
            .prepare(
              `SELECT e.id, e.customer_id, e.quote_reference, e.status, e.total_cents, e.created_at,
                      c.first_name, c.last_name, c.company_name
               FROM estimates e JOIN customers c ON c.id = e.customer_id
               WHERE c.source <> 'financial_system'
                 AND (
                   instr(lower(COALESCE(e.quote_reference, '')), ?) > 0
                   OR instr(lower(COALESCE(c.first_name, '') || ' ' || COALESCE(c.last_name, '')), ?) > 0
                   OR instr(lower(COALESCE(c.company_name, '')), ?) > 0
                 )${branch.sql}
               ORDER BY e.created_at DESC LIMIT 5`,
            )
            .bind(needle, needle, needle, ...branch.bind)
            .all<Record<string, unknown>>()
            .catch(() => ({ results: [] as Array<Record<string, unknown>> }));
          for (const row of rows.results ?? []) {
            results.push({
              type: 'estimate',
              id: String(row.id),
              title: `Estimate ${String(row.quote_reference || '')}`.trim(),
              subtitle: `${customerName(row)} · ${label(row.status)}`,
              view: 'customers',
              customerId: String(row.customer_id),
              tab: 'overview',
              at: String(row.created_at ?? ''),
              amountCents: Number(row.total_cents ?? 0),
            });
          }
        })(),
      );
    }

    if (can(actor, 'job.read') || can(actor, 'booking.read')) {
      searches.push(
        (async () => {
          const branch = scope(actor, 'a.branch_id');
          const rows = await db
            .prepare(
              `SELECT a.id, a.reference, a.status, a.start_at, a.branch_id,
                      c.first_name, c.last_name, c.company_name
               FROM appointments a JOIN customers c ON c.id = a.customer_id
               WHERE (
                   instr(lower(COALESCE(a.reference, '')), ?) > 0
                   OR instr(lower(COALESCE(c.first_name, '') || ' ' || COALESCE(c.last_name, '')), ?) > 0
                   OR instr(lower(COALESCE(c.company_name, '')), ?) > 0
                 )${branch.sql}
               ORDER BY a.start_at DESC LIMIT 5`,
            )
            .bind(needle, needle, needle, ...branch.bind)
            .all<Record<string, unknown>>()
            .catch(() => ({ results: [] as Array<Record<string, unknown>> }));
          for (const row of rows.results ?? []) {
            results.push({
              type: 'job',
              id: String(row.id),
              title: String(row.reference || 'Appointment'),
              subtitle: `${customerName(row)} · ${label(row.status)}`,
              view: 'jobs',
              at: String(row.start_at ?? ''),
            });
          }
        })(),
      );
    }

    if (can(actor, 'finance.read')) {
      searches.push(
        (async () => {
          const branch = scope(actor, 'i.branch_id');
          const rows = await db
            .prepare(
              `SELECT i.id, i.number, i.status, i.balance_cents, i.due_date,
                      c.first_name, c.last_name, c.company_name
               FROM invoices i LEFT JOIN customers c ON c.id = i.customer_id
               WHERE (
                   instr(lower(COALESCE(i.number, '')), ?) > 0
                   OR instr(lower(COALESCE(c.first_name, '') || ' ' || COALESCE(c.last_name, '')), ?) > 0
                   OR instr(lower(COALESCE(c.company_name, '')), ?) > 0
                 )${branch.sql}
               ORDER BY i.created_at DESC LIMIT 5`,
            )
            .bind(needle, needle, needle, ...branch.bind)
            .all<Record<string, unknown>>()
            .catch(() => ({ results: [] as Array<Record<string, unknown>> }));
          for (const row of rows.results ?? []) {
            results.push({
              type: 'invoice',
              id: String(row.id),
              title: String(row.number || 'Invoice'),
              subtitle: `${customerName(row)} · ${label(row.status)}`,
              view: 'finance',
              amountCents: Number(row.balance_cents ?? 0),
            });
          }
        })(),
      );
    }

    if (can(actor, 'job.read')) {
      searches.push(
        (async () => {
          const branch = scope(actor, 'sr.branch_id');
          const rows = await db
            .prepare(
              `SELECT sr.id, sr.packet_name, sr.bundle_code, sr.status, sr.executed_at, sr.created_at,
                      c.first_name, c.last_name, c.company_name
               FROM signing_requests sr LEFT JOIN customers c ON c.id = sr.customer_id
               WHERE (
                   instr(lower(COALESCE(sr.packet_name, '')), ?) > 0
                   OR instr(lower(COALESCE(sr.bundle_code, '')), ?) > 0
                   OR instr(lower(COALESCE(c.first_name, '') || ' ' || COALESCE(c.last_name, '')), ?) > 0
                   OR instr(lower(COALESCE(c.company_name, '')), ?) > 0
                 )${branch.sql}
               ORDER BY sr.created_at DESC LIMIT 5`,
            )
            .bind(needle, needle, needle, needle, ...branch.bind)
            .all<Record<string, unknown>>()
            .catch(() => ({ results: [] as Array<Record<string, unknown>> }));
          for (const row of rows.results ?? []) {
            results.push({
              type: 'document',
              id: String(row.id),
              title: String(row.packet_name || row.bundle_code || 'Agreement'),
              subtitle: `${customerName(row)} · ${label(row.status)}`,
              view: 'documents',
              at: String(row.executed_at || row.created_at || ''),
            });
          }
        })(),
      );
    }

    await Promise.all(searches);
    const order: Record<SearchResult['type'], number> = {
      customer: 0,
      lead: 1,
      property: 2,
      recurring_plan: 3,
      estimate: 4,
      job: 5,
      invoice: 6,
      document: 7,
    };
    results.sort((left, right) => order[left.type] - order[right.type]);
    return json({ ok: true, query: q, results: results.slice(0, 25) });
  } catch (error) {
    return json(
      { ok: false, error: error instanceof AdminAuthError ? error.code : 'search_failed' },
      error instanceof AdminAuthError ? error.status : 500,
    );
  }
}
