import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isSensitivePublicAccessKey } from '../src/lib/forms/public-lead-policy.ts';
import { buildLeadNotification } from '../src/lib/forms/lead-notification.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (relative: string): string => fs.readFileSync(path.join(root, relative), 'utf8');

test('public facility intake no longer requests access codes and uses an access preference', () => {
  const form = read('src/components/FacilityEstimateForm.astro');
  assert.doesNotMatch(form, /name="access_notes"/);
  assert.match(form, /name="access_preference"/);
  assert.doesNotMatch(form, /alarm codes|gate codes|lockbox combinations/i);
  assert.match(form, /Do not enter door, gate, alarm or lockbox codes/i);
  const script = read('src/scripts/facility-estimate.ts');
  assert.doesNotMatch(script, /access_notes:/);
  assert.match(script, /access_preference: field\('access_preference'\)/);
});

test('public lead policy drops legacy sensitive access keys but keeps safe preferences', () => {
  for (const key of [
    'access_notes',
    'access_instructions',
    'gate_code',
    'alarm_code',
    'door_code',
    'lockbox_code',
    'lockbox_combination',
  ]) {
    assert.equal(isSensitivePublicAccessKey(key), true, `${key} must be blocked`);
  }
  assert.equal(isSensitivePublicAccessKey('access_preference'), false);
  assert.equal(isSensitivePublicAccessKey('parking_preference'), false);
  const leadSource = read('functions/api/lead.ts');
  assert.match(leadSource, /isSensitivePublicAccessKey\(key\)/);
});

test('lead notification shows an access preference and never echoes legacy access notes', () => {
  const notification = buildLeadNotification({
    request_type: 'facility_estimate',
    name: 'Synthetic Contact',
    email: 'contact@example.test',
    phone: '8505550123',
    access_preference: 'call_on_arrival',
    access_notes: 'Gate code 9876',
  });
  assert.equal(notification['Facility — Access preference'], 'Call on arrival');
  assert.ok(!Object.keys(notification).some((key) => /access notes/i.test(key)));
  assert.ok(!JSON.stringify(notification).includes('Gate code 9876'));
  const source = read('src/lib/forms/lead-notification.ts');
  assert.doesNotMatch(source, /fields, 'access_notes'/);
});

test('admin customer workspace returns cleanly to the filtered list and gift register no longer links to the retired legacy page', () => {
  const admin = read('src/scripts/admin.ts');
  assert.doesNotMatch(admin, /data-admin-action="customer-create">Close/);
  assert.match(admin, /data-admin-action="customer-close">← Back to customers/);
  assert.match(admin, /actionName === 'customer-close'/);
  assert.match(admin, /admin-customer-admin-menu/);
  const page = read('src/pages/admin/index.astro');
  assert.doesNotMatch(page, /href="\/gift-admin\/"/);
  assert.match(page, /Gift certificate balances are authoritative here/);
});
