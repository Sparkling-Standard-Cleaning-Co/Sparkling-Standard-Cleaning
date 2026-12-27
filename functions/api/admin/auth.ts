import { adminDb, type AdminDbEnv, type D1Database } from '../../../src/lib/admin/d1.ts';
import {
  AdminAuthError,
  authenticate,
  createOpsSession,
  enrollOwner,
  expiredSessionCookie,
  auditFromRequest,
  markSessionStepUp,
  rateLimit,
  readOpsActor,
  requestOriginAllowed,
  requireCsrf,
  revokeSession,
  sessionCookie,
  setupRequired,
} from '../../../src/lib/admin/operations.ts';
import { constantTimeEqual, hashToken } from '../../../src/lib/admin/auth.ts';
import { deviceLabel, recordSecurityEvent } from '../../../src/lib/admin/security.ts';
import { branchViewCookie, requestedBranchView } from '../../../src/lib/admin/branch-view.ts';
import { branchConfig } from '../../../src/config/branches.ts';
import {
  createEmailMfaChallenge,
  createMfaChallenge,
  emailMfaChallengeExists,
  generateEmailCode,
  prepareEmailMfaResend,
  verifyEmailMfaChallenge,
  verifyMfaChallenge,
} from '../../../src/lib/admin/mfa.ts';
import {
  acceptInvite,
  passwordResetStatus,
  requestPasswordReset,
  resetPassword,
} from '../../../src/lib/admin/accounts.ts';
import {
  buildOpsMfaCodeEmail,
  buildOpsPasswordChangedEmail,
  buildOpsPasswordResetEmail,
  sendAdminEmail,
} from '../../../src/lib/admin/email.ts';

interface Env extends AdminDbEnv {
  ADMIN_SETUP_CODE?: string;
  MFA_ENCRYPTION_KEY?: string;
  RESEND_API_KEY?: string;
  RESEND_FROM_EMAIL?: string;
  PUBLIC_SITE_URL?: string;
}

const GENERIC_RESET_MESSAGE =
  'If that email belongs to an active administrator account, a single-use reset link is on its way. Check the inbox and spam folder.';

function sameOrigin(request: Request): boolean {
  return requestOriginAllowed(request);
}

function emailAddress(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value);
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...headers,
    },
  });
}

function safeText(value: unknown, max = 200): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

async function ready(env: Env): Promise<D1Database> {
  const db = adminDb(env);
  if (!db) throw new AdminAuthError(503, 'database_not_configured');
  return db;
}

export async function onRequestGet(context: { request: Request; env: Env }): Promise<Response> {
  const db = adminDb(context.env);
  if (!db) return json({ ok: false, configured: false, error: 'database_not_configured' }, 503);
  try {
    const required = await setupRequired(db);
    const actor = required ? null : await readOpsActor(db, context.request);
    return json({
      ok: true,
      configured: true,
      setupRequired: required,
      authenticated: Boolean(actor),
      actor: actor
        ? {
            id: actor.id,
            email: actor.email,
            name: actor.name,
            role: actor.role,
            branchId: actor.branchId,
            canSelectBranch: actor.role === 'owner',
            branchView: requestedBranchView(context.request),
            permissions: actor.permissions,
            mfaEnabled: actor.mfaEnabled,
            mfaMethod: actor.mfaMethod ?? 'totp',
          }
        : null,
      csrf: actor?.csrf ?? null,
    });
  } catch {
    return json({ ok: false, configured: true, error: 'auth_status_failed' }, 500);
  }
}

async function actorPayload(
  db: D1Database,
  userId: string,
): Promise<{ id: string; email: string; name: string; role: string; branchId: string | null; permissions: string[]; mfaEnabled: boolean; mfaMethod: 'totp' | 'email' } | null> {
  const row = await db
    .prepare(
      `SELECT id, email, display_name, role_id, branch_id, mfa_enabled, mfa_method FROM admin_users
       WHERE id = ? AND status = 'active' LIMIT 1`,
    )
    .bind(userId)
    .first<{ id: string; email: string; display_name: string; role_id: string; branch_id: string | null; mfa_enabled: number; mfa_method: string | null }>();
  if (!row) return null;
  const perms = await db
    .prepare('SELECT permission FROM admin_role_permissions WHERE role_id = ?')
    .bind(row.role_id)
    .all<{ permission: string }>();
  return {
    id: row.id,
    email: row.email,
    name: row.display_name,
    role: row.role_id,
    branchId: row.branch_id ?? null,
    mfaEnabled: Number(row.mfa_enabled) === 1,
    mfaMethod: row.mfa_method === 'email' ? 'email' : 'totp',
    permissions: (perms.results ?? []).map((entry) => entry.permission),
  };
}

export async function onRequestPost(context: { request: Request; env: Env }): Promise<Response> {
  let db: D1Database;
  try {
    db = await ready(context.env);
  } catch (error) {
    return json({ ok: false, error: (error as AdminAuthError).code }, 503);
  }

  if (!sameOrigin(context.request)) return json({ ok: false, error: 'origin_rejected' }, 403);

  let payload: Record<string, unknown>;
  try {
    payload = (await context.request.json()) as Record<string, unknown>;
  } catch {
    return json({ ok: false, error: 'invalid_request' }, 400);
  }

  const action = safeText(payload.action, 30);
  const ip = context.request.headers.get('CF-Connecting-IP') ?? 'local';
  const ipKey = `ops:ip:${await hashToken(ip)}`;
  const sessionFor = async (userId: string, stepUp = false): Promise<Response | null> => {
    const actor = await actorPayload(db, userId);
    if (!actor) return null;
    const session = await createOpsSession(db, actor.id, context.request, stepUp ? { stepUpAt: new Date().toISOString() } : {});
    return json(
      { ok: true, actor, csrf: session.csrf },
      200,
      { 'Set-Cookie': sessionCookie(session.token, context.request) },
    );
  };

  if (action === 'accept_invite') {
    if (!(await rateLimit(db, `ops:invite:${ipKey}`, 10, 15, 15))) {
      return json({ ok: false, error: 'rate_limited' }, 429);
    }
    try {
      const user = await acceptInvite(db, {
        token: safeText(payload.token, 300),
        password: safeText(payload.password, 200),
        name: safeText(payload.name, 120),
      });
      return (await sessionFor(user.id)) ?? json({ ok: false, error: 'invite_failed' }, 400);
    } catch (error) {
      return json(
        { ok: false, error: error instanceof AdminAuthError ? error.code : 'invite_failed' },
        error instanceof AdminAuthError ? error.status : 400,
      );
    }
  }

  if (action === 'request_reset') {
    if (!(await rateLimit(db, `ops:forgot:${ipKey}`, 6, 15, 15))) {
      return json({ ok: false, error: 'rate_limited' }, 429);
    }
    const email = safeText(payload.email, 200).toLowerCase();
    const generic = json({ ok: true, message: GENERIC_RESET_MESSAGE });
    if (!emailAddress(email)) return generic;
    // Per-address throttling stays generic so it never confirms an account.
    if (!(await rateLimit(db, `ops:forgot:email:${await hashToken(email)}`, 3, 60, 60))) {
      return generic;
    }
    const reset = await requestPasswordReset(db, email);
    if (!reset) return generic;
    const site = context.env.PUBLIC_SITE_URL?.trim() || new URL(context.request.url).origin;
    const delivered = await sendAdminEmail(
      {
        ...(context.env.RESEND_API_KEY ? { RESEND_API_KEY: context.env.RESEND_API_KEY } : {}),
        ...(context.env.RESEND_FROM_EMAIL ? { RESEND_FROM_EMAIL: context.env.RESEND_FROM_EMAIL } : {}),
        PUBLIC_SITE_URL: site,
      },
      reset.email,
      buildOpsPasswordResetEmail({ PUBLIC_SITE_URL: site }, reset.token, reset.name),
      `ops-reset-${reset.id}`,
    );
    await auditFromRequest(
      db,
      context.request,
      null,
      delivered ? 'admin.password_reset_email_sent' : 'admin.password_reset_email_failed',
    );
    return generic;
  }

  if (action === 'reset_check') {
    if (!(await rateLimit(db, `ops:resetcheck:${ipKey}`, 40, 15, 15))) {
      return json({ ok: false, error: 'rate_limited' }, 429);
    }
    const status = await passwordResetStatus(db, safeText(payload.token, 300));
    return json({ ok: true, valid: status.valid, expiresAt: status.expiresAt });
  }

  if (action === 'reset_password') {
    if (!(await rateLimit(db, `ops:reset:${ipKey}`, 10, 15, 15))) {
      return json({ ok: false, error: 'rate_limited' }, 429);
    }
    try {
      const result = await resetPassword(db, {
        token: safeText(payload.token, 300),
        password: safeText(payload.password, 200),
      });
      const site = context.env.PUBLIC_SITE_URL?.trim() || new URL(context.request.url).origin;
      await sendAdminEmail(
        {
          ...(context.env.RESEND_API_KEY ? { RESEND_API_KEY: context.env.RESEND_API_KEY } : {}),
          ...(context.env.RESEND_FROM_EMAIL ? { RESEND_FROM_EMAIL: context.env.RESEND_FROM_EMAIL } : {}),
          PUBLIC_SITE_URL: site,
        },
        result.email,
        buildOpsPasswordChangedEmail({ PUBLIC_SITE_URL: site }),
        `ops-password-changed-${result.userId}-${Date.now()}`,
      );
      await auditFromRequest(db, context.request, null, 'admin.password_reset_completed');
      return json({ ok: true });
    } catch (error) {
      return json(
        { ok: false, error: error instanceof AdminAuthError ? error.code : 'reset_failed' },
        error instanceof AdminAuthError ? error.status : 400,
      );
    }
  }

  if (action === 'mfa_resend') {
    if (!(await rateLimit(db, `ops:mfa-resend:${ipKey}`, 10, 15, 15))) {
      return json({ ok: false, error: 'rate_limited' }, 429);
    }
    const challengeToken = safeText(payload.challengeToken, 300);
    const code = generateEmailCode();
    const prepared = await prepareEmailMfaResend(db, challengeToken, code);
    if (!prepared.ok) {
      if (prepared.reason === 'cooldown') {
        return json(
          { ok: false, error: 'mfa_resend_cooldown', retryAfterSeconds: prepared.retryAfterSeconds },
          429,
        );
      }
      return json({ ok: false, error: 'mfa_challenge_invalid' }, 401);
    }
    const recipient = await actorPayload(db, prepared.userId);
    if (!recipient) return json({ ok: false, error: 'mfa_challenge_invalid' }, 401);
    const site = context.env.PUBLIC_SITE_URL?.trim() || new URL(context.request.url).origin;
    const delivered = await sendAdminEmail(
      {
        ...(context.env.RESEND_API_KEY ? { RESEND_API_KEY: context.env.RESEND_API_KEY } : {}),
        ...(context.env.RESEND_FROM_EMAIL ? { RESEND_FROM_EMAIL: context.env.RESEND_FROM_EMAIL } : {}),
        PUBLIC_SITE_URL: site,
      },
      recipient.email,
      buildOpsMfaCodeEmail({ PUBLIC_SITE_URL: site }, code, recipient.name),
      `ops-mfa-code-${crypto.randomUUID()}`,
    );
    if (!delivered) {
      await auditFromRequest(db, context.request, null, 'admin.mfa_email_failed');
      return json({ ok: false, error: 'mfa_email_unavailable' }, 503);
    }
    await auditFromRequest(db, context.request, null, 'admin.mfa_email_resent');
    return json({
      ok: true,
      expiresAt: prepared.expiresAt,
      resendAfterSeconds: prepared.resendAfterSeconds,
    });
  }

  if (action === 'mfa_verify') {
    if (!(await rateLimit(db, `ops:mfa:${ipKey}`, 20, 15, 15))) {
      return json({ ok: false, error: 'rate_limited' }, 429);
    }
    const challengeToken = safeText(payload.challengeToken, 300);
    const emailChallenge = await emailMfaChallengeExists(db, challengeToken);
    const verified = emailChallenge
      ? await verifyEmailMfaChallenge(db, challengeToken, {
          code: safeText(payload.code, 20),
          recoveryCode: safeText(payload.recoveryCode, 40),
        })
      : await verifyMfaChallenge(db, challengeToken, {
          code: safeText(payload.code, 20),
          recoveryCode: safeText(payload.recoveryCode, 40),
          ...(context.env.MFA_ENCRYPTION_KEY ? { encryptionKey: context.env.MFA_ENCRYPTION_KEY } : {}),
        });
    if (!verified) {
      await auditFromRequest(db, context.request, null, 'admin.mfa_failed');
      return json({ ok: false, error: 'mfa_invalid' }, 401);
    }
    const verifiedActor = await actorPayload(db, verified.userId);
    if (verifiedActor) {
      await auditFromRequest(db, context.request, { ...verifiedActor, csrf: '', permissions: [], mfaEnabled: true }, 'admin.mfa_verified');
    }
    return (await sessionFor(verified.userId, true)) ?? json({ ok: false, error: 'mfa_failed' }, 401);
  }

  if (action === 'step_up_start') {
    const actor = await readOpsActor(db, context.request);
    if (!actor) return json({ ok: false, error: 'unauthorized' }, 401);
    requireCsrf(context.request, actor);
    if (!actor.mfaEnabled) return json({ ok: false, error: 'mfa_not_enabled' }, 400);
    if (!(await rateLimit(db, `ops:stepup:${actor.id}`, 10, 15, 15))) {
      return json({ ok: false, error: 'rate_limited' }, 429);
    }
    if (actor.mfaMethod === 'email') {
      const key = context.env.RESEND_API_KEY?.trim();
      if (!key) return json({ ok: false, error: 'mfa_email_unavailable' }, 503);
      const code = generateEmailCode();
      const challenge = await createEmailMfaChallenge(db, actor.id, code);
      const site = context.env.PUBLIC_SITE_URL?.trim() || new URL(context.request.url).origin;
      const delivered = await sendAdminEmail(
        {
          RESEND_API_KEY: key,
          ...(context.env.RESEND_FROM_EMAIL ? { RESEND_FROM_EMAIL: context.env.RESEND_FROM_EMAIL } : {}),
          PUBLIC_SITE_URL: site,
        },
        actor.email,
        buildOpsMfaCodeEmail({ PUBLIC_SITE_URL: site }, code, actor.name),
        `ops-stepup-code-${crypto.randomUUID()}`,
      );
      if (!delivered) {
        await auditFromRequest(db, context.request, actor, 'admin.step_up_email_failed');
        return json({ ok: false, error: 'mfa_email_unavailable' }, 503);
      }
      await auditFromRequest(db, context.request, actor, 'admin.step_up_started');
      return json({
        ok: true,
        mfaMethod: 'email',
        challengeToken: challenge.token,
        expiresAt: challenge.expiresAt,
      });
    }
    const challenge = await createMfaChallenge(db, actor.id);
    await auditFromRequest(db, context.request, actor, 'admin.step_up_started');
    return json({ ok: true, mfaMethod: 'totp', challengeToken: challenge.token, expiresAt: challenge.expiresAt });
  }

  if (action === 'step_up_verify') {
    const actor = await readOpsActor(db, context.request);
    if (!actor) return json({ ok: false, error: 'unauthorized' }, 401);
    requireCsrf(context.request, actor);
    if (!actor.mfaEnabled) return json({ ok: false, error: 'mfa_not_enabled' }, 400);
    if (!(await rateLimit(db, `ops:stepup-verify:${actor.id}`, 20, 15, 15))) {
      return json({ ok: false, error: 'rate_limited' }, 429);
    }
    const challengeToken = safeText(payload.challengeToken, 300);
    const emailChallenge = await emailMfaChallengeExists(db, challengeToken);
    const verified = emailChallenge
      ? await verifyEmailMfaChallenge(db, challengeToken, {
          code: safeText(payload.code, 20),
          recoveryCode: safeText(payload.recoveryCode, 40),
        })
      : await verifyMfaChallenge(db, challengeToken, {
          code: safeText(payload.code, 20),
          recoveryCode: safeText(payload.recoveryCode, 40),
          ...(context.env.MFA_ENCRYPTION_KEY ? { encryptionKey: context.env.MFA_ENCRYPTION_KEY } : {}),
        });
    if (!verified || verified.userId !== actor.id || !actor.sessionId) {
      await auditFromRequest(db, context.request, actor, 'admin.step_up_failed');
      return json({ ok: false, error: 'mfa_invalid' }, 401);
    }
    await markSessionStepUp(db, actor.sessionId, actor.id);
    await auditFromRequest(db, context.request, actor, 'admin.step_up_verified');
    return json({ ok: true });
  }
  if (action === 'setup') {
    const required = await setupRequired(db);
    if (!required) return json({ ok: false, error: 'already_configured' }, 409);
    const expected = context.env.ADMIN_SETUP_CODE?.trim();
    if (!expected) return json({ ok: false, error: 'setup_unavailable' }, 503);
    if (!(await rateLimit(db, `ops:setup:${await hashToken(ip)}`, 10, 15, 15))) {
      return json({ ok: false, error: 'rate_limited' }, 429);
    }
    if (!constantTimeEqual(safeText(payload.setupCode, 200), expected)) {
      return json({ ok: false, error: 'setup_code_invalid' }, 403);
    }
    const email = safeText(payload.email, 200).toLowerCase();
    const password = safeText(payload.password, 200);
    const name = safeText(payload.name, 120);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
      return json({ ok: false, error: 'email_invalid' }, 400);
    }
    try {
      const owner = await enrollOwner(db, { email, name, password });
      const session = await createOpsSession(db, owner.id, context.request);
      return json(
        { ok: true, actor: { ...owner, permissions: ['*'] }, csrf: session.csrf },
        200,
        { 'Set-Cookie': sessionCookie(session.token, context.request) },
      );
    } catch (error) {
      const status = error instanceof AdminAuthError ? error.status : 400;
      const code = error instanceof AdminAuthError ? error.code : 'setup_failed';
      return json({ ok: false, error: code }, status);
    }
  }

  if (action === 'login') {
    if (!(await rateLimit(db, ipKey, 10, 15, 15))) {
      return json({ ok: false, error: 'rate_limited' }, 429);
    }
    const email = safeText(payload.email, 200).toLowerCase();
    const password = safeText(payload.password, 200);
    if (!email || !password) return json({ ok: false, error: 'credentials_required' }, 400);
    if (!(await rateLimit(db, `ops:login:${await hashToken(email)}`, 20, 15, 15))) {
      await recordSecurityEvent(db, {
        event: 'login_rate_limited',
        outcome: 'blocked',
        device: deviceLabel(context.request.headers.get('User-Agent') ?? ''),
        ipHash: await hashToken(ip),
      });
      return json({ ok: false, error: 'rate_limited' }, 429);
    }
    const actor = await authenticate(db, email, password);
    if (!actor) {
      await recordSecurityEvent(db, {
        event: 'login_failed',
        outcome: 'failed',
        device: deviceLabel(context.request.headers.get('User-Agent') ?? ''),
        ipHash: await hashToken(ip),
        detail: 'invalid_credentials',
      });
      await auditFromRequest(db, context.request, null, 'admin.login_failed');
      return json({ ok: false, error: 'credentials_invalid' }, 401);
    }
    if (actor.mfaEnabled && actor.mfaMethod === 'email') {
      const code = generateEmailCode();
      const challenge = await createEmailMfaChallenge(db, actor.id, code);
      const site = context.env.PUBLIC_SITE_URL?.trim() || new URL(context.request.url).origin;
      const delivered = await sendAdminEmail(
        {
          ...(context.env.RESEND_API_KEY ? { RESEND_API_KEY: context.env.RESEND_API_KEY } : {}),
          ...(context.env.RESEND_FROM_EMAIL ? { RESEND_FROM_EMAIL: context.env.RESEND_FROM_EMAIL } : {}),
          PUBLIC_SITE_URL: site,
        },
        actor.email,
        buildOpsMfaCodeEmail({ PUBLIC_SITE_URL: site }, code, actor.name),
        `ops-mfa-code-${crypto.randomUUID()}`,
      );
      if (!delivered) {
        await auditFromRequest(db, context.request, null, 'admin.mfa_email_failed');
        return json({ ok: false, error: 'mfa_email_unavailable' }, 503);
      }
      await auditFromRequest(db, context.request, { ...actor, csrf: '', permissions: [], mfaEnabled: true }, 'admin.mfa_challenge');
      return json({
        ok: true,
        mfaRequired: true,
        mfaMethod: 'email',
        challengeToken: challenge.token,
        expiresAt: challenge.expiresAt,
        resendAfterSeconds: challenge.resendAfterSeconds,
      });
    }
    if (actor.mfaEnabled) {
      const challenge = await createMfaChallenge(db, actor.id);
      await auditFromRequest(db, context.request, { ...actor, csrf: '', permissions: [], mfaEnabled: true }, 'admin.mfa_challenge');
      return json({
        ok: true,
        mfaRequired: true,
        mfaMethod: 'totp',
        challengeToken: challenge.token,
        expiresAt: challenge.expiresAt,
      });
    }
    await auditFromRequest(db, context.request, { ...actor, csrf: '', permissions: [], mfaEnabled: false }, 'admin.login_succeeded');
    return (await sessionFor(actor.id)) ?? json({ ok: false, error: 'login_failed' }, 500);
  }


  if (action === 'branch_view') {
    const actor = await readOpsActor(db, context.request);
    if (!actor || actor.role !== 'owner') return json({ ok: false, error: 'forbidden' }, 403);
    try {
      requireCsrf(context.request, actor);
    } catch (error) {
      return json({ ok: false, error: (error as AdminAuthError).code }, 403);
    }
    const requested = safeText(payload.branchView, 80);
    if (requested !== 'all' && !branchConfig(requested)) {
      return json({ ok: false, error: 'branch_invalid' }, 400);
    }
    const value = requested === 'all' ? null : requested;
    await auditFromRequest(db, context.request, actor, 'admin.branch_view_changed');
    return json(
      { ok: true, branchView: value },
      200,
      { 'Set-Cookie': branchViewCookie(value, context.request) },
    );
  }
  if (action === 'logout') {
    const actor = await readOpsActor(db, context.request);
    if (!actor) return json({ ok: true }, 200, { 'Set-Cookie': expiredSessionCookie(context.request) });
    try {
      requireCsrf(context.request, actor);
    } catch (error) {
      return json({ ok: false, error: (error as AdminAuthError).code }, 403);
    }
    await auditFromRequest(db, context.request, actor, 'admin.logout');
    await recordSecurityEvent(db, {
      adminUserId: actor.id,
      sessionId: actor.sessionId ?? null,
      event: 'logout',
      outcome: 'success',
      device: deviceLabel(context.request.headers.get('User-Agent') ?? ''),
      ipHash: await hashToken(ip),
    });
    await revokeSession(db, context.request);
    return json({ ok: true }, 200, { 'Set-Cookie': expiredSessionCookie(context.request) });
  }

  return json({ ok: false, error: 'invalid_action' }, 400);
}
