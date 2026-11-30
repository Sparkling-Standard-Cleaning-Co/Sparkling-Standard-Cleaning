// Current-week fixtures for administrative browser tests.
//
// Administrative fixtures must not hard-code a calendar date: the calendar
// renders the current Central-time week, so a fixed date silently becomes
// invisible after that week passes.

export function centralDateKey(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Chicago',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

export function addDays(dateKey, days) {
  const date = new Date(`${dateKey}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** Current Central-time week starts on Sunday, matching the admin calendar. */
export function currentWeekDate(offset) {
  const today = centralDateKey();
  const weekday = new Date(`${today}T12:00:00Z`).getUTCDay();
  return addDays(today, -weekday + offset);
}

function zoneOffset(dateKey, timeZone) {
  const probe = new Date(`${dateKey}T12:00:00Z`);
  const name =
    new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' })
      .formatToParts(probe)
      .find((part) => part.type === 'timeZoneName')?.value ?? 'GMT-06:00';
  const match = /^GMT([+-])(\d{2}):(\d{2})$/.exec(name);
  return match ? `${match[1]}${match[2]}:${match[3]}` : '-06:00';
}

/** ISO instant for a local wall-clock time in the requested branch zone. */
export function zonedIso(dateKey, time, timeZone = 'America/Chicago') {
  return new Date(`${dateKey}T${time}:00${zoneOffset(dateKey, timeZone)}`).toISOString();
}

/** Short month/day label rendered by the admin week header, e.g. "Nov 24". */
export function weekDateLabel(dateKey) {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC',
    month: 'short',
    day: 'numeric',
  }).format(new Date(`${dateKey}T12:00:00Z`));
}
