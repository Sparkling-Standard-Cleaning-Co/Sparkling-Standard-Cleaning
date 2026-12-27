import { adminDb, type AdminDbEnv } from '../../../src/lib/admin/d1.ts';
import { AdminAuthError, requireActor } from '../../../src/lib/admin/operations.ts';
import { firstPartyAnalyticsReport } from '../../../src/lib/analytics/first-party.ts';

interface Env extends AdminDbEnv {}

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
    const actor = await requireActor(db, context.request, 'finance.read');
    const url = new URL(context.request.url);
    const days = Number(url.searchParams.get('days') ?? 30);
    const report = await firstPartyAnalyticsReport(db, days);
    if (url.searchParams.get('format') === 'csv') {
      const lines = ['section,key,value,extra'];
      lines.push(`summary,sessions,${report.sessions},`);
      lines.push(`summary,page_views,${report.pageViews},`);
      lines.push(`summary,events,${report.eventCount},`);
      for (const entry of report.funnel) {
        lines.push(`funnel,${entry.event},${entry.count},sessions=${entry.sessions};rate=${entry.rateFromSessions}`);
      }
      for (const page of report.topPages) lines.push(`top_page,"${page.path.replaceAll('"', '""')}",${page.views},`);
      for (const source of report.sources) lines.push(`source,"${source.source.replaceAll('"', '""')}",${source.sessions},`);
      for (const campaign of report.campaigns) {
        lines.push(`campaign,"${campaign.campaign.replaceAll('"', '""')}",${campaign.sessions},"source=${campaign.source};medium=${campaign.medium}"`);
      }
      return new Response(lines.join('\n'), {
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="sparkling-standard-first-party-analytics-${report.rangeDays}d.csv"`,
          'Cache-Control': 'no-store',
        },
      });
    }
    return json({
      ok: true,
      report,
      generatedFor: actor.role,
    });
  } catch (error) {
    return json(
      { ok: false, error: error instanceof AdminAuthError ? error.code : 'analytics_report_failed' },
      error instanceof AdminAuthError ? error.status : 500,
    );
  }
}
