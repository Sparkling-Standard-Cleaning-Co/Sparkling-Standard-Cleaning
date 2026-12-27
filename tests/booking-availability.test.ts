import { test } from 'node:test';
import assert from 'node:assert/strict';

import { isPublicBookingStartMinutes } from '../src/config/booking.ts';
import {
  addDays,
  localMinutesOfDay,
  localWeekday,
  zonedTimeToUtc,
} from '../src/lib/booking/time.ts';
import { calculateAvailability, type AvailabilityRequest } from '../src/lib/booking/availability.ts';

const tz = 'America/Chicago';
const origin = { lat: 30.61, lng: -87.34 };
const destination = { lat: 30.4111, lng: -87.2164 };

const resources = [
  { id: 'hayli', workdays: [0, 1, 2, 3, 4, 5, 6], workdayStart: '08:00', workdayEnd: '18:00', origin },
  {
    id: 'family-cleaner',
    workdays: [0, 1, 2, 3, 4, 5, 6],
    workdayStart: '08:00',
    workdayEnd: '18:00',
    origin,
  },
];

function request(overrides: Partial<AvailabilityRequest> = {}): AvailabilityRequest {
  return {
    date: '2026-11-10',
    timeZone: tz,
    workdayStart: '08:00',
    workdayEnd: '18:00',
    workdays: [0, 1, 2, 3, 4, 5, 6],
    slotMinutes: 30,
    minimumNoticeHours: 24,
    maxAdvanceDays: 60,
    travelBufferMinutes: 15,
    jobBufferMinutes: 15,
    resources,
    crewSize: 1,
    minimumJobMinutes: 60,
    maximumJobMinutes: 600,
    durationMinutes: 120,
    destination,
    jobs: [],
    now: new Date('2026-11-07T12:00:00Z'),
    travelMinutes: async () => 20,
    ...overrides,
  };
}

const label = (date: Date) =>
  new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' }).format(date);

test('Central Time conversion handles standard time and spring-forward DST', () => {
  assert.equal(zonedTimeToUtc('2026-11-10', '08:00', tz).toISOString(), '2026-11-10T14:00:00.000Z');
  assert.equal(zonedTimeToUtc('2026-03-08', '01:30', tz).toISOString(), '2026-03-08T07:30:00.000Z');
  assert.equal(zonedTimeToUtc('2026-03-08', '08:00', tz).toISOString(), '2026-03-08T13:00:00.000Z');
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(localWeekday('2026-11-10', tz), 2);
});

test('public booking starts are limited to the morning and afternoon windows', () => {
  assert.equal(isPublicBookingStartMinutes(7 * 60), true);
  assert.equal(isPublicBookingStartMinutes(7 * 60 + 15), true);
  assert.equal(isPublicBookingStartMinutes(8 * 60 + 30), true);
  assert.equal(isPublicBookingStartMinutes(8 * 60 + 45), false);
  assert.equal(isPublicBookingStartMinutes(9 * 60), false);
  assert.equal(isPublicBookingStartMinutes(12 * 60 + 15), false);
  assert.equal(isPublicBookingStartMinutes(12 * 60 + 30), true);
  assert.equal(isPublicBookingStartMinutes(14 * 60 + 30), true);
  assert.equal(isPublicBookingStartMinutes(14 * 60 + 45), false);
  assert.equal(isPublicBookingStartMinutes(15 * 60), false);

  assert.equal(localMinutesOfDay(zonedTimeToUtc('2026-11-10', '07:00', tz), tz), 7 * 60);
  assert.equal(localMinutesOfDay(zonedTimeToUtc('2026-11-10', '14:30', tz), tz), 14 * 60 + 30);
});

test('a free day offers slots after first-job travel from the employee starting origin', async () => {
  const result = await calculateAvailability(request(), label);
  assert.equal(result.enabled, true);
  assert.equal(result.available, true);
  const first = result.slots[0]!;
  assert.equal(label(new Date(first.start)), '8:30 AM');
  const last = result.slots.at(-1)!;
  assert.ok(new Date(last.end) <= zonedTimeToUtc('2026-11-10', '18:00', tz));
});

test('the first appointment uses the employee starting origin travel time', async () => {
  const result = await calculateAvailability(
    request({
      workdayStart: '07:00',
      slotMinutes: 15,
      resources: resources.map((resource) => ({ ...resource, workdayStart: '07:00' })),
      travelMinutes: async () => 30,
    }),
    label,
  );
  assert.equal(result.available, true);
  assert.equal(label(new Date(result.slots[0]!.start)), '7:30 AM');
  assert.equal(result.slots.some((slot) => label(new Date(slot.start)) === '7:00 AM'), false);
});

test('a nearby previous job consumes travel time before the new job', async () => {
  const result = await calculateAvailability(
    request({
      jobs: [
        {
          start: zonedTimeToUtc('2026-11-10', '08:00', tz),
          end: zonedTimeToUtc('2026-11-10', '09:30', tz),
          location: destination,
        },
      ],
    }),
    label,
  );
  assert.equal(result.available, true);
  assert.equal(label(new Date(result.slots[0]!.start)), '10:30 AM');
});

test('a next job limits the latest end time by transition travel and buffer', async () => {
  const result = await calculateAvailability(
    request({
      jobs: [
        {
          start: zonedTimeToUtc('2026-11-10', '14:00', tz),
          end: zonedTimeToUtc('2026-11-10', '15:00', tz),
          location: destination,
        },
      ],
      travelMinutes: async () => 20,
    }),
    label,
  );
  assert.equal(result.available, true);
  const beforeNextJob = result.slots.filter(
    (slot) => new Date(slot.start) < zonedTimeToUtc('2026-11-10', '14:00', tz),
  );
  assert.ok(beforeNextJob.length > 0);
  for (const slot of beforeNextJob) {
    const end = new Date(slot.end);
    assert.ok(
      end <= zonedTimeToUtc('2026-11-10', '13:10', tz),
      `${slot.endLabel} must leave 30 min buffer + 20 min travel before 2 PM`,
    );
  }
});

test('a job without a location blocks the day instead of inventing travel', async () => {
  const result = await calculateAvailability(
    request({
      jobs: [
        {
          start: zonedTimeToUtc('2026-11-10', '08:00', tz),
          end: zonedTimeToUtc('2026-11-10', '08:30', tz),
          location: null,
        },
      ],
    }),
    label,
  );
  assert.equal(result.available, false);
  assert.equal(result.reason, 'travel_unavailable');
});

test('an unavailable route withholds every slot when a previous job requires travel', async () => {
  const result = await calculateAvailability(
    request({
      jobs: [
        {
          start: zonedTimeToUtc('2026-11-10', '08:00', tz),
          end: zonedTimeToUtc('2026-11-10', '09:30', tz),
          location: destination,
        },
      ],
      travelMinutes: async () => null,
    }),
    label,
  );
  assert.equal(result.available, false);
  assert.equal(result.reason, 'travel_unavailable');
  assert.equal(result.slots.length, 0);
});

test('closed days, short-notice dates and invalid durations fail closed', async () => {
  assert.equal((await calculateAvailability(request({ workdays: [1] }), label)).reason, 'day_closed');
  assert.equal(
    (await calculateAvailability(request({ now: new Date('2026-11-10T12:00:00Z') }), label)).reason,
    'past_cutoff',
  );
  assert.equal(
    (await calculateAvailability(request({ durationMinutes: 10 }), label)).reason,
    'duration_invalid',
  );
});

test('a job assigned to one cleaner leaves the other cleaner available', async () => {
  const result = await calculateAvailability(
    request({
      jobs: [
        {
          start: zonedTimeToUtc('2026-11-10', '08:00', tz),
          end: zonedTimeToUtc('2026-11-10', '09:30', tz),
          location: destination,
          resourceIds: ['hayli'],
        },
      ],
    }),
    label,
  );
  assert.equal(result.available, true);
  const first = result.slots[0]!;
  assert.equal(label(new Date(first.start)), '8:30 AM');
  assert.deepEqual(first.resourceIds, ['family-cleaner']);
});

test('a joint job needs both cleaners and waits for the busy one', async () => {
  const result = await calculateAvailability(
    request({
      crewSize: 2,
      jobs: [
        {
          start: zonedTimeToUtc('2026-11-10', '08:00', tz),
          end: zonedTimeToUtc('2026-11-10', '09:30', tz),
          location: destination,
          resourceIds: ['hayli'],
        },
      ],
    }),
    label,
  );
  assert.equal(result.available, true);
  for (const slot of result.slots) {
    assert.equal(slot.resourceIds.length, 2);
  }
  assert.equal(label(new Date(result.slots[0]!.start)), '10:30 AM');
});

test('a legacy calendar event without resource ids blocks every cleaner', async () => {
  const result = await calculateAvailability(
    request({
      jobs: [
        {
          start: zonedTimeToUtc('2026-11-10', '08:00', tz),
          end: zonedTimeToUtc('2026-11-10', '09:30', tz),
          location: destination,
        },
      ],
    }),
    label,
  );
  assert.equal(result.available, true);
  assert.equal(label(new Date(result.slots[0]!.start)), '10:30 AM');
});

test('two simultaneous jobs are schedulable on two cleaners', async () => {
  const result = await calculateAvailability(
    request({
      jobs: [
        {
          start: zonedTimeToUtc('2026-11-10', '08:00', tz),
          end: zonedTimeToUtc('2026-11-10', '10:00', tz),
          location: destination,
          resourceIds: ['hayli'],
        },
        {
          start: zonedTimeToUtc('2026-11-10', '08:00', tz),
          end: zonedTimeToUtc('2026-11-10', '10:00', tz),
          location: destination,
          resourceIds: ['family-cleaner'],
        },
      ],
    }),
    label,
  );
  assert.equal(result.available, true);
  assert.equal(label(new Date(result.slots[0]!.start)), '11:00 AM');
});

test('an all-day event for one cleaner does not close the other cleaner', async () => {
  const result = await calculateAvailability(
    request({
      jobs: [
        {
          start: zonedTimeToUtc('2026-11-10', '00:00', tz),
          end: zonedTimeToUtc('2026-11-11', '00:00', tz),
          location: null,
          blocksDay: true,
          resourceIds: ['hayli'],
        },
      ],
    }),
    label,
  );
  assert.equal(result.available, true);
  assert.equal(result.slots[0]?.resourceIds.includes('family-cleaner'), true);
});

test('an owner-forced resource assignment only uses the requested cleaner', async () => {
  const result = await calculateAvailability(
    request({ requiredResourceIds: ['family-cleaner'] }),
    label,
  );
  assert.equal(result.available, true);
  for (const slot of result.slots) assert.deepEqual(slot.resourceIds, ['family-cleaner']);
});

test('invalid crew sizes fail closed', async () => {
  assert.equal((await calculateAvailability(request({ crewSize: 3 }), label)).reason, 'crew_unavailable');
  assert.equal((await calculateAvailability(request({ crewSize: 0 }), label)).reason, 'crew_unavailable');
  assert.equal(
    (await calculateAvailability(request({ requiredResourceIds: ['hayli', 'family-cleaner'], crewSize: 1 }), label)).reason,
    'insufficient_resources',
  );
});
