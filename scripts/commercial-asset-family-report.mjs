#!/usr/bin/env node
/**
 * Commercial asset family dry-run report.
 *
 * Usage:
 *   node scripts/commercial-asset-family-report.mjs <d1-export.sqlite>
 *   node scripts/commercial-asset-family-report.mjs <wrangler-json-output.json>
 *
 * The report never mutates data. It lists the proposed family key for each
 * current asset and flags kinds with more than one active document so the
 * owner can review ambiguous historical groupings before migration.
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

function rowsFromJson(file) {
  const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  const parsed = JSON.parse(raw);
  if (Array.isArray(parsed)) return parsed;
  if (Array.isArray(parsed.results)) return parsed.results;
  if (Array.isArray(parsed.result)) return parsed.result;
  if (parsed.result && Array.isArray(parsed.result.results)) return parsed.result.results;
  throw new Error('Unrecognized JSON shape. Expected an array or { results: [...] }.');
}

function rowsFromSqlite(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  return db
    .prepare(
      `SELECT id, kind, title, status, family_key, version_label
       FROM commercial_sales_assets ORDER BY kind, status, created_at`,
    )
    .all();
}

function main() {
  const file = process.argv[2];
  if (!file) {
    console.error('Provide a D1 export SQLite file or wrangler JSON output file.');
    process.exit(2);
  }
  const absolute = path.resolve(file);
  if (!fs.existsSync(absolute)) {
    console.error(`Not found: ${absolute}`);
    process.exit(2);
  }
  const rows = absolute.endsWith('.json') ? rowsFromJson(absolute) : rowsFromSqlite(absolute);
  const byKind = new Map();
  for (const row of rows) {
    const kind = String(row.kind ?? 'other');
    if (!byKind.has(kind)) byKind.set(kind, []);
    byKind.get(kind).push(row);
  }
  let ambiguous = 0;
  for (const [kind, entries] of [...byKind.entries()].sort()) {
    const active = entries.filter((row) => row.status === 'active');
    const proposed =
      active.length <= 1
        ? kind
        : `${kind} (${active.length} active documents need manual grouping)`;
    console.log(`\n${kind}`);
    console.log(`  active: ${active.length}  total: ${entries.length}  proposed family: ${proposed}`);
    for (const row of entries) {
      const label = row.family_key || '(blank)';
      console.log(
        `  - ${row.status.padEnd(8)} ${String(row.id).slice(0, 24)}  family=${label}  ${row.title ?? ''}`,
      );
    }
    if (active.length > 1) ambiguous += 1;
  }
  console.log(
    `\n${rows.length} asset(s) inspected. ${ambiguous} kind(s) contain multiple active documents and require manual family review.`,
  );
  console.log('No records were changed.');
}

main();
