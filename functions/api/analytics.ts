import { adminDb, type AdminDbEnv } from '../../src/lib/admin/d1.ts';
import { checkPublicRateLimit, clientIp, consumePublicRateLimit } from '../../src/lib/public-rate-limit.ts';
import {
  ingestAnalytics,
  type AnalyticsEnv,
} from '../../src/lib/analytics/first-party.ts';

interface Env extends AdminDbEnv, AnalyticsEnv {}

const POLICY = { limit: 120, windowSeconds: 60, blockSeconds: 300 };

function json(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers },
  });
}

export async function onRequestPost(context: { request: Request; env: Env }): Promise<Response> {
  const db = adminDb(context.env);
  if (!db) return json({ ok: true, recorded: 0, consent: false });
  if (context.env.ANALYTICS_ENABLED === 'false') {
    return json({ ok: true, recorded: 0, consent: false });
  }
  try {
    const body = (await context.request.json().catch(() => ({}))) as Record<string, unknown>;
    if (body.consent === true) {
      const ip = clientIp(context.request);
      const status = await checkPublicRateLimit(db, 'analytics-ingest', ip, POLICY);
      if (status.limited) {
        return json(
          { ok: false, error: 'rate_limited', retryAfterSeconds: status.retryAfterSeconds },
          429,
        );
      }
      await consumePublicRateLimit(db, 'analytics-ingest', ip, POLICY);
    }
    const result = await ingestAnalytics(db, context.request, body);
    const headers: Record<string, string> = {};
    if (result.setCookie) headers['Set-Cookie'] = result.setCookie;
    if (result.clearCookie) headers['Set-Cookie'] = result.clearCookie;
    if (!result.ok) return json({ ok: false, error: result.error ?? 'analytics_failed' }, result.status, headers);
    return json({ ok: true, recorded: result.recorded ?? 0, consent: result.consent === true }, 200, headers);
  } catch {
    return json({ ok: false, error: 'analytics_failed' }, 500);
  }
}

export async function onRequestGet(): Promise<Response> {
  return json({ ok: false, error: 'method_not_allowed' }, 405);
}
