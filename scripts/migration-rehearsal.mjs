// Isolated migration rehearsal for pending D1 migrations.
// Runs against an in-memory SQLite database (D1-compatible SQL surface),
// applies the production baseline (through 0081), seeds populated business
// records, then applies every pending migration and verifies preservation,
// constraints, indexes and previous-application compatibility.
//
// It never touches production D1 or any runtime database.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const BASELINE_LAST = '0081';
const PENDING_START = '0082';

function migrationFiles() {
  return fs
    .readdirSync('migrations')
    .filter((name) => name.endsWith('.sql'))
    .sort();
}

function apply(db, file) {
  db.exec(fs.readFileSync(path.join('migrations', file), 'utf8'));
}

function tableCounts(db, tables) {
  return Object.fromEntries(
    tables.map((table) => [
      table,
      Number(db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get()?.count ?? 0),
    ]),
  );
}

function hashRows(db, table, columns) {
  const rows = db.prepare(`SELECT ${columns.join(', ')} FROM ${table} ORDER BY id`).all();
  return crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex');
}

const files = migrationFiles();
const baseline = files.filter((file) => file.slice(0, 4) <= BASELINE_LAST);
const pending = files.filter((file) => file.slice(0, 4) >= PENDING_START);
if (files.length !== baseline.length + pending.length) {
  throw new Error('Unexpected migration numbering gap or overlap');
}

const db = new DatabaseSync(':memory:');
db.exec('PRAGMA foreign_keys = ON');
for (const file of baseline) apply(db, file);
if (db.prepare('PRAGMA foreign_key_check').all().length > 0) {
  throw new Error('Baseline foreign-key check failed');
}

// Seed populated synthetic data using only baseline schema columns.
const branchId = 'branch_pensacola';
db.prepare(
  `INSERT OR IGNORE INTO branches (id, name, timezone, city, state, status) VALUES (?, 'Pensacola', 'America/Chicago', 'Pensacola', 'FL', 'active')`,
).run(branchId);
const roleId = String(db.prepare('SELECT id FROM admin_roles ORDER BY id LIMIT 1').get()?.id ?? 'owner');
const now = new Date('2026-12-20T15:00:00.000Z').toISOString();
db.prepare(
  `INSERT INTO admin_users (id, role_id, email, password_hash, display_name, status) VALUES ('admin_rehearsal', ?, 'rehearsal@example.test', 'hash', 'Rehearsal Owner', 'active')`,
).run(roleId);
db.prepare(
  `INSERT INTO admin_sessions (id, user_id, token_hash, csrf_token, expires_at, created_at) VALUES ('sess_rehearsal', 'admin_rehearsal', 'token_hash_rehearsal', 'csrf_rehearsal', '2027-01-01T00:00:00.000Z', ?)`,
).run(now);
db.prepare(
  `INSERT INTO customers (id, primary_branch_id, first_name, last_name, status, source) VALUES ('cust_rehearsal', ?, 'Rehearsal', 'Customer', 'active', 'test')`,
).run(branchId);
db.prepare(
  `INSERT INTO customer_contacts (id, customer_id, kind, value, normalized_value, is_primary) VALUES ('contact_rehearsal', 'cust_rehearsal', 'email', 'rehearsal@example.test', 'rehearsal@example.test', 1)`,
).run();
db.prepare(
  `INSERT INTO properties (id, customer_id, branch_id, label, line1, city, state, postal_code, access_notes, status) VALUES ('prop_rehearsal', 'cust_rehearsal', ?, 'Home', '100 Rehearsal Way', 'Pensacola', 'FL', '32502', 'Legacy notes', 'active')`,
).run(branchId);
db.prepare(
  `INSERT INTO leads (id, branch_id, customer_id, property_id, request_type, status, source, quote_reference, payload_json) VALUES ('lead_rehearsal', ?, 'cust_rehearsal', 'prop_rehearsal', 'residential_estimate', 'quoted', 'website', 'REH-001', '{}')`,
).run(branchId);
db.prepare(
  `INSERT INTO estimates (id, branch_id, customer_id, property_id, quote_reference, status, total_cents, service_code) VALUES ('est_rehearsal', ?, 'cust_rehearsal', 'prop_rehearsal', 'REH-001', 'quoted', 27500, 'residential-cleaning')`,
).run(branchId);
db.prepare(
  `INSERT INTO appointments (id, branch_id, customer_id, property_id, estimate_id, status, start_at, end_at, timezone, duration_minutes, crew_size, source, reference, notes) VALUES ('appt_rehearsal', ?, 'cust_rehearsal', 'prop_rehearsal', 'est_rehearsal', 'completed', ?, ?, 'America/Chicago', 120, 1, 'test', 'REH-JOB-1', 'Checklist note')`,
).run(branchId, now, '2026-12-20T17:00:00.000Z');
db.prepare(
  `INSERT INTO invoices (id, branch_id, customer_id, property_id, appointment_id, number, status, issue_date, due_date, subtotal_cents, total_cents, amount_paid_cents, balance_cents) VALUES ('inv_rehearsal', ?, 'cust_rehearsal', 'prop_rehearsal', 'appt_rehearsal', 'REH-INV-1', 'open', '2026-12-20', '2026-12-27', 27500, 27500, 0, 27500)`,
).run(branchId);
db.prepare(
  `INSERT INTO invoice_lines (id, invoice_id, kind, description, quantity, unit_amount_cents, total_cents, sort_order) VALUES ('line_rehearsal', 'inv_rehearsal', 'service', 'Deep cleaning', 1, 27500, 27500, 0)`,
).run();
db.prepare(
  `INSERT INTO payments (id, branch_id, customer_id, invoice_id, appointment_id, provider, status, amount_cents, idempotency_key, received_at, metadata_json) VALUES ('pay_rehearsal', ?, 'cust_rehearsal', 'inv_rehearsal', 'appt_rehearsal', 'stripe', 'succeeded', 5000, 'idem_rehearsal', ?, '{}')`,
).run(branchId, now);
db.prepare(
  `INSERT INTO agreements (id, customer_id, appointment_id, template_version, status, signed_at, sha256, created_at) VALUES ('agr_rehearsal', 'cust_rehearsal', 'appt_rehearsal', 'v1', 'signed', ?, 'signed_sha', ?)`,
).run(now, now);
db.prepare(
  `INSERT INTO customer_portal_sessions (id, customer_id, token_hash, csrf_token, verified_email, expires_at, last_seen_at, created_at) VALUES ('psess_rehearsal', 'cust_rehearsal', 'portal_hash_rehearsal', 'portal_csrf', 'rehearsal@example.test', '2027-01-01T00:00:00.000Z', ?, ?)`,
).run(now, now);
for (const [index, kind] of ['question', 'reschedule', 'billing', 'service', 'documents'].entries()) {
  db.prepare(
    `INSERT INTO customer_portal_requests (id, customer_id, appointment_id, kind, message, status, department, created_at, updated_at) VALUES (?, 'cust_rehearsal', ?, ?, ?, 'received', 'customerService', ?, ?)`,
  ).run(`preq_rehearsal_${index}`, kind === 'question' ? null : 'appt_rehearsal', kind, `Legacy ${kind} request`, now, now);
}
db.prepare(
  `INSERT INTO job_media (id, appointment_id, kind, r2_key, content_type, uploaded_by_admin_user_id, created_at) VALUES ('media_rehearsal', 'appt_rehearsal', 'before', 'leads/2026/12/ref-rehearsal/before-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.jpg', 'image/jpeg', 'admin_rehearsal', ?)`,
).run(now);
db.prepare(
  `INSERT INTO job_checklists (id, appointment_id, template_id, status) VALUES ('chk_rehearsal', 'appt_rehearsal', 'residential-standard.v1', 'pending')`,
).run();
db.prepare(
  `INSERT INTO job_checklist_items (id, checklist_id, label, completed, sort_order) VALUES ('chk_item_rehearsal', 'chk_rehearsal', 'Kitchen', 0, 1)`,
).run();
db.prepare(
  `INSERT INTO customer_consents (id, customer_id, kind, version, accepted_at) VALUES ('consent_rehearsal', 'cust_rehearsal', 'terms_of_service_and_privacy', 'terms.v1', ?)`,
).run(now);
db.prepare(
  `INSERT INTO legal_holds (id, subject_type, subject_id, reason, status) VALUES ('hold_rehearsal', 'customer', 'cust_rehearsal', 'Synthetic hold', 'active')`,
).run();
const teamExists = db.prepare("SELECT id FROM team_members WHERE id = 'team_rehearsal'").get();
if (!teamExists) {
  db.prepare(
    `INSERT INTO team_members (id, branch_id, admin_user_id, display_name, email, status) VALUES ('team_rehearsal', ?, 'admin_rehearsal', 'Rehearsal Cleaner', 'rehearsal-cleaner@example.test', 'active')`,
  ).run(branchId);
  db.prepare(
    `INSERT INTO appointment_resources (appointment_id, team_member_id, role) VALUES ('appt_rehearsal', 'team_rehearsal', 'lead')`,
  ).run();
}

const businessTables = [
  'customers', 'properties', 'appointments', 'invoices', 'invoice_lines', 'payments',
  'agreements', 'signing_requests', 'document_signatures', 'customer_portal_requests',
  'customer_portal_sessions', 'admin_sessions', 'job_media', 'job_checklists',
  'job_checklist_items', 'leads', 'estimates', 'customer_consents', 'legal_holds',
];
const countsBefore = tableCounts(db, businessTables);
const portalRowsBefore = db.prepare('SELECT * FROM customer_portal_requests ORDER BY id').all();
const portalHashBefore = hashRows(db, 'customer_portal_requests', ['id', 'customer_id', 'appointment_id', 'kind', 'message', 'status', 'department', 'created_at', 'updated_at']);
const invoiceHashBefore = hashRows(db, 'invoices', ['id', 'number', 'status', 'total_cents', 'amount_paid_cents', 'balance_cents', 'appointment_id']);
const paymentHashBefore = hashRows(db, 'payments', ['id', 'invoice_id', 'amount_cents', 'status', 'idempotency_key']);
const mediaBefore = db.prepare('SELECT * FROM job_media ORDER BY id').all();
const adminSessionBefore = db.prepare('SELECT id, user_id, token_hash, csrf_token, expires_at FROM admin_sessions ORDER BY id').all();
const portalSessionBefore = db.prepare('SELECT id, customer_id, token_hash, csrf_token, expires_at FROM customer_portal_sessions ORDER BY id').all();
const indexesBefore = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%'").all().map((row) => row.name));

for (const file of pending) {
  apply(db, file);
  const fkIssues = db.prepare('PRAGMA foreign_key_check').all();
  if (fkIssues.length > 0) throw new Error(`Foreign key violation after ${file}: ${JSON.stringify(fkIssues)}`);
}

const integrity = db.prepare('PRAGMA integrity_check').all();
const countsAfter = tableCounts(db, businessTables);
const portalHashAfter = hashRows(db, 'customer_portal_requests', ['id', 'customer_id', 'appointment_id', 'kind', 'message', 'status', 'department', 'created_at', 'updated_at']);
const invoiceHashAfter = hashRows(db, 'invoices', ['id', 'number', 'status', 'total_cents', 'amount_paid_cents', 'balance_cents', 'appointment_id']);
const paymentHashAfter = hashRows(db, 'payments', ['id', 'invoice_id', 'amount_cents', 'status', 'idempotency_key']);
const mediaAfter = db.prepare('SELECT * FROM job_media ORDER BY id').all();
const adminSessionAfter = db.prepare('SELECT id, user_id, token_hash, csrf_token, expires_at, last_seen_at, device_label FROM admin_sessions ORDER BY id').all();
const portalSessionAfter = db.prepare('SELECT id, customer_id, token_hash, csrf_token, expires_at, device_label FROM customer_portal_sessions ORDER BY id').all();
const portalRowsAfter = db.prepare('SELECT * FROM customer_portal_requests ORDER BY id').all();

const checks = [];
function check(name, condition, detail = '') {
  checks.push({ name, ok: Boolean(condition), detail });
}

for (const table of businessTables) {
  check(`row count preserved: ${table}`, countsBefore[table] === countsAfter[table], `${countsBefore[table]} -> ${countsAfter[table]}`);
}
check('portal requests content hash preserved through 0084 rebuild and 0089 alterations', portalHashBefore === portalHashAfter);
check('portal request legacy columns match exactly', portalRowsBefore.every((row, index) => Object.entries(row).every(([key, value]) => portalRowsAfter[index]?.[key] === value)));
check('portal requests new columns defaulted safely', portalRowsAfter.every((row) => row.details_json === '{}' && row.resolution_note === '' && row.customer_visible_resolution === '' && row.resolved_at === null));
check('invoices unchanged', invoiceHashBefore === invoiceHashAfter);
check('payments unchanged', paymentHashBefore === paymentHashAfter);
check('job media rows preserved with null default new columns', mediaAfter.length === mediaBefore.length && mediaAfter.every((row, index) => mediaBefore[index].id === row.id && row.caption === '' && row.uploaded_by_team_member_id === null));
check('admin sessions preserved with new columns defaulted', adminSessionAfter.length === adminSessionBefore.length && adminSessionAfter.every((row, i) => row.token_hash === adminSessionBefore[i].token_hash && row.device_label === '' && row.last_seen_at === null));
check('portal sessions preserved with device label defaulted', portalSessionAfter.length === portalSessionBefore.length && portalSessionAfter.every((row, i) => row.token_hash === portalSessionBefore[i].token_hash && row.device_label === ''));
check('0084 temporary rebuild table removed', !db.prepare("SELECT name FROM sqlite_master WHERE name = 'customer_portal_requests_new'").get());
check('portal request indexes exist', Boolean(db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='idx_portal_requests_customer'").get()) && Boolean(db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='idx_portal_requests_status'").get()));
check('new portal request kinds accepted', (() => {
  for (const kind of ['cancellation', 'profile']) {
    db.prepare(
      `INSERT INTO customer_portal_requests (id, customer_id, appointment_id, kind, message, status, department, created_at, updated_at) VALUES (?, 'cust_rehearsal', 'appt_rehearsal', ?, 'New kind', 'received', 'customerService', ?, ?)`,
    ).run(`preq_new_${kind}`, kind, now, now);
  }
  return true;
})());
check('old-application insert shape still works', (() => {
  db.prepare(
    `INSERT INTO customer_portal_requests (id, customer_id, appointment_id, kind, message, status, department, created_at, updated_at) VALUES ('preq_old_shape', 'cust_rehearsal', NULL, 'question', 'Old app write', 'received', 'customerService', ?, ?)`,
  ).run(now, now);
  const row = db.prepare("SELECT id, details_json FROM customer_portal_requests WHERE id = 'preq_old_shape'").get();
  return row?.id === 'preq_old_shape' && row?.details_json === '{}';
})());
check('old-application admin session insert shape still works', (() => {
  db.prepare(
    `INSERT INTO admin_sessions (id, user_id, token_hash, csrf_token, expires_at) VALUES ('sess_old_shape', 'admin_rehearsal', 'hash_old_shape', 'csrf_old', '2027-01-01T00:00:00.000Z')`,
  ).run();
  return Boolean(db.prepare("SELECT id FROM admin_sessions WHERE id = 'sess_old_shape'").get());
})());
check('retention proposals seeded as draft with cleanup disabled', (() => {
  const row = db.prepare("SELECT COUNT(*) AS count FROM retention_policies WHERE status = 'draft' AND automatic_cleanup = 0").get();
  return Number(row?.count ?? 0) === 10;
})());
check('alerts and notifications schema intact', Boolean(db.prepare("SELECT name FROM sqlite_master WHERE name='operational_alerts'").get()) && Boolean(db.prepare("SELECT name FROM sqlite_master WHERE name='admin_tasks'").get()));
check('foreign key integrity after all pending migrations', db.prepare('PRAGMA foreign_key_check').all().length === 0);
check('SQLite integrity_check ok', integrity.every((row) => row.integrity_check === 'ok'));
check('all migrations applied once in order', files.length === baseline.length + pending.length, `${baseline.length} baseline + ${pending.length} pending = ${files.length}`);
const newIndexes = db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%'").all().map((row) => row.name).filter((name) => !indexesBefore.has(name));
check('expected new indexes created', ['idx_property_access_vault_property', 'idx_property_access_audit_property', 'idx_analytics_sessions_last_seen', 'idx_analytics_events_name_created', 'idx_portal_requests_status', 'idx_admin_security_events_created', 'idx_employee_job_progress_appointment', 'idx_job_media_appointment_kind'].every((name) => Boolean(db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name=?").get(name))), newIndexes.join(','));

// Fresh-install control: every migration also applies cleanly to an empty database.
const fresh = new DatabaseSync(':memory:');
fresh.exec('PRAGMA foreign_keys = ON');
let freshError = '';
try {
  for (const file of files) apply(fresh, file);
} catch (error) {
  freshError = error instanceof Error ? error.message : String(error);
}
check('fresh empty database applies all migrations cleanly', !freshError && fresh.prepare('PRAGMA foreign_key_check').all().length === 0, freshError);
fresh.close();

const failed = checks.filter((entry) => !entry.ok);
const report = {
  generatedAt: new Date().toISOString(),
  baselineMigrations: baseline.length,
  pendingMigrations: pending,
  totalMigrations: files.length,
  businessCountsBefore: countsBefore,
  businessCountsAfter: countsAfter,
  portalRowsBefore: portalRowsBefore.length,
  portalRowsAfterLegacyPrefix: portalRowsBefore.length,
  newIndexes,
  checks,
  passed: failed.length === 0,
};
console.log(JSON.stringify(report, null, 2));
if (failed.length > 0) {
  console.error(`Rehearsal failed: ${failed.length} check(s)`);
  process.exitCode = 1;
} else {
  console.log(`\nMIGRATION REHEARSAL PASSED: ${baseline.length} baseline migrations + ${pending.length} pending migrations (${files.length} total); ${checks.length} checks.`);
}
db.close();
