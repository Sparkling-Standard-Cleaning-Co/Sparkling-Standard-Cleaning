import type { D1Database } from './d1.ts';
import {
  customerStripeAssociation,
  effectiveAuthorizationStatus,
} from './automatic-payments.ts';
import {
  effectiveSavedMethodStatus,
  type EffectiveSavedMethodStatus,
  type SavedMethodRow,
} from './payment-methods.ts';

export interface BillingWorkspaceState {
  profile: {
    customerId: string;
    billingName: string;
    billingEmail: string;
    billingAddress: string;
    branchId: string | null;
    branchName: string;
    stripeCustomerId: string;
    financialParty: {
      id: string;
      kind: string;
      displayName: string;
      email: string;
      stripeCustomerId: string;
      customerId: string;
    } | null;
  };
  paymentMethods: Array<{
    id: string;
    brand: string;
    last4: string;
    expMonth: number | null;
    expYear: number | null;
    billingName: string;
    isDefault: boolean;
    storedStatus: string;
    status: EffectiveSavedMethodStatus;
    statusLabel: string;
    createdAt: string | null;
    revokedAt: string | null;
    source: string;
    reconciledAt: string | null;
    readyForManualCharge: boolean;
    authorizationIds: string[];
  }>;
  authorizations: Array<{
    id: string;
    agreementId: string;
    authorizationKind: 'one_time' | 'recurring';
    frequency: string | null;
    recurringPlanId: string | null;
    firstChargeDate: string | null;
    status: string;
    effectiveStatus: string;
    statusLabel: string;
    amountCents: number;
    maxAmountCents: number;
    serviceCode: string;
    propertyId: string | null;
    propertyAddress: string;
    collectionTiming: 'before_service' | 'after_service' | 'on_billing_date';
    chargeAfterService: boolean;
    expiresAt: string | null;
    signedAt: string | null;
    usedAt: string | null;
    revokedAt: string | null;
    savedPaymentMethodId: string | null;
    savedPaymentMethodLabel: string | null;
    documentTitle: string;
    signedContentText: string;
    documentSha256: string;
    usageCount: number;
    usageTotalCents: number;
    lastUsedAt: string | null;
    lastPaymentId: string | null;
    lastInvoiceId: string | null;
    sourceSigningRequestId: string | null;
    sourceSignatureId: string | null;
    sourceDocumentSha256: string;
    reconciledAt: string | null;
    reconciledByAdminUserId: string | null;
  }>;
  services: Array<{ code: string; name: string; category: string; taxable: boolean }>;
  outstandingInvoices: Array<{
    id: string;
    number: string;
    status: string;
    issueDate: string;
    dueDate: string;
    totalCents: number;
    balanceCents: number;
    serviceCode: string;
    serviceLabel: string;
    serviceDate: string | null;
    propertyId: string | null;
    appointmentId: string | null;
  }>;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function parseJsonObject(value: unknown): Record<string, unknown> {
  if (typeof value !== 'string' || !value.trim()) return {};
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function collectionTimingOf(row: Record<string, unknown>): 'before_service' | 'after_service' | 'on_billing_date' {
  const value = text(row.collection_timing);
  if (value === 'before_service' || value === 'after_service' || value === 'on_billing_date') {
    return value;
  }
  return Number(row.charge_after_service) === 1 ? 'after_service' : 'on_billing_date';
}

function authorizationStatusLabel(status: string): string {
  const labels: Record<string, string> = {
    active: 'Active',
    used: 'Used',
    revoked: 'Revoked',
    expired: 'Expired',
    pending_signature: 'Awaiting signature',
    pending_card: 'Awaiting card setup',
  };
  return labels[status] ?? status;
}

function methodStatusLabel(status: EffectiveSavedMethodStatus): string {
  const labels: Record<EffectiveSavedMethodStatus, string> = {
    active: 'Active',
    expired: 'Expired',
    revoked: 'Removed / revoked',
    unavailable: 'Unavailable',
  };
  return labels[status];
}

export async function loadBillingWorkspace(
  db: D1Database,
  customerId: string,
): Promise<BillingWorkspaceState> {
  const now = new Date();
  const [customerRow, contactRow, propertyRow, partyRow, savedMethodResult, authorizationResult, paymentResult, invoiceResult, serviceResult] =
    await Promise.all([
      db
        .prepare(
          `SELECT c.id, c.first_name, c.last_name, c.company_name, c.primary_branch_id,
                  c.stripe_customer_id, b.name AS branch_name
           FROM customers c LEFT JOIN branches b ON b.id = c.primary_branch_id
           WHERE c.id = ? AND c.source <> 'financial_system' LIMIT 1`,
        )
        .bind(customerId)
        .first<Record<string, unknown>>(),
      db
        .prepare(
          `SELECT value FROM customer_contacts
           WHERE customer_id = ? AND kind = 'email'
           ORDER BY is_primary DESC, created_at ASC LIMIT 1`,
        )
        .bind(customerId)
        .first<{ value: string }>(),
      db
        .prepare(
          `SELECT id, line1, line2, city, state, postal_code FROM properties
           WHERE customer_id = ? AND status = 'active'
           ORDER BY is_primary DESC, created_at ASC LIMIT 1`,
        )
        .bind(customerId)
        .first<Record<string, unknown>>(),
      db
        .prepare(
          `SELECT id, kind, display_name, email, stripe_customer_id, customer_id
           FROM financial_parties WHERE customer_id = ?
           ORDER BY created_at ASC LIMIT 1`,
        )
        .bind(customerId)
        .first<Record<string, unknown>>()
        .catch(() => null),
      db
        .prepare(
          `SELECT id, customer_id, stripe_customer_id, stripe_payment_method_id, brand, last4,
                  exp_month, exp_year, billing_name, is_default, status, consent_id,
                  created_at, updated_at, revoked_at, source, reconciled_at
           FROM saved_payment_methods WHERE customer_id = ?
           ORDER BY is_default DESC, created_at DESC LIMIT 50`,
        )
        .bind(customerId)
        .all<SavedMethodRow>()
        .catch(() => ({ results: [] as SavedMethodRow[] })),
      db
        .prepare(
          `SELECT pa.*, a.document_title, a.signed_content_text, a.sha256,
                  p.line1, p.line2, p.city, p.state, p.postal_code,
                  spm.brand AS method_brand, spm.last4 AS method_last4,
                  spm.status AS method_status, spm.billing_name AS method_billing_name
           FROM payment_authorizations pa
           JOIN agreements a ON a.id = pa.agreement_id
           LEFT JOIN properties p ON p.id = pa.property_id AND p.customer_id = pa.customer_id
           LEFT JOIN saved_payment_methods spm ON spm.id = pa.saved_payment_method_id
           WHERE pa.customer_id = ?
           ORDER BY COALESCE(pa.signed_at, pa.created_at) DESC, pa.created_at DESC LIMIT 50`,
        )
        .bind(customerId)
        .all<Record<string, unknown>>()
        .catch(() => ({ results: [] as Array<Record<string, unknown>> })),
      db
        .prepare(
          `SELECT id, invoice_id, status, amount_cents, received_at, created_at, metadata_json
           FROM payments WHERE customer_id = ? AND provider = 'stripe'
           ORDER BY COALESCE(received_at, created_at) DESC LIMIT 500`,
        )
        .bind(customerId)
        .all<Record<string, unknown>>()
        .catch(() => ({ results: [] as Array<Record<string, unknown>> })),
      db
        .prepare(
          `SELECT id, number, status, issue_date, due_date, total_cents, balance_cents,
                  service_code, service_label, service_date, property_id, appointment_id
           FROM invoices
           WHERE customer_id = ? AND status IN ('open','partially_paid','overdue') AND balance_cents > 0
           ORDER BY due_date ASC, created_at ASC LIMIT 50`,
        )
        .bind(customerId)
        .all<Record<string, unknown>>()
        .catch(() => ({ results: [] as Array<Record<string, unknown>> })),
      db
        .prepare(
          `SELECT code, name, category, taxable FROM services WHERE active = 1
           ORDER BY category ASC, name ASC LIMIT 200`,
        )
        .all<{ code: string; name: string; category: string; taxable: number }>()
        .catch(() => ({ results: [] as Array<{ code: string; name: string; category: string; taxable: number }> })),
    ]);

  const customer = customerRow ?? {};
  const stripeCustomerId =
    text(customer.stripe_customer_id) ||
    (await customerStripeAssociation(db, customerId)) ||
    text(partyRow?.stripe_customer_id);
  const billingName =
    [customer.first_name, customer.last_name].filter(Boolean).join(' ').trim() ||
    text(customer.company_name) ||
    text(partyRow?.display_name) ||
    'Customer';
  const billingEmail = text(contactRow?.value) || text(partyRow?.email);
  const billingAddress = [
    propertyRow?.line1,
    propertyRow?.line2,
    propertyRow?.city,
    propertyRow?.state,
    propertyRow?.postal_code,
  ]
    .map(text)
    .filter(Boolean)
    .join(', ');

  const usageByAuthorization = new Map<
    string,
    {
      count: number;
      totalCents: number;
      lastUsedAt: string | null;
      lastPaymentId: string | null;
      lastInvoiceId: string | null;
    }
  >();
  for (const row of paymentResult.results ?? []) {
    if (!['succeeded', 'partially_refunded'].includes(text(row.status))) continue;
    const metadata = parseJsonObject(row.metadata_json);
    const authorizationId = text(metadata.authorization_id);
    if (!authorizationId) continue;
    const current = usageByAuthorization.get(authorizationId) ?? {
      count: 0,
      totalCents: 0,
      lastUsedAt: null,
      lastPaymentId: null,
      lastInvoiceId: null,
    };
    current.count += 1;
    current.totalCents += Math.max(0, Number(row.amount_cents) || 0);
    if (!current.lastUsedAt) {
      current.lastUsedAt = text(row.received_at) || text(row.created_at) || null;
      current.lastPaymentId = text(row.id) || null;
      current.lastInvoiceId = text(row.invoice_id) || null;
    }
    usageByAuthorization.set(authorizationId, current);
  }

  const authorizations: BillingWorkspaceState['authorizations'] = (authorizationResult.results ?? []).map((row) => {
    const storedStatus = text(row.status);
    const expiresAt = text(row.expires_at) || null;
    const effectiveStatus = effectiveAuthorizationStatus(storedStatus, expiresAt, now);
    const usage = usageByAuthorization.get(text(row.id));
    return {
      id: text(row.id),
      agreementId: text(row.agreement_id),
      authorizationKind: text(row.authorization_kind) === 'recurring' ? 'recurring' : 'one_time',
      frequency: text(row.frequency) || null,
      recurringPlanId: text(row.recurring_plan_id) || null,
      firstChargeDate: text(row.first_charge_date) || null,
      status: storedStatus,
      effectiveStatus,
      statusLabel: authorizationStatusLabel(effectiveStatus),
      amountCents: Math.max(0, Number(row.amount_cents) || 0),
      maxAmountCents: Math.max(0, Number(row.max_amount_cents) || 0),
      serviceCode: text(row.service_code),
      propertyId: text(row.property_id) || null,
      propertyAddress: [row.line1, row.line2, row.city, row.state, row.postal_code]
        .map(text)
        .filter(Boolean)
        .join(', '),
      collectionTiming: collectionTimingOf(row),
      chargeAfterService: collectionTimingOf(row) === 'after_service',
      expiresAt,
      signedAt: text(row.signed_at) || null,
      usedAt: text(row.used_at) || null,
      revokedAt: text(row.revoked_at) || null,
      savedPaymentMethodId: text(row.saved_payment_method_id) || null,
      savedPaymentMethodLabel: row.method_brand
        ? `${text(row.method_brand)} ending ${text(row.method_last4)}${text(row.method_status) === 'revoked' ? ' (removed)' : ''}`
        : null,
      documentTitle: text(row.document_title) || 'Payment Method Authorization',
      signedContentText: text(row.signed_content_text),
      documentSha256: text(row.sha256),
      usageCount: usage?.count ?? 0,
      usageTotalCents: usage?.totalCents ?? 0,
      lastUsedAt: usage?.lastUsedAt ?? null,
      lastPaymentId: usage?.lastPaymentId ?? null,
      lastInvoiceId: usage?.lastInvoiceId ?? null,
      sourceSigningRequestId: text(row.source_signing_request_id) || null,
      sourceSignatureId: text(row.source_signature_id) || null,
      sourceDocumentSha256: text(row.source_document_sha256),
      reconciledAt: text(row.reconciled_at) || null,
      reconciledByAdminUserId: text(row.reconciled_by_admin_user_id) || null,
    };
  });

  const authorizationsByMethod = new Map<string, string[]>();
  for (const authorization of authorizations) {
    if (
      authorization.savedPaymentMethodId &&
      ['active', 'used'].includes(authorization.effectiveStatus)
    ) {
      const list = authorizationsByMethod.get(authorization.savedPaymentMethodId) ?? [];
      list.push(authorization.id);
      authorizationsByMethod.set(authorization.savedPaymentMethodId, list);
    }
  }

  const paymentMethods: BillingWorkspaceState['paymentMethods'] = (savedMethodResult.results ?? []).map((row) => {
    const status = effectiveSavedMethodStatus(row, stripeCustomerId, now);
    return {
      id: text(row.id),
      brand: text(row.brand),
      last4: text(row.last4),
      expMonth: row.exp_month === null || row.exp_month === undefined ? null : Number(row.exp_month),
      expYear: row.exp_year === null || row.exp_year === undefined ? null : Number(row.exp_year),
      billingName: text(row.billing_name),
      isDefault: Number(row.is_default) === 1,
      storedStatus: text(row.status),
      status,
      statusLabel: methodStatusLabel(status),
      createdAt: text(row.created_at) || null,
      revokedAt: text(row.revoked_at) || null,
      source: text(row.source) || 'hosted_setup',
      reconciledAt: text(row.reconciled_at) || null,
      readyForManualCharge: status === 'active',
      authorizationIds: authorizationsByMethod.get(text(row.id)) ?? [],
    };
  });

  return {
    profile: {
      customerId,
      billingName,
      billingEmail,
      billingAddress,
      branchId: text(customer.primary_branch_id) || null,
      branchName: text(customer.branch_name),
      stripeCustomerId,
      financialParty: partyRow
        ? {
            id: text(partyRow.id),
            kind: text(partyRow.kind),
            displayName: text(partyRow.display_name),
            email: text(partyRow.email),
            stripeCustomerId: text(partyRow.stripe_customer_id),
            customerId: text(partyRow.customer_id),
          }
        : null,
    },
    paymentMethods,
    authorizations,
    services: (serviceResult.results ?? []).map((row) => ({
      code: row.code,
      name: row.name,
      category: row.category,
      taxable: Number(row.taxable) === 1,
    })),
    outstandingInvoices: (invoiceResult.results ?? []).map((row) => ({
      id: text(row.id),
      number: text(row.number),
      status: text(row.status),
      issueDate: text(row.issue_date),
      dueDate: text(row.due_date),
      totalCents: Math.max(0, Number(row.total_cents) || 0),
      balanceCents: Math.max(0, Number(row.balance_cents) || 0),
      serviceCode: text(row.service_code),
      serviceLabel: text(row.service_label),
      serviceDate: text(row.service_date) || null,
      propertyId: text(row.property_id) || null,
      appointmentId: text(row.appointment_id) || null,
    })),
  };
}
