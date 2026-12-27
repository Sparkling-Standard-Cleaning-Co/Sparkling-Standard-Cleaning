// POST /api/employee/job-photo — assigned crew before/after job photos.
//
// Photos are stored in the private PHOTOS_BUCKET under server-generated
// job-photo keys after magic-byte validation and metadata stripping. Only
// assigned employees may upload; records are attributed to the team member and
// visible in the administrator Job File through time-limited signed links.
import { adminDb, type AdminDbEnv } from '../../../src/lib/admin/d1.ts';
import { AdminAuthError, audit, requireActor, requireCsrf } from '../../../src/lib/admin/operations.ts';
import { employeeProfile, employeeRoleAllowed } from '../../../src/lib/employee/server.ts';
import { isJobPhotoKey, JOB_PHOTO_KEY_PATTERN } from '../../../src/lib/photos.ts';
import { sanitizePhotoBytes, sniffPhotoFormat } from '../photo-utils.ts';

interface R2Bucket {
  put(
    key: string,
    value: ArrayBuffer | Uint8Array,
    options?: { httpMetadata?: { contentType?: string } },
  ): Promise<unknown>;
}

interface Env extends AdminDbEnv {
  PHOTOS_BUCKET?: R2Bucket;
  PHOTO_OWNER_TOKEN?: string;
}

const MAX_BYTES = 8 * 1024 * 1024;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function sameOrigin(request: Request): boolean {
  const origin = request.headers.get('Origin');
  if (!origin) return true;
  try {
    return new URL(origin).origin === new URL(request.url).origin;
  } catch {
    return false;
  }
}

export async function onRequestPost(context: { request: Request; env: Env }): Promise<Response> {
  const db = adminDb(context.env);
  if (!db) return json({ ok: false, error: 'database_not_configured' }, 503);
  if (!sameOrigin(context.request)) return json({ ok: false, error: 'origin_rejected' }, 403);
  try {
    const actor = await requireActor(db, context.request);
    if (!employeeRoleAllowed(actor)) throw new AdminAuthError(403, 'employee_portal_not_available_for_role');
    const profile = await employeeProfile(db, actor.id);
    if (!profile || profile.status !== 'active') throw new AdminAuthError(403, 'employee_profile_inactive');
    requireCsrf(context.request, actor);
    const bucket = context.env.PHOTOS_BUCKET;
    if (!bucket) return json({ ok: false, error: 'photo_storage_not_configured' }, 503);

    const contentType = context.request.headers.get('Content-Type') ?? '';
    if (!contentType.toLowerCase().includes('multipart/form-data')) {
      return json({ ok: false, error: 'invalid_request' }, 400);
    }
    const length = Number(context.request.headers.get('Content-Length') ?? 0);
    if (length > MAX_BYTES + 512 * 1024) return json({ ok: false, error: 'photo_too_large' }, 413);
    let form: FormData;
    try {
      form = await context.request.formData();
    } catch {
      return json({ ok: false, error: 'invalid_request' }, 400);
    }
    const appointmentId = text(form.get('appointmentId'), 80);
    const phase = text(form.get('phase'), 10);
    const caption = text(form.get('caption'), 300);
    if (!appointmentId || !/^[A-Za-z0-9_-]{4,80}$/.test(appointmentId)) {
      return json({ ok: false, error: 'appointment_required' }, 400);
    }
    if (phase !== 'before' && phase !== 'after') {
      return json({ ok: false, error: 'photo_phase_invalid' }, 400);
    }
    const file = form.get('photo');
    if (!file || typeof file === 'string') {
      return json({ ok: false, error: 'photo_required' }, 400);
    }
    const blob = file as Blob;
    if (blob.size === 0) return json({ ok: false, error: 'photo_required' }, 400);
    if (blob.size > MAX_BYTES) return json({ ok: false, error: 'photo_too_large' }, 413);

    const assigned = await db
      .prepare(
        `SELECT a.id, a.status, a.property_id, a.customer_id, a.branch_id
         FROM appointments a
         JOIN appointment_resources ar ON ar.appointment_id = a.id AND ar.team_member_id = ?
         WHERE a.id = ? LIMIT 1`,
      )
      .bind(profile.teamMemberId, appointmentId)
      .first<{ id: string; status: string; property_id: string; customer_id: string; branch_id: string | null }>();
    if (!assigned) throw new AdminAuthError(403, 'job_not_assigned');
    if (['cancelled', 'no_show'].includes(assigned.status)) {
      throw new AdminAuthError(409, 'job_not_active');
    }

    const original = new Uint8Array(await blob.arrayBuffer());
    const format = sniffPhotoFormat(original.slice(0, 16));
    if (!format) return json({ ok: false, error: 'unsupported_photo_format' }, 415);
    if (format.ext === 'heic') return json({ ok: false, error: 'heic_conversion_required' }, 415);
    let clean: Uint8Array;
    try {
      clean = sanitizePhotoBytes(original);
    } catch {
      return json({ ok: false, error: 'photo_processing_failed' }, 415);
    }
    const key = `job-photos/${appointmentId}/${phase}-${crypto.randomUUID().replace(/-/g, '')}.${format.ext}`;
    if (!isJobPhotoKey(key) || !JOB_PHOTO_KEY_PATTERN.test(key)) {
      return json({ ok: false, error: 'photo_key_invalid' }, 500);
    }
    await bucket.put(key, clean, { httpMetadata: { contentType: format.mime } });
    const id = `jm_${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    await db
      .prepare(
        `INSERT INTO job_media
         (id, appointment_id, kind, r2_key, content_type, uploaded_by_admin_user_id,
          uploaded_by_team_member_id, caption, captured_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(id, appointmentId, phase, key, format.mime, actor.id, profile.teamMemberId, caption, now, now)
      .run();
    await audit(db, {
      actorUserId: actor.id,
      action: 'employee.job_photo_uploaded',
      entityType: 'job_media',
      entityId: id,
      detail: `appointment=${appointmentId};kind=${phase};bytes=${clean.length}`,
    });
    return json({ ok: true, id, kind: phase, contentType: format.mime, caption, createdAt: now });
  } catch (error) {
    return json(
      { ok: false, error: error instanceof AdminAuthError ? error.code : 'job_photo_failed' },
      error instanceof AdminAuthError ? error.status : 500,
    );
  }
}

export async function onRequestGet(): Promise<Response> {
  return json({ ok: false, error: 'method_not_allowed' }, 405);
}
