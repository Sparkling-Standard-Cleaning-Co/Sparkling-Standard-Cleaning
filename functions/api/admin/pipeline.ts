import { adminDb, type AdminDbEnv } from '../../../src/lib/admin/d1.ts';
import {
  AdminAuthError,
  requireActor,
  requireCsrf,
  type AdminActor,
} from '../../../src/lib/admin/operations.ts';
import {
  PIPELINE_STAGES,
  PIPELINE_STAGE_LABELS,
  getPipelineDetail,
  listPipelineLeads,
  listPipelineOwners,
  logLeadContact,
  pipelineSummary,
  updateLeadPipelineDetails,
  updateLeadPipelineStage,
} from '../../../src/lib/admin/pipeline.ts';

interface Env extends AdminDbEnv {}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function canWrite(actor: AdminActor): boolean {
  return actor.role === 'owner' || actor.permissions.includes('lead.write');
}

export async function onRequestGet(context: { request: Request; env: Env }): Promise<Response> {
  const db = adminDb(context.env);
  if (!db) return json({ ok: false, error: 'database_not_configured' }, 503);
  try {
    const actor = await requireActor(db, context.request, 'lead.read');
    const url = new URL(context.request.url);
    const id = (url.searchParams.get('id') ?? '').trim();
    if (id) {
      const detail = await getPipelineDetail(db, actor, id);
      return json({ ok: true, ...detail, canWrite: canWrite(actor) });
    }
    const input = {
      stage: url.searchParams.get('stage') ?? '',
      owner: url.searchParams.get('owner') ?? '',
      followUp: url.searchParams.get('followUp') ?? '',
      q: url.searchParams.get('q') ?? '',
    };
    const [leads, owners] = await Promise.all([
      listPipelineLeads(db, actor, input),
      listPipelineOwners(db, actor),
    ]);
    const summary = await pipelineSummary(leads);
    return json({
      ok: true,
      leads,
      summary,
      owners,
      canWrite: canWrite(actor),
      stages: PIPELINE_STAGES.map((stage) => ({
        id: stage,
        label: PIPELINE_STAGE_LABELS[stage],
        closed: stage === 'won' || stage === 'lost',
      })),
    });
  } catch (error) {
    return json(
      { ok: false, error: error instanceof AdminAuthError ? error.code : 'pipeline_failed' },
      error instanceof AdminAuthError ? error.status : 500,
    );
  }
}

export async function onRequestPost(context: { request: Request; env: Env }): Promise<Response> {
  const db = adminDb(context.env);
  if (!db) return json({ ok: false, error: 'database_not_configured' }, 503);
  try {
    const actor = await requireActor(db, context.request, 'lead.write');
    requireCsrf(context.request, actor);
    const body = (await context.request.json().catch(() => ({}))) as Record<string, unknown>;
    const action = String(body.action ?? '');
    if (action === 'update_stage') {
      const result = await updateLeadPipelineStage(db, actor, body);
      return json({ ok: true, ...result });
    }
    if (action === 'update_details') {
      await updateLeadPipelineDetails(db, actor, body);
      return json({ ok: true });
    }
    if (action === 'log_contact') {
      await logLeadContact(db, actor, body);
      return json({ ok: true });
    }
    return json({ ok: false, error: 'invalid_action' }, 400);
  } catch (error) {
    return json(
      { ok: false, error: error instanceof AdminAuthError ? error.code : 'pipeline_update_failed' },
      error instanceof AdminAuthError ? error.status : 500,
    );
  }
}
