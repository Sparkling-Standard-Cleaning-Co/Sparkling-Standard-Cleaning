// Owner-controlled Documents & Agreements center.
// Policy changes are owner-only; managers may send and verify paperwork.
import { adminDb, type AdminDbEnv } from '../../../src/lib/admin/d1.ts';
import { AdminAuthError, audit, requireActor, requireCsrf } from '../../../src/lib/admin/operations.ts';
import { sendOperationalNotification } from '../../../src/lib/admin/communications.ts';
import {
  acknowledgeDocumentUpdate,
  addBundleItem,
  approveTemplate,
  archiveTemplateFamily,
  createBundle,
  createSigningRequest,
  createTemplate,
  createTemplateRevision,
  countersignSigningRequest,
  deleteDraftTemplate,
  documentSubjectBranch,
  duplicateBundle,
  duplicateTemplate,
  getExecutedAgreementPdf,
  getExecutedCopy,
  getSignatureForDownload,
  getSigningRequestDetails,
  getTemplate,
  loadDocumentVariables,
  listBundleItems,
  listBundles,
  listDocumentUpdates,
  listSigningRequests,
  listTemplateLibrary,
  listTemplates,
  previewPacket,
  publishTemplateRevision,
  removeBundleItem,
  restoreTemplate,
  restoreTemplateFamily,
  retireTemplate,
  revokeSigningRequest,
  rotateSigningRequestToken,
  sendSigningEmail,
  templateFamilyHistory,
  templateHistory,
  updateBundle,
  updateDraftTemplate,
  verifySignature,
  type DocumentSubjectContext,
} from '../../../src/lib/documents/service.ts';
import {
  findInternalContentProblems,
  htmlDocumentPlainText,
  isRichDocumentHtml,
} from '../../../src/lib/documents/rich-text.ts';
import {
  executedDocumentEmailStatus,
  processExecutedDocumentOutbox,
  queueExecutedDocumentEmail,
} from '../../../src/lib/documents/notifications.ts';
import { readReminderSettings, saveReminderSettings } from '../../../src/lib/documents/reminders.ts';
import { pricingDocumentVariables, pricingSnapshotFromAdmin } from '../../../src/lib/documents/pricing-snapshot.ts';
import { displayVersion } from '../../../src/lib/documents/version-labels.ts';

interface DocumentsBucket {
  get?: (key: string) => Promise<{
    body?: ReadableStream | null;
    arrayBuffer?: () => Promise<ArrayBuffer>;
    httpMetadata?: { contentType?: string };
  } | null>;
  put?: (
    key: string,
    value: ArrayBuffer | Uint8Array,
    options?: { httpMetadata?: { contentType?: string } },
  ) => Promise<unknown>;
}

interface Env extends AdminDbEnv {
  DOCUMENTS_BUCKET?: DocumentsBucket;
  RESEND_API_KEY?: string;
  RESEND_FROM_EMAIL?: string;
  OWNER_NOTIFICATION_EMAIL?: string;
  PUBLIC_SITE_URL?: string;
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

function checked(value: unknown): boolean {
  return value === true || value === 'yes' || value === 'true' || value === 'on';
}

function branchAllowed(actor: { role: string; branchId: string | null }, branchId: unknown): boolean {
  if (actor.role === 'owner') return true;
  return Boolean(actor.branchId) && String(branchId ?? '') === actor.branchId;
}

function ownerOnly(actor: { role: string }): void {
  if (actor.role !== 'owner') throw new AdminAuthError(403, 'owner_required');
}

const ADMIN_VARIABLE_LIMITS: Record<string, number> = {
  'customer.legal_name': 200,
  'property.address': 400,
  'service.scope': 8000,
  'service.additions': 4000,
  'service.exclusions': 4000,
  'service.date': 40,
  'service.arrival_window': 120,
  'price.summary': 2000,
  'price.line_items': 8000,
  'price.tax': 1000,
  'price.discount': 1000,
  'price.initial': 200,
  'price.recurring_per_visit': 200,
  'price.recurring_regular': 200,
  'price.recurring_discount': 200,
  'price.recurring_discount_label': 300,
  'payment.terms': 4000,
  'cancellation.terms': 4000,
  'agreement.version': 80,
  'agreement.effective_date': 40,
};

function adminVariables(body: Record<string, unknown>): Record<string, string> {
  const raw = body.variables;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const limit = ADMIN_VARIABLE_LIMITS[key];
    if (!limit || typeof value !== 'string') continue;
    const trimmed = value.trim().slice(0, limit);
    if (trimmed) out[key] = trimmed;
  }
  return out;
}

function contextFrom(body: Record<string, unknown>): DocumentSubjectContext {
  const optional = (key: string, max: number): Record<string, string> => {
    const value = text(body[key], max);
    return value ? { [key]: value } : {};
  };
  return {
    subjectType: body.subjectType === 'employee' ? 'employee' : 'customer',
    serviceCode: text(body.serviceCode, 80),
    frequency: text(body.frequency, 20),
    accessAuthorization: body.accessAuthorization === true,
    customerProducts: body.customerProducts === true,
    role: text(body.role, 40),
    ...optional('customerId', 100),
    ...optional('teamMemberId', 100),
    ...optional('propertyId', 100),
    ...optional('bookingRequestId', 100),
    ...optional('appointmentId', 100),
    ...optional('recurringPlanId', 100),
    ...optional('bookingReference', 120),
    ...optional('email', 200),
  };
}

function emailEnv(env: Env): { RESEND_API_KEY?: string; RESEND_FROM_EMAIL?: string; PUBLIC_SITE_URL?: string } {
  return {
    ...(env.RESEND_API_KEY ? { RESEND_API_KEY: env.RESEND_API_KEY } : {}),
    ...(env.RESEND_FROM_EMAIL ? { RESEND_FROM_EMAIL: env.RESEND_FROM_EMAIL } : {}),
    ...(env.PUBLIC_SITE_URL ? { PUBLIC_SITE_URL: env.PUBLIC_SITE_URL } : {}),
  };
}

async function notifyDocumentRevision(
  context: { request: Request; env: Env },
  db: import('../../../src/lib/admin/d1.ts').D1Database,
  actorUserId: string,
  templateId: string,
): Promise<void> {
  const template = await getTemplate(db, templateId).catch(() => null);
  if (!template) return;
  const previousId = text(template.supersedes_template_id, 100);
  const previous = previousId ? await getTemplate(db, previousId).catch(() => null) : null;
  const subject = `Document revision needs owner review: ${String(template.title ?? 'Document')}`;
  const textBody = [
    'A new legal document revision was created and is waiting for owner review.',
    '',
    `Document: ${String(template.title ?? '')}`,
    `New version: ${displayVersion(template.version)}`,
    previous ? `Previous version: ${displayVersion(previous.version)}` : 'Previous version: none linked',
    `Status: ${String(template.status ?? '')}`,
    '',
    'Open Operations -> Documents & Agreements -> Versions & Updates to review the affected packets and customers.',
    'No re-signing request is sent automatically.',
    '',
    'Sparkling Standard Operations',
  ].join('\n');
  const delivery = await sendOperationalNotification(db, context.env, {
    eventKey: 'document_revision',
    subject,
    text: textBody,
    idempotencyKey: `document-revision-${templateId}`,
    relatedType: 'document_template',
    relatedId: templateId,
  }).catch(() => ({ sent: 0 }));
  const sent = delivery.sent > 0;
  await audit(db, {
    actorUserId,
    action: 'documents.revision_notification',
    entityType: 'document_template',
    entityId: templateId,
    success: true,
    detail: sent ? 'department_email_sent' : 'department_email_not_sent',
  });
}

export async function onRequestGet(context: { request: Request; env: Env }): Promise<Response> {
  const db = adminDb(context.env);
  if (!db) return json({ ok: false, error: 'database_not_configured' }, 503);
  try {
    const actor = await requireActor(db, context.request, 'job.read');
    if (!['owner', 'manager'].includes(actor.role)) {
      return json({ ok: false, error: 'forbidden' }, 403);
    }
    const url = new URL(context.request.url);
    const view = url.searchParams.get('view') ?? 'templates';
    if (view === 'templates') return json({ ok: true, templates: await listTemplates(db) });
    if (view === 'library') return json({ ok: true, library: await listTemplateLibrary(db) });
    if (view === 'family-history') {
      const familyKey = (url.searchParams.get('familyKey') ?? '').trim();
      if (!familyKey) return json({ ok: false, error: 'document_family_required' }, 400);
      return json({ ok: true, history: await templateFamilyHistory(db, familyKey) });
    }
    if (view === 'updates') {
      ownerOnly(actor);
      return json({ ok: true, updates: await listDocumentUpdates(db) });
    }
    if (view === 'reminder-settings') {
      ownerOnly(actor);
      return json({ ok: true, settings: await readReminderSettings(db) });
    }
    if (view === 'template') {
      const template = await getTemplate(db, url.searchParams.get('id') ?? '');
      if (!template) return json({ ok: false, error: 'template_not_found' }, 404);
      return json({ ok: true, template });
    }
    if (view === 'template-download') {
      const template = await getTemplate(db, url.searchParams.get('id') ?? '');
      if (!template) return json({ ok: false, error: 'template_not_found' }, 404);
      const key = String(template.r2_key ?? '');
      if (key && context.env.DOCUMENTS_BUCKET?.get) {
        const object = await context.env.DOCUMENTS_BUCKET.get(key);
        if (object) {
          const body = object.body ?? (object.arrayBuffer ? await object.arrayBuffer() : null);
          if (body) {
            return new Response(body as BodyInit, {
              headers: {
                'Content-Type': object.httpMetadata?.contentType || 'application/pdf',
                'Content-Disposition': `attachment; filename="${String(template.title ?? 'document').replace(/[^a-zA-Z0-9._-]/g, '_')}.pdf"`,
                'Cache-Control': 'private, no-store',
                'X-Content-Type-Options': 'nosniff',
              },
            });
          }
        }
      }
      const content = String(template.content_text ?? '');
      if (!content) return json({ ok: false, error: 'document_unavailable' }, 404);
      return new Response(content, {
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Content-Disposition': `attachment; filename="${String(template.title ?? 'document').replace(/[^a-zA-Z0-9._-]/g, '_')}.txt"`,
          'Cache-Control': 'private, no-store',
        },
      });
    }
    if (view === 'history') {
      const entityType = url.searchParams.get('entityType') ?? 'document_template';
      const entityId = url.searchParams.get('id') ?? '';
      if (entityType !== 'document_template' || !entityId) {
        return json({ ok: false, error: 'invalid_history_request' }, 400);
      }
      return json({ ok: true, history: await templateHistory(db, entityId) });
    }
    if (view === 'bundles') return json({ ok: true, bundles: await listBundles(db) });
    if (view === 'preview') {
      const documentContext = contextFrom({
        subjectType: url.searchParams.get('subjectType') ?? 'customer',
        ...(url.searchParams.get('customerId') ? { customerId: url.searchParams.get('customerId') } : {}),
        ...(url.searchParams.get('teamMemberId') ? { teamMemberId: url.searchParams.get('teamMemberId') } : {}),
        ...(url.searchParams.get('propertyId') ? { propertyId: url.searchParams.get('propertyId') } : {}),
        ...(url.searchParams.get('serviceCode') ? { serviceCode: url.searchParams.get('serviceCode') } : {}),
        ...(url.searchParams.get('frequency') ? { frequency: url.searchParams.get('frequency') } : {}),
        ...(url.searchParams.get('bookingReference') ? { bookingReference: url.searchParams.get('bookingReference') } : {}),
      });
      if (!branchAllowed(actor, await documentSubjectBranch(db, documentContext))) {
        return json({ ok: false, error: 'forbidden' }, 403);
      }
      const preview = await previewPacket(db, documentContext, {
        ...(url.searchParams.get('bundleId') ? { bundleId: url.searchParams.get('bundleId')! } : {}),
      });
      if (!preview) return json({ ok: false, error: 'packet_not_found' }, 404);
      return json({ ok: true, preview });
    }
    if (view === 'items') {
      return json({ ok: true, items: await listBundleItems(db, url.searchParams.get('bundleId') ?? '') });
    }
    if (view === 'requests') {
      return json({
        ok: true,
        requests: await listSigningRequests(db, {
          ...(url.searchParams.get('customerId') ? { customerId: url.searchParams.get('customerId')! } : {}),
          ...(url.searchParams.get('teamMemberId') ? { teamMemberId: url.searchParams.get('teamMemberId')! } : {}),
          ...(url.searchParams.get('bookingReference')
            ? { bookingReference: url.searchParams.get('bookingReference')! }
            : {}),
          ...(actor.role === 'owner' ? {} : { branchId: actor.branchId ?? '__no_branch__' }),
        }),
      });
    }
    if (view === 'request') {
      const details = await getSigningRequestDetails(db, url.searchParams.get('id') ?? '');
      if (!details) return json({ ok: false, error: 'signing_request_not_found' }, 404);
      const request = (details.request ?? {}) as Record<string, unknown>;
      if (!branchAllowed(actor, request.branch_id)) return json({ ok: false, error: 'forbidden' }, 403);
      const commercial = await db
        .prepare(
          `SELECT id, proposal_number, contract_id FROM commercial_proposals
           WHERE signing_request_id = ? ORDER BY created_at DESC LIMIT 1`,
        )
        .bind(String(request.id ?? ''))
        .first<Record<string, unknown>>()
        .catch(() => null);
      const customer = request.customer_id
        ? await db
            .prepare(
              'SELECT id, first_name, last_name, company_name FROM customers WHERE id = ? LIMIT 1',
            )
            .bind(String(request.customer_id))
            .first<Record<string, unknown>>()
            .catch(() => null)
        : null;
      const teamMember = request.team_member_id
        ? await db
            .prepare('SELECT id, display_name FROM team_members WHERE id = ? LIMIT 1')
            .bind(String(request.team_member_id))
            .first<Record<string, unknown>>()
            .catch(() => null)
        : null;
      const property = request.property_id
        ? await db
            .prepare(
              'SELECT id, label, line1, line2, city, state, postal_code FROM properties WHERE id = ? LIMIT 1',
            )
            .bind(String(request.property_id))
            .first<Record<string, unknown>>()
            .catch(() => null)
        : null;
      const auditRows = await db
        .prepare(
          `SELECT action, entity_type, entity_id, success, detail_json, created_at
           FROM admin_audit
           WHERE entity_id = ? OR detail_json LIKE ?
           ORDER BY created_at ASC LIMIT 100`,
        )
        .bind(String(request.id ?? ''), `%${String(request.id ?? '')}%`)
        .all<Record<string, unknown>>()
        .catch(() => ({ results: [] as Array<Record<string, unknown>> }));
      return json({
        ok: true,
        ...details,
        audit: auditRows.results ?? [],
        commercial: commercial
          ? {
              proposalId: String(commercial.id),
              proposalNumber: String(commercial.proposal_number ?? ''),
              contractId: commercial.contract_id ? String(commercial.contract_id) : null,
            }
          : null,
        subject: {
          customerId: customer ? String(customer.id) : null,
          customerName: customer
            ? String(
                [customer.first_name, customer.last_name].filter(Boolean).join(' ') ||
                  customer.company_name ||
                  '',
              )
            : '',
          companyName: customer ? String(customer.company_name ?? '') : '',
          teamMemberId: teamMember ? String(teamMember.id) : null,
          teamMemberName: teamMember ? String(teamMember.display_name ?? '') : '',
          propertyId: property ? String(property.id) : null,
          propertyLabel: property ? String(property.label ?? '') : '',
          propertyAddress: property
            ? [property.line1, property.line2, property.city, property.state, property.postal_code]
                .filter(Boolean)
                .join(', ')
            : '',
        },
        ownerEmail: await executedDocumentEmailStatus(db, String(request.id ?? '')),
      });
    }
    if (view === 'signature-document') {
      const signature = await getSignatureForDownload(db, url.searchParams.get('signatureId') ?? '');
      if (!signature) return json({ ok: false, error: 'signature_not_found' }, 404);
      const request = await db
        .prepare(
          `SELECT id, branch_id, packet_name, bundle_code, executed_at, status
           FROM signing_requests WHERE id = ? LIMIT 1`,
        )
        .bind(String(signature.signing_request_id ?? ''))
        .first<Record<string, unknown>>()
        .catch(() => null);
      if (!request) return json({ ok: false, error: 'signing_request_not_found' }, 404);
      if (!branchAllowed(actor, request.branch_id)) {
        return json({ ok: false, error: 'forbidden' }, 403);
      }
      const contentText = String(signature.signed_content_text ?? '').trim();
      if (!contentText) {
        return json({ ok: false, error: 'signed_document_content_unavailable' }, 404);
      }
      return json({
        ok: true,
        signature: {
          id: String(signature.id ?? ''),
          signingRequestId: String(signature.signing_request_id ?? ''),
          title: String(signature.title ?? 'Signed document'),
          templateVersion: String(signature.template_version ?? ''),
          status: String(signature.status ?? ''),
          signedAt: signature.signed_at ? String(signature.signed_at) : null,
          signerName: String(signature.signer_name ?? ''),
          documentSha256: String(signature.document_sha256 ?? ''),
          consentVersion: String(signature.consent_version ?? ''),
        },
        request: {
          id: String(request.id ?? ''),
          packetName: String(request.packet_name ?? request.bundle_code ?? 'Executed packet'),
          executedAt: request.executed_at ? String(request.executed_at) : null,
        },
        contentText,
      });
    }
    if (view === 'executed') {
      const requestId = url.searchParams.get('id') ?? '';
      const request = await db
        .prepare(
          `SELECT id, branch_id, packet_name, bundle_code, executed_copy_text, executed_sha256,
                  executed_at, status
           FROM signing_requests WHERE id = ? LIMIT 1`,
        )
        .bind(requestId)
        .first<{
          id: string;
          branch_id: string | null;
          packet_name: string | null;
          bundle_code: string | null;
          executed_copy_text: string;
          executed_sha256: string;
          executed_at: string | null;
          status: string;
        }>();
      if (!request) return json({ ok: false, error: 'signing_request_not_found' }, 404);
      if (!branchAllowed(actor, request.branch_id)) return json({ ok: false, error: 'forbidden' }, 403);
      if (request.status !== 'signed' || !request.executed_at) {
        return json({ ok: false, error: 'executed_copy_not_available' }, 404);
      }
      const disposition =
        url.searchParams.get('disposition') === 'inline' ||
        url.searchParams.get('preview') === '1'
          ? 'inline'
          : 'attachment';
      const keyRow = await db
        .prepare(
          `SELECT r2_key FROM document_signatures
           WHERE signing_request_id = ? AND TRIM(r2_key) <> ''
           ORDER BY signed_at DESC LIMIT 1`,
        )
        .bind(requestId)
        .first<{ r2_key: string }>()
        .catch(() => null);
      const storedKey = String(keyRow?.r2_key ?? '').trim();
      let pdf: Uint8Array | ArrayBuffer | null = null;
      let pdfSource = '';
      if (storedKey && context.env.DOCUMENTS_BUCKET?.get) {
        const object = await context.env.DOCUMENTS_BUCKET.get(storedKey).catch(() => null);
        if (object) {
          const bytes = object.arrayBuffer
            ? await object.arrayBuffer().catch(() => null)
            : object.body
              ? await new Response(object.body).arrayBuffer().catch(() => null)
              : null;
          if (bytes && bytes.byteLength > 0) {
            pdf = bytes;
            pdfSource = 'stored-executed-pdf';
          }
        }
      }
      if (!pdf) {
        const generated = await getExecutedAgreementPdf(db, requestId).catch(() => null);
        if (generated?.pdf && generated.pdf.byteLength > 0) {
          pdf = generated.pdf;
          pdfSource = 'immutable-snapshot';
        }
      }
      if (pdf) {
        const filename = `executed-${requestId}.pdf`;
        return new Response(pdf as BodyInit, {
          headers: {
            'Content-Type': 'application/pdf',
            'Content-Disposition': `${disposition}; filename="${filename}"`,
            'Cache-Control': 'private, no-store',
            'X-Content-Type-Options': 'nosniff',
            'X-Executed-PDF-Source': pdfSource,
            'X-Executed-SHA256': String(request.executed_sha256 ?? ''),
            'X-Executed-Original-SHA256': String(request.executed_sha256 ?? ''),
          },
        });
      }
      if (!request.executed_copy_text) {
        return json(
          {
            ok: false,
            error: 'executed_copy_not_available',
            message: 'The executed PDF could not be located in private document storage. No signed content was changed.',
          },
          404,
        );
      }
      const executed = await getExecutedCopy(db, requestId);
      if (!executed) return json({ ok: false, error: 'executed_copy_not_available' }, 404);
      return new Response(executed.text, {
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Content-Disposition': `${disposition}; filename="executed-${executed.requestId}.txt"`,
          'Cache-Control': 'private, no-store',
          'X-Content-Type-Options': 'nosniff',
          'X-Executed-SHA256': executed.sha256,
          'X-Executed-PDF-Source': 'unavailable',
        },
      });
    }
    if (view === 'download') {
      const signature = await getSignatureForDownload(db, url.searchParams.get('signatureId') ?? '');
      if (!signature) return json({ ok: false, error: 'signature_not_found' }, 404);
      const requestBranch = await db
        .prepare('SELECT branch_id FROM signing_requests WHERE id = ? LIMIT 1')
        .bind(String(signature.signing_request_id ?? ''))
        .first<{ branch_id: string | null }>()
        .catch(() => null);
      if (!branchAllowed(actor, requestBranch?.branch_id ?? null)) {
        return json({ ok: false, error: 'forbidden' }, 403);
      }
      const key = String(signature.r2_key || signature.template_r2_key || '');
      if (key && context.env.DOCUMENTS_BUCKET?.get) {
        const object = await context.env.DOCUMENTS_BUCKET.get(key);
        if (object) {
          const body = object.body ?? (object.arrayBuffer ? await object.arrayBuffer() : null);
          if (body) {
            return new Response(body as BodyInit, {
              headers: {
                'Content-Type': object.httpMetadata?.contentType || 'application/pdf',
                'Content-Disposition': `attachment; filename="${String(signature.title ?? 'signed-document').replace(/[^a-zA-Z0-9._-]/g, '_')}.pdf"`,
                'Cache-Control': 'private, no-store',
                'X-Content-Type-Options': 'nosniff',
              },
            });
          }
        }
      }
      const content = String(signature.signed_content_text ?? '');
      if (!content) return json({ ok: false, error: 'document_unavailable' }, 404);
      return new Response(content, {
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Content-Disposition': `attachment; filename="${String(signature.title ?? 'signed-document').replace(/[^a-zA-Z0-9._-]/g, '_')}.txt"`,
          'Cache-Control': 'private, no-store',
        },
      });
    }
    return json({ ok: false, error: 'invalid_view' }, 400);
  } catch (error) {
    return json(
      { ok: false, error: error instanceof AdminAuthError ? error.code : 'documents_failed' },
      error instanceof AdminAuthError ? error.status : 500,
    );
  }
}

export async function onRequestPost(context: { request: Request; env: Env }): Promise<Response> {
  const db = adminDb(context.env);
  if (!db) return json({ ok: false, error: 'database_not_configured' }, 503);
  try {
    const actor = await requireActor(db, context.request);
    if (!['owner', 'manager'].includes(actor.role)) {
      return json({ ok: false, error: 'forbidden' }, 403);
    }
    requireCsrf(context.request, actor);
    const contentType = context.request.headers.get('Content-Type') ?? '';
    const form = contentType.includes('multipart/form-data')
      ? await context.request.formData().catch(() => null)
      : null;
    const body = form
      ? Object.fromEntries([...form.entries()].filter(([, value]) => typeof value === 'string'))
      : ((await context.request.json().catch(() => ({}))) as Record<string, unknown>);
    const action = text(body.action, 60);

    if (action === 'save_reminder_settings') {
      ownerOnly(actor);
      const settings = await saveReminderSettings(db, actor.id, body);
      return json({ ok: true, settings });
    }

    if (action === 'acknowledge_update') {
      ownerOnly(actor);
      await acknowledgeDocumentUpdate(db, actor.id, text(body.templateId, 100), {
        materialChange: body.materialChange === true,
        note: text(body.note, 1000),
      });
      return json({ ok: true, updates: await listDocumentUpdates(db) });
    }

    if (action === 'upload_template') {
      ownerOnly(actor);
      const file = form?.get('file');
      if (!(file instanceof File)) return json({ ok: false, error: 'document_file_required' }, 400);
      if (file.size <= 0 || file.size > 15 * 1024 * 1024) {
        return json({ ok: false, error: 'document_file_size_invalid' }, 400);
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (!(bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46)) {
        return json({ ok: false, error: 'document_pdf_required' }, 400);
      }
      const bucket = context.env.DOCUMENTS_BUCKET;
      if (!bucket?.put) return json({ ok: false, error: 'document_storage_not_configured' }, 503);
      const templateId = `doc_${crypto.randomUUID()}`;
      const key = `documents/templates/${templateId}.pdf`;
      const digest = await crypto.subtle.digest('SHA-256', bytes);
      const hash = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
      await bucket.put(key, bytes, { httpMetadata: { contentType: 'application/pdf' } });
      const created = await createTemplate(db, actor.id, {
        title: text(body.title, 200),
        category: text(body.category, 80),
        version: text(body.version, 40),
        sourceKind: 'pdf',
        contentSha256: hash,
        r2Key: key,
        signerParty: body.signerParty === 'employee' ? 'employee' : body.signerParty === 'both' ? 'both' : 'customer',
        requiresCountersignature: checked(body.requiresCountersignature),
        requiresVerification: checked(body.requiresVerification),
        familyKey: text(body.familyKey, 120),
        effectiveDate: text(body.effectiveDate, 10),
        legalReviewStatus: text(body.legalReviewStatus, 40),
        packetNotes: text(body.packetNotes, 1000),
      });
      return json({ ok: true, ...created });
    }

    if (action === 'create_revision') {
      ownerOnly(actor);
      const created = await createTemplateRevision(
        db,
        actor.id,
        text(body.templateId, 100),
        {
          ...(text(body.version, 40) ? { version: text(body.version, 40) } : {}),
          ...(text(body.title, 200) ? { title: text(body.title, 200) } : {}),
        },
      );
      return json({ ok: true, ...created });
    }
    if (action === 'compare_revision') {
      ownerOnly(actor);
      const next = await getTemplate(db, text(body.templateId, 100));
      if (!next) return json({ ok: false, error: 'template_not_found' }, 404);
      const previous = next.supersedes_template_id
        ? await getTemplate(db, String(next.supersedes_template_id))
        : null;
      return json({
        ok: true,
        previous: previous
          ? {
              id: previous.id,
              title: previous.title,
              version: previous.version,
              status: previous.status,
              content: isRichDocumentHtml(String(previous.content_text ?? ''))
                ? htmlDocumentPlainText(String(previous.content_text ?? ''))
                : String(previous.content_text ?? ''),
              contentProblems: findInternalContentProblems(String(previous.content_text ?? '')),
            }
          : null,
        next: {
          id: next.id,
          title: next.title,
          version: next.version,
          status: next.status,
          content: isRichDocumentHtml(String(next.content_text ?? ''))
            ? htmlDocumentPlainText(String(next.content_text ?? ''))
            : String(next.content_text ?? ''),
          contentProblems: findInternalContentProblems(String(next.content_text ?? '')),
        },
      });
    }
    if (action === 'publish_revision') {
      ownerOnly(actor);
      const templateId = text(body.templateId, 100);
      const published = await publishTemplateRevision(db, actor.id, templateId);
      await notifyDocumentRevision(context, db, actor.id, templateId).catch(() => undefined);
      return json({ ok: true, ...published });
    }
    if (action === 'create_template') {
      ownerOnly(actor);
      const created = await createTemplate(db, actor.id, {
        title: text(body.title, 200),
        category: text(body.category, 80),
        version: text(body.version, 40),
        contentText: text(body.contentText, 200_000),
        signerParty: body.signerParty === 'employee' ? 'employee' : body.signerParty === 'both' ? 'both' : 'customer',
        requiresCountersignature: body.requiresCountersignature === true,
        requiresVerification: body.requiresVerification === true,
        familyKey: text(body.familyKey, 120),
        effectiveDate: text(body.effectiveDate, 10),
        legalReviewStatus: text(body.legalReviewStatus, 40),
        packetNotes: text(body.packetNotes, 1000),
        ...(text(body.supersedesTemplateId, 100)
          ? { supersedesTemplateId: text(body.supersedesTemplateId, 100) }
          : {}),
      });
      if (text(body.supersedesTemplateId, 100)) {
        await notifyDocumentRevision(context, db, actor.id, created.id).catch(() => undefined);
      }
      return json({ ok: true, ...created });
    }
    if (action === 'update_draft_template') {
      ownerOnly(actor);
      await updateDraftTemplate(db, actor.id, text(body.templateId, 100), {
        title: text(body.title, 200),
        category: text(body.category, 80),
        version: text(body.version, 40),
        contentText: text(body.contentText, 200_000),
        signerParty: body.signerParty === 'employee' ? 'employee' : body.signerParty === 'both' ? 'both' : 'customer',
        requiresCountersignature: checked(body.requiresCountersignature),
        requiresVerification: checked(body.requiresVerification),
        effectiveDate: text(body.effectiveDate, 10),
        legalReviewStatus: text(body.legalReviewStatus, 40),
        packetNotes: text(body.packetNotes, 1000),
      });
      return json({ ok: true });
    }
    if (action === 'duplicate_template') {
      ownerOnly(actor);
      const created = await duplicateTemplate(db, actor.id, text(body.templateId, 100), {
        ...(text(body.title, 200) ? { title: text(body.title, 200) } : {}),
        ...(text(body.version, 40) ? { version: text(body.version, 40) } : {}),
      });
      await notifyDocumentRevision(context, db, actor.id, created.id).catch(() => undefined);
      return json({ ok: true, ...created });
    }
    if (action === 'restore_template') {
      ownerOnly(actor);
      await restoreTemplate(db, actor.id, text(body.templateId, 100));
      return json({ ok: true });
    }
    if (action === 'approve_template') {
      ownerOnly(actor);
      await approveTemplate(db, actor.id, text(body.templateId, 100));
      return json({ ok: true });
    }
    if (action === 'retire_template') {
      ownerOnly(actor);
      await retireTemplate(db, actor.id, text(body.templateId, 100));
      return json({ ok: true });
    }
    if (action === 'archive_family') {
      ownerOnly(actor);
      return json({
        ok: true,
        ...(await archiveTemplateFamily(db, actor.id, text(body.familyKey, 120))),
      });
    }
    if (action === 'restore_family') {
      ownerOnly(actor);
      return json({
        ok: true,
        ...(await restoreTemplateFamily(db, actor.id, text(body.familyKey, 120))),
      });
    }
    if (action === 'delete_draft') {
      ownerOnly(actor);
      return json({
        ok: true,
        ...(await deleteDraftTemplate(db, actor.id, text(body.templateId, 100))),
      });
    }
    if (action === 'create_bundle') {
      ownerOnly(actor);
      return json({ ok: true, ...(await createBundle(db, actor.id, body)) });
    }
    if (action === 'update_bundle') {
      ownerOnly(actor);
      await updateBundle(db, actor.id, text(body.bundleId, 100), body);
      return json({ ok: true });
    }
    if (action === 'duplicate_packet') {
      ownerOnly(actor);
      return json({
        ok: true,
        ...(await duplicateBundle(db, actor.id, text(body.bundleId, 100), {
          ...(text(body.name, 160) ? { name: text(body.name, 160) } : {}),
          ...(text(body.code, 80) ? { code: text(body.code, 80) } : {}),
        })),
      });
    }
    if (action === 'archive_packet' || action === 'restore_packet') {
      ownerOnly(actor);
      await updateBundle(db, actor.id, text(body.bundleId, 100), {
        status: action === 'archive_packet' ? 'inactive' : 'active',
      });
      return json({ ok: true });
    }
    if (action === 'preview_packet') {
      const documentContext = contextFrom(body);
      if (!branchAllowed(actor, await documentSubjectBranch(db, documentContext))) {
        return json({ ok: false, error: 'forbidden' }, 403);
      }
      const explicitVariables = adminVariables(body);
      const hasPricing = ['price.summary', 'price.line_items', 'price.tax', 'price.discount', 'price.initial', 'price.recurring_per_visit'].some(
        (key) => Boolean(explicitVariables[key]?.trim()),
      );
      const pricingSnapshot = hasPricing
        ? pricingSnapshotFromAdmin(explicitVariables, {
            serviceCode: documentContext.serviceCode ?? '',
            frequency: documentContext.frequency ?? '',
            propertyAddress: explicitVariables['property.address'] ?? '',
            serviceDate: explicitVariables['service.date'] ?? '',
            arrivalWindow: explicitVariables['service.arrival_window'] ?? '',
            scope: explicitVariables['service.scope'] ?? '',
            addOns: explicitVariables['service.additions'] ?? '',
            paymentTerms: explicitVariables['payment.terms'] ?? '',
          })
        : undefined;
      const previewVariables = pricingSnapshot
        ? { ...explicitVariables, ...pricingDocumentVariables(pricingSnapshot) }
        : explicitVariables;
      const preview = await previewPacket(db, documentContext, {
        ...(text(body.bundleId, 100) ? { bundleId: text(body.bundleId, 100) } : {}),
        ...(text(body.instructions, 2000) ? { instructions: text(body.instructions, 2000) } : {}),
        ...(Object.keys(previewVariables).length ? { variables: previewVariables } : {}),
        ...(body.includeConditional === true ? { includeConditional: true } : {}),
      });
      if (!preview) return json({ ok: false, error: 'packet_not_found' }, 404);
      return json({ ok: true, preview });
    }
    if (action === 'add_item') {
      ownerOnly(actor);
      await addBundleItem(db, actor.id, body);
      return json({ ok: true });
    }
    if (action === 'remove_item') {
      ownerOnly(actor);
      await removeBundleItem(db, actor.id, text(body.bundleId, 100), text(body.templateId, 100));
      return json({ ok: true });
    }
    if (action === 'send_request') {
      const documentContext = contextFrom(body);
      if (!branchAllowed(actor, await documentSubjectBranch(db, documentContext))) {
        return json({ ok: false, error: 'forbidden' }, 403);
      }
      const explicitVariables = adminVariables(body);
      const baseVariables = await loadDocumentVariables(db, documentContext).catch(
        () => ({}) as Record<string, string>,
      );
      const variables = { ...baseVariables, ...explicitVariables };
      const hasPricing = ['price.summary', 'price.line_items', 'price.tax', 'price.discount', 'price.initial', 'price.recurring_per_visit'].some(
        (key) => Boolean(variables[key]?.trim()),
      );
      const pricingSnapshot = hasPricing
          ? pricingSnapshotFromAdmin(variables, {
            serviceCode: documentContext.serviceCode ?? '',
            frequency: documentContext.frequency ?? '',
            propertyAddress: variables['property.address'] ?? '',
            serviceDate: variables['service.date'] ?? '',
            arrivalWindow: variables['service.arrival_window'] ?? '',
            scope: variables['service.scope'] ?? '',
            addOns: variables['service.additions'] ?? '',
            paymentTerms: variables['payment.terms'] ?? '',
          })
        : undefined;
      const existingRequest = text(body.bookingReference, 120)
        ? await db
            .prepare(
              `SELECT id FROM signing_requests
               WHERE booking_reference = ? AND status IN ('pending','partially_signed')
                 AND (? = '' OR customer_id = ?)
               ORDER BY created_at DESC LIMIT 1`,
            )
            .bind(
              text(body.bookingReference, 120),
              text(documentContext.customerId, 100),
              text(documentContext.customerId, 100),
            )
            .first<{ id: string }>()
        : null;
      if (existingRequest) {
        await audit(db, {
          actorUserId: actor.id,
          action: 'documents.signing_request_duplicate_suppressed',
          entityType: 'signing_request',
          entityId: existingRequest.id,
          detail: text(body.bookingReference, 120),
        });
        return json({
          ok: true,
          required: true,
          duplicate: true,
          requestId: existingRequest.id,
          emailSent: false,
          message:
            'An active signing request already exists for this booking. No duplicate invitation or email was created. Use Resend in Documents & Agreements if the customer needs a fresh link.',
        });
      }
      const created = await createSigningRequest(db, documentContext, {
        createdByAdminUserId: actor.id,
        ...(text(body.bundleId, 100) ? { bundleId: text(body.bundleId, 100) } : {}),
        ...(text(body.instructions, 2000) ? { instructions: text(body.instructions, 2000) } : {}),
        ...(Object.keys(variables).length ? { variables } : {}),
        ...(pricingSnapshot ? { pricingSnapshot } : {}),
      });
      if (!created.required || !created.token) {
        return json({ ok: true, required: false, message: 'No active required documents in this packet.' });
      }
      const draft = body.draft === true;
      const recipient = draft ? '' : text(body.email, 200);
      const emailSent = recipient
        ? await sendSigningEmail(
            emailEnv(context.env),
            recipient,
            created.token,
            created.bundleCode ?? 'documents',
            `documents-${created.requestId}-${created.token.slice(0, 12)}`,
          )
        : false;
      await sendOperationalNotification(db, context.env, {
        eventKey: 'document_signing_request',
        subject: `Signing request created - ${created.bundleName || created.bundleCode || 'documents'}`,
        text: [
          `A signing request was ${draft ? 'saved as a draft' : 'created'} for ${created.bundleName || created.bundleCode || 'a document packet'}.`,
          `Request: ${created.requestId}`,
          `Recipient email: ${recipient ? 'provided' : 'not sent'}`,
          `Customer email sent: ${emailSent ? 'yes (provider accepted)' : 'no'}`,
          '',
          'Open Operations -> Documents & Agreements -> Signing Requests to track completion.',
          'The secure signing link is not included in this internal notice.',
        ].join('\n'),
        idempotencyKey: `document-signing-request-${created.requestId}`,
        relatedType: 'signing_request',
        ...(created.requestId ? { relatedId: created.requestId } : {}),
      }).catch(() => undefined);
      return json({
        ok: true,
        required: true,
        requestId: created.requestId,
        token: created.token,
        expiresAt: created.expiresAt,
        bundleCode: created.bundleCode,
        bundleName: created.bundleName,
        instructions: created.instructions,
        emailSent,
        draft,
        signingUrl: `/document-sign/?token=${encodeURIComponent(created.token)}`,
      });
    }
    if (action === 'revoke_request') {
      const requestId = text(body.requestId, 100);
      const details = await getSigningRequestDetails(db, requestId);
      if (!details) return json({ ok: false, error: 'signing_request_not_found' }, 404);
      const request = (details.request ?? {}) as Record<string, unknown>;
      if (!branchAllowed(actor, request.branch_id)) return json({ ok: false, error: 'forbidden' }, 403);
      const revoked = await revokeSigningRequest(
        db,
        actor.id,
        requestId,
        text(body.reason, 300) || 'revoked_by_owner',
      );
      return json({ ok: true, ...revoked });
    }
    if (action === 'resend_request') {
      const requestId = text(body.requestId, 100);
      const existingDetails = await getSigningRequestDetails(db, requestId);
      if (!existingDetails) return json({ ok: false, error: 'signing_request_not_found' }, 404);
      const existingRequest = (existingDetails.request ?? {}) as Record<string, unknown>;
      if (!branchAllowed(actor, existingRequest.branch_id)) {
        return json({ ok: false, error: 'forbidden' }, 403);
      }
      let snapshot: Array<Record<string, unknown>> = [];
      try {
        const parsed = JSON.parse(String(existingRequest.requirement_snapshot_json ?? '[]')) as unknown;
        if (Array.isArray(parsed)) snapshot = parsed as Array<Record<string, unknown>>;
      } catch {
        snapshot = [];
      }
      if (
        snapshot.some((item) =>
          findInternalContentProblems(String(item.contentText ?? '')).length > 0,
        )
      ) {
        return json(
          {
            ok: false,
            error: 'document_content_internal_notice',
            message:
              'This request contains an internal review notice and cannot be resent. Create a new request from the corrected approved templates.',
          },
          409,
        );
      }
      const rotated = await rotateSigningRequestToken(db, actor.id, requestId);
      const recipient = text(body.email, 200) || rotated.email;
      const emailSent = recipient
        ? await sendSigningEmail(
            emailEnv(context.env),
            recipient,
            rotated.token,
            rotated.bundleCode || 'documents',
            `documents-resend-${text(body.requestId, 100)}-${rotated.token.slice(0, 12)}`,
          )
        : false;
      return json({
        ok: true,
        token: rotated.token,
        expiresAt: rotated.expiresAt,
        emailSent,
        signingUrl: `/document-sign/?token=${encodeURIComponent(rotated.token)}`,
      });
    }
    if (action === 'countersign') {
      const requestId = text(body.requestId, 100);
      const details = await getSigningRequestDetails(db, requestId);
      if (!details) return json({ ok: false, error: 'signing_request_not_found' }, 404);
      const request = (details.request ?? {}) as Record<string, unknown>;
      if (!branchAllowed(actor, request.branch_id)) return json({ ok: false, error: 'forbidden' }, 403);
      const result = await countersignSigningRequest(
        db,
        actor.id,
        requestId,
        text(body.name, 200) || actor.name,
      );
      if (result.status === 'signed') {
        await queueExecutedDocumentEmail(db, requestId).catch(() => undefined);
        await processExecutedDocumentOutbox(db, context.env, { requestId }).catch(() => undefined);
      }
      return json({ ok: true, ...result });
    }
    if (action === 'verify_signature' || action === 'reject_signature') {
      const signatureId = text(body.signatureId, 100);
      const signatureRow = await getSignatureForDownload(db, signatureId);
      if (!signatureRow) return json({ ok: false, error: 'signature_not_found' }, 404);
      const requestBranch = await db
        .prepare('SELECT branch_id FROM signing_requests WHERE id = ? LIMIT 1')
        .bind(String(signatureRow.signing_request_id ?? ''))
        .first<{ branch_id: string | null }>()
        .catch(() => null);
      if (!branchAllowed(actor, requestBranch?.branch_id ?? null)) {
        return json({ ok: false, error: 'forbidden' }, 403);
      }
      await verifySignature(
        db,
        actor.id,
        signatureId,
        action === 'verify_signature',
        text(body.reason, 500),
      );
      if (action === 'verify_signature') {
        const signature = await getSignatureForDownload(db, signatureId);
        const requestId = String(signature?.signing_request_id ?? '');
        const details = requestId ? await getSigningRequestDetails(db, requestId) : null;
        const request = (details?.request ?? {}) as Record<string, unknown>;
        if (request.status === 'signed') {
          await queueExecutedDocumentEmail(db, requestId).catch(() => undefined);
          await processExecutedDocumentOutbox(db, context.env, { requestId }).catch(() => undefined);
        }
      }
      return json({ ok: true });
    }
    if (action === 'retry_executed_notifications') {
      const result = await processExecutedDocumentOutbox(db, context.env, {
        ...(text(body.requestId, 100) ? { requestId: text(body.requestId, 100) } : {}),
      });
      return json({ ok: true, ...result });
    }
    return json({ ok: false, error: 'invalid_action' }, 400);
  } catch (error) {
    return json(
      { ok: false, error: error instanceof AdminAuthError ? error.code : 'documents_update_failed' },
      error instanceof AdminAuthError ? error.status : 500,
    );
  }
}
