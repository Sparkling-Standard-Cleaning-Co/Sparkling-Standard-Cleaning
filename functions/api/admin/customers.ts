import { adminDb, type AdminDbEnv } from '../../../src/lib/admin/d1.ts';
import { AdminAuthError, requireActor, requireCsrf, requireStepUp } from '../../../src/lib/admin/operations.ts';
import {
  addCustomerNote,
  addProperty,
  countCustomers,
  createCustomer,
  customerPageBounds,
  deleteCustomer,
  getCustomer,
  getCustomer360,
  listCustomers,
  setCustomerStatus,
  setPrimaryContact,
  updateCustomer,
  updateCustomerContact,
  updateProperty,
} from '../../../src/lib/admin/crm.ts';
import type { StripeBillingEnv } from '../../../src/lib/admin/stripe-billing.ts';

interface Env extends AdminDbEnv, StripeBillingEnv {}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

export async function onRequestGet(context: { request: Request; env: Env }): Promise<Response> {
  const db = adminDb(context.env);
  if (!db) return json({ ok: false, error: 'database_not_configured' }, 503);
  try {
    const actor = await requireActor(db, context.request, 'customer.read');
    const url = new URL(context.request.url);
    const id = (url.searchParams.get('id') ?? '').trim();
    if (id) {
      const tab = (url.searchParams.get('tab') ?? '').trim();
      const detail = tab
        ? await getCustomer360(db, actor, id, tab)
        : await getCustomer(db, actor, id);
      if (!detail) return json({ ok: false, error: 'customer_not_found' }, 404);
      const automaticPayments =
        detail.automaticPayments && typeof detail.automaticPayments === 'object'
          ? {
              ...(detail.automaticPayments as Record<string, unknown>),
              savedCardsEnabled: context.env.ADMIN_STRIPE_SAVED_CARDS_ENABLED === 'true',
              offSessionEnabled: context.env.ADMIN_STRIPE_OFF_SESSION_ENABLED === 'true',
              automaticCollectionEnabled:
                context.env.ADMIN_STRIPE_AUTOMATIC_COLLECTION_ENABLED === 'true',
            }
          : null;
      const billingWorkspace =
        detail.billingWorkspace && typeof detail.billingWorkspace === 'object'
          ? {
              ...(detail.billingWorkspace as Record<string, unknown>),
              deployment: {
                savedCardsEnabled: context.env.ADMIN_STRIPE_SAVED_CARDS_ENABLED === 'true',
                offSessionEnabled: context.env.ADMIN_STRIPE_OFF_SESSION_ENABLED === 'true',
                automaticCollectionEnabled:
                  context.env.ADMIN_STRIPE_AUTOMATIC_COLLECTION_ENABLED === 'true',
              },
            }
          : null;
      return json({ ok: true, ...detail, automaticPayments, billingWorkspace });
    }
    const input = {
      q: url.searchParams.get('q') ?? '',
      status: url.searchParams.get('status') ?? '',
      segment: url.searchParams.get('segment') ?? '',
      limit: Number(url.searchParams.get('limit') ?? 25),
      offset: Number(url.searchParams.get('offset') ?? 0),
      sort: url.searchParams.get('sort') ?? 'created_at',
    };
    const [customers, total] = await Promise.all([
      listCustomers(db, actor, input),
      countCustomers(db, actor, input),
    ]);
    const bounds = customerPageBounds(input);
    return json({ ok: true, customers, total, limit: bounds.limit, offset: bounds.offset, sort: bounds.sort });
  } catch (error) {
    return json(
      { ok: false, error: error instanceof AdminAuthError ? error.code : 'customers_failed' },
      error instanceof AdminAuthError ? error.status : 500,
    );
  }
}

export async function onRequestPost(context: { request: Request; env: Env }): Promise<Response> {
  const db = adminDb(context.env);
  if (!db) return json({ ok: false, error: 'database_not_configured' }, 503);
  try {
    const actor = await requireActor(db, context.request, 'customer.write');
    requireCsrf(context.request, actor);
    const body = (await context.request.json().catch(() => ({}))) as Record<string, unknown>;
    const action = String(body.action ?? '');
    if (action === 'create') return json({ ok: true, ...(await createCustomer(db, actor, body)) });
    const customerId = String(body.customerId ?? '');
    if (action === 'update') {
      await updateCustomer(db, actor, customerId, body);
      return json({ ok: true });
    }
    if (action === 'set_primary_contact') {
      await setPrimaryContact(db, actor, customerId, String(body.contactId ?? ''));
      return json({ ok: true });
    }
    if (action === 'update_contact') {
      await updateCustomerContact(db, actor, customerId, String(body.contactId ?? ''), String(body.value ?? ''));
      return json({ ok: true });
    }
    if (action === 'add_property') {
      return json({ ok: true, ...(await addProperty(db, actor, customerId, body)) });
    }
    if (action === 'update_property') {
      await updateProperty(db, actor, String(body.propertyId ?? ''), body);
      return json({ ok: true });
    }
    if (action === 'archive' || action === 'restore') {
      await setCustomerStatus(db, actor, customerId, action === 'archive' ? 'archived' : 'active');
      return json({ ok: true, status: action === 'archive' ? 'archived' : 'active' });
    }
    if (action === 'delete') {
      requireStepUp(actor);
      return json({ ok: true, ...(await deleteCustomer(db, actor, customerId, String(body.confirmation ?? ''))) });
    }
    if (action === 'add_note') {
      await addCustomerNote(db, actor, customerId, String(body.body ?? ''), String(body.visibility ?? 'internal'));
      return json({ ok: true });
    }
    return json({ ok: false, error: 'invalid_action' }, 400);
  } catch (error) {
    return json(
      { ok: false, error: error instanceof AdminAuthError ? error.code : 'customer_update_failed' },
      error instanceof AdminAuthError ? error.status : 500,
    );
  }
}
