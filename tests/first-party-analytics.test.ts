import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import type { D1Database, D1PreparedStatement, D1Result } from '../src/lib/admin/d1.ts';
import {
  ANALYTICS_COOKIE,
  firstPartyAnalyticsReport,
  ingestAnalytics,
  recordServerAnalyticsEvent,
  sanitizeAnalyticsPath,
} from '../src/lib/analytics/first-party.ts';

class SqlStatement implements D1PreparedStatement {
  private values: unknown[] = [];
  private readonly db: DatabaseSync;
  private readonly sql: string;
  constructor(db: DatabaseSync, sql: string) {
    this.db = db;
    this.sql = sql;
  }
  bind(...values: unknown[]): D1PreparedStatement {
    this.values = values;
    return this;
  }
  async first<T = Record<string, unknown>>(): Promise<T | null> {
    return (this.db.prepare(this.sql).get(...(this.values as never[])) as T | undefined) ?? null;
  }
  async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    return { success: true, results: this.db.prepare(this.sql).all(...(this.values as never[])) as T[] };
  }
  async run(): Promise<D1Result> {
    this.db.prepare(this.sql).run(...(this.values as never[]));
    return { success: true };
  }
}

class TestD1 implements D1Database {
  readonly raw = new DatabaseSync(':memory:');
  prepare(query: string): D1PreparedStatement {
    return new SqlStatement(this.raw, query);
  }
}

function migratedDb(): TestD1 {
  const db = new TestD1();
  db.raw.exec('PRAGMA foreign_keys = ON');
  const dir = path.join(process.cwd(), 'migrations');
  for (const file of fs.readdirSync(dir).filter((name) => name.endsWith('.sql')).sort()) {
    db.raw.exec(fs.readFileSync(path.join(dir, file), 'utf8'));
  }
  return db;
}

function cookieFrom(setCookie: string): string {
  return setCookie.split(';')[0] ?? '';
}

test('first-party analytics records nothing without consent and clears any session on refusal', async () => {
  const db = migratedDb();
  const request = new Request('https://example.test/api/analytics', {
    method: 'POST',
    headers: { Origin: 'https://example.test', 'Content-Type': 'application/json' },
  });
  const noConsent = await ingestAnalytics(db, request, {
    consent: false,
    events: [{ name: 'page_view', path: '/' }],
  });
  assert.equal(noConsent.ok, true);
  assert.equal(noConsent.recorded, 0);
  assert.match(noConsent.clearCookie ?? '', /Max-Age=0/);
  const sessionCount = db.raw.prepare('SELECT COUNT(*) AS count FROM analytics_sessions').get() as { count: number };
  assert.equal(Number(sessionCount.count), 0);

  const granted = await ingestAnalytics(db, request, {
    consent: true,
    attribution: { landingPath: '/estimate/residential/?email=secret@example.test', referrerHost: 'https://www.google.com/search?q=private', utm: { utm_source: 'google', utm_campaign: 'local' } },
    events: [
      { name: 'page_view', path: '/estimate/residential/?email=secret@example.test', metadata: { service_type: 'deep', email: 'secret@example.test', arbitrary: 'nope' } },
    ],
  });
  assert.equal(granted.recorded, 1);
  assert.match(granted.setCookie ?? '', new RegExp(`^${ANALYTICS_COOKIE}=`));
  assert.match(granted.setCookie ?? '', /HttpOnly/);
  assert.match(granted.setCookie ?? '', /Secure/);
  const session = db.raw.prepare('SELECT * FROM analytics_sessions').get() as Record<string, unknown>;
  assert.equal(session.landing_path, '/estimate/residential/');
  assert.equal(session.referrer_host, 'www.google.com');
  assert.equal(session.utm_source, 'google');
  assert.equal(session.utm_campaign, 'local');
  const storedEvent = db.raw.prepare('SELECT * FROM analytics_events').get() as Record<string, unknown>;
  assert.equal(storedEvent.path, '/estimate/residential/');
  const metadata = JSON.parse(String(storedEvent.metadata_json)) as Record<string, unknown>;
  assert.equal(metadata.service_type, 'deep');
  assert.equal(metadata.email, undefined, 'PII metadata keys are never stored');
  assert.equal(metadata.arbitrary, undefined, 'unknown metadata keys are dropped');
  const dump = JSON.stringify(db.raw.prepare('SELECT * FROM analytics_events').all());
  assert.equal(dump.includes('secret@example.test'), false);

  const cookie = cookieFrom(granted.setCookie ?? '');
  const revoked = await ingestAnalytics(
    db,
    new Request('https://example.test/api/analytics', {
      method: 'POST',
      headers: { Origin: 'https://example.test', Cookie: cookie },
    }),
    { consent: false },
  );
  assert.match(revoked.clearCookie ?? '', /Max-Age=0/);
  const afterRevoke = db.raw.prepare('SELECT revoked_at FROM analytics_sessions').get() as { revoked_at: string | null };
  assert.ok(afterRevoke.revoked_at);
  await recordServerAnalyticsEvent(
    db,
    new Request('https://example.test/api/lead', { headers: { Cookie: cookie } }),
    'cleaning_request_submit',
    { service_type: 'deep' },
  );
  const serverEvents = db.raw.prepare("SELECT COUNT(*) AS count FROM analytics_events WHERE source = 'server'").get() as { count: number };
  assert.equal(Number(serverEvents.count), 0, 'revoked consent blocks server-side conversion recording');
});

test('first-party analytics funnel, attribution and server-confirmed conversions are reportable', async () => {
  const db = migratedDb();
  const base = 'https://example.test/api/analytics';
  const first = await ingestAnalytics(
    db,
    new Request(base, { method: 'POST', headers: { Origin: 'https://example.test' } }),
    {
      consent: true,
      attribution: { landingPath: '/', referrerHost: 'instagram.com', utm: { utm_source: 'instagram', utm_medium: 'social', utm_campaign: 'launch' } },
      events: [{ name: 'page_view', path: '/' }, { name: 'estimate_start', path: '/estimate/residential/', metadata: { service_type: 'deep' } }],
    },
  );
  const cookie = cookieFrom(first.setCookie ?? '');
  const second = await ingestAnalytics(
    db,
    new Request(base, { method: 'POST', headers: { Origin: 'https://example.test', Cookie: cookie } }),
    { consent: true, events: [{ name: 'estimate_complete', path: '/estimate/residential/', metadata: { outcome: 'estimated' } }, { name: 'unknown_event', path: '/' }] },
  );
  assert.equal(second.recorded, 1);
  await recordServerAnalyticsEvent(
    db,
    new Request('https://example.test/api/lead', { headers: { Cookie: cookie } }),
    'cleaning_request_submit',
    { service_type: 'deep', journey: 'residential' },
  );
  const report = await firstPartyAnalyticsReport(db, 30);
  assert.equal(report.sessions, 1);
  assert.equal(report.pageViews, 1);
  assert.equal(report.sources[0]?.source, 'instagram');
  assert.equal(report.campaigns[0]?.campaign, 'launch');
  const funnel = new Map(report.funnel.map((row) => [row.event, row]));
  assert.equal(funnel.get('page_view')?.count, 1);
  assert.equal(funnel.get('estimate_start')?.count, 1);
  assert.equal(funnel.get('estimate_complete')?.count, 1);
  assert.equal(funnel.get('cleaning_request_submit')?.count, 1);
  assert.equal(report.topPages[0]?.path, '/');
});

test('analytics path/URL sanitizers strip queries, fragments and unusual characters', () => {
  assert.equal(sanitizeAnalyticsPath('/estimate/residential/?token=secret#frag'), '/estimate/residential/');
  assert.equal(sanitizeAnalyticsPath('https://evil.example/'), '/');
  assert.equal(sanitizeAnalyticsPath('/portal/<script>'), '/portal/script');
});
