import { test } from 'node:test';
import assert from 'node:assert/strict';

import { FakeLedger } from './helpers/payment-fakes.ts';
import {
  createBookingHold,
  getBookingHold,
  holdIsActive,
  holdKey,
  listActiveHolds,
  listActiveHoldsForRange,
} from '../src/lib/booking/holds.ts';
import { writeLedgerJson } from '../src/lib/payments/ledger.ts';
import { autoConfirmPaidBooking } from '../src/lib/booking/auto-confirm.ts';

const slot = {
  date: '2026-11-10',
  start: '2026-11-10T15:00:00.000Z',
  end: '2026-11-10T17:00:00.000Z',
  durationMinutes: 120,
  destination: { lat: 30.4111, lng: -87.2164 },
  locationText: '100 S Baylen St, Pensacola, FL 32502',
  reference: 'SS-20261027-ABC123',
  resourceIds: ['hayli'],
  crewSize: 1,
};

test('a hold is durable, expiring and readable by opaque id', async () => {
  const bucket = new FakeLedger();
  const created = await createBookingHold(bucket, slot);
  assert.equal(created.ok, true);
  if (!created.ok) return;
  assert.match(created.hold.id, /^2026-11-10__[a-f0-9-]{36}$/);
  assert.equal(holdIsActive(created.hold), true);
  const fetched = await getBookingHold(bucket, created.hold.id);
  assert.equal(fetched?.reference, slot.reference);
  assert.equal(fetched?.locationText, slot.locationText);
  const active = await listActiveHolds(bucket, slot.date);
  assert.equal(active.length, 1);
});

test('overlapping holds for one day are rejected atomically', async () => {
  const bucket = new FakeLedger();
  const first = await createBookingHold(bucket, slot);
  assert.equal(first.ok, true);
  const second = await createBookingHold(bucket, {
    ...slot,
    start: '2026-11-10T16:00:00.000Z',
    end: '2026-11-10T18:00:00.000Z',
    reference: 'SS-20261027-DEF456',
  });
  assert.equal(second.ok, false);
  if (!second.ok) assert.equal(second.error, 'overlap');
  assert.equal((await listActiveHolds(bucket, slot.date)).length, 1);
});

test('adjacent holds do not overlap', async () => {
  const bucket = new FakeLedger();
  assert.equal((await createBookingHold(bucket, slot)).ok, true);
  const next = await createBookingHold(bucket, {
    ...slot,
    start: '2026-11-10T17:00:00.000Z',
    end: '2026-11-10T19:00:00.000Z',
    reference: 'SS-20261027-GHI789',
  });
  assert.equal(next.ok, true);
  assert.equal((await listActiveHolds(bucket, slot.date)).length, 2);
});

test('a deactivated placeholder resource cannot create a second concurrent hold', async () => {
  const bucket = new FakeLedger();
  assert.equal((await createBookingHold(bucket, slot)).ok, true);
  const second = await createBookingHold(bucket, {
    ...slot,
    start: '2026-11-10T16:00:00.000Z',
    end: '2026-11-10T18:00:00.000Z',
    reference: 'SS-20261027-DEF456',
    resourceIds: ['family-cleaner'],
  });
  assert.equal(second.ok, false);
  assert.equal((await listActiveHolds(bucket, slot.date)).length, 1);
});

test('a joint hold fails when only one bookable resource remains', async () => {
  const bucket = new FakeLedger();
  const joint = await createBookingHold(bucket, {
    ...slot,
    resourceIds: ['hayli', 'family-cleaner'],
    crewSize: 2,
  });
  assert.equal(joint.ok, false);
  assert.equal((await listActiveHolds(bucket, slot.date)).length, 0);
});

test('a legacy hold with no resource assignment conservatively blocks every cleaner', async () => {
  const bucket = new FakeLedger();
  const legacy = await createBookingHold(bucket, {
    ...slot,
    reference: 'SS-20261027-LEGACY',
  });
  assert.equal(legacy.ok, true);
  if (!legacy.ok) return;
  const rest: Record<string, unknown> = { ...legacy.hold };
  delete rest.resourceIds;
  delete rest.crewSize;
  await bucket.put(`booking/holds/${legacy.hold.id}.json`, JSON.stringify(rest));
  const second = await createBookingHold(bucket, {
    ...slot,
    start: '2026-11-10T16:00:00.000Z',
    end: '2026-11-10T18:00:00.000Z',
    reference: 'SS-20261027-AFTERLEGACY',
    resourceIds: ['hayli'],
  });
  assert.equal(second.ok, false);
  if (!second.ok) assert.equal(second.error, 'overlap');
});

test('a planning-capacity hold remains staffing-pending until real cleaners are assigned', async () => {
  const bucket = new FakeLedger();
  const created = await createBookingHold(bucket, {
    ...slot,
    resourceIds: ['planning-crew-1'],
    crewSize: 1,
    requiredCrewSize: 1,
    staffingPending: true,
    planningPending: true,
  });
  assert.equal(created.ok, true);
  if (!created.ok) return;
  assert.equal(created.hold.staffingPending, true);
  assert.equal(created.hold.planningPending, true);
  assert.equal(created.hold.requiredCrewSize, 1);
  assert.deepEqual(created.hold.resourceIds, ['planning-crew-1']);
});

test('two planning crews can hold the same time while a repeated crew is blocked', async () => {
  const bucket = new FakeLedger();
  const first = await createBookingHold(bucket, {
    ...slot,
    resourceIds: ['planning-crew-1'],
    crewSize: 1,
    requiredCrewSize: 1,
    staffingPending: true,
    planningPending: true,
  });
  assert.equal(first.ok, true);
  const second = await createBookingHold(bucket, {
    ...slot,
    reference: 'SS-20261027-PLAN2',
    resourceIds: ['planning-crew-2'],
    crewSize: 1,
    requiredCrewSize: 1,
    staffingPending: true,
    planningPending: true,
  });
  assert.equal(second.ok, true);
  const duplicate = await createBookingHold(bucket, {
    ...slot,
    reference: 'SS-20261027-PLAN3',
    resourceIds: ['planning-crew-1'],
    crewSize: 1,
    requiredCrewSize: 1,
    staffingPending: true,
    planningPending: true,
  });
  assert.equal(duplicate.ok, false);
  if (!duplicate.ok) assert.equal(duplicate.error, 'overlap');
  assert.equal((await listActiveHolds(bucket, slot.date)).length, 2);
});

test('a repeated paid confirmation returns the existing calendar event', async () => {
  const bucket = new FakeLedger();
  const created = await createBookingHold(bucket, slot);
  assert.equal(created.ok, true);
  if (!created.ok) return;
  await writeLedgerJson(bucket, holdKey(created.hold.id), {
    ...created.hold,
    status: 'confirmed',
    calendarEventId: 'evt-confirmed-1',
  });
  const confirmed = await autoConfirmPaidBooking(
    { PAYMENT_LEDGER: bucket } as never,
    created.hold.id,
  );
  assert.equal(confirmed.ok, true);
  if (confirmed.ok) assert.equal(confirmed.eventId, 'evt-confirmed-1');
});
test('range hold loading returns active holds for every date in the range', async () => {
  const bucket = new FakeLedger();
  assert.equal((await createBookingHold(bucket, slot)).ok, true);
  assert.equal((await createBookingHold(bucket, {
    ...slot,
    date: '2026-11-11',
    start: '2026-11-11T15:00:00.000Z',
    end: '2026-11-11T17:00:00.000Z',
    reference: 'SS-20261027-RANGE1',
  })).ok, true);
  const holds = await listActiveHoldsForRange(bucket, '2026-11-10', '2026-11-11');
  assert.equal(holds.get('2026-11-10')?.length, 1);
  assert.equal(holds.get('2026-11-11')?.length, 1);
  assert.equal((await listActiveHoldsForRange(bucket, '2027-01-01', '2027-01-31')).size, 0);
});