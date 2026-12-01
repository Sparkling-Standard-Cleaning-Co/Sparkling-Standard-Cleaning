import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import type { D1Database, D1PreparedStatement, D1Result } from '../src/lib/admin/d1.ts';
import { createDemoSession, exchangeDemoToken, readDemoSession, revokeDemoSession } from '../src/lib/demo/session.ts';

class SqlStatement implements D1PreparedStatement {
  private values: unknown[] = [];
  private readonly db: DatabaseSync;
  private readonly sql: string;
  constructor(db: DatabaseSync, sql: string) { this.db = db; this.sql = sql; }
  bind(...values: unknown[]): D1PreparedStatement { this.values = values; return this; }
  async first<T = Record<string, unknown>>(): Promise<T | null> {
    return (this.db.prepare(this.sql).get(...(this.values as never[])) as T | undefined) ?? null;
  }
  async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    return { success: true, results: this.db.prepare(this.sql).all(...(this.values as never[])) as T[] };
  }
  async run(): Promise<D1Result> { this.db.prepare(this.sql).run(...(this.values as never[])); return { success: true }; }
}
class TestD1 implements D1Database {
  readonly raw = new DatabaseSync(':memory:');
  prepare(query: string): D1PreparedStatement { return new SqlStatement(this.raw, query); }
}
function db(): TestD1 {
  const database = new TestD1();
  database.raw.exec('PRAGMA foreign_keys = ON');
  for (const file of fs.readdirSync('migrations').filter((name) => name.endsWith('.sql')).sort()) {
    database.raw.exec(fs.readFileSync(path.join('migrations', file), 'utf8'));
  }
  database.raw.prepare("INSERT INTO admin_users (id, role_id, email, password_hash, display_name, status) VALUES ('owner_demo', 'owner', 'owner-demo@example.test', 'x', 'Owner', 'active')").run();
  return database;
}
function request(cookie = ''): Request {
  return new Request('https://example.test/api/demo/session', { headers: cookie ? { Cookie: cookie } : {} });
}

test('a one-time demonstration code becomes a short-lived server session', async () => {
  const database = db();
  const created = await createDemoSession(database, 'owner_demo');
  assert.match(created.token, /^[a-f0-9]{64}$/);
  assert.ok(await readDemoSession(database, request(`ss_demo=${created.token}`)));
  const exchanged = await exchangeDemoToken(database, created.token);
  assert.ok(exchanged);
  assert.notEqual(exchanged.token, created.token);
  assert.equal(await exchangeDemoToken(database, created.token), null, 'the URL code is one-time');
  const session = await readDemoSession(database, request(`ss_demo=${exchanged.token}`));
  assert.equal(session?.adminUserId, 'owner_demo');
  assert.ok(session?.expiresAt);
  await revokeDemoSession(database, request(`ss_demo=${exchanged.token}`));
  assert.equal(await readDemoSession(database, request(`ss_demo=${exchanged.token}`)), null);
});

test('expired demonstration sessions are not active', async () => {
  const database = db();
  const created = await createDemoSession(database, 'owner_demo');
  const exchanged = await exchangeDemoToken(database, created.token);
  assert.ok(exchanged);
  database.raw
    .prepare('UPDATE demo_sessions SET expires_at = ? WHERE admin_user_id = ?')
    .run('2020-01-01T00:00:00.000Z', 'owner_demo');
  assert.equal(await readDemoSession(database, request(`ss_demo=${exchanged.token}`)), null);
});
test('concurrent exchanges of one demonstration token succeed exactly once', async () => {
  const database = db();
  const created = await createDemoSession(database, 'owner_demo');
  const [first, second] = await Promise.all([
    exchangeDemoToken(database, created.token),
    exchangeDemoToken(database, created.token),
  ]);
  assert.equal([first, second].filter(Boolean).length, 1);
});

test('deactivating the owner invalidates the demonstration session', async () => {
  const database = db();
  const created = await createDemoSession(database, 'owner_demo');
  const exchanged = await exchangeDemoToken(database, created.token);
  assert.ok(exchanged);
  database.raw.prepare("UPDATE admin_users SET status = 'disabled' WHERE id = 'owner_demo'").run();
  assert.equal(await readDemoSession(database, request(`ss_demo=${exchanged.token}`)), null);
  assert.equal(await exchangeDemoToken(database, exchanged.token), null);
});
