(() => {
interface PortalCustomer {
  id: string;
  first_name: string;
  last_name: string;
  company_name: string;
  branch_name?: string;
  marketing_consent?: number;
  do_not_contact?: number;
}

interface PortalInvoice {
  id: string;
  number: string;
  status: string;
  total_cents: number;
  balance_cents: number;
  due_date: string;
  payment_url?: string | null;
}

interface PortalAppointment {
  id: string;
  reference: string;
  status: string;
  start_at: string;
  end_at: string;
  duration_minutes: number;
}

interface PortalRecurring {
  id: string;
  frequency: string;
  status: string;
  next_visit_date: string;
  ongoing_price_cents: number;
}

interface PortalSignature {
  id: string;
  title: string;
  status: string;
  signed_at: string;
  downloadable: boolean;
}

interface PortalExecuted {
  id: string;
  bundle_code: string;
  packet_name: string;
  executed_at: string;
  executed_sha256: string;
}

interface PortalRequest {
  id: string;
  kind: string;
  status: string;
  message?: string;
  details?: Record<string, unknown>;
  created_at: string;
  resolved_at?: string | null;
  customer_visible_resolution?: string;
}

interface PortalPayment {
  id: string;
  invoice_id?: string | null;
  amount_cents: number;
  status: string;
  received_at?: string | null;
  created_at?: string | null;
}

interface PortalSavedCard {
  id: string;
  brand: string;
  last4: string;
  expMonth?: number | null;
  expYear?: number | null;
  isDefault?: boolean;
}

interface PortalPaymentSetup {
  savedCards?: PortalSavedCard[];
  authorizations?: Array<Record<string, unknown>>;
  automaticPayments?: Record<string, unknown> | null;
  savedCardEnrollmentEnabled?: boolean;
  automaticCollectionGatesReady?: boolean;
}

interface PortalEstimate {
  id: string;
  quote_reference: string;
  status: string;
  total_cents: number;
  created_at: string;
}

interface PortalBookingRequest {
  id: string;
  quote_reference: string;
  status: string;
  requested_date: string;
  start_at: string;
  created_at: string;
}

interface PortalSessionRow {
  id: string;
  created_at: string;
  last_seen_at: string | null;
  expires_at: string;
  device_label?: string | null;
  current?: number;
}

interface PortalSnapshot {
  customer?: PortalCustomer;
  contacts?: Array<{ kind: string; value: string; is_primary: number }>;
  properties?: Array<{ id: string; label: string; line1: string; line2: string; city: string; state: string; postal_code: string }>;
  appointments?: PortalAppointment[];
  recurring?: PortalRecurring[];
  invoices?: PortalInvoice[];
  payments?: PortalPayment[];
  paymentSetup?: PortalPaymentSetup;
  documents?: { executed?: PortalExecuted[]; signatures?: PortalSignature[] };
  requests?: PortalRequest[];
  estimates?: PortalEstimate[];
  bookingRequests?: PortalBookingRequest[];
  sessions?: PortalSessionRow[];
  billingPortalEnabled?: boolean;
  csrf?: string;
}

const loading = document.querySelector<HTMLElement>('[data-portal-loading]');
const login = document.querySelector<HTMLElement>('[data-portal-login]');
const dashboard = document.querySelector<HTMLElement>('[data-portal-dashboard]');
const errorEl = document.querySelector<HTMLElement>('[data-portal-error]');
let csrf = '';

function esc(value: unknown): string {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function money(cents: unknown): string {
  const amount = Number(cents);
  if (!Number.isFinite(amount)) return '-';
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(amount / 100);
}

function date(value: unknown): string {
  const parsed = new Date(String(value ?? ''));
  return Number.isFinite(parsed.getTime())
    ? parsed.toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })
    : '-';
}

function title(value: unknown): string {
  return String(value ?? '').replaceAll('_', ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function setError(message = ''): void {
  if (errorEl) errorEl.textContent = message;
}

function setActionStatus(message = ''): void {
  const status = document.querySelector<HTMLElement>('[data-portal-action-status]');
  if (status) status.textContent = message;
}

function showLogin(): void {
  if (loading) loading.hidden = true;
  if (login) login.hidden = false;
  if (dashboard) dashboard.hidden = true;
}

function showDashboard(): void {
  if (loading) loading.hidden = true;
  if (login) login.hidden = true;
  if (dashboard) dashboard.hidden = false;
}

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('Accept', 'application/json');
  if (init.body) headers.set('Content-Type', 'application/json');
  if (csrf && init.method === 'POST') headers.set('X-Portal-CSRF', csrf);
  const response = await fetch(path, { ...init, headers, credentials: 'same-origin' });
  const data = (await response.json().catch(() => ({}))) as T & { ok?: boolean; error?: string; message?: string };
  if (!response.ok || data.ok === false) throw new Error(data.message || data.error || `HTTP ${response.status}`);
  return data;
}

function empty(target: string, message: string): void {
  const element = document.querySelector<HTMLElement>(target);
  if (element) element.innerHTML = `<p class="admin-muted">${esc(message)}</p>`;
}

function renderPortalPaymentSetup(setup: PortalPaymentSetup | undefined): void {
  const target = document.querySelector<HTMLElement>('[data-portal-payments]');
  if (!target) return;
  if (!setup) {
    target.innerHTML = '<p class="admin-muted">Payment-method setup information is not available for this account.</p>';
    return;
  }
  const cards = setup.savedCards ?? [];
  const cardsHtml = cards.length
    ? `<div class="admin-table-scroll"><table class="admin-table"><thead><tr><th>Card</th><th>Expires</th><th>Default</th><th></th></tr></thead><tbody>${cards
        .map(
          (card) =>
            `<tr><td>${esc(title(card.brand))} ending ${esc(card.last4)}</td><td>${card.expMonth && card.expYear ? `${String(card.expMonth).padStart(2, '0')}/${card.expYear}` : '—'}</td><td>${card.isDefault ? '<span class="admin-status">Default</span>' : ''}</td><td><div class="admin-actions">${card.isDefault ? '' : `<button class="btn btn--ghost btn--small" type="button" data-portal-default-card="${esc(card.id)}">Make default</button>`}<button class="btn btn--ghost btn--small" type="button" data-portal-remove-card="${esc(card.id)}">Remove</button></div></td></tr>`,
        )
        .join('')}</tbody></table></div>`
    : '<p class="admin-muted">No saved card is on file.</p>';
  const authRows = (setup.authorizations ?? []).filter((auth) =>
    ['active', 'pending_signature', 'pending_card', 'used', 'expired', 'revoked'].includes(String(auth.status ?? '')),
  );
  const authHtml = authRows.length
    ? `<div class="admin-table-scroll"><table class="admin-table"><thead><tr><th>Authorization</th><th>Status</th><th>Scope</th><th>Maximum</th><th>Timing</th><th>Expires</th></tr></thead><tbody>${authRows
        .map(
          (auth) =>
            `<tr><td>${esc(title(auth.authorization_kind ?? 'one_time'))}${auth.frequency ? ` · ${esc(title(auth.frequency))}` : ''}</td><td><span class="admin-status">${esc(title(auth.status ?? ''))}</span></td><td>${esc(String(auth.service_code ?? ''))}</td><td>${esc(money(auth.max_amount_cents))}</td><td>${esc(title(auth.collection_timing ?? (Number(auth.charge_after_service) === 1 ? 'after_service' : 'on_billing_date')))}</td><td>${auth.expires_at ? esc(date(auth.expires_at)) : '—'}</td></tr>`,
        )
        .join('')}</tbody></table></div>`
    : '<p class="admin-muted">No payment authorization is recorded. A signed, customer-specific recurring authorization is required before automatic payments can be enabled.</p>';
  const state = setup.automaticPayments;
  const auth = (state?.authorization && typeof state.authorization === 'object'
    ? state.authorization
    : null) as Record<string, unknown> | null;
  const stateHtml = state
    ? `<div class="admin-record">
        <p><strong>Automatic payments</strong> <span class="admin-status">${state.enabled === true ? 'Enabled' : 'Off'}</span></p>
        <p class="admin-muted">Authorization: ${esc(title(state.authorizationStatus ?? 'unverified'))} · Saved card: ${esc(title(String(state.paymentMethodStatus ?? 'missing').replaceAll('_', ' ')))} · ${state.ready === true ? 'Prerequisites complete' : `Prerequisites: ${esc(((state.prerequisites as string[] | undefined) ?? []).map((item) => title(item.replaceAll('_', ' '))).join(', ') || 'not complete')}`}</p>
        ${auth ? `<p class="admin-muted">Covered service: ${esc(String((state.scope as Record<string, unknown> | null)?.serviceCode ?? auth.serviceCode ?? ''))} · Maximum ${esc(money(auth.maxAmountCents))} per charge · First eligible charge ${esc(String(auth.firstChargeDate ?? '—'))} · Expires ${esc(String(auth.expiresAt ?? '—'))}</p>` : ''}
        ${state.processingPayment ? `<p class="admin-warning">A card payment is processing (${esc(money((state.processingPayment as Record<string, unknown>).amountCents))}).</p>` : ''}
        ${Array.isArray(state.prerequisites) && (state.prerequisites as string[]).length ? `<ul class="admin-result-list">${(state.prerequisites as string[]).map((item) => `<li>${esc(title(item.replaceAll('_', ' ')))}</li>`).join('')}</ul>` : ''}
        ${setup.automaticCollectionGatesReady === true
          ? state.enabled === true
            ? `<form class="admin-form" data-portal-autopay-form style="max-width:none;"><input type="hidden" name="enabled" value="no" /><button class="btn btn--secondary btn--small" type="submit">Turn off automatic payments</button></form>`
            : state.ready === true
              ? `<form class="admin-form" data-portal-autopay-form style="max-width:none;"><input type="hidden" name="enabled" value="yes" /><label><input type="checkbox" name="consent" value="yes" required /> I consent to automatic charges after each completed recurring visit under the signed authorization above, up to the stated maximum and before it expires. I can turn this off at any time.</label><button class="btn btn--primary btn--small" type="submit">Enable automatic payments</button></form>`
              : '<p class="admin-muted">Automatic payments can be enabled after a verified customer-specific recurring authorization and a saved card are in place.</p>'
          : '<p class="admin-muted">Automatic collection is not enabled for online enrollment on this deployment. You can still manage saved cards or request a payment authorization.</p>'}
      </div>`
    : '';
  const enrollmentButton = setup.savedCardEnrollmentEnabled === true
    ? '<button class="btn btn--primary btn--small" type="button" data-portal-add-card>Add a card securely</button>'
    : '<p class="admin-muted">Secure saved-card enrollment is not enabled on this deployment yet. Contact customer service for payment help.</p>';
  target.innerHTML = `<h3 style="font-size:.95rem;">Saved cards</h3>
    ${cardsHtml}
    <div class="admin-actions" style="margin-top:.5rem;">${enrollmentButton}<button class="btn btn--ghost btn--small" type="button" data-portal-request-authorization>Request a new payment authorization</button></div>
    <h3 style="font-size:.95rem;margin-top:1rem;">Payment authorizations</h3>
    ${authHtml}
    <h3 style="font-size:.95rem;margin-top:1rem;">Automatic payments</h3>
    ${stateHtml || '<p class="admin-muted">Automatic payment status is not available.</p>'}`;
}

function render(snapshot: PortalSnapshot): void {
  const customer = snapshot.customer;
  const name = customer ? [customer.first_name, customer.last_name].filter(Boolean).join(' ') || customer.company_name : 'Customer';
  const welcome = document.querySelector<HTMLElement>('[data-portal-welcome]');
  if (welcome) welcome.textContent = `Welcome, ${name}`;
  const branch = document.querySelector<HTMLElement>('[data-portal-branch]');
  if (branch) branch.textContent = customer?.branch_name ? `Service branch: ${customer.branch_name}` : '';

  const appointments = snapshot.appointments ?? [];
  const recurring = snapshot.recurring ?? [];
  const invoices = snapshot.invoices ?? [];
  const executed = snapshot.documents?.executed ?? [];
  const signatures = snapshot.documents?.signatures ?? [];
  const requests = snapshot.requests ?? [];
  const estimates = snapshot.estimates ?? [];
  const bookingRequests = snapshot.bookingRequests ?? [];
  const sessions = snapshot.sessions ?? [];

  const appointmentSelect = document.querySelector<HTMLSelectElement>('[data-portal-request-appointment]');
  if (appointmentSelect) {
    const current = appointmentSelect.value;
    appointmentSelect.innerHTML = `<option value="">Not about a specific appointment</option>${appointments
      .map(
        (appointment) =>
          `<option value="${esc(appointment.id)}">${esc(appointment.reference)} \u00b7 ${esc(date(appointment.start_at))} \u00b7 ${esc(title(appointment.status))}</option>`,
      )
      .join('')}`;
    if (current) appointmentSelect.value = current;
  }
  const propertySelect = document.querySelector<HTMLSelectElement>('[data-portal-request-property]');
  if (propertySelect) {
    const current = propertySelect.value;
    propertySelect.innerHTML = `<option value="">Not about a specific property</option>${(snapshot.properties ?? [])
      .map(
        (property) =>
          `<option value="${esc(property.id)}">${esc(property.label || 'Service property')} \u00b7 ${esc([property.line1, property.city].filter(Boolean).join(', '))}</option>`,
      )
      .join('')}`;
    if (current) propertySelect.value = current;
  }
  const balance = invoices.reduce((total, invoice) => total + (Number(invoice.balance_cents) || 0), 0);
  const next = appointments.find((appointment) => ['pending', 'confirmed'].includes(appointment.status));
  const kpis = document.querySelector<HTMLElement>('[data-portal-kpis]');
  if (kpis) {
    kpis.innerHTML = [
      ['Next appointment', next ? date(next.start_at) : 'None scheduled'],
      ['Recurring plan', recurring[0] ? `${title(recurring[0].frequency)} - ${title(recurring[0].status)}` : 'Not active'],
      ['Open balance', money(balance)],
      ['Signed documents', String(executed.length + signatures.length)],
    ].map(([label, value]) => `<div class="admin-card admin-kpi"><p class="admin-kpi__label">${esc(label)}</p><p class="admin-kpi__value">${esc(value)}</p></div>`).join('');
  }

  if (appointments.length) {
    const target = document.querySelector<HTMLElement>('[data-portal-appointments]');
    if (target) target.innerHTML = `<div class="admin-table-scroll"><table class="admin-table"><thead><tr><th>When</th><th>Reference</th><th>Status</th><th>Duration</th></tr></thead><tbody>${appointments.map((appointment) => `<tr><td>${esc(date(appointment.start_at))}</td><td>${esc(appointment.reference)}</td><td><span class="admin-status">${esc(title(appointment.status))}</span></td><td>${esc(appointment.duration_minutes ? `${appointment.duration_minutes} min` : '-')}</td></tr>`).join('')}</tbody></table></div>`;
  } else {
    empty('[data-portal-appointments]', 'No appointments are recorded yet.');
  }

  if (recurring.length) {
    const target = document.querySelector<HTMLElement>('[data-portal-recurring]');
    if (target) target.innerHTML = recurring.map((plan) => `<div class="admin-record"><p><strong>${esc(title(plan.frequency))}</strong> - ${esc(title(plan.status))}</p><p class="admin-muted">Next visit: ${esc(plan.next_visit_date || 'not scheduled')} - Ongoing ${esc(money(plan.ongoing_price_cents))}</p></div>`).join('');
  } else {
    empty('[data-portal-recurring]', 'No recurring plan is active.');
  }

  if (invoices.length) {
    const target = document.querySelector<HTMLElement>('[data-portal-invoices]');
    if (target) target.innerHTML = `<div class="admin-table-scroll"><table class="admin-table"><thead><tr><th>Invoice</th><th>Status</th><th>Total</th><th>Balance</th><th>Due</th><th></th></tr></thead><tbody>${invoices.map((invoice) => `<tr><td>${esc(invoice.number)}</td><td>${esc(title(invoice.status))}</td><td>${esc(money(invoice.total_cents))}</td><td>${esc(money(invoice.balance_cents))}</td><td>${esc(invoice.due_date)}</td><td>${invoice.payment_url && Number(invoice.balance_cents) > 0 ? `<a class="btn btn--ghost btn--small" href="${esc(invoice.payment_url)}">Pay securely</a>` : ''}</td></tr>`).join('')}</tbody></table></div>`;
  } else {
    empty('[data-portal-invoices]', 'No invoices are recorded yet.');
  }

  const billing = document.querySelector<HTMLButtonElement>('[data-portal-action="billing"]');
  if (billing) {
    billing.disabled = !snapshot.billingPortalEnabled;
    billing.title = snapshot.billingPortalEnabled ? '' : 'Secure self-service billing is not enabled yet. Contact billing@ for help.';
  }

  const documentsTarget = document.querySelector<HTMLElement>('[data-portal-documents]');
  if (documentsTarget) {
    const executedRows = executed.map((document) => `<div class="admin-record"><p><strong>${esc(document.packet_name || document.bundle_code)}</strong> - executed ${esc(date(document.executed_at))}</p><a class="btn btn--ghost btn--small" href="/api/portal/document?kind=executed&id=${encodeURIComponent(document.id)}">Download executed copy</a></div>`).join('');
    const signatureRows = signatures.map((signature) => `<div class="admin-record"><p><strong>${esc(signature.title)}</strong> - ${esc(title(signature.status))} ${esc(date(signature.signed_at))}</p>${signature.downloadable ? `<a class="btn btn--ghost btn--small" href="/api/portal/document?kind=signature&id=${encodeURIComponent(signature.id)}">Download signed PDF</a>` : '<p class="admin-muted">The executed copy is available above.</p>'}</div>`).join('');
    documentsTarget.innerHTML = executedRows || signatureRows
      ? `${executedRows}${signatureRows}`
      : '<p class="admin-muted">No executed documents are available yet. Required documents appear here after completion.</p>';
  }

  const requestsTarget = document.querySelector<HTMLElement>('[data-portal-requests]');
  if (requestsTarget) {
    requestsTarget.innerHTML = requests.length
      ? `<div class="admin-table-scroll"><table class="admin-table"><thead><tr><th>Submitted</th><th>Topic</th><th>Status</th><th>Details</th></tr></thead><tbody>${requests
          .map((request) => {
            const details = request.details && typeof request.details === 'object' ? request.details : {};
            const detailBits = Object.entries(details)
              .filter(([, value]) => value !== '' && value !== null && value !== undefined)
              .map(([key, value]) => `${title(key.replaceAll('_', ' '))}: ${String(value)}`)
              .join(' · ');
            return `<tr><td>${esc(date(request.created_at))}</td><td>${esc(title(request.kind))}</td><td>${esc(title(request.status))}</td><td>${esc(detailBits)}${request.customer_visible_resolution ? `<br /><strong>Response:</strong> ${esc(request.customer_visible_resolution)}` : ''}</td></tr>`;
          })
          .join('')}</tbody></table></div>`
      : '<p class="admin-muted">No requests submitted.</p>';
  }

  const profile = document.querySelector<HTMLElement>('[data-portal-profile]');
  if (profile) {
    const contacts = (snapshot.contacts ?? []).map((contact) => `<p>${esc(title(contact.kind))}: ${esc(contact.value)}</p>`).join('');
    const properties = (snapshot.properties ?? []).map((property) => `<p><strong>${esc(property.label || 'Service property')}</strong><br />${esc([property.line1, property.line2, property.city, property.state, property.postal_code].filter(Boolean).join(', '))}</p>`).join('');
    profile.innerHTML = `<h3 style="font-size:.95rem;">Contact</h3>${contacts || '<p class="admin-muted">No contact details recorded.</p>'}<h3 style="font-size:.95rem;margin-top:1rem;">Properties</h3>${properties || '<p class="admin-muted">No properties recorded.</p>'}<p class="admin-muted">To correct contact or property information, choose "Update contact or property information" in Request help above. A team member verifies and applies changes.</p>`;
  }

  const estimatesTarget = document.querySelector<HTMLElement>('[data-portal-estimates]');
  if (estimatesTarget) {
    const estimateRows = estimates.length
      ? `<div class="admin-table-scroll"><table class="admin-table"><thead><tr><th>Reference</th><th>Status</th><th>Total</th><th>Created</th></tr></thead><tbody>${estimates
          .map(
            (estimate) =>
              `<tr><td>${esc(estimate.quote_reference || 'Estimate')}</td><td><span class="admin-status">${esc(title(estimate.status))}</span></td><td>${esc(money(estimate.total_cents))}</td><td>${esc(date(estimate.created_at))}</td></tr>`,
          )
          .join('')}</tbody></table></div>`
      : '<p class="admin-muted">No estimates are recorded yet.</p>';
    const requestRows = bookingRequests.length
      ? `<div class="admin-table-scroll"><table class="admin-table"><thead><tr><th>Reference</th><th>Status</th><th>Requested date</th><th>Created</th></tr></thead><tbody>${bookingRequests
          .map(
            (request) =>
              `<tr><td>${esc(request.quote_reference || 'Request')}</td><td><span class="admin-status">${esc(title(request.status))}</span></td><td>${esc(request.start_at ? date(request.start_at) : request.requested_date)}</td><td>${esc(date(request.created_at))}</td></tr>`,
          )
          .join('')}</tbody></table></div>`
      : '<p class="admin-muted">No booking requests are recorded.</p>';
    estimatesTarget.innerHTML = `<h3 style="font-size:.95rem;">Estimates</h3>${estimateRows}<h3 style="font-size:.95rem;margin-top:1rem;">Booking requests</h3>${requestRows}`;
  }

  renderPortalPaymentSetup(snapshot.paymentSetup);
  const paymentHistory = document.querySelector<HTMLElement>('[data-portal-payment-history]');
  if (paymentHistory) {
    const payments = snapshot.payments ?? [];
    paymentHistory.innerHTML = payments.length
      ? `<h3 style="font-size:.95rem;">Payment history</h3><div class="admin-table-scroll"><table class="admin-table"><thead><tr><th>Date</th><th>Status</th><th>Amount</th><th>Invoice</th></tr></thead><tbody>${payments
          .map(
            (payment) =>
              `<tr><td>${esc(date(payment.received_at || payment.created_at))}</td><td>${esc(title(payment.status))}</td><td>${esc(money(payment.amount_cents))}</td><td>${esc(payment.invoice_id ?? '—')}</td></tr>`,
          )
          .join('')}</tbody></table></div>`
      : '<p class="admin-muted">No payment history is recorded yet.</p>';
  }

  const preferences = document.querySelector<HTMLElement>('[data-portal-preferences]');
  if (preferences) {
    const optedIn = Number(snapshot.customer?.marketing_consent ?? 0) === 1;
    const contactLimited = Number(snapshot.customer?.do_not_contact ?? 0) === 1;
    preferences.innerHTML = `<form class="admin-form" data-portal-preferences-form style="max-width:none;">
      <label><input type="checkbox" name="marketingConsent" value="yes"${optedIn ? ' checked' : ''} /> Send me occasional Sparkling Standard tips, seasonal reminders and offers by email.</label>
      <p class="admin-muted">Appointment confirmations, invoices, receipts and document notices are operational messages and are sent separately. You can change this choice at any time.</p>
      ${contactLimited ? '<p class="admin-warning">Our team has limited contact on this account. Submit a request above if you want that restriction reviewed.</p>' : ''}
      <div><button class="btn btn--secondary btn--small" type="submit">Save communication preferences</button></div>
    </form>`;
  }

  const sessionsTarget = document.querySelector<HTMLElement>('[data-portal-sessions]');
  if (sessionsTarget) {
    sessionsTarget.innerHTML = sessions.length
      ? `<div class="admin-table-scroll"><table class="admin-table"><thead><tr><th>Session</th><th>Device</th><th>Signed in</th><th>Last activity</th><th>Expires</th><th></th></tr></thead><tbody>${sessions
          .map(
            (session) =>
              `<tr><td>${Number(session.current) === 1 ? '<span class="admin-status">This device</span>' : 'Other device'}</td><td>${esc(session.device_label || 'Unknown device')}</td><td>${esc(date(session.created_at))}</td><td>${esc(session.last_seen_at ? date(session.last_seen_at) : '—')}</td><td>${esc(date(session.expires_at))}</td><td>${Number(session.current) === 1 ? '<span class="admin-muted">Use Sign out above</span>' : `<button class="btn btn--ghost btn--small" type="button" data-portal-revoke-session="${esc(session.id)}">Revoke</button>`}</td></tr>`,
          )
          .join('')}</tbody></table></div>`
      : '<p class="admin-muted">No active session information is available.</p>';
  }
}

async function loadDashboard(): Promise<void> {
  try {
    const data = await api<PortalSnapshot>('/api/portal/data');
    csrf = data.csrf ?? csrf;
    render(data);
    showDashboard();
  } catch (error) {
    if (error instanceof Error && error.message.includes('authentication_required')) {
      showLogin();
      return;
    }
    setError(error instanceof Error ? error.message : 'Unable to load your portal.');
    showLogin();
  }
}

async function boot(): Promise<void> {
  setError();
  const token = new URLSearchParams(window.location.search).get('token');
  try {
    if (token) {
      const result = await api<{ csrf?: string; name?: string }>('/api/portal/auth', {
        method: 'POST',
        body: JSON.stringify({ action: 'verify', token }),
      });
      csrf = result.csrf ?? '';
      window.history.replaceState({}, '', '/portal/');
      await loadDashboard();
      return;
    }
    const auth = await api<{ authenticated?: boolean; csrf?: string }>('/api/portal/auth');
    if (auth.authenticated) {
      csrf = auth.csrf ?? '';
      await loadDashboard();
      return;
    }
    showLogin();
  } catch {
    if (loading) loading.hidden = true;
    if (token) setError('That sign-in link is invalid or has expired. Request a new link below.');
    showLogin();
  }
}

document.querySelector<HTMLFormElement>('[data-portal-login-form]')?.addEventListener('submit', (event) => {
  event.preventDefault();
  const status = document.querySelector<HTMLElement>('[data-portal-login-status]');
  const form = event.currentTarget as HTMLFormElement;
  const data = new FormData(form);
  if (status) status.textContent = 'Sending…';
  setError();
  void api<{ message?: string }>('/api/portal/auth', {
    method: 'POST',
    body: JSON.stringify({ action: 'request_access', email: data.get('email') }),
  }).then((result) => {
    if (status) status.textContent = result.message ?? 'If that email belongs to an active customer, a secure sign-in link is on its way.';
    form.reset();
  }).catch((error) => {
    if (status) status.textContent = '';
    setError(error instanceof Error ? error.message : 'Unable to request a sign-in link.');
  });
});

document.querySelector<HTMLFormElement>('[data-portal-request-form]')?.addEventListener('submit', (event) => {
  event.preventDefault();
  const form = event.currentTarget as HTMLFormElement;
  const data = new FormData(form);
  const status = document.querySelector<HTMLElement>('[data-portal-request-status]');
  if (status) status.textContent = 'Sending…';
  setError();
  const appointmentId = String(data.get('appointmentId') ?? '');
  const kind = String(data.get('kind') ?? 'question');
  const preferredDate = String(data.get('preferredDate') ?? '').trim();
  const preferredTime = String(data.get('preferredTime') ?? '').trim();
  const correctionField = String(data.get('correctionField') ?? '').trim();
  const propertyId = String(data.get('propertyId') ?? '').trim();
  const requestType =
    kind === 'reschedule'
      ? 'reschedule'
      : kind === 'cancellation'
        ? 'cancellation'
        : kind === 'profile'
          ? 'profile_correction'
          : 'general';
  const details: Record<string, string> = { requestType };
  if (preferredDate) details.preferredDate = preferredDate;
  if (preferredTime) details.preferredTime = preferredTime;
  if (correctionField) details.correctionField = correctionField;
  if (propertyId) details.propertyId = propertyId;
  void api<{ message?: string }>('/api/portal/data', {
    method: 'POST',
    body: JSON.stringify({
      action: 'service_request',
      kind,
      message: data.get('message'),
      details,
      ...(appointmentId ? { appointmentId } : {}),
    }),
  }).then((result) => {
    if (status) status.textContent = result.message ?? 'Your request was received.';
    form.reset();
    return loadDashboard();
  }).catch((error) => {
    if (status) status.textContent = '';
    setError(error instanceof Error ? error.message : 'Unable to send your request.');
  });
});

document.querySelector<HTMLElement>('[data-portal-dashboard]')?.addEventListener('submit', (event) => {
  const autopayForm = (event.target as HTMLElement).closest<HTMLFormElement>('[data-portal-autopay-form]');
  if (autopayForm) {
    event.preventDefault();
    const data = new FormData(autopayForm);
    const enabled = data.get('enabled') === 'yes';
    setActionStatus(enabled ? 'Enabling automatic payments...' : 'Turning off automatic payments...');
    setError();
    void api<{ automaticPayments?: Record<string, unknown> }>('/api/portal/data', {
      method: 'POST',
      body: JSON.stringify({ action: 'set_autopay', enabled, consent: data.get('consent') === 'yes' }),
    })
      .then(() => loadDashboard())
      .then(() => setActionStatus(enabled ? 'Automatic payments enabled under your signed authorization.' : 'Automatic payments turned off.'))
      .catch((error) => {
        setActionStatus('');
        setError(error instanceof Error ? error.message : 'Unable to update automatic payments.');
      });
    return;
  }
  const form = (event.target as HTMLElement).closest<HTMLFormElement>('[data-portal-preferences-form]');
  if (!form) return;
  event.preventDefault();
  const data = new FormData(form);
  setActionStatus('Saving preferences...');
  setError();
  void api<{ marketingConsent?: boolean }>('/api/portal/data', {
    method: 'POST',
    body: JSON.stringify({ action: 'preferences', marketingConsent: data.get('marketingConsent') === 'yes' }),
  })
    .then(() => loadDashboard())
    .then(() => setActionStatus('Communication preferences saved.'))
    .catch((error) => {
      setActionStatus('');
      setError(error instanceof Error ? error.message : 'Unable to save communication preferences.');
    });
});

document.querySelector<HTMLElement>('[data-portal-dashboard]')?.addEventListener('click', (event) => {
  const addCard = (event.target as HTMLElement).closest<HTMLElement>('[data-portal-add-card]');
  if (addCard) {
    setActionStatus('Opening secure Stripe card setup...');
    setError();
    void api<{ url?: string }>('/api/portal/data', {
      method: 'POST',
      body: JSON.stringify({ action: 'create_card_setup' }),
    })
      .then((result) => {
        if (result.url) window.location.assign(result.url);
        else setError('Secure card setup is not available right now.');
      })
      .catch((error) => {
        setActionStatus('');
        setError(error instanceof Error ? error.message : 'Unable to open secure card setup.');
      });
    return;
  }
  const defaultCard = (event.target as HTMLElement).closest<HTMLElement>('[data-portal-default-card]');
  if (defaultCard) {
    const paymentMethodId = defaultCard.dataset.portalDefaultCard ?? '';
    setActionStatus('Updating default card...');
    setError();
    void api('/api/portal/data', {
      method: 'POST',
      body: JSON.stringify({ action: 'set_default_card', paymentMethodId }),
    })
      .then(() => loadDashboard())
      .then(() => setActionStatus('Default card updated.'))
      .catch((error) => {
        setActionStatus('');
        setError(error instanceof Error ? error.message : 'Unable to update the default card.');
      });
    return;
  }
  const removeCard = (event.target as HTMLElement).closest<HTMLElement>('[data-portal-remove-card]');
  if (removeCard) {
    const paymentMethodId = removeCard.dataset.portalRemoveCard ?? '';
    if (!window.confirm('Remove this saved card? Automatic payments will be turned off if no longer usable.')) return;
    setActionStatus('Removing saved card...');
    setError();
    void api<{ automaticPaymentsDisabled?: boolean }>('/api/portal/data', {
      method: 'POST',
      body: JSON.stringify({ action: 'remove_card', paymentMethodId }),
    })
      .then(async (result) => {
        await loadDashboard();
        setActionStatus(result.automaticPaymentsDisabled ? 'Saved card removed and automatic payments turned off.' : 'Saved card removed.');
      })
      .catch((error) => {
        setActionStatus('');
        setError(error instanceof Error ? error.message : 'Unable to remove the saved card.');
      });
    return;
  }
  const requestAuth = (event.target as HTMLElement).closest<HTMLElement>('[data-portal-request-authorization]');
  if (requestAuth) {
    setActionStatus('Sending payment authorization request...');
    setError();
    void api<{ message?: string }>('/api/portal/data', {
      method: 'POST',
      body: JSON.stringify({ action: 'request_payment_authorization' }),
    })
      .then((result) => loadDashboard().then(() => setActionStatus(result.message ?? 'Request received.')))
      .catch((error) => {
        setActionStatus('');
        setError(error instanceof Error ? error.message : 'Unable to request a payment authorization.');
      });
    return;
  }
  const revoke = (event.target as HTMLElement).closest<HTMLElement>('[data-portal-revoke-session]');
  if (revoke) {
    const sessionId = revoke.dataset.portalRevokeSession ?? '';
    if (!sessionId) return;
    setActionStatus('Revoking session...');
    setError();
    void api<{ signedOut?: boolean }>('/api/portal/data', {
      method: 'POST',
      body: JSON.stringify({ action: 'revoke_session', sessionId }),
    })
      .then(async (result) => {
        if (result.signedOut) {
          window.location.assign('/portal/');
          return;
        }
        await loadDashboard();
        setActionStatus('Session revoked.');
      })
      .catch((error) => {
        setActionStatus('');
        setError(error instanceof Error ? error.message : 'Unable to revoke that session.');
      });
    return;
  }
  const target = (event.target as HTMLElement).closest<HTMLElement>('[data-portal-action]');
  if (!target) return;
  const action = target.dataset.portalAction;
  if (action === 'logout') {
    void api('/api/portal/auth', { method: 'POST', body: JSON.stringify({ action: 'logout' }) })
      .then(() => window.location.assign('/portal/'))
      .catch(() => window.location.assign('/portal/'));
    return;
  }
  if (action === 'billing') {
    setError();
    void api<{ url?: string }>('/api/portal/data', {
      method: 'POST',
      body: JSON.stringify({ action: 'billing_portal' }),
    }).then((result) => {
      if (result.url) window.location.assign(result.url);
      else setError('The secure billing portal is not available yet.');
    }).catch((error) => setError(error instanceof Error ? error.message : 'Unable to open the billing portal.'));
  }
});

void boot();
})();
