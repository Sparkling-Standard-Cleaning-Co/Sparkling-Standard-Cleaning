export {};

interface EmployeeActor {
  id: string;
  name: string;
  role: string;
}

interface LocationPayload {
  lat?: number;
  lng?: number;
  accuracy?: number;
  status: 'captured' | 'denied' | 'unavailable';
  deviceTime: string;
}

let csrf = '';
let actor: EmployeeActor | null = null;
let resetToken = '';
let inviteToken = '';
let mfaChallenge = '';
let currentJobs: Array<Record<string, unknown>> = [];

const gate = document.querySelector<HTMLElement>('[data-employee-gate]');
const app = document.querySelector<HTMLElement>('[data-employee-app]');
const gateStatus = document.querySelector<HTMLElement>('[data-employee-gate-status]');
const loginForm = document.querySelector<HTMLFormElement>('[data-employee-login]');
const forgotForm = document.querySelector<HTMLFormElement>('[data-employee-forgot]');
const forgotStatus = document.querySelector<HTMLElement>('[data-employee-forgot-status]');
const resetForm = document.querySelector<HTMLFormElement>('[data-employee-reset]');
const resetStatus = document.querySelector<HTMLElement>('[data-employee-reset-status]');
const mfaForm = document.querySelector<HTMLFormElement>('[data-employee-mfa]');
const inviteForm = document.querySelector<HTMLFormElement>('[data-employee-invite]');
const inviteStatus = document.querySelector<HTMLElement>('[data-employee-invite-status]');
const clockStatus = document.querySelector<HTMLElement>('[data-employee-clock-status]');
const jobsStatus = document.querySelector<HTMLElement>('[data-employee-jobs-status]');
const locationNote = document.querySelector<HTMLElement>('[data-employee-location-note]');

function esc(value: unknown): string {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function timeFormat(value: unknown, withZone = false): string {
  const date = new Date(String(value ?? ''));
  if (!Number.isFinite(date.getTime())) return '—';
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Chicago',
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    ...(withZone ? { timeZoneName: 'short' as const } : {}),
  }).format(date);
}

function shortTime(value: unknown): string {
  const date = new Date(String(value ?? ''));
  if (!Number.isFinite(date.getTime())) return '—';
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Chicago',
    hour: 'numeric',
    minute: '2-digit',
  }).format(date);
}

function setStatus(node: HTMLElement | null, message: string, state: 'info' | 'error' | 'success' = 'info'): void {
  if (!node) return;
  node.textContent = message;
  node.dataset.state = state;
}

function friendly(error: unknown): string {
  const code = error instanceof Error ? error.message : 'request_failed';
  const messages: Record<string, string> = {
    credentials_invalid: 'Email or password is incorrect.',
    rate_limited: 'Too many attempts. Wait a few minutes and try again.',
    mfa_invalid: 'That authenticator or recovery code is invalid.',
    reset_invalid: 'This reset link is invalid, expired or already used. Request a new one.',
    already_clocked_in: 'You are already clocked in.',
    not_clocked_in: 'You are not clocked in.',
    invalid_state: 'That action does not match your current clock state.',
    employee_profile_missing: 'Your account is not linked to a team-member profile yet. Ask the owner or manager.',
    employee_profile_inactive: 'Your employee profile is inactive. Ask the owner or manager.',
    job_not_assigned: 'That job is not assigned to you.',
    solo_rate_not_allowed: 'The solo rate applies only to a job assigned to one cleaner.',
    unauthorized: 'Your session expired. Sign in again.',
    csrf_failed: 'Your security token expired. Refresh and sign in again.',
    message_required: 'Describe the correction you need.',
    job_not_started: 'Start the job before marking it complete.',
    checklist_incomplete: 'Complete every checklist item before marking the job complete.',
    job_not_startable: 'This job cannot be started from its current status.',
    outside_service_window: 'Access is available only near the scheduled job time.',
    access_vault_key_unavailable: 'Secure access is not configured for this deployment.',
    access_entry_not_active: 'That access credential is no longer active.',
    reveal_token_invalid: 'The access reveal expired. Request a new one.',
    photo_too_large: 'That photo is too large. Use an image under 8 MB.',
    unsupported_photo_format: 'Use a JPEG, PNG or WebP photo. Convert HEIC/HEIF photos on the phone first.',
    photo_storage_not_configured: 'Photo storage is not configured for this deployment.',
  };
  return messages[code] ?? code.replaceAll('_', ' ');
}

async function apiForm<T>(path: string, form: FormData): Promise<T> {
  const headers = new Headers({ Accept: 'application/json' });
  if (csrf) headers.set('X-CSRF-Token', csrf);
  const response = await fetch(path, { method: 'POST', headers, body: form, credentials: 'same-origin' });
  const data = (await response.json().catch(() => ({}))) as T & { ok?: boolean; error?: string };
  if (!response.ok || data.ok === false) throw new Error(data.error || `HTTP ${response.status}`);
  return data;
}

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('Accept', 'application/json');
  if (init.body) headers.set('Content-Type', 'application/json');
  if (csrf && init.method && init.method !== 'GET') headers.set('X-CSRF-Token', csrf);
  const response = await fetch(path, { ...init, headers, credentials: 'same-origin' });
  const data = (await response.json().catch(() => ({}))) as T & { ok?: boolean; error?: string };
  if (!response.ok || data.ok === false) throw new Error(data.error || `HTTP ${response.status}`);
  return data;
}

function showGate(mode: 'login' | 'forgot' | 'reset' | 'mfa' | 'invite'): void {
  if (gate) gate.hidden = false;
  if (app) app.hidden = true;
  for (const [form, visible] of [
    [loginForm, mode === 'login'],
    [forgotForm, mode === 'forgot'],
    [resetForm, mode === 'reset'],
    [mfaForm, mode === 'mfa'],
    [inviteForm, mode === 'invite'],
  ] as Array<[HTMLFormElement | null, boolean]>) {
    if (form) form.hidden = !visible;
  }
  if (gateStatus) {
    gateStatus.textContent = {
      login: 'Sign in to see your schedule and timeclock.',
      forgot: 'Request a single-use password reset link.',
      reset: 'Choose a new password.',
      mfa: 'Enter your second factor.',
      invite: 'Create your employee account.',
    }[mode];
  }
}

async function loadAuth(): Promise<void> {
  const params = new URLSearchParams(window.location.search);
  resetToken = params.get('reset') ?? '';
  inviteToken = params.get('invite') ?? '';
  if (inviteToken) {
    window.history.replaceState({}, '', '/employee/');
    showGate('invite');
    return;
  }
  if (resetToken) {
    window.history.replaceState({}, '', '/employee/');
    showGate('reset');
    try {
      const check = await api<{ valid?: boolean }>('/api/admin/auth', {
        method: 'POST',
        body: JSON.stringify({ action: 'reset_check', token: resetToken }),
      });
      if (!check.valid) {
        resetToken = '';
        showGate('forgot');
        setStatus(forgotStatus, 'This reset link is invalid or expired. Request a new one.', 'error');
      }
    } catch {
      // Allow the attempt; the reset endpoint will reject an invalid token.
    }
    return;
  }
  try {
    const data = await api<{ setupRequired?: boolean; authenticated?: boolean; actor?: EmployeeActor; csrf?: string }>(
      '/api/admin/auth',
    );
    csrf = data.csrf ?? '';
    if (data.setupRequired) {
      showGate('login');
      if (gateStatus) gateStatus.textContent = 'Ask the owner to create your employee account.';
      return;
    }
    if (data.authenticated && data.actor) {
      actor = data.actor;
      await showApp();
      return;
    }
    showGate('login');
  } catch (error) {
    showGate('login');
    if (gateStatus) gateStatus.textContent = friendly(error);
  }
}

async function showApp(): Promise<void> {
  if (!actor) return;
  if (!['cleaner', 'manager', 'owner'].includes(actor.role)) {
    showGate('login');
    if (gateStatus) gateStatus.textContent = 'This portal is for cleaning staff accounts.';
    return;
  }
  if (gate) gate.hidden = true;
  if (app) app.hidden = false;
  const name = document.querySelector<HTMLElement>('[data-employee-name]');
  if (name) name.textContent = actor.name;
  await loadMe();
}

async function loadMe(): Promise<void> {
  try {
    const data = await api<Record<string, unknown>>('/api/employee/me');
    const profile = (data.profile ?? {}) as Record<string, unknown>;
    const clock = (data.clock ?? {}) as Record<string, unknown>;
    const today = (data.today ?? {}) as Record<string, unknown>;
    const week = (data.week ?? {}) as Record<string, unknown>;
    currentJobs = (data.jobs as Array<Record<string, unknown>>) ?? [];

    const state = String(clock.state ?? 'out');
    const stateEl = document.querySelector<HTMLElement>('[data-employee-clock-state]');
    if (stateEl) {
      stateEl.dataset.state = state;
      stateEl.textContent =
        state === 'work'
          ? 'Clocked in'
          : state === 'break'
            ? 'On break'
            : state === 'meal'
              ? 'On meal'
              : state === 'travel'
                ? 'Traveling'
                : 'Clocked out';
    }
    const since = document.querySelector<HTMLElement>('[data-employee-clock-time]');
    if (since) since.textContent = clock.since ? `Since ${shortTime(clock.since)}` : 'Ready when you are';
    const note = document.querySelector<HTMLElement>('[data-employee-clock-note]');
    if (note) {
      note.textContent =
        state === 'out'
          ? 'Clock in when you arrive at your assigned job.'
          : state === 'break'
            ? 'Short rest breaks are paid. End the break when you return to work.'
            : state === 'meal'
              ? 'Meal periods are unpaid unless you work through them; a manager can correct the timecard.'
              : state === 'travel'
                ? 'Compensable travel is running. End travel when you arrive.'
                : 'Your paid work time is running.';
    }
    document.querySelector<HTMLElement>('[data-employee-today]')!.textContent = String(today.workLabel ?? '0h 00m');
    document.querySelector<HTMLElement>('[data-employee-week]')!.textContent = String(week.workLabel ?? '0h 00m');
    document.querySelector<HTMLElement>('[data-employee-overtime]')!.textContent = String(week.overtimeLabel ?? '0h 00m');
    document.querySelector<HTMLElement>('[data-employee-gross]')!.textContent = String(week.grossLabel ?? '$0.00');

    for (const button of document.querySelectorAll<HTMLButtonElement>('[data-employee-action]')) {
      const action = button.dataset.employeeAction ?? '';
      button.disabled =
        state === 'out'
          ? action !== 'clock_in'
          : action === 'clock_in'
            ? true
            : action === 'start_break' || action === 'start_meal' || action === 'start_travel'
              ? state !== 'work'
              : action === 'end_break'
                ? state !== 'break'
                : action === 'end_meal'
                  ? state !== 'meal'
                  : action === 'end_travel'
                    ? state !== 'travel'
                    : false;
    }
    const rate = String(profile.defaultRateType ?? 'regular');
    const rateSelect = document.querySelector<HTMLSelectElement>('[data-employee-rate]');
    if (rateSelect) rateSelect.value = rate;
    renderJobOptions(state);
    renderJobs();
    await loadTime();
    await loadEmployeeDocuments();
    await loadSelfService().catch(() => undefined);
  } catch (error) {
    if (String((error as Error).message) === 'employee_profile_missing' || String((error as Error).message) === 'employee_profile_inactive') {
      if (gate) gate.hidden = false;
      if (app) app.hidden = true;
      if (gateStatus) gateStatus.textContent = friendly(error);
      return;
    }
    setStatus(clockStatus, friendly(error), 'error');
  }
}

function renderJobOptions(state: string): void {
  const select = document.querySelector<HTMLSelectElement>('[data-employee-job]');
  if (!select) return;
  const current = select.value;
  select.innerHTML = '<option value="">No specific job</option>';
  for (const job of currentJobs) {
    const option = document.createElement('option');
    option.value = String(job.id);
    option.textContent = `${shortTime(job.startAt)} · ${String(job.service ?? 'Cleaning')} · ${String(job.address ?? '')}`;
    select.append(option);
  }
  if (current) select.value = current;
  const rate = document.querySelector<HTMLSelectElement>('[data-employee-rate]');
  const solo = rate?.querySelector<HTMLOptionElement>('option[value="solo"]');
  const selected = currentJobs.find((job) => job.id === select.value);
  const crew = Number(selected?.crewSize) || 1;
  const crewNames = Array.isArray(selected?.crew) ? (selected.crew as unknown[]).length : 1;
  if (solo) solo.disabled = state !== 'out' || !selected || crew !== 1 || crewNames > 1;
}

function renderJobs(): void {
  const target = document.querySelector<HTMLElement>('[data-employee-jobs]');
  if (!target) return;
  if (currentJobs.length === 0) {
    target.innerHTML = '<p class="employee-muted">No assigned jobs today or tomorrow.</p>';
    return;
  }
  target.innerHTML = currentJobs
    .map((job) => {
      const checklist = (job.checklist as Record<string, unknown> | null) ?? null;
      const items = (checklist?.items as Array<Record<string, unknown>>) ?? [];
      const issues = Array.isArray(job.issues) ? (job.issues as Array<Record<string, unknown>>) : [];
      const progress = job.progress && typeof job.progress === 'object' ? (job.progress as Record<string, unknown>) : null;
      const media = Array.isArray(job.media) ? (job.media as Array<Record<string, unknown>>) : [];
      const vault = Array.isArray(job.accessVault) ? (job.accessVault as Array<Record<string, unknown>>) : [];
      const jobStatus = String(job.status ?? 'confirmed');
      const progressStatus = String(progress?.status ?? '');
      const completed = progressStatus === 'completed' || jobStatus === 'completed';
      const started = progressStatus === 'in_progress';
      const canStart = !progress && !['completed', 'cancelled', 'no_show'].includes(jobStatus);
      const canComplete = started && !completed;
      return `<div class="employee-job" data-employee-job="${esc(job.id)}">
        <p class="employee-job__time">${esc(timeFormat(job.startAt))} – ${esc(shortTime(job.endAt))}</p>
        <p class="employee-job__address">${esc(job.address || 'Address not recorded')}</p>
        <p class="employee-job__meta">${esc(job.service ?? 'Cleaning')}${job.durationMinutes ? ` · ${esc(job.durationMinutes)} minutes` : ''} · ${esc(completed ? 'Completed' : started ? 'In progress' : jobStatus)}</p>
        ${job.customerFirstName ? `<p class="employee-job__meta">Customer: ${esc(job.customerFirstName)}</p>` : ''}
        ${Array.isArray(job.crew) && (job.crew as unknown[]).length ? `<p class="employee-job__crew">Crew: ${(job.crew as unknown[]).map(esc).join(', ')}</p>` : ''}
        ${job.instructions ? `<p class="employee-job__notes">${esc(job.instructions)}</p>` : ''}
        <div class="employee-job__status-actions">
          ${canStart ? `<button class="btn btn--primary btn--small" type="button" data-employee-job-action="start_job" data-appointment-id="${esc(job.id)}">Start job</button>` : ''}
          ${canComplete ? `<button class="btn btn--success btn--small" type="button" data-employee-job-action="complete_job" data-appointment-id="${esc(job.id)}">Complete job</button>` : ''}
          ${completed ? `<span class="employee-badge employee-badge--done">Field work complete · ready for office review</span>` : started ? '<span class="employee-badge">In progress</span>' : ''}
        </div>
        ${progress?.completionNote ? `<p class="employee-job__meta">Completion note: ${esc(progress.completionNote)}</p>` : ''}
        ${items.length ? `<ul class="employee-checklist">${items.map((item) => `<li><label><input type="checkbox" data-employee-checklist-item="${esc(item.id)}"${item.completed ? ' checked' : ''} /> <span>${esc(item.label)}</span></label></li>`).join('')}</ul>` : ''}
        ${checklist && items.length ? `<p class="employee-muted">Checklist status: ${esc(String(checklist.status ?? 'pending').replaceAll('_', ' '))}</p>` : ''}
        ${vault.length ? `<details class="employee-vault"><summary>Secure access credentials (${vault.length})</summary><p class="employee-muted">Reveals are limited to your assigned job window and are recorded in the audit log.</p>${vault.map((entry) => `<div class="employee-vault__entry"><p><strong>${esc(String(entry.label || 'Access credential'))}</strong> <span class="employee-muted">${esc(String(entry.accessMethod ?? '').replaceAll('_', ' '))}${entry.expiresAt ? ` · expires ${esc(timeFormat(entry.expiresAt))}` : ''}</span></p><button class="btn btn--secondary btn--small" type="button" data-employee-access-reveal data-appointment-id="${esc(job.id)}" data-vault-id="${esc(entry.id)}">Reveal for this job</button><div class="employee-vault__secret" data-employee-access-secret="${esc(entry.id)}" hidden></div></div>`).join('')}</details>` : ''}
        <details class="employee-photo">
          <summary>Before / after photos${media.length ? ` (${media.length})` : ''}</summary>
          <form class="employee-form" data-employee-photo-form data-appointment-id="${esc(job.id)}">
            <label>Photo type
              <select name="phase">
                <option value="before">Before cleaning</option>
                <option value="after">After cleaning</option>
              </select>
            </label>
            <label>Photo <input type="file" name="photo" accept="image/jpeg,image/png,image/webp" capture="environment" required /></label>
            <label>Caption (optional) <input name="caption" maxlength="200" placeholder="Kitchen after cleaning" /></label>
            <button class="btn btn--secondary btn--small" type="submit">Upload photo</button>
          </form>
          ${media.length ? `<ul class="employee-photo-list">${media.map((item) => `<li><strong>${esc(String(item.kind ?? 'photo'))}</strong>${item.caption ? ` · ${esc(String(item.caption))}` : ''} <span class="employee-muted">${esc(timeFormat(item.createdAt))}</span></li>`).join('')}</ul>` : ''}
        </details>
        ${issues.length ? `<div class="employee-job__issues"><p class="employee-muted">Reported issues</p>${issues.map((issue) => `<p class="employee-job__meta"><strong>${esc(String(issue.category ?? 'general').replaceAll('_', ' '))}</strong> · ${esc(String(issue.status ?? 'open'))}: ${esc(issue.description)}</p>`).join('')}</div>` : ''}
        <details class="employee-issue"><summary>Report an issue</summary>
          <form class="employee-form" data-employee-issue-form data-appointment-id="${esc(job.id)}">
            <label>Type
              <select name="category">
                <option value="access">Access problem</option>
                <option value="safety">Safety concern</option>
                <option value="damage">Damage or pre-existing condition</option>
                <option value="supply">Missing supplies or equipment</option>
                <option value="scope">Scope differs from request</option>
                <option value="general">Other</option>
              </select>
            </label>
            <label>Describe the issue <textarea name="description" rows="2" minlength="5" maxlength="2000" required></textarea></label>
            <button class="btn btn--secondary btn--small" type="submit">Send issue report</button>
          </form>
        </details>
      </div>`;
    })
    .join('');
}

document.addEventListener('click', (event) => {
  const jobAction = (event.target as HTMLElement).closest<HTMLElement>('[data-employee-job-action]');
  if (jobAction) {
    const action = jobAction.dataset.employeeJobAction ?? '';
    const appointmentId = jobAction.dataset.appointmentId ?? '';
    if (!appointmentId) return;
    if (action === 'complete_job') {
      const confirmed = window.confirm('Mark this job complete? The office will review it and prepare the invoice if needed. Complete all checklist items first.');
      if (!confirmed) return;
    }
    jobAction.setAttribute('disabled', 'true');
    setStatus(jobsStatus, action === 'start_job' ? 'Starting job…' : 'Completing job…', 'info');
    void api('/api/employee/jobs', {
      method: 'POST',
      body: JSON.stringify({ action, appointmentId }),
    })
      .then(async () => {
        await loadMe();
        setStatus(
          jobsStatus,
          action === 'start_job'
            ? 'Job started. The office can see it is in progress.'
            : 'Job marked complete. The office will review the job file and invoice readiness.',
          'success',
        );
      })
      .catch((error) => {
        jobAction.removeAttribute('disabled');
        setStatus(jobsStatus, friendly(error), 'error');
      });
    return;
  }
  const revealButton = (event.target as HTMLElement).closest<HTMLElement>('[data-employee-access-reveal]');
  if (revealButton) {
    const appointmentId = revealButton.dataset.appointmentId ?? '';
    const vaultId = revealButton.dataset.vaultId ?? '';
    if (!appointmentId || !vaultId) return;
    revealButton.setAttribute('disabled', 'true');
    setStatus(jobsStatus, 'Requesting a time-limited access reveal…', 'info');
    void api<{ token: string }>('/api/employee/jobs', {
      method: 'POST',
      body: JSON.stringify({ action: 'request_access_reveal', appointmentId, vaultId }),
    })
      .then((grant) =>
        api<{ secret: string; accessMethod: string; label: string }>('/api/employee/jobs', {
          method: 'POST',
          body: JSON.stringify({ action: 'reveal_access', appointmentId, token: grant.token }),
        }),
      )
      .then((result) => {
        revealButton.removeAttribute('disabled');
        const target = document.querySelector<HTMLElement>(`[data-employee-access-secret="${CSS.escape(vaultId)}"]`);
        if (target) {
          target.hidden = false;
          target.innerHTML = `<p><strong>${esc(result.label || result.accessMethod)}</strong></p><p class="employee-vault__value">${esc(result.secret)}</p><p class="employee-muted">Hidden automatically in 60 seconds. This reveal was recorded in the audit log.</p>`;
          window.setTimeout(() => {
            target.hidden = true;
            target.innerHTML = '';
          }, 60_000);
        }
        setStatus(jobsStatus, 'Access credential revealed for this job window.', 'success');
      })
      .catch((error) => {
        revealButton.removeAttribute('disabled');
        setStatus(jobsStatus, friendly(error), 'error');
      });
  }
});

document.addEventListener('submit', (event) => {
  const photoForm = (event.target as HTMLElement).closest<HTMLFormElement>('[data-employee-photo-form]');
  if (!photoForm) return;
  event.preventDefault();
  const appointmentId = photoForm.dataset.appointmentId ?? '';
  const formData = new FormData(photoForm);
  const photo = formData.get('photo');
  if (!appointmentId || !(photo instanceof File) || photo.size === 0) {
    setStatus(jobsStatus, 'Choose a photo to upload.', 'error');
    return;
  }
  const button = photoForm.querySelector<HTMLButtonElement>('button[type="submit"]');
  if (button) button.disabled = true;
  setStatus(jobsStatus, 'Uploading photo…', 'info');
  const payload = new FormData();
  payload.set('appointmentId', appointmentId);
  payload.set('phase', String(formData.get('phase') ?? 'before'));
  payload.set('caption', String(formData.get('caption') ?? ''));
  payload.set('photo', photo);
  void apiForm('/api/employee/job-photo', payload)
    .then(async () => {
      await loadMe();
      setStatus(jobsStatus, 'Photo uploaded to the job file. Metadata was removed.', 'success');
    })
    .catch((error) => {
      if (button) button.removeAttribute('disabled');
      setStatus(jobsStatus, friendly(error), 'error');
    });
});

async function loadEmployeeDocuments(): Promise<void> {
  const card = document.querySelector<HTMLElement>('[data-employee-documents-card]');
  if (!card) return;
  try {
    const data = await api<{
      required?: boolean;
      satisfied?: boolean;
      signingUrl?: string;
      missing?: Array<{ title?: string }>;
    }>('/api/employee/documents');
    const link = card.querySelector<HTMLAnchorElement>('[data-employee-documents-link]');
    const status = card.querySelector<HTMLElement>('[data-employee-documents]');
    if (!data.required || data.satisfied) {
      card.hidden = true;
      return;
    }
    card.hidden = false;
    if (status) {
      status.textContent = data.missing?.length
        ? `Required: ${data.missing.map((item) => item.title).filter(Boolean).join(', ')}`
        : 'Required onboarding documents are waiting for your signature.';
    }
    if (link) {
      link.hidden = !data.signingUrl;
      if (data.signingUrl) link.href = data.signingUrl;
    }
  } catch {
    card.hidden = true;
  }
}

async function loadTime(): Promise<void> {
  try {
    const data = await api<Record<string, unknown>>('/api/employee/time');
    const target = document.querySelector<HTMLElement>('[data-employee-time]');
    const intervals = (data.intervals as Array<Record<string, unknown>>) ?? [];
    const options = document.querySelector<HTMLSelectElement>('[data-employee-interval-options]');
    if (target) {
      target.innerHTML = intervals.length
        ? `<div class="employee-table">${intervals
            .map(
              (interval) =>
                `<p class="employee-muted">${esc(timeFormat(interval.started_at))} – ${esc(interval.ended_at ? shortTime(interval.ended_at) : 'open')} · ${esc(interval.kind)}${interval.status === 'corrected' ? ' · corrected' : ''}</p>`,
            )
            .join('')}</div>`
        : '<p class="employee-muted">No time recorded this week yet.</p>';
    }
    if (options) {
      options.innerHTML = '<option value="">General correction</option>';
      for (const interval of intervals) {
        const option = document.createElement('option');
        option.value = String(interval.id);
        option.textContent = `${timeFormat(interval.started_at)} · ${String(interval.kind)}`;
        options.append(option);
      }
    }
  } catch {
    // Time history is secondary; the clock still works.
  }
}

function locationPayload(): Promise<LocationPayload> {
  const deviceTime = new Date().toISOString();
  if (!('geolocation' in navigator)) return Promise.resolve({ status: 'unavailable', deviceTime });
  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      (position) =>
        resolve({
          lat: position.coords.latitude,
          lng: position.coords.longitude,
          accuracy: position.coords.accuracy,
          status: 'captured',
          deviceTime,
        }),
      (error) => resolve({ status: error.code === 1 || error.code === error.PERMISSION_DENIED ? 'denied' : 'unavailable', deviceTime }),
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 0 },
    );
  });
}

async function clock(action: string): Promise<void> {
  setStatus(clockStatus, 'Recording…');
  const location = await locationPayload();
  if (locationNote) {
    locationNote.hidden = location.status !== 'denied';
    locationNote.textContent =
      location.status === 'denied'
        ? 'Location permission was denied. Your time is still recorded; a manager may review the event.'
        : '';
  }
  const job = document.querySelector<HTMLSelectElement>('[data-employee-job]')?.value ?? '';
  const rate = document.querySelector<HTMLSelectElement>('[data-employee-rate]')?.value ?? 'regular';
  try {
    await api('/api/employee/clock', {
      method: 'POST',
      body: JSON.stringify({ action, appointmentId: job || undefined, rateType: rate, location }),
    });
    setStatus(clockStatus, action === 'clock_in' ? 'Clocked in.' : 'Time recorded.', 'success');
    await loadMe();
  } catch (error) {
    setStatus(clockStatus, friendly(error), 'error');
  }
}

loginForm?.addEventListener('submit', async (event) => {
  event.preventDefault();
  setStatus(gateStatus as HTMLElement, '');
  const data = new FormData(loginForm);
  try {
    const result = await api<{ actor?: EmployeeActor; csrf?: string; mfaRequired?: boolean; challengeToken?: string }>(
      '/api/admin/auth',
      {
        method: 'POST',
        body: JSON.stringify({ action: 'login', email: data.get('email'), password: data.get('password') }),
      },
    );
    if (result.mfaRequired && result.challengeToken) {
      mfaChallenge = result.challengeToken;
      showGate('mfa');
      return;
    }
    csrf = result.csrf ?? '';
    actor = result.actor ?? null;
    await showApp();
  } catch (error) {
    setStatus(gateStatus as HTMLElement, friendly(error), 'error');
  }
});

mfaForm?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const data = new FormData(mfaForm);
  try {
    const result = await api<{ actor?: EmployeeActor; csrf?: string }>('/api/admin/auth', {
      method: 'POST',
      body: JSON.stringify({
        action: 'mfa_verify',
        challengeToken: mfaChallenge,
        code: data.get('code'),
        recoveryCode: data.get('recoveryCode'),
      }),
    });
    csrf = result.csrf ?? '';
    actor = result.actor ?? null;
    await showApp();
  } catch (error) {
    setStatus(gateStatus as HTMLElement, friendly(error), 'error');
  }
});

document.querySelector<HTMLButtonElement>('[data-employee-show-forgot]')?.addEventListener('click', () => {
  showGate('forgot');
  const email = loginForm?.querySelector<HTMLInputElement>('input[name="email"]')?.value;
  const target = forgotForm?.querySelector<HTMLInputElement>('input[name="email"]');
  if (target && email) target.value = email;
});
document.querySelector<HTMLButtonElement>('[data-employee-back]')?.addEventListener('click', () => showGate('login'));

forgotForm?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const data = new FormData(forgotForm);
  setStatus(forgotStatus, 'Sending…');
  try {
    const result = await api<{ message?: string }>('/api/admin/auth', {
      method: 'POST',
      body: JSON.stringify({ action: 'request_reset', email: data.get('email') }),
    });
    setStatus(forgotStatus, result.message ?? 'If the address is registered, a reset link is on its way.', 'success');
    forgotForm.reset();
  } catch (error) {
    setStatus(forgotStatus, friendly(error), 'error');
  }
});

inviteForm?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const data = new FormData(inviteForm);
  const password = String(data.get('password') ?? '');
  if (password !== String(data.get('confirmPassword') ?? '')) {
    setStatus(inviteStatus, 'The two passwords do not match.', 'error');
    return;
  }
  if (password.length < 8 || !/[^A-Za-z0-9\s]/.test(password)) {
    setStatus(inviteStatus, 'Use at least 8 characters, including one special character.', 'error');
    return;
  }
  try {
    const result = await api<{ actor?: EmployeeActor; csrf?: string }>('/api/admin/auth', {
      method: 'POST',
      body: JSON.stringify({ action: 'accept_invite', token: inviteToken, name: data.get('name'), password }),
    });
    inviteToken = '';
    csrf = result.csrf ?? '';
    actor = result.actor ?? null;
    await showApp();
  } catch (error) {
    setStatus(inviteStatus, friendly(error), 'error');
  }
});

resetForm?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const data = new FormData(resetForm);
  const password = String(data.get('password') ?? '');
  if (password !== String(data.get('confirmPassword') ?? '')) {
    setStatus(resetStatus, 'The two passwords do not match.', 'error');
    return;
  }
  try {
    await api('/api/admin/auth', {
      method: 'POST',
      body: JSON.stringify({ action: 'reset_password', token: resetToken, password }),
    });
    resetToken = '';
    showGate('login');
    setStatus(gateStatus as HTMLElement, 'Password updated. Sign in with your new password.', 'success');
  } catch (error) {
    setStatus(resetStatus, friendly(error), 'error');
  }
});

for (const button of document.querySelectorAll<HTMLButtonElement>('[data-employee-action]')) {
  button.addEventListener('click', () => void clock(button.dataset.employeeAction ?? ''));
}

document.querySelector<HTMLSelectElement>('[data-employee-job]')?.addEventListener('change', () => {
  const state = document.querySelector<HTMLElement>('[data-employee-clock-state]')?.dataset.state ?? 'out';
  renderJobOptions(state);
});

document.querySelector<HTMLFormElement>('[data-employee-correction]')?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const data = new FormData(event.currentTarget as HTMLFormElement);
  const status = document.querySelector<HTMLElement>('[data-employee-correction-status]');
  setStatus(status, 'Sending…');
  try {
    await api('/api/employee/correction', {
      method: 'POST',
      body: JSON.stringify({ intervalId: data.get('intervalId'), message: data.get('message') }),
    });
    setStatus(status, 'Correction request sent for review.', 'success');
    (event.currentTarget as HTMLFormElement).reset();
  } catch (error) {
    setStatus(status, friendly(error), 'error');
  }
});

document.addEventListener('change', (event) => {
  const box = (event.target as HTMLElement).closest<HTMLInputElement>('[data-employee-checklist-item]');
  if (!box) return;
  const itemId = box.dataset.employeeChecklistItem ?? '';
  if (!itemId) return;
  const desired = box.checked;
  box.disabled = true;
  void api('/api/employee/jobs', {
    method: 'POST',
    body: JSON.stringify({ action: 'toggle_checklist_item', itemId }),
  })
    .then(async () => {
      setStatus(jobsStatus, 'Checklist updated.', 'success');
      await loadMe();
    })
    .catch((error) => {
      box.checked = !desired;
      box.disabled = false;
      setStatus(jobsStatus, friendly(error), 'error');
    });
});

document.addEventListener('submit', (event) => {
  const form = (event.target as HTMLElement).closest<HTMLFormElement>('[data-employee-issue-form]');
  if (!form) return;
  event.preventDefault();
  const appointmentId = form.dataset.appointmentId ?? '';
  const data = new FormData(form);
  const button = form.querySelector<HTMLButtonElement>('button[type="submit"]');
  if (button) button.disabled = true;
  void api('/api/employee/jobs', {
    method: 'POST',
    body: JSON.stringify({
      action: 'report_issue',
      appointmentId,
      category: data.get('category'),
      description: data.get('description'),
    }),
  })
    .then(async () => {
      await loadMe();
      setStatus(jobsStatus, 'Issue reported to the office.', 'success');
    })
    .catch((error) => {
      if (button) button.disabled = false;
      setStatus(jobsStatus, friendly(error), 'error');
    });
});

document.querySelector<HTMLButtonElement>('[data-employee-logout]')?.addEventListener('click', async () => {
  try {
    await api('/api/admin/auth', { method: 'POST', body: JSON.stringify({ action: 'logout' }) });
  } finally {
    csrf = '';
    actor = null;
    showGate('login');
  }
});

interface SelfServiceData {
  training?: Array<Record<string, unknown>>;
  earnings?: Array<Record<string, unknown>>;
  timeOff?: Array<Record<string, unknown>>;
  shifts?: Array<Record<string, unknown>>;
}

let selfService: SelfServiceData = {};

async function loadSelfService(): Promise<void> {
  selfService = await api<SelfServiceData>('/api/employee/requests');
  const training = document.querySelector<HTMLElement>('[data-employee-training]');
  if (training) {
    const rows = selfService.training ?? [];
    training.innerHTML = rows.length
      ? rows
          .map(
            (entry) => `<div class="employee-record">
              <p><strong>${esc(entry.title)}</strong> · ${esc(entry.category)} · v${esc(entry.version)}</p>
              <p class="employee-muted">${esc(entry.status === 'completed' ? 'Completed' : 'Assigned')}${entry.completed_at ? ` ${esc(timeFormat(entry.completed_at))}` : ''}</p>
              ${entry.content_text ? `<details><summary>Read the procedure</summary><p>${esc(entry.content_text).replaceAll('\n', '<br>')}</p></details>` : ''}
              ${entry.status === 'completed' ? '' : `<button class="btn btn--secondary btn--small" type="button" data-employee-training-complete="${esc(entry.id)}">Mark complete</button>`}
            </div>`,
          )
          .join('')
      : '<p class="employee-muted">No training assigned.</p>';
  }
  const shifts = document.querySelector<HTMLElement>('[data-employee-shifts]');
  if (shifts) {
    const rows = selfService.shifts ?? [];
    shifts.innerHTML = rows.length
      ? rows
          .map(
            (entry) => `<div class="employee-record"><p><strong>${esc(entry.work_date)} ${esc(entry.start_time)}–${esc(entry.end_time)}</strong></p><p class="employee-muted">${Number(entry.available) === 1 ? 'Available' : 'Unavailable'}${entry.note ? ` · ${esc(entry.note)}` : ''}</p></div>`,
          )
          .join('')
      : '<p class="employee-muted">No published shift changes.</p>';
  }
  const earnings = document.querySelector<HTMLElement>('[data-employee-earnings]');
  if (earnings) {
    const rows = selfService.earnings ?? [];
    earnings.innerHTML = rows.length
      ? `<div class="employee-table-scroll"><table class="employee-table"><thead><tr><th>Period</th><th>Regular</th><th>Overtime</th><th>Gross</th></tr></thead><tbody>${rows.map((entry) => `<tr><td>${esc(entry.period_start)} – ${esc(entry.period_end)}</td><td>${(Number(entry.regular_minutes ?? 0) / 60).toFixed(2)} h</td><td>${(Number(entry.overtime_minutes ?? 0) / 60).toFixed(2)} h</td><td>$${(Number(entry.gross_cents ?? 0) / 100).toFixed(2)}</td></tr>`).join('')}</tbody></table></div>`
      : '<p class="employee-muted">No approved payroll periods yet.</p>';
  }
  const timeOff = document.querySelector<HTMLElement>('[data-employee-timeoff]');
  if (timeOff) {
    const rows = selfService.timeOff ?? [];
    timeOff.innerHTML = rows.length
      ? `<div class="employee-table-scroll"><table class="employee-table"><thead><tr><th>Dates</th><th>Status</th><th></th></tr></thead><tbody>${rows.map((entry) => `<tr><td>${esc(timeFormat(entry.start_at))} – ${esc(timeFormat(entry.end_at))}</td><td>${esc(entry.status)}</td><td>${entry.status === 'pending' ? `<button class="btn btn--ghost btn--small" type="button" data-employee-timeoff-cancel="${esc(entry.id)}">Cancel</button>` : ''}</td></tr>`).join('')}</tbody></table></div>`
      : '<p class="employee-muted">No time-off requests.</p>';
  }
}

document.addEventListener('click', (event) => {
  const training = (event.target as HTMLElement).closest<HTMLElement>('[data-employee-training-complete]');
  if (training) {
    void api('/api/employee/requests', {
      method: 'POST',
      body: JSON.stringify({ action: 'complete_training', assignmentId: training.dataset.employeeTrainingComplete }),
    })
      .then(() => loadSelfService())
      .catch((error) => setStatus(clockStatus, friendly(error), 'error'));
    return;
  }
  const cancel = (event.target as HTMLElement).closest<HTMLElement>('[data-employee-timeoff-cancel]');
  if (cancel) {
    void api('/api/employee/requests', {
      method: 'POST',
      body: JSON.stringify({ action: 'cancel_time_off', id: cancel.dataset.employeeTimeoffCancel }),
    })
      .then(() => loadSelfService())
      .catch((error) => setStatus(clockStatus, friendly(error), 'error'));
  }
});

document.querySelector<HTMLFormElement>('[data-employee-timeoff-form]')?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget as HTMLFormElement;
  const data = new FormData(form);
  const status = document.querySelector<HTMLElement>('[data-employee-timeoff-status]');
  try {
    await api('/api/employee/requests', {
      method: 'POST',
      body: JSON.stringify({
        action: 'request_time_off',
        startAt: new Date(String(data.get('startAt'))).toISOString(),
        endAt: new Date(String(data.get('endAt'))).toISOString(),
        reason: data.get('reason'),
      }),
    });
    setStatus(status, 'Time-off request sent for review.', 'success');
    form.reset();
    await loadSelfService();
  } catch (error) {
    setStatus(status, friendly(error), 'error');
  }
});

void loadAuth();
