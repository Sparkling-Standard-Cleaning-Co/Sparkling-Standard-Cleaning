import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import type { D1Database, D1PreparedStatement, D1Result } from '../src/lib/admin/d1.ts';
import { createOpsSession, readOpsActor } from '../src/lib/admin/operations.ts';
import { onRequestPost as employeeJobsPost } from '../functions/api/employee/jobs.ts';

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
  for (const file of fs.readdirSync('migrations').filter((name) => name.endsWith('.sql')).sort()) {
    db.raw.exec(fs.readFileSync(path.join('migrations', file), 'utf8'));
  }
  return db;
}

function post(cookie: string, csrf: string, body: Record<string, unknown>): Request {
  return new Request('https://example.test/api/employee/jobs', {
    method: 'POST',
    headers: { Cookie: cookie, 'X-CSRF-Token': csrf, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function addEmployee(db: TestD1, email: string): { userId: string; teamMemberId: string } {
  const userId = `admin_${crypto.randomUUID()}`;
  const teamMemberId = `tm_${crypto.randomUUID()}`;
  db.raw
    .prepare("INSERT INTO admin_users (id, role_id, email, password_hash, display_name, status) VALUES (?, 'cleaner', ?, 'x', ?, 'active')")
    .run(userId, email, email.split('@')[0]);
  db.raw
    .prepare("INSERT INTO team_members (id, branch_id, admin_user_id, display_name, email, status) VALUES (?, 'branch_pensacola', ?, ?, ?, 'active')")
    .run(teamMemberId, userId, email.split('@')[0], email);
  return { userId, teamMemberId };
}

test('assigned employees can complete checklist items and report job issues within their assignment', async () => {
  const db = migratedDb();
  const employee = addEmployee(db, 'worker@example.test');
  const other = addEmployee(db, 'other@example.test');
  db.raw
    .prepare(
      `INSERT INTO customers (id, primary_branch_id, first_name, last_name, status)
       VALUES ('cust_job', 'branch_pensacola', 'Job', 'Customer', 'active')`,
    )
    .run();
  db.raw
    .prepare(
      `INSERT INTO properties (id, customer_id, branch_id, label, line1, city, state, postal_code, status)
       VALUES ('prop_job', 'cust_job', 'branch_pensacola', 'Home', '10 Job Way', 'Pensacola', 'FL', '32502', 'active')`,
    )
    .run();
  db.raw
    .prepare(
      `INSERT INTO appointments (id, branch_id, customer_id, property_id, status, start_at, end_at, duration_minutes, crew_size, reference)
       VALUES ('appt_job', 'branch_pensacola', 'cust_job', 'prop_job', 'confirmed', ?, ?, 120, 1, 'HC-JOB-1')`,
    )
    .run(new Date(Date.now() + 86_400_000).toISOString(), new Date(Date.now() + 86_400_000 + 7_200_000).toISOString());
  db.raw
    .prepare("INSERT INTO appointment_resources (appointment_id, team_member_id, role) VALUES ('appt_job', ?, 'lead')")
    .run(employee.teamMemberId);
  db.raw
    .prepare("INSERT INTO job_checklists (id, appointment_id, template_id, status) VALUES ('chk_job', 'appt_job', 'residential-standard.v1', 'pending')")
    .run();
  db.raw
    .prepare(
      `INSERT INTO job_checklist_items (id, checklist_id, label, completed, sort_order)
       VALUES ('item_1', 'chk_job', 'Kitchen surfaces', 0, 1), ('item_2', 'chk_job', 'Bathrooms', 0, 2)`,
    )
    .run();
  const session = await createOpsSession(db, employee.userId, new Request('https://example.test/api/employee/jobs'));
  const actor = await readOpsActor(db, new Request('https://example.test/api/employee/jobs', { headers: { Cookie: `ss_ops=${session.token}` } }));
  assert.ok(actor);
  const cookie = `ss_ops=${session.token}`;

  const missingCsrf = await employeeJobsPost({
    request: new Request('https://example.test/api/employee/jobs', {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'toggle_checklist_item', itemId: 'item_1' }),
    }),
    env: { DB: db },
  } as never);
  assert.equal(missingCsrf.status, 403);

  const first = await employeeJobsPost({
    request: post(cookie, actor.csrf, { action: 'toggle_checklist_item', itemId: 'item_1' }),
    env: { DB: db },
  } as never);
  assert.equal(first.status, 200);
  const firstBody = (await first.json()) as { completed: boolean; checklistStatus: string; done: number; total: number };
  assert.equal(firstBody.completed, true);
  assert.equal(firstBody.checklistStatus, 'in_progress');
  assert.equal(firstBody.done, 1);
  assert.equal(firstBody.total, 2);
  const storedItem = db.raw.prepare("SELECT completed, completed_by_team_member_id FROM job_checklist_items WHERE id = 'item_1'").get() as { completed: number; completed_by_team_member_id: string };
  assert.equal(storedItem.completed, 1);
  assert.equal(storedItem.completed_by_team_member_id, employee.teamMemberId);

  const second = await employeeJobsPost({
    request: post(cookie, actor.csrf, { action: 'toggle_checklist_item', itemId: 'item_2' }),
    env: { DB: db },
  } as never);
  const secondBody = (await second.json()) as { checklistStatus: string; done: number; total: number };
  assert.equal(secondBody.checklistStatus, 'completed');
  const storedChecklist = db.raw.prepare("SELECT status, completed_by_team_member_id FROM job_checklists WHERE id = 'chk_job'").get() as { status: string; completed_by_team_member_id: string };
  assert.equal(storedChecklist.status, 'completed');
  assert.equal(storedChecklist.completed_by_team_member_id, employee.teamMemberId);

  const issue = await employeeJobsPost({
    request: post(cookie, actor.csrf, {
      action: 'report_issue',
      appointmentId: 'appt_job',
      category: 'damage',
      description: 'Found a pre-existing scratch on the kitchen island.',
    }),
    env: { DB: db },
  } as never);
  assert.equal(issue.status, 200);
  const issueBody = (await issue.json()) as { id: string };
  assert.ok(issueBody.id.startsWith('issue_'));
  const storedIssue = db.raw
    .prepare("SELECT appointment_id, team_member_id, category, description, status FROM job_issue_reports WHERE id = ?")
    .get(issueBody.id) as { appointment_id: string; team_member_id: string; category: string; description: string; status: string };
  assert.equal(storedIssue.appointment_id, 'appt_job');
  assert.equal(storedIssue.team_member_id, employee.teamMemberId);
  assert.equal(storedIssue.category, 'damage');
  assert.equal(storedIssue.status, 'open');

  const invalidCategory = await employeeJobsPost({
    request: post(cookie, actor.csrf, { action: 'report_issue', appointmentId: 'appt_job', category: 'unknown', description: 'Something happened.' }),
    env: { DB: db },
  } as never);
  assert.equal(invalidCategory.status, 400);
  const shortDescription = await employeeJobsPost({
    request: post(cookie, actor.csrf, { action: 'report_issue', appointmentId: 'appt_job', category: 'general', description: 'x' }),
    env: { DB: db },
  } as never);
  assert.equal(shortDescription.status, 400);

  // An employee who is not assigned cannot change the checklist or report on the job.
  const otherSession = await createOpsSession(db, other.userId, new Request('https://example.test/api/employee/jobs'));
  const otherActor = await readOpsActor(db, new Request('https://example.test/api/employee/jobs', { headers: { Cookie: `ss_ops=${otherSession.token}` } }));
  assert.ok(otherActor);
  const otherCookie = `ss_ops=${otherSession.token}`;
  const otherToggle = await employeeJobsPost({
    request: post(otherCookie, otherActor.csrf, { action: 'toggle_checklist_item', itemId: 'item_1' }),
    env: { DB: db },
  } as never);
  assert.equal(otherToggle.status, 404);
  const otherIssue = await employeeJobsPost({
    request: post(otherCookie, otherActor.csrf, { action: 'report_issue', appointmentId: 'appt_job', category: 'general', description: 'Not assigned to this job.' }),
    env: { DB: db },
  } as never);
  assert.equal(otherIssue.status, 403);
});
