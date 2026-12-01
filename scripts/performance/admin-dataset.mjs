// Isolated synthetic operating-volume benchmark.
// Monthly jobs × 12 months × years are generated as APPOINTMENTS, not requests.
// Run: node --experimental-strip-types scripts/performance/admin-dataset.mjs
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { performance } from 'node:perf_hooks';
import { enrollOwner, createOpsSession } from '../../src/lib/admin/operations.ts';
import { onRequestGet as overviewGet } from '../../functions/api/admin/overview.ts';
import { onRequestGet as requestsGet } from '../../functions/api/admin/requests.ts';
import { onRequestGet as customersGet } from '../../functions/api/admin/customers.ts';
import { onRequestGet as financeGet } from '../../functions/api/admin/finance.ts';
import { onRequestGet as employeesGet } from '../../functions/api/admin/employees.ts';
import { onRequestGet as documentsGet } from '../../functions/api/admin/documents.ts';
import { onRequestGet as communicationsGet } from '../../functions/api/admin/communications.ts';
import { onRequestGet as timekeepingGet } from '../../functions/api/admin/timekeeping.ts';
import { onRequestGet as leadsGet } from '../../functions/api/admin/leads.ts';
import { onRequestGet as reportsGet } from '../../functions/api/admin/reports.ts';

class Statement {
  constructor(db, sql) { this.db = db; this.sql = sql; this.values = []; }
  bind(...values) { this.values = values; return this; }
  async first() { return this.db.prepare(this.sql).get(...this.values) ?? null; }
  async all() { return { success: true, results: this.db.prepare(this.sql).all(...this.values) }; }
  async run() { this.db.prepare(this.sql).run(...this.values); return { success: true }; }
}
class TestD1 {
  constructor() { this.raw = new DatabaseSync(':memory:'); }
  prepare(sql) { return new Statement(this.raw, sql); }
}
function db() {
  const database = new TestD1();
  database.raw.exec('PRAGMA foreign_keys = ON');
  for (const file of fs.readdirSync('migrations').filter((name) => name.endsWith('.sql')).sort()) {
    database.raw.exec(fs.readFileSync(path.join('migrations', file), 'utf8'));
  }
  return database;
}
function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1)] ?? 0;
}
function iso(ms) { return new Date(ms).toISOString(); }

function seed(database, monthlyJobs, years) {
  const total = monthlyJobs * 12 * years;
  const customerCount = Math.max(40, Math.min(600, Math.ceil(monthlyJobs * 0.8)));
  const propertyCount = customerCount * 2;
  const employeeCount = Math.max(6, Math.min(30, Math.ceil(monthlyJobs / 40)));
  const now = Date.now();
  const start = now - years * 365 * 86_400_000;
  const span = now - start;
  database.raw.exec('BEGIN');
  const customerInsert = database.raw.prepare("INSERT INTO customers (id, primary_branch_id, first_name, last_name, status, source) VALUES (?, 'branch_pensacola', ?, ?, ?, 'synthetic')");
  for (let index = 0; index < customerCount; index += 1) {
    customerInsert.run(`bench_cust_${index}`, `Customer${index}`, `Synthetic${index}`, index % 17 === 0 ? 'archived' : 'active');
  }
  const propertyInsert = database.raw.prepare("INSERT INTO properties (id, customer_id, branch_id, label, line1, city, state, postal_code, status, is_primary) VALUES (?, ?, 'branch_pensacola', ?, ?, 'Pensacola', 'FL', '32502', 'active', ?)");
  for (let index = 0; index < propertyCount; index += 1) {
    const customer = index % customerCount;
    propertyInsert.run(`bench_prop_${index}`, `bench_cust_${customer}`, `Property ${index}`, `${100 + index} Benchmark Street`, index % 2 === 0 ? 1 : 0);
  }
  const adminInsert = database.raw.prepare("INSERT INTO admin_users (id, branch_id, role_id, email, password_hash, display_name, status) VALUES (?, 'branch_pensacola', 'cleaner', ?, 'x', ?, 'active')");
  const memberInsert = database.raw.prepare("INSERT INTO team_members (id, branch_id, admin_user_id, display_name, email, status, is_bookable, is_solo, is_lead, booking_resource_id) VALUES (?, 'branch_pensacola', ?, ?, ?, 'active', 1, ?, ?, ?)");
  for (let index = 0; index < employeeCount; index += 1) {
    adminInsert.run(`bench_admin_${index}`, `bench-admin-${index}@example.test`, `Benchmark Cleaner ${index}`);
    memberInsert.run(`bench_team_${index}`, `bench_admin_${index}`, `Benchmark Cleaner ${index}`, `bench-cleaner-${index}@example.test`, index % 3 === 0 ? 1 : 0, index % 4 === 0 ? 1 : 0, `bench_resource_${index}`);
  }
  const planInsert = database.raw.prepare("INSERT INTO recurring_plans (id, customer_id, property_id, branch_id, frequency, status, start_date, duration_minutes, sync_status) VALUES (?, ?, ?, 'branch_pensacola', 'weekly', 'active', ?, 120, 'fully_scheduled')");
  for (let index = 0; index < Math.max(10, Math.ceil(customerCount / 3)); index += 1) {
    const customer = index % customerCount;
    planInsert.run(`bench_plan_${index}`, `bench_cust_${customer}`, `bench_prop_${customer * 2}`, new Date(start).toISOString().slice(0, 10));
  }
  const apptInsert = database.raw.prepare("INSERT INTO appointments (id, branch_id, customer_id, property_id, recurring_plan_id, status, start_at, end_at, duration_minutes, crew_size, reference, cancelled_at) VALUES (?, 'branch_pensacola', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  const resourceInsert = database.raw.prepare("INSERT INTO appointment_resources (appointment_id, team_member_id, role) VALUES (?, ?, 'cleaner')");
  const leadInsert = database.raw.prepare("INSERT INTO leads (id, branch_id, customer_id, property_id, request_type, status, source, quote_reference, payload_json, delivery_status, idempotency_key) VALUES (?, 'branch_pensacola', ?, ?, 'residential_estimate', ?, 'synthetic', ?, '{}', 'sent', ?)");
  const requestInsert = database.raw.prepare("INSERT INTO booking_requests (id, hold_id, branch_id, customer_id, property_id, status, quote_reference, requested_date, start_at, end_at, duration_minutes, payload_json, is_test) VALUES (?, ?, 'branch_pensacola', ?, ?, ?, ?, ?, ?, ?, ?, '{}', ?)");
  const invoiceInsert = database.raw.prepare("INSERT INTO invoices (id, branch_id, customer_id, property_id, appointment_id, number, status, issue_date, due_date, total_cents, amount_paid_cents, balance_cents) VALUES (?, 'branch_pensacola', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  const paymentInsert = database.raw.prepare("INSERT INTO payments (id, branch_id, customer_id, invoice_id, appointment_id, provider, status, amount_cents, idempotency_key, received_at) VALUES (?, 'branch_pensacola', ?, ?, ?, 'cash', 'succeeded', ?, ?, ?)");
  const signingInsert = database.raw.prepare("INSERT INTO signing_requests (id, bundle_code, subject_type, customer_id, property_id, booking_request_id, booking_reference, service_code, status, requirement_snapshot_json, signer_email, executed_at) VALUES (?, 'customer.residential', 'customer', ?, ?, ?, ?, 'residential-cleaning', ?, '[]', ?, ?)");
  const notificationInsert = database.raw.prepare("INSERT INTO notification_delivery_events (id, event_key, department, channel, recipient, status, provider, related_type, related_id) VALUES (?, 'appointment_reminder', 'bookings', 'email', 'synthetic@example.test', ?, 'resend', 'appointment', ?)");
  const timeInsert = database.raw.prepare("INSERT INTO time_intervals (id, admin_user_id, team_member_id, appointment_id, kind, rate_type, rate_cents, started_at, ended_at, status) VALUES (?, ?, ?, ?, 'work', 'regular', 1800, ?, ?, 'closed')");
  for (let index = 0; index < total; index += 1) {
    const customer = index % customerCount;
    const property = (index * 7) % propertyCount;
    const propertyCustomer = property % customerCount;
    const ownerCustomer = propertyCustomer === customer ? customer : customer;
    const assignedProperty = propertyCustomer === ownerCustomer ? property : customer * 2;
    const startAt = start + (span * index) / Math.max(1, total - 1);
    const status = index % 10 < 7 ? 'completed' : index % 10 === 7 ? 'cancelled' : 'confirmed';
    const duration = [60, 120, 180, 240][index % 4];
    const crew = index % 5 === 0 ? 2 : 1;
    const plan = index % 9 === 0 ? `bench_plan_${customer % Math.max(10, Math.ceil(customerCount / 3))}` : null;
    apptInsert.run(`bench_appt_${index}`, `bench_cust_${customer}`, `bench_prop_${assignedProperty}`, plan, status, iso(startAt), iso(startAt + duration * 60_000), duration, crew, `BENCH-${index}`, status === 'cancelled' ? iso(startAt) : null);
    for (let member = 0; member < crew; member += 1) resourceInsert.run(`bench_appt_${index}`, `bench_team_${(index + member) % employeeCount}`);
    if (index % 25 === 0) {
      leadInsert.run(`bench_lead_${index}`, `bench_cust_${customer}`, `bench_prop_${assignedProperty}`, index % 2 === 0 ? 'new' : 'converted', `BENCH-LEAD-${index}`, `bench-idem-${index}`);
      requestInsert.run(`bench_request_${index}`, `bench_hold_${index}`, `bench_cust_${customer}`, `bench_prop_${assignedProperty}`, index % 3 === 0 ? 'pending' : 'confirmed', `BENCH-REQ-${index}`, iso(startAt).slice(0, 10), iso(startAt), iso(startAt + duration * 60_000), duration, index % 11 === 0 ? 1 : 0);
    }
    if (status === 'completed' && index % 5 !== 0) {
      const paid = index % 3 !== 0;
      const totalCents = 15000 + (index % 8) * 2500;
      invoiceInsert.run(`bench_inv_${index}`, `bench_cust_${customer}`, `bench_prop_${assignedProperty}`, `bench_appt_${index}`, `BENCH-INV-${index}`, paid ? 'paid' : 'open', iso(startAt).slice(0, 10), iso(startAt).slice(0, 10), totalCents, paid ? totalCents : 0, paid ? 0 : totalCents);
      if (paid) paymentInsert.run(`bench_pay_${index}`, `bench_cust_${customer}`, `bench_inv_${index}`, `bench_appt_${index}`, totalCents, `bench-payment-${index}`, iso(startAt));
      if (index % 6 === 0) signingInsert.run(`bench_sign_${index}`, `bench_cust_${customer}`, `bench_prop_${assignedProperty}`, `bench_request_${Math.floor(index / 25) * 25}`, `BENCH-REQ-${index}`, 'signed', `bench-${customer}@example.test`, iso(startAt));
      if (index % 4 === 0) timeInsert.run(`bench_time_${index}`, `bench_admin_${index % employeeCount}`, `bench_team_${index % employeeCount}`, `bench_appt_${index}`, iso(startAt), iso(startAt + duration * 60_000));
    }
    if (index % 5 === 0) notificationInsert.run(`bench_notify_${index}`, index % 10 === 0 ? 'failed' : 'sent', `bench_appt_${index}`);
  }
  database.raw.prepare("INSERT INTO payroll_periods (id, period_start, period_end, status, calculated_at, calculated_intervals, calculated_gross_cents) VALUES ('bench_payroll', ?, ?, 'calculated', ?, ?, ?)").run(new Date(start).toISOString().slice(0, 10), new Date(now).toISOString().slice(0, 10), new Date(now).toISOString(), total, total * 1800);
  database.raw.exec('COMMIT');
  return { total, customerCount, propertyCount, employeeCount };
}

const endpoints = [
  ['overview', '/api/admin/overview'],
  ['requests', '/api/admin/requests?view=actionable'],
  ['customers', '/api/admin/customers?limit=25&q=Customer'],
  ['customer_detail', '/api/admin/customers?id=bench_cust_0'],
  ['finance', '/api/admin/finance'],
  ['employees', '/api/admin/employees?view=all'],
  ['payroll', '/api/admin/employees?view=payroll&id=bench_payroll'],
  ['documents', '/api/admin/documents?view=requests'],
  ['communications', '/api/admin/communications?view=settings'],
  ['timekeeping', '/api/admin/timekeeping'],
  ['leads', '/api/admin/leads?status=active'],
  ['reports', '/api/admin/reports'],
];
const handlers = {
  overview: overviewGet, requests: requestsGet, customers: customersGet, customer_detail: customersGet,
  finance: financeGet, employees: employeesGet, payroll: employeesGet, documents: documentsGet,
  communications: communicationsGet, timekeeping: timekeepingGet, leads: leadsGet, reports: reportsGet,
};
async function measure(monthlyJobs, years) {
  const database = db();
  const owner = await enrollOwner(database, { email: `bench-${monthlyJobs}-${years}@example.test`, name: 'Benchmark Owner', password: 'SyntheticOwner!2026' });
  const session = await createOpsSession(database, owner.id, new Request('https://example.test/admin'));
  const seeded = seed(database, monthlyJobs, years);
  const cookie = `ss_ops=${session.token}`;
  const api = {};
  for (const [name, url] of endpoints) {
    const durations = [];
    let bytes = 0;
    let status = 0;
    for (let run = 0; run < 2; run += 1) {
      const started = performance.now();
      const response = await handlers[name]({ request: new Request(`https://example.test${url}`, { headers: { Cookie: cookie } }), env: { DB: database } });
      status = response.status;
      bytes = (await response.text()).length;
      durations.push(performance.now() - started);
    }
    api[name] = { status, bytes, medianMs: Math.round(percentile(durations, 0.5) * 100) / 100 };
  }
  const pageCount = Number(database.raw.prepare('PRAGMA page_count').get()?.page_count ?? 0);
  const pageSize = Number(database.raw.prepare('PRAGMA page_size').get()?.page_size ?? 0);
  return { monthlyJobs, years, appointments: seeded.total, customers: seeded.customerCount, properties: seeded.propertyCount, employees: seeded.employeeCount, databaseBytes: pageCount * pageSize, api };
}
const results = [];
for (const [monthlyJobs, years] of [[50, 1], [150, 1], [300, 1], [600, 3], [1500, 5]]) {
  results.push(await measure(monthlyJobs, years));
}
console.log(JSON.stringify({ probe: 'synthetic-operating-volume', methodology: 'appointments = monthlyJobs * 12 * years', results }, null, 2));