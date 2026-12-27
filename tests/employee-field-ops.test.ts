import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import type { D1Database, D1PreparedStatement, D1Result } from '../src/lib/admin/d1.ts';
import { createOpsSession, readOpsActor } from '../src/lib/admin/operations.ts';
import { onRequestPost as jobsPost } from '../functions/api/employee/jobs.ts';
import { onRequestPost as photoPost } from '../functions/api/employee/job-photo.ts';
import { onRequestGet as meGet } from '../functions/api/employee/me.ts';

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

function post(cookie: string, csrf: string, body: Record<string, unknown>): Request {
  return new Request('https://example.test/api/employee/jobs', {
    method: 'POST',
    headers: { Cookie: cookie, 'X-CSRF-Token': csrf, 'Content-Type': 'application/json', Origin: 'https://example.test' },
    body: JSON.stringify(body),
  });
}

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lK3Q6wAAAABJRU5ErkJggg==',
  'base64',
);

async function setup() {
  const db = migratedDb();
  const employee = addEmployee(db, 'field-ops@example.test');
  const other = addEmployee(db, 'field-other@example.test');
  db.raw
    .prepare("INSERT INTO customers (id, primary_branch_id, first_name, last_name, status) VALUES ('cust_field', 'branch_pensacola', 'Field', 'Customer', 'active')")
    .run();
  db.raw
    .prepare(
      `INSERT INTO properties (id, customer_id, branch_id, label, line1, city, state, postal_code, status)
       VALUES ('prop_field', 'cust_field', 'branch_pensacola', 'Home', '10 Field Way', 'Pensacola', 'FL', '32502', 'active')`,
    )
    .run();
  const start = new Date(Date.now() + 30 * 60_000).toISOString();
  const end = new Date(Date.now() + 150 * 60_000).toISOString();
  db.raw
    .prepare(
      `INSERT INTO appointments (id, branch_id, customer_id, property_id, status, start_at, end_at, timezone, duration_minutes, crew_size, source, reference, notes)
       VALUES ('appt_field', 'branch_pensacola', 'cust_field', 'prop_field', 'confirmed', ?, ?, 'America/Chicago', 120, 1, 'test', 'FIELD-1', '')`,
    )
    .run(start, end);
  db.raw
    .prepare("INSERT INTO appointment_resources (appointment_id, team_member_id, role) VALUES ('appt_field', ?, 'lead')")
    .run(employee.teamMemberId);
  db.raw
    .prepare("INSERT INTO job_checklists (id, appointment_id, template_id, status) VALUES ('chk_field', 'appt_field', 'residential-standard.v1', 'pending')")
    .run();
  db.raw
    .prepare(
      `INSERT INTO job_checklist_items (id, checklist_id, label, completed, sort_order)
       VALUES ('fi_1', 'chk_field', 'Kitchen', 0, 1), ('fi_2', 'chk_field', 'Bathrooms', 0, 2)`,
    )
    .run();
  const employeeSession = await createOpsSession(db, employee.userId, new Request('https://example.test/api/employee/jobs'));
  const employeeActor = await readOpsActor(
    db,
    new Request('https://example.test/api/employee/jobs', { headers: { Cookie: `ss_ops=${employeeSession.token}` } }),
  );
  const otherSession = await createOpsSession(db, other.userId, new Request('https://example.test/api/employee/jobs'));
  const otherActor = await readOpsActor(
    db,
    new Request('https://example.test/api/employee/jobs', { headers: { Cookie: `ss_ops=${otherSession.token}` } }),
  );
  assert.ok(employeeActor && otherActor);
  return {
    db,
    employee,
    other,
    employeeSession: { cookie: `ss_ops=${employeeSession.token}`, csrf: employeeSession.csrf },
    otherSession: { cookie: `ss_ops=${otherSession.token}`, csrf: otherSession.csrf },
  };
}

test('assigned crew start and complete a job, checklist gates completion and admin review task is created', async () => {
  const { db, employee, other, employeeSession, otherSession } = await setup();

  await assert.rejects(
    () =>
      jobsPost({
        request: post(employeeSession.cookie, employeeSession.csrf, { action: 'complete_job', appointmentId: 'appt_field' }),
        env: { DB: db },
      }).then(async (response) => {
        const body = (await response.json()) as { error?: string };
        if (response.status >= 400) throw new Error(body.error);
        return response;
      }),
    /job_not_started/,
  );

  const otherStart = await jobsPost({
    request: post(otherSession.cookie, otherSession.csrf, { action: 'start_job', appointmentId: 'appt_field' }),
    env: { DB: db },
  });
  assert.equal(otherStart.status, 403);

  const started = await jobsPost({
    request: post(employeeSession.cookie, employeeSession.csrf, { action: 'start_job', appointmentId: 'appt_field' }),
    env: { DB: db },
  });
  assert.equal(started.status, 200);
  const startedBody = (await started.json()) as { status: string };
  assert.equal(startedBody.status, 'in_progress');
  const progress = db.raw
    .prepare("SELECT status, started_at, team_member_id FROM employee_job_progress WHERE appointment_id = 'appt_field'")
    .get() as { status: string; started_at: string; team_member_id: string };
  assert.equal(progress.status, 'in_progress');
  assert.equal(progress.team_member_id, employee.teamMemberId);
  assert.ok(progress.started_at);
  assert.equal(
    (db.raw.prepare("SELECT status FROM appointments WHERE id = 'appt_field'").get() as { status: string }).status,
    'in_progress',
  );

  const incomplete = await jobsPost({
    request: post(employeeSession.cookie, employeeSession.csrf, { action: 'complete_job', appointmentId: 'appt_field' }),
    env: { DB: db },
  });
  assert.equal(incomplete.status, 409);
  assert.equal(((await incomplete.json()) as { error: string }).error, 'checklist_incomplete');

  for (const itemId of ['fi_1', 'fi_2']) {
    const toggled = await jobsPost({
      request: post(employeeSession.cookie, employeeSession.csrf, { action: 'toggle_checklist_item', itemId }),
      env: { DB: db },
    });
    assert.equal(toggled.status, 200);
  }
  const completed = await jobsPost({
    request: post(employeeSession.cookie, employeeSession.csrf, {
      action: 'complete_job',
      appointmentId: 'appt_field',
      note: 'All rooms finished; left a note about the loose cabinet handle.',
    }),
    env: { DB: db },
  });
  assert.equal(completed.status, 200);
  const completedBody = (await completed.json()) as { status: string; invoiceReady: boolean };
  assert.equal(completedBody.status, 'completed');
  assert.equal(completedBody.invoiceReady, true);
  assert.equal(
    (db.raw.prepare("SELECT status FROM appointments WHERE id = 'appt_field'").get() as { status: string }).status,
    'completed',
  );
  const completedProgress = db.raw
    .prepare("SELECT status, completion_note FROM employee_job_progress WHERE appointment_id = 'appt_field'")
    .get() as { status: string; completion_note: string };
  assert.equal(completedProgress.status, 'completed');
  assert.match(completedProgress.completion_note, /loose cabinet handle/);
  const task = db.raw
    .prepare("SELECT title, category, appointment_id, customer_id, status FROM admin_tasks WHERE appointment_id = 'appt_field'")
    .get() as { title: string; category: string; appointment_id: string; customer_id: string; status: string };
  assert.match(task.title, /Review completed job FIELD-1/);
  assert.equal(task.category, 'operations');
  assert.equal(task.customer_id, 'cust_field');
  assert.equal(task.status, 'open');

  const repeat = await jobsPost({
    request: post(employeeSession.cookie, employeeSession.csrf, { action: 'complete_job', appointmentId: 'appt_field' }),
    env: { DB: db },
  });
  assert.equal(repeat.status, 200);
  assert.equal(((await repeat.json()) as { alreadyCompleted?: boolean }).alreadyCompleted, true);
  assert.equal(
    (db.raw.prepare("SELECT COUNT(*) AS count FROM admin_tasks WHERE appointment_id = 'appt_field'").get() as { count: number }).count,
    1,
  );
});

test('assigned crew upload metadata-stripped before/after photos to the private job file', async () => {
  const { db, employee, employeeSession, otherSession } = await setup();
  const puts: Array<{ key: string; bytes: number; contentType?: string }> = [];
  const bucket = {
    async put(key: string, value: ArrayBuffer | Uint8Array, options?: { httpMetadata?: { contentType?: string } }) {
      puts.push({
        key,
        bytes: value instanceof Uint8Array ? value.length : value.byteLength,
        ...(options?.httpMetadata?.contentType ? { contentType: options.httpMetadata.contentType } : {}),
      });
      return { key };
    },
  };
  const upload = async (cookie: string, csrf: string, fields: Record<string, string>, file: File) => {
    const form = new FormData();
    for (const [key, value] of Object.entries(fields)) form.set(key, value);
    form.set('photo', file);
    return photoPost({
      request: new Request('https://example.test/api/employee/job-photo', {
        method: 'POST',
        headers: { Cookie: cookie, 'X-CSRF-Token': csrf, Origin: 'https://example.test' },
        body: form,
      }),
      env: { DB: db, PHOTOS_BUCKET: bucket },
    });
  };

  const denied = await upload(
    otherSession.cookie,
    otherSession.csrf,
    { appointmentId: 'appt_field', phase: 'before', caption: 'Not mine' },
    new File([PNG_1X1], 'before.png', { type: 'image/png' }),
  );
  assert.equal(denied.status, 403);

  const badPhase = await upload(
    employeeSession.cookie,
    employeeSession.csrf,
    { appointmentId: 'appt_field', phase: 'during' },
    new File([PNG_1X1], 'before.png', { type: 'image/png' }),
  );
  assert.equal(badPhase.status, 400);

  const created = await upload(
    employeeSession.cookie,
    employeeSession.csrf,
    { appointmentId: 'appt_field', phase: 'before', caption: 'Kitchen before' },
    new File([PNG_1X1], 'before.png', { type: 'image/png' }),
  );
  assert.equal(created.status, 200);
  const createdBody = (await created.json()) as { id: string; kind: string; contentType: string };
  assert.equal(createdBody.kind, 'before');
  assert.equal(createdBody.contentType, 'image/png');
  assert.equal(puts.length, 1);
  assert.match(puts[0]!.key, /^job-photos\/appt_field\/before-[0-9a-f]{32}\.png$/);
  assert.ok(puts[0]!.bytes > 0 && puts[0]!.bytes <= PNG_1X1.length);
  const media = db.raw
    .prepare('SELECT appointment_id, kind, r2_key, caption, uploaded_by_team_member_id FROM job_media WHERE id = ?')
    .get(createdBody.id) as Record<string, string>;
  assert.equal(media.appointment_id, 'appt_field');
  assert.equal(media.kind, 'before');
  assert.equal(media.caption, 'Kitchen before');
  assert.equal(media.uploaded_by_team_member_id, employee.teamMemberId);

  const me = await meGet({
    request: new Request('https://example.test/api/employee/me', { headers: { Cookie: employeeSession.cookie } }),
    env: { DB: db },
  });
  const meBody = (await me.json()) as { jobs: Array<{ id: string; media: Array<Record<string, unknown>> }> };
  const job = meBody.jobs.find((entry) => entry.id === 'appt_field');
  assert.ok(job && job.media.some((entry) => entry.kind === 'before' && entry.caption === 'Kitchen before'));
  assert.equal(JSON.stringify(meBody).includes(String(media.r2_key)), false, 'private storage keys are not exposed to the employee UI');
});
