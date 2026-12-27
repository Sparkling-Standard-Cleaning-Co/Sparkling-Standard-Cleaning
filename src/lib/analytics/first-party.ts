// Consent-gated first-party analytics.
//
// Privacy rules:
// - Nothing is recorded without an explicit analytics consent flag.
// - No raw IP, IP address hash, name, email, phone, address, free text or
//   payment data is stored. Only a random session token hash is retained.
// - URLs are reduced to pathname only (queries/fragments dropped).
// - Referrers are reduced to hostname only; UTM values are bounded tokens.
// - Event names and metadata keys are closed allowlists.
import type { D1Database } from '../admin/d1.ts';

export const ANALYTICS_COOKIE = '__Host-ss_analytics';
export const ANALYTICS_SESSION_TTL_SECONDS = 30 * 60;
export const ANALYTICS_CONSENT_VERSION = 'first-party-analytics-2026-12-26.v1';

export const FIRST_PARTY_EVENTS = [
  'page_view',
  'call_click',
  'text_click',
  'estimate_start',
  'estimate_step',
  'estimate_complete',
  'cleaning_request_submit',
  'commercial_quote_start',
  'commercial_quote_submit',
  'str_request_start',
  'str_request_submit',
  'church_request_start',
  'church_request_submit',
  'booking_request',
  'review_link_click',
  'promotion_displayed',
  'promotion_dismissed',
  'promotion_claimed',
  'promotion_estimate_applied',
  'promotion_request_submit',
  'checkout_started',
  'payment_completed',
  'portal_sign_in',
  'payment_authorization_signed',
] as const;

export type FirstPartyEventName = (typeof FIRST_PARTY_EVENTS)[number];
const EVENT_SET = new Set<string>(FIRST_PARTY_EVENTS);

const SERVER_EVENTS = new Set<string>([
  'cleaning_request_submit',
  'commercial_quote_submit',
  'str_request_submit',
  'church_request_submit',
  'booking_request',
  'checkout_started',
  'payment_completed',
  'portal_sign_in',
  'payment_authorization_signed',
]);

const META_ALLOWLIST = new Set<string>([
  'service_type',
  'facility_type',
  'journey',
  'step',
  'outcome',
  'code',
  'platform',
  'cta_slot',
  'frequency',
  'slot',
]);

const UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'] as const;

export interface FirstPartyEventInput {
  name?: unknown;
  path?: unknown;
  metadata?: unknown;
}

export interface AnalyticsEnv {
  ANALYTICS_ENABLED?: string;
}

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function cookieValue(request: Request, name: string): string {
  const header = request.headers.get('Cookie') ?? '';
  for (const part of header.split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return rest.join('=');
  }
  return '';
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function sanitizeAnalyticsPath(value: unknown): string {
  const raw = text(value, 300);
  if (!raw.startsWith('/')) return '/';
  const pathOnly = raw.split(/[?#]/)[0] ?? '/';
  const cleaned = pathOnly.replace(/[^A-Za-z0-9/_\-.]/g, '');
  if (cleaned.length > 160) return `${cleaned.slice(0, 160)}`;
  return cleaned || '/';
}

export function sanitizeHost(value: unknown): string {
  const raw = text(value, 200).toLowerCase();
  if (!raw) return '';
  try {
    const parsed = new URL(raw.includes('://') ? raw : `https://${raw}`);
    const host = parsed.hostname.toLowerCase();
    return /^[a-z0-9.-]{1,120}$/.test(host) ? host : '';
  } catch {
    return '';
  }
}

function sanitizeToken(value: unknown, max = 80): string {
  return text(value, max).replace(/[^A-Za-z0-9._~-]/g, '').slice(0, max);
}

function sanitizeMetadata(raw: unknown): Record<string, string | number> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const clean: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!META_ALLOWLIST.has(key)) continue;
    if (typeof value === 'number' && Number.isFinite(value)) {
      clean[key] = Math.round(value);
    } else if (typeof value === 'string') {
      const safe = value.replace(/[^A-Za-z0-9 _.-]/g, '').slice(0, 80);
      if (safe) clean[key] = safe;
    } else if (typeof value === 'boolean') {
      clean[key] = value ? 1 : 0;
    }
  }
  return clean;
}

export function analyticsCookieHeader(token: string): string {
  return `${ANALYTICS_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${ANALYTICS_SESSION_TTL_SECONDS}`;
}

export function clearAnalyticsCookieHeader(): string {
  return `${ANALYTICS_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}

function sameOrigin(request: Request): boolean {
  const origin = request.headers.get('Origin');
  if (origin) {
    try {
      return new URL(origin).origin === new URL(request.url).origin;
    } catch {
      return false;
    }
  }
  const fetchSite = request.headers.get('Sec-Fetch-Site');
  if (fetchSite) return fetchSite === 'same-origin' || fetchSite === 'none';
  return true;
}

export interface AnalyticsIngestResult {
  ok: boolean;
  status: number;
  error?: string;
  recorded?: number;
  consent?: boolean;
  setCookie?: string;
  clearCookie?: string;
}

export async function ingestAnalytics(
  db: D1Database,
  request: Request,
  body: Record<string, unknown>,
  options: { now?: Date } = {},
): Promise<AnalyticsIngestResult> {
  if (!sameOrigin(request)) return { ok: false, status: 403, error: 'origin_rejected' };
  const now = options.now ?? new Date();
  const nowIso = now.toISOString();
  const token = cookieValue(request, ANALYTICS_COOKIE);
  const tokenHash = token ? await sha256(token) : '';
  const existing = tokenHash
    ? await db
        .prepare('SELECT id, revoked_at, last_seen_at FROM analytics_sessions WHERE token_hash = ? LIMIT 1')
        .bind(tokenHash)
        .first<{ id: string; revoked_at: string | null; last_seen_at: string }>()
        .catch(() => null)
    : null;
  if (body.consent !== true) {
    if (existing && !existing.revoked_at) {
      await db
        .prepare('UPDATE analytics_sessions SET revoked_at = ?, last_seen_at = ? WHERE id = ?')
        .bind(nowIso, nowIso, existing.id)
        .run()
        .catch(() => undefined);
    }
    return { ok: true, status: 200, consent: false, recorded: 0, clearCookie: clearAnalyticsCookieHeader() };
  }
  if (options && (options as { disabled?: boolean }).disabled) {
    return { ok: true, status: 200, consent: true, recorded: 0 };
  }
  const rawEvents = Array.isArray(body.events) ? body.events : [];
  const events = rawEvents
    .slice(0, 25)
    .map((entry) => {
      const value = (entry ?? {}) as FirstPartyEventInput;
      const name = text(value.name, 60);
      if (!EVENT_SET.has(name)) return null;
      return {
        name,
        path: sanitizeAnalyticsPath(value.path),
        metadata: sanitizeMetadata(value.metadata),
      };
    })
    .filter((entry): entry is { name: string; path: string; metadata: Record<string, string | number> } => entry !== null);

  let sessionId = existing && !existing.revoked_at ? existing.id : '';
  let setCookie: string | undefined;
  if (!sessionId) {
    const newToken = randomToken();
    const newHash = await sha256(newToken);
    sessionId = `anas_${crypto.randomUUID()}`;
    const attribution = (body.attribution && typeof body.attribution === 'object'
      ? body.attribution
      : {}) as Record<string, unknown>;
    const utm = (attribution.utm && typeof attribution.utm === 'object'
      ? attribution.utm
      : {}) as Record<string, unknown>;
    const landingPath = sanitizeAnalyticsPath(attribution.landingPath ?? events[0]?.path ?? '/');
    const referrerHost = sanitizeHost(attribution.referrerHost);
    const utmValues = UTM_KEYS.map((key) => sanitizeToken(utm[key]));
    await db
      .prepare(
        `INSERT INTO analytics_sessions
         (id, token_hash, visitor_hash, landing_path, last_path, referrer_host,
          utm_source, utm_medium, utm_campaign, utm_content, utm_term, consent_version,
          first_seen_at, last_seen_at, created_at)
         VALUES (?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        sessionId,
        newHash,
        landingPath,
        landingPath,
        referrerHost,
        utmValues[0] ?? '',
        utmValues[1] ?? '',
        utmValues[2] ?? '',
        utmValues[3] ?? '',
        utmValues[4] ?? '',
        ANALYTICS_CONSENT_VERSION,
        nowIso,
        nowIso,
        nowIso,
      )
      .run();
    setCookie = analyticsCookieHeader(newToken);
  }
  const lastPath = events.length ? events[events.length - 1]!.path : '';
  await db
    .prepare(
      `UPDATE analytics_sessions
       SET last_seen_at = ?, last_path = CASE WHEN ? <> '' THEN ? ELSE last_path END,
           event_count = event_count + ?
       WHERE id = ?`,
    )
    .bind(nowIso, lastPath, lastPath, events.length, sessionId)
    .run();
  for (const event of events) {
    await db
      .prepare(
        `INSERT INTO analytics_events (id, session_id, name, path, source, metadata_json, created_at)
         VALUES (?, ?, ?, ?, 'client', ?, ?)`,
      )
      .bind(
        `anae_${crypto.randomUUID()}`,
        sessionId,
        event.name,
        event.path,
        JSON.stringify(event.metadata),
        nowIso,
      )
      .run();
  }
  return { ok: true, status: 200, consent: true, recorded: events.length, ...(setCookie ? { setCookie } : {}) };
}

/** Records a server-confirmed conversion for an active consented analytics session only. */
export async function recordServerAnalyticsEvent(
  db: D1Database | null | undefined,
  request: Request,
  name: FirstPartyEventName,
  metadata: Record<string, unknown> = {},
): Promise<void> {
  if (!db || !SERVER_EVENTS.has(name)) return;
  const token = cookieValue(request, ANALYTICS_COOKIE);
  if (!token) return;
  try {
    const tokenHash = await sha256(token);
    const session = await db
      .prepare(
        `SELECT id FROM analytics_sessions
         WHERE token_hash = ? AND revoked_at IS NULL AND last_seen_at >= ? LIMIT 1`,
      )
      .bind(tokenHash, new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString())
      .first<{ id: string }>();
    if (!session) return;
    const path = sanitizeAnalyticsPath(new URL(request.url).pathname);
    await db
      .prepare(
        `INSERT INTO analytics_events (id, session_id, name, path, source, metadata_json, created_at)
         VALUES (?, ?, ?, ?, 'server', ?, ?)`,
      )
      .bind(
        `anae_${crypto.randomUUID()}`,
        session.id,
        name,
        path,
        JSON.stringify(sanitizeMetadata(metadata)),
        new Date().toISOString(),
      )
      .run();
    await db
      .prepare('UPDATE analytics_sessions SET event_count = event_count + 1, last_seen_at = ? WHERE id = ?')
      .bind(new Date().toISOString(), session.id)
      .run()
      .catch(() => undefined);
  } catch {
    // Analytics must never affect a business transaction.
  }
}

export interface FirstPartyReport {
  rangeDays: number;
  since: string;
  consentVersion: string;
  sessions: number;
  eventCount: number;
  pageViews: number;
  funnel: Array<{ event: string; count: number; sessions: number; rateFromSessions: number }>;
  topPages: Array<{ path: string; views: number }>;
  sources: Array<{ source: string; sessions: number }>;
  campaigns: Array<{ campaign: string; source: string; medium: string; sessions: number }>;
  daily: Array<{ date: string; pageViews: number; conversions: number }>;
  note: string;
}

export async function firstPartyAnalyticsReport(
  db: D1Database,
  daysInput: number,
  now = new Date(),
): Promise<FirstPartyReport> {
  const rangeDays = Math.max(1, Math.min(180, Math.round(Number(daysInput) || 30)));
  const sinceDate = new Date(now.getTime() - rangeDays * 86_400_000);
  const since = sinceDate.toISOString();
  const [sessionRow, eventRow, nameRows, pageRows, sourceRows, campaignRows, dailyRows] = await Promise.all([
    db
      .prepare('SELECT COUNT(*) AS count FROM analytics_sessions WHERE created_at >= ? AND revoked_at IS NULL')
      .bind(since)
      .first<{ count: number }>()
      .catch(() => ({ count: 0 })),
    db
      .prepare('SELECT COUNT(*) AS count, COALESCE(SUM(CASE WHEN name = ? THEN 1 ELSE 0 END),0) AS page_views FROM analytics_events WHERE created_at >= ?')
      .bind('page_view', since)
      .first<{ count: number; page_views: number }>()
      .catch(() => ({ count: 0, page_views: 0 })),
    db
      .prepare(
        `SELECT name, COUNT(*) AS count, COUNT(DISTINCT session_id) AS sessions
         FROM analytics_events WHERE created_at >= ? GROUP BY name`,
      )
      .bind(since)
      .all<{ name: string; count: number; sessions: number }>()
      .catch(() => ({ results: [] as Array<{ name: string; count: number; sessions: number }> })),
    db
      .prepare(
        `SELECT path, COUNT(*) AS views FROM analytics_events
         WHERE name = 'page_view' AND created_at >= ? GROUP BY path ORDER BY views DESC LIMIT 12`,
      )
      .bind(since)
      .all<{ path: string; views: number }>()
      .catch(() => ({ results: [] as Array<{ path: string; views: number }> })),
    db
      .prepare(
        `SELECT CASE
                  WHEN utm_source <> '' THEN utm_source
                  WHEN referrer_host <> '' THEN referrer_host
                  ELSE 'direct'
                END AS source,
                COUNT(*) AS sessions
         FROM analytics_sessions WHERE created_at >= ? AND revoked_at IS NULL
         GROUP BY source ORDER BY sessions DESC LIMIT 12`,
      )
      .bind(since)
      .all<{ source: string; sessions: number }>()
      .catch(() => ({ results: [] as Array<{ source: string; sessions: number }> })),
    db
      .prepare(
        `SELECT utm_campaign AS campaign, utm_source AS source, utm_medium AS medium, COUNT(*) AS sessions
         FROM analytics_sessions
         WHERE created_at >= ? AND revoked_at IS NULL AND (utm_campaign <> '' OR utm_source <> '' OR utm_medium <> '')
         GROUP BY utm_campaign, utm_source, utm_medium ORDER BY sessions DESC LIMIT 12`,
      )
      .bind(since)
      .all<{ campaign: string; source: string; medium: string; sessions: number }>()
      .catch(() => ({ results: [] as Array<{ campaign: string; source: string; medium: string; sessions: number }> })),
    db
      .prepare(
        `SELECT substr(created_at, 1, 10) AS date,
                COALESCE(SUM(CASE WHEN name = 'page_view' THEN 1 ELSE 0 END),0) AS page_views,
                COALESCE(SUM(CASE WHEN name IN ('cleaning_request_submit','commercial_quote_submit','str_request_submit','church_request_submit','booking_request','checkout_started','payment_completed') THEN 1 ELSE 0 END),0) AS conversions
         FROM analytics_events WHERE created_at >= ? GROUP BY substr(created_at, 1, 10)
         ORDER BY date ASC LIMIT 60`,
      )
      .bind(since)
      .all<{ date: string; page_views: number; conversions: number }>()
      .catch(() => ({ results: [] as Array<{ date: string; page_views: number; conversions: number }> })),
  ]);
  const sessions = Number(sessionRow?.count ?? 0);
  const byName = new Map((nameRows.results ?? []).map((row) => [row.name, row]));
  const funnelNames: FirstPartyEventName[] = [
    'page_view',
    'estimate_start',
    'estimate_complete',
    'cleaning_request_submit',
    'booking_request',
    'checkout_started',
    'payment_completed',
  ];
  const funnel = funnelNames.map((event) => {
    const row = byName.get(event);
    const count = Number(row?.count ?? 0);
    const unique = Number(row?.sessions ?? 0);
    return {
      event,
      count,
      sessions: unique,
      rateFromSessions: sessions > 0 ? Math.round((unique / sessions) * 1000) / 10 : 0,
    };
  });
  return {
    rangeDays,
    since,
    consentVersion: ANALYTICS_CONSENT_VERSION,
    sessions,
    eventCount: Number(eventRow?.count ?? 0),
    pageViews: Number(eventRow?.page_views ?? 0),
    funnel,
    topPages: (pageRows.results ?? []).map((row) => ({ path: row.path, views: Number(row.views) })),
    sources: (sourceRows.results ?? []).map((row) => ({ source: row.source || 'direct', sessions: Number(row.sessions) })),
    campaigns: (campaignRows.results ?? []).map((row) => ({
      campaign: row.campaign || '(not set)',
      source: row.source || '(not set)',
      medium: row.medium || '(not set)',
      sessions: Number(row.sessions),
    })),
    daily: (dailyRows.results ?? []).map((row) => ({
      date: row.date,
      pageViews: Number(row.page_views),
      conversions: Number(row.conversions),
    })),
    note: 'First-party, consent-gated analytics. No raw IP, personal details, free text or cross-site identifiers are stored. Sessions are anonymous and 30-minute.',
  };
}
