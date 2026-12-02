// Seed the completed commercial sales PDFs into the private R2 document bucket
// and register them in the D1 commercial asset library.
//
// This script is a controlled one-time operational tool. It does not run during
// the website build. It refuses to upload anything except a PDF from the
// completed packet folder.
//
//   node scripts/commercial/seed-assets.mjs
//
// Requires an authenticated Wrangler session with access to the Sparkling
// Standard account.

import crypto from 'node:crypto';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const REPO = process.cwd();
const PACKET = path.resolve(
  'C:\\Users\\thoma\\Documents\\Sparkling-Standard-Master\\05-Business-Operations\\Business HQ\\05_COMMERCIAL_PROSPECTING\\Commercial_Sales_Packet_2026-12-01',
);
const BUCKET = 'sparkling-standard-documents';
const DATABASE = 'sparkling-standard-operations';
const SQL_OUT = path.join(REPO, 'backup-out', 'seed-commercial-assets.sql');
const OWNER_ID = process.env.COMMERCIAL_OWNER_ADMIN_ID || 'admin_owner';

const ASSETS = [
  ['capability_statement', 'Capability Statement', 'marketing', '02_Customer_Facing_Documents/Sparkling-Standard-Commercial-Capability-Statement.pdf'],
  ['leave_behind', 'Commercial Leave-Behind (3 pages)', 'marketing', '01_P0_Leave_Behind_Print/Sparkling-Standard-Commercial-Leave-Behind.pdf'],
  ['vendor_packet', 'Commercial Vendor Qualification Package (11 pages)', 'marketing', '02_Customer_Facing_Documents/Sparkling-Standard-Commercial-Vendor-Qualification-Package.pdf'],
  ['scope', 'Commercial Scope of Work', 'marketing', '02_Customer_Facing_Documents/Sparkling-Standard-Commercial-Scope-of-Work.pdf'],
  ['quality', 'Quality Assurance and Inspection Program', 'marketing', '02_Customer_Facing_Documents/Sparkling-Standard-Quality-Assurance-and-Inspection-Program.pdf'],
  ['safety', 'Safety, Security and Personnel Standards', 'marketing', '02_Customer_Facing_Documents/Sparkling-Standard-Safety-Security-and-Personnel-Standards.pdf'],
  ['onboarding', 'Commercial Onboarding Overview', 'marketing', '02_Customer_Facing_Documents/Sparkling-Standard-Commercial-Onboarding-Overview.pdf'],
  ['insurance_sheet', 'Insurance and Vendor Qualifications', 'marketing', '02_Customer_Facing_Documents/Sparkling-Standard-Insurance-and-Vendor-Qualifications.pdf'],
  ['walkthrough_form', 'Commercial Walkthrough and Onboarding Record', 'private', '01_P0_Leave_Behind_Print/Sparkling-Standard-Commercial-Walkthrough-Form.pdf'],
  ['inspection_form', 'Quality Inspection and Corrective Action Form', 'private', '03_Internal_Forms_and_Guides/Sparkling-Standard-Quality-Inspection-and-Corrective-Action-Form.pdf'],
  ['other', 'Commercial Internal Safety Checklist', 'private', '03_Internal_Forms_and_Guides/Sparkling-Standard-Commercial-Internal-Safety-Checklist.pdf'],
  ['other', 'Commercial Owner Field Guide', 'private', '03_Internal_Forms_and_Guides/Sparkling-Standard-Commercial-Owner-Field-Guide.pdf'],
  ['other', 'Industry Standards Reference Register', 'private', '03_Internal_Forms_and_Guides/Sparkling-Standard-Industry-Standards-Reference-Register.pdf'],
  ['other', 'Private Vendor Document Checklist', 'private', '06_Private_Vendor_Documents/Sparkling-Standard-Private-Vendor-Document-Checklist.pdf'],
];

function sql(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

const statements = [];
for (const [kind, title, visibility, relative] of ASSETS) {
  const full = path.join(PACKET, relative);
  if (!fs.existsSync(full)) throw new Error(`Missing packet asset: ${full}`);
  const bytes = fs.readFileSync(full);
  if (bytes.subarray(0, 5).toString() !== '%PDF-') throw new Error(`Not a PDF: ${full}`);
  const id = `asset_${crypto.randomUUID()}`;
  const filename = path.basename(full);
  const key = `commercial-assets/${kind}/${id}-${filename}`;
  const sha = crypto.createHash('sha256').update(bytes).digest('hex');
  console.log(`Uploading ${filename} (${bytes.length} bytes) -> ${key}`);
  execSync(
    `npx wrangler r2 object put "${BUCKET}/${key}" --file "${full}" --content-type application/pdf --remote --force`,
    { stdio: 'inherit', cwd: REPO },
  );
  statements.push(
    `INSERT INTO commercial_sales_assets (id, kind, title, r2_key, filename, content_type, size_bytes, sha256, visibility, status, verified_at, verified_by_admin_user_id) VALUES (${sql(id)}, ${sql(kind)}, ${sql(title)}, ${sql(key)}, ${sql(filename)}, 'application/pdf', ${bytes.length}, ${sql(sha)}, ${sql(visibility)}, 'active', CURRENT_TIMESTAMP, ${sql(OWNER_ID)});`,
  );
}
fs.mkdirSync(path.dirname(SQL_OUT), { recursive: true });
fs.writeFileSync(SQL_OUT, statements.join('\n') + '\n', 'utf8');
console.log(`
Wrote ${SQL_OUT}`);
console.log(`Apply with: npx wrangler d1 execute ${DATABASE} --remote --file "${SQL_OUT}"`);
