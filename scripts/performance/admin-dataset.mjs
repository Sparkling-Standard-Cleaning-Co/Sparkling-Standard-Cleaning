// Synthetic administrative dataset benchmark. Isolated in-memory D1 only.
// Run with: node --experimental-strip-types scripts/performance/admin-dataset.mjs
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { performance } from 'node:perf_hooks';
import { enrollOwner, createOpsSession } from '../../src/lib/admin/operations.ts';
import { onRequestGet as overviewGet } from '../../functions/api/admin/overview.ts';
import { onRequestGet as requestsGet } from '../../functions/api/admin/requests.ts';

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
async function measure(jobs, years) {
  const database = db();
  const owner = await enrollOwner(database, { email: `owner-${jobs}-${years}@example.test`, name: 'Synthetic Owner', password: 'SyntheticOwner!2026' });
  const session = await createOpsSession(database, owner.id, new Request('https://example.test/admin'));
  database.raw.prepare("INSERT INTO customers (id, primary_branch_id, first_name, last_name, status) VALUES ('cust_bench','branch_pensacola','Benchmark','Customer','active')").run();
  database.raw.prepare("INSERT INTO properties (id, customer_id, branch_id, label, line1, city, state, postal_code, status) VALUES ('prop_bench','cust_bench','branch_pensacola','Home','1 Benchmark Way','Pensacola','FL','32502','active')").run();
  const insert = database.raw.prepare("INSERT INTO appointments (id, branch_id, customer_id, property_id, status, start_at, end_at, duration_minutes, crew_size, reference) VALUES (?, 'branch_pensacola', 'cust_bench', 'prop_bench', ?, ?, ?, 120, 1, ?)");
  const now = Date.now();
  const span = years * 365 * 86_400_000;
  database.raw.exec('BEGIN');
  for (let index = 0; index < jobs; index += 1) {
    const start = new Date(now - span / 2 + (span * index) / Math.max(1, jobs - 1));
    const end = new Date(start.getTime() + 120 * 60_000);
    insert.run(`appt_bench_${index}`, index % 3 === 0 ? 'completed' : 'confirmed', start.toISOString(), end.toISOString(), `BENCH-${index}`);
  }
  database.raw.exec('COMMIT');
  const cookie = `ss_ops=${session.token}`;
  const durations = [];
  for (let run = 0; run < 5; run += 1) {
    const started = performance.now();
    const response = await overviewGet({ request: new Request('https://example.test/api/admin/overview', { headers: { Cookie: cookie } }), env: { DB: database } });
    if (response.status !== 200) throw new Error(`overview ${response.status}`);
    durations.push(performance.now() - started);
  }
  const requestStarted = performance.now();
  const requests = await requestsGet({ request: new Request('https://example.test/api/admin/requests?view=actionable', { headers: { Cookie: cookie } }), env: { DB: database } });
  if (requests.status !== 200) throw new Error(`requests ${requests.status}`);
  return {
    jobs,
    years,
    overviewMedianMs: Math.round(percentile(durations, 0.5) * 100) / 100,
    overviewP95Ms: Math.round(percentile(durations, 0.95) * 100) / 100,
    requestsMs: Math.round((performance.now() - requestStarted) * 100) / 100,
  };
}
const results = [];
for (const [jobs, years] of [[50, 1], [150, 1], [300, 1], [600, 3], [1500, 5]]) {
  results.push(await measure(jobs, years));
}
console.log(JSON.stringify({ probe: 'synthetic-admin-dataset', results }, null, 2));