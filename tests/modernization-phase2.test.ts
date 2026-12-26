import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import type { D1Database, D1PreparedStatement, D1Result } from '../src/lib/admin/d1.ts';
import { enrollOwner, createOpsSession } from '../src/lib/admin/operations.ts';
import { hashPassword } from '../src/lib/admin/auth.ts';
import { updateLead } from '../src/lib/admin/crm.ts';
import { onRequestGet as pipelineGet, onRequestPost as pipelinePost } from '../functions/api/admin/pipeline.ts';
import { onRequestPost as tasksPost } from '../functions/api/admin/tasks.ts';
import { bookingConfig } from '../src/config/booking.ts';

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
    return {
      success: true,
      results: this.db.prepare(this.sql).all(...(this.values as never[])) as T[],
    };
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
  for (const file of fs.readdirSync('migrations').filter((name) => name.endsWith('.sql')).sort()) {
    db.raw.exec(fs.readFileSync(path.join('migrations', file), 'utf8'));
  }
  return db;
}

function todayKey(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: bookingConfig.timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function post(url: string, cookie: string, csrf: string, body: Record<string, unknown>): Request {
  return new Request(`https://example.test${url}`, {
    method: 'POST',
    headers: {
      ...(cookie ? { Cookie: cookie } : {}),
      ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
}

async function setup(): Promise<{
  db: TestD1;
  owner: { id: string; cookie: string; csrf: string };
  manager: { id: string; cookie: string; csrf: string };
  finance: { id: string; cookie: string; csrf: string };
}> {
  const db = migratedDb();
  const ownerRow = await enrollOwner(db, {
    email: 'pipeline-owner@example.test',
    name: 'Pipeline Owner',
    password: 'SyntheticOwner!2026',
  });
  const ownerSession = await createOpsSession(db, ownerRow.id, new Request('https://example.test/api/admin/auth'));
  const createStaff = async (role: 'manager' | 'finance', branchId: string, id: string) => {
    const hash = await hashPassword('SyntheticStaff!2026');
    db.raw
      .prepare(
        `INSERT INTO admin_users (id, role_id, branch_id, email, password_hash, display_name, status)
         VALUES (?, ?, ?, ?, ?, ?, 'active')`,
      )
      .run(id, role, branchId, `${id}@example.test`, hash, `${role} ${id}`);
    const session = await createOpsSession(db, id, new Request('https://example.test/api/admin/auth'));
    return { id, cookie: `ss_ops=${session.token}`, csrf: session.csrf };
  };
  const manager = await createStaff('manager', 'branch_pensacola', 'admin_mgr_p');
  const finance = await createStaff('finance', 'branch_pensacola', 'admin_fin_p');

  db.raw
    .prepare(
      `INSERT INTO customers (id, primary_branch_id, first_name, last_name, status, source)
       VALUES ('cust_p', 'branch_pensacola', 'Pat', 'Pensacola', 'active', 'website'),
              ('cust_t', 'branch_tampa', 'Tina', 'Tampa', 'active', 'website')`,
    )
    .run();
  db.raw
    .prepare(
      `INSERT INTO properties (id, customer_id, label, line1, city, state, postal_code, is_primary, status)
       VALUES ('prop_p', 'cust_p', 'Home', '10 Pipeline Way', 'Pensacola', 'FL', '32502', 1, 'active'),
              ('prop_t', 'cust_t', 'Home', '20 Tampa Way', 'Tampa', 'FL', '33602', 1, 'active')`,
    )
    .run();
  const today = todayKey();
  const quotePayload = JSON.stringify({ service_label: 'Deep Cleaning', total_due: '275.00' });
  db.raw
    .prepare(
      `INSERT INTO leads (id, branch_id, customer_id, property_id, request_type, status, source, quote_reference, payload_json, pipeline_stage, opportunity_owner_admin_user_id, next_action, follow_up_at, created_at, updated_at)
       VALUES
         ('lead_new', 'branch_pensacola', 'cust_p', 'prop_p', 'residential_estimate', 'new', 'website', 'SS-NEW-1', ?, 'new', ?, 'Call back', ?, '2026-12-20T12:00:00.000Z', '2026-12-20T12:00:00.000Z'),
         ('lead_quoted', 'branch_pensacola', 'cust_p', NULL, 'reservation_request', 'quoted', 'google', 'SS-QUOTED-1', '{"service_label":"Move-Out Cleaning"}', 'estimate_sent', NULL, 'Send revised estimate', '2020-01-01', '2026-12-19T12:00:00.000Z', '2026-12-19T12:00:00.000Z'),
         ('lead_won', 'branch_pensacola', 'cust_p', NULL, 'residential_estimate', 'converted', 'referral', 'SS-WON-1', '{}', 'won', ?, 'Thank you', '2020-01-01', '2026-12-18T12:00:00.000Z', '2026-12-18T12:00:00.000Z'),
         ('lead_test', 'branch_pensacola', NULL, NULL, 'residential_estimate', 'new', 'internal_test', 'SS-TEST-1', '{}', 'new', NULL, '', NULL, '2026-12-20T12:00:00.000Z', '2026-12-20T12:00:00.000Z'),
         ('lead_dup', 'branch_pensacola', NULL, NULL, 'residential_estimate', 'new', 'website', 'SS-DUP-1', '{}', 'new', NULL, '', NULL, '2026-12-20T12:00:00.000Z', '2026-12-20T12:00:00.000Z'),
         ('lead_archived', 'branch_pensacola', NULL, NULL, 'residential_estimate', 'archived', 'website', 'SS-ARCH-1', '{}', 'nurture', NULL, '', NULL, '2026-12-20T12:00:00.000Z', '2026-12-20T12:00:00.000Z'),
         ('lead_tampa', 'branch_tampa', 'cust_t', 'prop_t', 'residential_estimate', 'new', 'website', 'SS-TAMPA-1', '{"total_due":"100.00"}', 'new', NULL, '', NULL, '2026-12-20T12:00:00.000Z', '2026-12-20T12:00:00.000Z')`,
    )
    .run(quotePayload, manager.id, today, manager.id);
  db.raw.prepare("UPDATE leads SET is_test = 1 WHERE id = 'lead_test'").run();
  db.raw.prepare("UPDATE leads SET is_duplicate = 1 WHERE id = 'lead_dup'").run();
  db.raw.prepare("UPDATE leads SET estimated_value_cents = 30000 WHERE id = 'lead_quoted'").run();
  db.raw
    .prepare(
      `INSERT INTO admin_tasks (id, branch_id, lead_id, customer_id, title, status, due_date, created_by_admin_user_id)
       VALUES ('task_pipeline', 'branch_pensacola', 'lead_new', 'cust_p', 'Follow up now', 'open', ?, ?)`,
    )
    .run(today, manager.id);
  return {
    db,
    owner: { id: ownerRow.id, cookie: `ss_ops=${ownerSession.token}`, csrf: ownerSession.csrf },
    manager,
    finance,
  };
}

test('pipeline reads scoped stages, values, follow-ups and filters without duplicate opportunity records', async () => {
  const { db, owner, manager, finance } = await setup();
  const ownerResponse = await pipelineGet({
    request: new Request('https://example.test/api/admin/pipeline', { headers: { Cookie: owner.cookie } }),
    env: { DB: db },
  } as never);
  const ownerBody = (await ownerResponse.json()) as {
    leads: Array<Record<string, unknown>>;
    summary: Record<string, unknown>;
    stages: Array<{ id: string }>;
    owners: Array<{ id: string }>;
    canWrite: boolean;
  };
  assert.equal(ownerResponse.status, 200);
  assert.equal(ownerBody.canWrite, true);
  assert.equal(ownerBody.stages.length, 8);
  assert.equal(ownerBody.leads.length, 4, 'test, duplicate and archived inquiries are excluded');
  assert.ok(ownerBody.leads.some((lead) => lead.id === 'lead_tampa'));
  assert.equal((ownerBody.summary.byStage as Record<string, { count: number }>).new.count, 2);
  assert.equal((ownerBody.summary.byStage as Record<string, { count: number }>).estimate_sent.count, 1);
  assert.equal((ownerBody.summary.byStage as Record<string, { count: number }>).won.count, 1);
  assert.equal(ownerBody.summary.openCount, 3);
  assert.equal(ownerBody.summary.openValueCents, 67500);
  assert.equal(ownerBody.summary.overdueFollowUps, 1, 'won opportunities are excluded from overdue follow-ups');
  assert.equal(ownerBody.summary.unassigned, 2);
  const newLead = ownerBody.leads.find((lead) => lead.id === 'lead_new');
  assert.equal(newLead?.estimated_value_cents, 27500, 'payload price resolves when no stored/estimate value exists');
  assert.equal(newLead?.service_label, 'Deep Cleaning');
  assert.equal(newLead?.owner_name, 'manager admin_mgr_p');
  assert.equal(newLead?.open_task_count, 1);
  assert.equal(newLead?.next_task_due, todayKey());
  assert.equal(newLead?.follow_up_overdue, false);

  const managerResponse = await pipelineGet({
    request: new Request('https://example.test/api/admin/pipeline', { headers: { Cookie: manager.cookie } }),
    env: { DB: db },
  } as never);
  const managerBody = (await managerResponse.json()) as {
    leads: Array<Record<string, unknown>>;
    summary: Record<string, unknown>;
  };
  assert.deepEqual(managerBody.leads.map((lead) => lead.id).sort(), ['lead_new', 'lead_quoted', 'lead_won']);
  assert.equal(managerBody.summary.openCount, 2);

  const financeResponse = await pipelineGet({
    request: new Request('https://example.test/api/admin/pipeline', { headers: { Cookie: finance.cookie } }),
    env: { DB: db },
  } as never);
  assert.equal(((await financeResponse.json()) as { canWrite: boolean }).canWrite, false);

  const unassigned = await pipelineGet({
    request: new Request('https://example.test/api/admin/pipeline?owner=unassigned', {
      headers: { Cookie: manager.cookie },
    }),
    env: { DB: db },
  } as never);
  assert.deepEqual((((await unassigned.json()) as { leads: Array<{ id: string }> }).leads).map((lead) => lead.id), ['lead_quoted']);

  const overdue = await pipelineGet({
    request: new Request('https://example.test/api/admin/pipeline?followUp=overdue', {
      headers: { Cookie: manager.cookie },
    }),
    env: { DB: db },
  } as never);
  assert.deepEqual((((await overdue.json()) as { leads: Array<{ id: string }> }).leads).map((lead) => lead.id), ['lead_quoted']);

  const search = await pipelineGet({
    request: new Request('https://example.test/api/admin/pipeline?q=Deep', {
      headers: { Cookie: manager.cookie },
    }),
    env: { DB: db },
  } as never);
  assert.deepEqual((((await search.json()) as { leads: Array<{ id: string }> }).leads).map((lead) => lead.id), ['lead_new']);

  const won = await pipelineGet({
    request: new Request('https://example.test/api/admin/pipeline?stage=won', {
      headers: { Cookie: manager.cookie },
    }),
    env: { DB: db },
  } as never);
  assert.deepEqual((((await won.json()) as { leads: Array<{ id: string }> }).leads).map((lead) => lead.id), ['lead_won']);

  // Detail returns linked tasks, estimates, communications and stage history.
  const detail = await pipelineGet({
    request: new Request('https://example.test/api/admin/pipeline?id=lead_new', {
      headers: { Cookie: manager.cookie },
    }),
    env: { DB: db },
  } as never);
  const detailBody = (await detail.json()) as {
    lead: { pipeline_stage: string; service_label: string; estimated_value_cents: number };
    tasks: Array<{ title: string }>;
    history: Array<Record<string, unknown>>;
    canWrite: boolean;
  };
  assert.equal(detailBody.lead.pipeline_stage, 'new');
  assert.equal(detailBody.lead.service_label, 'Deep Cleaning');
  assert.equal(detailBody.lead.estimated_value_cents, 27500);
  assert.equal(detailBody.tasks[0]?.title, 'Follow up now');
  assert.equal(detailBody.canWrite, true);
  assert.equal(detailBody.history.length, 0);
});

test('pipeline stage, ownership, follow-up, contact and task updates are validated and audited', async () => {
  const { db, manager, finance } = await setup();
  const today = todayKey();

  const forbidden = await pipelinePost({
    request: post('/api/admin/pipeline', finance.cookie, finance.csrf, {
      action: 'update_stage',
      leadId: 'lead_new',
      stage: 'contacted',
    }),
    env: { DB: db },
  } as never);
  assert.equal(forbidden.status, 403);

  const missingCsrf = await pipelinePost({
    request: post('/api/admin/pipeline', manager.cookie, '', {
      action: 'update_stage',
      leadId: 'lead_new',
      stage: 'contacted',
    }),
    env: { DB: db },
  } as never);
  assert.equal(missingCsrf.status, 403);

  const crossBranch = await pipelinePost({
    request: post('/api/admin/pipeline', manager.cookie, manager.csrf, {
      action: 'update_stage',
      leadId: 'lead_tampa',
      stage: 'contacted',
    }),
    env: { DB: db },
  } as never);
  assert.equal(crossBranch.status, 404);

  const lostWithoutReason = await pipelinePost({
    request: post('/api/admin/pipeline', manager.cookie, manager.csrf, {
      action: 'update_stage',
      leadId: 'lead_new',
      stage: 'lost',
    }),
    env: { DB: db },
  } as never);
  assert.equal(lostWithoutReason.status, 400);
  assert.equal(((await lostWithoutReason.json()) as { error: string }).error, 'lost_reason_required');

  const lost = await pipelinePost({
    request: post('/api/admin/pipeline', manager.cookie, manager.csrf, {
      action: 'update_stage',
      leadId: 'lead_new',
      stage: 'lost',
      lostReason: 'Chose another provider',
      note: 'Customer called to cancel.',
    }),
    env: { DB: db },
  } as never);
  assert.equal(lost.status, 200);
  const row = db.raw
    .prepare("SELECT status, pipeline_stage, lost_reason, last_contact_at, pipeline_stage_changed_at FROM leads WHERE id = 'lead_new'")
    .get() as {
    status: string;
    pipeline_stage: string;
    lost_reason: string;
    last_contact_at: string | null;
    pipeline_stage_changed_at: string;
  };
  assert.equal(row.status, 'lost');
  assert.equal(row.pipeline_stage, 'lost');
  assert.equal(row.lost_reason, 'Chose another provider');
  assert.equal(row.last_contact_at, null, 'lost stage is not treated as a positive contact');
  assert.ok(row.pipeline_stage_changed_at);
  const history = db.raw
    .prepare("SELECT from_stage, to_stage, note, lost_reason FROM lead_stage_history WHERE lead_id = 'lead_new'")
    .get() as { from_stage: string; to_stage: string; note: string; lost_reason: string };
  assert.equal(history.from_stage, 'new');
  assert.equal(history.to_stage, 'lost');
  assert.equal(history.note, 'Customer called to cancel.');
  assert.equal(history.lost_reason, 'Chose another provider');

  const details = await pipelinePost({
    request: post('/api/admin/pipeline', manager.cookie, manager.csrf, {
      action: 'update_details',
      leadId: 'lead_quoted',
      ownerAdminUserId: manager.id,
      nextAction: 'Send revised estimate',
      followUpAt: today,
      estimatedValueCents: 25000,
    }),
    env: { DB: db },
  } as never);
  assert.equal(details.status, 200);
  const updated = db.raw
    .prepare("SELECT opportunity_owner_admin_user_id, next_action, follow_up_at, estimated_value_cents FROM leads WHERE id = 'lead_quoted'")
    .get() as {
    opportunity_owner_admin_user_id: string;
    next_action: string;
    follow_up_at: string;
    estimated_value_cents: number;
  };
  assert.equal(updated.opportunity_owner_admin_user_id, manager.id);
  assert.equal(updated.next_action, 'Send revised estimate');
  assert.equal(updated.follow_up_at, today);
  assert.equal(updated.estimated_value_cents, 25000);

  const badDate = await pipelinePost({
    request: post('/api/admin/pipeline', manager.cookie, manager.csrf, {
      action: 'update_details',
      leadId: 'lead_quoted',
      followUpAt: '2026-02-31',
    }),
    env: { DB: db },
  } as never);
  assert.equal(badDate.status, 400);

  const badOwner = await pipelinePost({
    request: post('/api/admin/pipeline', manager.cookie, manager.csrf, {
      action: 'update_details',
      leadId: 'lead_quoted',
      ownerAdminUserId: 'admin_missing',
    }),
    env: { DB: db },
  } as never);
  assert.equal(badOwner.status, 400);

  const contact = await pipelinePost({
    request: post('/api/admin/pipeline', manager.cookie, manager.csrf, {
      action: 'log_contact',
      leadId: 'lead_quoted',
      note: 'Discussed move-out timing.',
    }),
    env: { DB: db },
  } as never);
  assert.equal(contact.status, 200);
  const contacted = db.raw
    .prepare("SELECT last_contact_at FROM leads WHERE id = 'lead_quoted'")
    .get() as { last_contact_at: string };
  assert.ok(contacted.last_contact_at);
  const contactHistory = db.raw
    .prepare("SELECT from_stage, to_stage, note FROM lead_stage_history WHERE lead_id = 'lead_quoted' ORDER BY created_at DESC LIMIT 1")
    .get() as { from_stage: string; to_stage: string; note: string };
  assert.equal(contactHistory.from_stage, 'estimate_sent');
  assert.equal(contactHistory.to_stage, 'estimate_sent');
  assert.equal(contactHistory.note, 'Discussed move-out timing.');

  // Tasks linked to leads use the same branch boundary.
  const leadTask = await tasksPost({
    request: post('/api/admin/tasks', manager.cookie, manager.csrf, {
      action: 'create',
      title: 'Prepare revised estimate',
      leadId: 'lead_quoted',
    }),
    env: { DB: db },
  } as never);
  assert.equal(leadTask.status, 200);
  const crossTask = await tasksPost({
    request: post('/api/admin/tasks', manager.cookie, manager.csrf, {
      action: 'create',
      title: 'Cross branch task',
      leadId: 'lead_tampa',
    }),
    env: { DB: db },
  } as never);
  assert.equal(crossTask.status, 403);

  // Legacy lead status edits keep the pipeline stage synchronized.
  await updateLead(db, {
    id: manager.id,
    email: 'm@example.test',
    name: 'Manager',
    role: 'manager',
    branchId: 'branch_pensacola',
    csrf: manager.csrf,
    permissions: ['lead.read', 'lead.write'],
    mfaEnabled: true,
  }, 'lead_won', { status: 'contacted', note: '' });
  const synced = db.raw
    .prepare("SELECT status, pipeline_stage FROM leads WHERE id = 'lead_won'")
    .get() as { status: string; pipeline_stage: string };
  assert.equal(synced.status, 'contacted');
  assert.equal(synced.pipeline_stage, 'contacted');
});
