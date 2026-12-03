import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import type { D1Database, D1PreparedStatement, D1Result } from '../src/lib/admin/d1.ts';
import type { AdminActor } from '../src/lib/admin/operations.ts';
import {
  archiveCommercialAsset,
  assignCommercialAssetFamily,
  getCommercialAsset,
  listCommercialAssetFamilies,
  readCommercialAssetBytes,
  replaceCommercialAsset,
  restoreCommercialAsset,
  uploadCommercialAsset,
  type CommercialAssetEnv,
} from '../src/lib/commercial/assets.ts';
import { previewCommercialPacket, sendCommercialPacket } from '../src/lib/commercial/delivery.ts';
import {
  sendVendorDocumentDelivery,
  listVendorDocumentDeliveries,
} from '../src/lib/commercial/vendor-delivery.ts';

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
  async run(): Promise<D1Result> {
    this.db.prepare(this.sql).run(...(this.values as never[]));
    return { success: true };
  }
}

class TestD1 implements D1Database {
  readonly raw = new DatabaseSync(':memory:');
  prepare(query: string): D1PreparedStatement { return new SqlStatement(this.raw, query); }
  async batch<T = Record<string, unknown>>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
    this.raw.exec('BEGIN');
    try {
      const results: D1Result<T>[] = [];
      for (const statement of statements) results.push((await statement.run()) as D1Result<T>);
      this.raw.exec('COMMIT');
      return results;
    } catch (error) {
      this.raw.exec('ROLLBACK');
      throw error;
    }
  }
}

class TestBucket {
  readonly objects = new Map<string, Uint8Array>();
  async put(key: string, value: ArrayBuffer | Uint8Array): Promise<unknown> {
    this.objects.set(key, value instanceof Uint8Array ? new Uint8Array(value) : new Uint8Array(value));
    return { key };
  }
  async get(key: string): Promise<{ arrayBuffer: () => Promise<ArrayBuffer> } | null> {
    const value = this.objects.get(key);
    if (!value) return null;
    return {
      arrayBuffer: async () =>
        value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength) as ArrayBuffer,
    };
  }
  async delete(key: string): Promise<unknown> {
    this.objects.delete(key);
    return { deleted: true };
  }
}

const actor: AdminActor = {
  id: 'admin_owner',
  email: 'owner@sparkling-standard.com',
  name: 'Owner',
  role: 'owner',
  branchId: null,
  csrf: '',
  permissions: [],
  mfaEnabled: true,
};

function database(): TestD1 {
  const db = new TestD1();
  db.raw.exec('PRAGMA foreign_keys = ON');
  for (const file of fs.readdirSync('migrations').filter((name) => name.endsWith('.sql')).sort()) {
    db.raw.exec(fs.readFileSync(path.join('migrations', file), 'utf8'));
  }
  db.raw.prepare(
    "INSERT INTO admin_users (id, role_id, email, password_hash, display_name, status) VALUES ('admin_owner', 'owner', 'owner@sparkling-standard.com', 'synthetic', 'Owner', 'active')",
  ).run();
  db.raw.prepare(
    "INSERT INTO customers (id, primary_branch_id, company_name, first_name, last_name, status) VALUES ('cust_asset', 'branch_pensacola', 'Acme Facilities', 'Alex', 'Manager', 'active')",
  ).run();
  return db;
}

function pdf(label: string): ArrayBuffer {
  return new TextEncoder().encode(`%PDF-1.4\n${label}\n%%EOF\n`).buffer;
}

function env(bucket: TestBucket): CommercialAssetEnv {
  return { DOCUMENTS_BUCKET: bucket };
}

test('asset upload enforces one active version per logical family', async () => {
  const db = database();
  const bucket = new TestBucket();
  const first = await uploadCommercialAsset(db, env(bucket), actor, {
    bytes: pdf('capability v3'),
    filename: 'capability-v3.pdf',
    kind: 'capability_statement',
    title: 'Commercial Capability Statement',
    visibility: 'marketing',
    familyKey: 'capability_statement',
    versionLabel: 'Version 3',
  });
  await assert.rejects(
    uploadCommercialAsset(db, env(bucket), actor, {
      bytes: pdf('capability duplicate'),
      filename: 'capability-dup.pdf',
      kind: 'capability_statement',
      title: 'Commercial Capability Statement duplicate',
      visibility: 'marketing',
      familyKey: 'capability_statement',
      versionLabel: 'Version 3 duplicate',
    }),
    /asset_family_active/,
  );
  const asset = await getCommercialAsset(db, first.id);
  assert.equal(asset?.version_label, 'Version 3');
  assert.equal(asset?.confidentiality, 'customer_facing');
  const families = await listCommercialAssetFamilies(db, { includeArchived: true });
  assert.equal(families.length, 1);
  assert.equal(families[0]?.active?.id, first.id);
});

test('atomic replacement archives the prior version and preserves its bytes', async () => {
  const db = database();
  const bucket = new TestBucket();
  const first = await uploadCommercialAsset(db, env(bucket), actor, {
    bytes: pdf('leave behind v3'),
    filename: 'leave-behind-v3.pdf',
    kind: 'leave_behind',
    title: 'Commercial Leave Behind',
    visibility: 'marketing',
    familyKey: 'leave_behind',
    versionLabel: 'Version 3',
  });
  const firstRecord = await getCommercialAsset(db, first.id);
  assert.ok(firstRecord);
  const firstKey = String(firstRecord.r2_key);
  const replacement = await replaceCommercialAsset(db, env(bucket), actor, {
    replacesId: first.id,
    bytes: pdf('leave behind v3.1'),
    filename: 'leave-behind-v3.1.pdf',
    versionLabel: 'Version 3.1',
  });
  const old = await getCommercialAsset(db, first.id);
  const next = await getCommercialAsset(db, replacement.id);
  assert.equal(old?.status, 'archived');
  assert.equal(next?.status, 'active');
  assert.equal(next?.replaces_asset_id, first.id);
  assert.equal(next?.family_key, 'leave_behind');
  assert.ok(bucket.objects.has(firstKey), 'historical R2 bytes must not be overwritten or deleted');
  assert.equal(new TextDecoder().decode(await readCommercialAssetBytes(env(bucket), old!)), '%PDF-1.4\nleave behind v3\n%%EOF\n');
});

test('concurrent replacement cannot leave two active versions', async () => {
  const db = database();
  const bucket = new TestBucket();
  const first = await uploadCommercialAsset(db, env(bucket), actor, {
    bytes: pdf('scope v1'),
    filename: 'scope-v1.pdf',
    kind: 'scope',
    title: 'Scope of Work',
    visibility: 'marketing',
    familyKey: 'scope',
    versionLabel: 'Version 1',
  });
  const results = await Promise.allSettled([
    replaceCommercialAsset(db, env(bucket), actor, {
      replacesId: first.id,
      bytes: pdf('scope v2a'),
      filename: 'scope-v2a.pdf',
      versionLabel: 'Version 2a',
    }),
    replaceCommercialAsset(db, env(bucket), actor, {
      replacesId: first.id,
      bytes: pdf('scope v2b'),
      filename: 'scope-v2b.pdf',
      versionLabel: 'Version 2b',
    }),
  ]);
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
  const active = db.raw
    .prepare("SELECT COUNT(*) AS count FROM commercial_sales_assets WHERE kind = 'scope' AND family_key = 'scope' AND status = 'active'")
    .get() as { count: number };
  assert.equal(active.count, 1);
});

test('archive and restore maintain one active version', async () => {
  const db = database();
  const bucket = new TestBucket();
  const first = await uploadCommercialAsset(db, env(bucket), actor, {
    bytes: pdf('quality v1'),
    filename: 'quality-v1.pdf',
    kind: 'quality',
    title: 'Quality Program',
    visibility: 'marketing',
    familyKey: 'quality',
    versionLabel: 'Version 1',
  });
  const second = await replaceCommercialAsset(db, env(bucket), actor, {
    replacesId: first.id,
    bytes: pdf('quality v2'),
    filename: 'quality-v2.pdf',
    versionLabel: 'Version 2',
  });
  await archiveCommercialAsset(db, actor, second.id, 'Superseded for review');
  const archived = await getCommercialAsset(db, second.id);
  assert.equal(archived?.status, 'archived');
  assert.equal(archived?.archived_reason, 'Superseded for review');
  await restoreCommercialAsset(db, actor, first.id);
  const restored = await getCommercialAsset(db, first.id);
  assert.equal(restored?.status, 'active');
  const active = db.raw
    .prepare("SELECT COUNT(*) AS count FROM commercial_sales_assets WHERE kind = 'quality' AND family_key = 'quality' AND status = 'active'")
    .get() as { count: number };
  assert.equal(active.count, 1);
  await assert.rejects(
    restoreCommercialAsset(db, actor, second.id),
    /asset_family_active/,
  );
  await restoreCommercialAsset(db, actor, second.id, { replaceCurrent: true });
  const finalActive = db.raw
    .prepare("SELECT id FROM commercial_sales_assets WHERE kind = 'quality' AND family_key = 'quality' AND status = 'active'")
    .get() as { id: string };
  assert.equal(finalActive.id, second.id);
});

test('ambiguous historical versions can be mapped to a stable family', async () => {
  const db = database();
  const bucket = new TestBucket();
  const active = await uploadCommercialAsset(db, env(bucket), actor, {
    bytes: pdf('quality active'),
    filename: 'quality-active.pdf',
    kind: 'quality',
    title: 'Quality Program',
    visibility: 'marketing',
    familyKey: 'quality',
    versionLabel: 'Version 2',
  });
  const old = await uploadCommercialAsset(db, env(bucket), actor, {
    bytes: pdf('quality old'),
    filename: 'quality-old.pdf',
    kind: 'quality',
    title: 'Quality Program old',
    visibility: 'marketing',
    familyKey: 'quality-old',
    versionLabel: 'Version 1',
  });
  await archiveCommercialAsset(db, actor, old.id, 'Historical revision');
  await assignCommercialAssetFamily(db, actor, old.id, { familyKey: 'quality', versionLabel: 'Version 1' });
  const families = await listCommercialAssetFamilies(db, { includeArchived: true });
  const quality = families.find((family) => family.kind === 'quality' && family.familyKey === 'quality');
  assert.ok(quality);
  assert.equal(quality?.active?.id, active.id);
  assert.equal(quality?.versions.length, 2);
});

test('packet preview and send preserve an immutable asset snapshot', async () => {
  const db = database();
  const bucket = new TestBucket();
  const asset = await uploadCommercialAsset(db, env(bucket), actor, {
    bytes: pdf('packet capability'),
    filename: 'packet-capability.pdf',
    kind: 'capability_statement',
    title: 'Capability Statement',
    visibility: 'marketing',
    familyKey: 'capability_statement',
    versionLabel: 'Version 3',
  });
  const preview = await previewCommercialPacket(db, {
    packetKind: 'capability_statement',
    assetIds: [asset.id],
    recipient: 'buyer@example.test',
  });
  assert.equal(preview.attachments[0]?.versionLabel, 'Version 3');
  assert.equal(preview.snapshot[0]?.sha256.length, 64);
  const sent = await sendCommercialPacket(db, env(bucket), actor, {
    packetKind: 'capability_statement',
    assetIds: [asset.id],
    recipient: 'buyer@example.test',
    expectedSnapshot: preview.snapshot,
  });
  assert.equal(sent.status, 'not_configured');
  const row = db.raw
    .prepare('SELECT asset_snapshot_json, packet_sha256 FROM commercial_packet_deliveries WHERE id = ?')
    .get(sent.deliveryId) as { asset_snapshot_json: string; packet_sha256: string };
  assert.match(row.asset_snapshot_json, /Capability Statement/);
  assert.match(row.packet_sha256, /^[a-f0-9]{64}$/);
});

test('a changed asset between preparation and send requires owner review', async () => {
  const db = database();
  const bucket = new TestBucket();
  const asset = await uploadCommercialAsset(db, env(bucket), actor, {
    bytes: pdf('vendor v1'),
    filename: 'vendor-v1.pdf',
    kind: 'vendor_packet',
    title: 'Vendor Qualification Package',
    visibility: 'marketing',
    familyKey: 'vendor_packet',
    versionLabel: 'Version 1',
  });
  const prepared = await previewCommercialPacket(db, {
    packetKind: 'vendor_qualification',
    assetIds: [asset.id],
    recipient: 'buyer@example.test',
  });
  await replaceCommercialAsset(db, env(bucket), actor, {
    replacesId: asset.id,
    bytes: pdf('vendor v2'),
    filename: 'vendor-v2.pdf',
    versionLabel: 'Version 2',
  });
  await assert.rejects(
    sendCommercialPacket(db, env(bucket), actor, {
      packetKind: 'vendor_qualification',
      assetIds: [asset.id],
      recipient: 'buyer@example.test',
      expectedSnapshot: prepared.snapshot,
    }),
    /private_asset_requires_approval|packet_assets_changed|asset_not_found/,
  );
});

test('vendor credential delivery is separate from marketing packets', async () => {
  const db = database();
  const bucket = new TestBucket();
  const w9 = await uploadCommercialAsset(db, env(bucket), actor, {
    bytes: pdf('w9'),
    filename: 'w9.pdf',
    kind: 'private_w9',
    title: 'IRS Form W-9',
    visibility: 'private',
    familyKey: 'w9',
    versionLabel: '2026',
  });
  await assert.rejects(
    previewCommercialPacket(db, {
      packetKind: 'marketing',
      assetIds: [w9.id],
      recipient: 'buyer@example.test',
      includePrivate: false,
    }),
    /private_asset_requires_approval/,
  );
  const delivery = await sendVendorDocumentDelivery(db, env(bucket), actor, {
    customerId: 'cust_asset',
    recipientName: 'Vendor Reviewer',
    recipientEmail: 'vendor@example.test',
    recipientOrganization: 'Acme Facilities',
    purpose: 'Vendor onboarding verification',
    assetIds: [w9.id],
  });
  assert.equal(delivery.status, 'not_configured');
  const rows = await listVendorDocumentDeliveries(db, 'cust_asset');
  assert.equal(rows.length, 1);
  assert.match(String(rows[0]?.asset_snapshot_json), /W-9/);
});
