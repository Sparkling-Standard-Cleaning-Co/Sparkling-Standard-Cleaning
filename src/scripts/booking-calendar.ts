// Owner-approved premium appointment calendar (2026-10-28).
//
// Residential/STR rules: the customer first chooses First Appointment
// (7:00-8:30 AM) or Afternoon Appointment (12:30-2:30 PM), then a compact
// hour-and-minute start in 15-minute increments. Valid combinations are shown;
// unavailable starts are disabled and no time is silently auto-selected.
//
// The choice is provisional. The final step revalidates the real duration and
// destination against the two-resource scheduler, creates the temporary hold,
// and offers real alternatives when the time is no longer available.
import { zipReference } from '../config/geography';

export interface BookingContext {
  lat?: number;
  lng?: number;
  zip?: string;
}

export interface BookingCalendarSelection {
  date: string;
  timeLabel: string;
  start: string;
  end: string;
  live: boolean;
  /** The requested time is feasible but the full crew is not yet assigned. */
  staffingPending?: boolean;
  requiredCrewSize?: number;
  staffingNote?: string;
}

export interface BookingFinalizeInput {
  durationMinutes: number;
  /** Total person-hours from the verified quote; enables server crew planning. */
  laborHours?: number;
  destination: { lat: number; lng: number };
  reference: string;
  location: string;
}

export interface BookingAlternative {
  start: string;
  end: string;
  startLabel: string;
  endLabel: string;
}

export interface BookingFinalizeResult {
  status: 'held' | 'preferred' | 'alternatives' | 'none' | 'unavailable';
  message: string;
  alternatives: BookingAlternative[];
  staffingPending?: boolean;
  requiredCrewSize?: number;
  staffingNote?: string;
}

export interface BookingCalendarHandle {
  setContext(context: BookingContext): void;
  selection(): BookingCalendarSelection | null;
  selectSlot(start: string, end: string, startLabel: string): void;
  finalize(input: BookingFinalizeInput): Promise<BookingFinalizeResult>;
  reset(): void;
}

export interface BookingCalendarHooks {
  onDateSelected?: (target: HTMLElement) => void;
  onTimesRevealed?: (target: HTMLElement) => void;
}

interface Slot {
  start: string;
  end: string;
  startLabel: string;
  endLabel: string;
}

interface MonthDay {
  date: string;
  enabled: boolean;
  morningAvailable: boolean;
  afternoonAvailable: boolean;
  morningSlots: number;
  afternoonSlots: number;
  available: boolean;
  known: boolean;
  slotCount: number;
  reason?: string;
}

type Period = 'first' | 'afternoon';

const PERIODS: Record<Period, { label: string; startMinutes: number; endMinutes: number }> = {
  first: { label: 'First Appointment', startMinutes: 7 * 60, endMinutes: 8 * 60 + 30 },
  afternoon: { label: 'Afternoon Appointment', startMinutes: 12 * 60 + 30, endMinutes: 14 * 60 + 30 },
};

const PROVISIONAL_DURATION = 120;

function localDateKey(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function addDays(dateKey: string, days: number): string {
  const [year, month, day] = dateKey.split('-').map(Number);
  const date = new Date(Date.UTC(year!, (month ?? 1) - 1, (day ?? 1) + days, 12));
  return date.toISOString().slice(0, 10);
}

function monthLabel(year: number, month: number): string {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC',
    month: 'long',
    year: 'numeric',
  }).format(new Date(Date.UTC(year, month, 1, 12)));
}

function shortDateLabel(dateKey: string): string {
  const [year, month, day] = dateKey.split('-').map(Number);
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC',
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  }).format(new Date(Date.UTC(year!, (month ?? 1) - 1, day ?? 1, 12)));
}

function minutesToLabel(minutes: number): string {
  const hour24 = Math.floor(minutes / 60);
  const minute = minutes % 60;
  const hour12 = ((hour24 + 11) % 12) + 1;

  return `${hour12}:${String(minute).padStart(2, '0')} ${hour24 >= 12 ? 'PM' : 'AM'}`;
}

function labelToMinutes(label: string): number | null {
  const match = /^(\d{1,2}):(\d{2})\s*(AM|PM)$/i.exec(label.trim());
  if (!match) return null;
  const hour12 = Number(match[1]);
  const minute = Number(match[2]);
  if (!Number.isFinite(hour12) || !Number.isFinite(minute)) return null;
  const pm = match[3]!.toUpperCase() === 'PM';
  const hour24 = (hour12 % 12) + (pm ? 12 : 0);
  return hour24 * 60 + minute;
}

function periodMinutes(period: Period): number[] {
  const { startMinutes, endMinutes } = PERIODS[period];
  const values: number[] = [];
  for (let minutes = startMinutes; minutes <= endMinutes; minutes += 15) values.push(minutes);
  return values;
}

export function initBookingCalendar(
  root: HTMLElement,
  onChange?: (selection: BookingCalendarSelection | null) => void,
  hooks: BookingCalendarHooks = {},
): BookingCalendarHandle | null {
  let timeZone = root.dataset.timezone || 'America/Chicago';
  const zoneLabel = (zone: string | undefined): string =>
    zone === 'America/New_York' ? 'Eastern Time' : 'Central Time';
  const maxAdvance = Math.max(1, Number(root.dataset.maxAdvance) || 60);
  const grid = root.querySelector<HTMLElement>('[data-calendar-grid]');
  const monthEl = root.querySelector<HTMLElement>('[data-calendar-month]');
  const prevButton = root.querySelector<HTMLButtonElement>('[data-calendar-prev]');
  const nextButton = root.querySelector<HTMLButtonElement>('[data-calendar-next]');
  const timesCard = root.querySelector<HTMLElement>('.booking-calendar__times-card');
  const periodEl = root.querySelector<HTMLElement>('[data-calendar-period]');
  const periodButtons = [...root.querySelectorAll<HTMLButtonElement>('[data-period]')];
  const picker = root.querySelector<HTMLElement>('[data-calendar-picker]');
  const hourSelect = root.querySelector<HTMLSelectElement>('[data-time-hour]');
  const minuteSelect = root.querySelector<HTMLSelectElement>('[data-time-minute]');
  const meridiemEl = root.querySelector<HTMLElement>('[data-time-meridiem]');
  const selectedLabel = root.querySelector<HTMLElement>('[data-calendar-selected-label]');
  const statusEl = root.querySelector<HTMLElement>('[data-calendar-status]');
  const retryButton = root.querySelector<HTMLButtonElement>('[data-calendar-retry]');
  const timesRetryButton = root.querySelector<HTMLButtonElement>('[data-calendar-times-retry]');
  const loadingEl = root.querySelector<HTMLElement>('[data-calendar-loading]');
  const monthLoadingEl = root.querySelector<HTMLElement>('[data-calendar-month-loading]');
  const monthStatusEl = root.querySelector<HTMLElement>('[data-calendar-month-status]');
  const emptyEl = root.querySelector<HTMLElement>('[data-calendar-empty]');
  const timeNote = root.querySelector<HTMLElement>('[data-calendar-time-note]');
  const dateInput = root.querySelector<HTMLInputElement>('[data-calendar-date-input]');
  const timeInput = root.querySelector<HTMLInputElement>('[data-calendar-time-input]');
  const slotStartInput = root.querySelector<HTMLInputElement>('[data-calendar-slot-start]');
  const slotEndInput = root.querySelector<HTMLInputElement>('[data-calendar-slot-end]');
  if (!grid || !monthEl) return null;
  const gridEl: HTMLElement = grid;
  const monthLabelEl: HTMLElement = monthEl;

  let today = localDateKey(new Date(), timeZone);
  let latest = addDays(today, maxAdvance);
  let context: BookingContext = {};
  const firstBookingDate = addDays(today, 1);
  const initialMonth = firstBookingDate.slice(0, 7);
  let viewYear = Number(initialMonth.slice(0, 4));
  let viewMonth = Number(initialMonth.slice(5, 7)) - 1;
  let selectedDate = '';
  let selectedTime: BookingCalendarSelection | null = null;
  let selectedMinutes: number | null = null;
  let selectedPeriod: Period | null = null;
  let availableSlots: Slot[] = [];
  let liveAvailability = false;
  let requestMode = false;
  let timesSeq = 0;
  let timesAbort: AbortController | null = null;
  let timesLoading = false;
  let loadedTimesDate = '';
  let monthErrorReason = '';

  function setTimesLoading(loading: boolean): void {
    timesLoading = loading;
    if (loadingEl) loadingEl.hidden = !loading;
    root.setAttribute('aria-busy', loading ? 'true' : 'false');
    if (loading) {
      if (emptyEl) emptyEl.hidden = true;
      if (timesRetryButton) timesRetryButton.hidden = true;
    }
  }

  function revealPicker(): void {
    if (!picker || picker.hidden) return;
    requestAnimationFrame(() => {
      if (!picker || picker.hidden) return;
      const header = document.querySelector<HTMLElement>('.site-header, header');
      const offset = (header?.getBoundingClientRect().height ?? 72) + 16;
      const rect = picker.getBoundingClientRect();
      const fullyVisible = rect.top >= offset && rect.bottom <= window.innerHeight - 16;
      if (fullyVisible) return;
      hooks.onTimesRevealed?.(picker);
    });
  }
  let monthDays = new Map<string, MonthDay>();
  let monthState: 'idle' | 'loading' | 'ready' | 'error' = 'idle';
  let monthSeq = 0;
  let monthAbort: AbortController | null = null;
  let monthKey = '';
  const monthCache = new Map<string, { at: number; days: MonthDay[] }>();

  function setStatus(message: string, kind: 'info' | 'error' | 'success' = 'info'): void {
    if (!statusEl) return;
    statusEl.textContent = message;
    statusEl.dataset.state = kind;
  }

  function setInputs(): void {
    if (dateInput) dateInput.value = selectedDate;
    if (timeInput) timeInput.value = selectedTime?.timeLabel ?? '';
    if (slotStartInput) slotStartInput.value = selectedTime?.start ?? '';
    if (slotEndInput) slotEndInput.value = selectedTime?.end ?? '';
  }

  function clearHoldInputs(): void {
    for (const input of root.querySelectorAll(
      'input[name="booking_hold_id"], input[name="booking_hold_expires_at"]',
    )) {
      input.remove();
    }
  }

  function notify(): void {
    clearHoldInputs();
    setInputs();
    onChange?.(selectedTime);
  }

  function slotForMinutes(minutes: number): Slot | null {
    const label = minutesToLabel(minutes);
    return availableSlots.find((slot) => slot.startLabel === label) ?? null;
  }

  function timeIsEnabled(minutes: number): boolean {
    if (!liveAvailability) return true;
    return Boolean(slotForMinutes(minutes));
  }

  function defaultMinutesForPeriod(period: Period): number | null {
    const times = periodMinutes(period);
    if (!liveAvailability) return times[0] ?? null;
    // The owner-approved default for each window is its first start. When that
    // start is genuinely unavailable, use the earliest real alternative inside
    // the same window instead of leaving the customer with empty placeholders.
    return times.find((minutes) => timeIsEnabled(minutes)) ?? null;
  }

  function setPeriod(period: Period): void {
    selectedPeriod = period;
    for (const button of periodButtons) {
      const pressed = button.dataset.period === period;
      button.setAttribute('aria-pressed', String(pressed));
      button.classList.toggle('is-selected', pressed);
    }
    if (selectedMinutes !== null && !periodMinutes(period).includes(selectedMinutes)) {
      selectedMinutes = null;
      selectedTime = null;
      setInputs();
    }
    if (selectedMinutes === null) {
      selectedMinutes = defaultMinutesForPeriod(period);
    }
    populatePicker();
    if (selectedMinutes !== null) updateSelectedTime();
    revealPicker();
  }

  function updateEmptyPickerState(message: string): void {
    selectedTime = null;
    setInputs();
    if (selectedLabel && selectedDate) selectedLabel.textContent = shortDateLabel(selectedDate);
    setStatus(message, 'info');
    notify();
  }

  function populatePicker(): void {
    if (!selectedPeriod || !picker || !hourSelect || !minuteSelect) return;
    const times = periodMinutes(selectedPeriod);
    if (liveAvailability && !times.some(timeIsEnabled)) {
      picker.hidden = true;
      selectedTime = null;
      selectedMinutes = null;
      setInputs();
      if (selectedLabel && selectedDate) selectedLabel.textContent = shortDateLabel(selectedDate);
      setStatus('No online times are available in that window. Choose another window or date.', 'error');
      notify();
      return;
    }
    picker.hidden = false;
    if (meridiemEl) meridiemEl.textContent = selectedPeriod === 'first' ? 'AM' : 'PM';
    const currentHour = selectedMinutes === null ? null : Math.floor(selectedMinutes / 60);
    const hours = [...new Set(times.map((minutes) => Math.floor(minutes / 60)))];
    hourSelect.innerHTML = '<option value="">Hour</option>';
    for (const hour of hours) {
      const option = document.createElement('option');
      option.value = String(hour);
      option.textContent = String(((hour + 11) % 12) + 1).padStart(2, '0');
      option.disabled =
        liveAvailability &&
        !times.some((minutes) => Math.floor(minutes / 60) === hour && timeIsEnabled(minutes));
      hourSelect.appendChild(option);
    }
    hourSelect.disabled = hours.length === 0;
    hourSelect.value = currentHour !== null ? String(currentHour) : '';
    populateMinutes();
  }

  function populateMinutes(): void {
    if (!selectedPeriod || !hourSelect || !minuteSelect) return;
    const hourValue = hourSelect.value;
    minuteSelect.innerHTML = '<option value="">Minute</option>';
    if (!hourValue) {
      minuteSelect.disabled = true;
      if (selectedMinutes !== null) selectedMinutes = null;
      updateEmptyPickerState('Choose an hour and minute from the available options.');
      return;
    }
    const hour = Number(hourValue);
    const times = periodMinutes(selectedPeriod).filter((minutes) => Math.floor(minutes / 60) === hour);
    minuteSelect.disabled = false;
    for (const minutes of times) {
      const option = document.createElement('option');
      option.value = String(minutes);
      option.textContent = String(minutes % 60).padStart(2, '0');
      option.disabled = liveAvailability && !timeIsEnabled(minutes);
      minuteSelect.appendChild(option);
    }
    const keep =
      selectedMinutes !== null &&
      Math.floor(selectedMinutes / 60) === hour &&
      (!liveAvailability || timeIsEnabled(selectedMinutes));
    if (keep) {
      minuteSelect.value = String(selectedMinutes);
      updateSelectedTime();
      return;
    }
    minuteSelect.value = '';
    if (selectedMinutes !== null) selectedMinutes = null;
    updateEmptyPickerState('Choose an hour and minute from the available options.');
  }

  function updateSelectedTime(): void {
    if (!selectedPeriod || selectedMinutes === null || !selectedDate) return;
    const label = minutesToLabel(selectedMinutes);
    const slot = slotForMinutes(selectedMinutes);
    if (liveAvailability && !slot) {
      selectedTime = null;
      setInputs();
      setStatus('That start time is no longer available. Choose another available time.', 'error');
      notify();
      return;
    }
    selectedTime = {
      date: selectedDate,
      timeLabel: label,
      start: slot?.start ?? '',
      end: slot?.end ?? '',
      live: Boolean(slot),
    };
    if (selectedLabel) {
      selectedLabel.textContent = `${shortDateLabel(selectedDate)} at ${label}`;
    }
    setStatus(slot ? 'Preferred time selected.' : 'Preferred start saved.', 'success');
    notify();
  }

  function renderPeriods(): void {
    if (!periodEl) return;
    periodEl.hidden = false;
    if (!selectedDate) {
      if (picker) picker.hidden = true;
      for (const button of periodButtons) {
        button.disabled = true;
        button.classList.add('is-unavailable');
        const status = button.querySelector<HTMLElement>('[data-period-status]');
        if (status) { status.textContent = 'Select a date'; status.dataset.state = 'unknown'; }
      }
      return;
    }
    for (const button of periodButtons) {
      const period = button.dataset.period as Period | undefined;
      if (!period) continue;
      if (timesLoading) {
        button.disabled = true;
        button.classList.add('is-unavailable');
        const status = button.querySelector<HTMLElement>('[data-period-status]');
        if (status) { status.textContent = 'Checking…'; status.dataset.state = 'unknown'; }
        continue;
      }
      const preview = monthDays.get(selectedDate);
      const previewOpen = period === 'first' ? preview?.morningAvailable : preview?.afternoonAvailable;
      const hasPreview = Boolean(preview?.known);
      const previewClosed = preview?.reason === 'day_closed' || preview?.reason === 'past_cutoff' || preview?.reason === 'beyond_window';
      let available: boolean;
      let label: string;
      if (liveAvailability) {
        available = periodMinutes(period).some(timeIsEnabled);
        label = available ? 'Available' : 'Fully booked';
      } else if (requestMode) {
        available = !previewClosed;
        label = available ? 'Request review' : 'Unavailable';
      } else {
        available = previewOpen !== false;
        label = hasPreview
          ? previewOpen ? 'Available to request' : 'Unavailable'
          : 'Check availability';
      }
      button.disabled = !available;
      button.classList.toggle('is-unavailable', button.disabled);
      const status = button.querySelector<HTMLElement>('[data-period-status]');
      if (status) {
        status.textContent = label;
        status.dataset.state = available ? 'open' : (liveAvailability || hasPreview || requestMode ? 'full' : 'unknown');
      }
    }
    if (timesLoading) {
      if (picker) picker.hidden = true;
      return;
    }
    if (selectedPeriod && liveAvailability) {
      const stillAvailable = periodMinutes(selectedPeriod).some(timeIsEnabled);
      if (!stillAvailable) {
        selectedPeriod = null;
        selectedTime = null;
        for (const button of periodButtons) {
          button.setAttribute('aria-pressed', 'false');
          button.classList.remove('is-selected');
        }
        if (picker) picker.hidden = true;
        if (selectedLabel) selectedLabel.textContent = shortDateLabel(selectedDate);
        setStatus(
          'The time you selected is no longer available for this address. Please choose another time.',
          'error',
        );
      }
    }
    if (selectedPeriod) populatePicker();
  }

  function clearTimes(message = 'Select a date to see preferred start times.'): void {
    availableSlots = [];
    liveAvailability = false;
    requestMode = false;
    loadedTimesDate = '';
    setTimesLoading(false);
    if (emptyEl) emptyEl.hidden = true;
    if (timesRetryButton) timesRetryButton.hidden = true;
    selectedPeriod = null;
    selectedTime = null;
    selectedMinutes = null;
    if (picker) picker.hidden = true;
    renderPeriods();
    setStatus(message);
  }

  function coordinates(): { lat: number; lng: number } | null {
    if (Number.isFinite(context.lat) && Number.isFinite(context.lng)) {
      return { lat: context.lat as number, lng: context.lng as number };
    }
    if (context.zip) {
      const reference = zipReference[context.zip];
      if (reference) return { lat: reference.lat, lng: reference.lng };
    }
    return null;
  }

  async function refreshTimes(): Promise<void> {
    if (!selectedDate) {
      clearTimes();
      return;
    }
    if (selectedLabel) selectedLabel.textContent = shortDateLabel(selectedDate);
    const dateChanged = loadedTimesDate !== selectedDate;
    loadedTimesDate = selectedDate;
    if (dateChanged) {
      selectedPeriod = null;
      selectedTime = null;
      selectedMinutes = null;
      requestMode = false;
      if (picker) picker.hidden = true;
    }
    setTimesLoading(true);
    if (emptyEl) emptyEl.hidden = true;
    renderPeriods();
    const seq = ++timesSeq;
    const point = coordinates();
    if (!point) {
      setTimesLoading(false);
      availableSlots = [];
      liveAvailability = false;
      setStatus('Enter your address above to see live availability. Choose a preferred start below.');
      renderPeriods();
      return;
    }
    setStatus('');
    timesAbort?.abort();
    const controller = new AbortController();
    timesAbort = controller;
    try {
      const params = new URLSearchParams({
        date: selectedDate,
        durationMinutes: String(PROVISIONAL_DURATION),
        lat: String(point.lat),
        lng: String(point.lng),
        ...(context.zip ? { zip: context.zip } : {}),
      });
      const response = await fetch(`/api/availability?${params}`, {
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      if (seq !== timesSeq) return;
      setTimesLoading(false);
      const data = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        enabled?: boolean;
        reason?: string;
        timeZone?: string;
        timeZoneLabel?: string;
        slots?: Slot[];
      };
      if (!response.ok || data.ok !== true || data.enabled !== true) {
        availableSlots = [];
        liveAvailability = false;
        const outsideArea = data.reason === 'service_area_inquiry_required' || data.reason === 'branch_not_bookable';
        requestMode = !outsideArea;
        const messages: Record<string, string> = {
          service_area_inquiry_required:
            'This address is outside the standard online booking area. Request a reservation and our team will review travel and availability with you.',
          branch_not_bookable:
            'Online booking is not open for this branch yet. Request a reservation and our team will follow up.',
          outside_travel_limit:
            'This address is beyond the current online travel range for this branch. Request a reservation and our team will review travel personally.',
          booking_not_enabled:
            'Online booking is temporarily unavailable. Choose a preferred start below, or request a reservation and our team will confirm your appointment personally.',
          no_public_start_window:
            'No public appointment start is available on this date. Choose another date.',
          travel_unavailable:
            'We could not verify travel to this address. Confirm the address pin, or request a reservation and we will review it personally.',
          calendar_unavailable:
            'We could not load live times for this address right now. Choose a preferred start below, or request a reservation and our team will confirm your appointment personally.',
          auth_failed:
            'We could not load live times for this address right now. Choose a preferred start below, or request a reservation and our team will confirm your appointment personally.',
          booking_store_not_configured:
            'We could not load live times for this address right now. Choose a preferred start below, or request a reservation and our team will confirm your appointment personally.',
          crew_unavailable:
            'We could not load live times for this address right now. Choose a preferred start below, or request a reservation and our team will confirm your appointment personally.',
          availability_unavailable:
            'We could not load live times for this address right now. Choose a preferred start below, or request a reservation and our team will confirm your appointment personally.',
        };
        const message = data.reason ? messages[data.reason] : '';
        setStatus(message || 'We could not load live times for this address. Choose a preferred start or request a reservation, and our team will confirm with you.', 'error');
        if (emptyEl) {
          emptyEl.hidden = !message;
          if (message) emptyEl.textContent = message;
        }
        if (timesRetryButton) timesRetryButton.hidden = false;
        renderPeriods();
        return;
      }
      availableSlots = data.slots ?? [];
      if (data.timeZone) {
        timeZone = data.timeZone;
        root.dataset.timezone = data.timeZone;
      }
      if (timeNote) {
        timeNote.textContent =
          `Live times from the Sparkling Standard booking calendar in ${data.timeZoneLabel ?? zoneLabel(data.timeZone)}.`;
      }
      if (availableSlots.length === 0) {
        liveAvailability = false;
        requestMode = true;
        if (emptyEl) emptyEl.hidden = true;
        setStatus(
          'No automated appointment times are available for this date with current staffing. You can still request this date and a preferred start; our team will review and confirm.',
          'info',
        );
      } else {
        liveAvailability = true;
        requestMode = false;
        if (emptyEl) emptyEl.hidden = true;
        setStatus('Choose First Appointment or Afternoon Appointment.');
      }
      renderPeriods();
    } catch {
      if (controller.signal.aborted || seq !== timesSeq) return;
      setTimesLoading(false);
      availableSlots = [];
      liveAvailability = false;
      setStatus('We could not reach the booking calendar. Retry or choose a preferred start.', 'error');
      if (timesRetryButton) timesRetryButton.hidden = false;
      renderPeriods();
    }
  }

  function monthRange(): { from: string; to: string } | null {
    const first = `${viewYear}-${String(viewMonth + 1).padStart(2, '0')}-01`;
    const lastDay = new Date(Date.UTC(viewYear, viewMonth + 1, 0, 12)).getUTCDate();
    const last = `${viewYear}-${String(viewMonth + 1).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
    const from = first < today ? today : first;
    const to = last > latest ? latest : last;
    return from <= to ? { from, to } : null;
  }

  function monthRecoveryMessage(reason: string): string {
    if (reason === 'service_area_inquiry_required') {
      return 'This address is outside the standard online booking area. You can still choose a preferred date and time; our team will review travel and availability with you.';
    }
    if (reason === 'branch_not_bookable') {
      return 'Online booking is not open for this branch yet. Choose a preferred date and time and our team will follow up.';
    }
    if (reason === 'outside_travel_limit') {
      return 'This address is beyond the current online travel range for this branch. Choose a preferred date and time and our team will review travel personally.';
    }
    if (reason === 'rate_limited') {
      return 'Too many availability checks were made in a short period. Wait a moment and press Retry availability; your answers are preserved.';
    }
    if (reason === 'booking_not_enabled') {
      return 'Online booking is temporarily unavailable. Choose a preferred date and time and our team will confirm your appointment personally.';
    }
    return 'Live availability could not be loaded right now. You can still choose a date and preferred time below; our team will confirm your appointment personally. No payment can start until a time is held.';
  }

  async function loadMonthAvailability(force = false, attempt = 0): Promise<void> {
    const range = monthRange();
    const point = coordinates();
    if (!range) {
      monthState = 'idle';
      monthErrorReason = '';
      monthDays.clear();
      renderCalendar();
      return;
    }
    const key = `${range.from}|${range.to}|${point ? `${point.lat.toFixed(5)}|${point.lng.toFixed(5)}` : 'schedule'}`;
    if (!force && key === monthKey && monthState !== 'idle') return;
    monthKey = key;
    const cached = monthCache.get(key);
    if (!force && cached && Date.now() - cached.at < 5 * 60_000) {
      monthDays = new Map(cached.days.map((day) => [day.date, day]));
      monthErrorReason = '';
      monthState = 'ready';
      renderCalendar();
      return;
    }
    const seq = ++monthSeq;
    monthAbort?.abort();
    const controller = new AbortController();
    monthAbort = controller;
    const timeoutId = window.setTimeout(() => controller.abort(), 15_000);
    monthState = 'loading';
    monthErrorReason = '';
    monthDays.clear();
    renderCalendar();
    try {
      const params = new URLSearchParams({
        from: range.from,
        to: range.to,
        durationMinutes: String(PROVISIONAL_DURATION),
        ...(point ? { lat: String(point.lat), lng: String(point.lng) } : {}),
        ...(context.zip ? { zip: context.zip } : {}),
      });
      const response = await fetch(`/api/availability-month?${params}`, {
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      window.clearTimeout(timeoutId);
      if (seq !== monthSeq) return;
      const data = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        enabled?: boolean;
        reason?: string;
        timeZone?: string;
        timeZoneLabel?: string;
        days?: MonthDay[];
      };
      if (!response.ok || data.ok !== true || data.enabled !== true || !Array.isArray(data.days)) {
        if (attempt === 0 && (response.status >= 500 || response.status === 0)) {
          await new Promise((resolve) => window.setTimeout(resolve, 650));
          if (seq !== monthSeq) return;
          return loadMonthAvailability(true, 1);
        }
        monthErrorReason = typeof data.reason === 'string' ? data.reason : 'availability_unavailable';
        monthState = 'error';
        monthDays.clear();
        renderCalendar();
        return;
      }
      const days = data.days.filter((day) => /^\d{4}-\d{2}-\d{2}$/.test(day.date));
      monthCache.set(key, { at: Date.now(), days });
      monthDays = new Map(days.map((day) => [day.date, day]));
      if (data.timeZone && data.timeZone !== timeZone) {
        timeZone = data.timeZone;
        root.dataset.timezone = data.timeZone;
        const refreshedToday = localDateKey(new Date(), timeZone);
        if (refreshedToday !== today) {
          today = refreshedToday;
          latest = addDays(today, maxAdvance);
        }
      }
      if (timeNote && data.timeZoneLabel) {
        timeNote.textContent =
          `Live times from the Sparkling Standard booking calendar in ${data.timeZoneLabel}.`;
      }
      monthErrorReason = '';
      monthState = 'ready';
      if (retryButton) retryButton.hidden = true;
      renderCalendar();
    } catch {
      window.clearTimeout(timeoutId);
      if (seq !== monthSeq) return;
      if (attempt === 0) {
        await new Promise((resolve) => window.setTimeout(resolve, 650));
        if (seq !== monthSeq) return;
        return loadMonthAvailability(true, 1);
      }
      monthErrorReason = 'availability_unavailable';
      monthState = 'error';
      monthDays.clear();
      renderCalendar();
      if (retryButton) retryButton.hidden = false;
    }
  }

  function dayAvailability(dateKey: string): { morning: string; afternoon: string; title: string; unavailable: boolean } {
    if (monthState === 'loading') {
      return { morning: 'AM +', afternoon: 'PM +', title: 'Checking live availability', unavailable: false };
    }
    if (monthState === 'error') {
      return { morning: 'AM ?', afternoon: 'PM ?', title: 'Live availability could not be loaded. Select the date to check again.', unavailable: false };
    }
    const day = monthDays.get(dateKey);
    if (!day) {
      return { morning: 'AM ?', afternoon: 'PM ?', title: 'Live availability has not been loaded for this date.', unavailable: false };
    }
    if (!day.known) {
      return { morning: 'AM ?', afternoon: 'PM ?', title: 'Live availability could not be confirmed for this date.', unavailable: false };
    }
    const closed = day.reason === 'day_closed' || day.reason === 'past_cutoff' || day.reason === 'beyond_window';
    const requestable = !closed && !day.morningAvailable && !day.afternoonAvailable;
    const morning = day.morningAvailable ? 'AM +' : requestable ? 'AM ?' : 'AM x';
    const afternoon = day.afternoonAvailable ? 'PM +' : requestable ? 'PM ?' : 'PM x';
    const title = requestable
      ? `${shortDateLabel(dateKey)}. No automated times with current staffing; you can request this date for operational review.`
      : `${shortDateLabel(dateKey)}. Morning: ${day.morningAvailable ? `${day.morningSlots} start times available${day.morningSlots <= 2 ? ' (limited)' : ''}` : 'fully booked'}; Afternoon: ${day.afternoonAvailable ? `${day.afternoonSlots} start times available${day.afternoonSlots <= 2 ? ' (limited)' : ''}` : 'fully booked'}`;
    return { morning, afternoon, title, unavailable: !day.morningAvailable && !day.afternoonAvailable && !requestable };
  }

  function renderCalendar(): void {
    monthLabelEl.textContent = monthLabel(viewYear, viewMonth);
    if (monthLoadingEl) monthLoadingEl.hidden = monthState !== 'loading';
    if (monthStatusEl) {
      const showRecovery = monthState === 'error';
      monthStatusEl.hidden = !showRecovery;
      monthStatusEl.textContent = showRecovery ? monthRecoveryMessage(monthErrorReason) : '';
    }
    const first = new Date(Date.UTC(viewYear, viewMonth, 1, 12));
    const daysInMonth = new Date(Date.UTC(viewYear, viewMonth + 1, 0, 12)).getUTCDate();
    const leading = first.getUTCDay();
    gridEl.innerHTML = '';
    for (let index = 0; index < leading; index += 1) {
      const blank = document.createElement('span');
      blank.className = 'booking-calendar__day booking-calendar__day--empty';
      blank.setAttribute('aria-hidden', 'true');
      gridEl.appendChild(blank);
    }
    for (let day = 1; day <= daysInMonth; day += 1) {
      const dateKey = `${viewYear}-${String(viewMonth + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      const button = document.createElement('button');
      const availability = dayAvailability(dateKey);
      const windowClass = (value: string) =>
        value.includes('+') ? 'is-open'
          : value.includes('x') ? 'is-full'
            : 'is-unknown';
      button.type = 'button';
      button.className = 'booking-calendar__day';
      button.dataset.date = dateKey;
      button.innerHTML = '<span class="booking-calendar__day-number">' + day + '</span><span class="booking-calendar__day-windows" aria-hidden="true"><span class="booking-calendar__window ' + windowClass(availability.morning) + '"></span><span class="booking-calendar__window ' + windowClass(availability.afternoon) + '"></span></span>';
      button.title = availability.title;
      const loading = availability.title === 'Checking live availability';
      button.setAttribute('aria-busy', String(loading));
      button.setAttribute(
        'aria-label',
        loading
          ? shortDateLabel(dateKey) + '. Availability is loading.'
          : shortDateLabel(dateKey) + '. Morning ' + availability.morning.replace('AM ', '').replace('+', 'available').replace('x', 'fully booked') + '. Afternoon ' + availability.afternoon.replace('PM ', '').replace('+', 'available').replace('x', 'fully booked') + '.',
      );
      button.setAttribute('aria-pressed', String(dateKey === selectedDate));
      const disabled = dateKey < today || dateKey > latest || availability.unavailable;
      if (disabled) {
        button.disabled = true;
        button.classList.add('is-disabled');
        if (availability.unavailable) button.classList.add('is-fully-booked');
        button.setAttribute('aria-disabled', 'true');
      }
      if (dateKey === selectedDate) button.classList.add('is-selected');
      if (dateKey === today) button.classList.add('is-today');
      button.addEventListener('click', () => {
        selectedDate = dateKey;
        selectedTime = null;
        selectedPeriod = null;
        renderCalendar();
        notify();
        void refreshTimes();
        hooks.onDateSelected?.(timesCard ?? periodEl ?? root);
      });
      gridEl.appendChild(button);
    }
    const showingCurrent = viewYear === Number(today.slice(0, 4)) && viewMonth === Number(today.slice(5, 7)) - 1;
    if (prevButton) prevButton.disabled = showingCurrent;
    if (nextButton) {
      const maxYear = Number(latest.slice(0, 4));
      const maxMonth = Number(latest.slice(5, 7)) - 1;
      nextButton.disabled = viewYear > maxYear || (viewYear === maxYear && viewMonth >= maxMonth);
    }
  }

  prevButton?.addEventListener('click', () => {
    viewMonth -= 1;
    if (viewMonth < 0) {
      viewMonth = 11;
      viewYear -= 1;
    }
    renderCalendar();
    void loadMonthAvailability(true);
  });
  nextButton?.addEventListener('click', () => {
    viewMonth += 1;
    if (viewMonth > 11) {
      viewMonth = 0;
      viewYear += 1;
    }
    renderCalendar();
    void loadMonthAvailability(true);
  });

  for (const button of periodButtons) {
    button.addEventListener('click', () => {
      const period = button.dataset.period as Period | undefined;
      if (!period || button.disabled) return;
      setPeriod(period);
    });
  }
  hourSelect?.addEventListener('change', () => {
    if (!selectedPeriod) return;
    populateMinutes();
  });
  minuteSelect?.addEventListener('change', () => {
    if (!selectedPeriod || !minuteSelect) return;
    if (!minuteSelect.value) {
      selectedMinutes = null;
      updateEmptyPickerState('Choose an hour and minute from the available options.');
      return;
    }
    const minutes = Number(minuteSelect.value);
    if (
      !Number.isFinite(minutes) ||
      !periodMinutes(selectedPeriod).includes(minutes)
    ) {
      selectedMinutes = null;
      updateEmptyPickerState('Choose an hour and minute from the available options.');
      return;
    }
    if (liveAvailability && !timeIsEnabled(minutes)) {
      selectedMinutes = null;
      updateEmptyPickerState(
        'That start time is no longer available. Choose another available time.',
      );
      return;
    }
    selectedMinutes = minutes;
    updateSelectedTime();
  });
  retryButton?.addEventListener('click', () => {
    if (retryButton) retryButton.hidden = true;
    void loadMonthAvailability(true);
    if (selectedDate) void refreshTimes();
  });
  timesRetryButton?.addEventListener('click', () => {
    if (timesRetryButton) timesRetryButton.hidden = true;
    void refreshTimes();
  });
  if (dateInput) {
    dateInput.min = today;
    dateInput.max = latest;
    const syncFromLegacyDate = () => {
      const value = dateInput.value.trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value < today || value > latest) return;
      if (value === selectedDate) return;
      selectedDate = value;
      selectedTime = null;
      selectedPeriod = null;
      renderCalendar();
      notify();
      void refreshTimes();
    };
    dateInput.addEventListener('change', syncFromLegacyDate);
    dateInput.addEventListener('input', syncFromLegacyDate);
  }

  renderCalendar();
  clearTimes();
  void loadMonthAvailability();

  return {
    setContext(next) {
      const changed =
        next.lat !== context.lat ||
        next.lng !== context.lng ||
        (next.zip ?? '') !== (context.zip ?? '');
      context = next;
      if (changed && selectedDate) void refreshTimes();
      if (changed) void loadMonthAvailability(true);
    },
    selection() {
      return selectedTime;
    },
    selectSlot(start, end, startLabel) {
      if (!selectedDate) return;
      const minutes = labelToMinutes(startLabel);
      if (minutes !== null) {
        selectedMinutes = minutes;
        selectedPeriod = minutes <= 8 * 60 + 30 ? 'first' : 'afternoon';
        populatePicker();
      }
      selectedTime = {
        date: selectedDate,
        timeLabel: startLabel,
        start,
        end,
        live: true,
      };
      setInputs();
      if (selectedLabel) {
        selectedLabel.textContent = `${shortDateLabel(selectedDate)} at ${startLabel}`;
      }
      setStatus('Preferred time updated. Send your request to continue.', 'success');
      notify();
    },
    async finalize(input) {
      if (!selectedDate) {
        return { status: 'none', message: 'Choose a preferred date to continue.', alternatives: [] };
      }
      if (!selectedTime) {
        return {
          status: 'preferred',
          message: 'Your preferred date is saved. We will confirm an available start time with you.',
          alternatives: [],
        };
      }
      if (!Number.isFinite(input.durationMinutes) || input.durationMinutes <= 0) {
        return {
          status: 'preferred',
          message: 'Your preferred time is saved. We will confirm the final schedule with you.',
          alternatives: [],
        };
      }
      try {
        const params = new URLSearchParams({
          date: selectedDate,
          durationMinutes: String(Math.round(input.durationMinutes)),
          ...(input.laborHours && input.laborHours > 0
            ? { laborHours: String(input.laborHours) }
            : {}),
          lat: String(input.destination.lat),
          lng: String(input.destination.lng),
        });
        const response = await fetch(`/api/availability?${params}`, {
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(10_000),
        });
        const data = (await response.json().catch(() => ({}))) as {
          ok?: boolean;
          enabled?: boolean;
          slots?: Slot[];
          reason?: string;
        };
        if (!response.ok || data.ok !== true || data.enabled !== true) {
          return {
            status: 'preferred',
            message:
              'Your preferred time is saved. Live staffing could not be confirmed right now, so our team will review and confirm the exact time with you. No payment will be collected for a pending request.',
            alternatives: [],
          };
        }
        const slots = data.slots ?? [];
        const exact = slots.find(
          (slot) =>
            (selectedTime?.start && slot.start === selectedTime.start) ||
            slot.startLabel === selectedTime?.timeLabel,
        );
        if (!exact) {
          return {
            status: 'alternatives',
            message:
              slots.length > 0
                ? 'That start time is no longer available with your final details. Choose one of these real alternatives, or send your request and we will help.'
                : 'Live staffing could not be confirmed for that date and time. You can send this preferred request for operational review; our team will confirm the exact time with you and no payment will be collected.',
            alternatives: slots.slice(0, 8),
          };
        }
        clearHoldInputs();
        const hold = await fetch('/api/booking-hold', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          signal: AbortSignal.timeout(15_000),
          body: JSON.stringify({
            date: selectedDate,
            start: exact.start,
            end: exact.end,
            durationMinutes: Math.round(
              (Date.parse(exact.end) - Date.parse(exact.start)) / 60_000,
            ),
            ...(input.laborHours && input.laborHours > 0
              ? { laborHours: input.laborHours }
              : {}),
            destination: input.destination,
            reference: input.reference,
            location: input.location,
            ...(context.zip ? { zip: context.zip } : {}),
          }),
        });
        const holdData = (await hold.json().catch(() => ({}))) as {
          ok?: boolean;
          holdId?: string;
          expiresAt?: string;
          staffingPending?: boolean;
          requiredCrewSize?: number;
          staffingNote?: string;
          error?: string;
        };
        if (!hold.ok || holdData.ok !== true || !holdData.holdId || !holdData.expiresAt) {
          if (holdData.error === 'demo_session_expired') {
            return {
              status: 'alternatives',
              message: 'Your demonstration session expired. Restart the demonstration from the admin workspace. No real booking or capacity was created.',
              alternatives: [],
            };
          }
          if (holdData.error === 'online_booking_unavailable') {
            return {
              status: 'alternatives',
              message: "We're unable to process this request online at this time. Please contact our team directly for assistance.",
              alternatives: [],
            };
          }
          return {
            status: 'alternatives',
            message:
              'That time could not be held. Please choose another available time, or send your request and we will help.',
            alternatives: slots.slice(0, 8).filter((slot) => slot.start !== exact.start),
          };
        }
        selectedTime = {
          ...selectedTime!,
          start: exact.start,
          end: exact.end,
          timeLabel: exact.startLabel,
          live: true,
          ...(holdData.staffingPending
            ? {
                staffingPending: true,
                ...(holdData.requiredCrewSize
                  ? { requiredCrewSize: holdData.requiredCrewSize }
                  : {}),
                ...(holdData.staffingNote ? { staffingNote: holdData.staffingNote } : {}),
              }
            : {}),
        };
        setInputs();
        const holdIdInput = document.createElement('input');
        holdIdInput.type = 'hidden';
        holdIdInput.name = 'booking_hold_id';
        holdIdInput.value = holdData.holdId;
        root.appendChild(holdIdInput);
        const expiryInput = document.createElement('input');
        expiryInput.type = 'hidden';
        expiryInput.name = 'booking_hold_expires_at';
        expiryInput.value = holdData.expiresAt;
        root.appendChild(expiryInput);
        setStatus('Time held temporarily. Send your request to continue.', 'success');
        return {
          status: 'held',
          message:
            'Your preferred time is temporarily held while you continue. Complete checkout to reserve when eligible, or send a pay-later request for review.',
          alternatives: [],
          ...(holdData.staffingPending
            ? {
                staffingPending: true,
                ...(holdData.requiredCrewSize
                  ? { requiredCrewSize: holdData.requiredCrewSize }
                  : {}),
                ...(holdData.staffingNote ? { staffingNote: holdData.staffingNote } : {}),
              }
            : {}),
        };
      } catch {
        return {
          status: 'preferred',
          message:
            'Your preferred time is saved. We could not reach the booking calendar, so our team will confirm the exact time with you.',
          alternatives: [],
        };
      }
    },
    reset() {
      selectedDate = '';
      selectedTime = null;
      selectedPeriod = null;
        availableSlots = [];
      liveAvailability = false;
      viewYear = Number(initialMonth.slice(0, 4));
      viewMonth = Number(initialMonth.slice(5, 7)) - 1;
      setInputs();
      renderCalendar();
      clearTimes();
    },
  };
}

