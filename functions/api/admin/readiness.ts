import { adminDb, type AdminDbEnv } from '../../../src/lib/admin/d1.ts';
import { AdminAuthError, requireActor } from '../../../src/lib/admin/operations.ts';
import { vaultConfigured, type AccessVaultEnv } from '../../../src/lib/admin/access-vault.ts';
import {
  branchOperationalReadiness,
  listBranchSettings,
  type BranchSettings,
} from '../../../src/lib/branches/settings.ts';
import { parseLatLng } from '../../../src/lib/travel/server-routing.ts';

interface Env extends AdminDbEnv, AccessVaultEnv {
  TURNSTILE_SECRET_KEY?: string;
  RESEND_API_KEY?: string;
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  ADMIN_STRIPE_BILLING_ENABLED?: string;
  ADMIN_STRIPE_SAVED_CARDS_ENABLED?: string;
  ADMIN_STRIPE_OFF_SESSION_ENABLED?: string;
  ADMIN_STRIPE_AUTOMATIC_COLLECTION_ENABLED?: string;
  ADMIN_STRIPE_PORTAL_ENABLED?: string;
  ADMIN_STRIPE_REFUNDS_ENABLED?: string;
  PORTAL_BILLING_ENABLED?: string;
  COMMERCIAL_CHECKOUT_ACTIVATED?: string;
  PHOTOS_BUCKET?: unknown;
  PHOTO_OWNER_TOKEN?: string;
  OPS_ALERT_TOKEN?: string;
  BACKUP_CONTROL_URL?: string;
  BACKUP_CONTROL_TOKEN?: string;
  TRAVEL_ORIGIN?: string;
  GOOGLE_CALENDAR_ID_PENSACOLA?: string;
  GOOGLE_CALENDAR_ID_TAMPA?: string;
  GOOGLE_CALENDAR_ID?: string;
  ANALYTICS_ENABLED?: string;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function calendarEnvValue(env: Env, branchId: string): string {
  return branchId === 'branch_tampa'
    ? (env.GOOGLE_CALENDAR_ID_TAMPA ?? '').trim()
    : (env.GOOGLE_CALENDAR_ID_PENSACOLA ?? '').trim() || (env.GOOGLE_CALENDAR_ID ?? '').trim();
}

function branchDiagnostics(env: Env, branch: BranchSettings): Record<string, unknown> {
  const savedCalendar = branch.calendarId.trim();
  const envCalendar = calendarEnvValue(env, branch.id);
  const effectiveCalendar = savedCalendar || envCalendar;
  const envOrigin = (env.TRAVEL_ORIGIN ?? '').trim();
  const parsedEnv = parseLatLng(envOrigin);
  const savedOrigin = branch.originLat !== null && branch.originLng !== null;
  const originMatches =
    savedOrigin && parsedEnv
      ? Math.abs(Number(branch.originLat) - parsedEnv.lat) < 0.0005 &&
        Math.abs(Number(branch.originLng) - parsedEnv.lng) < 0.0005
      : null;
  return {
    id: branch.id,
    name: branch.name,
    lifecycle: branch.lifecycle,
    calendar: {
      configured: Boolean(effectiveCalendar),
      source: savedCalendar ? 'branch_settings' : envCalendar ? 'environment' : 'not_configured',
      environmentVariable:
        branch.id === 'branch_tampa'
          ? 'GOOGLE_CALENDAR_ID_TAMPA'
          : 'GOOGLE_CALENDAR_ID_PENSACOLA (or legacy GOOGLE_CALENDAR_ID)',
      savedMatchesEnvironment: Boolean(savedCalendar && envCalendar && savedCalendar === envCalendar),
      precedence: 'Saved branch calendar takes precedence over the environment value.',
    },
    origin: {
      configured: savedOrigin || (branch.id === 'branch_pensacola' && Boolean(parsedEnv)),
      source: savedOrigin ? 'branch_settings' : branch.id === 'branch_pensacola' && parsedEnv ? 'environment' : 'not_configured',
      environmentVariable: branch.id === 'branch_tampa' ? 'not used (branch origin required)' : 'TRAVEL_ORIGIN (legacy fallback)',
      savedOriginConfigured: savedOrigin,
      savedCoordinatesVerifiedAt: branch.originVerifiedAt ?? '',
      environmentConfigured: Boolean(envOrigin),
      savedMatchesEnvironment: originMatches,
      precedence:
        'The saved branch dispatch origin is authoritative for public booking travel and dispatch. Legacy TRAVEL_ORIGIN is only a Pensacola fallback; Tampa Bay never uses the Pensacola environment origin.',
      warning:
        !savedOrigin && branch.id === 'branch_pensacola' && parsedEnv
          ? 'Using legacy TRAVEL_ORIGIN fallback for Pensacola. Save a verified branch origin.'
          : !savedOrigin
            ? 'No saved branch operating origin is configured.'
            : branch.id === 'branch_pensacola' && envOrigin && originMatches === false
              ? 'Saved Pensacola origin differs from legacy TRAVEL_ORIGIN; the saved branch origin is authoritative.'
              : '',
    },
  };
}

export async function onRequestGet(context: { request: Request; env: Env }): Promise<Response> {
  const db = adminDb(context.env);
  if (!db) return json({ ok: false, error: 'database_not_configured' }, 503);
  try {
    const actor = await requireActor(db, context.request);
    if (actor.role !== 'owner' && !actor.permissions.includes('settings.write')) {
      return json({ ok: false, error: 'forbidden' }, 403);
    }
    const [branches, backupRuns, incidents, retention, activeHolds, alerts, recentConsents, recurringRuns] = await Promise.all([
      listBranchSettings(db),
      db
        .prepare('SELECT run_key, status, summary, recorded_at FROM backup_runs ORDER BY recorded_at DESC LIMIT 5')
        .all<Record<string, unknown>>()
        .catch(() => ({ results: [] as Array<Record<string, unknown>> })),
      db
        .prepare("SELECT id, incident_key, status, summary, opened_at FROM operations_incidents WHERE status <> 'resolved' ORDER BY opened_at DESC LIMIT 10")
        .all<Record<string, unknown>>()
        .catch(() => ({ results: [] as Array<Record<string, unknown>> })),
      db
        .prepare('SELECT record_type, status, retention_months, automatic_cleanup FROM retention_policies ORDER BY record_type')
        .all<Record<string, unknown>>()
        .catch(() => ({ results: [] as Array<Record<string, unknown>> })),
      db.prepare("SELECT COUNT(*) AS count FROM legal_holds WHERE status = 'active'").first<{ count: number }>().catch(() => ({ count: 0 })),
      db
        .prepare("SELECT status, COUNT(*) AS count FROM operational_alerts WHERE status IN ('new','acknowledged','investigating') GROUP BY status")
        .all<Record<string, unknown>>()
        .catch(() => ({ results: [] as Array<Record<string, unknown>> })),
      db
        .prepare("SELECT kind, COUNT(*) AS count FROM customer_consents WHERE accepted_at >= ? GROUP BY kind")
        .bind(new Date(Date.now() - 365 * 86_400_000).toISOString())
        .all<Record<string, unknown>>()
        .catch(() => ({ results: [] as Array<Record<string, unknown>> })),
      db
        .prepare('SELECT run_key, status, started_at FROM recurring_worker_runs ORDER BY started_at DESC LIMIT 3')
        .all<Record<string, unknown>>()
        .catch(() => ({ results: [] as Array<Record<string, unknown>> })),
    ]);
    const branchRows = await Promise.all(
      branches.map(async (branch) => ({
        ...branchDiagnostics(context.env, branch),
        readiness: await branchOperationalReadiness(db, branch, context.env),
      })),
    );
    const retentionRows = retention.results ?? [];
    const alertCounts = Object.fromEntries((alerts.results ?? []).map((row) => [String(row.status), Number(row.count ?? 0)]));
    return json({
      ok: true,
      generatedAt: new Date().toISOString(),
      environment: {
        turnstileConfigured: Boolean(context.env.TURNSTILE_SECRET_KEY?.trim()),
        emailProviderConfigured: Boolean(context.env.RESEND_API_KEY?.trim()),
        stripeSecretConfigured: Boolean(context.env.STRIPE_SECRET_KEY?.trim()),
        stripeWebhookSecretConfigured: Boolean(context.env.STRIPE_WEBHOOK_SECRET?.trim()),
        propertyAccessVaultConfigured: vaultConfigured(context.env),
        privatePhotoStorageConfigured: Boolean(context.env.PHOTOS_BUCKET),
        photoOwnerTokenConfigured: Boolean(context.env.PHOTO_OWNER_TOKEN?.trim()),
        backupStatusEndpointConfigured: Boolean(context.env.OPS_ALERT_TOKEN?.trim()),
        backupControlConfigured: Boolean(context.env.BACKUP_CONTROL_URL?.trim() && context.env.BACKUP_CONTROL_TOKEN?.trim()),
        firstPartyAnalyticsEnabled: context.env.ANALYTICS_ENABLED !== 'false',
      },
      paymentGates: {
        billing: context.env.ADMIN_STRIPE_BILLING_ENABLED === 'true',
        savedCards: context.env.ADMIN_STRIPE_SAVED_CARDS_ENABLED === 'true',
        offSession: context.env.ADMIN_STRIPE_OFF_SESSION_ENABLED === 'true',
        automaticCollection: context.env.ADMIN_STRIPE_AUTOMATIC_COLLECTION_ENABLED === 'true',
        adminPortal: context.env.ADMIN_STRIPE_PORTAL_ENABLED === 'true',
        portalBilling: context.env.PORTAL_BILLING_ENABLED === 'true',
        adminRefunds: context.env.ADMIN_STRIPE_REFUNDS_ENABLED === 'true',
        commercialCheckout: context.env.COMMERCIAL_CHECKOUT_ACTIVATED === 'true',
        commercialCheckoutPolicy:
          'Public commercial checkout is intentionally disabled by owner policy. Commercial work moves through a confirmed proposal, signed agreement and owner-issued invoice payment link.',
        liveAcceptance:
          'Local isolated test-mode simulation covers authorization, enrollment, collection, declines, authentication and uncertainty. Live Stripe acceptance remains an owner-authorized gate (F-04).',
      },
      branches: branchRows,
      backup: {
        latestRuns: backupRuns.results ?? [],
        openIncidents: incidents.results ?? [],
        recoveryKeyEscrow: 'External sealed custody has not been recorded in D1; owner decision and clean-machine restore rehearsal remain required (F-14).',
      },
      alerts: {
        openByStatus: alertCounts,
        recurringWorkerRuns: recurringRuns.results ?? [],
        escalationPolicy: 'Acknowledged or investigating alerts auto-escalate after 24 hours in the Today command center. Ownership is assigned by alert domain.',
      },
      retention: {
        policies: retentionRows,
        draftCount: retentionRows.filter((row) => String(row.status) === 'draft').length,
        activeCount: retentionRows.filter((row) => String(row.status) === 'active').length,
        automaticCleanupEnabled: retentionRows.filter((row) => Number(row.automatic_cleanup) === 1).length,
        activeLegalHolds: Number(activeHolds?.count ?? 0),
        consentRowsLastYear: (recentConsents.results ?? []).map((row) => ({
          kind: row.kind,
          count: Number(row.count ?? 0),
        })),
        note: 'Draft retention proposals never delete data. Active cleanup requires explicit owner/counsel approval.',
      },
      setupInstructions: [
        ...(context.env.STRIPE_SECRET_KEY?.trim() ? [] : ['Stripe: configure STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET in the deployment environment for payment operations.']),
      ],
      deferredNotes: [
        ...(context.env.TURNSTILE_SECRET_KEY?.trim() ? [] : ['Bot protection (Turnstile) is deferred by owner decision; public forms remain operational with existing server validation and rate limits.']),
        ...(vaultConfigured(context.env) ? [] : ['Encrypted property-access vault is deferred by owner decision; vault operations stay fail-closed and ordinary operations do not require the key.']),
      ],
    });
  } catch (error) {
    return json(
      { ok: false, error: error instanceof AdminAuthError ? error.code : 'readiness_failed' },
      error instanceof AdminAuthError ? error.status : 500,
    );
  }
}
