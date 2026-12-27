import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import type { D1Database, D1PreparedStatement, D1Result } from '../src/lib/admin/d1.ts';
import {
  enrollOwner,
  createOpsSession,
  expiredSessionCookie,
  requestOriginAllowed,
  requireCsrf,
  sessionCookie,
} from '../src/lib/admin/operations.ts';
import { hashPassword } from '../src/lib/admin/auth.ts';
import { deviceLabel } from '../src/lib/admin/security.ts';
import { onRequestGet as securityGet } from '../functions/api/admin/security.ts';
import { onRequestPost as authPost } from '../functions/api/admin/auth.ts';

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

test('hardened admin cookies are __Host-, Secure, HttpOnly and SameSite=Strict', () => {
  const cookie = sessionCookie('synthetic-token', new Request('http://localhost:4321/'));
  assert.match(cookie, /^__Host-ss_ops=/);
  assert.match(cookie, /Path=\//);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /Secure/);
  assert.match(cookie, /SameSite=Strict/);
  assert.doesNotMatch(cookie, /Domain=/);
  const expired = expiredSessionCookie();
  assert.match(expired, /^__Host-ss_ops=;/);
  assert.match(expired, /Max-Age=0/);
});

test('origin validation rejects cross-origin browser metadata and preserves non-browser clients', () => {
  const same = new Request('https://example.test/api/admin/customers', {
    method: 'POST',
    headers: { Origin: 'https://example.test' },
  });
  const cross = new Request('https://example.test/api/admin/customers', {
    method: 'POST',
    headers: { Origin: 'https://evil.example' },
  });
  const fetchCross = new Request('https://example.test/api/admin/customers', {
    method: 'POST',
    headers: { 'Sec-Fetch-Site': 'cross-site' },
  });
  const badReferer = new Request('https://example.test/api/admin/customers', {
    method: 'POST',
    headers: { Referer: 'https://evil.example/page' },
  });
  const script = new Request('https://example.test/api/admin/customers', { method: 'POST' });
  assert.equal(requestOriginAllowed(same), true);
  assert.equal(requestOriginAllowed(cross), false);
  assert.equal(requestOriginAllowed(fetchCross), false);
  assert.equal(requestOriginAllowed(badReferer), false);
  assert.equal(requestOriginAllowed(script), true);
  const actor = {
    id: 'actor',
    email: 'actor@example.test',
    name: 'Actor',
    role: 'owner',
    branchId: null,
    csrf: 'csrf-token',
    permissions: ['*'],
    mfaEnabled: false,
  };
  assert.throws(
    () =>
      requireCsrf(
        new Request('https://example.test/api/admin/customers', {
          method: 'POST',
          headers: { Origin: 'https://evil.example', 'X-CSRF-Token': 'csrf-token' },
        }),
        actor,
      ),
    /origin_rejected/,
  );
});

test('admin security history records session lifecycle and failed sign-in without exposing tokens', async () => {
  const db = migratedDb();
  const owner = await enrollOwner(db, {
    email: 'security-owner@example.test',
    name: 'Security Owner',
    password: 'SyntheticOwner!2026',
  });
  const ownerSession = await createOpsSession(
    db,
    owner.id,
    new Request('https://example.test/api/admin/auth', {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0', 'CF-Connecting-IP': '203.0.113.7' },
    }),
  );
  const managerId = 'admin_security_manager';
  await db.raw
    .prepare(
      `INSERT INTO admin_users (id, role_id, email, password_hash, display_name, status, branch_id)
       VALUES (?, 'manager', 'security-manager@example.test', ?, 'Security Manager', 'active', 'branch_pensacola')`,
    )
    .run(managerId, await hashPassword('SyntheticStaff!2026'));
  const managerSession = await createOpsSession(
    db,
    managerId,
    new Request('https://example.test/api/admin/auth', { headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X) Firefox/133.0' } }),
  );

  const failed = await authPost({
    request: new Request('https://example.test/api/admin/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://example.test', 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0) Edg/131.0' },
      body: JSON.stringify({ action: 'login', email: owner.email, password: 'WrongPassword!1' }),
    }),
    env: { DB: db },
  });
  assert.equal(failed.status, 401);

  const ownerView = await securityGet({
    request: new Request('https://example.test/api/admin/security', {
      headers: { Cookie: `__Host-ss_ops=${ownerSession.token}` },
    }),
    env: { DB: db },
  });
  assert.equal(ownerView.status, 200);
  const ownerBody = (await ownerView.json()) as {
    scope: string;
    sessions: Array<Record<string, unknown>>;
    events: Array<Record<string, unknown>>;
  };
  assert.equal(ownerBody.scope, 'all_administrators');
  assert.equal(ownerBody.sessions.length, 2);
  assert.ok(ownerBody.events.some((entry) => entry.event === 'login_failed' && entry.outcome === 'failed'));
  assert.ok(ownerBody.events.some((entry) => entry.event === 'session_created'));
  const ownerRaw = JSON.stringify(ownerBody);
  assert.equal(ownerRaw.includes(ownerSession.token), false, 'session token is never returned');
  assert.equal(ownerRaw.includes(ownerSession.csrf), false, 'CSRF token is never returned');
  assert.equal(ownerRaw.includes('203.0.113.7'), false, 'raw IP is never returned or stored');
  const sessionRow = db.raw.prepare("SELECT device_label, ip_hash, token_hash FROM admin_sessions WHERE user_id = ?").get(owner.id) as Record<string, string>;
  assert.equal(sessionRow.device_label, 'Chrome on Windows');
  assert.notEqual(sessionRow.ip_hash, '203.0.113.7');

  const managerView = await securityGet({
    request: new Request('https://example.test/api/admin/security', {
      headers: { Cookie: `__Host-ss_ops=${managerSession.token}` },
    }),
    env: { DB: db },
  });
  const managerBody = (await managerView.json()) as {
    scope: string;
    sessions: Array<Record<string, unknown>>;
    events: Array<Record<string, unknown>>;
  };
  assert.equal(managerBody.scope, 'own_account');
  assert.equal(managerBody.sessions.length, 1);
  assert.equal(managerBody.events.every((entry) => entry.adminUserId === managerId), true);

  const signOut = await authPost({
    request: new Request('https://example.test/api/admin/auth', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://example.test',
        Cookie: `__Host-ss_ops=${ownerSession.token}`,
        'X-CSRF-Token': ownerSession.csrf,
      },
      body: JSON.stringify({ action: 'logout' }),
    }),
    env: { DB: db },
  });
  assert.equal(signOut.status, 200);
  const events = db.raw.prepare("SELECT event FROM admin_security_events WHERE admin_user_id = ? ORDER BY created_at").all(owner.id) as Array<{ event: string }>;
  assert.ok(events.some((row) => row.event === 'logout' || row.event === 'session_signed_out'));
});

test('device labels are derived without storing or requiring raw user-agent strings', () => {
  assert.equal(deviceLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) Safari/604.1'), 'Safari on iOS');
  assert.equal(deviceLabel(''), 'Unknown device');
  assert.equal(deviceLabel('curl/8.0'), 'Browser on Unknown OS');
});
