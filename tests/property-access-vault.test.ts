import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import type { D1Database, D1PreparedStatement, D1Result } from '../src/lib/admin/d1.ts';
import { enrollOwner, createOpsSession } from '../src/lib/admin/operations.ts';
import { hashPassword } from '../src/lib/admin/auth.ts';
import { onRequestGet as vaultGet, onRequestPost as vaultPost } from '../functions/api/admin/access-vault.ts';
import { onRequestGet as meGet } from '../functions/api/employee/me.ts';
import { onRequestPost as jobsPost } from '../functions/api/employee/jobs.ts';
import {
  createAccessEntry,
  listAccessVault,
  parseVaultKey,
  looksLikeAccessSecret,
  scanSensitiveAccessData,
  purgeExpiredAccessSecrets,
} from '../src/lib/admin/access-vault.ts';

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

const KEY = Buffer.alloc(32, 7).toString('base64');
const ENV = { PROPERTY_ACCESS_VAULT_KEY: KEY };
const NOW = Date.now();
const HOUR = 60 * 60 * 1000;

function seed(db: TestD1) {
  db.raw
    .prepare(
      `INSERT INTO customers (id, first_name, last_name, status, primary_branch_id) VALUES ('cust_vault', 'Vault', 'Customer', 'active', 'branch_pensacola')`,
    )
    .run();
  db.raw
    .prepare(
      `INSERT INTO properties (id, customer_id, branch_id, label, line1, city, state, postal_code, status)
       VALUES ('prop_vault', 'cust_vault', 'branch_pensacola', 'Home', '100 Private Way', 'Pensacola', 'FL', '32502', 'active')`,
    )
    .run();
}

async function setup(db: TestD1) {
  seed(db);
  const owner = await enrollOwner(db, {
    email: 'vault-owner@example.test',
    name: 'Vault Owner',
    password: 'SyntheticOwner!2026',
  });
  const ownerSession = await createOpsSession(db, owner.id, new Request('https://example.test/api/admin/auth'));
  const managerId = 'admin_vault_manager';
  await db.raw
    .prepare(
      `INSERT INTO admin_users (id, role_id, email, password_hash, display_name, status, branch_id)
       VALUES (?, 'manager', 'vault-manager@example.test', ?, 'Vault Manager', 'active', 'branch_pensacola')`,
    )
    .run(managerId, await hashPassword('SyntheticStaff!2026'));
  const managerSession = await createOpsSession(db, managerId, new Request('https://example.test/api/admin/auth'));
  const remoteManagerId = 'admin_vault_remote';
  await db.raw
    .prepare(
      `INSERT INTO admin_users (id, role_id, email, password_hash, display_name, status, branch_id)
       VALUES (?, 'manager', 'vault-remote@example.test', ?, 'Remote Manager', 'active', 'branch_tampa')`,
    )
    .run(remoteManagerId, await hashPassword('SyntheticStaff!2026'));
  const remoteSession = await createOpsSession(db, remoteManagerId, new Request('https://example.test/api/admin/auth'));
  const cleanerId = 'admin_vault_cleaner';
  await db.raw
    .prepare(
      `INSERT INTO admin_users (id, role_id, email, password_hash, display_name, status, branch_id)
       VALUES (?, 'cleaner', 'vault-cleaner@example.test', ?, 'Vault Cleaner', 'active', 'branch_pensacola')`,
    )
    .run(cleanerId, await hashPassword('SyntheticStaff!2026'));
  const cleanerSession = await createOpsSession(db, cleanerId, new Request('https://example.test/api/admin/auth'));
  db.raw
    .prepare(
      `INSERT INTO team_members (id, branch_id, admin_user_id, display_name, email, status, is_bookable)
       VALUES ('team_vault', 'branch_pensacola', ?, 'Vault Cleaner', 'vault-cleaner@example.test', 'active', 1)`,
    )
    .run(cleanerId);
  return {
    owner: { id: owner.id, cookie: `ss_ops=${ownerSession.token}`, csrf: ownerSession.csrf },
    manager: { id: managerId, cookie: `ss_ops=${managerSession.token}`, csrf: managerSession.csrf },
    remote: { id: remoteManagerId, cookie: `ss_ops=${remoteSession.token}`, csrf: remoteSession.csrf },
    cleaner: { id: cleanerId, cookie: `ss_ops=${cleanerSession.token}`, csrf: cleanerSession.csrf },
  };
}

function post(path: string, body: Record<string, unknown>, cookie: string, csrf: string): Request {
  return new Request(`https://example.test${path}`, {
    method: 'POST',
    headers: { Cookie: cookie, 'X-CSRF-Token': csrf, 'Content-Type': 'application/json', Origin: 'https://example.test' },
    body: JSON.stringify(body),
  });
}

test('key parsing fails closed for missing or malformed keys', () => {
  assert.equal(parseVaultKey(''), null);
  assert.equal(parseVaultKey('not-a-key'), null);
  assert.ok(parseVaultKey(KEY));
  assert.ok(parseVaultKey(Buffer.alloc(32, 1).toString('hex')));
});

test('encrypted vault stores ciphertext only, audits metadata, and enforces single-use time-limited reveal', async () => {
  const db = migratedDb();
  const { owner, manager, remote } = await setup(db);

  const created = await vaultPost({
    request: post(
      '/api/admin/access-vault',
      { action: 'create', propertyId: 'prop_vault', accessMethod: 'lockbox', label: 'Front porch', secret: 'GATE-42-SECRET', expiresAt: new Date(NOW + 24 * HOUR).toISOString(), purgeAfter: new Date(NOW + 72 * HOUR).toISOString() },
      owner.cookie,
      owner.csrf,
    ),
    env: { DB: db, ...ENV },
  });
  assert.equal(created.status, 200);
  const createdBody = (await created.json()) as { ok: boolean; id: string };
  assert.equal(createdBody.ok, true);

  const stored = db.raw
    .prepare('SELECT secret_ciphertext, secret_iv FROM property_access_vault WHERE id = ?')
    .get(createdBody.id) as { secret_ciphertext: string; secret_iv: string };
  assert.ok(stored.secret_ciphertext.length > 10);
  assert.equal(stored.secret_ciphertext.includes('GATE-42-SECRET'), false, 'secret is never stored in plaintext');
  assert.equal(stored.secret_iv.length > 0, true);

  const listed = await vaultGet({
    request: new Request('https://example.test/api/admin/access-vault?propertyId=prop_vault', {
      headers: { Cookie: manager.cookie },
    }),
    env: { DB: db, ...ENV },
  });
  assert.equal(listed.status, 200);
  const listText = await listed.text();
  assert.equal(listText.includes('GATE-42-SECRET'), false, 'metadata listing never includes the secret');
  assert.equal(listText.includes(stored.secret_ciphertext), false, 'metadata listing never includes ciphertext');
  const parsed = JSON.parse(listText) as { entries: Array<{ id: string }>; canReveal: boolean };
  assert.equal(parsed.canReveal, false);
  assert.equal(parsed.entries.length, 1);

  const remoteList = await vaultGet({
    request: new Request('https://example.test/api/admin/access-vault?propertyId=prop_vault', {
      headers: { Cookie: remote.cookie },
    }),
    env: { DB: db, ...ENV },
  });
  assert.equal(remoteList.status, 403, 'other branch cannot read the vault');

  const managerReveal = await vaultPost({
    request: post('/api/admin/access-vault', { action: 'request_reveal', id: createdBody.id }, manager.cookie, manager.csrf),
    env: { DB: db, ...ENV },
  });
  assert.equal(managerReveal.status, 403, 'only the owner can request an admin reveal');

  const grantResponse = await vaultPost({
    request: post('/api/admin/access-vault', { action: 'request_reveal', id: createdBody.id }, owner.cookie, owner.csrf),
    env: { DB: db, ...ENV },
  });
  assert.equal(grantResponse.status, 200);
  const grant = (await grantResponse.json()) as { token: string; expiresAt: string };
  assert.ok(grant.token);

  const revealed = await vaultPost({
    request: post('/api/admin/access-vault', { action: 'reveal', token: grant.token }, owner.cookie, owner.csrf),
    env: { DB: db, ...ENV },
  });
  assert.equal(revealed.status, 200);
  const revealedBody = (await revealed.json()) as { secret: string; accessMethod: string };
  assert.equal(revealedBody.secret, 'GATE-42-SECRET');
  assert.equal(revealedBody.accessMethod, 'lockbox');

  const replay = await vaultPost({
    request: post('/api/admin/access-vault', { action: 'reveal', token: grant.token }, owner.cookie, owner.csrf),
    env: { DB: db, ...ENV },
  });
  assert.equal(replay.status, 403, 'reveal token is single use');

  const auditRows = db.raw
    .prepare("SELECT action FROM property_access_audit WHERE vault_id = ? ORDER BY created_at")
    .all(createdBody.id) as Array<{ action: string }>;
  assert.ok(auditRows.some((row) => row.action === 'created'));
  assert.ok(auditRows.some((row) => row.action === 'reveal_granted'));
  assert.ok(auditRows.some((row) => row.action === 'revealed'));

  const revoked = await vaultPost({
    request: post('/api/admin/access-vault', { action: 'revoke', id: createdBody.id }, manager.cookie, manager.csrf),
    env: { DB: db, ...ENV },
  });
  assert.equal(revoked.status, 200);
  const afterRevoke = await vaultPost({
    request: post('/api/admin/access-vault', { action: 'request_reveal', id: createdBody.id }, owner.cookie, owner.csrf),
    env: { DB: db, ...ENV },
  });
  assert.equal(afterRevoke.status, 409);
});

test('vault fails closed without a valid encryption key and never writes plaintext', async () => {
  const db = migratedDb();
  seed(db);
  const owner = await enrollOwner(db, {
    email: 'vault-owner2@example.test',
    name: 'Vault Owner',
    password: 'SyntheticOwner!2026',
  });
  const session = await createOpsSession(db, owner.id, new Request('https://example.test/api/admin/auth'));
  const request = post(
    '/api/admin/access-vault',
    { action: 'create', propertyId: 'prop_vault', accessMethod: 'key', secret: 'TOP-SECRET' },
    `ss_ops=${session.token}`,
    session.csrf,
  );
  for (const badEnv of [{}, { PROPERTY_ACCESS_VAULT_KEY: 'short' }]) {
    const response = await vaultPost({ request: request.clone(), env: { DB: db, ...badEnv } });
    assert.equal(response.status, 503);
    const body = (await response.json()) as { error: string };
    assert.equal(body.error, 'access_vault_key_unavailable');
  }
  const count = db.raw.prepare('SELECT COUNT(*) AS count FROM property_access_vault').get() as { count: number };
  assert.equal(Number(count.count), 0, 'no plaintext or ciphertext entry is created without a key');
});

test('assigned crew can reveal only for their own active appointment window', async () => {
  const db = migratedDb();
  const { cleaner, owner } = await setup(db);
  db.raw
    .prepare(
      `INSERT INTO appointments
       (id, branch_id, customer_id, property_id, status, start_at, end_at, timezone, duration_minutes, crew_size, source, reference, notes)
       VALUES ('appt_vault', 'branch_pensacola', 'cust_vault', 'prop_vault', 'confirmed', ?, ?, 'America/Chicago', 120, 1, 'admin', 'VAULT-1', '')`,
    )
    .run(new Date(NOW + 30 * 60 * 1000).toISOString(), new Date(NOW + 150 * 60 * 1000).toISOString());
  db.raw
    .prepare("INSERT INTO appointment_resources (appointment_id, team_member_id, role) VALUES ('appt_vault', 'team_vault', 'lead')")
    .run();
  const ownerActor = { id: owner.id, email: 'seed@example.test', name: 'Seed', role: 'owner', branchId: null, csrf: '', permissions: ['*'], mfaEnabled: false };
  const entry = await createAccessEntry(
    db,
    ownerActor as never,
    { propertyId: 'prop_vault', accessMethod: 'key', label: 'Kitchen door', secret: 'CREW-ONLY-99' },
    ENV,
  );

  const me = await meGet({
    request: new Request('https://example.test/api/employee/me', { headers: { Cookie: cleaner.cookie } }),
    env: { DB: db, ...ENV },
  });
  assert.equal(me.status, 200);
  const meBody = (await me.json()) as { jobs: Array<{ id: string; instructions: string; accessVault: Array<{ id: string; label: string }> }> };
  const job = meBody.jobs.find((row) => row.id === 'appt_vault');
  assert.ok(job, 'assigned job returned');
  assert.equal(job.instructions.includes('crewed'), false);
  assert.equal(JSON.stringify(meBody).includes('CREW-ONLY-99'), false, 'me payload never contains secrets');
  assert.equal(job.accessVault[0]?.id, entry.id);

  const requestResponse = await jobsPost({
    request: post('/api/employee/jobs', { action: 'request_access_reveal', appointmentId: 'appt_vault', vaultId: entry.id }, cleaner.cookie, cleaner.csrf),
    env: { DB: db, ...ENV },
  });
  assert.equal(requestResponse.status, 200);
  const grant = (await requestResponse.json()) as { token: string };
  const revealed = await jobsPost({
    request: post('/api/employee/jobs', { action: 'reveal_access', appointmentId: 'appt_vault', token: grant.token }, cleaner.cookie, cleaner.csrf),
    env: { DB: db, ...ENV },
  });
  assert.equal(revealed.status, 200);
  const secretBody = (await revealed.json()) as { secret: string };
  assert.equal(secretBody.secret, 'CREW-ONLY-99');

  db.raw
    .prepare("UPDATE appointments SET start_at = ?, end_at = ? WHERE id = 'appt_vault'")
    .run(new Date(NOW + 2 * 24 * HOUR).toISOString(), new Date(NOW + 2 * 24 * HOUR + 2 * HOUR).toISOString());
  const outside = await jobsPost({
    request: post('/api/employee/jobs', { action: 'request_access_reveal', appointmentId: 'appt_vault', vaultId: entry.id }, cleaner.cookie, cleaner.csrf),
    env: { DB: db, ...ENV },
  });
  assert.equal(outside.status, 403);
  assert.equal(((await outside.json()) as { error: string }).error, 'outside_service_window');
});

test('historical sensitive-access scan is read-only and purge clears only expired ciphertext', async () => {
  const db = migratedDb();
  seed(db);
  const owner = await enrollOwner(db, {
    email: 'vault-owner3@example.test',
    name: 'Vault Owner',
    password: 'SyntheticOwner!2026',
  });
  db.raw
    .prepare("UPDATE properties SET access_notes = 'Gate code 4321 on the keypad' WHERE id = 'prop_vault'")
    .run();
  const scan = await scanSensitiveAccessData(db);
  assert.equal((scan.counts as { properties: number }).properties, 1);
  const unchanged = db.raw.prepare("SELECT access_notes FROM properties WHERE id = 'prop_vault'").get() as { access_notes: string };
  assert.equal(unchanged.access_notes, 'Gate code 4321 on the keypad', 'scan never mutates historical records');
  assert.equal(looksLikeAccessSecret('Please call when you arrive'), false);

  const actor = { id: owner.id, email: owner.email, name: owner.name, role: 'owner', branchId: null, csrf: '', permissions: ['*'], mfaEnabled: false };
  const past = new Date(NOW - HOUR).toISOString();
  const entry = await createAccessEntry(
    db,
    actor as never,
    { propertyId: 'prop_vault', accessMethod: 'lockbox', secret: 'EXPIRING-1', expiresAt: past, purgeAfter: past },
    ENV,
  ).catch(() => null);
  assert.equal(entry, null, 'an already-expired entry cannot be created');
  const active = await createAccessEntry(
    db,
    actor as never,
    { propertyId: 'prop_vault', accessMethod: 'lockbox', secret: 'EXPIRED-SECRET', expiresAt: new Date(NOW + HOUR).toISOString(), purgeAfter: new Date(NOW + 2 * HOUR).toISOString() },
    ENV,
  );
  db.raw
    .prepare("UPDATE property_access_vault SET status = 'expired', expires_at = ?, purge_after = ? WHERE id = ?")
    .run(past, past, active.id);
  const dry = await purgeExpiredAccessSecrets(db, { dryRun: true });
  assert.equal(dry.eligible, 1);
  assert.equal(dry.purged, 0);
  const purge = await purgeExpiredAccessSecrets(db, { dryRun: false });
  assert.equal(purge.purged, 1);
  const row = db.raw.prepare('SELECT secret_ciphertext, status FROM property_access_vault WHERE id = ?').get(active.id) as { secret_ciphertext: string; status: string };
  assert.equal(row.secret_ciphertext, '');
  assert.equal(row.status, 'expired');
  const listed = await listAccessVault(db, actor as never, 'prop_vault', ENV);
  assert.equal(JSON.stringify(listed).includes('EXPIRED-SECRET'), false);
});
