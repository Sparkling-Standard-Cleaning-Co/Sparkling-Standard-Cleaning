import {
  passwordConfirmationMessage,
  passwordConfirmationProblem,
  passwordPolicyMessage,
  passwordProblem,
} from '../lib/password-policy.ts';
import { loadPricingView } from './pricing-admin';
import { loadBranchView } from './admin-branches';
import {
  loadCommercial,
  openCommercialPacketForCustomer,
  openCommercialProposalFromCustomer,
} from './admin-commercial';
import { loadEmployees } from './admin-employees';
import { adminConfirm, adminPrompt } from './admin-dialog';
import './admin-address-autocomplete';
import { PET_OPTIONS, PROPERTY_TYPE_OPTIONS, RESIDENTIAL_INPUT_LIMITS } from '../config/estimators/input-definitions';
import { pricing } from '../config/pricing';
import { normalizeRichDocumentHtml, renderDocumentHtml } from '../lib/documents/rich-text.ts';
import { DOCUMENT_BRAND_CSS, renderBrandedDocumentHtml } from '../lib/documents/branding.ts';
import { displayVersion } from '../lib/documents/version-labels.ts';
import { formatLaborAndSite } from '../lib/format/duration.ts';
import { bookingConfig } from '../config/booking';
import { scheduledMinutesForCrew } from '../lib/booking/crew';

interface AdminActor {
  id: string;
  email: string;
  name: string;
  role: string;
  branchId: string | null;
  canSelectBranch?: boolean;
  permissions: string[];
  mfaEnabled: boolean;
  mfaMethod?: 'totp' | 'email';
}

type GateMode = 'setup' | 'login' | 'forgot' | 'mfa' | 'invite' | 'reset';

const gate = document.querySelector<HTMLElement>('[data-admin-gate]');
const app = document.querySelector<HTMLElement>('[data-admin-app]');
const setupForm = document.querySelector<HTMLFormElement>('[data-admin-setup]');
const loginForm = document.querySelector<HTMLFormElement>('[data-admin-login]');
const forgotForm = document.querySelector<HTMLFormElement>('[data-admin-forgot-form]');
const forgotStatus = document.querySelector<HTMLElement>('[data-admin-forgot-status]');
const resetStatus = document.querySelector<HTMLElement>('[data-admin-reset-status]');
const successEl = document.querySelector<HTMLElement>('[data-admin-success]');
const mfaForm = document.querySelector<HTMLFormElement>('[data-admin-mfa]');
const mfaCopy = document.querySelector<HTMLElement>('[data-admin-mfa-copy]');
const mfaCodeLabel = document.querySelector<HTMLElement>('[data-admin-mfa-code-label]');
const mfaResend = document.querySelector<HTMLButtonElement>('[data-admin-mfa-resend]');
const mfaGateStatus = document.querySelector<HTMLElement>('[data-admin-mfa-gate-status]');
const inviteForm = document.querySelector<HTMLFormElement>('[data-admin-invite]');
const resetForm = document.querySelector<HTMLFormElement>('[data-admin-reset]');
const passwordChangeForm = document.querySelector<HTMLFormElement>('[data-admin-password-change]');
const gateStatus = document.querySelector<HTMLElement>('[data-admin-gate-status]');
const errorEl = document.querySelector<HTMLElement>('[data-admin-error]');
const appError = document.querySelector<HTMLElement>('[data-admin-app-error]');
const userEl = document.querySelector<HTMLElement>('[data-admin-user]');
const roleEl = document.querySelector<HTMLElement>('[data-admin-role]');
const branchViewWrap = document.querySelector<HTMLElement>('[data-admin-branch-view-wrap]');
const branchViewSelect = document.querySelector<HTMLSelectElement>('[data-admin-branch-view]');
const titleEl = document.querySelector<HTMLElement>('[data-admin-view-title]');
const subEl = document.querySelector<HTMLElement>('[data-admin-view-sub]');
const navButtons = [...document.querySelectorAll<HTMLButtonElement>('[data-admin-nav]')];
const primaryButtons = [...document.querySelectorAll<HTMLButtonElement>('[data-admin-primary]')];
interface PrimaryDestination {
  id: string;
  label: string;
  views: string[];
}
const primaryDestinations: PrimaryDestination[] = [
  { id: 'today', label: 'Today', views: ['overview'] },
  { id: 'customers', label: 'Customers', views: ['customers', 'restrictions'] },
  {
    id: 'sales',
    label: 'Sales & Marketing',
    views: ['leads', 'quick-estimate', 'commercial', 'reviews', 'promotions', 'address-reviews'],
  },
  { id: 'schedule', label: 'Schedule', views: ['calendar', 'recurring', 'new-booking', 'dispatch'] },
  { id: 'work', label: 'Work', views: ['jobs'] },
  { id: 'finance', label: 'Finance', views: ['finance', 'gift'] },
  { id: 'team', label: 'Team', views: ['employees', 'timekeeping', 'careers'] },
  { id: 'documents', label: 'Documents', views: ['documents'] },
  { id: 'reports', label: 'Reports', views: ['reports'] },
  {
    id: 'settings',
    label: 'Settings',
    views: ['pricing', 'branches', 'communications', 'storage', 'settings'],
  },
];
const primaryGroups: Record<string, string[]> = Object.fromEntries(
  primaryDestinations.map((destination) => [destination.id, destination.views]),
);
const primaryLabels: Record<string, string> = Object.fromEntries(
  primaryDestinations.map((destination) => [destination.id, destination.label]),
);
const viewOwner: Record<string, string> = Object.fromEntries(
  primaryDestinations.flatMap((destination) =>
    destination.views.map((view) => [view, destination.id] as [string, string]),
  ),
);
const views = [...document.querySelectorAll<HTMLElement>('[data-admin-view]')];
let suppressViewHistory = true;
let preserveCustomerLocation = false;
const CUSTOMER_360_TAB_IDS = [
  'overview',
  'activity',
  'schedule',
  'jobs',
  'billing',
  'documents',
  'properties',
  'notes',
] as const;
type Customer360TabId = (typeof CUSTOMER_360_TAB_IDS)[number];
interface Customer360Location {
  customerId: string;
  tab: Customer360TabId;
}
let activeCustomer360: Customer360Location | null = null;
function viewFromLocation(): string {
  const requested = new URLSearchParams(window.location.search).get('view') ?? '';
  return navButtons.some((button) => button.dataset.adminNav === requested) ? requested : '';
}
function normalizeCustomerTab(value: unknown): Customer360TabId {
  const raw = String(value ?? '');
  return (CUSTOMER_360_TAB_IDS as readonly string[]).includes(raw) ? (raw as Customer360TabId) : 'overview';
}
function customerFromLocation(): Customer360Location {
  const params = new URLSearchParams(window.location.search);
  const customerId = params.get('customer') ?? '';
  const safeId = /^[A-Za-z0-9_-]{3,140}$/.test(customerId) ? customerId : '';
  return { customerId: safeId, tab: normalizeCustomerTab(params.get('tab')) };
}
function syncViewUrl(view: string, mode: 'push' | 'replace'): void {
  const url = new URL(window.location.href);
  if (view === 'overview') url.searchParams.delete('view');
  else url.searchParams.set('view', view);
  url.searchParams.delete('invite');
  url.searchParams.delete('reset');
  if (view !== 'customers') {
    url.searchParams.delete('customer');
    url.searchParams.delete('tab');
  }
  const target = `${url.pathname}${url.search}`;
  if (`${window.location.pathname}${window.location.search}` === target) return;
  window.history[mode === 'push' ? 'pushState' : 'replaceState']({ view }, '', target);
}
function syncCustomerUrl(
  customerId: string,
  tab: Customer360TabId,
  mode: 'push' | 'replace' | 'none',
): void {
  if (mode === 'none') return;
  const url = new URL(window.location.href);
  url.searchParams.set('view', 'customers');
  if (customerId) {
    url.searchParams.set('customer', customerId);
    if (tab !== 'overview') url.searchParams.set('tab', tab);
    else url.searchParams.delete('tab');
  } else {
    url.searchParams.delete('customer');
    url.searchParams.delete('tab');
  }
  url.searchParams.delete('invite');
  url.searchParams.delete('reset');
  const target = `${url.pathname}${url.search}`;
  if (`${window.location.pathname}${window.location.search}` === target) return;
  window.history[mode === 'push' ? 'pushState' : 'replaceState'](
    { view: 'customers', customer: customerId || undefined, tab },
    '',
    target,
  );
}
function applyContextNav(view: string): void {
  const owner = viewOwner[view] ?? 'today';
  for (const group of document.querySelectorAll<HTMLElement>('[data-admin-nav-group]')) {
    group.hidden = group.dataset.adminNavGroup !== owner;
  }
  const label = document.querySelector<HTMLElement>('[data-admin-context-title]');
  if (label) label.textContent = primaryLabels[owner] ?? 'Workspace';
}
const bell = document.querySelector<HTMLButtonElement>('[data-admin-bell]');
const bellCount = document.querySelector<HTMLElement>('[data-admin-bell-count]');
const notificationPanel = document.querySelector<HTMLElement>('[data-admin-notification-panel]');
const notificationList = document.querySelector<HTMLElement>('[data-admin-notification-list]');
const notificationSummary = document.querySelector<HTMLElement>('[data-admin-notification-summary]');
const menuToggle = document.querySelector<HTMLButtonElement>('[data-admin-menu-toggle]');
const sidebar = document.querySelector<HTMLElement>('.admin-sidebar');
const mobileBackdrop = document.querySelector<HTMLElement>('[data-admin-mobile-backdrop]');
let notificationAlerts: Array<Record<string, unknown>> = [];
let notificationsLoaded = false;
let mobileMenuOpen = false;

let csrf = '';
let actor: AdminActor | null = null;
let mfaChallenge = '';
let mfaMethod: 'totp' | 'email' = 'totp';
let mfaResendAt = 0;
let emailMfaChallenge = '';
let currentView = 'overview';

function configureMfaGate(): void {
  if (mfaCopy) {
    mfaCopy.textContent =
      mfaMethod === 'email'
        ? 'Enter the six-digit code sent to the account email address. A recovery code also works.'
        : 'Enter the current authenticator code. A recovery code also works.';
  }
  if (mfaCodeLabel) {
    mfaCodeLabel.textContent = mfaMethod === 'email' ? 'Email verification code' : 'Authenticator code';
  }
  if (mfaResend) {
    mfaResend.hidden = mfaMethod !== 'email';
    mfaResend.disabled = Date.now() < mfaResendAt;
    mfaResend.textContent =
      Date.now() < mfaResendAt
        ? `Send another code in ${Math.ceil((mfaResendAt - Date.now()) / 1000)}s`
        : 'Send a new email code';
  }
}
let inviteToken = '';
let resetToken = '';

branchViewSelect?.addEventListener('change', () => {
  const value = branchViewSelect.value;
  void fetch('/api/admin/auth', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
    body: JSON.stringify({ action: 'branch_view', branchView: value }),
  }).then((response) => { if (response.ok) window.location.reload(); });
});

const viewMeta: Record<string, [string, string]> = {
  overview: ['Overview', 'Live cleaning-company operations.'],
  calendar: ['Calendar & Requests', 'Pending reservations and upcoming appointments.'],
  leads: ['Leads & Inquiries', 'Website inquiries, delivery status and follow-up.'],
  customers: ['Customers', 'Customer profiles, properties and history.'],
  restrictions: ['Restrictions', 'Owner-controlled blocks on future online submissions.'],
  commercial: ['Commercial Accounts', 'Facility accounts, custom proposals, signed agreements and contract billing.'],
  employees: ['Employees & Payroll', 'Employee files, onboarding, training, quality and payroll calculation.'],
  'new-booking': ['New Booking', 'Create a one-time estimate and booking from a saved customer and property.'],
  'quick-estimate': ['Quick Estimate', 'Price a phone inquiry with live promotions, then save or convert it to a booking.'],
  recurring: ['Recurring Plans', 'Recurring cleaning administration.'],
  dispatch: ['Dispatch & Coverage', 'Assignment, reassignment, coverage exceptions and employee dispatch profiles.'],
  jobs: ['Jobs & Team', 'Cleaning jobs, assignments and checklists.'],
  careers: ['Applicants / Recruitment', 'Private applications, hiring pipeline and recruitment settings.'],
  'address-reviews': ['Address Reviews', 'Customer requests to review a residential/commercial address classification.'],
  communications: ['Communications & Notifications', 'Department routing, approved templates, delivery health and version history.'],
  documents: ['Documents & Agreements', 'Owner-controlled templates, bundles and electronic signatures.'],
  timekeeping: ['Timekeeping', 'Employee hours, corrections and location verification.'],
  finance: ['Invoices & Payments', 'Invoicing, payments, credits and reconciliation.'],
  gift: ['Gift Certificates', 'Existing production gift register.'],
  reports: ['Reports', 'Operational and financial reporting.'],
  storage: ['Data & Storage', 'Database health, business-record counts, exports and photo retention.'],
  promotions: ['Promotions & Discounts', 'Owner-controlled codes, schedules, limits and redemption reporting.'],
  reviews: ['Google Reviews', 'Completed-service review invitations, branch review links and owner controls.'],
  pricing: ['Pricing & Estimator Control', 'Published prices, draft changes, simulations and version history.'],
  branches: ['Branches & Launch', 'Pensacola live operations and Tampa Bay prelaunch readiness.'],
  settings: ['Settings & Audit', 'Access, security, configuration and audit history.'],
};

const navPermission: Record<string, string> = {
  overview: 'lead.read',
  calendar: 'booking.read',
  leads: 'lead.read',
  customers: 'customer.read',
  restrictions: 'customer.read',
  commercial: 'booking.read',
  employees: 'job.write',
  'new-booking': 'booking.write',
  'quick-estimate': 'booking.write',
  recurring: 'job.read',
  dispatch: 'job.read',
  jobs: 'job.read',
  careers: 'job.read',
  'address-reviews': 'job.read',
  communications: 'settings.write',
  documents: 'job.read',
  timekeeping: 'job.write',
  finance: 'finance.read',
  gift: 'finance.read',
  reports: 'finance.read',
  pricing: 'settings.write',
  branches: 'settings.write',
  reviews: 'settings.write',
  promotions: 'settings.write',
  storage: 'settings.write',
  settings: 'admin.manage',
};

function firstPermittedView(): string {
  for (const destination of primaryDestinations) {
    for (const view of destination.views) {
      const permission = navPermission[view];
      if (!permission || can(permission)) return view;
    }
  }
  return 'overview';
}

function esc(value: unknown): string {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function durationLabel(value: unknown): string {
  const total = Number(value);
  if (!Number.isFinite(total) || total <= 0) return '-';
  const minutes = Math.round(total);
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  if (hours <= 0) return `${remainder} min`;
  return remainder ? `${hours} hr ${remainder} min` : `${hours} hr`;
}

function money(cents: unknown): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(Number(cents ?? 0) / 100);
}

const BRANCH_TIME_ZONES: Record<string, string> = {
  branch_pensacola: 'America/Chicago',
  branch_tampa: 'America/New_York',
};

function dateTime(value: unknown, branchId?: unknown): string {
  const raw = String(value ?? '');
  if (!raw) return '—';
  const parsed = new Date(raw.includes('T') ? raw : `${raw}T12:00:00`);
  if (!Number.isFinite(parsed.getTime())) return raw;
  return new Intl.DateTimeFormat('en-US', {
    timeZone: BRANCH_TIME_ZONES[String(branchId ?? '')] ?? 'America/Chicago',
    month: 'short', day: 'numeric', year: 'numeric',
    ...(raw.includes('T') ? { hour: 'numeric', minute: '2-digit' } : {}),
  }).format(parsed);
}

function timeOnly(value: unknown, branchId?: unknown): string {
  const parsed = new Date(String(value ?? ''));
  if (!Number.isFinite(parsed.getTime())) return '—';
  return new Intl.DateTimeFormat('en-US', {
    timeZone: BRANCH_TIME_ZONES[String(branchId ?? '')] ?? 'America/Chicago',
    hour: 'numeric',
    minute: '2-digit',
  }).format(parsed);
}

function shortDate(value: unknown, branchId?: unknown): string {
  const raw = String(value ?? '');
  if (!raw) return '—';
  const parsed = new Date(raw.includes('T') ? raw : `${raw}T12:00:00`);
  if (!Number.isFinite(parsed.getTime())) return raw;
  return new Intl.DateTimeFormat('en-US', {
    timeZone: BRANCH_TIME_ZONES[String(branchId ?? '')] ?? 'America/Chicago',
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  }).format(parsed);
}

function taskWriteAllowed(): boolean {
  return can('lead.write') || can('customer.write') || can('finance.write');
}

function titleCase(value: unknown): string {
  return String(value ?? '').replaceAll('_', ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

function setError(message = ''): void {
  if (errorEl) errorEl.textContent = message;
}

function setSuccess(message = ''): void {
  if (successEl) successEl.textContent = message;
}

function setStatusMessage(node: HTMLElement | null, message = ''): void {
  if (node) node.textContent = message;
}

function setAppError(message = ''): void {
  if (appError) appError.textContent = message;
}

function friendly(error: unknown): string {
  const code = error instanceof Error ? error.message : 'request_failed';
  const messages: Record<string, string> = {
    database_not_configured: 'The operations database is not provisioned yet.',
    unauthorized: 'Your session expired. Sign in again.',
    forbidden: 'You do not have permission for that action.',
    csrf_failed: 'Your security token expired. Refresh and try again.',
    rate_limited: 'Too many attempts. Wait a few minutes and try again.',
    credentials_invalid: 'Email or password is incorrect.',
    mfa_invalid: 'That verification or recovery code is invalid.',
    mfa_code_invalid: 'That verification code is invalid or expired.',
    mfa_email_unavailable: 'Email verification could not be sent. Try again or use another MFA method.',
    mfa_challenge_invalid: 'That verification session expired. Sign in again.',
    mfa_resend_cooldown: 'Please wait before requesting another code.',
    email_mfa_not_configured: 'Email verification is not configured yet.',
    mfa_already_enabled: 'Two-step verification is already enabled.',
    mfa_step_up_required: 'Confirm your identity again before continuing.',
    mfa_not_enabled: 'Two-step verification is not enabled for this account.',
    reset_invalid: 'This reset link is invalid, expired or already used. Request a new one.',
    origin_rejected: 'The request came from an unexpected origin. Reload and try again.',
    email_not_configured: 'Email delivery is not configured.',
    password_required: passwordPolicyMessage('password_required'),
    password_too_short: passwordPolicyMessage('password_too_short'),
    password_too_long: passwordPolicyMessage('password_too_long'),
    password_needs_special: passwordPolicyMessage('password_needs_special'),
    password_mismatch: passwordConfirmationMessage('password_mismatch'),
    schedule_conflict: 'That time overlaps an existing booking.',
    team_conflict: 'That team member already has an overlapping job.',
    booking_admin_not_configured: 'The Google Calendar booking connection is not configured.',
    calendar_confirm_failed: 'Google Calendar did not confirm the booking. No D1 appointment was created.',
    reauth_failed: 'Your password could not be verified.',
    stripe_billing_disabled: 'Stripe billing is not enabled for this deployment.',
    stripe_refunds_disabled: 'Stripe refund execution is not enabled for this deployment.',
    saved_cards_disabled: 'Saved-card setup is not enabled for this deployment.',
    off_session_disabled: 'Saved-card charging is not enabled for this deployment.',
    signed_authorization_not_found:
      'That executed signed authorization was not found for this customer. Refresh the packet list and try again.',
    signed_authorization_not_recurring:
      'That executed document is not a recurring payment authorization; it cannot be linked as one. Review the signed document terms before requesting any new signature.',
    signed_authorization_insufficient:
      'The executed signed document does not state all required terms for the proposed recurring plan. Review the missing terms and prefill a revised authorization request only where needed.',
    signed_authorization_already_linked:
      'This executed signature is already linked to a structured payment authorization. Open the existing authorization instead of linking it twice.',
    stripe_customer_missing:
      'This customer has no verified Stripe Customer association. No saved card was imported.',
    stripe_customer_mismatch:
      'The Stripe Customer association could not be verified. No saved card was imported.',
    stripe_lookup_failed:
      'Stripe could not be reached or returned an unexpected read-only lookup result. No changes were made.',
    not_a_card: 'The selected Stripe payment method is not a card and cannot be reconciled.',
    signed_document_content_unavailable:
      'The signed document content is unavailable in the retained record. Do not regenerate it; review the executed PDF or audit trail.',
    executed_copy_not_available:
      'The executed document copy is not available in retained storage. The original signed record and audit trail were not changed.',
    signature_not_found:
      'That signed document record was not found. Refresh the signing request and try again.',
    signing_request_not_found:
      'That signing request was not found for your authorized branch. No records were changed.',
    authorization_amount_exceeded: 'The invoice exceeds the signed maximum authorization.',
    valid_authorization_not_found: 'No active signed authorization covers this invoice.',
    authorization_not_for_after_service: 'This authorization is not approved for after-service charging.',
    authorization_property_mismatch: 'The signed authorization is for a different property.',
    authorization_service_mismatch: 'The signed authorization does not cover this invoice service.',
    authorization_payment_method_mismatch: 'The selected card is not the payment method covered by this authorization.',
    authorization_payment_method_required: 'The signed authorization is not linked to a saved payment method yet.',
    authorization_not_found: 'That payment authorization was not found for this customer.',
    authorization_already_used: 'A one-time authorization that has already been used cannot be revoked; a new authorization is required for another charge.',
    authorization_expiry_invalid: 'Enter a valid authorization expiration date.',
    authorization_expiry_in_past: 'The authorization expiration must be in the future.',
    recurring_addon_tax_unresolved: 'Add-on tax treatment is unresolved for a recurring visit. Resolve it to Taxable or Exempt in Admin -> Recurring Plans before creating the invoice or collecting payment. No prices or scope are changed by resolving tax treatment.',
    recurring_addon_tax_treatment_invalid: 'Choose Taxable or Exempt to resolve the add-on tax treatment.',
    recurring_addon_tax_already_resolved: 'This add-on or visit tax treatment is already resolved. Create a replacement add-on for future visits if a different treatment is needed.',
    recurring_addon_snapshot_not_found: 'That add-on was not found on the visit snapshot.',
    recurring_snapshot_missing: 'The recurring visit snapshot is missing; do not guess the tax treatment.',
    recurring_snapshot_required: 'Choose the recurring visit and add-on to resolve tax treatment.',
    recurring_appointment_not_found: 'The recurring visit appointment was not found.',
    recurring_addon_tax_update_failed: 'The add-on tax treatment could not be saved.',
    recurring_addon_name_required: 'Enter a name for the recurring add-on.',
    recurring_addon_quantity_invalid: 'Enter a recurring add-on quantity between 1 and 20.',
    recurring_addon_price_invalid: 'Enter a valid non-negative price for the recurring add-on.',
    recurring_addon_duration_invalid: 'Enter a recurring add-on duration between 0 and 600 minutes.',
    recurring_addon_duration_exceeded: 'The cleaning plus add-on duration cannot exceed 600 minutes per visit.',
    recurring_addon_required: 'Choose a recurring add-on first.',
    recurring_addon_not_found: 'That recurring add-on was not found or is no longer editable.',
    recurring_plan_not_editable: 'Add-ons can only be changed on active or paused plans.',
    recurring_plan_required: 'Choose a recurring plan first.',
    recurring_frequency_required: 'Choose a recurring frequency for a recurring authorization.',
    recurring_frequency_invalid: 'Choose weekly, biweekly or monthly for the recurring frequency.',
    recurring_authorization_expiry_required: 'Recurring authorizations require an expiration date.',
    recurring_authorization_plan_required: 'Recurring authorizations must be linked to an active recurring plan.',
    recurring_authorization_first_charge_required: 'Recurring authorizations require a valid first eligible charge date.',
    recurring_authorization_first_charge_invalid: 'Enter a valid first eligible charge date for this recurring authorization.',
    recurring_authorization_first_charge_in_past: 'The first eligible charge date cannot be in the past.',
    recurring_authorization_first_charge_before_plan: 'The first eligible charge date cannot be before the recurring plan starts.',
    recurring_authorization_frequency_mismatch: 'The authorization frequency must match the linked recurring plan.',
    recurring_authorization_service_mismatch: 'The authorization service must match the linked recurring plan.',
    recurring_authorization_property_mismatch: 'The authorization property must match the linked recurring plan.',
    recurring_plan_not_found: 'The selected recurring plan was not found for this customer.',
    recurring_plan_invalid: 'The recurring plan no longer exists.',
    recurring_plan_not_active: 'The recurring plan is not active.',
    recurring_plan_property_mismatch: 'The charge does not match the property on the recurring plan.',
    recurring_plan_service_mismatch: 'The charge service does not match the recurring plan.',
    appointment_recurring_plan_mismatch: 'The completed appointment is not part of the linked recurring plan.',
    service_occurrence_required: 'A completed appointment from the linked recurring plan is required to identify the service occurrence.',
    authorization_before_first_charge_date: 'The service date is before the authorization first eligible charge date.',
    authorization_frequency_violation: 'Another authorized charge for this plan is too close to this service date for the authorized frequency.',
    service_occurrence_already_charged: 'This completed recurring visit already has a payment or charge attempt. Do not charge it again.',
    recurring_authorization_required: 'A verified recurring authorization is required to enable automatic payments. A one-time authorization cannot be converted automatically.',
    payment_method_required: 'Select an active saved payment method.',
    payment_method_not_found: 'That saved payment method was not found for this customer.',
    payment_method_removed: 'That saved payment method was removed. Add or select another active card.',
    payment_method_expired: 'That saved payment method is expired. Add or select another card.',
    payment_method_unavailable: 'That saved payment method is unavailable for this customer association. Check the card enrollment and Stripe customer link.',
    payment_method_customer_mismatch: 'The saved payment method does not belong to this customer\'s verified financial association.',
    charge_idempotency_conflict: 'This charge confirmation was already used for different charge details. Start a new charge attempt.',
    charge_request_not_found: 'That card charge request could not be found.',
    charge_not_permitted: 'This charge is not permitted under the selected card and authorization.',
    preview_required: 'Run Preview charge before confirming the exact amount and selected card.',
    preview_changed: 'The payment amount or scope changed after preview. Run Preview charge again before confirming.',
    idempotency_key_required: 'A charge attempt key is required. Refresh the form and try again.',
    invoice_required: 'Choose an outstanding invoice to collect.',
    charge_amount_invalid: 'Enter a positive charge amount in valid currency units.',
    charge_description_required: 'Enter the service or charge description.',
    tax_amount_invalid: 'Enter a valid non-negative tax amount.',
    service_invalid: 'Choose an active service from the catalog.',
    property_invalid: 'Choose a valid active property for this customer.',
    appointment_invalid: 'Choose a valid appointment for this customer.',
    appointment_property_mismatch: 'The selected appointment belongs to a different property.',
    service_not_completed: 'This authorization permits charging only after the service is completed. Link a completed appointment or use a recorded service date no later than today.',
    service_date_invalid: 'Enter a valid service date.',
    payment_outcome_uncertain: 'The provider outcome is uncertain. The attempt is recorded and must be reconciled before another charge; do not retry blindly.',
    payment_requires_customer_action: 'A previous saved-card attempt for this invoice requires customer authentication. Complete or reconcile that attempt before another charge.',
    automatic_payments_disabled:
      'Automatic payments are OFF for this customer. Automatic collection is blocked; separately authorized manual card charges and manual invoice payments remain available.',
    verified_authorization_required:
      'A verified active payment authorization is required before automatic payments can be enabled.',
    authorization_revoked:
      'The recorded payment authorization was revoked. Obtain a new signed authorization before enabling automatic payments.',
    authorization_expired:
      'The recorded payment authorization has expired. Obtain a new signed authorization before enabling automatic payments.',
    authorization_used:
      'The recorded payment authorization has already been used. Obtain a new signed authorization before enabling automatic payments.',
    off_session_failed:
      'The saved-card payment failed. The invoice remains unpaid; review the failure and use another payment method or retry after resolving the issue.',
    stripe_unreachable:
      'Stripe could not be reached. The invoice remains unpaid and no duplicate charge was submitted.',
    payment_attempt_conflict:
      'Another saved-card attempt for this invoice is being recorded. Refresh the invoice before trying again.',
    stripe_not_configured: 'Stripe is not configured.',
    electronic_signing_not_activated: 'Live electronic signing is not activated for this environment.',
    packet_has_no_documents:
      'This packet has no owner-approved documents. Add approved documents before sending it.',
    packet_not_found: 'That document packet could not be found or is not active.',
    document_variables_missing:
      'Required agreement details are missing. Fill the highlighted fields or select the correct customer, booking, and property.',
    invoice_not_payable: 'This invoice is not payable in its current state.',
    invoice_not_sendable: 'Only open, partially paid or overdue invoices can be emailed.',
    invoice_paid: 'This invoice has no outstanding balance.',
    customer_email_missing: 'The customer has no email address on file.',
    customer_email_invalid: 'The customer email address is not valid.',
    invoice_email_failed: 'The invoice email could not be sent. Check the Resend configuration and try again.',
    invoice_document_failed: 'The invoice PDF could not be generated.',
    payment_link_failed: 'The secure Stripe payment link could not be created. No email was sent.',
    invoice_session_unverified: 'The existing Stripe session could not be verified. Try again.',
    invoice_payment_processing: 'A saved-card payment for this invoice is already processing. Wait for the provider result or reconcile it before another charge.',
    invoice_not_paid: 'Only a paid invoice can produce a payment receipt.',
    entitlement_preview_required: 'Preview the benefit before applying it.',
    entitlement_not_found: 'That benefit could not be found.',
    promotion_inactive: 'That promotion is not active.',
    promotion_not_percent: 'This persistent benefit requires a percentage promotion.',
    customer_email_required: 'The customer needs an email address for a payment link.',
    reserved: 'This gift is reserved by an active booking.',
    redeemed: 'This gift has already been redeemed.',
    insufficient_balance: 'The redemption exceeds the available gift balance.',
    not_active_yet: 'This gift is not active yet.',
    d1_confirm_failed: 'Calendar confirmed, but the local appointment record failed. Retry safely.',
    recurring_scheduling_gated:
      'Recurring scheduling is temporarily disabled in this deployment. Existing plans and appointments are unchanged. Ask the owner to enable recurring scheduling.',
    recurring_property_location_missing:
      'The property address could not be located for scheduling. Check the saved address or add the map coordinates, then use Sync.',
    recurring_property_coordinates_missing:
      'The property has no usable map coordinates. Correct the saved property location, then use Sync.',
    recurring_geocoder_unavailable:
      'The address lookup provider was unavailable. Correct the property manually or retry Sync later.',
    recurring_anchor_in_past_unscheduled:
      'The saved start date is in the past and no visit was scheduled for it. Choose the next intended future service date under Edit schedule & recurring pricing, then save again. Historical visits, invoices and payments are preserved.',
    recurring_schedule_conflict:
      'The requested schedule could not be established without a conflict. Review the plan’s conflict detail; no existing future visit was removed.',
    recurring_assigned_crew_count:
      'Select exactly the assigned crew size, or leave every crew member unchecked to auto-assign the bookable roster.',
    recurring_assigned_crew_unavailable:
      'One or more selected crew members are not active and bookable for this branch. Choose active crew or leave the selection empty.',
    recurring_assigned_crew_invalid:
      'The assigned crew selection was invalid. Use the crew checkboxes and save again.',
    contact_in_use: 'That email or phone belongs to another customer.',
    customer_archived:
      'This customer is archived. Restore the customer before creating a new booking.',
    appointment_not_reschedulable:
      'This appointment is not linked to a reservation request, so it cannot be moved here. Use the recurring schedule controls in Jobs & Team.',
    appointment_not_cancellable:
      'This appointment is not linked to a reservation request or recurring plan, so it cannot be cancelled here.',
    recurring_occurrence_not_scheduled: 'That recurring visit is no longer in a schedulable state.',
    recurring_occurrence_date_conflict: 'Another recurring visit already exists on that date.',
    recurring_occurrence_time_required: 'Choose a valid new date and start time.',
    recurring_occurrence_in_past: 'The new recurring date cannot be in the past.',
    crew_not_feasible:
      'That exact crew set is not feasible for this job. Review qualifications, availability, travel and crew size.',
    crew_selection_invalid: 'Select between one and the maximum crew size.',
    appointment_already_assigned:
      'This appointment already has a crew. Use Jobs & Team to change an established assignment.',
    active_request_must_close_or_cancel:
      'An active request with a held or confirmed appointment must be closed or cancelled before it can be archived.',
    request_not_approvable: 'Only pending, unclosed requests can be approved.',
    request_not_deniable: 'Only pending requests without an appointment can be denied.',
    paid_request_requires_refund_review:
      'This request has a payment. Refund review is required before it can be denied.',
    recurring_plan_records_are_not_test_data:
      'Recurring-plan appointments cannot be marked as disposable test data.',
    legal_hold_active: 'A legal hold prevents deletion of this protected record until the hold is released.',
  };
  return messages[code] ?? titleCase(code);
}

let stepUpPromise: Promise<boolean> | null = null;

async function confirmStepUp(): Promise<boolean> {
  if (!actor?.mfaEnabled) return false;
  if (stepUpPromise) return stepUpPromise;
  stepUpPromise = (async () => {
    try {
      const started = await api<{
        challengeToken?: string;
        mfaMethod?: 'totp' | 'email';
        expiresAt?: string;
      }>('/api/admin/auth', {
        method: 'POST',
        body: JSON.stringify({ action: 'step_up_start' }),
      });
      if (!started.challengeToken) throw new Error('mfa_challenge_invalid');
      const code = await adminPrompt({
        title: 'Confirm your identity',
        body:
          started.mfaMethod === 'email'
            ? '<p>A six-digit verification code was sent to your administrator email.</p><p class="admin-muted">This extra check is only used for sensitive security actions.</p>'
            : '<p>Enter the current code from your authenticator app.</p><p class="admin-muted">This extra check is only used for sensitive security actions.</p>',
        label: started.mfaMethod === 'email' ? 'Email verification code' : 'Authenticator code',
        inputMode: 'numeric',
        maxLength: 6,
        placeholder: '6-digit code',
        confirmLabel: 'Confirm identity',
      });
      if (!code) {
        setAppError('A fresh verification code is required for this sensitive action.');
        return false;
      }
      await api('/api/admin/auth', {
        method: 'POST',
        body: JSON.stringify({
          action: 'step_up_verify',
          challengeToken: started.challengeToken,
          code,
        }),
      });
      setSuccess('Identity confirmed. Continuing the sensitive action.');
      return true;
    } catch (error) {
      setAppError(friendly(error));
      return false;
    } finally {
      stepUpPromise = null;
    }
  })();
  return stepUpPromise;
}

async function api<T>(path: string, init: RequestInit = {}, stepUpRetried = false): Promise<T> {
  (window as unknown as { __ssAdminCsrf?: string }).__ssAdminCsrf = csrf;
  const headers = new Headers(init.headers);
  headers.set('Accept', 'application/json');
  if (init.body) headers.set('Content-Type', 'application/json');
  if (csrf && init.method && init.method !== 'GET') headers.set('X-CSRF-Token', csrf);
  const response = await fetch(path, { ...init, headers, credentials: 'same-origin' });
  const data = (await response.json().catch(() => ({}))) as T & { ok?: boolean; error?: string; details?: string[] };
  if (
    response.status === 403 &&
    data.error === 'mfa_step_up_required' &&
    !stepUpRetried &&
    path !== '/api/admin/auth'
  ) {
    if (await confirmStepUp()) return api<T>(path, init, true);
  }
  if (!response.ok || data.ok === false) {
    const error = new Error(data.error || `HTTP ${response.status}`) as Error & {
      details?: string[];
      status?: number;
    };
    error.details = Array.isArray(data.details) ? data.details : [];
    error.status = response.status;
    throw error;
  }
  return data;
}

function showGate(mode: GateMode): void {
  if (gate) gate.hidden = false;
  if (app) app.hidden = true;
  for (const [form, visible] of [
    [setupForm, mode === 'setup'],
    [loginForm, mode === 'login'],
    [forgotForm, mode === 'forgot'],
    [mfaForm, mode === 'mfa'],
    [inviteForm, mode === 'invite'],
    [resetForm, mode === 'reset'],
  ] as Array<[HTMLFormElement | null, boolean]>) {
    if (form) form.hidden = !visible;
  }
  if (mode === 'mfa') configureMfaGate();
  if (gateStatus) {
    gateStatus.textContent = {
      setup: 'First-run owner enrollment.',
      login: 'Sign in to continue.',
      forgot: 'Request a single-use password reset link.',
      mfa: 'Enter your second factor to continue.',
      invite: 'Create your administrator account.',
      reset: 'Choose a new password.',
    }[mode];
  }
}

function can(permission: string): boolean {
  return actor?.role === 'owner' || Boolean(actor?.permissions.includes(permission));
}

function alertBranchLabel(branchId: unknown): string {
  if (String(branchId ?? '') === 'branch_pensacola') return 'Pensacola';
  if (String(branchId ?? '') === 'branch_tampa') return 'Tampa Bay';
  return 'All branches';
}

function isUnreadAlert(alert: Record<string, unknown>): boolean {
  const status = String(alert.status ?? 'new');
  if (status === 'new') return true;
  const acknowledged = String(alert.acknowledgedAt ?? '');
  const lastSeen = String(alert.lastSeen ?? '');
  return status === 'acknowledged' && Boolean(acknowledged && lastSeen && lastSeen > acknowledged);
}

function updateNotificationBadge(): void {
  const unread = notificationAlerts.filter(isUnreadAlert).length;
  if (bellCount) {
    bellCount.textContent = String(unread);
    bellCount.hidden = unread === 0;
  }
  if (bell) bell.setAttribute('aria-label', unread ? `Notifications, ${unread} unread` : 'Notifications');
  if (notificationSummary) {
    notificationSummary.textContent = unread
      ? `${unread} unread of ${notificationAlerts.length} actionable notification${notificationAlerts.length === 1 ? '' : 's'}.`
      : notificationAlerts.length
        ? `All ${notificationAlerts.length} actionable notification${notificationAlerts.length === 1 ? '' : 's'} read. Underlying records are unchanged.`
        : 'No actionable notifications.';
  }
}

function renderNotifications(): void {
  updateNotificationBadge();
  if (!notificationList) return;
  if (!notificationAlerts.length) {
    notificationList.innerHTML = '<p class="admin-muted">No actionable notifications. Operational records are still available in their sections.</p>';
    return;
  }
  notificationList.innerHTML = notificationAlerts.map((alert, index) => {
    const unread = isUnreadAlert(alert);
    const timestamp = String(alert.lastSeen ?? alert.firstSeen ?? '');
    return `<div class="admin-notification-item${unread ? ' is-unread' : ''}">
      <button class="admin-notification-item__main" type="button" data-admin-notification-open="${index}">
        <span class="admin-notification-item__title">${esc(alert.title ?? alert.message ?? 'Operational notification')}</span>
        <span class="admin-notification-item__detail">${esc(alert.explanation ?? alert.message ?? '')}</span>
        <span class="admin-notification-item__meta">${esc(timestamp ? dateTime(timestamp) : 'No timestamp')} · ${esc(alertBranchLabel(alert.branchId))} · ${esc(unread ? 'Unread' : titleCase(String(alert.status ?? 'read')))}</span>
      </button>
      <button class="btn btn--ghost btn--small" type="button" data-admin-notification-read="${index}" aria-label="Mark notification as read">Mark read</button>
    </div>`;
  }).join('');
}

function applyNotifications(alerts: Array<Record<string, unknown>>): void {
  notificationAlerts = alerts;
  notificationsLoaded = true;
  renderNotifications();
}

async function loadNotifications(force = false): Promise<void> {
  if (notificationsLoaded && !force) return;
  const data = await api<{ alerts?: Array<Record<string, unknown>> }>('/api/admin/overview');
  applyNotifications(data.alerts ?? []);
}

function closeNotificationPanel(): void {
  if (notificationPanel) notificationPanel.hidden = true;
  if (bell) bell.setAttribute('aria-expanded', 'false');
}

function toggleNotificationPanel(): void {
  if (!notificationPanel) return;
  const open = notificationPanel.hidden;
  notificationPanel.hidden = !open;
  if (bell) bell.setAttribute('aria-expanded', String(open));
  if (open) {
    void loadNotifications(true).catch((error) => setAppError(friendly(error)));
    renderNotifications();
  }
}

async function markNotificationRead(index: number): Promise<void> {
  const alert = notificationAlerts[index];
  if (!alert) return;
  if (isUnreadAlert(alert)) {
    try {
      await api('/api/admin/overview', {
        method: 'POST',
        body: JSON.stringify({
          action: 'acknowledge',
          alertKey: String(alert.key ?? ''),
          title: String(alert.title ?? ''),
          kind: String(alert.kind ?? ''),
        }),
      });
      alert.status = 'acknowledged';
      alert.acknowledgedAt = new Date().toISOString();
    } catch (error) {
      setAppError(friendly(error));
    }
  }
  renderNotifications();
}

async function openNotification(index: number): Promise<void> {
  const alert = notificationAlerts[index];
  if (!alert) return;
  await markNotificationRead(index);
  closeNotificationPanel();
  const view = String(alert.view ?? 'overview');
  const key = String(alert.key ?? '');
  const filter = String(alert.filter ?? '');
  const firstRecord = Array.isArray(alert.records) ? (alert.records[0] as Record<string, unknown> | undefined) : undefined;
  const recordId = String(firstRecord?.id ?? '');
  await loadView(view);
  if (key === 'requests.pending') {
    await loadCalendar('pending');
    return;
  }
  if (filter === 'checkout') {
    const select = document.querySelector<HTMLSelectElement>('[data-admin-checkout-filter]');
    if (select) {
      select.value = 'failed';
      checkoutSessionFilter = 'failed';
      renderCheckoutSessions();
    }
    return;
  }
  if (key === 'documents.unsigned' && recordId) {
    await openDocumentRequest(recordId).catch((error) => setAppError(friendly(error)));
    return;
  }
  if (key === 'finance.outstanding_invoices' && recordId) {
    await openInvoice(recordId).catch((error) => setAppError(friendly(error)));
    return;
  }
  if (recordId && ['requests.pending', 'staffing.pending', 'jobs.unassigned'].includes(key)) {
    if (key === 'requests.pending') await openRequest(recordId).catch((error) => setAppError(friendly(error)));
    else await openCalendarJob(recordId).catch((error) => setAppError(friendly(error)));
  }
}

async function markAllNotificationsRead(): Promise<void> {
  const unread = notificationAlerts.filter(isUnreadAlert);
  if (unread.length === 0) return;
  try {
    await api('/api/admin/overview', {
      method: 'POST',
      body: JSON.stringify({
        action: 'acknowledge_all',
        alerts: unread.map((alert) => ({
          key: String(alert.key ?? ''),
          title: String(alert.title ?? ''),
          kind: String(alert.kind ?? ''),
        })),
      }),
    });
    const stamp = new Date().toISOString();
    for (const alert of unread) {
      alert.status = 'acknowledged';
      alert.acknowledgedAt = stamp;
    }
    renderNotifications();
  } catch (error) {
    setAppError(friendly(error));
  }
}

function setMobileMenu(open: boolean): void {
  mobileMenuOpen = open;
  sidebar?.classList.toggle('is-open', open);
  if (mobileBackdrop) mobileBackdrop.hidden = !open;
  if (menuToggle) menuToggle.setAttribute('aria-expanded', String(open));
  document.body.classList.toggle('admin-menu-open', open);
}

function decorateResponsiveTables(root: ParentNode = document): void {
  for (const table of root.querySelectorAll<HTMLTableElement>('.admin-table:not([data-responsive-ready])')) {
    const headers = [...table.querySelectorAll('thead th')].map((header) => header.textContent?.trim() ?? '');
    for (const row of table.querySelectorAll('tbody tr')) {
      [...row.querySelectorAll<HTMLTableCellElement>('td')].forEach((cell, index) => {
        if (!cell.dataset.label) {
          const label = headers[index] || (cell.querySelector('input[type="checkbox"]') ? 'Select' : 'Detail');
          cell.dataset.label = label;
        }
      });
    }
    table.dataset.responsiveReady = 'true';
  }
}

function showApp(nextActor: AdminActor): void {
  if (nextActor.role === 'cleaner') {
    // Cleaners use the dedicated mobile employee portal, not the owner console.
    window.location.replace('/employee/');
    return;
  }
  actor = nextActor;
  if (gate) gate.hidden = true;
  if (app) app.hidden = false;
  setMobileMenu(false);
  closeNotificationPanel();
  setError();
  setAppError();
  if (userEl) userEl.textContent = `${nextActor.name} · ${nextActor.role}`;
  if (roleEl) roleEl.textContent = nextActor.role;
  if (nextActor.canSelectBranch && branchViewWrap && branchViewSelect) {
    branchViewWrap.hidden = false;
    branchViewSelect.value = nextActor.branchId ?? 'all';
  }
  for (const button of navButtons) {
    const permission = navPermission[button.dataset.adminNav ?? ''];
    button.hidden = Boolean(permission && !can(permission));
  }
  for (const button of primaryButtons) {
    const group = primaryGroups[button.dataset.adminPrimary ?? ''] ?? [];
    button.hidden = !group.some((view) => {
      const child = navButtons.find((item) => item.dataset.adminNav === view);
      return Boolean(child && !child.hidden);
    });
  }
  const shell = document.querySelector<HTMLElement>('.admin-shell');
  let collapsed = false;
  try {
    collapsed = window.localStorage.getItem('ss_admin_sidebar_collapsed') === '1';
  } catch {}
  shell?.classList.toggle('is-collapsed', collapsed);
  const collapseButton = document.querySelector<HTMLButtonElement>('[data-admin-sidebar-collapse]');
  if (collapseButton) {
    collapseButton.setAttribute('aria-pressed', String(collapsed));
    collapseButton.textContent = collapsed ? 'Expand menu' : 'Collapse menu';
  }
  for (const element of document.querySelectorAll<HTMLElement>('[data-admin-customer-new]')) {
    element.hidden = !can('customer.write');
  }
  for (const element of document.querySelectorAll<HTMLElement>('[data-admin-recurring-create], [data-admin-team-create]')) {
    element.hidden = !can('job.write');
  }
  for (const element of document.querySelectorAll<HTMLElement>('[data-admin-invoice-create]')) {
    element.hidden = !can('finance.write');
  }
  for (const element of document.querySelectorAll<HTMLElement>('[data-admin-invite-create], [data-admin-owner-section]')) {
    element.hidden = !can('admin.manage');
  }
  for (const element of document.querySelectorAll<HTMLElement>('[data-create-permission]')) {
    element.hidden = !can(element.dataset.createPermission ?? '');
  }
  const demoLaunch = document.querySelector<HTMLElement>('[data-admin-demo-launch]');
  if (demoLaunch) demoLaunch.hidden = actor?.role !== 'owner';
  const requestedView = viewFromLocation();
  const initialView =
    requestedView && (!navPermission[requestedView] || can(navPermission[requestedView]))
      ? requestedView
      : firstPermittedView();
  suppressViewHistory = true;
  const initialCustomerLocation =
    initialView === 'customers' ? customerFromLocation() : { customerId: '', tab: 'overview' as Customer360TabId };
  preserveCustomerLocation = Boolean(initialCustomerLocation.customerId);
  if (initialView === 'customers') initCustomerDirectoryFromLocation();
  void loadView(initialView)
    .then(async () => {
      if (initialView === 'customers' && initialCustomerLocation.customerId) {
        await openCustomer(initialCustomerLocation.customerId, initialCustomerLocation.tab, { history: 'none' });
      }
    })
    .catch((error) => setAppError(friendly(error)))
    .finally(() => {
      suppressViewHistory = false;
      preserveCustomerLocation = false;
    });
}

function applySession(data: { actor?: AdminActor; csrf?: string }): boolean {
  csrf = data.csrf ?? '';
  if (!data.actor) return false;
  showApp(data.actor);
  return true;
}

async function loadAuth(): Promise<void> {
  const params = new URLSearchParams(window.location.search);
  inviteToken = params.get('invite') ?? '';
  resetToken = params.get('reset') ?? '';
  if (inviteToken || resetToken) {
    // Remove the one-time secret from the address bar and session history.
    window.history.replaceState({}, '', '/admin/');
  }
  if (inviteToken) return showGate('invite');
  if (resetToken) {
    showGate('reset');
    try {
      const data = await api<{ valid?: boolean }>('/api/admin/auth', {
        method: 'POST',
        body: JSON.stringify({ action: 'reset_check', token: resetToken }),
      });
      if (!data.valid) {
        resetToken = '';
        setError('This reset link is invalid, expired or already used. Request a new one below.');
        showGate('forgot');
        setStatusMessage(forgotStatus, 'Enter your account email to receive a fresh single-use link.');
        return;
      }
      if (gateStatus) gateStatus.textContent = 'Choose a new password. This link works once and expires soon.';
    } catch {
      if (gateStatus) gateStatus.textContent = 'Choose a new password.';
    }
    return;
  }
  try {
    const data = await api<{ setupRequired?: boolean; authenticated?: boolean; actor?: AdminActor; csrf?: string }>(
      '/api/admin/auth',
    );
    csrf = data.csrf ?? '';
    if (data.setupRequired) return showGate('setup');
    if (data.authenticated && data.actor) return showApp(data.actor);
    showGate('login');
  } catch (error) {
    if (gateStatus) gateStatus.textContent = friendly(error);
  }
}

function renderEmpty(container: HTMLElement, text: string): void {
  container.innerHTML = `<div class="admin-empty">${esc(text)}</div>`;
}

function renderTable(container: HTMLElement, columns: string[], rows: unknown[][], empty: string): void {
  if (rows.length === 0) return renderEmpty(container, empty);
  const head = columns.map((column) => `<th>${esc(column)}</th>`).join('');
  const body = rows.map((row) => `<tr>${row.map((cell) => `<td>${cell}</td>`).join('')}</tr>`).join('');
  container.innerHTML = `<div class="admin-table-scroll"><table class="admin-table"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}

function leadDetails(value: unknown): string {
  if (!value || typeof value !== 'object') return '';
  return Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined && item !== null && String(item).trim() !== '')
    .slice(0, 16)
    .map(([key, item]) => `<dt>${esc(titleCase(key))}</dt><dd>${esc(String(item))}</dd>`)
    .join('');
}

interface OverviewData {
  counts?: Record<string, number>;
  alerts?: Array<Record<string, unknown>>;
  alertHistory?: Array<Record<string, unknown>>;
  recentLeads?: Array<Record<string, unknown>>;
  today?: string;
  canViewFinance?: boolean;
  todaySchedule?: Array<Record<string, unknown>>;
  upcomingSchedule?: Array<Record<string, unknown>>;
  financeSummary?: {
    canView?: boolean;
    outstandingCount?: number;
    outstandingBalanceCents?: number;
    overdueCount?: number;
    overdueBalanceCents?: number;
    failedPaymentEvents?: number;
    overdueInvoices?: Array<Record<string, unknown>>;
  };
  tasks?: Array<Record<string, unknown>>;
  tasksSummary?: { open?: number; overdue?: number; dueToday?: number };
  workerStatus?: {
    latestRunStatus?: string | null;
    latestRunStartedAt?: string | null;
    unresolvedPlans?: number;
    verified?: boolean;
    awaitingScheduledVerification?: boolean;
  };
  recentPayments?: Array<Record<string, unknown>>;
  recentJobUpdates?: Array<Record<string, unknown>>;
  observability?: {
    openAlerts?: number;
    escalatedAlerts?: number;
    highSeverityAlerts?: number;
    oldestAcknowledgedAt?: string | null;
    workerVerified?: boolean;
    bookingAvailabilityHealthy?: boolean;
    notificationFailures?: number;
    paymentFailures?: number;
    note?: string;
  };
}

function appointmentRowHtml(
  appointment: Record<string, unknown>,
  options: { showDate?: boolean } = {},
): string {
  const customer =
    [appointment.first_name, appointment.last_name].filter(Boolean).join(' ') ||
    String(appointment.company_name ?? '') ||
    'Customer';
  const status = String(appointment.status ?? '');
  const customerId = String(appointment.customer_id ?? '');
  const jobId = String(appointment.id ?? '');
  const service = String(appointment.service_name || appointmentService(appointment));
  return `<div class="admin-today-row">
    <div class="admin-today-row__time"><strong>${esc(options.showDate ? shortDate(appointment.start_at, appointment.branch_id) : timeOnly(appointment.start_at, appointment.branch_id))}</strong><span class="admin-muted">${esc(options.showDate ? timeOnly(appointment.start_at, appointment.branch_id) : durationLabel(appointment.duration_minutes))}</span></div>
    <div class="admin-today-row__main">
      <p><strong>${esc(customer)}</strong> <span class="admin-status">${esc(titleCase(status))}</span>${Number(appointment.staffing_pending) === 1 ? ' <span class="admin-status admin-status--warn">Staffing needed</span>' : ''}</p>
      <p class="admin-muted">${esc(service)} · ${esc(String(appointment.assigned_names || 'Unassigned'))}${appointment.reference ? ` · ${esc(String(appointment.reference))}` : ''}</p>
    </div>
    <div class="admin-actions">${jobId ? `<button class="btn btn--ghost btn--small" type="button" data-admin-action="job-open" data-id="${esc(jobId)}">Open job</button>` : ''}${customerId ? `<button class="btn btn--ghost btn--small" type="button" data-admin-action="customer-open" data-id="${esc(customerId)}">Customer</button>` : ''}</div>
  </div>`;
}

function taskDueStatus(task: Record<string, unknown>): { label: string; overdue: boolean } {
  const due = String(task.due_date ?? '');
  if (!due) return { label: 'No due date', overdue: false };
  const today = centralTodayKey();
  const status = String(task.status ?? '');
  if (status === 'completed' || status === 'cancelled') return { label: `Due ${due}`, overdue: false };
  if (due < today) return { label: `Overdue · ${due}`, overdue: true };
  if (due === today) return { label: 'Due today', overdue: false };
  return { label: `Due ${shortDate(due)}`, overdue: false };
}

function renderTaskCards(
  container: HTMLElement,
  tasks: Array<Record<string, unknown>>,
  options: { canWrite: boolean; showCustomer?: boolean },
): void {
  if (tasks.length === 0) {
    renderEmpty(container, 'No tasks in this view.');
    return;
  }
  container.innerHTML = `<div class="admin-task-list">${tasks
    .map((task) => {
      const id = String(task.id ?? '');
      const status = String(task.status ?? 'open');
      const done = status === 'completed' || status === 'cancelled';
      const customer =
        [task.first_name, task.last_name].filter(Boolean).join(' ') || String(task.company_name ?? '');
      const due = taskDueStatus(task);
      const priority = String(task.priority ?? 'normal');
      const customerId = String(task.customer_id ?? '');
      const buttons = options.canWrite
        ? [
            done
              ? `<button class="btn btn--ghost btn--small" type="button" data-task-action="reopen" data-task-id="${esc(id)}">Reopen</button>`
              : `<button class="btn btn--secondary btn--small" type="button" data-task-action="complete" data-task-id="${esc(id)}">Complete</button>`,
            status === 'open'
              ? `<button class="btn btn--ghost btn--small" type="button" data-task-action="start" data-task-id="${esc(id)}">Start</button>`
              : '',
          ]
            .filter(Boolean)
            .join('')
        : '';
      return `<div class="admin-task${due.overdue ? ' is-overdue' : ''}${done ? ' is-done' : ''}" data-task-row="${esc(id)}">
        <div class="admin-task__main">
          <p><strong>${esc(task.title ?? 'Task')}</strong> <span class="admin-status">${esc(titleCase(status))}</span>${priority === 'high' || priority === 'urgent' ? ` <span class="admin-status admin-status--warn">${esc(titleCase(priority))}</span>` : ''}</p>
          ${task.detail ? `<p class="admin-muted">${esc(String(task.detail))}</p>` : ''}
          <p class="admin-muted">${esc(titleCase(task.category ?? 'follow_up'))}${customer ? ` · ${esc(customer)}` : ''}${task.assigned_name ? ` · ${esc(String(task.assigned_name))}` : ''}${task.quote_reference ? ` · ${esc(String(task.quote_reference))}` : ''}${options.showCustomer && customerId ? ` <button class="btn btn--ghost btn--small" type="button" data-admin-action="customer-open" data-id="${esc(customerId)}">Open customer</button>` : ''}</p>
        </div>
        <div class="admin-task__side">
          <span class="${due.overdue ? 'admin-error' : 'admin-muted'}">${esc(due.label)}</span>
          ${buttons ? `<div class="admin-actions">${buttons}</div>` : ''}
        </div>
      </div>`;
    })
    .join('')}</div>`;
}

function renderTodayActivity(data: OverviewData): void {
  const container = document.querySelector<HTMLElement>('[data-admin-recent-activity]');
  if (!container) return;
  const events: Array<{ at: string; html: string }> = [];
  for (const lead of data.recentLeads ?? []) {
    const name = [lead.first_name, lead.last_name].filter(Boolean).join(' ') || 'Unlinked inquiry';
    events.push({
      at: String(lead.created_at ?? ''),
      html: `<div class="admin-record"><p><strong>Inquiry received</strong> <span class="admin-status">${esc(titleCase(lead.status))}</span></p><p class="admin-muted">${esc(name)} · ${esc(titleCase(String(lead.request_type ?? '').replaceAll('_', ' ')))} · ${esc(dateTime(lead.created_at))}</p><div class="admin-actions"><button class="btn btn--ghost btn--small" type="button" data-admin-action="lead-open" data-id="${esc(lead.id ?? '')}">Open inquiry</button></div></div>`,
    });
  }
  for (const payment of data.recentPayments ?? []) {
    const name = [payment.first_name, payment.last_name].filter(Boolean).join(' ') || 'Customer';
    events.push({
      at: String(payment.received_at || payment.created_at || ''),
      html: `<div class="admin-record"><p><strong>Payment ${esc(titleCase(payment.status))}</strong> · ${esc(money(payment.amount_cents))}</p><p class="admin-muted">${esc(name)} · ${esc(titleCase(payment.provider))} · ${esc(dateTime(payment.received_at || payment.created_at))}</p><div class="admin-actions">${payment.invoice_id ? `<button class="btn btn--ghost btn--small" type="button" data-admin-action="invoice-open" data-id="${esc(payment.invoice_id)}">Open invoice</button>` : ''}${payment.customer_id ? `<button class="btn btn--ghost btn--small" type="button" data-admin-action="customer-open" data-id="${esc(payment.customer_id)}">Customer</button>` : ''}</div></div>`,
    });
  }
  for (const job of data.recentJobUpdates ?? []) {
    const name = [job.first_name, job.last_name].filter(Boolean).join(' ') || 'Customer';
    events.push({
      at: String(job.updated_at || job.start_at || ''),
      html: `<div class="admin-record"><p><strong>Service ${esc(titleCase(job.status))}</strong></p><p class="admin-muted">${esc(name)} · ${esc(String(job.reference ?? ''))} · ${esc(dateTime(job.start_at, job.branch_id))}</p><div class="admin-actions"><button class="btn btn--ghost btn--small" type="button" data-admin-action="job-open" data-id="${esc(job.id ?? '')}">Open job</button></div></div>`,
    });
  }
  events.sort((left, right) => right.at.localeCompare(left.at));
  if (events.length === 0) {
    renderEmpty(container, 'No recent operational activity is recorded.');
    return;
  }
  container.innerHTML = events.slice(0, 10).map((event) => event.html).join('');
}

async function loadOverview(): Promise<void> {
  const data = await api<OverviewData>('/api/admin/overview');
  const counts = data.counts ?? {};
  const finance = data.financeSummary;
  const summarize = data.tasksSummary ?? {};
  const kpis = document.querySelector<HTMLElement>('[data-admin-kpis]');
  if (kpis) {
    const cards: Array<[string, unknown, string, string]> = [
      ['Today\'s jobs', counts.todayJobs ?? 0, 'Scheduled today, including completed', 'calendar'],
      ['Tomorrow\'s jobs', counts.tomorrowJobs ?? 0, 'Scheduled tomorrow', 'calendar'],
      ['Pending reservations', counts.requests ?? 0, 'Excludes test and archived', 'calendar'],
      ['Unassigned jobs', counts.unassignedJobs ?? 0, 'Upcoming without crew', 'jobs'],
      ['Open leads', counts.leads ?? 0, 'Actionable non-reservation inquiries', 'leads'],
      ['Unsigned agreements', counts.unsignedAgreements ?? 0, 'Awaiting customer signature', 'documents'],
      ['Open tasks', summarize.open ?? 0, `${summarize.overdue ?? 0} overdue · ${summarize.dueToday ?? 0} due today`, 'leads'],
    ];
    if (data.canViewFinance && finance?.canView) {
      cards.push([
        'Outstanding invoices',
        finance.outstandingCount ?? 0,
        `${money(finance.outstandingBalanceCents ?? 0)} balance · ${finance.overdueCount ?? 0} overdue`,
        'finance',
      ]);
    }
    kpis.innerHTML = cards
      .map(
        ([label, value, detail, view]) =>
          `<button type="button" class="admin-card admin-kpi admin-kpi--action" data-admin-action="overview-open" data-view="${esc(view)}"><span class="admin-kpi__label">${esc(label)}</span><span class="admin-kpi__value">${esc(value)}</span><span class="admin-muted admin-kpi__detail">${esc(detail)}</span></button>`,
      )
      .join('');
  }
  const priorityQueue = document.querySelector<HTMLElement>('[data-admin-priority-queue]');
  if (priorityQueue) {
    const items: Array<{ label: string; count: number; detail: string; view: string; filter?: string }> = [];
    const overdueTasks = Number(summarize.overdue ?? 0);
    const dueTasks = Number(summarize.dueToday ?? 0);
    if (overdueTasks > 0) {
      items.push({ label: 'Overdue follow-ups', count: overdueTasks, detail: 'Past due human tasks', view: 'leads' });
    }
    if (dueTasks > 0) {
      items.push({ label: 'Tasks due today', count: dueTasks, detail: 'Complete or reschedule', view: 'leads' });
    }
    if (Number(counts.requests ?? 0) > 0) {
      items.push({ label: 'Pending reservations', count: Number(counts.requests ?? 0), detail: 'Need approval or decline', view: 'calendar', filter: 'pending' });
    }
    if (Number(counts.unassignedJobs ?? 0) > 0) {
      items.push({ label: 'Unassigned jobs', count: Number(counts.unassignedJobs ?? 0), detail: 'Upcoming with no crew', view: 'jobs' });
    }
    if (Number(counts.unsignedAgreements ?? 0) > 0) {
      items.push({ label: 'Unsigned agreements', count: Number(counts.unsignedAgreements ?? 0), detail: 'Awaiting customer signature', view: 'documents' });
    }
    if (Number(counts.staffingPending ?? 0) > 0) {
      items.push({ label: 'Staffing needed', count: Number(counts.staffingPending ?? 0), detail: 'Reservations short on crew', view: 'calendar' });
    }
    if (data.canViewFinance && finance?.canView) {
      if (Number(finance.overdueCount ?? 0) > 0) {
        items.push({ label: 'Overdue invoices', count: Number(finance.overdueCount ?? 0), detail: `${money(finance.overdueBalanceCents ?? 0)} past due`, view: 'finance' });
      }
      if (Number(finance.failedPaymentEvents ?? 0) > 0) {
        items.push({ label: 'Payment failures', count: Number(finance.failedPaymentEvents ?? 0), detail: 'Need reconciliation or retry', view: 'finance' });
      }
    }
    priorityQueue.innerHTML = items.length
      ? `<div class="admin-card admin-priority-queue"><div class="admin-detail-head"><h2 class="admin-section-title">Needs attention now</h2><span class="admin-muted">${items.length} exception${items.length === 1 ? '' : 's'}</span></div><div class="admin-priority-grid">${items
          .map(
            (item) =>
              `<button type="button" class="admin-priority-item" data-admin-action="overview-open" data-view="${esc(item.view)}"${item.filter ? ` data-filter="${esc(item.filter)}"` : ''}><span class="admin-priority-item__count">${esc(item.count)}</span><span><strong>${esc(item.label)}</strong><span class="admin-muted">${esc(item.detail)}</span></span></button>`,
          )
          .join('')}</div></div>`
      : '';
  }
  const todayDate = document.querySelector<HTMLElement>('[data-admin-today-date]');
  if (todayDate && data.today) {
    const parsed = new Date(`${data.today}T12:00:00Z`);
    todayDate.textContent = Number.isFinite(parsed.getTime())
      ? new Intl.DateTimeFormat('en-US', {
          weekday: 'long',
          month: 'long',
          day: 'numeric',
          year: 'numeric',
          timeZone: 'UTC',
        }).format(parsed)
      : data.today;
  }
  const todaySchedule = document.querySelector<HTMLElement>('[data-admin-today-schedule]');
  if (todaySchedule) {
    const rows = data.todaySchedule ?? [];
    todaySchedule.innerHTML = rows.length
      ? rows.map((appointment) => appointmentRowHtml(appointment)).join('')
      : '<div class="admin-empty">No appointments are scheduled for today.</div>';
  }
  const upcoming = document.querySelector<HTMLElement>('[data-admin-upcoming]');
  if (upcoming) {
    const rows = (data.upcomingSchedule ?? []).slice(0, 8);
    upcoming.innerHTML = rows.length
      ? rows.map((appointment) => appointmentRowHtml(appointment, { showDate: true })).join('')
      : '<div class="admin-empty">No upcoming appointments in the next seven days.</div>';
  }
  const taskSummaryEl = document.querySelector<HTMLElement>('[data-admin-today-task-summary]');
  if (taskSummaryEl) {
    taskSummaryEl.textContent = `${summarize.open ?? 0} open · ${summarize.overdue ?? 0} overdue · ${summarize.dueToday ?? 0} due today. Human follow-ups, separate from system alerts.`;
  }
  const todayTasks = document.querySelector<HTMLElement>('[data-admin-today-tasks]');
  if (todayTasks) {
    renderTaskCards(todayTasks, data.tasks ?? [], { canWrite: taskWriteAllowed(), showCustomer: true });
  }
  const financeCard = document.querySelector<HTMLElement>('[data-admin-finance-summary-card]');
  const financeBox = document.querySelector<HTMLElement>('[data-admin-finance-summary]');
  const canViewFinanceSummary = data.canViewFinance === true && finance?.canView === true;
  if (financeCard) financeCard.hidden = !canViewFinanceSummary;
  if (financeBox) {
    if (!canViewFinanceSummary || !finance) {
      financeBox.innerHTML = '';
    } else {
      const overdueRows = finance.overdueInvoices ?? [];
      financeBox.innerHTML = `<div class="admin-finance-snapshot">
        <div><span class="admin-muted">Outstanding</span><strong>${esc(money(finance.outstandingBalanceCents ?? 0))}</strong><span class="admin-muted">${esc(String(finance.outstandingCount ?? 0))} invoice(s)</span></div>
        <div><span class="admin-muted">Overdue</span><strong>${esc(money(finance.overdueBalanceCents ?? 0))}</strong><span class="admin-muted">${esc(String(finance.overdueCount ?? 0))} invoice(s)</span></div>
        <div><span class="admin-muted">Payment failures</span><strong>${esc(String(finance.failedPaymentEvents ?? 0))}</strong><span class="admin-muted">Need review</span></div>
      </div>
      ${overdueRows.length ? `<h4 style="margin:.75rem 0 .25rem;">Overdue invoices</h4>${overdueRows.slice(0, 5).map((invoice) => `<div class="admin-record"><p><strong>${esc(invoice.number ?? 'Invoice')}</strong> · ${esc(money(invoice.balance_cents ?? 0))}</p><p class="admin-muted">${esc([invoice.first_name, invoice.last_name].filter(Boolean).join(' ') || 'Customer')} · due ${esc(String(invoice.due_date ?? ''))}</p><div class="admin-actions"><button class="btn btn--ghost btn--small" type="button" data-admin-action="invoice-open" data-id="${esc(invoice.id ?? '')}">Open invoice</button></div></div>`).join('')}` : '<p class="admin-muted" style="margin-top:.75rem;">No overdue invoices.</p>'}`;
    }
  }
  renderTodayActivity(data);
  const health = document.querySelector<HTMLElement>('[data-admin-health-kpis]');
  if (health) {
    const workerStatus = data.workerStatus;
    const workerLabel = workerStatus?.verified
      ? `Verified by completed worker run${workerStatus.latestRunStartedAt ? ` · ${dateTime(workerStatus.latestRunStartedAt)}` : ''}`
      : workerStatus?.awaitingScheduledVerification
        ? 'Awaiting the next successful scheduled worker run'
        : workerStatus?.latestRunStatus
          ? `${titleCase(workerStatus.latestRunStatus)}${workerStatus.latestRunStartedAt ? ` · ${dateTime(workerStatus.latestRunStartedAt)}` : ''}`
          : 'No worker run recorded';
    health.innerHTML = [
      ['Customers', counts.customers ?? 0],
      ['Active gifts', counts.activeGifts ?? 0],
      ['Agreements awaiting signature', counts.unsignedAgreements ?? 0],
      ['Staffing issues', counts.staffingPending ?? 0],
      ['Failed communications', counts.failedCommunications ?? 0],
      ['Failed payment events', counts.failedPaymentEvents ?? 0],
      ['Booking recovery', counts.failedCommitments ?? 0],
      ['Financial reconciliation', counts.financialIssues ?? 0],
      ['Recurring plans needing sync', counts.failedWorkerRuns ?? 0],
      ['Recurring worker verification', workerLabel],
      ['Historical recurring failures', counts.failedWorkerRunsHistory ?? 0],
      ['Unresolved checkout failures', counts.failedCheckouts ?? 0],
      ['Historical checkout failures', counts.failedCheckoutsHistory ?? 0],
      ['Abandoned checkouts', counts.abandonedCheckouts ?? 0],
      ['Failed lead deliveries', counts.failedLeadDeliveries ?? 0],
      ['Open operational alerts', data.observability?.openAlerts ?? 0],
      ['Escalated acknowledged alerts', data.observability?.escalatedAlerts ?? 0],
      ['Booking availability health', data.observability?.bookingAvailabilityHealthy === true ? 'Healthy' : 'Check booking alert'],
      ['Observability note', data.observability?.note ?? 'Lightweight D1/probe-based health indicators.'],
    ].map(([label, value]) => `<div class="admin-record"><p><strong>${esc(value)}</strong> <span class="admin-muted">${esc(label)}</span></p></div>`).join('');
  }
  const alerts = document.querySelector<HTMLElement>('[data-admin-alerts]');
  if (alerts) {
    const rows = data.alerts ?? [];
    const history = data.alertHistory ?? [];
    alerts.innerHTML = rows.length
      ? `<div class="admin-card"><h2 class="admin-section-title">Operational alerts</h2><p class="admin-muted">System-generated exceptions. Tasks and follow-ups are human action items tracked separately above. Reading a notification does not resolve an unpaid invoice, failed booking or staffing conflict; each action opens the affected record.</p><div class="admin-attention-list">${rows
          .map((alert) => {
            const key = String(alert.key ?? alert.kind ?? '');
            const severity = String(alert.severity ?? 'medium');
            const status = titleCase(String(alert.status ?? 'new'));
            const records = Array.isArray(alert.records) ? (alert.records as Array<Record<string, unknown>>) : [];
            return `<details class="admin-alert admin-attention-item admin-alert--${esc(severity)}">
              <summary><span class="admin-status">${esc(status)}</span>${alert.escalated === true ? ' <span class="admin-status admin-status--warn">Escalated</span>' : ''} <strong>${esc(alert.title ?? alert.message ?? 'Operational alert')}</strong> ${alert.ownerLabel ? `<span class="admin-muted">· ${esc(String(alert.ownerLabel))}</span>` : ''} <span class="admin-muted">${esc(alert.message ?? '')}</span></summary>
              <div class="admin-alert__body">${alert.escalated === true ? `<p class="admin-warning">${esc(String(alert.escalationReason ?? 'Acknowledged alert exceeded the review window.'))}</p>` : ''}
                <p>${esc(alert.explanation ?? '')}</p>
                <dl class="admin-definition">
                  <dt>First seen</dt><dd>${esc(alert.firstSeen ? dateTime(alert.firstSeen) : 'Not recorded')}</dd>
                  <dt>Most recent</dt><dd>${esc(alert.lastSeen ? dateTime(alert.lastSeen) : 'Not recorded')}</dd>
                  <dt>Root cause</dt><dd>${esc(alert.rootCause ?? 'Review the affected records for the exact cause.')}</dd>
                  <dt>Recommended action</dt><dd>${esc(alert.recommendation ?? 'Open the affected area and review the records.')}</dd>
                </dl>
                ${records.length ? `<h4>Affected records</h4><ul class="admin-alert__records">${records.map((record) => `<li><strong>${esc(record.label ?? '')}</strong> <span class="admin-muted">${esc(record.detail ?? '')}</span>${record.id ? ` <button class="btn btn--ghost btn--small" type="button" data-admin-action="${key === 'documents.unsigned' ? 'alert-document-open' : key === 'finance.outstanding_invoices' ? 'alert-invoice-open' : 'request-open'}" data-id="${esc(record.id)}">Open</button>` : ''}</li>`).join('')}</ul>` : ''}
                <div class="admin-actions">
                  <button class="btn btn--primary btn--small" type="button" data-admin-action="overview-open" data-view="${esc(alert.view ?? 'overview')}" data-filter="${esc(alert.filter ?? '')}">Review area</button>
                  <button class="btn btn--ghost btn--small" type="button" data-admin-action="overview-recheck">Recheck now</button>
                  <button class="btn btn--ghost btn--small" type="button" data-admin-action="alert-action" data-key="${esc(key)}" data-alert-action="acknowledge" data-kind="${esc(alert.kind ?? '')}" data-title="${esc(alert.title ?? '')}">Acknowledge</button>
                  <button class="btn btn--ghost btn--small" type="button" data-admin-action="alert-action" data-key="${esc(key)}" data-alert-action="investigate" data-kind="${esc(alert.kind ?? '')}" data-title="${esc(alert.title ?? '')}">Investigating</button>
                  <button class="btn btn--secondary btn--small" type="button" data-admin-action="alert-action" data-key="${esc(key)}" data-alert-action="resolve" data-kind="${esc(alert.kind ?? '')}" data-title="${esc(alert.title ?? '')}">Resolve</button>
                  ${actor?.role === 'owner' ? `<button class="btn btn--ghost btn--small" type="button" data-admin-action="alert-action" data-key="${esc(key)}" data-alert-action="dismiss" data-kind="${esc(alert.kind ?? '')}" data-title="${esc(alert.title ?? '')}">Dismiss</button>` : ''}
                </div>
                <label class="admin-field--wide" style="display:block;margin-top:.5rem;">Resolution note (required when resolving)
                  <input data-alert-note="${esc(key)}" maxlength="1000" placeholder="What was wrong and what fixed it?" />
                </label>
                ${alert.resolutionNote ? `<p class="admin-muted">Resolved: ${esc(alert.resolutionNote)}</p>` : ''}
              </div>
            </details>`;
          })}</div></div>`
      : '<div class="admin-card"><h2 class="admin-section-title">Operational alerts</h2><p class="admin-muted">No system-generated operational exceptions need action.</p></div>';
    if (history.length) {
      alerts.insertAdjacentHTML(
        'beforeend',
        `<details class="admin-detail-toggle" style="margin-top:.75rem;"><summary>Resolved and dismissed alert history (${history.length})</summary>${history.map((entry) => `<div class="admin-record"><p><strong>${esc(entry.key)}</strong> <span class="admin-status">${esc(titleCase(String(entry.status)))}</span></p><p class="admin-muted">${esc(entry.note || 'No resolution note recorded.')} · ${esc(dateTime(entry.resolvedAt || entry.dismissedAt || entry.updatedAt || ''))}</p></div>`).join('')}</details>`,
      );
    }
  }
  const recent = document.querySelector<HTMLElement>('[data-admin-recent]');
  if (recent) {
    renderTable(recent, ['Date', 'Type', 'Customer', 'Email', 'Status', 'Reference'], (data.recentLeads ?? []).map((lead) => [
      esc(dateTime(lead.created_at)),
      esc(titleCase(String(lead.request_type ?? '').replaceAll('_', ' '))),
      esc([lead.first_name, lead.last_name].filter(Boolean).join(' ') || 'Unlinked lead'),
      esc(lead.email),
      `<span class="admin-status">${esc(titleCase(String(lead.status ?? '')))}</span>`,
      esc(lead.quote_reference),
    ]), 'No legitimate inquiries are waiting.');
  }
  applyNotifications(data.alerts ?? []);
}
function requestLocation(request: Record<string, unknown>): string {
  const joined = [request.line1, request.city].filter(Boolean).join(', ');
  if (joined) return joined;
  try {
    const payload = JSON.parse(String(request.payload_json ?? '{}')) as Record<string, unknown>;
    return String(payload.locationText ?? payload.location_text ?? 'Legacy request — address not linked');
  } catch {
    return 'Legacy request — address not linked';
  }
}

let weekOffset = 0;
let mobileDayKey = '';
let weekAppointments: Array<Record<string, unknown>> = [];
let weekEmployeeFilter = '';
let weekServiceFilter = '';
let weekStatusFilter = '';
let weekBranchFilter = '';
let weekConflictFilter = '';
let weekConflictIds = new Set<string>();

function computeCalendarConflicts(appointments: Array<Record<string, unknown>>): Set<string> {
  const active = appointments
    .filter((appointment) => ['pending', 'confirmed', 'in_progress'].includes(String(appointment.status ?? '')))
    .map((appointment) => ({
      id: String(appointment.id ?? ''),
      start: Date.parse(String(appointment.start_at ?? '')),
      end: Date.parse(String(appointment.end_at ?? '')),
      crew: String(appointment.assigned_names ?? '')
        .split(',')
        .map((name) => name.trim())
        .filter((name) => name && name.toLowerCase() !== 'unassigned'),
    }))
    .filter((entry) => entry.id && Number.isFinite(entry.start) && Number.isFinite(entry.end) && entry.crew.length > 0);
  const conflicts = new Set<string>();
  for (let left = 0; left < active.length; left += 1) {
    for (let right = left + 1; right < active.length; right += 1) {
      const a = active[left]!;
      const b = active[right]!;
      if (a.start >= b.end || b.start >= a.end) continue;
      if (!a.crew.some((name) => b.crew.includes(name))) continue;
      conflicts.add(a.id);
      conflicts.add(b.id);
    }
  }
  return conflicts;
}
type CalendarViewMode = 'day' | 'week' | 'month' | 'list';
let calendarViewMode: CalendarViewMode = 'week';
try {
  const savedCalendarView = window.localStorage.getItem('ss_admin_calendar_view');
  if (savedCalendarView === 'day' || savedCalendarView === 'week' || savedCalendarView === 'month' || savedCalendarView === 'list') {
    calendarViewMode = savedCalendarView;
  }
} catch {}
let calendarDayAnchor = '';
let calendarMonthAnchor = '';
let calendarListAnchor = '';
let loadedAppointments: Array<Record<string, unknown>> = [];
let appointmentStatusFilter = 'active';
let appointmentRangeFilter = '30';
let appointmentEmployeeFilter = '';
let appointmentServiceFilter = '';
let appointmentPage = 0;
const APPOINTMENT_PAGE_SIZE = 20;

function centralTodayKey(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Chicago',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function addDateKey(key: string, days: number): string {
  const date = new Date(`${key}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function weekDateKeys(): string[] {
  const today = centralTodayKey();
  const weekday = new Date(`${today}T12:00:00Z`).getUTCDay();
  const start = addDateKey(today, -weekday + weekOffset * 7);
  return Array.from({ length: 7 }, (_, index) => addDateKey(start, index));
}

function appointmentService(request: Record<string, unknown>): string {
  try {
    const payload = JSON.parse(String(request.request_payload ?? '{}')) as Record<string, unknown>;
    const raw = String(payload.service_label ?? payload.service_type ?? payload.serviceType ?? 'Cleaning');
    return raw.replaceAll('_', ' ').replaceAll('-', ' ').replace(/\b\w/g, (character) => character.toUpperCase());
  } catch {
    return 'Cleaning';
  }
}

function appointmentReference(appointment: Record<string, unknown>): string {
  const reference = String(appointment.reference ?? '').trim();
  if (reference && !/^RECURRING-rec_/i.test(reference)) return reference;
  const customer = [appointment.first_name, appointment.last_name].filter(Boolean).join(' ') || 'Recurring customer';
  return `${customer} · ${appointmentService(appointment)}`;
}

function appointmentBranchZone(branchId: unknown): string {
  return BRANCH_TIME_ZONES[String(branchId ?? '')] ?? 'America/Chicago';
}

function appointmentZoneLabel(branchId: unknown): string {
  return String(branchId ?? '') === 'branch_tampa' ? 'ET' : 'CT';
}

function appointmentDateKey(value: unknown, branchId?: unknown): string {
  const date = new Date(String(value ?? ''));
  if (!Number.isFinite(date.getTime())) return '';
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: appointmentBranchZone(branchId),
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function appointmentLocalHour(value: unknown, branchId?: unknown): number {
  const date = new Date(String(value ?? ''));
  if (!Number.isFinite(date.getTime())) return 12;
  const hour = new Intl.DateTimeFormat('en-US', {
    timeZone: appointmentBranchZone(branchId),
    hour: 'numeric',
    hourCycle: 'h23',
  }).format(date);
  return Number(hour) || 0;
}

function appointmentLocalTime(value: unknown, branchId?: unknown): string {
  const date = new Date(String(value ?? ''));
  if (!Number.isFinite(date.getTime())) return '';
  return new Intl.DateTimeFormat('en-US', {
    timeZone: appointmentBranchZone(branchId),
    hour: 'numeric',
    minute: '2-digit',
  }).format(date);
}

function appointmentTimeRange(appointment: Record<string, unknown>): string {
  const start = new Date(String(appointment.start_at ?? ''));
  const end = new Date(String(appointment.end_at ?? ''));
  if (!Number.isFinite(start.getTime())) return 'Time not recorded';
  const zone = appointmentZoneLabel(appointment.branch_id);
  return `${appointmentLocalTime(start, appointment.branch_id)}${
    Number.isFinite(end.getTime()) ? ` — ${appointmentLocalTime(end, appointment.branch_id)}` : ''
  } ${zone}`;
}

function appointmentStatusClass(status: string): string {
  if (status === 'confirmed') return 'is-confirmed';
  if (status === 'pending') return 'is-pending';
  if (status === 'in_progress') return 'is-progress';
  if (status === 'completed') return 'is-completed';
  if (status === 'cancelled' || status === 'no_show') return 'is-cancelled';
  return 'is-neutral';
}

function weekFilteredAppointments(): Array<Record<string, unknown>> {
  return weekAppointments.filter((appointment) => {
    const status = String(appointment.status ?? '');
    if (!weekStatusFilter && ['cancelled', 'no_show'].includes(status)) return false;
    if (weekStatusFilter && weekStatusFilter !== 'all' && status !== weekStatusFilter) return false;
    if (weekEmployeeFilter) {
      const assigned = String(appointment.assigned_names ?? '');
      if (!assigned.split(',').map((entry) => entry.trim()).includes(weekEmployeeFilter)) return false;
    }
    if (weekServiceFilter && appointmentService(appointment) !== weekServiceFilter) return false;
    if (weekBranchFilter && String(appointment.branch_id ?? '') !== weekBranchFilter) return false;
    if (weekConflictFilter === 'conflicts' && !weekConflictIds.has(String(appointment.id ?? ''))) return false;
    if (weekConflictFilter === 'clear' && weekConflictIds.has(String(appointment.id ?? ''))) return false;
    return true;
  });
}

function refreshWeekFilterOptions(): void {
  const employeeSelect = document.querySelector<HTMLSelectElement>('[data-admin-week-employee]');
  if (employeeSelect) {
    const names = new Set<string>();
    for (const appointment of weekAppointments) {
      for (const name of String(appointment.assigned_names ?? '').split(',').map((entry) => entry.trim()).filter(Boolean)) {
        names.add(name);
      }
    }
    const current = employeeSelect.value;
    employeeSelect.innerHTML = `<option value="">All employees</option>${[...names].sort().map((name) => `<option value="${esc(name)}">${esc(name)}</option>`).join('')}`;
    employeeSelect.value = names.has(current) ? current : '';
    weekEmployeeFilter = employeeSelect.value;
  }
  const serviceSelect = document.querySelector<HTMLSelectElement>('[data-admin-week-service]');
  if (serviceSelect) {
    const services = new Set(weekAppointments.map((appointment) => appointmentService(appointment)));
    const current = serviceSelect.value;
    serviceSelect.innerHTML = `<option value="">All services</option>${[...services].sort().map((name) => `<option value="${esc(name)}">${esc(name)}</option>`).join('')}`;
    serviceSelect.value = services.has(current) ? current : '';
    weekServiceFilter = serviceSelect.value;
  }
}

const weekAppointmentIndex = new Map<string, Record<string, unknown>>();
const weekCycleIndices = new Map<string, number>();

function appointmentRecurring(appointment: Record<string, unknown>): boolean {
  return Boolean(appointment.recurring_plan_id || appointment.recurring_occurrence_id)
    || /^RECURRING-rec_/i.test(String(appointment.reference ?? ''));
}

function appointmentCardMarkup(
  appointment: Record<string, unknown>,
  index: number,
  sectionKey: string,
): string {
  const id = String(appointment.id ?? '');
  weekAppointmentIndex.set(id, appointment);
  const status = String(appointment.status ?? 'pending');
  const customer = [appointment.first_name, appointment.last_name].filter(Boolean).join(' ') || 'Unlinked customer';
  const property = [appointment.line1, appointment.city].filter(Boolean).join(', ') || 'Property not linked';
  const current = weekCycleIndices.get(sectionKey) ?? 0;
  const hidden = current === index ? '' : ' hidden';
  const active = ['pending', 'confirmed', 'in_progress'].includes(status);
  const staffingPending = Number(appointment.staffing_pending) === 1;
  const actions = can('booking.write')
    ? `<div class="admin-appointment-actions">
        <button class="btn btn--ghost btn--small" type="button" data-admin-appointment-action="open" data-appointment-id="${esc(id)}">Open</button>
        <button class="btn btn--ghost btn--small" type="button" data-admin-appointment-action="customer" data-appointment-id="${esc(id)}"${appointment.customer_id ? '' : ' disabled'}>Customer</button>
        ${active ? `<button class="btn btn--ghost btn--small" type="button" data-admin-appointment-action="reschedule" data-appointment-id="${esc(id)}">Move</button>
        <button class="btn btn--ghost btn--small" type="button" data-admin-appointment-action="cancel" data-appointment-id="${esc(id)}">Cancel</button>` : ''}
        <button class="btn btn--ghost btn--small" type="button" data-admin-appointment-action="documents" data-appointment-id="${esc(id)}">Docs</button>
        <button class="btn btn--ghost btn--small" type="button" data-admin-appointment-action="invoice" data-appointment-id="${esc(id)}">Invoice</button>
      </div>`
    : '';
  return `<article class="admin-appointment-card ${appointmentStatusClass(status)}" tabindex="0" role="button" draggable="${active && can('booking.write') ? 'true' : 'false'}" data-week-appointment="${esc(id)}" data-week-section="${esc(sectionKey)}" data-week-index="${index}" data-admin-action="appointment-open" data-request="${esc(appointment.booking_request_id ?? '')}" aria-label="${esc(`${appointmentTimeRange(appointment)} ${customer} ${appointmentService(appointment)}${appointmentRecurring(appointment) ? ' recurring' : ''}`)}"${hidden}>
    <p class="admin-appointment-card__time">${esc(appointmentTimeRange(appointment))}</p>
    <p class="admin-appointment-card__customer">${esc(customer)}</p>
    <p class="admin-appointment-card__service">${esc(appointmentService(appointment))}${appointmentRecurring(appointment) ? ' · Recurring' : ''}</p>
    <p class="admin-appointment-card__meta">Crew: ${esc(String(appointment.assigned_names || 'Unassigned'))}</p>
    <p class="admin-appointment-card__meta">${esc(property)}</p>
    <span class="admin-appointment-card__status">${esc(titleCase(status.replaceAll('_', ' ')))}</span>
    ${staffingPending ? '<span class="admin-appointment-card__warning">Staffing required</span>' : ''}
    ${weekConflictIds.has(id) ? '<span class="admin-appointment-card__conflict">Crew conflict</span>' : ''}
    <span class="admin-appointment-card__ref">${esc(appointmentReference(appointment))}</span>
    ${actions}
  </article>`;
}

function weekDateLabel(key: string): string {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(new Date(`${key}T12:00:00Z`));
}

function weekSectionMarkup(
  day: string,
  label: string,
  jobs: Array<Record<string, unknown>>,
): string {
  const sectionKey = `${day}-${label.toLowerCase()}`;
  const current = Math.min(weekCycleIndices.get(sectionKey) ?? 0, Math.max(0, jobs.length - 1));
  if (current !== (weekCycleIndices.get(sectionKey) ?? 0)) weekCycleIndices.set(sectionKey, current);
  const popover = jobs.length > 1
    ? `<div class="admin-week-popover">${jobs
        .map((job, index) => `<button type="button" class="admin-week-popover__row" data-week-select="${esc(sectionKey)}" data-week-index="${index}">
          <strong>${esc(appointmentLocalTime(job.start_at, job.branch_id))}</strong>
          <span>${esc([job.first_name, job.last_name].filter(Boolean).join(' ') || 'Unlinked customer')} — ${esc(appointmentService(job))}${appointmentRecurring(job) ? ' · Recurring' : ''}</span>
        </button>`)
        .join('')}</div>`
    : '';
  return `<div class="admin-week-section" data-week-drop="${esc(day)}">
    <div class="admin-week-section__head"><span>${esc(label)}</span><span class="admin-week-section__count">${jobs.length}</span></div>
    ${
      jobs.length
        ? `<div class="admin-week-stack" data-count="${jobs.length}">${jobs.map((job, index) => appointmentCardMarkup(job, index, sectionKey)).join('')}${popover}</div>
           ${jobs.length > 1 ? `<button class="admin-week-more" type="button" data-week-expand aria-expanded="false" aria-label="Show all ${jobs.length} appointments in this ${label.toLowerCase()} slot">+${jobs.length - 1}</button>` : ''}`
        : '<p class="admin-week-empty">No appointments</p>'
    }
  </div>`;
}

function renderWeekMobileDays(days: string[], byDay: Map<string, Array<Record<string, unknown>>>, today: string): string {
  if (!mobileDayKey || !days.includes(mobileDayKey)) {
    mobileDayKey = days.includes(today) ? today : days[0] ?? '';
  }
  const selector = `<div class="admin-week-mobile-days" role="tablist" aria-label="Choose a day">${days.map((day) => {
    const jobs = byDay.get(day) ?? [];
    const dayLabel = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short' }).format(new Date(`${day}T12:00:00Z`));
    const dateLabel = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' }).format(new Date(`${day}T12:00:00Z`));
    return `<button type="button" role="tab" data-week-mobile-day="${esc(day)}" aria-selected="${day === mobileDayKey}" class="${day === mobileDayKey ? 'is-selected' : ''}${day === today ? ' is-today' : ''}">
      <span>${esc(dayLabel)}</span><strong>${esc(dateLabel)}</strong><span class="admin-week-mobile-days__count">${jobs.length}</span>
    </button>`;
  }).join('')}</div>`;
  const jobs = (byDay.get(mobileDayKey) ?? []).sort((a, b) => String(a.start_at).localeCompare(String(b.start_at)));
  const morning = jobs.filter((appointment) => appointmentLocalHour(appointment.start_at, appointment.branch_id) < 12);
  const afternoon = jobs.filter((appointment) => appointmentLocalHour(appointment.start_at, appointment.branch_id) >= 12);
  return `${selector}<section class="admin-week-mobile-agenda${mobileDayKey === today ? ' is-today' : ''}">
    <header><h3>${esc(jobDateLabel(mobileDayKey))}</h3><span class="admin-status">${jobs.length} appointment${jobs.length === 1 ? '' : 's'}</span></header>
    <div class="admin-week-day__jobs">
      ${weekSectionMarkup(mobileDayKey, 'Morning', morning)}
      ${weekSectionMarkup(mobileDayKey, 'Afternoon', afternoon)}
    </div>
  </section>`;
}
function shiftDateKey(key: string, days: number): string {
  const date = new Date(`${key}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function shiftMonthKey(monthKey: string, delta: number): string {
  const [year, month] = monthKey.split('-').map(Number);
  const date = new Date(Date.UTC(year || new Date().getUTCFullYear(), (month || 1) - 1 + delta, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

function calendarAnchors(): { day: string; month: string; list: string } {
  const today = centralTodayKey();
  if (!calendarDayAnchor) calendarDayAnchor = today;
  if (!calendarMonthAnchor) calendarMonthAnchor = today.slice(0, 7);
  if (!calendarListAnchor) calendarListAnchor = today;
  return { day: calendarDayAnchor, month: calendarMonthAnchor, list: calendarListAnchor };
}

function calendarViewRange(): { from: string; to: string } {
  const today = centralTodayKey();
  const anchors = calendarAnchors();
  if (calendarViewMode === 'week') {
    const days = weekDateKeys();
    return {
      from: `${addDateKey(days[0] ?? today, -1)}T00:00:00.000Z`,
      to: `${addDateKey(days[6] ?? today, 1)}T23:59:59.999Z`,
    };
  }
  if (calendarViewMode === 'day') {
    return {
      from: `${shiftDateKey(anchors.day, -1)}T00:00:00.000Z`,
      to: `${shiftDateKey(anchors.day, 1)}T23:59:59.999Z`,
    };
  }
  if (calendarViewMode === 'month') {
    const [year, month] = anchors.month.split('-').map(Number);
    const first = `${anchors.month}-01`;
    const lastDay = new Date(Date.UTC(year || new Date().getUTCFullYear(), month || 1, 0)).getUTCDate();
    const last = `${anchors.month}-${String(lastDay).padStart(2, '0')}`;
    return {
      from: `${shiftDateKey(first, -1)}T00:00:00.000Z`,
      to: `${shiftDateKey(last, 1)}T23:59:59.999Z`,
    };
  }
  return {
    from: `${shiftDateKey(anchors.list, -1)}T00:00:00.000Z`,
    to: `${shiftDateKey(anchors.list, 61)}T23:59:59.999Z`,
  };
}

function syncCalendarViewControls(): void {
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-calendar-view-toggle]')) {
    const active = button.dataset.calendarViewToggle === calendarViewMode;
    button.classList.toggle('btn--secondary', active);
    button.classList.toggle('btn--ghost', !active);
    button.setAttribute('aria-pressed', String(active));
  }
}

function renderCalendarMonth(anchors: { month: string; day: string }): void {
  const target = document.querySelector<HTMLElement>('[data-admin-week-board]');
  if (!target) return;
  const filtered = weekFilteredAppointments();
  const byDay = new Map<string, Array<Record<string, unknown>>>();
  for (const appointment of filtered) {
    const key = appointmentDateKey(appointment.start_at, appointment.branch_id);
    if (!key) continue;
    const list = byDay.get(key) ?? [];
    list.push(appointment);
    byDay.set(key, list);
  }
  const [year, month] = anchors.month.split('-').map(Number);
  const firstOfMonth = new Date(Date.UTC(year || new Date().getUTCFullYear(), (month || 1) - 1, 1));
  const startOffset = firstOfMonth.getUTCDay();
  const daysInMonth = new Date(Date.UTC(year || new Date().getUTCFullYear(), month || 1, 0)).getUTCDate();
  const gridStart = shiftDateKey(`${anchors.month}-01`, -startOffset);
  const totalCells = Math.ceil((startOffset + daysInMonth) / 7) * 7;
  const today = centralTodayKey();
  const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const cells = Array.from({ length: totalCells }, (_, index) => {
    const key = shiftDateKey(gridStart, index);
    const jobs = (byDay.get(key) ?? []).sort((a, b) => String(a.start_at).localeCompare(String(b.start_at)));
    const inMonth = key.startsWith(anchors.month);
    const isToday = key === today;
    return `<div class="admin-month-cell${inMonth ? '' : ' is-outside'}${isToday ? ' is-today' : ''}">
      <button type="button" class="admin-month-cell__date" data-calendar-month-day="${esc(key)}" aria-label="Open ${esc(dateKeyLabel(key))} in day view"><span>${Number(key.slice(-2))}</span>${isToday ? '<em>Today</em>' : ''}</button>
      <div class="admin-month-cell__jobs">
        ${jobs.slice(0, 3).map((job) => `<button type="button" class="admin-month-chip admin-month-chip--${esc(String(job.status ?? 'pending'))}" data-calendar-month-appointment="${esc(String(job.id ?? ''))}" data-request="${esc(String(job.booking_request_id ?? ''))}" title="${esc(`${appointmentTimeRange(job)} ${[job.first_name, job.last_name].filter(Boolean).join(' ')} ${appointmentService(job)}`)}"><span>${esc(appointmentLocalTime(job.start_at, job.branch_id))}</span> ${esc([job.last_name, job.first_name].filter(Boolean).join(', ') || 'Customer')}</button>`).join('')}
        ${jobs.length > 3 ? `<button type="button" class="admin-month-more" data-calendar-month-day="${esc(key)}">+${jobs.length - 3} more</button>` : ''}
      </div>
    </div>`;
  }).join('');
  target.innerHTML = `<div class="admin-month-calendar" role="grid" aria-label="Monthly appointments">
    <div class="admin-month-weekdays" role="row">${weekdays.map((day) => `<span role="columnheader">${day}</span>`).join('')}</div>
    <div class="admin-month-grid" role="row">${cells}</div>
  </div>`;
  const label = document.querySelector<HTMLElement>('[data-admin-week-label]');
  if (label) {
    label.textContent = `${new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${anchors.month}-01T12:00:00Z`))} · ${filtered.length} appointment${filtered.length === 1 ? '' : 's'} · branch-local time`;
  }
}

function dateKeyLabel(key: string): string {
  return new Intl.DateTimeFormat('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${key}T12:00:00Z`));
}

function renderCalendarList(): void {
  const target = document.querySelector<HTMLElement>('[data-admin-week-board]');
  if (!target) return;
  const anchors = calendarAnchors();
  const filtered = weekFilteredAppointments()
    .filter((appointment) => {
      const key = appointmentDateKey(appointment.start_at, appointment.branch_id);
      return Boolean(key) && key >= anchors.list;
    })
    .sort((a, b) => String(a.start_at).localeCompare(String(b.start_at)));
  const label = document.querySelector<HTMLElement>('[data-admin-week-label]');
  if (label) {
    label.textContent = `Upcoming from ${dateKeyLabel(anchors.list)} · ${filtered.length} appointment${filtered.length === 1 ? '' : 's'} · branch-local time`;
  }
  target.innerHTML = filtered.length
    ? `<div class="admin-table-scroll"><table class="admin-table admin-calendar-list"><thead><tr><th>Date</th><th>Time</th><th>Customer</th><th>Service</th><th>Crew</th><th>Branch</th><th>Status</th><th></th></tr></thead><tbody>${filtered.map((appointment) => {
        const id = String(appointment.id ?? '');
        const status = String(appointment.status ?? 'pending');
        const customer = [appointment.first_name, appointment.last_name].filter(Boolean).join(' ') || 'Unlinked customer';
        const key = appointmentDateKey(appointment.start_at, appointment.branch_id);
        return `<tr><td>${esc(dateKeyLabel(key))}</td><td>${esc(appointmentTimeRange(appointment))}</td><td>${esc(customer)}</td><td>${esc(appointmentService(appointment))}${appointmentRecurring(appointment) ? ' · Recurring' : ''}</td><td>${esc(String(appointment.assigned_names || 'Unassigned'))}</td><td>${esc(titleCase(String(appointment.branch_id ?? '').replace('branch_', '')))}</td><td><span class="admin-status">${esc(titleCase(status.replaceAll('_', ' ')))}</span></td><td><button class="btn btn--ghost btn--small" type="button" data-calendar-list-open="${esc(id)}" data-request="${esc(String(appointment.booking_request_id ?? ''))}">Open</button></td></tr>`;
      }).join('')}</tbody></table></div>`
    : '<div class="admin-empty">No upcoming appointments match the current filters.</div>';
}

function renderCalendarBoard(appointments: Array<Record<string, unknown>>): void {
  syncCalendarViewControls();
  weekConflictIds = computeCalendarConflicts(appointments);
  if (calendarViewMode === 'week') {
    renderWeekBoard(appointments);
    return;
  }
  weekAppointments = appointments;
  weekAppointmentIndex.clear();
  refreshWeekFilterOptions();
  const target = document.querySelector<HTMLElement>('[data-admin-week-board]');
  if (!target) return;
  if (calendarViewMode === 'month') {
    renderCalendarMonth(calendarAnchors());
    return;
  }
  if (calendarViewMode === 'list') {
    renderCalendarList();
    return;
  }
  const anchors = calendarAnchors();
  const filtered = weekFilteredAppointments().filter(
    (appointment) => appointmentDateKey(appointment.start_at, appointment.branch_id) === anchors.day,
  ).sort((a, b) => String(a.start_at).localeCompare(String(b.start_at)));
  const morning = filtered.filter((appointment) => appointmentLocalHour(appointment.start_at, appointment.branch_id) < 12);
  const afternoon = filtered.filter((appointment) => appointmentLocalHour(appointment.start_at, appointment.branch_id) >= 12);
  const label = document.querySelector<HTMLElement>('[data-admin-week-label]');
  if (label) {
    label.textContent = `${dateKeyLabel(anchors.day)} · ${filtered.length} appointment${filtered.length === 1 ? '' : 's'} · branch-local time`;
  }
  target.innerHTML = `<div class="admin-calendar-day">
    <section class="admin-week-day is-today">
      <header><span>${esc(dateKeyLabel(anchors.day))}</span>${anchors.day === centralTodayKey() ? '<span class="admin-week-today">Today</span>' : ''}<span class="admin-status">${filtered.length} job${filtered.length === 1 ? '' : 's'}</span></header>
      <div class="admin-week-day__jobs">
        ${weekSectionMarkup(anchors.day, 'Morning', morning)}
        ${weekSectionMarkup(anchors.day, 'Afternoon', afternoon)}
      </div>
    </section>
  </div>`;
}

function renderWeekBoard(appointments: Array<Record<string, unknown>>): void {
  const target = document.querySelector<HTMLElement>('[data-admin-week-board]');
  if (!target) return;
  weekAppointments = appointments;
  weekAppointmentIndex.clear();
  refreshWeekFilterOptions();
  const days = weekDateKeys();
  const filtered = weekFilteredAppointments();
  const byDay = new Map<string, Array<Record<string, unknown>>>();
  for (const appointment of filtered) {
    const key = appointmentDateKey(appointment.start_at, appointment.branch_id);
    if (!key) continue;
    const list = byDay.get(key) ?? [];
    list.push(appointment);
    byDay.set(key, list);
  }
  const label = document.querySelector<HTMLElement>('[data-admin-week-label]');
  if (label) {
    const zone = weekBranchFilter ? appointmentZoneLabel(weekBranchFilter) : 'each branch’s local time';
    label.textContent = `${weekDateLabel(days[0] ?? centralTodayKey())} – ${weekDateLabel(days[6] ?? centralTodayKey())} · ${zone}${weekOffset === 0 ? ' · Current week' : ''}`;
  }
  const today = centralTodayKey();
  const mobile = window.matchMedia('(max-width: 48rem)').matches;
  if (mobile) {
    target.innerHTML = renderWeekMobileDays(days, byDay, today);
    return;
  }
  target.innerHTML = `<div class="admin-week-grid">${days.map((day) => {
    const jobs = (byDay.get(day) ?? []).sort((a, b) => String(a.start_at).localeCompare(String(b.start_at)));
    const morning = jobs.filter((appointment) => appointmentLocalHour(appointment.start_at, appointment.branch_id) < 12);
    const afternoon = jobs.filter((appointment) => appointmentLocalHour(appointment.start_at, appointment.branch_id) >= 12);
    const dayLabel = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short' }).format(new Date(`${day}T12:00:00Z`));
    const dateLabel = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' }).format(new Date(`${day}T12:00:00Z`));
    return `<section class="admin-week-day${day === today ? ' is-today' : ''}">
      <header><span>${esc(dayLabel)}</span><strong>${esc(dateLabel)}</strong>${day === today ? '<span class="admin-week-today">Today</span>' : ''}</header>
      <div class="admin-week-day__jobs">
        ${weekSectionMarkup(day, 'Morning', morning)}
        ${weekSectionMarkup(day, 'Afternoon', afternoon)}
      </div>
    </section>`;
  }).join('')}</div>`;
}

function appointmentLocalHhmm(value: unknown, branchId?: unknown): string {
  const date = new Date(String(value ?? ''));
  if (!Number.isFinite(date.getTime())) return '';
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: appointmentBranchZone(branchId),
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(date);
}

function zonedIso(date: string, time: string, timeZone: string): string {
  const [year, month, day] = date.split('-').map(Number);
  const [hour, minute] = time.split(':').map(Number);
  if (!year || !month || !day || !Number.isFinite(hour) || !Number.isFinite(minute)) return '';
  const guess = Date.UTC(year, month - 1, day, hour, minute, 0);
  const offsetAt = (timestamp: number): number => {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(new Date(timestamp));
    const map = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    const asUtc = Date.UTC(
      Number(map.year),
      Number(map.month) - 1,
      Number(map.day),
      Number(map.hour) % 24,
      Number(map.minute),
      Number(map.second),
    );
    return asUtc - timestamp;
  };
  let utc = guess - offsetAt(guess);
  utc = guess - offsetAt(utc);
  return new Date(utc).toISOString();
}

function calendarDialogContainer(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[data-admin-calendar-dialog]');
}

function closeCalendarDialog(): void {
  const container = calendarDialogContainer();
  if (container) container.innerHTML = '';
}

function openCalendarReschedule(appointment: Record<string, unknown>, proposedDate = ''): void {
  const container = calendarDialogContainer();
  if (!container || !can('booking.write')) return;
  const branchId = appointment.branch_id;
  const timeZone = appointmentBranchZone(branchId);
  const date = proposedDate || appointmentDateKey(appointment.start_at, branchId) || appointmentDateKey(new Date(), branchId);
  const time = appointmentLocalHhmm(appointment.start_at, branchId);
  const recurring = appointmentRecurring(appointment);
  const hasPlan = Boolean(appointment.recurring_plan_id && appointment.recurring_occurrence_id);
  const customer = [appointment.first_name, appointment.last_name].filter(Boolean).join(' ') || 'Unlinked customer';
  const property = [appointment.line1, appointment.city].filter(Boolean).join(', ') || 'Property not linked';
  container.innerHTML = `<div class="admin-calendar-dialog-card" role="dialog" aria-modal="true" aria-labelledby="calendar-reschedule-title">
    <div class="admin-detail-head"><h2 class="admin-section-title" id="calendar-reschedule-title">Reschedule appointment</h2><button class="btn btn--ghost btn--small" type="button" data-calendar-close>Close</button></div>
    <dl class="admin-definition">
      <dt>Customer</dt><dd>${esc(customer)}</dd>
      <dt>Service</dt><dd>${esc(appointmentService(appointment))}${recurring ? ' · Recurring' : ''}</dd>
      <dt>Property</dt><dd>${esc(property)}</dd>
      <dt>Current</dt><dd>${esc(appointmentTimeRange(appointment))}</dd>
      <dt>Duration</dt><dd>${esc(durationLabel(appointment.duration_minutes))}</dd>
      <dt>Crew</dt><dd>${esc(String(appointment.assigned_names || 'Unassigned'))}</dd>
      <dt>Branch time</dt><dd>${esc(timeZone)} (${esc(appointmentZoneLabel(branchId))})</dd>
    </dl>
    ${
      hasPlan
        ? `<div class="admin-calendar-scope"><p><strong>How would you like to change this recurring cleaning?</strong></p>
            <label><input type="radio" name="calendar-recurring-scope" value="occurrence" checked /> <span><strong>This appointment only</strong><br /><span class="admin-muted">Preserves the recurrence rule and every other appointment.</span></span></label>
            <label><input type="radio" name="calendar-recurring-scope" value="future" /> <span><strong>This appointment and future cleanings</strong><br /><span class="admin-muted">Applies the new date and time to the eligible future schedule. Completed and historical visits are never rewritten.</span></span></label>
          </div>`
        : ''
    }
    <form class="admin-form admin-form--grid" data-calendar-form="reschedule" data-appointment-id="${esc(String(appointment.id ?? ''))}">
      <label>New date <input name="date" type="date" value="${esc(date)}" required /></label>
      <label>Start time (${esc(appointmentZoneLabel(branchId))}) <input name="time" type="time" value="${esc(time)}" required /></label>
      ${
        recurring
          ? '<p class="admin-field--wide admin-muted">Recurring changes are validated against the branch calendar, operating hours and existing crew assignments. No customer email is sent by this action.</p>'
          : `<label class="admin-field--wide"><input type="checkbox" name="notify" value="yes" /> Email the customer after the move</label>`
      }
      <p class="admin-field--wide admin-muted">A drop or click is a proposal. The new date and exact start time are validated before anything changes.</p>
      <div class="admin-actions admin-field--wide"><button class="btn btn--primary btn--small" type="submit">Review and move appointment</button><button class="btn btn--ghost btn--small" type="button" data-calendar-close>Cancel</button></div>
    </form>
    <p class="admin-error" data-calendar-error role="alert"></p>
  </div>`;
  container.querySelector<HTMLElement>('[data-calendar-error]')!.textContent = '';
}

function openCalendarCancel(appointment: Record<string, unknown>): void {
  const container = calendarDialogContainer();
  if (!container || !can('booking.write')) return;
  const recurring = appointmentRecurring(appointment);
  const hasPlan = Boolean(appointment.recurring_plan_id);
  const customer = [appointment.first_name, appointment.last_name].filter(Boolean).join(' ') || 'Unlinked customer';
  container.innerHTML = `<div class="admin-calendar-dialog-card" role="dialog" aria-modal="true" aria-labelledby="calendar-cancel-title">
    <div class="admin-detail-head"><h2 class="admin-section-title" id="calendar-cancel-title">Cancel appointment</h2><button class="btn btn--ghost btn--small" type="button" data-calendar-close>Close</button></div>
    <dl class="admin-definition">
      <dt>Customer</dt><dd>${esc(customer)}</dd>
      <dt>Service</dt><dd>${esc(appointmentService(appointment))}${recurring ? ' · Recurring' : ''}</dd>
      <dt>Time</dt><dd>${esc(appointmentTimeRange(appointment))}</dd>
      <dt>Crew</dt><dd>${esc(String(appointment.assigned_names || 'Unassigned'))}</dd>
    </dl>
    ${
      hasPlan
        ? `<div class="admin-calendar-scope"><p><strong>Cancel this occurrence or the whole recurring plan?</strong></p>
            <label><input type="radio" name="calendar-cancel-scope" value="occurrence" checked /> <span><strong>This appointment only</strong><br /><span class="admin-muted">Cancels this visit and leaves the rest of the plan scheduled.</span></span></label>
            <label><input type="radio" name="calendar-cancel-scope" value="plan" /> <span><strong>Cancel the entire recurring plan</strong><br /><span class="admin-muted">Stops future visits. Completed and historical visits are preserved.</span></span></label>
          </div>`
        : ''
    }
    <form class="admin-form" data-calendar-form="cancel" data-appointment-id="${esc(String(appointment.id ?? ''))}">
      <label>Reason (optional) <input name="reason" maxlength="500" /></label>
      <label><input type="checkbox" name="notify" value="yes" /> Email the customer about this cancellation</label>
      <div class="admin-actions"><button class="btn btn--danger btn--small" type="submit">Review and cancel</button><button class="btn btn--ghost btn--small" type="button" data-calendar-close>Keep appointment</button></div>
    </form>
    <p class="admin-error" data-calendar-error role="alert"></p>
  </div>`;
}

async function openCalendarJob(appointmentId: string): Promise<void> {
  const container = calendarDialogContainer();
  if (!container) return;
  const data = await api<{
    job: Record<string, unknown>;
    invoice: Record<string, unknown> | null;
    documents: Array<Record<string, unknown>>;
    invoices?: Array<Record<string, unknown>>;
    payments?: Array<Record<string, unknown>>;
    photos?: Array<Record<string, unknown>>;
    communications?: Array<Record<string, unknown>>;
    crew?: Array<Record<string, unknown>>;
    changeOrders?: Array<Record<string, unknown>>;
    issueReports?: Array<Record<string, unknown>>;
    timeline?: Array<Record<string, unknown>>;
  }>(`/api/admin/bookings?view=job&appointmentId=${encodeURIComponent(appointmentId)}`);
  const job = data.job;
  const invoice = data.invoice;
  const customer = [job.first_name, job.last_name].filter(Boolean).join(' ') || 'Customer';
  const property = [job.property_label, job.line1, job.city, job.state, job.postal_code].filter(Boolean).join(', ');
  const service = String(job.service_name ?? job.service_code ?? 'Cleaning service');
  const documents = data.documents ?? [];
  const invoices = data.invoices ?? [];
  const payments = data.payments ?? [];
  const photos = data.photos ?? [];
  const communications = data.communications ?? [];
  const crew = data.crew ?? [];
  const changeOrders = data.changeOrders ?? [];
  const issueReports = data.issueReports ?? [];
  const timeline = data.timeline ?? [];
  container.innerHTML = `<div class="admin-calendar-dialog-card" role="dialog" aria-modal="true" aria-labelledby="calendar-job-title">
    <div class="admin-detail-head"><h2 class="admin-section-title" id="calendar-job-title">Job ${esc(String(job.reference ?? ''))}</h2><button class="btn btn--ghost btn--small" type="button" data-calendar-close>Close</button></div>
    ${Number(job.staffing_pending) === 1 ? `<div class="admin-warning"><strong>Additional cleaner required.</strong> ${esc(String(job.staffing_reason || 'The assigned crew cannot finish inside the operating window.'))} Assign an eligible cleaner before the service, or contact the customer with a reschedule or refund option. The appointment time and payment are preserved.</div>` : ''}
    <dl class="admin-definition">
      <dt>Customer</dt><dd>${esc(customer)}</dd>
      <dt>Property</dt><dd>${esc(property || 'Not linked')}</dd>
      <dt>Service</dt><dd>${esc(service)}</dd>
      <dt>Status</dt><dd>${esc(titleCase(String(job.status ?? '').replaceAll('_', ' ')))}</dd>
      <dt>Date</dt><dd>${esc(dateTime(job.start_at, job.branch_id))}</dd>
      <dt>Agreed price</dt><dd>${esc(Number(job.total_cents) > 0 ? money(job.total_cents) : 'Not recorded')}</dd>
      <dt>Crew</dt><dd>${esc(crew.length ? crew.map((member) => String(member.display_name ?? '')).join(', ') : String(job.assigned_names || 'Unassigned'))}</dd>
      <dt>Photos</dt><dd>${esc(String(photos.length))} linked</dd>
      <dt>Primary invoice</dt><dd>${invoice ? `${esc(invoice.number)} · ${esc(titleCase(String(invoice.status)))} · balance ${esc(money(invoice.balanceCents))}` : 'No invoice yet'}</dd>
    </dl>
    <h3>Crew issue reports</h3>
    ${issueReports.length ? `<div class="admin-history">${issueReports.map((report) => `<div class="admin-record"><p><strong>${esc(titleCase(report.category))}</strong> <span class="admin-status">${esc(titleCase(report.status))}</span></p><p>${esc(report.description)}</p><p class="admin-muted">${esc(String(report.reporter_name || 'Crew member'))} · ${esc(dateTime(report.created_at))}</p></div>`).join('')}</div>` : '<p class="admin-muted">No crew issue reports are recorded for this job.</p>'}
    <h3>Job photos</h3>
    ${photos.length ? `<div class="admin-job-photos">${photos.map((photo) => {
      const viewUrl = String(photo.viewUrl ?? '');
      const caption = String(photo.caption ?? '');
      const kind = String(photo.kind ?? 'photo');
      const uploadedBy = String(photo.uploaded_by_name ?? '');
      return `<figure class="admin-job-photo"><a href="${esc(viewUrl || '#')}" target="_blank" rel="noopener noreferrer">${viewUrl ? `<img src="${esc(viewUrl)}" alt="${esc(caption || `${titleCase(kind)} job photo`)}" loading="lazy" />` : '<span class="admin-muted">Photo recorded; signed preview unavailable because private photo storage is not configured on this deployment.</span>'}</a><figcaption><strong>${esc(titleCase(kind))}</strong>${caption ? ` \u00b7 ${esc(caption)}` : ''}<br /><span class="admin-muted">${uploadedBy ? `${esc(uploadedBy)} \u00b7 ` : ''}${esc(dateTime(photo.captured_at || photo.created_at))}</span></figcaption></figure>`;
    }).join('')}</div>` : '<p class="admin-muted">No before or after job photos are recorded.</p>'}
    <h3>Change orders</h3>
    ${changeOrders.length ? `<div class="admin-table-scroll"><table class="admin-table"><thead><tr><th>Reference</th><th>Status</th><th>Adjustment</th><th>Revised price</th><th>Actions</th></tr></thead><tbody>${changeOrders.map((row) => {
      const status = String(row.effective_status ?? row.status ?? '');
      const actions = [
        status === 'pending_approval' ? `<button class="btn btn--secondary btn--small" type="button" data-admin-action="change-order-approve" data-id="${esc(row.id)}" data-appointment="${esc(appointmentId)}">Approve</button>` : '',
        status === 'pending_approval' ? `<button class="btn btn--ghost btn--small" type="button" data-admin-action="change-order-decline" data-id="${esc(row.id)}" data-appointment="${esc(appointmentId)}">Decline</button>` : '',
        status === 'approved' ? `<button class="btn btn--primary btn--small" type="button" data-admin-action="change-order-send" data-id="${esc(row.id)}" data-appointment="${esc(appointmentId)}">Send for signature</button>` : '',
        row.signing_request_id ? `<button class="btn btn--ghost btn--small" type="button" data-admin-action="document-request-open" data-id="${esc(row.signing_request_id)}">Open agreement</button>` : '',
        status === 'signed' && !row.supplemental_invoice_id ? `<button class="btn btn--secondary btn--small" type="button" data-admin-action="change-order-invoice" data-id="${esc(row.id)}" data-appointment="${esc(appointmentId)}">Create supplemental invoice</button>` : '',
        row.supplemental_invoice_id ? `<button class="btn btn--ghost btn--small" type="button" data-admin-action="invoice-open" data-id="${esc(row.supplemental_invoice_id)}">Open supplemental invoice</button>` : '',
      ].filter(Boolean).join('');
      return `<tr><td>${esc(row.reference)}</td><td><span class="admin-status">${esc(titleCase(status))}</span></td><td>${esc(money(row.adjustment_cents))}</td><td>${esc(money(row.revised_price_cents))}</td><td><div class="admin-actions">${actions || '<span class="admin-muted">No action</span>'}</div></td></tr>`;
    }).join('')}</tbody></table></div>` : '<p class="admin-muted">No change orders are recorded for this job.</p>'}
    <details class="admin-detail-toggle" style="margin-top:.75rem;"><summary>Create change order</summary>
      <form class="admin-form" style="max-width:none" data-form="change-order-create">
        <input type="hidden" name="appointmentId" value="${esc(appointmentId)}" />
        <input type="hidden" name="customerId" value="${esc(String(job.customer_id ?? ''))}" />
        <label>Original scope <textarea name="originalScope" rows="2" maxlength="4000">${esc(service)}</textarea></label>
        <label>Revised / added scope <textarea name="revisedScope" rows="3" maxlength="4000" required></textarea></label>
        <label>Additional amount (USD, negative for a reduction) <input name="adjustment" type="number" step="0.01" required /></label>
        <label>Reason for the change <textarea name="reason" rows="2" maxlength="2000" required></textarea></label>
        <label>Effective date <input name="effectiveDate" type="date" value="${localToday(0)}" /></label>
        <button class="btn btn--primary btn--small" type="submit">Create change order for approval</button>
      </form>
    </details>
    <div data-change-order-result role="status" aria-live="polite"></div>
    <h3>Finance</h3>
    ${invoices.length ? `<div class="admin-table-scroll"><table class="admin-table"><thead><tr><th>Invoice</th><th>Type</th><th>Status</th><th>Total</th><th>Balance</th><th></th></tr></thead><tbody>${invoices.map((row) => `<tr><td>${esc(row.number)}</td><td>${esc(titleCase(String(row.invoice_role || 'primary')))}</td><td>${esc(titleCase(String(row.status)))}</td><td>${esc(money(row.total_cents))}</td><td>${esc(money(row.balance_cents))}</td><td><button class="btn btn--ghost btn--small" type="button" data-admin-action="invoice-open" data-id="${esc(row.id)}">Open</button></td></tr>`).join('')}</tbody></table></div>` : '<p class="admin-muted">No invoice is linked to this job.</p>'}
    ${payments.length ? `<div class="admin-history">${payments.map((payment) => `<div class="admin-record"><p><strong>${esc(money(payment.amount_cents))}</strong> · ${esc(titleCase(String(payment.status)))} · ${esc(titleCase(String(payment.provider)))}${Number(payment.tip_cents ?? 0) > 0 ? ` · ${esc(money(payment.tip_cents))} gratuity` : ''}</p><p class="admin-muted">${esc(dateTime(payment.received_at || payment.created_at))}</p></div>`).join('')}</div>` : '<p class="admin-muted">No payment is linked to this job.</p>'}
    <h3>Documents &amp; agreements</h3>
    ${documents.length ? `<div class="admin-table-scroll"><table class="admin-table"><thead><tr><th>Packet</th><th>Status</th><th>Executed</th><th></th></tr></thead><tbody>${documents.map((document) => `<tr><td>${esc(document.packet_name || document.bundle_code || 'Agreement')}</td><td>${esc(titleCase(String(document.status ?? '')))}</td><td>${esc(document.executed_at ? dateTime(document.executed_at) : '—')}</td><td>${document.executed_at ? `<a class="btn btn--ghost btn--small" href="/api/admin/documents?view=executed&id=${encodeURIComponent(String(document.id))}">Executed copy</a>` : ''}</td></tr>`).join('')}</tbody></table></div>` : '<p class="admin-muted">No document request is linked to this job.</p>'}
    <h3>Communications</h3>
    ${communications.length ? `<div class="admin-history">${communications.map((message) => `<div class="admin-record"><p><strong>${esc(titleCase(String(message.channel ?? '')))} ${esc(titleCase(String(message.direction ?? '')))}</strong> · ${esc(titleCase(String(message.status ?? '')))}</p><p class="admin-muted">${esc(message.subject || message.template || '')} · ${esc(dateTime(message.created_at))}</p></div>`).join('')}</div>` : '<p class="admin-muted">No communications are linked to this job.</p>'}
    <h3>Activity timeline</h3>
    ${timeline.length ? `<div class="admin-history">${timeline.map((event) => `<div class="admin-record"><p><strong>${esc(event.title)}</strong> <span class="admin-muted">· ${esc(dateTime(event.at))}</span></p><p class="admin-muted">${esc(event.detail)}</p></div>`).join('')}</div>` : '<p class="admin-muted">No activity is recorded for this job.</p>'}
    <div class="admin-actions" style="margin-top:1rem;">
      <button class="btn btn--secondary btn--small" type="button" data-calendar-job-action="customer" data-id="${esc(String(job.customer_id ?? ''))}">Open Customer</button>
      <button class="btn btn--primary btn--small" type="button" data-calendar-job-action="invoice" data-id="${esc(appointmentId)}">${invoice ? 'Open Invoice' : 'Create Invoice'}</button>
      <button class="btn btn--ghost btn--small" type="button" data-calendar-close>Close</button>
    </div>
  </div>`;
}

async function openCalendarJobInvoice(appointmentId: string): Promise<void> {
  const data = await api<{
    job: Record<string, unknown>;
    invoice: Record<string, unknown> | null;
  }>(`/api/admin/bookings?view=job&appointmentId=${encodeURIComponent(appointmentId)}`);
  if (data.invoice) {
    await loadView('finance');
    await openInvoice(String(data.invoice.id));
    return;
  }
  const job = data.job;
  const customer = [job.first_name, job.last_name].filter(Boolean).join(' ') || 'Customer';
  const service = String(job.service_name ?? job.service_code ?? 'Cleaning service');
  const total = Number(job.total_cents);
  if (!Number.isFinite(total) || total <= 0) {
    setAppError('This job has no agreed price snapshot, so an invoice cannot be created automatically.');
    return;
  }
  const confirmed = await adminConfirm({
    title: 'Create the invoice for this completed job?',
    body: `<p><strong>${esc(customer)}</strong> · ${esc(service)}</p><p>Completed ${esc(dateTime(job.start_at, job.branch_id))} · agreed service amount <strong>${esc(money(total))}</strong>.</p><p>The invoice will be linked to this existing job and will <strong>not</strong> be emailed or charged.</p>`,
    confirmLabel: `Create ${money(total)} invoice`,
  });
  if (!confirmed) return;
  try {
    const result = await api<{ invoice?: { id: string; number?: string } }>('/api/admin/bookings', {
      method: 'POST',
      body: JSON.stringify({ action: 'invoice_job', appointmentId, paymentLink: false }),
    });
    if (!result.invoice?.id) throw new Error('invoice_not_created');
    setSuccess(`Invoice ${result.invoice.number ?? ''} created from the existing completed job.`);
    await loadView('finance');
    await openInvoice(result.invoice.id);
  } catch (error) {
    setAppError(friendly(error));
  }
}

async function handleCalendarAppointmentAction(button: HTMLElement): Promise<void> {
  const appointment = weekAppointmentIndex.get(button.dataset.appointmentId ?? '');
  if (!appointment) return;
  const action = button.dataset.adminAppointmentAction ?? '';
  if (action === 'open') {
    const requestId = String(appointment.booking_request_id ?? '');
    if (requestId) {
      await openRequest(requestId);
    } else {
      await openCalendarJob(String(appointment.id ?? ''));
    }
    return;
  }
  if (action === 'customer') {
    const customerId = String(appointment.customer_id ?? '');
    if (!customerId) return;
    await loadView('customers');
    await openCustomer(customerId);
    return;
  }
  if (action === 'documents') {
    const requestId = String(appointment.booking_request_id ?? '');
    if (requestId) {
      await openRequest(requestId);
      const detail = document.querySelector<HTMLElement>('[data-admin-request-detail]');
      detail?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else {
      await openCalendarJob(String(appointment.id ?? ''));
    }
    return;
  }
  if (action === 'invoice') {
    const requestId = String(appointment.booking_request_id ?? '');
    if (requestId) {
      await openRequest(requestId);
      const cards = [...document.querySelectorAll<HTMLElement>('[data-admin-request-detail] h3')];
      cards.find((heading) => heading.textContent?.trim() === 'Invoice')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else {
      await openCalendarJobInvoice(String(appointment.id ?? ''));
    }
    return;
  }
  if (action === 'reschedule') {
    openCalendarReschedule(appointment);
    return;
  }
  if (action === 'cancel') {
    openCalendarCancel(appointment);
  }
}

async function submitCalendarReschedule(form: HTMLFormElement): Promise<void> {
  const appointment = weekAppointmentIndex.get(form.dataset.appointmentId ?? '');
  const errorNode = form.parentElement?.querySelector<HTMLElement>('[data-calendar-error]') ?? null;
  if (!appointment) return;
  const data = new FormData(form);
  const date = String(data.get('date') ?? '');
  const time = String(data.get('time') ?? '');
  const notify = data.get('notify') === 'yes';
  const branchId = appointment.branch_id;
  const timeZone = appointmentBranchZone(branchId);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) {
    if (errorNode) errorNode.textContent = 'Choose a valid new date and start time.';
    return;
  }
  const duration = Number(appointment.duration_minutes) || 120;
  const start = zonedIso(date, time, timeZone);
  const end = new Date(Date.parse(start) + duration * 60_000).toISOString();
  const scope = (form.parentElement?.querySelector<HTMLInputElement>('input[name="calendar-recurring-scope"]:checked')?.value) ?? 'occurrence';
  const recurring = appointmentRecurring(appointment);
  const hasPlan = Boolean(appointment.recurring_plan_id && appointment.recurring_occurrence_id);
  const customer = [appointment.first_name, appointment.last_name].filter(Boolean).join(' ') || 'Unlinked customer';
  if (recurring && scope === 'future') {
    const confirmed = await adminConfirm({
      title: 'Change future recurring appointments?',
      body: `<p>Move <strong>${esc(customer)}</strong> to <strong>${esc(date)} at ${esc(time)}</strong> (${esc(appointmentZoneLabel(branchId))}) beginning with this appointment.</p>
      <p>The server will validate the branch calendar, operating hours, travel and crew feasibility. Eligible future occurrences are regenerated; completed and historical visits are preserved. Conflicts are reported before the plan is left inconsistent.</p>`,
      confirmLabel: 'Change future schedule',
    });
    if (!confirmed) return;
    try {
      const result = await api<Record<string, unknown>>('/api/admin/operations', {
        method: 'POST',
        body: JSON.stringify({
          action: 'update_recurring',
          planId: String(appointment.recurring_plan_id),
          startDate: date,
          startTime: time,
        }),
      });
      closeCalendarDialog();
      await loadCalendar(currentRequestView);
      const sync = result.sync as { created?: number; cancelled?: number; errors?: unknown[] } | undefined;
      setSuccess(
        `Recurring schedule updated${sync ? ` · ${Number(sync.created ?? 0)} future visit(s) scheduled · ${Number(sync.cancelled ?? 0)} superseded` : ''}.`,
      );
    } catch (error) {
      if (errorNode) errorNode.textContent = friendly(error);
    }
    return;
  }
  const confirmed = await adminConfirm({
    title: 'Move this appointment?',
    body: `<p><strong>${esc(customer)}</strong> · ${esc(appointmentService(appointment))}</p><p>${esc(appointmentTimeRange(appointment))} → <strong>${esc(date)} at ${esc(time)} ${esc(appointmentZoneLabel(branchId))}</strong></p><p>Duration ${esc(durationLabel(duration))} · Crew ${esc(String(appointment.assigned_names || 'Unassigned'))}</p><p>The server will re-validate the slot, calendar, operating hours and crew availability before saving.</p>${notify ? '<p><strong>A customer reschedule email will be sent.</strong></p>' : ''}`,
    confirmLabel: 'Move appointment',
  });
  if (!confirmed) return;
  try {
    if (hasPlan) {
      await api('/api/admin/operations', {
        method: 'POST',
        body: JSON.stringify({
          action: 'update_occurrence',
          planId: String(appointment.recurring_plan_id),
          occurrenceId: String(appointment.recurring_occurrence_id),
          occurrenceAction: 'reschedule',
          date,
          startTime: time,
        }),
      });
    } else {
      const requestId = String(appointment.booking_request_id ?? '');
      if (!requestId) throw new Error('appointment_not_reschedulable');
      await api('/api/admin/requests', {
        method: 'POST',
        body: JSON.stringify({ action: 'reschedule', requestId, date, start, end, notify }),
      });
    }
    closeCalendarDialog();
    await loadCalendar(currentRequestView);
    setSuccess('Appointment moved.');
  } catch (error) {
    if (errorNode) errorNode.textContent = friendly(error);
  }
}

async function submitCalendarCancel(form: HTMLFormElement): Promise<void> {
  const appointment = weekAppointmentIndex.get(form.dataset.appointmentId ?? '');
  const errorNode = form.parentElement?.querySelector<HTMLElement>('[data-calendar-error]') ?? null;
  if (!appointment) return;
  const data = new FormData(form);
  const reason = String(data.get('reason') ?? '').trim();
  const notify = data.get('notify') === 'yes';
  const scope = (form.parentElement?.querySelector<HTMLInputElement>('input[name="calendar-cancel-scope"]:checked')?.value) ?? 'occurrence';
  const customer = [appointment.first_name, appointment.last_name].filter(Boolean).join(' ') || 'Unlinked customer';
  const planCancel = scope === 'plan';
  const confirmed = await adminConfirm({
    title: planCancel ? 'Cancel the entire recurring plan?' : 'Cancel this appointment?',
    body: `<p><strong>${esc(customer)}</strong> · ${esc(appointmentService(appointment))}</p><p>${esc(appointmentTimeRange(appointment))}</p>${
      planCancel
        ? '<p>Future recurring visits will be cancelled. Completed and historical appointments, signed agreements and financial records are preserved.</p>'
        : '<p>Only this appointment is cancelled. Cancellation history is preserved.</p>'
    }${notify ? '<p><strong>A customer cancellation email will be sent.</strong></p>' : '<p>No customer email will be sent.</p>'}`,
    confirmLabel: planCancel ? 'Cancel plan' : 'Cancel appointment',
    danger: true,
  });
  if (!confirmed) return;
  try {
    if (planCancel) {
      await api('/api/admin/operations', {
        method: 'POST',
        body: JSON.stringify({ action: 'update_recurring', planId: String(appointment.recurring_plan_id), status: 'cancelled' }),
      });
    } else if (appointment.recurring_plan_id && appointment.recurring_occurrence_id) {
      await api('/api/admin/operations', {
        method: 'POST',
        body: JSON.stringify({
          action: 'update_occurrence',
          planId: String(appointment.recurring_plan_id),
          occurrenceId: String(appointment.recurring_occurrence_id),
          occurrenceAction: 'skip',
        }),
      });
    } else {
      const requestId = String(appointment.booking_request_id ?? '');
      if (!requestId) throw new Error('appointment_not_cancellable');
      await api('/api/admin/requests', {
        method: 'POST',
        body: JSON.stringify({ action: 'cancel', requestId, reason, notify }),
      });
    }
    closeCalendarDialog();
    await loadCalendar(currentRequestView);
    setSuccess(planCancel ? 'Recurring plan cancelled. History was preserved.' : 'Appointment cancelled.');
  } catch (error) {
    if (errorNode) errorNode.textContent = friendly(error);
  }
}

document.addEventListener('submit', (event) => {
  const form = event.target as HTMLFormElement;
  const kind = form.dataset.calendarForm;
  if (!kind) return;
  event.preventDefault();
  void (kind === 'reschedule' ? submitCalendarReschedule(form) : submitCalendarCancel(form));
});

document.addEventListener('click', (event) => {
  const calendarContainer = (event.target as HTMLElement).closest<HTMLElement>('[data-admin-calendar-dialog]');
  if (calendarContainer && event.target === calendarContainer) {
    closeCalendarDialog();
    return;
  }
  const close = (event.target as HTMLElement).closest<HTMLElement>('[data-calendar-close]');
  if (close) {
    closeCalendarDialog();
    return;
  }
  const expand = (event.target as HTMLElement).closest<HTMLElement>('[data-week-expand]');
  if (expand) {
    const section = expand.closest<HTMLElement>('.admin-week-section');
    if (!section) return;
    const open = !section.classList.contains('is-expanded');
    section.classList.toggle('is-expanded', open);
    expand.setAttribute('aria-expanded', String(open));
    const cards = [...section.querySelectorAll<HTMLElement>('[data-week-appointment]')];
    if (open) {
      cards.forEach((card) => { card.hidden = false; });
    } else {
      const key = cards[0]?.dataset.weekSection ?? '';
      const active = weekCycleIndices.get(key) ?? 0;
      cards.forEach((card, index) => { card.hidden = index !== active; });
    }
    return;
  }
  const weekSelect = (event.target as HTMLElement).closest<HTMLElement>('[data-week-select]');
  if (weekSelect) {
    const key = weekSelect.dataset.weekSelect ?? '';
    const index = Number(weekSelect.dataset.weekIndex ?? 0);
    const section = weekSelect.closest<HTMLElement>('.admin-week-section');
    weekCycleIndices.set(key, index);
    section?.querySelectorAll<HTMLElement>('[data-week-appointment]').forEach((card, cardIndex) => {
      card.hidden = cardIndex !== index;
    });
    section?.classList.remove('is-expanded');
    section?.querySelector<HTMLElement>('[data-week-expand]')?.setAttribute('aria-expanded', 'false');
    section?.querySelectorAll<HTMLElement>('[data-week-appointment]')[index]?.focus();
    return;
  }
  const mobileDay = (event.target as HTMLElement).closest<HTMLElement>('[data-week-mobile-day]');
  if (mobileDay) {
    mobileDayKey = mobileDay.dataset.weekMobileDay ?? '';
    renderCalendarBoard(weekAppointments);
    return;
  }
  const viewToggle = (event.target as HTMLElement).closest<HTMLElement>('[data-calendar-view-toggle]');
  if (viewToggle) {
    const requested = viewToggle.dataset.calendarViewToggle as CalendarViewMode | undefined;
    if (!requested) return;
    calendarViewMode = requested;
    try {
      window.localStorage.setItem('ss_admin_calendar_view', requested);
    } catch {}
    syncCalendarViewControls();
    renderCalendarBoard(weekAppointments);
    void loadCalendar(currentRequestView).catch((error) => setAppError(friendly(error)));
    return;
  }
  const monthDay = (event.target as HTMLElement).closest<HTMLElement>('[data-calendar-month-day]');
  if (monthDay) {
    calendarDayAnchor = monthDay.dataset.calendarMonthDay ?? centralTodayKey();
    calendarViewMode = 'day';
    try {
      window.localStorage.setItem('ss_admin_calendar_view', 'day');
    } catch {}
    syncCalendarViewControls();
    renderCalendarBoard(weekAppointments);
    return;
  }
  const monthAppointment = (event.target as HTMLElement).closest<HTMLElement>('[data-calendar-month-appointment]');
  if (monthAppointment) {
    const requestId = monthAppointment.dataset.request ?? '';
    const appointmentId = monthAppointment.dataset.calendarMonthAppointment ?? '';
    if (requestId) void openRequest(requestId).catch((error) => setAppError(friendly(error)));
    else if (appointmentId) void openCalendarJob(appointmentId).catch((error) => setAppError(friendly(error)));
    return;
  }
  const listOpen = (event.target as HTMLElement).closest<HTMLElement>('[data-calendar-list-open]');
  if (listOpen) {
    const requestId = listOpen.dataset.request ?? '';
    const appointmentId = listOpen.dataset.calendarListOpen ?? '';
    if (requestId) void openRequest(requestId).catch((error) => setAppError(friendly(error)));
    else if (appointmentId) void openCalendarJob(appointmentId).catch((error) => setAppError(friendly(error)));
    return;
  }  const jobAction = (event.target as HTMLElement).closest<HTMLElement>('[data-calendar-job-action]');
  if (jobAction) {
    event.preventDefault();
    event.stopImmediatePropagation();
    const jobActionName = jobAction.dataset.calendarJobAction ?? '';
    const jobId = jobAction.dataset.id ?? '';
    if (jobActionName === 'customer' && jobId) {
      void loadView('customers').then(() => openCustomer(jobId)).catch((error) => setAppError(friendly(error)));
    } else if (jobActionName === 'invoice' && jobId) {
      void openCalendarJobInvoice(jobId).catch((error) => setAppError(friendly(error)));
    }
    return;
  }
  const appointmentAction = (event.target as HTMLElement).closest<HTMLElement>('[data-admin-appointment-action]');
  if (appointmentAction) {
    event.preventDefault();
    event.stopImmediatePropagation();
    void handleCalendarAppointmentAction(appointmentAction);
  }
});

document.addEventListener('dragstart', (event) => {
  const card = (event.target as HTMLElement).closest<HTMLElement>('[data-week-appointment]');
  if (!card || card.getAttribute('draggable') !== 'true') return;
  const id = card.dataset.weekAppointment ?? '';
  if (!id || !event.dataTransfer) return;
  event.dataTransfer.setData('text/plain', id);
  event.dataTransfer.effectAllowed = 'move';
  card.classList.add('is-dragging');
});

document.addEventListener('dragend', (event) => {
  const card = (event.target as HTMLElement).closest<HTMLElement>('[data-week-appointment]');
  card?.classList.remove('is-dragging');
  for (const zone of document.querySelectorAll<HTMLElement>('[data-week-drop]')) {
    zone.classList.remove('is-drop-target');
  }
});

document.addEventListener('dragover', (event) => {
  const zone = (event.target as HTMLElement).closest<HTMLElement>('[data-week-drop]');
  if (!zone) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
  zone.classList.add('is-drop-target');
});

document.addEventListener('dragleave', (event) => {
  const zone = (event.target as HTMLElement).closest<HTMLElement>('[data-week-drop]');
  if (zone && !zone.contains(event.relatedTarget as Node | null)) zone.classList.remove('is-drop-target');
});

document.addEventListener('drop', (event) => {
  const zone = (event.target as HTMLElement).closest<HTMLElement>('[data-week-drop]');
  if (!zone) return;
  event.preventDefault();
  zone.classList.remove('is-drop-target');
  const id = event.dataTransfer?.getData('text/plain') ?? '';
  const appointment = weekAppointmentIndex.get(id);
  if (!appointment) return;
  openCalendarReschedule(appointment, zone.dataset.weekDrop ?? '');
});

function renderUpcomingAppointments(): void {
  const target = document.querySelector<HTMLElement>('[data-admin-appointments]');
  if (!target) return;
  const employeeSelect = document.querySelector<HTMLSelectElement>('[data-admin-appointment-employee]');
  const serviceSelect = document.querySelector<HTMLSelectElement>('[data-admin-appointment-service]');
  if (employeeSelect) {
    const names = new Set<string>();
    for (const appointment of loadedAppointments) {
      for (const name of String(appointment.assigned_names ?? '').split(',').map((entry) => entry.trim()).filter(Boolean)) names.add(name);
    }
    const current = employeeSelect.value;
    employeeSelect.innerHTML = `<option value="">All employees</option>${[...names].sort().map((name) => `<option value="${esc(name)}">${esc(name)}</option>`).join('')}`;
    employeeSelect.value = names.has(current) ? current : '';
    appointmentEmployeeFilter = employeeSelect.value;
  }
  if (serviceSelect) {
    const services = new Set(loadedAppointments.map((appointment) => appointmentService(appointment)));
    const current = serviceSelect.value;
    serviceSelect.innerHTML = `<option value="">All services</option>${[...services].sort().map((name) => `<option value="${esc(name)}">${esc(name)}</option>`).join('')}`;
    serviceSelect.value = services.has(current) ? current : '';
    appointmentServiceFilter = serviceSelect.value;
  }
  const now = Date.now();
  const limit = appointmentRangeFilter === 'all' ? null : now + Number(appointmentRangeFilter) * 86_400_000;
  const rows = loadedAppointments.filter((appointment) => {
    const status = String(appointment.status ?? '');
    if (appointmentStatusFilter === 'active' && !['confirmed', 'pending', 'in_progress'].includes(status)) return false;
    if (appointmentStatusFilter === 'confirmed' && status !== 'confirmed') return false;
    if (appointmentStatusFilter === 'pending' && status !== 'pending') return false;
    if (appointmentStatusFilter === 'cancelled' && !['cancelled', 'no_show'].includes(status)) return false;
    if (appointmentStatusFilter === 'completed' && status !== 'completed') return false;
    const start = Date.parse(String(appointment.start_at ?? ''));
    if (!Number.isFinite(start)) return false;
    if (appointmentStatusFilter !== 'all' && appointmentStatusFilter !== 'completed' && start < now - 86_400_000) return false;
    if (limit !== null && start > limit) return false;
    if (appointmentEmployeeFilter) {
      const assigned = String(appointment.assigned_names ?? '').split(',').map((entry) => entry.trim());
      if (!assigned.includes(appointmentEmployeeFilter)) return false;
    }
    if (appointmentServiceFilter && appointmentService(appointment) !== appointmentServiceFilter) return false;
    return true;
  }).sort((a, b) => String(a.start_at).localeCompare(String(b.start_at)));
  const totalPages = Math.max(1, Math.ceil(rows.length / APPOINTMENT_PAGE_SIZE));
  appointmentPage = Math.min(Math.max(0, appointmentPage), totalPages - 1);
  const pageRows = rows.slice(appointmentPage * APPOINTMENT_PAGE_SIZE, (appointmentPage + 1) * APPOINTMENT_PAGE_SIZE);
  const pager = document.querySelector<HTMLElement>('[data-admin-appointments-pagination]');
  if (pager) {
    pager.innerHTML = rows.length > APPOINTMENT_PAGE_SIZE
      ? `<div class="admin-actions"><button class="btn btn--ghost btn--small" type="button" data-admin-action="appointments-page" data-page="${appointmentPage - 1}"${appointmentPage === 0 ? ' disabled' : ''}>Previous</button><span class="admin-muted">Page ${appointmentPage + 1} of ${totalPages} · ${rows.length} appointments</span><button class="btn btn--ghost btn--small" type="button" data-admin-action="appointments-page" data-page="${appointmentPage + 1}"${appointmentPage >= totalPages - 1 ? ' disabled' : ''}>Next</button></div>`
      : `<p class="admin-muted">${rows.length} appointment${rows.length === 1 ? '' : 's'} in this view.</p>`;
  }
  if (pageRows.length === 0) {
    renderEmpty(target, 'No appointments match this view.');
    return;
  }
  target.innerHTML = `<div class="admin-table-scroll"><table class="admin-table"><thead><tr><th>Start</th><th>Customer</th><th>Service</th><th>Property</th><th>Assigned</th><th>Status</th><th>Reference</th></tr></thead><tbody>${pageRows.map((appointment) => {
    const customer = [appointment.first_name, appointment.last_name].filter(Boolean).join(' ') || 'Unlinked customer';
    const property = [appointment.line1, appointment.city].filter(Boolean).join(', ') || 'Not linked';
    return `<tr><td>${esc(dateTime(appointment.start_at))}</td><td><button class="btn btn--ghost btn--small" type="button" data-admin-action="customer-open" data-id="${esc(appointment.customer_id ?? '')}"${appointment.customer_id ? '' : ' disabled'}>${esc(customer)}</button></td><td>${esc(appointmentService(appointment))}</td><td>${esc(property)}</td><td>${esc(String(appointment.assigned_names || 'Unassigned'))}</td><td><span class="admin-status">${esc(titleCase(String(appointment.status ?? '').replaceAll('_', ' ')))}</span></td><td>${esc(appointmentReference(appointment))}</td></tr>`;
  }).join('')}</tbody></table></div>`;
}

function requestStage(request: Record<string, unknown>): string {
  if (request.archived_at) return 'Archived';
  if (request.duplicate_of_request_id) return 'Closed as duplicate';
  if (request.closed_at) return 'Closed';
  const appointment = String(request.appointment_status ?? '');
  if (appointment === 'in_progress') return 'In progress';
  if (appointment === 'completed') return 'Completed';
  if (appointment === 'cancelled' || appointment === 'no_show') return 'Declined / cancelled';
  if (['declined', 'released', 'expired'].includes(String(request.status))) return 'Declined / cancelled';
  if (String(request.status) === 'confirmed') return 'Confirmed appointment';
  if (String(request.status) === 'pending') return 'Pending request';
  return titleCase(String(request.status ?? ''));
}

function requestReviewReason(request: Record<string, unknown>): string {
  const status = String(request.status ?? '');
  if (request.archived_at) return String(request.closed_reason || 'Archived request');
  if (String(request.duplicate_of_request_id ?? '')) return 'Duplicate request';
  if (String(request.closed_at ?? '')) {
    return String(request.closed_reason || request.decline_reason || 'Closed by staff');
  }
  if (Number(request.staffing_pending ?? 0) === 1) {
    return String(request.staffing_reason || 'Additional cleaner required before service');
  }
  let payload: Record<string, unknown> = {};
  try {
    payload = JSON.parse(String(request.payload_json ?? '{}')) as Record<string, unknown>;
  } catch {
    payload = {};
  }
  if (status === 'pending') {
    const checkoutFailure = String(payload.checkout_failure_reason ?? payload.checkout_error ?? '').trim();
    if (checkoutFailure) return `Checkout failed: ${checkoutFailure}`;
    if (String(request.payment_status ?? '') === 'paid_awaiting_confirmation') return 'Payment received; confirmation checks are pending';
    if (String(request.payment_status ?? '') === 'paid_awaiting_photos') return 'Payment received; required photos are still outstanding';
    if (!String(request.customer_id ?? '').trim()) return 'Customer identity is not linked';
    if (!String(request.property_id ?? '').trim()) return 'Service property is not linked';
    if (String(payload.initial_deep_clean_required ?? '') === 'yes' && String(payload.initial_deep_clean_acknowledged ?? '') !== 'yes') {
      return 'Initial Deep Cleaning acknowledgment is missing';
    }
    if (String(payload.photos_outstanding ?? '') === 'yes') return 'Required photos are still outstanding';
    if (String(payload.verification_status ?? '') === 'unverifiable') return 'Server could not verify the quote; owner review required';
    if (String(payload.address_confirmed ?? '') !== 'yes' && String(payload.address_method ?? '') !== 'gps') {
      return 'Service address is not confirmed';
    }
    return 'Awaiting owner review';
  }
  if (status === 'declined') return String(request.decline_reason || request.closed_reason || 'Declined');
  return '';
}

function requestPayment(request: Record<string, unknown>): string {
  const status = String(request.payment_status ?? 'unpaid');
  const amount = Number(request.payment_amount_cents);
  const label =
    status === 'paid_confirmed' ? 'Paid ? confirmed'
      : status === 'paid_awaiting_photos' ? 'Paid ? awaiting photos'
        : status === 'paid_awaiting_confirmation' ? 'Paid ? awaiting confirmation'
          : status === 'payment_failed' ? 'Payment incomplete / failed'
            : status === 'refunded' || status === 'disputed' ? titleCase(status)
              : 'Unpaid ? awaiting approval';
  const reference = String(request.payment_reference ?? '').trim();
  return `${label}${Number.isFinite(amount) && amount > 0 ? ` ? ${money(amount)}` : ''}${reference ? ` (${reference})` : ''}`;
}

const selectedRequestIds = new Set<string>();
let visibleRequestIds: string[] = [];
let filteredRequestIds: string[] = [];
let loadedRequests: Array<Record<string, unknown>> = [];
let requestServiceFilter = '';
let requestFromFilter = '';
let requestToFilter = '';
let currentRequestView = 'actionable';

function requestServiceLabel(request: Record<string, unknown>): string {
  try {
    const payload = JSON.parse(String(request.payload_json ?? '{}')) as Record<string, unknown>;
    const raw = String(payload.service_label ?? payload.service_type ?? payload.serviceType ?? 'Cleaning');
    return raw.replaceAll('_', ' ').replaceAll('-', ' ').replace(/\b\w/g, (character) => character.toUpperCase());
  } catch {
    return 'Cleaning';
  }
}

function updateRequestBulkToolbar(): void {
  const toolbar = document.querySelector<HTMLElement>('[data-admin-request-bulk]');
  if (!toolbar) return;
  toolbar.hidden = selectedRequestIds.size === 0;
  const count = toolbar.querySelector<HTMLElement>('[data-admin-request-bulk-count]');
  if (count) count.textContent = `${selectedRequestIds.size} selected`;
  for (const checkbox of document.querySelectorAll<HTMLInputElement>('[data-admin-request-select]')) {
    checkbox.checked = selectedRequestIds.has(checkbox.value);
  }
  const allVisible = visibleRequestIds.length > 0 && visibleRequestIds.every((id) => selectedRequestIds.has(id));
  const master = document.querySelector<HTMLInputElement>('[data-admin-request-select-all-visible]');
  if (master) master.checked = allVisible;
}

function renderRequestRows(): void {
  const target = document.querySelector<HTMLElement>('[data-admin-requests]');
  if (!target) return;
  const rows = loadedRequests.filter((request) => {
    const service = requestServiceLabel(request).toLowerCase();
    if (requestServiceFilter && !service.includes(requestServiceFilter)) return false;
    const start = String(request.start_at ?? '').slice(0, 10);
    if (requestFromFilter && start && start < requestFromFilter) return false;
    if (requestToFilter && start && start > requestToFilter) return false;
    return true;
  });
  filteredRequestIds = rows.map((request) => String(request.id));
  visibleRequestIds = rows.slice(0, 200).map((request) => String(request.id));
  if (rows.length === 0) {
    renderEmpty(target, 'No requests match this view and filter.');
    updateRequestBulkToolbar();
    return;
  }
  target.innerHTML = `<div class="admin-table-scroll"><table class="admin-table"><thead><tr><th><input type="checkbox" data-admin-request-select-all-visible aria-label="Select all visible requests" /></th><th>Start</th><th>Reference</th><th>Customer</th><th>Service</th><th>Property</th><th>Payment</th><th>Status</th><th>Action</th></tr></thead><tbody>${rows.map((request) => {
    const id = String(request.id);
    return `<tr><td><input type="checkbox" data-admin-request-select value="${esc(id)}" aria-label="Select request ${esc(request.quote_reference ?? id)}" /></td><td>${esc(dateTime(request.start_at))}</td><td>${esc(request.quote_reference)}${Number(request.is_test) === 1 ? ' <span class="admin-status">Test</span>' : ''}</td><td>${esc([request.first_name, request.last_name].filter(Boolean).join(' ') || 'Unlinked request')}</td><td>${esc(requestServiceLabel(request))}</td><td>${esc(requestLocation(request))}</td><td>${esc(requestPayment(request))}</td><td><span class="admin-status">${esc(requestStage(request))}</span>${requestReviewReason(request) ? `<p class="admin-muted">${esc(requestReviewReason(request))}</p>` : ''}</td><td><button class="btn btn--ghost btn--small" type="button" data-admin-action="request-open" data-id="${esc(id)}">Open</button></td></tr>`;
  }).join('')}</tbody></table></div>`;
  updateRequestBulkToolbar();
}

async function loadCalendar(view = 'actionable', query = ''): Promise<void> {
  currentRequestView = view;
  const range = calendarViewRange();
  const weekFrom = range.from;
  const weekTo = range.to;
  const data = await api<{
    requests?: Array<Record<string, unknown>>;
    appointments?: Array<Record<string, unknown>>;
    weekAppointments?: Array<Record<string, unknown>>;
  }>(
    `/api/admin/requests?view=${encodeURIComponent(view)}&q=${encodeURIComponent(query)}&weekFrom=${encodeURIComponent(weekFrom)}&weekTo=${encodeURIComponent(weekTo)}`,
  );
  loadedRequests = data.requests ?? [];
  for (const button of document.querySelectorAll<HTMLButtonElement>(
    '[data-admin-request-bulk] [data-operation="mark_test"], [data-admin-request-bulk] [data-operation="delete_test"]',
  )) {
    button.hidden = actor?.role !== 'owner';
  }
  renderRequestRows();
  loadedAppointments = data.appointments ?? [];
  renderCalendarBoard(data.weekAppointments ?? data.appointments ?? []);
  appointmentPage = 0;
  renderUpcomingAppointments();
}

function payloadSummary(payload: Record<string, unknown>): string {
  const keys = [
    'serviceType',
    'service_label',
    'frequency',
    'condition',
    'addonIds',
    'addons',
    'squareFeet',
    'bedrooms',
    'fullBaths',
    'halfBaths',
    'beds',
    'price',
    'expectedPrice',
    'total',
    'notes',
    'special_instructions',
    'quote_reference',
  ];
  const rows = keys
    .filter((key) => payload[key] !== undefined && payload[key] !== null && String(payload[key]).trim() !== '')
    .map((key) => `<dt>${esc(titleCase(key))}</dt><dd>${esc(Array.isArray(payload[key]) ? (payload[key] as unknown[]).join(', ') : payload[key])}</dd>`)
    .join('');
  return rows ? `<dl class="admin-definition">${rows}</dl>` : '';
}

async function loadRequestProperties(customerId: string, select: HTMLSelectElement): Promise<void> {
  select.innerHTML = '<option value="">No specific property</option>';
  if (!customerId) return;
  try {
    const data = await api<Record<string, unknown>>(`/api/admin/customers?id=${encodeURIComponent(customerId)}`);
    for (const property of (data.properties as Array<Record<string, unknown>>) ?? []) {
      select.insertAdjacentHTML(
        'beforeend',
        `<option value="${esc(property.id)}">${esc([property.label, property.line1, property.city].filter(Boolean).join(' — '))}</option>`,
      );
    }
  } catch {
    // The customer may have no properties; a request can still be linked.
  }
}

async function openRequest(requestId: string): Promise<void> {
  if (currentView !== 'calendar') await loadView('calendar');
  const target = document.querySelector<HTMLElement>('[data-admin-request-detail]');
  if (!target) {
    setAppError('The request detail viewer is not available in this admin view. Open Calendar & Requests and try again.');
    return;
  }
  const data = await api<Record<string, unknown>>(`/api/admin/requests?id=${encodeURIComponent(requestId)}`);
  const request = (data.request ?? {}) as Record<string, unknown>;
  const payload = (data.payload ?? {}) as Record<string, unknown>;
  const contacts = (data.contacts as Array<Record<string, unknown>>) ?? [];
  const properties = (data.properties as Array<Record<string, unknown>>) ?? [];
  const notifications = (data.notifications as Array<Record<string, unknown>>) ?? [];
  const auditRows = (data.audit as Array<Record<string, unknown>>) ?? [];
  const duplicates = (data.possibleDuplicates as Array<Record<string, unknown>>) ?? [];
  const documentRequests = request.quote_reference
    ? await api<{ requests?: Array<Record<string, unknown>> }>(
        `/api/admin/documents?view=requests&bookingReference=${encodeURIComponent(String(request.quote_reference))}`,
      ).then((result) => result.requests ?? []).catch(() => [])
    : [];
  const checkout = await api<{ enabled?: boolean; recurringScheduling?: boolean; mode?: string; checks?: Record<string, boolean | null> }>('/api/estimate-checkout').catch(() => null);
  const linked = Boolean(request.customer_id);
  const status = String(request.status ?? '');
  const pending = status === 'pending';
  const confirmed = Boolean(request.appointment_id);
  const customerName = [request.first_name, request.last_name].filter(Boolean).join(' ') || request.company_name || '';
  const email = String(data.email ?? '');

  let customerOptions = '';
  try {
    const customers = await api<{ customers?: Array<Record<string, unknown>> }>('/api/admin/customers?status=active&limit=200');
    customerOptions = (customers.customers ?? [])
      .map((customer) => {
        const label = [customer.first_name, customer.last_name].filter(Boolean).join(' ') || customer.company_name || customer.id;
        return `<option value="${esc(customer.id)}"${customer.id === request.customer_id ? ' selected' : ''}>${esc(label)}${customer.email ? ` — ${esc(customer.email)}` : ''}</option>`;
      })
      .join('');
  } catch {
    customerOptions = '';
  }

  const association = !linked
    ? `<div class="admin-card" style="margin-top:1rem;">
        <h3>Link this request to a customer</h3>
        <p class="admin-muted">No identity is guessed from the address. Link an existing match or create a verified customer record.</p>
        <form class="admin-form admin-form--grid" data-form="request-link">
          <input type="hidden" name="requestId" value="${esc(requestId)}" />
          <label>Existing customer <select name="customerId" data-request-customer required><option value="">Choose a customer</option>${customerOptions}</select></label>
          <label>Property <select name="propertyId" data-request-property><option value="">No specific property</option>${properties.map((property) => `<option value="${esc(property.id)}">${esc([property.label, property.line1, property.city].filter(Boolean).join(' — '))}</option>`).join('')}</select></label>
          <button class="btn btn--secondary btn--small" type="submit">Link Customer</button>
        </form>
        <details class="admin-detail-toggle" style="margin-top:1rem;"><summary>Create a new customer</summary>
          <form class="admin-form admin-form--grid" data-form="request-create">
            <input type="hidden" name="requestId" value="${esc(requestId)}" />
            <label>First name <input name="firstName" required /></label>
            <label>Last name <input name="lastName" /></label>
            <label>Email <input name="email" type="email" /></label>
            <label>Phone <input name="phone" /></label>
            <div class="admin-field--wide admin-address-block" data-admin-address-block>
              <div class="admin-address-grid">
                <label class="admin-field--wide">Service address
                  <input name="addressLine1" value="${esc(String(payload.locationText ?? ''))}" maxlength="200" autocomplete="off" data-admin-address-input required />
                </label>
                <label>Apartment / unit <input name="addressUnit" maxlength="40" data-admin-address-unit /></label>
                <label>City <input name="city" value="${esc(String(payload.city ?? ''))}" maxlength="80" data-admin-address-city /></label>
                <label>State <input name="state" maxlength="2" value="FL" data-admin-address-state /></label>
                <label>ZIP <input name="postalCode" maxlength="10" data-admin-address-zip /></label>
                <input type="hidden" name="latitude" data-admin-address-lat />
                <input type="hidden" name="longitude" data-admin-address-lng />
                <input type="hidden" name="precision" data-admin-address-precision />
              </div>
              <p class="admin-address-status" data-admin-address-status role="status" aria-live="polite"></p>
            </div>
            <button class="btn btn--primary btn--small" type="submit">Create and Link Customer</button>
          </form>
        </details>
      </div>`
    : `<div class="admin-card" style="margin-top:1rem;">
        <h3>Customer</h3>
        <dl class="admin-definition">
          <dt>Name</dt><dd>${esc(customerName || '—')}</dd>
          <dt>Contacts</dt><dd>${contacts.map((contact) => `${esc(titleCase(contact.kind))}: ${esc(contact.value)}`).join('<br />') || '—'}</dd>
          <dt>Property</dt><dd>${esc([request.property_label, request.line1, request.city, request.state, request.postal_code].filter(Boolean).join(', ') || '—')}</dd>
        </dl>
        <details class="admin-detail-toggle"><summary>Change linked customer</summary>
          <form class="admin-form" data-form="request-link">
            <input type="hidden" name="requestId" value="${esc(requestId)}" />
            <label>Customer <select name="customerId" data-request-customer required><option value="">Choose a customer</option>${customerOptions}</select></label>
            <label>Property <select name="propertyId" data-request-property><option value="">No specific property</option>${properties.map((property) => `<option value="${esc(property.id)}">${esc([property.label, property.line1, property.city].filter(Boolean).join(' — '))}</option>`).join('')}</select></label>
            <button class="btn btn--secondary btn--small" type="submit">Update Link</button>
          </form>
        </details>
      </div>`;

  const checkoutFailure = String(payload.checkout_failure_reason ?? payload.checkout_error ?? '').trim();
  const checkoutCard = `<div class="admin-card" style="margin-top:1rem;"><h3>Payment &amp; checkout</h3><dl class="admin-definition"><dt>Payment state</dt><dd>${esc(requestPayment(request))}</dd><dt>Checkout readiness</dt><dd>${checkout?.enabled ? 'Ready' : 'Unavailable'}</dd><dt>Recurring scheduling</dt><dd>${checkout?.recurringScheduling ? 'Enabled' : 'Disabled - recurring checkout is blocked'}</dd><dt>Last checkout issue</dt><dd>${esc(checkoutFailure || 'No failed checkout is recorded for this request.')}</dd><dt>Last issue time</dt><dd>${esc(dateTime(payload.checkout_failure_at || '', request.branch_id))}</dd></dl></div>`;

  const invoice = (data.invoice ?? null) as Record<string, unknown> | null;
  const invoiceCard = `<div class="admin-card" style="margin-top:1rem;"><h3>Invoice</h3>${
    invoice
      ? `<dl class="admin-definition"><dt>Number</dt><dd>${esc(invoice.number)}</dd><dt>Status</dt><dd>${esc(titleCase(invoice.status))}</dd><dt>Total</dt><dd>${esc(money(invoice.total_cents))}</dd><dt>Balance</dt><dd>${esc(money(invoice.balance_cents))}</dd><dt>Due</dt><dd>${esc(String(invoice.due_date ?? '—'))}</dd></dl><div class="admin-actions">${can('finance.read') ? `<button class="btn btn--secondary btn--small" type="button" data-admin-action="request-open-invoice" data-invoice-id="${esc(invoice.id)}">Open in Finance</button>` : ''}</div>`
      : `<p class="admin-muted">No invoice exists for this booking. Creating an invoice uses the agreed estimate price and does not email the customer or charge a card.</p>${can('finance.write') ? `<button class="btn btn--secondary btn--small" type="button" data-admin-action="request-create-invoice" data-id="${esc(requestId)}">Create Invoice</button>` : ''}`
  }</div>`;

  const actions = can('booking.write')
    ? pending
      ? `<div class="admin-card" style="margin-top:1rem;">
          <h3>Actions</h3>
          <p class="admin-muted">Confirmation checks the calendar and creates the appointment before any customer email is sent.</p>
          <form class="admin-form" data-form="request-confirm">
            <input type="hidden" name="requestId" value="${esc(requestId)}" />
            <button class="btn btn--primary btn--small" type="submit">Accept / Confirm Booking</button>
          </form>
          <details class="admin-detail-toggle" style="margin-top:1rem;"><summary>Propose a new time</summary>
            <form class="admin-form" data-form="request-propose">
              <input type="hidden" name="requestId" value="${esc(requestId)}" />
              <label>Start (Central) <input name="start" type="datetime-local" required /></label>
              <label>End (Central) <input name="end" type="datetime-local" required /></label>
              <button class="btn btn--secondary btn--small" type="submit">Propose This Time</button>
            </form>
          </details>
          <details class="admin-detail-toggle" style="margin-top:1rem;"><summary>Decline request</summary>
            <form class="admin-form" data-form="request-decline">
              <input type="hidden" name="requestId" value="${esc(requestId)}" />
              <label>Reason (optional) <input name="reason" maxlength="500" /></label>
              <label><input type="checkbox" name="notify" value="yes"${email ? '' : ' disabled'} /> Email the customer${email ? '' : ' (no email on file)'}</label>
              <button class="btn btn--danger btn--small" type="submit">Decline Request</button>
            </form>
          </details>
        </div>`
      : confirmed
        ? `<div class="admin-card" style="margin-top:1rem;">
            <h3>Confirmed appointment actions</h3>
            <dl class="admin-definition"><dt>Appointment</dt><dd>${esc(request.appointment_reference || '—')} · ${esc(request.appointment_status || '')}</dd><dt>Payment</dt><dd>${esc(requestPayment(request))}</dd>
      <dt>Calendar event</dt><dd>${esc(request.calendar_event_id || 'Not linked')}</dd></dl>
            <details class="admin-detail-toggle"><summary>Reschedule</summary>
              <form class="admin-form" data-form="request-reschedule">
                <input type="hidden" name="requestId" value="${esc(requestId)}" />
                <label>New start (Central) <input name="start" type="datetime-local" required /></label>
                <label>New end (Central) <input name="end" type="datetime-local" required /></label>
                <button class="btn btn--secondary btn--small" type="submit">Reschedule Appointment</button>
              </form>
            </details>
            <details class="admin-detail-toggle" style="margin-top:1rem;"><summary>Cancel appointment</summary>
              <form class="admin-form" data-form="request-cancel">
                <input type="hidden" name="requestId" value="${esc(requestId)}" />
                <label>Reason (optional) <input name="reason" maxlength="500" /></label>
                <label><input type="checkbox" name="notify" value="yes"${email ? '' : ' disabled'} /> Email the customer${email ? '' : ' (no email on file)'}</label>
                <button class="btn btn--danger btn--small" type="submit">Cancel Appointment</button>
              </form>
            </details>
          </div>`
        : ''
    : '';

  const lifecycleActions = !can('booking.write')
    ? ''
    : pending
      ? `<div class="admin-card" style="margin-top:1rem;">
          <h3>Close this request</h3>
          <p class="admin-muted">Closing releases any temporary hold. Records and customer history are preserved.</p>
          <form class="admin-form" data-form="request-close">
            <input type="hidden" name="requestId" value="${esc(requestId)}" />
            <label>Reason (optional) <input name="reason" maxlength="500" /></label>
            <button class="btn btn--danger btn--small" type="submit">Close Request</button>
          </form>
          <details class="admin-detail-toggle" style="margin-top:1rem;"><summary>Close as duplicate</summary>
            <form class="admin-form" data-form="request-duplicate">
              <input type="hidden" name="requestId" value="${esc(requestId)}" />
              <label>Original reference or request ID <input name="duplicateOf" required maxlength="120" /></label>
              ${duplicates.length ? `<p class="admin-muted">Possible originals: ${duplicates.map((item) => esc(item.quote_reference)).join(', ')}</p>` : ''}
              <button class="btn btn--danger btn--small" type="submit">Close as Duplicate</button>
            </form>
          </details>
        </div>`
      : '';
  const archiveAction = !can('booking.write') || request.archived_at
    ? ''
    : status === 'pending' || status === 'confirmed' || ['pending', 'confirmed', 'in_progress'].includes(String(request.appointment_status ?? ''))
      ? ''
      : `<form class="admin-inline-form" data-form="request-archive" style="margin-top:.75rem;"><input type="hidden" name="requestId" value="${esc(requestId)}" /><button class="btn btn--ghost btn--small" type="submit">Archive Request</button></form>`;
  const reopenAction = !can('booking.write') || (!request.closed_at && !request.archived_at)
    ? ''
    : `<form class="admin-inline-form" data-form="request-reopen" style="margin-top:.75rem;"><input type="hidden" name="requestId" value="${esc(requestId)}" /><button class="btn btn--secondary btn--small" type="submit">Reopen Request</button></form>`;
  const notificationRows = notifications.length
    ? `<div class="admin-table-scroll"><table class="admin-table"><thead><tr><th>When</th><th>Type</th><th>Status</th><th>Detail</th></tr></thead><tbody>${notifications
        .map((notification) => `<tr><td>${esc(dateTime(notification.created_at))}</td><td>${esc(titleCase(notification.kind))}</td><td>${esc(notification.status)}</td><td>${esc(notification.error_detail || '')}</td></tr>`)
        .join('')}</tbody></table></div>`
    : '<p class="admin-muted">No customer emails have been logged for this request.</p>';

  target.hidden = false;
  target.innerHTML = `<div class="admin-card">
    <div class="admin-detail-head">
      <h2 class="admin-section-title">${esc(request.quote_reference || requestId)}</h2>
      <div class="admin-actions">
        <span class="admin-status">${esc(titleCase(status))}</span>
        <button class="btn btn--ghost btn--small" type="button" data-admin-action="request-close">Close</button>
      </div>
    </div>
    ${duplicates.length ? `<div class="admin-warning"><strong>Possible duplicate requests.</strong> ${duplicates.map((duplicate) => `${esc(duplicate.quote_reference)} (${esc(dateTime(duplicate.start_at))})`).join(', ')}. Nothing was merged or deleted. Review before confirming.</div>` : ''}
    ${Number(request.staffing_pending) === 1 ? `<div class="admin-warning"><strong>Additional cleaner required.</strong> ${esc(request.staffing_reason || 'The assigned crew cannot finish inside the operating window.')} Required crew: ${esc(String(request.appointment_crew_size ?? ''))}. Assign the missing cleaner before the service, or contact the customer with a reschedule or refund option.</div>` : ''}
    <dl class="admin-definition">
      <dt>Requested</dt><dd>${esc(dateTime(request.start_at, request.branch_id))} – ${esc(dateTime(request.end_at, request.branch_id))}</dd>
      <dt>Status</dt><dd>${esc(titleCase(status))}</dd>
      <dt>Review reason</dt><dd>${esc(requestReviewReason(request) || 'None')}</dd>
      <dt>Customer</dt><dd>${esc(customerName || 'Not linked')}</dd>
      <dt>Contact</dt><dd>${esc(email || '—')}</dd>
      <dt>Property</dt><dd>${esc([request.line1, request.city, request.state, request.postal_code].filter(Boolean).join(', ') || String(payload.locationText ?? '—'))}</dd>
      <dt>Service</dt><dd>${esc(String(payload.service_label ?? payload.serviceType ?? payload.service ?? '—'))}</dd>
      <dt>Estimate / price</dt><dd>${esc(String(payload.price ?? payload.expectedPrice ?? payload.total ?? '—'))}</dd>
      <dt>Branch</dt><dd>${esc(request.branch_id ? `${titleCase(String(request.branch_id).replace('branch_', ''))} · ${appointmentBranchZone(request.branch_id)}` : '—')}</dd>
      <dt>Crew</dt><dd>${esc(request.assigned_names || 'Unassigned')}</dd>
      <dt>Calendar event</dt><dd>${esc(request.calendar_event_id || '—')}</dd>
      <dt>Appointment</dt><dd>${esc(request.appointment_reference || '—')}</dd>
    </dl>
    ${payloadSummary(payload)}
    <details class="admin-detail-toggle"><summary>Raw request data</summary><pre style="white-space:pre-wrap">${esc(JSON.stringify(payload, null, 2))}</pre></details>
    <details class="admin-detail-toggle"><summary>Request audit trail (${auditRows.length})</summary><pre style="white-space:pre-wrap">${esc(auditRows.map((entry) => `${entry.created_at} · ${entry.action} · ${entry.success ? 'ok' : 'failed'}`).join('\n'))}</pre></details>
    <h3 style="margin-top:1rem;">Documents &amp; agreements</h3>
    ${documentRequests.length ? documentRequests.map((entry) => `<div class="admin-record"><p><strong>${esc(entry.bundle_code)}</strong> — ${esc(titleCase(entry.status))}</p><p class="admin-muted">Signed ${esc(entry.signed_count)} · Awaiting verification ${esc(entry.awaiting_verification)}</p><div class="admin-actions"><button class="btn btn--ghost btn--small" type="button" data-admin-action="document-request-open" data-id="${esc(entry.id)}">Open agreement</button></div></div>`).join('') : '<p class="admin-muted">No signing requests recorded for this booking.</p>'}
    <h3 style="margin-top:1rem;">Customer email history</h3>
    ${notificationRows}
    ${email ? `<form class="admin-inline-form" data-form="request-notify" style="margin-top:.75rem;"><input type="hidden" name="requestId" value="${esc(requestId)}" /><button class="btn btn--ghost btn--small" type="submit">Resend last customer email</button></form>` : ''}
  </div>${association}${checkoutCard}${invoiceCard}${actions}${lifecycleActions}${archiveAction}${reopenAction}`;
}

async function submitRequestAction(body: Record<string, unknown>): Promise<void> {
  setAppError();
  const requestId = String(body.requestId ?? '');
  try {
    await api('/api/admin/requests', { method: 'POST', body: JSON.stringify(body) });
    await loadCalendar();
    if (requestId) await openRequest(requestId);
  } catch (error) {
    setAppError(friendly(error));
  }
}

interface PageState {
  limit: number;
  offset: number;
  sort: string;
}

const leadPage: PageState & { status: string; q: string } = { status: 'active', q: '', limit: 25, offset: 0, sort: 'created_at' };
const customerPage: PageState & { q: string; status: string; segment: string } = {
  q: '',
  status: 'active',
  segment: '',
  limit: 25,
  offset: 0,
  sort: 'created_at',
};

function initCustomerDirectoryFromLocation(): void {
  const params = new URLSearchParams(window.location.search);
  customerPage.status = 'active';
  customerPage.segment = '';
  customerPage.sort = 'created_at';
  customerPage.limit = 25;
  customerPage.offset = 0;
  const status = params.get('status');
  if (status !== null && ['active', 'archived', 'deleted', 'all'].includes(status)) {
    customerPage.status = status === 'all' ? '' : status;
  }
  const segment = params.get('segment');
  customerPage.segment = ['recurring', 'upcoming', 'balance'].includes(segment ?? '') ? String(segment) : '';
  const sort = params.get('sort');
  if (['created_at', 'name', 'status'].includes(sort ?? '')) customerPage.sort = String(sort);
  const limit = Number(params.get('pageSize') ?? 25);
  if ([25, 50, 100].includes(limit)) customerPage.limit = limit;
  const offset = Number(params.get('offset') ?? 0);
  customerPage.offset = Number.isFinite(offset) && offset > 0 ? Math.floor(offset) : 0;
}

function syncCustomerDirectoryUrl(): void {
  if (currentView !== 'customers' || activeCustomer360 || openCustomerId) return;
  const url = new URL(window.location.href);
  url.searchParams.set('view', 'customers');
  if (customerPage.status && customerPage.status !== 'active') {
    url.searchParams.set('status', customerPage.status);
  } else {
    url.searchParams.delete('status');
  }
  if (customerPage.segment) url.searchParams.set('segment', customerPage.segment);
  else url.searchParams.delete('segment');
  if (customerPage.sort !== 'created_at') url.searchParams.set('sort', customerPage.sort);
  else url.searchParams.delete('sort');
  if (customerPage.limit !== 25) url.searchParams.set('pageSize', String(customerPage.limit));
  else url.searchParams.delete('pageSize');
  if (customerPage.offset > 0) url.searchParams.set('offset', String(customerPage.offset));
  else url.searchParams.delete('offset');
  url.searchParams.delete('customer');
  url.searchParams.delete('tab');
  url.searchParams.delete('invite');
  url.searchParams.delete('reset');
  const target = `${url.pathname}${url.search}`;
  if (`${window.location.pathname}${window.location.search}` === target) return;
  window.history.replaceState({ view: 'customers' }, '', target);
}
const careerPage: PageState & { status: string; branch: string; position: string; availability: string; q: string } = { status: '', branch: '', position: '', availability: '', q: '', limit: 25, offset: 0, sort: 'created_at' };
const financePage: PageState & { status: string; q: string } = { status: '', q: '', limit: 25, offset: 0, sort: 'created_at' };
let checkoutSessions: Array<Record<string, unknown>> = [];
let checkoutSessionFilter = 'review';

function renderPager(
  target: HTMLElement | null,
  meta: { total?: number; limit?: number; offset?: number },
  actionName: string,
): void {
  if (!target) return;
  const total = Math.max(0, Number(meta.total) || 0);
  const limit = Math.max(1, Number(meta.limit) || 25);
  const offset = Math.max(0, Number(meta.offset) || 0);
  const page = Math.floor(offset / limit) + 1;
  const pages = Math.max(1, Math.ceil(total / limit));
  target.innerHTML = `<p class="admin-muted">${total} matching record${total === 1 ? '' : 's'} - page ${page} of ${pages}</p><div class="admin-actions"><button class="btn btn--ghost btn--small" type="button" data-admin-action="${esc(actionName)}" data-offset="${Math.max(0, offset - limit)}"${offset <= 0 ? ' disabled' : ''}>Previous</button><button class="btn btn--ghost btn--small" type="button" data-admin-action="${esc(actionName)}" data-offset="${offset + limit}"${offset + limit >= total ? ' disabled' : ''}>Next</button></div>`;
}

const selectedLeadIds = new Set<string>();
let loadedLeads: Array<Record<string, unknown>> = [];

function updateLeadBulkToolbar(): void {
  const toolbar = document.querySelector<HTMLElement>('[data-admin-lead-bulk]');
  if (!toolbar) return;
  toolbar.hidden = selectedLeadIds.size === 0;
  const count = toolbar.querySelector<HTMLElement>('[data-admin-lead-bulk-count]');
  if (count) count.textContent = `${selectedLeadIds.size} selected`;
  for (const checkbox of document.querySelectorAll<HTMLInputElement>('[data-lead-select]')) {
    checkbox.checked = selectedLeadIds.has(checkbox.value);
  }
}

function leadClassificationLabel(lead: Record<string, unknown>): string {
  if (Number(lead.is_test) === 1) return 'Test';
  if (Number(lead.is_duplicate) === 1) return 'Duplicate';
  return titleCase(String(lead.status ?? 'new'));
}

function leadReasonLabel(reason: string): string {
  const labels: Record<string, string> = {
    linked_customer_history_retained: 'Linked customer history was preserved; archive instead of deleting',
    reservation_history_retained: 'Reservation history was preserved',
    quoted_inquiry_history_retained: 'Quoted history was preserved',
    owner_required: 'Owner authorization is required',
    lead_not_found: 'Record no longer exists',
    lead_not_archived: 'Record is not archived',
  };
  return labels[reason] ?? titleCase(reason.replaceAll('_', ' '));
}

function renderLeadRows(): void {
  const target = document.querySelector<HTMLElement>('[data-admin-leads]');
  if (!target) return;
  if (loadedLeads.length === 0) {
    renderEmpty(target, 'No inquiries match this filter.');
    updateLeadBulkToolbar();
    return;
  }
  target.innerHTML = `<div class="admin-table-scroll"><table class="admin-table"><thead><tr><th><input type="checkbox" data-lead-select-all aria-label="Select all visible inquiries" /></th><th>Date</th><th>Type</th><th>Customer</th><th>Reference</th><th>Delivery</th><th>Classification</th><th>Actions</th></tr></thead><tbody>${loadedLeads
    .map((lead) => {
      const id = String(lead.id);
      const customer = [lead.first_name, lead.last_name].filter(Boolean).join(' ') || String(lead.company_name ?? '') || 'Unlinked';
      const status = String(lead.status ?? '');
      const actions = [
        can('lead.write') ? (status === 'archived' ? `<button class="btn btn--ghost btn--small" type="button" data-admin-action="lead-restore" data-id="${esc(id)}">Restore</button>` : `<button class="btn btn--ghost btn--small" type="button" data-admin-action="lead-archive" data-id="${esc(id)}">Archive</button>`) : '',
        can('lead.write') ? (Number(lead.is_test) === 1 ? `<button class="btn btn--ghost btn--small" type="button" data-admin-action="lead-unmark-test" data-id="${esc(id)}">Not a test</button>` : `<button class="btn btn--ghost btn--small" type="button" data-admin-action="lead-mark-test" data-id="${esc(id)}">Mark as test</button>`) : '',
        can('lead.write') ? (Number(lead.is_duplicate) === 1 ? `<button class="btn btn--ghost btn--small" type="button" data-admin-action="lead-unmark-duplicate" data-id="${esc(id)}">Not a duplicate</button>` : `<button class="btn btn--ghost btn--small" type="button" data-admin-action="lead-mark-duplicate" data-id="${esc(id)}">Mark duplicate</button>`) : '',
        can('lead.write') && status !== 'converted' ? `<button class="btn btn--ghost btn--small" type="button" data-admin-action="lead-mark-converted" data-id="${esc(id)}">Mark converted</button>` : '',
        actor?.role === 'owner' ? `<button class="btn btn--danger btn--small" type="button" data-admin-action="lead-delete" data-id="${esc(id)}">Delete if safe</button>` : '',
      ].filter(Boolean).join('');
      return `<tr><td><input type="checkbox" data-lead-select value="${esc(id)}" aria-label="Select inquiry ${esc(lead.quote_reference || id)}" /></td><td>${esc(dateTime(lead.created_at))}</td><td>${esc(titleCase(String(lead.request_type ?? '').replaceAll('_', ' ')))}</td><td>${esc(customer)}</td><td>${esc(lead.quote_reference)}</td><td>${esc(lead.delivery_status)}${lead.last_delivery_error ? ` · ${esc(lead.last_delivery_error)}` : ''}</td><td><span class="admin-status">${esc(leadClassificationLabel(lead))}</span>${lead.archived_at ? `<p class="admin-muted">Archived ${esc(dateTime(lead.archived_at))}</p>` : ''}</td><td><div class="admin-actions"><button class="btn btn--ghost btn--small" type="button" data-admin-action="lead-open" data-id="${esc(id)}">Open</button><details class="admin-row-actions"><summary>More</summary><div class="admin-actions">${actions}</div></details></div></td></tr>`;
    })
    .join('')}</tbody></table></div>`;
  updateLeadBulkToolbar();
}

async function openLead(leadId: string): Promise<void> {
  const target = document.querySelector<HTMLElement>('[data-admin-lead-detail]');
  if (!target) return;
  const [data, pipelineDetail] = await Promise.all([
    api<{ lead?: Record<string, unknown>; audit?: Array<Record<string, unknown>> }>(
      `/api/admin/leads?id=${encodeURIComponent(leadId)}`,
    ),
    api<Record<string, unknown>>(`/api/admin/pipeline?id=${encodeURIComponent(leadId)}`).catch(() => null),
  ]);
  const lead = data.lead ?? {};
  const payload = (lead.payload ?? {}) as Record<string, unknown>;
  const name = [lead.first_name, lead.last_name].filter(Boolean).join(' ') || lead.company_name || 'Unlinked inquiry';
  const property = [lead.line1, lead.city, lead.state, lead.postal_code].filter(Boolean).join(', ');
  const pipelineLead = pipelineDetail ? asRecord(pipelineDetail.lead) : {};
  const pipelineSection = pipelineDetail
    ? `<div class="admin-lead-pipeline" data-lead-pipeline>
        <h3>Pipeline</h3>
        <dl class="admin-definition">
          <dt>Stage</dt><dd>${esc(titleCase(pipelineLead.pipeline_stage ?? 'new'))}</dd>
          <dt>Owner</dt><dd>${esc(String(pipelineLead.owner_name ?? pipelineLead.opportunity_owner_admin_user_id ?? '') || 'Unassigned')}</dd>
          <dt>Next action</dt><dd>${esc(String(pipelineLead.next_action ?? '') || '—')}</dd>
          <dt>Follow-up</dt><dd>${esc(pipelineLead.follow_up_at ? dateTime(pipelineLead.follow_up_at) : '—')}</dd>
          <dt>Estimated value</dt><dd>${Number(pipelineLead.estimated_value_cents ?? 0) > 0 ? esc(money(pipelineLead.estimated_value_cents)) : '—'}</dd>
          <dt>Lost reason</dt><dd>${esc(String(pipelineLead.lost_reason ?? '') || '—')}</dd>
        </dl>
        ${recordArray(pipelineDetail.estimates).length ? `<h4>Estimates</h4>${recordArray(pipelineDetail.estimates).map((estimate) => `<div class="admin-record"><strong>${esc(estimate.quote_reference ?? 'Estimate')}</strong> · ${esc(titleCase(estimate.status))} · ${esc(money(estimate.total_cents))} · ${esc(dateTime(estimate.created_at))}</div>`).join('')}` : ''}
        ${recordArray(pipelineDetail.tasks).length ? `<h4>Tasks</h4>${recordArray(pipelineDetail.tasks).map((task) => `<div class="admin-record">${esc(task.title ?? 'Task')} · <span class="admin-status">${esc(titleCase(task.status))}</span>${task.due_date ? ` · due ${esc(shortDate(task.due_date))}` : ''}</div>`).join('')}` : '<p class="admin-muted">No linked tasks.</p>'}
        ${recordArray(pipelineDetail.communications).length ? `<h4>Communications</h4>${recordArray(pipelineDetail.communications).slice(0, 8).map((message) => `<div class="admin-record">${esc(titleCase(message.channel))} ${esc(titleCase(message.direction))} · ${esc(titleCase(message.status))}${message.subject || message.template ? ` · ${esc(String(message.subject || message.template))}` : ''} · ${esc(dateTime(message.created_at))}</div>`).join('')}` : ''}
        <h4>Stage history</h4>${recordArray(pipelineDetail.history).length ? recordArray(pipelineDetail.history).map((entry) => `<div class="admin-record"><strong>${esc(titleCase(entry.from_stage || 'new'))} → ${esc(titleCase(entry.to_stage))}</strong>${entry.changed_by_name ? ` · ${esc(String(entry.changed_by_name))}` : ''} · ${esc(dateTime(entry.created_at))}${entry.note ? `<p class="admin-muted">${esc(String(entry.note))}</p>` : ''}${entry.lost_reason ? `<p class="admin-error">Lost reason: ${esc(String(entry.lost_reason))}</p>` : ''}</div>`).join('') : '<p class="admin-muted">No stage history recorded yet.</p>'}
      </div>`
    : '';
  target.hidden = false;
  target.innerHTML = `<div class="admin-card"><div class="admin-detail-head"><h2 class="admin-section-title">${esc(name)}</h2><div class="admin-actions"><span class="admin-status">${esc(leadClassificationLabel(lead))}</span><button class="btn btn--ghost btn--small" type="button" data-admin-action="lead-close">Close</button></div></div>
    <dl class="admin-definition"><dt>Type</dt><dd>${esc(titleCase(String(lead.request_type ?? '').replaceAll('_', ' ')))}</dd><dt>Status</dt><dd>${esc(titleCase(lead.status))}</dd><dt>Classification</dt><dd>${esc(leadClassificationLabel(lead))}</dd><dt>Reference</dt><dd>${esc(lead.quote_reference || '—')}</dd><dt>Delivery</dt><dd>${esc(lead.delivery_status)}${lead.last_delivery_error ? ` · ${esc(lead.last_delivery_error)}` : ''}</dd><dt>Created</dt><dd>${esc(dateTime(lead.created_at))}</dd><dt>Property</dt><dd>${esc(property || 'Not linked')}</dd><dt>Customer</dt><dd>${lead.customer_id ? `<div class="admin-actions"><button class="btn btn--ghost btn--small" type="button" data-admin-action="customer-open" data-id="${esc(lead.customer_id)}">Open linked customer</button><button class="btn btn--secondary btn--small" type="button" data-admin-action="lead-commercial-packet" data-id="${esc(lead.customer_id)}" data-email="${esc(String(payload.email ?? ''))}">Send commercial sales packet</button></div>` : 'Unlinked inquiry'}</dd></dl>
    ${pipelineSection}
    <h3>Request details</h3><dl class="admin-definition">${leadDetails(payload)}</dl>
    <h3>History</h3>${(data.audit ?? []).length ? `<ul class="admin-result-list">${(data.audit ?? []).map((entry) => `<li>${esc(dateTime(entry.created_at))} · ${esc(titleCase(String(entry.action ?? '').replaceAll('_', ' ')))}${entry.success ? '' : ' (failed)'}</li>`).join('')}</ul>` : '<p class="admin-muted">No recorded history.</p>'}
  </div>`;
  target.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function loadLeads(status = leadPage.status, query = leadPage.q): Promise<void> {
  if (status !== leadPage.status || query !== leadPage.q) {
    leadPage.status = status;
    leadPage.q = query;
    leadPage.offset = 0;
  }
  const params = new URLSearchParams({
    status: leadPage.status,
    q: leadPage.q,
    limit: String(leadPage.limit),
    offset: String(leadPage.offset),
    sort: leadPage.sort,
  });
  const data = await api<{ leads?: Array<Record<string, unknown>>; total?: number; limit?: number; offset?: number }>(`/api/admin/leads?${params.toString()}`);
  const target = document.querySelector<HTMLElement>('[data-admin-leads]');
  if (!target) return;
  loadedLeads = data.leads ?? [];
  renderPager(document.querySelector<HTMLElement>('[data-admin-leads-pagination]'), data, 'leads-page');
  renderLeadRows();
}

type LeadBulkOperation = 'archive' | 'restore' | 'delete' | 'mark_test' | 'mark_duplicate' | 'mark_converted';

async function leadBulkAction(operation: LeadBulkOperation): Promise<void> {
  const ids = [...selectedLeadIds];
  if (ids.length === 0) return;
  const deleteAction = operation === 'delete';
  const classification = ['mark_test', 'mark_duplicate', 'mark_converted'].includes(operation);
  const confirmed = await adminConfirm({
    title: `${titleCase(operation.replaceAll('_', ' '))} ${ids.length} selected inquir${ids.length === 1 ? 'y' : 'ies'}?`,
    body: `<p><strong>${ids.length} selected</strong></p><p>${deleteAction ? 'Only disposable or explicitly classified test inquiries are permanently removed. Customer, financial, agreement and completed-service history is never deleted.' : classification ? 'This classification removes the records from actionable counts and the active pipeline. It does not delete history.' : operation === 'restore' ? 'Archived inquiries return to their previous pipeline status.' : 'Archived inquiries leave the active queue. Historical delivery and request data are preserved.'}</p>`,
    confirmLabel: `${titleCase(operation.replaceAll('_', ' '))} ${ids.length}`,
    danger: deleteAction,
  });
  if (!confirmed) return;
  const result = await api<{
    succeeded?: number;
    failed?: number;
    reasons?: Array<{ reason: string; count: number }>;
    results?: Array<{ id: string; ok: boolean; error?: string }>;
  }>('/api/admin/leads', {
    method: 'POST',
    body: JSON.stringify({ action: 'bulk', operation, leadIds: ids, confirm: true }),
  });
  const target = document.querySelector<HTMLElement>('[data-admin-lead-bulk-result]');
  if (target) {
    const reasons = result.reasons ?? [];
    target.innerHTML = `<ul class="admin-result-list"><li><strong>${result.succeeded ?? 0} completed</strong> · ${result.failed ?? 0} skipped${reasons.length ? ` · ${reasons.map((entry) => `${entry.count} ${leadReasonLabel(entry.reason)}`).join('; ')}` : ''}</li></ul>`;
  }
  selectedLeadIds.clear();
  if ((result.failed ?? 0) > 0) setAppError(`${result.succeeded ?? 0} updated. ${result.failed} skipped for the documented retention reasons.`);
  else setSuccess(`${result.succeeded ?? 0} inquiry record(s) updated.`);
  await loadLeads();
}

let testPreviewIds: string[] = [];

async function previewTestLeads(): Promise<void> {
  const target = document.querySelector<HTMLElement>('[data-admin-test-preview-result]');
  const apply = document.querySelector<HTMLButtonElement>('[data-admin-action="lead-test-apply"]');
  if (target) target.textContent = 'Reviewing suspected test records…';
  try {
    const data = await api<{ suspects?: Array<Record<string, unknown>> }>('/api/admin/leads?view=test_preview');
    const suspects = data.suspects ?? [];
    testPreviewIds = suspects.map((entry) => String(entry.id));
    if (apply) apply.hidden = suspects.length === 0;
    if (!target) return;
    target.innerHTML = suspects.length
      ? `<p class="admin-muted">${suspects.length} suspected test record(s). Review the evidence before confirming.</p><div class="admin-table-scroll"><table class="admin-table"><thead><tr><th>Reference</th><th>Customer</th><th>Status</th><th>Evidence</th></tr></thead><tbody>${suspects.map((entry) => `<tr><td>${esc(entry.reference || entry.id)}</td><td>${esc(entry.customerName || 'Unlinked')}</td><td>${esc(titleCase(String(entry.status ?? '')))}</td><td>${esc((Array.isArray(entry.reasons) ? (entry.reasons as string[]) : []).join('; '))}</td></tr>`).join('')}</tbody></table></div>`
      : '<p class="admin-muted">No suspected test records were found. A familiar name alone is not treated as evidence.</p>';
  } catch (error) {
    if (target) target.textContent = friendly(error);
  }
}

async function applyTestPreview(): Promise<void> {
  if (testPreviewIds.length === 0) return;
  const confirmed = await adminConfirm({
    title: `Mark ${testPreviewIds.length} previewed record(s) as test?`,
    body: '<p>This classification excludes them from actionable counts and the active sales pipeline. It does not delete customers, financial records, agreements or service history.</p>',
    confirmLabel: 'Mark as test',
  });
  if (!confirmed) return;
  try {
    const result = await api<{ succeeded?: number; failed?: number; reasons?: Array<{ reason: string; count: number }> }>('/api/admin/leads', {
      method: 'POST',
      body: JSON.stringify({ action: 'bulk', operation: 'mark_test', leadIds: testPreviewIds, confirm: true }),
    });
    setSuccess(`${result.succeeded ?? 0} inquiry record(s) classified as test. ${result.failed ?? 0} skipped.`);
    testPreviewIds = [];
    const apply = document.querySelector<HTMLButtonElement>('[data-admin-action="lead-test-apply"]');
    if (apply) apply.hidden = true;
    await loadLeads();
  } catch (error) {
    setAppError(friendly(error));
  }
}

async function loadCustomerOptions(): Promise<void> {
  const data = await api<{ customers?: Array<Record<string, unknown>> }>('/api/admin/customers?status=active&limit=200');
  const options = (data.customers ?? []).map((customer) => {
    const name = [customer.first_name, customer.last_name].filter(Boolean).join(' ') || customer.company_name || customer.id;
    return `<option value="${esc(customer.id)}">${esc(name)}${customer.email ? ` — ${esc(customer.email)}` : ''}</option>`;
  }).join('');
  for (const select of document.querySelectorAll<HTMLSelectElement>('[data-admin-customer-options]')) {
    const current = select.value;
    select.innerHTML = `<option value="">Choose a customer</option>${options}`;
    if (current) select.value = current;
  }
}

async function loadCustomers(query = customerPage.q): Promise<void> {
  if (query !== customerPage.q) {
    customerPage.q = query;
    customerPage.offset = 0;
  }
  if (!preserveCustomerLocation) {
    openCustomerId = '';
    activeCustomer360 = null;
    customer360State = null;
  }
  const params = new URLSearchParams({
    q: customerPage.q,
    status: customerPage.status,
    segment: customerPage.segment,
    limit: String(customerPage.limit),
    offset: String(customerPage.offset),
    sort: customerPage.sort,
  });
  const data = await api<{ customers?: Array<Record<string, unknown>>; total?: number; limit?: number; offset?: number }>(`/api/admin/customers?${params.toString()}`);
  const list = document.querySelector<HTMLElement>('[data-admin-customers]');
  const detail = document.querySelector<HTMLElement>('[data-admin-customer-detail]');
  document.querySelector<HTMLElement>('[data-admin-view="customers"]')?.classList.remove('admin-customer-workspace-open');
  const directory = document.querySelector<HTMLElement>('[data-customer-directory]');
  if (directory) directory.hidden = false;
  if (!list) return;
  if (detail) { detail.hidden = true; detail.innerHTML = ''; }
  renderPager(document.querySelector<HTMLElement>('[data-admin-customers-pagination]'), data, 'customers-page');
  syncCustomerDirectoryUrl();
  if ((data.customers ?? []).length === 0) {
    const label =
      customerPage.status === 'deleted'
        ? 'No deleted or anonymized customer records match this view.'
        : customerPage.status === 'archived'
          ? 'No archived customers match this view.'
          : customerPage.segment
            ? 'No customers match this filter and search.'
            : customerPage.status === 'active'
              ? 'No active customers match this search.'
              : 'No customers match this search.';
    return renderEmpty(list, query ? 'No matching customers.' : label);
  }
  const seeFinance = can('finance.read');
  list.innerHTML = `<div class="admin-table-scroll"><table class="admin-table admin-customer-directory"><thead><tr><th>Customer</th><th>Contact</th><th>Service</th><th>Next service</th><th>Account readiness</th>${seeFinance ? '<th>Balance</th>' : ''}<th>Branch</th><th></th></tr></thead><tbody>${(data.customers ?? []).map((customer) => {
    const name = [customer.first_name, customer.last_name].filter(Boolean).join(' ') || customer.company_name || 'Customer';
    const anonymized = name === 'Deleted Customer';
    const recurring = String(customer.recurring_frequency ?? '');
    const balance = Number(customer.balance_cents ?? 0);
    const nextAppointment = String(customer.next_appointment_at ?? '');
    const lastService = String(customer.last_service_at ?? '');
    const unsignedDocs = Number(customer.unsigned_document_count ?? 0);
    const dueTasks = Number(customer.due_task_count ?? 0);
    const contact = anonymized
      ? 'Removed for privacy'
      : [String(customer.email ?? ''), String(customer.phone ?? '')].filter(Boolean).join(' · ') || 'Not recorded';
    const serviceLabel = anonymized
      ? 'Removed'
      : `${recurring ? `Recurring (${titleCase(recurring)})` : 'One-time / no active plan'}${lastService ? ` · last service ${shortDate(lastService)}` : ''}`;
    const readiness: string[] = [];
    if (unsignedDocs > 0) readiness.push(`${unsignedDocs} unsigned document${unsignedDocs === 1 ? '' : 's'}`);
    if (dueTasks > 0) readiness.push(`${dueTasks} follow-up${dueTasks === 1 ? '' : 's'} due`);
    if (seeFinance && balance > 0) readiness.push(`${money(balance)} balance`);
    return `<tr><td><strong>${esc(anonymized ? 'Anonymized customer record' : name)}</strong><br /><span class="admin-status">${esc(anonymized ? 'Deleted' : titleCase(String(customer.status ?? 'active')))}</span></td><td>${esc(contact)}</td><td>${esc(serviceLabel)}</td><td>${nextAppointment ? `${esc(dateTime(nextAppointment))}` : '<span class="admin-muted">—</span>'}</td><td>${readiness.length ? `<span class="admin-status admin-status--warn">${esc(readiness.join(' · '))}</span>` : '<span class="admin-muted">Up to date</span>'}</td>${seeFinance ? `<td>${balance > 0 ? `<span class="admin-error">${esc(money(balance))}</span>` : '<span class="admin-muted">$0.00</span>'}</td>` : ''}<td>${esc(customer.branch_name)}</td><td><button class="btn btn--secondary btn--small" type="button" data-admin-action="customer-open" data-id="${esc(customer.id)}">Open workspace</button></td></tr>`;
  }).join('')}</tbody></table></div>`;
  void loadCustomerOptions();
}

function optionMarkup(
  options: readonly { value: string; label: string }[],
  current: unknown,
  blankLabel: string,
): string {
  const selected = String(current ?? '');
  return `<option value="">${esc(blankLabel)}</option>${options
    .map((option) => `<option value="${esc(option.value)}"${option.value === selected ? ' selected' : ''}>${esc(option.label)}</option>`)
    .join('')}`;
}

function propertyFields(property: Record<string, unknown> = {}, options: { firstProperty?: boolean } = {}): string {
  const propertyType = String(property.property_type ?? '');
  const pets = String(property.pets ?? '');
  const isPrimary = options.firstProperty ? true : Number(property.is_primary) === 1;
  const numberInput = (name: string, label: string, limits: { min: number; max: number; step?: number }, value: unknown, hint = '') =>
    `<label>${esc(label)}${hint ? ` <span class="admin-muted">${esc(hint)}</span>` : ''}<input name="${name}" type="number" min="${limits.min}" max="${limits.max}" step="${limits.step ?? 1}" value="${value === null || value === undefined ? '' : esc(value)}" /></label>`;
  return `<div class="admin-form--grid">
    <label>Property label <input name="label" value="${esc(property.label ?? 'Service property')}" maxlength="80" /></label>
    <div class="admin-field--wide admin-address-block" data-admin-address-block>
      <div class="admin-address-grid">
        <label class="admin-field--wide">Street address
          <input name="line1" value="${esc(property.line1 ?? '')}" maxlength="200" autocomplete="off" data-admin-address-input required />
        </label>
        <label>Apartment / unit <input name="line2" value="${esc(property.line2 ?? '')}" maxlength="120" data-admin-address-unit /></label>
        <label>City <input name="city" value="${esc(property.city ?? '')}" maxlength="80" data-admin-address-city /></label>
        <label>State <input name="state" value="${esc(property.state ?? 'FL')}" maxlength="2" data-admin-address-state /></label>
        <label>ZIP <input name="postalCode" value="${esc(property.postal_code ?? '')}" inputmode="numeric" maxlength="10" data-admin-address-zip /></label>
        <input type="hidden" name="latitude" value="${property.latitude === null || property.latitude === undefined ? '' : esc(property.latitude)}" data-admin-address-lat />
        <input type="hidden" name="longitude" value="${property.longitude === null || property.longitude === undefined ? '' : esc(property.longitude)}" data-admin-address-lng />
        <input type="hidden" name="precision" value="${esc(property.precision ?? '')}" data-admin-address-precision />
      </div>
      <p class="admin-address-status" data-admin-address-status role="status" aria-live="polite"></p>
    </div>
    <label>Property type <select name="propertyType">${optionMarkup(PROPERTY_TYPE_OPTIONS, propertyType, 'Not specified')}</select></label>
    ${numberInput('squareFeet', 'Square footage', RESIDENTIAL_INPUT_LIMITS.squareFeet, property.square_feet)}
    ${numberInput('bedrooms', 'Bedrooms', RESIDENTIAL_INPUT_LIMITS.bedrooms, property.bedrooms)}
    ${numberInput('fullBaths', 'Full bathrooms', RESIDENTIAL_INPUT_LIMITS.fullBaths, property.full_baths)}
    ${numberInput('halfBaths', 'Half bathrooms', RESIDENTIAL_INPUT_LIMITS.halfBaths, property.half_baths)}
    ${numberInput('stories', 'Floors / stories', { min: 0, max: 20, step: 1 }, property.stories)}
    ${numberInput('beds', 'Beds to reset (STR)', RESIDENTIAL_INPUT_LIMITS.beds, property.beds)}
    <label>Pets <select name="pets">${optionMarkup(PET_OPTIONS, pets, 'Not specified')}</select></label>
    ${actor?.role === 'owner' ? `<label class="admin-field--wide">Access instructions (ordinary instructions only — never door, gate, alarm or lockbox codes) <textarea name="accessNotes" rows="2" maxlength="1000">${esc(property.access_notes ?? '')}</textarea></label>
    <label class="admin-field--wide">Parking instructions <textarea name="parkingNotes" rows="2" maxlength="1000">${esc(property.parking_notes ?? '')}</textarea></label>` : ''}
    <p class="admin-muted admin-field--wide">Actual access codes and credentials belong in the encrypted Secure access vault on the property's Properties tab, never in ordinary notes.</p>
    <label class="admin-field--wide">Internal property notes <textarea name="internalNotes" rows="2" maxlength="4000">${esc(property.internal_notes ?? '')}</textarea></label>
    <label><input type="checkbox" name="isPrimary" value="yes"${isPrimary ? ' checked' : ''} /> Primary property</label>
  </div>`;
}

function propertyProfileSummary(property: Record<string, unknown>): string {
  const type = PROPERTY_TYPE_OPTIONS.find((option) => option.value === property.property_type)?.label;
  const pet = PET_OPTIONS.find((option) => option.value === property.pets)?.label;
  const specs = [
    type,
    property.square_feet ? `${property.square_feet} sq ft` : '',
    property.bedrooms !== null && property.bedrooms !== undefined ? `${property.bedrooms} bedrooms` : '',
    property.full_baths !== null && property.full_baths !== undefined ? `${property.full_baths} full baths` : '',
    property.half_baths ? `${property.half_baths} half baths` : '',
    property.stories ? `${property.stories} stories` : '',
    property.beds ? `${property.beds} beds to reset` : '',
    pet,
  ].filter(Boolean);
  return `<p>${esc([property.line1, property.line2, property.city, property.state, property.postal_code].filter(Boolean).join(', '))}</p>
    ${specs.length ? `<p class="admin-muted">${esc(specs.join(' · '))}</p>` : ''}
    ${property.access_notes ? `<p class="admin-muted"><strong>Access:</strong> ${esc(property.access_notes)}</p>` : ''}
    ${property.parking_notes ? `<p class="admin-muted"><strong>Parking:</strong> ${esc(property.parking_notes)}</p>` : ''}
    ${property.internal_notes ? `<p class="admin-muted"><strong>Internal property note:</strong> ${esc(property.internal_notes)}</p>` : ''}`;
}

function customerForm(customer: Record<string, unknown> = {}): string {
  return `<form class="admin-form admin-form--grid" style="max-width:none" data-form="${customer.id ? 'customer-update' : 'customer-create'}">
    ${customer.id ? `<input type="hidden" name="customerId" value="${esc(customer.id)}" />` : ''}
    <label>First name <input name="firstName" value="${esc(customer.first_name)}" /></label>
    <label>Last name <input name="lastName" value="${esc(customer.last_name)}" /></label>
    <label>Company <input name="companyName" value="${esc(customer.company_name)}" /></label>
    <label>Email <input name="email" type="email" value="${esc(customer.email)}" /></label>
    <label>Phone <input name="phone" value="${esc(customer.phone)}" /></label>
    <label>Status <select name="status"><option value="active"${customer.status !== 'archived' ? ' selected' : ''}>Active</option><option value="archived"${customer.status === 'archived' ? ' selected' : ''}>Archived</option></select></label>
    <label class="admin-field--wide">Notes summary <textarea name="notesSummary" rows="3">${esc(customer.notes_summary)}</textarea></label>
    <label><input type="checkbox" name="doNotContact" value="yes"${Number(customer.do_not_contact) ? ' checked' : ''} /> Do not contact</label>
    <label><input type="checkbox" name="marketingConsent" value="yes"${Number(customer.marketing_consent) ? ' checked' : ''} /> Marketing consent</label>
    ${customer.id ? '' : `<label class="admin-field--wide"><input type="checkbox" name="allowSharedContact" value="yes" /> Allow a phone or email already used by another customer (shared household or office). This never merges the records.</label>`}
    ${customer.id ? '' : `<fieldset class="admin-field--wide"><legend>First property (optional)</legend>${propertyFields({}, { firstProperty: true })}</fieldset>`}
    <button class="btn btn--primary btn--small" type="submit">${customer.id ? 'Save customer' : 'Create customer'}</button>
  </form>`;
}

function renderCustomerCreate(): void {
  const detail = document.querySelector<HTMLElement>('[data-admin-customer-detail]');
  if (!detail) return;
  detail.hidden = false;
  detail.innerHTML = `<div class="admin-card"><h2 class="admin-section-title">New customer</h2>${customerForm()}</div>`;
}

const customerObligations = new Map<
  string,
  { appointments: number; plans: number; invoices: number; documents: number }
>();
let openCustomerId = '';

function automaticPaymentPrerequisiteLabel(code: string): string {
  const labels: Record<string, string> = {
    verified_authorization_required: 'a verified active payment authorization',
    recurring_authorization_required: 'a verified recurring payment authorization (a one-time authorization cannot enable automatic payments)',
    authorization_revoked: 'a new signed authorization (the previous authorization was revoked)',
    authorization_expired: 'a new signed authorization (the previous authorization expired)',
    authorization_used: 'a new signed authorization (the previous authorization was already used)',
    payment_method_required: 'an active saved payment method',
    authorization_payment_method_required: 'a saved payment method linked to the signed authorization',
  };
  return labels[code] ?? titleCase(code.replaceAll('_', ' '));
}

interface BillingCardContext {
  customer: Record<string, unknown>;
  contacts: Array<Record<string, unknown>>;
  properties: Array<Record<string, unknown>>;
  appointments: Array<Record<string, unknown>>;
  invoices: Array<Record<string, unknown>>;
  payments: Array<Record<string, unknown>>;
  documentRequests: Array<Record<string, unknown>>;
  recurringPlans: Array<Record<string, unknown>>;
}

function automaticPaymentsSection(customerId: string, state: Record<string, unknown>, gates: { savedCardsEnabled: boolean; offSessionEnabled: boolean; automaticCollectionEnabled: boolean }): string {
  const enabled = state.enabled === true;
  const authorizationStatus = String(state.authorizationStatus ?? 'unverified');
  const methodStatus = String(state.paymentMethodStatus ?? 'missing');
  const authorizationLabels: Record<string, string> = {
    verified: 'Verified',
    unverified: 'Unverified',
    revoked: 'Revoked',
    expired: 'Expired',
    used: 'Used',
  };
  const methodLabels: Record<string, string> = {
    available: 'Available',
    missing: 'Missing',
    requires_action: 'Requires action',
  };
  const method = (state.paymentMethod as Record<string, unknown> | null) ?? null;
  const authorization = (state.authorization as Record<string, unknown> | null) ?? null;
  const scope = (state.scope as Record<string, unknown> | null) ?? null;
  const lastPayment = (state.lastPayment as Record<string, unknown> | null) ?? null;
  const processing = (state.processingPayment as Record<string, unknown> | null) ?? null;
  const outstanding = (state.outstandingInvoices as Record<string, unknown> | null) ?? null;
  const plans = Array.isArray(state.activeRecurringPlans)
    ? (state.activeRecurringPlans as Array<Record<string, unknown>>)
    : [];
  const prerequisites = Array.isArray(state.prerequisites)
    ? (state.prerequisites as unknown[]).map((entry) => String(entry)).filter(Boolean)
    : [];
  const methodSummary = method
    ? `${titleCase(String(method.brand ?? 'card'))} \u2022\u2022\u2022\u2022 ${String(method.last4 ?? '')}${method.expMonth && method.expYear ? ` \u00b7 Exp ${String(method.expMonth).padStart(2, '0')}/${String(method.expYear)}` : ''}`
    : 'No active saved payment method on file';
  const scopeSummary = scope
    ? [
        scope.authorizationKind === 'recurring'
          ? `Recurring${scope.frequency ? ` (${titleCase(String(scope.frequency))})` : ''}`
          : 'One-time authorization',
        scope.serviceCode ? titleCase(String(scope.serviceCode).replaceAll(/[-_]+/g, ' ')) : '',
        scope.propertyAddress ? String(scope.propertyAddress) : '',
        scope.maxAmountCents ? `${money(Number(scope.maxAmountCents) || 0)} maximum per charge` : '',
        scope.collectionTiming === 'before_service'
          ? 'Before-service charges'
          : scope.collectionTiming === 'on_billing_date'
            ? 'On billing date only'
            : 'After-service charges only',
        scope.firstChargeDate ? `first charge ${String(scope.firstChargeDate)}` : '',
        scope.expiresAt ? `expires ${dateTime(String(scope.expiresAt))}` : '',
      ]
        .filter(Boolean)
        .join(' \u00b7 ')
    : 'No verified authorization scope recorded.';
  const lastPaymentSummary = lastPayment
    ? `${titleCase(String(lastPayment.status ?? ''))} \u00b7 ${money(Number(lastPayment.amountCents) || 0)} \u00b7 ${dateTime(String(lastPayment.receivedAt ?? lastPayment.createdAt ?? ''))}${Number(lastPayment.tipCents ?? 0) > 0 ? ` (includes ${money(Number(lastPayment.tipCents) || 0)} tip)` : ''}`
    : 'No payment recorded yet.';
  const outstandingSummary = outstanding && Number(outstanding.count ?? 0) > 0
    ? `${Number(outstanding.count ?? 0)} invoice(s) \u00b7 ${money(Number(outstanding.balanceCents) || 0)} outstanding`
    : 'No outstanding invoices.';
  const blocked = enabled && state.collectionBlockedReason
    ? `<p class="admin-error" role="alert">Collection is blocked: ${esc(automaticPaymentPrerequisiteLabel(String(state.collectionBlockedReason)))}.</p>`
    : '';
  const missing =
    !enabled && prerequisites.length > 0
      ? `<p class="admin-error">Before enabling, the customer needs ${esc(prerequisites.map(automaticPaymentPrerequisiteLabel).join('; '))}.</p>`
      : '';
  const processingNotice = processing
    ? `<p class="admin-error" role="status">A saved-card payment of ${esc(money(Number(processing.amountCents) || 0))} was already submitted and is ${esc(titleCase(String(processing.providerStatus ?? 'pending')))}. Disabling automatic payments will not cancel a payment that is already processing. Reconcile an uncertain outcome before another charge.</p>`
    : '';
  const plansSummary = plans.length
    ? `<p class="admin-muted">Recurring service: ${plans
        .map(
          (plan) =>
            `${esc(titleCase(String(plan.frequency ?? '')))} (${esc(titleCase(String(plan.status ?? '')))}, ${esc(money(Number(plan.ongoingPriceCents) || 0))} per visit${plan.nextVisitDate ? `, next ${esc(String(plan.nextVisitDate))}` : ''})`,
        )
        .join('; ')}</p>`
    : '<p class="admin-muted">No active recurring plan is recorded for this customer.</p>';
  const toggle = can('finance.write')
    ? `<div class="admin-actions"><button class="btn btn--${enabled ? 'danger' : 'primary'} btn--small" type="button" data-admin-action="automatic-payments-toggle" data-id="${esc(customerId)}" data-enabled="${enabled ? 'false' : 'true'}">${enabled ? 'Disable automatic payments' : 'Enable automatic payments'}</button></div>`
    : '<p class="admin-muted">Finance write permission is required to change this setting.</p>';
  return `<div class="admin-billing-section" data-automatic-payments="${esc(customerId)}">
      <div class="admin-detail-head"><h4 style="margin:0;">Automatic payments</h4><span class="admin-status">${enabled ? 'ON' : 'OFF'}</span></div>
      <dl class="admin-definition">
        <dt>Automatic payments</dt><dd>${enabled ? 'ON' : 'OFF'}</dd>
        <dt>Authorization</dt><dd>${esc(authorizationLabels[authorizationStatus] ?? titleCase(authorizationStatus))}${authorization ? ` \u00b7 ${esc(titleCase(String(authorization.status ?? '')))}` : ''}</dd>
        <dt>Payment method</dt><dd>${esc(methodLabels[methodStatus] ?? titleCase(methodStatus))} \u00b7 ${esc(methodSummary)}</dd>
        <dt>Applicable scope</dt><dd>${esc(scopeSummary)}</dd>
        <dt>Last payment result</dt><dd>${esc(lastPaymentSummary)}</dd>
        <dt>Outstanding invoices</dt><dd>${esc(outstandingSummary)}</dd>
        <dt>Deployment collection</dt><dd>Saved-card setup ${gates.savedCardsEnabled ? 'enabled' : 'disabled'}; off-session charging ${gates.offSessionEnabled ? 'enabled' : 'disabled'}; automatic collection ${gates.automaticCollectionEnabled ? 'enabled' : 'disabled'}</dd>
      </dl>
      ${plansSummary}
      ${blocked}${missing}${processingNotice}
      <p class="admin-muted">Enabling requires a verified recurring authorization and a linked active card. It records the preference only; it does not charge the customer, collect outstanding invoices, or create a Stripe subscription. Disabling blocks future automatic attempts without cancelling the plan, deleting invoices or cards, revoking the signed authorization, or blocking separately authorized manual charges and manual invoice payments.</p>
      ${toggle}
    </div>`;
}

function billingWorkspaceCard(customerId: string, rawAuto: unknown, rawWorkspace: unknown, context: BillingCardContext): string {
  const auto = rawAuto && typeof rawAuto === 'object' ? (rawAuto as Record<string, unknown>) : {};
  if (!rawAuto && !rawWorkspace) return '';
  const workspace = rawWorkspace && typeof rawWorkspace === 'object' ? (rawWorkspace as Record<string, unknown>) : {};
  const profile = (workspace.profile as Record<string, unknown> | undefined) ?? {};
  const financialParty = (profile.financialParty as Record<string, unknown> | null | undefined) ?? null;
  const methods = Array.isArray(workspace.paymentMethods) ? (workspace.paymentMethods as Array<Record<string, unknown>>) : [];
  const authorizations = Array.isArray(workspace.authorizations) ? (workspace.authorizations as Array<Record<string, unknown>>) : [];
  const services = Array.isArray(workspace.services) ? (workspace.services as Array<Record<string, unknown>>) : [];
  const openInvoices = Array.isArray(workspace.outstandingInvoices)
    ? (workspace.outstandingInvoices as Array<Record<string, unknown>>)
    : [];
  const deployment = (workspace.deployment as Record<string, unknown> | undefined) ?? {};
  const gates = {
    savedCardsEnabled:
      auto.savedCardsEnabled === true || deployment.savedCardsEnabled === true,
    offSessionEnabled:
      auto.offSessionEnabled === true || deployment.offSessionEnabled === true,
    automaticCollectionEnabled:
      auto.automaticCollectionEnabled === true ||
      deployment.automaticCollectionEnabled === true,
  };
  const canWrite = can('finance.write');
  const primaryEmail = String(context.contacts.find((contact) => contact.kind === 'email')?.value ?? '');
  const primaryProperty = context.properties.find((property) => Number(property.is_primary) === 1) ?? context.properties[0] ?? null;
  const billingName =
    String(profile.billingName ?? '') ||
    [context.customer.first_name, context.customer.last_name].filter(Boolean).join(' ') ||
    String(context.customer.company_name ?? '') ||
    'Customer';
  const billingEmail = String(profile.billingEmail ?? '') || primaryEmail;
  const billingAddress =
    String(profile.billingAddress ?? '') ||
    (primaryProperty
      ? [primaryProperty.line1, primaryProperty.line2, primaryProperty.city, primaryProperty.state, primaryProperty.postal_code]
          .filter(Boolean)
          .join(', ')
      : '');
  const openBalance = openInvoices.reduce((sum, invoice) => sum + Math.max(0, Number(invoice.balanceCents) || 0), 0);
  const financialPartyLabel = financialParty
    ? `${String(financialParty.displayName || 'Financial party')} (${String(financialParty.kind || 'party')}${financialParty.stripeCustomerId ? `, Stripe customer linked` : ''})`
    : 'No separate financial party record';
  const methodRows = methods.length
    ? methods
        .map((method) => {
          const methodId = String(method.id ?? '');
          const isDefault = method.isDefault === true;
          const status = String(method.status ?? 'unavailable');
          const statusLabel = String(method.statusLabel ?? titleCase(status));
          const brand = titleCase(String(method.brand ?? 'Card'));
          const last4 = String(method.last4 ?? '');
          const exp =
            method.expMonth && method.expYear
              ? `Expires ${String(method.expMonth).padStart(2, '0')}/${String(method.expYear)}`
              : 'Expiration not recorded';
          const authCount = Array.isArray(method.authorizationIds) ? method.authorizationIds.length : 0;
          const authorizationText =
            authCount > 0
              ? `${authCount} active authorization(s) cover this card`
              : status === 'active'
                ? 'No active structured authorization covers this card'
                : 'Not eligible for charging';
          const actions = [
            canWrite && status === 'active' && !isDefault
              ? `<button class="btn btn--secondary btn--small" type="button" data-admin-action="payment-method-default" data-id="${esc(customerId)}" data-method-id="${esc(methodId)}">Set default</button>`
              : '',
            canWrite && String(method.storedStatus ?? '') !== 'revoked'
              ? `<button class="btn btn--ghost btn--small" type="button" data-admin-action="payment-method-remove" data-id="${esc(customerId)}" data-method-id="${esc(methodId)}">Remove card</button>`
              : '',
            authCount > 0
              ? `<button class="btn btn--ghost btn--small" type="button" data-admin-action="billing-review-authorizations" data-id="${esc(customerId)}">Review authorization</button>`
              : '',
            canWrite && authCount === 0 && status === 'active'
              ? `<button class="btn btn--ghost btn--small" type="button" data-admin-action="billing-request-authorization" data-id="${esc(customerId)}">Request authorization</button>`
              : '',
          ]
            .filter(Boolean)
            .join('');
          return `<div class="admin-method-row" data-payment-method-row="${esc(methodId)}">
            <p><strong>${esc(brand)} ending in ${esc(last4)}</strong> ${isDefault ? '<span class="admin-status">Default</span>' : ''} <span class="admin-status">${esc(statusLabel)}</span></p>
            <p class="admin-muted">${esc(exp)}${method.billingName ? ` \u00b7 Billing name: ${esc(String(method.billingName))}` : ''} \u00b7 ${esc(authorizationText)}${String(method.source ?? '') === 'stripe_reconciliation' ? ` \u00b7 Reconciled from existing Stripe customer${method.reconciledAt ? ` ${esc(dateTime(String(method.reconciledAt)))}` : ''}` : ''}</p>
            ${actions ? `<div class="admin-actions">${actions}</div>` : ''}
          </div>`;
        })
        .join('')
    : '<p class="admin-muted">No saved payment methods are recorded. Use Add payment method to create a secure hosted card setup link.</p>';
  const authorizationRows = authorizations.length
    ? authorizations
        .map((authorization) => {
          const id = String(authorization.id ?? '');
          const effectiveStatus = String(authorization.effectiveStatus ?? authorization.status ?? '');
          const kind = String(authorization.authorizationKind ?? 'one_time');
          const timing = String(authorization.collectionTiming ?? 'after_service');
          const timingLabel =
            timing === 'before_service'
              ? 'Before service'
              : timing === 'on_billing_date'
                ? 'On billing date'
                : 'After service';
          const revocable = canWrite && effectiveStatus === 'active';
          const sourceSigningRequestId = String(authorization.sourceSigningRequestId ?? '');
          const details = authorization.signedContentText
            ? `<details class="admin-detail-toggle"><summary>View signed authorization document</summary><pre style="white-space:pre-wrap">${esc(String(authorization.signedContentText))}</pre><p class="admin-muted">${authorization.documentSha256 ? `SHA-256 ${esc(String(authorization.documentSha256))}` : ''}</p></details>`
            : '';
          return `<div class="admin-auth-row" data-authorization-row="${esc(id)}">
            <p><strong>${kind === 'recurring' ? `Recurring authorization${authorization.frequency ? ` (${esc(titleCase(String(authorization.frequency)))})` : ''}` : 'One-time authorization'}</strong> <span class="admin-status">${esc(String(authorization.statusLabel ?? titleCase(effectiveStatus)))}</span></p>
            <p class="admin-muted">Maximum ${esc(money(Number(authorization.maxAmountCents) || 0))} per charge · ${esc(titleCase(String(authorization.serviceCode ?? '').replaceAll(/[-_]+/g, ' ')))}${authorization.propertyAddress ? ` · ${esc(String(authorization.propertyAddress))}` : ''} · ${esc(timingLabel)}${authorization.firstChargeDate ? ` · First charge ${esc(String(authorization.firstChargeDate))}` : ''} · ${authorization.expiresAt ? `Expires ${esc(dateTime(String(authorization.expiresAt)))}` : 'No expiration recorded'}</p>
            <p class="admin-muted">Payment method: ${esc(String(authorization.savedPaymentMethodLabel || 'Not linked'))} · Used ${esc(String(Number(authorization.usageCount) || 0))} time(s)${Number(authorization.usageTotalCents) > 0 ? ` (${esc(money(Number(authorization.usageTotalCents)))} collected)` : ''}${authorization.lastUsedAt ? ` · Last ${esc(dateTime(String(authorization.lastUsedAt)))}` : ''}${authorization.revokedAt ? ` · Revoked ${esc(dateTime(String(authorization.revokedAt)))}` : ''}</p>
            ${sourceSigningRequestId ? `<p class="admin-muted">Structured record reconciled from executed signed document${authorization.reconciledAt ? ` on ${esc(dateTime(String(authorization.reconciledAt)))}` : ''}${authorization.sourceDocumentSha256 ? ` · Document SHA-256 ${esc(String(authorization.sourceDocumentSha256))}` : ''}.</p>` : ''}
            ${details}
            <div class="admin-actions">${revocable ? `<button class="btn btn--danger btn--small" type="button" data-admin-action="authorization-revoke" data-id="${esc(customerId)}" data-authorization-id="${esc(id)}">Revoke authorization</button>` : ''}${canWrite && effectiveStatus === 'pending_signature' ? `<button class="btn btn--secondary btn--small" type="button" data-admin-action="billing-regenerate-auth-link" data-id="${esc(customerId)}" data-authorization-id="${esc(id)}">Issue fresh signing link</button>` : ''}${canWrite && effectiveStatus === 'pending_card' ? `<button class="btn btn--secondary btn--small" type="button" data-admin-action="billing-card-setup-auth" data-id="${esc(customerId)}" data-authorization-id="${esc(id)}">Open hosted card setup</button>` : ''}${sourceSigningRequestId ? `<button class="btn btn--ghost btn--small" type="button" data-admin-action="document-request-open" data-id="${esc(sourceSigningRequestId)}">View source signed packet</button>` : ''}</div>
          </div>`;
        })
        .join('')
    : '<p class="admin-muted">No structured payment authorizations are recorded. Signed packet documents are preserved below and under Documents &amp; agreements.</p>';
  const serviceOptions = services.length
    ? services
        .map((service) => `<option value="${esc(String(service.code ?? ''))}">${esc(String(service.name ?? service.code ?? ''))}</option>`)
        .join('')
    : '<option value="residential-cleaning">Residential cleaning</option>';
  const propertyOptions = context.properties
    .filter((property) => String(property.status ?? 'active') !== 'archived')
    .map(
      (property) =>
        `<option value="${esc(String(property.id ?? ''))}">${esc([property.label, property.line1, property.city].filter(Boolean).join(' \u2014 '))}</option>`,
    )
    .join('');
  const requestAuthorizationForm = canWrite
    ? `<div class="admin-billing-section" data-authorization-request-section>
        <details class="admin-detail-toggle" data-authorization-request>
          <summary>Request payment authorization</summary>
          <p class="admin-muted">Creates a single-use customer signing link. One-time authorization permits one charge up to the maximum. Recurring authorization requires a linked recurring plan, matching frequency, first eligible charge date and expiration date, and remains reusable only for scheduled visits under that plan until revoked or expired. Signing does not save a card or charge the customer. A recurring authorization does not enable automatic collection: automatic charging remains OFF until separately enabled, requires an owner-approved collection timing policy and is subject to deployment gates.</p>
          <form class="admin-form admin-form--grid" data-form="payment-auth" data-payment-auth-form>
            <input type="hidden" name="customerId" value="${esc(customerId)}" />
            <label>Authorization type <select name="authorizationKind"><option value="one_time">One-time charge authorization</option><option value="recurring">Recurring collection authorization</option></select></label>
            <label>Covered service <input name="serviceCode" list="billing-service-codes" value="${esc(services[0]?.code ? String(services[0].code) : 'residential-cleaning')}" required /><datalist id="billing-service-codes">${serviceOptions}</datalist></label>
            <label>Property <select name="propertyId"><option value="">No specific property</option>${propertyOptions}</select></label>
            <label>Recurring plan <select name="recurringPlanId"><option value="">Not recurring / one-time authorization</option>${context.recurringPlans.filter((plan) => ['active', 'paused'].includes(String(plan.status ?? ''))).map((plan) => `<option value="${esc(String(plan.id ?? ''))}">${esc(titleCase(String(plan.frequency ?? '')))} plan · ${esc(money(Number(plan.ongoing_price_cents) || 0))} base per visit · ${esc(String(plan.start_date ?? ''))}</option>`).join('')}</select></label>
            <label>Expected amount (USD) <input name="amount" type="number" min="0.01" step="0.01" required /></label>
            <label>Maximum authorized per charge (USD) <input name="maxAmount" type="number" min="0.01" step="0.01" required /></label>
            <label>Collection timing <select name="collectionTiming"><option value="after_service">After service completed</option><option value="before_service">Before service</option><option value="on_billing_date">On billing date</option></select></label>
            <label>Recurring frequency <select name="frequency"><option value="">Not recurring</option><option value="weekly">Weekly</option><option value="biweekly">Every two weeks</option><option value="monthly">Monthly</option></select></label>
            <label>First eligible charge date <input name="firstChargeDate" type="date" /></label>
            <label>Expires at <input name="expiresAt" type="datetime-local" /></label>
            <div class="admin-field--wide admin-actions"><button class="btn btn--secondary btn--small" type="submit">Create signing link</button></div>
          </form>
          <div data-payment-auth-result></div>
        </details>
      </div>`
    : '';
  const signedPackets = context.documentRequests.length
    ? context.documentRequests
        .map(
          (request) =>
            `<div class="admin-record"><p><strong>${esc(String(request.packet_name || request.bundle_code || 'Signed packet'))}</strong> · ${esc(titleCase(String(request.status ?? '')))}${request.executed_at ? ` · Executed ${esc(dateTime(String(request.executed_at)))}` : ''}</p><p class="admin-muted">${esc(String(request.bundle_code || ''))} v${esc(String(request.bundle_version ?? '1'))} · ${Number(request.signed_count ?? 0)} signed signature(s)${request.executed_sha256 ? ` · SHA-256 ${esc(String(request.executed_sha256).slice(0, 12))}…` : ''}</p><div class="admin-actions"><button class="btn btn--ghost btn--small" type="button" data-admin-action="document-request-open" data-id="${esc(String(request.id ?? ''))}">View signed documents</button>${request.executed_at ? `<a class="btn btn--ghost btn--small" href="/api/admin/documents?view=executed&id=${encodeURIComponent(String(request.id ?? ''))}&disposition=attachment">Download signed PDF</a>` : ''}</div></div>`,
        )
        .join('')
    : '<p class="admin-muted">No signed document packets are recorded.</p>';
  const invoiceRows = openInvoices.length
    ? openInvoices
        .map(
          (invoice) =>
            `<div class="admin-record"><p><strong>${esc(String(invoice.number ?? 'Invoice'))}</strong> \u00b7 ${esc(titleCase(String(invoice.status ?? '')))} \u00b7 ${esc(money(Number(invoice.balanceCents) || 0))} balance \u00b7 due ${esc(String(invoice.dueDate ?? ''))}</p><p class="admin-muted">${esc(String(invoice.serviceLabel || invoice.serviceCode || 'Service'))}${invoice.serviceDate ? ` \u00b7 service ${esc(String(invoice.serviceDate))}` : ''}</p><div class="admin-actions"><button class="btn btn--ghost btn--small" type="button" data-admin-action="invoice-open" data-id="${esc(String(invoice.id ?? ''))}">Open invoice</button>${canWrite ? `<button class="btn btn--secondary btn--small" type="button" data-admin-action="billing-collect-invoice" data-invoice-id="${esc(String(invoice.id ?? ''))}">Collect invoice payment</button>` : ''}</div></div>`,
        )
        .join('')
    : '<p class="admin-muted">No outstanding invoices.</p>';
  const recentPayments = context.payments.slice(0, 5).map((payment) => {
    const invoice = context.invoices.find((row) => String(row.id) === String(payment.invoice_id));
    return `<div class="admin-record"><p><strong>${esc(money(Number(payment.amount_cents) || 0))}</strong> \u00b7 ${esc(titleCase(String(payment.status ?? '')))} \u00b7 ${esc(titleCase(String(payment.provider ?? '')))}${Number(payment.tip_cents ?? 0) > 0 ? ` \u00b7 ${esc(money(Number(payment.tip_cents)))} tip` : ''}</p><p class="admin-muted">${esc(dateTime(String(payment.received_at || payment.created_at)))}${invoice ? ` \u00b7 Invoice ${esc(String(invoice.number ?? ''))}` : ''}</p>${invoice ? `<div class="admin-actions"><button class="btn btn--ghost btn--small" type="button" data-admin-action="invoice-open" data-id="${esc(String(invoice.id ?? ''))}">View invoice &amp; receipt</button></div>` : ''}</div>`;
  });
  const recurringRows = context.recurringPlans.length
    ? `<div class="admin-muted">Recurring plans: ${context.recurringPlans
        .map(
          (plan) =>
            `${esc(titleCase(String(plan.frequency ?? '')))} (${esc(String(plan.status ?? ''))}, ${esc(money(Number(plan.ongoing_price_cents) || 0))} per visit${plan.next_visit_date ? `, next ${esc(String(plan.next_visit_date))}` : ''})`,
        )
        .join('; ')}</div>`
    : '<p class="admin-muted">No recurring service plans recorded.</p>';
  const primaryActions = [
    canWrite && gates.offSessionEnabled
      ? `<button class="btn btn--primary btn--small" type="button" data-admin-action="billing-charge-card" data-id="${esc(customerId)}">Charge card</button>`
      : canWrite
        ? `<button class="btn btn--primary btn--small" type="button" data-admin-action="billing-charge-card" data-id="${esc(customerId)}" disabled title="Off-session charging is disabled for this deployment">Charge card</button>`
        : '',
    canWrite && openInvoices.length > 0
      ? `<button class="btn btn--secondary btn--small" type="button" data-admin-action="billing-collect-invoice" data-invoice-id="${esc(String(openInvoices[0]?.id ?? ''))}">Collect invoice payment</button>`
      : '',
    canWrite
      ? `<button class="btn btn--secondary btn--small" type="button" data-admin-action="billing-add-method" data-id="${esc(customerId)}">Add payment method</button>`
      : '',
    `<button class="btn btn--ghost btn--small" type="button" data-admin-action="billing-manage-methods" data-id="${esc(customerId)}">Manage payment methods</button>`,
    `<button class="btn btn--ghost btn--small" type="button" data-admin-action="billing-review-authorizations" data-id="${esc(customerId)}">View authorizations</button>`,
    canWrite
      ? `<button class="btn btn--ghost btn--small" type="button" data-admin-action="billing-request-authorization" data-id="${esc(customerId)}">Request authorization</button>`
      : '',
    `<button class="btn btn--ghost btn--small" type="button" data-admin-action="billing-scroll-automatic" data-id="${esc(customerId)}">Enable / disable automatic payments</button>`,
    `<button class="btn btn--ghost btn--small" type="button" data-admin-action="billing-view-history" data-id="${esc(customerId)}">View invoices, payments &amp; receipts</button>`,
  ]
    .filter(Boolean)
    .join('');
  const activeMethods = methods.filter((method) => String(method.status) === 'active');
  const defaultMethod = activeMethods.find((method) => method.isDefault === true) ?? activeMethods[0] ?? null;
  const activePlans = context.recurringPlans.filter((plan) => String(plan.status ?? '') === 'active');
  const activeRecurringAuthorization = authorizations.find(
    (authorization) =>
      String(authorization.authorizationKind ?? '') === 'recurring' &&
      String(authorization.effectiveStatus ?? '') === 'active',
  );
  const pendingAuthorization = authorizations.find((authorization) =>
    ['pending_signature', 'pending_card'].includes(String(authorization.effectiveStatus ?? '')),
  );
  const failedPayments = context.payments.filter((payment) =>
    ['failed', 'partially_refunded'].includes(String(payment.status ?? '')),
  );
  const setupSteps = [
    {
      title: 'Stripe customer association',
      status: profile.stripeCustomerId ? 'Linked' : 'Not linked yet',
      ok: Boolean(profile.stripeCustomerId),
      detail: profile.stripeCustomerId
        ? `Stripe customer ${String(profile.stripeCustomerId)} is associated with this customer.`
        : 'Adding a payment method through Stripe-hosted setup creates and links the Stripe customer.',
      action: canWrite
        ? `<button class="btn btn--ghost btn--small" type="button" data-admin-action="billing-add-method" data-id="${esc(customerId)}">${profile.stripeCustomerId ? 'Add another card' : 'Add payment method'}</button>`
        : '',
    },
    {
      title: 'Saved card',
      status: defaultMethod ? 'Saved card on file' : activeMethods.length ? 'Saved card on file (no default)' : 'Missing',
      ok: activeMethods.length > 0,
      detail: defaultMethod
        ? `${titleCase(String(defaultMethod.brand ?? 'Card'))} ending ${String(defaultMethod.last4 ?? '')}${defaultMethod.expMonth && defaultMethod.expYear ? `, expires ${String(defaultMethod.expMonth).padStart(2, '0')}/${String(defaultMethod.expYear)}` : ''}. Only masked metadata is stored.`
        : 'No active saved card. Use Stripe-hosted card entry; card numbers never touch this site.',
      action: '',
    },
    {
      title: 'Customer-specific signed authorization',
      status: activeRecurringAuthorization
        ? 'Active recurring authorization'
        : pendingAuthorization
          ? titleCase(String(pendingAuthorization.effectiveStatus ?? '').replaceAll('_', ' '))
          : activePlans.length
            ? 'Not linked to the current plan'
            : 'Not recorded',
      ok: Boolean(activeRecurringAuthorization),
      detail: activeRecurringAuthorization
        ? `${titleCase(String(activeRecurringAuthorization.frequency ?? ''))} · ${money(Number(activeRecurringAuthorization.maxAmountCents) || 0)} maximum per charge · ${String(activeRecurringAuthorization.propertyAddress ?? 'No property')} · expires ${activeRecurringAuthorization.expiresAt ? dateTime(String(activeRecurringAuthorization.expiresAt)) : 'not set'} · ${reconciliationTimingLabel(String(activeRecurringAuthorization.collectionTiming ?? 'after_service'))}.`
        : pendingAuthorization
          ? `Authorization ${String(pendingAuthorization.id ?? '')} is ${titleCase(String(pendingAuthorization.effectiveStatus ?? '').replaceAll('_', ' '))}. Issue a fresh signing link or complete Stripe-hosted card setup.`
          : 'A generic signed packet or previous one-time payment is not sufficient. Create a customer- and plan-specific authorization, or review and link an executed plan-specific document.',
      action: [
        activePlans.length
          ? `<button class="btn btn--secondary btn--small" type="button" data-admin-action="billing-plan-authorization" data-id="${esc(customerId)}" data-plan-id="${esc(String(activePlans[0]?.id ?? ''))}">Generate from current plan</button>`
          : '',
        pendingAuthorization && String(pendingAuthorization.effectiveStatus ?? '') === 'pending_signature' && canWrite
          ? `<button class="btn btn--secondary btn--small" type="button" data-admin-action="billing-regenerate-auth-link" data-id="${esc(customerId)}" data-authorization-id="${esc(String(pendingAuthorization.id ?? ''))}">Issue fresh signing link</button>`
          : '',
        canWrite
          ? `<button class="btn btn--ghost btn--small" type="button" data-admin-action="billing-request-authorization" data-id="${esc(customerId)}">Open authorization form</button>`
          : '',
      ]
        .filter(Boolean)
        .join(''),
    },
    {
      title: 'Automatic payments',
      status: auto.enabled === true ? 'On' : auto.ready === true ? 'Ready to enable' : 'Off',
      ok: auto.enabled === true,
      detail:
        auto.enabled === true
          ? `Enabled. ${auto.collectionBlockedReason ? `Collection is blocked: ${automaticPaymentPrerequisiteLabel(String(auto.collectionBlockedReason))}.` : 'A verified recurring authorization and linked card cover automatic collection.'}`
          : Array.isArray(auto.prerequisites) && auto.prerequisites.length
            ? `Needs ${(auto.prerequisites as unknown[]).map((code) => automaticPaymentPrerequisiteLabel(String(code))).join('; ')}.`
            : 'Prerequisites are complete; open the automatic-payments section to enable it.',
      action: `<button class="btn btn--ghost btn--small" type="button" data-admin-action="billing-scroll-automatic" data-id="${esc(customerId)}">Review automatic payments</button>`,
    },
    {
      title: 'Outstanding invoices and payment issues',
      status: openInvoices.length ? `${openInvoices.length} open invoice(s)` : 'None outstanding',
      ok: openInvoices.length === 0 && failedPayments.length === 0,
      detail: `${openInvoices.length ? `${money(openBalance)} outstanding. ` : ''}${failedPayments.length ? `${failedPayments.length} failed or reversed payment(s) need review.` : 'No failed payments recorded.'}${auto.processingPayment ? ' A saved-card payment is currently processing; reconcile its outcome before retrying.' : ''}`,
      action: openInvoices.length && canWrite
        ? `<button class="btn btn--secondary btn--small" type="button" data-admin-action="billing-collect-invoice" data-invoice-id="${esc(String(openInvoices[0]?.id ?? ''))}">Collect invoice payment</button>`
        : '',
    },
  ];
  const guidedSetup = `<div class="admin-billing-section admin-payment-setup" data-payment-setup-guide="${esc(customerId)}">
      <h4>Guided payment setup</h4>
      <ol class="admin-setup-steps">${setupSteps
        .map(
          (step, index) =>
            `<li class="admin-setup-step${step.ok ? ' admin-setup-step--done' : ''}"><p><strong>${index + 1}. ${esc(step.title)}</strong> <span class="admin-status">${esc(step.status)}</span></p><p class="admin-muted">${esc(step.detail)}</p>${step.action ? `<div class="admin-actions">${step.action}</div>` : ''}</li>`,
        )
        .join('')}</ol>
      <p class="admin-muted">No charge is made by completing these steps. Automatic collection remains gated by the signed authorization scope and the four production payment gates.</p>
    </div>`;
  return `<h3>Billing &amp; Payments</h3>
    <div class="admin-card" data-billing-workspace="${esc(customerId)}">
      ${guidedSetup}
      <div class="admin-billing-grid">
        <div>
          <h4>Billing profile</h4>
          <dl class="admin-definition">
            <dt>Billing name</dt><dd>${esc(billingName)}</dd>
            <dt>Billing email</dt><dd>${esc(billingEmail || 'Not recorded')}</dd>
            <dt>Billing address</dt><dd>${esc(billingAddress || 'Not recorded')}</dd>
            <dt>Customer</dt><dd>${esc(customerId)}</dd>
            <dt>Financial party</dt><dd>${esc(financialPartyLabel)}</dd>
            <dt>Stripe association</dt><dd>${profile.stripeCustomerId ? 'Linked' : 'Not linked'}</dd>
            <dt>Outstanding balance</dt><dd>${esc(openInvoices.length)} invoice(s) \u00b7 ${esc(money(openBalance))}</dd>
          </dl>
        </div>
        <div>
          <h4>Primary actions</h4>
          <div class="admin-actions" style="flex-wrap:wrap">${primaryActions || '<span class="admin-muted">Finance write permission is required for collection actions.</span>'}</div>
          <p class="admin-muted" style="margin-top:.6rem;">Manual card charges are separate from automatic payments: turning automatic payments OFF does not block an authorized one-time manual charge.</p>
          ${recurringRows}
        </div>
      </div>

      <div class="admin-billing-section" data-billing-methods="${esc(customerId)}">
        <div class="admin-detail-head"><h4 style="margin:0;">Saved payment methods</h4>${canWrite ? `<button class="btn btn--secondary btn--small" type="button" data-admin-action="billing-add-method" data-id="${esc(customerId)}">Add another payment method</button>` : ''}</div>
        <p class="admin-muted">Only brand, last four digits, expiration and billing name are displayed. Full card numbers and security codes are never stored. Selecting a default card does not authorize a charge.</p>
        <div data-payment-method-result></div>
        ${methodRows}
      </div>

      <div class="admin-billing-section" data-billing-authorizations="${esc(customerId)}">
        <div class="admin-detail-head"><h4 style="margin:0;">Payment authorizations</h4></div>
        <p class="admin-muted">A signed packet document and the structured authorization are distinct. Only an active structured authorization within its service, property, amount, timing and validity scope permits a charge.</p>
        <div data-billing-auth-result></div>
        ${authorizationRows}
      </div>
      ${requestAuthorizationForm}

      <div class="admin-billing-section" data-billing-reconciliation="${esc(customerId)}">
        <h4>Existing signed authorizations &amp; Stripe saved cards</h4>
        <p class="admin-muted">Review already executed payment authorization documents before asking the customer to sign again. Linking uses the original signed document, signature, execution date and SHA-256 as evidence. A prior successful one-time payment is never treated as saved-card consent or recurring authorization.</p>
        <div class="admin-actions">
          <button class="btn btn--secondary btn--small" type="button" data-admin-action="billing-reconcile-signed" data-id="${esc(customerId)}">Review signed authorizations</button>
          <button class="btn btn--ghost btn--small" type="button" data-admin-action="billing-inspect-stripe" data-id="${esc(customerId)}">Inspect Stripe saved cards (read-only)</button>
        </div>
        <div data-signed-auth-review-result></div>
        <div data-stripe-reconciliation-result></div>
      </div>

      <div class="admin-billing-section" data-billing-signed-documents="${esc(customerId)}">
        <h4>Executed signed documents</h4>
        ${signedPackets}
      </div>

      ${automaticPaymentsSection(customerId, auto, gates)}

      <div class="admin-billing-section" data-billing-invoices="${esc(customerId)}">
        <h4>Outstanding invoices</h4>
        ${invoiceRows}
        <h4 style="margin-top:.75rem;">Recent payments</h4>
        ${recentPayments.length ? recentPayments.join('') : '<p class="admin-muted">No payments recorded.</p>'}
      </div>
    </div>`;
}

interface OpenBillingContext {
  customerId: string;
  customerName: string;
  methods: Array<Record<string, unknown>>;
  authorizations: Array<Record<string, unknown>>;
  openInvoices: Array<Record<string, unknown>>;
  services: Array<Record<string, unknown>>;
  properties: Array<Record<string, unknown>>;
  appointments: Array<Record<string, unknown>>;
}
let openBillingContext: OpenBillingContext | null = null;
let lastChargeAttempted = false;

function billingChargeIdempotencyKey(): string {
  return `charge-ui-${crypto.randomUUID()}`;
}

function moneyInputToCents(value: string): number {
  const parsed = Number(String(value ?? '').replace(/[$,\s]/g, ''));
  return Number.isFinite(parsed) ? Math.round(parsed * 100) : 0;
}

function closeChargeDialog(): void {
  const dialog = document.querySelector<HTMLDialogElement>('[data-admin-charge-dialog]');
  if (!dialog) return;
  dialog.close();
  if (lastChargeAttempted && openCustomerId) {
    lastChargeAttempted = false;
    void openCustomer(openCustomerId).catch((error) => setAppError(friendly(error)));
  }
}

function chargeDialogFormMarkup(context: OpenBillingContext, input: { mode: 'invoice' | 'new_charge'; invoiceId?: string }): string {
  const activeMethods = context.methods.filter((method) => String(method.status ?? '') === 'active');
  const methods = context.methods.length ? context.methods : [];
  const methodOptions = methods
    .map((method) => {
      const id = String(method.id ?? '');
      const status = String(method.statusLabel ?? method.status ?? '');
      const defaultLabel = method.isDefault === true ? ' \u00b7 Default' : '';
      return `<option value="${esc(id)}"${activeMethods.some((entry) => entry.id === id) ? '' : ' disabled'}>${esc(titleCase(String(method.brand ?? 'Card')))} ending in ${esc(String(method.last4 ?? ''))} \u00b7 ${esc(status)}${defaultLabel}</option>`;
    })
    .join('');
  const activeAuthorizationOptions = context.authorizations
    .filter((authorization) => ['active'].includes(String(authorization.effectiveStatus ?? '')))
    .map((authorization) => {
      const id = String(authorization.id ?? '');
      const kind = String(authorization.authorizationKind ?? 'one_time');
      return `<option value="${esc(id)}">${kind === 'recurring' ? 'Recurring' : 'One-time'} \u00b7 ${esc(titleCase(String(authorization.serviceCode ?? '').replaceAll(/[-_]+/g, ' ')))} \u00b7 max ${esc(money(Number(authorization.maxAmountCents) || 0))}${authorization.expiresAt ? ` \u00b7 expires ${esc(dateTime(String(authorization.expiresAt)))}` : ''}</option>`;
    })
    .join('');
  const invoiceOptions = context.openInvoices
    .map(
      (invoice) =>
        `<option value="${esc(String(invoice.id ?? ''))}"${input.invoiceId === String(invoice.id ?? '') ? ' selected' : ''}>${esc(String(invoice.number ?? 'Invoice'))} \u00b7 ${esc(money(Number(invoice.balanceCents) || 0))} balance \u00b7 ${esc(String(invoice.serviceLabel || invoice.serviceCode || 'Service'))}</option>`,
    )
    .join('');
  const serviceOptions = context.services.length
    ? context.services
        .map((service) => `<option value="${esc(String(service.code ?? ''))}">${esc(String(service.name ?? service.code ?? ''))}</option>`)
        .join('')
    : '<option value="residential-cleaning">Residential cleaning</option>';
  const propertyOptions = context.properties
    .filter((property) => String(property.status ?? 'active') !== 'archived')
    .map(
      (property) =>
        `<option value="${esc(String(property.id ?? ''))}">${esc([property.label, property.line1, property.city].filter(Boolean).join(' \u2014 '))}</option>`,
    )
    .join('');
  const appointmentOptions = context.appointments
    .map(
      (appointment) =>
        `<option value="${esc(String(appointment.id ?? ''))}">${esc(String(appointment.reference ?? 'Appointment'))} \u00b7 ${esc(titleCase(String(appointment.status ?? '')))} \u00b7 ${esc(dateTime(String(appointment.start_at ?? '')))}</option>`,
    )
    .join('');
  const today = new Date().toISOString().slice(0, 10);
  return `<div class="admin-charge-steps">
    <div class="admin-charge-step">
      <h3>1. Customer</h3>
      <p><strong>${esc(context.customerName)}</strong> <span class="admin-muted">\u00b7 ${esc(context.customerId)}</span></p>
      <p class="admin-muted">The customer and financial-party association come from this Customer File. Selecting another customer's card is rejected server-side.</p>
    </div>
    <div class="admin-charge-step">
      <h3>2. Payment method</h3>
      <label>Authorized saved card <select name="paymentMethodId" required>${methodOptions || '<option value="">No saved cards available</option>'}</select></label>
      <p class="admin-muted">Only active cards linked to the selected authorization can be charged. The server resolves the selected saved-method id to the provider identifier and verifies customer ownership.</p>
    </div>
    <div class="admin-charge-step">
      <h3>3. Charge details</h3>
      <div class="admin-form admin-form--grid">
        <label>Charge target
          <select name="mode">
            <option value="invoice"${input.mode === 'invoice' ? ' selected' : ''}${invoiceOptions ? '' : ' disabled'}>Collect existing invoice balance</option>
            <option value="new_charge"${input.mode === 'new_charge' ? ' selected' : ''}>Charge a new amount</option>
          </select>
        </label>
        <label data-charge-invoice-field${input.mode === 'invoice' ? '' : ' hidden'}>Outstanding invoice
          <select name="invoiceId">${invoiceOptions || '<option value="">No outstanding invoices</option>'}</select>
        </label>
        <label data-charge-new-field${input.mode === 'new_charge' ? '' : ' hidden'}>Service
          <select name="serviceCode">${serviceOptions}</select>
        </label>
        <label data-charge-new-field${input.mode === 'new_charge' ? '' : ' hidden'}>Service amount (USD)
          <input name="amount" type="number" min="0.01" step="0.01" inputmode="decimal" placeholder="0.00" />
        </label>
        <label data-charge-new-field${input.mode === 'new_charge' ? '' : ' hidden'}>Service date
          <input name="serviceDate" type="date" max="${esc(today)}" value="${esc(today)}" />
        </label>
        <label data-charge-new-field${input.mode === 'new_charge' ? '' : ' hidden'}>Description
          <input name="description" maxlength="300" placeholder="Completed cleaning service" />
        </label>
        <label data-charge-new-field${input.mode === 'new_charge' ? '' : ' hidden'}>Property
          <select name="propertyId"><option value="">No specific property</option>${propertyOptions}</select>
        </label>
        <label data-charge-new-field${input.mode === 'new_charge' ? '' : ' hidden'}>Related appointment
          <select name="appointmentId"><option value="">No linked appointment</option>${appointmentOptions}</select>
        </label>
        <label data-charge-new-field${input.mode === 'new_charge' ? '' : ' hidden'}>Tax amount (USD, optional)
          <input name="tax" type="number" min="0" step="0.01" inputmode="decimal" placeholder="0.00" />
        </label>
        <label data-charge-new-field${input.mode === 'new_charge' ? '' : ' hidden'}>Tax label
          <input name="taxLabel" maxlength="120" placeholder="Tax" />
        </label>
        <label class="admin-field--wide">Applicable payment authorization
          <select name="authorizationId" required>${activeAuthorizationOptions || '<option value="">No active authorization</option>'}</select>
        </label>
      </div>
      <input type="hidden" name="idempotencyKey" value="${esc(billingChargeIdempotencyKey())}" />
      <p class="admin-muted">For an existing invoice the server always uses its authoritative remaining balance and never changes the finalized invoice total.</p>
    </div>
    <div class="admin-charge-step">
      <h3>4. Preview</h3>
      <p class="admin-muted">Preview calculates the permitted scope, selected card, subtotal, tax, total, invoice relationship and authorization limit on the server.</p>
      <div class="admin-actions"><button class="btn btn--secondary btn--small" type="button" data-charge-preview-action>Preview charge</button></div>
      <div data-charge-preview aria-live="polite"></div>
    </div>
    <div class="admin-charge-step">
      <h3>5. Confirm and charge</h3>
      <p class="admin-muted">Confirm after reviewing the preview. Finance permission, CSRF protection, password reauthentication and MFA step-up where applicable are required.</p>
      <label>Your password (reauthentication) <input name="password" type="password" autocomplete="current-password" data-charge-password /></label>
      <label class="checkbox"><input type="checkbox" name="confirmCharge" data-charge-confirm-check /> <span data-charge-confirm-text>Preview the charge, then confirm the exact amount and selected card.</span></label>
      <div class="admin-actions"><button class="btn btn--primary btn--small" type="button" data-charge-submit disabled>Charge card</button></div>
    </div>
    <div data-charge-result aria-live="polite"></div>
  </div>`;
}

function openChargeDialog(input: { mode: 'invoice' | 'new_charge'; invoiceId?: string }): void {
  const context = openBillingContext;
  const dialog = document.querySelector<HTMLDialogElement>('[data-admin-charge-dialog]');
  const body = dialog?.querySelector<HTMLElement>('[data-charge-dialog-body]');
  if (!context || !dialog || !body) {
    setAppError('Open the customer Billing & Payments workspace before charging a card.');
    return;
  }
  lastChargeAttempted = false;
  body.innerHTML = chargeDialogFormMarkup(context, input);
  if (!dialog.open) dialog.showModal();
  syncChargeDialogMode();
}

function currentChargeDialogData(): CardChargePayload | null {
  const dialog = document.querySelector<HTMLDialogElement>('[data-admin-charge-dialog]');
  const body = dialog?.querySelector<HTMLElement>('[data-charge-dialog-body]');
  if (!body || !openBillingContext) return null;
  const value = (name: string): string => {
    const field = body.querySelector<HTMLInputElement | HTMLSelectElement>(`[name="${name}"]`);
    return field?.value ?? '';
  };
  const mode = value('mode') === 'new_charge' ? 'new_charge' : 'invoice';
  const amountCents = moneyInputToCents(value('amount'));
  const taxCents = moneyInputToCents(value('tax'));
  const base: CardChargePayload = {
    customerId: openBillingContext.customerId,
    paymentMethodId: value('paymentMethodId'),
    authorizationId: value('authorizationId'),
    mode,
    idempotencyKey: value('idempotencyKey'),
  };
  if (mode === 'invoice') {
    return { ...base, invoiceId: value('invoiceId') };
  }
  return {
    ...base,
    amountCents,
    taxCents,
    description: value('description'),
    serviceCode: value('serviceCode'),
    propertyId: value('propertyId'),
    appointmentId: value('appointmentId'),
    serviceDate: value('serviceDate'),
    taxLabel: value('taxLabel'),
  };
}

interface CardChargePayload {
  customerId: string;
  paymentMethodId: string;
  authorizationId: string;
  mode: 'invoice' | 'new_charge';
  invoiceId?: string;
  amountCents?: number;
  taxCents?: number;
  description?: string;
  serviceCode?: string;
  propertyId?: string;
  appointmentId?: string;
  serviceDate?: string;
  taxLabel?: string;
  idempotencyKey: string;
  expectedTotalCents?: number;
}

interface CardChargePreviewView {
  permitted: boolean;
  reasons: string[];
  customer: { name: string; email: string };
  paymentMethod: { brand: string; last4: string; billingName: string; isDefault: boolean };
  authorization: { authorizationKind: string; frequency: string | null; maxAmountCents: number; serviceCode: string; propertyId: string | null; collectionTiming: string; expiresAt: string | null; effectiveStatus: string };
  service: { description: string; propertyAddress: string; appointmentId: string | null; serviceDate: string };
  amounts: { subtotalCents: number; taxCents: number; discountCents: number; totalCents: number };
  invoice: { number: string; status: string; balanceCents: number } | null;
  willCreateInvoice: boolean;
  deployment: { offSessionEnabled: boolean };
}

function renderChargePreview(preview: CardChargePreviewView, payload: CardChargePayload): void {
  const dialog = document.querySelector<HTMLDialogElement>('[data-admin-charge-dialog]');
  const body = dialog?.querySelector<HTMLElement>('[data-charge-dialog-body]');
  if (!body) return;
  const target = body.querySelector<HTMLElement>('[data-charge-preview]');
  const submit = body.querySelector<HTMLButtonElement>('[data-charge-submit]');
  const confirmText = body.querySelector<HTMLElement>('[data-charge-confirm-text]');
  const check = body.querySelector<HTMLInputElement>('[data-charge-confirm-check]');
  if (!target) return;
  const reasons = Array.isArray(preview.reasons) ? preview.reasons : [];
  const reasonLabels = reasons.map((reason) => friendly(new Error(reason)));
  const methodLabel = `${titleCase(String(preview.paymentMethod.brand || 'Card'))} ending in ${String(preview.paymentMethod.last4 || '')}`;
  const authLabel =
    preview.authorization.authorizationKind === 'recurring'
      ? `Recurring${preview.authorization.frequency ? ` (${String(preview.authorization.frequency)})` : ''}`
      : 'One-time';
  target.innerHTML = `<div class="admin-charge-preview">
    <dl class="admin-definition">
      <dt>Customer</dt><dd>${esc(preview.customer.name)}${preview.customer.email ? ` \u00b7 ${esc(preview.customer.email)}` : ''}</dd>
      <dt>Selected card</dt><dd>${esc(methodLabel)}${preview.paymentMethod.isDefault ? ' \u00b7 Default' : ''}</dd>
      <dt>Service</dt><dd>${esc(preview.service.description)}${preview.service.propertyAddress ? ` \u00b7 ${esc(preview.service.propertyAddress)}` : ''}${preview.service.serviceDate ? ` \u00b7 service ${esc(preview.service.serviceDate)}` : ''}</dd>
      <dt>Subtotal</dt><dd>${esc(money(preview.amounts.subtotalCents))}</dd>
      <dt>Tax</dt><dd>${esc(money(preview.amounts.taxCents))}</dd>
      <dt>Adjustments</dt><dd>${esc(money(preview.amounts.discountCents))}</dd>
      <dt><strong>Total charge</strong></dt><dd><strong>${esc(money(preview.amounts.totalCents))}</strong></dd>
      <dt>Invoice</dt><dd>${preview.invoice ? `${esc(preview.invoice.number)} \u00b7 ${esc(preview.invoice.status)} \u00b7 ${esc(money(preview.invoice.balanceCents))} balance` : preview.willCreateInvoice ? 'A new itemized invoice will be created for this charge' : 'No invoice'}</dd>
      <dt>Authorization</dt><dd>${esc(authLabel)} \u00b7 ${esc(preview.authorization.effectiveStatus)} \u00b7 max ${esc(money(preview.authorization.maxAmountCents))} per charge${preview.authorization.expiresAt ? ` \u00b7 expires ${esc(dateTime(preview.authorization.expiresAt))}` : ''}</dd>
    </dl>
    <p class="${preview.permitted ? 'admin-status-message' : 'admin-error'}" role="status">${preview.permitted ? 'Permitted under the selected authorization and card scope.' : `Not permitted: ${esc(reasonLabels.join('; '))}`}</p>
  </div>`;
  if (submit) {
    submit.disabled = !preview.permitted;
    submit.textContent = preview.permitted ? `Charge ${money(preview.amounts.totalCents)} to ${methodLabel}` : 'Charge card';
    submit.dataset.chargeAmount = String(preview.amounts.totalCents);
    submit.dataset.chargePreviewPermitted = preview.permitted ? 'true' : 'false';
  }
  if (confirmText && preview.permitted) {
    confirmText.textContent = `I confirm charging exactly ${money(preview.amounts.totalCents)} to ${methodLabel} for ${preview.service.description}.`;
  } else if (confirmText) {
    confirmText.textContent = 'Resolve the preview requirements before confirming.';
  }
  if (check) check.checked = false;
  void payload;
}

function chargeOutcomeMessage(charge: Record<string, unknown>): { tone: string; title: string; body: string } {
  const status = String(charge.status ?? '');
  const amount = money(Number(charge.amountCents) || 0);
  const paymentId = String(charge.paymentId ?? '');
  const invoiceId = String(charge.invoiceId ?? '');
  const invoiceNumber = String(charge.invoiceNumber ?? '');
  const errorCode = String(charge.errorCode ?? '');
  if (status === 'succeeded') {
    return {
      tone: 'is-success',
      title: 'Payment succeeded',
      body: `The saved-card charge succeeded and was reconciled${invoiceNumber ? ` to invoice ${invoiceNumber}` : invoiceId ? ` to invoice ${invoiceId}` : ''}.${paymentId ? ` Payment ${paymentId}.` : ''}${amount !== '$0.00' ? ` Amount ${amount}.` : ''}`,
    };
  }
  if (status === 'processing') {
    return {
      tone: 'is-warning',
      title: 'Payment processing',
      body: `The provider accepted the request and is processing it. The invoice remains unpaid/open until the provider confirms payment. Do not submit another charge for the same invoice.${paymentId ? ` Payment attempt ${paymentId}.` : ''}`,
    };
  }
  if (status === 'requires_action') {
    return {
      tone: 'is-warning',
      title: 'Customer action required',
      body: `The card requires customer authentication before the charge can complete. The invoice remains unpaid and the attempt is recorded as requiring action. Collect payment later through another method or after authentication.${paymentId ? ` Attempt ${paymentId}.` : ''}`,
    };
  }
  if (status === 'declined') {
    return {
      tone: 'is-error',
      title: 'Payment declined',
      body: `The card was declined${errorCode ? ` (${errorCode})` : ''}. The invoice remains unpaid and no duplicate charge was recorded.${invoiceId ? ` Invoice ${invoiceNumber || invoiceId} remains open.` : ''}`,
    };
  }
  if (status === 'uncertain') {
    return {
      tone: 'is-warning',
      title: 'Outcome uncertain — reconciliation required',
      body: `The provider result could not be confirmed${errorCode ? ` (${errorCode})` : ''}. The attempt is recorded as uncertain and no new charge can be submitted until it is reconciled through the provider webhook or reconciliation action. Do not retry blindly.${paymentId ? ` Attempt ${paymentId}.` : ''}`,
    };
  }
  return {
    tone: 'is-error',
    title: status === 'failed' ? 'Payment failed' : 'Charge not completed',
    body: `The charge did not complete${errorCode ? ` (${errorCode})` : ''}. The invoice remains unpaid.${paymentId ? ` Attempt ${paymentId}.` : ''}`,
  };
}

function showChargeResult(charge: Record<string, unknown>): void {
  const body = document.querySelector<HTMLElement>('[data-admin-charge-dialog] [data-charge-dialog-body]');
  const target = body?.querySelector<HTMLElement>('[data-charge-result]');
  if (!body || !target) return;
  const outcome = chargeOutcomeMessage(charge);
  const requestId = String(charge.requestId ?? '');
  const status = String(charge.status ?? '');
  const invoiceId = String(charge.invoiceId ?? '');
  target.innerHTML = `<div class="admin-charge-result ${outcome.tone}" role="status" data-charge-result-status="${esc(status)}" data-charge-request-id="${esc(requestId)}" data-charge-invoice-id="${esc(invoiceId)}">
    <p><strong>${esc(outcome.title)}</strong></p>
    <p>${esc(outcome.body)}</p>
    <div class="admin-actions">
      ${status === 'uncertain' && requestId ? '<button class="btn btn--secondary btn--small" type="button" data-charge-reconcile>Reconcile outcome</button>' : ''}
      ${['declined', 'failed'].includes(status) ? '<button class="btn btn--secondary btn--small" type="button" data-charge-new-attempt>Start a new attempt</button>' : ''}
      ${invoiceId ? `<button class="btn btn--ghost btn--small" type="button" data-admin-action="invoice-open" data-id="${esc(invoiceId)}">Open invoice</button>` : ''}
    </div>
  </div>`;
  const submit = body.querySelector<HTMLButtonElement>('[data-charge-submit]');
  const check = body.querySelector<HTMLInputElement>('[data-charge-confirm-check]');
  if (submit) submit.disabled = true;
  if (check) check.disabled = true;
  lastChargeAttempted = true;
}

async function previewChargeFromDialog(): Promise<void> {
  const body = document.querySelector<HTMLElement>('[data-admin-charge-dialog] [data-charge-dialog-body]');
  const payload = currentChargeDialogData();
  if (!body || !payload) return;
  const target = body.querySelector<HTMLElement>('[data-charge-preview]');
  if (target) target.innerHTML = '<p class="admin-muted">Calculating preview…</p>';
  try {
    const result = await api<{ ok: boolean; preview: CardChargePreviewView }>('/api/admin/payment-authorizations', {
      method: 'POST',
      body: JSON.stringify({ action: 'preview_charge', ...payload }),
    });
    renderChargePreview(result.preview, payload);
  } catch (error) {
    if (target) target.innerHTML = `<p class="admin-error">${esc(friendly(error))}</p>`;
    const submit = body.querySelector<HTMLButtonElement>('[data-charge-submit]');
    if (submit) submit.disabled = true;
  }
}

async function submitChargeFromDialog(): Promise<void> {
  const body = document.querySelector<HTMLElement>('[data-admin-charge-dialog] [data-charge-dialog-body]');
  const payload = currentChargeDialogData();
  if (!body || !payload) return;
  const submit = body.querySelector<HTMLButtonElement>('[data-charge-submit]');
  if (submit?.dataset.chargePreviewPermitted !== 'true' || !submit.dataset.chargeAmount) {
    setAppError('Run Preview charge and review the exact amount and selected card first.');
    return;
  }
  payload.expectedTotalCents = Number(submit.dataset.chargeAmount);
  const password = body.querySelector<HTMLInputElement>('[data-charge-password]')?.value ?? '';
  const confirmChecked = body.querySelector<HTMLInputElement>('[data-charge-confirm-check]')?.checked === true;
  if (!confirmChecked) {
    setAppError('Confirm the exact amount and selected card before charging.');
    return;
  }
  if (!password) {
    setAppError('Enter your password to reauthenticate this charge.');
    return;
  }
  const target = body.querySelector<HTMLElement>('[data-charge-result]');
  if (target) target.innerHTML = '<p class="admin-muted">Submitting charge…</p>';
  if (submit) submit.disabled = true;
  try {
    const result = await api<{ ok: boolean; charge: Record<string, unknown> }>('/api/admin/payment-authorizations', {
      method: 'POST',
      body: JSON.stringify({ action: 'charge_card', ...payload, password }),
    });
    showChargeResult({ ...result.charge, amountCents: payload.expectedTotalCents });
  } catch (error) {
    const code = error instanceof Error ? error.message : 'charge_failed';
    if (code === 'reauth_failed') {
      if (submit) submit.disabled = false;
      if (target) target.innerHTML = `<div class="admin-charge-result is-error"><p>${esc(friendly(error))}</p></div>`;
      return;
    }
    showChargeResult({ status: 'failed', errorCode: code });
  }
}

function syncChargeDialogMode(): void {
  const body = document.querySelector<HTMLElement>('[data-admin-charge-dialog] [data-charge-dialog-body]');
  if (!body) return;
  const modeField = body.querySelector<HTMLSelectElement>('[name="mode"]');
  const mode = modeField?.value === 'new_charge' ? 'new_charge' : 'invoice';
  for (const field of body.querySelectorAll<HTMLElement>('[data-charge-invoice-field]')) {
    field.hidden = mode !== 'invoice';
  }
  for (const field of body.querySelectorAll<HTMLElement>('[data-charge-new-field]')) {
    field.hidden = mode !== 'new_charge';
  }
}

function invalidateChargePreview(): void {
  const body = document.querySelector<HTMLElement>('[data-admin-charge-dialog] [data-charge-dialog-body]');
  if (!body) return;
  const preview = body.querySelector<HTMLElement>('[data-charge-preview]');
  const submit = body.querySelector<HTMLButtonElement>('[data-charge-submit]');
  const confirmText = body.querySelector<HTMLElement>('[data-charge-confirm-text]');
  const check = body.querySelector<HTMLInputElement>('[data-charge-confirm-check]');
  if (preview) preview.innerHTML = '';
  if (submit) {
    submit.disabled = true;
    submit.textContent = 'Charge card';
    submit.dataset.chargeAmount = '';
    submit.dataset.chargePreviewPermitted = 'false';
  }
  if (confirmText) confirmText.textContent = 'Preview the charge, then confirm the exact amount and selected card.';
  if (check) check.checked = false;
}

async function reconcileChargeFromDialog(): Promise<void> {
  const body = document.querySelector<HTMLElement>('[data-admin-charge-dialog] [data-charge-dialog-body]');
  const holder = body?.querySelector<HTMLElement>('[data-charge-result-status]');
  const requestId = holder?.dataset.chargeRequestId ?? '';
  if (!body || !requestId) return;
  try {
    const result = await api<{ ok: boolean; charge: Record<string, unknown> }>('/api/admin/payment-authorizations', {
      method: 'POST',
      body: JSON.stringify({ action: 'reconcile_card_charge', requestId }),
    });
    showChargeResult(result.charge);
  } catch (error) {
    setAppError(friendly(error));
  }
}

interface Customer360State {
  customerId: string;
  tab: Customer360TabId;
  data: Partial<Record<Customer360TabId, Record<string, unknown>>>;
  legacy?: Record<string, unknown>;
}
let customer360State: Customer360State | null = null;
let customerActivityFilter = 'all';

const CUSTOMER_360_TABS_UI: Array<{ id: Customer360TabId; label: string }> = [
  { id: 'overview', label: 'Overview' },
  { id: 'activity', label: 'Activity' },
  { id: 'schedule', label: 'Schedule & Plans' },
  { id: 'jobs', label: 'Jobs' },
  { id: 'billing', label: 'Billing & Payments' },
  { id: 'documents', label: 'Documents' },
  { id: 'properties', label: 'Properties' },
  { id: 'notes', label: 'Notes & Files' },
];

function recordArray(value: unknown): Array<Record<string, unknown>> {
  return Array.isArray(value) ? (value as Array<Record<string, unknown>>) : [];
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function isAnonymizedCustomer(customer: Record<string, unknown>): boolean {
  return (
    String(customer.first_name ?? '').trim().toLowerCase() === 'deleted' &&
    String(customer.last_name ?? '').trim().toLowerCase() === 'customer'
  );
}

function legacyCustomer360(legacy: Record<string, unknown>, tab: Customer360TabId): Record<string, unknown> {
  const customer = asRecord(legacy.customer);
  const contacts = recordArray(legacy.contacts);
  const properties = recordArray(legacy.properties);
  const appointments = recordArray(legacy.appointments);
  const invoices = recordArray(legacy.invoices);
  const payments = recordArray(legacy.payments);
  const signingRequests = recordArray(legacy.signingRequests);
  const recurringPlans = recordArray(legacy.recurringPlans);
  const now = Date.now();
  const nextAppointment =
    appointments
      .filter(
        (appointment) =>
          ['pending', 'confirmed', 'in_progress'].includes(String(appointment.status ?? '')) &&
          Date.parse(String(appointment.start_at ?? '')) >= now,
      )
      .sort((left, right) => String(left.start_at ?? '').localeCompare(String(right.start_at ?? '')))[0] ??
    null;
  const activePlans = recurringPlans.filter((plan) => String(plan.status ?? '') === 'active');
  const outstanding = invoices.filter(
    (invoice) =>
      Number(invoice.balance_cents ?? 0) > 0 &&
      !['paid', 'void'].includes(String(invoice.status ?? '')),
  );
  const balanceCents = outstanding.reduce((sum, invoice) => sum + Number(invoice.balance_cents ?? 0), 0);
  const pendingDocuments = signingRequests.filter((request) =>
    ['pending', 'partially_signed', 'prepared', 'sent', 'viewed'].includes(String(request.status ?? '')),
  ).length;
  const auto = legacy.automaticPayments ? asRecord(legacy.automaticPayments) : null;
  const canViewFinance = can('finance.read');
  const header = {
    nextAppointment,
    recurring: {
      activeCount: activePlans.length,
      pausedCount: recurringPlans.filter((plan) => String(plan.status ?? '') === 'paused').length,
      frequency: activePlans[0]?.frequency ?? null,
      nextVisitDate: activePlans[0]?.next_visit_date ?? null,
    },
    pendingDocuments,
    finance: canViewFinance
      ? {
          canView: true,
          outstandingCount: outstanding.length,
          outstandingBalanceCents: balanceCents,
          overdueCount: outstanding.filter((invoice) => {
            const due = String(invoice.due_date ?? '');
            return due && Date.parse(due) < now;
          }).length,
        }
      : { canView: false },
    paymentReadiness: canViewFinance && auto
      ? {
          enabled: auto.enabled === true,
          authorizationStatus: auto.authorizationStatus ?? 'unverified',
          paymentMethodStatus: auto.paymentMethodStatus ?? 'missing',
          ready: auto.ready === true,
          collectionBlockedReason: auto.collectionBlockedReason ?? null,
          prerequisites: Array.isArray(auto.prerequisites) ? auto.prerequisites : [],
        }
      : null,
  };
  const base: Record<string, unknown> = {
    customer,
    contacts,
    propertiesSummary: properties,
    header,
    tab,
  };
  if (tab === 'overview') {
    return {
      ...base,
      timeline: recordArray(legacy.timeline),
      tasks: recordArray(legacy.tasks),
      upcomingAppointments: appointments,
      recurringPlans,
      reviewState: legacy.reviewState ?? null,
    };
  }
  if (tab === 'activity') {
    return {
      ...base,
      timeline: recordArray(legacy.timeline),
      tasks: recordArray(legacy.tasks),
      communications: recordArray(legacy.communications),
    };
  }
  if (tab === 'schedule') {
    return { ...base, recurringPlans, appointments };
  }
  if (tab === 'jobs') {
    return { ...base, appointments, jobMedia: recordArray(legacy.jobMedia) };
  }
  if (tab === 'billing') {
    return {
      ...base,
      invoices,
      payments,
      paymentAuthorizations: recordArray(legacy.paymentAuthorizations),
      gifts: recordArray(legacy.gifts),
      signingRequests,
      documentRequests: signingRequests,
      properties,
      appointments,
      recurringPlans,
      automaticPayments: legacy.automaticPayments ?? null,
      billingWorkspace: legacy.billingWorkspace ?? null,
    };
  }
  if (tab === 'documents') {
    return { ...base, signingRequests };
  }
  if (tab === 'properties') {
    return { ...base, properties };
  }
  return {
    ...base,
    notes: recordArray(legacy.notes),
    jobMedia: recordArray(legacy.jobMedia),
  };
}

const CUSTOMER_REVIEW_STATUS_LABELS: Record<string, string> = {
  never_invited: 'Never invited',
  queued: 'Invitation queued',
  sent: 'Invitation sent',
  failed: 'Delivery failed',
  unknown: 'Review status unknown',
  reviewed: 'Confirmed reviewed',
  do_not_ask: 'Do not ask again',
  opted_out: 'Customer opted out',
};

function customer360HeaderHtml(customerId: string, data: Record<string, unknown>): string {
  const customer = asRecord(data.customer);
  const contacts = recordArray(data.contacts);
  const header = asRecord(data.header);
  const anonymized = isAnonymizedCustomer(customer);
  const name = anonymized
    ? 'Anonymized customer record'
    : [customer.first_name, customer.last_name].filter(Boolean).join(' ') ||
      String(customer.company_name ?? '') ||
      'Customer';
  const email = String(contacts.find((contact) => contact.kind === 'email')?.value ?? customer.email ?? '');
  const phone = String(contacts.find((contact) => contact.kind === 'phone')?.value ?? customer.phone ?? '');
  const next = header.nextAppointment ? asRecord(header.nextAppointment) : null;
  const recurring = asRecord(header.recurring);
  const finance = asRecord(header.finance);
  const readiness = header.paymentReadiness ? asRecord(header.paymentReadiness) : null;
  const paymentReadyLabel = readiness
    ? readiness.enabled === true
      ? readiness.ready === true
        ? 'Automatic payments on'
        : 'Automatic payments on · action needed'
      : readiness.authorizationStatus === 'verified'
        ? 'Authorized · automatic off'
        : 'Not ready'
    : '';
  const hasPendingDocs = Number(header.pendingDocuments ?? 0) > 0;
  const canWriteCustomer = can('customer.write');
  const actions = anonymized
    ? ''
    : `<button class="btn btn--ghost btn--small" type="button" data-customer-edit-btn>Edit customer</button>
      <details class="admin-menu admin-customer-admin-menu">
        <summary class="btn btn--ghost btn--small">Admin</summary>
        <div class="admin-menu__panel">
          <p class="admin-muted">Archive preserves every appointment, invoice, document and signature, and the customer can be restored. Permanent privacy erasure is owner-only, requires step-up verification and cannot be undone.</p>
          ${canWriteCustomer ? `<form class="admin-inline-form" data-form="customer-archive"><input type="hidden" name="customerId" value="${esc(customerId)}" /><input type="hidden" name="targetStatus" value="${customer.status === 'archived' ? 'active' : 'archived'}" /><button class="btn btn--ghost btn--small" type="submit">${customer.status === 'archived' ? 'Restore archived customer' : 'Archive customer'}</button></form>` : ''}
          ${actor?.role === 'owner' ? `<form class="admin-inline-form" data-form="customer-delete"><input type="hidden" name="customerId" value="${esc(customerId)}" /><button class="btn btn--danger btn--small" type="submit">Delete customer (privacy erasure)</button></form>` : ''}
        </div>
      </details>`;
  const quickActions = anonymized
    ? ''
    : `<div class="admin-actions admin-customer-quick-actions" data-customer-quick-actions>
        <button class="btn btn--secondary btn--small" type="button" data-customer-quick="booking">New Booking</button>
        <button class="btn btn--ghost btn--small" type="button" data-customer-quick="completed">Record Completed Cleaning</button>
        <button class="btn btn--ghost btn--small" type="button" data-customer-quick="estimate">New Estimate</button>
        <details class="admin-menu admin-customer-more-actions">
          <summary class="btn btn--ghost btn--small">More actions</summary>
          <div class="admin-menu__panel">
            <div class="admin-actions">
              <button class="btn btn--ghost btn--small" type="button" data-customer-quick="invoice">Create Invoice</button>
              <button class="btn btn--ghost btn--small" type="button" data-customer-quick="agreement">Send Agreement</button>
              <button class="btn btn--ghost btn--small" type="button" data-customer-quick="task">Add Task</button>
              <button class="btn btn--ghost btn--small" type="button" data-customer-quick="commercial-packet">Send Commercial Sales Packet</button>
              ${email ? `<a class="btn btn--ghost btn--small" href="mailto:${esc(email)}">Email Customer</a>` : ''}
              ${phone ? `<a class="btn btn--ghost btn--small" href="tel:${esc(String(phone).replace(/[^0-9+]/g, ''))}">Call Customer</a>` : ''}
            </div>
          </div>
        </details>
      </div>`;
  return `<div class="admin-card admin-customer-header" data-customer-header>
    <div class="admin-detail-head admin-customer-header__top">
      <div class="admin-customer-header__identity">
        <button class="btn btn--ghost btn--small" type="button" data-admin-action="customer-close">← Back to customers</button>
        <h2 class="admin-section-title">${esc(name)}</h2>
        <p class="admin-customer-header__meta"><span class="admin-status">${esc(anonymized ? 'Deleted' : titleCase(String(customer.status ?? 'active')))}</span>${customer.branch_name ? ` <span class="admin-status">${esc(String(customer.branch_name))}</span>` : ''}${customer.archived_at ? ` <span class="admin-muted">Archived ${esc(dateTime(customer.archived_at))}</span>` : ''}</p>
        <p class="admin-muted">${anonymized ? 'Identifiers removed for privacy.' : `${email ? `Email: ${esc(email)}` : ''}${email && phone ? ' · ' : ''}${phone ? `Phone: ${esc(String(phone))}` : ''}${!email && !phone ? 'No contact details recorded.' : ''}`}</p>
      </div>
      <div class="admin-actions">${actions}</div>
    </div>
    ${quickActions}
    <div class="admin-customer-facts">
      <div><span class="admin-muted">Next appointment</span><strong>${next ? `${esc(shortDate(next.start_at, next.branch_id))} · ${esc(timeOnly(next.start_at, next.branch_id))}` : 'None scheduled'}</strong></div>
      <div><span class="admin-muted">Recurring service</span><strong>${Number(recurring.activeCount ?? 0) > 0 ? `${esc(titleCase(recurring.frequency))}${recurring.nextVisitDate ? ` · next ${esc(shortDate(recurring.nextVisitDate))}` : ''}` : Number(recurring.pausedCount ?? 0) > 0 ? 'Paused plan' : 'None'}</strong></div>
      ${finance.canView ? `<div><span class="admin-muted">Outstanding balance</span><strong>${esc(money(finance.outstandingBalanceCents ?? 0))}</strong>${Number(finance.overdueCount ?? 0) > 0 ? `<span class="admin-error">${esc(String(finance.overdueCount))} overdue</span>` : ''}</div>` : ''}
      ${readiness ? `<div><span class="admin-muted">Payment readiness</span><strong>${esc(paymentReadyLabel)}</strong><span class="admin-muted">Authorization ${esc(titleCase(readiness.authorizationStatus ?? 'unverified'))}</span></div>` : ''}
      <div><span class="admin-muted">Pending documents</span><strong>${hasPendingDocs ? `${esc(String(header.pendingDocuments))} awaiting` : '0'}</strong></div>
    </div>
  </div>`;
}

function customer360TabsHtml(tab: Customer360TabId): string {
  return `<div class="admin-customer-tabs" role="tablist" aria-label="Customer workspace">
    ${CUSTOMER_360_TABS_UI.map(
      (entry) =>
        `<button type="button" role="tab" id="customer-tab-${entry.id}" aria-selected="${String(entry.id === tab)}" aria-controls="customer-tabpanel" tabindex="${entry.id === tab ? '0' : '-1'}" data-customer-tab="${entry.id}">${esc(entry.label)}</button>`,
    ).join('')}
  </div>`;
}

function customerTimelineHtml(events: Array<Record<string, unknown>>, emptyText = 'No activity is recorded yet.'): string {
  if (events.length === 0) return `<p class="admin-muted">${esc(emptyText)}</p>`;
  return `<div class="admin-history">${events
    .map((event) => {
      const actions = [
        event.appointmentId
          ? `<button class="btn btn--ghost btn--small" type="button" data-admin-action="job-open" data-id="${esc(event.appointmentId)}">Job</button>`
          : '',
        event.invoiceId
          ? `<button class="btn btn--ghost btn--small" type="button" data-admin-action="invoice-open" data-id="${esc(event.invoiceId)}">Invoice</button>`
          : '',
        event.requestId
          ? `<button class="btn btn--ghost btn--small" type="button" data-admin-action="document-request-open" data-id="${esc(event.requestId)}">Agreement</button>`
          : '',
        event.leadId
          ? `<button class="btn btn--ghost btn--small" type="button" data-admin-action="lead-open" data-id="${esc(event.leadId)}">Inquiry</button>`
          : '',
      ]
        .filter(Boolean)
        .join('');
      return `<div class="admin-record admin-activity-event" data-activity-kind="${esc(event.kind)}"><p><strong>${esc(event.title)}</strong> <span class="admin-muted">· ${esc(dateTime(event.at))}</span></p><p class="admin-muted">${esc(event.detail)}</p>${actions ? `<div class="admin-actions">${actions}</div>` : ''}</div>`;
    })
    .join('')}</div>`;
}

const CUSTOMER_ACTIVITY_FILTERS: Array<{ id: string; label: string; kinds: string[] }> = [
  { id: 'all', label: 'All', kinds: [] },
  { id: 'communication', label: 'Communications', kinds: ['communication'] },
  { id: 'financial', label: 'Financial', kinds: ['invoice', 'payment', 'tip'] },
  { id: 'documents', label: 'Documents', kinds: ['agreement', 'review'] },
  { id: 'jobs', label: 'Jobs', kinds: ['job', 'photo'] },
  { id: 'tasks', label: 'Tasks', kinds: ['task'] },
];

function renderCustomerActivityList(events: Array<Record<string, unknown>>): void {
  const target = document.querySelector<HTMLElement>('[data-customer-activity-list]');
  if (!target) return;
  const filter = CUSTOMER_ACTIVITY_FILTERS.find((entry) => entry.id === customerActivityFilter);
  const filtered =
    !filter || filter.kinds.length === 0
      ? events
      : events.filter((event) => filter.kinds.includes(String(event.kind ?? '')));
  target.innerHTML = customerTimelineHtml(filtered, 'No activity matches this filter.');
}

function customerOverviewTabHtml(customerId: string, data: Record<string, unknown>): string {
  const customer = asRecord(data.customer);
  const contacts = recordArray(data.contacts);
  const properties = recordArray(data.propertiesSummary);
  const timeline = recordArray(data.timeline);
  const tasks = recordArray(data.tasks);
  const portalRequests = recordArray(data.portalRequests);
  const recurringPlans = recordArray(data.recurringPlans).filter((plan) =>
    ['active', 'paused'].includes(String(plan.status ?? '')),
  );
  const upcoming = recordArray(data.upcomingAppointments).slice(0, 3);
  const reviewState = data.reviewState ? asRecord(data.reviewState) : null;
  const anonymized = isAnonymizedCustomer(customer);
  const canWrite = can('customer.write');
  const email = String(contacts.find((contact) => contact.kind === 'email')?.value ?? customer.email ?? '');
  const phone = String(contacts.find((contact) => contact.kind === 'phone')?.value ?? customer.phone ?? '');
  const reviewStatus = String(reviewState?.status ?? 'never_invited');
  const reviewCard =
    !anonymized && reviewState
      ? `<div class="admin-card"><h3>Review relationship</h3><p class="admin-muted">Tracked per customer so repeat cleanings do not generate repetitive review requests.</p><p><span class="admin-status">${esc(CUSTOMER_REVIEW_STATUS_LABELS[reviewStatus] ?? 'Never invited')}</span> <span class="admin-muted">${esc(String(reviewState.invitation_count ?? 0))} invitation(s)</span></p><p class="admin-muted">Last invited: ${esc(reviewState.last_invited_at ? dateTime(reviewState.last_invited_at) : '—')} · Marked reviewed: ${esc(reviewState.marked_reviewed_at ? dateTime(reviewState.marked_reviewed_at) : '—')}</p><div class="admin-actions"><button class="btn btn--secondary btn--small" type="button" data-customer-quick="reviews">Manage review status</button></div></div>`
      : '';
  const contactCard = anonymized
    ? ''
    : `<div class="admin-card"><h3>Contacts</h3><p class="admin-muted">View stored values privately. Select one primary email and one primary telephone; the other contacts remain secondary.</p>${contacts
        .map(
          (contact) =>
            `<div class="admin-record"><strong>${esc(titleCase(contact.kind))}</strong>: ${esc(contact.value)}${Number(contact.is_primary) === 1 ? ' <span class="admin-status">Primary</span>' : ''}${canWrite ? `<div class="admin-actions"><button class="btn btn--ghost btn--small" type="button" data-admin-action="contact-primary" data-id="${esc(customerId)}" data-contact-id="${esc(contact.id)}">Select as primary</button><button class="btn btn--ghost btn--small" type="button" data-admin-action="contact-correct" data-id="${esc(customerId)}" data-contact-id="${esc(contact.id)}" data-contact-kind="${esc(contact.kind)}" data-contact-value="${esc(contact.value)}">Correct value</button></div>` : ''}</div>`,
        )
        .join('') || '<p class="admin-muted">No contacts recorded.</p>'}</div>`;
  const portalRequestCard = portalRequests.length
    ? `<div class="admin-card" style="margin-top:1rem;" data-customer-portal-requests>
        <div class="admin-detail-head"><h3>Customer portal requests</h3><span class="admin-muted">${portalRequests.filter((request) => !['resolved', 'closed'].includes(String(request.status ?? ''))).length} open</span></div>
        <p class="admin-muted">Customer-submitted requests are requests only. Nothing is changed on the account, appointment or property until your team reviews and applies it. Customer-visible resolutions appear in the portal.</p>
        ${portalRequests
          .map((request) => {
            const details = asRecord(request.details);
            const detailBits = Object.entries(details)
              .filter(([, value]) => value !== '' && value !== null && value !== undefined)
              .map(([key, value]) => `${titleCase(key.replaceAll('_', ' '))}: ${String(value)}`)
              .join(' · ');
            const open = !['resolved', 'closed'].includes(String(request.status ?? ''));
            return `<div class="admin-record" data-portal-request="${esc(request.id)}">
              <p><strong>${esc(titleCase(String(request.kind ?? 'request')))}</strong> <span class="admin-status">${esc(titleCase(String(request.status ?? 'received')))}</span> <span class="admin-muted">· submitted ${esc(dateTime(String(request.createdAt ?? '')))}</span></p>
              ${request.appointmentId ? `<p class="admin-muted">Appointment: ${esc(String(request.appointmentId))}</p>` : ''}
              <p>${esc(String(request.message ?? ''))}</p>
              ${detailBits ? `<p class="admin-muted">${esc(detailBits)}</p>` : ''}
              ${request.customerVisibleResolution ? `<p class="admin-muted"><strong>Customer-visible response:</strong> ${esc(String(request.customerVisibleResolution))}</p>` : ''}
              ${canWrite && open ? `<details class="admin-detail-toggle"><summary>Review or resolve request</summary>
                <form class="admin-form admin-form--grid" data-form="portal-request-update" style="max-width:none">
                  <input type="hidden" name="customerId" value="${esc(customerId)}" />
                  <input type="hidden" name="requestId" value="${esc(request.id)}" />
                  <label>Status <select name="status"><option value="received"${request.status === 'received' ? ' selected' : ''}>Received</option><option value="reviewing"${request.status === 'reviewing' ? ' selected' : ''}>Reviewing</option><option value="resolved"${request.status === 'resolved' ? ' selected' : ''}>Resolved</option><option value="closed"${request.status === 'closed' ? ' selected' : ''}>Closed</option></select></label>
                  <label class="admin-field--wide">Internal resolution note <textarea name="resolutionNote" rows="2" maxlength="2000">${esc(request.resolutionNote ?? '')}</textarea></label>
                  <label class="admin-field--wide">Customer-visible response (optional) <textarea name="customerVisibleResolution" rows="2" maxlength="1000">${esc(request.customerVisibleResolution ?? '')}</textarea></label>
                  <button class="btn btn--secondary btn--small" type="submit">Save request review</button>
                </form></details>` : ''}
            </div>`;
          })
          .join('')}
      </div>`
    : '';
  return `<div class="admin-customer-overview-grid">
      <div class="admin-customer-overview-column">
        <div class="admin-card">
          <div class="admin-detail-head"><h3>Service snapshot</h3><button class="btn btn--ghost btn--small" type="button" data-customer-tab-jump="properties">View properties</button></div>
          ${properties.length ? properties.map((property) => `<div class="admin-record"><p><strong>${esc(property.label || 'Service property')}${Number(property.is_primary) === 1 ? ' · Primary' : ''}</strong></p><p class="admin-muted">${esc([property.line1, property.line2, property.city, property.state, property.postal_code].filter(Boolean).join(', '))}</p></div>`).join('') : '<p class="admin-muted">No properties are recorded.</p>'}
          <h4>Recurring plans</h4>
          ${recurringPlans.length ? recurringPlans.map((plan) => `<div class="admin-record"><p><strong>${esc(titleCase(plan.frequency))}</strong> <span class="admin-status">${esc(titleCase(plan.status))}</span></p><p class="admin-muted">${esc(money(plan.ongoing_price_cents ?? 0))} per visit${plan.next_visit_date ? ` · next ${esc(shortDate(plan.next_visit_date))}` : ''}</p></div>`).join('') : '<p class="admin-muted">No active recurring plan.</p>'}
          <h4>Upcoming</h4>
          ${upcoming.length ? upcoming.map((appointment) => appointmentRowHtml(appointment, { showDate: true })).join('') : '<p class="admin-muted">No upcoming appointments.</p>'}
        </div>
        ${contactCard}
        ${reviewCard}
      </div>
      <div class="admin-customer-overview-column">
        ${portalRequestCard}
        <div class="admin-card">
          <div class="admin-detail-head"><h3>Tasks</h3><span class="admin-muted">${tasks.length} recorded</span></div>
          ${!anonymized && canWrite ? `<form class="admin-inline-form admin-task-quick-form" data-task-customer-form="${esc(customerId)}"><input type="hidden" name="customerId" value="${esc(customerId)}" /><label class="admin-task-quick-form__title">New task <input name="title" type="text" maxlength="200" placeholder="Follow up with customer…" required /></label><label>Due <input name="dueDate" type="date" /></label><button class="btn btn--secondary btn--small" type="submit">Add task</button></form>` : ''}
          <div data-customer-tasks style="margin-top:.75rem;"></div>
        </div>
      </div>
    </div>
    <div class="admin-card" style="margin-top:1rem;">
      <div class="admin-detail-head"><h3>Activity timeline</h3><button class="btn btn--ghost btn--small" type="button" data-customer-tab-jump="activity">Open full activity</button></div>
      ${customerTimelineHtml(timeline.slice(0, 8))}
    </div>
    ${canWrite && !anonymized ? `<details class="admin-detail-toggle" data-customer-edit><summary>Edit customer</summary>${customerForm({ ...customer, email, phone })}</details>` : ''}
    ${actor?.role === 'owner' && !anonymized ? `<details class="admin-detail-toggle"><summary>Privacy erasure (irreversible)</summary><p class="admin-muted">Use only for a verified legal or privacy erasure request. Ordinary removal from active operations is the Archive action, which preserves history.</p><form class="admin-form" data-form="customer-erase" style="max-width:none"><input type="hidden" name="customerId" value="${esc(customerId)}" /><p class="admin-error">This permanently deletes identifiers or anonymizes retained financial and signed history. It cannot be undone.</p><button class="btn btn--danger btn--small" type="submit">Permanently erase identifiers</button></form></details>` : ''}`;
}

function customerActivityTabHtml(data: Record<string, unknown>): string {
  const timeline = recordArray(data.timeline);
  const communications = recordArray(data.communications);
  return `<div class="admin-card">
      <div class="admin-detail-head"><h3>Activity timeline</h3><span class="admin-muted">${timeline.length} event(s)</span></div>
      <div class="admin-activity-filters" role="group" aria-label="Filter activity">${CUSTOMER_ACTIVITY_FILTERS.map((entry) => `<button type="button" class="btn btn--${customerActivityFilter === entry.id ? 'secondary' : 'ghost'} btn--small" data-activity-filter="${entry.id}">${esc(entry.label)}</button>`).join('')}</div>
      <div data-customer-activity-list></div>
    </div>
    <div class="admin-card" style="margin-top:1rem;">
      <h3>Communications</h3>
      <p class="admin-muted">Provider acceptance and delivery records. Provider acceptance is not proof the customer opened or received the message.</p>
      ${communications.length ? communications.map((message) => `<div class="admin-record"><p><strong>${esc(titleCase(message.channel))} ${esc(titleCase(message.direction))}</strong> <span class="admin-status">${esc(titleCase(message.status))}</span></p><p class="admin-muted">${esc(message.subject || message.template || 'No subject recorded')} · ${esc(dateTime(message.created_at))}</p>${message.appointment_id ? `<div class="admin-actions"><button class="btn btn--ghost btn--small" type="button" data-admin-action="job-open" data-id="${esc(message.appointment_id)}">Open job</button></div>` : ''}</div>`).join('') : '<p class="admin-muted">No customer communications are recorded.</p>'}
    </div>`;
}

function customerScheduleTabHtml(data: Record<string, unknown>): string {
  const plans = recordArray(data.recurringPlans);
  const appointments = recordArray(data.appointments);
  const now = Date.now();
  const upcoming = appointments
    .filter(
      (appointment) =>
        ['pending', 'confirmed', 'in_progress'].includes(String(appointment.status ?? '')) &&
        Date.parse(String(appointment.start_at ?? '')) >= now,
    )
    .sort((left, right) => String(left.start_at ?? '').localeCompare(String(right.start_at ?? '')));
  const history = appointments
    .filter((appointment) => !upcoming.includes(appointment))
    .sort((left, right) => String(right.start_at ?? '').localeCompare(String(left.start_at ?? '')));
  return `<div class="admin-card">
      <div class="admin-detail-head"><h3>Recurring plans</h3><button class="btn btn--ghost btn--small" type="button" data-admin-action="overview-open" data-view="recurring">Manage recurring plans</button></div>
      ${plans.length ? plans.map((plan) => `<div class="admin-record"><p><strong>${esc(titleCase(plan.frequency))}</strong> <span class="admin-status">${esc(titleCase(plan.status))}</span></p><p class="admin-muted">${esc(money(plan.ongoing_price_cents ?? 0))} per visit${plan.next_visit_date ? ` · next ${esc(shortDate(plan.next_visit_date))}` : ''}${plan.start_date ? ` · started ${esc(shortDate(plan.start_date))}` : ''}</p></div>`).join('') : '<p class="admin-muted">No recurring service plans recorded.</p>'}
    </div>
    <div class="admin-card" style="margin-top:1rem;">
      <div class="admin-detail-head"><h3>Upcoming appointments</h3><button class="btn btn--ghost btn--small" type="button" data-admin-action="overview-open" data-view="calendar">Open calendar</button></div>
      ${upcoming.length ? upcoming.map((appointment) => appointmentRowHtml(appointment, { showDate: true })).join('') : '<p class="admin-muted">No upcoming appointments.</p>'}
    </div>
    <div class="admin-card" style="margin-top:1rem;">
      <h3>Appointment history</h3>
      ${history.length ? history.slice(0, 30).map((appointment) => appointmentRowHtml(appointment, { showDate: true })).join('') : '<p class="admin-muted">No past appointments recorded.</p>'}
    </div>`;
}

function customerJobsTabHtml(data: Record<string, unknown>): string {
  const appointments = recordArray(data.appointments);
  const media = recordArray(data.jobMedia);
  const photoCountFor = (appointment: Record<string, unknown>): number => {
    if (appointment.photo_count !== undefined && appointment.photo_count !== null) {
      return Number(appointment.photo_count) || 0;
    }
    return media.filter((item) => String(item.appointment_id ?? '') === String(appointment.id ?? '')).length;
  };
  return `<div class="admin-card">
      <div class="admin-detail-head"><h3>Jobs</h3><span class="admin-muted">${appointments.length} recorded</span></div>
      ${appointments.length ? appointments.map((appointment) => {
        const photos = photoCountFor(appointment);
        const customer = [appointment.first_name, appointment.last_name].filter(Boolean).join(' ');
        return `<div class="admin-record">
          <p><strong>${esc(appointment.reference ?? 'Job')}</strong> <span class="admin-status">${esc(titleCase(appointment.status ?? ''))}</span>${Number(appointment.staffing_pending) === 1 ? ' <span class="admin-status admin-status--warn">Staffing needed</span>' : ''}</p>
          <p class="admin-muted">${esc(dateTime(appointment.start_at, appointment.branch_id))}${customer ? ` · ${esc(customer)}` : ''} · ${esc(String(appointment.service_name || 'Cleaning'))} · ${esc(String(appointment.assigned_names || 'Unassigned'))} · ${esc(String(photos))} photo(s)</p>
          <div class="admin-actions">
            <button class="btn btn--secondary btn--small" type="button" data-admin-action="job-open" data-id="${esc(appointment.id ?? '')}">Open Job File</button>
            <button class="btn btn--ghost btn--small" type="button" data-admin-action="job-invoice-open" data-id="${esc(appointment.id ?? '')}">${appointment.invoice_id || appointment.invoice_number ? 'Open Invoice' : 'Create Invoice'}</button>
          </div>
        </div>`;
      }).join('') : '<p class="admin-muted">No jobs are recorded.</p>'}
    </div>
    <div class="admin-card" style="margin-top:1rem;">
      <h3>Photos and files</h3>
      ${media.length ? media.map((item) => `<div class="admin-record"><p><strong>Photo added</strong> · ${esc(titleCase(item.kind ?? 'photo'))}</p><p class="admin-muted">${esc(dateTime(item.created_at))}</p>${item.appointment_id ? `<div class="admin-actions"><button class="btn btn--ghost btn--small" type="button" data-admin-action="job-open" data-id="${esc(item.appointment_id)}">Open job</button></div>` : ''}</div>`).join('') : '<p class="admin-muted">No photos or files are linked yet.</p>'}
    </div>`;
}

async function loadCustomerBenefits(customerId: string): Promise<void> {
  const container = document.querySelector<HTMLElement>('[data-customer-benefits]');
  if (!container || actor?.role !== 'owner') return;
  try {
    const benefitData = await api<{ entitlements?: Array<Record<string, unknown>>; history?: Array<Record<string, unknown>> }>(
      `/api/admin/entitlements?customerId=${encodeURIComponent(customerId)}`,
    );
    const activeBenefit = (benefitData.entitlements ?? []).find((entry) => entry.status === 'active');
    container.innerHTML = `<div class="admin-card"><div class="admin-detail-head"><h3>Discounts &amp; Benefits</h3>${activeBenefit ? `<span class="admin-status">${esc(activeBenefit.code)} active · ${esc(activeBenefit.percent)}%</span>` : '<span class="admin-muted">No persistent benefit</span>'}</div><p class="admin-muted">Persistent benefits survive rebooking and recurring-plan regeneration. They never stack with Community Care.</p>${activeBenefit ? `<div class="admin-actions"><button class="btn btn--ghost btn--small" type="button" data-admin-action="benefit-remove" data-id="${esc(customerId)}" data-benefit-id="${esc(activeBenefit.id)}">Remove ${esc(activeBenefit.code)}</button></div>` : `<button class="btn btn--secondary btn--small" type="button" data-admin-action="benefit-preview" data-id="${esc(customerId)}" data-code="FRIENDS15">Preview FRIENDS15</button>`}<div data-customer-benefit-preview></div><h4>Benefit history</h4>${(benefitData.history ?? []).length ? (benefitData.history ?? []).slice(0, 10).map((entry) => `<div class="admin-record">${esc(entry.code)} · ${esc(titleCase(entry.action))} · ${esc(dateTime(entry.created_at))}</div>`).join('') : '<p class="admin-muted">No benefit history.</p>'}</div>`;
  } catch {
    container.innerHTML = '';
  }
}

function customerBillingTabHtml(customerId: string, data: Record<string, unknown>): string {
  const customer = asRecord(data.customer);
  const contacts = recordArray(data.contacts);
  const properties = recordArray(data.properties);
  const appointments = recordArray(data.appointments);
  const invoices = recordArray(data.invoices);
  const payments = recordArray(data.payments);
  const documentRequests = recordArray(data.documentRequests ?? data.signingRequests);
  const recurringPlans = recordArray(data.recurringPlans);
  const gifts = recordArray(data.gifts);
  openBillingContext = {
    customerId,
    customerName:
      [customer.first_name, customer.last_name].filter(Boolean).join(' ').trim() ||
      String(customer.company_name ?? '') ||
      'Customer',
    methods: recordArray(asRecord(data.billingWorkspace).paymentMethods),
    authorizations: recordArray(asRecord(data.billingWorkspace).authorizations),
    openInvoices: recordArray(asRecord(data.billingWorkspace).outstandingInvoices),
    services: recordArray(asRecord(data.billingWorkspace).services),
    properties,
    appointments,
  };
  const workspaceHtml = billingWorkspaceCard(customerId, data.automaticPayments, data.billingWorkspace, {
    customer,
    contacts,
    properties,
    appointments,
    invoices,
    payments,
    documentRequests,
    recurringPlans,
  });
  return `${workspaceHtml}
    <div class="admin-card" style="margin-top:1rem;">
      <h3>Invoices &amp; receipts</h3>
      ${invoices.length ? invoices.map((invoice) => `<div class="admin-record"><p><strong>${esc(invoice.number)}</strong> · ${esc(titleCase(invoice.status ?? ''))} · ${esc(money(invoice.total_cents ?? 0))} · ${esc(money(invoice.balance_cents ?? 0))} balance${invoice.due_date ? ` · due ${esc(dateTime(invoice.due_date))}` : ''}</p><div class="admin-actions"><button class="btn btn--ghost btn--small" type="button" data-admin-action="invoice-open" data-id="${esc(invoice.id ?? '')}">Open Invoice</button></div></div>`).join('') : '<p class="admin-muted">No invoices recorded.</p>'}
    </div>
    <div class="admin-card" style="margin-top:1rem;">
      <h3 data-billing-see-history>Payments</h3>
      ${payments.length ? payments.map((payment) => `<div class="admin-record"><p><strong>${esc(money(payment.amount_cents))}</strong> · ${esc(titleCase(payment.status ?? ''))} · ${esc(titleCase(payment.provider ?? ''))}${Number(payment.tip_cents ?? 0) > 0 ? ` · ${esc(money(payment.tip_cents))} gratuity` : ''}</p><p class="admin-muted">${esc(dateTime(payment.received_at || payment.created_at))}${payment.invoice_id ? ` · invoice ${esc(payment.invoice_id)}` : ''}</p>${payment.invoice_id ? `<div class="admin-actions"><button class="btn btn--ghost btn--small" type="button" data-admin-action="invoice-open" data-id="${esc(payment.invoice_id)}">Open Invoice</button></div>` : ''}</div>`).join('') : '<p class="admin-muted">No payments are recorded.</p>'}
    </div>
    <div class="admin-card" style="margin-top:1rem;">
      <h3>Gift certificates</h3>
      ${gifts.length ? gifts.map((gift) => `<div class="admin-record"><p><strong>${esc(gift.code)}</strong> · ${esc(titleCase(gift.status))} · ${esc(money(gift.balance_cents ?? 0))} remaining</p><p class="admin-muted">${esc(titleCase(gift.role))} · ${esc(money(gift.value_cents ?? 0))} original value · ${esc(dateTime(gift.created_at))}</p></div>`).join('') : '<p class="admin-muted">No gift certificates for this customer.</p>'}
    </div>
    <div data-customer-benefits style="margin-top:1rem;"></div>`;
}

function customerDocumentsTabHtml(data: Record<string, unknown>): string {
  const requests = recordArray(data.signingRequests);
  const anonymized = isAnonymizedCustomer(asRecord(data.customer));
  return `<div class="admin-card">
      <div class="admin-detail-head"><h3>Documents &amp; agreements</h3>${!anonymized ? `<button class="btn btn--secondary btn--small" type="button" data-customer-quick="agreement">Send new agreement</button>` : ''}</div>
      ${requests.length ? requests.map((request) => `<div class="admin-record">
        <p><strong>${esc(request.packet_name || request.bundle_code || 'Agreement')}</strong> — <span class="admin-status">${esc(titleCase(request.status))}</span></p>
        <p class="admin-muted">Signed ${esc(String(request.signed_count ?? 0))} · Awaiting verification ${esc(String(request.awaiting_verification ?? 0))} · Created ${esc(dateTime(request.created_at))}${request.executed_at ? ` · Executed ${esc(dateTime(request.executed_at))}` : ''}</p>
        <div class="admin-actions">
          <button class="btn btn--ghost btn--small" type="button" data-admin-action="document-request-open" data-id="${esc(request.id)}">Open agreement</button>
          ${request.executed_at ? `<a class="btn btn--ghost btn--small" href="/api/admin/documents?view=executed&id=${encodeURIComponent(String(request.id ?? ''))}&disposition=attachment">Download signed PDF</a>` : ''}
        </div>
      </div>`).join('') : '<p class="admin-muted">No signing requests recorded.</p>'}
    </div>`;
}

function accessMethodLabel(value: unknown): string {
  const labels: Record<string, string> = {
    lockbox: 'Lockbox',
    key: 'Key',
    call_owner: 'Call owner on arrival',
    front_desk: 'Front desk / property manager',
    other: 'Other',
  };
  return labels[String(value ?? '')] ?? 'Access method';
}

function accessVaultPanelHtml(propertyId: string): string {
  const canWrite = can('customer.write');
  const isOwner = actor?.role === 'owner';
  const methodOptions = ['lockbox', 'key', 'call_owner', 'front_desk', 'other']
    .map((method) => `<option value="${method}">${esc(accessMethodLabel(method))}</option>`)
    .join('');
  return `<details class="admin-detail-toggle" data-access-vault data-property-id="${esc(propertyId)}">
    <summary>Secure access vault (encrypted credentials)</summary>
    <p class="admin-muted">Door, gate, alarm and lockbox codes are encrypted at rest. Ordinary API responses and lists show metadata only. ${isOwner ? 'Reveals are owner-only, single-use tokens expire in two minutes and every reveal is audited.' : 'Only the owner can reveal a stored secret; assigned crew can reveal only for their own active job.'}</p>
    <div data-access-vault-list="${esc(propertyId)}"><p class="admin-muted">Open this section to load vault metadata…</p></div>
    <div data-access-vault-status="${esc(propertyId)}" class="admin-status-message" role="status" aria-live="polite"></div>
    ${canWrite ? `<details class="admin-detail-toggle"><summary>Add encrypted access credential</summary>
      <form class="admin-form admin-form--grid" data-form="access-create" data-property-id="${esc(propertyId)}" style="max-width:none">
        <input type="hidden" name="propertyId" value="${esc(propertyId)}" />
        <label>Method <select name="accessMethod" required>${methodOptions}</select></label>
        <label>Non-secret label <input name="label" maxlength="200" placeholder="Side gate, Lockbox at porch…" /></label>
        <label class="admin-field--wide">Secret credential <input name="secret" type="password" autocomplete="new-password" maxlength="500" required placeholder="Enter the code or credential" /></label>
        <label>Expires (optional) <input name="expiresAt" type="datetime-local" /></label>
        <label>Purge after (optional) <input name="purgeAfter" type="datetime-local" /></label>
        <button class="btn btn--primary btn--small" type="submit">Encrypt &amp; save credential</button>
      </form></details>` : ''}
  </details>`;
}

function renderAccessVault(data: Record<string, unknown>, propertyId: string): void {
  const target = document.querySelector<HTMLElement>(`[data-access-vault-list="${CSS.escape(propertyId)}"]`);
  if (!target) return;
  if (data.configured !== true) {
    target.innerHTML = `<div class="admin-warning"><p><strong>Encrypted vault key is not configured.</strong> Secret storage and reveal fail closed until <code>PROPERTY_ACCESS_VAULT_KEY</code> is configured for this deployment. Metadata and ordinary property fields remain available.</p></div>`;
  }
  const entries = recordArray(data.entries);
  const audit = recordArray(data.audit);
  const canWrite = data.canManage === true;
  const canReveal = data.canReveal === true;
  const methodOptions = (selected: unknown) =>
    ['lockbox', 'key', 'call_owner', 'front_desk', 'other']
      .map((method) => `<option value="${method}"${method === selected ? ' selected' : ''}>${esc(accessMethodLabel(method))}</option>`)
      .join('');
  const dateInputValue = (value: unknown): string => {
    if (!value) return '';
    const date = new Date(String(value));
    return Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 16) : '';
  };
  const entriesHtml = entries.length
    ? entries
        .map((entry) => {
          const active = entry.status === 'active';
          const id = String(entry.id ?? '');
          return `<div class="admin-record" data-access-entry="${esc(id)}">
            <p><strong>${esc(accessMethodLabel(entry.accessMethod))}</strong> · ${esc(String(entry.label || 'No label'))} <span class="admin-status">${esc(titleCase(String(entry.status ?? '')))}</span></p>
            <p class="admin-muted">Expires ${entry.expiresAt ? esc(dateTime(String(entry.expiresAt))) : 'not set'} · Purge after ${entry.purgeAfter ? esc(dateTime(String(entry.purgeAfter))) : 'not set'} · Revealed ${esc(String(entry.revealCount ?? 0))} time(s)${entry.lastRevealedAt ? ` · last ${esc(dateTime(String(entry.lastRevealedAt)))}` : ''}</p>
            ${active ? `<div class="admin-actions">
              ${canReveal ? `<button class="btn btn--secondary btn--small" type="button" data-access-action="reveal" data-property-id="${esc(propertyId)}" data-entry-id="${esc(id)}">Reveal secret (2-minute single-use)</button>` : ''}
              ${canWrite ? `<button class="btn btn--danger btn--small" type="button" data-access-action="revoke" data-property-id="${esc(propertyId)}" data-entry-id="${esc(id)}">Revoke credential</button>` : ''}
            </div>
            <div class="admin-callout" data-access-secret="${esc(id)}" hidden></div>` : ''}
            ${active && canWrite ? `<details class="admin-detail-toggle"><summary>Update metadata or rotate secret</summary>
              <form class="admin-form admin-form--grid" data-form="access-update" data-property-id="${esc(propertyId)}" style="max-width:none">
                <input type="hidden" name="id" value="${esc(id)}" />
                <label>Method <select name="accessMethod">${methodOptions(entry.accessMethod)}</select></label>
                <label>Label <input name="label" value="${esc(entry.label ?? '')}" maxlength="200" /></label>
                <label class="admin-field--wide">New secret (leave blank to keep current) <input name="secret" type="password" autocomplete="new-password" maxlength="500" /></label>
                <label>Expires <input name="expiresAt" type="datetime-local" value="${esc(dateInputValue(entry.expiresAt))}" /></label>
                <label>Purge after <input name="purgeAfter" type="datetime-local" value="${esc(dateInputValue(entry.purgeAfter))}" /></label>
                <button class="btn btn--secondary btn--small" type="submit">Save changes</button>
              </form></details>` : ''}
          </div>`;
        })
        .join('')
    : '<p class="admin-muted">No encrypted access credentials are stored for this property.</p>';
  const auditHtml = audit.length
    ? `<details class="admin-detail-toggle"><summary>Access audit (${audit.length} recent events)</summary><div class="admin-history">${audit
        .map(
          (event) =>
            `<div class="admin-record"><p><strong>${esc(titleCase(String(event.action ?? '').replaceAll('_', ' ')))}</strong> · ${esc(dateTime(String(event.createdAt ?? '')))}</p><p class="admin-muted">${esc(String(event.detail ?? ''))}</p></div>`,
        )
        .join('')}</div></details>`
    : '';
  target.innerHTML = `${entriesHtml}${auditHtml}`;
}

async function loadAccessVault(propertyId: string): Promise<void> {
  const target = document.querySelector<HTMLElement>(`[data-access-vault-list="${CSS.escape(propertyId)}"]`);
  if (!target) return;
  try {
    const data = await api<Record<string, unknown>>(
      `/api/admin/access-vault?propertyId=${encodeURIComponent(propertyId)}`,
    );
    renderAccessVault(data, propertyId);
  } catch (error) {
    target.innerHTML = `<p class="admin-error">${esc(friendly(error))}</p>`;
  }
}

function customerPropertiesTabHtml(customerId: string, data: Record<string, unknown>): string {
  const properties = recordArray(data.properties);
  const canWrite = can('customer.write');
  return `<div class="admin-card" data-customer-properties>
      <h3>Properties</h3>
      ${properties.length ? properties.map((property) => `<div class="admin-record"><strong>${esc(property.label)}${Number(property.is_primary) === 1 ? ' · Primary' : ''}</strong>${propertyProfileSummary(property)}${accessVaultPanelHtml(String(property.id ?? ''))}${canWrite ? `<details class="admin-detail-toggle"><summary>Edit property</summary><form class="admin-form" style="max-width:none" data-form="property-update"><input type="hidden" name="customerId" value="${esc(customerId)}" /><input type="hidden" name="propertyId" value="${esc(property.id)}" />${propertyFields(property)}<label>Status <select name="status"><option value="active"${property.status !== 'archived' ? ' selected' : ''}>Active</option><option value="archived"${property.status === 'archived' ? ' selected' : ''}>Archived</option></select></label><button class="btn btn--secondary btn--small" type="submit">Save property</button></form></details>` : ''}</div>`).join('') : '<p class="admin-muted">No properties.</p>'}
      ${canWrite ? `<details class="admin-detail-toggle"><summary>Add a property</summary><form class="admin-form" style="max-width:none" data-form="property-add"><input type="hidden" name="customerId" value="${esc(customerId)}" />${propertyFields({})}<button class="btn btn--secondary btn--small" type="submit">Add property</button></form></details>` : ''}
    </div>`;
}

function customerNotesTabHtml(customerId: string, data: Record<string, unknown>): string {
  const notes = recordArray(data.notes);
  const media = recordArray(data.jobMedia);
  const canWrite = can('customer.write');
  return `<div class="admin-card">
      <h3>Notes</h3>
      ${notes.length ? notes.map((note) => `<div class="admin-record"><p>${esc(note.body)}</p><p class="admin-muted">${esc(dateTime(note.created_at))}</p></div>`).join('') : '<p class="admin-muted">No notes are recorded.</p>'}
      ${canWrite ? `<form class="admin-form" data-form="note-add" style="max-width:none;"><input type="hidden" name="customerId" value="${esc(customerId)}" /><label>Add note <textarea name="body" rows="3" required></textarea></label><button class="btn btn--secondary btn--small" type="submit">Add note</button></form>` : ''}
    </div>
    <div class="admin-card" style="margin-top:1rem;">
      <h3>Files and photos</h3>
      ${media.length ? media.map((item) => `<div class="admin-record"><p><strong>Photo added</strong> · ${esc(titleCase(item.kind ?? 'photo'))}</p><p class="admin-muted">${esc(dateTime(item.created_at))}</p>${item.appointment_id ? `<div class="admin-actions"><button class="btn btn--ghost btn--small" type="button" data-admin-action="job-open" data-id="${esc(item.appointment_id)}">Open job</button></div>` : ''}</div>`).join('') : '<p class="admin-muted">No photos or files are linked to this customer yet.</p>'}
    </div>`;
}

async function fetchCustomer360Tab(customerId: string, tab: Customer360TabId): Promise<Record<string, unknown>> {
  if (!customer360State || customer360State.customerId !== customerId) {
    customer360State = { customerId, tab, data: {} };
  }
  const state = customer360State;
  const cached = state.data[tab];
  if (cached) return cached;
  if (state.legacy) {
    const derived = legacyCustomer360(state.legacy, tab);
    state.data[tab] = derived;
    return derived;
  }
  const raw = await api<Record<string, unknown>>(
    `/api/admin/customers?id=${encodeURIComponent(customerId)}&tab=${tab}`,
  );
  if (!raw.header) {
    state.legacy = raw;
    const derived = legacyCustomer360(raw, tab);
    state.data[tab] = derived;
    return derived;
  }
  state.data[tab] = raw;
  return raw;
}

function updateCustomer360Obligations(customerId: string, data: Record<string, unknown>): void {
  const header = asRecord(data.header);
  const finance = asRecord(header.finance);
  const recurring = asRecord(header.recurring);
  const upcoming = recordArray(data.upcomingAppointments);
  customerObligations.set(customerId, {
    appointments: upcoming.filter((appointment) => {
      const status = String(appointment.status ?? '');
      const start = Date.parse(String(appointment.start_at ?? ''));
      return ['pending', 'confirmed', 'in_progress'].includes(status) && Number.isFinite(start) && start >= Date.now() - 86_400_000;
    }).length,
    plans: Number(recurring.activeCount ?? 0) + Number(recurring.pausedCount ?? 0),
    invoices: finance.canView ? Number(finance.outstandingCount ?? 0) : 0,
    documents: Number(header.pendingDocuments ?? 0),
  });
}

function renderCustomer360TabContent(customerId: string, data: Record<string, unknown>, tab: Customer360TabId): void {
  const panel = document.querySelector<HTMLElement>('[data-customer-tabpanel]');
  if (!panel) return;
  panel.setAttribute('aria-labelledby', `customer-tab-${tab}`);
  for (const button of document.querySelectorAll<HTMLElement>('[data-customer-tab]')) {
    const selected = button.dataset.customerTab === tab;
    button.setAttribute('aria-selected', String(selected));
    button.setAttribute('tabindex', selected ? '0' : '-1');
  }
  customerActivityFilter = 'all';
  if (tab === 'overview') panel.innerHTML = customerOverviewTabHtml(customerId, data);
  else if (tab === 'activity') panel.innerHTML = customerActivityTabHtml(data);
  else if (tab === 'schedule') panel.innerHTML = customerScheduleTabHtml(data);
  else if (tab === 'jobs') panel.innerHTML = customerJobsTabHtml(data);
  else if (tab === 'billing') panel.innerHTML = customerBillingTabHtml(customerId, data);
  else if (tab === 'documents') panel.innerHTML = customerDocumentsTabHtml(data);
  else if (tab === 'properties') panel.innerHTML = customerPropertiesTabHtml(customerId, data);
  else panel.innerHTML = customerNotesTabHtml(customerId, data);
  if (tab === 'overview') {
    const tasksContainer = panel.querySelector<HTMLElement>('[data-customer-tasks]');
    if (tasksContainer) {
      renderTaskCards(tasksContainer, recordArray(data.tasks), {
        canWrite: taskWriteAllowed(),
        showCustomer: false,
      });
    }
  }
  if (tab === 'activity') renderCustomerActivityList(recordArray(data.timeline));
  if (tab === 'billing') void loadCustomerBenefits(customerId);
  if (!can('customer.write')) {
    for (const form of panel.querySelectorAll<HTMLElement>('[data-form]')) form.hidden = true;
  }
}

function renderCustomer360(customerId: string, data: Record<string, unknown>, tab: Customer360TabId): void {
  const detail = document.querySelector<HTMLElement>('[data-admin-customer-detail]');
  if (!detail) return;
  detail.hidden = false;
  document.querySelector<HTMLElement>('[data-admin-view="customers"]')?.classList.add('admin-customer-workspace-open');
  const directory = document.querySelector<HTMLElement>('[data-customer-directory]');
  if (directory) directory.hidden = true;
  const existing = detail.querySelector<HTMLElement>('[data-customer-workspace]');
  if (existing && existing.dataset.customerId === customerId) {
    renderCustomer360TabContent(customerId, data, tab);
  } else {
    detail.innerHTML = `<div data-customer-workspace="${esc(customerId)}">
      ${customer360HeaderHtml(customerId, data)}
      ${customer360TabsHtml(tab)}
      <div class="admin-customer-tabpanel" id="customer-tabpanel" role="tabpanel" aria-labelledby="customer-tab-${tab}" data-customer-tabpanel></div>
    </div>`;
    renderCustomer360TabContent(customerId, data, tab);
  }
  updateCustomer360Obligations(customerId, data);
  decorateResponsiveTables();
}

async function switchCustomerTab(
  tab: Customer360TabId,
  options: { history?: 'push' | 'replace' | 'none' } = {},
): Promise<void> {
  const state = customer360State;
  if (!state) return;
  const data = await fetchCustomer360Tab(state.customerId, tab);
  state.tab = tab;
  activeCustomer360 = { customerId: state.customerId, tab };
  renderCustomer360(state.customerId, data, tab);
  syncCustomerUrl(state.customerId, tab, options.history ?? 'push');
}

async function openCustomer(
  customerId: string,
  requestedTab?: string,
  options: { history?: 'push' | 'replace' | 'none' } = {},
): Promise<void> {
  if (!customerId) return;
  if (currentView !== 'customers') await loadView('customers');
  const detail = document.querySelector<HTMLElement>('[data-admin-customer-detail]');
  if (!detail) {
    setAppError('The customer file viewer is not available in this admin view. Open Customers and try again.');
    return;
  }
  const sameCustomer = openCustomerId === customerId || customer360State?.customerId === customerId;
  const fallbackTab = sameCustomer && customer360State ? customer360State.tab : 'overview';
  const tab = normalizeCustomerTab(requestedTab ?? fallbackTab);
  customer360State = { customerId, tab, data: {} };
  if (!detail.querySelector('[data-customer-workspace]') || !sameCustomer) {
    detail.hidden = false;
    detail.innerHTML = '<div class="admin-empty">Loading customer…</div>';
  }
  openCustomerId = customerId;
  try {
    const data = await fetchCustomer360Tab(customerId, tab);
    activeCustomer360 = { customerId, tab };
    renderCustomer360(customerId, data, tab);
    syncCustomerUrl(customerId, tab, options.history ?? 'push');
  } catch (error) {
    detail.innerHTML = `<div class="admin-card"><p class="admin-error">${esc(friendly(error))}</p></div>`;
    setAppError(friendly(error));
  }
}

document.addEventListener('click', (event) => {
  const savedView = (event.target as HTMLElement).closest<HTMLElement>('[data-customer-saved-view]');
  if (savedView) {
    const segment = savedView.dataset.customerSavedView ?? '';
    const form = document.querySelector<HTMLFormElement>('[data-admin-customer-search]');
    const statusSelect = form?.querySelector<HTMLSelectElement>('select[name="status"]');
    const segmentSelect = form?.querySelector<HTMLSelectElement>('select[name="segment"]');
    if (statusSelect) statusSelect.value = 'active';
    if (segmentSelect) segmentSelect.value = segment;
    customerPage.status = 'active';
    customerPage.segment = segment;
    customerPage.offset = 0;
    void loadCustomers(customerPage.q).catch((error) => setAppError(friendly(error)));
    return;
  }
});

document.addEventListener('click', (event) => {
  const target = event.target as HTMLElement;
  const tabButton = target.closest<HTMLElement>('[data-customer-tab], [data-customer-tab-jump]');
  if (tabButton) {
    const tab = normalizeCustomerTab(tabButton.dataset.customerTab ?? tabButton.dataset.customerTabJump);
    void switchCustomerTab(tab).catch((error) => setAppError(friendly(error)));
    return;
  }
  const filterButton = target.closest<HTMLElement>('[data-activity-filter]');
  if (filterButton) {
    customerActivityFilter = filterButton.dataset.activityFilter ?? 'all';
    for (const button of document.querySelectorAll<HTMLElement>('[data-activity-filter]')) {
      const active = button.dataset.activityFilter === customerActivityFilter;
      button.classList.toggle('btn--secondary', active);
      button.classList.toggle('btn--ghost', !active);
    }
    const state = customer360State;
    const data = state?.data.activity;
    if (state && data) renderCustomerActivityList(recordArray(asRecord(data).timeline));
    return;
  }
  const editButton = target.closest<HTMLElement>('[data-customer-edit-btn]');
  if (editButton) {
    void switchCustomerTab('overview')
      .then(() => {
        const details = document.querySelector<HTMLDetailsElement>('[data-customer-edit]');
        details?.setAttribute('open', '');
        details?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      })
      .catch((error) => setAppError(friendly(error)));
  }
});
document.addEventListener('keydown', (event) => {
  const target = event.target as HTMLElement;
  if (!target.matches('[data-customer-tab]')) return;
  if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
  const buttons = [...document.querySelectorAll<HTMLElement>('[data-customer-tab]')];
  const index = buttons.indexOf(target);
  if (index < 0) return;
  event.preventDefault();
  const next = buttons[(index + (event.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length];
  next?.focus();
  if (next) void switchCustomerTab(normalizeCustomerTab(next.dataset.customerTab)).catch((error) => setAppError(friendly(error)));
});

async function ensureCustomerSelectOption(
  select: HTMLSelectElement,
  customerId: string,
): Promise<void> {
  if ([...select.options].some((option) => option.value === customerId)) return;
  const data = await api<Record<string, unknown>>(`/api/admin/customers?id=${encodeURIComponent(customerId)}`);
  const customer = (data.customer ?? {}) as Record<string, unknown>;
  const name =
    [customer.first_name, customer.last_name].filter(Boolean).join(' ') ||
    String(customer.company_name ?? '') ||
    'Selected customer';
  select.insertAdjacentHTML('beforeend', `<option value="${esc(customerId)}">${esc(name)}</option>`);
}

async function runCustomerQuickAction(customerId: string, action: string): Promise<void> {
  if (!customerId) return;
  if (action === 'booking' || action === 'completed') {
    await loadView('new-booking');
    const select = manualField<HTMLSelectElement>('customerId');
    if (!select) return;
    await ensureCustomerSelectOption(select, customerId);
    select.value = customerId;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    if (action === 'completed') {
      const type = manualField<HTMLSelectElement>('appointmentType');
      if (type) {
        type.value = 'completed';
        type.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }
    manualForm()?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    return;
  }
  if (action === 'estimate') {
    await loadView('quick-estimate');
    const select = quickField<HTMLSelectElement>('customerId');
    if (!select) return;
    await ensureCustomerSelectOption(select, customerId);
    select.value = customerId;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    quickForm()?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    return;
  }
  if (action === 'invoice') {
    await loadView('finance');
    const select = document.querySelector<HTMLSelectElement>(
      '[data-admin-invoice-create] select[name="customerId"]',
    );
    if (!select) return;
    await ensureCustomerSelectOption(select, customerId);
    select.value = customerId;
    document.querySelector<HTMLElement>('[data-admin-invoice-create]')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    return;
  }
  if (action === 'agreement') {
    await loadView('documents');
    showDocumentTab('send');
    const detail = await api<Record<string, unknown>>(`/api/admin/customers?id=${encodeURIComponent(customerId)}`);
    applyCustomerToComposer(detail);
    document.querySelector<HTMLElement>('[data-document-send]')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    return;
  }
  if (action === 'commercial-packet') {
    const detail = await api<Record<string, unknown>>(`/api/admin/customers?id=${encodeURIComponent(customerId)}`);
    const contacts = (detail.contacts as Array<Record<string, unknown>>) ?? [];
    const email = String(
      contacts.find((contact) => contact.kind === 'email')?.value ?? '',
    );
    await loadView('commercial');
    await openCommercialPacketForCustomer(customerId, email);
    return;
  }
  if (action === 'reviews') {
    await loadView('reviews');
    const data = await api<Record<string, unknown>>(`/api/admin/customers?id=${encodeURIComponent(customerId)}`);
    const customer = (data.customer ?? {}) as Record<string, unknown>;
    const name = [customer.first_name, customer.last_name].filter(Boolean).join(' ');
    const search = document.querySelector<HTMLInputElement>('[data-review-search]');
    if (search && name) {
      search.value = name;
      await loadReviewEligible();
    }
    document.querySelector<HTMLElement>('[data-review-eligible-list]')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  if (action === 'task') {
    const title = await adminPrompt({
      title: 'Add a task',
      body: '<p>Create a human follow-up task linked to this customer.</p>',
      label: 'Task title',
      maxLength: 200,
      confirmLabel: 'Create task',
    });
    const trimmed = (title ?? '').trim();
    if (!trimmed) return;
    await api('/api/admin/tasks', {
      method: 'POST',
      body: JSON.stringify({
        action: 'create',
        title: trimmed,
        customerId,
        category: 'follow_up',
        dueDate: centralTodayKey(),
      }),
    });
    if (openCustomerId) await openCustomer(openCustomerId);
    return;
  }
}

document.addEventListener('click', (event) => {
  const button = (event.target as HTMLElement).closest<HTMLElement>('[data-customer-quick]');
  if (!button) return;
  event.preventDefault();
  const shell = button.closest<HTMLDetailsElement>('details.admin-menu');
  if (shell) shell.open = false;
  void runCustomerQuickAction(openCustomerId, button.dataset.customerQuick ?? '').catch((error) =>
    setAppError(friendly(error)),
  );
});

let salesTaskStatus = 'active';
async function loadSalesTasks(): Promise<void> {
  const container = document.querySelector<HTMLElement>('[data-sales-tasks]');
  if (!container) return;
  const data = await api<{ tasks?: Array<Record<string, unknown>>; canWrite?: boolean }>(
    `/api/admin/tasks?status=${encodeURIComponent(salesTaskStatus)}&limit=50`,
  );
  renderTaskCards(container, data.tasks ?? [], {
    canWrite: data.canWrite === true,
    showCustomer: true,
  });
}

document.querySelector<HTMLSelectElement>('[data-sales-task-status]')?.addEventListener('change', (event) => {
  salesTaskStatus = (event.target as HTMLSelectElement).value || 'active';
  void loadSalesTasks().catch((error) => setAppError(friendly(error)));
});

async function refreshTaskSurfaces(): Promise<void> {
  if (currentView === 'overview') await loadOverview();
  else if (currentView === 'leads') await loadSalesTasks();
  else if (currentView === 'customers' && openCustomerId) await openCustomer(openCustomerId);
}

document.addEventListener('click', (event) => {
  const button = (event.target as HTMLElement).closest<HTMLElement>('[data-task-action]');
  if (!button) return;
  event.preventDefault();
  const taskId = button.dataset.taskId ?? '';
  const action = button.dataset.taskAction ?? '';
  if (!taskId || !action) return;
  void api('/api/admin/tasks', { method: 'POST', body: JSON.stringify({ action, taskId }) })
    .then(() => refreshTaskSurfaces())
    .catch((error) => setAppError(friendly(error)));
});

document.addEventListener('submit', (event) => {
  const form = (event.target as HTMLElement).closest<HTMLFormElement>(
    '[data-task-quick-form], [data-task-customer-form]',
  );
  if (!form) return;
  event.preventDefault();
  const data = new FormData(form);
  const title = String(data.get('title') ?? '').trim();
  if (!title) return;
  const customerId = String(data.get('customerId') ?? form.dataset.taskCustomerForm ?? '');
  const body: Record<string, unknown> = {
    action: 'create',
    title,
    category: String(data.get('category') ?? 'follow_up'),
    priority: String(data.get('priority') ?? 'normal'),
    dueDate: String(data.get('dueDate') ?? ''),
  };
  if (customerId) body.customerId = customerId;
  void api('/api/admin/tasks', { method: 'POST', body: JSON.stringify(body) })
    .then(() => {
      form.reset();
      return refreshTaskSurfaces();
    })
    .catch((error) => setAppError(friendly(error)));
});

interface GlobalSearchItem {
  type: string;
  id: string;
  title: string;
  subtitle?: string;
  view?: string;
  at?: string;
  amountCents?: number;
  customerId?: string;
  tab?: string;
}

const globalSearchInput = document.querySelector<HTMLInputElement>('[data-admin-global-search-input]');
const globalSearchForm = document.querySelector<HTMLFormElement>('[data-admin-global-search]');
const globalSearchResults = document.querySelector<HTMLElement>('[data-admin-global-search-results]');
const createToggle = document.querySelector<HTMLButtonElement>('[data-admin-create-toggle]');
const createPanel = document.querySelector<HTMLElement>('[data-admin-create-panel]');
let globalSearchItems: GlobalSearchItem[] = [];
let globalSearchTimer: number | undefined;
let globalSearchRequest = 0;

function closeSearchResults(): void {
  if (!globalSearchResults || !globalSearchInput) return;
  globalSearchResults.hidden = true;
  globalSearchInput.setAttribute('aria-expanded', 'false');
}

function closeCreateMenu(): void {
  if (createPanel) createPanel.hidden = true;
  if (createToggle) createToggle.setAttribute('aria-expanded', 'false');
}

async function openGlobalSearchResult(item: GlobalSearchItem): Promise<void> {
  closeSearchResults();
  if (globalSearchInput) globalSearchInput.value = '';
  globalSearchItems = [];
  if (item.type === 'customer') {
    if (currentView !== 'customers') await loadView('customers');
    await openCustomer(item.id);
  } else if (item.type === 'lead') {
    await loadView('leads');
    await openLead(item.id);
  } else if (item.type === 'job') {
    await openCalendarJob(item.id);
  } else if (item.type === 'invoice') {
    await loadView('finance');
    await openInvoice(item.id);
  } else if (item.type === 'document') {
    await loadView('documents');
    await openDocumentRequest(item.id);
  } else if (item.type === 'property' || item.type === 'estimate' || item.type === 'recurring_plan') {
    if (currentView !== 'customers') await loadView('customers');
    if (item.customerId) {
      await openCustomer(item.customerId, item.tab ?? 'overview');
    }
  }
}

function renderGlobalSearchResults(items: GlobalSearchItem[], query: string): void {
  if (!globalSearchResults || !globalSearchInput) return;
  globalSearchItems = items;
  const typeLabels: Record<string, string> = {
    customer: 'Customer',
    lead: 'Inquiry',
    job: 'Job',
    invoice: 'Invoice',
    document: 'Agreement',
    property: 'Property',
    estimate: 'Estimate',
    recurring_plan: 'Recurring plan',
  };
  if (items.length === 0) {
    globalSearchResults.innerHTML = `<div class="admin-search-empty">No records match “${esc(query)}”.</div>`;
  } else {
    globalSearchResults.innerHTML = items
      .map(
        (item, index) =>
          `<button type="button" class="admin-search-result" role="option" data-search-index="${index}"><span class="admin-search-result__type">${esc(typeLabels[item.type] ?? 'Record')}</span><span class="admin-search-result__body"><strong>${esc(item.title)}</strong><span class="admin-muted">${esc(item.subtitle ?? '')}${typeof item.amountCents === 'number' && item.amountCents > 0 ? ` · ${esc(money(item.amountCents))}` : ''}${item.at ? ` · ${esc(dateTime(item.at))}` : ''}</span></span></button>`,
      )
      .join('');
  }
  globalSearchResults.hidden = false;
  globalSearchInput.setAttribute('aria-expanded', 'true');
}

async function performGlobalSearch(query: string): Promise<void> {
  const requestId = ++globalSearchRequest;
  const data = await api<{ results?: GlobalSearchItem[] }>(
    `/api/admin/search?q=${encodeURIComponent(query)}`,
  );
  if (requestId !== globalSearchRequest) return;
  renderGlobalSearchResults(data.results ?? [], query);
}

globalSearchInput?.addEventListener('input', () => {
  const query = globalSearchInput.value.trim();
  if (globalSearchTimer) window.clearTimeout(globalSearchTimer);
  if (query.length < 2) {
    globalSearchItems = [];
    globalSearchRequest += 1;
    closeSearchResults();
    return;
  }
  globalSearchTimer = window.setTimeout(() => {
    void performGlobalSearch(query).catch(() => closeSearchResults());
  }, 220);
});
globalSearchInput?.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    closeSearchResults();
    globalSearchInput.blur();
  }
  if (event.key === 'Enter' && globalSearchItems.length > 0) {
    event.preventDefault();
    const first = globalSearchItems[0];
    if (first) void openGlobalSearchResult(first).catch((error) => setAppError(friendly(error)));
  }
});
globalSearchForm?.addEventListener('submit', (event) => {
  event.preventDefault();
  const query = globalSearchInput?.value.trim() ?? '';
  if (globalSearchItems.length > 0) {
    const first = globalSearchItems[0];
    if (first) void openGlobalSearchResult(first).catch((error) => setAppError(friendly(error)));
  } else if (query.length >= 2) {
    void performGlobalSearch(query).catch((error) => setAppError(friendly(error)));
  }
});
globalSearchResults?.addEventListener('click', (event) => {
  const target = (event.target as HTMLElement).closest<HTMLElement>('[data-search-index]');
  if (!target) return;
  const item = globalSearchItems[Number(target.dataset.searchIndex ?? 0)];
  if (item) void openGlobalSearchResult(item).catch((error) => setAppError(friendly(error)));
});

createToggle?.addEventListener('click', () => {
  if (!createPanel) return;
  const open = createPanel.hidden;
  createPanel.hidden = !open;
  createToggle.setAttribute('aria-expanded', String(open));
});

async function runCreateAction(action: string): Promise<void> {
  closeCreateMenu();
  if (action === 'customer') {
    await loadView('customers');
    renderCustomerCreate();
    const detail = document.querySelector<HTMLElement>('[data-admin-customer-detail]');
    detail?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    detail?.querySelector<HTMLInputElement>('input[name="firstName"]')?.focus();
    return;
  }
  if (action === 'booking' || action === 'completed') {
    await loadView('new-booking');
    if (action === 'completed') {
      const type = manualField<HTMLSelectElement>('appointmentType');
      if (type) {
        type.value = 'completed';
        type.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }
    manualForm()?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    return;
  }
  if (action === 'estimate') {
    await loadView('quick-estimate');
    quickForm()?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    return;
  }
  if (action === 'invoice') {
    await loadView('finance');
    document.querySelector<HTMLElement>('[data-admin-invoice-create]')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    document.querySelector<HTMLInputElement>('[data-admin-invoice-create] input[name="customerId"]')?.focus();
    return;
  }
  if (action === 'agreement') {
    await loadView('documents');
    showDocumentTab('send');
    document.querySelector<HTMLElement>('[data-document-send]')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    return;
  }
  if (action === 'task') {
    const title = await adminPrompt({
      title: 'New task',
      body: '<p>Create a human follow-up task. It appears in Today and the Sales workspace.</p>',
      label: 'Task title',
      maxLength: 200,
      confirmLabel: 'Create task',
    });
    const trimmed = (title ?? '').trim();
    if (!trimmed) return;
    const customerId = currentView === 'customers' && openCustomerId ? openCustomerId : '';
    await api('/api/admin/tasks', {
      method: 'POST',
      body: JSON.stringify({
        action: 'create',
        title: trimmed,
        category: customerId ? 'customer' : 'follow_up',
        dueDate: centralTodayKey(),
        ...(customerId ? { customerId } : {}),
      }),
    });
    await refreshTaskSurfaces();
  }
}

document.addEventListener('click', (event) => {
  const target = event.target as HTMLElement;
  const createButton = target.closest<HTMLElement>('[data-admin-create]');
  if (createButton) {
    event.preventDefault();
    void runCreateAction(createButton.dataset.adminCreate ?? '').catch((error) => setAppError(friendly(error)));
    return;
  }
  if (!target.closest('.admin-global-search')) closeSearchResults();
  if (!target.closest('[data-admin-create-menu-wrap]')) closeCreateMenu();
});

const PIPELINE_STAGE_FALLBACK = [
  { id: 'new', label: 'New inquiry' },
  { id: 'contacted', label: 'Contacted' },
  { id: 'estimate_preparing', label: 'Estimate in preparation' },
  { id: 'estimate_sent', label: 'Estimate sent' },
  { id: 'follow_up', label: 'Follow-up required' },
  { id: 'won', label: 'Won' },
  { id: 'lost', label: 'Lost' },
  { id: 'nurture', label: 'Nurture' },
];
type PipelineViewMode = 'board' | 'list';
let pipelineView: PipelineViewMode = 'board';
try {
  const stored = window.localStorage.getItem('ss_admin_pipeline_view');
  if (stored === 'list' || stored === 'board') pipelineView = stored;
} catch {}
const pipelineFilters = { owner: '', followUp: '', q: '' };
interface PipelinePayload {
  leads: Array<Record<string, unknown>>;
  stages?: Array<{ id: string; label: string; closed?: boolean }>;
  summary?: Record<string, unknown>;
  owners?: Array<Record<string, unknown>>;
  canWrite?: boolean;
}
let pipelineData: PipelinePayload | null = null;
let pipelineSearchTimer: number | undefined;

function pipelineOwnerOptionsHtml(selected: unknown): string {
  const current = String(selected ?? '');
  return (pipelineData?.owners ?? [])
    .map((owner) => {
      const id = String(owner.id ?? '');
      return `<option value="${esc(id)}"${id === current ? ' selected' : ''}>${esc(String(owner.display_name ?? 'Administrator'))}</option>`;
    })
    .join('');
}

function pipelineStageOptionsHtml(selected: unknown): string {
  const stages = pipelineData?.stages?.length ? pipelineData.stages : PIPELINE_STAGE_FALLBACK;
  const current = String(selected ?? 'new');
  return stages
    .map(
      (stage) =>
        `<option value="${esc(stage.id)}"${stage.id === current ? ' selected' : ''}>${esc(stage.label)}</option>`,
    )
    .join('');
}

function pipelineLeadTitle(lead: Record<string, unknown>): string {
  return (
    String(lead.customer_name ?? '').trim() ||
    String(lead.quote_reference ?? '').trim() ||
    'Unnamed inquiry'
  );
}

function pipelineCardHtml(lead: Record<string, unknown>): string {
  const id = String(lead.id ?? '');
  const title = pipelineLeadTitle(lead);
  const stage = String(lead.pipeline_stage ?? 'new');
  const owner = String(lead.owner_name ?? '') || 'Unassigned';
  const nextAction = String(lead.next_action ?? '');
  const due = String(lead.follow_up_at ?? '');
  const overdue = lead.follow_up_overdue === true;
  const value = Number(lead.estimated_value_cents ?? 0) || 0;
  const service = String(lead.service_label ?? 'Cleaning inquiry');
  const source = String(lead.source ?? '') || 'Unknown source';
  const lastContact = lead.last_contact_at ? dateTime(lead.last_contact_at) : 'No contact recorded';
  const tasks = Number(lead.open_task_count ?? 0) || 0;
  const nextTask = lead.next_task_due ? shortDate(lead.next_task_due) : '';
  const canWritePipeline = pipelineData?.canWrite === true;
  const reference = String(lead.quote_reference ?? '');
  const lostReason = stage === 'lost' && lead.lost_reason ? String(lead.lost_reason) : '';
  return `<article class="admin-pipeline-card${overdue ? ' is-overdue' : ''}" data-pipeline-card="${esc(id)}">
    <div class="admin-pipeline-card__head">
      <div><strong>${esc(title)}</strong>${reference ? `<span class="admin-muted">${esc(reference)}</span>` : ''}</div>
      ${value > 0 ? `<span class="admin-pipeline-card__value">${esc(money(value))}</span>` : ''}
    </div>
    <p class="admin-pipeline-card__meta">${esc(service)} · ${esc(titleCase(source))}</p>
    <p class="admin-pipeline-card__next">${nextAction ? `<strong>Next:</strong> ${esc(nextAction)}` : '<span class="admin-muted">No next action recorded.</span>'}</p>
    <p class="admin-pipeline-card__meta">${due ? `<span class="${overdue ? 'admin-error' : ''}">${overdue ? 'Overdue ' : 'Follow up '}${esc(shortDate(due))}</span>` : 'No follow-up date'} · ${esc(owner)}${lastContact && lastContact !== 'No contact recorded' ? ` · ${esc(lastContact)}` : ''}</p>
    ${tasks > 0 ? `<p class="admin-pipeline-card__meta">${esc(String(tasks))} open task(s)${nextTask ? ` · next ${esc(nextTask)}` : ''}</p>` : ''}
    ${lostReason ? `<p class="admin-error">Lost: ${esc(lostReason)}</p>` : ''}
    <div class="admin-pipeline-card__footer">
      <button class="btn btn--secondary btn--small" type="button" data-pipeline-open="${esc(id)}">Open opportunity</button>
      ${canWritePipeline ? `<label class="admin-pipeline-card__stage"><span class="admin-muted">Stage</span> <select data-pipeline-stage-select="${esc(id)}" data-current-stage="${esc(stage)}" aria-label="Move ${esc(title)} stage">${pipelineStageOptionsHtml(stage)}</select></label>` : ''}
    </div>
  </article>`;
}

function renderPipeline(): void {
  const container = document.querySelector<HTMLElement>('[data-admin-pipeline]');
  if (!container) return;
  const update = document.querySelector<HTMLSelectElement>('[data-pipeline-filter-owner]');
  if (update && pipelineData?.owners?.length) {
    const current = update.value;
    update.innerHTML = `<option value="">All owners</option><option value="unassigned">Unassigned</option>${pipelineOwnerOptionsHtml(current)}`;
    update.value = current;
  }
  for (const button of document.querySelectorAll<HTMLElement>('[data-pipeline-view-toggle]')) {
    const active = button.dataset.pipelineViewToggle === pipelineView;
    button.classList.toggle('btn--secondary', active);
    button.classList.toggle('btn--ghost', !active);
    button.setAttribute('aria-pressed', String(active));
  }
  const summaryBox = document.querySelector<HTMLElement>('[data-pipeline-summary]');
  if (summaryBox) {
    const summary = (pipelineData?.summary ?? {}) as Record<string, unknown>;
    summaryBox.innerHTML = pipelineData
      ? `<div class="admin-pipeline-summary__cards">
          <div><span class="admin-muted">Open opportunities</span><strong>${esc(String(summary.openCount ?? 0))}</strong></div>
          <div><span class="admin-muted">Open pipeline value</span><strong>${esc(money(summary.openValueCents ?? 0))}</strong></div>
          <div><span class="admin-muted">Overdue follow-ups</span><strong class="${Number(summary.overdueFollowUps ?? 0) > 0 ? 'admin-error' : ''}">${esc(String(summary.overdueFollowUps ?? 0))}</strong></div>
          <div><span class="admin-muted">Unassigned</span><strong>${esc(String(summary.unassigned ?? 0))}</strong></div>
        </div>`
      : '';
  }
  if (!pipelineData) {
    container.innerHTML = '';
    return;
  }
  const leads = pipelineData.leads ?? [];
  if (pipelineView === 'list') {
    if (leads.length === 0) {
      renderEmpty(container, 'No opportunities match this pipeline view.');
      return;
    }
    container.innerHTML = `<div class="admin-table-scroll"><table class="admin-table admin-pipeline-list"><thead><tr><th>Opportunity</th><th>Stage</th><th>Service</th><th>Owner</th><th>Next action</th><th>Follow-up</th><th>Value</th><th>Source</th><th>Last contact</th><th></th></tr></thead><tbody>${leads
      .map((lead) => {
        const id = String(lead.id ?? '');
        const stage = String(lead.pipeline_stage ?? 'new');
        const due = String(lead.follow_up_at ?? '');
        const overdue = lead.follow_up_overdue === true;
        const value = Number(lead.estimated_value_cents ?? 0) || 0;
        const canWritePipeline = pipelineData?.canWrite === true;
        return `<tr>
          <td><strong>${esc(pipelineLeadTitle(lead))}</strong><br /><span class="admin-muted">${esc(String(lead.quote_reference ?? ''))}</span></td>
          <td>${canWritePipeline ? `<select data-pipeline-stage-select="${esc(id)}" data-current-stage="${esc(stage)}" aria-label="Move stage">${pipelineStageOptionsHtml(stage)}</select>` : `<span class="admin-status">${esc(titleCase(stage))}</span>`}</td>
          <td>${esc(String(lead.service_label ?? 'Inquiry'))}</td>
          <td>${esc(String(lead.owner_name ?? '') || 'Unassigned')}</td>
          <td>${esc(String(lead.next_action ?? '') || '—')}</td>
          <td>${due ? `<span class="${overdue ? 'admin-error' : ''}">${esc(shortDate(due))}${overdue ? ' · overdue' : ''}</span>` : '<span class="admin-muted">—</span>'}</td>
          <td>${value > 0 ? esc(money(value)) : '<span class="admin-muted">—</span>'}</td>
          <td>${esc(titleCase(String(lead.source ?? '') || 'Unknown'))}</td>
          <td>${lead.last_contact_at ? esc(dateTime(lead.last_contact_at)) : '<span class="admin-muted">—</span>'}</td>
          <td><button class="btn btn--secondary btn--small" type="button" data-pipeline-open="${esc(id)}">Open opportunity</button></td>
        </tr>`;
      })
      .join('')}</tbody></table></div>`;
    return;
  }
  const stages = pipelineData.stages?.length ? pipelineData.stages : PIPELINE_STAGE_FALLBACK;
  container.innerHTML = `<div class="admin-pipeline-board">${stages
    .map((stage) => {
      const stageLeads = leads.filter((lead) => String(lead.pipeline_stage ?? 'new') === stage.id);
      const value = stageLeads.reduce(
        (sum, lead) => sum + (Number(lead.estimated_value_cents ?? 0) || 0),
        0,
      );
      return `<section class="admin-pipeline-column" data-pipeline-column="${esc(stage.id)}">
        <header class="admin-pipeline-column__head"><h3>${esc(stage.label)}</h3><span class="admin-status">${stageLeads.length}</span>${value > 0 ? `<span class="admin-muted">${esc(money(value))}</span>` : ''}</header>
        <div class="admin-pipeline-column__cards">${stageLeads.length ? stageLeads.map(pipelineCardHtml).join('') : '<p class="admin-muted admin-pipeline-column__empty">No opportunities.</p>'}</div>
      </section>`;
    })
    .join('')}</div>`;
}

async function loadPipeline(): Promise<void> {
  const container = document.querySelector<HTMLElement>('[data-admin-pipeline]');
  if (!container) return;
  const params = new URLSearchParams();
  if (pipelineFilters.owner) params.set('owner', pipelineFilters.owner);
  if (pipelineFilters.followUp) params.set('followUp', pipelineFilters.followUp);
  if (pipelineFilters.q.trim()) params.set('q', pipelineFilters.q.trim());
  const data = await api<PipelinePayload>(`/api/admin/pipeline?${params.toString()}`);
  pipelineData = data;
  renderPipeline();
}

for (const button of document.querySelectorAll<HTMLButtonElement>('[data-pipeline-view-toggle]')) {
  button.addEventListener('click', () => {
    pipelineView = button.dataset.pipelineViewToggle === 'list' ? 'list' : 'board';
    try {
      window.localStorage.setItem('ss_admin_pipeline_view', pipelineView);
    } catch {}
    renderPipeline();
  });
}
document.querySelector<HTMLSelectElement>('[data-pipeline-filter-owner]')?.addEventListener('change', (event) => {
  pipelineFilters.owner = (event.target as HTMLSelectElement).value;
  void loadPipeline().catch((error) => setAppError(friendly(error)));
});
document.querySelector<HTMLSelectElement>('[data-pipeline-filter-followup]')?.addEventListener('change', (event) => {
  pipelineFilters.followUp = (event.target as HTMLSelectElement).value;
  void loadPipeline().catch((error) => setAppError(friendly(error)));
});
document.querySelector<HTMLInputElement>('[data-pipeline-search]')?.addEventListener('input', (event) => {
  pipelineFilters.q = (event.target as HTMLInputElement).value;
  if (pipelineSearchTimer) window.clearTimeout(pipelineSearchTimer);
  pipelineSearchTimer = window.setTimeout(() => {
    void loadPipeline().catch((error) => setAppError(friendly(error)));
  }, 250);
});
document.querySelector<HTMLButtonElement>('[data-pipeline-refresh]')?.addEventListener('click', () => {
  void loadPipeline().catch((error) => setAppError(friendly(error)));
});

let activePipelineLeadId = '';
let pipelineDrawerLoading = 0;

function pipelineDrawerElement(): HTMLDialogElement | null {
  return document.querySelector<HTMLDialogElement>('[data-pipeline-drawer]');
}

function closePipelineDrawer(): void {
  const drawer = pipelineDrawerElement();
  if (drawer?.open) drawer.close();
  activePipelineLeadId = '';
}

function pipelineDrawerHtml(data: Record<string, unknown>): string {
  const lead = asRecord(data.lead);
  const id = String(lead.id ?? '');
  const title = pipelineLeadTitle(lead);
  const stage = String(lead.pipeline_stage ?? 'new');
  const owner = String(lead.owner_admin_user_id ?? '');
  const nextAction = String(lead.next_action ?? '');
  const due = String(lead.follow_up_at ?? '').slice(0, 10);
  const value = Number(lead.estimated_value_cents ?? 0) || 0;
  const history = recordArray(data.history);
  const tasks = recordArray(data.tasks);
  const estimates = recordArray(data.estimates);
  const communications = recordArray(data.communications);
  const appointments = recordArray(data.appointments);
  const canWrite = data.canWrite === true || pipelineData?.canWrite === true;
  const customerId = String(lead.customer_id ?? '');
  const propertyAddress = String(lead.property_address ?? '');
  const customerName = String(lead.customer_name ?? '') || [lead.first_name, lead.last_name].filter(Boolean).join(' ');
  const lostReason = stage === 'lost' ? String(lead.lost_reason ?? '') : '';
  return `<div class="admin-pipeline-drawer__summary">
      <div>
        <h3>${esc(title)}</h3>
        <p class="admin-muted">${esc(String(lead.quote_reference ?? ''))} · ${esc(String(lead.service_label ?? 'Cleaning inquiry'))}${value > 0 ? ` · ${esc(money(value))}` : ''}</p>
        <p class="admin-muted">${esc(customerName || 'Unlinked inquiry')}${propertyAddress ? ` · ${esc(propertyAddress)}` : ''}</p>
        ${lostReason ? `<p class="admin-error">Lost reason: ${esc(lostReason)}</p>` : ''}
      </div>
      <div class="admin-actions">
        ${customerId ? `<button class="btn btn--primary btn--small" type="button" data-pipeline-drawer-customer="${esc(customerId)}">Open customer workspace</button>` : ''}
        <button class="btn btn--secondary btn--small" type="button" data-pipeline-drawer-estimate="${esc(id)}" data-pipeline-customer="${esc(customerId)}">Create estimate</button>
        <button class="btn btn--secondary btn--small" type="button" data-pipeline-drawer-booking="${esc(id)}" data-pipeline-customer="${esc(customerId)}">Convert to booking</button>
        <button class="btn btn--ghost btn--small" type="button" data-admin-action="lead-open" data-id="${esc(id)}">Open inquiry record</button>
      </div>
    </div>
    <div class="admin-pipeline-drawer__grid">
      <section class="admin-pipeline-drawer__section">
        <h4>Stage and ownership</h4>
        ${canWrite ? `<form class="admin-form admin-form--grid" data-pipeline-details-form="${esc(id)}" style="max-width:none">
          <label>Stage <select data-pipeline-stage-select="${esc(id)}" data-current-stage="${esc(stage)}" aria-label="Move stage">${pipelineStageOptionsHtml(stage)}</select></label>
          <label>Owner <select name="ownerAdminUserId"><option value="">Unassigned</option>${pipelineOwnerOptionsHtml(owner)}</select></label>
          <label class="admin-field--wide">Next action <input name="nextAction" maxlength="500" value="${esc(nextAction)}" /></label>
          <label>Follow-up date <input name="followUpAt" type="date" value="${esc(due)}" /></label>
          <label>Estimated value (USD) <input name="estimatedValue" type="number" min="0" step="0.01" value="${value > 0 ? esc((value / 100).toFixed(2)) : ''}" /></label>
          <div class="admin-field--wide admin-actions"><button class="btn btn--secondary btn--small" type="submit">Save follow-up</button><button class="btn btn--ghost btn--small" type="button" data-pipeline-log-contact="${esc(id)}">Log contact</button><button class="btn btn--ghost btn--small" type="button" data-pipeline-task="${esc(id)}" data-pipeline-customer="${esc(customerId)}" data-pipeline-title="${esc(title)}">Add task</button></div>
        </form>` : '<p class="admin-muted">Lead write permission is required to edit this opportunity.</p>'}
      </section>
      <section class="admin-pipeline-drawer__section">
        <h4>Linked work</h4>
        <p class="admin-muted"><strong>Estimates:</strong> ${estimates.length ? estimates.map((estimate) => `${esc(String(estimate.quote_reference ?? 'Estimate'))} (${esc(titleCase(String(estimate.status ?? '')))}, ${esc(money(Number(estimate.total_cents ?? 0)))})`).join(' · ') : 'None linked yet.'}</p>
        <p class="admin-muted"><strong>Appointments:</strong> ${appointments.length ? appointments.map((appointment) => `${esc(String(appointment.reference ?? 'Job'))} (${esc(titleCase(String(appointment.status ?? '')))})`).join(' · ') : 'No booking yet.'}</p>
        <p class="admin-muted"><strong>Tasks:</strong> ${tasks.length ? tasks.map((task) => `${esc(String(task.title ?? 'Task'))} (${esc(titleCase(String(task.status ?? 'open')))})`).join(' · ') : 'No linked tasks.'}</p>
      </section>
    </div>
    <section class="admin-pipeline-drawer__section">
      <h4>Contact history</h4>
      ${communications.length ? communications.map((comm) => `<div class="admin-record"><p><strong>${esc(titleCase(String(comm.channel ?? 'email')))} ${esc(String(comm.direction ?? 'outbound'))}</strong> · ${esc(titleCase(String(comm.status ?? '')))} · ${esc(dateTime(String(comm.created_at ?? '')))}</p>${comm.subject ? `<p class="admin-muted">${esc(String(comm.subject))}</p>` : ''}</div>`).join('') : '<p class="admin-muted">No communication records linked to this customer yet.</p>'}
    </section>
    <section class="admin-pipeline-drawer__section">
      <h4>Stage history</h4>
      ${history.length ? history.map((entry) => `<div class="admin-record"><p><strong>${esc(titleCase(String(entry.from_stage ?? 'new').replaceAll('_', ' ')))} → ${esc(titleCase(String(entry.to_stage ?? '').replaceAll('_', ' ')))}</strong> · ${esc(dateTime(String(entry.created_at ?? '')))}</p><p class="admin-muted">${esc(String(entry.changed_by_name ?? 'System'))}${entry.note ? ` · ${esc(String(entry.note))}` : ''}${entry.lost_reason ? ` · Lost: ${esc(String(entry.lost_reason))}` : ''}</p></div>`).join('') : '<p class="admin-muted">No stage history recorded.</p>'}
    </section>`;
}

async function openPipelineDrawer(leadId: string): Promise<void> {
  const drawer = pipelineDrawerElement();
  const body = drawer?.querySelector<HTMLElement>('[data-pipeline-drawer-body]');
  const titleEl = drawer?.querySelector<HTMLElement>('[data-pipeline-drawer-title]');
  if (!drawer || !body) return;
  activePipelineLeadId = leadId;
  const requestId = ++pipelineDrawerLoading;
  body.innerHTML = '<p class="admin-muted">Loading opportunity…</p>';
  if (!drawer.open) drawer.showModal();
  try {
    const data = await api<Record<string, unknown>>(`/api/admin/pipeline?id=${encodeURIComponent(leadId)}`);
    if (requestId !== pipelineDrawerLoading || activePipelineLeadId !== leadId) return;
    const lead = asRecord(data.lead);
    if (titleEl) titleEl.textContent = pipelineLeadTitle(lead);
    body.innerHTML = pipelineDrawerHtml(data);
  } catch (error) {
    body.innerHTML = `<p class="admin-error">${esc(friendly(error))}</p>`;
  }
}

document.addEventListener('click', (event) => {
  const target = event.target as HTMLElement;
  const opener = target.closest<HTMLElement>('[data-pipeline-open]');
  if (opener) {
    event.preventDefault();
    void openPipelineDrawer(opener.dataset.pipelineOpen ?? '').catch((error) => setAppError(friendly(error)));
    return;
  }
  if (target.closest('[data-pipeline-drawer-close]')) {
    closePipelineDrawer();
    return;
  }
  const customerButton = target.closest<HTMLElement>('[data-pipeline-drawer-customer]');
  if (customerButton) {
    const customerId = customerButton.dataset.pipelineDrawerCustomer ?? '';
    closePipelineDrawer();
    void (async () => {
      await loadView('customers');
      await openCustomer(customerId);
    })().catch((error) => setAppError(friendly(error)));
    return;
  }
  const estimateButton = target.closest<HTMLElement>('[data-pipeline-drawer-estimate]');
  if (estimateButton) {
    const customerId = estimateButton.dataset.pipelineCustomer ?? '';
    closePipelineDrawer();
    void (async () => {
      await loadView('quick-estimate');
      if (customerId) {
        const select = quickField<HTMLSelectElement>('customerId');
        if (select) {
          await ensureCustomerSelectOption(select, customerId);
          select.value = customerId;
          select.dispatchEvent(new Event('change', { bubbles: true }));
        }
      }
    })().catch((error) => setAppError(friendly(error)));
    return;
  }
  const bookingButton = target.closest<HTMLElement>('[data-pipeline-drawer-booking]');
  if (bookingButton) {
    const customerId = bookingButton.dataset.pipelineCustomer ?? '';
    closePipelineDrawer();
    void (async () => {
      if (!customerId) {
        await loadView('leads');
        setAppError('Link or convert this inquiry to a customer before creating a booking. The inquiry record remains available.');
        return;
      }
      await runCustomerQuickAction(customerId, 'booking');
    })().catch((error) => setAppError(friendly(error)));
  }
});

document.addEventListener('change', (event) => {
  const select = (event.target as HTMLElement).closest<HTMLSelectElement>('[data-pipeline-stage-select]');
  if (!select) return;
  const leadId = select.dataset.pipelineStageSelect ?? '';
  const stage = select.value;
  const previous = select.dataset.currentStage ?? '';
  if (!leadId || stage === previous) return;
  void (async () => {
    let lostReason = '';
    if (stage === 'lost') {
      const reason = await adminPrompt({
        title: 'Mark opportunity as lost',
        body: '<p>The lost reason is kept with the inquiry and visible in the pipeline.</p>',
        label: 'Lost reason',
        maxLength: 1000,
        confirmLabel: 'Mark lost',
        danger: true,
      });
      if (reason === null) {
        select.value = previous;
        return;
      }
      lostReason = reason.trim();
      if (!lostReason) {
        setAppError('A lost reason is required.');
        select.value = previous;
        return;
      }
    }
    try {
      await api('/api/admin/pipeline', {
        method: 'POST',
        body: JSON.stringify({ action: 'update_stage', leadId, stage, lostReason }),
      });
      await Promise.all([loadPipeline(), loadLeads().catch(() => undefined)]);
      if (activePipelineLeadId === leadId && pipelineDrawerElement()?.open) await openPipelineDrawer(leadId);
    } catch (error) {
      select.value = previous;
      setAppError(friendly(error));
    }
  })();
});

document.addEventListener('submit', (event) => {
  const form = (event.target as HTMLElement).closest<HTMLFormElement>('[data-pipeline-details-form]');
  if (!form) return;
  event.preventDefault();
  const leadId = form.dataset.pipelineDetailsForm ?? '';
  if (!leadId) return;
  const data = new FormData(form);
  const estimatedRaw = String(data.get('estimatedValue') ?? '').trim();
  const estimatedCents = estimatedRaw === '' ? null : Math.round(Number(estimatedRaw) * 100);
  if (estimatedCents !== null && (!Number.isFinite(estimatedCents) || estimatedCents < 0)) {
    setAppError('Enter a valid estimated value.');
    return;
  }
  void api('/api/admin/pipeline', {
    method: 'POST',
    body: JSON.stringify({
      action: 'update_details',
      leadId,
      ownerAdminUserId: String(data.get('ownerAdminUserId') ?? ''),
      nextAction: String(data.get('nextAction') ?? ''),
      followUpAt: String(data.get('followUpAt') ?? ''),
      estimatedValueCents: estimatedCents,
    }),
  })
    .then(async () => {
      await loadPipeline();
      if (activePipelineLeadId === leadId && pipelineDrawerElement()?.open) await openPipelineDrawer(leadId);
    })
    .catch((error) => setAppError(friendly(error)));
});

document.addEventListener('click', (event) => {
  const target = event.target as HTMLElement;
  const taskButton = target.closest<HTMLElement>('[data-pipeline-task]');
  if (taskButton) {
    event.preventDefault();
    const leadId = taskButton.dataset.pipelineTask ?? '';
    const customerId = taskButton.dataset.pipelineCustomer ?? '';
    const title = taskButton.dataset.pipelineTitle ?? 'Inquiry';
    void (async () => {
      const taskTitle = await adminPrompt({
        title: 'Create a pipeline task',
        body: `<p>Follow-up task linked to <strong>${esc(title)}</strong>.</p>`,
        label: 'Task title',
        maxLength: 200,
        confirmLabel: 'Create task',
        value: `Follow up with ${title}`,
      });
      const trimmed = (taskTitle ?? '').trim();
      if (!trimmed) return;
      try {
        await api('/api/admin/tasks', {
          method: 'POST',
          body: JSON.stringify({
            action: 'create',
            title: trimmed,
            leadId,
            category: 'sales',
            dueDate: centralTodayKey(),
            ...(customerId ? { customerId } : {}),
          }),
        });
        await Promise.all([loadPipeline(), loadSalesTasks().catch(() => undefined)]);
        if (activePipelineLeadId === leadId && pipelineDrawerElement()?.open) await openPipelineDrawer(leadId);
      } catch (error) {
        setAppError(friendly(error));
      }
    })();
    return;
  }
  const contactButton = target.closest<HTMLElement>('[data-pipeline-log-contact]');
  if (contactButton) {
    event.preventDefault();
    const leadId = contactButton.dataset.pipelineLogContact ?? '';
    void (async () => {
      const note = await adminPrompt({
        title: 'Log contact',
        body: '<p>Record that this customer was contacted. The note is kept in stage history.</p>',
        label: 'Contact note (optional)',
        maxLength: 2000,
        confirmLabel: 'Log contact',
      });
      if (note === null) return;
      try {
        await api('/api/admin/pipeline', {
          method: 'POST',
          body: JSON.stringify({ action: 'log_contact', leadId, note }),
        });
        await loadPipeline();
        if (activePipelineLeadId === leadId && pipelineDrawerElement()?.open) await openPipelineDrawer(leadId);
      } catch (error) {
        setAppError(friendly(error));
      }
    })();
  }
});

async function previewCustomerBenefit(customerId: string, code: string): Promise<void> {
  const target = document.querySelector<HTMLElement>('[data-customer-benefit-preview]');
  if (!target) return;
  target.innerHTML = '<p class="admin-muted">Loading benefit preview…</p>';
  try {
    const result = await api<{ preview: Record<string, unknown> }>(
      `/api/admin/entitlements?view=preview&customerId=${encodeURIComponent(customerId)}&code=${encodeURIComponent(code)}`,
    );
    const preview = result.preview;
    const plans = (preview.recurringPlans as Array<Record<string, unknown>>) ?? [];
    const appointments = (preview.appointments as Array<Record<string, unknown>>) ?? [];
    const invoices = (preview.invoices as Array<Record<string, unknown>>) ?? [];
    const warnings = (preview.warnings as string[]) ?? [];
    target.innerHTML = `<div class="admin-card" style="margin-top:1rem;background:var(--color-surface-alt);">
      <h4>${esc(preview.code)} preview — ${esc(preview.percent)}%</h4>
      ${warnings.map((warning) => `<p class="admin-error">${esc(warning)}</p>`).join('')}
      <h4>Recurring plans</h4>${plans.length ? plans.map((plan) => `<div class="admin-record">${esc(plan.frequency)} · ${esc(money(plan.currentPriceCents))} → ${esc(money(plan.discountedPriceCents))} per visit · ${esc(plan.futureAppointments)} future appointment(s)${plan.willApply ? '' : ' · already applied'}</div>`).join('') : '<p class="admin-muted">No active recurring plan.</p>'}
      <h4>Upcoming unpaid appointments</h4>${appointments.length ? appointments.map((appointment) => `<div class="admin-record">${esc(appointment.reference)} · ${esc(dateTime(appointment.startAt))} · ${esc(appointment.status)}</div>`).join('') : '<p class="admin-muted">No upcoming pending/confirmed appointments.</p>'}
      <h4>Issued invoices</h4>${invoices.length ? invoices.map((invoice) => `<div class="admin-record">${esc(invoice.number)} · ${esc(money(invoice.balanceCents))} balance · ${esc(invoice.action === 'apply' ? 'safe automatic discount' : invoice.action === 'excluded' ? 'historical / excluded' : 'manual adjustment required')}<p class="admin-muted">${esc(invoice.reason)}</p></div>`).join('') : '<p class="admin-muted">No appointment-linked invoices.</p>'}
      <p class="admin-muted">This preview does not modify records. Applying updates active plan prices and only safe open/unpaid invoices; other invoices require manual adjustment.</p>
      <button class="btn btn--primary btn--small" type="button" data-admin-action="benefit-apply" data-id="${esc(customerId)}" data-code="${esc(preview.code)}">Apply ${esc(preview.code)}</button>
    </div>`;
  } catch (error) {
    target.innerHTML = `<p class="admin-error">${esc(friendly(error))}</p>`;
  }
}

async function applyCustomerBenefit(customerId: string, code: string): Promise<void> {
  setAppError();
  setSuccess();
  try {
    const result = await api<{ appliedPlans: number; appliedInvoices: number }>('/api/admin/entitlements', {
      method: 'POST',
      body: JSON.stringify({ action: 'apply', customerId, code, previewToken: 'confirmed' }),
    });
    await openCustomer(customerId);
    setSuccess(`Benefit applied. ${result.appliedPlans} recurring plan(s) and ${result.appliedInvoices} invoice(s) updated.`);
  } catch (error) {
    setAppError(friendly(error));
  }
}

async function removeCustomerBenefit(customerId: string, entitlementId: string): Promise<void> {
  if (!(await adminConfirm({ title: 'Remove this persistent benefit?', body: '<p>Active recurring plans will return to their normal price. Issued invoices are not rewritten.</p>', confirmLabel: 'Remove benefit', danger: true }))) return;
  setAppError();
  setSuccess();
  try {
    const result = await api<{ removed: boolean; restoredPlans: number }>('/api/admin/entitlements', {
      method: 'POST',
      body: JSON.stringify({ action: 'remove', customerId, entitlementId }),
    });
    await openCustomer(customerId);
    setSuccess(`Benefit removed. ${result.restoredPlans} recurring plan(s) restored to normal pricing.`);
  } catch (error) {
    setAppError(friendly(error));
  }
}

let recurringSchedulingAvailable = true;
let recurringStatusFilter = 'active';

function recurringPlanTeamIds(raw: unknown): string[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return [...new Set(parsed.map((entry) => String(entry).trim()).filter(Boolean))];
  } catch {
    return [];
  }
}

function recurringReasonLabel(reason: string): string {
  const labels: Record<string, string> = {
    travel_unavailable: 'travel route could not be established',
    slot_unavailable: 'no available start time for the requested duration',
    fully_booked: 'fully booked',
    insufficient_resources: 'no qualified crew available',
    crew_unavailable: 'no qualified crew available',
    property_location_missing: 'property address could not be located',
    property_coordinates_missing: 'property map coordinates are missing',
    property_coordinates_invalid: 'property map coordinates are invalid or incomplete',
    property_address_incomplete: 'property address is incomplete for scheduling',
    property_address_changed: 'property address changed while it was being located',
    geocoder_unavailable: 'address lookup provider was unavailable',
    geocoder_invalid_response: 'address lookup returned invalid coordinates',
    geocoder_backoff: 'address lookup is waiting for its scheduled retry',
    past_start_unscheduled: 'start date is in the past without an occurrence - owner review required',
    past_cutoff: 'date is inside the booking cutoff',
    day_closed: 'day is closed',
    beyond_window: 'date is beyond the booking window',
    resource_unavailable: 'assigned resource is unavailable',
    assigned_crew_count: 'the selected crew count does not match the crew size',
    assigned_crew_unavailable: 'a selected crew member is not active and bookable for this branch',
    calendar_unavailable: 'Google Calendar is temporarily unavailable',
    calendar_auth_failed: 'Google Calendar authentication failed',
    calendar_write_pending: 'calendar write is pending a retry',
    calendar_update_pending: 'calendar update is pending a retry',
    calendar_write_failed: 'Google Calendar write failed',
    calendar_update_failed: 'Google Calendar update failed',
    calendar_event_missing: 'calendar event is missing',
    calendar_event_unverified: 'calendar event could not be verified',
  };
  return labels[reason] ?? titleCase(reason);
}

function recurringSyncDetail(value: unknown): string {
  return String(value ?? '')
    .split(';')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const separator = entry.indexOf(':');
      if (separator <= 0) return recurringReasonLabel(entry);
      const date = entry.slice(0, separator);
      const reason = entry.slice(separator + 1);
      return `${date}: ${recurringReasonLabel(reason)}`;
    })
    .join(' · ');
}

async function createRecurringPlan(form: HTMLFormElement): Promise<void> {
  const data = new FormData(form);
  const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]');
  if (submit) submit.disabled = true;
  setAppError();
  setSuccess();
  try {
    const result = await api<{
      planId?: string;
      scheduling?: string;
      sync?: { conflicts?: Array<{ date?: string; reason?: string }>; errors?: string[] };
    }>('/api/admin/operations', {
      method: 'POST',
      body: JSON.stringify({
        action: 'create_recurring',
        customerId: data.get('customerId'),
        propertyId: data.get('propertyId'),
        frequency: data.get('frequency'),
        startDate: data.get('startDate'),
        ongoingPrice: data.get('ongoingPrice'),
        window: data.get('window'),
        startTime: data.get('startTime'),
        durationMinutes:
          (Number(data.get('durationHours') ?? 0) || 0) * 60 + (Number(data.get('durationMinutesPart') ?? 0) || 0),
        firstDurationMinutes:
          (Number(data.get('firstDurationHours') ?? 0) || 0) * 60 + (Number(data.get('firstDurationMinutesPart') ?? 0) || 0) || undefined,
        crewSize: data.get('crewSize'),
      }),
    });
    await loadRecurring();
    if (result.scheduling === 'scheduled') {
      setSuccess('Recurring plan saved and scheduled.');
    } else if (result.scheduling === 'sync_pending') {
      setAppError(
        'Recurring plan saved. Calendar synchronization is pending; the plan already exists, so use Sync to retry and do not submit it again.',
      );
    } else {
      const affected = [
        ...(result.sync?.conflicts ?? []).map((conflict) => `${conflict.date ?? 'date'}: ${recurringReasonLabel(conflict.reason ?? '')}`),
        ...(result.sync?.errors ?? []).map((error) => recurringSyncDetail(error)),
      ].join(' · ');
      setAppError(
        `Recurring plan saved, but scheduling needs attention${affected ? ` — ${affected}` : ''}. The plan already exists; do not create it again. Use Sync to retry.`,
      );
    }
  } catch (error) {
    setAppError(friendly(error));
    await loadRecurring().catch(() => undefined);
  } finally {
    if (submit) submit.disabled = false;
  }
}

function renderRecurringPlans(
  plans: Array<Record<string, unknown>>,
  workerRuns: Array<Record<string, unknown>>,
  recurringEnabled: boolean,
  allPlans: Array<Record<string, unknown>> = plans,
  team: Array<Record<string, unknown>> = [],
): void {
  const notice = document.querySelector<HTMLElement>('[data-admin-recurring-notice]');
  const activeAttention = allPlans.filter(
    (plan) => String(plan.status) === 'active' && !['fully_scheduled', 'synced', 'deferred'].includes(String(plan.sync_status ?? '')),
  );
  const failedRuns = workerRuns.filter((run) => String(run.status) === 'failed');
  const latestFailed = failedRuns[0];
  let latestFailureCause = '';
  try {
    const details = JSON.parse(String(latestFailed?.detail_json ?? '[]')) as Array<Record<string, unknown>>;
    const reasons = new Set<string>();
    for (const detail of details) {
      for (const conflict of (detail.conflictDetails as Array<Record<string, unknown>>) ?? []) {
        if (String(conflict.reason ?? '') === 'auth_failed') reasons.add('Google Calendar authentication failed');
      }
      for (const error of (detail.errors as string[]) ?? []) {
        if (String(error).includes('auth_failed')) reasons.add('Google Calendar authentication failed');
      }
    }
    latestFailureCause = [...reasons].join('; ');
  } catch {
    latestFailureCause = '';
  }
  if (notice) {
    notice.innerHTML = !recurringEnabled
      ? '<p class="admin-error" role="status">Recurring scheduling is temporarily disabled in this deployment. Existing plans and appointments are unchanged. Ask the owner to enable recurring scheduling.</p>'
      : activeAttention.length
        ? `<div class="admin-warning"><strong>${activeAttention.length} active plan(s) need synchronization.</strong> ${latestFailureCause ? `${esc(latestFailureCause)} is the recorded cause. ` : ''}Retry the affected plan. If the latest retry also reports an authentication failure, recheck the Google Calendar binding in Branches &amp; Launch.</div>`
        : `<div class="admin-dispatch-good"><strong>All active recurring plans are fully scheduled.</strong> Earlier worker failures are preserved in the collapsible history below and are not shown as unresolved incidents.${latestFailed ? ' The most recent failure was resolved by a later successful retry or a fully scheduled plan.' : ''}</div>`;
  }
  const target = document.querySelector<HTMLElement>('[data-admin-recurring]');
  if (!target) return;
  const writable = can('job.write') && recurringEnabled;
  if (plans.length === 0) {
    renderEmpty(target, recurringStatusFilter === 'cancelled' ? 'No canceled plans match this view.' : 'No recurring plans match this view.');
    return;
  }
  target.innerHTML = `<div class="admin-plan-list">${plans.map((plan) => {
    const id = String(plan.id ?? '');
    const crew = [...new Set(String(plan.assigned_names ?? '').split(',').map((name) => name.trim()).filter(Boolean))];
    const duration = Number(plan.duration_minutes ?? 0);
    const addons = Array.isArray(plan.addons) ? (plan.addons as Array<Record<string, unknown>>) : [];
    const unresolvedTaxes = Array.isArray(plan.unresolved_taxes) ? (plan.unresolved_taxes as Array<Record<string, unknown>>) : [];
    const addonDuration = Number(plan.addon_duration_minutes ?? 0);
    const addonTotal = Number(plan.addon_total_cents ?? 0);
    const totalDuration = duration + addonDuration;
    const totalPriceCents = Number(
      plan.total_price_cents ?? (Number(plan.ongoing_price_cents) || 0) + addonTotal,
    );
    const crewSize = Number(plan.crew_size ?? 1) || 1;
    const totalLaborMinutes = totalDuration * crewSize;
    const syncStatus = String(plan.sync_status ?? 'pending');
    const syncLabel = ['fully_scheduled', 'synced'].includes(syncStatus)
      ? 'Fully scheduled'
      : syncStatus === 'deferred'
        ? 'Awaiting scheduling window'
        : ['failed', 'sync_failed'].includes(syncStatus)
          ? 'Needs attention'
          : syncStatus === 'partially_scheduled'
            ? 'Partially scheduled'
            : titleCase(syncStatus);
    const syncClass = ['fully_scheduled', 'synced', 'deferred'].includes(syncStatus) ? 'admin-status--success' : 'admin-status--danger';
    const startTime = String(plan.start_time ?? '');
    const hours = Math.floor(duration / 60);
    const minutes = duration % 60;
    const selectedTeamIds = new Set(recurringPlanTeamIds(plan.assigned_team_member_ids));
    const bookableTeam = team.filter(
      (member) =>
        String(member.status ?? '') === 'active' &&
        Number(member.is_bookable) === 1 &&
        Boolean(String(member.booking_resource_id ?? '').trim()) &&
        (!plan.branch_id ||
          !member.branch_id ||
          String(member.branch_id) === String(plan.branch_id)),
    );
    const staleAnchorWarning = String(plan.sync_error ?? '').includes('past_start_unscheduled');
    return `<article class="admin-plan-card">
      <header><div><h3>${esc([plan.first_name, plan.last_name].filter(Boolean).join(' ') || 'Customer')}</h3><p class="admin-muted">${esc([plan.line1, plan.city].filter(Boolean).join(', ') || 'Property not linked')} · ${esc(titleCase(String(plan.frequency ?? '')))} ${esc(titleCase(String(plan.service_code ?? 'residential cleaning').replaceAll('_', ' ').replaceAll('-', ' ')))}</p></div><span class="admin-status">${esc(titleCase(String(plan.status ?? '')))}</span></header>
      <div class="admin-plan-grid">
        <div><span class="admin-plan-grid__label">Assigned crew</span><strong>${esc(crew.length ? crew.join(', ') : 'Unassigned')}</strong><span class="admin-muted">${crewSize} cleaner${crewSize === 1 ? '' : 's'}</span></div>
        <div><span class="admin-plan-grid__label">Expected time on site</span><strong>${esc(durationLabel(totalDuration))}</strong><span class="admin-muted">${addonDuration > 0 ? `${esc(durationLabel(duration))} cleaning + ${esc(durationLabel(addonDuration))} add-ons` : 'Per visit'}</span></div>
        <div><span class="admin-plan-grid__label">Total labor hours</span><strong>${esc(durationLabel(totalLaborMinutes))}</strong><span class="admin-muted">${crewSize === 1 ? 'One cleaner' : `${crewSize} cleaners`}</span></div>
        <div><span class="admin-plan-grid__label">Next appointment</span><strong>${esc(plan.next_visit_date ? dateTime(plan.next_visit_date) : 'Not scheduled')}</strong><span class="admin-muted">${esc(plan.window ? `${titleCase(String(plan.window))}${startTime ? ` · ${startTime}` : ''}` : 'No window')} · Start ${esc(plan.start_date ? dateTime(plan.start_date) : 'not set')}${plan.next_deferred_date ? ` · Deferred outside window ${esc(dateTime(plan.next_deferred_date))}` : ''}</span></div>
        <div><span class="admin-plan-grid__label">Scheduling status</span><strong>${esc(syncLabel)}</strong><span class="admin-muted">${esc(plan.sync_error ? recurringSyncDetail(plan.sync_error) : 'No scheduling issues recorded')}</span></div>
        <div><span class="admin-plan-grid__label">Calendar synchronization</span><strong><span class="admin-status ${syncClass}">${esc(syncLabel)}</span></strong><span class="admin-muted">${esc(plan.updated_at ? dateTime(plan.updated_at) : '')}</span></div>
      </div>
      <p class="admin-muted">Price per visit: <strong>${esc(money(totalPriceCents))}</strong>${addonTotal > 0 ? ` (${esc(money(plan.ongoing_price_cents))} cleaning + ${esc(money(addonTotal))} add-ons)` : ''}</p>
      ${addons.length > 0 ? `<div class="admin-plan-addons"><p class="admin-muted"><strong>Recurring add-ons</strong></p>${addons.map((addon) => `<div class="admin-record"><p><strong>${esc(String(addon.name ?? 'Add-on'))}</strong> ${Number(addon.quantity ?? 1) > 1 ? `x${esc(String(addon.quantity))}` : ''} · ${esc(money(Number(addon.unit_price_cents) || 0))} each · ${esc(durationLabel(Number(addon.duration_minutes) || 0))} · Tax: ${esc(titleCase(String(addon.tax_treatment ?? 'unresolved').replaceAll('_', ' ')))}</p>${writable ? `<div class="admin-actions">${String(addon.tax_treatment ?? 'unresolved') === 'unresolved' ? `<select data-recurring-addon-tax-select="${esc(String(addon.id ?? ''))}"><option value="">Choose tax treatment</option><option value="taxable">Taxable</option><option value="exempt">Exempt</option></select><button class="btn btn--secondary btn--small" type="button" data-admin-action="recurring-addon-tax" data-id="${esc(String(addon.id ?? ''))}">Set tax treatment</button>` : ''}<button class="btn btn--ghost btn--small" type="button" data-admin-action="recurring-addon-remove" data-id="${esc(String(addon.id ?? ''))}" data-plan-id="${esc(id)}">Remove add-on</button></div>` : ''}</div>`).join('')}</div>` : ''}
      ${unresolvedTaxes.length > 0 ? `<div class="admin-warning" data-recurring-unresolved-tax="${esc(id)}"><strong>${unresolvedTaxes.length} visit(s) need add-on tax treatment resolved before invoicing or collection.</strong>${unresolvedTaxes.map((visit) => {
        const visitAddons = Array.isArray(visit.addons) ? (visit.addons as Array<Record<string, unknown>>) : [];
        return visitAddons.map((addon) => `<div class="admin-record" data-recurring-tax-row data-appointment-id="${esc(String(visit.appointmentId ?? ''))}" data-addon-id="${esc(String(addon.id ?? ''))}"><p><strong>${esc(String(visit.reference ?? visit.appointmentId ?? 'Recurring visit'))}</strong> &#183; ${esc(String(visit.startAt ?? '').slice(0, 10))} &#183; ${esc(String(addon.name ?? 'Add-on'))} &#183; Tax: Unresolved</p>${writable ? `<div class="admin-actions"><select data-recurring-visit-tax><option value="">Choose tax treatment</option><option value="taxable">Taxable</option><option value="exempt">Exempt</option></select><button class="btn btn--secondary btn--small" type="button" data-admin-action="recurring-resolve-tax" data-appointment-id="${esc(String(visit.appointmentId ?? ''))}" data-addon-id="${esc(String(addon.id ?? ''))}">Resolve visit tax treatment</button></div>` : ''}</div>`).join('');
      }).join('')}</div>` : ''}
      ${writable ? `<details class="admin-plan-card__controls"><summary>Edit schedule &amp; recurring pricing</summary>
        <div class="admin-form admin-form--grid">
          ${staleAnchorWarning ? `<div class="admin-warning admin-field--wide" role="note"><strong>Start date needs review.</strong> The saved start date ${esc(String(plan.start_date ?? '').slice(0, 10))} is in the past and no visit was scheduled for it. Choose the next intended future service date below and save. Earlier visits, invoices and payments are preserved.</div>` : ''}
          <label>Frequency <select data-recurring-frequency="${esc(id)}">${['weekly', 'biweekly', 'monthly'].map((frequency) => `<option value="${frequency}"${plan.frequency === frequency ? ' selected' : ''}>${esc(titleCase(frequency))}</option>`).join('')}</select></label>
          <label>Base cleaning price per visit (USD) <input type="number" min="0" step="0.01" value="${esc((Number(plan.ongoing_price_cents) / 100).toFixed(2))}" data-recurring-price="${esc(id)}" /></label>
          <label>Window <select data-recurring-window="${esc(id)}"><option value="">Not scheduled</option><option value="morning"${plan.window === 'morning' ? ' selected' : ''}>Morning</option><option value="afternoon"${plan.window === 'afternoon' ? ' selected' : ''}>Afternoon</option></select></label>
          <label>Start time <input type="time" step="900" min="07:00" max="14:30" value="${esc(startTime)}" data-recurring-start="${esc(id)}" /></label>
          <label>Start date (next intended visit) <input type="date" value="${esc(String(plan.start_date ?? '').slice(0, 10))}" data-recurring-start-date="${esc(id)}" /><span class="admin-muted">An explicit future date establishes the next recurring visit. Saving never changes historical visits, invoices or payments.</span></label>
          <fieldset class="admin-duration-fieldset"><legend>Ongoing duration</legend><label>Hours <input type="number" min="0" max="10" step="1" value="${esc(hours)}" data-recurring-hours="${esc(id)}" /></label><label>Minutes <select data-recurring-minutes="${esc(id)}">${[0, 15, 30, 45].map((value) => `<option value="${value}"${value === minutes ? ' selected' : ''}>${value}</option>`).join('')}</select></label></fieldset>
          <label>Crew size <select data-recurring-crew="${esc(id)}"><option value="1"${crewSize === 1 ? ' selected' : ''}>One cleaner</option><option value="2"${crewSize === 2 ? ' selected' : ''}>Two cleaners</option></select></label>
          <fieldset class="admin-duration-fieldset admin-field--wide"><legend>Assigned crew (optional)</legend>${bookableTeam.length ? bookableTeam.map((member) => {
            const memberId = String(member.id ?? '');
            return `<label><input type="checkbox" value="${esc(memberId)}" data-recurring-team-member="${esc(id)}"${selectedTeamIds.has(memberId) ? ' checked' : ''} /> ${esc(String(member.display_name || 'Crew member'))}</label>`;
          }).join('') : '<span class="admin-muted">No active bookable crew members were returned for this branch.</span>'}<span class="admin-muted admin-field--wide">Leave every crew member unchecked to auto-assign from the bookable roster. When you select crew, choose exactly ${crewSize} member${crewSize === 1 ? '' : 's'} to match the crew size.</span></fieldset>
          <label>Plan status <select data-recurring-status="${esc(id)}">${['active', 'paused', 'cancelled', 'completed'].map((status) => `<option value="${status}"${status === plan.status ? ' selected' : ''}>${esc(titleCase(status))}</option>`).join('')}</select></label>
          <div class="admin-field--wide admin-actions"><button class="btn btn--secondary btn--small" type="button" data-admin-action="recurring-save" data-id="${esc(id)}">Save schedule</button></div>
        </div>
      </details>
      <details class="admin-plan-card__controls"><summary>Add recurring item</summary>
        <form class="admin-form admin-form--grid" data-recurring-addon-form="${esc(id)}">
          <label>Item name <input name="addonName" placeholder="Vehicle Interior Refresh" required /></label>
          <label>Service code (optional) <input name="addonServiceCode" placeholder="vehicle-interior-refresh" /></label>
          <label>Quantity <input name="addonQuantity" type="number" min="1" max="20" step="1" value="1" required /></label>
          <label>Price per item (USD) <input name="addonPrice" type="number" min="0" step="0.01" required /></label>
          <label>Duration per item (minutes) <input name="addonDuration" type="number" min="0" max="600" step="5" value="0" required /></label>
          <label>Tax treatment <select name="addonTaxTreatment"><option value="unresolved">Unresolved - confirm separately</option><option value="taxable">Taxable</option><option value="exempt">Exempt</option></select></label>
          <div class="admin-field--wide admin-actions"><button class="btn btn--secondary btn--small" type="button" data-admin-action="recurring-addon-add" data-id="${esc(id)}">Add recurring item</button></div>
          <p class="admin-field--wide admin-muted">Saving does not recalculate historical invoices or silently change signed prices. Future scheduling includes add-on duration. Removing an add-on preserves its history and affects future visits only.</p>
        </form>
      </details>` : `<dl class="admin-definition"><dt>Window</dt><dd>${esc(plan.window ? `${titleCase(String(plan.window))}${startTime ? ` · ${startTime}` : ''}` : 'Not scheduled')}</dd><dt>Plan status</dt><dd>${esc(titleCase(String(plan.status ?? '')))}</dd></dl>`}
      <div class="admin-actions admin-plan-card__actions">
        <button class="btn btn--ghost btn--small" type="button" data-admin-action="recurring-occurrences" data-id="${esc(id)}">View schedule</button>
        ${writable ? `<button class="btn btn--ghost btn--small" type="button" data-admin-action="recurring-sync" data-id="${esc(id)}">Retry sync</button>` : ''}
        <button class="btn btn--ghost btn--small" type="button" data-admin-action="customer-open" data-id="${esc(plan.customer_id)}">Customer</button>
      </div>
    </article>`;
  }).join('')}</div>`;
}

async function loadRecurring(): Promise<void> {
  const data = await api<{
    recurring?: Array<Record<string, unknown>>;
    team?: Array<Record<string, unknown>>;
    recurringEnabled?: boolean;
    workerRuns?: Array<Record<string, unknown>>;
  }>('/api/admin/operations?view=recurring');
  const recurringEnabled = data.recurringEnabled !== false;
  recurringSchedulingAvailable = recurringEnabled;
  const notice = document.querySelector<HTMLElement>('[data-admin-recurring-notice]');
  if (notice) {
    notice.innerHTML = recurringEnabled
      ? ''
      : '<p class="admin-error" role="status">Recurring scheduling is temporarily disabled in this deployment. Existing plans and appointments are unchanged. Ask the owner to enable recurring scheduling.</p>';
  }
  const createForm = document.querySelector<HTMLFormElement>('[data-admin-recurring-create]');
  if (createForm) createForm.hidden = !recurringEnabled;
  const plans = (data.recurring ?? []).filter((plan) => {
    const status = String(plan.status ?? '');
    if (recurringStatusFilter === 'all') return true;
    if (recurringStatusFilter === 'active-only') return status === 'active';
    if (recurringStatusFilter === 'paused') return status === 'paused';
    if (recurringStatusFilter === 'cancelled') return status === 'cancelled';
    return status === 'active' || status === 'paused';
  });
  renderRecurringPlans(
    plans,
    data.workerRuns ?? [],
    recurringEnabled,
    data.recurring ?? [],
    data.team ?? [],
  );
  const writable = can('job.write') && recurringEnabled;
  const runsTarget = document.querySelector<HTMLElement>('[data-admin-recurring-runs]');
  if (runsTarget) {
    const runs = data.workerRuns ?? [];
    renderTable(runsTarget, ['Date', 'Status', 'Plans', 'Synced', 'Errors', 'Cause', 'Plan detail'], runs.map((run) => {
      let details: Array<Record<string, unknown>> = [];
      try { details = JSON.parse(String(run.detail_json ?? '[]')) as Array<Record<string, unknown>>; } catch { details = []; }
      const reasons = new Map<string, string>();
      const failedPlans = details
        .filter((detail) => String(detail.planId ?? '').trim())
        .filter((detail) => {
          const errors = (detail.errors as string[]) ?? [];
          const conflicts = (detail.conflictDetails as Array<Record<string, unknown>>) ?? [];
          return errors.length > 0 || conflicts.length > 0 || ['failed', 'exception', 'sync_failed', 'conflict'].includes(String(detail.status ?? ''));
        })
        .slice(0, 12);
      for (const detail of details) {
        for (const conflict of (detail.conflictDetails as Array<Record<string, unknown>>) ?? []) {
          const reason = String(conflict.reason ?? 'unknown');
          reasons.set(reason, recurringReasonLabel(reason));
        }
        for (const error of (detail.errors as string[]) ?? []) {
          const reason = error.split(':').pop() ?? error;
          reasons.set(reason, recurringReasonLabel(reason));
        }
      }
      const cause = reasons.size ? [...reasons.values()].join('; ') : (String(run.status) === 'completed' ? 'No failure' : 'Unclassified');
      const planDetail = failedPlans.length
        ? `<details class="admin-detail-toggle"><summary>${failedPlans.length} failed plan(s)</summary><ul class="admin-result-list">${failedPlans.map((detail) => {
            const planId = String(detail.planId);
            const errors = ((detail.errors as string[]) ?? []).map((error) => recurringReasonLabel(String(error).split(':').pop() ?? String(error)));
            const conflicts = ((detail.conflictDetails as Array<Record<string, unknown>>) ?? []).map((conflict) => recurringReasonLabel(String(conflict.reason ?? 'unknown')));
            const labels = [...new Set([...errors, ...conflicts])];
            return `<li><strong>${esc(planId)}</strong> ${esc(labels.join('; ') || 'failed')}${writable ? ` <button class="btn btn--ghost btn--small" type="button" data-admin-action="recurring-sync" data-id="${esc(planId)}">Retry sync</button>` : ''}</li>`;
          }).join('')}</ul></details>`
        : '<span class="admin-muted">No plan-level failure recorded.</span>';
      return [esc(run.run_key), esc(titleCase(run.status)), esc(run.plans_scanned ?? 0), esc(run.plans_synced ?? 0), esc(run.errors ?? 0), esc(cause), planDetail];
    }), 'No recurring worker runs recorded.');
  }
  await loadCustomerOptions();
}

async function loadRecurringOccurrences(planId: string): Promise<void> {
  const data = await api<{ occurrences?: Array<Record<string, unknown>> }>(
    `/api/admin/operations?view=occurrences&planId=${encodeURIComponent(planId)}`,
  );
  const target = document.querySelector<HTMLElement>('[data-admin-recurring-occurrences]');
  if (!target) return;
  renderTable(
    target,
    ['Date', 'Status', 'Appointment', 'Sync note', 'Actions'],
    (data.occurrences ?? []).map((occurrence) => [
      esc(dateTime(occurrence.occurrence_date)),
      esc(titleCase(occurrence.status)),
      esc(occurrence.appointment_reference || '—'),
      esc(occurrence.sync_error || occurrence.appointment_status || '—'),
      recurringSchedulingAvailable && can('job.write')
        ? `<div class="admin-actions"><button class="btn btn--ghost btn--small" type="button" data-admin-action="recurring-occurrence-skip" data-plan="${esc(
            planId,
          )}" data-id="${esc(occurrence.id)}">Skip</button><input class="input" type="date" value="${esc(
            occurrence.occurrence_date,
          )}" data-occurrence-date /><input class="input" type="time" step="900" min="07:00" max="14:30" value="${esc(
            occurrence.start_at ? new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Chicago', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(String(occurrence.start_at))) : '08:00',
          )}" data-occurrence-time /><button class="btn btn--ghost btn--small" type="button" data-admin-action="recurring-occurrence-reschedule" data-plan="${esc(
            planId,
          )}" data-id="${esc(occurrence.id)}">Reschedule</button></div>`
        : '<span class="admin-muted">View only while recurring scheduling is disabled.</span>',
    ]),
    'No occurrences found for this plan.',
  );
}

async function loadPropertiesFor(customerId: string): Promise<void> {
  const select = document.querySelector<HTMLSelectElement>('[data-admin-property-options]');
  if (!select) return;
  select.innerHTML = '<option value="">Choose a property</option>';
  if (!customerId) return;
  const detail = await api<Record<string, unknown>>(`/api/admin/customers?id=${encodeURIComponent(customerId)}`);
  for (const property of (detail.properties as Array<Record<string, unknown>>) ?? []) {
    select.insertAdjacentHTML('beforeend', `<option value="${esc(property.id)}">${esc([property.label, property.line1, property.city].filter(Boolean).join(' — '))}</option>`);
  }
}

interface ManualQuoteView {
  engine: string;
  status: string;
  totalCents: number | null;
  range: { low: number; high: number } | null;
  laborHours: number | null;
  durationMinutes: number | null;
  cleaningSubtotalCents: number | null;
  extrasSubtotalCents: number | null;
  discountAmountCents: number | null;
  discountLabel: string | null;
  travelAdjustmentCents: number | null;
  ongoingPerVisitCents: number | null;
  ongoingFrequency: string | null;
  tier: string | null;
  pricingVersion: string;
  serviceCode: string;
  message: string | null;
  travel: { oneWayMiles: number | null; durationMinutes: number | null; verified: boolean; method: string };
  fields: Record<string, string>;
  documentsRequired: Array<{ title: string; stage: string }>;
  breakdown: {
    basePrice: number;
    extrasSubtotal: number;
    travelAdjustment: number;
    discount: { label: string; amount: number } | null;
    globalFactor: number;
    globalAdjustment: number;
    roundingAdjustment: number;
    totalLaborHours: number;
  } | null;
}

interface ManualAvailabilityView {
  ok: boolean;
  reason?: string;
  date: string;
  durationMinutes: number;
  crewSize: number;
  slots: Array<{ start: string; end: string; label: string; resourceIds: string[] }>;
  staff: Array<{ id: string; name: string; resourceId: string; isSolo: boolean; isLead: boolean }>;
}

interface ManualCreatedView {
  requestId: string;
  reference: string;
  quote: ManualQuoteView;
}

let manualContext: { customer: Record<string, unknown>; properties: Array<Record<string, unknown>> } | null = null;
let manualContextRequestSeq = 0;
let manualQuote: ManualQuoteView | null = null;
let manualAvailabilityResult: ManualAvailabilityView | null = null;
let manualCreated: ManualCreatedView | null = null;
let manualSaving = false;

function manualForm(): HTMLFormElement | null {
  return document.querySelector<HTMLFormElement>('[data-manual-booking-form]');
}

function manualField<T extends HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(name: string): T | null {
  return manualForm()?.querySelector<T>(`[name="${name}"]`) ?? null;
}

function manualNumber(name: string): number | undefined {
  const value = manualField<HTMLInputElement>(name)?.value ?? '';
  if (value.trim() === '') return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function manualChecked(name: string): boolean {
  return manualField<HTMLInputElement>(name)?.checked === true;
}

function localToday(offsetDays = 0): string {
  const date = new Date(Date.now() + offsetDays * 86_400_000);
  return new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

function renderManualOptionLists(): void {
  const addonList = document.querySelector<HTMLElement>('[data-manual-addon-list]');
  if (addonList && addonList.childElementCount === 0) {
    addonList.innerHTML = extrasMarkup(
      pricing.addons.items as unknown as Array<Record<string, unknown>>,
      'data-manual-addon',
    );
    addonList.addEventListener('change', () => updateExtrasSummary('manual'));
    updateExtrasSummary('manual');
  }
  const bundleList = document.querySelector<HTMLElement>('[data-manual-bundle-list]');
  if (bundleList && bundleList.childElementCount === 0) {
    const enabled = pricing.promotions.addonBundles.filter((bundle) => bundle.enabled);
    bundleList.innerHTML = enabled.length
      ? enabled
          .map(
            (bundle) =>
              `<label><input type="checkbox" data-manual-bundle value="${esc(bundle.id)}" data-bundle-required="${esc(
                bundle.requiredAddonIds.join(','),
              )}" /> ${esc(bundle.label)} <span class="admin-muted">(selecting this checks the required extras)</span></label>`,
          )
          .join('')
      : '<p class="admin-muted">No add-on bundles are enabled.</p>';
  }
}

function syncManualEngine(): void {
  const engine = manualField<HTMLSelectElement>('engine')?.value ?? 'residential';
  const residential = document.querySelector<HTMLElement>('[data-manual-residential]');
  const facility = document.querySelector<HTMLElement>('[data-manual-facility]');
  const service = manualField<HTMLSelectElement>('serviceType');
  const extras = document.querySelector<HTMLElement>('[data-manual-extras]');
  const isFacility = engine === 'commercial' || engine === 'church';
  if (residential) residential.hidden = isFacility;
  if (facility) facility.hidden = !isFacility;
  if (extras) extras.hidden = isFacility;
  if (service) {
    service.closest('label')?.toggleAttribute('hidden', isFacility || engine === 'str');
    if (engine === 'str') service.value = 'str_turnover';
  }
  manualQuote = null;
  manualAvailabilityResult = null;
  manualCreated = null;
  const quoteBox = document.querySelector<HTMLElement>('[data-manual-quote-result]');
  if (quoteBox) quoteBox.innerHTML = '';
  const resultBox = document.querySelector<HTMLElement>('[data-manual-booking-result]');
  if (resultBox) resultBox.innerHTML = '';
  renderManualSlots();
  syncManualAppointmentMode();
}

function manualAppointmentType(): 'scheduled' | 'completed' {
  return manualField<HTMLSelectElement>('appointmentType')?.value === 'completed' ? 'completed' : 'scheduled';
}

function syncManualPricingFields(): void {
  const method = manualField<HTMLSelectElement>('pricingMethod')?.value === 'custom' ? 'custom' : 'estimated';
  const discountType = manualField<HTMLSelectElement>('discountType')?.value ?? 'none';
  const customWrap = document.querySelector<HTMLElement>('[data-manual-custom-price-wrap]');
  const discountWrap = document.querySelector<HTMLElement>('[data-manual-discount-value-wrap]');
  const reasonWrap = document.querySelector<HTMLElement>('[data-manual-discount-reason-wrap]');
  if (customWrap) customWrap.hidden = method !== 'custom';
  if (discountWrap) discountWrap.hidden = discountType === 'none';
  if (reasonWrap) reasonWrap.hidden = discountType === 'none';
  updateManualPricingSummary();
}

function manualPricingSummary(): { baseCents: number; discountCents: number; totalCents: number } | null {
  const method = manualField<HTMLSelectElement>('pricingMethod')?.value === 'custom' ? 'custom' : 'estimated';
  if (method === 'estimated') {
    if (!manualQuote || manualQuote.status !== 'priced' || manualQuote.totalCents === null) return null;
    const discountCents = manualQuote.discountAmountCents ?? 0;
    return {
      baseCents: manualQuote.totalCents + discountCents,
      discountCents,
      totalCents: manualQuote.totalCents,
    };
  }
  let baseCents = Math.round(Number(manualField<HTMLInputElement>('customPrice')?.value ?? 0) * 100);
  if (!Number.isFinite(baseCents) || baseCents <= 0) baseCents = 0;
  const discountType = manualField<HTMLSelectElement>('discountType')?.value ?? 'none';
  const discountValue = Number(manualField<HTMLInputElement>('discountValue')?.value ?? 0);
  let discountCents = 0;
  if (discountType === 'percent' && Number.isFinite(discountValue)) {
    discountCents = Math.round((baseCents * Math.min(100, Math.max(0, discountValue))) / 100);
  } else if (discountType === 'fixed' && Number.isFinite(discountValue)) {
    discountCents = Math.round(Math.max(0, discountValue) * 100);
  }
  discountCents = Math.min(discountCents, baseCents);
  return { baseCents, discountCents, totalCents: baseCents - discountCents };
}

function updateManualPricingSummary(): void {
  const target = document.querySelector<HTMLElement>('[data-manual-pricing-summary]');
  if (!target) return;
  const summary = manualPricingSummary();
  if (!summary || summary.baseCents <= 0) {
    target.textContent = 'Generate a priced estimate or enter a custom agreed price to see the final amount.';
    return;
  }
  const discountText = summary.discountCents > 0 ? ` · Discount −${money(summary.discountCents)}` : '';
  target.textContent = `Pricing method: ${manualField<HTMLSelectElement>('pricingMethod')?.value === 'custom' ? 'custom agreed price' : 'calculated estimator price'} · Base ${money(summary.baseCents)}${discountText} · Final service amount ${money(summary.totalCents)} before separately applicable tax.`;
}

async function loadManualCompletedCrew(): Promise<void> {
  const target = document.querySelector<HTMLElement>('[data-manual-staff]');
  if (!target || manualAppointmentType() !== 'completed') return;
  target.innerHTML = '<p class="admin-muted">Loading team members…</p>';
  try {
    const data = await api<{ team?: Array<Record<string, unknown>> }>('/api/admin/operations?view=team');
    const members = (data.team ?? []).filter((member) => String(member.status ?? '') === 'active');
    target.innerHTML = members.length
      ? `<p class="admin-muted">Actual cleaners who performed the completed service (required)</p><div class="admin-form admin-form--grid">${members
          .map(
            (member) =>
              `<label><input type="checkbox" data-manual-completed-crew value="${esc(String(member.id))}" /> ${esc(String(member.display_name ?? member.name ?? member.id))}</label>`,
          )
          .join('')}</div>`
      : '<p class="admin-error">No active team members are available. Add the actual cleaners before recording a completed service.</p>';
  } catch (error) {
    target.innerHTML = `<p class="admin-error">${esc(friendly(error))}</p>`;
  }
}

async function loadManualAgreements(customerId: string): Promise<void> {
  const select = manualField<HTMLSelectElement>('signingRequestId');
  if (!select) return;
  select.innerHTML = '<option value="">No agreement link</option>';
  if (!customerId) return;
  try {
    const data = await api<{ requests?: Array<Record<string, unknown>> }>(
      `/api/admin/documents?view=requests&customerId=${encodeURIComponent(customerId)}`,
    );
    if ((manualField<HTMLSelectElement>('customerId')?.value ?? '') !== customerId) return;
    const signed = (data.requests ?? []).filter(
      (request) => String(request.status) === 'signed' || Boolean(request.executed_at),
    );
    for (const request of signed) {
      select.insertAdjacentHTML(
        'beforeend',
        `<option value="${esc(String(request.id))}">${esc(String(request.packet_name ?? request.bundle_code ?? 'Signed agreement'))} — ${esc(dateTime(request.executed_at || request.updated_at))}</option>`,
      );
    }
  } catch {
    // Agreement linking is optional; the completed job can still be saved.
  }
}

function syncManualAppointmentMode(): void {
  const completed = manualAppointmentType() === 'completed';
  const scheduleDateWrap = document.querySelector<HTMLElement>('[data-manual-schedule-date-wrap]');
  const completedDateWrap = document.querySelector<HTMLElement>('[data-manual-completed-date-wrap]');
  const completedAgreementWrap = document.querySelector<HTMLElement>('[data-manual-completed-agreement-wrap]');
  const scheduledPricing = document.querySelector<HTMLElement>('[data-manual-scheduled-pricing]');
  const quoteBox = document.querySelector<HTMLElement>('[data-manual-quote-result]');
  const slotWrap = document.querySelector<HTMLElement>('[data-manual-slot-wrap]');
  const scheduledActions = document.querySelector<HTMLElement>('[data-manual-scheduled-actions]');
  const completedActions = document.querySelector<HTMLElement>('[data-manual-completed-actions]');
  const crewSizeWrap = document.querySelector<HTMLElement>('[data-manual-crew-size-wrap]');
  if (scheduleDateWrap) scheduleDateWrap.hidden = completed;
  if (completedDateWrap) completedDateWrap.hidden = !completed;
  if (completedAgreementWrap) completedAgreementWrap.hidden = !completed;
  if (scheduledPricing) scheduledPricing.hidden = completed;
  if (quoteBox) quoteBox.hidden = completed;
  if (slotWrap) slotWrap.hidden = completed;
  if (scheduledActions) scheduledActions.hidden = completed;
  if (completedActions) completedActions.hidden = !completed;
  if (crewSizeWrap) crewSizeWrap.hidden = completed;
  const dateField = manualField<HTMLInputElement>('date');
  if (dateField) dateField.required = !completed;
  const completedDate = manualField<HTMLInputElement>('completedDate');
  if (completedDate) {
    completedDate.required = completed;
    if (completed && !completedDate.value) completedDate.value = localToday(0);
  }
  if (completed) {
    const method = manualField<HTMLSelectElement>('pricingMethod');
    if (method && method.value !== 'custom') method.value = 'custom';
    const price = manualField<HTMLInputElement>('customPrice');
    if (price && !price.value) price.required = true;
    void loadManualCompletedCrew();
  }
  syncManualPricingFields();
}


function populateManualProperties(): void {
  const select = manualField<HTMLSelectElement>('propertyId');
  if (!select) return;
  const properties = manualContext?.properties ?? [];
  select.innerHTML = properties.length
    ? `<option value="">Choose a property</option>${properties
        .map(
          (property) =>
            `<option value="${esc(property.id)}">${esc(
              [property.label, property.line1, property.city].filter(Boolean).join(' — '),
            )}</option>`,
        )
        .join('')}`
    : '<option value="">No active property for this customer</option>';
}

function applyManualProperty(): void {
  const propertyId = manualField<HTMLSelectElement>('propertyId')?.value ?? '';
  const property = manualContext?.properties.find((entry) => entry.id === propertyId);
  if (!property) return;
  const type = manualField<HTMLSelectElement>('propertyType');
  if (type && property.property_type) type.value = String(property.property_type);
  const values: Record<string, unknown> = {
    squareFeet: property.square_feet,
    bedrooms: property.bedrooms,
    fullBaths: property.full_baths,
    halfBaths: property.half_baths,
    beds: property.beds,
  };
  for (const [name, value] of Object.entries(values)) {
    const field = manualField<HTMLInputElement>(name);
    if (field) field.value = value === null || value === undefined ? '' : String(value);
  }
  const pets = manualField<HTMLSelectElement>('pets');
  if (pets && property.pets) pets.value = String(property.pets);
  const facilityType = manualField<HTMLSelectElement>('facilityType');
  if (facilityType && manualField<HTMLSelectElement>('engine')?.value === 'church') facilityType.value = 'church';
  manualQuote = null;
  manualAvailabilityResult = null;
  renderManualSlots();
}

async function createManualCustomer(): Promise<void> {
  setAppError();
  const form = manualForm();
  const resultNode = document.querySelector<HTMLElement>('[data-manual-customer-result]');
  if (!form || !resultNode) return;
  const data = new FormData(form);
  const field = (name: string): string => String(data.get(name) ?? '').trim();
  const firstName = field('newFirstName');
  const lastName = field('newLastName');
  const email = field('newEmail');
  const addressLine1 = field('newAddressLine1');
  if (!firstName && !lastName) {
    setAppError('Enter the new customer’s name.');
    return;
  }
  if (!email) {
    setAppError('An email address is required to send agreements and invoices.');
    return;
  }
  if (!addressLine1) {
    setAppError('Enter the service address for the new customer.');
    return;
  }
  resultNode.textContent = 'Creating customer…';
  try {
    const created = await api<{ id?: string }>('/api/admin/customers', {
      method: 'POST',
      body: JSON.stringify({
        action: 'create',
        firstName,
        lastName,
        email,
        phone: field('newPhone'),
        addressLine1,
        city: field('newCity'),
        state: field('newState') || 'FL',
        postalCode: field('newPostalCode'),
        source: 'admin_booking',
      }),
    });
    const customerId = String(created.id ?? '');
    if (!customerId) throw new Error('customer_create_failed');
    const select = manualField<HTMLSelectElement>('customerId');
    if (select) {
      select.insertAdjacentHTML(
        'beforeend',
        `<option value="${esc(customerId)}">${esc([firstName, lastName].filter(Boolean).join(' ') || email)} — ${esc(email)}</option>`,
      );
      select.value = customerId;
    }
    await loadManualContext(customerId);
    resultNode.textContent = 'Customer created and selected. Continue the booking below.';
    setSuccess('Customer created without losing the estimate details.');
  } catch (error) {
    resultNode.textContent = '';
    setAppError(friendly(error));
  }
}

async function loadManualContext(customerId: string): Promise<void> {
  const requestSeq = ++manualContextRequestSeq;
  manualContext = null;
  manualQuote = null;
  manualAvailabilityResult = null;
  manualCreated = null;
  populateManualProperties();
  const resultBox = document.querySelector<HTMLElement>('[data-manual-booking-result]');
  if (resultBox) resultBox.innerHTML = '';
  if (!customerId) return;
  const data = await api<Record<string, unknown>>(
    `/api/admin/bookings?view=context&customerId=${encodeURIComponent(customerId)}`,
  );
  if (requestSeq !== manualContextRequestSeq || (manualField<HTMLSelectElement>('customerId')?.value ?? '') !== customerId) {
    return;
  }
  manualContext = {
    customer: (data.customer ?? {}) as Record<string, unknown>,
    properties: (data.properties as Array<Record<string, unknown>>) ?? [],
  };
  const branchId = String(manualContext.customer.primary_branch_id ?? '');
  const branchNode = document.querySelector<HTMLElement>('[data-manual-branch]');
  if (branchNode) {
    branchNode.textContent = branchId
      ? `Branch: ${titleCase(branchId.replace('branch_', ''))} · ${appointmentBranchZone(branchId)} (${appointmentZoneLabel(branchId)}). Appointment times use this branch's local timezone.`
      : 'Branch and timezone are determined from the customer and service address.';
  }
  populateManualProperties();
  const preferredProperty = manualSelectedLeadPropertyId
    ? manualContext.properties.find((property) => String(property.id ?? '') === manualSelectedLeadPropertyId)
    : null;
  const only = preferredProperty ?? manualContext.properties[0];
  if (only) {
    const select = manualField<HTMLSelectElement>('propertyId');
    if (select) select.value = String(only.id);
    applyManualProperty();
  }
  manualSelectedLeadPropertyId = '';
  void loadManualAgreements(customerId);
  syncManualAppointmentMode();
}

function manualPayload(): Record<string, unknown> {
  const engine = (manualField<HTMLSelectElement>('engine')?.value ?? 'residential') as string;
  const facility = engine === 'commercial' || engine === 'church';
  const payload: Record<string, unknown> = {
    engine,
    customerId: manualField<HTMLSelectElement>('customerId')?.value ?? '',
    propertyId: manualField<HTMLSelectElement>('propertyId')?.value ?? '',
    serviceType: engine === 'str' ? 'str_turnover' : manualField<HTMLSelectElement>('serviceType')?.value ?? 'standard',
    serviceLabel: manualField<HTMLSelectElement>('serviceType')?.selectedOptions[0]?.textContent?.trim() || undefined,
    promotionCode: manualField<HTMLSelectElement>('promotionCode')?.value || undefined,
    propertyType: manualField<HTMLSelectElement>('propertyType')?.value || undefined,
    squareFeet: manualNumber('squareFeet'),
    bedrooms: manualNumber('bedrooms'),
    fullBaths: manualNumber('fullBaths'),
    halfBaths: manualNumber('halfBaths'),
    beds: manualNumber('beds'),
    frequency: manualField<HTMLSelectElement>('frequency')?.value || undefined,
    condition: manualField<HTMLSelectElement>('condition')?.value || undefined,
    lastClean: manualField<HTMLSelectElement>('lastClean')?.value || undefined,
    pets: manualField<HTMLSelectElement>('pets')?.value || undefined,
    supportiveEligible: manualChecked('supportiveEligible'),
    appointmentType: manualAppointmentType(),
    pricingMethod: manualField<HTMLSelectElement>('pricingMethod')?.value || 'estimated',
    customPrice: manualNumber('customPrice'),
    discountType: manualField<HTMLSelectElement>('discountType')?.value || 'none',
    discountValue: manualNumber('discountValue'),
    discountReason: manualField<HTMLInputElement>('discountReason')?.value ?? '',
    completedDate: manualField<HTMLInputElement>('completedDate')?.value ?? '',
    signingRequestId: manualField<HTMLSelectElement>('signingRequestId')?.value || undefined,
    addonIds: [...document.querySelectorAll<HTMLInputElement>('[data-manual-addon]:checked')].map((input) => input.value),
    facility: facility
      ? {
          cleanableSqft: manualNumber('cleanableSqft'),
          restroomFixtures: manualNumber('restroomFixtures'),
          breakroom: manualField<HTMLSelectElement>('breakroom')?.value !== 'none',
          facilityType: engine === 'church' ? 'church' : manualField<HTMLSelectElement>('facilityType')?.value,
          condition: manualField<HTMLSelectElement>('facilityCondition')?.value || 'average',
          traffic: manualField<HTMLSelectElement>('traffic')?.value || 'average',
          flooring: manualField<HTMLSelectElement>('flooring')?.value || 'mixed',
          firstClean: manualChecked('firstClean'),
          specialty: manualChecked('specialty'),
          frequency:
            manualField<HTMLSelectElement>('facilityFrequency')?.value === 'one-time'
              ? 'one_time'
              : manualField<HTMLSelectElement>('facilityFrequency')?.value || 'weekly',
        }
      : undefined,
  };
  return payload;
}

function renderManualSlots(): void {
  const select = manualField<HTMLSelectElement>('slot');
  const staffTarget = document.querySelector<HTMLElement>('[data-manual-staff]');
  const availability = manualAvailabilityResult;
  if (!select) return;
  if (!availability?.ok || availability.slots.length === 0) {
    select.innerHTML = `<option value="">${
      availability && !availability.ok ? esc(titleCase(availability.reason ?? 'unavailable')) : 'No available times — choose another date or crew'
    }</option>`;
    if (staffTarget) staffTarget.innerHTML = '';
    return;
  }
  select.innerHTML = availability.slots
    .map(
      (slot) =>
        `<option value="${esc(slot.start)}" data-slot-end="${esc(slot.end)}">${esc(slot.label)} — ${
          slot.resourceIds.length
        } cleaner${slot.resourceIds.length === 1 ? '' : 's'}</option>`,
    )
    .join('');
  if (staffTarget) {
    staffTarget.innerHTML = availability.staff.length
      ? `<p class="admin-muted">Preferred staff (optional — leave blank to use the server assignment)</p><div class="admin-form admin-form--grid">${availability.staff
          .map(
            (member) =>
              `<label><input type="checkbox" data-manual-staff-pick value="${esc(member.id)}" /> ${esc(
                member.name,
              )} <span class="admin-muted">${member.isSolo ? 'Solo-qualified' : member.isLead ? 'Lead' : 'Helper'}</span></label>`,
          )
          .join('')}</div>`
      : '<p class="admin-muted">No bookable staff are configured.</p>';
  }
}

function renderManualQuote(quote: ManualQuoteView): void {
  manualQuote = quote;
  const target = document.querySelector<HTMLElement>('[data-manual-quote-result]');
  if (!target) return;
  const travelNote = quote.travel.oneWayMiles === null
    ? 'Travel could not be established from the saved property; review before confirming.'
    : `${quote.travel.oneWayMiles} mi one-way (${quote.travel.verified ? 'live route' : 'preliminary'})`;
  const docs = quote.documentsRequired.length
    ? `<p class="admin-error">Required before confirmation: ${quote.documentsRequired
        .map((item) => esc(item.title))
        .join(', ')}. Send the signing request after creating the pending booking.</p>`
    : '<p class="admin-muted">No approved document requirements are active for this booking.</p>';
  if (quote.status !== 'priced' || quote.totalCents === null) {
    target.innerHTML = `<div class="admin-card"><h3>Estimate requires review</h3><p>${esc(
      quote.message ?? 'This scope cannot receive an instant price.',
    )}</p>${docs}</div>`;
    return;
  }
  const breakdown = quote.breakdown;
  const rows: string[] = [];
  if (breakdown) {
    rows.push(`<tr><td>Base cleaning</td><td>${esc(money(Math.round(breakdown.basePrice * 100)))}</td></tr>`);
    if (breakdown.extrasSubtotal > 0) {
      rows.push(`<tr><td>Selected extras</td><td>${esc(money(Math.round(breakdown.extrasSubtotal * 100)))}</td></tr>`);
    }
    if (breakdown.discount) {
      rows.push(
        `<tr><td>${esc(breakdown.discount.label)}</td><td>−${esc(money(Math.round(breakdown.discount.amount * 100)))}</td></tr>`,
      );
    }
    if (breakdown.travelAdjustment !== 0) {
      rows.push(`<tr><td>Travel</td><td>${esc(money(Math.round(breakdown.travelAdjustment * 100)))}</td></tr>`);
    }
  }
  target.innerHTML = `<div class="admin-card">
    <h3>Pricing estimate</h3>
    <p><strong>${esc(money(quote.totalCents))}</strong>${
      quote.range ? ` · typical range ${esc(money(Math.round(quote.range.low * 100)))}–${esc(money(Math.round(quote.range.high * 100)))}` : ''
    }</p>
    <p class="admin-muted">${esc(formatLaborAndSite(quote.laborHours, quote.durationMinutes))} · ${esc(travelNote)}</p>
    ${rows.length ? `<div class="admin-table-scroll"><table class="admin-table"><tbody>${rows.join('')}</tbody></table></div>` : ''}
    ${quote.ongoingPerVisitCents !== null ? `<p class="admin-muted">Ongoing (${esc(quote.ongoingFrequency)}): ${esc(money(quote.ongoingPerVisitCents))} per visit after the first deep clean.</p>` : ''}
    ${quote.tier ? `<p class="admin-muted">Facility tier ${esc(quote.tier)}</p>` : ''}
    ${docs}
    <details class="admin-detail-toggle"><summary>Pricing diagnostics</summary><p class="admin-muted">Pricing version ${esc(quote.pricingVersion)}</p></details>
  </div>`;
}

async function generateManualQuote(autoAvailability = true): Promise<void> {
  setAppError();
  const form = manualForm();
  if (!form) return;
  try {
    const quote = await api<{ quote: ManualQuoteView }>('/api/admin/bookings', {
      method: 'POST',
      body: JSON.stringify({ action: 'quote', ...manualPayload() }),
    }).then((result) => result.quote);
    renderManualQuote(quote);
    manualAvailabilityResult = null;
    renderManualSlots();
    if (autoAvailability && quote.status === 'priced' && manualField<HTMLInputElement>('date')?.value) {
      await checkManualAvailability();
    }
  } catch (error) {
    setAppError(friendly(error));
  }
}

async function checkManualAvailability(): Promise<void> {
  setAppError();
  if (!manualQuote || manualQuote.status !== 'priced') {
    setAppError('Generate a priced estimate before checking available times.');
    return;
  }
  const form = manualForm();
  if (!form) return;
  const customerId = manualField<HTMLSelectElement>('customerId')?.value ?? '';
  const propertyId = manualField<HTMLSelectElement>('propertyId')?.value ?? '';
  const date = manualField<HTMLInputElement>('date')?.value ?? '';
  if (!customerId || !propertyId || !date) {
    setAppError('Choose the customer, property and cleaning date first.');
    return;
  }
  try {
    const teamMemberIds = [...document.querySelectorAll<HTMLInputElement>('[data-manual-staff-pick]:checked')].map(
      (input) => input.value,
    );
    const params = new URLSearchParams({
      view: 'availability',
      customerId,
      propertyId,
      date,
      durationMinutes: String(manualQuote.durationMinutes ?? 120),
      crewSize: manualField<HTMLSelectElement>('crewSize')?.value ?? '1',
      ...(teamMemberIds.length ? { teamMemberIds: teamMemberIds.join(',') } : {}),
    });
    const data = await api<{ availability: ManualAvailabilityView }>(`/api/admin/bookings?${params.toString()}`);
    manualAvailabilityResult = data.availability;
    renderManualSlots();
    if (!data.availability.ok) {
      setAppError(`No availability: ${titleCase(data.availability.reason ?? 'unavailable')}.`);
    }
  } catch (error) {
    setAppError(friendly(error));
  }
}

function selectedManualTeam(): string[] {
  return [...document.querySelectorAll<HTMLInputElement>('[data-manual-staff-pick]:checked')].map((input) => input.value);
}

let manualSelectedLeadPropertyId = '';

async function loadManualInquiries(): Promise<void> {
  const select = document.querySelector<HTMLSelectElement>('[data-manual-lead-select]');
  if (!select) return;
  const current = select.value;
  try {
    const data = await api<{ leads?: Array<Record<string, unknown>> }>('/api/admin/leads?status=active&limit=50');
    select.innerHTML = `<option value="">Choose an open inquiry to prefill the customer</option>${(data.leads ?? [])
      .map((lead) => {
        const name = [lead.first_name, lead.last_name].filter(Boolean).join(' ') || String(lead.company_name ?? 'Customer');
        return `<option value="${esc(String(lead.id ?? ''))}">${esc(String(lead.quote_reference || 'Inquiry'))} · ${esc(name)} · ${esc(titleCase(String(lead.status ?? '')))}</option>`;
      })
      .join('')}`;
    if (current) select.value = current;
  } catch {
    select.innerHTML = '<option value="">Open inquiries could not be loaded</option>';
  }
}

document.querySelector<HTMLSelectElement>('[data-manual-lead-select]')?.addEventListener('change', (event) => {
  const leadId = (event.target as HTMLSelectElement).value;
  if (!leadId) return;
  void (async () => {
    setAppError();
    try {
      const data = await api<{ lead?: Record<string, unknown> }>(`/api/admin/leads?id=${encodeURIComponent(leadId)}`);
      const lead = (data.lead ?? {}) as Record<string, unknown>;
      const customerId = String(lead.customer_id ?? lead.linked_customer_id ?? '');
      if (!customerId) {
        setAppError('This inquiry is not linked to a customer yet. Open the inquiry record to create or link the customer, or create a new customer below.');
        return;
      }
      const customerSelect = manualField<HTMLSelectElement>('customerId');
      if (customerSelect) {
        if (![...customerSelect.options].some((option) => option.value === customerId)) {
          const name = [lead.first_name, lead.last_name].filter(Boolean).join(' ') || String(lead.company_name ?? 'Customer');
          customerSelect.insertAdjacentHTML('beforeend', `<option value="${esc(customerId)}">${esc(name)}</option>`);
        }
        customerSelect.value = customerId;
      }
      manualSelectedLeadPropertyId = String(lead.property_id ?? '');
      await loadManualContext(customerId);
      await loadManualAgreements(customerId);
      syncManualAppointmentMode();
      setSuccess(`Inquiry ${String(lead.quote_reference ?? '')} loaded. Confirm the property, service and estimate details, then generate times.`);
    } catch (error) {
      setAppError(friendly(error));
    }
  })();
});

async function setupRecurringFromBookingIfRequested(created: ManualCreatedView): Promise<void> {
  if (!manualChecked('setupRecurring')) return;
  if (manualAppointmentType() !== 'scheduled') return;
  const frequency = manualField<HTMLSelectElement>('frequency')?.value ?? '';
  if (!['weekly', 'biweekly', 'monthly'].includes(frequency)) {
    setAppError('Recurring plan setup was requested, but the selected frequency is one-time. The booking remains saved.');
    return;
  }
  if (!recurringSchedulingAvailable) {
    setAppError('Booking saved. The recurring plan was not created because recurring scheduling is disabled in this deployment.');
    return;
  }
  const ongoingCents = manualQuote?.ongoingPerVisitCents ?? null;
  if (!ongoingCents || ongoingCents <= 0) {
    setAppError('Booking saved. The estimator did not return an ongoing per-visit price, so no recurring plan was created; add it from Recurring Plans after confirming pricing.');
    return;
  }
  const customerId = manualField<HTMLSelectElement>('customerId')?.value ?? '';
  const propertyId = manualField<HTMLSelectElement>('propertyId')?.value ?? '';
  const date = manualField<HTMLInputElement>('date')?.value ?? '';
  const slot = manualField<HTMLSelectElement>('slot');
  const startIso = slot?.value ?? '';
  const customer = manualContext?.customer ?? {};
  const branchId = String(customer.primary_branch_id ?? '');
  const timeZone = appointmentBranchZone(branchId);
  const hour = appointmentLocalHour(startIso, branchId);
  const localTime = Number.isFinite(Date.parse(startIso))
    ? new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(startIso))
    : '08:30';
  const durationMinutes = manualQuote?.durationMinutes ?? 120;
  const crewSize = Number(manualField<HTMLSelectElement>('crewSize')?.value ?? '1') || 1;
  const target = document.querySelector<HTMLElement>('[data-manual-booking-followup]');
  if (target) target.innerHTML = '<p class="admin-muted">Creating the matching recurring plan…</p>';
  try {
    const result = await api<{ planId?: string; scheduling?: string }>('/api/admin/operations', {
      method: 'POST',
      body: JSON.stringify({
        action: 'create_recurring',
        customerId,
        propertyId,
        frequency,
        startDate: date,
        ongoingPrice: (ongoingCents / 100).toFixed(2),
        window: hour < 12 ? 'morning' : 'afternoon',
        startTime: localTime,
        durationMinutes,
        firstDurationMinutes: durationMinutes,
        crewSize,
      }),
    });
    const checkbox = manualField<HTMLInputElement>('setupRecurring');
    if (checkbox) checkbox.checked = false;
    if (target) {
      target.innerHTML = `<div class="admin-record"><p><strong>Recurring plan ${result.scheduling === 'scheduled' ? 'created and scheduled' : 'saved with scheduling pending'}.</strong></p><p class="admin-muted">Booking ${esc(created.reference)} remains preserved. Manage future visits in Schedule → Recurring Plans.${result.planId ? ` Plan ${esc(result.planId)}` : ''}</p></div>`;
    }
  } catch (error) {
    if (target) target.innerHTML = `<p class="admin-error">Booking ${esc(created.reference)} was saved, but the recurring plan could not be created: ${esc(friendly(error))}</p>`;
  }
}

function renderManualCreated(): void {
  const target = document.querySelector<HTMLElement>('[data-manual-booking-result]');
  if (!target || !manualCreated) return;
  const email = String(manualContext?.customer.email ?? '');
  target.innerHTML = `<div class="admin-card">
    <h3>Pending booking ${esc(manualCreated.reference)}</h3>
    <p class="admin-muted">Saved for ${esc(String(manualContext?.customer.first_name ?? ''))} ${esc(
      String(manualContext?.customer.last_name ?? ''),
    )}. Confirmation re-validates the slot, staff assignment, documents and calendar.</p>
    <div class="admin-actions">
      <button class="btn btn--primary btn--small" type="button" data-admin-action="manual-confirm" data-id="${esc(
        manualCreated.requestId,
      )}">Confirm Booking</button>
      <button class="btn btn--secondary btn--small" type="button" data-admin-action="manual-send-documents" data-id="${esc(
        manualCreated.requestId,
      )}">Send Required Documents${email ? ` to ${esc(email)}` : ''}</button>
      <button class="btn btn--ghost btn--small" type="button" data-admin-action="manual-invoice" data-id="${esc(
        manualCreated.requestId,
      )}">Create Invoice (Pay Later)</button>
      <button class="btn btn--ghost btn--small" type="button" data-admin-action="manual-invoice-link" data-id="${esc(
        manualCreated.requestId,
      )}">Create Invoice + Payment Link</button>
    </div>
    <div data-manual-booking-followup style="margin-top:.75rem;"></div>
  </div>`;
}

type ManualBookingMode = 'save' | 'confirm' | 'documents' | 'documents-invoice';

async function saveManualBooking(mode: ManualBookingMode): Promise<void> {
  setAppError();
  if (manualSaving) return;
  if (!manualQuote || manualQuote.status !== 'priced') {
    setAppError('Generate a priced estimate before saving the booking.');
    return;
  }
  const slotSelect = manualField<HTMLSelectElement>('slot');
  const start = slotSelect?.value ?? '';
  const selected = slotSelect?.selectedOptions[0];
  const end = selected?.getAttribute('data-slot-end') ?? '';
  const date = manualField<HTMLInputElement>('date')?.value ?? '';
  if (!start || !end || !date) {
    setAppError('Choose an available appointment time first.');
    return;
  }
  const customer = manualContext?.customer ?? {};
  const customerName = [customer.first_name, customer.last_name].filter(Boolean).join(' ') || 'Customer';
  const email = String(customer.email ?? '');
  const propertyId = manualField<HTMLSelectElement>('propertyId')?.value ?? '';
  const property = manualContext?.properties.find((entry) => entry.id === propertyId);
  const propertyLabel = property
    ? [property.label, property.line1, property.city].filter(Boolean).join(' — ')
    : 'Selected property';
  const branchId = String(customer.primary_branch_id ?? '');
  const timeLabel = selected?.textContent?.split('—')[0]?.trim() ?? '';
  const serviceLabel = manualField<HTMLSelectElement>('serviceType')?.selectedOptions[0]?.textContent ?? 'Cleaning';
  const documents = manualQuote.documentsRequired.map((item) => item.title).filter(Boolean);
  if (mode !== 'save' && mode !== 'confirm') {
    const intent =
      mode === 'documents'
        ? `<p>A secure signing invitation will be prepared and emailed to <strong>${esc(email || 'no email on file')}</strong>.</p>
           <p>Required documents: ${documents.length ? esc(documents.join(', ')) : 'none active for this booking'}.</p>`
        : `<p>A secure signing invitation will be prepared and emailed to <strong>${esc(email || 'no email on file')}</strong>, and a pre-service invoice <strong>draft</strong> will be created.</p>
           <p>Required documents: ${documents.length ? esc(documents.join(', ')) : 'none active for this booking'}.</p>
           <p>The invoice will not be emailed and no card will be charged. Sending the invoice is a separate explicit action in Finance.</p>`;
    const confirmed = await adminConfirm({
      title: mode === 'documents' ? 'Book and send agreements?' : 'Book, send agreements and prepare an invoice?',
      body: `<dl class="admin-definition">
          <dt>Customer</dt><dd>${esc(customerName)}</dd>
          <dt>Recipient</dt><dd>${esc(email || 'No email on file')}</dd>
          <dt>Property</dt><dd>${esc(propertyLabel)}</dd>
          <dt>Branch</dt><dd>${esc(branchId ? `${titleCase(branchId.replace('branch_', ''))} · ${appointmentBranchZone(branchId)}` : 'Not recorded')}</dd>
          <dt>Service</dt><dd>${esc(serviceLabel)}</dd>
          <dt>Appointment</dt><dd>${esc(timeLabel)}</dd>
          <dt>Price</dt><dd>${esc(manualQuote.totalCents === null ? 'Review required' : money(manualQuote.totalCents))}</dd>
        </dl>${intent}`,
      confirmLabel: mode === 'documents' ? 'Book & send agreements' : 'Book, send & prepare invoice',
    });
    if (!confirmed) return;
  }
  manualSaving = true;
  try {
    const created = await api<ManualCreatedView>('/api/admin/bookings', {
      method: 'POST',
      body: JSON.stringify({
        action: 'create',
        ...manualPayload(),
        date,
        start,
        end,
        crewSize: manualField<HTMLSelectElement>('crewSize')?.value ?? '1',
        teamMemberIds: selectedManualTeam(),
        notes: manualField<HTMLTextAreaElement>('notes')?.value ?? '',
      }),
    });
    manualCreated = created;
    renderManualCreated();
    await setupRecurringFromBookingIfRequested(created);
    if (mode === 'confirm') {
      await confirmManualBooking(created.requestId);
      return;
    }
    if (mode === 'save') {
      setSuccess(`Booking ${created.reference} saved. Required agreements remain visibly outstanding until sent and signed.`);
      return;
    }
    const documentsSent = await sendManualDocuments(created.requestId, true);
    let invoiceCreated = true;
    if (mode === 'documents-invoice') {
      invoiceCreated = await createManualInvoice(created.requestId, false, true);
    }
    if (documentsSent && invoiceCreated) {
      setSuccess(
        mode === 'documents'
          ? `Booking ${created.reference} saved and agreement invitation prepared.`
          : `Booking ${created.reference} saved, agreement invitation prepared and invoice draft created. The invoice was not sent.`,
      );
    } else {
      setAppError(
        `Booking ${created.reference} was saved, but ${!documentsSent ? 'the agreement invitation' : 'the invoice draft'} did not complete. Use the follow-up actions on the booking; do not recreate the booking.`,
      );
    }
  } catch (error) {
    setAppError(friendly(error));
  } finally {
    manualSaving = false;
  }
}

function selectedCompletedCrew(): string[] {
  return [...document.querySelectorAll<HTMLInputElement>('[data-manual-completed-crew]:checked')].map(
    (input) => input.value,
  );
}

async function saveCompletedService(createInvoiceAfter: boolean): Promise<void> {
  setAppError();
  if (manualSaving) return;
  const customerId = manualField<HTMLSelectElement>('customerId')?.value ?? '';
  const propertyId = manualField<HTMLSelectElement>('propertyId')?.value ?? '';
  const completedDate = manualField<HTMLInputElement>('completedDate')?.value ?? '';
  const customPrice = Number(manualField<HTMLInputElement>('customPrice')?.value ?? '');
  const crew = selectedCompletedCrew();
  if (!customerId || !propertyId) {
    setAppError('Choose the customer and property for the completed service.');
    return;
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(completedDate)) {
    setAppError('Enter the actual completed service date.');
    return;
  }
  if (!Number.isFinite(customPrice) || customPrice <= 0) {
    setAppError('Enter the agreed service price.');
    return;
  }
  if (crew.length === 0) {
    setAppError('Select the cleaner(s) who actually performed the completed service.');
    return;
  }
  const pricing = manualPricingSummary();
  const customerName =
    [manualContext?.customer.first_name, manualContext?.customer.last_name].filter(Boolean).join(' ') || 'Customer';
  const property = manualContext?.properties.find((entry) => entry.id === propertyId);
  const propertyLabel = property
    ? [property.label, property.line1, property.city].filter(Boolean).join(' — ')
    : 'Selected property';
  const serviceLabel = manualField<HTMLSelectElement>('serviceType')?.selectedOptions[0]?.textContent ?? 'Cleaning';
  const confirmed = await adminConfirm({
    title: createInvoiceAfter ? 'Record completed service and create invoice?' : 'Record completed service?',
    body: `<dl class="admin-definition">
        <dt>Customer</dt><dd>${esc(customerName)}</dd>
        <dt>Property</dt><dd>${esc(propertyLabel)}</dd>
        <dt>Service</dt><dd>${esc(serviceLabel)}</dd>
        <dt>Completed date</dt><dd>${esc(completedDate)}</dd>
        <dt>Agreed service price</dt><dd>${esc(money(customPrice * 100))}</dd>
        <dt>Discount</dt><dd>${esc(money(pricing?.discountCents ?? 0))}</dd>
        <dt>Final service amount</dt><dd><strong>${esc(money(pricing?.totalCents ?? customPrice * 100))}</strong> before separately applicable tax</dd>
        <dt>Crew</dt><dd>${esc(crew.length)} cleaner${crew.length === 1 ? '' : 's'}</dd>
      </dl><p>The job will be recorded as Completed with no future appointment, no Google Calendar event and no automatic signing packet.${createInvoiceAfter ? ' One invoice will be created at the agreed price and will not be sent automatically.' : ''}</p>`,
    confirmLabel: createInvoiceAfter ? 'Save & create invoice' : 'Save completed job',
  });
  if (!confirmed) return;
  manualSaving = true;
  const target = document.querySelector<HTMLElement>('[data-manual-booking-result]');
  try {
    const created = await api<{
      appointmentId: string;
      reference: string;
      serviceDate: string;
      totalCents: number;
      linkedSigningRequestId?: string | null;
    }>('/api/admin/bookings', {
      method: 'POST',
      body: JSON.stringify({
        action: 'create_completed',
        ...manualPayload(),
        completedDate,
        teamMemberIds: crew,
        signingRequestId: manualField<HTMLSelectElement>('signingRequestId')?.value || undefined,
        notes: manualField<HTMLTextAreaElement>('notes')?.value ?? '',
      }),
    });
    let invoiceMarkup = '';
    if (createInvoiceAfter) {
      try {
        const invoiced = await api<{ invoice?: { number?: string; id?: string } }>('/api/admin/bookings', {
          method: 'POST',
          body: JSON.stringify({ action: 'invoice_job', appointmentId: created.appointmentId, paymentLink: false }),
        });
        invoiceMarkup = `<p class="admin-status-message" role="status">Invoice ${esc(invoiced.invoice?.number ?? '')} created as a draft at the agreed price. It has not been sent.</p>`;
      } catch (error) {
        invoiceMarkup = `<p class="admin-error">The completed job was saved, but the invoice was not created: ${esc(friendly(error))}. Retry from the job or Finance; do not duplicate the job.</p>`;
      }
    }
    if (target) {
      target.innerHTML = `<div class="admin-card"><h3>Completed service ${esc(created.reference)}</h3>
        <dl class="admin-definition"><dt>Customer</dt><dd>${esc(customerName)}</dd><dt>Property</dt><dd>${esc(propertyLabel)}</dd><dt>Service</dt><dd>${esc(serviceLabel)}</dd><dt>Completed date</dt><dd>${esc(created.serviceDate)}</dd><dt>Service amount</dt><dd>${esc(money(created.totalCents))}</dd><dt>Crew</dt><dd>${esc(crew.length)} cleaner${crew.length === 1 ? '' : 's'}</dd><dt>Signed agreement</dt><dd>${created.linkedSigningRequestId ? 'Linked without altering evidence' : 'Not linked'}</dd></dl>
        ${invoiceMarkup}<p class="admin-muted">This record is Completed and is not an active reservation. No calendar event or signing packet was created.</p></div>`;
    }
    setSuccess(createInvoiceAfter ? 'Completed service and invoice created.' : 'Completed service recorded.');
  } catch (error) {
    setAppError(friendly(error));
  } finally {
    manualSaving = false;
  }
}

async function confirmManualBooking(requestId: string): Promise<void> {
  setAppError();
  try {
    const result = await api<{ appointmentId: string; eventId: string; reference: string }>('/api/admin/bookings', {
      method: 'POST',
      body: JSON.stringify({ action: 'confirm', requestId, teamMemberIds: selectedManualTeam() }),
    });
    const target = document.querySelector<HTMLElement>('[data-manual-booking-followup]');
    if (target) {
      target.innerHTML = `<p class="admin-status-message" role="status">Confirmed ${esc(
        result.reference,
      )}. Appointment ${esc(result.appointmentId)} and calendar event ${esc(result.eventId)} are recorded.</p>`;
    }
    await refreshManualCommitments();
  } catch (error) {
    setAppError(friendly(error));
    await refreshManualCommitments();
  }
}

async function sendManualDocuments(_requestId: string, quiet = false): Promise<boolean> {
  if (!quiet) setAppError();
  if (!manualQuote) return false;
  try {
    const result = await api<{
      required?: boolean;
      signingUrl?: string;
      emailSent?: boolean;
      duplicate?: boolean;
      message?: string;
    }>(
      '/api/admin/documents',
      {
        method: 'POST',
        body: JSON.stringify({
          action: 'send_request',
          subjectType: 'customer',
          customerId: manualField<HTMLSelectElement>('customerId')?.value ?? '',
          propertyId: manualField<HTMLSelectElement>('propertyId')?.value ?? '',
          serviceCode: manualQuote.serviceCode,
          frequency: manualQuote.fields.frequency ?? '',
          bookingReference: manualCreated?.reference ?? '',
          email: String(manualContext?.customer.email ?? ''),
        }),
      },
    );
    const target = document.querySelector<HTMLElement>('[data-manual-booking-followup]');
    if (target) {
      target.innerHTML = result.duplicate
        ? `<p class="admin-muted">${esc(result.message ?? 'An active signing request already exists for this booking. Use Resend in Documents & Agreements if a fresh link is needed.')}</p>`
        : result.required
          ? `<p class="admin-muted">${result.emailSent ? 'Signing email sent.' : 'Email was not sent; share this private link with the customer.'} <a href="${esc(
              result.signingUrl,
            )}">${esc(result.signingUrl)}</a></p>`
          : `<p class="admin-muted">${esc(result.message ?? 'No approved document requirements are active for this booking.')}</p>`;
    }
    return true;
  } catch (error) {
    if (!quiet) setAppError(friendly(error));
    return false;
  }
}

async function createManualInvoice(requestId: string, paymentLink: boolean, quiet = false): Promise<boolean> {
  if (!quiet) setAppError();
  try {
    const result = await api<{
      invoice?: { id: string; number: string };
      paymentLink?: { url?: string };
      paymentLinkError?: string;
    }>('/api/admin/bookings', {
      method: 'POST',
      body: JSON.stringify({ action: 'invoice', requestId, paymentLink }),
    });
    const target = document.querySelector<HTMLElement>('[data-manual-booking-followup]');
    if (target) {
      target.innerHTML = `<p class="admin-status-message" role="status">Invoice ${esc(
        result.invoice?.number ?? '',
      )} created as a draft. It has not been emailed and no charge was made.${result.paymentLink?.url ? ` Payment link: <a href="${esc(result.paymentLink.url)}">${esc(result.paymentLink.url)}</a>` : ''}${
        result.paymentLinkError ? ` Payment link unavailable: ${esc(titleCase(result.paymentLinkError))}.` : ''
      }</p>`;
    }
    return true;
  } catch (error) {
    if (!quiet) setAppError(friendly(error));
    return false;
  }
}

async function refreshManualCommitments(): Promise<void> {
  const target = document.querySelector<HTMLElement>('[data-manual-commitments]');
  if (!target) return;
  try {
    const data = await api<{ commitments?: Array<Record<string, unknown>> }>(
      '/api/admin/bookings?view=commitments',
    );
    renderTable(
      target,
      ['Reference', 'State', 'Customer', 'Start', 'Last error', 'Updated', ''],
      (data.commitments ?? []).map((row) => [
        esc(row.quote_reference ?? row.reference),
        esc(titleCase(row.state)),
        esc([row.first_name, row.last_name].filter(Boolean).join(' ') || '—'),
        esc(dateTime(row.start_at)),
        esc(row.last_error || '—'),
        esc(dateTime(row.updated_at)),
        `<button class="btn btn--ghost btn--small" type="button" data-admin-action="commitment-retry" data-id="${esc(
          row.booking_request_id ?? '',
        )}">Reconcile</button>`,
      ]),
      'No booking recovery items.',
    );
  } catch (error) {
    renderEmpty(target, friendly(error));
  }
}

const ADDON_CATEGORY_LABELS: Record<string, string> = {
  kitchen: 'Kitchen',
  windows: 'Windows',
  bath_laundry: 'Bathrooms & laundry',
  organization: 'Organization',
  pets: 'Pets',
  interior_detail: 'Interior detail',
  specialty: 'Specialty services',
};

function extrasMarkup(items: Array<Record<string, unknown>>, attribute: string): string {
  const groups = new Map<string, Array<Record<string, unknown>>>();
  for (const item of items) {
    const category = String(item.category ?? 'other');
    const list = groups.get(category) ?? [];
    list.push(item);
    groups.set(category, list);
  }
  return [...groups.entries()]
    .map(
      ([category, entries]) =>
        `<fieldset class="admin-extras__group" data-extra-group><legend>${esc(ADDON_CATEGORY_LABELS[category] ?? titleCase(category.replaceAll('_', ' ')))}</legend>${entries
          .map(
            (item) =>
              `<label class="admin-extra-card" data-extra-text="${esc(`${item.label ?? ''} ${item.blurb ?? ''}`.toLowerCase())}"><input type="checkbox" ${attribute} value="${esc(item.id)}" /><span><strong>${esc(item.label)}</strong>${item.blurb ? `<small>${esc(item.blurb)}</small>` : ''}<em>${item.customQuote ? 'Custom quote' : 'Priced in the estimate'}</em></span></label>`,
          )
          .join('')}</fieldset>`,
    )
    .join('');
}

function updateExtrasSummary(prefix: 'manual' | 'quick'): void {
  const checked = [...document.querySelectorAll<HTMLInputElement>(`[data-${prefix}-addon]:checked`)];
  const summary = document.querySelector<HTMLElement>(`[data-${prefix}-extras-summary]`);
  const selected = document.querySelector<HTMLElement>(`[data-${prefix}-extras-selected]`);
  if (summary) {
    summary.textContent = checked.length
      ? `${checked.length} extra${checked.length === 1 ? '' : 's'} selected`
      : 'Choose extras';
  }
  if (selected) {
    selected.innerHTML = checked.length
      ? checked
          .map((box) => {
            const label = box.closest('label')?.querySelector('strong')?.textContent ?? box.value;
            return `<span class="admin-extra-chip">${esc(label)} <button type="button" data-admin-action="extra-remove" data-target="${esc(box.value)}" data-prefix="${prefix}" aria-label="Remove ${esc(label)}">×</button></span>`;
          })
          .join('')
      : '<span class="admin-muted">No extras selected.</span>';
  }
}

function filterExtras(prefix: 'manual' | 'quick', query: string): void {
  const value = query.trim().toLowerCase();
  for (const card of document.querySelectorAll<HTMLElement>(`[data-${prefix}-addon-list] [data-extra-text]`)) {
    card.hidden = Boolean(value) && !(card.dataset.extraText ?? '').includes(value);
  }
  for (const group of document.querySelectorAll<HTMLElement>(`[data-${prefix}-addon-list] [data-extra-group]`)) {
    group.hidden = ![...group.querySelectorAll<HTMLElement>('[data-extra-text]')].some((card) => !card.hidden);
  }
}

async function loadManualBooking(): Promise<void> {
  renderManualOptionLists();
  const customerSelect = manualField<HTMLSelectElement>('customerId');
  if (customerSelect) {
    customerSelect.innerHTML = '<option value="">Choose a customer</option>';
    const data = await api<{ customers?: Array<Record<string, unknown>> }>('/api/admin/customers?status=active&limit=200');
    for (const customer of data.customers ?? []) {
      customerSelect.insertAdjacentHTML(
        'beforeend',
        `<option value="${esc(customer.id)}">${esc(
          [customer.first_name, customer.last_name].filter(Boolean).join(' ') || customer.company_name || customer.id,
        )}${customer.email ? ` — ${esc(customer.email)}` : ''}</option>`,
      );
    }
  }
  const promotionSelect = manualField<HTMLSelectElement>('promotionCode');
  if (promotionSelect) {
    const current = promotionSelect.value;
    promotionSelect.innerHTML = '<option value="">No one-time promotion</option>';
    const promotionData = await api<{ promotions?: Array<Record<string, unknown>> }>('/api/admin/promotions').catch(() => ({ promotions: [] }));
    for (const promotion of promotionData.promotions ?? []) {
      if (String(promotion.displayStatus ?? promotion.status) !== 'active') continue;
      const discount = promotion.kind === 'percent' ? `${promotion.percent}%` : money(promotion.valueCents);
      const services = Array.isArray(promotion.services) ? ` · ${promotion.services.join('/')}` : '';
      promotionSelect.insertAdjacentHTML(
        'beforeend',
        `<option value="${esc(promotion.code)}">${esc(promotion.code)} — ${esc(promotion.name)} (${esc(discount)}${esc(services)})</option>`,
      );
    }
    if (current) promotionSelect.value = current;
  }
  const dateField = manualField<HTMLInputElement>('date');
  if (dateField && !dateField.value) dateField.value = localToday(1);
  syncManualEngine();
  manualContext = null;
  manualQuote = null;
  manualAvailabilityResult = null;
  manualCreated = null;
  const quoteBox = document.querySelector<HTMLElement>('[data-manual-quote-result]');
  if (quoteBox) quoteBox.innerHTML = '';
  const resultBox = document.querySelector<HTMLElement>('[data-manual-booking-result]');
  if (resultBox) resultBox.innerHTML = '';
  await loadManualInquiries();
  await refreshManualCommitments();
}

interface QuickQuoteView {
  status: string;
  totalCents: number | null;
  range: { low: number; high: number } | null;
  laborHours: number | null;
  durationMinutes: number | null;
  cleaningSubtotalCents: number | null;
  extrasSubtotalCents: number | null;
  travelAdjustmentCents: number | null;
  discountAmountCents: number | null;
  discountLabel: string | null;
  ongoingPerVisitCents: number | null;
  ongoingFrequency: string | null;
  crewSize: number | null;
  ongoingLaborHours: number | null;
  ongoingDurationMinutes: number | null;
  pricingVersion: string;
  serviceCode: string;
  message: string | null;
  entitlement: { code: string; percent: number; discountCents: number; label: string } | null;
  travel?: { oneWayMiles: number | null; verified: boolean };
}

let quickEstimateId = '';
let quickEstimateNumber = '';
let quickLastQuote: QuickQuoteView | null = null;
let quickPropertyData: Array<Record<string, unknown>> = [];
let quickCustomerRequestSeq = 0;

function quickForm(): HTMLFormElement | null {
  return document.querySelector<HTMLFormElement>('[data-quick-form]');
}

function quickField<T extends HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(name: string): T | null {
  return quickForm()?.elements.namedItem(name) as T | null;
}

function quickValue(name: string): string {
  return quickField<HTMLInputElement>(name)?.value.trim() ?? '';
}

function quickPayload(): Record<string, unknown> {
  const addonIds = [...document.querySelectorAll<HTMLInputElement>('[data-quick-addon]:checked')].map((box) => box.value);
  return {
    ...(quickEstimateId ? { id: quickEstimateId } : {}),
    customerId: quickValue('customerId'),
    propertyId: quickValue('propertyId'),
    branchId: quickValue('branchId'),
    customerName: quickValue('customerName'),
    customerEmail: quickValue('customerEmail'),
    customerPhone: quickValue('customerPhone'),
    addressLine1: quickValue('addressLine1'),
    addressUnit: quickValue('addressUnit'),
    city: quickValue('city'),
    state: quickValue('state'),
    postalCode: quickValue('postalCode'),
    latitude: quickValue('latitude'),
    longitude: quickValue('longitude'),
    placeId: quickValue('placeId'),
    county: quickValue('county'),
    formattedAddress: quickValue('formattedAddress'),
    serviceDate: quickValue('serviceDate'),
    engine: quickValue('engine'),
    serviceType: quickValue('serviceType'),
    crewSize: quickValue('crewSize'),
    propertyType: quickValue('propertyType'),
    squareFeet: quickValue('squareFeet'),
    bedrooms: quickValue('bedrooms'),
    fullBaths: quickValue('fullBaths'),
    halfBaths: quickValue('halfBaths'),
    beds: quickValue('beds'),
    pets: quickValue('pets'),
    condition: quickValue('condition'),
    lastClean: quickValue('lastClean'),
    frequency: quickValue('frequency'),
    supportiveEligible: quickField<HTMLInputElement>('supportiveEligible')?.checked ?? false,
    promotionCode: quickValue('promotionCode'),
    addonIds,
    notes: quickValue('notes'),
    facility: {
      facilityType: quickValue('facilityType'),
      cleanableSqft: quickValue('cleanableSqft'),
      restroomFixtures: quickValue('restroomFixtures'),
      breakroom: quickValue('breakroom') === 'breakroom' || quickValue('breakroom') === 'kitchen',
      condition: quickValue('facilityCondition'),
      traffic: quickValue('traffic'),
      flooring: quickValue('flooring'),
      firstClean: quickField<HTMLInputElement>('firstClean')?.checked ?? false,
      specialty: quickField<HTMLInputElement>('specialty')?.checked ?? false,
      frequency: quickValue('facilityFrequency'),
    },
  };
}

function syncQuickEngine(): void {
  const engine = quickValue('engine') || 'residential';
  const facility = engine === 'commercial' || engine === 'church';
  const residential = document.querySelector<HTMLElement>('[data-quick-residential]');
  const facilityFields = document.querySelector<HTMLElement>('[data-quick-facility]');
  if (residential) residential.hidden = facility;
  if (facilityFields) facilityFields.hidden = !facility;
  const service = quickField<HTMLSelectElement>('serviceType');
  if (service) {
    service.closest('label')?.toggleAttribute('hidden', facility);
    if (facility) service.value = 'standard';
  }
  const bedsLabel = quickField('beds')?.closest('label');
  if (bedsLabel) bedsLabel.hidden = engine !== 'str';
  const crewField = document.querySelector<HTMLElement>('[data-quick-crew]')?.closest('label');
  if (crewField) crewField.hidden = facility;
  const note = document.querySelector<HTMLElement>('[data-quick-benefit-note]');
  if (note) {
    note.textContent = quickValue('customerId')
      ? 'FRIENDS15 is applied automatically when this customer has an active account benefit. Community Support requires the eligibility checkbox.'
      : 'FRIENDS15 requires the estimate to be assigned to an existing customer. Community Support is a self-attested eligibility discount. Gift certificates are applied as payment at checkout, not as a discount.';
  }
}

function renderQuickOptionLists(): void {
  const addonList = document.querySelector<HTMLElement>('[data-quick-addon-list]');
  if (addonList && addonList.childElementCount === 0) {
    addonList.innerHTML = extrasMarkup(
      pricing.addons.items as unknown as Array<Record<string, unknown>>,
      'data-quick-addon',
    );
    addonList.addEventListener('change', () => updateExtrasSummary('quick'));
    updateExtrasSummary('quick');
  }
  const bundleList = document.querySelector<HTMLElement>('[data-quick-bundle-list]');
  if (bundleList && bundleList.childElementCount === 0) {
    const enabled = pricing.promotions.addonBundles.filter((bundle) => bundle.enabled);
    bundleList.innerHTML = enabled.length
      ? enabled
          .map(
            (bundle) =>
              `<label><input type="checkbox" data-quick-bundle value="${esc(bundle.id)}" data-bundle-required="${esc(
                bundle.requiredAddonIds.join(','),
              )}" /> ${esc(bundle.label)}</label>`,
          )
          .join('')
      : '<p class="admin-muted">No add-on bundles are enabled.</p>';
  }
}

async function loadQuickCustomerOptions(): Promise<void> {
  const select = quickField<HTMLSelectElement>('customerId');
  if (!select) return;
  const data = await api<{ customers?: Array<Record<string, unknown>> }>('/api/admin/customers?status=active&limit=200');
  select.innerHTML = `<option value="">New inquiry</option>${(data.customers ?? [])
    .map((customer) => `<option value="${esc(customer.id)}">${esc(
      [customer.first_name, customer.last_name].filter(Boolean).join(' ') || customer.company_name || 'Customer',
    )}${customer.email ? ` - ${esc(customer.email)}` : ''}</option>`)
    .join('')}`;
}

function quickCustomerNote(message: string): void {
  const note = document.querySelector<HTMLElement>('[data-quick-customer-note]');
  if (note) note.textContent = message;
}

async function loadQuickPropertyOptions(customerId: string, selected = ''): Promise<void> {
  const select = quickField<HTMLSelectElement>('propertyId');
  if (!select || !customerId) return;
  const requestSeq = ++quickCustomerRequestSeq;
  const data = await api<{ properties?: Array<Record<string, unknown>> }>(
    `/api/admin/bookings?view=context&customerId=${encodeURIComponent(customerId)}`,
  );
  if (requestSeq !== quickCustomerRequestSeq || quickValue('customerId') !== customerId) return;
  quickPropertyData = data.properties ?? [];
  select.innerHTML = `<option value="">No property selected</option>${quickPropertyData
    .map((property) => `<option value="${esc(property.id)}"${String(property.id) === selected ? ' selected' : ''}>${esc(
      property.label || property.line1 || 'Property',
    )} - ${esc([property.line1, property.city].filter(Boolean).join(', '))}</option>`)
    .join('')}`;
}

function clearQuickSelection(): void {
  quickPropertyData = [];
  for (const name of [
    'customerName',
    'customerEmail',
    'customerPhone',
    'addressLine1',
    'addressUnit',
    'city',
    'postalCode',
    'latitude',
    'longitude',
    'precision',
    'placeId',
    'county',
    'formattedAddress',
    'squareFeet',
    'bedrooms',
    'fullBaths',
    'halfBaths',
    'beds',
  ]) {
    const field = quickField<HTMLInputElement>(name);
    if (field) field.value = '';
  }
  const state = quickField<HTMLSelectElement>('state');
  if (state) state.value = 'FL';
  const propertyType = quickField<HTMLSelectElement>('propertyType');
  if (propertyType) propertyType.value = 'house';
  const pets = quickField<HTMLSelectElement>('pets');
  if (pets) pets.value = 'none';
  const propertySelect = quickField<HTMLSelectElement>('propertyId');
  if (propertySelect) {
    propertySelect.disabled = false;
    propertySelect.innerHTML = '<option value="">Choose a customer first</option>';
  }
  const block = document.querySelector<HTMLElement>('[data-quick-form] [data-admin-address-block]');
  block?.dispatchEvent(new Event('admin-address-reset'));
  window.refreshAdminAddressFields?.(quickForm() ?? document);
  quickCustomerNote('');
}

async function applyQuickCustomer(): Promise<void> {
  const customerId = quickValue('customerId');
  const requestSeq = ++quickCustomerRequestSeq;
  clearQuickSelection();
  syncQuickEngine();
  if (!customerId) return;
  const propertySelect = quickField<HTMLSelectElement>('propertyId');
  if (propertySelect) {
    propertySelect.disabled = true;
    propertySelect.innerHTML = '<option value="">Loading properties...</option>';
  }
  quickCustomerNote('Loading the selected customer and their saved properties...');
  let data: { customer?: Record<string, unknown>; properties?: Array<Record<string, unknown>> };
  try {
    data = await api<{ customer?: Record<string, unknown>; properties?: Array<Record<string, unknown>> }>(
      `/api/admin/bookings?view=context&customerId=${encodeURIComponent(customerId)}`,
    );
  } catch (error) {
    if (requestSeq === quickCustomerRequestSeq && quickValue('customerId') === customerId) {
      quickCustomerNote('This customer could not be loaded. Select them again or refresh the page.');
      throw error;
    }
    return;
  }
  if (requestSeq !== quickCustomerRequestSeq || quickValue('customerId') !== customerId) return;
  const customer = data.customer ?? {};
  const name = [customer.first_name, customer.last_name].filter(Boolean).join(' ').trim();
  const nameField = quickField<HTMLInputElement>('customerName');
  if (nameField) nameField.value = name;
  const emailField = quickField<HTMLInputElement>('customerEmail');
  if (emailField) emailField.value = String(customer.email ?? '');
  const phoneField = quickField<HTMLInputElement>('customerPhone');
  if (phoneField) phoneField.value = String(customer.phone ?? '');
  const properties = data.properties ?? [];
  quickPropertyData = properties;
  if (propertySelect) {
    propertySelect.disabled = false;
    propertySelect.innerHTML = `<option value="">No property selected</option>${properties
      .map((property) => `<option value="${esc(property.id)}">${esc(
        property.label || property.line1 || 'Property',
      )} - ${esc([property.line1, property.city].filter(Boolean).join(', '))}</option>`)
      .join('')}`;
  }
  const primary = properties.find((property) => Number(property.is_primary) === 1)
    ?? (properties.length === 1 ? properties[0] : undefined);
  if (primary && propertySelect) {
    propertySelect.value = String(primary.id);
    applyQuickProperty();
    quickCustomerNote(
      String(customer.email ?? '').trim()
        ? `${name || 'Customer'} loaded with ${properties.length === 1 ? 'their saved property' : 'the primary saved property'}.`
        : `${name || 'Customer'} loaded. No email is on file, so add one before emailing an estimate.`,
    );
  } else if (properties.length > 1) {
    quickCustomerNote('This customer has multiple properties. Choose the service property, or enter a new address.');
  } else {
    quickCustomerNote('This customer has no saved active property. Enter the service address before continuing.');
  }
  syncQuickEngine();
}

function applyQuickProperty(): void {
  const propertyId = quickValue('propertyId');
  const select = quickField<HTMLSelectElement>('propertyId');
  if (!propertyId || !select) return;
  const property = quickPropertyData.find((entry) => String(entry.id) === propertyId);
  const block = document.querySelector<HTMLElement>('[data-quick-form] [data-admin-address-block]');
  block?.dispatchEvent(new Event('admin-address-reset'));
  if (!property) return;
  const set = (name: string, value: unknown): void => {
    const field = quickField<HTMLInputElement>(name);
    if (field) field.value = value === null || value === undefined ? '' : String(value);
  };
  set('addressLine1', property.line1 ?? '');
  set('addressUnit', property.line2 ?? '');
  set('city', property.city ?? '');
  set('state', property.state ?? 'FL');
  set('postalCode', property.postal_code ?? '');
  set('latitude', property.latitude ?? '');
  set('longitude', property.longitude ?? '');
  set('precision', property.precision ?? '');
  const propertyType = quickField<HTMLSelectElement>('propertyType');
  if (propertyType) propertyType.value = String(property.property_type ?? 'house') || 'house';
  const pets = quickField<HTMLSelectElement>('pets');
  if (pets) pets.value = String(property.pets ?? 'none') || 'none';
  set('squareFeet', property.square_feet ?? '');
  set('bedrooms', property.bedrooms ?? '');
  set('fullBaths', property.full_baths ?? '');
  set('halfBaths', property.half_baths ?? '');
  set('beds', property.beds ?? '');
  window.refreshAdminAddressFields?.(quickForm() ?? document);
}

function quickOnSiteMinutes(laborHours: number, crewSize: number): number {
  return scheduledMinutesForCrew(laborHours, crewSize, {
    minimumJobMinutes: bookingConfig.minimumJobMinutes,
    maximumJobMinutes: bookingConfig.maximumJobMinutes,
    efficiency: bookingConfig.crewEfficiency,
    slotMinutes: bookingConfig.slotMinutes,
  });
}

function quickCrewPlanning(laborHours: number | null): string {
  if (!laborHours || laborHours <= 0) return '';
  const rows = [1, 2, 3].map((crewSize) => {
    const minutes = quickOnSiteMinutes(laborHours, crewSize);
    const hourly = Math.floor(minutes / 60);
    const remainder = minutes % 60;
    const duration = remainder ? hourly + 'h ' + String(remainder).padStart(2, '0') + 'm' : hourly + 'h';
    const supported = crewSize <= bookingConfig.maxCrewSize;
    return '<tr><td>' + crewSize + ' cleaner' + (crewSize === 1 ? '' : 's') + (supported ? '' : ' (not currently supported)') + '</td><td style="text-align:right">' + esc(duration) + '</td></tr>';
  }).join('');
  return '<details class="admin-detail-toggle"><summary>Crew planning and on-site time</summary><div class="admin-table-scroll"><table class="admin-table"><thead><tr><th>Crew</th><th>On-site time</th></tr></thead><tbody>' + rows + '</tbody></table></div><p class="admin-muted">Uses the approved crew-efficiency model. The current approved maximum is ' + bookingConfig.maxCrewSize + ' cleaners. A start that would finish after 7:00 PM is not offered; choose an earlier time or a larger approved crew.</p></details>';
}

function renderQuickQuote(quote: QuickQuoteView): void {
  const target = document.querySelector<HTMLElement>('[data-quick-result]');
  if (!target) return;
  if (quote.status !== 'priced') {
    target.innerHTML = '<p class="admin-error">' + esc(quote.message ?? 'This scope needs personal confirmation.') + '</p>';
    return;
  }
  const rows: Array<[string, string]> = [];
  if (quote.cleaningSubtotalCents !== null) rows.push(['Cleaning service', money(quote.cleaningSubtotalCents)]);
  if (quote.extrasSubtotalCents) rows.push(['Extras', money(quote.extrasSubtotalCents)]);
  if (quote.travelAdjustmentCents) rows.push(['Travel adjustment', money(quote.travelAdjustmentCents)]);
  if (quote.discountAmountCents) rows.push([quote.discountLabel ?? 'Discount', '-' + money(quote.discountAmountCents)]);
  rows.push(['Initial visit total', money(quote.totalCents)]);
  const estimateLabel = quickEstimateNumber ? 'Estimate #' + quickEstimateNumber : 'Estimate';
  const initialCrew = quote.crewSize ?? 1;
  const travelNote =
    quote.travel?.oneWayMiles !== null && quote.travel?.oneWayMiles !== undefined
      ? quote.travel.oneWayMiles + ' mi one way' + (quote.travel.verified ? ' verified' : ' preliminary')
      : '';
  const initialBlock =
    '<section data-quick-initial><h3>' + (quote.ongoingPerVisitCents !== null ? 'Initial Deep Cleaning (first visit)' : 'Estimate') + '</h3>' +
    '<p><strong>' + esc(money(quote.totalCents)) + '</strong>' + (quote.range ? ' <span class="admin-muted">(' + esc(money(quote.range.low)) + ' - ' + esc(money(quote.range.high)) + ')</span>' : '') + '</p>' +
    '<p class="admin-muted">' + esc(formatLaborAndSite(quote.laborHours, quote.durationMinutes)) + ' - ' + initialCrew + ' cleaner' + (initialCrew === 1 ? '' : 's') + (travelNote ? ' - ' + esc(travelNote) : '') + '</p>' +
    (quote.entitlement ? '<p class="admin-muted">' + esc(quote.entitlement.label) + ' ' + esc(quote.entitlement.percent) + '% account benefit applied.</p>' : '') +
    '<div class="admin-table-scroll"><table class="admin-table"><tbody>' + rows.map(([label, value]) => '<tr><td>' + esc(label) + '</td><td style="text-align:right">' + esc(value) + '</td></tr>').join('') + '</tbody></table></div>' +
    quickCrewPlanning(quote.laborHours) + '</section>';
  const ongoingBlock =
    quote.ongoingPerVisitCents !== null
      ? '<section data-quick-ongoing style="margin-top:1rem;border-top:1px solid var(--color-border);padding-top:1rem;"><h3>Ongoing ' + esc(titleCase(quote.ongoingFrequency ?? 'visit')) + ' maintenance</h3>' +
        '<p><strong>' + esc(money(quote.ongoingPerVisitCents)) + ' per visit</strong></p>' +
        '<p class="admin-muted">' + esc(formatLaborAndSite(quote.ongoingLaborHours, quote.ongoingDurationMinutes)) + ' - ' + initialCrew + ' cleaner' + (initialCrew === 1 ? '' : 's') + '</p>' +
        '<p class="admin-muted">Starts on the visit after the initial Deep Cleaning. The first visit and ongoing maintenance are separate calculations.</p>' +
        quickCrewPlanning(quote.ongoingLaborHours) + '</section>'
      : '';
  target.innerHTML = '<div class="admin-card"><h3>' + esc(estimateLabel) + '</h3>' + initialBlock + ongoingBlock +
    '<details class="admin-detail-toggle"><summary>Pricing diagnostics</summary><p class="admin-muted">Pricing version ' + esc(quote.pricingVersion) + '</p></details></div>';
}

async function quickCalculate(): Promise<QuickQuoteView | null> {
  const target = document.querySelector<HTMLElement>('[data-quick-result]');
  if (target) target.textContent = 'Calculating with the published pricing...';
  try {
    const result = await api<{ quote?: QuickQuoteView }>('/api/admin/quick-estimates', {
      method: 'POST',
      body: JSON.stringify({ action: 'calculate', ...quickPayload() }),
    });
    const quote = result.quote ?? null;
    quickLastQuote = quote;
    if (quote) renderQuickQuote(quote);
    return quote;
  } catch (error) {
    if (target) target.innerHTML = `<p class="admin-error">${esc(friendly(error))}</p>`;
    return null;
  }
}

async function quickSave(status: 'saved' | 'draft'): Promise<void> {
  const target = document.querySelector<HTMLElement>('[data-quick-result]');
  try {
    const result = await api<{ id: string; status: string; estimateNumber?: string; quote: QuickQuoteView }>('/api/admin/quick-estimates', {
      method: 'POST',
      body: JSON.stringify({ action: 'save', status, ...quickPayload() }),
    });
    quickEstimateId = result.id;
    quickEstimateNumber = result.estimateNumber ?? quickEstimateNumber;
    quickLastQuote = result.quote;
    renderQuickQuote(result.quote);
    if (target) target.insertAdjacentHTML('afterbegin', `<p class="admin-status-message" role="status">${esc(quickEstimateNumber ? `Estimate #${quickEstimateNumber}` : 'Estimate')} ${status === 'draft' ? 'draft ' : ''}saved.</p>`);
    await loadQuickList();
  } catch (error) {
    if (target) target.innerHTML = `<p class="admin-error">${esc(friendly(error))}</p>`;
  }
}

async function loadQuickList(status = '', q = ''): Promise<void> {
  const target = document.querySelector<HTMLElement>('[data-quick-list]');
  if (!target) return;
  const data = await api<{ estimates?: Array<Record<string, unknown>> }>(
    `/api/admin/quick-estimates?view=list&status=${encodeURIComponent(status)}&q=${encodeURIComponent(q)}`,
  );
  renderTable(target, ['Estimate #', 'Updated', 'Customer', 'Service', 'Address', 'Total', 'Status', 'Actions'], (data.estimates ?? []).map((estimate) => [
    esc(estimate.estimate_number ? `#${estimate.estimate_number}` : 'Not assigned'),
    esc(dateTime(estimate.updated_at)),
    esc([estimate.customer_name, estimate.customer_email].filter(Boolean).join(' - ') || [estimate.first_name, estimate.last_name].filter(Boolean).join(' ') || 'Inquiry'),
    esc(titleCase(estimate.engine ?? '')),
    esc(estimate.address_text ?? ''),
    money(estimate.total_cents),
    `<span class="admin-status">${esc(titleCase(estimate.status ?? ''))}</span>`,
    `<div class="admin-actions"><button class="btn btn--ghost btn--small" type="button" data-quick-open="${esc(estimate.id)}">Open</button><a class="btn btn--ghost btn--small" href="/api/admin/quick-estimates?view=pdf&id=${encodeURIComponent(String(estimate.id))}">PDF</a>${estimate.status !== 'converted' && estimate.status !== 'discarded' ? `<button class="btn btn--ghost btn--small" type="button" data-quick-convert="${esc(estimate.id)}">Convert</button><button class="btn btn--ghost btn--small" type="button" data-quick-discard="${esc(estimate.id)}">Discard</button>` : ''}</div>`,
  ]), 'No Quick Estimates yet.');
}

async function openQuickEstimate(id: string): Promise<void> {
  const data = await api<{ estimate?: Record<string, unknown>; input?: Record<string, unknown>; quote?: QuickQuoteView }>(
    `/api/admin/quick-estimates?view=open&id=${encodeURIComponent(id)}`,
  );
  const record = data.estimate;
  const input = data.input;
  if (!record || !input) return;
  quickEstimateId = String(record.id);
  quickEstimateNumber = String(record.estimate_number ?? '');
  const form = quickForm();
  if (!form) return;
  const set = (name: string, value: unknown): void => {
    const field = form.elements.namedItem(name) as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | null;
    if (field) field.value = value === null || value === undefined ? '' : String(value);
  };
  set('customerId', input.customerId ?? record.customer_id ?? '');
  set('branchId', input.branchId ?? record.branch_id ?? 'branch_pensacola');
  set('customerName', input.customerName ?? record.customer_name ?? '');
  set('customerEmail', input.customerEmail ?? record.customer_email ?? '');
  set('customerPhone', input.customerPhone ?? record.customer_phone ?? '');
  set('addressLine1', input.addressLine1 ?? '');
  set('city', input.city ?? '');
  set('state', input.state ?? 'FL');
  set('postalCode', input.postalCode ?? '');
  set('serviceDate', input.serviceDate ?? '');
  set('engine', input.engine ?? 'residential');
  set('serviceType', input.serviceType ?? 'standard');
  set('propertyType', input.propertyType ?? 'house');
  set('squareFeet', input.squareFeet ?? '');
  set('bedrooms', input.bedrooms ?? '');
  set('fullBaths', input.fullBaths ?? '');
  set('halfBaths', input.halfBaths ?? '');
  set('beds', input.beds ?? '');
  set('pets', input.pets ?? 'none');
  set('condition', input.condition ?? 'maintained');
  set('lastClean', input.lastClean ?? 'within_month');
  set('frequency', input.frequency ?? 'one_time');
  set('promotionCode', input.promotionCode ?? '');
  set('notes', input.notes ?? '');
  set('facilityType', (input.facility as Record<string, unknown> | undefined)?.facilityType ?? 'office');
  set('cleanableSqft', (input.facility as Record<string, unknown> | undefined)?.cleanableSqft ?? '');
  set('restroomFixtures', (input.facility as Record<string, unknown> | undefined)?.restroomFixtures ?? '');
  set('facilityCondition', (input.facility as Record<string, unknown> | undefined)?.condition ?? 'average');
  set('traffic', (input.facility as Record<string, unknown> | undefined)?.traffic ?? 'average');
  set('flooring', (input.facility as Record<string, unknown> | undefined)?.flooring ?? 'mixed');
  set('facilityFrequency', (input.facility as Record<string, unknown> | undefined)?.frequency ?? 'weekly');
  const supportive = form.elements.namedItem('supportiveEligible') as HTMLInputElement | null;
  if (supportive) supportive.checked = Boolean(input.supportiveEligible);
  await loadQuickPropertyOptions(String(input.customerId ?? ''), String(input.propertyId ?? ''));
  syncQuickEngine();
  if (data.quote) {
    quickLastQuote = data.quote;
    renderQuickQuote(data.quote);
  }
  form.scrollIntoView({ block: 'start', behavior: 'smooth' });
}

async function quickDiscard(): Promise<void> {
  if (!quickEstimateId) throw new Error('Save the estimate before discarding it.');
  if (!(await adminConfirm({ title: 'Discard this Quick Estimate?', body: '<p>The estimate stays in the audit record and is never hard-deleted.</p>', confirmLabel: 'Discard estimate', danger: true }))) return;
  await api('/api/admin/quick-estimates', { method: 'POST', body: JSON.stringify({ action: 'discard', id: quickEstimateId }) });
  await loadQuickList();
  quickEstimateId = '';
  quickEstimateNumber = '';
  quickForm()?.reset();
  const target = document.querySelector<HTMLElement>('[data-quick-result]');
  if (target) target.innerHTML = '<p class="admin-muted">Estimate discarded.</p>';
}

async function quickDownloadPdf(): Promise<void> {
  const headers = new Headers({ 'Content-Type': 'application/json', Accept: 'application/pdf' });
  if (csrf) headers.set('X-CSRF-Token', csrf);
  const response = await fetch('/api/admin/quick-estimates', {
    method: 'POST',
    headers,
    credentials: 'same-origin',
    body: JSON.stringify({ action: 'pdf', ...quickPayload() }),
  });
  if (!response.ok) {
    const result = (await response.json().catch(() => ({}))) as { error?: string };
    throw new Error(result.error ?? `HTTP ${response.status}`);
  }
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `quick-estimate-${quickEstimateId || 'draft'}.pdf`;
  anchor.click();
  URL.revokeObjectURL(url);
}

async function quickEmail(): Promise<void> {
  if (!quickEstimateId) throw new Error('Save the estimate before emailing it.');
  const result = await api<{ status?: string }>('/api/admin/quick-estimates', {
    method: 'POST',
    body: JSON.stringify({
      action: 'email',
      id: quickEstimateId,
      email: quickValue('customerEmail'),
    }),
  });
  const target = document.querySelector<HTMLElement>('[data-quick-result]');
  if (target) target.insertAdjacentHTML('afterbegin', `<p class="admin-status-message" role="status">${result.status === 'sent' ? 'Estimate emailed.' : 'Estimate email not sent.'}</p>`);
}

async function quickConvertTimes(): Promise<void> {
  const form = document.querySelector<HTMLFormElement>('[data-quick-convert]');
  const status = document.querySelector<HTMLElement>('[data-quick-convert-status]');
  if (!form || !status) return;
  const data = new FormData(form);
  const date = String(data.get('date') ?? '');
  const customerId = quickValue('customerId');
  const propertyId = quickValue('propertyId');
  if (!customerId || !propertyId) {
    status.textContent = 'Assign the estimate to a customer and property before converting.';
    return;
  }
  if (!date) {
    status.textContent = 'Choose a date first.';
    return;
  }
  if (!quickLastQuote) {
    status.textContent = 'Recalculate the estimate after changing inputs before checking availability.';
    return;
  }
  const crewSize = Math.min(bookingConfig.maxCrewSize, Math.max(1, Math.round(Number(data.get('crewSize')) || 1)));
  const durationMinutes = quickLastQuote.laborHours && quickLastQuote.laborHours > 0
    ? quickOnSiteMinutes(quickLastQuote.laborHours, crewSize)
    : quickLastQuote.durationMinutes ?? 120;
  status.textContent = 'Checking real availability...';
  try {
    const result = await api<{ availability?: { ok: boolean; reason?: string; slots: Array<{ start: string; end: string; label: string }> } }>(
      `/api/admin/bookings?view=availability&customerId=${encodeURIComponent(customerId)}&propertyId=${encodeURIComponent(propertyId)}&date=${encodeURIComponent(date)}&durationMinutes=${encodeURIComponent(String(durationMinutes))}&crewSize=${encodeURIComponent(String(crewSize))}`,
    );
    const availability = result.availability;
    const select = form.elements.namedItem('start') as HTMLSelectElement | null;
    if (!availability?.ok) {
      status.textContent = `No availability: ${friendly(availability?.reason ?? 'unavailable')}`;
      return;
    }
    if (select) {
      select.innerHTML = `<option value="">Choose a time</option>${availability.slots.map((slot) => `<option value="${esc(slot.start)}" data-end="${esc(slot.end)}">${esc(slot.label)}</option>`).join('')}`;
    }
    status.textContent = `${availability.slots.length} real appointment time(s) available.`;
  } catch (error) {
    status.textContent = friendly(error);
  }
}

async function loadQuickEstimate(): Promise<void> {
  renderQuickOptionLists();
  await loadQuickCustomerOptions();
  const promotionSelect = quickField<HTMLSelectElement>('promotionCode');
  if (promotionSelect) {
    const data = await api<{ promotions?: Array<Record<string, unknown>> }>('/api/admin/promotions');
    const active = (data.promotions ?? []).filter((promotion) =>
      promotion.editable !== false && ['active'].includes(String(promotion.displayStatus ?? promotion.status ?? '')),
    );
    promotionSelect.innerHTML = `<option value="">Automatic eligible benefit</option>${active.map((promotion) => `<option value="${esc(promotion.code)}">${esc(promotion.name)} (${esc(promotion.code)})</option>`).join('')}`;
  }
  syncQuickEngine();
  const form = quickForm();
  if (form && form.dataset.quickStaleBound !== '1') {
    form.dataset.quickStaleBound = '1';
    form.addEventListener('input', () => {
      if (!quickLastQuote) return;
      quickLastQuote = null;
      const target = document.querySelector<HTMLElement>('[data-quick-result]');
      if (target && target.querySelector('[data-quick-initial]') && !target.querySelector('[data-quick-stale]')) {
        target.insertAdjacentHTML('afterbegin', '<p class="admin-status-message" data-quick-stale role="status">Inputs changed. Recalculate before saving, emailing or converting this estimate.</p>');
      }
    });
  }
  await loadQuickList();
}

interface DispatchTeamMember {
  id: string;
  name: string;
  status: string;
  bookable: boolean;
  role: string;
  services?: string[];
  equipment?: string[];
  transportMode: string;
  canDrive: boolean;
  seats: number;
  canTransportEquipment: boolean;
  maxWeeklyHours: number;
  overtimeApproved: boolean;
  workdays?: number[];
  workdayStart?: string;
  workdayEnd?: string;
  originConfigured: boolean;
  originAddress: string;
  originLat: number | null;
  originLng: number | null;
  altOriginAddress: string;
  altOriginLat: number | null;
  altOriginLng: number | null;
  notes: string;
  readiness?: string[];
  onboarding?: { satisfied: boolean; bundleCode?: string; missing: string[] };
}

interface DispatchDashboard {
  branchId: string;
  timezone: string;
  settings: {
    mode: string;
    autoAssignEnabled: boolean;
    reassignmentRecommendations: boolean;
    customerReschedulingRecommendations: boolean;
    paused: boolean;
    minSavingsCents: number;
    maxCandidates: number;
    vehicleCostCentsPerMile: number;
    travelPayPercent: number;
    weights: Record<string, number>;
  };
  counts: {
    unassigned: number;
    assignedToday: number;
    autoAssignedToday: number;
    pendingRecommendations: number;
    coverageExceptions: number;
    team: number;
    dispatchReady: number;
  };
  unassigned: Array<Record<string, unknown>>;
  recommendations: Array<Record<string, unknown>>;
  exceptions: Array<Record<string, unknown>>;
  decisions: Array<Record<string, unknown>>;
  lanes: Array<{ id: string; name: string; jobs: Array<Record<string, unknown>> }>;
  team: DispatchTeamMember[];
  metadata: {
    services: Array<{ code: string; label: string }>;
    equipment: Array<{ code: string; label: string }>;
    branches: Array<{ id: string; name: string; timezone: string }>;
  };
}

let dispatchTeam: DispatchTeamMember[] = [];

function dispatchMemberName(id: string): string {
  return dispatchTeam.find((member) => member.id === id)?.name ?? id;
}

function dispatchTeamNames(value: unknown): string {
  return Array.isArray(value) ? value.map((id) => dispatchMemberName(String(id))).join(', ') : '';
}

function dispatchBranchValue(): string {
  return document.querySelector<HTMLSelectElement>('[data-dispatch-branch]')?.value || actor?.branchId || 'branch_pensacola';
}

function dispatchResult(message: string, kind: 'ok' | 'error' = 'ok'): void {
  const target = document.querySelector<HTMLElement>('[data-dispatch-result]');
  if (!target) return;
  target.textContent = message;
  target.className = kind === 'error' ? 'admin-error' : 'admin-status-message';
}

function dispatchSettingsForm(): HTMLFormElement | null {
  return document.querySelector<HTMLFormElement>('[data-dispatch-settings]');
}

function dispatchProfileForm(): HTMLFormElement | null {
  return document.querySelector<HTMLFormElement>('[data-dispatch-profile]');
}

function setDispatchProfile(memberId: string): void {
  const form = dispatchProfileForm();
  const member = dispatchTeam.find((entry) => entry.id === memberId);
  if (!form || !member) return;
  const field = (name: string): HTMLInputElement | HTMLSelectElement | null =>
    form.elements.namedItem(name) as HTMLInputElement | HTMLSelectElement | null;
  const set = (name: string, value: unknown): void => {
    const input = field(name);
    if (input) input.value = value === null || value === undefined ? '' : String(value);
  };
  const block = form.querySelector<HTMLElement>('[data-admin-address-block]');
  block?.dispatchEvent(new Event('admin-address-reset'));
  set('memberId', member.id);
  set('transportMode', member.transportMode);
  set('seats', member.seats);
  set('maxWeeklyHours', member.maxWeeklyHours);
  set('workdayStart', member.workdayStart ?? '07:00');
  set('workdayEnd', member.workdayEnd ?? '18:00');
  set('notes', member.notes);
  for (const box of form.querySelectorAll<HTMLInputElement>('input[name="workdays"]')) box.checked = (member.workdays ?? []).includes(Number(box.value));
  const drive = field('canDrive');
  if (drive instanceof HTMLInputElement) drive.checked = member.canDrive;
  const equipment = field('canTransportEquipment');
  if (equipment instanceof HTMLInputElement) equipment.checked = member.canTransportEquipment;
  const overtime = field('overtimeApproved');
  if (overtime instanceof HTMLInputElement) overtime.checked = member.overtimeApproved;
  for (const box of form.querySelectorAll<HTMLInputElement>('input[name="services"]')) box.checked = (member.services ?? []).includes(box.value);
  for (const box of form.querySelectorAll<HTMLInputElement>('input[name="equipment"]')) box.checked = (member.equipment ?? []).includes(box.value);
  set('addressLine1', member.originAddress);
  set('latitude', member.originLat);
  set('longitude', member.originLng);
  const status = form.querySelector<HTMLElement>('[data-admin-address-status]');
  if (status) {
    status.textContent = member.originConfigured
      ? 'Verified dispatch origin is saved.'
      : 'No dispatch origin is saved. Automatic assignment will block until verified.';
    status.className = 'admin-address-status admin-address-status--muted';
  }
  const readiness = document.querySelector<HTMLElement>('[data-dispatch-readiness]');
  if (readiness) {
    const labels: Record<string, string> = {
      employee_inactive: 'Employee is inactive.',
      employee_not_bookable: 'Employee is not bookable.',
      service_qualifications_missing: 'No approved service qualifications.',
      equipment_qualifications_missing: 'No approved equipment.',
      transport_not_configured: 'Transportation is not configured.',
      dispatch_origin_missing: 'No verified dispatch origin.',
      availability_missing: 'No regular workdays.',
      onboarding_requirements_missing: 'Employee onboarding requirements are incomplete.',
    };
    const reasons = member.readiness ?? [];
    const missing = member.onboarding?.missing ?? [];
    readiness.innerHTML = reasons.length === 0
      ? '<p class="admin-dispatch-good"><strong>Dispatch-ready.</strong> This employee has the recorded qualifications, equipment, transport, origin, availability and onboarding clearance required for automatic assignment.</p>'
      : '<div class="admin-dispatch-warning"><strong>Not dispatch-ready.</strong><ul>' +
        reasons.map((reason) => '<li>' + esc(labels[reason] ?? reason) + '</li>').join('') +
        (missing.length ? '<li>Missing documents: ' + esc(missing.join(', ')) + '</li>' : '') +
        '</ul></div>';
  }
}

function showDispatchTab(tab: string): void {
  const active = ['board', 'team', 'coverage', 'settings', 'history'].includes(tab) ? tab : 'board';
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-dispatch-tab]')) {
    if (button.dataset.dispatchTab === active) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  for (const section of document.querySelectorAll<HTMLElement>('[data-dispatch-section]')) {
    section.hidden = section.dataset.dispatchSection !== active;
  }
}

for (const button of document.querySelectorAll<HTMLButtonElement>('[data-dispatch-tab]')) {
  button.addEventListener('click', () => showDispatchTab(button.dataset.dispatchTab ?? 'board'));
}
showDispatchTab('board');

async function loadDispatch(): Promise<void> {
  const branchSelect = document.querySelector<HTMLSelectElement>('[data-dispatch-branch]');
  if (!branchSelect) return;
  const branchId = branchSelect.value || actor?.branchId || 'branch_pensacola';
  const data = await api<DispatchDashboard>('/api/admin/dispatch?branchId=' + encodeURIComponent(branchId));
  dispatchTeam = data.team;
  if (branchSelect.options.length <= 1) {
    branchSelect.innerHTML = data.metadata.branches
      .map((branch) => '<option value="' + esc(branch.id) + '">' + esc(branch.name) + ' - ' + esc(branch.timezone) + '</option>')
      .join('');
  }
  branchSelect.value = branchId;
  const hiddenBranch = dispatchProfileForm()?.elements.namedItem('branchId') as HTMLInputElement | null;
  if (hiddenBranch) hiddenBranch.value = branchId;
  const form = dispatchSettingsForm();
  if (form) {
    const field = (name: string): HTMLInputElement | HTMLSelectElement | null =>
      form.elements.namedItem(name) as HTMLInputElement | HTMLSelectElement | null;
    const mode = field('mode');
    if (mode) mode.value = data.settings.mode;
    for (const [name, value] of [
      ['autoAssignEnabled', data.settings.autoAssignEnabled],
      ['paused', data.settings.paused],
      ['reassignmentRecommendations', data.settings.reassignmentRecommendations],
    ] as Array<[string, boolean]>) {
      const box = field(name);
      if (box instanceof HTMLInputElement) box.checked = value;
    }
    const savings = field('minSavingsCents');
    if (savings) savings.value = String(data.settings.minSavingsCents / 100);
    const maxCandidates = field('maxCandidates');
    if (maxCandidates) maxCandidates.value = String(data.settings.maxCandidates);
    const mileage = field('vehicleCostCentsPerMile');
    if (mileage) mileage.value = String(data.settings.vehicleCostCentsPerMile);
    const travel = field('travelPayPercent');
    if (travel) travel.value = String(data.settings.travelPayPercent);
  }
  const weights = document.querySelector<HTMLFormElement>('[data-dispatch-weights]');
  if (weights) {
    for (const [name, value] of Object.entries(data.settings.weights)) {
      const input = weights.elements.namedItem(name) as HTMLInputElement | null;
      if (input) input.value = String(value);
    }
  }
  const kpis = document.querySelector<HTMLElement>('[data-dispatch-kpis]');
  if (kpis) {
    kpis.innerHTML = [
      ['Unassigned', data.counts.unassigned],
      ['Assigned today', data.counts.assignedToday],
      ['Auto-assigned today', data.counts.autoAssignedToday],
      ['Recommendations', data.counts.pendingRecommendations],
      ['Coverage exceptions', data.counts.coverageExceptions],
      ['Dispatch-ready staff', data.counts.dispatchReady + '/' + data.counts.team],
    ].map(([label, value]) =>
      '<div class="admin-dispatch-kpi"><strong>' + esc(value) + '</strong><span>' + esc(label) + '</span></div>',
    ).join('');
  }
  const unassigned = document.querySelector<HTMLElement>('[data-admin-dispatch-unassigned]');
  if (unassigned) {
    const ready = data.team.filter((member) => (member.readiness ?? []).length === 0);
    unassigned.innerHTML = data.unassigned.length
      ? `<p class="admin-muted">Select the full crew for each job. The server validates the exact crew set, qualifications, travel, branch and time before assigning. Customer appointment times never change.</p><div class="admin-dispatch-unassigned">${data.unassigned
          .map((job) => {
            const crewSize = Math.max(1, Number(job.crewSize ?? 1));
            const options = ready.length
              ? `<div class="admin-dispatch-crew" data-dispatch-crew="${esc(String(job.id))}">${ready
                  .map(
                    (member) =>
                      `<label><input type="checkbox" data-dispatch-crew-member="${esc(String(job.id))}" value="${esc(member.id)}" /> <span><strong>${esc(member.name)}</strong> <span class="admin-muted">${esc(titleCase(member.role))} · ${esc(member.workdayStart ?? '07:00')}–${esc(member.workdayEnd ?? '18:00')}</span></span></label>`,
                  )
                  .join('')}</div><button class="btn btn--primary btn--small" type="button" data-admin-action="dispatch-assign" data-id="${esc(String(job.id))}">Assign selected crew</button>`
              : '<span class="admin-muted">No dispatch-ready cleaner. Complete a team profile first.</span>';
            return `<div class="admin-dispatch-job-card"><div><strong>${esc(String(job.reference ?? ''))}</strong><p class="admin-muted">${esc(dateTime(job.startAt, branchId))} · ${esc(String(job.customer ?? 'Customer'))} · ${esc(String(job.location ?? ''))} · ${esc(String(job.serviceCode ?? ''))} · crew ${crewSize}</p></div>${options}</div>`;
          })
          .join('')}</div>`
      : '<p class="admin-muted">No unassigned jobs in the dispatch window.</p>';
  }
  const recommendations = document.querySelector<HTMLElement>('[data-admin-dispatch-recommendations]');
  if (recommendations) {
    recommendations.innerHTML = data.recommendations.length
      ? data.recommendations.map((entry) =>
          '<div class="admin-record"><p><strong>' + esc(entry.reference ?? entry.appointment_id) + '</strong> - ' + esc(entry.reason ?? '') + '</p>' +
          '<p class="admin-muted">Current: ' + esc(dispatchTeamNames(entry.currentTeam)) + ' | Proposed: ' + esc(dispatchTeamNames(entry.chosenTeam)) + '</p>' +
          '<div class="admin-actions"><button class="btn btn--primary btn--small" type="button" data-admin-action="dispatch-approve" data-id="' + esc(entry.id) + '">Approve</button>' +
          '<button class="btn btn--ghost btn--small" type="button" data-admin-action="dispatch-reject" data-id="' + esc(entry.id) + '">Reject</button>' +
          '<button class="btn btn--ghost btn--small" type="button" data-admin-action="dispatch-defer" data-id="' + esc(entry.id) + '">Defer</button></div></div>',
        ).join('')
      : '<p class="admin-muted">No pending reassignment recommendations. Existing assignments are never changed automatically.</p>';
  }
  const exceptions = document.querySelector<HTMLElement>('[data-admin-dispatch-exceptions]');
  if (exceptions) {
    exceptions.innerHTML = data.exceptions.length
      ? data.exceptions.map((entry) =>
          '<div class="admin-dispatch-warning"><strong>' + esc(entry.reference ?? entry.appointment_id) + '</strong> - ' + esc(entry.reason ?? 'Coverage exception') + '</div>',
        ).join('')
      : '<p class="admin-muted">No open coverage exceptions.</p>';
  }
  const lanes = document.querySelector<HTMLElement>('[data-admin-dispatch-lanes]');
  if (lanes) {
    lanes.innerHTML = '<div class="admin-dispatch-lanes">' + data.lanes.map((lane) =>
      '<div class="admin-dispatch-lane"><h4>' + esc(lane.name) + '</h4>' + (lane.jobs.length
        ? lane.jobs.map((job) =>
            '<div class="admin-dispatch-job"><strong>' + esc(dateTime(job.startAt, branchId)) + ' - ' + esc(job.reference) + '</strong>' +
            '<span>' + esc(job.customer) + ' - ' + esc(job.location) + '</span></div>',
          ).join('')
        : '<p class="admin-muted">No jobs in this window.</p>') + '</div>',
    ).join('') + '</div>';
  }
  const log = document.querySelector<HTMLElement>('[data-admin-dispatch-log]');
  if (log) {
    renderTable(log, ['Created', 'Job', 'Decision', 'Status', 'Calendar', 'Reason', 'Alternatives', 'Action'], data.decisions.map((entry) => [
      esc(dateTime(entry.createdAt, branchId)),
      esc(entry.reference ?? entry.appointmentId),
      esc(titleCase(entry.kind)),
      esc(titleCase(entry.status)),
      esc(entry.calendarStatus ?? '-'),
      esc(entry.reason ?? '-'),
      esc(entry.candidateNames || '-'),
      entry.calendarStatus === 'failed'
        ? '<button class="btn btn--ghost btn--small" type="button" data-admin-action="dispatch-retry-calendar" data-id="' + esc(entry.id) + '">Retry calendar</button>'
        : '-',
    ]), 'No dispatch decisions recorded yet.');
  }
  const profileSelect = document.querySelector<HTMLSelectElement>('[data-dispatch-profile-select]');
  if (profileSelect) {
    const selected = profileSelect.value;
    profileSelect.innerHTML = '<option value="">Choose a team member</option>' + data.team
      .map((member) => '<option value="' + esc(member.id) + '">' + esc(member.name) + ' - ' + esc(member.status) + '</option>')
      .join('');
    if (selected && data.team.some((member) => member.id === selected)) {
      profileSelect.value = selected;
      setDispatchProfile(selected);
    }
  }
}

async function dispatchAction(body: Record<string, unknown>): Promise<void> {
  try {
    const result = await api<{ summary?: Record<string, unknown> }>('/api/admin/dispatch', {
      method: 'POST',
      body: JSON.stringify({ ...body, branchId: dispatchBranchValue() }),
    });
    const summary = result.summary;
    if (summary) {
      dispatchResult(
        'Scanned ' + String(summary.scanned ?? 0) +
        ' jobs, assigned ' + String(summary.assigned ?? 0) +
        ', exceptions ' + String(summary.exceptions ?? 0) +
        ', recommendations ' + String(summary.recommendations ?? 0) + '.',
      );
    } else {
      dispatchResult('Dispatch updated.');
    }
    await loadDispatch();
  } catch (error) {
    dispatchResult(friendly(error), 'error');
  }
}

document.querySelector<HTMLSelectElement>('[data-dispatch-branch]')?.addEventListener('change', () => {
  void loadDispatch().catch((error) => setAppError(friendly(error)));
});

document.querySelector<HTMLSelectElement>('[data-dispatch-profile-select]')?.addEventListener('change', (event) => {
  const value = (event.target as HTMLSelectElement).value;
  if (value) setDispatchProfile(value);
});

dispatchSettingsForm()?.addEventListener('submit', (event) => {
  event.preventDefault();
  const form = event.currentTarget as HTMLFormElement;
  const data = new FormData(form);
  void dispatchAction({
    action: 'update_settings',
    mode: String(data.get('mode') ?? 'analysis_only'),
    autoAssignEnabled: data.get('autoAssignEnabled') === 'on',
    paused: data.get('paused') === 'on',
    reassignmentRecommendations: data.get('reassignmentRecommendations') === 'on',
    customerReschedulingRecommendations: false,
    minSavingsCents: Math.round(Number(data.get('minSavingsCents') ?? 0) * 100),
    maxCandidates: Number(data.get('maxCandidates') ?? 8),
    vehicleCostCentsPerMile: Number(data.get('vehicleCostCentsPerMile') ?? 0),
    travelPayPercent: Number(data.get('travelPayPercent') ?? 0),
  });
});

document.querySelector<HTMLFormElement>('[data-dispatch-weights]')?.addEventListener('submit', (event) => {
  event.preventDefault();
  const form = event.currentTarget as HTMLFormElement;
  const data = new FormData(form);
  void dispatchAction({
    action: 'update_settings',
    weights: {
      travel: Number(data.get('travel') ?? 1),
      miles: Number(data.get('miles') ?? 0.2),
      labor: Number(data.get('labor') ?? 0.1),
      workload: Number(data.get('workload') ?? 0.5),
      continuity: Number(data.get('continuity') ?? 12),
      shared: Number(data.get('shared') ?? 0),
    },
  });
});

dispatchProfileForm()?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget as HTMLFormElement;
  const data = new FormData(form);
  const memberId = String(data.get('memberId') ?? '');
  if (!memberId) {
    dispatchResult('Choose a team member before saving a dispatch profile.', 'error');
    return;
  }
  const services = [...form.querySelectorAll<HTMLInputElement>('input[name="services"]:checked')].map((box) => box.value);
  const equipment = [...form.querySelectorAll<HTMLInputElement>('input[name="equipment"]:checked')].map((box) => box.value);
  try {
    await api('/api/admin/dispatch', {
      method: 'POST',
      body: JSON.stringify({
        action: 'update_profile',
        branchId: dispatchBranchValue(),
        memberId,
        services,
        equipment,
        transportMode: String(data.get('transportMode') ?? 'unknown'),
        canDrive: data.get('canDrive') === 'on',
        seats: Number(data.get('seats') ?? 0),
        canTransportEquipment: data.get('canTransportEquipment') === 'on',
        maxWeeklyHours: Number(data.get('maxWeeklyHours') ?? 40),
        overtimeApproved: data.get('overtimeApproved') === 'on',
        workdays: [...form.querySelectorAll<HTMLInputElement>('input[name="workdays"]:checked')].map((box) => Number(box.value)),
        workdayStart: String(data.get('workdayStart') ?? '07:00'),
        workdayEnd: String(data.get('workdayEnd') ?? '18:00'),
        originAddress: String(data.get('addressLine1') ?? ''),
        originLat: data.get('latitude') ? Number(data.get('latitude')) : null,
        originLng: data.get('longitude') ? Number(data.get('longitude')) : null,
        originPlaceId: String(data.get('placeId') ?? ''),
        notes: String(data.get('notes') ?? ''),
      }),
    });
    dispatchResult('Dispatch profile saved for ' + dispatchMemberName(memberId) + '.');
    await loadDispatch();
  } catch (error) {
    dispatchResult(friendly(error), 'error');
  }
});

interface CareerApplication {
  id: string;
  reference: string;
  created_at: string;
  name: string;
  first_name?: string;
  last_name?: string;
  email: string;
  phone: string;
  city?: string;
  postal_code?: string;
  experience_level: string;
  desired_role: string;
  position_code?: string;
  branch_preference: string;
  branch_id?: string | null;
  availability: string;
  transportation: string;
  employment_type?: string;
  desired_weekly_hours?: number | null;
  pipeline_status?: string;
  status: string;
  notes: string;
  interview_at?: string | null;
  interview_notes?: string;
  follow_up_at?: string | null;
  converted_team_member_id?: string | null;
  resume_key: string;
  resume_name: string;
  hiring_notified_at?: string | null;
  applicant_notified_at?: string | null;
}

let careerApplications: CareerApplication[] = [];
let careerStatuses: Array<{ value: string; label: string }> = [];

function careerStatusLabel(value: string): string {
  return careerStatuses.find((entry) => entry.value === value)?.label ?? titleCase(String(value ?? ''));
}

function careerBranchLabel(value: string): string {
  if (value === 'pensacola' || value === 'branch_pensacola') return 'Pensacola';
  if (value === 'tampa' || value === 'branch_tampa') return 'Tampa future interest';
  return value === 'either' ? 'Either branch' : titleCase(value);
}

async function loadCareers(status?: string): Promise<void> {
  if (status !== undefined && status !== careerPage.status) {
    careerPage.status = status;
    careerPage.offset = 0;
  }
  const target = document.querySelector<HTMLElement>('[data-careers-list]');
  if (!target) return;
  const params = new URLSearchParams({
    status: careerPage.status,
    branch: careerPage.branch,
    position: careerPage.position,
    availability: careerPage.availability,
    q: careerPage.q,
    limit: String(careerPage.limit),
    offset: String(careerPage.offset),
    sort: careerPage.sort,
  });
  const data = await api<{
    applications?: CareerApplication[];
    total?: number;
    limit?: number;
    offset?: number;
    statuses?: Array<{ value: string; label: string }>;
  }>('/api/admin/careers?' + params.toString());
  careerApplications = data.applications ?? [];
  if (data.statuses?.length) careerStatuses = data.statuses;
  renderPager(document.querySelector<HTMLElement>('[data-careers-pagination]'), data, 'careers-page');
  renderTable(target, ['Submitted', 'Applicant', 'Position', 'Branch', 'Availability', 'Status', 'Action'], careerApplications.map((application) => [
    esc(dateTime(application.created_at)),
    '<strong>' + esc(application.name) + '</strong><br /><span class="admin-muted">' + esc(application.email) + ' - ' + esc(application.reference) + '</span>',
    esc(titleCase(application.position_code || application.desired_role)),
    esc(careerBranchLabel(application.branch_preference)),
    esc(application.availability || '-'),
    esc(careerStatusLabel(application.pipeline_status || application.status)),
    '<button class="btn btn--ghost btn--small" type="button" data-admin-action="career-open" data-id="' + esc(application.id) + '">Open</button>',
  ]), 'No career applications have been received yet.');
  void loadRecruitmentOptions().catch(() => undefined);
}

async function openCareer(id: string): Promise<void> {
  const data = await api<{
    application?: CareerApplication;
    interviews?: Array<Record<string, unknown>>;
    statuses?: Array<{ value: string; label: string }>;
  }>('/api/admin/careers?view=detail&id=' + encodeURIComponent(id));
  const application = data.application;
  if (data.statuses?.length) careerStatuses = data.statuses;
  const target = document.querySelector<HTMLElement>('[data-career-detail]');
  if (!application || !target) return;
  const status = String(application.pipeline_status || application.status || 'new');
  const interviews = data.interviews ?? [];
  target.innerHTML = '<div class="admin-card"><div class="admin-detail-head"><h2 class="admin-section-title">' + esc(application.name) + '</h2><span class="admin-status">' + esc(careerStatusLabel(status)) + '</span></div>' +
    '<dl class="admin-definition"><dt>Reference</dt><dd>' + esc(application.reference) + '</dd><dt>Email</dt><dd><a href="mailto:' + esc(application.email) + '">' + esc(application.email) + '</a></dd><dt>Phone</dt><dd>' + esc(application.phone) + '</dd><dt>City / ZIP</dt><dd>' + esc([application.city, application.postal_code].filter(Boolean).join(' ') || '-') + '</dd><dt>Experience</dt><dd>' + esc(titleCase(application.experience_level)) + '</dd><dt>Position</dt><dd>' + esc(titleCase(application.position_code || application.desired_role)) + '</dd><dt>Branch</dt><dd>' + esc(careerBranchLabel(application.branch_preference)) + '</dd><dt>Transportation</dt><dd>' + esc(titleCase(application.transportation)) + '</dd><dt>Employment</dt><dd>' + esc(titleCase(application.employment_type || 'either')) + (application.desired_weekly_hours ? ' - ' + esc(application.desired_weekly_hours) + ' hrs/week' : '') + '</dd><dt>Availability</dt><dd>' + esc(application.availability) + '</dd><dt>Resume</dt><dd>' + (application.resume_key ? '<a class="btn btn--ghost btn--small" href="/api/admin/careers?view=resume&id=' + encodeURIComponent(application.id) + '">Download private copy</a>' : 'Not attached') + '</dd></dl>' +
    (application.converted_team_member_id ? '<p class="admin-status">Converted to employee ' + esc(application.converted_team_member_id) + '</p><div class="admin-actions"><button class="btn btn--secondary btn--small" type="button" data-admin-action="career-open-employee" data-id="' + esc(application.converted_team_member_id) + '">Open employee file</button></div>' : '') +
    '<form class="admin-form" data-career-update><input type="hidden" name="applicationId" value="' + esc(application.id) + '" /><label>Status <select name="status">' + careerStatuses.map((entry) => '<option value="' + esc(entry.value) + '"' + (entry.value === status ? ' selected' : '') + '>' + esc(entry.label) + '</option>').join('') + '</select></label><label>Private notes <textarea name="notes" rows="4">' + esc(application.notes) + '</textarea></label><button class="btn btn--primary btn--small" type="submit">Save application</button></form>' +
    '<div class="admin-grid" style="margin-top:1rem;"><div><h3>Record an interview</h3><form class="admin-inline-form" data-career-interview><input type="hidden" name="applicationId" value="' + esc(application.id) + '" /><label>When <input name="scheduledAt" type="datetime-local" required /></label><label>Interviewer <input name="interviewer" maxlength="160" /></label><label>Notes <input name="notes" maxlength="3000" /></label><select name="outcome"><option value="">Outcome pending</option><option value="completed">Completed</option><option value="advance">Advance</option><option value="not_selected">Not selected</option></select><button class="btn btn--secondary btn--small" type="submit">Save interview</button></form></div><div><h3>Follow-up and communication</h3><form class="admin-inline-form" data-career-followup><input type="hidden" name="applicationId" value="' + esc(application.id) + '" /><label>Follow-up date <input name="followUpAt" type="date" value="' + esc(application.follow_up_at?.slice(0, 10) ?? '') + '" /></label><button class="btn btn--secondary btn--small" type="submit">Save follow-up</button></form><form class="admin-inline-form" data-career-email><input type="hidden" name="applicationId" value="' + esc(application.id) + '" /><label>Applicant email <select name="template"><option value="interview_request">Interview request</option><option value="follow_up">Follow-up</option><option value="not_selected">Not selected</option><option value="custom">Custom message</option></select></label><label>Custom subject <input name="subject" maxlength="160" /></label><label>Custom message <textarea name="message" rows="2" maxlength="5000"></textarea></label><button class="btn btn--secondary btn--small" type="submit">Send email</button></form>' + (!application.converted_team_member_id ? '<button class="btn btn--primary btn--small" type="button" data-admin-action="career-convert" data-id="' + esc(application.id) + '">Convert to employee profile</button>' : '') + '</div></div>' +
    (interviews.length ? '<h3>Interview history</h3><div class="admin-history">' + interviews.map((entry) => '<div class="admin-record"><p><strong>' + esc(String(entry.scheduled_at || entry.created_at || '')) + '</strong> - ' + esc(String(entry.outcome || 'recorded')) + '</p><p class="admin-muted">' + esc(String(entry.interviewer || 'Interviewer not recorded')) + ' - ' + esc(String(entry.notes || 'No notes')) + '</p></div>').join('') + '</div>' : '') +
    '<p class="admin-muted">Application acknowledgment: ' + (application.applicant_notified_at ? 'provider accepted ' + esc(dateTime(application.applicant_notified_at)) : 'not confirmed') + '</p>' +
    (!application.applicant_notified_at ? '<div class="admin-actions"><button class="btn btn--secondary btn--small" type="button" data-admin-action="career-ack" data-id="' + esc(application.id) + '">Send approved acknowledgment</button></div>' : '') +
    '</div>';
  target.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

async function loadRecruitmentOptions(): Promise<void> {
  const target = document.querySelector<HTMLElement>('[data-recruitment-options]');
  if (!target) return;
  const data = await api<{
    opportunities?: Array<Record<string, unknown>>;
    settings?: Array<Record<string, unknown>>;
  }>('/api/admin/careers?view=options');
  const opportunities = data.opportunities ?? [];
  const settings = data.settings ?? [];
  target.innerHTML =
    (opportunities.length
      ? '<div class="admin-table-scroll"><table class="admin-table"><thead><tr><th>Role</th><th>Branch</th><th>Status</th><th></th></tr></thead><tbody>' +
        opportunities.map((opportunity) => '<tr><td><strong>' + esc(String(opportunity.title ?? '')) + '</strong><br /><span class="admin-muted">' + esc(String(opportunity.description ?? '')) + '</span></td><td>' + esc(careerBranchLabel(String(opportunity.branch_id ?? ''))) + '</td><td><select data-recruitment-status="' + esc(String(opportunity.id)) + '">' + ['open', 'future', 'closed'].map((value) => '<option value="' + value + '"' + (value === opportunity.status ? ' selected' : '') + '>' + esc(titleCase(value)) + '</option>').join('') + '</select></td><td><button class="btn btn--ghost btn--small" type="button" data-admin-action="recruitment-opportunity-save" data-id="' + esc(String(opportunity.id)) + '">Save</button></td></tr>').join('') +
        '</tbody></table></div>'
      : '<p class="admin-muted">No recruitment opportunities configured.</p>') +
    (settings.length
      ? '<h3 style="margin-top:1rem;">Advertised pay</h3>' + settings.map((entry) => '<form class="admin-inline-form" data-recruitment-pay><input type="hidden" name="branchId" value="' + esc(String(entry.branch_id ?? '')) + '" /><strong>' + esc(careerBranchLabel(String(entry.branch_id ?? ''))) + '</strong><label>Regular $/hr <input name="regular" type="number" min="0" step="0.01" value="' + esc((Number(entry.pay_regular_cents ?? 1800) / 100).toFixed(2)) + '" /></label><label>Lead $/hr <input name="lead" type="number" min="0" step="0.01" value="' + esc((Number(entry.pay_lead_cents ?? 2200) / 100).toFixed(2)) + '" /></label><label>Solo $/hr <input name="solo" type="number" min="0" step="0.01" value="' + esc((Number(entry.pay_solo_cents ?? 2500) / 100).toFixed(2)) + '" /></label><button class="btn btn--secondary btn--small" type="submit">Save pay</button></form>').join('')
      : '<p class="admin-muted">No advertised pay settings configured.</p>');
}

document.addEventListener('submit', (event) => {
  const form = event.target as HTMLFormElement;
  if (form.matches('[data-career-update]')) {
    event.preventDefault();
    const data = new FormData(form);
    const applicationId = String(data.get('applicationId') ?? '');
    void api('/api/admin/careers', {
      method: 'POST',
      body: JSON.stringify({ action: 'update_status', applicationId, status: String(data.get('status') ?? ''), notes: String(data.get('notes') ?? '') }),
    }).then(() => openCareer(applicationId)).then(() => loadCareers()).catch((error) => setAppError(friendly(error)));
    return;
  }
  if (form.matches('[data-career-interview]')) {
    event.preventDefault();
    const data = new FormData(form);
    const applicationId = String(data.get('applicationId') ?? '');
    void api('/api/admin/careers', {
      method: 'POST',
      body: JSON.stringify({
        action: data.get('outcome') || data.get('scheduledAt') ? 'schedule_interview' : 'interview_event',
        applicationId,
        scheduledAt: String(data.get('scheduledAt') ?? ''),
        interviewer: String(data.get('interviewer') ?? ''),
        notes: String(data.get('notes') ?? ''),
        outcome: String(data.get('outcome') ?? ''),
      }),
    }).then(() => openCareer(applicationId)).catch((error) => setAppError(friendly(error)));
    return;
  }
  if (form.matches('[data-career-followup]')) {
    event.preventDefault();
    const data = new FormData(form);
    const applicationId = String(data.get('applicationId') ?? '');
    void api('/api/admin/careers', {
      method: 'POST',
      body: JSON.stringify({ action: 'set_follow_up', applicationId, followUpAt: String(data.get('followUpAt') ?? '') }),
    }).then(() => openCareer(applicationId)).catch((error) => setAppError(friendly(error)));
    return;
  }
  if (form.matches('[data-career-email]')) {
    event.preventDefault();
    const data = new FormData(form);
    const applicationId = String(data.get('applicationId') ?? '');
    void api('/api/admin/careers', {
      method: 'POST',
      body: JSON.stringify({
        action: 'email_applicant',
        applicationId,
        template: String(data.get('template') ?? ''),
        subject: String(data.get('subject') ?? ''),
        message: String(data.get('message') ?? ''),
      }),
    }).then(() => {
      setSuccess('Applicant email accepted by the provider.');
      return openCareer(applicationId);
    }).catch((error) => setAppError(friendly(error)));
    return;
  }
  if (form.matches('[data-recruitment-pay]')) {
    event.preventDefault();
    const data = new FormData(form);
    void api('/api/admin/careers', {
      method: 'POST',
      body: JSON.stringify({
        action: 'update_pay',
        branchId: String(data.get('branchId') ?? ''),
        regular: Math.round(Number(data.get('regular') ?? 0) * 100),
        lead: Math.round(Number(data.get('lead') ?? 0) * 100),
        solo: Math.round(Number(data.get('solo') ?? 0) * 100),
      }),
    }).then(() => loadRecruitmentOptions()).then(() => setSuccess('Advertised pay updated.'))
      .catch((error) => setAppError(friendly(error)));
  }
});

document.querySelector<HTMLFormElement>('[data-careers-search]')?.addEventListener('submit', (event) => {
  event.preventDefault();
  const data = new FormData(event.currentTarget as HTMLFormElement);
  careerPage.status = String(data.get('status') ?? '');
  careerPage.branch = String(data.get('branch') ?? '');
  careerPage.position = String(data.get('position') ?? '');
  careerPage.availability = String(data.get('availability') ?? '');
  careerPage.q = String(data.get('q') ?? '');
  careerPage.sort = String(data.get('sort') ?? 'created_at');
  careerPage.limit = Number(data.get('pageSize') ?? 25) || 25;
  careerPage.offset = 0;
  void loadCareers().catch((error) => setAppError(friendly(error)));
});

async function loadRestrictions(): Promise<void> {
  const status = document.querySelector<HTMLSelectElement>('[data-restriction-filter] select[name="status"]')?.value ?? 'active';
  const target = document.querySelector<HTMLElement>('[data-admin-restrictions]');
  const attemptsTarget = document.querySelector<HTMLElement>('[data-admin-restriction-attempts]');
  if (target) target.innerHTML = '<p class="admin-muted">Loading restrictions.</p>';
  const data = await api<{
    restrictions?: Array<Record<string, unknown>>;
    attempts?: Array<Record<string, unknown>>;
    reviews?: Array<Record<string, unknown>>;
  }>(
    `/api/admin/restrictions?status=${encodeURIComponent(status)}`,
  );
  const rows = data.restrictions ?? [];
  const createForm = document.querySelector<HTMLFormElement>('[data-form="restriction-create"]');
  if (createForm) createForm.hidden = !can('customer.write');
  if (target) {
    target.innerHTML = rows.length
      ? `<div class="admin-table-scroll"><table class="admin-table"><thead><tr><th>Identifier</th><th>Type</th><th>Status</th><th>Expires</th><th>Attempts</th><th>Created</th><th>Actions</th></tr></thead><tbody>${rows.map((row) => {
        const customer = [row.first_name, row.last_name].filter(Boolean).join(' ') || String(row.company_name ?? '');
        const active = row.status === 'active';
        return `<tr><td><strong>${esc(titleCase(String(row.identifier_type ?? '')))}</strong><br /><span class="admin-muted">${esc(String(row.identifier_display ?? row.identifier_normalized ?? ''))}${customer ? ` - ${esc(customer)}` : ''}</span></td><td>${esc(titleCase(String(row.restriction_type ?? '').replaceAll('_', ' ')))}</td><td>${esc(titleCase(String(row.status ?? '')))}</td><td>${esc(row.expires_at ? dateTime(String(row.expires_at)) : 'No expiration')}</td><td>${esc(String(row.attempt_count ?? 0))}</td><td>${esc(dateTime(String(row.created_at ?? '')))}</td><td><div class="admin-actions">${active && can('customer.write') ? `<button class="btn btn--ghost btn--small" type="button" data-restriction-action="release" data-id="${esc(row.id)}">Release</button><button class="btn btn--ghost btn--small" type="button" data-restriction-action="override" data-id="${esc(row.id)}">Override</button>` : ''}${active && Number(row.active_overrides ?? 0) > 0 ? `<span class="admin-muted">${esc(String(row.active_overrides))} active override(s)</span>` : ''}</div></td></tr>`;
      }).join('')}</tbody></table></div>`
      : '<p class="admin-muted">No restrictions match this view.</p>';
  }
  const reviewsTarget = document.querySelector<HTMLElement>('[data-admin-restriction-reviews]');
  if (reviewsTarget) {
    const reviews = data.reviews ?? [];
    reviewsTarget.innerHTML = reviews.length
      ? `<div class="admin-table-scroll"><table class="admin-table"><thead><tr><th>Restriction</th><th>Status</th><th>Attempts</th><th>Source</th><th>Reference</th><th>Last seen</th><th>Actions</th></tr></thead><tbody>${reviews.map((review) => {
        const open = ['open', 'reviewing'].includes(String(review.status ?? ''));
        const restrictionId = String(review.restriction_id ?? '');
        return `<tr><td>${esc(titleCase(String(review.restriction_identifier_type ?? '')))}: ${esc(String(review.identifier_display ?? ''))}<br /><span class="admin-muted">${esc(titleCase(String(review.restriction_type ?? '').replaceAll('_', ' ')))}</span></td><td>${esc(titleCase(String(review.status ?? '')))}</td><td>${esc(String(review.attempts ?? 0))}</td><td>${esc(String(review.source ?? ''))}</td><td>${esc(String(review.reference ?? '') || '-')}</td><td>${esc(dateTime(String(review.last_seen_at ?? '')))}</td><td><div class="admin-actions">${open && can('customer.write') ? `<button class="btn btn--ghost btn--small" type="button" data-restriction-review-action="reviewing" data-id="${esc(restrictionId)}" data-review-id="${esc(review.id)}">Acknowledge</button><button class="btn btn--ghost btn--small" type="button" data-restriction-review-action="resolved" data-id="${esc(restrictionId)}" data-review-id="${esc(review.id)}">Resolve</button><button class="btn btn--ghost btn--small" type="button" data-restriction-review-action="dismissed" data-id="${esc(restrictionId)}" data-review-id="${esc(review.id)}">Dismiss</button>` : ''}</div></td></tr>`;
      }).join('')}</tbody></table></div>`
      : '<p class="admin-muted">No manual-approval reviews are waiting.</p>';
  }
  if (attemptsTarget) {
    const attempts = data.attempts ?? [];
    attemptsTarget.innerHTML = attempts.length
      ? `<div class="admin-table-scroll"><table class="admin-table"><thead><tr><th>Time</th><th>Source</th><th>Reference</th><th>Identifier type</th><th>Restriction</th></tr></thead><tbody>${attempts.map((attempt) => `<tr><td>${esc(dateTime(String(attempt.created_at ?? '')))}</td><td>${esc(String(attempt.source ?? ''))}</td><td>${esc(String(attempt.reference ?? '') || '-')}</td><td>${esc(titleCase(String(attempt.identifier_type ?? '')))}</td><td><span class="admin-muted">${esc(String(attempt.restriction_id ?? ''))}</span></td></tr>`).join('')}</tbody></table></div>`
      : '<p class="admin-muted">No blocked attempts were recorded.</p>';
  }
}

document.querySelector<HTMLFormElement>('[data-restriction-filter]')?.addEventListener('submit', (event) => {
  event.preventDefault();
  void loadRestrictions().catch((error) => setAppError(friendly(error)));
});

document.querySelector<HTMLFormElement>('[data-form="restriction-create"]')?.addEventListener('submit', (event) => {
  event.preventDefault();
  const form = event.currentTarget as HTMLFormElement;
  const data = new FormData(form);
  const identifierType = String(data.get('identifierType') ?? '');
  const payload: Record<string, unknown> = {
    action: 'create',
    identifierType,
    restrictionType: String(data.get('restrictionType') ?? ''),
    identifier: String(data.get('identifier') ?? '').trim(),
    line1: String(data.get('line1') ?? '').trim(),
    line2: String(data.get('line2') ?? '').trim(),
    city: String(data.get('city') ?? '').trim(),
    state: String(data.get('state') ?? '').trim(),
    postalCode: String(data.get('postalCode') ?? '').trim(),
    reason: String(data.get('reason') ?? '').trim(),
    expiresAt: String(data.get('expiresAt') ?? ''),
    confirmed: data.get('confirmed') === 'yes',
  };
  if (identifierType === 'customer') payload.customerId = payload.identifier;
  void api('/api/admin/restrictions', { method: 'POST', body: JSON.stringify(payload) })
    .then(() => {
      form.reset();
      setSuccess('Restriction created. Future online submissions will be stopped server-side; existing obligations are unchanged.');
      return loadRestrictions();
    })
    .catch((error) => setAppError(friendly(error)));
});

document.querySelector<HTMLElement>('[data-admin-restriction-reviews]')?.addEventListener('click', (event) => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-restriction-review-action]');
  if (!button) return;
  const id = button.dataset.id ?? '';
  const reviewId = button.dataset.reviewId ?? '';
  const reviewStatus = button.dataset.restrictionReviewAction ?? '';
  if (!id || !reviewId || !reviewStatus) return;
  void api('/api/admin/restrictions', {
    method: 'POST',
    body: JSON.stringify({ action: 'review_update', id, reviewId, reviewStatus }),
  })
    .then(() => loadRestrictions())
    .catch((error) => setAppError(friendly(error)));
});

document.querySelector<HTMLElement>('[data-admin-restrictions]')?.addEventListener('click', (event) => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-restriction-action]');
  if (!button) return;
  const id = button.dataset.id ?? '';
  const action = button.dataset.restrictionAction ?? '';
  if (!id) return;
  if (action === 'release') {
    void adminConfirm({
      title: 'Release this restriction?',
      body: '<p>Future online submissions associated with this identifier will be allowed again. Existing records are unchanged.</p>',
      confirmLabel: 'Release restriction',
      danger: false,
    }).then((confirmed) => {
      if (!confirmed) return;
      return api('/api/admin/restrictions', {
        method: 'POST',
        body: JSON.stringify({ action: 'release', id, reason: 'Released by owner', confirmed: true }),
      }).then(() => loadRestrictions());
    }).catch((error) => setAppError(friendly(error)));
  }
  if (action === 'override') {
    void adminPrompt({
      title: 'Temporary administrative override',
      body: '<p>Allow future online submissions for this identifier until the date below. The override is audited and expires automatically.</p>',
      label: 'Allow until (YYYY-MM-DD)',
      placeholder: new Date(Date.now() + 86_400_000).toISOString().slice(0, 10),
      confirmLabel: 'Create override',
      danger: false,
    }).then((expiresAt) => {
      if (!expiresAt) return;
      return api('/api/admin/restrictions', {
        method: 'POST',
        body: JSON.stringify({ action: 'override', id, expiresAt, reason: 'Owner-approved administrative override', confirmed: true }),
      }).then(() => loadRestrictions());
    }).catch((error) => setAppError(friendly(error)));
  }
});
async function loadAddressReviews(): Promise<void> {
  const target = document.querySelector<HTMLElement>('[data-address-reviews-list]');
  if (!target) return;
  const data = await api<{ requests?: Array<Record<string, unknown>> }>('/api/admin/address-reviews');
  const rows = data.requests ?? [];
  target.innerHTML = rows.length
    ? '<div class="admin-table-scroll"><table class="admin-table"><thead><tr><th>Requested</th><th>Address</th><th>Detected business</th><th>Customer</th><th>Status</th><th>Admin notes</th><th></th></tr></thead><tbody>' +
      rows.map((entry) => '<tr><td>' + esc(dateTime(String(entry.created_at ?? ''))) + '<br /><span class="admin-muted">' + esc(String(entry.reference ?? '')) + '</span></td><td>' + esc(String(entry.address_text ?? '')) + '<br /><span class="admin-muted">' + esc([entry.city, entry.state, entry.zip].filter(Boolean).join(' ')) + '</span></td><td>' + esc(String(entry.detected_business_name ?? 'Not identified')) + '</td><td>' + esc(String(entry.customer_name ?? '')) + '<br /><span class="admin-muted">' + esc([entry.customer_email, entry.customer_phone].filter(Boolean).join(' - ')) + '</span></td><td><select data-address-review-status="' + esc(String(entry.id)) + '">' + ['new', 'reviewing', 'resolved', 'dismissed'].map((status) => '<option value="' + status + '"' + (status === entry.status ? ' selected' : '') + '>' + esc(titleCase(status)) + '</option>').join('') + '</select></td><td><textarea data-address-review-notes="' + esc(String(entry.id)) + '" rows="2" maxlength="3000">' + esc(String(entry.admin_notes ?? '')) + '</textarea></td><td><button class="btn btn--secondary btn--small" type="button" data-admin-action="address-review-save" data-id="' + esc(String(entry.id)) + '">Save</button></td></tr>').join('') +
      '</tbody></table></div>'
    : '<p class="admin-muted">No address review requests are waiting.</p>';
}

document.querySelector<HTMLFormElement>('[data-address-reviews-search]')?.addEventListener('submit', (event) => {
  event.preventDefault();
  void loadAddressReviews().catch((error) => setAppError(friendly(error)));
});

let jobView = 'upcoming';
let loadedJobs: Array<Record<string, unknown>> = [];

function jobDateLabel(key: string): string {
  if (!key) return 'Date not recorded';
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC',
    weekday: 'long',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(new Date(`${key}T12:00:00Z`));
}

function jobServiceLabel(job: Record<string, unknown>): string {
  const service = String(job.service_name ?? '').trim();
  if (service) return service;
  const code = String(job.service_code ?? '').trim();
  if (code) return titleCase(code.replaceAll('_', ' ').replaceAll('-', ' '));
  return 'Cleaning service';
}

function jobSecondaryReference(job: Record<string, unknown>): string {
  const reference = String(job.reference ?? '');
  if (/^RECURRING-/i.test(reference)) {
    const planId = String(job.recurring_plan_id ?? '');
    return `Recurring plan${planId ? ` …${planId.slice(-8)}` : ''}`;
  }
  return reference || 'No reference';
}

function renderJobs(): void {
  const target = document.querySelector<HTMLElement>('[data-admin-jobs]');
  if (!target) return;
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-job-view]')) {
    if (button.dataset.jobView === jobView) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  const today = centralTodayKey();
  const rows = loadedJobs.filter((job) => {
    const status = String(job.status ?? '');
    const date = appointmentDateKey(job.start_at, job.branch_id);
    const upcoming = Boolean(date && date >= today);
    if (jobView === 'today') return date === today && !['cancelled', 'no_show'].includes(status);
    if (jobView === 'upcoming') return upcoming && ['pending', 'confirmed', 'in_progress'].includes(status);
    if (jobView === 'unassigned') return upcoming && ['pending', 'confirmed'].includes(status) && !String(job.crew_ids ?? '').trim();
    if (jobView === 'in_progress') return status === 'in_progress';
    if (jobView === 'completed') return status === 'completed';
    if (jobView === 'cancelled') return ['cancelled', 'no_show'].includes(status);
    return true;
  }).sort((a, b) => String(a.start_at).localeCompare(String(b.start_at)));
  const summary = document.querySelector<HTMLElement>('[data-admin-jobs-summary]');
  if (summary) {
    const viewLabel = titleCase(jobView.replaceAll('_', ' '));
    summary.textContent = `${viewLabel} · ${rows.length} job${rows.length === 1 ? '' : 's'} · ${new Set(rows.map((job) => appointmentDateKey(job.start_at, job.branch_id))).size} service date(s)`;
  }
  if (rows.length === 0) {
    renderEmpty(target, jobView === 'unassigned' ? 'No upcoming jobs are waiting for a crew.' : 'No jobs match this view.');
    return;
  }
  const groups = new Map<string, Array<Record<string, unknown>>>();
  for (const job of rows) {
    const key = appointmentDateKey(job.start_at, job.branch_id);
    const list = groups.get(key) ?? [];
    list.push(job);
    groups.set(key, list);
  }
  const team = loadedJobs.length ? (window as unknown as { __ssAdminTeam?: Array<Record<string, unknown>> }).__ssAdminTeam ?? [] : [];
  target.innerHTML = [...groups.entries()].map(([date, jobs]) => `<section class="admin-job-day">
    <header><h3>${esc(jobDateLabel(date))}</h3><span class="admin-status">${jobs.length} job${jobs.length === 1 ? '' : 's'}</span></header>
    <div class="admin-job-list">${jobs.map((job) => {
      const id = String(job.id ?? '');
      const status = String(job.status ?? 'pending');
      const customer = [job.first_name, job.last_name].filter(Boolean).join(' ') || 'Unlinked customer';
      const property = [job.line1, job.city, job.state, job.postal_code].filter(Boolean).join(', ') || 'Property not linked';
      const crewNames = [...new Set(String(job.crew ?? '').split(',').map((name) => name.trim()).filter(Boolean))];
      const crewIds = String(job.crew_ids ?? '').split(',').filter(Boolean);
      const crewMarkup = crewIds.length
        ? crewIds.map((memberId, index) => {
            const name = team.find((member) => member.id === memberId)?.display_name ?? crewNames[index] ?? 'Assigned cleaner';
            return `<span class="admin-crew-chip">${esc(String(name))}${can('job.write') ? ` <button type="button" data-admin-action="job-unassign" data-id="${esc(id)}" data-member="${esc(memberId)}" aria-label="Remove ${esc(String(name))}">×</button>` : ''}</span>`;
          }).join('')
        : '<span class="admin-status admin-status--danger">Unassigned</span>';
      const duration = durationLabel(job.duration_minutes);
      const actions = can('job.write')
        ? `<div class="admin-job-actions">
            <label>Status <select class="admin-select" data-job-status="${esc(id)}">${['pending', 'confirmed', 'in_progress', 'completed', 'cancelled', 'no_show'].map((value) => `<option value="${value}"${value === status ? ' selected' : ''}>${esc(titleCase(value))}</option>`).join('')}</select></label>
            <button class="btn btn--ghost btn--small" type="button" data-admin-action="job-save" data-id="${esc(id)}">Update status</button>
            <label>Assign cleaner <select class="admin-select" data-job-team="${esc(id)}"><option value="">Choose a cleaner</option>${team.map((member) => `<option value="${esc(member.id)}">${esc(member.display_name)}</option>`).join('')}</select></label>
            <button class="btn btn--ghost btn--small" type="button" data-admin-action="job-assign" data-id="${esc(id)}">Assign</button>
          </div>`
        : '';
      return `<article class="admin-job-card ${appointmentStatusClass(status)}">
        <header><p class="admin-job-card__time">${esc(appointmentTimeRange(job))}</p><span class="admin-status">${esc(titleCase(status.replaceAll('_', ' ')))}</span></header>
        <h4>${esc(customer)}</h4>
        <p class="admin-job-card__service">${esc(jobServiceLabel(job))} · ${esc(duration)} · ${Number(job.crew_size ?? 1)} cleaner(s)</p>
        <p class="admin-job-card__property">${esc(property)}</p>
        <p class="admin-job-card__crew">Crew: ${crewMarkup}</p>
        <div class="admin-actions admin-job-card__primary-actions">
          <button class="btn btn--secondary btn--small" type="button" data-admin-action="job-open" data-id="${esc(id)}">Job File</button>
          <button class="btn btn--ghost btn--small" type="button" data-admin-action="job-checklist" data-id="${esc(id)}">Checklist</button>
          ${job.customer_id ? `<button class="btn btn--ghost btn--small" type="button" data-admin-action="customer-open" data-id="${esc(job.customer_id)}">Customer</button>` : ''}
          ${job.booking_request_id ? `<button class="btn btn--ghost btn--small" type="button" data-admin-action="request-open" data-id="${esc(job.booking_request_id)}">Request</button>` : ''}
        </div>
        ${actions ? `<details class="admin-job-card__secondary"><summary>Assignment &amp; status controls</summary>${actions}</details>` : ''}
        <details class="admin-job-card__secondary"><summary>Internal details</summary><dl class="admin-definition"><dt>Reference</dt><dd>${esc(jobSecondaryReference(job))}</dd><dt>Source</dt><dd>${esc(titleCase(String(job.source ?? 'Not recorded')))}</dd><dt>Calendar event</dt><dd>${esc(job.calendar_event_id ? 'Linked' : 'Not linked')}</dd></dl></details>
      </article>`;
    }).join('')}</div>
  </section>`).join('');
}

async function loadJobs(): Promise<void> {
  const from = addDateKey(centralTodayKey(), -1825);
  const to = addDateKey(centralTodayKey(), 365);
  const data = await api<{ jobs?: Array<Record<string, unknown>>; team?: Array<Record<string, unknown>> }>(
    `/api/admin/operations?view=jobs&from=${encodeURIComponent(`${from}T00:00:00.000Z`)}&to=${encodeURIComponent(`${to}T23:59:59.999Z`)}`,
  );
  const team = data.team ?? [];
  (window as unknown as { __ssAdminTeam?: Array<Record<string, unknown>> }).__ssAdminTeam = team;
  loadedJobs = data.jobs ?? [];
  if (!['today', 'upcoming', 'unassigned', 'in_progress', 'completed', 'cancelled', 'all'].includes(jobView)) jobView = 'upcoming';
  renderJobs();
  await loadDispatch().catch((error) => setAppError(friendly(error)));
  const teamTarget = document.querySelector<HTMLElement>('[data-admin-team]');
  if (teamTarget) {
    renderTable(teamTarget, ['Name', 'Email', 'Qualification', 'Bookable', 'Status', 'Actions'], team.map((member) => {
      const solo = Number(member.is_solo) === 1;
      const lead = Number(member.is_lead) === 1;
      const qualification = solo ? 'Solo-qualified' : lead ? 'Lead' : 'Helper';
      return [
        esc(member.display_name),
        esc(member.email),
        can('job.write') ? `<select class="admin-select" data-team-qualification="${esc(member.id)}"><option value="helper"${!solo && !lead ? ' selected' : ''}>Helper</option><option value="lead"${lead && !solo ? ' selected' : ''}>Lead</option><option value="solo"${solo ? ' selected' : ''}>Solo-qualified</option></select>` : esc(qualification),
        can('job.write') ? `<input type="checkbox" data-team-bookable="${esc(member.id)}"${Number(member.is_bookable) ? ' checked' : ''} />` : Number(member.is_bookable) ? 'Yes' : 'No',
        `<span class="admin-status">${esc(member.status)}</span>`,
        can('job.write') ? `<button class="btn btn--ghost btn--small" type="button" data-admin-action="team-save" data-id="${esc(member.id)}">Save</button>` : '',
      ];
    }), 'No team members are recorded yet.');
  }
}
async function openChecklist(appointmentId: string): Promise<void> {
  const target = document.querySelector<HTMLElement>('[data-admin-checklist]');
  if (!target) return;
  const data = await api<{ checklist?: Record<string, unknown> | null }>(`/api/admin/operations?view=checklist&appointmentId=${encodeURIComponent(appointmentId)}`);
  if (!data.checklist) {
    target.innerHTML = `<p class="admin-muted">No checklist yet.</p><button class="btn btn--secondary btn--small" type="button" data-admin-action="checklist-create" data-id="${esc(appointmentId)}">Create checklist</button>`;
    return;
  }
  const checklist = data.checklist.checklist as Record<string, unknown>;
  const items = data.checklist.items as Array<Record<string, unknown>>;
  target.innerHTML = `<h3>Checklist · ${esc(titleCase(checklist.status))}</h3>${items.map((item) => `<label class="admin-check"><input type="checkbox" data-checklist-item="${esc(item.id)}"${Number(item.completed) ? ' checked' : ''} /> ${esc(item.label)}</label>`).join('')}`;
}

let reviewEligibleRows: Array<Record<string, unknown>> = [];

function reviewServiceLabel(row: Record<string, unknown>): string {
  try {
    const fields = JSON.parse(String(row.input_snapshot_json ?? '{}')) as Record<string, unknown>;
    const label = String(fields.service_label ?? fields.service_type ?? '').trim();
    if (label) return label.replaceAll('_', ' ').replaceAll('-', ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  } catch {}
  const code = String(row.service_code ?? '').replaceAll('_', ' ').replaceAll('-', ' ');
  return code ? code.replace(/\b\w/g, (c) => c.toUpperCase()) : 'Cleaning service';
}

function reviewInvitationStatus(row: Record<string, unknown>): { label: string; key: string } {
  const state = String(row.customer_review_status ?? 'never_invited');
  const count = Number(row.customer_review_invitation_count ?? 0);
  const latest = String(row.latest_status ?? '');
  if (state === 'reviewed') return { label: 'Confirmed reviewed', key: 'reviewed' };
  if (state === 'do_not_ask') return { label: 'Do not ask again', key: 'do_not_ask' };
  if (state === 'opted_out') return { label: 'Customer opted out', key: 'opted_out' };
  if (latest === 'queued' || state === 'queued') return { label: 'Invitation queued', key: 'queued' };
  if (latest === 'sent' || state === 'sent' || count > 0) return { label: 'Invitation sent', key: 'sent' };
  if (latest === 'failed' || state === 'failed') return { label: 'Delivery failed', key: 'failed' };
  if (state === 'unknown') return { label: 'Review status unknown', key: 'unknown' };
  return { label: 'Never invited', key: 'never_invited' };
}

function reviewStateSelect(row: Record<string, unknown>): string {
  const customerId = String(row.customer_id ?? '');
  if (!customerId) return '';
  return `<select class="admin-select" data-review-state-select="${esc(customerId)}" aria-label="Customer review status"><option value="">Review relationship…</option><option value="mark_reviewed">Mark as reviewed</option><option value="do_not_ask">Do not ask again</option><option value="opt_out">Customer opted out</option><option value="mark_unknown">Review status unknown</option><option value="mark_eligible">Mark eligible again</option></select><button class="btn btn--ghost btn--small" type="button" data-review-state-apply="${esc(customerId)}">Apply</button>`;
}

function renderReviewEligible(): void {
  const target = document.querySelector<HTMLElement>('[data-review-eligible-list]');
  if (!target) return;
  const filter = document.querySelector<HTMLSelectElement>('[data-review-eligible-filter]')?.value ?? '';
  const rows = reviewEligibleRows.filter((row) => {
    const status = reviewInvitationStatus(row).key;
    if (filter === 'not_invited') return status === 'never_invited';
    if (filter) return status === filter;
    return true;
  });
  if (rows.length === 0) {
    renderEmpty(target, 'No completed cleanings match this search and invitation filter.');
    return;
  }
  target.innerHTML = `<p class="admin-muted" style="margin:0 0 .5rem;">Review eligibility is tracked per customer. A customer already invited, reviewed or opted out is not asked again automatically. Marking a review manually records the owner's confirmation; it never claims that Google verified the review.</p><div class="admin-table-scroll"><table class="admin-table"><thead><tr><th>Customer</th><th>Service</th><th>Completed</th><th>Property</th><th>Branch</th><th>Review relationship</th><th>Invitation</th><th>Last invited</th><th>Actions</th></tr></thead><tbody>${rows
    .map((row) => {
      const customer = [row.first_name, row.last_name].filter(Boolean).join(' ') || 'Customer';
      const property = [row.line1, row.city].filter(Boolean).join(', ') || 'Property not linked';
      const status = reviewInvitationStatus(row);
      const hasReviewUrl = Boolean(String(row.review_url ?? '').trim());
      const hasEmail = Boolean(String(row.customer_email ?? '').trim());
      const enabled = Number(row.review_requests_enabled ?? 0) === 1;
      const suppressing = ['reviewed', 'do_not_ask', 'opted_out'].includes(status.key);
      const canQueue = status.key === 'never_invited' && !suppressing && hasReviewUrl && hasEmail;
      const action = canQueue
        ? `<button class="btn btn--primary btn--small" type="button" data-review-send-id="${esc(String(row.id))}">Send Review Invitation</button>${enabled ? '' : '<p class="admin-muted" style="margin:.25rem 0 0;">Automation is off; this sends only after your confirmation.</p>'}`
        : status.key === 'failed'
          ? '<span class="admin-muted">Retry from the invitation list below</span>'
          : status.key === 'queued'
            ? '<span class="admin-muted">Queued — send when due</span>'
            : !hasReviewUrl
              ? '<span class="admin-muted">Review link not configured</span>'
              : !hasEmail
                ? '<span class="admin-muted">No customer email on file</span>'
                : `<span class="admin-muted">${esc(status.label)}</span>`;
      return `<tr><td>${esc(customer)}</td><td>${esc(reviewServiceLabel(row))}</td><td>${esc(dateTime(row.start_at, row.branch_id))}</td><td>${esc(property)}</td><td>${esc(row.branch_name || row.branch_id)}</td><td><span class="admin-status">${esc(status.label)}</span></td><td>${esc(status.key === 'never_invited' ? 'Eligible after completion' : status.label)}</td><td>${esc(row.latest_sent_at ? dateTime(row.latest_sent_at) : '—')}</td><td><div class="admin-actions">${action}${hasReviewUrl ? ` <button class="btn btn--ghost btn--small" type="button" data-review-preview-id="${esc(String(row.id))}">Preview</button>` : ''}<div class="admin-actions" style="margin-top:.35rem;flex-wrap:wrap;">${reviewStateSelect(row)}</div></div></td></tr>`;
    })
    .join('')}</tbody></table></div>`;
}

async function loadReviewEligible(): Promise<void> {
  const branchId = document.querySelector<HTMLSelectElement>('[data-review-branch]')?.value ?? '';
  const q = document.querySelector<HTMLInputElement>('[data-review-search]')?.value.trim() ?? '';
  const params = new URLSearchParams({ view: 'eligible', branchId, q });
  const data = await api<{ appointments?: Array<Record<string, unknown>> }>(`/api/admin/reviews?${params.toString()}`);
  reviewEligibleRows = data.appointments ?? [];
  renderReviewEligible();
}

async function loadReviews(): Promise<void> {
  const branchId = document.querySelector<HTMLSelectElement>('[data-review-branch]')?.value ?? '';
  const status = document.querySelector<HTMLSelectElement>('[data-review-status]')?.value ?? '';
  const params = new URLSearchParams({ branchId, status });
  const data = await api<{ requests?: Array<Record<string, unknown>> }>(`/api/admin/reviews?${params.toString()}`);
  const target = document.querySelector<HTMLElement>('[data-admin-review-list]');
  if (!target) return;
  const requests = data.requests ?? [];
  target.innerHTML = requests.length
    ? `<div class="admin-table-scroll"><table class="admin-table"><thead><tr><th>Customer</th><th>Completed</th><th>Property</th><th>Branch</th><th>Status</th><th>Scheduled</th><th>Sent</th><th>Reason</th><th>Action</th></tr></thead><tbody>${requests
        .map((request) => {
          const customer = [request.first_name, request.last_name].filter(Boolean).join(' ') || 'Customer';
          const property = [request.line1, request.city].filter(Boolean).join(', ') || 'Property not linked';
          return `<tr><td>${esc(customer)}</td><td>${esc(request.appointment_start ? dateTime(request.appointment_start) : '—')}</td><td>${esc(property)}</td><td>${esc(request.branch_name || request.branch_id)}</td><td><span class="admin-status">${esc(titleCase(request.status))}</span></td><td>${esc(request.scheduled_at ? dateTime(request.scheduled_at) : '')}</td><td>${esc(request.sent_at ? dateTime(request.sent_at) : '')}</td><td>${esc(request.suppressed_reason || request.error_detail || '')}</td><td>${String(request.status) === 'queued' ? `<button class="btn btn--primary btn--small" type="button" data-review-action="send" data-id="${esc(request.id)}">Send now</button> ` : ''}${String(request.status) === 'failed' ? `<button class="btn btn--secondary btn--small" type="button" data-review-action="retry" data-id="${esc(request.id)}">Retry delivery</button> ` : ''}${['queued', 'failed'].includes(String(request.status)) ? `<button class="btn btn--ghost btn--small" type="button" data-review-action="cancel" data-id="${esc(request.id)}">Cancel</button>` : ''}</td></tr>`;
        })
        .join('')}</tbody></table></div>`
    : '<p class="admin-muted">No review requests match this filter.</p>';
  await loadReviewEligible();
}
async function loadFinance(): Promise<void> {
  const params = new URLSearchParams({
    status: financePage.status,
    q: financePage.q,
    limit: String(financePage.limit),
    offset: String(financePage.offset),
    sort: financePage.sort,
  });
  const data = await api<{
    invoices?: Array<Record<string, unknown>>;
    total?: number;
    limit?: number;
    offset?: number;
    summary?: Record<string, Record<string, number>>;
    services?: Array<Record<string, unknown>>;
  }>(`/api/admin/finance?${params.toString()}`);
  const summary = data.summary ?? {};
  for (const select of document.querySelectorAll<HTMLSelectElement>('[data-admin-invoice-services]')) {
    const current = select.value;
    const options = (data.services ?? [])
      .map(
        (service) =>
          `<option value="${esc(service.code)}">${esc(service.name)}${Number(service.taxable) === 1 ? '' : ' — tax exempt'}</option>`,
      )
      .join('');
    select.innerHTML = `<option value="">Choose a service</option>${options}<option value="move_in_out">Move-Out Cleaning</option><option value="move_in_out">Move-In Cleaning</option>`;
    if (current && (data.services ?? []).some((service) => service.code === current)) select.value = current;
  }
  const serviceDateInput = document.querySelector<HTMLInputElement>('[data-admin-invoice-create] input[name="serviceDate"]');
  if (serviceDateInput) serviceDateInput.max = localToday(0);
  renderPager(document.querySelector<HTMLElement>('[data-admin-invoices-pagination]'), data, 'invoices-page');
  const summaryTarget = document.querySelector<HTMLElement>('[data-admin-finance-summary]');
  if (summaryTarget) {
    summaryTarget.innerHTML = [['Invoiced', money(summary.invoices?.total)], ['Collected', money(summary.payments?.total)], ['Outstanding', money(summary.outstanding?.total)], ['Gift balances', money(summary.gifts?.balance)]].map(([label, value]) => `<div class="admin-card admin-kpi"><p class="admin-kpi__label">${esc(label)}</p><p class="admin-kpi__value">${esc(value)}</p></div>`).join('');
  }
  const target = document.querySelector<HTMLElement>('[data-admin-invoices]');
  if (target) {
    renderTable(target, ['Number', 'Customer', 'Total', 'Balance', 'Due', 'Status', 'Action'], (data.invoices ?? []).map((invoice) => [
      esc(invoice.number),
      esc([invoice.first_name, invoice.last_name].filter(Boolean).join(' ')),
      esc(money(invoice.total_cents)),
      esc(money(invoice.balance_cents)),
      esc(dateTime(invoice.due_date)),
      `<span class="admin-status">${esc(titleCase(invoice.status))}</span>`,
      `<button class="btn btn--ghost btn--small" type="button" data-admin-action="invoice-open" data-id="${esc(invoice.id)}">Open</button>`,
    ]), 'No invoices are recorded yet.');
  }
  await loadCustomerOptions();
  await loadCheckoutSessions().catch((error) => {
    const target = document.querySelector<HTMLElement>('[data-admin-checkout-sessions]');
    if (target) target.innerHTML = `<p class="admin-error">${esc(friendly(error))}</p>`;
  });
}

function renderCheckoutSessions(): void {
  const target = document.querySelector<HTMLElement>('[data-admin-checkout-sessions]');
  if (!target) return;
  const filtered = checkoutSessions.filter((session) => {
    const category = String((session.classification as Record<string, unknown> | undefined)?.category ?? '');
    if (checkoutSessionFilter === 'failed') return category === 'Setup failure' || category === 'Provider/session failure';
    if (checkoutSessionFilter === 'abandoned') return category === 'Abandoned checkout';
    if (checkoutSessionFilter === 'review') return category !== 'Completed' && category !== 'Superseded' && category !== 'Expired';
    return true;
  });
  renderTable(target, ['Updated', 'Reference', 'Status', 'Amount', 'Classification', 'Stripe session', 'Action'], filtered.map((session) => {
    const classification = (session.classification ?? {}) as Record<string, unknown>;
    return [
      esc(dateTime(session.updated_at)),
      esc(String(session.quote_reference ?? session.id ?? 'Checkout')),
      `<span class="admin-status">${esc(titleCase(String(session.status ?? '')))}</span>`,
      esc(money(session.amount_cents)),
      `<strong>${esc(String(classification.category ?? 'Unknown'))}</strong><p class="admin-muted">${esc(String(classification.explanation ?? ''))}</p>`,
      esc(String(session.stripe_session_id ?? 'Not created')),
      session.request_id
        ? `<button class="btn btn--ghost btn--small" type="button" data-admin-action="request-open" data-id="${esc(session.request_id)}">Open request</button>`
        : '<span class="admin-muted">No linked request</span>',
    ];
  }), 'No checkout sessions match this view.');
}

async function loadCheckoutSessions(): Promise<void> {
  const data = await api<{ sessions?: Array<Record<string, unknown>> }>('/api/admin/finance?view=checkout_sessions');
  checkoutSessions = data.sessions ?? [];
  renderCheckoutSessions();
}

const invoiceSendInFlight = new Set<string>();
const invoiceSendKeys = new Map<string, string>();

async function sendInvoiceWithConfirmation(invoiceId: string, includePaymentLink: boolean): Promise<void> {
  if (invoiceSendInFlight.has(invoiceId)) return;
  setAppError();
  setSuccess();
  const data = await api<{ invoice?: Record<string, unknown> }>(
    `/api/admin/finance?id=${encodeURIComponent(invoiceId)}`,
  ).catch((error) => {
    setAppError(friendly(error));
    return null;
  });
  const invoice = data?.invoice;
  if (!invoice) return;
  const customerName = [invoice.first_name, invoice.last_name].filter(Boolean).join(' ') || 'Customer';
  const email = String(invoice.customer_email ?? '').trim();
  const number = String(invoice.number ?? '');
  const amount = money(invoice.balance_cents);
  const confirmed = await adminConfirm({
    title: 'Send this invoice?',
    body: `<dl class="admin-definition">
        <dt>Customer</dt><dd>${esc(customerName)}</dd>
        <dt>Recipient</dt><dd>${esc(email || 'No email on file')}</dd>
        <dt>Invoice</dt><dd>${esc(number)}</dd>
        <dt>Amount due</dt><dd>${esc(amount)}</dd>
        <dt>Secure payment link</dt><dd>${includePaymentLink ? 'Included in this email' : 'Not included - PDF only'}</dd>
      </dl><p>${includePaymentLink ? 'The customer will receive a secure payment page with an optional gratuity defaulting to $0.00. No payment is taken by sending this invoice.' : 'The customer will receive the invoice PDF only.'}</p>`,
    confirmLabel: includePaymentLink ? 'Confirm & Send Invoice' : 'Confirm & Send PDF',
  });
  if (!confirmed) return;
  invoiceSendInFlight.add(invoiceId);
  const idempotencyKey =
    invoiceSendKeys.get(invoiceId) ||
    `invoice-email-${invoiceId}-${crypto.randomUUID()}`;
  invoiceSendKeys.set(invoiceId, idempotencyKey);
  try {
    const result = await api<{ status?: string }>('/api/admin/finance', {
      method: 'POST',
      body: JSON.stringify({ action: 'email_invoice', invoiceId, includePaymentLink, idempotencyKey }),
    });
    invoiceSendKeys.delete(invoiceId);
    setSuccess(
      includePaymentLink
        ? `Invoice ${number} sent to ${email || 'the customer'} with its secure payment link.`
        : `Invoice ${number} sent to ${email || 'the customer'} with its PDF attached.`,
    );
    if (result.status && result.status !== 'sent') {
      setAppError('The email provider did not confirm delivery. Review the invoice communication history.');
    }
  } catch (error) {
    setAppError(friendly(error));
  } finally {
    invoiceSendInFlight.delete(invoiceId);
  }
}

async function openInvoice(invoiceId: string): Promise<void> {
  if (currentView !== 'finance') await loadView('finance');
  const data = await api<Record<string, unknown>>(`/api/admin/finance?id=${encodeURIComponent(invoiceId)}`);
  const target = document.querySelector<HTMLElement>('[data-admin-invoice-detail]');
  if (!target) {
    setAppError('The invoice viewer is not available in this admin view. Open Invoices & Payments and try again.');
    return;
  }
  const invoice = data.invoice as Record<string, unknown>;
  const lines = (data.lines as Array<Record<string, unknown>>) ?? [];
  const payments = (data.payments as Array<Record<string, unknown>>) ?? [];
  const receipts = (data.receipts as Array<Record<string, unknown>>) ?? [];
  const tips = (data.tips ?? {}) as {
    payments?: Array<Record<string, unknown>>;
    allocations?: Array<Record<string, unknown>>;
    summary?: {
      collectedCents?: number;
      refundedCents?: number;
      allocatedCents?: number;
      unallocatedCents?: number;
      paidOutCents?: number;
    };
  };
  const tipPayments = tips.payments ?? [];
  const tipAllocations = tips.allocations ?? [];
  const tipSummary = tips.summary ?? {};
  const unallocatedTipPayments = tipPayments.filter((payment) =>
    tipAllocations.some(
      (allocation) => allocation.payment_id === payment.id && !allocation.team_member_id &&
        Number(allocation.amount_cents) > Number(allocation.refunded_cents),
    ),
  );
  const teamForTips = unallocatedTipPayments.length > 0 && can('finance.write')
    ? await api<{ team?: Array<Record<string, unknown>> }>('/api/admin/operations?view=team')
        .then((result) => result.team ?? [])
        .catch(() => [])
    : [];
  const tipSection = `<h3>Optional gratuities</h3>${
    tipPayments.length
      ? `<dl class="admin-definition"><dt>Collected</dt><dd>${esc(money(tipSummary.collectedCents ?? 0))}</dd><dt>Allocated</dt><dd>${esc(money(tipSummary.allocatedCents ?? 0))}</dd><dt>Unallocated</dt><dd>${esc(money(tipSummary.unallocatedCents ?? 0))}</dd><dt>Refunded</dt><dd>${esc(money(tipSummary.refundedCents ?? 0))}</dd><dt>Recorded paid out</dt><dd>${esc(money(tipSummary.paidOutCents ?? 0))}</dd></dl>
         ${tipPayments.map((payment) => `<div class="admin-record"><p><strong>${esc(money(payment.tip_cents))} gratuity</strong> · service ${esc(money(payment.service_cents))} · ${esc(titleCase(payment.status))}</p><p class="admin-muted">Collected ${esc(dateTime(payment.received_at))}${payment.stripe_payment_intent_id ? ` · ${esc(payment.stripe_payment_intent_id)}` : ''}</p>${
           unallocatedTipPayments.some((entry) => entry.id === payment.id) && can('finance.write')
             ? `<form class="admin-form" data-form="tip-allocate"><input type="hidden" name="invoiceId" value="${esc(invoiceId)}" /><input type="hidden" name="paymentId" value="${esc(payment.id)}" /><p class="admin-muted">Actual crew participation is not recorded, so this gratuity is unallocated. Select only the cleaners who performed the service.</p><div class="admin-form admin-form--grid">${teamForTips.map((member) => `<label><input type="checkbox" name="teamMemberIds" value="${esc(member.id)}" /> ${esc(member.display_name)}</label>`).join('')}</div><button class="btn btn--secondary btn--small" type="submit">Confirm participating cleaners</button></form>`
             : ''
         }</div>`).join('')}
         ${tipAllocations.length ? `<div class="admin-table-scroll"><table class="admin-table"><thead><tr><th>Cleaner</th><th>Allocated</th><th>Refunded</th><th>Status</th></tr></thead><tbody>${tipAllocations.map((allocation) => `<tr><td>${esc(allocation.team_member_name || 'Unallocated')}</td><td>${esc(money(allocation.amount_cents))}</td><td>${esc(money(allocation.refunded_cents))}</td><td>${esc(titleCase(allocation.status))}</td></tr>`).join('')}</tbody></table></div>` : ''}`
      : '<p class="admin-muted">No optional gratuity has been collected for this invoice. Tips are never required or added automatically.</p>'
  }`;
  target.innerHTML = `<div class="admin-card"><div class="admin-detail-head"><h2 class="admin-section-title">${esc(invoice.number)}</h2><span class="admin-status">${esc(titleCase(invoice.status))}</span></div><dl class="admin-definition"><dt>Customer</dt><dd>${esc([invoice.first_name, invoice.last_name].filter(Boolean).join(' '))}</dd><dt>Email</dt><dd>${esc(invoice.customer_email || 'Not recorded')}</dd><dt>Service</dt><dd>${esc(invoice.service_name || invoice.service_code || 'Not recorded')}</dd><dt>Service date</dt><dd>${esc(invoice.service_date ? dateTime(`${String(invoice.service_date)}T12:00:00Z`) : 'Not recorded')}</dd><dt>Total</dt><dd>${esc(money(invoice.total_cents))}</dd><dt>Paid</dt><dd>${esc(money(invoice.amount_paid_cents))}</dd><dt>Balance</dt><dd>${esc(money(invoice.balance_cents))}</dd><dt>Due</dt><dd>${esc(dateTime(invoice.due_date))}</dd></dl><h3>Lines</h3>${lines.map((line) => `<div class="admin-record">${esc(line.description)} · ${esc(money(line.total_cents))}</div>`).join('') || '<p class="admin-muted">No lines.</p>'}<h3>Payments</h3>${payments.map((payment) => `<div class="admin-record">${esc(titleCase(payment.provider))} · ${esc(money(payment.amount_cents))} · ${esc(payment.status)} · ${esc(dateTime(payment.created_at))}<details class="admin-detail-toggle"><summary>Record refund</summary><form class="admin-form" data-form="refund"><input type="hidden" name="paymentId" value="${esc(payment.id)}" /><input type="hidden" name="idempotencyKey" value="${esc(crypto.randomUUID())}" /><label>Refund amount <input name="amount" type="number" min="0.01" step="0.01" required /></label><label>Reason <input name="reason" /></label><button class="btn btn--secondary btn--small" type="submit">Record refund</button></form></details></div>`).join('') || '<p class="admin-muted">No payments.</p>'}${tipSection}${Number(invoice.balance_cents) > 0 ? `<form class="admin-form" data-form="payment"><input type="hidden" name="invoiceId" value="${esc(invoiceId)}" /><input type="hidden" name="idempotencyKey" value="${esc(crypto.randomUUID())}" /><label>Payment method <select name="provider"><option value="cash">Cash</option><option value="check">Check</option><option value="external">External</option></select></label><label>Amount <input name="amount" type="number" min="0.01" step="0.01" value="${(Number(invoice.balance_cents) / 100).toFixed(2)}" required /></label><label>Reference <input name="reference" /></label><button class="btn btn--primary btn--small" type="submit">Record payment</button></form>` : ''}<form class="admin-form" data-form="credit"><input type="hidden" name="customerId" value="${esc(invoice.customer_id)}" /><label>Customer credit amount <input name="amount" type="number" min="0.01" step="0.01" required /></label><label>Reason <input name="source" /></label><button class="btn btn--secondary btn--small" type="submit">Add credit</button></form></div>`;
  const controls = document.querySelector<HTMLElement>('[data-admin-invoice-controls]');
  if (controls) {
    controls.innerHTML = `<a class="btn btn--secondary btn--small" href="/api/admin/invoice-document?id=${encodeURIComponent(invoiceId)}">Download invoice PDF</a>` +
      (can('finance.write') ? `<button class="btn btn--secondary btn--small" type="button" data-admin-action="customer-billing-portal" data-id="${esc(invoice.customer_id)}">Open secure billing portal</button>` : '');
    if (
      can('finance.write') &&
      !['paid', 'void'].includes(String(invoice.status)) &&
      Number(invoice.amount_paid_cents ?? 0) === 0
    ) {
      controls.insertAdjacentHTML(
        'beforeend',
        `<button class="btn btn--danger btn--small" type="button" data-admin-action="invoice-void" data-id="${esc(invoiceId)}">Void invoice</button>`,
      );
    }
    if (String(invoice.status) === 'paid' && can('finance.write')) {
      const latestReceipt = receipts[0];
      controls.insertAdjacentHTML(
        'beforeend',
        `<p class="admin-muted">Payment receipt: ${esc(latestReceipt ? `${titleCase(latestReceipt.status)} · ${dateTime(latestReceipt.sent_at || latestReceipt.updated_at)}` : 'not sent')}</p><button class="btn btn--secondary btn--small" type="button" data-admin-action="invoice-receipt-resend" data-id="${esc(invoiceId)}">Resend payment receipt</button><button class="btn btn--ghost btn--small" type="button" data-admin-action="invoice-tip-link" data-id="${esc(invoiceId)}">Create optional tip link</button>`,
      );
    }
    if (
      can('finance.write') &&
      invoice.customer_email &&
      Number(invoice.balance_cents) > 0 &&
      ['open', 'partially_paid', 'overdue'].includes(String(invoice.status))
    ) {
      controls.insertAdjacentHTML(
        'beforeend',
        `<button class="btn btn--secondary btn--small" type="button" data-admin-action="invoice-email-preview" data-id="${esc(invoiceId)}">Preview invoice email</button>`,
      );
      controls.insertAdjacentHTML(
        'beforeend',
        `<button class="btn btn--primary btn--small" type="button" data-admin-action="invoice-email-link" data-id="${esc(invoiceId)}">Email Invoice + Payment Link</button>`,
      );
      controls.insertAdjacentHTML(
        'beforeend',
        `<button class="btn btn--secondary btn--small" type="button" data-admin-action="invoice-email" data-id="${esc(invoiceId)}">Email invoice PDF only</button>`,
      );
    }
    if (can('finance.write') && !invoice.payment_url && Number(invoice.balance_cents) > 0) {
      controls.insertAdjacentHTML(
        'beforeend',
        `<button class="btn btn--secondary btn--small" type="button" data-admin-action="invoice-link" data-id="${esc(invoiceId)}">Create secure payment page</button>`,
      );
    }
    if (invoice.payment_url) {
      controls.insertAdjacentHTML(
        'beforeend',
        `<p><a class="btn btn--secondary btn--small" href="${esc(invoice.payment_url)}" target="_blank" rel="noopener noreferrer">Open secure payment page</a></p>`,
      );
    }
    const stripePayments = payments.filter((payment) => payment.provider === 'stripe');
    if (can('finance.write') && stripePayments.length > 0) {
      controls.insertAdjacentHTML(
        'beforeend',
        `<details class="admin-detail-toggle"><summary>Execute Stripe refund</summary><form class="admin-form" data-form="stripe-refund"><input type="hidden" name="idempotencyKey" value="${esc(crypto.randomUUID())}" /><label>Stripe payment <select name="paymentId">${stripePayments.map((payment) => `<option value="${esc(payment.id)}">${esc(money(payment.amount_cents))} · ${esc(dateTime(payment.created_at))}</option>`).join('')}</select></label><label>Refund amount (USD) <input name="amount" type="number" min="0.01" step="0.01" required /></label><label>Your password (step-up) <input name="password" type="password" required /></label><button class="btn btn--secondary btn--small" type="submit">Execute Stripe refund</button></form></details>`,
      );
    }
    if (can('finance.write') && Number(invoice.balance_cents) > 0) {
      controls.insertAdjacentHTML(
        'beforeend',
        `<details class="admin-detail-toggle"><summary>Apply Gift Certificate</summary><form class="admin-form" data-form="gift-invoice"><input type="hidden" name="invoiceId" value="${esc(invoiceId)}" /><label>Certificate code <input name="code" placeholder="SSGC-XXXX-XXXX" required /></label><label>Amount to apply (USD) <input name="amount" type="number" min="0.01" step="0.01" value="${(Number(invoice.balance_cents) / 100).toFixed(2)}" required /></label><label>Your password (step-up) <input name="password" type="password" autocomplete="current-password" required /></label><button class="btn btn--secondary btn--small" type="submit">Apply Gift to Invoice</button></form></details>`,
      );
    }
    if (can('finance.write') && Number(invoice.balance_cents) > 0) {
      void api<{ authorizations?: Array<Record<string, unknown>> }>(
        `/api/admin/payment-authorizations?customerId=${encodeURIComponent(String(invoice.customer_id ?? ''))}`,
      )
        .then((result) => {
          const active = (result.authorizations ?? []).filter((authorization) => authorization.status === 'active');
          if (active.length === 0) return;
          controls.insertAdjacentHTML(
            'beforeend',
            `<details class="admin-detail-toggle"><summary>Charge saved card after service</summary><form class="admin-form" data-form="offsession"><label>Signed authorization <select name="authorizationId">${active.map((authorization) => `<option value="${esc(authorization.id)}">${esc(money(authorization.max_amount_cents))} max · signed ${esc(dateTime(authorization.signed_at))}</option>`).join('')}</select></label><label>Your password (step-up) <input name="password" type="password" required /></label><input type="hidden" name="invoiceId" value="${esc(invoiceId)}" /><button class="btn btn--secondary btn--small" type="submit">Charge authorized card</button></form></details>`,
          );
        })
        .catch(() => undefined);
    }
    if (can('finance.write') && Number(invoice.balance_cents) > 0 && invoice.customer_id) {
      void api<{ credits?: Array<Record<string, unknown>> }>(
        `/api/admin/finance?view=credits&customerId=${encodeURIComponent(String(invoice.customer_id))}`,
      )
        .then((result) => {
          const active = (result.credits ?? []).filter(
            (credit) => credit.status === 'active' && Number(credit.remaining_cents) > 0,
          );
          if (active.length === 0 || !controls) return;
          controls.insertAdjacentHTML(
            'beforeend',
            `<details class="admin-detail-toggle"><summary>Apply customer credit</summary><form class="admin-form" data-form="credit-apply"><input type="hidden" name="invoiceId" value="${esc(
              invoiceId,
            )}" /><label>Credit <select name="creditId">${active
              .map(
                (credit) =>
                  `<option value="${esc(credit.id)}">${esc(credit.source || 'Credit')} — ${esc(
                    money(credit.remaining_cents),
                  )} remaining</option>`,
              )
              .join('')}</select></label><label>Amount to apply (USD) <input name="amount" type="number" min="0.01" step="0.01" value="${(
                Number(invoice.balance_cents) / 100
              ).toFixed(2)}" required /></label><button class="btn btn--secondary btn--small" type="submit">Apply credit</button></form></details>`,
          );
        })
        .catch(() => undefined);
    }
  }
}

let timeIntervals: Array<Record<string, unknown>> = [];

function centralInputValue(value: unknown): string {
  const date = new Date(String(value ?? ''));
  if (!Number.isFinite(date.getTime())) return '';
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
    })
      .formatToParts(date)
      .filter((part) => part.type !== 'literal')
      .map((part) => [part.type, part.value]),
  ) as Record<string, string>;
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour === '24' ? '00' : parts.hour}:${parts.minute}`;
}

async function loadTimekeeping(): Promise<void> {
  const weekInput = document.querySelector<HTMLInputElement>('[data-time-week]');
  const week = weekInput?.value ?? '';
  try {
    const data = await api<Record<string, unknown>>(`/api/admin/timekeeping${week ? `?weekStart=${encodeURIComponent(week)}` : ''}`);
    if (weekInput) weekInput.value = String(data.weekStart ?? '');
    const employees = (data.employees as Array<Record<string, unknown>>) ?? [];
    const events = (data.events as Array<Record<string, unknown>>) ?? [];
    const corrections = (data.corrections as Array<Record<string, unknown>>) ?? [];
    timeIntervals = employees.flatMap((employee) =>
      ((employee.intervals as Array<Record<string, unknown>>) ?? []).map((interval) => ({
        ...interval,
        employee_name: employee.display_name,
      })),
    );

    const summary = document.querySelector<HTMLElement>('[data-admin-time-summary]');
    if (summary) {
      const totalWork = employees.reduce((total, employee) => total + Number((employee.totals as Record<string, unknown>)?.workMinutes ?? 0), 0);
      const overtime = employees.reduce((total, employee) => total + Number((employee.totals as Record<string, unknown>)?.overtimeMinutes ?? 0), 0);
      const openCount = employees.filter((employee) => employee.openInterval).length;
      const missing = employees.filter((employee) => employee.missingClockOut).length;
      const late = employees.reduce((total, employee) => total + (((employee.lateArrivals as Array<Record<string, unknown>>) ?? []).length), 0);
      summary.innerHTML = [
        ['Week', `${esc(data.weekStart)} ? ${esc(data.weekEnd)}`],
        ['Compensated hours', (totalWork / 60).toFixed(2)],
        ['Overtime hours', (overtime / 60).toFixed(2)],
        ['Open shifts', openCount],
        ['Missing clock-outs', missing],
        ['Late arrivals (over 10 min)', late],
      ].map(([label, value]) => `<div class="admin-card admin-kpi"><p class="admin-kpi__label">${esc(label)}</p><p class="admin-kpi__value">${esc(value)}</p></div>`).join('');
    }

    const employeeTarget = document.querySelector<HTMLElement>('[data-admin-time-employees]');
    if (employeeTarget) {
      renderTable(employeeTarget, ['Employee', 'Work', 'Rest', 'Meal', 'Overtime', 'Est. gross', 'State'], employees.map((employee) => {
        const totals = (employee.totals as Record<string, unknown>) ?? {};
        const lateCount = ((employee.lateArrivals as Array<Record<string, unknown>>) ?? []).length;
        const state = employee.missingClockOut
          ? 'Missing clock-out'
          : lateCount > 0
            ? `${lateCount} late arrival${lateCount === 1 ? '' : 's'}`
            : employee.openInterval
              ? 'On the clock'
              : '?';
        return [
          esc(employee.display_name),
          esc(totals.workLabel),
          esc(totals.breakLabel),
          esc(totals.mealLabel),
          esc(totals.overtimeLabel),
          esc(totals.grossLabel),
          esc(state),
        ];
      }), 'No team members are linked to the roster yet.');
    }

    const intervalTarget = document.querySelector<HTMLElement>('[data-admin-time-intervals]');
    if (intervalTarget) {
      renderTable(intervalTarget, ['Employee', 'Start', 'End', 'Kind', 'Rate', 'Paid', 'Status', 'Action'], timeIntervals.map((interval) => [
        esc(interval.employee_name),
        esc(dateTime(interval.started_at)),
        esc(interval.ended_at ? dateTime(interval.ended_at) : 'open'),
        esc(interval.kind),
        esc(interval.rate_type),
        Number(interval.paid) ? 'Yes' : 'No',
        esc(interval.status),
        `<button class="btn btn--ghost btn--small" type="button" data-admin-action="time-edit" data-id="${esc(interval.id)}">Edit</button>`,
      ]), 'No intervals recorded for this week.');
    }

    const correctionTarget = document.querySelector<HTMLElement>('[data-admin-time-corrections]');
    if (correctionTarget) {
      renderTable(correctionTarget, ['Requested', 'Employee', 'Message', 'Action'], corrections.map((correction) => [
        esc(dateTime(correction.created_at)),
        esc(correction.display_name),
        esc(correction.message),
        `<div class="admin-actions"><button class="btn btn--ghost btn--small" type="button" data-admin-action="time-review" data-id="${esc(correction.id)}" data-approve="yes">Approve</button><button class="btn btn--ghost btn--small" type="button" data-admin-action="time-review" data-id="${esc(correction.id)}" data-approve="no">Decline</button></div>`,
      ]), 'No pending correction requests.');
    }

    const eventTarget = document.querySelector<HTMLElement>('[data-admin-time-events]');
    if (eventTarget) {
      renderTable(eventTarget, ['When', 'Employee', 'Action', 'Location', 'Accuracy', 'Map'], events.slice(0, 100).map((event) => [
        esc(dateTime(event.occurred_at)),
        esc(event.display_name),
        esc(titleCase(event.action)),
        esc(titleCase(event.location_status)),
        event.accuracy_m ? `${Math.round(Number(event.accuracy_m))} m` : '?',
        event.lat && event.lng ? `<a href="https://www.google.com/maps?q=${esc(event.lat)},${esc(event.lng)}" target="_blank" rel="noopener noreferrer">Open</a>` : '?',
      ]), 'No clock events recorded this week.');
    }

    const options = employees
      .map((employee) => `<option value="${esc(employee.id)}">${esc(employee.display_name)}</option>`)
      .join('');
    for (const select of document.querySelectorAll<HTMLSelectElement>('[data-time-team-options]')) {
      const current = select.value;
      select.innerHTML = `<option value="">Choose a team member</option>${options}`;
      if (current) select.value = current;
    }
    const ownerRates = document.querySelector<HTMLElement>('[data-admin-owner-time-rates]');
    if (ownerRates) ownerRates.hidden = actor?.role !== 'owner';
    setAppError();
  } catch (error) {
    setAppError(friendly(error));
  }
}

let giftRecords: Array<Record<string, unknown>> = [];

async function loadGifts(query = '', status = ''): Promise<void> {
  const params = new URLSearchParams();
  if (query) params.set('q', query);
  if (status) params.set('status', status);
  const data = await api<{ configured?: boolean; summary?: Record<string, number>; records?: Array<Record<string, unknown>> }>(
    `/api/admin/gifts${params.toString() ? `?${params.toString()}` : ''}`,
  );
  const target = document.querySelector<HTMLElement>('[data-admin-gifts]');
  if (!target) return;
  if (!data.configured) return renderEmpty(target, 'Gift storage is not configured on this deployment.');
  giftRecords = data.records ?? [];
  const summary = data.summary ?? {};
  target.innerHTML = `<div class="admin-grid">${[
    ['Issued', summary.issuedCount ?? 0],
    ['Active now', summary.activeCount ?? 0],
    ['Scheduled', summary.futureCount ?? 0],
    ['Partially redeemed', summary.partialCount ?? 0],
    ['Outstanding', money(summary.outstandingCents)],
    ['Redeemed', money(summary.redeemedCents)],
  ].map(([label, value]) => `<div class="admin-card admin-kpi"><p class="admin-kpi__label">${esc(label)}</p><p class="admin-kpi__value">${esc(value)}</p></div>`).join('')}</div><div style="margin-top:1rem;" data-admin-gift-table></div><div data-admin-gift-action style="margin-top:1rem;"></div>`;
  const table = target.querySelector<HTMLElement>('[data-admin-gift-table]');
  if (table) {
    renderTable(table, ['Code', 'Purchaser', 'Recipient', 'Value', 'Redeemed', 'Remaining', 'Valid from', 'State', 'Action'], (data.records ?? []).map((record) => [
      esc(record.code),
      esc(record.purchaserName),
      esc(record.recipientName),
      esc(money(record.valueCents)),
      esc(money(record.redeemedCents)),
      esc(money(record.remainingCents)),
      esc(record.validFromDate),
      `<span class="admin-status">${esc(titleCase(record.activationState))}</span>`,
      `<div class="admin-actions"><button class="btn btn--ghost btn--small" type="button" data-gift-code="${esc(record.code)}" data-gift-action="details">Details</button><button class="btn btn--ghost btn--small" type="button" data-gift-code="${esc(record.code)}" data-gift-action="redeem">Redeem</button><button class="btn btn--ghost btn--small" type="button" data-gift-code="${esc(record.code)}" data-gift-action="void">Void</button></div>`,
    ]), 'No gift certificates match this filter.');
  }
}

function renderGiftDetails(code: string): void {
  const target = document.querySelector<HTMLElement>('[data-admin-gift-detail]');
  const record = giftRecords.find((entry) => entry.code === code);
  if (!target || !record) return;
  const history = (record.history as Array<Record<string, unknown>>) ?? [];
  const adjustments = (record.adjustments as Array<Record<string, unknown>>) ?? [];
  target.hidden = false;
  target.innerHTML = `<div class="admin-card">
    <div class="admin-detail-head"><h3>${esc(record.code)}</h3><button class="btn btn--ghost btn--small" type="button" data-gift-action="details-close">Close</button></div>
    <dl class="admin-definition">
      <dt>State</dt><dd>${esc(titleCase(record.activationState))}</dd>
      <dt>Purchaser</dt><dd>${esc(record.purchaserName)} ? ${esc(record.purchaserEmail)}</dd>
      <dt>Recipient</dt><dd>${esc(record.recipientName)} ? ${esc(record.recipientEmail || 'No recipient email')}</dd>
      <dt>Value</dt><dd>${esc(money(record.valueCents))} ? redeemed ${esc(money(record.redeemedCents))} ? remaining ${esc(money(record.remainingCents))}</dd>
      <dt>Valid from</dt><dd>${esc(record.validFromDate)} (12:00 AM America/Chicago)</dd>
      <dt>Issued</dt><dd>${esc(dateTime(record.issuedAt))}</dd>
      <dt>Stripe session</dt><dd>${esc(record.stripeSessionId || '?')}</dd>
      <dt>Message</dt><dd>${esc(record.message || '?')}</dd>
    </dl>
    <h4>Redemption history</h4>
    ${history.length ? history.map((entry) => `<p class="admin-muted">${esc(dateTime(entry.at))} ? ${esc(money(entry.amountCents))} ? ${esc(entry.reference || 'no reference')} ? ${esc(entry.note || '')}</p>`).join('') : '<p class="admin-muted">Not redeemed yet.</p>'}
    <h4>Refunds and voids</h4>
    ${adjustments.length ? adjustments.map((entry) => `<p class="admin-muted">${esc(dateTime(entry.at))} ? ${esc(titleCase(entry.kind))} ? ${esc(money(entry.amountCents))} ? ${esc(entry.note || '')}</p>`).join('') : '<p class="admin-muted">None.</p>'}
  </div>`;
  target.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function renderGiftAction(code: string, action: string): void {
  const target = document.querySelector<HTMLElement>('[data-admin-gift-action]');
  if (!target) return;
  if (action === 'details') return renderGiftDetails(code);
  if (action === 'details-close') {
    const detail = document.querySelector<HTMLElement>('[data-admin-gift-detail]');
    if (detail) { detail.hidden = true; detail.innerHTML = ''; }
    return;
  }
  target.innerHTML = `<div class="admin-card"><h3>${action === 'redeem' ? 'Redeem' : 'Void'} ${esc(code)}</h3><form class="admin-form" data-form="gift-action"><input type="hidden" name="code" value="${esc(code)}" /><input type="hidden" name="giftAction" value="${esc(action)}" />${action === 'redeem' ? '<label>Amount (USD) <input name="amount" type="number" min="0.01" step="0.01" required /></label><label>Apply to booking request (optional) <input name="bookingRequestId" placeholder="request_..." /></label><label>Reference <input name="reference" /></label>' : ''}<label>Reason / note <input name="note" /></label><label>Your password (step-up) <input name="password" type="password" autocomplete="current-password" required /></label><button class="btn btn--primary btn--small" type="submit">Confirm ${action === 'redeem' ? 'redemption' : 'void'}</button></form></div>`;
}

async function loadReports(): Promise<void> {
  const [data, giftData, analyticsData] = await Promise.all([
    api<{ report?: Record<string, unknown> }>('/api/admin/reports'),
    api<{ configured?: boolean; summary?: Record<string, number> }>('/api/admin/gifts').catch(() => ({ configured: false, summary: {} })),
    api<{
      report?: {
        sessions?: number;
        pageViews?: number;
        eventCount?: number;
        rangeDays?: number;
        consentVersion?: string;
        note?: string;
        funnel?: Array<{ event?: string; count?: number; sessions?: number; rateFromSessions?: number }>;
        topPages?: Array<{ path?: string; views?: number }>;
        sources?: Array<{ source?: string; sessions?: number }>;
        campaigns?: Array<{ campaign?: string; source?: string; medium?: string; sessions?: number }>;
      };
    }>('/api/admin/analytics?days=30').catch(() => ({ report: undefined })),
  ]);
  const report = data.report ?? {};
  const analytics = analyticsData.report;
  const giftSummary = (giftData.summary ?? {}) as Record<string, number>;
  const target = document.querySelector<HTMLElement>('[data-admin-reports]');
  if (!target) return;
  const sum = (rows: unknown) =>
    Array.isArray(rows)
      ? rows.reduce((total, row) => total + Number((row as Record<string, number>).count ?? 0), 0)
      : 0;
  const pct = (value: unknown): string =>
    value === null || value === undefined || !Number.isFinite(Number(value)) ? '—' : `${Number(value)}%`;
  const customers = report.customers as Record<string, number> | undefined;
  const financial = (report.financial ?? {}) as Record<string, number>;
  const aging = (report.aging ?? {}) as Record<string, { count?: number; cents?: number }>;
  const retention = (report.retention ?? {}) as Record<string, unknown>;
  const conversion = (report.conversion ?? {}) as Record<string, unknown>;
  const leadSources = (report.leadSources as Array<Record<string, unknown>> | undefined) ?? [];
  const labor = (report.labor ?? {}) as Record<string, unknown>;
  const durationVariance = (labor.durationVariance ?? {}) as Record<string, unknown>;
  const utilization = (labor.schedulingUtilization ?? {}) as Record<string, unknown>;
  const workerReliability = (report.workerReliability ?? {}) as Record<string, unknown>;
  const quality = (report.quality ?? {}) as Record<string, unknown>;
  const profitability = (report.profitability ?? {}) as Record<string, unknown>;
  const metricDictionary = (report.metricDictionary as Array<Record<string, unknown>> | undefined) ?? [];
  const stageCounts = (conversion.stageCounts ?? {}) as Record<string, number>;
  const kpiCards = (cards: Array<[string, unknown]>) =>
    `<div class="admin-grid">${cards
      .map(
        ([label, value]) =>
          `<div class="admin-card admin-kpi"><p class="admin-kpi__label">${esc(label)}</p><p class="admin-kpi__value">${esc(value)}</p></div>`,
      )
      .join('')}</div>`;
  target.innerHTML = `<div class="admin-card admin-report-actions" style="margin-bottom:1rem;">
    <div class="admin-detail-head">
      <div><h2 class="admin-section-title">Report access and exports</h2><p class="admin-muted">Open the underlying records for any metric, or export the current branch-scoped report and first-party website analytics as CSV.</p></div>
      <div class="admin-actions">
        <a class="btn btn--secondary btn--small" href="/api/admin/reports?format=csv">Export operations CSV</a>
        <a class="btn btn--ghost btn--small" href="/api/admin/analytics?days=30&format=csv">Export website analytics CSV</a>
      </div>
    </div>
    <div class="admin-actions" style="flex-wrap:wrap;margin-top:.5rem;">
      <button class="btn btn--ghost btn--small" type="button" data-report-drilldown="finance">Finance &amp; receivables</button>
      <button class="btn btn--ghost btn--small" type="button" data-report-drilldown="pipeline">Sales pipeline</button>
      <button class="btn btn--ghost btn--small" type="button" data-report-drilldown="recurring">Recurring plans</button>
      <button class="btn btn--ghost btn--small" type="button" data-report-drilldown="timekeeping">Timekeeping</button>
      <button class="btn btn--ghost btn--small" type="button" data-report-drilldown="jobs">Jobs</button>
      <button class="btn btn--ghost btn--small" type="button" data-report-drilldown="customers-recurring">Recurring customers</button>
    </div>
  </div>
  ${kpiCards([
    ['Active customers', customers?.active ?? 0],
    ['Archived customers', customers?.archived ?? 0],
    ['Leads', sum(report.leads)],
    ['Jobs', sum(report.appointments)],
    ['Recurring plans', sum(report.recurring)],
    ['Invoices', sum(report.invoices)],
  ])}
  <p class="admin-muted">Report generated ${esc(report.generatedAt ? dateTime(report.generatedAt) : 'now')}. Each metric below uses the documented definition in the metric dictionary at the bottom of this page.</p>
  <div class="admin-card" style="margin-top:1rem;"><h2 class="admin-section-title">Revenue, by actual stage</h2>
    <p class="admin-muted">Quoted work is not cash. Invoiced work is not collected. Void invoices are excluded from receivables.</p>
    ${kpiCards([
      ['Open quoted estimates', money(financial.quotedCents)],
      ['Invoiced (non-void)', money(financial.invoicedCents)],
      ['Collected payments', money(financial.collectedCents)],
      ['Outstanding balances', money(financial.outstandingCents)],
      ['Discounts on invoices', money(financial.discountCents)],
      ['Refunded', money(financial.refundedCents)],
      ['Net collected', money(financial.netCollectedCents)],
      ['Recurring monthly value', money(financial.recurringMonthlyCents)],
    ])}
  </div>
  <div class="admin-card" style="margin-top:1rem;"><h2 class="admin-section-title">Receivables aging</h2>
    <p class="admin-muted">Open, partially paid and overdue invoice balances by days past due. Amounts are balances, not original invoice totals.</p>
    <div data-admin-report-aging></div>
  </div>
  <div class="admin-card" style="margin-top:1rem;"><h2 class="admin-section-title">Conversion, retention and lead sources</h2>
    ${kpiCards([
      ['Active inquiries', conversion.totalInquiries ?? 0],
      ['Closed win rate', pct(conversion.closedWinRatePercent)],
      ['Overall won', pct(conversion.overallWonPercent)],
      ['Estimate acceptance', pct(conversion.estimateAcceptancePercent)],
      ['Repeat-customer retention', pct(retention.retentionPercent)],
      ['Customers with completed jobs', retention.customersWithCompletedJobs ?? 0],
      ['Active recurring customers', retention.activeRecurringCustomers ?? 0],
      ['New customers this month', retention.newCustomersThisMonth ?? 0],
    ])}
    <h3>Lead-source performance</h3>
    <div data-admin-report-sources></div>
    <h3>Pipeline stages</h3>
    <div data-admin-report-stages></div>
  </div>
  <div class="admin-card" style="margin-top:1rem;"><h2 class="admin-section-title">Recurring service and worker reliability</h2>
    ${kpiCards([
      ['Recurring worker runs (30 days)', workerReliability.totalRunsLast30Days ?? 0],
      ['Worker success rate (30 days)', pct(workerReliability.successPercentLast30Days)],
      ['Latest worker run', titleCase(String(workerReliability.latestRunStatus ?? 'not recorded'))],
      ['Unresolved active plans', workerReliability.unresolvedActivePlans ?? 0],
      ['Latest worker run at', workerReliability.latestRunStartedAt ? dateTime(workerReliability.latestRunStartedAt) : '—'],
      ['Active recurring plans', retention.activeRecurringCustomers ?? 0],
    ])}
    <p class="admin-muted">Historical failed runs are preserved in the worker run history above; this summary distinguishes the last 30 days from the latest scheduled verification.</p>
  </div>
  <div class="admin-card" style="margin-top:1rem;"><h2 class="admin-section-title">Labor, duration variance and scheduling utilization</h2>
    <p class="admin-muted">Based only on closed timekeeping work intervals. Utilization uses active bookable team members and a 7-day, 12-hour-per-day theoretical capacity; it does not account for time off or travel and is directional only.</p>
    ${kpiCards([
      ['Recorded work hours', labor.totalWorkHours ?? 0],
      ['Duration sample (completed jobs)', durationVariance.sampleSize ?? 0],
      ['Average variance', durationVariance.averageVarianceMinutes === null || durationVariance.averageVarianceMinutes === undefined ? '—' : `${Number(durationVariance.averageVarianceMinutes)} min`],
      ['Duration variance %', pct(durationVariance.variancePercent)],
      ['Next 7 days scheduled hours', utilization.next7DaysScheduledHours ?? 0],
      ['Next 7 days jobs', utilization.next7DaysJobs ?? 0],
      ['Theoretical capacity hours', utilization.theoreticalCapacityHours ?? 0],
      ['Utilization', pct(utilization.utilizationPercent)],
    ])}
    <h3>Employee hours</h3>
    <div data-admin-report-labor></div>
  </div>
  <div class="admin-card" style="margin-top:1rem;"><h2 class="admin-section-title">Operational quality</h2>
    ${kpiCards([
      ['Completed jobs (90 days)', quality.completedJobsLast90Days ?? 0],
      ['Jobs with photos (90 days)', quality.jobsWithPhotosLast90Days ?? 0],
      ['Photo coverage', pct(quality.photoCoveragePercent)],
      ['Checklist completion', pct(quality.checklistCompletionPercent)],
      ['Completed inspections (90 days)', quality.inspectionsLast90Days ?? 0],
      ['Inspection average score', quality.inspectionAverageScore ?? '—'],
      ['Inspections needing follow-up', quality.inspectionsNeedingFollowUp ?? 0],
    ])}
  </div>
  <div class="admin-card" style="margin-top:1rem;"><h2 class="admin-section-title">Profitability readiness</h2>
    <p class="admin-muted">${esc(String(profitability.note ?? 'Profitability is not reported as complete until all costs are recorded.'))}</p>
    ${kpiCards([
      ['Net collected', money(profitability.netCollectedCents)],
      ['Known approved payroll', profitability.knownLaborCostCents === null ? 'Not recorded' : money(profitability.knownLaborCostCents)],
      ['Contribution after known labor', profitability.contributionAfterKnownLaborCents === null ? 'Not calculated' : money(profitability.contributionAfterKnownLaborCents)],
      ['Profitability ready', 'No'],
    ])}
    <p class="admin-error"><strong>Missing cost categories:</strong> ${esc(((profitability.missingCostCategories as string[] | undefined) ?? []).join(', '))}</p>
  </div>
  <div class="admin-card" style="margin-top:1rem;"><h2 class="admin-section-title">Monthly collected revenue</h2><div data-admin-report-monthly></div></div>
  <div class="admin-card" style="margin-top:1rem;"><h2 class="admin-section-title">Gift activity</h2>${kpiCards(giftData.configured ? [
    ['Issued', giftSummary.issuedCount ?? 0],
    ['Active', giftSummary.activeCount ?? 0],
    ['Outstanding', money(giftSummary.outstandingCents)],
    ['Redeemed', money(giftSummary.redeemedCents)],
  ] : [['Gift storage', 'Not configured']])}</div>
  <div class="admin-card" style="margin-top:1rem;"><h2 class="admin-section-title">Payment mix</h2><div data-admin-report-payments></div></div>
  <div class="admin-card" style="margin-top:1rem;" data-admin-report-analytics>
    <div class="admin-detail-head">
      <div><h2 class="admin-section-title">Website and conversion intelligence (first-party)</h2><p class="admin-muted">${esc(analytics?.note ?? 'Consent-gated first-party analytics are unavailable for this deployment.')}</p></div>
      <a class="btn btn--ghost btn--small" href="/api/admin/analytics?days=30&format=csv">Export CSV</a>
    </div>
    ${analytics
      ? `${kpiCards([
          ['Anonymous sessions', analytics.sessions ?? 0],
          ['Page views', analytics.pageViews ?? 0],
          ['Recorded events', analytics.eventCount ?? 0],
          ['Window', `${analytics.rangeDays ?? 30} days`],
        ])}
        <h3>Conversion funnel</h3><div data-admin-report-funnel></div>
        <h3>Top pages</h3><div data-admin-report-pages></div>
        <h3>Sources and campaigns</h3><div data-admin-report-attribution></div>`
      : ''}
  </div>
  <details class="admin-card admin-detail-toggle" style="margin-top:1rem;">
    <summary>Reporting metric dictionary (${metricDictionary.length} metrics)</summary>
    <div class="admin-table-scroll" style="margin-top:.75rem;"><table class="admin-table"><thead><tr><th>Metric</th><th>Label</th><th>Definition</th><th>Excludes / caveats</th></tr></thead><tbody>${metricDictionary
      .map(
        (entry) =>
          `<tr><td><code>${esc(entry.key)}</code></td><td>${esc(entry.label)}</td><td>${esc(entry.definition)}</td><td>${esc(entry.excludes)}</td></tr>`,
      )
      .join('')}</tbody></table></div>
    <p class="admin-muted">This dictionary is served with the report so every figure can be explained consistently.</p>
  </details>`;
  const agingTable = target.querySelector<HTMLElement>('[data-admin-report-aging]');
  if (agingTable) {
    renderTable(
      agingTable,
      ['Bucket', 'Invoices', 'Balance'],
      [
        ['Current (not yet due)', aging.current?.count ?? 0, aging.current?.cents ?? 0],
        ['1–30 days past due', aging.days1to30?.count ?? 0, aging.days1to30?.cents ?? 0],
        ['31–60 days past due', aging.days31to60?.count ?? 0, aging.days31to60?.cents ?? 0],
        ['61–90 days past due', aging.days61to90?.count ?? 0, aging.days61to90?.cents ?? 0],
        ['90+ days past due', aging.days90plus?.count ?? 0, aging.days90plus?.cents ?? 0],
        ['Total receivable', aging.total?.count ?? 0, aging.total?.cents ?? 0],
      ].map(([label, count, cents]) => [esc(label), esc(count), esc(money(cents))]),
      'No outstanding invoice balances.',
    );
  }
  const sourcesTable = target.querySelector<HTMLElement>('[data-admin-report-sources]');
  if (sourcesTable) {
    renderTable(
      sourcesTable,
      ['Source', 'Inquiries', 'Open', 'Won', 'Lost', 'Win rate', 'Estimated value', 'Drilldown'],
      leadSources.map((row) => [
        esc(titleCase(row.source)),
        esc(row.total ?? 0),
        esc(row.open ?? 0),
        esc(row.won ?? 0),
        esc(row.lost ?? 0),
        esc(pct(row.winRatePercent)),
        esc(money(row.pipelineValueCents ?? 0)),
        `<button class="btn btn--ghost btn--small" type="button" data-report-source="${esc(String(row.source ?? ''))}">Open inquiries</button>`,
      ]),
      'No inquiries recorded yet.',
    );
  }
  const stagesTable = target.querySelector<HTMLElement>('[data-admin-report-stages]');
  if (stagesTable) {
    const stageLabels: Array<[string, string]> = [
      ['new', 'New inquiry'],
      ['contacted', 'Contacted'],
      ['estimate_preparing', 'Estimate in preparation'],
      ['estimate_sent', 'Estimate sent'],
      ['follow_up', 'Follow-up required'],
      ['won', 'Won'],
      ['lost', 'Lost'],
      ['nurture', 'Nurture'],
    ];
    renderTable(
      stagesTable,
      ['Stage', 'Inquiries'],
      stageLabels.map(([key, label]) => [esc(label), esc(stageCounts[key] ?? 0)]),
      'No active inquiries.',
    );
  }
  const laborTable = target.querySelector<HTMLElement>('[data-admin-report-labor]');
  if (laborTable) {
    const employees = (labor.employees as Array<Record<string, unknown>> | undefined) ?? [];
    renderTable(
      laborTable,
      ['Employee', 'Work hours', 'Break hours'],
      employees
        .filter((row) => Number(row.workHours ?? 0) > 0 || Number(row.breakHours ?? 0) > 0)
        .map((row) => [esc(row.displayName ?? 'Team member'), esc(row.workHours ?? 0), esc(row.breakHours ?? 0)]),
      'No closed timekeeping intervals are recorded yet.',
    );
  }
  const monthly = target.querySelector<HTMLElement>('[data-admin-report-monthly]');
  if (monthly) renderTable(monthly, ['Month', 'Payments', 'Collected'], ((report.monthly as Array<Record<string, unknown>>) ?? []).map((row) => [esc(row.month), esc(row.payment_count), esc(money(row.payment_cents))]), 'No payment history yet.');
  const payments = target.querySelector<HTMLElement>('[data-admin-report-payments]');
  if (payments) renderTable(payments, ['Provider', 'Status', 'Count', 'Total'], ((report.payments as Array<Record<string, unknown>>) ?? []).map((row) => [esc(titleCase(row.provider)), esc(row.status), esc(row.count), esc(money(row.total_cents))]), 'No payment history yet.');
  const funnelTable = target.querySelector<HTMLElement>('[data-admin-report-funnel]');
  if (funnelTable) {
    renderTable(
      funnelTable,
      ['Funnel step', 'Events', 'Unique sessions', 'Rate from sessions'],
      (analytics?.funnel ?? []).map((row) => [
        esc(titleCase(String(row.event ?? '').replaceAll('_', ' '))),
        esc(row.count ?? 0),
        esc(row.sessions ?? 0),
        esc(`${row.rateFromSessions ?? 0}%`),
      ]),
      'No consent-granted funnel activity recorded in this window.',
    );
  }
  const pagesTable = target.querySelector<HTMLElement>('[data-admin-report-pages]');
  if (pagesTable) {
    renderTable(
      pagesTable,
      ['Path', 'Page views'],
      (analytics?.topPages ?? []).map((row) => [esc(row.path ?? '/'), esc(row.views ?? 0)]),
      'No consented page views recorded in this window.',
    );
  }
  const attributionTable = target.querySelector<HTMLElement>('[data-admin-report-attribution]');
  if (attributionTable) {
    renderTable(
      attributionTable,
      ['Type', 'Source / campaign', 'Medium', 'Sessions'],
      [
        ...(analytics?.sources ?? []).map((row) => ['Source', String(row.source ?? 'direct'), '', row.sessions ?? 0]),
        ...(analytics?.campaigns ?? []).map((row) => ['Campaign', String(row.campaign ?? ''), String(row.medium ?? ''), row.sessions ?? 0]),
      ],
      'No attribution recorded in this window.',
    );
  }
}

document.addEventListener('click', (event) => {
  const drill = (event.target as HTMLElement).closest<HTMLElement>('[data-report-drilldown]');
  if (drill) {
    const target = drill.dataset.reportDrilldown ?? '';
    void (async () => {
      if (target === 'customers-recurring') {
        await loadView('customers');
        const form = document.querySelector<HTMLFormElement>('[data-admin-customer-search]');
        const statusSelect = form?.querySelector<HTMLSelectElement>('select[name="status"]');
        const segmentSelect = form?.querySelector<HTMLSelectElement>('select[name="segment"]');
        if (statusSelect) statusSelect.value = 'active';
        if (segmentSelect) segmentSelect.value = 'recurring';
        customerPage.status = 'active';
        customerPage.segment = 'recurring';
        customerPage.offset = 0;
        await loadCustomers('');
        return;
      }
      if (target === 'pipeline') {
        await loadView('leads');
        document.querySelector<HTMLElement>('[data-admin-pipeline-card]')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        return;
      }
      if (target === 'finance' || target === 'recurring' || target === 'timekeeping' || target === 'jobs') {
        await loadView(target);
      }
    })().catch((error) => setAppError(friendly(error)));
    return;
  }
  const source = (event.target as HTMLElement).closest<HTMLElement>('[data-report-source]');
  if (source) {
    const value = source.dataset.reportSource ?? '';
    void (async () => {
      await loadView('leads');
      pipelineFilters.q = value;
      const search = document.querySelector<HTMLInputElement>('[data-pipeline-search]');
      if (search) search.value = value;
      await loadPipeline();
      document.querySelector<HTMLElement>('[data-admin-pipeline-card]')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    })().catch((error) => setAppError(friendly(error)));
  }
});

interface CommunicationSettingsShape {
  schemaVersion: number;
  departments: Record<string, { address: string; enabled: boolean }>;
  routing: Record<string, string[]>;
  branchRouting: Record<string, Record<string, string[]>>;
  replyTo: Record<string, string>;
  templates: Record<string, { subject: string; body: string; enabled: boolean }>;
  alerts: { escalationMinutes: number; failureThreshold: number };
}

interface CommunicationMetadataShape {
  departments: Array<{ key: string; label: string }>;
  events: Array<{ key: string; label: string; critical: boolean; defaults: string[]; description: string }>;
  replyTo: Array<{ key: string; label: string }>;
  templates: Array<{ key: string; label?: string; variables?: readonly string[] }>;
  branches: Array<{ id: string; name: string }>;
}

interface CommunicationsPayload {
  settings?: CommunicationSettingsShape;
  source?: string;
  valid?: boolean;
  errors?: string[];
  versions?: Array<Record<string, unknown>>;
  health?: {
    summary?: Record<string, number>;
    recent?: Array<Record<string, unknown>>;
    leadFailures?: Array<Record<string, unknown>>;
    bookingFailures?: Array<Record<string, unknown>>;
    receiptFailures?: Array<Record<string, unknown>>;
    note?: string;
  };
  provider?: Record<string, unknown>;
  metadata?: CommunicationMetadataShape;
}

let communicationsPayload: CommunicationsPayload | null = null;
let communicationsActiveTemplate = 'booking_confirmation';

function communicationDepartmentOptions(selected: string): string {
  const departments = communicationsPayload?.metadata?.departments ?? [];
  return departments.map((department) => `<option value="${esc(department.key)}"${department.key === selected ? ' selected' : ''}>${esc(department.label)}</option>`).join('');
}

function populateCommunicationForm(): void {
  const payload = communicationsPayload;
  const settings = payload?.settings;
  if (!settings || !payload.metadata) return;
  const routingTarget = document.querySelector<HTMLElement>('[data-communications-routing]');
  if (routingTarget) {
    routingTarget.innerHTML = payload.metadata.events.map((event) => {
      const selected = settings.routing[event.key] ?? [];
      const options = payload.metadata!.departments.map((department) => {
        const checked = selected.includes(department.key);
        return `<label style="display:inline-flex;align-items:center;gap:.35rem;margin-right:1rem;"><input type="checkbox" data-communication-route="${esc(event.key)}" value="${esc(department.key)}"${checked ? ' checked' : ''}${event.critical ? ' disabled' : ''} /> ${esc(department.label)}</label>`;
      }).join('');
      return `<div class="admin-record"><p><strong>${esc(event.label)}</strong>${event.critical ? ' <span class="admin-status">Critical</span>' : ''}</p><p class="admin-muted">${esc(event.description)}</p><div>${options}</div>${event.critical ? '<p class="admin-muted">Admin and Owner are required and cannot be changed.</p>' : ''}</div>`;
    }).join('');
  }
  const branchTarget = document.querySelector<HTMLElement>('[data-communications-branch-routing]');
  if (branchTarget) {
    branchTarget.innerHTML = (payload.metadata.branches ?? []).map((branch) => {
      const overrides = settings.branchRouting?.[branch.id] ?? {};
      const events = payload.metadata!.events.map((event) => {
        if (event.critical) return '';
        const selected = overrides[event.key] ?? [];
        const options = payload.metadata!.departments
          .filter((department) => department.key !== 'owner')
          .map((department) => {
            const checked = selected.includes(department.key);
            return `<label style="display:inline-flex;align-items:center;gap:.35rem;margin-right:1rem;"><input type="checkbox" data-branch-route="${esc(branch.id)}" data-branch-event="${esc(event.key)}" value="${esc(department.key)}"${checked ? ' checked' : ''} /> ${esc(department.label)}</label>`;
          })
          .join('');
        return `<div class="admin-record"><p><strong>${esc(event.label)}</strong></p><div>${options}</div></div>`;
      }).filter(Boolean).join('');
      return `<details class="admin-detail-toggle"${branch.id === 'branch_pensacola' ? ' open' : ''}><summary>${esc(branch.name)} overrides</summary>${events}</details>`;
    }).join('');
  }
  const replyTarget = document.querySelector<HTMLElement>('[data-communications-reply-to]');
  if (replyTarget) {
    replyTarget.innerHTML = payload.metadata.replyTo.map((entry) => `<label>${esc(entry.label)} <select data-communication-reply-to="${esc(entry.key)}">${communicationDepartmentOptions(settings.replyTo[entry.key] ?? '')}</select></label>`).join('');
  }
  const templateSelect = document.querySelector<HTMLSelectElement>('[data-communications-template-select]');
  if (templateSelect) {
    templateSelect.innerHTML = payload.metadata.templates.map((template) => `<option value="${esc(template.key)}"${template.key === communicationsActiveTemplate ? ' selected' : ''}>${esc(template.label ?? titleCase(template.key.replaceAll('_', ' ')))}</option>`).join('');
  }
  loadCommunicationTemplateEditor();
  const escalation = document.querySelector<HTMLInputElement>('[data-communications-escalation]');
  if (escalation) escalation.value = String(settings.alerts.escalationMinutes);
  const threshold = document.querySelector<HTMLInputElement>('[data-communications-threshold]');
  if (threshold) threshold.value = String(settings.alerts.failureThreshold);
  const testSelect = document.querySelector<HTMLSelectElement>('[data-communications-test-department]');
  if (testSelect) {
    const previous = testSelect.value;
    testSelect.innerHTML = payload.metadata.departments.map((department) => `<option value="${esc(department.key)}">${esc(department.label)} - ${esc(settings.departments[department.key]?.address ?? '')}</option>`).join('');
    if (previous) testSelect.value = previous;
  }
}

function communicationTemplateMeta(): { key: string; label?: string; variables?: readonly string[] } | undefined {
  return communicationsPayload?.metadata?.templates.find((template) => template.key === communicationsActiveTemplate);
}

function communicationVariableLabel(variable: string): string {
  return titleCase(variable.replaceAll('_', ' '));
}

function communicationEditorHtml(body: string): string {
  return esc(body)
    .replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_match, variable: string) => `<span class="admin-email-token" contenteditable="false" data-email-variable="${esc(variable)}">${esc(communicationVariableLabel(variable))}</span>`)
    .replace(/\n/g, '<br>');
}

function serializeCommunicationEditor(root: HTMLElement): string {
  let output = '';
  const walk = (node: Node): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      output += node.nodeValue ?? '';
      return;
    }
    if (!(node instanceof HTMLElement)) return;
    const variable = node.dataset.emailVariable;
    if (variable) {
      output += `{{${variable}}}`;
      return;
    }
    if (node.tagName === 'BR') {
      output += '\n';
      return;
    }
    const block = node.tagName === 'DIV' || node.tagName === 'P';
    for (const child of Array.from(node.childNodes)) walk(child);
    if (block && !output.endsWith('\n')) output += '\n';
  };
  for (const child of Array.from(root.childNodes)) walk(child);
  return output
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
function insertCommunicationVariable(variable: string): void {
  const editor = document.querySelector<HTMLElement>('[data-communications-body]');
  if (!editor || !variable) return;
  const chip = document.createElement('span');
  chip.className = 'admin-email-token';
  chip.contentEditable = 'false';
  chip.dataset.emailVariable = variable;
  chip.textContent = communicationVariableLabel(variable);
  const space = document.createTextNode(' ');
  const selection = window.getSelection();
  editor.focus();
  if (selection && selection.rangeCount > 0 && editor.contains(selection.anchorNode)) {
    const range = selection.getRangeAt(0);
    range.deleteContents();
    range.insertNode(space);
    range.insertNode(chip);
    range.setStartAfter(space);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
    return;
  }
  editor.append(chip, space);
}

function communicationErrorText(raw: string): string {
  const separator = raw.indexOf(':');
  const scope = separator > 0 ? raw.slice(0, separator) : '';
  const message = (separator > 0 ? raw.slice(separator + 1) : raw).trim();
  let scopeLabel = '';
  if (scope.startsWith('routing.')) {
    const key = scope.slice('routing.'.length);
    scopeLabel = communicationsPayload?.metadata?.events.find((event) => event.key === key)?.label ?? 'Notification routing';
  } else if (scope.startsWith('departments.')) {
    scopeLabel = 'Department address';
  } else if (scope.startsWith('replyTo.')) {
    scopeLabel = 'Reply-to department';
  } else if (scope.startsWith('alerts.')) {
    scopeLabel = 'Alert thresholds';
  } else if (scope) {
    scopeLabel = communicationsPayload?.metadata?.templates.find((template) => template.key === scope)?.label ?? titleCase(scope.replaceAll('_', ' '));
  }
  const readable = message
    .replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_match, variable: string) => `“${communicationVariableLabel(variable)}”`)
    .replace(/\bvariable\b/g, 'field');
  return scopeLabel ? `${scopeLabel}: ${readable}` : readable;
}

function renderCommunicationErrors(errors: HTMLElement | null, error: unknown): void {
  if (!errors) return;
  const details = (error as Error & { details?: string[] }).details ?? [];
  errors.innerHTML = `<p>${esc(friendly(error))}</p>${details.length ? `<ul>${details.slice(0, 12).map((detail) => `<li>${esc(communicationErrorText(detail))}</li>`).join('')}</ul>` : ''}`;
}

function loadCommunicationTemplateEditor(): void {
  const settings = communicationsPayload?.settings;
  if (!settings) return;
  const meta = communicationTemplateMeta();
  const template = settings.templates[communicationsActiveTemplate];
  const subject = document.querySelector<HTMLElement>('[data-communications-subject]');
  const body = document.querySelector<HTMLElement>('[data-communications-body]');
  if (subject) subject.innerHTML = communicationEditorHtml(template?.subject ?? '').replace(/<br>/g, ' ');
  if (body) body.innerHTML = communicationEditorHtml(template?.body ?? '');
  const variables = meta?.variables ?? [];
  const variableSelect = document.querySelector<HTMLSelectElement>('[data-communications-variable-select]');
  if (variableSelect) {
    variableSelect.innerHTML = variables.length
      ? variables.map((variable) => `<option value="${esc(variable)}">${esc(communicationVariableLabel(variable))}</option>`).join('')
      : '<option value="">No automatic fields for this email</option>';
  }
  const guide = document.querySelector<HTMLElement>('[data-communications-template-guide]');
  if (guide) {
    guide.innerHTML = `<p><strong>${esc(meta?.label ?? titleCase(communicationsActiveTemplate.replaceAll('_', ' ')))}</strong></p><p class="admin-muted">${variables.length ? 'The labeled fields below fill automatically from the customer and job record. Place them wherever they belong in the message.' : 'This email uses fixed wording and no automatic fields.'}</p>${variables.length ? `<p>${variables.map((variable) => `<span class="admin-email-token">${esc(communicationVariableLabel(variable))}</span>`).join(' ')}</p>` : ''}`;
  }
  const preview = document.querySelector<HTMLElement>('[data-communications-preview]');
  if (preview) preview.innerHTML = '';
}

function readCommunicationSettingsFromForm(): CommunicationSettingsShape | null {
  const payload = communicationsPayload;
  if (!payload?.settings) return null;
  const settings: CommunicationSettingsShape = {
    schemaVersion: payload.settings.schemaVersion,
    departments: payload.settings.departments,
    routing: { ...payload.settings.routing },
    branchRouting: JSON.parse(JSON.stringify(payload.settings.branchRouting ?? {})) as Record<string, Record<string, string[]>>,
    replyTo: { ...payload.settings.replyTo },
    templates: { ...payload.settings.templates },
    alerts: { ...payload.settings.alerts },
  };
  for (const checkbox of document.querySelectorAll<HTMLInputElement>('[data-communication-route]')) {
    const eventKey = checkbox.dataset.communicationRoute ?? '';
    if (!eventKey) continue;
    const current = new Set(settings.routing[eventKey] ?? []);
    if (checkbox.checked) current.add(checkbox.value); else current.delete(checkbox.value);
    settings.routing[eventKey] = [...current];
  }
  for (const checkbox of document.querySelectorAll<HTMLInputElement>('[data-branch-route]')) {
    const branchId = checkbox.dataset.branchRoute ?? '';
    const eventKey = checkbox.dataset.branchEvent ?? '';
    if (!branchId || !eventKey) continue;
    const branch = settings.branchRouting[branchId] ?? {};
    const current = new Set(branch[eventKey] ?? []);
    if (checkbox.checked) current.add(checkbox.value); else current.delete(checkbox.value);
    if (current.size > 0) branch[eventKey] = [...current];
    else delete branch[eventKey];
    if (Object.keys(branch).length > 0) settings.branchRouting[branchId] = branch;
    else delete settings.branchRouting[branchId];
  }
  for (const select of document.querySelectorAll<HTMLSelectElement>('[data-communication-reply-to]')) {
    const key = select.dataset.communicationReplyTo ?? '';
    if (key) settings.replyTo[key] = select.value;
  }
  const subject = document.querySelector<HTMLElement>('[data-communications-subject]');
  const body = document.querySelector<HTMLElement>('[data-communications-body]');
  if (settings.templates[communicationsActiveTemplate]) {
    settings.templates[communicationsActiveTemplate] = {
      ...settings.templates[communicationsActiveTemplate]!,
      subject: subject ? serializeCommunicationEditor(subject).replace(/\n/g, ' ') : '',
      body: body ? serializeCommunicationEditor(body) : '',
    };
  }
  const escalation = document.querySelector<HTMLInputElement>('[data-communications-escalation]');
  const threshold = document.querySelector<HTMLInputElement>('[data-communications-threshold]');
  if (escalation) settings.alerts.escalationMinutes = Number(escalation.value);
  if (threshold) settings.alerts.failureThreshold = Number(threshold.value);
  return settings;
}

function renderCommunicationHealth(payload: CommunicationsPayload): void {
  const providerTarget = document.querySelector<HTMLElement>('[data-admin-communications-provider]');
  if (providerTarget) {
    const provider = payload.provider ?? {};
    providerTarget.innerHTML = `<div class="admin-table-scroll"><table class="admin-table"><tbody>${[
      ['Provider', provider.provider ?? 'resend'],
      ['Resend API key configured', provider.resendConfigured ? 'Yes' : 'No'],
      ['Sender address configured', provider.senderConfigured ? 'Yes' : 'No'],
      ['Reply-to configured', provider.replyToConfigured ? 'Yes' : 'No'],
      ['Sending domain', provider.domain ?? 'sparkling-standard.com'],
    ].map(([label, value]) => `<tr><th>${esc(label)}</th><td>${esc(value)}</td></tr>`).join('')}</tbody></table></div><p class="admin-muted">${esc(provider.note ?? '')}</p>`;
  }
  const healthTarget = document.querySelector<HTMLElement>('[data-admin-communications-health]');
  if (healthTarget) {
    const health = payload.health ?? {};
    const summary = health.summary ?? {};
    healthTarget.innerHTML = `<div class="admin-grid">${Object.entries(summary).map(([status, count]) => `<div class="admin-card admin-kpi"><p class="admin-kpi__label">${esc(titleCase(status))}</p><p class="admin-kpi__value">${esc(count)}</p></div>`).join('') || '<p class="admin-muted">No recorded delivery events yet.</p>'}</div>` +
      ((health.recent ?? []).length ? `<div class="admin-table-scroll" style="margin-top:1rem;"><table class="admin-table"><thead><tr><th>When</th><th>Event</th><th>Department</th><th>Recipient</th><th>Status</th><th>Detail</th></tr></thead><tbody>${(health.recent ?? []).map((event) => `<tr><td>${esc(dateTime(event.created_at))}</td><td>${esc(event.event_key)}</td><td>${esc(event.department)}</td><td>${esc(event.recipient)}</td><td>${esc(titleCase(event.status))}</td><td>${esc(event.error_code || '-')}</td></tr>`).join('')}</tbody></table></div>` : '') +
      `<p class="admin-muted">${esc(health.note ?? '')}</p>`;
  }
  const failureTarget = document.querySelector<HTMLElement>('[data-admin-communications-failures]');
  if (failureTarget) {
    const failures: Array<[string, Array<Record<string, unknown>>]> = [
      ['Lead notifications', payload.health?.leadFailures ?? []],
      ['Booking notifications', payload.health?.bookingFailures ?? []],
      ['Payment receipts', payload.health?.receiptFailures ?? []],
    ];
    failureTarget.innerHTML = failures.map(([label, rows]) => `<h3 style="font-size:.95rem;">${esc(label)} (${rows.length})</h3>${rows.length ? `<div class="admin-table-scroll"><table class="admin-table"><thead><tr><th>Record</th><th>Status</th><th>Detail</th><th>When</th></tr></thead><tbody>${rows.map((row) => `<tr><td>${esc(row.quote_reference || row.invoice_id || row.id)}</td><td>${esc(row.status || row.delivery_status)}</td><td>${esc(row.last_delivery_error || row.error_detail || row.error_code)}</td><td>${esc(dateTime(row.created_at))}</td></tr>`).join('')}</tbody></table></div>` : '<p class="admin-muted">None recorded.</p>'}`).join('');
  }
}

async function loadNotificationRetries(): Promise<void> {
  const target = document.querySelector<HTMLElement>('[data-admin-communications-retries]');
  if (!target) return;
  const data = await api<{ retries?: Array<Record<string, unknown>> }>(
    '/api/admin/communications?view=retries',
  );
  const rows = data.retries ?? [];
  target.innerHTML = `<h3 style="font-size:.95rem;">Failed email retry queue (${rows.length})</h3>${
    rows.length
      ? `<div class="admin-table-scroll"><table class="admin-table"><thead><tr><th>When</th><th>Event</th><th>Recipient</th><th>Subject</th><th>Status</th><th>Attempts</th><th>Actions</th></tr></thead><tbody>${rows
          .map(
            (row) => `<tr><td>${esc(dateTime(row.created_at))}</td><td>${esc(row.event_key)}</td><td>${esc(row.recipient)}</td><td>${esc(row.subject)}</td><td>${esc(titleCase(String(row.status)))}${row.last_error ? `<br /><span class="admin-muted">${esc(row.last_error)}</span>` : ''}</td><td>${esc(row.attempts)}</td><td>${row.status === 'pending' || row.status === 'failed' ? `<button class="btn btn--secondary btn--small" type="button" data-admin-action="communications-retry" data-id="${esc(row.id)}">Retry</button> <button class="btn btn--ghost btn--small" type="button" data-admin-action="communications-discard" data-id="${esc(row.id)}">Discard</button>` : ''}</td></tr>`,
          )
          .join('')}</tbody></table></div>`
      : '<p class="admin-muted">No failed provider deliveries are queued.</p>'
  }`;
}

async function loadCommunications(): Promise<void> {
  const data = await api<CommunicationsPayload>('/api/admin/communications');
  communicationsPayload = data;
  const status = document.querySelector<HTMLElement>('[data-admin-communications-status]');
  if (status) {
    const stored = data.source === 'stored';
    status.innerHTML = `<p>${stored ? 'Saved configuration is active.' : 'Approved defaults are active; no saved configuration exists yet.'}${data.valid === false ? ' <strong>The stored configuration is invalid and defaults are being used until corrected.</strong>' : ''}</p>` +
      (data.valid === false && data.errors?.length ? `<ul class="admin-muted">${data.errors.map((error) => `<li>${esc(error)}</li>`).join('')}</ul>` : '');
  }
  renderCommunicationHealth(data);
  void loadNotificationRetries().catch(() => undefined);
  populateCommunicationForm();
  const versionsTarget = document.querySelector<HTMLElement>('[data-communications-versions]');
  if (versionsTarget) {
    const versions = data.versions ?? [];
    versionsTarget.innerHTML = versions.length
      ? `<div class="admin-table-scroll"><table class="admin-table"><thead><tr><th>Version</th><th>Saved</th><th>By</th><th>Change note</th></tr></thead><tbody>${versions.map((version) => `<tr><td>${esc(version.version)}</td><td>${esc(dateTime(version.created_at))}</td><td>${esc(version.created_by || 'system')}</td><td>${esc(version.change_note || '-')}</td></tr>`).join('')}</tbody></table></div>`
      : '<p class="admin-muted">No configuration versions have been saved yet.</p>';
  }
}

document.querySelector<HTMLSelectElement>('[data-communications-template-select]')?.addEventListener('change', (event) => {
  communicationsActiveTemplate = (event.target as HTMLSelectElement).value;
  loadCommunicationTemplateEditor();
});

document.querySelector<HTMLElement>('[data-admin-view="communications"]')?.addEventListener('click', (event) => {
  const action = (event.target as HTMLElement).closest<HTMLElement>('[data-admin-action]')?.dataset.adminAction;
  if (action === 'communications-insert-variable') {
    const variable = document.querySelector<HTMLSelectElement>('[data-communications-variable-select]')?.value ?? '';
    insertCommunicationVariable(variable);
  }
  if (action === 'communications-approved-wording') {
    const status = document.querySelector<HTMLElement>('[data-communications-form-status]');
    void api<{ settings?: CommunicationSettingsShape }>('/api/admin/communications?view=defaults')
      .then((defaults) => {
        const template = defaults.settings?.templates[communicationsActiveTemplate];
        if (!template) throw new Error('template_key_invalid');
        const subject = document.querySelector<HTMLElement>('[data-communications-subject]');
        const body = document.querySelector<HTMLElement>('[data-communications-body]');
        if (subject) subject.innerHTML = communicationEditorHtml(template.subject).replace(/<br>/g, ' ');
        if (body) body.innerHTML = communicationEditorHtml(template.body);
        if (status) status.textContent = 'Approved wording loaded. Save configuration to apply it.';
      })
      .catch((error) => {
        if (status) status.textContent = friendly(error);
      });
  }
  if (action === 'communications-preview') {
    const settings = readCommunicationSettingsFromForm();
    if (!settings) return;
    const target = document.querySelector<HTMLElement>('[data-communications-preview]');
    void api<{ preview?: { subject?: string; body?: string }; details?: string[] }>('/api/admin/communications', {
      method: 'POST',
      body: JSON.stringify({ action: 'preview', templateKey: communicationsActiveTemplate, settings }),
    }).then((result) => {
      if (target) target.innerHTML = `<div class="admin-record"><p><strong>${esc(result.preview?.subject ?? '')}</strong></p><pre style="white-space:pre-wrap">${esc(result.preview?.body ?? '')}</pre></div>`;
    }).catch((error) => {
      if (target) target.innerHTML = `<p class="admin-error">${esc(friendly(error))}</p>${(error as Error & { details?: string[] }).details?.length ? `<ul>${(error as Error & { details?: string[] }).details!.slice(0, 8).map((detail) => `<li>${esc(communicationErrorText(detail))}</li>`).join('')}</ul>` : ''}`;
    });
  }
  if (action === 'communications-reset') {
    void loadCommunications().catch((error) => setAppError(friendly(error)));
  }
  if (action === 'communications-retry' || action === 'communications-discard') {
    const id = (event.target as HTMLElement).closest<HTMLElement>('[data-admin-action]')?.dataset.id ?? '';
    const retry = action === 'communications-retry';
    void api('/api/admin/communications', {
      method: 'POST',
      body: JSON.stringify({ action: retry ? 'retry_notification' : 'discard_retry', id }),
    })
      .then(() => loadNotificationRetries())
      .catch((error) => setAppError(friendly(error)));
    return;
  }
  if (action === 'communications-test') {
    const select = document.querySelector<HTMLSelectElement>('[data-communications-test-department]');
    const department = select?.value ?? '';
    const label = select?.selectedOptions[0]?.textContent ?? department;
    void adminConfirm({
      title: 'Send a test email?',
      body: `<p>This sends a clearly marked test message with no customer data to <strong>${esc(label)}</strong>.</p><p>Only continue when you can check that mailbox. Provider acceptance is not proof that the message reached the inbox.</p>`,
      confirmLabel: 'Send test email',
    }).then((confirmed) => {
      if (!confirmed) return;
      const target = document.querySelector<HTMLElement>('[data-communications-test-status]');
      if (target) target.textContent = 'Sending test message...';
      void api<{ status?: string; recipient?: string; error?: string }>('/api/admin/communications', {
        method: 'POST',
        body: JSON.stringify({ action: 'send_test', department }),
      }).then((result) => {
        if (target) target.textContent = result.status === 'sent' ? `Provider accepted the test message for ${result.recipient ?? label}. Confirm it actually arrived in that inbox.` : `Test message status: ${result.status ?? 'unknown'}${result.error ? ` (${result.error})` : ''}.`;
        return loadCommunications();
      }).catch((error) => {
        if (target) target.textContent = friendly(error);
      });
    });
  }
});

document.addEventListener('submit', (event) => {
  const form = event.target as HTMLFormElement;
  if (!form.matches('[data-communications-form]')) return;
  event.preventDefault();
  const settings = readCommunicationSettingsFromForm();
  if (!settings) return;
  const note = document.querySelector<HTMLInputElement>('[data-communications-note]')?.value ?? '';
  const status = document.querySelector<HTMLElement>('[data-communications-form-status]');
  const errors = document.querySelector<HTMLElement>('[data-communications-errors]');
  if (errors) errors.textContent = '';
  if (status) status.textContent = 'Saving...';
  void api<{ version?: number; details?: string[] }>('/api/admin/communications', {
    method: 'POST',
    body: JSON.stringify({ action: 'save', settings, note }),
  }).then((result) => {
    if (status) status.textContent = `Saved as version ${result.version ?? ''}.`;
    const noteInput = document.querySelector<HTMLInputElement>('[data-communications-note]');
    if (noteInput) noteInput.value = '';
    return loadCommunications();
  }).catch((error) => {
    if (status) status.textContent = 'The configuration was not saved. Correct the highlighted items below.';
    renderCommunicationErrors(errors, error);
  });
});

const auditPage = { limit: 50, offset: 0 };

async function loadSettings(): Promise<void> {
  const [admins, sessions, audit, security, readiness] = await Promise.all([
    can('admin.manage')
      ? api<{ admins?: Array<Record<string, unknown>> }>('/api/admin/accounts?view=admins')
      : Promise.resolve({ admins: [] }),
    api<{ sessions?: Array<Record<string, unknown>> }>('/api/admin/accounts?view=sessions'),
    can('admin.manage')
      ? api<{ audit?: Array<Record<string, unknown>>; total?: number; limit?: number; offset?: number }>(
          `/api/admin/accounts?view=audit&limit=${auditPage.limit}&offset=${auditPage.offset}`,
        )
      : Promise.resolve({ audit: [] as Array<Record<string, unknown>>, total: 0, limit: 50, offset: 0 }),
    api<{
      scope?: string;
      sessions?: Array<Record<string, unknown>>;
      events?: Array<Record<string, unknown>>;
    }>('/api/admin/security?limit=60').catch(() => ({
      scope: 'own_account',
      sessions: [] as Array<Record<string, unknown>>,
      events: [] as Array<Record<string, unknown>>,
    })),
    api<Record<string, unknown>>('/api/admin/readiness').catch(() => null),
  ]);
  const mfaStatus = document.querySelector<HTMLElement>('[data-admin-view="settings"] [data-admin-mfa-status]');
  if (mfaStatus) {
    const method = actor?.mfaMethod === 'email' ? 'email' : 'totp';
    mfaStatus.innerHTML = actor?.mfaEnabled
      ? `<p><strong>Two-step verification is enabled (${method === 'email' ? 'email code' : 'authenticator app'}).</strong></p><details class="admin-detail-toggle"><summary>Disable two-step verification</summary><form class="admin-form" data-form="mfa-disable"><label>Password <input name="password" type="password" required /></label>${method === 'email' ? '<label>Recovery code <input name="recoveryCode" autocomplete="off" maxlength="40" required /></label>' : '<label>Current authenticator code <input name="code" inputmode="numeric" maxlength="6" required /></label>'}<button class="btn btn--secondary btn--small" type="submit">Disable</button></form></details>`
      : '<p>Two-step verification is not enabled.</p><p class="admin-muted">Email verification is recommended. We will send a six-digit code to your administrator email each time you sign in.</p><div class="admin-actions"><button class="btn btn--primary btn--small" type="button" data-admin-action="mfa-email-start">Set up email verification codes</button><button class="btn btn--ghost btn--small" type="button" data-admin-action="mfa-start">Set up authenticator app</button></div>';
  }
  const adminsTarget = document.querySelector<HTMLElement>('[data-admin-admins]');
  if (adminsTarget) {
    renderTable(adminsTarget, ['Name', 'Email', 'Role', 'Branch', 'MFA', 'Status', 'Actions'], (admins.admins ?? []).map((admin) => [
      esc(admin.display_name),
      esc(admin.email),
      esc(admin.role_id),
      esc(admin.branch_name || 'All branches'),
      Number(admin.mfa_enabled) ? 'Enabled' : 'Not enabled',
      `<span class="admin-status">${esc(admin.status)}</span>`,
      `<div class="admin-actions"><button class="btn btn--ghost btn--small" type="button" data-admin-action="admin-reset" data-id="${esc(admin.id)}">Reset password</button><button class="btn btn--ghost btn--small" type="button" data-admin-action="admin-toggle" data-id="${esc(admin.id)}" data-status="${admin.status === 'active' ? 'disabled' : 'active'}">${admin.status === 'active' ? 'Disable' : 'Enable'}</button><button class="btn btn--ghost btn--small" type="button" data-admin-action="admin-revoke" data-id="${esc(admin.id)}">Revoke sessions</button></div>`,
    ]), 'No administrators except the owner yet.');
  }
  const sessionsTarget = document.querySelector<HTMLElement>('[data-admin-sessions]');
  if (sessionsTarget) {
    renderTable(sessionsTarget, ['Created', 'Expires', 'Current'], (sessions.sessions ?? []).map((session) => [esc(dateTime(session.created_at)), esc(dateTime(session.expires_at)), Number(session.current) ? 'This session' : '']), 'No sessions recorded.');
  }
  const securitySessionsTarget = document.querySelector<HTMLElement>('[data-admin-security-sessions]');
  if (securitySessionsTarget) {
    const rows = recordArray(security.sessions);
    const showAdmin = security.scope === 'all_administrators';
    const columns = showAdmin
      ? ['Administrator', 'Role', 'Device', 'Network', 'Signed in', 'Last seen', 'Expires', 'Status']
      : ['Device', 'Network', 'Signed in', 'Last seen', 'Expires', 'Status'];
    renderTable(
      securitySessionsTarget,
      columns,
      rows.map((session) => {
        const active = session.active === true && !session.revokedAt;
        const statusLabel = active ? (session.current ? 'This session' : 'Active') : session.revokedAt ? 'Revoked' : 'Expired';
        const shared = [
          esc(String(session.device ?? 'Unknown device')),
          esc(String(session.networkFingerprint ?? '') || 'Not recorded'),
          esc(dateTime(String(session.createdAt ?? ''))),
          session.lastSeenAt ? esc(dateTime(String(session.lastSeenAt))) : '—',
          esc(dateTime(String(session.expiresAt ?? ''))),
          statusLabel,
        ];
        return showAdmin
          ? [
              `${esc(String(session.adminName ?? ''))}<br /><span class="admin-muted">${esc(String(session.adminEmail ?? ''))}</span>`,
              esc(String(session.role ?? '')),
              ...shared,
            ]
          : shared;
      }),
      'No administrator sessions recorded.',
    );
  }
  const securityEventsTarget = document.querySelector<HTMLElement>('[data-admin-security-events]');
  if (securityEventsTarget) {
    const rows = recordArray(security.events);
    const showAdmin = security.scope === 'all_administrators';
    const columns = showAdmin
      ? ['When', 'Administrator', 'Event', 'Outcome', 'Device', 'Detail']
      : ['When', 'Event', 'Outcome', 'Device', 'Detail'];
    renderTable(
      securityEventsTarget,
      columns,
      rows.map((entry) => {
        const base = [
          esc(dateTime(String(entry.createdAt ?? ''))),
          esc(titleCase(String(entry.event ?? '').replaceAll('_', ' '))),
          esc(titleCase(String(entry.outcome ?? ''))),
          esc(String(entry.device ?? '')),
          esc(String(entry.detail ?? '')),
        ];
        return showAdmin ? [base[0]!, esc(String(entry.adminName ?? 'System')), ...base.slice(1)] : base;
      }),
      'No security events recorded yet.',
    );
  }
  const auditTarget = document.querySelector<HTMLElement>('[data-admin-audit]');
  if (auditTarget) {
    renderTable(auditTarget, ['When', 'Actor', 'Action', 'Entity', 'Success'], (audit.audit ?? []).map((entry) => [esc(dateTime(entry.created_at)), esc(entry.display_name || 'System'), esc(entry.action), esc([entry.entity_type, entry.entity_id].filter(Boolean).join(':')), Number(entry.success) ? 'Yes' : 'No']), 'No audit records yet.');
  }
  const readinessTarget = document.querySelector<HTMLElement>('[data-admin-readiness]');
  if (readinessTarget) {
    if (!readiness || readiness.ok !== true) {
      readinessTarget.innerHTML = '<p class="admin-muted">Readiness diagnostics are available to the owner or a settings administrator.</p>';
    } else {
      const environment = asRecord(readiness.environment);
      const gates = asRecord(readiness.paymentGates);
      const backup = asRecord(readiness.backup);
      const alertsInfo = asRecord(readiness.alerts);
      const retention = asRecord(readiness.retention);
      const branches = recordArray(readiness.branches);
      const instructions = Array.isArray(readiness.setupInstructions) ? (readiness.setupInstructions as string[]) : [];
      const envLabels: Record<string, string> = {
        turnstileConfigured: 'Turnstile bot protection configured',
        emailProviderConfigured: 'Email provider (Resend) configured',
        stripeSecretConfigured: 'Stripe secret configured',
        stripeWebhookSecretConfigured: 'Stripe webhook secret configured',
        propertyAccessVaultConfigured: 'Encrypted property-access vault key configured',
        privatePhotoStorageConfigured: 'Private photo storage bound',
        photoOwnerTokenConfigured: 'Photo signing token configured',
        backupStatusEndpointConfigured: 'Backup alert token configured',
        backupControlConfigured: 'Backup control worker configured',
        firstPartyAnalyticsEnabled: 'First-party analytics enabled',
      };
      readinessTarget.innerHTML = `<h3>Environment readiness</h3>
        <div class="admin-grid">${Object.entries(envLabels)
          .map(
            ([key, label]) =>
              `<div class="admin-card admin-kpi"><p class="admin-kpi__label">${esc(label)}</p><p class="admin-kpi__value">${environment[key] === true ? 'Ready' : 'Not set'}</p></div>`,
          )
          .join('')}</div>
        <h3 style="margin-top:1rem;">Payment gates</h3>
        <dl class="admin-definition">
          <dt>Billing</dt><dd>${gates.billing === true ? 'Enabled' : 'Disabled'}</dd>
          <dt>Saved cards</dt><dd>${gates.savedCards === true ? 'Enabled' : 'Disabled'}</dd>
          <dt>Off-session charges</dt><dd>${gates.offSession === true ? 'Enabled' : 'Disabled'}</dd>
          <dt>Automatic collection</dt><dd>${gates.automaticCollection === true ? 'Enabled' : 'Disabled'}</dd>
          <dt>Acceptance status</dt><dd>${esc(String(gates.liveAcceptance ?? ''))}</dd>
        </dl>
        <h3 style="margin-top:1rem;">Branch configuration truth</h3>
        ${branches
          .map((branch) => {
            const calendar = asRecord(branch.calendar);
            const origin = asRecord(branch.origin);
            const readinessState = asRecord(branch.readiness);
            return `<div class="admin-record"><p><strong>${esc(String(branch.name ?? ''))}</strong> <span class="admin-status">${esc(titleCase(String(branch.lifecycle ?? '')))}</span> ${readinessState.ready === true ? '<span class="admin-status">Ready</span>' : '<span class="admin-status admin-status--warn">Not ready</span>'}</p>
              <p class="admin-muted">Calendar source: ${esc(titleCase(String(calendar.source ?? 'not_configured').replaceAll('_', ' ')))} · Origin source: ${esc(titleCase(String(origin.source ?? 'not_configured').replaceAll('_', ' ')))}${origin.savedMatchesEnvironment === false ? ' · Saved origin differs from TRAVEL_ORIGIN' : ''}</p>
              ${origin.warning ? `<p class="admin-warning">${esc(String(origin.warning))}</p>` : ''}
            </div>`;
          })
          .join('')}
        <h3 style="margin-top:1rem;">Backup, alerts and retention governance</h3>
        <dl class="admin-definition">
          <dt>Latest backup run</dt><dd>${recordArray(backup.latestRuns)[0] ? `${esc(titleCase(String(recordArray(backup.latestRuns)[0]!.status ?? '')))} · ${esc(dateTime(String(recordArray(backup.latestRuns)[0]!.recorded_at ?? '')))}` : 'No backup run recorded in D1'}</dd>
          <dt>Open backup incidents</dt><dd>${recordArray(backup.openIncidents).length}</dd>
          <dt>Recovery-key escrow</dt><dd>${esc(String(backup.recoveryKeyEscrow ?? ''))}</dd>
          <dt>Open operational alerts</dt><dd>${Object.entries(asRecord(alertsInfo.openByStatus)).map(([status, count]) => `${titleCase(status)}: ${count}`).join(' · ') || 'None'}</dd>
          <dt>Escalation policy</dt><dd>${esc(String(alertsInfo.escalationPolicy ?? ''))}</dd>
          <dt>Retention policies</dt><dd>${esc(String(retention.activeCount ?? 0))} active · ${esc(String(retention.draftCount ?? 0))} draft · ${esc(String(retention.automaticCleanupEnabled ?? 0))} with automatic cleanup</dd>
          <dt>Active legal holds</dt><dd>${esc(String(retention.activeLegalHolds ?? 0))}</dd>
          <dt>Consent records (last year)</dt><dd>${recordArray(retention.consentRowsLastYear).map((row) => `${esc(titleCase(String(row.kind ?? '').replaceAll('_', ' ')))}: ${esc(String(row.count ?? 0))}`).join(' · ') || 'None'}</dd>
        </dl>
        <p class="admin-muted">${esc(String(retention.note ?? ''))}</p>
        ${instructions.length ? `<div class="admin-warning"><strong>Setup still required:</strong><ul class="admin-result-list">${instructions.map((item) => `<li>${esc(item)}</li>`).join('')}</ul></div>` : '<p class="admin-status-message">All optional integration keys reported here are configured.</p>'}`;
    }
  }
  renderPager(document.querySelector<HTMLElement>('[data-admin-audit-pagination]'), audit, 'audit-page');
}

interface DocumentLibraryFamily {
  familyKey: string;
  title: string;
  category: string;
  approvedTemplateId: string | null;
  approvedVersionLabel: string | null;
  approvedSourceKind: string;
  approvedAt: string | null;
  legalReviewStatus: string;
  draftTemplateId: string | null;
  draftVersionLabel: string | null;
  draftUpdatedAt: string | null;
  draftCount: number;
  retiredCount: number;
  versionCount: number;
  packetCount: number;
  activePacketCount: number;
  packetNames: string[];
  archivedAt: string | null;
  state: 'active' | 'draft_only' | 'no_approved' | 'archived';
}

async function loadDocuments(): Promise<void> {
  const [libraryData, bundleData, requestData, reminderData] = await Promise.all([
    api<{ library?: { families?: DocumentLibraryFamily[]; drafts?: Array<Record<string, unknown>>; totals?: Record<string, number> } }>(
      '/api/admin/documents?view=library',
    ),
    api<{ bundles?: Array<Record<string, unknown>> }>('/api/admin/documents?view=bundles'),
    api<{ requests?: Array<Record<string, unknown>> }>('/api/admin/documents?view=requests'),
    actor?.role === 'owner'
      ? api<{ settings?: { enabled?: boolean; firstHours?: number; secondHours?: number } }>('/api/admin/documents?view=reminder-settings')
      : Promise.resolve({ settings: undefined }),
  ]);
  const families = libraryData.library?.families ?? [];
  const drafts = libraryData.library?.drafts ?? [];
  const bundles = bundleData.bundles ?? [];
  const requests = requestData.requests ?? [];
  const reminderForm = document.querySelector<HTMLFormElement>('[data-document-reminders]');
  if (reminderForm && reminderData.settings) {
    const enabled = reminderForm.querySelector<HTMLInputElement>('input[name="enabled"]');
    const first = reminderForm.querySelector<HTMLInputElement>('input[name="firstHours"]');
    const second = reminderForm.querySelector<HTMLInputElement>('input[name="secondHours"]');
    if (enabled) enabled.checked = reminderData.settings.enabled !== false;
    if (first) first.value = String(reminderData.settings.firstHours ?? 24);
    if (second) second.value = String(reminderData.settings.secondHours ?? 72);
  }
  const templateTarget = document.querySelector<HTMLElement>('[data-admin-documents-templates]');
  if (templateTarget) {
    const owner = actor?.role === 'owner';
    const activeFamilies = families.filter((family) => family.state === 'active');
    const draftOnlyFamilies = families.filter((family) => family.state === 'draft_only');
    const archivedFamilies = families.filter((family) => family.state === 'archived');
    const draftRows = drafts;
    templateTarget.innerHTML = `
      <div class="admin-actions" role="tablist" aria-label="Document library sections" style="margin:0 0 .6rem;">
        <button class="btn btn--secondary btn--small" type="button" role="tab" data-document-library-tab="active" aria-current="page">Current documents (${activeFamilies.length + draftOnlyFamilies.length})</button>
        <button class="btn btn--ghost btn--small" type="button" role="tab" data-document-library-tab="drafts">Drafts (${draftRows.length})</button>
        <button class="btn btn--ghost btn--small" type="button" role="tab" data-document-library-tab="archive">History &amp; archive (${archivedFamilies.length})</button>
      </div>
      <p class="admin-muted">One entry per document family shows the current approved version. Draft revisions and retired versions are kept out of the normal document selectors.</p>
      <section data-document-library-panel="active">
        <div data-document-library-active></div>
        ${draftOnlyFamilies.length ? `<h3 style="font-size:.95rem;margin:1.2rem 0 .5rem;">Awaiting first approval</h3><p class="admin-muted" style="margin:0 0 .5rem;">These documents cannot be sent or satisfy a requirement until an owner approves them.</p><div data-document-library-pending></div>` : ''}
      </section>
      <section data-document-library-panel="drafts" hidden>
        <h3 style="font-size:.95rem;margin:.3rem 0 .5rem;">Draft revisions</h3>
        <p class="admin-muted" style="margin:0 0 .5rem;">Editing an approved document creates a draft here. The published version stays live until Approve &amp; Publish moves packets to the new version.</p>
        <div data-document-library-drafts></div>
      </section>
      <section data-document-library-panel="archive" hidden>
        <h3 style="font-size:.95rem;margin:.3rem 0 .5rem;">History and archive</h3>
        <p class="admin-muted" style="margin:0 0 .5rem;">Retired versions and archived document families remain available for audit and executed-copy evidence. Archived families are hidden from the normal library and from packet selectors.</p>
        <div data-document-family-history></div>
        <div data-document-library-archive></div>
      </section>`;
    const activeTarget = templateTarget.querySelector<HTMLElement>('[data-document-library-active]');
    if (activeTarget) {
      renderTable(
        activeTarget,
        ['Document', 'Category', 'Current version', 'Approved', 'Working draft', 'Used in packets', 'Actions'],
        activeFamilies.map((family) => {
          const actions = [
            owner && family.approvedTemplateId && family.approvedSourceKind === 'text'
              ? `<button class="btn btn--secondary btn--small" type="button" data-admin-action="document-revise" data-id="${esc(family.approvedTemplateId)}">Edit &amp; revise</button>`
              : '',
            family.approvedTemplateId
              ? `<a class="btn btn--ghost btn--small" href="/api/admin/documents?view=template-download&id=${encodeURIComponent(String(family.approvedTemplateId))}">Download</a>`
              : '',
            `<button class="btn btn--ghost btn--small" type="button" data-admin-action="document-family-history" data-family="${esc(family.familyKey)}">History</button>`,
            owner
              ? `<button class="btn btn--ghost btn--small" type="button" data-admin-action="document-family-archive" data-family="${esc(family.familyKey)}"${family.activePacketCount > 0 ? ' disabled title="Remove this document from active packets before archiving it."' : ''}>Archive</button>`
              : '',
          ].filter(Boolean).join('');
          return [
            esc(family.title),
            esc(titleCase(family.category)),
            esc(family.approvedVersionLabel ?? '—'),
            esc(family.approvedAt ? dateTime(family.approvedAt) : '—'),
            family.draftCount > 0
              ? `<span class="admin-status">${esc(family.draftVersionLabel ?? 'Draft')} pending review</span>`
              : '<span class="admin-muted">None</span>',
            family.packetNames?.length
              ? esc(`${family.packetNames.join(', ')}${family.activePacketCount ? '' : ' (archived packet)'}`)
              : '<span class="admin-muted">Not in a packet</span>',
            `<div class="admin-actions">${actions}</div>`,
          ];
        }),
        'No approved documents are in the active library yet.',
      );
    }
    const pendingTarget = templateTarget.querySelector<HTMLElement>('[data-document-library-pending]');
    if (pendingTarget) {
      renderTable(
        pendingTarget,
        ['Document', 'Category', 'Draft', 'Last edited', 'Actions'],
        draftOnlyFamilies.map((family) => [
          esc(family.title),
          esc(titleCase(family.category)),
          esc(family.draftVersionLabel ?? 'Draft'),
          esc(dateTime(family.draftUpdatedAt ?? family.approvedAt ?? '')),
          `<div class="admin-actions">${family.draftTemplateId ? `<button class="btn btn--ghost btn--small" type="button" data-admin-action="document-edit" data-id="${esc(family.draftTemplateId)}">Open draft</button><button class="btn btn--ghost btn--small" type="button" data-admin-action="document-approve" data-id="${esc(family.draftTemplateId)}">Approve</button>` : ''}<button class="btn btn--ghost btn--small" type="button" data-admin-action="document-family-history" data-family="${esc(family.familyKey)}">History</button></div>`,
        ]),
        'No documents are awaiting approval.',
      );
    }
    const draftsTarget = templateTarget.querySelector<HTMLElement>('[data-document-library-drafts]');
    if (draftsTarget) {
      renderTable(
        draftsTarget,
        ['Document', 'Draft version', 'Based on', 'Last edited', 'Legal review', 'Actions'],
        draftRows.map((draft) => {
          const revision = Boolean(draft.supersedes_template_id);
          const actions = [
            `<button class="btn btn--secondary btn--small" type="button" data-admin-action="document-edit" data-id="${esc(draft.id)}">${revision ? 'Review &amp; publish' : 'Open draft'}</button>`,
            !revision ? `<button class="btn btn--ghost btn--small" type="button" data-admin-action="document-approve" data-id="${esc(draft.id)}">Approve</button>` : '',
            owner ? `<button class="btn btn--ghost btn--small" type="button" data-admin-action="document-delete-draft" data-id="${esc(draft.id)}">Delete draft</button>` : '',
          ].filter(Boolean).join('');
          return [
            esc(draft.title),
            esc(draft.version_label ?? draft.version),
            esc(draft.supersedes_version_label ?? 'First approved version'),
            esc(dateTime(draft.updated_at ?? draft.created_at ?? '')),
            esc(titleCase(draft.legal_review_status ?? 'not_reviewed')),
            `<div class="admin-actions">${actions}</div>`,
          ];
        }),
        'No draft revisions. Editing an approved document creates a draft here.',
      );
    }
    const archiveTarget = templateTarget.querySelector<HTMLElement>('[data-document-library-archive]');
    if (archiveTarget) {
      renderTable(
        archiveTarget,
        ['Document', 'Current approved', 'Versions', 'Retired', 'Library state', 'Actions'],
        families
          .filter((family) => family.state === 'archived' || family.retiredCount > 0)
          .map((family) => [
            esc(family.title),
            esc(family.approvedVersionLabel ?? 'None'),
            esc(String(family.versionCount)),
            esc(String(family.retiredCount)),
            family.state === 'archived'
              ? `<span class="admin-status">Archived ${esc(family.archivedAt ? dateTime(family.archivedAt) : '')}</span>`
              : '<span class="admin-muted">In library</span>',
            `<div class="admin-actions"><button class="btn btn--ghost btn--small" type="button" data-admin-action="document-family-history" data-family="${esc(family.familyKey)}">Versions</button>${owner && family.state === 'archived' ? `<button class="btn btn--ghost btn--small" type="button" data-admin-action="document-family-restore" data-family="${esc(family.familyKey)}">Restore family</button>` : ''}${owner && family.state !== 'archived' ? `<button class="btn btn--ghost btn--small" type="button" data-admin-action="document-family-archive" data-family="${esc(family.familyKey)}"${family.activePacketCount > 0 ? ' disabled title="Remove this document from active packets before archiving it."' : ''}>Archive</button>` : ''}</div>`,
          ]),
        'No retired versions or archived families.',
      );
    }
  }
  const bundleTarget = document.querySelector<HTMLElement>('[data-admin-documents-bundles]');
  if (bundleTarget) {
    const proposalBundles = bundles.filter((bundle) =>
      String(bundle.code ?? '').startsWith('commercial-proposal-'),
    );
    const serviceBundles = bundles.filter(
      (bundle) =>
        Number(bundle.is_system) !== 1 &&
        !String(bundle.code ?? '').startsWith('commercial-proposal-'),
    );
    const activeServiceBundles = serviceBundles.filter((bundle) => bundle.status === 'active');
    const inactiveServiceBundles = serviceBundles.filter((bundle) => bundle.status !== 'active');
    const starterBundles = bundles.filter((bundle) => Number(bundle.is_system) === 1);
    const bundleRows = (rows: Array<Record<string, unknown>>) => rows.map((bundle) => {
      const approved = Number(bundle.approved_document_count ?? bundle.document_count ?? 0);
      const required = Number(bundle.required_document_count ?? 0);
      const ready = bundle.status === 'active' && approved > 0;
      return [
        esc(bundle.code),
        esc(bundle.name),
        esc(titleCase(bundle.purpose ?? bundle.subject_type)),
        esc(titleCase(bundle.packet_type ?? 'custom')),
        esc(`${approved} approved / ${required} required`),
        `<span class="admin-status">${esc(ready ? 'Ready' : bundle.status === 'inactive' ? 'Archived' : 'No approved documents')}</span>`,
        `<div class="admin-actions"><button class="btn btn--ghost btn--small" type="button" data-admin-action="document-bundle-open" data-id="${esc(bundle.id)}">Manage documents</button><button class="btn btn--ghost btn--small" type="button" data-admin-action="document-packet-preview" data-id="${esc(bundle.id)}"${bundle.status === 'active' ? '' : ' disabled title="Restore this packet to preview it."'}>Preview</button>${actor?.role === 'owner' ? `<button class="btn btn--ghost btn--small" type="button" data-admin-action="document-packet-duplicate" data-id="${esc(bundle.id)}">Duplicate</button><button class="btn btn--ghost btn--small" type="button" data-admin-action="${bundle.status === 'active' ? 'document-packet-archive' : 'document-packet-restore'}" data-id="${esc(bundle.id)}">${bundle.status === 'active' ? 'Archive' : 'Restore'}</button>` : ''}</div>`,
      ];
    });
    bundleTarget.innerHTML = `
      <h3 style="font-size:.95rem;margin:.3rem 0 .5rem;">Service packets</h3>
      <p class="admin-muted" style="margin:0 0 .5rem;">One authoritative pathway per supported service. Only an active packet with at least one owner-approved document can be sent or satisfy a gate.</p>
      <div data-bundle-service></div>
      <details class="admin-detail-toggle" style="margin-top:1rem;"${inactiveServiceBundles.length ? '' : ' hidden'}>
        <summary>Inactive and archived service packets (${inactiveServiceBundles.length})</summary>
        <p class="admin-muted" style="margin:.5rem 0;">These are preserved for history or future use. They are not part of the daily sending workspace and cannot satisfy a document gate while inactive.</p>
        <div data-bundle-inactive></div>
      </details>
      <details class="admin-detail-toggle" style="margin-top:1rem;"${proposalBundles.length ? '' : ' hidden'}>
        <summary>Proposal-specific signing packet copies (${proposalBundles.length})</summary>
        <p class="admin-muted" style="margin:.5rem 0;">Each commercial proposal receives its own approved packet copy with the transaction-specific facility schedule. These are created from the authoritative service packet and are not separate service pathways.</p>
        <div data-bundle-proposal-copies></div>
      </details>
      <details class="admin-detail-toggle" style="margin-top:1rem;"${starterBundles.length ? '' : ' hidden'}>
        <summary>Legacy packet starters (${starterBundles.length})</summary>
        <p class="admin-muted" style="margin:.5rem 0;">Archived starter shells are retained for audit. They are empty by design and are not operational service packets.</p>
        <div data-bundle-starters></div>
      </details>`;
    const serviceTarget = bundleTarget.querySelector<HTMLElement>('[data-bundle-service]');
    if (serviceTarget) {
      renderTable(
        serviceTarget,
        ['Code', 'Name', 'Purpose', 'Type', 'Documents', 'Readiness', 'Actions'],
        bundleRows(activeServiceBundles),
        'No active service packets are configured yet.',
      );
    }
    const inactiveTarget = bundleTarget.querySelector<HTMLElement>('[data-bundle-inactive]');
    if (inactiveTarget) {
      renderTable(
        inactiveTarget,
        ['Code', 'Name', 'Purpose', 'Type', 'Documents', 'Readiness', 'Actions'],
        bundleRows(inactiveServiceBundles),
        'No inactive service packets.',
      );
    }
    const proposalTarget = bundleTarget.querySelector<HTMLElement>('[data-bundle-proposal-copies]');
    if (proposalTarget) {
      renderTable(
        proposalTarget,
        ['Code', 'Name', 'Purpose', 'Type', 'Documents', 'Readiness', 'Actions'],
        bundleRows(proposalBundles),
        'No proposal-specific packet copies.',
      );
    }
    const starterTarget = bundleTarget.querySelector<HTMLElement>('[data-bundle-starters]');
    if (starterTarget) {
      renderTable(
        starterTarget,
        ['Code', 'Name', 'Purpose', 'Type', 'Documents', 'Readiness', 'Actions'],
        bundleRows(starterBundles),
        'No legacy starters remain in the library.',
      );
    }
  }
  const requestTarget = document.querySelector<HTMLElement>('[data-admin-documents-requests]');
  if (requestTarget) {
    (window as unknown as { __ssRequests?: Array<Record<string, unknown>> }).__ssRequests = requests;
    renderDocumentRequests();
  }
  for (const select of document.querySelectorAll<HTMLSelectElement>('[data-document-template-options]')) {
    select.innerHTML = `<option value="">Choose a template</option>${families.filter((family) => family.state === 'active' && family.approvedTemplateId).map((family) => `<option value="${esc(family.approvedTemplateId)}">${esc(family.title)} (${esc(family.approvedVersionLabel ?? '')})</option>`).join('')}`;
  }
  for (const select of document.querySelectorAll<HTMLSelectElement>('[data-document-bundle-options]')) {
    select.innerHTML = `<option value="">Choose a packet</option>${bundles.map((bundle) => {
      const approved = Number(bundle.approved_document_count ?? bundle.document_count ?? 0);
      return `<option value="${esc(bundle.id)}">${esc(bundle.name)} (${approved} approved${Number(bundle.is_system) === 1 ? ' - starter' : ''})</option>`;
    }).join('')}`;
  }
  for (const select of document.querySelectorAll<HTMLSelectElement>('[data-document-send-bundle]')) {
    const readyBundles = bundles.filter(
      (bundle) =>
        bundle.status === 'active' &&
        Number(bundle.is_system) !== 1 &&
        Number(bundle.approved_document_count ?? bundle.document_count ?? 0) > 0,
    );
    select.innerHTML = `<option value="">Automatic (service rules)</option>${readyBundles.map((bundle) => `<option value="${esc(bundle.id)}">${esc(bundle.name)} (${esc(bundle.code)})</option>`).join('')}`;
  }
  (window as unknown as { __ssDocuments?: Array<Record<string, unknown>> }).__ssDocuments = families as unknown as Array<Record<string, unknown>>;
  (window as unknown as { __ssPackets?: Array<Record<string, unknown>> }).__ssPackets = bundles;
  setupDocumentComposer();
  renderDocumentOverview(requests, bundles);
  if (actor?.role === 'owner') {
    await loadDocumentUpdates().catch(() => undefined);
  }
}

function showDocumentTab(name: string): void {
  const allowed = new Set(['overview', 'send', 'requests', 'library', 'packets', 'updates', 'settings']);
  const target = allowed.has(name) ? name : 'overview';
  for (const button of document.querySelectorAll<HTMLElement>('[data-document-tab]')) {
    if (button.dataset.documentTab === target) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  for (const panel of document.querySelectorAll<HTMLElement>('[data-document-panel]')) {
    panel.hidden = panel.dataset.documentPanel !== target;
  }
}

document.addEventListener('click', (event) => {
  const tab = (event.target as HTMLElement).closest<HTMLElement>('[data-document-tab]');
  if (!tab) return;
  event.preventDefault();
  showDocumentTab(tab.dataset.documentTab ?? 'overview');
  const view = document.querySelector<HTMLElement>('[data-admin-view="documents"]');
  view?.scrollIntoView({ behavior: 'smooth', block: 'start' });
});

function showDocumentLibraryTab(name: string): void {
  const target = ['active', 'drafts', 'archive'].includes(name) ? name : 'active';
  for (const button of document.querySelectorAll<HTMLElement>('[data-document-library-tab]')) {
    const selected = button.dataset.documentLibraryTab === target;
    if (selected) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
    button.classList.toggle('btn--secondary', selected);
    button.classList.toggle('btn--ghost', !selected);
  }
  for (const panel of document.querySelectorAll<HTMLElement>('[data-document-library-panel]')) {
    panel.hidden = panel.dataset.documentLibraryPanel !== target;
  }
}

document.addEventListener('click', (event) => {
  const tab = (event.target as HTMLElement).closest<HTMLElement>('[data-document-library-tab]');
  if (!tab) return;
  event.preventDefault();
  showDocumentLibraryTab(tab.dataset.documentLibraryTab ?? 'active');
});

async function showFamilyHistory(familyKey: string): Promise<void> {
  const target = document.querySelector<HTMLElement>('[data-document-family-history]');
  if (!target || !familyKey) return;
  showDocumentLibraryTab('archive');
  target.innerHTML = '<p class="admin-muted">Loading version history…</p>';
  const data = await api<{
    history?: {
      familyKey?: string;
      archivedAt?: string | null;
      templates?: Array<Record<string, unknown>>;
      audit?: Array<Record<string, unknown>>;
      executedRequests?: number;
    };
  }>(`/api/admin/documents?view=family-history&familyKey=${encodeURIComponent(familyKey)}`);
  const history = data.history ?? {};
  const versions = history.templates ?? [];
  const audit = history.audit ?? [];
  const title = String(versions[versions.length - 1]?.title ?? 'Document');
  const rows = versions
    .map((version) => {
      const status = String(version.status ?? 'draft');
      const actions = [
        `<a class="btn btn--ghost btn--small" href="/api/admin/documents?view=template-download&id=${encodeURIComponent(String(version.id))}">Download</a>`,
        status === 'retired' && actor?.role === 'owner'
          ? `<button class="btn btn--ghost btn--small" type="button" data-admin-action="document-restore" data-id="${esc(version.id)}">Restore as draft</button>`
          : '',
      ].filter(Boolean).join('');
      return `<tr>
        <td>${esc(version.version_label ?? version.version)}</td>
        <td><span class="admin-status">${esc(titleCase(status))}</span></td>
        <td>${esc(dateTime(version.created_at))}</td>
        <td>${esc(version.approved_at ? dateTime(version.approved_at) : '—')}</td>
        <td>${esc(String(version.signature_count ?? 0))}${version.last_signed_at ? `<span class="admin-muted"> · last ${esc(dateTime(version.last_signed_at))}</span>` : ''}</td>
        <td>${esc(((version.packet_names as string[] | undefined) ?? []).join(', ') || 'Not in a packet')}</td>
        <td><div class="admin-actions">${actions}</div></td>
      </tr>`;
    })
    .join('');
  target.innerHTML = `<div class="admin-card" style="margin-bottom:1rem;">
    <div class="admin-detail-head">
      <div>
        <h3 style="margin:0;font-size:1rem;">${esc(title)} — version history</h3>
        <p class="admin-muted" style="margin:.25rem 0 0;">${esc(String(versions.length))} version(s) · ${esc(String(history.executedRequests ?? 0))} signing request(s) reference this family · ${history.archivedAt ? `archived ${esc(dateTime(history.archivedAt))}` : 'in the active library'}.</p>
      </div>
      <button class="btn btn--ghost btn--small" type="button" data-admin-action="document-family-history-close">Close</button>
    </div>
    <div class="admin-table-scroll"><table class="admin-table"><thead><tr><th>Version</th><th>Status</th><th>Created</th><th>Approved</th><th>Signatures</th><th>Packets</th><th>Actions</th></tr></thead><tbody>${rows}</tbody></table></div>
    <details class="admin-detail-toggle" style="margin-top:.75rem;"><summary>Audit trail (${audit.length})</summary>
      ${audit.length ? `<div class="admin-table-scroll"><table class="admin-table"><thead><tr><th>When</th><th>Action</th><th>Result</th></tr></thead><tbody>${audit.map((entry) => `<tr><td>${esc(dateTime(entry.created_at))}</td><td>${esc(titleCase(String(entry.action ?? '').replace(/^documents\\./, '').replace(/_/g, ' ')))}</td><td>${Number(entry.success) ? 'Recorded' : 'Failed'}</td></tr>`).join('')}</tbody></table></div>` : '<p class="admin-muted">No audit events recorded for this family.</p>'}
    </details>
  </div>`;
  target.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function renderDocumentRequests(): void {
  const target = document.querySelector<HTMLElement>('[data-admin-documents-requests]');
  if (!target) return;
  const requests = (window as unknown as { __ssRequests?: Array<Record<string, unknown>> }).__ssRequests ?? [];
  const query = (document.querySelector<HTMLInputElement>('[data-document-request-search]')?.value ?? '').trim().toLowerCase();
  const status = document.querySelector<HTMLSelectElement>('[data-document-request-status]')?.value ?? '';
  const filtered = requests.filter((request) => {
    if (status === 'active') {
      if (!['pending', 'partially_signed'].includes(String(request.status))) return false;
    } else if (status && String(request.status) !== status) {
      return false;
    }
    if (!query) return true;
    const haystack = [
      request.first_name,
      request.last_name,
      request.display_name,
      request.packet_name,
      request.bundle_code,
      request.booking_reference,
      request.signer_email,
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return haystack.includes(query);
  });
  renderTable(
    target,
    ['Recipient', 'Packet', 'Status', 'Signed', 'Verification', 'Created', 'Actions'],
    filtered.map((request) => [
      esc(
        [request.first_name, request.last_name].filter(Boolean).join(' ') ||
          request.display_name ||
          request.signer_email ||
          titleCase(String(request.subject_type ?? '')),
      ),
      esc(request.packet_name || request.bundle_code || 'Signing request'),
      `<span class="admin-status">${esc(titleCase(request.status))}</span>`,
      esc(`${Number(request.signed_count ?? 0)}`),
      esc(Number(request.awaiting_verification ?? 0) ? `Awaiting review (${request.awaiting_verification})` : 'Clear'),
      esc(dateTime(request.created_at)),
      `<div class="admin-actions"><button class="btn btn--ghost btn--small" type="button" data-admin-action="document-request-open" data-id="${esc(request.id)}">Open</button>${['pending', 'partially_signed'].includes(String(request.status)) ? `<button class="btn btn--ghost btn--small" type="button" data-admin-action="document-request-resend" data-id="${esc(request.id)}">Resend</button><button class="btn btn--danger btn--small" type="button" data-admin-action="document-request-revoke" data-id="${esc(request.id)}">Revoke</button>` : ''}</div>`,
    ]),
    requests.length ? 'No signing requests match that search or status.' : 'No signing requests have been created yet.',
  );
}

document.querySelector<HTMLInputElement>('[data-document-request-search]')?.addEventListener('input', renderDocumentRequests);
document.querySelector<HTMLSelectElement>('[data-document-request-status]')?.addEventListener('change', renderDocumentRequests);

async function renderDocumentOverview(
  requests: Array<Record<string, unknown>>,
  bundles: Array<Record<string, unknown>>,
): Promise<void> {
  const target = document.querySelector<HTMLElement>('[data-document-overview]');
  if (!target) return;
  const count = (status: string) => requests.filter((request) => String(request.status) === status).length;
  const awaiting = requests.filter((request) => ['pending', 'partially_signed'].includes(String(request.status))).length;
  const readyPackets = bundles.filter(
    (bundle) =>
      bundle.status === 'active' &&
      Number(bundle.is_system) !== 1 &&
      Number(bundle.approved_document_count ?? bundle.document_count ?? 0) > 0,
  ).length;
  const emptyPackets = bundles.filter(
    (bundle) =>
      bundle.status === 'active' &&
      Number(bundle.is_system) !== 1 &&
      Number(bundle.approved_document_count ?? bundle.document_count ?? 0) === 0,
  ).length;
  const signingAttention = count('signed');
  const recent = requests.slice(0, 6);
  target.innerHTML = `
    <div class="document-overview-grid">
      <button class="document-overview-card" type="button" data-document-tab="requests" style="text-align:left;cursor:pointer;"><strong>${awaiting}</strong><span>Awaiting signature</span></button>
      <button class="document-overview-card" type="button" data-document-tab="requests" style="text-align:left;cursor:pointer;"><strong>${signingAttention}</strong><span>Completed requests</span></button>
      <button class="document-overview-card" type="button" data-document-tab="requests" style="text-align:left;cursor:pointer;"><strong>${count('expired')}</strong><span>Expired links</span></button>
      <button class="document-overview-card" type="button" data-document-tab="packets" style="text-align:left;cursor:pointer;"><strong>${readyPackets}</strong><span>Ready packets</span></button>
      <button class="document-overview-card" type="button" data-document-tab="packets" style="text-align:left;cursor:pointer;"><strong>${emptyPackets}</strong><span>Packets needing documents</span></button>
      <button class="document-overview-card" type="button" data-document-tab="updates" style="text-align:left;cursor:pointer;"><strong data-document-overview-updates>-</strong><span>Agreements requiring action</span></button>
    </div>
    <div class="document-overview-actions">
      <button class="btn btn--primary btn--small" type="button" data-document-tab="send">Send for signature</button>
      <button class="btn btn--secondary btn--small" type="button" data-document-tab="requests">View signing requests</button>
      <button class="btn btn--ghost btn--small" type="button" data-document-tab="packets">Check packet readiness</button>
    </div>
    <h3 style="margin:1.1rem 0 .45rem;font-size:.95rem;">Recent signing activity</h3>
    ${
      recent.length
        ? `<div class="admin-table-scroll"><table class="admin-table"><thead><tr><th>Recipient</th><th>Packet</th><th>Status</th><th>Created</th></tr></thead><tbody>${recent
            .map(
              (request) =>
                `<tr><td><button class="btn btn--ghost btn--small" type="button" data-admin-action="document-request-open" data-id="${esc(request.id)}">${esc([request.first_name, request.last_name].filter(Boolean).join(' ') || request.display_name || request.signer_email || titleCase(String(request.subject_type ?? '')))}</button></td><td>${esc(request.packet_name || request.bundle_code || 'Signing request')}</td><td><span class="admin-status">${esc(titleCase(request.status))}</span></td><td>${esc(dateTime(request.created_at))}</td></tr>`,
            )
            .join('')}</tbody></table></div>`
        : '<p class="admin-muted">No signing requests yet. Use Send for Signature to create the first one.</p>'
    }`;
  if (actor?.role === 'owner') {
    const updateTarget = target.querySelector<HTMLElement>('[data-document-overview-updates]');
    if (updateTarget) {
      try {
        const data = await api<{ updates?: Array<Record<string, unknown>> }>('/api/admin/documents?view=updates');
        const actionable = (data.updates ?? []).filter(
          (entry) => String(entry.status ?? '') !== 'reviewed',
        ).length;
        updateTarget.textContent = String(actionable);
      } catch {
        updateTarget.textContent = '—';
      }
    }
  }
}

function documentFormField(name: string): HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | null {
  return document.querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(
    `[data-document-send] [name="${name}"]`,
  );
}

function packetForService(serviceCode: string, subjectType: string): Record<string, unknown> | undefined {
  if (subjectType === 'employee') {
    return ((window as unknown as { __ssPackets?: Array<Record<string, unknown>> }).__ssPackets ?? []).find(
      (bundle) =>
        String(bundle.code) === 'employee.onboarding' &&
        Number(bundle.approved_document_count ?? bundle.document_count ?? 0) > 0,
    );
  }
  const map: Record<string, string> = {
    'residential-deep': 'customer.deep',
    'recurring-residential': 'customer.recurring',
    'move-in-move-out': 'customer.move_in_out',
    'residential-cleaning': 'customer.residential',
    'str-turnover': 'customer.str',
    'commercial-cleaning': 'customer.commercial',
    'church-cleaning': 'customer.church',
    'property-management': 'customer.property_management',
    'specialty-addons': 'customer.specialty_addons',
  };
  const code = map[serviceCode];
  if (!code) return undefined;
  return ((window as unknown as { __ssPackets?: Array<Record<string, unknown>> }).__ssPackets ?? []).find(
    (bundle) =>
      String(bundle.code) === code &&
      bundle.status === 'active' &&
      Number(bundle.approved_document_count ?? bundle.document_count ?? 0) > 0,
  );
}

function selectPacketForService(): void {
  const subjectType = document.querySelector<HTMLSelectElement>('[data-document-subject-type]')?.value ?? 'customer';
  const service = documentFormField('serviceCode')?.value ?? '';
  const packetSelect = document.querySelector<HTMLSelectElement>('[data-document-send] select[name="bundleId"]');
  if (!packetSelect) return;
  const packet = packetForService(service, subjectType);
  packetSelect.value = packet ? String(packet.id) : '';
  updateDocumentSendReadiness();
}

function applyCustomerToComposer(detail: Record<string, unknown>): void {
  const customer = (detail.customer ?? {}) as Record<string, unknown>;
  const contacts = (detail.contacts ?? []) as Array<Record<string, unknown>>;
  const properties = (detail.properties ?? []) as Array<Record<string, unknown>>;
  const leads = (detail.leads ?? []) as Array<Record<string, unknown>>;
  const estimates = (detail.estimates ?? []) as Array<Record<string, unknown>>;
  const appointments = (detail.appointments ?? []) as Array<Record<string, unknown>>;
  const recurring = (detail.recurringPlans ?? []) as Array<Record<string, unknown>>;
  const quickEstimates = (detail.quickEstimates ?? []) as Array<Record<string, unknown>>;
  const name =
    String(customer.company_name ?? '').trim() ||
    [customer.first_name, customer.last_name].filter(Boolean).join(' ');
  const email = String(
    contacts.find((contact) => contact.kind === 'email')?.value ?? '',
  ).trim();
  const phone = String(
    contacts.find((contact) => contact.kind === 'phone')?.value ?? '',
  ).trim();
  const customerId = String(customer.id ?? '');
  const customerIdField = document.querySelector<HTMLInputElement>('[data-document-send] input[name="customerId"]');
  if (customerIdField) customerIdField.value = customerId;
  const emailField = documentFormField('email');
  if (emailField) emailField.value = email;
  const selected = document.querySelector<HTMLElement>('[data-document-selected-recipient]');
  if (selected) {
    selected.hidden = false;
    selected.innerHTML = `<strong>${esc(name || 'Customer')}</strong>${customer.company_name ? ` <span class="admin-muted">${esc(customer.first_name ?? '')} ${esc(customer.last_name ?? '')}</span>` : ''}<dl><dt>Email</dt><dd>${esc(email || 'No email on file')}</dd><dt>Phone</dt><dd>${esc(phone || '—')}</dd><dt>Properties</dt><dd>${esc(String(properties.length))}</dd></dl><button class="btn btn--ghost btn--small document-selected-recipient__clear" type="button" data-document-clear-recipient>Choose a different customer</button>`;
  }
  const propertySelect = document.querySelector<HTMLSelectElement>('[data-document-property]');
  if (propertySelect) {
    propertySelect.innerHTML = `<option value="">No specific property</option>${properties
      .map((property) => {
        const label = [property.label, property.line1, property.city, property.state]
          .filter(Boolean)
          .join(' — ');
        return `<option value="${esc(property.id)}"${Number(property.is_primary) === 1 ? ' selected' : ''}>${esc(label)}</option>`;
      })
      .join('')}`;
  }
  const reference = String(leads[0]?.quote_reference ?? appointments[0]?.reference ?? '');
  const referenceField = documentFormField('bookingReference');
  if (referenceField && !referenceField.value && reference) referenceField.value = reference;
  const dateField = documentFormField('serviceDate');
  if (dateField && !dateField.value && appointments[0]?.start_at) {
    dateField.value = String(appointments[0].start_at).slice(0, 10);
  }
  const arrivalField = documentFormField('arrivalWindow');
  if (arrivalField && !arrivalField.value && appointments[0]?.start_at) {
    const formatter = new Intl.DateTimeFormat('en-US', {
      hour: 'numeric',
      minute: '2-digit',
      timeZone: 'America/Chicago',
    });
    const start = new Date(String(appointments[0].start_at));
    const end = appointments[0]?.end_at ? new Date(String(appointments[0].end_at)) : null;
    if (Number.isFinite(start.getTime())) {
      arrivalField.value = `${formatter.format(start)}${end && Number.isFinite(end.getTime()) ? ` – ${formatter.format(end)}` : ''} Central`;
    }
  }
  const priceField = documentFormField('priceSummary');
  if (priceField && !priceField.value && estimates[0]?.total_cents) {
    priceField.value = `$${(Number(estimates[0].total_cents) / 100).toFixed(2)}`;
  }
  const serviceField = documentFormField('serviceCode');
  if (serviceField && !serviceField.value) {
    const suggestedService =
      String(quickEstimates[0]?.service_code ?? '') ||
      (recurring.length ? 'recurring-residential' : estimates.length ? 'residential-cleaning' : '');
    if (suggestedService) serviceField.value = suggestedService;
  }
  if (recurring.length) {
    const frequency = documentFormField('frequency');
    if (frequency && recurring[0]?.frequency) frequency.value = String(recurring[0].frequency);
  }
  const hint = document.querySelector<HTMLElement>('[data-document-context-hint]');
  if (hint) {
    hint.textContent = [
      `Loaded ${properties.length} propert${properties.length === 1 ? 'y' : 'ies'} for ${name || 'this customer'}.`,
      reference ? `Latest reference ${reference}.` : '',
      estimates[0]?.total_cents ? `Latest recorded estimate $${(Number(estimates[0].total_cents) / 100).toFixed(2)}.` : '',
      'Confirm the service, packet, date, scope, and price before sending.',
    ]
      .filter(Boolean)
      .join(' ');
  }
  selectPacketForService();
  updateDocumentSendReadiness();
}

async function chooseDocumentCustomer(customerId: string): Promise<void> {
  const results = document.querySelector<HTMLElement>('[data-document-customer-results]');
  if (results) results.textContent = 'Loading customer and property details…';
  try {
    const detail = await api<Record<string, unknown>>(`/api/admin/customers?id=${encodeURIComponent(customerId)}`);
    if (results) results.innerHTML = '';
    applyCustomerToComposer(detail);
  } catch (error) {
    if (results) results.innerHTML = `<p class="admin-error">${esc(friendly(error))}</p>`;
  }
}

function renderCustomerResults(customers: Array<Record<string, unknown>>): void {
  const results = document.querySelector<HTMLElement>('[data-document-customer-results]');
  if (!results) return;
  results.innerHTML = customers.length
    ? customers
        .map((customer) => {
          const name =
            String(customer.company_name ?? '').trim() ||
            [customer.first_name, customer.last_name].filter(Boolean).join(' ');
          return `<button class="document-recipient-result" type="button" data-document-customer-id="${esc(customer.id)}"><strong>${esc(name || 'Customer')}</strong><span>${esc(customer.email || 'No email on file')} · ${esc(customer.phone || 'No phone')} · ${esc(customer.branch_name || 'No branch')}</span></button>`;
        })
        .join('')
    : '<p class="admin-muted">No customer matched that search.</p>';
}

function updateDocumentSendReadiness(): void {
  const target = document.querySelector<HTMLElement>('[data-document-send-readiness]');
  if (!target) return;
  const subjectType = document.querySelector<HTMLSelectElement>('[data-document-subject-type]')?.value ?? 'customer';
  const customerId =
    document.querySelector<HTMLInputElement>('[data-document-send] input[name="customerId"]')?.value ||
    document.querySelector<HTMLInputElement>('[data-document-send] input[name="manualCustomerId"]')?.value ||
    '';
  const employeeId =
    document.querySelector<HTMLInputElement>('[data-document-send] input[name="teamMemberId"]')?.value ||
    document.querySelector<HTMLInputElement>('[data-document-send] input[name="manualTeamMemberId"]')?.value ||
    '';
  const email = documentFormField('email')?.value.trim() ?? '';
  const service = documentFormField('serviceCode')?.value ?? '';
  const packet = document.querySelector<HTMLSelectElement>('[data-document-send] select[name="bundleId"]')?.selectedOptions[0];
  const packetLabel = packet?.value ? packet.textContent ?? '' : '';
  const missing: string[] = [];
  if (subjectType === 'customer' && !customerId) missing.push('choose a customer');
  if (subjectType === 'employee' && !employeeId) missing.push('choose an employee');
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) missing.push('enter a valid recipient email');
  if (subjectType === 'customer' && !service) missing.push('choose the service');
  target.dataset.ready = missing.length ? 'no' : 'yes';
  target.textContent = missing.length
    ? `Before sending: ${missing.join(', ')}.`
    : `Ready for preview. ${packetLabel ? `Packet: ${packetLabel}. ` : 'The packet will be selected from the service rules. '}Preview to confirm every required detail resolves.`;
}

async function loadDocumentEmployees(): Promise<void> {
  const select = document.querySelector<HTMLSelectElement>('[data-document-employee-select]');
  if (!select || select.dataset.loaded === 'yes') return;
  try {
    const data = await api<{ team?: Array<Record<string, unknown>> }>('/api/admin/operations?view=jobs');
    const team = data.team ?? [];
    select.innerHTML = `<option value="">Choose an employee</option>${team
      .map((member) => `<option value="${esc(member.id)}" data-email="${esc(member.email ?? '')}">${esc(member.display_name)} · ${esc(member.email ?? '')}</option>`)
      .join('')}`;
    select.dataset.loaded = 'yes';
  } catch {
    select.innerHTML = '<option value="">Employee list unavailable</option>';
  }
}

function setupDocumentComposer(): void {
  const form = document.querySelector<HTMLFormElement>('[data-document-send]');
  if (!form || form.dataset.ready === 'yes') return;
  form.dataset.ready = 'yes';
  let searchTimer: number | undefined;
  document.querySelector<HTMLInputElement>('[data-document-customer-search]')?.addEventListener('input', (event) => {
    const query = (event.target as HTMLInputElement).value.trim();
    window.clearTimeout(searchTimer);
    if (query.length < 2) {
      const results = document.querySelector<HTMLElement>('[data-document-customer-results]');
      if (results) results.innerHTML = '';
      return;
    }
    searchTimer = window.setTimeout(async () => {
      try {
        const data = await api<{ customers?: Array<Record<string, unknown>> }>(
          `/api/admin/customers?q=${encodeURIComponent(query)}&limit=8`,
        );
        renderCustomerResults(data.customers ?? []);
      } catch (error) {
        const results = document.querySelector<HTMLElement>('[data-document-customer-results]');
        if (results) results.innerHTML = `<p class="admin-error">${esc(friendly(error))}</p>`;
      }
    }, 250);
  });
  document.querySelector<HTMLElement>('[data-document-customer-results]')?.addEventListener('click', (event) => {
    const button = (event.target as HTMLElement).closest<HTMLElement>('[data-document-customer-id]');
    if (button?.dataset.documentCustomerId) void chooseDocumentCustomer(button.dataset.documentCustomerId);
  });
  document.querySelector<HTMLElement>('[data-document-selected-recipient]')?.addEventListener('click', (event) => {
    if (!(event.target as HTMLElement).closest('[data-document-clear-recipient]')) return;
    const hidden = document.querySelector<HTMLInputElement>('[data-document-send] input[name="customerId"]');
    if (hidden) hidden.value = '';
    const selected = document.querySelector<HTMLElement>('[data-document-selected-recipient]');
    if (selected) {
      selected.hidden = true;
      selected.innerHTML = '';
    }
    const property = document.querySelector<HTMLSelectElement>('[data-document-property]');
    if (property) property.innerHTML = '<option value="">No specific property</option>';
    const email = documentFormField('email');
    if (email) email.value = '';
    updateDocumentSendReadiness();
  });
  document.querySelector<HTMLSelectElement>('[data-document-subject-type]')?.addEventListener('change', (event) => {
    const subject = (event.target as HTMLSelectElement).value;
    const employeePicker = document.querySelector<HTMLElement>('[data-document-employee-picker]');
    if (employeePicker) employeePicker.hidden = subject !== 'employee';
    const customerSearch = document.querySelector<HTMLInputElement>('[data-document-customer-search]');
    if (customerSearch) customerSearch.disabled = subject === 'employee';
    if (subject === 'employee') {
      const customerId = document.querySelector<HTMLInputElement>('[data-document-send] input[name="customerId"]');
      if (customerId) customerId.value = '';
      void loadDocumentEmployees();
      const service = documentFormField('serviceCode');
      if (service) service.value = '';
    } else {
      const employeeId = document.querySelector<HTMLInputElement>('[data-document-send] input[name="teamMemberId"]');
      if (employeeId) employeeId.value = '';
    }
    selectPacketForService();
  });
  document.querySelector<HTMLSelectElement>('[data-document-employee-select]')?.addEventListener('change', (event) => {
    const option = (event.target as HTMLSelectElement).selectedOptions[0];
    const id = (event.target as HTMLSelectElement).value;
    const hidden = document.querySelector<HTMLInputElement>('[data-document-send] input[name="teamMemberId"]');
    if (hidden) hidden.value = id;
    const email = documentFormField('email');
    if (email) email.value = option?.dataset.email ?? '';
    const service = documentFormField('serviceCode');
    if (service) service.value = '';
    selectPacketForService();
    updateDocumentSendReadiness();
  });
  document.querySelector<HTMLSelectElement>('[data-document-service]')?.addEventListener('change', selectPacketForService);
  document.querySelector<HTMLSelectElement>('[data-document-property]')?.addEventListener('change', updateDocumentSendReadiness);
  form.addEventListener('input', updateDocumentSendReadiness);
  form.addEventListener('change', updateDocumentSendReadiness);
  for (const manual of ['manualCustomerId', 'manualTeamMemberId', 'manualPropertyId']) {
    form.querySelector<HTMLInputElement>(`[name="${manual}"]`)?.addEventListener('input', updateDocumentSendReadiness);
  }
  updateDocumentSendReadiness();
}

async function loadDocumentUpdates(): Promise<void> {
  const target = document.querySelector<HTMLElement>('[data-admin-document-updates]');
  if (!target) return;
  if (actor?.role !== 'owner') {
    target.innerHTML = '<p class="admin-muted">Only the owner can review document revisions.</p>';
    return;
  }
  target.textContent = 'Loading document updates...';
  try {
    const data = await api<{ updates?: Array<Record<string, unknown>> }>(
      '/api/admin/documents?view=updates',
    );
    const allUpdates = data.updates ?? [];
    const updates = allUpdates.filter((entry) => String(entry.status ?? '') !== 'reviewed');
    const reviewedCount = allUpdates.length - updates.length;
    if (!updates.length) {
      target.innerHTML = `<p class="admin-muted">No document revisions require owner action.${reviewedCount ? ` ${reviewedCount} previously published revision${reviewedCount === 1 ? ' is' : 's are'} already reviewed and remain in the document history.` : ''}</p>`;
      return;
    }
    target.innerHTML = updates
      .map((update) => {
        const counts = (update.counts ?? {}) as Record<string, unknown>;
        const review = (update.review ?? {}) as Record<string, unknown>;
        const packets = (update.affectedPackets ?? []) as Array<Record<string, unknown>>;
        const customers = (update.affectedCustomers ?? []) as Array<Record<string, unknown>>;
        const status = String(update.status ?? '');
        const statusLabel =
          status === 'pending_approval'
            ? 'Pending approval'
            : status === 'owner_review_required'
              ? 'Owner review required'
              : status === 'resigning_recommended'
                ? 'Re-signing recommended'
                : 'Reviewed';
        const queue = customers.filter((customer) => customer.needsResigning);
        const actions =
          status === 'pending_approval'
            ? `<div class="admin-actions"><button class="btn btn--secondary btn--small" type="button" data-document-tab="library">Review this draft in the library</button></div>`
            : status === 'owner_review_required'
            ? `<label class="admin-field--wide" style="display:block;margin:.65rem 0 .4rem;">Plain-English description of the changes
                 <textarea data-document-update-note="${esc(update.templateId)}" rows="2" maxlength="1000" placeholder="Example: Added the updated cancellation notice and corrected the payment timing. No pricing terms changed.">${esc(review.note ?? '')}</textarea>
               </label>
               <div class="admin-actions"><button class="btn btn--primary btn--small" type="button" data-admin-action="document-update-ack" data-id="${esc(update.templateId)}" data-material="yes">Acknowledge material change</button><button class="btn btn--secondary btn--small" type="button" data-admin-action="document-update-ack" data-id="${esc(update.templateId)}" data-material="no">Acknowledge formatting / nonmaterial</button></div>`
            : review.acknowledgedAt
              ? `<p class="admin-muted">Reviewed ${esc(dateTime(review.acknowledgedAt))}${review.materialChange === true ? ' - marked material' : review.materialChange === false ? ' - marked nonmaterial' : ''}.${review.note ? ` ${esc(review.note)}` : ''}</p>`
              : '';
        const packetLabels = packets.length
          ? packets
              .map(
                (packet) =>
                  `${esc(packet.name)} (${esc(packet.code)}${packet.status === 'active' ? '' : ' - inactive'})`,
              )
              .join(', ')
          : 'No packet currently references this document.';
        const queueRows = queue.length
          ? `<div class="admin-table-scroll"><table class="admin-table"><thead><tr><th>Customer</th><th>Last signed</th><th>Next appointment</th><th>Action</th></tr></thead><tbody>${queue
              .slice(0, 50)
              .map(
                (customer) =>
                  `<tr><td>${esc(customer.name)}</td><td>${esc(dateTime(customer.lastSignedAt))}</td><td>${customer.nextAppointmentAt ? esc(dateTime(customer.nextAppointmentAt)) : '-'}</td><td><button class="btn btn--ghost btn--small" type="button" data-admin-action="document-update-compose" data-customer="${esc(customer.customerId)}" data-packet="${esc(packets[0]?.code ?? '')}">Use in composer</button></td></tr>`,
              )
              .join('')}</tbody></table></div>${queue.length > 50 ? '<p class="admin-muted">Only the first 50 matching records are shown here. Use the customer record for the full history.</p>' : ''}`
          : '<p class="admin-muted">No executed copies of the previous version require review.</p>';
        return `<div class="admin-record" style="margin-top:1rem;">
          <p><strong>${esc(update.title)}</strong> ${esc(update.previousVersionLabel ?? 'Version 1.0')} &rarr; ${esc(update.newVersionLabel ?? update.newVersion)} <span class="admin-status">${esc(statusLabel)}</span></p>
          <p class="admin-muted">${esc(String(counts.customers ?? 0))} customer(s) signed the previous version &middot; ${esc(String(counts.needingResigning ?? 0))} still need the new version &middot; ${esc(String(counts.upcomingAppointments ?? 0))} with an upcoming appointment.</p>
          <p class="admin-muted">Affected packets: ${packetLabels}</p>
          <details class="admin-detail-toggle"><summary>Re-signing queue (${queue.length})</summary>${queueRows}</details>
          ${actions}
        </div>`;
      })
      .join('') +
      (reviewedCount
        ? `<p class="admin-muted" style="margin-top:1rem;">${reviewedCount} previously published revision${reviewedCount === 1 ? ' is' : 's are'} already reviewed and preserved in the document history.</p>`
        : '');
  } catch (error) {
    target.innerHTML = `<p class="admin-error">${esc(friendly(error))}</p>`;
  }
}

function prefillComposerFromUpdate(customerId: string, packetCode: string): void {
  const form = document.querySelector<HTMLFormElement>('[data-document-send]');
  if (!form) return;
  const customerField = form.querySelector<HTMLInputElement>('input[name="customerId"]');
  if (customerField && customerId) customerField.value = customerId;
  const packetSelect = form.querySelector<HTMLSelectElement>('select[name="bundleId"]');
  if (packetSelect && packetCode) {
    const packet = (
      window as unknown as { __ssPackets?: Array<Record<string, unknown>> }
    ).__ssPackets?.find((entry) => entry.code === packetCode);
    if (packet?.id) packetSelect.value = String(packet.id);
  }
  form.scrollIntoView({ behavior: 'smooth', block: 'start' });
  customerField?.focus({ preventScroll: true });
}

function documentEditForm(): HTMLFormElement | null {
  return document.querySelector<HTMLFormElement>('[data-document-template-edit]');
}

async function showTemplateHistory(templateId: string): Promise<void> {
  const target = document.querySelector<HTMLElement>('[data-document-template-result]');
  if (!target) return;
  const data = await api<{ history?: Array<Record<string, unknown>> }>(
    `/api/admin/documents?view=history&entityType=document_template&id=${encodeURIComponent(templateId)}`,
  );
  const rows = data.history ?? [];
  target.innerHTML = rows.length
    ? `<div class="admin-table-scroll"><table class="admin-table"><thead><tr><th>When</th><th>Action</th><th>Result</th></tr></thead><tbody>${rows.map((row) => `<tr><td>${esc(dateTime(row.created_at))}</td><td>${esc(row.action)}</td><td>${Number(row.success) ? 'Success' : 'Failed'}</td></tr>`).join('')}</tbody></table></div>`
    : '<p class="admin-muted">No audit history for this template yet.</p>';
}

function documentSendPayload(): Record<string, unknown> {
  const form = document.querySelector<HTMLFormElement>('[data-document-send]');
  const data = form ? new FormData(form) : new FormData();
  const variables: Record<string, string> = {};
  const mapping: Array<[string, string, number]> = [
    ['serviceScope', 'service.scope', 8000],
    ['serviceAdditions', 'service.additions', 4000],
    ['serviceExclusions', 'service.exclusions', 4000],
    ['serviceDate', 'service.date', 40],
    ['arrivalWindow', 'service.arrival_window', 120],
    ['priceSummary', 'price.summary', 2000],
    ['priceLineItems', 'price.line_items', 8000],
    ['priceTax', 'price.tax', 1000],
    ['priceDiscount', 'price.discount', 1000],
    ['priceInitial', 'price.initial', 200],
    ['priceRecurringPerVisit', 'price.recurring_per_visit', 200],
    ['priceRecurringRegular', 'price.recurring_regular', 200],
    ['priceRecurringDiscount', 'price.recurring_discount', 200],
    ['priceRecurringDiscountLabel', 'price.recurring_discount_label', 300],
    ['paymentTerms', 'payment.terms', 4000],
    ['cancellationTerms', 'cancellation.terms', 4000],
  ];
  for (const [field, key, limit] of mapping) {
    const value = String(data.get(field) ?? '').trim().slice(0, limit);
    if (value) variables[key] = value;
  }
  return {
    subjectType: String(data.get('subjectType') ?? 'customer'),
    customerId: String(data.get('customerId') || data.get('manualCustomerId') || ''),
    teamMemberId: String(data.get('teamMemberId') || data.get('manualTeamMemberId') || ''),
    propertyId: String(data.get('propertyId') || data.get('manualPropertyId') || ''),
    serviceCode: String(data.get('serviceCode') ?? ''),
    frequency: String(data.get('frequency') ?? ''),
    bookingReference: String(data.get('bookingReference') ?? ''),
    email: String(data.get('email') ?? ''),
    bundleId: String(data.get('bundleId') ?? ''),
    instructions: String(data.get('instructions') ?? ''),
    variables,
  };
}

function composerPreviewFrame(): HTMLIFrameElement | null {
  return document.querySelector<HTMLIFrameElement>('[data-document-preview-frame]');
}

function applyComposerZoom(): void {
  const frame = composerPreviewFrame();
  const zoom = document.querySelector<HTMLSelectElement>('[data-document-preview-zoom]')?.value ?? '1';
  const doc = frame?.contentWindow?.document;
  if (doc?.body) doc.body.style.zoom = zoom;
}

function renderComposerPreview(preview: Record<string, unknown>): void {
  const frame = composerPreviewFrame();
  if (!frame) return;
  const requirements = (preview.requirements as Array<Record<string, unknown>>) ?? [];
  const missing = (preview.missingVariables as string[]) ?? [];
  const contentProblems = (preview.contentProblems as string[]) ?? [];
  const sectionSelect = document.querySelector<HTMLSelectElement>('[data-document-preview-section]');
  if (sectionSelect) {
    sectionSelect.innerHTML = requirements.length
      ? requirements.map((item, index) => `<option value="${index}">${esc(String(item.title ?? 'Document'))}</option>`).join('')
      : '<option value="">No documents</option>';
  }
  const body = requirements.map((item, index) => {
    const text = String(item.contentText ?? '').trim();
    const itemMissing = (item.missingVariables as string[] | undefined) ?? [];
    const rendered = text
      ? renderBrandedDocumentHtml(text, { variant: 'preview' })
      : '<p>PDF template - use the Download action to review the source PDF.</p>';
    return `<section class="doc" id="doc-${index}"><div class="doc-preview-label">Document ${index + 1} of ${requirements.length} · ${esc(String(item.title ?? 'Document'))} · ${Number(item.required) ? 'Required agreement' : 'Optional agreement'}</div>${itemMissing.length ? `<p class="warn">Unresolved: ${itemMissing.map((key) => esc(key)).join(', ')}</p>` : ''}${rendered}</section>`;
  }).join('');
  const warning = contentProblems.length
    ? `<div class="warn banner">Internal review wording blocks customer delivery: ${contentProblems.map((term) => esc(term)).join(', ')}</div>`
    : missing.length
      ? `<div class="warn banner">Unresolved variables block sending: ${missing.map((key) => esc(key)).join(', ')}</div>`
      : '<div class="ok banner">All supported values resolve for this draft.</div>';
  frame.srcdoc = `<!doctype html><html><head><meta charset="utf-8"><style>
    @page{size:Letter;margin:.7in .75in}
    body{margin:0;background:#f4ece3;padding:14px}
    .banner{padding:8px 12px;border-radius:8px;font-family:Segoe UI,Arial,sans-serif;font-size:9pt;margin:0 0 12px}
    .warn{background:#fff3d8;border:1px solid #e7cf9a;color:#6b4e12}.ok{background:#e8f4ec;border:1px solid #b9dbc6;color:#245c3c}
    ${DOCUMENT_BRAND_CSS}
    section.doc{margin:0 0 18px;break-after:page}
    .doc-preview-label{max-width:50rem;margin:0 auto 6px;font-family:Segoe UI,Arial,sans-serif;font-size:8pt;letter-spacing:.08em;text-transform:uppercase;color:#8a6d38}
    @media print{body{background:#fff;padding:0}section.doc{margin:0;break-after:page}}
  </style></head><body>${warning}${body || '<p>No approved documents matched this packet and context.</p>'}</body></html>`;
  frame.onload = () => applyComposerZoom();
}

async function sendDocumentPacket(draft: boolean): Promise<void> {
  const payload = documentSendPayload();
  const target = document.querySelector<HTMLElement>('[data-document-send-result]');
  const result = await api<{ required?: boolean; signingUrl?: string; emailSent?: boolean; draft?: boolean; message?: string }>('/api/admin/documents', {
    method: 'POST',
    body: JSON.stringify({ action: 'send_request', ...payload, draft }),
  });
  if (target) {
    target.innerHTML = result.required
      ? `<div class="admin-card"><p><strong>${result.draft ? 'Draft signing link saved.' : 'Signing link created.'}</strong> ${result.emailSent ? 'The email was sent.' : 'Email was not sent; share this private link when ready.'}</p><p><a href="${esc(result.signingUrl)}">${esc(result.signingUrl)}</a></p></div>`
      : `<p class="admin-muted">${esc(result.message ?? 'No active required documents for this context.')}</p>`;
  }
  await loadDocuments();
}

async function previewDocumentPacket(bundleId = ''): Promise<void> {
  const target = document.querySelector<HTMLElement>('[data-document-preview-result]');
  if (target) target.textContent = 'Building packet preview...';
  try {
    const payload = documentSendPayload();
    if (bundleId) payload.bundleId = bundleId;
    const result = await api<{ preview?: Record<string, unknown> }>('/api/admin/documents', {
      method: 'POST',
      body: JSON.stringify({ action: 'preview_packet', ...payload }),
    });
    const preview = result.preview;
    if (!target || !preview) {
      if (target) target.textContent = 'No packet matched this context.';
      return;
    }
    const requirements = (preview.requirements as Array<Record<string, unknown>>) ?? [];
    const missing = (preview.missingVariables as string[]) ?? [];
    const approvedCount = Number(preview.approvedDocumentCount ?? preview.totalDocuments ?? 0);
    const ready = preview.ready === undefined ? approvedCount > 0 : preview.ready === true;
    renderComposerPreview(preview);
    target.innerHTML = `<div class="admin-card"><h3>${esc(preview.bundleName)}</h3><p class="admin-muted">${esc(preview.bundleCode)} v${esc(preview.bundleVersion)} - ${esc(preview.approvedDocumentCount ?? preview.totalDocuments)} approved document(s), ${esc(preview.totalDocuments)} applicable, ${esc(preview.requiredDocuments)} required</p>${preview.instructions ? `<p>${esc(preview.instructions)}</p>` : ''}${!ready ? '<p class="admin-error">This packet has no approved documents and cannot be sent.</p>' : missing.length ? `<p class="admin-error">Unresolved variables block sending: ${missing.map((key) => `<code>${esc(key)}</code>`).join(', ')}</p>` : '<p class="admin-status-message">All supported variables resolve for this draft.</p>'}${requirements.length ? '<p class="admin-muted">The live preview is open in the pane beside the form. Use the section selector to jump between documents.</p>' : '<p class="admin-muted">This packet has no documents yet. Add owner-approved templates below.</p>'}</div>`;
  } catch (error) {
    if (target) target.textContent = friendly(error);
  }
}

const PACKET_PREVIEW_SERVICE: Record<string, string> = {
  'customer.residential': 'residential-cleaning',
  'customer.recurring': 'recurring-residential',
  'customer.deep': 'residential-deep',
  'customer.move_in_out': 'move-in-move-out',
  'customer.str': 'str-turnover',
  'customer.commercial': 'commercial-cleaning',
  'customer.church': 'church-cleaning',
  'customer.property_management': 'property-management',
  'customer.specialty_addons': 'specialty-addons',
  'employee.onboarding': 'employee-onboarding',
};

interface PacketPreviewState {
  requirements: Array<Record<string, unknown>>;
  selected: number;
  historicalSnapshot: boolean;
  signedPdfUrl: string;
}

let packetPreviewState: PacketPreviewState | null = null;
let packetPreviewDownloadUrl = '';

function packetPreviewDialog(): HTMLDialogElement | null {
  return document.querySelector<HTMLDialogElement>('[data-admin-packet-preview]');
}

function packetPreviewSelectorOpen(open: boolean): void {
  const dialog = packetPreviewDialog();
  const toggle = dialog?.querySelector<HTMLElement>('[data-admin-packet-preview-selector-toggle]');
  const nav = dialog?.querySelector<HTMLElement>('[data-admin-packet-preview-nav]');
  if (!toggle || !nav) return;
  nav.classList.toggle('is-open', open);
  toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
}

function applyPacketPreviewZoom(): void {
  const dialog = packetPreviewDialog();
  const frame = dialog?.querySelector<HTMLIFrameElement>('[data-admin-packet-preview-frame]');
  const zoom = Number(dialog?.querySelector<HTMLSelectElement>('[data-admin-packet-preview-zoom]')?.value ?? '1');
  const body = frame?.contentDocument?.body;
  if (body) body.style.zoom = String(Number.isFinite(zoom) && zoom > 0 ? zoom : 1);
}

function selectPacketPreviewDocument(index: number): void {
  const dialog = packetPreviewDialog();
  const state = packetPreviewState;
  if (!dialog || !state || state.requirements.length === 0) return;
  const selected = Math.max(0, Math.min(state.requirements.length - 1, index));
  state.selected = selected;
  const item = state.requirements[selected] ?? {};
  const selectedTitle = String(item.title ?? 'Document');
  const version = String(item.version ?? '');
  const status = Number(item.required) ? 'Required' : 'Optional';
  const conditional = item.conditionKey
    ? `Conditional: ${String(item.conditionKey)} = ${String(item.conditionValue ?? '')}${item.conditionApplies === false ? ' (not applicable to this context)' : ''}`
    : '';
  const position = dialog.querySelector<HTMLElement>('[data-admin-packet-preview-position]');
  if (position) position.textContent = `Document ${selected + 1} of ${state.requirements.length}`;
  const selectedLabel = dialog.querySelector<HTMLElement>('[data-admin-packet-preview-selected-title]');
  if (selectedLabel) selectedLabel.textContent = selectedTitle;
  const docStatus = dialog.querySelector<HTMLElement>('[data-admin-packet-preview-doc-status]');
  if (docStatus) {
    docStatus.innerHTML = `<strong>${esc(selectedTitle)}</strong> <span class="admin-muted">Version ${esc(version)} - ${esc(status)}${conditional ? ` - ${esc(conditional)}` : ''}</span>`;
  }
  const download = dialog.querySelector<HTMLAnchorElement>('[data-admin-packet-preview-download]');
  if (download) {
    const templateId = String(item.templateId ?? '');
    const content = String(item.contentText ?? '').trim();
    if (state.signedPdfUrl) {
      download.href = state.signedPdfUrl;
      download.download = '';
      download.textContent = 'Download original executed PDF';
      download.setAttribute('aria-disabled', 'false');
    } else if (state.historicalSnapshot && content) {
      const html = renderBrandedDocumentHtml(content, { variant: 'print' });
      if (packetPreviewDownloadUrl) URL.revokeObjectURL(packetPreviewDownloadUrl);
      packetPreviewDownloadUrl = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
      download.href = packetPreviewDownloadUrl;
      download.download = `${selectedTitle.replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 80) || 'issued-agreement'}.html`;
      download.textContent = 'Download this issued version';
      download.setAttribute('aria-disabled', 'false');
    } else {
      download.href = templateId
        ? `/api/admin/documents?view=template-download&id=${encodeURIComponent(templateId)}`
        : '#';
      download.download = '';
      download.textContent = 'Download this document';
      download.setAttribute('aria-disabled', templateId ? 'false' : 'true');
    }
  }
  const previous = dialog.querySelector<HTMLButtonElement>('[data-admin-packet-preview-prev]');
  const next = dialog.querySelector<HTMLButtonElement>('[data-admin-packet-preview-next]');
  if (previous) previous.disabled = selected === 0;
  if (next) next.disabled = selected === state.requirements.length - 1;
  for (const button of dialog.querySelectorAll<HTMLElement>('[data-admin-packet-preview-jump]')) {
    const buttonIndex = Number(button.dataset.adminPacketPreviewJump ?? '-1');
    if (buttonIndex === selected) button.setAttribute('aria-current', 'true');
    else button.removeAttribute('aria-current');
  }
  const frame = dialog.querySelector<HTMLIFrameElement>('[data-admin-packet-preview-frame]');
  const doc = frame?.contentDocument;
  if (doc) {
    for (const section of doc.querySelectorAll<HTMLElement>('[data-packet-preview-section]')) {
      const sectionIndex = Number(section.dataset.packetPreviewSection ?? '-1');
      section.classList.toggle('is-active', sectionIndex === selected);
    }
    frame?.contentWindow?.scrollTo({ top: 0, left: 0, behavior: 'auto' });
  }
  packetPreviewSelectorOpen(false);
}

function openPacketPreviewDialog(preview: Record<string, unknown>): void {
  const dialog = packetPreviewDialog();
  if (!dialog) return;
  const title = dialog.querySelector<HTMLElement>('[data-admin-packet-preview-title]');
  const meta = dialog.querySelector<HTMLElement>('[data-admin-packet-preview-meta]');
  const summary = dialog.querySelector<HTMLElement>('[data-admin-packet-preview-summary]');
  const list = dialog.querySelector<HTMLElement>('[data-admin-packet-preview-list]');
  const frame = dialog.querySelector<HTMLIFrameElement>('[data-admin-packet-preview-frame]');
  if (!title || !meta || !summary || !list || !frame) return;
  const requirements = (preview.requirements as Array<Record<string, unknown>>) ?? [];
  const missing = (preview.missingVariables as string[]) ?? [];
  const contentProblems = (preview.contentProblems as string[]) ?? [];
  const customerSpecific = preview.customerSpecific === true;
  const historicalSnapshot = preview.historicalSnapshot === true;
  if (packetPreviewDownloadUrl) URL.revokeObjectURL(packetPreviewDownloadUrl);
  packetPreviewDownloadUrl = '';
  packetPreviewState = {
    requirements,
    selected: 0,
    historicalSnapshot,
    signedPdfUrl: typeof preview.signedPdfUrl === 'string' ? preview.signedPdfUrl : '',
  };
  title.textContent = String(preview.bundleName ?? 'Packet preview');
  meta.textContent = `${String(preview.bundleCode ?? '')} v${String(preview.bundleVersion ?? 1)} - ${requirements.length} approved document${requirements.length === 1 ? '' : 's'}, ${String(preview.requiredDocuments ?? 0)} required`;
  const readiness = contentProblems.length
    ? `<p class="admin-error">Internal review wording blocks customer delivery: ${contentProblems.map((term) => esc(String(term))).join(', ')}</p>`
    : preview.ready === false
      ? '<p class="admin-error">This packet has no approved documents and cannot be sent.</p>'
      : historicalSnapshot
        ? '<p class="admin-status-message">Historical signing snapshot: these are the exact document versions issued for this request. The executed copy remains the authoritative signed record.</p>'
        : customerSpecific
          ? '<p class="admin-status-message">Customer-specific preview. No signing request, email or record was created.</p>'
          : '<p class="admin-status-message">Reusable packet template preview. Customer names, property details, dates and prices are added when a signing request is prepared. No signing request, email or record was created.</p>';
  summary.innerHTML = `<p>${esc(String(preview.instructions ?? ''))}</p>${readiness}${missing.length && customerSpecific ? `<p class="admin-error">Unresolved values block sending: ${missing.map((key) => `<code>${esc(key)}</code>`).join(', ')}</p>` : ''}`;
  list.innerHTML = requirements.length
    ? requirements
        .map((item, index) => {
          const conditional = item.conditionKey
            ? `<span class="admin-packet-preview__doc-conditional">Conditional: ${esc(String(item.conditionKey))} = ${esc(String(item.conditionValue ?? ''))}${item.conditionApplies === false ? ' (not applicable to this context)' : ''}</span>`
            : '';
          const status = Number(item.required) ? 'Required' : 'Optional';
          return `<li><button class="admin-packet-preview__doc-button" type="button" data-admin-packet-preview-jump="${index}"${index === 0 ? ' aria-current="true"' : ''}>
            <span class="admin-packet-preview__doc-number" aria-hidden="true">${index + 1}</span>
            <span class="admin-packet-preview__doc-copy">
              <span class="admin-packet-preview__doc-title">${esc(String(item.title ?? 'Document'))}</span>
              <span class="admin-packet-preview__doc-meta">${esc(status)} - Version ${esc(String(item.version ?? ''))}</span>
              ${conditional}
            </span>
          </button></li>`;
        })
        .join('')
    : '<li class="admin-muted" style="padding:.5rem;">This packet has no approved documents.</li>';
  const sections = requirements
    .map((item, index) => {
      const text = String(item.contentText ?? '').trim();
      const rendered = text
        ? renderBrandedDocumentHtml(text, { variant: 'preview' })
        : '<p><strong>PDF source document.</strong> Use the Download this document action in the preview toolbar to review the approved PDF.</p>';
      const labels = [
        Number(item.required) ? 'Required' : 'Optional',
        item.conditionKey ? `Conditional (${String(item.conditionKey)} = ${String(item.conditionValue ?? '')})` : '',
      ].filter(Boolean);
      return `<section class="doc" data-packet-preview-section="${index}" id="packet-preview-doc-${index}"><div class="doc-preview-label">Document ${index + 1} of ${requirements.length} - ${esc(String(item.title ?? 'Document'))} - ${esc(labels.join(' - '))}</div>${rendered}</section>`;
    })
    .join('');
  frame.srcdoc = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>
    @page{size:Letter;margin:.7in .75in}
    html,body{margin:0;padding:0;background:#e9e0d6;}
    body{padding:18px;overflow-x:hidden;}
    ${DOCUMENT_BRAND_CSS}
    section.doc{display:none;margin:0 0 18px;break-after:page;}
    section.doc.is-active{display:block;}
    .doc-preview-label{max-width:50rem;margin:0 auto 6px;font-family:Segoe UI,Arial,sans-serif;font-size:8pt;letter-spacing:.08em;text-transform:uppercase;color:#8a6d38;overflow-wrap:anywhere;}
    @media (max-width:640px){body{padding:8px;}section.doc{margin:0;}.doc-preview-label{font-size:7.4pt;}}
    @media print{html,body{background:#fff;padding:0;}section.doc{display:block !important;margin:0;}}
  </style></head><body>${sections || '<p>This packet has no approved documents.</p>'}</body></html>`;
  if (!dialog.open) dialog.showModal();
  list.scrollTop = 0;
  const zoom = dialog.querySelector<HTMLSelectElement>('[data-admin-packet-preview-zoom]');
  if (zoom) zoom.value = '1';
  applyPacketPreviewZoom();
  selectPacketPreviewDocument(0);
}

document.querySelector<HTMLElement>('[data-admin-packet-preview]')?.addEventListener('click', (event) => {
  const target = event.target as HTMLElement;
  const dialog = packetPreviewDialog();
  if (!dialog) return;
  if (target.closest('[data-admin-packet-preview-close]')) {
    if (document.fullscreenElement === dialog) void document.exitFullscreen().catch(() => undefined);
    if (packetPreviewDownloadUrl) URL.revokeObjectURL(packetPreviewDownloadUrl);
    packetPreviewDownloadUrl = '';
    dialog.close();
    return;
  }
  if (target.closest('[data-admin-packet-preview-fullscreen]')) {
    if (document.fullscreenElement === dialog) {
      void document.exitFullscreen().catch(() => undefined);
    } else {
      const enterFullscreen = dialog.requestFullscreen?.();
      if (enterFullscreen) void enterFullscreen.catch(() => undefined);
    }
    return;
  }
  if (target.closest('[data-admin-packet-preview-print]')) {
    dialog.querySelector<HTMLIFrameElement>('[data-admin-packet-preview-frame]')?.contentWindow?.print();
    return;
  }
  if (target.closest('[data-admin-packet-preview-prev]')) {
    selectPacketPreviewDocument((packetPreviewState?.selected ?? 0) - 1);
    return;
  }
  if (target.closest('[data-admin-packet-preview-next]')) {
    selectPacketPreviewDocument((packetPreviewState?.selected ?? 0) + 1);
    return;
  }
  if (target.closest('[data-admin-packet-preview-selector-toggle]')) {
    const nav = dialog.querySelector<HTMLElement>('[data-admin-packet-preview-nav]');
    packetPreviewSelectorOpen(!nav?.classList.contains('is-open'));
    return;
  }
  const jump = target.closest<HTMLElement>('[data-admin-packet-preview-jump]');
  if (jump) selectPacketPreviewDocument(Number(jump.dataset.adminPacketPreviewJump ?? '0'));
});

document.querySelector<HTMLElement>('[data-admin-packet-preview]')?.addEventListener('change', (event) => {
  if ((event.target as HTMLElement).matches('[data-admin-packet-preview-zoom]')) applyPacketPreviewZoom();
});

document.addEventListener('fullscreenchange', () => {
  const dialog = packetPreviewDialog();
  const button = dialog?.querySelector<HTMLElement>('[data-admin-packet-preview-fullscreen]');
  if (button) button.textContent = document.fullscreenElement === dialog ? 'Exit full screen' : 'Full screen';
});

document.querySelector<HTMLIFrameElement>('[data-admin-packet-preview-frame]')?.addEventListener('load', () => {
  applyPacketPreviewZoom();
  selectPacketPreviewDocument(packetPreviewState?.selected ?? 0);
});

document.querySelector<HTMLDialogElement>('[data-admin-packet-preview]')?.addEventListener('close', () => {
  if (packetPreviewDownloadUrl) URL.revokeObjectURL(packetPreviewDownloadUrl);
  packetPreviewDownloadUrl = '';
  packetPreviewState = null;
  packetPreviewSelectorOpen(false);
});
window.addEventListener('ss:packet-preview', (event) => {
  const detail = (event as CustomEvent).detail;
  if (detail && typeof detail === 'object') openPacketPreviewDialog(detail as Record<string, unknown>);
});

window.addEventListener('ss:document-request', (event) => {
  const detail = (event as CustomEvent).detail as { id?: string } | undefined;
  if (detail?.id) {
    void loadView('documents')
      .then(() => openDocumentRequest(String(detail.id)))
      .catch((error) => setAppError(friendly(error)));
  }
});

async function previewPacketById(bundleId: string): Promise<void> {
  const bundles = (window as unknown as { __ssPackets?: Array<Record<string, unknown>> }).__ssPackets ?? [];
  const bundle = bundles.find((entry) => String(entry.id) === bundleId);
  if (!bundle) throw new Error('packet_not_found');
  const subjectType = bundle.subject_type === 'employee' ? 'employee' : 'customer';
  const serviceCode = PACKET_PREVIEW_SERVICE[String(bundle.code ?? '')] ?? '';
  const result = await api<{ preview?: Record<string, unknown> }>('/api/admin/documents', {
    method: 'POST',
    body: JSON.stringify({
      action: 'preview_packet',
      bundleId,
      subjectType,
      ...(serviceCode ? { serviceCode } : {}),
      ...(subjectType === 'employee' ? { role: 'cleaner' } : {}),
      includeConditional: true,
    }),
  });
  if (!result.preview) throw new Error('packet_not_found');
  openPacketPreviewDialog({ ...result.preview, templatePreview: true, customerSpecific: false });
}

async function loadDocumentBundleItems(bundleId: string): Promise<void> {
  const target = document.querySelector<HTMLElement>('[data-document-bundle-items]');
  if (!target) return;
  if (!bundleId) {
    target.innerHTML = '<p class="admin-muted">Choose a bundle to view its documents.</p>';
    return;
  }
  const data = await api<{ items?: Array<Record<string, unknown>> }>(`/api/admin/documents?view=items&bundleId=${encodeURIComponent(bundleId)}`);
  renderTable(target, ['Order', 'Document', 'Version', 'Stage', 'Condition', 'Required', 'Actions'], (data.items ?? []).map((item, index, all) => [
    esc(item.sort_order),
    esc(item.title),
    esc(item.version_label ?? item.version),
    esc(titleCase(item.enforcement_stage)),
    esc([item.condition_key, item.condition_value].filter(Boolean).join(': ') || '—'),
    Number(item.required) ? 'Yes' : 'No',
    `<div class="admin-actions">${index > 0 ? `<button class="btn btn--ghost btn--small" type="button" data-admin-action="document-item-move" data-dir="up" data-id="${esc(item.template_id)}" data-bundle="${esc(bundleId)}" data-stage="${esc(item.enforcement_stage)}" data-required="${Number(item.required) ? '1' : '0'}">Up</button>` : ''}${index < all.length - 1 ? `<button class="btn btn--ghost btn--small" type="button" data-admin-action="document-item-move" data-dir="down" data-id="${esc(item.template_id)}" data-bundle="${esc(bundleId)}" data-stage="${esc(item.enforcement_stage)}" data-required="${Number(item.required) ? '1' : '0'}">Down</button>` : ''}<button class="btn btn--ghost btn--small" type="button" data-admin-action="document-item-remove" data-id="${esc(item.template_id)}" data-bundle="${esc(bundleId)}">Remove</button></div>`,
  ]), 'This bundle has no documents yet.');
}

interface SigningRequestSubject {
  customerId?: string | null;
  customerName?: string;
  companyName?: string;
  teamMemberId?: string | null;
  teamMemberName?: string;
  propertyId?: string | null;
  propertyLabel?: string;
  propertyAddress?: string;
}

interface SigningRequestCommercialLink {
  proposalId?: string;
  proposalNumber?: string;
  contractId?: string | null;
}

interface SigningRequestDetailCache {
  request: Record<string, unknown>;
  signatures: Array<Record<string, unknown>>;
  subject: SigningRequestSubject;
  commercial: SigningRequestCommercialLink | null;
  ownerEmail: { status: string; attempts: number; lastError: string } | null;
}

const signingRequestDetails = new Map<string, SigningRequestDetailCache>();

function signingRequestSnapshot(request: Record<string, unknown>): Array<Record<string, unknown>> {
  try {
    const parsed = JSON.parse(String(request.requirement_snapshot_json ?? '[]')) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is Record<string, unknown> =>
        Boolean(item && typeof item === 'object' && typeof (item as Record<string, unknown>).templateId === 'string'),
    );
  } catch {
    return [];
  }
}

function signingRequestErrorMarkup(id: string, message: string): string {
  return `<div class="admin-card"><div class="admin-detail-head"><div><h2 class="admin-section-title">Signing request unavailable</h2><p class="admin-muted">${esc(message)}</p></div><div class="admin-actions"><button class="btn btn--secondary btn--small" type="button" data-admin-action="document-request-open" data-id="${esc(id)}">Try again</button><button class="btn btn--ghost btn--small" type="button" data-admin-action="document-request-close">Close</button></div></div></div>`;
}

function signingRequestErrorMessage(error: unknown): string {
  const status = (error as { status?: number } | null)?.status;
  const code = error instanceof Error ? error.message : '';
  if (status === 401 || code === 'unauthenticated' || code === 'admin_session_expired') {
    return 'Your administrative session has expired. Sign in again, then reopen the signing request.';
  }
  if (status === 403 || code === 'forbidden') {
    return 'Your administrator role does not have access to this signing request. Ask the owner to review it or adjust your branch access.';
  }
  if (status === 404 || code === 'signing_request_not_found') {
    return 'That signing request genuinely was not found. It may have been removed, or the identifier is invalid. No records were changed.';
  }
  if (status === 503 || code === 'database_not_configured' || code === 'storage_unavailable') {
    return 'Signing requests are temporarily unavailable because a required service is not responding. Try again shortly; no records were changed.';
  }
  if (typeof status === 'number' && status >= 500) {
    return 'The server could not load this signing request. This is usually temporary. Try again or return to Signing Requests.';
  }
  if (code === 'signing_request_payload_invalid') {
    return 'The server returned an incomplete signing-request record. Try again; if it persists, open the request from Signing Requests or review the executed copy.';
  }
  return 'The signing request could not be loaded. This may be a temporary connection or server problem. Try again or return to Signing Requests.';
}

async function openSignedDocumentPreview(signatureId: string): Promise<void> {
  if (!signatureId) {
    setAppError('Choose a signed document before previewing it.');
    return;
  }
  setAppError();
  try {
    const data = await api<{
      signature?: Record<string, unknown>;
      request?: Record<string, unknown>;
      contentText?: string;
    }>(
      `/api/admin/documents?view=signature-document&signatureId=${encodeURIComponent(signatureId)}`,
    );
    const signature = data.signature ?? {};
    const request = data.request ?? {};
    const contentText = String(data.contentText ?? '').trim();
    if (!contentText) throw new Error('signed_document_content_unavailable');
    openPacketPreviewDialog({
      bundleName: `${String(signature.title || 'Signed document')} — executed signed copy`,
      bundleCode: String(request.packetName || 'Executed packet'),
      bundleVersion: 1,
      instructions: `Signed by ${String(signature.signerName || 'customer')} on ${dateTime(String(signature.signedAt ?? ''))}. Executed ${dateTime(String(request.executedAt ?? ''))}. SHA-256 ${String(signature.documentSha256 ?? '')}. This preview renders the immutable signed text; the original executed packet PDF remains unchanged.`,
      requirements: [
        {
          templateId: '',
          title: signature.title,
          version: signature.templateVersion,
          required: true,
          contentText,
        },
      ],
      historicalSnapshot: true,
      signedPdfUrl: `/api/admin/documents?view=executed&id=${encodeURIComponent(String(request.id ?? ''))}&disposition=attachment`,
    });
  } catch (error) {
    setAppError(friendly(error));
  }
}

async function openDocumentRequest(id: string): Promise<void> {
  if (currentView !== 'documents') await loadView('documents');
  showDocumentTab('requests');
  const target = document.querySelector<HTMLElement>('[data-document-request-detail]');
  if (!target) {
    setAppError(
      'The signed-document viewer could not be opened because the Documents & Agreements workspace did not load. Refresh and try again.',
    );
    return;
  }
  target.hidden = false;
  if (!id || !id.trim()) {
    target.innerHTML = signingRequestErrorMarkup('', 'The signing request identifier is invalid. Open the request from Signing Requests.');
    return;
  }
  target.innerHTML = '<div class="admin-card"><p class="admin-muted">Loading signing request…</p></div>';
  try {
    const data = await api<{
      request?: Record<string, unknown> | null;
      signatures?: Array<Record<string, unknown>>;
      audit?: Array<Record<string, unknown>>;
      subject?: SigningRequestSubject;
      commercial?: SigningRequestCommercialLink | null;
      ownerEmail?: { status: string; attempts: number; lastError: string } | null;
    }>(`/api/admin/documents?view=request&id=${encodeURIComponent(id)}`);
    const raw = data.request;
    if (!raw || typeof raw !== 'object') throw new Error('signing_request_payload_invalid');
    const request =
      raw.request && typeof raw.request === 'object'
        ? (raw.request as Record<string, unknown>)
        : raw;
    const signatures = (data.signatures ?? (raw.signatures as Array<Record<string, unknown>> | undefined) ?? []) as Array<Record<string, unknown>>;
    const auditRows = (data.audit ?? []) as Array<Record<string, unknown>>;
    const snapshot = signingRequestSnapshot(request);
    const subject = (data.subject ?? {}) as SigningRequestSubject;
    const commercial = data.commercial ?? null;
    const ownerEmail = data.ownerEmail ?? null;
    signingRequestDetails.set(id, { request, signatures, subject, commercial, ownerEmail });
    const awaiting = signatures.some((signature) => signature.status === 'awaiting_verification');
    const ownerEmailLabel = ownerEmail
      ? `${titleCase(ownerEmail.status)}${ownerEmail.attempts ? ` (${ownerEmail.attempts} attempt${ownerEmail.attempts === 1 ? '' : 's'})` : ''}${ownerEmail.lastError ? ` - ${ownerEmail.lastError}` : ''}`
      : request.executed_at
        ? 'Pending first attempt'
        : 'Not sent until fully executed';
    const subjectName =
      subject.customerName || subject.teamMemberName || String(request.signer_email ?? '') || 'Recipient';
    const subjectKind = request.subject_type === 'employee' ? 'Employee' : 'Customer';
    const status = String(request.status ?? '');
    const canManage = status === 'pending' || status === 'partially_signed';
    let pricingHtml = '';
    try {
      const pricing = JSON.parse(String(request.pricing_snapshot_json ?? '{}')) as Record<string, unknown>;
      if (Number.isFinite(Number(pricing.totalCents))) {
        const money = (value: unknown): string =>
          Number.isFinite(Number(value))
            ? `$${(Number(value) / 100).toFixed(2)}`
            : 'Not recorded';
        const lines = Array.isArray(pricing.lines)
          ? (pricing.lines as Array<Record<string, unknown>>)
              .map((line) => `${esc(line.label)}: ${money(line.amountCents)}`)
              .join(' · ')
          : '';
        const recurring = pricing.recurring && typeof pricing.recurring === 'object'
          ? (pricing.recurring as Record<string, unknown>)
          : null;
        const recurringText = recurring
          ? ` · Recurring ${money(recurring.perVisitCents)} per ${esc(String(recurring.frequency || 'visit'))} visit${Number(recurring.discountCents) > 0 ? ` (regular ${money(recurring.regularPerVisitCents)}, discount ${money(recurring.discountCents)})` : ''}`
          : '';
        pricingHtml = `<div class="admin-record"><p><strong>Signed price</strong> ${money(pricing.totalCents)} · Amount due now ${money(pricing.amountDueNowCents)}${Number(pricing.remainingBalanceCents) ? ` · Remaining ${money(pricing.remainingBalanceCents)}` : ''}${recurringText}</p>${pricing.propertyAddress ? `<p class="admin-muted">${esc(String(pricing.propertyAddress))}</p>` : ''}${lines ? `<p class="admin-muted">${lines}</p>` : ''}</div>`;
      }
    } catch {
      pricingHtml = '';
    }
    const signatureByTemplate = new Map(
      signatures.map((signature) => [String(signature.template_id ?? ''), signature]),
    );
    const agreementRows = snapshot.length
      ? snapshot.map((item) => {
          const signature = signatureByTemplate.get(String(item.templateId ?? ''));
          return { item, signature };
        })
      : signatures.map((signature) => ({
          item: {
            templateId: signature.template_id,
            title: signature.title,
            version: signature.template_version,
            required: true,
            contentText: signature.signed_content_text,
          } as Record<string, unknown>,
          signature,
        }));
    const agreementTable = agreementRows.length
      ? `<div class="admin-table-scroll"><table class="admin-table"><thead><tr><th>Document</th><th>Version</th><th>Requirement</th><th>Signer</th><th>Signature status</th><th>Signed</th><th>Evidence</th><th>Actions</th></tr></thead><tbody>${agreementRows
          .map(({ item, signature }) => {
            const label = Number(item.required) ? 'Required' : 'Optional';
            const conditional = item.conditionKey
              ? ` · Conditional: ${esc(String(item.conditionKey))} = ${esc(String(item.conditionValue ?? ''))}`
              : '';
            const signatureStatus = signature
              ? esc(titleCase(String(signature.status ?? '')))
              : status === 'void' || status === 'expired'
                ? 'Not signed'
                : 'Awaiting signature';
            const versionLabel = String(signature?.version_label || item.version || '');
            const evidence = signature?.document_sha256
              ? `<span title="${esc(String(signature.document_sha256))}">${esc(String(signature.document_sha256).slice(0, 12))}…</span>${signature.consent_version ? `<br /><span class="admin-muted">${esc(String(signature.consent_version))}</span>` : ''}${signature.verified_at ? `<br /><span class="admin-muted">Verified ${esc(dateTime(String(signature.verified_at)))}</span>` : ''}`
              : '-';
            return `<tr><td>${esc(String(item.title ?? 'Document'))}</td><td>${esc(versionLabel)}</td><td>${esc(label)}${conditional}</td><td>${signature ? `${esc(String(signature.signer_name ?? 'Signer'))}${signature.signer_email ? `<br /><span class="admin-muted">${esc(String(signature.signer_email))}</span>` : ''}` : '-'}</td><td><span class="admin-status">${signatureStatus}</span></td><td>${signature?.signed_at ? esc(dateTime(signature.signed_at)) : '-'}</td><td>${evidence}</td><td><div class="admin-actions">${signature?.id ? `<button class="btn btn--ghost btn--small" type="button" data-admin-action="document-signature-preview" data-id="${esc(signature.id)}">Preview signed document</button><a class="btn btn--ghost btn--small" href="/api/admin/documents?view=executed&id=${encodeURIComponent(id)}&disposition=attachment">Download signed PDF</a>` : ''}${signature?.status === 'awaiting_verification' ? `<button class="btn btn--ghost btn--small" type="button" data-admin-action="document-signature-verify" data-id="${esc(signature.id)}">Verify</button><button class="btn btn--ghost btn--small" type="button" data-admin-action="document-signature-reject" data-id="${esc(signature.id)}">Reject</button>` : ''}</div></td></tr>`;
          })
          .join('')}</tbody></table></div>`
      : '<p class="admin-muted">No included-agreement snapshot is stored for this request. The signature table below remains the authoritative evidence.</p>';
    const auditHistory = auditRows.length
      ? `<details class="admin-detail-toggle"><summary>Execution and signature audit trail (${auditRows.length})</summary><div class="admin-history">${auditRows
          .map((entry) => `<div class="admin-record"><p><strong>${esc(String(entry.action ?? 'audit'))}</strong> <span class="admin-muted">· ${esc(dateTime(String(entry.created_at ?? '')))}</span></p><p class="admin-muted">${esc(String(entry.entity_type ?? ''))}${entry.entity_id ? ` · ${esc(String(entry.entity_id))}` : ''} · ${Number(entry.success) === 0 ? 'failed' : 'recorded'}</p>${entry.detail_json ? `<p class="admin-muted">${esc(String(entry.detail_json).replace(/[{}"]/g, ' ').slice(0, 400))}</p>` : ''}</div>`)
          .join('')}</div></details>`
      : '<p class="admin-muted">No additional audit events are recorded for this request.</p>';
    target.innerHTML = `<div class="admin-card"><div class="admin-detail-head"><div><h2 class="admin-section-title">${esc(request.packet_name || request.bundle_code || 'Signing request')}</h2><p class="admin-muted">${esc(subjectKind)}: ${esc(subjectName)}${commercial?.proposalNumber ? ` · Proposal ${esc(commercial.proposalNumber)}` : ''}</p></div><div class="admin-actions">${snapshot.length ? `<button class="btn btn--primary btn--small" type="button" data-admin-action="document-request-preview" data-id="${esc(id)}">Preview included agreements</button>` : ''}${request.executed_at ? `<a class="btn btn--secondary btn--small" href="/api/admin/documents?view=executed&id=${encodeURIComponent(id)}&disposition=inline" target="_blank" rel="noopener">Preview executed PDF</a><a class="btn btn--ghost btn--small" href="/api/admin/documents?view=executed&id=${encodeURIComponent(id)}&disposition=attachment">Executed copy PDF</a>` : ''}${canManage ? `<button class="btn btn--ghost btn--small" type="button" data-admin-action="document-request-resend" data-id="${esc(id)}">Resend</button><button class="btn btn--danger btn--small" type="button" data-admin-action="document-request-revoke" data-id="${esc(id)}">Revoke</button>` : ''}${request.executed_at && ownerEmail?.status !== 'completed' ? `<button class="btn btn--secondary btn--small" type="button" data-admin-action="document-owner-email-retry" data-id="${esc(id)}">Retry owner email</button>` : ''}${awaiting ? `<button class="btn btn--secondary btn--small" type="button" data-admin-action="document-countersign" data-id="${esc(id)}">Countersign and verify</button>` : ''}${subject.customerId ? `<button class="btn btn--ghost btn--small" type="button" data-admin-action="customer-open" data-id="${esc(subject.customerId)}">Open customer</button>` : ''}${commercial?.proposalId ? `<button class="btn btn--ghost btn--small" type="button" data-admin-action="commercial-proposal-open" data-id="${esc(commercial.proposalId)}">Open proposal</button>` : ''}<button class="btn btn--ghost btn--small" type="button" data-admin-action="document-request-close">Close</button></div></div>
      <dl class="admin-definition"><dt>Status</dt><dd><span class="admin-status">${esc(titleCase(status))}</span></dd><dt>Subject</dt><dd>${esc(subjectKind)} - ${esc(subjectName)}</dd><dt>Bound signer</dt><dd>${esc(request.signer_email || 'not bound')}</dd><dt>Booking reference</dt><dd>${esc(request.booking_reference || '-')}</dd><dt>Property</dt><dd>${esc(subject.propertyAddress || subject.propertyLabel || '-')}</dd><dt>Packet version</dt><dd>${esc(String(request.bundle_code || '-'))} v${esc(String(request.bundle_version ?? '1'))}</dd><dt>Created</dt><dd>${esc(dateTime(request.created_at))}</dd><dt>Expires</dt><dd>${esc(request.token_expires_at ? dateTime(request.token_expires_at) : '-')}</dd><dt>Countersigned</dt><dd>${request.counter_signed_at ? `${esc(request.counter_signature_name)} · ${esc(dateTime(request.counter_signed_at))}` : 'Not countersigned'}</dd><dt>Executed</dt><dd>${request.executed_at ? `${esc(dateTime(request.executed_at))} · signed copy retained privately${request.executed_sha256 ? ` · SHA-256 ${esc(String(request.executed_sha256))}` : ''}` : 'Not available until fully signed'}</dd><dt>Owner email</dt><dd>${esc(ownerEmailLabel)}</dd></dl>${pricingHtml}
      <h3>Included agreements</h3>${agreementTable}
      <h3>Signature and execution audit record</h3>
      <p class="admin-muted">Original signed documents and signatures are immutable evidence. Opening a preview or downloading the executed PDF does not alter, regenerate or replace the signed record.</p>
      ${auditHistory}</div>`;
    target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (error) {
    target.innerHTML = signingRequestErrorMarkup(id, signingRequestErrorMessage(error));
    target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

function openSigningRequestPreview(id: string): void {
  const cached = signingRequestDetails.get(id);
  if (!cached) {
    void openDocumentRequest(id).then(() => {
      if (signingRequestDetails.has(id)) openSigningRequestPreview(id);
    });
    return;
  }
  const snapshot = signingRequestSnapshot(cached.request);
  if (snapshot.length === 0) {
    setAppError('This signing request has no stored agreement snapshot. The executed copy and signature records remain available.');
    return;
  }
  openPacketPreviewDialog({
    bundleName: cached.request.packet_name || cached.request.bundle_code || 'Signing request',
    bundleCode: cached.request.bundle_code ?? '',
    bundleVersion: cached.request.bundle_version ?? 1,
    instructions: cached.request.packet_instructions ?? '',
    approvedDocumentCount: snapshot.length,
    totalDocuments: snapshot.length,
    requiredDocuments: snapshot.filter((item) => Number(item.required) === 1).length,
    ready: true,
    missingVariables: [],
    contentProblems: [],
    requirements: snapshot,
    customerSpecific: true,
    historicalSnapshot: true,
  });
}

function storageBranch(): string {
  return document.querySelector<HTMLSelectElement>('[data-admin-storage-branch]')?.value ?? '';
}

function storageFormat(): string {
  return document.querySelector<HTMLSelectElement>('[data-admin-storage-format]')?.value ?? 'csv';
}

async function downloadStorageExport(exportKind: string): Promise<void> {
  const params = new URLSearchParams({ export: exportKind, format: storageFormat() });
  if (storageBranch()) params.set('branch', storageBranch());
  const path = `/api/admin/storage?${params.toString()}`;
  setAppError();
  try {
    let response = await fetch(path, { credentials: 'same-origin' });
    if (response.status === 403) {
      const data = (await response.clone().json().catch(() => ({}))) as { error?: string };
      if (data.error === 'mfa_step_up_required' && (await confirmStepUp())) {
        response = await fetch(path, { credentials: 'same-origin' });
      }
    }
    if (!response.ok) {
      const data = (await response.json().catch(() => ({}))) as { error?: string };
      throw new Error(data.error || `HTTP ${response.status}`);
    }
    const blob = await response.blob();
    const disposition = response.headers.get('Content-Disposition') ?? '';
    const match = /filename="([^"]+)"/i.exec(disposition);
    const filename = match?.[1] ?? `${exportKind}.${storageFormat()}`;
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    setSuccess(`Exported ${filename}.`);
  } catch (error) {
    setAppError(friendly(error));
  }
}

document.querySelector<HTMLElement>('[data-admin-view="storage"]')?.addEventListener('click', (event) => {
  const exportKind = (event.target as HTMLElement).closest<HTMLElement>('[data-admin-export]')?.dataset.adminExport;
  if (exportKind) void downloadStorageExport(exportKind);
});
async function loadStorage(): Promise<void> {
  const params = new URLSearchParams();
  if (storageBranch()) params.set('branch', storageBranch());
  const data = await api<{
    branch?: string;
    database?: { bytes?: number | null; counts?: Record<string, number | null> };
    storage?: { photos?: { configured?: boolean; sampledObjects?: number }; documents?: { configured?: boolean; sampledObjects?: number } };
    backup?: { recentRuns?: Array<Record<string, unknown>>; openIncidents?: Array<Record<string, unknown>> };
    retention?: { policies?: Array<Record<string, unknown>>; holds?: Array<Record<string, unknown>> };
    settings?: Array<Record<string, unknown>>;
    holdOptions?: Array<{ type?: string; id?: string; label?: string }>;
    note?: string;
  }>(`/api/admin/storage${params.toString() ? `?${params.toString()}` : ''}`);
  const kpis = document.querySelector<HTMLElement>('[data-admin-storage-kpis]');
  const counts = data.database?.counts ?? {};
  const latestBackup = (data.backup?.recentRuns ?? []).find((run) => run.status === 'success');
  const backupTime = latestBackup?.recorded_at ? new Date(String(latestBackup.recorded_at)).getTime() : Number.NaN;
  const backupAgeHours = Number.isFinite(backupTime) ? (Date.now() - backupTime) / 3_600_000 : Number.POSITIVE_INFINITY;
  const backupLabel = !latestBackup || !Number.isFinite(backupTime)
    ? 'No successful backup recorded'
    : backupAgeHours > 36
      ? 'Backup is stale'
      : 'Backup is current';
  if (kpis) {
    kpis.innerHTML = [
      ['Database size', data.database?.bytes ? `${(Number(data.database.bytes) / 1024 / 1024).toFixed(2)} MB` : 'Not reported'],
      ['Customers', counts.customers ?? 0],
      ['Appointments', counts.appointments ?? 0],
      ['Invoices', counts.invoices ?? 0],
      ['Document templates', counts.documents ?? 0],
      ['Backup health', backupLabel],
    ].map(([label, value]) => `<div class="admin-card admin-kpi"><p class="admin-kpi__label">${esc(label)}</p><p class="admin-kpi__value">${esc(value)}</p></div>`).join('');
  }
  const note = document.querySelector<HTMLElement>('[data-admin-storage-note]');
  if (note) note.textContent = 'Cloudflare storage totals are controlled in the Cloudflare dashboard. Counts here come from your live operations database.';
  let photoCount = 0;
  let protectedPhotos = 0;
  try {
    const photos = await api<{
      configured?: boolean;
      photos?: Array<Record<string, unknown>>;
      total?: number;
      truncated?: boolean;
      protectedCount?: number;
    }>('/api/admin/storage?view=photos');
    photoCount = Number(photos.total ?? 0);
    protectedPhotos = Number(photos.protectedCount ?? 0);
    const photoTarget = document.querySelector<HTMLElement>('[data-admin-photo-list]');
    if (photoTarget) {
      const records = photos.photos ?? [];
      if (!photos.configured) {
        photoTarget.innerHTML = '<p class="admin-muted">Customer photo storage is not connected in this environment.</p>';
      } else if (!records.length) {
        photoTarget.innerHTML = '<p class="admin-muted">No customer photos are stored.</p>';
      } else {
        photoTarget.innerHTML = `<p class="admin-muted">${photoCount} photo${photoCount === 1 ? '' : 's'} stored${protectedPhotos ? `, ${protectedPhotos} protected by a legal hold` : ''}${photos.truncated ? '. Showing the most recent 300.' : '.'}</p><div class="admin-table-scroll"><table class="admin-table"><thead><tr><th>Customer</th><th>Area</th><th>Received</th><th>Size</th><th>Status</th><th></th></tr></thead><tbody>${records.map((photo) => {
          const uploaded = photo.uploadedAt ? new Date(String(photo.uploadedAt)) : null;
          const older = uploaded ? Date.now() - uploaded.getTime() >= 30 * 86_400_000 : false;
          const status = photo.protected ? 'Protected by legal hold' : older ? 'Older than 30 days' : 'Within 30 days';
          const bytes = Number(photo.bytes ?? 0);
          return `<tr><td>${esc(photo.customer ?? 'Unlinked photo')}${photo.property ? `<br /><span class="admin-muted">${esc(photo.property)}</span>` : ''}</td><td>${esc(titleCase(photo.category))}</td><td>${uploaded ? esc(dateTime(uploaded.toISOString())) : 'Unknown'}</td><td>${bytes ? esc(`${(bytes / 1024 / 1024).toFixed(2)} MB`) : '-'}</td><td>${esc(status)}</td><td>${photo.protected ? '' : `<button class="btn btn--ghost btn--small" type="button" data-admin-action="photo-delete" data-key="${esc(photo.key)}" data-customer="${esc(photo.customer ?? '')}">Delete</button>`}</td></tr>`;
        }).join('')}</tbody></table></div>`;
      }
    }
  } catch {
    photoCount = 0;
    const photoTarget = document.querySelector<HTMLElement>('[data-admin-photo-list]');
    if (photoTarget) photoTarget.innerHTML = '<p class="admin-muted">Customer photos could not be read. Try Refresh.</p>';
  }
  const target = document.querySelector<HTMLElement>('[data-admin-storage-settings]');
  if (target) {
    const cleanup = (data.settings ?? []).find((row) => row.key === 'storage.photo_cleanup_last');
    if (cleanup) {
      try {
        const value = JSON.parse(String(cleanup.value_json ?? '{}')) as Record<string, unknown>;
        target.innerHTML = `<p class="admin-muted">Last photo check: ${esc(dateTime(value.at))}. ${Number(value.dryRun) ? 'Preview only' : `${Number(value.deleted ?? 0)} deleted`}${Number(value.protectedEligible ?? 0) ? `, ${Number(value.protectedEligible)} protected by a legal hold` : ''}.</p>`;
      } catch {
        target.innerHTML = '<p class="admin-muted">Cleanup history could not be read.</p>';
      }
    } else {
      target.innerHTML = '<p class="admin-muted">No photo cleanup has been recorded yet.</p>';
    }
  }
  const holdSelect = document.querySelector<HTMLSelectElement>('[data-admin-hold-options]');
  if (holdSelect) {
    const groups: Array<[string, string]> = [['customer', 'Customers'], ['property', 'Properties'], ['booking', 'Bookings']];
    holdSelect.innerHTML = '<option value="">Choose a customer, property or booking</option>' + groups.map(([type, label]) => {
      const options = (data.holdOptions ?? []).filter((option) => option.type === type && option.id);
      return options.length
        ? `<optgroup label="${esc(label)}">${options.map((option) => `<option value="${esc(type)}|${esc(option.id)}">${esc(option.label)}</option>`).join('')}</optgroup>`
        : '';
    }).join('');
  }
  const backupTarget = document.querySelector<HTMLElement>('[data-admin-storage-backup]');
  if (backupTarget) {
    const runs = data.backup?.recentRuns ?? [];
    const incidents = data.backup?.openIncidents ?? [];
    backupTarget.innerHTML = `<p class="admin-muted">${latestBackup ? `Last successful backup: ${esc(dateTime(latestBackup.recorded_at))}.` : 'No successful backup has been recorded. The scheduled encrypted backup has not run because its GitHub backup credentials are not configured.'} ${incidents.length ? `${incidents.length} open backup incident${incidents.length === 1 ? '' : 's'} need attention.` : ''}</p>` +
      (runs.length ? `<div class="admin-table-scroll"><table class="admin-table"><thead><tr><th>Run</th><th>Status</th><th>Summary</th><th>Recorded</th></tr></thead><tbody>${runs.map((run) => `<tr><td>${esc(run.run_key)}</td><td>${esc(titleCase(run.status))}</td><td>${esc(run.summary)}</td><td>${esc(dateTime(run.recorded_at))}</td></tr>`).join('')}</tbody></table></div>` : '<p class="admin-muted">No backup has been recorded.</p>') +
      (incidents.length ? `<h3 style="font-size:.95rem;margin-top:1rem;">Open incidents</h3><div class="admin-table-scroll"><table class="admin-table"><thead><tr><th>Incident</th><th>Status</th><th>Summary</th><th>Opened</th><th>Escalated</th></tr></thead><tbody>${incidents.map((incident) => `<tr><td>${esc(incident.incident_key)}</td><td>${esc(incident.status)}</td><td>${esc(incident.summary)}</td><td>${esc(dateTime(incident.opened_at))}</td><td>${esc(incident.escalation_sent_at ? dateTime(incident.escalation_sent_at) : 'No')}</td></tr>`).join('')}</tbody></table></div>` : '<p class="admin-muted">No open backup incidents.</p>');
  }
  const retentionTarget = document.querySelector<HTMLElement>('[data-admin-retention]');
  if (retentionTarget) {
    const policies = data.retention?.policies ?? [];
    const holds = data.retention?.holds ?? [];
    retentionTarget.innerHTML = `<h3 style="font-size:.95rem;">Retention policies</h3>`
      + (policies.length
        ? `<div class="admin-table-scroll"><table class="admin-table"><thead><tr><th>Record type</th><th>Retention</th><th>Automatic cleanup</th><th>Status</th><th>Approved</th></tr></thead><tbody>${policies.map((policy) => `<tr><td>${esc(titleCase(policy.record_type))}</td><td>${esc(policy.retention_months)} months</td><td>${Number(policy.automatic_cleanup) ? 'Review only' : 'No'}</td><td>${esc(titleCase(policy.status))}</td><td>${esc(dateTime(policy.approved_at))}</td></tr>`).join('')}</tbody></table></div>`
        : '<p class="admin-muted">No retention policies recorded.</p>')
      + `<h3 style="font-size:.95rem;margin-top:1rem;">Legal holds</h3>`
      + (holds.length
        ? `<div class="admin-table-scroll"><table class="admin-table"><thead><tr><th>Protected record</th><th>Reason</th><th>Status</th><th>Placed</th><th></th></tr></thead><tbody>${holds.map((hold) => {
          const match = (data.holdOptions ?? []).find((option) => option.type === hold.subject_type && option.id === hold.subject_id);
          const subject = match?.label ?? `${titleCase(hold.subject_type)} record`;
          return `<tr><td>${esc(subject)}</td><td>${esc(hold.reason)}</td><td>${esc(titleCase(hold.status))}</td><td>${esc(dateTime(hold.created_at))}</td><td>${hold.status === 'active' ? `<button class="btn btn--ghost btn--small" type="button" data-admin-action="release-legal-hold" data-id="${esc(hold.id)}">Release</button>` : ''}</td></tr>`;
        }).join('')}</tbody></table></div>`
        : '<p class="admin-muted">No legal holds recorded.</p>');
  }
  const status = document.querySelector<HTMLElement>('[data-admin-storage-status]');
  if (status) status.textContent = `Updated ${new Date().toLocaleString()}.${data.branch && data.branch !== 'all' ? ` Branch filter: ${data.branch}.` : ''}`;
  void loadBackupControl().catch(() => undefined);
}

interface BackupControlArchive {
  key: string;
  name: string;
  bytes: number;
  uploadedAt: string | null;
}

interface BackupControlJob {
  id: string;
  operation: string;
  status: string;
  source: string;
  scope: string;
  archiveKey: string;
  summary: string;
  error: string;
  requestedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  detail?: Record<string, unknown>;
}

interface BackupControlOverview {
  configured?: boolean;
  activeJob?: BackupControlJob | null;
  jobs?: BackupControlJob[];
  archives?: BackupControlArchive[];
  storage?: { configured?: boolean; archives?: BackupControlArchive[]; bytes?: number };
  schedule?: {
    enabled: boolean;
    cadence: string;
    utcHour: number;
    utcMinute: number;
    dayOfWeek: number;
    dayOfMonth: number;
    scope: string;
    retentionDaily: number;
    retentionWeekly: number;
    retentionMonthly: number;
  } | null;
}

let backupControlPoll: number | null = null;

function backupBytes(value: number | undefined | null): string {
  const bytes = Math.max(0, Number(value) || 0);
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

function backupOperationLabel(value: string): string {
  if (value === 'restore_test') return 'Isolated restore test';
  return titleCase(value.replaceAll('_', ' '));
}

function backupStatusClass(value: string): string {
  if (value === 'success') return 'admin-status admin-status--success';
  if (value === 'failure' || value === 'cancelled') return 'admin-status admin-status--danger';
  return 'admin-status';
}

function backupEvidence(job: BackupControlJob): string {
  const detail = job.detail ?? {};
  const databases = Array.isArray(detail.databases) ? detail.databases as Array<Record<string, unknown>> : [];
  const parts = [
    detail.r2Verified ? 'R2 verified' : '',
    detail.oneDriveVerified ? 'OneDrive verified' : '',
    detail.restorePassed ? 'Isolated restore passed' : '',
    databases.length
      ? `${databases.map((database) => `${Number(database.tables) || 0} tables`).join(', ')} integrity checked`
      : '',
  ].filter(Boolean);
  return parts.join(' · ');
}

function backupScheduleText(schedule: BackupControlOverview['schedule']): string {
  if (!schedule) return 'Not configured';
  if (!schedule.enabled) return 'Automatic backups off';
  const time = `${String(schedule.utcHour).padStart(2, '0')}:${String(schedule.utcMinute).padStart(2, '0')} UTC`;
  const cadence = schedule.cadence === 'weekly'
    ? `${['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][schedule.dayOfWeek] ?? 'Weekly'} weekly`
    : schedule.cadence === 'monthly'
      ? `Monthly on day ${schedule.dayOfMonth}`
      : 'Daily';
  return `${cadence} at ${time} (${schedule.scope === 'database' ? 'database only' : 'complete'})`;
}

function renderBackupControl(data: BackupControlOverview): void {
  const target = document.querySelector<HTMLElement>('[data-admin-backup-control]');
  if (!target) return;
  const config = target.querySelector<HTMLElement>('[data-admin-backup-config]');
  if (config) {
    config.innerHTML = data.configured
      ? '<p class="small text-muted">Control plane connected. Backups run in the background and continue if you close this page.</p>'
      : '<div class="admin-alert admin-alert--danger"><strong>Backup control is not fully configured.</strong><p>The admin screen cannot start a backup until the existing Worker, D1, R2 backup bucket and owner secrets are connected. No backup was started.</p></div>';
  }
  const jobs = Array.isArray(data.jobs) ? data.jobs : [];
  const lastSuccess = jobs.find((job) => job.status === 'success');
  const archives = Array.isArray(data.storage?.archives)
    ? data.storage!.archives!
    : Array.isArray(data.archives)
      ? data.archives
      : [];
  const kpis = target.querySelector<HTMLElement>('[data-admin-backup-kpis]');
  if (kpis) {
    kpis.innerHTML = [
      ['Schedule', backupScheduleText(data.schedule)],
      ['Last successful', lastSuccess ? dateTime(lastSuccess.finishedAt ?? lastSuccess.requestedAt) : 'None recorded'],
      ['Active job', data.activeJob ? `${backupOperationLabel(data.activeJob.operation)} - ${titleCase(data.activeJob.status)}` : 'None'],
      ['Encrypted archives', `${archives.length} - ${backupBytes(data.storage?.bytes)}`],
    ].map(([label, value]) => `<div class="admin-card admin-kpi"><p class="admin-kpi__label">${esc(label)}</p><p class="admin-kpi__value">${esc(value)}</p></div>`).join('');
  }
  const active = target.querySelector<HTMLElement>('[data-admin-backup-active]');
  if (active) {
    const job = data.activeJob;
    active.innerHTML = job
      ? `<div class="admin-record"><p><strong>${esc(backupOperationLabel(job.operation))}</strong> <span class="${backupStatusClass(job.status)}">${esc(titleCase(job.status))}</span></p>
          <p class="small text-muted">${esc(job.source === 'schedule' ? 'Automatic schedule' : 'Requested by owner')} · ${esc(dateTime(job.requestedAt))}</p>
          <p class="small text-muted">Closing this page does not stop the background job. Refreshing updates the recorded status.</p></div>`
      : '<p class="admin-muted">No backup or restore test is running.</p>';
  }
  const scheduleForm = target.querySelector<HTMLFormElement>('[data-backup-schedule-control]');
  if (scheduleForm && data.schedule) {
    (scheduleForm.elements.namedItem('enabled') as HTMLInputElement).checked = Boolean(data.schedule.enabled);
    (scheduleForm.elements.namedItem('cadence') as HTMLSelectElement).value = data.schedule.cadence;
    (scheduleForm.elements.namedItem('utcHour') as HTMLInputElement).value = String(data.schedule.utcHour);
    (scheduleForm.elements.namedItem('utcMinute') as HTMLInputElement).value = String(data.schedule.utcMinute);
    (scheduleForm.elements.namedItem('dayOfWeek') as HTMLSelectElement).value = String(data.schedule.dayOfWeek);
    (scheduleForm.elements.namedItem('dayOfMonth') as HTMLInputElement).value = String(data.schedule.dayOfMonth);
    (scheduleForm.elements.namedItem('scope') as HTMLSelectElement).value = data.schedule.scope;
    (scheduleForm.elements.namedItem('retentionDaily') as HTMLInputElement).value = String(data.schedule.retentionDaily);
    (scheduleForm.elements.namedItem('retentionWeekly') as HTMLInputElement).value = String(data.schedule.retentionWeekly);
    (scheduleForm.elements.namedItem('retentionMonthly') as HTMLInputElement).value = String(data.schedule.retentionMonthly);
  }
  const history = target.querySelector<HTMLElement>('[data-admin-backup-history]');
  if (history) {
    history.innerHTML = jobs.length
      ? `<div class="admin-table-scroll"><table class="admin-table"><thead><tr><th>Requested</th><th>Operation</th><th>Scope</th><th>Status</th><th>Summary</th><th>Finished</th></tr></thead><tbody>${jobs.map((job) => `<tr><td>${esc(dateTime(job.requestedAt))}</td><td>${esc(backupOperationLabel(job.operation))}${job.source === 'schedule' ? ' (auto)' : ''}</td><td>${esc(job.scope === 'database' ? 'Database' : 'Complete')}</td><td><span class="${backupStatusClass(job.status)}">${esc(titleCase(job.status))}</span>${job.error ? `<div class="small text-muted">${esc(job.error)}</div>` : ''}</td><td>${esc(job.summary || '—')}${backupEvidence(job) ? `<div class="small text-muted">${esc(backupEvidence(job))}</div>` : ''}</td><td>${esc(job.finishedAt ? dateTime(job.finishedAt) : '—')}</td></tr>`).join('')}</tbody></table></div>`
      : '<p class="admin-muted">No backup jobs recorded yet.</p>';
  }
  const archiveTarget = target.querySelector<HTMLElement>('[data-admin-backup-archives]');
  if (archiveTarget) {
    archiveTarget.innerHTML = archives.length
      ? `<div class="admin-table-scroll"><table class="admin-table"><thead><tr><th>Archive</th><th>Size</th><th>Uploaded</th><th>Actions</th></tr></thead><tbody>${archives.map((archive) => `<tr><td>${esc(archive.name)}</td><td>${esc(backupBytes(archive.bytes))}</td><td>${esc(archive.uploadedAt ? dateTime(archive.uploadedAt) : '—')}</td><td><div class="admin-actions"><button class="btn btn--ghost btn--small" type="button" data-admin-backup-action="download" data-key="${esc(archive.key)}">Download</button><button class="btn btn--ghost btn--small" type="button" data-admin-backup-action="verify" data-key="${esc(archive.key)}">Verify</button><button class="btn btn--ghost btn--small" type="button" data-admin-backup-action="restore" data-key="${esc(archive.key)}">Restore test</button></div></td></tr>`).join('')}</tbody></table></div>`
      : '<p class="admin-muted">No encrypted archives are listed. Configure the private backup bucket or start a backup.</p>';
  }
  if (backupControlPoll) {
    window.clearTimeout(backupControlPoll);
    backupControlPoll = null;
  }
  if (data.activeJob && (data.activeJob.status === 'queued' || data.activeJob.status === 'running')) {
    backupControlPoll = window.setTimeout(() => {
      const view = document.querySelector<HTMLElement>('[data-admin-view="storage"]');
      if (view && !view.hasAttribute('hidden')) void loadBackupControl().catch(() => undefined);
    }, 5000);
  }
}

async function loadBackupControl(): Promise<void> {
  const target = document.querySelector<HTMLElement>('[data-admin-backup-control]');
  if (!target) return;
  const status = target.querySelector<HTMLElement>('[data-admin-backup-status]');
  if (status) status.textContent = 'Checking backup status…';
  try {
    const data = await api<BackupControlOverview>('/api/admin/backup');
    renderBackupControl(data);
    if (status) status.textContent = `Backup controls checked ${new Date().toLocaleString()}.`;
  } catch (error) {
    if (status) status.textContent = friendly(error);
    const config = target.querySelector<HTMLElement>('[data-admin-backup-config]');
    if (config) config.innerHTML = '<p class="small text-muted">Backup control status could not be read. Existing backups and records are unchanged.</p>';
  }
}

async function startBackup(scope: 'complete' | 'database'): Promise<void> {
  const status = document.querySelector<HTMLElement>('[data-admin-backup-status]');
  const confirmed = await adminConfirm({
    title: scope === 'complete' ? 'Start a complete application backup?' : 'Start a database backup?',
    body: `<p>${scope === 'complete' ? 'The operations database and private application objects will be included.' : 'Only the operations database will be included.'} The encrypted archive is uploaded to the private backup bucket and OneDrive, then independently verified.</p><p>No customer email or payment is affected. The job continues if you close this page.</p>`,
    confirmLabel: 'Start backup',
  });
  if (!confirmed) return;
  if (status) status.textContent = 'Starting backup…';
  try {
    await api('/api/admin/backup', {
      method: 'POST',
      body: JSON.stringify({ action: 'start_backup', scope }),
    });
    if (status) status.textContent = 'Backup started. It will continue in the background.';
    await loadBackupControl();
  } catch (error) {
    if (status) status.textContent = friendly(error);
  }
}

async function archiveBackupAction(action: 'verify' | 'restore' | 'download', key: string): Promise<void> {
  const status = document.querySelector<HTMLElement>('[data-admin-backup-status]');
  if (!key) return;
  if (action === 'download') {
    try {
      const result = await api<{ ok?: boolean; url?: string; error?: string }>('/api/admin/backup', {
        method: 'POST',
        body: JSON.stringify({ action: 'download', archiveKey: key }),
      });
      if (!result.url) throw new Error(result.error || 'download_link_failed');
      const link = document.createElement('a');
      link.href = result.url;
      link.rel = 'noopener';
      link.download = key.split('/').pop() ?? 'backup.ssbk';
      document.body.append(link);
      link.click();
      link.remove();
      if (status) status.textContent = 'Encrypted download link opened. The link is short-lived.';
    } catch (error) {
      if (status) status.textContent = friendly(error);
    }
    return;
  }
  const confirmed = await adminConfirm({
    title: action === 'verify' ? 'Verify this encrypted archive?' : 'Run an isolated restore test?',
    body: action === 'verify'
      ? '<p>The background job downloads the encrypted archive from private R2, checks every file hash and verifies the embedded database. It does not touch production.</p>'
      : '<p>The background job downloads the encrypted archive, verifies it, restores it into an isolated temporary directory and checks the restored database. Production is never overwritten.</p>',
    confirmLabel: action === 'verify' ? 'Verify archive' : 'Start restore test',
    danger: action === 'restore',
  });
  if (!confirmed) return;
  if (status) status.textContent = action === 'verify' ? 'Starting verification…' : 'Starting isolated restore test…';
  try {
    await api('/api/admin/backup', {
      method: 'POST',
      body: JSON.stringify({ action: action === 'verify' ? 'verify_archive' : 'restore_test', archiveKey: key }),
    });
    if (status) status.textContent = 'Background job started.';
    await loadBackupControl();
  } catch (error) {
    if (status) status.textContent = friendly(error);
  }
}

async function storageCleanup(dryRun: boolean): Promise<void> {
  const status = document.querySelector<HTMLElement>('[data-admin-storage-status]');
  if (status) status.textContent = dryRun ? 'Checking photos older than 30 days...' : 'Deleting photos older than 30 days...';
  try {
    const result = await api<{ eligible?: number; protectedEligible?: number; deleted?: number; scanned?: number; dryRun?: boolean }>('/api/admin/storage', {
      method: 'POST',
      body: JSON.stringify({ action: 'photo_cleanup', days: 30, dryRun }),
    });
    if (status) {
      const protectedCount = result.protectedEligible ?? 0;
      status.textContent = dryRun
        ? `${result.eligible ?? 0} photo${result.eligible === 1 ? '' : 's'} older than 30 days; ${protectedCount} protected by a legal hold; nothing deleted.`
        : `${result.deleted ?? 0} photo${result.deleted === 1 ? '' : 's'} deleted; ${protectedCount} protected by a legal hold.`;
    }
    await loadStorage();
  } catch (error) {
    if (status) status.textContent = friendly(error);
  }
}

document.querySelector<HTMLElement>('[data-admin-view="storage"]')?.addEventListener('click', (event) => {
  const target = (event.target as HTMLElement).closest<HTMLElement>('[data-admin-action]');
  const action = target?.dataset.adminAction;
  if (action === 'storage-refresh') void loadStorage().catch((error) => setAppError(friendly(error)));
  if (action === 'storage-apply-branch') void loadStorage().catch((error) => setAppError(friendly(error)));
  if (action === 'photo-delete') {
    const key = target?.dataset.key ?? '';
    const customer = target?.dataset.customer || 'this cleaning';
    void adminConfirm({
      title: 'Delete this photo?',
      body: `<p>The photo for <strong>${esc(customer)}</strong> will be permanently removed. This cannot be undone.</p><p>Financial, legal, booking and agreement records are not affected.</p>`,
      confirmLabel: 'Delete photo permanently',
      danger: true,
    }).then(async (confirmed) => {
      if (!confirmed) return;
      const status = document.querySelector<HTMLElement>('[data-admin-storage-status]');
      if (status) status.textContent = 'Deleting photo...';
      try {
        await api('/api/admin/storage', { method: 'POST', body: JSON.stringify({ action: 'photo_delete', key }) });
        if (status) status.textContent = 'Photo deleted.';
        await loadStorage();
      } catch (error) {
        if (status) status.textContent = friendly(error);
      }
    });
  }
  if (action === 'release-legal-hold') {
    void adminConfirm({
      title: 'Release this legal hold?',
      body: '<p>The record remains preserved. Releasing the hold only allows normal retention and cleanup to apply again.</p>',
      confirmLabel: 'Release hold',
    }).then(async (confirmed) => {
      if (!confirmed) return;
      try {
        await api('/api/admin/storage', {
          method: 'POST',
          body: JSON.stringify({ action: 'release_legal_hold', holdId: target?.dataset.id ?? '' }),
        });
        await loadStorage();
      } catch (error) {
        setAppError(friendly(error));
      }
    });
  }
  if (action === 'storage-cleanup-preview') void storageCleanup(true);
  if (action === 'storage-cleanup-run') {
    void adminConfirm({
      title: 'Delete photos older than 30 days?',
      body: '<p>Only customer photos older than 30 days are removed. Photos protected by a legal hold are kept. Financial, legal, booking and agreement records are never touched.</p>',
      confirmLabel: 'Delete eligible photos',
      danger: true,
    }).then((confirmed) => {
      if (confirmed) void storageCleanup(false);
    });
  }
});

document.querySelector<HTMLElement>('[data-admin-view="storage"]')?.addEventListener('click', (event) => {
  const target = (event.target as HTMLElement).closest<HTMLElement>('[data-admin-backup-action]');
  const action = target?.dataset.adminBackupAction;
  if (!action) return;
  if (action === 'refresh') {
    void loadBackupControl().catch((error) => setAppError(friendly(error)));
    return;
  }
  if (action === 'start-complete') {
    void startBackup('complete');
    return;
  }
  if (action === 'start-database') {
    void startBackup('database');
    return;
  }
  const key = target?.dataset.key ?? '';
  if (action === 'download' || action === 'verify' || action === 'restore') {
    void archiveBackupAction(action, key);
  }
});

document.addEventListener('submit', (event) => {
  const form = event.target as HTMLFormElement;
  if (!form.matches('[data-backup-schedule-control]')) return;
  event.preventDefault();
  const data = new FormData(form);
  const status = document.querySelector<HTMLElement>('[data-admin-backup-schedule-status]');
  if (status) status.textContent = 'Saving backup schedule…';
  void api('/api/admin/backup', {
    method: 'POST',
    body: JSON.stringify({
      action: 'save_schedule',
      enabled: data.get('enabled') === 'on',
      cadence: data.get('cadence'),
      utcHour: data.get('utcHour'),
      utcMinute: data.get('utcMinute'),
      dayOfWeek: data.get('dayOfWeek'),
      dayOfMonth: data.get('dayOfMonth'),
      scope: data.get('scope'),
      retentionDaily: data.get('retentionDaily'),
      retentionWeekly: data.get('retentionWeekly'),
      retentionMonthly: data.get('retentionMonthly'),
    }),
  })
    .then(() => {
      if (status) status.textContent = 'Backup schedule saved.';
      return loadBackupControl();
    })
    .catch((error) => {
      if (status) status.textContent = friendly(error);
    });
});

document.addEventListener('submit', (event) => {
  const form = event.target as HTMLFormElement;
  if (!form.matches('[data-retention-policy], [data-legal-hold]')) return;
  event.preventDefault();
  const data = new FormData(form);
  const status = document.querySelector<HTMLElement>('[data-admin-retention-status]');
  const isPolicy = form.matches('[data-retention-policy]');
  const subjectChoice = String(data.get('subjectChoice') ?? '');
  const separator = subjectChoice.indexOf('|');
  const subjectType = separator > 0 ? subjectChoice.slice(0, separator) : '';
  const subjectId = separator > 0 ? subjectChoice.slice(separator + 1) : '';
  const body = isPolicy
    ? {
        action: 'save_retention_policy',
        recordType: data.get('recordType'),
        retentionMonths: data.get('retentionMonths'),
        status: data.get('status'),
        description: data.get('description'),
        automaticCleanup: data.get('automaticCleanup') === 'on',
      }
    : {
        action: 'create_legal_hold',
        subjectType,
        subjectId,
        reason: data.get('reason'),
      };
  if (status) status.textContent = 'Saving...';
  void api('/api/admin/storage', { method: 'POST', body: JSON.stringify(body) })
    .then(() => {
      if (status) status.textContent = isPolicy ? 'Retention policy saved.' : 'Legal hold recorded.';
      form.reset();
      return loadStorage();
    })
    .catch((error) => {
      if (status) status.textContent = friendly(error);
    });
});
async function loadPromotions(): Promise<void> {
  const target = document.querySelector<HTMLElement>('[data-admin-promotions]');
  if (!target) return;
  const data = await api<{
    promotions?: Array<Record<string, unknown>>;
    legacyPromotions?: Array<Record<string, unknown>>;
  }>('/api/admin/promotions');
  const promotions = [...(data.promotions ?? []), ...(data.legacyPromotions ?? [])];
  renderTable(target, ['Name', 'Code', 'Type', 'Discount', 'Scope', 'Services', 'Branches', 'Window', 'Booking / service deadline', 'Used', 'Status', 'Actions'], promotions.map((promotion) => [
    `<span>${esc(promotion.name)}</span>${promotion.source ? `<br /><span class="admin-muted">${esc(titleCase(promotion.source))}</span>` : ''}`,
    esc(promotion.code),
    esc(titleCase(promotion.kind)),
    promotion.kind === 'percent' ? `${esc(promotion.percent)}%` : money(promotion.valueCents),
    esc(titleCase(promotion.scope ?? 'cleaning')),
    esc((promotion.services as string[] | undefined)?.join(', ') || '-'),
    esc((promotion.branches as string[] | undefined)?.join(', ') || '-'),
    `${esc(dateTime(promotion.startsAt))} - ${esc(dateTime(promotion.expiresAt))}`,
    [
      promotion.bookingDeadlineAt ? `Booking: ${esc(dateTime(promotion.bookingDeadlineAt))}` : '',
      promotion.serviceDeadlineAt ? `Service: ${esc(dateTime(promotion.serviceDeadlineAt))}` : '',
    ].filter(Boolean).join(' · ') || '-',
    `${esc(promotion.redeemedCount ?? 0)} / ${promotion.maxRedemptions ? esc(promotion.maxRedemptions) : 'unlimited'}`,
    `<span class="admin-status">${esc(titleCase(promotion.displayStatus ?? promotion.status))}</span>`,
    promotion.editable === false
      ? `<span class="admin-muted">${esc(promotion.note ?? 'Managed in code')}</span>`
      : `<div class="admin-actions"><button class="btn btn--ghost btn--small" type="button" data-promotion-edit="${esc(promotion.id)}">Edit</button>${promotion.status === 'active' ? `<button class="btn btn--ghost btn--small" type="button" data-promotion-status="${esc(promotion.id)}" data-status="disabled">Deactivate</button>` : `<button class="btn btn--ghost btn--small" type="button" data-promotion-status="${esc(promotion.id)}" data-status="active">Activate</button>`}<button class="btn btn--ghost btn--small" type="button" data-promotion-duplicate="${esc(promotion.id)}">Duplicate</button></div>`,
  ]), 'No promotions yet. The Thanksgiving draft appears after migration 0032 is applied.');
  (window as unknown as { __ssPromotions?: Array<Record<string, unknown>> }).__ssPromotions = promotions;
}

function promotionForm(): HTMLFormElement | null {
  return document.querySelector<HTMLFormElement>('[data-promotion-form]');
}

function fillPromotionForm(promotion: Record<string, unknown>): void {
  const form = promotionForm();
  if (!form) return;
  const set = (name: string, value: unknown): void => {
    const field = form.elements.namedItem(name) as HTMLInputElement | HTMLSelectElement | null;
    if (field) field.value = value === null || value === undefined ? '' : String(value);
  };
  set('id', promotion.id);
  set('name', promotion.name);
  set('code', promotion.code);
  set('kind', promotion.kind);
  set('value', promotion.kind === 'fixed' ? Number(promotion.valueCents ?? 0) / 100 : '');
  set('percent', promotion.percent ?? '');
  set('minPurchase', Number(promotion.minPurchaseCents ?? 0) / 100);
  set('maxDiscount', Number(promotion.maxDiscountCents ?? 0) / 100);
  set('startsAt', promotion.startsAt ? String(promotion.startsAt).slice(0, 16) : '');
  set('expiresAt', promotion.expiresAt ? String(promotion.expiresAt).slice(0, 16) : '');
  set('bookingDeadlineAt', promotion.bookingDeadlineAt ? String(promotion.bookingDeadlineAt).slice(0, 16) : '');
  set('serviceDeadlineAt', promotion.serviceDeadlineAt ? String(promotion.serviceDeadlineAt).slice(0, 16) : '');
  set('maxRedemptions', promotion.maxRedemptions ?? 0);
  set('perCustomerLimit', promotion.perCustomerLimit ?? 1);
  set('status', promotion.status ?? 'draft');
  set('scope', promotion.scope ?? 'cleaning');
  for (const box of form.querySelectorAll<HTMLInputElement>('input[name="services"]')) {
    box.checked = Array.isArray(promotion.services) && promotion.services.includes(box.value);
  }
  for (const box of form.querySelectorAll<HTMLInputElement>('input[name="branches"]')) {
    box.checked = Array.isArray(promotion.branches) && promotion.branches.includes(box.value);
  }
  for (const [name, value] of [['newCustomersOnly', promotion.newCustomersOnly], ['recurringOnly', promotion.recurringOnly], ['firstVisitOnly', promotion.firstVisitOnly], ['combinable', promotion.combinable], ['supportiveStackable', promotion.supportiveStackable]] as Array<[string, unknown]>) {
    const box = form.elements.namedItem(name) as HTMLInputElement | null;
    if (box) box.checked = Boolean(value);
  }
  form.scrollIntoView({ block: 'center', behavior: 'smooth' });
}

document.querySelector<HTMLFormElement>('[data-promotion-form]')?.addEventListener('submit', (event) => {
  event.preventDefault();
  const form = event.currentTarget as HTMLFormElement;
  const data = new FormData(form);
  const status = document.querySelector<HTMLElement>('[data-promotion-status]');
  const services = [...form.querySelectorAll<HTMLInputElement>('input[name="services"]:checked')].map((box) => box.value);
  const branches = [...form.querySelectorAll<HTMLInputElement>('input[name="branches"]:checked')].map((box) => box.value);
  const iso = (value: FormDataEntryValue | null): string => {
    const raw = String(value ?? '').trim();
    if (!raw) return '';
    const parsed = new Date(raw);
    return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : '';
  };
  const payload = {
    action: data.get('id') ? 'update' : 'create',
    id: String(data.get('id') ?? ''),
    name: data.get('name'),
    code: data.get('code'),
    kind: data.get('kind'),
    valueCents: Math.round(Number(data.get('value') ?? 0) * 100),
    percent: Number(data.get('percent') ?? 0),
    services,
    branches,
    minPurchaseCents: Math.round(Number(data.get('minPurchase') ?? 0) * 100),
    maxDiscountCents: Math.round(Number(data.get('maxDiscount') ?? 0) * 100),
    startsAt: iso(data.get('startsAt')),
    expiresAt: iso(data.get('expiresAt')),
    bookingDeadlineAt: iso(data.get('bookingDeadlineAt')),
    serviceDeadlineAt: iso(data.get('serviceDeadlineAt')),
    maxRedemptions: Number(data.get('maxRedemptions') ?? 0),
    perCustomerLimit: Number(data.get('perCustomerLimit') ?? 1),
    status: data.get('status'),
    scope: data.get('scope'),
    newCustomersOnly: data.get('newCustomersOnly') === 'on',
    recurringOnly: data.get('recurringOnly') === 'on',
    firstVisitOnly: data.get('firstVisitOnly') === 'on',
    combinable: data.get('combinable') === 'on',
    supportiveStackable: data.get('supportiveStackable') === 'on',
  };
  if (status) status.textContent = 'Saving...';
  void api('/api/admin/promotions', { method: 'POST', body: JSON.stringify(payload) })
    .then(() => {
      if (status) status.textContent = 'Promotion saved. Drafts stay hidden from customers until activated.';
      form.reset();
      return loadPromotions();
    })
    .catch((error) => {
      if (status) status.textContent = friendly(error);
    });
});

document.querySelector<HTMLElement>('[data-admin-promotions]')?.addEventListener('click', (event) => {
  const target = (event.target as HTMLElement).closest<HTMLElement>('[data-promotion-edit], [data-promotion-status], [data-promotion-duplicate]');
  if (!target) return;
  const editId = target.dataset.promotionEdit;
  const statusId = target.dataset.promotionStatus;
  const duplicateId = target.dataset.promotionDuplicate;
  const promotions = (window as unknown as { __ssPromotions?: Array<Record<string, unknown>> }).__ssPromotions ?? [];
  if (editId) {
    const promotion = promotions.find((entry) => String(entry.id) === editId);
    if (promotion) fillPromotionForm(promotion);
    return;
  }
  if (duplicateId) {
    void api('/api/admin/promotions', { method: 'POST', body: JSON.stringify({ action: 'duplicate', id: duplicateId }) })
      .then(() => loadPromotions())
      .catch((error) => setAppError(friendly(error)));
    return;
  }
  if (statusId && target.dataset.status) {
    void api('/api/admin/promotions', { method: 'POST', body: JSON.stringify({ action: 'status', id: statusId, status: target.dataset.status }) })
      .then(() => loadPromotions())
      .catch((error) => setAppError(friendly(error)));
  }
});

document.querySelector<HTMLElement>('[data-promotion-reset]')?.addEventListener('click', () => {
  document.querySelector<HTMLFormElement>('[data-promotion-form]')?.reset();
});
window.addEventListener('ss-admin-navigate', (event) => {
  const detail = (event as CustomEvent<{ view?: string }>).detail;
  const view = detail?.view ?? '';
  if (!view) return;
  void loadView(view).catch((error) => setAppError(friendly(error)));
});

async function loadView(view: string, options: { fromHistory?: boolean } = {}): Promise<void> {
  const permission = navPermission[view];
  if (permission && !can(permission)) {
    setAppError('You do not have permission for that section.');
    return;
  }
  const previousView = currentView;
  currentView = view;
  if (!suppressViewHistory) syncViewUrl(view, previousView === view ? 'replace' : 'push');
  applyContextNav(view);
  if (view !== 'customers') {
    openCustomerId = '';
    activeCustomer360 = null;
    customer360State = null;
  }
  for (const button of navButtons) {
    if (button.dataset.adminNav === view) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  for (const button of primaryButtons) {
    const active = (primaryGroups[button.dataset.adminPrimary ?? ''] ?? []).includes(view);
    if (active) {
      button.setAttribute('aria-current', 'page');
      if (sidebar) sidebar.dataset.activePrimary = button.dataset.adminPrimary ?? '';
    } else button.removeAttribute('aria-current');
  }
  for (const section of views) section.hidden = section.dataset.adminView !== view;
  if (titleEl) titleEl.textContent = viewMeta[view]?.[0] ?? 'Operations';
  if (subEl) subEl.textContent = viewMeta[view]?.[1] ?? '';
  if (!options.fromHistory) setAppError();
  try {
    if (view === 'overview') await loadOverview();
    if (view === 'calendar') await loadCalendar();
    if (view === 'leads') {
      await Promise.all([
        loadLeads(),
        loadPipeline().catch(() => undefined),
        loadSalesTasks().catch(() => undefined),
      ]);
    }
    if (view === 'customers') await loadCustomers();
    if (view === 'restrictions') await loadRestrictions();
    if (view === 'commercial') await loadCommercial();
    if (view === 'employees') await loadEmployees();
    if (view === 'new-booking') await loadManualBooking();
    if (view === 'quick-estimate') await loadQuickEstimate();
    if (view === 'recurring') await loadRecurring();
    if (view === 'dispatch') await loadDispatch();
    if (view === 'jobs') await loadJobs();
    if (view === 'careers') await loadCareers();
    if (view === 'address-reviews') await loadAddressReviews();
    if (view === 'communications') await loadCommunications();
    if (view === 'documents') await loadDocuments();
    if (view === 'timekeeping') await loadTimekeeping();
    if (view === 'finance') await loadFinance();
    if (view === 'gift') await loadGifts();
    if (view === 'reports') await loadReports();
    if (view === 'storage') await loadStorage();
    if (view === 'promotions') await loadPromotions();
    if (view === 'reviews') await loadReviews();
    if (view === 'pricing') await loadPricingView();
    if (view === 'branches') await loadBranchView();
    if (view === 'settings') await loadSettings();
  } catch (error) {
    setAppError(friendly(error));
  }
  decorateResponsiveTables();
  if (window.matchMedia('(max-width: 48rem)').matches) setMobileMenu(false);
}

async function action(path: string, body: Record<string, unknown>): Promise<void> {
  setAppError();
  try {
    await api(path, { method: 'POST', body: JSON.stringify(body) });
    await loadView(currentView);
  } catch (error) {
    setAppError(friendly(error));
  }
}

setupForm?.addEventListener('submit', async (event) => {
  event.preventDefault();
  setError();
  const data = new FormData(setupForm);
  try {
    const result = await api<{ actor?: AdminActor; csrf?: string }>('/api/admin/auth', {
      method: 'POST',
      body: JSON.stringify({ action: 'setup', setupCode: data.get('setupCode'), name: data.get('name'), email: data.get('email'), password: data.get('password') }),
    });
    applySession(result);
  } catch (error) { setError(friendly(error)); }
});

loginForm?.addEventListener('submit', async (event) => {
  event.preventDefault();
  setError();
  const data = new FormData(loginForm);
  try {
    const result = await api<{ actor?: AdminActor; csrf?: string; mfaRequired?: boolean; challengeToken?: string; mfaMethod?: string; resendAfterSeconds?: number }>('/api/admin/auth', {
      method: 'POST',
      body: JSON.stringify({ action: 'login', email: data.get('email'), password: data.get('password') }),
    });
    if (result.mfaRequired && result.challengeToken) {
      mfaChallenge = result.challengeToken;
      mfaMethod = result.mfaMethod === 'email' ? 'email' : 'totp';
      mfaResendAt = Date.now() + (result.resendAfterSeconds ?? 60) * 1000;
      showGate('mfa');
      return;
    }
    applySession(result);
  } catch (error) { setError(friendly(error)); }
});

mfaForm?.addEventListener('submit', async (event) => {
  event.preventDefault();
  setError();
  const data = new FormData(mfaForm);
  try {
    const result = await api<{ actor?: AdminActor; csrf?: string }>('/api/admin/auth', {
      method: 'POST',
      body: JSON.stringify({ action: 'mfa_verify', challengeToken: mfaChallenge, code: data.get('code'), recoveryCode: data.get('recoveryCode') }),
    });
    applySession(result);
    mfaChallenge = '';
    mfaMethod = 'totp';
  } catch (error) { setError(friendly(error)); }
});

document.querySelector<HTMLButtonElement>('[data-admin-mfa-resend]')?.addEventListener('click', () => {
  if (!mfaChallenge || mfaMethod !== 'email' || Date.now() < mfaResendAt) return;
  if (mfaGateStatus) mfaGateStatus.textContent = 'Sending a new code…';
  void api<{ expiresAt?: string; resendAfterSeconds?: number }>('/api/admin/auth', {
    method: 'POST',
    body: JSON.stringify({ action: 'mfa_resend', challengeToken: mfaChallenge }),
  })
    .then((result) => {
      mfaResendAt = Date.now() + (result.resendAfterSeconds ?? 60) * 1000;
      if (mfaGateStatus) mfaGateStatus.textContent = 'A new six-digit code was sent to the account email.';
      configureMfaGate();
    })
    .catch((error) => {
      if (mfaGateStatus) mfaGateStatus.textContent = friendly(error);
    });
});

document.querySelector<HTMLButtonElement>('[data-admin-mfa-cancel]')?.addEventListener('click', () => {
  mfaChallenge = '';
  mfaMethod = 'totp';
  mfaResendAt = 0;
  showGate('login');
});

function passwordConfirmationIssue(form: HTMLFormElement, passwordField: string): string {
  const data = new FormData(form);
  const password = String(data.get(passwordField) ?? '');
  const confirmation = String(data.get('confirmPassword') ?? '');
  const problem = passwordConfirmationProblem(password, confirmation);
  return problem ? passwordConfirmationMessage(problem) : '';
}

document.querySelector<HTMLButtonElement>('[data-admin-forgot]')?.addEventListener('click', () => {
  setError();
  setSuccess();
  setStatusMessage(forgotStatus);
  const emailInput = forgotForm?.querySelector<HTMLInputElement>('input[name="email"]');
  if (emailInput && !emailInput.value) {
    const loginEmail = loginForm?.querySelector<HTMLInputElement>('input[name="email"]');
    if (loginEmail?.value) emailInput.value = loginEmail.value;
  }
  showGate('forgot');
  emailInput?.focus();
});

for (const button of document.querySelectorAll<HTMLButtonElement>('[data-admin-back-to-login]')) {
  button.addEventListener('click', () => {
    setError();
    setSuccess();
    showGate('login');
  });
}

forgotForm?.addEventListener('submit', async (event) => {
  event.preventDefault();
  setError();
  const data = new FormData(forgotForm);
  const submit = forgotForm.querySelector<HTMLButtonElement>('button[type="submit"]');
  setStatusMessage(forgotStatus, 'Sending…');
  if (submit) submit.disabled = true;
  try {
    const result = await api<{ message?: string }>('/api/admin/auth', {
      method: 'POST',
      body: JSON.stringify({ action: 'request_reset', email: data.get('email') }),
    });
    const message =
      result.message ??
      'If that email belongs to an active administrator account, a single-use reset link is on its way.';
    setStatusMessage(forgotStatus, `${message} The link expires in 30 minutes.`);
    forgotForm.reset();
  } catch (error) {
    setStatusMessage(forgotStatus, '');
    setError(friendly(error));
  } finally {
    if (submit) submit.disabled = false;
  }
});

inviteForm?.addEventListener('submit', async (event) => {
  event.preventDefault();
  setError();
  const issue = passwordConfirmationIssue(inviteForm, 'password');
  if (issue) return setError(issue);
  const data = new FormData(inviteForm);
  try {
    const result = await api<{ actor?: AdminActor; csrf?: string }>('/api/admin/auth', {
      method: 'POST',
      body: JSON.stringify({ action: 'accept_invite', token: inviteToken, name: data.get('name'), password: data.get('password') }),
    });
    inviteToken = '';
    applySession(result);
  } catch (error) { setError(friendly(error)); }
});

resetForm?.addEventListener('submit', async (event) => {
  event.preventDefault();
  setError();
  setStatusMessage(resetStatus);
  const issue = passwordConfirmationIssue(resetForm, 'password');
  if (issue) return setError(issue);
  if (!resetToken) {
    return setError('This reset link is invalid or has expired. Request a new one below.');
  }
  const data = new FormData(resetForm);
  try {
    await api('/api/admin/auth', {
      method: 'POST',
      body: JSON.stringify({ action: 'reset_password', token: resetToken, password: data.get('password') }),
    });
    resetToken = '';
    resetForm.reset();
    showGate('login');
    setSuccess('Password updated. Sign in with your new password.');
  } catch (error) {
    setError(friendly(error));
    if (error instanceof Error && error.message === 'reset_invalid') {
      resetToken = '';
      setStatusMessage(
        resetStatus,
        'This link no longer works. Use Forgot Password? to request a fresh single-use link.',
      );
    }
  }
});

passwordChangeForm?.addEventListener('submit', async (event) => {
  event.preventDefault();
  setAppError();
  const status = document.querySelector<HTMLElement>('[data-admin-password-change-status]');
  setStatusMessage(status);
  const issue = passwordConfirmationIssue(passwordChangeForm, 'newPassword');
  if (issue) return setStatusMessage(status, issue);
  const data = new FormData(passwordChangeForm);
  try {
    await api('/api/admin/accounts', {
      method: 'POST',
      body: JSON.stringify({
        action: 'change_password',
        currentPassword: data.get('currentPassword'),
        newPassword: data.get('newPassword'),
      }),
    });
    passwordChangeForm.reset();
    setStatusMessage(status, 'Password updated. Your other sessions were signed out.');
  } catch (error) {
    setStatusMessage(status, friendly(error));
  }
});

for (const input of document.querySelectorAll<HTMLInputElement>('[data-admin-password-new]')) {
  input.addEventListener('input', () => {
    const problem = passwordProblem(input.value);
    input.setCustomValidity(problem && input.value.length > 0 ? passwordPolicyMessage(problem) : '');
  });
  input.addEventListener('blur', () => {
    const problem = passwordProblem(input.value);
    input.setCustomValidity(problem ? passwordPolicyMessage(problem) : '');
  });
}

for (const input of document.querySelectorAll<HTMLInputElement>('[data-admin-password-confirm]')) {
  input.addEventListener('input', () => {
    const form = input.form;
    const passwordField = form?.querySelector<HTMLInputElement>('input[name="password"], input[name="newPassword"]');
    const mismatch = Boolean(passwordField?.value) && input.value !== passwordField?.value;
    input.setCustomValidity(mismatch ? passwordConfirmationMessage('password_mismatch') : '');
  });
}

document.querySelector<HTMLButtonElement>('[data-admin-logout]')?.addEventListener('click', async () => {
  try { await api('/api/admin/auth', { method: 'POST', body: JSON.stringify({ action: 'logout' }) }); }
  finally { csrf = ''; actor = null; setSuccess(); showGate('login'); }
});

for (const button of navButtons) button.addEventListener('click', () => {
  setMobileMenu(false);
  void loadView(button.dataset.adminNav ?? 'overview');
});
window.addEventListener('popstate', () => {
  if (!actor) return;
  const requested = viewFromLocation() || 'overview';
  if (navPermission[requested] && !can(navPermission[requested])) return;
  const location =
    requested === 'customers'
      ? customerFromLocation()
      : { customerId: '', tab: 'overview' as Customer360TabId };
  suppressViewHistory = true;
  preserveCustomerLocation = Boolean(location.customerId);
  if (requested === 'customers') initCustomerDirectoryFromLocation();
  void loadView(requested, { fromHistory: true })
    .then(async () => {
      if (requested === 'customers' && location.customerId) {
        await openCustomer(location.customerId, location.tab, { history: 'none' });
      }
    })
    .catch((error) => setAppError(friendly(error)))
    .finally(() => {
      suppressViewHistory = false;
      preserveCustomerLocation = false;
    });
});
for (const button of primaryButtons) button.addEventListener('click', () => {
  setMobileMenu(false);
  const group = primaryGroups[button.dataset.adminPrimary ?? ''] ?? [];
  const target =
    group.find((view) => {
      const child = navButtons.find((item) => item.dataset.adminNav === view);
      return Boolean(child && !child.hidden);
    }) ?? group[0];
  if (target) void loadView(target);
});
document.querySelector<HTMLButtonElement>('[data-admin-sidebar-collapse]')?.addEventListener('click', (event) => {
  const shell = document.querySelector<HTMLElement>('.admin-shell');
  const collapseButton = event.currentTarget as HTMLButtonElement;
  const collapsed = !shell?.classList.contains('is-collapsed');
  shell?.classList.toggle('is-collapsed', collapsed);
  try {
    window.localStorage.setItem('ss_admin_sidebar_collapsed', collapsed ? '1' : '0');
  } catch {}
  collapseButton.setAttribute('aria-pressed', String(collapsed));
  collapseButton.textContent = collapsed ? 'Expand menu' : 'Collapse menu';
});

document.querySelector<HTMLElement>('[data-admin-demo-launch]')?.addEventListener('click', () => {
  void api<{ url?: string }>('/api/admin/demo', { method: 'POST', body: '{}' })
    .then((result) => {
      if (!result.url) throw new Error('demo_session_failed');
      window.open(result.url, '_blank', 'noopener');
    })
    .catch((error) => setAppError(friendly(error)));
});
menuToggle?.addEventListener('click', () => setMobileMenu(!mobileMenuOpen));
mobileBackdrop?.addEventListener('click', () => setMobileMenu(false));
bell?.addEventListener('click', () => toggleNotificationPanel());
document.querySelector<HTMLButtonElement>('[data-admin-notification-close]')?.addEventListener('click', () => closeNotificationPanel());
document.querySelector<HTMLButtonElement>('[data-admin-notification-mark-all]')?.addEventListener('click', () => {
  void markAllNotificationsRead();
});
document.addEventListener('click', (event) => {
  const target = event.target as HTMLElement;
  const open = target.closest<HTMLElement>('[data-admin-notification-open]');
  if (open) {
    void openNotification(Number(open.dataset.adminNotificationOpen ?? 0));
    return;
  }
  const read = target.closest<HTMLElement>('[data-admin-notification-read]');
  if (read) {
    void markNotificationRead(Number(read.dataset.adminNotificationRead ?? 0));
    return;
  }
  if (notificationPanel && !notificationPanel.hidden && !target.closest('.admin-notification')) {
    closeNotificationPanel();
  }
});
document.addEventListener('keydown', (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    globalSearchInput?.focus();
    globalSearchInput?.select();
    return;
  }
  if (event.key === 'Escape') {
    closeNotificationPanel();
    setMobileMenu(false);
    closeSearchResults();
    closeCreateMenu();
  }
});
for (const button of document.querySelectorAll<HTMLButtonElement>('[data-job-view]')) {
  button.addEventListener('click', () => {
    jobView = button.dataset.jobView ?? 'upcoming';
    renderJobs();
  });
}
const mobileQuery = window.matchMedia('(max-width: 48rem)');
mobileQuery.addEventListener('change', () => {
  if (weekAppointments.length) renderCalendarBoard(weekAppointments);
});

manualField<HTMLSelectElement>('customerId')?.addEventListener('change', (event) => {
  const customerId = (event.target as HTMLSelectElement).value;
  void loadManualContext(customerId).catch((error) => setAppError(friendly(error)));
  void loadManualAgreements(customerId);
  syncManualAppointmentMode();
});
document.querySelector<HTMLInputElement>('[data-manual-customer-search]')?.addEventListener('input', (event) => {
  const term = (event.target as HTMLInputElement).value.trim().toLowerCase();
  const select = manualField<HTMLSelectElement>('customerId');
  if (!select) return;
  let visible = 0;
  for (const option of select.options) {
    if (!option.value) continue;
    const match = !term || option.text.toLowerCase().includes(term);
    option.hidden = !match;
    option.disabled = !match;
    if (match) visible += 1;
  }
  if (term && visible === 0) {
    select.insertAdjacentHTML('beforeend', '<option value="" disabled data-manual-no-match>No active customers match this filter — create one below</option>');
  } else {
    select.querySelector('[data-manual-no-match]')?.remove();
  }
});
document.querySelector<HTMLInputElement>('[data-manual-customer-search]')?.addEventListener('search', (event) => {
  if ((event.target as HTMLInputElement).value === '') {
    document.querySelector('[data-manual-no-match]')?.remove();
    for (const option of manualField<HTMLSelectElement>('customerId')?.options ?? []) {
      option.hidden = false;
      option.disabled = false;
    }
  }
});
manualField<HTMLSelectElement>('propertyId')?.addEventListener('change', () => applyManualProperty());
manualField<HTMLSelectElement>('engine')?.addEventListener('change', () => syncManualEngine());
manualField<HTMLSelectElement>('appointmentType')?.addEventListener('change', () => syncManualAppointmentMode());
manualField<HTMLSelectElement>('pricingMethod')?.addEventListener('change', () => syncManualPricingFields());
manualField<HTMLSelectElement>('discountType')?.addEventListener('change', () => syncManualPricingFields());
for (const name of ['customPrice', 'discountValue']) {
  manualField<HTMLInputElement>(name)?.addEventListener('input', () => updateManualPricingSummary());
}
for (const name of ['date', 'crewSize']) {
  manualField<HTMLInputElement | HTMLSelectElement>(name)?.addEventListener('change', () => {
    manualAvailabilityResult = null;
    renderManualSlots();
  });
}

document.querySelector<HTMLFormElement>('[data-admin-gift-filter]')?.addEventListener('submit', (event) => {
  event.preventDefault();
  const data = new FormData(event.currentTarget as HTMLFormElement);
  void loadGifts(String(data.get('q') ?? ''), String(data.get('status') ?? ''));
});

document.querySelector<HTMLFormElement>('[data-admin-customer-search]')?.addEventListener('submit', (event) => {
  event.preventDefault();
  const data = new FormData(event.currentTarget as HTMLFormElement);
  customerPage.q = String(data.get('q') ?? '');
  customerPage.status = String(data.get('status') ?? 'active');
  customerPage.segment = String(data.get('segment') ?? '');
  customerPage.sort = String(data.get('sort') ?? 'created_at');
  customerPage.limit = Number(data.get('pageSize') ?? 25) || 25;
  customerPage.offset = 0;
  void loadCustomers().catch((error) => setAppError(friendly(error)));
});

document.querySelector<HTMLSelectElement>('[data-admin-checkout-filter]')?.addEventListener('change', (event) => {
  checkoutSessionFilter = (event.target as HTMLSelectElement).value;
  renderCheckoutSessions();
});

document.querySelector<HTMLFormElement>('[data-admin-finance-filter]')?.addEventListener('submit', (event) => {
  event.preventDefault();
  const data = new FormData(event.currentTarget as HTMLFormElement);
  financePage.status = String(data.get('status') ?? '');
  financePage.q = String(data.get('q') ?? '');
  financePage.sort = String(data.get('sort') ?? 'created_at');
  financePage.limit = Number(data.get('pageSize') ?? 25) || 25;
  financePage.offset = 0;
  void loadFinance().catch((error) => setAppError(friendly(error)));
});

document.querySelector<HTMLElement>('[data-review-refresh]')?.addEventListener('click', () => {
  void loadReviews().catch((error) => setAppError(friendly(error)));
});
function setReviewStatus(message: string): void {
  const status = document.querySelector<HTMLElement>('[data-review-status-message]');
  if (status) status.textContent = message;
}

async function openReviewPreview(appointmentId: string): Promise<void> {
  const result = await api<{ subject: string; html: string; recipient?: string }>(
    `/api/admin/reviews?view=preview&appointmentId=${encodeURIComponent(appointmentId)}`,
  );
  const preview = window.open('', '_blank');
  if (!preview) {
    setReviewStatus('The preview window was blocked. Allow pop-ups and try again.');
    return;
  }
  const banner = `<div style="font-family:Arial,sans-serif;background:#f4e9de;color:#5f2d35;padding:10px 16px;text-align:center;font-size:13px;">Preview only · recipient ${esc(result.recipient || 'no email on file')} · subject: ${esc(result.subject)}</div>`;
  preview.document.open();
  preview.document.write(`${banner}${result.html}`);
  preview.document.close();
}

async function sendReviewInvitation(appointmentId: string): Promise<void> {
  const row = reviewEligibleRows.find((entry) => String(entry.id) === appointmentId);
  if (!row) return;
  const customer = [row.first_name, row.last_name].filter(Boolean).join(' ') || 'Customer';
  const recipient = String(row.customer_email ?? '');
  const confirmed = await adminConfirm({
    title: 'Send this review invitation?',
    body: `<p><strong>${esc(customer)}</strong> at ${esc(recipient || 'no email on file')}</p><p>${esc(reviewServiceLabel(row))} · completed ${esc(dateTime(row.start_at, row.branch_id))}</p><p>${esc([row.line1, row.city].filter(Boolean).join(', ') || 'Property not linked')} · ${esc(row.branch_name || row.branch_id || '')}</p><p>The customer will receive a separate thank-you email with the official Pensacola Google review link. This is a real customer email. Use Preview first if you want to read the exact wording.</p><p>Automation does not need to be enabled for this owner-authorized send.</p>`,
    confirmLabel: 'Send review invitation',
  });
  if (!confirmed) return;
  setReviewStatus('Creating and sending the review invitation...');
  try {
    const queued = await api<{ id?: string; reason?: string }>('/api/admin/reviews', {
      method: 'POST',
      body: JSON.stringify({ action: 'queue', appointmentId }),
    });
    if (!queued.id) throw new Error(queued.reason || 'review_request_required');
    await api('/api/admin/reviews', {
      method: 'POST',
      body: JSON.stringify({ action: 'send', id: queued.id }),
    });
    setReviewStatus(`The email provider accepted the review invitation for ${recipient}. Confirm it arrived in the customer inbox.`);
    await Promise.all([loadReviews(), loadReviewEligible()]);
  } catch (error) {
    setReviewStatus(friendly(error));
    await Promise.all([loadReviews(), loadReviewEligible()]).catch(() => undefined);
  }
}

document.querySelector<HTMLElement>('[data-review-eligible-list]')?.addEventListener('click', (event) => {
  const preview = (event.target as HTMLElement).closest<HTMLElement>('[data-review-preview-id]');
  if (preview) {
    void openReviewPreview(preview.dataset.reviewPreviewId ?? '').catch((error) => setReviewStatus(friendly(error)));
    return;
  }
  const button = (event.target as HTMLElement).closest<HTMLElement>('[data-review-send-id]');
  if (!button) return;
  void sendReviewInvitation(button.dataset.reviewSendId ?? '');
});

let reviewSearchTimer: number | undefined;
document.querySelector<HTMLInputElement>('[data-review-search]')?.addEventListener('input', () => {
  window.clearTimeout(reviewSearchTimer);
  reviewSearchTimer = window.setTimeout(() => {
    void loadReviewEligible().catch((error) => setReviewStatus(friendly(error)));
  }, 250);
});
document.querySelector<HTMLSelectElement>('[data-review-eligible-filter]')?.addEventListener('change', () => renderReviewEligible());
document.querySelector<HTMLSelectElement>('[data-review-branch]')?.addEventListener('change', () => {
  void loadReviews().catch((error) => setAppError(friendly(error)));
});
document.querySelector<HTMLSelectElement>('[data-review-status]')?.addEventListener('change', () => {
  void loadReviews().catch((error) => setAppError(friendly(error)));
});

document.querySelector<HTMLElement>('[data-admin-review-list]')?.addEventListener('click', (event) => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-review-action]');
  if (!button) return;
  const id = button.dataset.id ?? '';
  const action = button.dataset.reviewAction;
  if (!id) return;
  if (action === 'cancel') {
    void adminConfirm({
      title: 'Cancel this review invitation?',
      body: '<p>The request will be cancelled. No review email will be sent.</p>',
      confirmLabel: 'Cancel invitation',
      danger: true,
    }).then((confirmed) => {
      if (!confirmed) return;
      void api('/api/admin/reviews', { method: 'POST', body: JSON.stringify({ action: 'cancel', id }) })
        .then(() => loadReviews())
        .catch((error) => setAppError(friendly(error)));
    });
  }
  if (action === 'send') {
    void adminConfirm({
      title: 'Send this review invitation now?',
      body: '<p><strong>This sends a real customer email.</strong> Confirm the customer appears in the list and has not already received this invitation.</p>',
      confirmLabel: 'Send review invitation',
    }).then((confirmed) => {
      if (!confirmed) return;
      void api('/api/admin/reviews', { method: 'POST', body: JSON.stringify({ action: 'send', id }) })
        .then(() => loadReviews())
        .catch((error) => setAppError(friendly(error)));
    });
  }
  if (action === 'retry') {
    void api('/api/admin/reviews', { method: 'POST', body: JSON.stringify({ action: 'retry', id }) })
      .then(() => {
        setReviewStatus('Review invitation returned to the queue. Use Send now to retry delivery.');
        return loadReviews();
      })
      .catch((error) => setAppError(friendly(error)));
  }
});

document.querySelector<HTMLElement>('[data-review-eligible-list]')?.addEventListener('click', (event) => {
  const apply = (event.target as HTMLElement).closest<HTMLElement>('[data-review-state-apply]');
  if (!apply) return;
  const customerId = apply.dataset.reviewStateApply ?? '';
  const select = document.querySelector<HTMLSelectElement>(`[data-review-state-select="${CSS.escape(customerId)}"]`);
  const action = select?.value ?? '';
  if (!customerId || !action) {
    setReviewStatus('Choose a review relationship action first.');
    return;
  }
  const labels: Record<string, string> = {
    mark_reviewed: 'Mark this customer as having left a review? No further automatic review requests will be sent.',
    do_not_ask: 'Stop all future review requests for this customer?',
    opt_out: 'Record that this customer opted out of review requests?',
    mark_unknown: 'Record the review status as unknown? Automatic invitations will remain suppressed until you mark them eligible.',
    mark_eligible: 'Make this customer eligible for a future review invitation? Existing delivery history is preserved.',
  };
  void adminConfirm({
    title: 'Update customer review status?',
    body: `<p>${esc(labels[action] ?? 'Apply this review status?')}</p><p class="admin-muted">This changes future review invitations only. It never alters financial, service or signed-document records, and it does not claim Google verified a review unless you specifically mark one as reviewed.</p>`,
    confirmLabel: 'Update review status',
  }).then(async (confirmed) => {
    if (!confirmed) return;
    try {
      await api('/api/admin/reviews', {
        method: 'POST',
        body: JSON.stringify({ action, customerId }),
      });
      setReviewStatus('Customer review status updated. Future review invitations follow this decision.');
      await Promise.all([loadReviews(), loadReviewEligible()]);
    } catch (error) {
      setReviewStatus(friendly(error));
    }
  });
});

for (const prefix of ['manual', 'quick'] as const) {
  document
    .querySelector<HTMLInputElement>(`[data-${prefix}-addon-search]`)
    ?.addEventListener('input', (event) => {
      filterExtras(prefix, (event.target as HTMLInputElement).value);
    });
}

document.addEventListener('click', (event) => {
  const remove = (event.target as HTMLElement).closest<HTMLElement>('[data-admin-action="extra-remove"]');
  if (!remove) return;
  const prefix = remove.dataset.prefix === 'quick' ? 'quick' : 'manual';
  const target = remove.dataset.target ?? '';
  const box = document.querySelector<HTMLInputElement>(`[data-${prefix}-addon][value="${CSS.escape(target)}"]`);
  if (box) {
    box.checked = false;
    updateExtrasSummary(prefix);
  }
});

document.querySelector<HTMLFormElement>('[data-admin-request-filter]')?.addEventListener('submit', (event) => {
  event.preventDefault();
  const data = new FormData(event.currentTarget as HTMLFormElement);
  requestServiceFilter = String(data.get('service') ?? '').trim().toLowerCase();
  requestFromFilter = String(data.get('from') ?? '');
  requestToFilter = String(data.get('to') ?? '');
  selectedRequestIds.clear();
  void loadCalendar(String(data.get('view') ?? 'actionable'), String(data.get('q') ?? ''));
});

document.querySelector<HTMLSelectElement>('[data-admin-recurring-status]')?.addEventListener('change', (event) => {
  recurringStatusFilter = (event.target as HTMLSelectElement).value;
  void loadRecurring().catch((error) => setAppError(friendly(error)));
});

for (const [selector, setter] of [
  ['[data-admin-appointment-status]', (value: string) => { appointmentStatusFilter = value; }],
  ['[data-admin-appointment-range]', (value: string) => { appointmentRangeFilter = value; }],
  ['[data-admin-appointment-employee]', (value: string) => { appointmentEmployeeFilter = value; }],
  ['[data-admin-appointment-service]', (value: string) => { appointmentServiceFilter = value; }],
] as Array<[string, (value: string) => void]>) {
  document.querySelector<HTMLSelectElement>(selector)?.addEventListener('change', (event) => {
    setter((event.target as HTMLSelectElement).value);
    appointmentPage = 0;
    renderUpcomingAppointments();
  });
}

for (const [selector, setter] of [
  ['[data-admin-week-employee]', (value: string) => { weekEmployeeFilter = value; }],
  ['[data-admin-week-service]', (value: string) => { weekServiceFilter = value; }],
  ['[data-admin-week-status]', (value: string) => { weekStatusFilter = value; }],
  ['[data-admin-week-branch]', (value: string) => { weekBranchFilter = value; }],
  ['[data-admin-week-conflicts]', (value: string) => { weekConflictFilter = value; }],
] as Array<[string, (value: string) => void]>) {
  document.querySelector<HTMLSelectElement>(selector)?.addEventListener('change', (event) => {
    setter((event.target as HTMLSelectElement).value);
    renderCalendarBoard(weekAppointments);
  });
}

document.querySelector<HTMLElement>('[data-admin-requests]')?.addEventListener('change', (event) => {
  const input = event.target as HTMLInputElement;
  if (input.matches('[data-admin-request-select]')) {
    if (input.checked) selectedRequestIds.add(input.value);
    else selectedRequestIds.delete(input.value);
    updateRequestBulkToolbar();
    return;
  }
  if (input.matches('[data-admin-request-select-all-visible]')) {
    if (input.checked) visibleRequestIds.forEach((id) => selectedRequestIds.add(id));
    else visibleRequestIds.forEach((id) => selectedRequestIds.delete(id));
    updateRequestBulkToolbar();
  }
});

document.querySelector<HTMLFormElement>('[data-admin-lead-filter]')?.addEventListener('submit', (event) => {
  event.preventDefault();
  const data = new FormData(event.currentTarget as HTMLFormElement);
  leadPage.status = String(data.get('status') ?? '');
  leadPage.q = String(data.get('q') ?? '');
  leadPage.sort = String(data.get('sort') ?? 'created_at');
  leadPage.limit = Number(data.get('pageSize') ?? 25) || 25;
  leadPage.offset = 0;
  void loadLeads().catch((error) => setAppError(friendly(error)));
});

document.addEventListener('change', (event) => {
  const target = event.target as HTMLInputElement | HTMLSelectElement;
  if (target.matches('[data-lead-select]')) {
    const checked = (target as HTMLInputElement).checked;
    if (checked) selectedLeadIds.add(target.value);
    else selectedLeadIds.delete(target.value);
    updateLeadBulkToolbar();
  }
  if (target.matches('[data-lead-select-all]')) {
    const checked = (target as HTMLInputElement).checked;
    for (const lead of loadedLeads) {
      if (checked) selectedLeadIds.add(String(lead.id));
      else selectedLeadIds.delete(String(lead.id));
    }
    renderLeadRows();
  }
  if (target.matches('[data-admin-customer-options]') && currentView === 'recurring') void loadPropertiesFor(target.value);
  if (target.matches('[data-request-customer]')) {
    const form = target.closest('form');
    const property = form?.querySelector<HTMLSelectElement>('[data-request-property]');
    if (property) void loadRequestProperties(target.value, property);
  }
  if (target.matches('[data-checklist-item]')) {
    void api('/api/admin/operations', {
      method: 'POST',
      body: JSON.stringify({ action: 'checklist_item', itemId: target.dataset.checklistItem, completed: (target as HTMLInputElement).checked }),
    }).catch((error) => setAppError(friendly(error)));
  }
});

document.addEventListener('toggle', (event) => {
  const details = event.target as HTMLElement;
  if (!details.matches?.('[data-access-vault]')) return;
  const element = details as HTMLDetailsElement;
  if (!element.open) return;
  const propertyId = element.dataset.propertyId ?? '';
  if (propertyId) void loadAccessVault(propertyId);
}, true);

document.addEventListener('click', (event) => {
  const button = (event.target as HTMLElement).closest<HTMLElement>('[data-access-action]');
  if (!button) return;
  const action = button.dataset.accessAction ?? '';
  const propertyId = button.dataset.propertyId ?? '';
  const entryId = button.dataset.entryId ?? '';
  const status = document.querySelector<HTMLElement>(`[data-access-vault-status="${CSS.escape(propertyId)}"]`);
  if (action === 'revoke') {
    void (async () => {
      const confirmed = await adminConfirm({
        title: 'Revoke this access credential?',
        body: '<p>The encrypted credential becomes unusable immediately and any outstanding reveal token is cancelled. The audit history is preserved. This does not change the property address or service schedule.</p>',
        confirmLabel: 'Revoke credential',
        danger: true,
      });
      if (!confirmed) return;
      try {
        await api('/api/admin/access-vault', {
          method: 'POST',
          body: JSON.stringify({ action: 'revoke', id: entryId }),
        });
        if (status) status.textContent = 'Credential revoked.';
        await loadAccessVault(propertyId);
      } catch (error) {
        if (status) status.textContent = friendly(error);
        setAppError(friendly(error));
      }
    })();
    return;
  }
  if (action === 'reveal') {
    void (async () => {
      try {
        const grant = await api<{ token: string; expiresAt: string }>('/api/admin/access-vault', {
          method: 'POST',
          body: JSON.stringify({ action: 'request_reveal', id: entryId }),
        });
        const revealed = await api<{ secret: string; accessMethod: string; label: string }>('/api/admin/access-vault', {
          method: 'POST',
          body: JSON.stringify({ action: 'reveal', token: grant.token }),
        });
        const target = document.querySelector<HTMLElement>(`[data-access-secret="${CSS.escape(entryId)}"]`);
        if (target) {
          target.hidden = false;
          target.innerHTML = `<p><strong>${esc(accessMethodLabel(revealed.accessMethod))}</strong> · ${esc(revealed.label || 'Stored credential')}</p><p><code data-access-secret-value>${esc(revealed.secret)}</code></p><p class="admin-muted">This reveal was audited. The secret hides automatically in 60 seconds and the reveal token is now consumed.</p>`;
          window.setTimeout(() => {
            target.hidden = true;
            target.innerHTML = '';
          }, 60_000);
        }
        await loadAccessVault(propertyId);
      } catch (error) {
        if (status) status.textContent = friendly(error);
        setAppError(friendly(error));
      }
    })();
  }
});

document.addEventListener('submit', (event) => {
  const form = event.target as HTMLFormElement;
  const kind = form.dataset.form ?? '';
  if (!kind) return;
  event.preventDefault();
  const data = new FormData(form);
  const value = (key: string) => String(data.get(key) ?? '');
  const checked = (key: string) => data.get(key) === 'yes';
  const propertyPayload = {
    label: value('label'), line1: value('line1'), line2: value('line2'), city: value('city'),
    state: value('state'), postalCode: value('postalCode'), latitude: value('latitude'),
    longitude: value('longitude'), precision: value('precision'), propertyType: value('propertyType'),
    squareFeet: value('squareFeet'), bedrooms: value('bedrooms'), fullBaths: value('fullBaths'),
    halfBaths: value('halfBaths'), stories: value('stories'), beds: value('beds'), pets: value('pets'),
    accessNotes: value('accessNotes'), parkingNotes: value('parkingNotes'),
    internalNotes: value('internalNotes'), isPrimary: checked('isPrimary'),
  };
  if (kind === 'customer-create' || kind === 'customer-update') {
    const customerId = value('customerId');
    const body = {
      action: kind === 'customer-update' ? 'update' : 'create',
      customerId, firstName: value('firstName'), lastName: value('lastName'),
      companyName: value('companyName'), email: value('email'), phone: value('phone'),
      status: value('status'), notesSummary: value('notesSummary'), doNotContact: checked('doNotContact'),
      marketingConsent: checked('marketingConsent'), allowSharedContact: checked('allowSharedContact'), addressLine1: value('line1'),
      ...propertyPayload,
    };
    void api<Record<string, unknown>>('/api/admin/customers', { method: 'POST', body: JSON.stringify(body) })
      .then(async (result) => {
        await loadCustomers();
        await openCustomer(String(result.id ?? customerId));
      })
      .catch((error) => setAppError(friendly(error)));
  }
  if (kind === 'customer-archive') {
    const customerId = value('customerId');
    const targetStatus = value('targetStatus') === 'active' ? 'active' : 'archived';
    void (async () => {
      if (targetStatus === 'archived') {
        const obligations = customerObligations.get(customerId);
        const notes = [
          obligations?.appointments ? `${obligations.appointments} upcoming appointment(s)` : '',
          obligations?.plans ? `${obligations.plans} recurring plan(s)` : '',
          obligations?.invoices ? `${obligations.invoices} invoice(s) with a balance` : '',
          obligations?.documents ? `${obligations.documents} unsigned agreement(s)` : '',
        ].filter(Boolean);
        const confirmed = await adminConfirm({
          title: 'Archive this customer?',
          body: `<p>The customer is removed from the active directory. All history, invoices, documents and appointments are preserved and the record can be restored at any time.</p>${notes.length ? `<p>Active obligations remain in place: ${esc(notes.join(', '))}. Archiving does not cancel them.</p>` : ''}`,
          confirmLabel: 'Archive customer',
        });
        if (!confirmed) return;
      }
      try {
        await api('/api/admin/customers', {
          method: 'POST',
          body: JSON.stringify({ action: targetStatus === 'active' ? 'restore' : 'archive', customerId }),
        });
        setSuccess(targetStatus === 'active' ? 'Customer restored to active operations.' : 'Customer moved to the archive.');
        await loadCustomers();
        await openCustomer(customerId);
      } catch (error) {
        setAppError(friendly(error));
      }
    })();
  }
  if (kind === 'customer-delete') {
    const customerId = value('customerId');
    const obligations = customerObligations.get(customerId);
    const warnings = [
      obligations?.appointments ? `${obligations.appointments} upcoming appointment(s)` : '',
      obligations?.plans ? `${obligations.plans} recurring plan(s)` : '',
      obligations?.invoices ? `${obligations.invoices} invoice(s) with a balance` : '',
      obligations?.documents ? `${obligations.documents} unsigned or partially signed agreement(s)` : '',
    ].filter(Boolean);
    void (async () => {
      const confirmed = await adminConfirm({
        title: 'Are you sure you want to delete this customer?',
        body: `<p>This will move them to your archive. Their historical records will be preserved.</p>${
          warnings.length
            ? `<p><strong>Active obligations remain in place:</strong></p><ul class="admin-confirm-list">${warnings
                .map((warning) => `<li>${esc(warning)}</li>`)
                .join('')}</ul><p>Archiving does not cancel appointments, recurring plans, invoices or signed agreements. Resolve them separately if required.</p>`
            : ''
        }`,
        confirmLabel: 'Delete',
        danger: true,
      });
      if (!confirmed) return;
      try {
        await api('/api/admin/customers', {
          method: 'POST',
          body: JSON.stringify({ action: 'archive', customerId }),
        });
        selectedRequestIds.clear();
        setSuccess('Customer moved to the archive. Historical records were preserved and can be restored.');
        const detail = document.querySelector<HTMLElement>('[data-admin-customer-detail]');
        if (detail) { detail.hidden = true; detail.innerHTML = ''; }
        openCustomerId = '';
        activeCustomer360 = null;
        customer360State = null;
        await loadCustomers();
      } catch (error) {
        setAppError(friendly(error));
      }
    })();
  }
  if (kind === 'customer-erase') {
    const customerId = value('customerId');
    void adminPrompt({
      title: 'Permanently erase this customer?',
      body: '<p>Retained financial and signed history will be anonymized. This cannot be undone.</p>',
      label: 'Type DELETE to confirm',
      placeholder: 'DELETE',
      confirmLabel: 'Erase customer',
      danger: true,
    }).then((confirmation) => {
      if (confirmation !== 'DELETE') {
        if (confirmation !== null) setAppError('Type DELETE exactly to permanently erase this customer.');
        return;
      }
      return api<Record<string, unknown>>('/api/admin/customers', {
        method: 'POST',
        body: JSON.stringify({ action: 'delete', customerId, confirmation: 'DELETE' }),
      }).then((result) => {
        const mode = String(result.mode ?? 'deleted');
        const detail = document.querySelector<HTMLElement>('[data-admin-customer-detail]');
        if (detail) { detail.hidden = true; detail.innerHTML = ''; }
        window.alert(mode === 'anonymized' ? 'Customer identifiers removed. Retained financial and audit history was anonymized.' : 'Customer permanently deleted.');
        return loadCustomers();
      }).catch((error) => setAppError(friendly(error)));
    });
  }
  if (kind === 'property-add') {
    const customerId = value('customerId');
    void api('/api/admin/customers', { method: 'POST', body: JSON.stringify({ action: 'add_property', customerId, ...propertyPayload }) })
      .then(() => openCustomer(customerId))
      .catch((error) => setAppError(friendly(error)));
  }
  if (kind === 'portal-request-update') {
    const customerId = value('customerId');
    void api('/api/admin/portal-requests', {
      method: 'POST',
      body: JSON.stringify({
        action: 'update',
        id: value('requestId'),
        status: value('status'),
        resolutionNote: value('resolutionNote'),
        customerVisibleResolution: value('customerVisibleResolution'),
      }),
    })
      .then(async () => {
        setSuccess('Portal request review saved.');
        await openCustomer(customerId);
      })
      .catch((error) => setAppError(friendly(error)));
  }
  if (kind === 'access-create' || kind === 'access-update') {
    const propertyId = form.dataset.propertyId || value('propertyId');
    const isoOrEmpty = (raw: string) => (raw && Number.isFinite(Date.parse(raw)) ? new Date(raw).toISOString() : '');
    const payload: Record<string, unknown> = {
      action: kind === 'access-create' ? 'create' : 'update',
      propertyId,
      accessMethod: value('accessMethod'),
      label: value('label'),
    };
    if (kind === 'access-update') payload.id = value('id');
    const secret = value('secret');
    if (secret || kind === 'access-create') payload.secret = secret;
    if (kind === 'access-create' || value('expiresAt')) payload.expiresAt = isoOrEmpty(value('expiresAt'));
    if (kind === 'access-create' || value('purgeAfter')) payload.purgeAfter = isoOrEmpty(value('purgeAfter'));
    void api<Record<string, unknown>>('/api/admin/access-vault', { method: 'POST', body: JSON.stringify(payload) })
      .then(async () => {
        form.reset();
        const status = document.querySelector<HTMLElement>(`[data-access-vault-status="${CSS.escape(propertyId)}"]`);
        if (status) status.textContent = 'Encrypted access credential saved.';
        await loadAccessVault(propertyId);
      })
      .catch((error) => {
        const status = document.querySelector<HTMLElement>(`[data-access-vault-status="${CSS.escape(propertyId)}"]`);
        if (status) status.textContent = friendly(error);
        setAppError(friendly(error));
      });
  }
  if (kind === 'property-update') {
    const customerId = value('customerId');
    void api('/api/admin/customers', { method: 'POST', body: JSON.stringify({ action: 'update_property', customerId, propertyId: value('propertyId'), status: value('status'), ...propertyPayload }) })
      .then(() => openCustomer(customerId))
      .catch((error) => setAppError(friendly(error)));
  }
  if (kind === 'change-order-create') {
    const appointmentId = value('appointmentId');
    const adjustmentCents = Math.round(Number(value('adjustment')) * 100);
    void api('/api/admin/change-orders', {
      method: 'POST',
      body: JSON.stringify({
        action: 'create',
        appointmentId,
        originalScope: value('originalScope'),
        revisedScope: value('revisedScope'),
        reason: value('reason'),
        adjustmentCents,
        effectiveDate: value('effectiveDate'),
      }),
    })
      .then(() => {
        setSuccess('Change order created and waiting for owner approval.');
        return openCalendarJob(appointmentId);
      })
      .catch((error) => setAppError(friendly(error)));
  }
  if (kind === 'note-add') {
    const customerId = value('customerId') || openCustomerId;
    void api('/api/admin/customers', {
      method: 'POST',
      body: JSON.stringify({ action: 'add_note', customerId, body: value('body') }),
    })
      .then(() => openCustomer(customerId))
      .catch((error) => setAppError(friendly(error)));
  }
  if (kind === 'payment') void action('/api/admin/finance', { action: 'record_payment', invoiceId: value('invoiceId'), provider: value('provider'), amount: value('amount'), reference: value('reference'), idempotencyKey: value('idempotencyKey') });
  if (kind === 'refund') void action('/api/admin/finance', { action: 'record_refund', paymentId: value('paymentId'), amount: value('amount'), reason: value('reason'), idempotencyKey: value('idempotencyKey') });
  if (kind === 'credit') void action('/api/admin/finance', { action: 'create_credit', customerId: value('customerId'), amount: value('amount'), source: value('source') });
  if (kind === 'credit-apply') {
    void action('/api/admin/finance', {
      action: 'apply_credit',
      invoiceId: value('invoiceId'),
      creditId: value('creditId'),
      amountCents: Math.round(Number(value('amount')) * 100),
    }).then(() => openInvoice(value('invoiceId')));
  }
  if (kind === 'tip-allocate') {
    const teamMemberIds = [...form.querySelectorAll<HTMLInputElement>('input[name="teamMemberIds"]:checked')].map(
      (input) => input.value,
    );
    void api('/api/admin/finance', {
      method: 'POST',
      body: JSON.stringify({ action: 'allocate_tip', paymentId: value('paymentId'), teamMemberIds }),
    })
      .then(async () => {
        setSuccess('Gratuity allocation recorded from the confirmed participating cleaners.');
        await openInvoice(value('invoiceId'));
      })
      .catch((error) => setAppError(friendly(error)));
  }
  if (kind === 'offsession') {
    setAppError();
    void api<Record<string, unknown>>('/api/admin/payment-authorizations', {
      method: 'POST',
      body: JSON.stringify({
        action: 'charge_invoice',
        invoiceId: value('invoiceId'),
        authorizationId: value('authorizationId'),
        password: value('password'),
      }),
    }).then((result) => {
      if (result.clientSecret || result.status === 'requires_action') {
        setAppError(
          'The card requires customer authentication before the charge can complete. The invoice remains unpaid and the attempt is listed as requiring action.',
        );
        return;
      }
      if (result.status === 'processing') {
        setSuccess(
          'The saved-card payment was submitted and is processing. The invoice remains open until Stripe confirms payment.',
        );
        return;
      }
      if (result.status === 'succeeded') setSuccess('Saved-card payment completed and the invoice was reconciled.');
      return openInvoice(value('invoiceId'));
    }).catch((error) => setAppError(friendly(error)));
  }
  if (kind === 'stripe-refund') {
    void action('/api/admin/finance', {
      action: 'stripe_refund',
      paymentId: value('paymentId'),
      amountCents: Math.round(Number(value('amount')) * 100),
      password: value('password'),
      idempotencyKey: value('idempotencyKey'),
    });
  }
  if (kind === 'payment-auth') {
    setAppError();
    const authorizationKind = value('authorizationKind') === 'recurring' ? 'recurring' : 'one_time';
    const collectionTiming = value('collectionTiming') || 'after_service';
    const expiresRaw = value('expiresAt');
    const expiresAt =
      expiresRaw && Number.isFinite(Date.parse(expiresRaw))
        ? new Date(expiresRaw).toISOString()
        : '';
    void api<{ link: string; expiresAt: string }>('/api/admin/payment-authorizations', {
      method: 'POST',
      body: JSON.stringify({
        action: 'create',
        customerId: value('customerId'),
        propertyId: value('propertyId'),
        serviceCode: value('serviceCode'),
        amountCents: Math.round(Number(value('amount')) * 100),
        maxAmountCents: Math.round(Number(value('maxAmount')) * 100),
        chargeAfterService: collectionTiming === 'after_service',
        authorizationKind,
        frequency: value('frequency'),
        collectionTiming,
        expiresAt,
        recurringPlanId: value('recurringPlanId'),
        firstChargeDate: value('firstChargeDate'),
      }),
    }).then((result) => {
      const target = document.querySelector<HTMLElement>('[data-payment-auth-result]');
      if (target) {
        target.innerHTML = `<div class="admin-record"><p><a href="${esc(result.link)}" target="_blank" rel="noopener noreferrer">${esc(result.link)}</a></p><p class="admin-muted">Single-use signing link. Expires ${esc(dateTime(result.expiresAt))}. Signing establishes the authorization only; a saved card is still required and no charge occurs automatically.</p></div>`;
      }
      setSuccess('Signing link created. No card was saved and no charge was made.');
    }).catch((error) => setAppError(friendly(error)));
  }
  if (kind === 'gift-action') {
    void action('/api/admin/gifts', {
      action: value('giftAction'),
      code: value('code'),
      amountCents: Math.round(Number(value('amount')) * 100),
      bookingRequestId: value('bookingRequestId'),
      note: value('note'),
      reference: value('reference'),
      password: value('password'),
    }).then(() => loadGifts());
  }
  const iso = (raw: string): string => {
    const parsed = new Date(raw);
    return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : '';
  };
  if (kind === 'request-link') void submitRequestAction({ action: 'link_customer', requestId: value('requestId'), customerId: value('customerId'), propertyId: value('propertyId') });
  if (kind === 'request-create') void submitRequestAction({
    action: 'create_customer', requestId: value('requestId'), firstName: value('firstName'), lastName: value('lastName'),
    email: value('email'), phone: value('phone'), addressLine1: value('addressLine1'),
    addressUnit: value('addressUnit'), city: value('city'), state: value('state'),
    postalCode: value('postalCode'), latitude: value('latitude'), longitude: value('longitude'),
    precision: value('precision'),
  });
  if (kind === 'request-close') {
    void adminConfirm({ title: 'Close this request?', body: '<p>The pending request is closed and its temporary hold is released. Calendar history is preserved.</p>', confirmLabel: 'Close request' })
      .then((confirmed) => { if (confirmed) void submitRequestAction({ action: 'close', requestId: value('requestId'), reason: value('reason') }); });
  }
  if (kind === 'request-duplicate') {
    void adminConfirm({ title: 'Mark this request as a duplicate?', body: '<p>The original request is not changed. This request is closed as a duplicate.</p>', confirmLabel: 'Mark duplicate' })
      .then((confirmed) => { if (confirmed) void submitRequestAction({ action: 'duplicate', requestId: value('requestId'), duplicateOf: value('duplicateOf') }); });
  }
  if (kind === 'request-archive') {
    void adminConfirm({ title: 'Archive this request?', body: '<p>The request leaves the active queue. Calendar and appointment history are not changed.</p>', confirmLabel: 'Archive request' })
      .then((confirmed) => { if (confirmed) void submitRequestAction({ action: 'archive', requestId: value('requestId') }); });
  }
  if (kind === 'request-reopen') {
    void adminConfirm({ title: 'Reopen this request?', body: '<p>The request returns to the queue for review. No email is sent automatically.</p>', confirmLabel: 'Reopen request' })
      .then((confirmed) => { if (confirmed) void submitRequestAction({ action: 'reopen', requestId: value('requestId') }); });
  }
  if (kind === 'request-confirm') void submitRequestAction({ action: 'confirm', requestId: value('requestId') });
  if (kind === 'request-decline') void submitRequestAction({ action: 'decline', requestId: value('requestId'), reason: value('reason'), notify: checked('notify') });
  if (kind === 'request-notify') void submitRequestAction({ action: 'notify', requestId: value('requestId') });
  if (kind === 'request-propose' || kind === 'request-reschedule') {
    const start = iso(value('start'));
    const end = iso(value('end'));
    if (!start || !end) {
      setAppError('Choose a valid start and end time in Central Time.');
    } else {
      void submitRequestAction({
        action: kind === 'request-propose' ? 'propose' : 'reschedule',
        requestId: value('requestId'),
        date: value('start').slice(0, 10),
        start,
        end,
      });
    }
  }
  if (kind === 'request-cancel') void submitRequestAction({ action: 'cancel', requestId: value('requestId'), reason: value('reason'), notify: checked('notify') });
  if (kind === 'time-correct') {
    const start = iso(value('startedAt'));
    const end = iso(value('endedAt'));
    if (!start || !end) {
      setAppError('Choose a valid start and end time in Central Time.');
    } else {
      void action('/api/admin/timekeeping', {
        action: 'correct_interval', intervalId: value('intervalId'), startedAt: start, endedAt: end,
        kind: value('kind'), rateType: value('rateType'), paid: checked('paid'),
        travel: checked('travel'), reason: value('reason'),
      });
    }
  }
  if (kind === 'time-invite') {
    setAppError();
    void api<{
      token?: string;
      expiresAt?: string;
      emailSent?: boolean;
      onboardingRequired?: boolean;
      onboardingUrl?: string;
    }>('/api/admin/timekeeping', {
      method: 'POST',
      body: JSON.stringify({
        action: 'invite_employee',
        email: value('email'),
        displayName: value('displayName'),
        qualification: value('qualification'),
        isBookable: checked('isBookable'),
      }),
    }).then((result) => {
      const target = document.querySelector<HTMLElement>('[data-time-invite-result]');
      if (!target) return;
      const link = result.token ? `${window.location.origin}/employee/?invite=${encodeURIComponent(result.token)}` : '';
      target.innerHTML = `${result.emailSent
        ? '<p class="admin-muted">Invitation email sent.</p>'
        : `<p class="admin-muted">Email was not sent. Share this one-time link directly:</p><p><a href="${esc(link)}">${esc(link)}</a></p>`}${result.onboardingRequired ? `<p class="admin-muted">Onboarding paperwork is required before work assignments.${result.onboardingUrl ? ` <a href="${esc(result.onboardingUrl)}">Open the signing link</a>.` : ''}</p>` : ''}`;
      form.reset();
    }).catch((error) => setAppError(friendly(error)));
  }
  if (kind === 'time-link') void action('/api/admin/timekeeping', { action: 'link_member', email: value('email'), teamMemberId: value('teamMemberId') });
  if (kind === 'time-rate') {
    const hourly = Number(value('hourly'));
    if (!Number.isFinite(hourly) || hourly < 0) {
      setAppError('Enter a valid hourly rate.');
    } else {
      void action('/api/admin/timekeeping', {
        action: 'set_rate', teamMemberId: value('teamMemberId'), rateType: value('rateType'),
        hourlyCents: Math.round(hourly * 100), effectiveFrom: value('effectiveFrom'),
      });
    }
  }
  if (kind === 'gift-invoice') {
    setAppError();
    void api('/api/admin/gifts', {
      method: 'POST',
      body: JSON.stringify({
        action: 'redeem',
        invoiceId: value('invoiceId'),
        code: value('code'),
        amountCents: Math.round(Number(value('amount')) * 100),
        password: value('password'),
        note: `Applied to invoice ${value('invoiceId')}`,
      }),
    }).then(() => openInvoice(value('invoiceId'))).catch((error) => setAppError(friendly(error)));
  }
  if (kind === 'mfa-disable') {
    void api('/api/admin/accounts', { method: 'POST', body: JSON.stringify({ action: 'mfa_disable', password: value('password'), code: value('code'), recoveryCode: value('recoveryCode') }) })
      .then(() => { if (actor) actor.mfaEnabled = false; return loadView('settings'); })
      .catch((error) => setAppError(friendly(error)));
  }
  if (kind === 'mfa-email-enable') {
    void api<{ recoveryCodes?: string[] }>('/api/admin/accounts', {
      method: 'POST',
      body: JSON.stringify({ action: 'mfa_email_enable', challengeToken: emailMfaChallenge, code: value('code') }),
    })
      .then((result) => {
        const target = document.querySelector<HTMLElement>('[data-admin-mfa-setup]');
        if (target) target.innerHTML = `<div class="admin-card"><p><strong>Email verification enabled.</strong></p><p>Save these one-time recovery codes now. They will not be shown again.</p><pre>${(result.recoveryCodes ?? []).map(esc).join('\n')}</pre></div>`;
        if (actor) { actor.mfaEnabled = true; actor.mfaMethod = 'email'; }
        emailMfaChallenge = '';
        void loadView('settings');
      })
      .catch((error) => setAppError(friendly(error)));
  }
  if (kind === 'mfa-enable') {
    void api<{ recoveryCodes?: string[] }>('/api/admin/accounts', { method: 'POST', body: JSON.stringify({ action: 'mfa_enable', code: value('code') }) })
      .then((result) => {
        const target = document.querySelector<HTMLElement>('[data-admin-mfa-setup]');
        if (target) target.innerHTML = `<div class="admin-card"><p><strong>Two-step verification enabled.</strong></p><p>Save these one-time recovery codes now. They will not be shown again.</p><pre>${(result.recoveryCodes ?? []).map(esc).join('\n')}</pre></div>`;
        if (actor) actor.mfaEnabled = true;
      })
      .catch((error) => setAppError(friendly(error)));
  }
});

for (const form of [
  document.querySelector<HTMLFormElement>('[data-admin-recurring-create]'),
  document.querySelector<HTMLFormElement>('[data-admin-team-create]'),
  document.querySelector<HTMLFormElement>('[data-admin-invoice-create]'),
  document.querySelector<HTMLFormElement>('[data-admin-invite-create]'),
]) {
  form?.addEventListener('submit', (event) => {
    event.preventDefault();
    const data = new FormData(form);
    if (form.matches('[data-admin-recurring-create]')) {
      void createRecurringPlan(form);
    }
    if (form.matches('[data-admin-team-create]')) {
      void action('/api/admin/operations', { action: 'create_team', displayName: data.get('displayName'), email: data.get('email') });
    }
    if (form.matches('[data-admin-invoice-create]')) {
      const amount = Number(data.get('amount'));
      const serviceSelect = form.querySelector<HTMLSelectElement>('select[name="serviceCode"]');
      const serviceName = serviceSelect?.selectedOptions[0]?.textContent?.trim() ?? '';
      const description = String(data.get('description') ?? '').trim() || serviceName;
      if (!description) {
        setAppError('Choose a service or enter a description.');
        return;
      }
      void action('/api/admin/finance', {
        action: 'create_invoice',
        customerId: data.get('customerId'),
        serviceCode: data.get('serviceCode'),
        serviceLabel: serviceName,
        serviceDate: data.get('serviceDate') || undefined,
        dueDate: data.get('dueDate'),
        lines: [{ kind: 'service', description, quantity: 1, unitAmountCents: Math.round(amount * 100), totalCents: Math.round(amount * 100) }],
      });
    }
    if (form.matches('[data-admin-invite-create]')) {
      setAppError();
      void api<{ token: string; expiresAt: string; emailSent?: boolean }>('/api/admin/accounts', {
        method: 'POST',
        body: JSON.stringify({ action: 'invite', email: data.get('email'), role: data.get('role'), branchId: data.get('branchId') }),
      }).then((result) => {
        const link = `${window.location.origin}/admin/?invite=${encodeURIComponent(result.token)}`;
        const target = document.querySelector<HTMLElement>('[data-admin-invite-result]');
        if (target) target.innerHTML = `<div class="admin-card"><p><strong>One-time invitation</strong> (expires ${esc(dateTime(result.expiresAt))})</p><p><a href="${esc(link)}">${esc(link)}</a></p><p class="admin-muted">${result.emailSent ? 'Invitation email sent.' : 'Email is not configured or failed; copy this private link. It works once.'}</p></div>`;
        form.reset();
      }).catch((error) => setAppError(friendly(error)));
    }
  });
}

function documentResult(message: string, kind: 'ok' | 'error' = 'ok'): void {
  const target = document.querySelector<HTMLElement>('[data-document-template-result]');
  if (!target) return;
  target.innerHTML = `<p class="admin-${kind === 'error' ? 'error' : 'muted'}">${esc(message)}</p>`;
}

document.querySelector<HTMLFormElement>('[data-document-template-text]')?.addEventListener('submit', (event) => {
  event.preventDefault();
  const form = event.currentTarget as HTMLFormElement;
  const data = new FormData(form);
  const title = String(data.get('title') ?? '').trim();
  if (!title) return;
  void api<{ id?: string }>('/api/admin/documents', {
    method: 'POST',
    body: JSON.stringify({
      action: 'create_template',
      title,
      category: data.get('category'),
      version: '1.0',
      signerParty: data.get('signerParty'),
      contentText: '<div class="doc-rich"><p></p></div>',
      legalReviewStatus: data.get('legalReviewStatus'),
    }),
  }).then((created) => {
    if (!created?.id) throw new Error('document_create_failed');
    openDocumentEditor({
      id: created.id,
      title,
      category: data.get('category'),
      version: '1.0',
      signer_party: data.get('signerParty'),
      legal_review_status: data.get('legalReviewStatus'),
      content_text: '<div class="doc-rich"><p></p></div>',
      status: 'draft',
    });
    documentResult('New document created. Format it, save the draft, then approve it when ready.');
    form.reset();
    return loadDocuments();
  }).catch((error) => documentResult(friendly(error), 'error'));
});

document.querySelector<HTMLFormElement>('[data-document-template-edit]')?.addEventListener('submit', (event) => {
  event.preventDefault();
  const form = event.currentTarget as HTMLFormElement;
  const data = new FormData(form);
  void api('/api/admin/documents', {
    method: 'POST',
    body: JSON.stringify({
      action: 'update_draft_template',
      templateId: data.get('templateId'),
      title: data.get('title'),
      category: data.get('category'),
      version: data.get('version'),
      signerParty: data.get('signerParty'),
      contentText: data.get('contentText'),
      effectiveDate: data.get('effectiveDate'),
      legalReviewStatus: data.get('legalReviewStatus'),
      packetNotes: data.get('packetNotes'),
      requiresVerification: data.get('requiresVerification') === 'yes',
      requiresCountersignature: data.get('requiresCountersignature') === 'yes',
    }),
  }).then(() => {
    form.hidden = true;
    documentResult('Draft template updated. Approved templates cannot be edited in place; duplicate them as a new version.');
    return loadDocuments();
  }).catch((error) => documentResult(friendly(error), 'error'));
});

document.querySelector<HTMLButtonElement>('[data-document-edit-cancel]')?.addEventListener('click', () => {
  const form = documentEditForm();
  if (form) form.hidden = true;
});

document.querySelector<HTMLFormElement>('[data-document-template-upload]')?.addEventListener('submit', (event) => {
  event.preventDefault();
  const form = event.currentTarget as HTMLFormElement;
  const formData = new FormData(form);
  formData.set('action', 'upload_template');
  formData.set('version', '1.0');
  const headers = new Headers({ Accept: 'application/json' });
  if (csrf) headers.set('X-CSRF-Token', csrf);
  void fetch('/api/admin/documents', { method: 'POST', headers, body: formData, credentials: 'same-origin' })
    .then(async (response) => {
      const result = (await response.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!response.ok || !result.ok) throw new Error(result.error ?? `HTTP ${response.status}`);
      documentResult('PDF template uploaded as a draft. Approve it before use.');
      form.reset();
      return loadDocuments();
    })
    .catch((error) => documentResult(friendly(error), 'error'));
});

document.querySelector<HTMLFormElement>('[data-document-reminders]')?.addEventListener('submit', (event) => {
  event.preventDefault();
  const form = event.currentTarget as HTMLFormElement;
  const data = new FormData(form);
  const status = document.querySelector<HTMLElement>('[data-document-reminders-status]');
  if (status) status.textContent = 'Saving...';
  void api('/api/admin/documents', {
    method: 'POST',
    body: JSON.stringify({
      action: 'save_reminder_settings',
      enabled: data.get('enabled') === 'on',
      firstHours: Number(data.get('firstHours') ?? 24),
      secondHours: Number(data.get('secondHours') ?? 72),
    }),
  }).then(() => {
    if (status) status.textContent = 'Reminder settings saved.';
  }).catch((error) => {
    if (status) status.textContent = friendly(error);
  });
});

document.querySelector<HTMLFormElement>('[data-document-bundle-create]')?.addEventListener('submit', (event) => {
  event.preventDefault();
  const data = new FormData(event.currentTarget as HTMLFormElement);
  void api('/api/admin/documents', {
    method: 'POST',
    body: JSON.stringify({
      action: 'create_bundle',
      code: data.get('code'),
      name: data.get('name'),
      subjectType: data.get('subjectType'),
      serviceCategory: data.get('serviceCategory'),
      purpose: data.get('purpose'),
      packetType: data.get('packetType'),
      instructions: data.get('instructions'),
    }),
  }).then(() => {
    documentResult('Packet created.');
    return loadDocuments();
  }).catch((error) => documentResult(friendly(error), 'error'));
});

document.querySelector<HTMLFormElement>('[data-document-bundle-item]')?.addEventListener('submit', (event) => {
  event.preventDefault();
  const data = new FormData(event.currentTarget as HTMLFormElement);
  void api('/api/admin/documents', {
    method: 'POST',
    body: JSON.stringify({
      action: 'add_item',
      bundleId: data.get('bundleId'),
      templateId: data.get('templateId'),
      enforcementStage: data.get('enforcementStage'),
      sortOrder: Number(data.get('sortOrder') ?? 0),
      conditionKey: data.get('conditionKey'),
      conditionValue: data.get('conditionValue'),
      perBooking: data.get('perBooking') === 'yes',
      required: true,
    }),
  }).then(() => {
    documentResult('Bundle requirement saved.');
    return loadDocuments().then(() => loadDocumentBundleItems(String(data.get('bundleId') ?? '')));
  }).catch((error) => documentResult(friendly(error), 'error'));
});

document.querySelector<HTMLButtonElement>('[data-document-preview]')?.addEventListener('click', () => {
  void previewDocumentPacket().catch((error) => setAppError(friendly(error)));
});

document.querySelector<HTMLFormElement>('[data-document-send]')?.addEventListener('submit', (event) => {
  event.preventDefault();
  void sendDocumentPacket(false).catch((error) => {
    const target = document.querySelector<HTMLElement>('[data-document-send-result]');
    if (target) target.innerHTML = `<p class="admin-error">${esc(friendly(error))}</p>`;
  });
});

document.querySelector<HTMLButtonElement>('[data-document-save-draft]')?.addEventListener('click', () => {
  void sendDocumentPacket(true).catch((error) => {
    const target = document.querySelector<HTMLElement>('[data-document-send-result]');
    if (target) target.innerHTML = `<p class="admin-error">${esc(friendly(error))}</p>`;
  });
});

document.querySelector<HTMLSelectElement>('[data-document-preview-section]')?.addEventListener('change', (event) => {
  const index = String((event.target as HTMLSelectElement).value);
  const frame = composerPreviewFrame();
  const section = frame?.contentWindow?.document.getElementById(`doc-${index}`);
  section?.scrollIntoView({ behavior: 'smooth', block: 'start' });
});

document.querySelector<HTMLSelectElement>('[data-document-preview-zoom]')?.addEventListener('change', () => {
  applyComposerZoom();
});

document.querySelector<HTMLButtonElement>('[data-document-preview-print]')?.addEventListener('click', () => {
  const frame = composerPreviewFrame();
  frame?.contentWindow?.print();
});

document.querySelector<HTMLButtonElement>('[data-document-preview-fullscreen]')?.addEventListener('click', () => {
  const pane = document.querySelector<HTMLElement>('[data-document-preview-pane]');
  if (!pane) return;
  if (document.fullscreenElement) void document.exitFullscreen();
  else void pane.requestFullscreen?.();
});

document.addEventListener('change', (event) => {
  const target = event.target as HTMLSelectElement;
  if (target.matches('[data-document-bundle-options]')) {
    void loadDocumentBundleItems(target.value).catch((error) => setAppError(friendly(error)));
  }
  const bundle = (event.target as HTMLElement).closest<HTMLInputElement>('[data-manual-bundle]');
  if (bundle) {
    const required = (bundle.dataset.bundleRequired ?? '').split(',').filter(Boolean);
    for (const id of required) {
      const addon = document.querySelector<HTMLInputElement>(
        `[data-manual-addon][value="${CSS.escape(id)}"]`,
      );
      if (addon && bundle.checked) addon.checked = true;
    }
  }
});

interface SignedAuthorizationReviewData {
  customerId: string;
  plans: Array<{
    id: string;
    status: string;
    frequency: string;
    serviceCode: string;
    serviceLabel: string;
    ongoingPriceCents: number;
    propertyId: string | null;
    propertyAddress: string;
    startDate: string;
    nextVisitDate: string | null;
    firstChargeDate: string;
  }>;
  selectedPlanId: string | null;
  collectionTiming: string;
  paymentMethods: Array<{ id: string; brand: string; last4: string; label: string }>;
  candidates: Array<Record<string, unknown>>;
}

let signedAuthorizationReviewState: SignedAuthorizationReviewData | null = null;

function reconciliationTimingLabel(value: string): string {
  return value === 'before_service'
    ? 'Before service'
    : value === 'on_billing_date'
      ? 'On billing date'
      : 'After service completed';
}

function reconciliationRequirementLabel(key: string): string {
  const labels: Record<string, string> = {
    customer: 'Customer',
    property: 'Property',
    service: 'Covered service',
    frequency: 'Frequency',
    maxAmount: 'Maximum per charge',
    collectionTiming: 'Collection timing',
    expiresAt: 'Expiration',
    firstChargeDate: 'First eligible charge date',
  };
  return labels[key] ?? titleCase(key.replaceAll('_', ' '));
}

function renderSignedAuthorizationReview(
  data: SignedAuthorizationReviewData,
  root: HTMLElement,
): void {
  const target = root.querySelector<HTMLElement>('[data-signed-auth-review-result]');
  if (!target) return;
  const plans = data.plans ?? [];
  const methods = data.paymentMethods ?? [];
  if (plans.length === 0) {
    target.innerHTML =
      '<p class="admin-muted">No active or paused recurring plan is recorded for this customer. A recurring plan is required before an executed payment authorization can be matched or revised.</p>';
    return;
  }
  const planOptions = plans
    .map(
      (plan) =>
        `<option value="${esc(plan.id)}"${plan.id === data.selectedPlanId ? ' selected' : ''}>${esc(titleCase(plan.status))} · ${esc(titleCase(plan.frequency))} · ${esc(money(plan.ongoingPriceCents))} per visit · ${esc(plan.propertyAddress || 'No property')} · next ${esc(plan.firstChargeDate)}</option>`,
    )
    .join('');
  const timingOptions = ['after_service', 'before_service', 'on_billing_date']
    .map(
      (timing) =>
        `<option value="${timing}"${timing === data.collectionTiming ? ' selected' : ''}>${esc(reconciliationTimingLabel(timing))}</option>`,
    )
    .join('');
  const candidates = (data.candidates ?? []).filter((candidate) => {
    const kind = String(candidate.authorizationKind ?? '');
    return kind === 'recurring' || kind === 'one_time';
  });
  const canWrite = can('finance.write');
  const candidateHtml = candidates.length
    ? candidates
        .map((candidate) => {
          const signatureId = String(candidate.signatureId ?? '');
          const requestId = String(candidate.signingRequestId ?? '');
          const evaluation = (candidate.evaluation ?? {}) as {
            ok?: boolean;
            reasons?: Array<{ code?: string; field?: string; message?: string }>;
            requirements?: Record<
              string,
              { ok?: boolean; expected?: string; detected?: string; excerpt?: string }
            >;
          };
          const kind = String(candidate.authorizationKind ?? 'other');
          const covered = kind === 'recurring' && evaluation.ok === true;
          const reasons = Array.isArray(evaluation.reasons) ? evaluation.reasons : [];
          const requirements = Object.entries(evaluation.requirements ?? {});
          const requirementHtml = requirements.length
            ? `<details class="admin-detail-toggle"><summary>Detected terms and document evidence</summary><dl class="admin-definition">${requirements
                .map(([key, requirement]) => `<dt>${esc(reconciliationRequirementLabel(key))}</dt><dd><span class="admin-status">${requirement.ok ? 'Matched' : 'Missing / mismatch'}</span> · Expected: ${esc(String(requirement.expected ?? ''))}${requirement.detected ? ` · Detected: ${esc(String(requirement.detected))}` : ''}${requirement.excerpt ? `<br /><span class="admin-muted">“${esc(String(requirement.excerpt))}”</span>` : ''}</dd>`)
                .join('')}</dl></details>`
            : '';
          const cardHtml =
            covered && canWrite
              ? `<div class="admin-field--wide"><label>Saved card to link (optional) <select data-signed-auth-card="${esc(signatureId)}"><option value="">Leave unlinked — await hosted card setup</option>${methods
                  .map(
                    (method) =>
                      `<option value="${esc(method.id)}">${esc(method.label)}</option>`,
                  )
                  .join('')}</select></label><p class="admin-muted">Only active cards already reconciled into this customer's workspace are listed. Leaving this blank links the executed authorization as Awaiting card setup; it does not request another signature.</p></div>`
              : '';
          const actionHtml = covered
            ? canWrite && String(plans.find((plan) => plan.id === data.selectedPlanId)?.status ?? '') === 'active'
              ? `<div class="admin-actions"><button class="btn btn--primary btn--small" type="button" data-admin-action="billing-link-signed-authorization" data-id="${esc(data.customerId)}" data-plan-id="${esc(String(data.selectedPlanId ?? ''))}" data-signing-request-id="${esc(requestId)}" data-signature-id="${esc(signatureId)}" data-collection-timing="${esc(data.collectionTiming)}">Verify &amp; link existing signed authorization</button></div>`
              : '<p class="admin-muted">An active recurring plan is required before linking this authorization.</p>'
            : kind === 'recurring' && canWrite
              ? `<div class="admin-actions"><button class="btn btn--secondary btn--small" type="button" data-admin-action="billing-prefill-revised-authorization" data-id="${esc(data.customerId)}" data-plan-id="${esc(String(data.selectedPlanId ?? ''))}" data-collection-timing="${esc(data.collectionTiming)}" data-signing-request-id="${esc(requestId)}">Prefill revised authorization request</button></div><p class="admin-muted">The existing signed document does not state all required terms for this arrangement. No new request is created or sent until you confirm the prefilled maximum and expiration and choose Create signing link.</p>`
              : '';
          return `<div class="admin-record" data-signed-auth-candidate="${esc(signatureId)}">
            <p><strong>${esc(String(candidate.title ?? 'Payment authorization'))}</strong> ${covered ? '<span class="admin-status">Covers current plan</span>' : '<span class="admin-status">Does not cover current plan</span>'}</p>
            <p class="admin-muted">${esc(String(candidate.packetName ?? 'Executed packet'))} · ${esc(String(candidate.category ?? ''))} · Version ${esc(String(candidate.version ?? ''))} · Signed ${esc(dateTime(String(candidate.signedAt ?? '')))} · Executed ${esc(dateTime(String(candidate.executedAt ?? '')))} · Signer ${esc(String(candidate.signerName ?? ''))}</p>
            <p class="admin-muted">Signature status ${esc(titleCase(String(candidate.status ?? '')))} · Document SHA-256 ${esc(String(candidate.documentSha256 ?? ''))}</p>
            ${reasons.length ? `<ul class="admin-result-list">${reasons.map((reason) => `<li>${esc(String(reason.message ?? reason.code ?? 'Requirement missing'))}</li>`).join('')}</ul>` : ''}
            ${requirementHtml}
            <div class="admin-actions"><button class="btn btn--ghost btn--small" type="button" data-admin-action="document-signature-preview" data-id="${esc(signatureId)}">Preview signed document</button><button class="btn btn--ghost btn--small" type="button" data-admin-action="document-request-open" data-id="${esc(requestId)}">Open executed packet</button></div>
            ${covered ? `<div class="admin-form admin-form--grid">${cardHtml}${actionHtml}</div>` : actionHtml}
          </div>`;
        })
        .join('')
    : '<p class="admin-muted">No executed signing packet containing a payment authorization document is recorded for this customer.</p>';
  const recurringCandidates = candidates.filter(
    (candidate) => String(candidate.authorizationKind ?? '') === 'recurring',
  );
  const fallbackPrefill =
    recurringCandidates.length === 0 && canWrite
      ? `<div class="admin-actions"><button class="btn btn--secondary btn--small" type="button" data-admin-action="billing-prefill-revised-authorization" data-id="${esc(data.customerId)}" data-plan-id="${esc(String(data.selectedPlanId ?? ''))}" data-collection-timing="${esc(data.collectionTiming)}">Prefill revised authorization request</button></div>`
      : '';
  target.innerHTML = `<div class="admin-record">
    <div class="admin-form admin-form--grid">
      <label>Proposed recurring plan <select data-signed-auth-plan>${planOptions}</select></label>
      <label>Proposed collection timing <select data-signed-auth-timing>${timingOptions}</select></label>
      <div class="admin-field--wide admin-actions"><button class="btn btn--secondary btn--small" type="button" data-admin-action="billing-reconcile-signed" data-id="${esc(data.customerId)}">Review signed authorizations</button></div>
    </div>
    <p class="admin-muted">Review only: no authorization is linked and no signature request is sent by refreshing this view. Linking an eligible executed authorization records provenance back to its original signed document and signature; it does not change the document, enable automatic payments, or create a charge.</p>
    ${candidateHtml}${fallbackPrefill}
  </div>`;
}

async function loadSignedAuthorizationReview(
  customerId: string,
  useCurrentSelection = false,
): Promise<void> {
  const root = document.querySelector<HTMLElement>(
    `[data-billing-reconciliation="${CSS.escape(customerId)}"]`,
  );
  const target = root?.querySelector<HTMLElement>('[data-signed-auth-review-result]');
  if (!root || !target) {
    setAppError('The signed-authorization review panel is not open in this customer workspace.');
    return;
  }
  target.innerHTML = '<p class="admin-muted">Reviewing executed signed payment authorizations…</p>';
  const planId = useCurrentSelection
    ? root.querySelector<HTMLSelectElement>('[data-signed-auth-plan]')?.value ?? ''
    : '';
  const timing = useCurrentSelection
    ? root.querySelector<HTMLSelectElement>('[data-signed-auth-timing]')?.value ?? 'after_service'
    : 'after_service';
  try {
    const params = new URLSearchParams({
      view: 'signed-authorization-review',
      customerId,
      collectionTiming: timing || 'after_service',
    });
    if (planId) params.set('planId', planId);
    const data = await api<SignedAuthorizationReviewData & { ok?: boolean }>(
      `/api/admin/payment-authorizations?${params.toString()}`,
    );
    signedAuthorizationReviewState = data;
    renderSignedAuthorizationReview(data, root);
  } catch (error) {
    target.innerHTML = `<p class="admin-error">${esc(friendly(error))}</p>`;
    setAppError(friendly(error));
  }
}

async function prefillRevisedAuthorization(
  customerId: string,
  planId: string,
  collectionTiming: string,
): Promise<void> {
  const plan = signedAuthorizationReviewState?.plans.find((entry) => entry.id === planId);
  if (!plan) {
    setAppError('Refresh the signed-authorization review and choose a recurring plan before prefilling a revised request.');
    return;
  }
  const workspace = document.querySelector<HTMLElement>(
    `[data-billing-workspace="${CSS.escape(customerId)}"]`,
  );
  const form = workspace?.querySelector<HTMLFormElement>('form[data-payment-auth-form]');
  if (!form) {
    setAppError('The Request payment authorization form is not available. Confirm finance write access and refresh the customer file.');
    return;
  }
  const setValue = (name: string, value: string): void => {
    const field = form.querySelector<HTMLInputElement | HTMLSelectElement>(`[name="${name}"]`);
    if (!field) return;
    field.value = value;
    field.dispatchEvent(new Event('change', { bubbles: true }));
  };
  setValue('authorizationKind', 'recurring');
  setValue('serviceCode', plan.serviceCode);
  setValue('propertyId', plan.propertyId ?? '');
  setValue('recurringPlanId', plan.id);
  setValue('amount', (plan.ongoingPriceCents / 100).toFixed(2));
  setValue('frequency', plan.frequency);
  setValue('firstChargeDate', plan.firstChargeDate);
  setValue('collectionTiming', collectionTiming || 'after_service');
  const maxAmount = form.querySelector<HTMLInputElement>('[name="maxAmount"]');
  const expiresAt = form.querySelector<HTMLInputElement>('[name="expiresAt"]');
  if (maxAmount && !maxAmount.value) maxAmount.value = '';
  if (expiresAt && !expiresAt.value) expiresAt.value = '';
  const details = form.closest<HTMLDetailsElement>('details');
  if (details) details.open = true;
  form.scrollIntoView({ behavior: 'smooth', block: 'start' });
  maxAmount?.focus();
  setSuccess(
    'Revised authorization request prefilled from the current recurring plan. Enter or confirm the maximum per charge and expiration, then choose Create signing link. No signing request has been created or sent yet.',
  );
}

async function prefillAuthorizationFromPlan(customerId: string, planId: string): Promise<void> {
  if (!planId) {
    setAppError('Choose an active recurring plan first.');
    return;
  }
  try {
    const params = new URLSearchParams({
      view: 'signed-authorization-review',
      customerId,
      planId,
      collectionTiming: 'after_service',
    });
    const data = await api<SignedAuthorizationReviewData & { ok?: boolean }>(
      `/api/admin/payment-authorizations?${params.toString()}`,
    );
    signedAuthorizationReviewState = data;
    await prefillRevisedAuthorization(customerId, planId, 'after_service');
    const plan = data.plans.find((entry) => entry.id === planId);
    const form = document.querySelector<HTMLFormElement>(
      `[data-billing-workspace="${CSS.escape(customerId)}"] form[data-payment-auth-form]`,
    );
    if (!form || !plan) return;
    const maxField = form.querySelector<HTMLInputElement>('[name="maxAmount"]');
    if (maxField) maxField.value = (plan.ongoingPriceCents / 100).toFixed(2);
    const expiryField = form.querySelector<HTMLInputElement>('[name="expiresAt"]');
    if (expiryField && plan.firstChargeDate) {
      const expiry = new Date(`${plan.firstChargeDate}T23:59:00`);
      if (Number.isFinite(expiry.getTime())) {
        expiry.setFullYear(expiry.getFullYear() + 1);
        const local = new Date(expiry.getTime() - expiry.getTimezoneOffset() * 60_000);
        expiryField.value = local.toISOString().slice(0, 16);
      }
    }
    maxField?.focus();
    setSuccess(
      'Plan-specific recurring authorization prefilled from the active plan (service, property, frequency, price, maximum per charge, first eligible charge date and a one-year expiration). Review the terms, then choose Create signing link. No request has been created or sent yet.',
    );
  } catch (error) {
    setAppError(friendly(error));
  }
}

async function linkSignedAuthorizationFromReview(
  customerId: string,
  button: HTMLElement,
): Promise<void> {
  const signatureId = button.dataset.signatureId ?? '';
  const signingRequestId = button.dataset.signingRequestId ?? '';
  const planId = button.dataset.planId ?? '';
  const collectionTiming = button.dataset.collectionTiming ?? 'after_service';
  const root = button.closest<HTMLElement>('[data-billing-reconciliation]');
  const savedPaymentMethodId =
    root?.querySelector<HTMLSelectElement>(
      `[data-signed-auth-card="${CSS.escape(signatureId)}"]`,
    )?.value ?? '';
  const plan = signedAuthorizationReviewState?.plans.find((entry) => entry.id === planId);
  const confirmed = await adminConfirm({
    title: 'Verify and link this executed authorization?',
    body: `<p>The existing signed document and its original signature will be linked as structured payment authorization evidence for <strong>${esc(plan ? `${titleCase(plan.frequency)} · ${money(plan.ongoingPriceCents)} per visit · ${plan.propertyAddress}` : planId)}</strong> (${esc(reconciliationTimingLabel(collectionTiming))}).</p><p>The original signed document, signature, execution date and SHA-256 stay unchanged. No charge is made and automatic payments are not enabled by this action. No duplicate signature is requested.</p>`,
    confirmLabel: 'Verify & link authorization',
  });
  if (!confirmed) return;
  setAppError();
  try {
    await api('/api/admin/payment-authorizations', {
      method: 'POST',
      body: JSON.stringify({
        action: 'link_signed_authorization',
        customerId,
        signingRequestId,
        signatureId,
        planId,
        collectionTiming,
        ...(savedPaymentMethodId ? { savedPaymentMethodId } : {}),
      }),
    });
    await openCustomer(customerId);
    setSuccess(
      'Executed authorization verified and linked. The original signed document was preserved. Review the structured authorization and saved card readiness; automatic payments remain unchanged until separately enabled.',
    );
  } catch (error) {
    setAppError(friendly(error));
    await loadSignedAuthorizationReview(customerId, true).catch(() => undefined);
  }
}

async function loadStripePaymentMethodInspection(customerId: string): Promise<void> {
  const root = document.querySelector<HTMLElement>(
    `[data-billing-reconciliation="${CSS.escape(customerId)}"]`,
  );
  const target = root?.querySelector<HTMLElement>('[data-stripe-reconciliation-result]');
  if (!root || !target) {
    setAppError('The Stripe reconciliation panel is not open in this customer workspace.');
    return;
  }
  target.innerHTML = '<p class="admin-muted">Checking the linked Stripe customer and saved cards (read-only, no charge)…</p>';
  try {
    const data = await api<{
      reconciliation?: {
        checkStatus?: string;
        error?: string;
        stripeCustomerId?: string | null;
        stripeConfigured?: boolean;
        associationMatched?: boolean;
        methods?: Array<Record<string, unknown>>;
        previousSuccessfulPayments?: Array<Record<string, unknown>>;
        stripePaymentIntents?: Array<Record<string, unknown>>;
      };
    }>(
      `/api/admin/payment-authorizations?view=stripe-payment-methods&customerId=${encodeURIComponent(customerId)}`,
    );
    const result = data.reconciliation ?? {};
    const errorMessages: Record<string, string> = {
      stripe_not_configured:
        'Stripe server credentials are not configured in this deployment. No saved card can be inspected or charged.',
      stripe_customer_missing:
        'This customer does not have a Stripe Customer association yet. Use Add payment method to create one through the existing Stripe-hosted workflow.',
      stripe_customer_mismatch:
        'The stored Stripe Customer association could not be verified. No saved methods were imported and no charge was made.',
      stripe_lookup_failed:
        'Stripe could not be reached or rejected the read-only lookup. No changes were made; try again later.',
      stripe_not_configured_check:
        'Stripe server credentials are not configured in this deployment.',
    };
    if (result.checkStatus !== 'checked') {
      const code = String(result.error ?? 'stripe_lookup_failed');
      target.innerHTML = `<div class="admin-record"><p class="admin-error">${esc(errorMessages[code] ?? 'The read-only Stripe inspection could not be completed. No changes were made.')}</p><p class="admin-muted">No card was created, removed, imported or charged.</p></div>`;
      return;
    }
    const methods = Array.isArray(result.methods) ? result.methods : [];
    const payments = Array.isArray(result.previousSuccessfulPayments)
      ? result.previousSuccessfulPayments
      : [];
    const canWrite = can('finance.write');
    const methodHtml = methods.length
      ? methods
          .map((method) => {
            const methodId = String(method.id ?? '');
            const eligible = method.eligible === true;
            const localStatus = String(method.localStatus ?? 'not_recorded');
            const reasonCodes: Record<string, string> = {
              expired: 'Expired card',
              removed_locally: 'Previously removed in this workspace',
              customer_mismatch: 'Card belongs to a different Stripe customer',
              not_a_card: 'Not a card payment method',
              linked_to_another_customer: 'Already linked to a different local customer',
            };
            return `<div class="admin-record">
              <p><strong>${esc(titleCase(String(method.brand ?? 'Card')))} ending in ${esc(String(method.last4 ?? ''))}</strong> <span class="admin-status">${eligible ? 'Eligible existing Stripe method' : 'Not eligible'}</span></p>
              <p class="admin-muted">Expires ${esc(String(method.expMonth ?? '').padStart(2, '0'))}/${esc(String(method.expYear ?? ''))}${method.billingName ? ` · Billing name: ${esc(String(method.billingName))}` : ''} · Workspace status: ${esc(titleCase(localStatus.replaceAll('_', ' ')))}</p>
              ${eligible ? '' : `<p class="admin-muted">${esc(reasonCodes[String(method.ineligibleReason ?? '')] ?? 'This card is not eligible for reconciliation.')}</p>`}
              ${eligible && canWrite && localStatus !== 'active' ? `<div class="admin-actions"><button class="btn btn--secondary btn--small" type="button" data-admin-action="billing-reconcile-stripe-method" data-id="${esc(customerId)}" data-method-id="${esc(methodId)}">Reconcile this existing Stripe card</button></div>` : ''}
              ${eligible && localStatus === 'active' ? '<p class="admin-muted">Already reconciled into the Billing workspace.</p>' : ''}
            </div>`;
          })
          .join('')
      : '<p class="admin-muted">No saved card payment methods are attached to the linked Stripe customer.</p>';
    const previousHtml = payments.length
      ? `<p class="admin-muted">Previous successful Stripe payment(s): ${payments
          .map(
            (payment) =>
              `${esc(money(Number(payment.amountCents ?? 0)))} on ${esc(dateTime(String(payment.receivedAt ?? '')))}`,
          )
          .join(' · ')}. Historical payments are evidence of payment only, never saved-card consent or recurring authorization.</p>`
      : '';
    const intents = Array.isArray(result.stripePaymentIntents) ? result.stripePaymentIntents : [];
    const intentHtml =
      intents.length > 0
        ? `<details class="admin-detail-toggle"><summary>Recent Stripe PaymentIntents inspected (${intents.length})</summary><div class="admin-history">${intents
            .map(
              (intent) =>
                `<div class="admin-record"><p><strong>${esc(titleCase(String(intent.status ?? '')))} · ${esc(money(Number(intent.amount ?? 0)))}</strong> <span class="admin-muted">· ${esc(String(intent.brand ?? 'card'))} ending ${esc(String(intent.last4 ?? ''))} · attached saved method: ${intent.attachedAsSavedMethod === true ? 'yes' : 'no'}</span></p></div>`,
            )
            .join('')}</div></details>`
        : '';
    const noEligible = !methods.some((method) => method.eligible === true);
    target.innerHTML = `<div class="admin-record">
      <p><strong>Stripe customer association verified</strong> · ${esc(String(result.stripeCustomerId ?? ''))}</p>
      <p class="admin-muted">Read-only inspection. No charge was created. Only payment methods already attached to this Stripe customer can be reconciled.</p>
      ${methodHtml}
      ${noEligible ? `<p class="admin-warning">No eligible reusable saved payment method was found on this Stripe customer. ${canWrite ? 'Use the existing Stripe-hosted Add payment method workflow to enroll a card.' : 'An authorized finance user can use the existing Stripe-hosted Add payment method workflow.'}</p>${canWrite ? `<div class="admin-actions"><button class="btn btn--secondary btn--small" type="button" data-admin-action="billing-add-method" data-id="${esc(customerId)}">Add payment method (Stripe-hosted)</button></div>` : ''}` : ''}
      ${previousHtml}${intentHtml}
    </div>`;
  } catch (error) {
    target.innerHTML = `<p class="admin-error">${esc(friendly(error))}</p>`;
    setAppError(friendly(error));
  }
}

async function reconcileExistingStripeCard(
  customerId: string,
  paymentMethodId: string,
): Promise<void> {
  const confirmed = await adminConfirm({
    title: 'Reconcile this existing Stripe card?',
    body: '<p>Only a card already attached to this customer’s verified Stripe Customer will be recorded in the local Billing workspace. Full card numbers are never stored, no charge is made, and no automatic-payment preference is changed.</p><p>The server will re-check the Stripe customer association, card ownership and expiration before saving.</p>',
    confirmLabel: 'Reconcile existing card',
  });
  if (!confirmed) return;
  setAppError();
  try {
    await api('/api/admin/payment-authorizations', {
      method: 'POST',
      body: JSON.stringify({
        action: 'reconcile_payment_method',
        customerId,
        paymentMethodId,
      }),
    });
    await openCustomer(customerId);
    setSuccess(
      'Existing Stripe card reconciled into the Billing workspace. No charge was made and automatic payments remain unchanged.',
    );
  } catch (error) {
    setAppError(friendly(error));
  }
}

async function openHostedCardSetupForAuthorization(
  customerId: string,
  authorizationId: string,
): Promise<void> {
  setAppError();
  try {
    const result = await api<{ url: string; sessionId: string; enrollmentId: string }>(
      '/api/admin/payment-authorizations',
      {
        method: 'POST',
        body: JSON.stringify({
          action: 'create_card_setup',
          customerId,
          authorizationId,
        }),
      },
    );
    const target = document.querySelector<HTMLElement>('[data-billing-auth-result]');
    if (target) {
      target.innerHTML = `<div class="admin-record"><p><strong>Secure card setup link created for this authorization</strong></p><p><a href="${esc(result.url)}" target="_blank" rel="noopener noreferrer">Open Stripe-hosted card setup</a></p><p class="admin-muted">Only a customer-completed Stripe-hosted setup can save a card. No charge is made and automatic payments are not enabled.</p></div>`;
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    setSuccess('Secure Stripe-hosted card setup link created. No card was saved and no charge was initiated.');
  } catch (error) {
    setAppError(friendly(error));
  }
}

document.addEventListener('click', (event) => {
  const target = (event.target as HTMLElement).closest<HTMLElement>('[data-admin-action]');
  const newCustomer = (event.target as HTMLElement).closest<HTMLElement>('[data-admin-customer-new]');
  if (newCustomer) { renderCustomerCreate(); return; }
  const revokeOthers = (event.target as HTMLElement).closest<HTMLElement>('[data-admin-revoke-others]');
  if (revokeOthers) { void action('/api/admin/accounts', { action: 'revoke_others' }); return; }
  const giftAction = (event.target as HTMLElement).closest<HTMLElement>('[data-gift-action]');
  if (giftAction) {
    renderGiftAction(giftAction.dataset.giftCode ?? '', giftAction.dataset.giftAction ?? 'redeem');
    return;
  }
  if (!target) return;
  const actionName = target.dataset.adminAction ?? '';
  const id = target.dataset.id ?? '';
  if (actionName === 'leads-page') {
    leadPage.offset = Number(target.dataset.offset ?? 0) || 0;
    void loadLeads().catch((error) => setAppError(friendly(error)));
    return;
  }
  if (actionName === 'customers-page') {
    customerPage.offset = Number(target.dataset.offset ?? 0) || 0;
    void loadCustomers().catch((error) => setAppError(friendly(error)));
    return;
  }
  if (actionName === 'careers-page') {
    careerPage.offset = Number(target.dataset.offset ?? 0) || 0;
    void loadCareers().catch((error) => setAppError(friendly(error)));
    return;
  }
  if (actionName === 'invoices-page') {
    financePage.offset = Number(target.dataset.offset ?? 0) || 0;
    void loadFinance().catch((error) => setAppError(friendly(error)));
    return;
  }
  if (actionName === 'audit-page') {
    auditPage.offset = Number(target.dataset.offset ?? 0) || 0;
    void loadSettings().catch((error) => setAppError(friendly(error)));
    return;
  }
  if (actionName === 'dispatch-run-analysis') { void dispatchAction({ action: 'run_analysis' }); return; }
  if (actionName === 'dispatch-run-auto') {
    void adminConfirm({ title: 'Automatically staff eligible jobs?', body: '<p>Existing assignments and customer times will not change.</p>', confirmLabel: 'Run automatic staffing' }).then((ok) => {
      if (ok) void dispatchAction({ action: 'run_automatic' });
    });
    return;
  }
  if (actionName === 'dispatch-add-timeoff') {
    const form = dispatchProfileForm();
    if (!form) return;
    const data = new FormData(form);
    const memberId = String(data.get('memberId') ?? '');
    const from = String(data.get('unavailableFrom') ?? '');
    const to = String(data.get('unavailableTo') ?? '');
    if (!memberId || !from || !to) {
      dispatchResult('Choose a team member and both unavailability times.', 'error');
      return;
    }
    void dispatchAction({
      action: 'add_time_off',
      memberId,
      from,
      to,
      reason: String(data.get('unavailableReason') ?? ''),
    });
    return;
  }
  if (actionName === 'dispatch-assign') {
    const memberIds = [...document.querySelectorAll<HTMLInputElement>(
      `[data-dispatch-crew-member="${CSS.escape(id)}"]:checked`,
    )].map((input) => input.value);
    if (memberIds.length === 0) {
      setAppError('Select at least one dispatch-ready cleaner for this job.');
      return;
    }
    const names = memberIds.map((memberId) => dispatchMemberName(memberId)).join(', ');
    void adminConfirm({ title: 'Assign this crew?', body: `<p>Assign <strong>${esc(names)}</strong> as the crew for this unassigned job? The server validates the exact crew set, travel, branch and calendar. Customer appointment times will not change.</p>`, confirmLabel: 'Assign crew' }).then((ok) => {
      if (ok) void dispatchAction({ action: 'assign_job', appointmentId: id, teamMemberIds: memberIds });
    });
    return;
  }
  if (actionName === 'dispatch-retry-calendar') { void dispatchAction({ action: 'retry_calendar', decisionId: id }); return; }
  if (actionName === 'dispatch-approve') { void dispatchAction({ action: 'approve_recommendation', decisionId: id }); return; }
  if (actionName === 'dispatch-reject') { void dispatchAction({ action: 'reject_recommendation', decisionId: id }); return; }
  if (actionName === 'dispatch-defer') { void dispatchAction({ action: 'defer_recommendation', decisionId: id }); return; }
  if (actionName === 'careers-refresh') { void loadCareers().catch((error) => setAppError(friendly(error))); return; }
  if (actionName === 'address-reviews-refresh') { void loadAddressReviews().catch((error) => setAppError(friendly(error))); return; }
  if (actionName === 'address-review-save') {
    const status = document.querySelector<HTMLSelectElement>(`[data-address-review-status="${id}"]`)?.value ?? 'new';
    const adminNotes = document.querySelector<HTMLTextAreaElement>(`[data-address-review-notes="${id}"]`)?.value ?? '';
    void api('/api/admin/address-reviews', { method: 'POST', body: JSON.stringify({ id, status, adminNotes }) })
      .then(() => loadAddressReviews())
      .then(() => setSuccess('Address review updated.'))
      .catch((error) => setAppError(friendly(error)));
    return;
  }

  if (actionName === 'career-open') { void openCareer(id).catch((error) => setAppError(friendly(error))); return; }
  if (actionName === 'recruitment-options-refresh') { void loadRecruitmentOptions().catch((error) => setAppError(friendly(error))); return; }
  if (actionName === 'recruitment-opportunity-save') {
    const select = document.querySelector<HTMLSelectElement>(`[data-recruitment-status="${id.replaceAll('"', '')}"]`);
    const status = select?.value ?? '';
    void api('/api/admin/careers', { method: 'POST', body: JSON.stringify({ action: 'update_opportunity', id, status }) })
      .then(() => loadRecruitmentOptions())
      .then(() => setSuccess('Recruitment opportunity updated.'))
      .catch((error) => setAppError(friendly(error)));
    return;
  }
  if (actionName === 'career-ack') {
    void adminConfirm({ title: 'Send application acknowledgment?', body: '<p>This sends the owner-approved branded acknowledgment to the applicant. It does not imply hiring or an interview.</p>', confirmLabel: 'Send acknowledgment' }).then((ok) => {
      if (!ok) return;
      return api('/api/admin/careers', { method: 'POST', body: JSON.stringify({ action: 'resend_acknowledgment', applicationId: id }) })
        .then(() => {
          setSuccess('Application acknowledgment accepted by the provider.');
          return openCareer(id);
        })
        .catch((error) => setAppError(friendly(error)));
    });
    return;
  }  if (actionName === 'career-convert') {
    void adminConfirm({ title: 'Create an employee profile?', body: '<p>This transfers the applicant information and creates onboarding tasks. No employee portal access is granted automatically.</p>', confirmLabel: 'Create employee' }).then((ok) => {
      if (!ok) return;
      return api<{ ok?: boolean; teamMemberId?: string }>('/api/admin/careers', { method: 'POST', body: JSON.stringify({ action: 'convert_to_employee', applicationId: id }) })
      .then((result) => {
        setSuccess('Employee profile created. Complete onboarding, agreements and training in Employees & Payroll.');
        return openCareer(id).then(() => {
          if (result.teamMemberId) {
            window.dispatchEvent(new CustomEvent('ss-admin-open-employee', { detail: { id: result.teamMemberId } }));
          }
        });
      })
      .catch((error) => setAppError(friendly(error)));
    });
    return;
  }
  if (actionName === 'career-open-employee') {
    window.dispatchEvent(new CustomEvent('ss-admin-open-employee', { detail: { id } }));
    return;
  }
  if (actionName === 'time-load') void loadTimekeeping();
  if (actionName === 'time-export') {
    const week = document.querySelector<HTMLInputElement>('[data-time-week]')?.value ?? '';
    void fetch(`/api/admin/timekeeping?export=csv${week ? `&weekStart=${encodeURIComponent(week)}` : ''}`, {
      credentials: 'same-origin',
      headers: { Accept: 'text/csv' },
    })
      .then(async (response) => {
        if (!response.ok) throw new Error('export_failed');
        const blob = await response.blob();
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = `sparkling-standard-timecards-${week || 'week'}.csv`;
        link.click();
        URL.revokeObjectURL(link.href);
      })
      .catch((error) => setAppError(friendly(error)));
  }
  if (actionName === 'time-edit') {
    const interval = timeIntervals.find((entry) => entry.id === id);
    const correctionForm = document.querySelector<HTMLFormElement>('[data-form="time-correct"]');
    if (interval && correctionForm) {
      const field = (name: string) => correctionForm.querySelector<HTMLInputElement | HTMLSelectElement>(`[name="${name}"]`);
      const intervalId = field('intervalId') as HTMLInputElement | null;
      if (intervalId) intervalId.value = id;
      const start = field('startedAt') as HTMLInputElement | null;
      const end = field('endedAt') as HTMLInputElement | null;
      const kind = field('kind') as HTMLSelectElement | null;
      const rate = field('rateType') as HTMLSelectElement | null;
      const paid = correctionForm.querySelector<HTMLInputElement>('input[name="paid"]');
      const travel = correctionForm.querySelector<HTMLInputElement>('input[name="travel"]');
      if (start) start.value = centralInputValue(interval.started_at);
      if (end) end.value = centralInputValue(interval.ended_at);
      if (kind) kind.value = String(interval.kind ?? 'work');
      if (rate) rate.value = String(interval.rate_type ?? 'regular');
      if (paid) paid.checked = Boolean(Number(interval.paid));
      if (travel) travel.checked = Number(interval.is_travel) === 1;
      correctionForm.closest('details')?.setAttribute('open', '');
      correctionForm.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }
  if (actionName === 'time-review') {
    void action('/api/admin/timekeeping', { action: 'review_correction', correctionId: id, approve: target.dataset.approve === 'yes' });
  }
  if (actionName === 'alert-document-open') {
    void loadView('documents')
      .then(() => openDocumentRequest(id))
      .catch((error) => setAppError(friendly(error)));
    return;
  }
  if (actionName === 'alert-invoice-open') {
    void loadView('finance')
      .then(() => openInvoice(id))
      .catch((error) => setAppError(friendly(error)));
    return;
  }
  if (actionName === 'request-open') void openRequest(id).catch((error) => setAppError(friendly(error)));
  if (actionName === 'customer-edit') { document.querySelector<HTMLDetailsElement>('[data-customer-edit]')?.setAttribute('open', ''); }
  if (actionName === 'request-close') { const detail = document.querySelector<HTMLElement>('[data-admin-request-detail]'); if (detail) { detail.hidden = true; detail.innerHTML = ''; } }
  if (actionName === 'customer-open') {
    void (currentView === 'customers' ? Promise.resolve() : loadView('customers'))
      .then(() => openCustomer(id))
      .catch((error) => setAppError(friendly(error)));
  }
  if (actionName === 'automatic-payments-toggle') {
    setAppError();
    const enabled = target.dataset.enabled === 'true';
    void api<{ automaticPayments?: Record<string, unknown> }>('/api/admin/payment-authorizations', {
      method: 'POST',
      body: JSON.stringify({ action: 'set_automatic_payments', customerId: id, enabled }),
    })
      .then(() => {
        setSuccess(
          enabled
            ? 'Automatic payments enabled. No charge was initiated.'
            : 'Automatic payments disabled. Manual invoice payments remain available.',
        );
        return openCustomer(id);
      })
      .catch((error) => setAppError(friendly(error)));
    return;
  }
  if (actionName === 'billing-card-setup-auth') {
    void openHostedCardSetupForAuthorization(
      id || openCustomerId,
      target.dataset.authorizationId ?? '',
    );
    return;
  }
  if (actionName === 'billing-reconcile-signed') {
    void loadSignedAuthorizationReview(id || openCustomerId, true);
    return;
  }
  if (actionName === 'billing-inspect-stripe') {
    void loadStripePaymentMethodInspection(id || openCustomerId);
    return;
  }
  if (actionName === 'billing-link-signed-authorization') {
    void linkSignedAuthorizationFromReview(id || openCustomerId, target);
    return;
  }
  if (actionName === 'billing-prefill-revised-authorization') {
    void prefillRevisedAuthorization(
      id || openCustomerId,
      target.dataset.planId ?? '',
      target.dataset.collectionTiming ?? 'after_service',
    );
    return;
  }
  if (actionName === 'billing-reconcile-stripe-method') {
    void reconcileExistingStripeCard(id || openCustomerId, target.dataset.methodId ?? '');
    return;
  }
  if (actionName === 'billing-charge-card') {
    openChargeDialog({ mode: 'new_charge' });
    return;
  }
  if (actionName === 'billing-collect-invoice') {
    openChargeDialog({ mode: 'invoice', invoiceId: target.dataset.invoiceId ?? '' });
    return;
  }
  if (actionName === 'billing-add-method') {
    setAppError();
    void api<{ url: string; sessionId: string; enrollmentId: string }>('/api/admin/payment-authorizations', {
      method: 'POST',
      body: JSON.stringify({ action: 'create_card_setup', customerId: id || openCustomerId }),
    })
      .then((result) => {
        const host = document.querySelector<HTMLElement>('[data-payment-method-result]');
        if (host) {
          host.innerHTML = `<div class="admin-record"><p><strong>Secure card setup link created</strong></p><p><a href="${esc(result.url)}" target="_blank" rel="noopener noreferrer">Open secure hosted card setup</a></p><p class="admin-muted">Send this single-purpose link to the customer or open it in a private browser. The customer enters card details only on Stripe's hosted page. No card is saved and no charge is made until the customer completes setup; saving a card does not authorize a charge by itself.</p></div>`;
          host.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
        setSuccess('Secure card setup link created. No card was saved and no charge was initiated.');
      })
      .catch((error) => setAppError(friendly(error)));
    return;
  }
  if (actionName === 'payment-method-default') {
    setAppError();
    void api('/api/admin/payment-authorizations', {
      method: 'POST',
      body: JSON.stringify({
        action: 'set_default_payment_method',
        customerId: id,
        paymentMethodId: target.dataset.methodId ?? '',
      }),
    })
      .then(() => {
        setSuccess('Default payment method updated. This does not authorize a charge.');
        return openCustomer(id);
      })
      .catch((error) => setAppError(friendly(error)));
    return;
  }
  if (actionName === 'payment-method-remove') {
    const methodId = target.dataset.methodId ?? '';
    const method = openBillingContext?.methods.find((entry) => String(entry.id) === methodId);
    void adminConfirm({
      title: 'Remove this saved payment method?',
      body: `<p>${esc(titleCase(String(method?.brand ?? 'Card')))} ending in ${esc(String(method?.last4 ?? ''))} will be marked removed and can no longer be charged. Historical payments, receipts, authorization documents and audit evidence are preserved.</p>`,
      confirmLabel: 'Remove payment method',
      danger: true,
    }).then((confirmed) => {
      if (!confirmed) return;
      return api('/api/admin/payment-authorizations', {
        method: 'POST',
        body: JSON.stringify({
          action: 'remove_payment_method',
          customerId: id,
          paymentMethodId: methodId,
        }),
      })
        .then(() => {
          setSuccess('Payment method removed. Historical financial records were preserved.');
          return openCustomer(id);
        })
        .catch((error) => setAppError(friendly(error)));
    });
    return;
  }
  if (actionName === 'authorization-revoke') {
    const authorizationId = target.dataset.authorizationId ?? '';
    void adminConfirm({
      title: 'Revoke this payment authorization?',
      body: '<p>Revocation immediately blocks any future card charge under this authorization. Signed document history, completed payments and receipts are preserved. This does not cancel the customer\'s recurring cleaning plan or delete saved cards.</p>',
      confirmLabel: 'Revoke authorization',
      danger: true,
    }).then((confirmed) => {
      if (!confirmed) return;
      return api('/api/admin/payment-authorizations', {
        method: 'POST',
        body: JSON.stringify({
          action: 'revoke_authorization',
          authorizationId,
          reason: 'Revoked from Customer File Billing & Payments',
        }),
      })
        .then(() => {
          setSuccess('Payment authorization revoked.');
          return openCustomer(id);
        })
        .catch((error) => setAppError(friendly(error)));
    });
    return;
  }
  if (actionName === 'billing-plan-authorization') {
    void prefillAuthorizationFromPlan(id, target.dataset.planId ?? '');
    return;
  }
  if (actionName === 'billing-regenerate-auth-link') {
    const authorizationId = target.dataset.authorizationId ?? '';
    setAppError();
    void api<{ link: string; expiresAt: string }>('/api/admin/payment-authorizations', {
      method: 'POST',
      body: JSON.stringify({ action: 'regenerate_link', authorizationId }),
    })
      .then((result) => {
        const targetEl = document.querySelector<HTMLElement>('[data-billing-auth-result]');
        if (targetEl) {
          targetEl.innerHTML = `<div class="admin-record"><p><strong>Fresh single-use signing link</strong> (expires ${esc(dateTime(result.expiresAt))})</p><p><a href="${esc(result.link)}" target="_blank" rel="noopener noreferrer">${esc(result.link)}</a></p><p class="admin-muted">The previous link, if any, is no longer valid. Signing records the customer-specific authorization only; no charge is made and automatic payments stay unchanged.</p></div>`;
          targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
        setSuccess('Fresh payment authorization signing link created. No card was saved and no charge was made.');
      })
      .catch((error) => setAppError(friendly(error)));
    return;
  }
  if (actionName === 'billing-request-authorization') {
    const details = document.querySelector<HTMLDetailsElement>('[data-authorization-request]');
    if (details) {
      details.open = true;
      details.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    return;
  }
  if (actionName === 'billing-manage-methods') {
    document.querySelector<HTMLElement>('[data-billing-methods]')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    return;
  }
  if (actionName === 'billing-review-authorizations') {
    document.querySelector<HTMLElement>('[data-billing-authorizations]')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    return;
  }
  if (actionName === 'billing-scroll-automatic') {
    document.querySelector<HTMLElement>('[data-automatic-payments]')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    return;
  }
  if (actionName === 'billing-view-history') {
    const targetSection = document.querySelector<HTMLElement>('[data-billing-see-history]');
    if (targetSection) {
      targetSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else {
      void loadView('finance').catch((error) => setAppError(friendly(error)));
    }
    return;
  }
  if (actionName === 'benefit-preview') void previewCustomerBenefit(id, target.dataset.code ?? 'FRIENDS15');
  if (actionName === 'benefit-apply') void applyCustomerBenefit(id, target.dataset.code ?? 'FRIENDS15');
  if (actionName === 'benefit-remove') void removeCustomerBenefit(id, target.dataset.benefitId ?? '');
  if (actionName === 'contact-primary') {
    void api('/api/admin/customers', {
      method: 'POST',
      body: JSON.stringify({ action: 'set_primary_contact', customerId: id, contactId: target.dataset.contactId ?? '' }),
    }).then(() => openCustomer(id)).catch((error) => setAppError(friendly(error)));
  }
  if (actionName === 'contact-correct') {
    void adminPrompt({
      title: 'Correct contact value',
      body: `<p>Update this ${esc(String(target.dataset.contactKind ?? 'contact'))} privately. Selecting a primary is a separate action.</p>`,
      label: 'Corrected value',
      value: String(target.dataset.contactValue ?? ''),
      confirmLabel: 'Save correction',
      danger: false,
    }).then((value) => {
      if (!value) return;
      return api('/api/admin/customers', {
        method: 'POST',
        body: JSON.stringify({ action: 'update_contact', customerId: id, contactId: target.dataset.contactId ?? '', value }),
      }).then(() => openCustomer(id));
    }).catch((error) => setAppError(friendly(error)));
  }
  if (actionName === 'customer-create') renderCustomerCreate();
  if (actionName === 'customer-close') {
    const detail = document.querySelector<HTMLElement>('[data-admin-customer-detail]');
    if (detail) {
      detail.hidden = true;
      detail.innerHTML = '';
    }
    const directory = document.querySelector<HTMLElement>('[data-customer-directory]');
    if (directory) directory.hidden = false;
    document.querySelector<HTMLElement>('[data-admin-view="customers"]')?.classList.remove('admin-customer-workspace-open');
    openCustomerId = '';
    activeCustomer360 = null;
    customer360State = null;
    syncCustomerUrl('', 'overview', 'replace');
  }
  if (actionName === 'lead-save') {
    const select = document.querySelector<HTMLSelectElement>(`[data-lead-status="${CSS.escape(id)}"]`);
    void action('/api/admin/leads', { action: 'update', leadId: id, status: select?.value ?? '' });
  }
  if (actionName === 'lead-retry') void action('/api/admin/leads', { action: 'retry_notification', leadId: id });
  if (actionName === 'lead-open') {
    closePipelineDrawer();
    void openLead(id).catch((error) => setAppError(friendly(error)));
  }
  if (actionName === 'lead-commercial-packet') {
    void loadView('commercial')
      .then(() => openCommercialPacketForCustomer(id, target.dataset.email ?? ''))
      .catch((error) => setAppError(friendly(error)));
  }
  if (actionName === 'lead-close') {
    const detail = document.querySelector<HTMLElement>('[data-admin-lead-detail]');
    if (detail) { detail.hidden = true; detail.innerHTML = ''; }
  }
  if (
    actionName === 'lead-archive' ||
    actionName === 'lead-restore' ||
    actionName === 'lead-delete' ||
    actionName === 'lead-mark-test' ||
    actionName === 'lead-unmark-test' ||
    actionName === 'lead-mark-duplicate' ||
    actionName === 'lead-unmark-duplicate' ||
    actionName === 'lead-mark-converted'
  ) {
    const singular: Record<string, string> = {
      'lead-archive': 'archive',
      'lead-restore': 'restore',
      'lead-delete': 'delete',
      'lead-mark-test': 'mark_test',
      'lead-unmark-test': 'unmark_test',
      'lead-mark-duplicate': 'mark_duplicate',
      'lead-unmark-duplicate': 'unmark_duplicate',
      'lead-mark-converted': 'mark_converted',
    };
    const operation = singular[actionName] ?? 'archive';
    void (async () => {
      const deleteAction = operation === 'delete';
      const classification = ['mark_test', 'unmark_test', 'mark_duplicate', 'unmark_duplicate', 'mark_converted'].includes(operation);
      const confirmed = await adminConfirm({
        title: `${titleCase(operation.replaceAll('_', ' '))} this inquiry?`,
        body: `<p>${deleteAction ? 'Only a disposable or explicitly classified test inquiry is permanently removed. Customer, financial, agreement and completed-service history is never deleted.' : classification ? 'This changes the pipeline classification only. Customer and operational history is preserved.' : operation === 'restore' ? 'The inquiry returns to its previous pipeline status.' : 'The inquiry leaves the active queue. Historical data is preserved.'}</p>`,
        confirmLabel: titleCase(operation.replaceAll('_', ' ')),
        danger: deleteAction,
      });
      if (!confirmed) return;
      try {
        const body = classification
          ? { action: operation, leadId: id, isTest: !operation.startsWith('un'), isDuplicate: !operation.startsWith('un') }
          : { action: operation, leadId: id };
        await api('/api/admin/leads', { method: 'POST', body: JSON.stringify(body) });
        setSuccess(`Inquiry ${titleCase(operation.replaceAll('_', ' ')).toLowerCase()}.`);
        await loadLeads();
      } catch (error) {
        setAppError(friendly(error));
      }
    })();
  }
  if (actionName === 'lead-test-preview') {
    void previewTestLeads();
  }
  if (actionName === 'lead-test-apply') {
    void applyTestPreview();
  }  if (actionName === 'lead-select-visible') {
    for (const lead of loadedLeads) selectedLeadIds.add(String(lead.id));
    renderLeadRows();
  }
  if (actionName === 'lead-clear-selection') {
    selectedLeadIds.clear();
    renderLeadRows();
  }
  if (actionName === 'lead-bulk') {
    void leadBulkAction((target.dataset.operation ?? 'archive') as LeadBulkOperation);
  }
  if (actionName === 'recurring-save') {
    const select = document.querySelector<HTMLSelectElement>(`[data-recurring-status="${CSS.escape(id)}"]`);
    const start = document.querySelector<HTMLInputElement>(`[data-recurring-start="${CSS.escape(id)}"]`);
    const hoursInput = document.querySelector<HTMLInputElement>(`[data-recurring-hours="${CSS.escape(id)}"]`);
    const minutesInput = document.querySelector<HTMLSelectElement>(`[data-recurring-minutes="${CSS.escape(id)}"]`);
    const crew = document.querySelector<HTMLSelectElement>(`[data-recurring-crew="${CSS.escape(id)}"]`);
    const window = document.querySelector<HTMLSelectElement>(`[data-recurring-window="${CSS.escape(id)}"]`);
    const startDate = document.querySelector<HTMLInputElement>(`[data-recurring-start-date="${CSS.escape(id)}"]`);
    const frequency = document.querySelector<HTMLSelectElement>(`[data-recurring-frequency="${CSS.escape(id)}"]`);
    const price = document.querySelector<HTMLInputElement>(`[data-recurring-price="${CSS.escape(id)}"]`);
    const durationMinutes = (Number(hoursInput?.value ?? 0) || 0) * 60 + (Number(minutesInput?.value ?? 0) || 0);
    if (durationMinutes < 30) {
      setAppError('Enter a cleaning duration of at least 30 minutes.');
      return;
    }
    const ongoingPrice = Number(price?.value ?? '');
    if (!Number.isFinite(ongoingPrice) || ongoingPrice < 0) {
      setAppError('Enter a valid base cleaning price per visit.');
      return;
    }
    if (!startDate?.value) {
      setAppError('Choose the next intended service date before saving the recurring plan.');
      return;
    }
    const crewSize = Number(crew?.value ?? 1) || 1;
    const teamMemberIds = Array.from(
      document.querySelectorAll<HTMLInputElement>(
        `[data-recurring-team-member="${CSS.escape(id)}"]:checked`,
      ),
    ).map((input) => input.value);
    if (teamMemberIds.length > 0 && teamMemberIds.length !== crewSize) {
      setAppError(
        `Select exactly ${crewSize} assigned crew member${crewSize === 1 ? '' : 's'}, or leave every crew box unchecked to auto-assign.`,
      );
      return;
    }
    setAppError();
    void api<{
      scheduling?: string;
      sync?: { conflicts?: Array<{ date?: string; reason?: string }>; errors?: string[] };
    }>('/api/admin/operations', {
      method: 'POST',
      body: JSON.stringify({
        action: 'update_recurring',
        planId: id,
        status: select?.value ?? '',
        frequency: frequency?.value ?? '',
        ongoingPrice: ongoingPrice.toFixed(2),
        startDate: startDate.value,
        window: window?.value ?? '',
        startTime: start?.value ?? '',
        durationMinutes,
        crewSize,
        teamMemberIds,
      }),
    })
      .then(async (result) => {
        await loadRecurring();
        if (result.scheduling === 'needs_attention') {
          const affected = [
            ...(result.sync?.conflicts ?? []).map(
              (conflict) => `${conflict.date ?? 'date'}: ${recurringReasonLabel(conflict.reason ?? '')}`,
            ),
            ...(result.sync?.errors ?? []).map((error) => recurringSyncDetail(error)),
          ].join(' · ');
          setAppError(
            `Recurring plan saved, but scheduling still needs attention${affected ? ` — ${affected}` : ''}. Choose the next intended future service date and save again, or review the plan conflict detail. Historical records were preserved.`,
          );
        } else {
          setSuccess('Recurring plan saved. The recurring schedule and plan settings are current.');
        }
      })
      .catch((error) => {
        setAppError(friendly(error));
        void loadRecurring().catch(() => undefined);
      });
  }
  if (actionName === 'recurring-addon-add') {
    const form = document.querySelector<HTMLFormElement>(
      `[data-recurring-addon-form="${CSS.escape(id)}"]`,
    );
    if (!form) return;
    const data = new FormData(form);
    const name = String(data.get('addonName') ?? '').trim();
    const price = Number(data.get('addonPrice') ?? '');
    const duration = Number(data.get('addonDuration') ?? '0');
    const quantity = Number(data.get('addonQuantity') ?? '1');
    if (!name) {
      setAppError('Enter the recurring item name.');
      return;
    }
    if (!Number.isFinite(price) || price < 0) {
      setAppError('Enter a valid price for the recurring item.');
      return;
    }
    if (!Number.isFinite(duration) || duration < 0) {
      setAppError('Enter a valid duration for the recurring item.');
      return;
    }
    setAppError();
    setSuccess();
    void api<{ sync?: { ok?: boolean; status?: string; errors?: string[]; conflicts?: Array<{ date?: string; reason?: string }> } }>(
      '/api/admin/operations',
      {
        method: 'POST',
        body: JSON.stringify({
          action: 'add_recurring_addon',
          planId: id,
          name,
          serviceCode: String(data.get('addonServiceCode') ?? '').trim(),
          quantity,
          unitPriceCents: Math.round(price * 100),
          durationMinutes: duration,
          taxTreatment: String(data.get('addonTaxTreatment') ?? 'unresolved'),
        }),
      },
    )
      .then(async (result) => {
        await loadRecurring();
        if (result.sync && result.sync.ok === false) {
          setAppError('Recurring item saved. Existing scheduling needs attention; review the plan status.');
        } else {
          setSuccess('Recurring item added. Future visits include its duration and invoice line.');
        }
      })
      .catch((error) => setAppError(friendly(error)));
  }
  if (actionName === 'recurring-addon-tax') {
    const select = document.querySelector<HTMLSelectElement>(
      `[data-recurring-addon-tax-select="${CSS.escape(id)}"]`,
    );
    const taxTreatment = select?.value ?? '';
    if (taxTreatment !== 'taxable' && taxTreatment !== 'exempt') {
      setAppError('Choose Taxable or Exempt before resolving the add-on tax treatment.');
      return;
    }
    setAppError();
    setSuccess();
    void api('/api/admin/payment-authorizations', {
      method: 'POST',
      body: JSON.stringify({
        action: 'resolve_recurring_addon_tax',
        addonId: id,
        taxTreatment,
      }),
    })
      .then(async () => {
        await loadRecurring();
        setSuccess('Recurring add-on tax treatment resolved for affected visits. No prices or scope were changed.');
      })
      .catch((error) => setAppError(friendly(error)));
  }
  if (actionName === 'recurring-resolve-tax') {
    const appointmentId = target.dataset.appointmentId ?? '';
    const addonId = target.dataset.addonId ?? '';
    const row = target.closest<HTMLElement>('[data-recurring-tax-row]');
    const taxTreatment = row?.querySelector<HTMLSelectElement>('[data-recurring-visit-tax]')?.value ?? '';
    if (!appointmentId || !addonId) return;
    if (taxTreatment !== 'taxable' && taxTreatment !== 'exempt') {
      setAppError('Choose Taxable or Exempt before resolving the visit tax treatment.');
      return;
    }
    setAppError();
    setSuccess();
    void api('/api/admin/payment-authorizations', {
      method: 'POST',
      body: JSON.stringify({
        action: 'resolve_recurring_visit_tax',
        appointmentId,
        addonId,
        taxTreatment,
      }),
    })
      .then(async () => {
        await loadRecurring();
        setSuccess('Visit add-on tax treatment resolved. No prices or scope were changed.');
      })
      .catch((error) => setAppError(friendly(error)));
  }
  if (actionName === 'recurring-addon-remove') {
    if (!id) return;
    void adminConfirm({
      title: 'Remove this recurring add-on?',
      body: '<p>Future visits and future invoices will no longer include this item. Existing invoices, signed documents and add-on history are preserved.</p>',
      confirmLabel: 'Remove add-on',
      danger: true,
    }).then((confirmed) => {
      if (!confirmed) return;
      setAppError();
      setSuccess();
      void api('/api/admin/operations', {
        method: 'POST',
        body: JSON.stringify({ action: 'remove_recurring_addon', addonId: id }),
      })
        .then(async () => {
          await loadRecurring();
          setSuccess('Recurring add-on removed prospectively. History was preserved.');
        })
        .catch((error) => setAppError(friendly(error)));
    });
  }
  if (actionName === 'recurring-occurrences') {
    void loadRecurringOccurrences(id).catch((error) => setAppError(friendly(error)));
  }
  if (actionName === 'recurring-sync') {
    setAppError();
    void api<{
      sync?: { ok?: boolean; status?: string; errors?: string[]; conflicts?: Array<{ date?: string; reason?: string }> };
    }>('/api/admin/operations', {
      method: 'POST',
      body: JSON.stringify({ action: 'sync_recurring', planId: id, cancelSuperseded: false }),
    })
      .then(async (result) => {
        await loadRecurring();
        await loadRecurringOccurrences(id).catch(() => undefined);
        if (result.sync && result.sync.ok === false) {
          const detail = [
            ...(result.sync.errors ?? []).map((error) => recurringSyncDetail(error)),
            ...(result.sync.conflicts ?? []).map((conflict) => recurringSyncDetail(`${conflict.date ?? ''}:${conflict.reason ?? ''}`)),
          ].filter(Boolean).join(' · ');
          setAppError(`Synchronization still needs attention${detail ? ` — ${detail}` : ''}.`);
        }
      })
      .catch((error) => setAppError(friendly(error)));
  }
  if (actionName === 'recurring-occurrence-skip') {
    void action('/api/admin/operations', {
      action: 'update_occurrence',
      occurrenceAction: 'skip',
      planId: target.dataset.plan ?? '',
      occurrenceId: id,
    }).then(() => loadRecurringOccurrences(target.dataset.plan ?? ''));
  }
  if (actionName === 'recurring-occurrence-reschedule') {
    const row = target.closest('tr');
    const date = row?.querySelector<HTMLInputElement>('[data-occurrence-date]')?.value ?? '';
    const startTime = row?.querySelector<HTMLInputElement>('[data-occurrence-time]')?.value ?? '';
    void action('/api/admin/operations', {
      action: 'update_occurrence',
      occurrenceAction: 'reschedule',
      planId: target.dataset.plan ?? '',
      occurrenceId: id,
      date,
      startTime,
    }).then(() => loadRecurringOccurrences(target.dataset.plan ?? ''));
  }
  if (actionName === 'team-save') {
    const qualification = document.querySelector<HTMLSelectElement>(`[data-team-qualification="${CSS.escape(id)}"]`);
    const bookable = document.querySelector<HTMLInputElement>(`[data-team-bookable="${CSS.escape(id)}"]`);
    void action('/api/admin/operations', {
      action: 'update_team',
      memberId: id,
      isSolo: qualification?.value === 'solo',
      isLead: qualification?.value === 'lead',
      isBookable: bookable?.checked ?? true,
    });
  }
  if (actionName === 'jobs-refresh') {
    void loadJobs().catch((error) => setAppError(friendly(error)));
  }  if (actionName === 'job-save') {
    const select = document.querySelector<HTMLSelectElement>(`[data-job-status="${CSS.escape(id)}"]`);
    void action('/api/admin/operations', { action: 'job_status', appointmentId: id, status: select?.value ?? '' });
  }
  if (actionName === 'job-assign') {
    const select = document.querySelector<HTMLSelectElement>(`[data-job-team="${CSS.escape(id)}"]`);
    if (select?.value) void action('/api/admin/operations', { action: 'assign_team', appointmentId: id, teamMemberIds: [select.value] });
  }
  if (actionName === 'document-updates-refresh') {
    void loadDocumentUpdates().catch((error) => setAppError(friendly(error)));
  }
  if (actionName === 'document-update-ack') {
    const materialChange = target.dataset.material === 'yes';
    const note =
      document.querySelector<HTMLTextAreaElement>(
        `[data-document-update-note="${CSS.escape(id)}"]`,
      )?.value.trim() ?? '';
    void api('/api/admin/documents', {
      method: 'POST',
      body: JSON.stringify({ action: 'acknowledge_update', templateId: id, materialChange, note }),
    })
      .then(() => {
        documentResult(
          materialChange
            ? 'Revision acknowledged as a material change. Review the queue before sending any re-signing request.'
            : 'Revision acknowledged as a formatting or nonmaterial change.',
        );
        return loadDocuments();
      })
      .catch((error) => setAppError(friendly(error)));
  }
  if (actionName === 'document-update-compose') {
    prefillComposerFromUpdate(target.dataset.customer ?? '', target.dataset.packet ?? '');
  }
  if (actionName === 'document-approve') void action('/api/admin/documents', { action: 'approve_template', templateId: id });
  if (actionName === 'document-retire') void action('/api/admin/documents', { action: 'retire_template', templateId: id });
  if (actionName === 'document-edit') void openDraftInEditor(id).catch((error) => setAppError(friendly(error)));
  if (actionName === 'document-revise') void startDocumentRevision(id).catch((error) => setAppError(friendly(error)));
  if (actionName === 'document-history') void showTemplateHistory(id).catch((error) => setAppError(friendly(error)));
  if (actionName === 'document-duplicate') {
    void api('/api/admin/documents', { method: 'POST', body: JSON.stringify({ action: 'duplicate_template', templateId: id }) })
      .then(() => { documentResult('Template duplicated as a draft.'); return loadDocuments(); })
      .catch((error) => setAppError(friendly(error)));
  }
  if (actionName === 'document-restore') {
    void api('/api/admin/documents', { method: 'POST', body: JSON.stringify({ action: 'restore_template', templateId: id }) })
      .then(() => { documentResult('Template restored to draft review.'); return loadDocuments(); })
      .catch((error) => setAppError(friendly(error)));
  }
  if (actionName === 'document-family-history') {
    void showFamilyHistory(target.dataset.family ?? '').catch((error) => setAppError(friendly(error)));
  }
  if (actionName === 'document-family-history-close') {
    const panel = document.querySelector<HTMLElement>('[data-document-family-history]');
    if (panel) panel.innerHTML = '';
  }
  if (actionName === 'document-family-archive') {
    const familyKey = target.dataset.family ?? '';
    void adminConfirm({
      title: 'Archive this document family?',
      body: '<p>The family will leave the normal document library and packet selectors. Approved versions, signed records and executed copies are preserved unchanged. Restore it from History &amp; archive when needed.</p>',
      confirmLabel: 'Archive document family',
    }).then((confirmed) => {
      if (!confirmed) return;
      return api('/api/admin/documents', {
        method: 'POST',
        body: JSON.stringify({ action: 'archive_family', familyKey }),
      })
        .then(() => { documentResult('Document family archived. History and executed copies are preserved.'); return loadDocuments(); })
        .catch((error) => setAppError(friendly(error)));
    });
  }
  if (actionName === 'document-family-restore') {
    const familyKey = target.dataset.family ?? '';
    void api('/api/admin/documents', {
      method: 'POST',
      body: JSON.stringify({ action: 'restore_family', familyKey }),
    })
      .then(() => { documentResult('Document family restored to the active library.'); return loadDocuments(); })
      .catch((error) => setAppError(friendly(error)));
  }
  if (actionName === 'document-delete-draft') {
    void adminConfirm({
      title: 'Delete this draft?',
      body: '<p>Only an unreferenced draft is deleted. The current approved document, packet links and every executed signature are untouched.</p>',
      confirmLabel: 'Delete draft',
      danger: true,
    }).then((confirmed) => {
      if (!confirmed) return;
      return api('/api/admin/documents', {
        method: 'POST',
        body: JSON.stringify({ action: 'delete_draft', templateId: id }),
      })
        .then(() => { documentResult('Draft deleted. The approved document remains unchanged.'); return loadDocuments(); })
        .catch((error) => setAppError(friendly(error)));
    });
  }
  if (actionName === 'document-bundle-open') void loadDocumentBundleItems(id).catch((error) => setAppError(friendly(error)));
  if (actionName === 'document-packet-preview') void previewPacketById(id).catch((error) => setAppError(friendly(error)));
  if (actionName === 'document-packet-duplicate') {
    void api('/api/admin/documents', { method: 'POST', body: JSON.stringify({ action: 'duplicate_packet', bundleId: id }) })
      .then(() => { documentResult('Packet duplicated.'); return loadDocuments(); })
      .catch((error) => setAppError(friendly(error)));
  }
  if (actionName === 'document-packet-archive' || actionName === 'document-packet-restore') {
    void api('/api/admin/documents', {
      method: 'POST',
      body: JSON.stringify({ action: actionName === 'document-packet-archive' ? 'archive_packet' : 'restore_packet', bundleId: id }),
    }).then(() => { documentResult(actionName === 'document-packet-archive' ? 'Packet archived.' : 'Packet restored.'); return loadDocuments(); })
      .catch((error) => setAppError(friendly(error)));
  }
  if (actionName === 'document-item-move') {
    const bundleId = target.dataset.bundle ?? '';
    const direction = target.dataset.dir === 'up' ? -1 : 1;
    void api<{ items?: Array<Record<string, unknown>> }>(`/api/admin/documents?view=items&bundleId=${encodeURIComponent(bundleId)}`)
      .then(async (data) => {
        const items = data.items ?? [];
        const index = items.findIndex((item) => String(item.template_id) === id);
        const other = items[index + direction];
        if (index < 0 || !other) return;
        const currentOrder = Number(items[index]?.sort_order) || 0;
        const otherOrder = Number(other.sort_order) || 0;
        for (const [templateId, sortOrder, item] of [
          [id, otherOrder, items[index]],
          [String(other.template_id), currentOrder, other],
        ] as Array<[string, number, Record<string, unknown>]>) {
          await api('/api/admin/documents', {
            method: 'POST',
            body: JSON.stringify({
              action: 'add_item',
              bundleId,
              templateId,
              sortOrder,
              enforcementStage: item.enforcement_stage,
              conditionKey: item.condition_key,
              conditionValue: item.condition_value,
              perBooking: Number(item.per_booking) === 1,
              required: Number(item.required) === 1,
            }),
          });
        }
        await loadDocumentBundleItems(bundleId);
      })
      .catch((error) => setAppError(friendly(error)));
  }
  if (actionName === 'document-item-remove') {
    void action('/api/admin/documents', {
      action: 'remove_item',
      bundleId: target.dataset.bundle ?? '',
      templateId: id,
    });
  }
  if (actionName === 'document-request-open') void openDocumentRequest(id).catch((error) => setAppError(friendly(error)));
  if (actionName === 'document-signature-preview') {
    void openSignedDocumentPreview(id);
  }
  if (actionName === 'document-request-preview') {
    openSigningRequestPreview(id);
  }
  if (actionName === 'document-request-close') {
    const detail = document.querySelector<HTMLElement>('[data-document-request-detail]');
    if (detail) { detail.hidden = true; detail.innerHTML = ''; }
  }
  if (actionName === 'document-request-revoke') {
    void adminConfirm({
      title: 'Revoke this signing request?',
      body: '<p>The signing link will stop working immediately. Signatures already captured remain preserved as evidence. This does not delete the request or any signed document.</p>',
      confirmLabel: 'Revoke signing link',
      danger: true,
    }).then((confirmed) => {
      if (!confirmed) return;
      return api('/api/admin/documents', {
        method: 'POST',
        body: JSON.stringify({ action: 'revoke_request', requestId: id, reason: 'Revoked by owner' }),
      })
        .then(() => {
          documentResult('Signing request revoked. The signing link is no longer valid.');
          return loadDocuments();
        })
        .catch((error) => setAppError(friendly(error)));
    });
  }
  if (actionName === 'document-request-resend') {
    setAppError();
    void api<{ signingUrl?: string; emailSent?: boolean }>('/api/admin/documents', {
      method: 'POST',
      body: JSON.stringify({ action: 'resend_request', requestId: id }),
    }).then((result) => {
      const detail = document.querySelector<HTMLElement>('[data-document-send-result]');
      if (detail) detail.innerHTML = `<p class="admin-muted">${result.emailSent ? 'Signing email resent.' : 'Email was not sent; share this private link.'} <a href="${esc(result.signingUrl)}">${esc(result.signingUrl)}</a></p>`;
    }).catch((error) => setAppError(friendly(error)));
  }
  if (actionName === 'document-signature-verify') {
    void action('/api/admin/documents', { action: 'verify_signature', signatureId: id });
  }
  if (actionName === 'document-owner-email-retry') {
    setAppError();
    void api('/api/admin/documents', {
      method: 'POST',
      body: JSON.stringify({ action: 'retry_executed_notifications', requestId: id }),
    })
      .then(() => openDocumentRequest(id))
      .catch((error) => setAppError(friendly(error)));
  }
  if (actionName === 'document-countersign') {
    setAppError();
    void api('/api/admin/documents', {
      method: 'POST',
      body: JSON.stringify({ action: 'countersign', requestId: id, name: actor?.name ?? '' }),
    })
      .then(() => openDocumentRequest(id))
      .catch((error) => setAppError(friendly(error)));
  }
  if (actionName === 'document-signature-reject') {
    void action('/api/admin/documents', { action: 'reject_signature', signatureId: id, reason: 'Rejected by owner' });
  }
  if (actionName === 'job-unassign') {
    void action('/api/admin/operations', {
      action: 'remove_team',
      appointmentId: id,
      teamMemberId: target.dataset.member ?? '',
    });
  }
  if (actionName === 'job-checklist') void openChecklist(id).catch((error) => setAppError(friendly(error)));
  if (actionName === 'checklist-create') void action('/api/admin/operations', { action: 'create_checklist', appointmentId: id }).then(() => openChecklist(id));
  if (actionName === 'invoice-open') void openInvoice(id).catch((error) => setAppError(friendly(error)));
  if (actionName === 'invoice-void') {
    void (async () => {
      const confirmed = await adminConfirm({
        title: 'Void this invoice?',
        body: '<p>This closes the invoice, clears its secure payment link and expires any open Stripe session. The record, lines and audit history are preserved. An invoice with any recorded payment cannot be voided.</p>',
        confirmLabel: 'Void invoice',
        danger: true,
      });
      if (!confirmed) return;
      try {
        await api('/api/admin/finance', {
          method: 'POST',
          body: JSON.stringify({ action: 'invoice_status', invoiceId: id, status: 'void' }),
        });
        setSuccess('Invoice voided. Existing records and audit history were preserved.');
        await openInvoice(id);
      } catch (error) {
        setAppError(friendly(error));
      }
    })();
  }
  if (actionName === 'job-open') void openCalendarJob(id).catch((error) => setAppError(friendly(error)));
  if (actionName === 'job-invoice-open') void openCalendarJobInvoice(id).catch((error) => setAppError(friendly(error)));
  if (actionName === 'change-order-approve') {
    const appointmentId = target.dataset.appointment ?? '';
    void api('/api/admin/change-orders', {
      method: 'POST',
      body: JSON.stringify({ action: 'approve', id }),
    })
      .then(() => openCalendarJob(appointmentId))
      .catch((error) => setAppError(friendly(error)));
  }
  if (actionName === 'change-order-decline') {
    const appointmentId = target.dataset.appointment ?? '';
    void adminConfirm({
      title: 'Decline this change order?',
      body: '<p>The proposed change will be recorded as declined. The original agreement and invoice are unchanged.</p>',
      confirmLabel: 'Decline change order',
      danger: true,
    }).then((confirmed) => {
      if (!confirmed) return;
      return api('/api/admin/change-orders', {
        method: 'POST',
        body: JSON.stringify({ action: 'decline', id }),
      })
        .then(() => openCalendarJob(appointmentId))
        .catch((error) => setAppError(friendly(error)));
    });
  }
  if (actionName === 'change-order-send') {
    const appointmentId = target.dataset.appointment ?? '';
    void api<{ signingUrl?: string; emailSent?: boolean; recipient?: string }>('/api/admin/change-orders', {
      method: 'POST',
      body: JSON.stringify({ action: 'send', id }),
    })
      .then(async (result) => {
        await openCalendarJob(appointmentId);
        const area = document.querySelector<HTMLElement>('[data-change-order-result]');
        if (area) {
          area.innerHTML = `<p class="admin-status-message">${result.emailSent ? 'Signing email accepted by the provider.' : 'Email was not sent; share this private link.'} <a href="${esc(result.signingUrl ?? '')}">${esc(result.signingUrl ?? '')}</a></p>`;
        }
      })
      .catch((error) => setAppError(friendly(error)));
  }
  if (actionName === 'change-order-invoice') {
    void api<{ invoice?: { id?: string; number?: string } }>('/api/admin/change-orders', {
      method: 'POST',
      body: JSON.stringify({ action: 'create_invoice', id }),
    })
      .then(async (result) => {
        if (!result.invoice?.id) throw new Error('invoice_not_created');
        closeCalendarDialog();
        setSuccess(`Supplemental invoice ${result.invoice.number ?? ''} created. No email or charge was sent.`);
        await loadView('finance');
        await openInvoice(result.invoice.id);
      })
      .catch((error) => setAppError(friendly(error)));
  }
  if (actionName === 'request-create-invoice') {
    void (async () => {
      try {
        const result = await api<{ invoice?: { id: string; number: string } }>('/api/admin/bookings', {
          method: 'POST',
          body: JSON.stringify({ action: 'invoice', requestId: id, paymentLink: false }),
        });
        setSuccess(`Invoice ${result.invoice?.number ?? ''} created from the agreed price. It has not been emailed and no charge was made.`);
        await openRequest(id);
      } catch (error) {
        setAppError(friendly(error));
      }
    })();
    return;
  }
  if (actionName === 'request-open-invoice') {
    const invoiceId = target.dataset.invoiceId ?? '';
    if (invoiceId) {
      void loadView('finance')
        .then(() => openInvoice(invoiceId))
        .catch((error) => setAppError(friendly(error)));
    }
    return;
  }
  if (actionName === 'customer-billing-portal') {
    setAppError();
    void api<{ url?: string }>('/api/admin/finance', {
      method: 'POST',
      body: JSON.stringify({ action: 'billing_portal', customerId: id }),
    }).then((result) => {
      if (result.url) window.open(result.url, '_blank', 'noopener,noreferrer');
      else setAppError('The billing portal did not return a secure URL.');
    }).catch((error) => setAppError(friendly(error)));
    return;
  }
  if (actionName === 'invoice-link') {
    setAppError();
    void api<{ url: string }>('/api/admin/finance', { method: 'POST', body: JSON.stringify({ action: 'payment_page_link', invoiceId: id }) })
      .then(() => openInvoice(id))
      .catch((error) => setAppError(friendly(error)));
  }
  if (actionName === 'invoice-tip-link') {
    setAppError();
    void api<{ url: string; expiresAt: string }>('/api/admin/finance', {
      method: 'POST',
      body: JSON.stringify({ action: 'tip_link', invoiceId: id }),
    })
      .then((result) => {
        const controls = document.querySelector<HTMLElement>('[data-admin-invoice-controls]');
        controls?.insertAdjacentHTML(
          'beforeend',
          `<p class="admin-status-message" role="status">Optional tip-only link (expires ${esc(dateTime(result.expiresAt))}): <a href="${esc(result.url)}" target="_blank" rel="noopener noreferrer">${esc(result.url)}</a></p>`,
        );
      })
      .catch((error) => setAppError(friendly(error)));
  }
  if (actionName === 'invoice-receipt-resend') {
    setAppError();
    setSuccess();
    void api<{ receipt: string }>('/api/admin/finance', {
      method: 'POST',
      body: JSON.stringify({ action: 'resend_invoice_receipt', invoiceId: id }),
    })
      .then((result) => {
        if (result.receipt === 'sent') setSuccess('Payment receipt resent.');
        else setAppError('The payment receipt could not be sent. Check Resend configuration.');
      })
      .catch((error) => setAppError(friendly(error)));
  }
  if (actionName === 'invoice-email-preview') {
    setAppError();
    void api<{ html: string; hasPaymentLink: boolean }>('/api/admin/finance', {
      method: 'POST',
      body: JSON.stringify({ action: 'preview_invoice_email', invoiceId: id }),
    })
      .then((result) => {
        const preview = window.open('', '_blank');
        if (!preview) {
          setAppError('The preview window was blocked. Allow pop-ups and try again.');
          return;
        }
        const banner = result.hasPaymentLink
          ? ''
          : '<div style="font-family:Arial,sans-serif;background:#fff3cd;color:#5c4300;padding:12px 16px;text-align:center;font-size:14px;">No payment link exists yet. The combined send action will create one before sending.</div>';
        preview.document.open();
        preview.document.write(result.html.replace('</body>', `${banner}</body>`));
        preview.document.close();
      })
      .catch((error) => setAppError(friendly(error)));
  }
  if (actionName === 'invoice-email-link') {
    void sendInvoiceWithConfirmation(id, true);
  }
  if (actionName === 'invoice-email') {
    void sendInvoiceWithConfirmation(id, false);
  }
  if (actionName === 'mfa-start') {
    setAppError();
    void api<{ secret: string; uri: string }>('/api/admin/accounts', { method: 'POST', body: JSON.stringify({ action: 'mfa_setup' }) })
      .then((result) => {
        const target = document.querySelector<HTMLElement>('[data-admin-mfa-setup]');
        if (target) target.innerHTML = `<div class="admin-card"><p><strong>Add this account to your authenticator.</strong></p><p class="admin-code">${esc(result.secret)}</p><p><a href="${esc(result.uri)}">Open authenticator link</a></p><form class="admin-form" data-form="mfa-enable"><label>Current code <input name="code" inputmode="numeric" maxlength="6" required /></label><button class="btn btn--primary btn--small" type="submit">Enable two-step verification</button></form></div>`;
      }).catch((error) => setAppError(friendly(error)));
  }
  if (actionName === 'mfa-email-start') {
    setAppError();
    void adminPrompt({ title: 'Confirm your password', body: '<p>Email verification will be enabled for this administrator account.</p>', label: 'Account password', type: 'password', confirmLabel: 'Continue', danger: false }).then((password) => {
      if (!password) return;
      return api<{ challengeToken?: string; expiresAt?: string; resendAfterSeconds?: number }>('/api/admin/accounts', {
        method: 'POST',
        body: JSON.stringify({ action: 'mfa_email_start', password }),
      })
      .then((result) => {
        emailMfaChallenge = result.challengeToken ?? '';
        const target = document.querySelector<HTMLElement>('[data-admin-mfa-setup]');
        if (target) {
          target.innerHTML = `<div class="admin-card"><p><strong>Check the account email.</strong></p><p>A six-digit code was sent to the administrator email. It expires in five minutes.</p><form class="admin-form" data-form="mfa-email-enable"><label>Email verification code <input name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" required /></label><button class="btn btn--primary btn--small" type="submit">Enable email verification</button></form></div>`;
        }
      })
      .catch((error) => setAppError(friendly(error)));
    });
  }
  if (actionName === 'admin-reset') {
    setAppError();
    void api<{ token: string; expiresAt: string; email: string; emailSent?: boolean }>('/api/admin/accounts', { method: 'POST', body: JSON.stringify({ action: 'issue_reset', userId: id }) })
      .then((result) => {
        const link = `${window.location.origin}/admin/?reset=${encodeURIComponent(result.token)}`;
        const target = document.querySelector<HTMLElement>('[data-admin-invite-result]');
        if (target) target.innerHTML = `<div class="admin-card"><p><strong>One-time reset for ${esc(result.email)}</strong> (expires ${esc(dateTime(result.expiresAt))})</p><p><a href="${esc(link)}">${esc(link)}</a></p><p class="admin-muted">${result.emailSent ? 'Reset email sent.' : 'Email is not configured or failed; copy this private link.'}</p></div>`;
      }).catch((error) => setAppError(friendly(error)));
  }
  if (actionName === 'admin-toggle') void action('/api/admin/accounts', { action: 'status', userId: id, status: target.dataset.status });
  if (actionName === 'admin-revoke') void action('/api/admin/accounts', { action: 'revoke_user', userId: id });
  if (actionName === 'revoke-others') void action('/api/admin/accounts', { action: 'revoke_others' });
  if (actionName === 'manual-quote') void generateManualQuote();
  if (actionName === 'overview-open') {
    const view = target.dataset.view ?? 'overview';
    const filter = target.dataset.filter ?? '';
    void loadView(view)
      .then(() => {
        if (view === 'calendar' && filter === 'pending') {
          const select = document.querySelector<HTMLSelectElement>('[data-admin-request-filter] select[name="view"]');
          if (select) select.value = 'pending';
          return loadCalendar('pending');
        }
        if (filter === 'checkout') {
          document.querySelector<HTMLElement>('[data-admin-checkout-sessions]')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
        }
        return undefined;
      })
      .catch((error) => setAppError(friendly(error)));
  }
  if (actionName === 'appointments-page') {
    appointmentPage = Math.max(0, Number(target.dataset.page ?? 0) || 0);
    renderUpcomingAppointments();
  }
  if (actionName === 'calendar-prev-week') {
    if (calendarViewMode === 'day') {
      calendarDayAnchor = shiftDateKey(calendarAnchors().day, -1);
    } else if (calendarViewMode === 'month') {
      calendarMonthAnchor = shiftMonthKey(calendarAnchors().month, -1);
    } else if (calendarViewMode === 'list') {
      calendarListAnchor = shiftDateKey(calendarAnchors().list, -30);
    } else {
      weekOffset -= 1;
    }
    void loadCalendar(currentRequestView).catch((error) => setAppError(friendly(error)));
  }
  if (actionName === 'calendar-next-week') {
    if (calendarViewMode === 'day') {
      calendarDayAnchor = shiftDateKey(calendarAnchors().day, 1);
    } else if (calendarViewMode === 'month') {
      calendarMonthAnchor = shiftMonthKey(calendarAnchors().month, 1);
    } else if (calendarViewMode === 'list') {
      calendarListAnchor = shiftDateKey(calendarAnchors().list, 30);
    } else {
      weekOffset += 1;
    }
    void loadCalendar(currentRequestView).catch((error) => setAppError(friendly(error)));
  }
  if (actionName === 'calendar-today') {
    weekOffset = 0;
    calendarDayAnchor = centralTodayKey();
    calendarMonthAnchor = centralTodayKey().slice(0, 7);
    calendarListAnchor = centralTodayKey();
    void loadCalendar(currentRequestView).catch((error) => setAppError(friendly(error)));
  }
  if (actionName === 'appointment-open') {
    const requestId = target.dataset.request ?? '';
    if (requestId) {
      void openRequest(requestId).catch((error) => setAppError(friendly(error)));
    } else {
      setAppError('This appointment is not linked to a reservation request. Open Jobs & Team to inspect the appointment.');
    }
  }
  if (actionName === 'overview-recheck') {
    void loadOverview().catch((error) => setAppError(friendly(error)));
  }
  if (actionName === 'request-select-visible') {
    visibleRequestIds.forEach((id) => selectedRequestIds.add(id));
    updateRequestBulkToolbar();
  }
  if (actionName === 'request-select-filtered') {
    filteredRequestIds.forEach((id) => selectedRequestIds.add(id));
    updateRequestBulkToolbar();
  }
  if (actionName === 'request-clear-selection') {
    selectedRequestIds.clear();
    updateRequestBulkToolbar();
  }
  if (actionName === 'request-bulk') {
    const operation = target.dataset.operation ?? '';
    const ids = [...selectedRequestIds];
    if (ids.length === 0) return;
    const labels: Record<string, string> = {
      approve: 'Approve',
      archive: 'Archive',
      restore: 'Restore',
      deny: 'Deny',
      mark_test: 'Mark as test',
      delete_test: 'Delete',
    };
    const label = labels[operation] ?? titleCase(operation);
    const declineReason = document.querySelector<HTMLInputElement>('[data-admin-request-bulk-reason]')?.value.trim() ?? '';
    if (operation === 'deny' && !declineReason) {
      setAppError('Enter the specific reason for declining these requests before continuing.');
      return;
    }
    void (async () => {
      try {
        const preview = await api<{
          total?: number;
          eligible?: number;
          ineligible?: number;
          results?: Array<{ id: string; ok: boolean; error?: string }>;
        }>('/api/admin/requests', {
          method: 'POST',
          body: JSON.stringify({ action: 'bulk_preview', operation, requestIds: ids, reason: declineReason }),
        });
        const eligible = Number(preview.eligible ?? 0);
        const ineligible = Number(preview.ineligible ?? 0);
        const reasons = new Map<string, number>();
        for (const entry of preview.results ?? []) {
          if (entry.ok) continue;
          const reason = entry.error ?? 'ineligible';
          reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
        }
        const reasonList = [...reasons.entries()]
          .map(([reason, count]) => `<li>${esc(titleCase(reason.replaceAll('_', ' ')))} (${count})</li>`)
          .join('');
        const confirmed = await adminConfirm({
          title: `${label} selected requests?`,
          body: `<p><strong>${ids.length} selected</strong> · ${eligible} eligible · ${ineligible} protected/ineligible</p>${
            reasonList ? `<ul class="admin-confirm-list">${reasonList}</ul>` : ''
          }<p>${
            operation === 'delete_test'
              ? 'Permanent deletion is limited to unmarked nontransactional test records. Financial, operational and signed evidence is always retained.'
              : 'Customer emails are not sent automatically. Historical records and active obligations are preserved.'
          }</p>`,
          confirmLabel: `${label} ${eligible}`,
          danger: operation === 'deny' || operation === 'delete_test',
        });
        if (!confirmed) return;
        if (eligible === 0) {
          setAppError('Nothing in this selection is eligible for that action. Review the protection reasons.');
          return;
        }
        const result = await api<{
          succeeded?: number;
          failed?: number;
          results?: Array<{ id: string; ok: boolean; error?: string }>;
        }>('/api/admin/requests', {
          method: 'POST',
          body: JSON.stringify({ action: 'bulk', operation, requestIds: ids, confirm: true, reason: declineReason }),
        });
        const failed = (result.results ?? []).filter((entry) => !entry.ok);
        const resultNode = document.querySelector<HTMLElement>('[data-admin-request-bulk-result]');
        if (resultNode) {
          resultNode.innerHTML = `<ul class="admin-result-list"><li><strong>${result.succeeded ?? 0} completed</strong> · ${
            result.failed ?? 0
          } skipped</li>${failed
            .slice(0, 25)
            .map((entry) => {
              const match = loadedRequests.find((row) => String(row.id) === entry.id);
              const reference = String(match?.quote_reference ?? entry.id);
              return `<li class="is-failed">${esc(reference)} — ${esc(titleCase(String(entry.error ?? 'failed').replaceAll('_', ' ')))}</li>`;
            })
            .join('')}</ul>`;
        }
        if (failed.length) {
          setAppError(`${result.succeeded ?? 0} updated, ${failed.length} skipped. The reasons are listed above.`);
        } else {
          setSuccess(`${result.succeeded ?? 0} request(s) updated.`);
        }
        selectedRequestIds.clear();
        await loadCalendar(currentRequestView);
      } catch (error) {
        setAppError(friendly(error));
      }
    })();
  }
  if (actionName === 'alert-action') {
    const key = target.dataset.key ?? '';
    const alertAction = target.dataset.alertAction ?? '';
    const note =
      document.querySelector<HTMLInputElement>(
        `[data-alert-note="${CSS.escape(key)}"]`,
      )?.value.trim() ?? '';
    if (alertAction === 'resolve' && !note) {
      setAppError('Enter a short resolution note before resolving this alert.');
      return;
    }
    void api('/api/admin/overview', {
      method: 'POST',
      body: JSON.stringify({
        action: alertAction,
        alertKey: key,
        note,
        kind: target.dataset.kind ?? '',
        title: target.dataset.title ?? '',
      }),
    })
      .then(() => loadOverview())
      .catch((error) => setAppError(friendly(error)));
  }
  if (actionName === 'manual-manage-customer') {
    const customerId = manualField<HTMLSelectElement>('customerId')?.value ?? '';
    void loadView('customers')
      .then(() => (customerId ? openCustomer(customerId) : undefined))
      .catch((error) => setAppError(friendly(error)));
  }
  if (actionName === 'manual-availability') void checkManualAvailability();
  if (actionName === 'manual-create-customer') void createManualCustomer();
  if (actionName === 'manual-create') void saveManualBooking('save');
  if (actionName === 'manual-create-confirm') void saveManualBooking('confirm');
  if (actionName === 'manual-create-documents') void saveManualBooking('documents');
  if (actionName === 'manual-create-send-invoice') void saveManualBooking('documents-invoice');
  if (actionName === 'manual-completed-save') void saveCompletedService(false);
  if (actionName === 'manual-completed-invoice') void saveCompletedService(true);
  if (actionName === 'manual-confirm') void confirmManualBooking(id);
  if (actionName === 'manual-send-documents') void sendManualDocuments(id);
  if (actionName === 'manual-invoice') void createManualInvoice(id, false);
  if (actionName === 'manual-invoice-link') void createManualInvoice(id, true);
  if (actionName === 'commitment-retry') {
    setAppError();
    void api('/api/admin/bookings', {
      method: 'POST',
      body: JSON.stringify({ action: 'reconcile', requestId: id }),
    })
      .then(() => refreshManualCommitments())
      .catch((error) => setAppError(friendly(error)));
  }
});

document.querySelector<HTMLFormElement>('[data-quick-form]')?.addEventListener('change', (event) => {
  const target = event.target as HTMLElement | null;
  if (target?.matches('[data-quick-engine]')) syncQuickEngine();
  if (target?.matches('[data-quick-customer]')) void applyQuickCustomer().catch((error) => setAppError(friendly(error)));
  if (target?.matches('[data-quick-property]')) applyQuickProperty();
  if (target?.matches('[data-quick-bundle]')) {
    const box = target as HTMLInputElement;
    const required = (box.dataset.bundleRequired ?? '').split(',').filter(Boolean);
    for (const addonId of required) {
      const addon = document.querySelector<HTMLInputElement>(`[data-quick-addon][value="${CSS.escape(addonId)}"]`);
      if (addon) addon.checked = box.checked;
    }
  }
});

document.querySelector<HTMLElement>('[data-admin-view="quick-estimate"]')?.addEventListener('click', (event) => {
  const target = event.target as HTMLElement;
  const actionButton = target.closest<HTMLElement>('[data-quick-action]');
  if (actionButton) {
    const action = actionButton.dataset.quickAction;
    if (action === 'calculate') void quickCalculate();
    if (action === 'save') void quickSave('saved');
    if (action === 'save-draft') void quickSave('draft');
    if (action === 'pdf') void quickDownloadPdf().catch((error) => setAppError(friendly(error)));
    if (action === 'email') void quickEmail().catch((error) => setAppError(friendly(error)));
    if (action === 'discard') void quickDiscard().catch((error) => setAppError(friendly(error)));
    if (action === 'reset') {
      quickEstimateId = '';
      quickEstimateNumber = '';
      quickLastQuote = null;
      quickForm()?.reset();
      syncQuickEngine();
      const result = document.querySelector<HTMLElement>('[data-quick-result]');
      if (result) result.innerHTML = '';
      const convertCard = document.querySelector<HTMLElement>('[data-quick-convert-card]');
      if (convertCard) convertCard.hidden = true;
    }
    return;
  }
  const openButton = target.closest<HTMLElement>('[data-quick-open]');
  if (openButton?.dataset.quickOpen) {
    void openQuickEstimate(openButton.dataset.quickOpen).catch((error) => setAppError(friendly(error)));
    return;
  }
  const convertButton = target.closest<HTMLElement>('[data-quick-convert]');
  if (convertButton?.dataset.quickConvert) {
    const card = document.querySelector<HTMLElement>('[data-quick-convert-card]');
    const form = document.querySelector<HTMLFormElement>('[data-quick-convert]');
    if (card) card.hidden = false;
    if (form) {
      const idField = form.elements.namedItem('id') as HTMLInputElement | null;
      if (idField) idField.value = convertButton.dataset.quickConvert;
    }
    void openQuickEstimate(convertButton.dataset.quickConvert).catch((error) => setAppError(friendly(error)));
    card?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    return;
  }
  const discardButton = target.closest<HTMLElement>('[data-quick-discard]');
  if (discardButton?.dataset.quickDiscard) {
    void adminConfirm({ title: 'Discard this Quick Estimate?', body: '<p>It remains in the audit record and is never hard-deleted.</p>', confirmLabel: 'Discard estimate', danger: true }).then((ok) => {
      if (!ok) return;
      return api('/api/admin/quick-estimates', {
        method: 'POST',
        body: JSON.stringify({ action: 'discard', id: discardButton.dataset.quickDiscard }),
      }).then(() => loadQuickList()).catch((error) => setAppError(friendly(error)));
    });
  }
});

document.querySelector<HTMLFormElement>('[data-quick-filter]')?.addEventListener('submit', (event) => {
  event.preventDefault();
  const data = new FormData(event.currentTarget as HTMLFormElement);
  void loadQuickList(String(data.get('status') ?? ''), String(data.get('q') ?? '')).catch((error) => setAppError(friendly(error)));
});

document.querySelector<HTMLFormElement>('[data-quick-convert]')?.addEventListener('submit', (event) => {
  event.preventDefault();
  const form = event.currentTarget as HTMLFormElement;
  const data = new FormData(form);
  const status = document.querySelector<HTMLElement>('[data-quick-convert-status]');
  if (status) status.textContent = 'Revalidating the estimate and creating a pending booking...';
  void api<{ reference?: string; requestId?: string }>('/api/admin/quick-estimates', {
    method: 'POST',
    body: JSON.stringify({
      action: 'convert',
      id: data.get('id'),
      customerId: quickValue('customerId'),
      propertyId: quickValue('propertyId'),
      date: data.get('date'),
      start: data.get('start'),
      crewSize: Number(data.get('crewSize') ?? 1),
      notes: data.get('notes'),
    }),
  }).then((result) => {
    if (status) status.textContent = `Pending booking ${result.reference ?? ''} created. Confirm it from Calendar & Requests after required documents are signed.`;
    quickEstimateId = '';
    quickEstimateNumber = '';
    return loadQuickList();
  }).catch((error) => {
    if (status) status.textContent = friendly(error);
  });
});

document.querySelector<HTMLButtonElement>('[data-quick-convert-check]')?.addEventListener('click', () => {
  void quickConvertTimes().catch((error) => {
    const status = document.querySelector<HTMLElement>('[data-quick-convert-status]');
    if (status) status.textContent = friendly(error);
  });
});

document.addEventListener('click', (event) => {
  const target = (event.target as HTMLElement).closest<HTMLElement>(
    '[data-admin-action="commercial-proposal-open"]',
  );
  if (!target) return;
  const id = target.dataset.id ?? '';
  if (!id) return;
  void loadView('commercial')
    .then(() => openCommercialProposalFromCustomer(id))
    .catch((error) => setAppError(friendly(error)));
});

const responsiveTableObserver = new MutationObserver(() => decorateResponsiveTables());
responsiveTableObserver.observe(document.body, { childList: true, subtree: true });

void loadAuth();
let documentEditorId = '';

function documentEditorInput(selector: string): HTMLInputElement | HTMLSelectElement | null {
  return document.querySelector<HTMLInputElement | HTMLSelectElement>(`[data-document-editor] ${selector}`);
}

function documentEditorCanvas(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[data-document-editor-canvas]');
}

function documentEditorHeader(): HTMLInputElement | null {
  return document.querySelector<HTMLInputElement>('[data-document-editor-header]');
}

function documentEditorFooter(): HTMLInputElement | null {
  return document.querySelector<HTMLInputElement>('[data-document-editor-footer]');
}

function richDocumentContent(): string {
  const canvas = documentEditorCanvas();
  const header = documentEditorHeader()?.value.trim() ?? '';
  const footer = documentEditorFooter()?.value.trim() ?? '';
  const parts: string[] = [];
  if (header) parts.push(`<header>${esc(header)}</header>`);
  parts.push(`<div class="doc-body">${canvas?.innerHTML ?? ''}</div>`);
  if (footer) parts.push(`<footer>${esc(footer)}</footer>`);
  return normalizeRichDocumentHtml(parts.join(''));
}

function renderDocumentEditorPreview(): void {
  const frame = document.querySelector<HTMLIFrameElement>('[data-document-editor-preview]');
  if (!frame) return;
  const html = renderBrandedDocumentHtml(richDocumentContent(), { variant: 'preview' });
  frame.srcdoc = `<!doctype html><html><head><meta charset="utf-8"><style>
    @page{size:Letter;margin:.7in .75in}
    body{margin:0;background:#f4ece3;padding:14px}
    ${DOCUMENT_BRAND_CSS}
    .branded-document{min-height:38rem;border:1px solid #dccdbc;border-radius:4px}
    @media print{body{background:#fff;padding:0}.branded-document{border:0;box-shadow:none;min-height:0}}
  </style></head><body>${html}</body></html>`;
}

function selectionInsideEditor(): boolean {
  const canvas = documentEditorCanvas();
  const selection = window.getSelection();
  if (!canvas || !selection || selection.rangeCount === 0) return false;
  const range = selection.getRangeAt(0);
  return canvas.contains(range.commonAncestorContainer);
}

function styleSelection(style: string): void {
  const canvas = documentEditorCanvas();
  if (!canvas) return;
  canvas.focus();
  if (!selectionInsideEditor()) return;
  document.execCommand('styleWithCSS', false, 'true');
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return;
  const range = selection.getRangeAt(0);
  const span = document.createElement('span');
  span.setAttribute('style', style);
  try {
    range.surroundContents(span);
  } catch {
    span.appendChild(range.extractContents());
    range.insertNode(span);
    range.selectNodeContents(span);
    selection.removeAllRanges();
    selection.addRange(range);
  }
}

function runEditorCommand(command: string, value?: string): void {
  const canvas = documentEditorCanvas();
  if (!canvas) return;
  canvas.focus();
  if (!selectionInsideEditor()) {
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(canvas);
    range.collapse(false);
    selection?.removeAllRanges();
    selection?.addRange(range);
  }
  document.execCommand('styleWithCSS', false, 'true');
  document.execCommand(command, false, value);
  renderDocumentEditorPreview();
}

function openDocumentEditor(template: Record<string, unknown>, removed: string[] = [], reused = false): void {
  const editor = document.querySelector<HTMLElement>('[data-document-editor]');
  const canvas = documentEditorCanvas();
  if (!editor || !canvas) return;
  documentEditorId = String(template.id ?? '');
  const raw = String(template.content_text ?? '');
  let header = '';
  let footer = '';
  if (raw.includes('doc-rich')) {
    const doc = new DOMParser().parseFromString(raw, 'text/html');
    header = doc.querySelector('header, [data-doc-header]')?.textContent?.trim() ?? '';
    footer = doc.querySelector('footer, [data-doc-footer]')?.textContent?.trim() ?? '';
    doc.querySelectorAll('header, [data-doc-header], footer, [data-doc-footer]').forEach((node) => node.remove());
    const body = doc.querySelector('.doc-rich') ?? doc.body;
    const bodyInner = body.querySelector(':scope > .doc-body') ?? body;
    canvas.innerHTML = bodyInner.innerHTML;
  } else {
    canvas.innerHTML = renderDocumentHtml(raw, 'doc-rendered');
  }
  const setValue = (selector: string, value: unknown): void => {
    const field = documentEditorInput(selector);
    if (field) field.value = value === null || value === undefined ? '' : String(value);
  };
  const headerField = documentEditorHeader();
  if (headerField) headerField.value = header;
  const footerField = documentEditorFooter();
  if (footerField) footerField.value = footer;
  setValue('[data-document-editor-title]', template.title);
  setValue('[data-document-editor-version]', template.version);
  const versionDisplay = document.querySelector<HTMLElement>('[data-document-editor-version-display]');
  if (versionDisplay) {
    versionDisplay.textContent =
      typeof template.version_label === 'string' && template.version_label
        ? template.version_label
        : displayVersion(template.version);
  }
  setValue('[data-document-editor-category]', template.category);
  setValue('[data-document-editor-signer]', template.signer_party ?? 'customer');
  setValue('[data-document-editor-effective]', template.effective_date ? String(template.effective_date).slice(0, 10) : '');
  setValue('[data-document-editor-review]', template.legal_review_status ?? 'owner_approved');
  const verification = documentEditorInput('[data-document-editor-verification]') as HTMLInputElement | null;
  if (verification) verification.checked = Number(template.requires_verification) === 1;
  const countersignature = documentEditorInput('[data-document-editor-countersignature]') as HTMLInputElement | null;
  if (countersignature) countersignature.checked = Number(template.requires_countersignature) === 1;
  editor.hidden = false;
  renderDocumentEditorPreview();
  const status = document.querySelector<HTMLElement>('[data-document-editor-status]');
  if (status) {
    status.textContent = reused
      ? 'An existing draft revision was reopened. The published version is unchanged.'
      : removed.length
        ? `Revision created. Removed internal notice: ${removed.join('; ')}.`
        : 'Revision created. The published version is unchanged until you approve and publish.';
  }
  const compareResult = document.querySelector<HTMLElement>('[data-document-editor-compare-result]');
  if (compareResult) compareResult.innerHTML = '';
  editor.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function openDraftInEditor(templateId: string): Promise<void> {
  const source = await api<{ template?: Record<string, unknown> }>(
    `/api/admin/documents?view=template&id=${encodeURIComponent(templateId)}`,
  );
  if (!source.template) throw new Error('template_not_found');
  openDocumentEditor(source.template);
}

async function startDocumentRevision(templateId: string): Promise<void> {
  const created = await api<{ id: string; version: string; contentText: string; removed?: string[]; reused?: boolean }>(
    '/api/admin/documents',
    { method: 'POST', body: JSON.stringify({ action: 'create_revision', templateId }) },
  );
  const source = await api<{ template?: Record<string, unknown> }>(
    `/api/admin/documents?view=template&id=${encodeURIComponent(templateId)}`,
  );
  if (!source.template) throw new Error('template_not_found');
  openDocumentEditor(
    {
      ...source.template,
      id: created.id,
      version: created.version,
      content_text: created.contentText,
      status: 'draft',
      supersedes_template_id: templateId,
    },
    created.removed ?? [],
    created.reused === true,
  );
}

async function saveDocumentEditor(): Promise<void> {
  if (!documentEditorId) return;
  const status = document.querySelector<HTMLElement>('[data-document-editor-status]');
  if (status) status.textContent = 'Saving draft revision…';
  try {
    await api('/api/admin/documents', {
      method: 'POST',
      body: JSON.stringify({
        action: 'update_draft_template',
        templateId: documentEditorId,
        title: documentEditorInput('[data-document-editor-title]')?.value ?? '',
        version: documentEditorInput('[data-document-editor-version]')?.value ?? '',
        category: documentEditorInput('[data-document-editor-category]')?.value ?? '',
        signerParty: documentEditorInput('[data-document-editor-signer]')?.value ?? 'customer',
        effectiveDate: documentEditorInput('[data-document-editor-effective]')?.value ?? '',
        legalReviewStatus: documentEditorInput('[data-document-editor-review]')?.value ?? 'owner_approved',
        requiresVerification: (documentEditorInput('[data-document-editor-verification]') as HTMLInputElement | null)?.checked ?? false,
        requiresCountersignature: (documentEditorInput('[data-document-editor-countersignature]') as HTMLInputElement | null)?.checked ?? false,
        contentText: richDocumentContent(),
      }),
    });
    if (status) status.textContent = 'Draft revision saved. The published version and executed agreements are unchanged.';
    await loadDocuments();
  } catch (error) {
    if (status) status.textContent = friendly(error);
  }
}

async function compareDocumentEditor(): Promise<void> {
  if (!documentEditorId) return;
  const target = document.querySelector<HTMLElement>('[data-document-editor-compare-result]');
  if (target) target.textContent = 'Building comparison…';
  try {
    const result = await api<{
      previous?: { title?: string; version?: string; content?: string; contentProblems?: string[] } | null;
      next?: { title?: string; version?: string; content?: string; contentProblems?: string[] } | null;
    }>('/api/admin/documents', { method: 'POST', body: JSON.stringify({ action: 'compare_revision', templateId: documentEditorId }) });
    const previous = result.previous;
    const next = result.next;
    if (!target || !next) return;
    const problems = [...(previous?.contentProblems ?? []), ...(next.contentProblems ?? [])];
    target.innerHTML = `${problems.length ? `<p class="admin-error">Internal wording still detected: ${problems.map((entry) => esc(entry)).join(', ')}</p>` : '<p class="admin-status-message">No internal review notices detected in either version.</p>'}
      <div class="document-compare">
        <div><h4 style="font-size:.85rem;">Published ${esc(previous?.version ?? '')}</h4><pre>${esc(previous?.content ?? 'No previous version.')}</pre></div>
        <div><h4 style="font-size:.85rem;">Draft ${esc(next.version ?? '')}</h4><pre>${esc(next.content ?? '')}</pre></div>
      </div>`;
  } catch (error) {
    if (target) target.textContent = friendly(error);
  }
}

async function publishDocumentEditor(): Promise<void> {
  if (!documentEditorId) return;
  if (!(await adminConfirm({ title: 'Approve and publish this revision?', body: '<p>Every packet using the previous version will move to this version. Prior signers will be flagged for review. Executed agreements are not changed.</p>', confirmLabel: 'Publish revision' }))) return;
  const status = document.querySelector<HTMLElement>('[data-document-editor-status]');
  if (status) status.textContent = 'Publishing revision…';
  try {
    const result = await api<{ updatedPackets?: number; affectedCustomers?: number }>('/api/admin/documents', {
      method: 'POST',
      body: JSON.stringify({ action: 'publish_revision', templateId: documentEditorId }),
    });
    if (status) {
      status.textContent = `Approved and published. Packets updated: ${result.updatedPackets ?? 0}. Prior signers flagged: ${result.affectedCustomers ?? 0}.`;
    }
    await loadDocuments();
    showDocumentTab('updates');
  } catch (error) {
    if (status) status.textContent = friendly(error);
  }
}

function closeDocumentEditor(): void {
  const editor = document.querySelector<HTMLElement>('[data-document-editor]');
  if (editor) editor.hidden = true;
  documentEditorId = '';
}

function bindDocumentEditor(): void {
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-editor-command]')) {
    if (button.dataset.bound === 'yes') continue;
    button.dataset.bound = 'yes';
    button.addEventListener('click', () => runEditorCommand(button.dataset.editorCommand ?? ''));
  }
  document.querySelector<HTMLSelectElement>('[data-editor-block]')?.addEventListener('change', (event) => {
    const value = (event.target as HTMLSelectElement).value;
    if (value) runEditorCommand('formatBlock', value);
  });
  document.querySelector<HTMLSelectElement>('[data-editor-font]')?.addEventListener('change', (event) => {
    const value = (event.target as HTMLSelectElement).value;
    if (value) runEditorCommand('fontName', value);
  });
  document.querySelector<HTMLSelectElement>('[data-editor-size]')?.addEventListener('change', (event) => {
    const value = (event.target as HTMLSelectElement).value;
    if (value) styleSelection(`font-size:${value}`);
    renderDocumentEditorPreview();
  });
  document.querySelector<HTMLInputElement>('[data-editor-color]')?.addEventListener('change', (event) => {
    runEditorCommand('foreColor', (event.target as HTMLInputElement).value);
  });
  document.querySelector<HTMLButtonElement>('[data-editor-insert-table]')?.addEventListener('click', () => {
    const canvas = documentEditorCanvas();
    if (!canvas) return;
    canvas.focus();
    document.execCommand('insertHTML', false, '<table><tbody><tr><td><strong>Column 1</strong></td><td><strong>Column 2</strong></td></tr><tr><td>&nbsp;</td><td>&nbsp;</td></tr></tbody></table><p><br></p>');
    renderDocumentEditorPreview();
  });
  document.querySelector<HTMLButtonElement>('[data-editor-page-break]')?.addEventListener('click', () => {
    const canvas = documentEditorCanvas();
    if (!canvas) return;
    canvas.focus();
    document.execCommand('insertHTML', false, '<div data-doc-page-break="true"></div><p><br></p>');
    renderDocumentEditorPreview();
  });
  document.querySelector<HTMLButtonElement>('[data-editor-insert-signature]')?.addEventListener('click', () => {
    const select = document.querySelector<HTMLSelectElement>('[data-editor-signature]');
    const party = select?.value === 'employee' ? 'employee' : select?.value === 'customer' ? 'customer' : '';
    if (!party) return;
    const canvas = documentEditorCanvas();
    if (!canvas) return;
    canvas.focus();
    const label = party === 'employee' ? 'Employee signature' : 'Customer signature';
    document.execCommand(
      'insertHTML',
      false,
      `<p data-doc-signature="${party}"><strong>X — Sign here</strong><br />${label}: ______________________________</p><p><br></p>`,
    );
    renderDocumentEditorPreview();
  });
  document.querySelector<HTMLButtonElement>('[data-editor-insert-field]')?.addEventListener('click', () => {
    const field = document.querySelector<HTMLSelectElement>('[data-editor-field]');
    const value = field?.value ?? '';
    if (!value) return;
    const canvas = documentEditorCanvas();
    if (!canvas) return;
    canvas.focus();
    document.execCommand('insertHTML', false, `<span>${esc(value)}</span>`);
    renderDocumentEditorPreview();
  });
  const canvas = documentEditorCanvas();
  if (canvas && canvas.dataset.bound !== 'yes') {
    canvas.dataset.bound = 'yes';
    let timer: number | undefined;
    canvas.addEventListener('input', () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(renderDocumentEditorPreview, 180);
    });
    canvas.addEventListener('paste', (event) => {
      event.preventDefault();
      const text = event.clipboardData?.getData('text/plain') ?? '';
      document.execCommand('insertText', false, text);
    });
  }
  for (const field of [documentEditorHeader(), documentEditorFooter()]) {
    if (!field || field.dataset.bound === 'yes') continue;
    field.dataset.bound = 'yes';
    field.addEventListener('input', renderDocumentEditorPreview);
  }
  document.querySelector<HTMLButtonElement>('[data-document-editor-save]')?.addEventListener('click', () => void saveDocumentEditor());
  document.querySelector<HTMLButtonElement>('[data-document-editor-compare]')?.addEventListener('click', () => void compareDocumentEditor());
  document.querySelector<HTMLButtonElement>('[data-document-editor-publish]')?.addEventListener('click', () => void publishDocumentEditor());
  document.querySelector<HTMLButtonElement>('[data-document-editor-close]')?.addEventListener('click', closeDocumentEditor);
  document.querySelector<HTMLButtonElement>('[data-document-editor-cancel]')?.addEventListener('click', closeDocumentEditor);
  document.querySelector<HTMLButtonElement>('[data-document-editor-print]')?.addEventListener('click', () => {
    document.querySelector<HTMLIFrameElement>('[data-document-editor-preview]')?.contentWindow?.print();
  });
}

bindDocumentEditor();

document.addEventListener('keydown', (event) => {
  const card = (event.target as HTMLElement).closest<HTMLElement>('[data-admin-action="appointment-open"]');
  if (!card || (event.key !== 'Enter' && event.key !== ' ')) return;
  event.preventDefault();
  card.click();
});

document.addEventListener('click', (event) => {
  const target = event.target as HTMLElement;
  if (target.closest('[data-charge-close]')) {
    event.preventDefault();
    closeChargeDialog();
    return;
  }
  if (target.closest('[data-charge-preview-action]')) {
    event.preventDefault();
    void previewChargeFromDialog();
    return;
  }
  if (target.closest('[data-charge-submit]')) {
    event.preventDefault();
    void submitChargeFromDialog();
    return;
  }
  if (target.closest('[data-charge-reconcile]')) {
    event.preventDefault();
    void reconcileChargeFromDialog();
    return;
  }
  if (target.closest('[data-charge-new-attempt]')) {
    event.preventDefault();
    const body = document.querySelector<HTMLElement>('[data-admin-charge-dialog] [data-charge-dialog-body]');
    if (!body) return;
    const key = body.querySelector<HTMLInputElement>('[name="idempotencyKey"]');
    if (key) key.value = billingChargeIdempotencyKey();
    const result = body.querySelector<HTMLElement>('[data-charge-result]');
    if (result) result.innerHTML = '';
    const check = body.querySelector<HTMLInputElement>('[data-charge-confirm-check]');
    if (check) {
      check.disabled = false;
      check.checked = false;
    }
    invalidateChargePreview();
    return;
  }
  const insideChargeDialog = target.closest('[data-admin-charge-dialog]');
  if (insideChargeDialog && target.closest('[data-admin-action="invoice-open"]')) {
    const dialog = document.querySelector<HTMLDialogElement>('[data-admin-charge-dialog]');
    if (dialog?.open) dialog.close();
  }
});

document.addEventListener('change', (event) => {
  const target = event.target as HTMLElement;
  if (!target.closest('[data-admin-charge-dialog]')) return;
  const name = target.getAttribute('name') ?? '';
  if (name === 'password' || name === 'confirmCharge') return;
  if (name === 'mode') syncChargeDialogMode();
  invalidateChargePreview();
});

document.addEventListener('input', (event) => {
  const target = event.target as HTMLElement;
  if (!target.closest('[data-admin-charge-dialog]')) return;
  const name = target.getAttribute('name') ?? '';
  if (name === 'password' || name === 'confirmCharge') return;
  if ((target as HTMLInputElement).type === 'checkbox') return;
  invalidateChargePreview();
});

const adminChargeDialog = document.querySelector<HTMLDialogElement>('[data-admin-charge-dialog]');
adminChargeDialog?.addEventListener('close', () => {
  if (lastChargeAttempted && openCustomerId) {
    lastChargeAttempted = false;
    void openCustomer(openCustomerId).catch((error) => setAppError(friendly(error)));
  }
});
