// Mobile administration overhaul regression coverage.
// Audits every primary destination and dense secondary workspace with realistic
// synthetic records, then verifies the critical mobile admin interactions and
// touch/input ergonomics. All API responses are mocked; no live service or
// customer data is used.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';

const PORT = 4570;
const BASE = `http://localhost:${PORT}`;
let server;
let browser;

before(async () => {
  server = spawn(process.execPath, ['tests/browser/preview-server.mjs', 'preview', '--port', String(PORT)], {
    stdio: 'ignore',
    windowsHide: true,
  });
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      if ((await fetch(BASE + '/', { signal: AbortSignal.timeout(1500) })).ok) {
        browser = await chromium.launch();
        return;
      }
    } catch {
      // ready check
    }
    await delay(500);
  }
  throw new Error('preview server did not become ready');
});

after(async () => {
  await browser?.close();
  server?.kill();
});

const PRIMARY_BY_VIEW = {
  overview: 'today', customers: 'customers', restrictions: 'customers', leads: 'sales', 'quick-estimate': 'sales',
  commercial: 'sales', reviews: 'sales', promotions: 'sales', 'address-reviews': 'sales', calendar: 'schedule',
  recurring: 'schedule', 'new-booking': 'schedule', dispatch: 'schedule', jobs: 'work', finance: 'finance',
  gift: 'finance', employees: 'team', timekeeping: 'team', careers: 'team', documents: 'documents', reports: 'reports',
  pricing: 'settings', branches: 'settings', communications: 'settings', storage: 'settings', settings: 'settings',
};
const FIRST_VIEW_BY_PRIMARY = {
  today: 'overview', customers: 'customers', sales: 'leads', schedule: 'calendar', work: 'jobs',
  finance: 'finance', team: 'employees', documents: 'documents', reports: 'reports', settings: 'pricing',
};

const now = '2026-12-27T15:00:00.000Z';
const person = { first_name: 'Alexandria-Catherine', last_name: 'Montgomery-Sutherland-Williams', company_name: 'Gulf Coast Multi-Property Holdings and Management LLC' };
const customer = {
  id: 'cust_1', ...person, status: 'active', source: 'website', primary_branch_id: 'branch_tampa', branch_name: 'Tampa Bay',
  email: 'alexandria.montgomery-sutherland@example-long-domain.test', phone: '+1 (850) 426-8479 x123',
  recurring_frequency: 'biweekly', next_appointment_at: now, last_service_at: '2026-12-20T15:00:00.000Z',
  unsigned_document_count: 3, due_task_count: 2, balance_cents: 128750,
};
const property = {
  id: 'prop_1', label: 'Primary Residence — Downstairs Guest Suite and Pool House', line1: '12345 Very Long Coastal Boulevard Northeast',
  line2: 'Apartment 1408 Building C', city: 'New Port Richey', state: 'FL', postal_code: '34668', property_type: 'house',
  square_feet: 4200, bedrooms: 6, full_baths: 4, half_baths: 2, stories: 3, beds: 0, pets: 'dog', is_primary: 1, status: 'active',
  access_notes: 'Please use the side entrance beside the detached garage; the gate code is managed in the secure access vault.',
  parking_notes: 'Park in the visitor spaces at the far end of the driveway; do not block the neighbor driveway on Thursdays.',
  internal_notes: 'Large dog is friendly but should be secured during the initial walkthrough. Customer prefers text arrival notice.',
};
const appointment = {
  id: 'appt_1', reference: 'HC-20261227-ABCDEF-EXTENDED', status: 'confirmed',
  start_at: '2026-12-28T15:00:00.000Z', end_at: '2026-12-28T18:00:00.000Z', branch_id: 'branch_tampa',
  customer_id: 'cust_1', property_id: 'prop_1', ...person, company_name: '', property_label: property.label,
  line1: property.line1, line2: property.line2, city: property.city, state: 'FL', postal_code: '34668',
  service_name: 'Deep Cleaning With Move-Out Add-Ons and Interior Windows', service_code: 'deep',
  duration_minutes: 180, crew_size: 3, assigned_names: 'Hayli, Another Employee With Long Name, Third Cleaner',
  staffing_pending: 1, total_cents: 67850, email: customer.email, phone: customer.phone,
};
const invoice = {
  id: 'inv_1', number: 'INV-2026-000123', first_name: person.first_name, last_name: person.last_name, customer_id: 'cust_1',
  customer_email: customer.email, status: 'open', total_cents: 128750, balance_cents: 128750, amount_paid_cents: 0,
  due_date: '2026-12-31', service_code: 'deep', service_name: 'Deep Cleaning', created_at: now, updated_at: now,
};
const signingRequest = {
  id: 'signreq_1', bundle_code: 'customer.deep', packet_name: 'Residential Deep Cleaning Packet', status: 'pending',
  signed_count: 2, document_count: 4, awaiting_verification: 1, first_name: person.first_name, last_name: person.last_name,
  signer_email: customer.email, booking_reference: appointment.reference, created_at: now, subject_type: 'customer',
};
const employee = {
  id: 'team_hayli', display_name: 'Hayli — Owner Operator and Lead Cleaning Professional', email: 'owner@sparkling-standard.com',
  phone: '+1 (850) 426-8479', branch_id: 'branch_pensacola', branch_ids: ['branch_pensacola', 'branch_tampa'],
  status: 'active', is_bookable: 1, is_solo: 1, is_lead: 1, pay_rate_regular_cents: 2200, pay_rate_lead_cents: 2600,
  pay_rate_solo_cents: 2800, hire_date: '2026-01-15',
};
const leadRecord = {
  id: 'lead_1', ...person, email: customer.email, phone: customer.phone, request_type: 'residential_estimate',
  pipeline_stage: 'contacted', stage_label: 'Contacted', status: 'new', source: 'website', created_at: now,
  quote_reference: 'SS-20261227-ABCDEF', total_due: '1287.50', service_address: property.line1,
  estimated_value_cents: 128750, customer_name: `${person.first_name} ${person.last_name}`, owner_name: 'Hayli',
  owner_admin_user_id: 'admin_owner', next_action: 'Call to confirm scope and email the formal estimate and agreement.',
  follow_up_at: '2026-12-28T15:00:00.000Z', follow_up_overdue: true, service_label: 'Deep Cleaning',
  notes: 'Customer asked about move-out timing and whether window interiors are included.', customer_id: 'cust_1',
};
const richCustomerDetail = {
  customer,
  contacts: [{ id: 'c1', kind: 'email', value: customer.email, is_primary: 1 }, { id: 'c2', kind: 'phone', value: customer.phone, is_primary: 1 }],
  properties: [property, { ...property, id: 'prop_2', label: 'Rental Property — Beachfront Condominium Unit 1204', line1: '9876 Gulf View Parkway South', city: 'St. Petersburg', postal_code: '33701', is_primary: 0 }],
  notes: [{ id: 'note_1', note: 'Customer requested special attention to the upstairs guest bathroom grout and interior windows. Prefers unscented products where possible.', created_at: now }],
  leads: [leadRecord],
  estimates: [{ id: 'est_1', estimate_number: 'EST-2026-0042', status: 'accepted', total_cents: 128750, created_at: now }],
  appointments: [appointment, { ...appointment, id: 'appt_2', reference: 'HC-20261215-LMNOPQ', status: 'completed', start_at: '2026-12-15T15:00:00.000Z', end_at: '2026-12-15T18:00:00.000Z', staffing_pending: 0 }],
  recurringPlans: [{ id: 'plan_1', frequency: 'biweekly', status: 'active', next_visit_date: '2027-01-11', service_name: 'Recurring Residential Cleaning', price_cents: 24500, crew_size: 2, assigned_names: 'Hayli, Another Employee With Long Name' }],
  invoices: [invoice, { ...invoice, id: 'inv_2', number: 'INV-2026-000099', status: 'paid', total_cents: 27500, balance_cents: 0, amount_paid_cents: 27500 }],
  paymentAuthorizations: [{ id: 'pay_auth_1', status: 'active', effective_status: 'active', authorization_kind: 'recurring', frequency: 'biweekly', max_amount_cents: 35000, expires_at: '2027-12-31', signed_at: now, property_address: property.line1 }],
  automaticPayments: {
    enabled: true, authorizationStatus: 'verified', paymentMethodStatus: 'available', ready: true, prerequisites: [],
    paymentMethod: { brand: 'visa', last4: '4242', expMonth: 12, expYear: 2030 },
    lastPayment: { id: 'pay_1', status: 'succeeded', amountCents: 48750, tipCents: 4500, receivedAt: now },
    outstandingInvoices: { count: 1, balanceCents: 128750 }, savedCardsEnabled: true, offSessionEnabled: true,
  },
  billingWorkspace: {
    profile: { customerId: 'cust_1', billingName: `${person.first_name} ${person.last_name}`, billingEmail: customer.email, billingAddress: `${property.line1}, ${property.city}, FL 34668`, branchName: 'Tampa Bay', stripeCustomerId: 'cus_test_long_reference' },
    paymentMethods: [{ id: 'pm_1', brand: 'visa', last4: '4242', expMonth: 12, expYear: 2030, billingName: person.first_name, isDefault: true, status: 'active', statusLabel: 'Active', readyForManualCharge: true }],
    authorizations: [{ id: 'pay_auth_1', authorizationKind: 'recurring', frequency: 'biweekly', status: 'active', effectiveStatus: 'active', statusLabel: 'Active', amountCents: 35000, maxAmountCents: 40000, serviceCode: 'residential-cleaning', propertyAddress: property.line1, collectionTiming: 'after_service', expiresAt: '2027-12-31', signedAt: now, savedPaymentMethodId: 'pm_1', savedPaymentMethodLabel: 'Visa ending in 4242', documentTitle: 'Payment Method Authorization', usageCount: 1, usageTotalCents: 24500 }],
    services: [{ code: 'residential-cleaning', name: 'Residential Cleaning', category: 'residential', taxable: false }],
    outstandingInvoices: [invoice], deployment: { savedCardsEnabled: true, offSessionEnabled: true },
  },
  signingRequests: [signingRequest], documents: [signingRequest],
  payments: [{ id: 'pay_1', invoice_id: 'inv_1', appointment_id: 'appt_1', provider: 'stripe', status: 'succeeded', amount_cents: 48750, tip_cents: 4500, received_at: now, created_at: now }],
  communications: [{ id: 'comm_1', channel: 'email', direction: 'outbound', status: 'delivered', subject: 'Important preparation details for your upcoming deep cleaning appointment and arrival window', created_at: now }],
  jobMedia: [{ id: 'media_1', appointment_id: 'appt_1', kind: 'before', created_at: now }],
  tipAllocations: [],
  timeline: [
    { at: '2026-12-27T14:30:00.000Z', kind: 'communication', title: 'Email sent to customer about upcoming service', detail: 'Subject: Important preparation details for your upcoming deep cleaning appointment and arrival window', entityType: 'communication', entityId: 'comm_1', appointmentId: 'appt_1' },
    { at: '2026-12-26T20:20:00.000Z', kind: 'payment', title: 'Payment Succeeded', detail: '$487.50 including $45.00 gratuity via Stripe', entityType: 'payment', entityId: 'pay_1', invoiceId: 'inv_1', appointmentId: 'appt_1' },
  ],
  tasks: [{ id: 'task_1', title: 'Follow up on outstanding invoice and confirm next recurring visit', status: 'open', due_date: '2026-12-28', priority: 'high', category: 'billing' }],
  reviewState: { status: 'reviewed', invitation_count: 1, last_invited_at: now }, gifts: [], quickEstimates: [],
};

function installMocks(page, postLog) {
  const json = (route, body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ ok: true, ...body }) });
  page.route('**/api/admin/**', (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const p = url.pathname;
    if (req.method() === 'POST') {
      const body = req.postDataJSON();
      postLog.push({ path: p, body });
      if (p === '/api/admin/customers') return json(route, { id: body.customerId || 'cust_1' });
    }
    if (p === '/api/admin/auth') return json(route, { configured: true, setupRequired: false, authenticated: true, actor: { id: 'admin_owner', name: 'Hayli — Owner and Operator', role: 'owner', branchId: null, permissions: ['*'], mfaEnabled: true, mfaMethod: 'email' }, csrf: 'csrf-test' });
    if (p === '/api/admin/overview') return json(route, {
      counts: { todayJobs: 6, tomorrowJobs: 5, requests: 4, unassignedJobs: 2, leads: 8, unsignedAgreements: 4, staffingPending: 2 }, today: '2026-12-27', canViewFinance: true,
      financeSummary: { canView: true, outstandingCount: 6, outstandingBalanceCents: 1287500, overdueCount: 2, overdueBalanceCents: 428750, failedPaymentEvents: 1, overdueInvoices: [invoice] },
      tasksSummary: { open: 6, overdue: 2, dueToday: 2 }, todaySchedule: [appointment], upcomingSchedule: [appointment],
      tasks: [{ id: 'task_1', title: 'Call customer about recurring schedule and signed agreement', status: 'open', due_date: '2026-12-26', priority: 'high', category: 'follow_up', ...person, customer_id: 'cust_1', detail: 'Customer needs confirmation on start time, pet arrangements and gate instructions.', quote_reference: 'SS-20261227-ABCDEF' }],
      alerts: [{ id: 'alert_1', severity: 'high', title: 'Booking availability degraded for Tampa Bay', detail: 'Customer-facing month availability exceeded the safe response time repeatedly.', created_at: now, status: 'open' }],
      alertHistory: [], recentLeads: [leadRecord], recentPayments: [{ ...invoice, status: 'succeeded', amount_cents: 48750, tip_cents: 4500, provider: 'stripe', received_at: now }], recentJobUpdates: [{ ...appointment, status: 'completed', updated_at: now }],
      workerStatus: { latestRunStatus: 'completed', latestRunStartedAt: now, unresolvedPlans: 0, verified: true },
      observability: { openAlerts: 1, escalatedAlerts: 0, highSeverityAlerts: 1, workerVerified: true, bookingAvailabilityHealthy: false, notificationFailures: 2, paymentFailures: 1, note: 'One operational alert is open for owner review.' },
    });
    if (p === '/api/admin/customers') {
      if (url.searchParams.get('id')) return json(route, richCustomerDetail);
      return json(route, { customers: [customer, { ...customer, id: 'cust_2', first_name: 'Christopher-James', last_name: 'Van Der Berg-Montgomery', company_name: 'Harborview Vacation Rentals and Property Management', email: 'chris.vanderberg@example.test', balance_cents: 45200, status: 'archived' }], total: 2, limit: 25, offset: 0 });
    }
    if (p === '/api/admin/requests') return json(route, {
      requests: [{ id: 'req_1', reference: 'SS-20261227-ABCDEF', ...person, company_name: '', email: customer.email, phone: customer.phone, request_type: 'residential_estimate', status: 'pending', start_at: appointment.start_at, end_at: appointment.end_at, property_label: property.label, line1: property.line1, city: property.city, state: 'FL', postal_code: '34668', branch_id: 'branch_tampa', branch_name: 'Tampa Bay', payload_json: JSON.stringify({ serviceType: 'deep', bedrooms: 6, fullBaths: 4, notes: 'Long special instructions about pets and access.' }), quote_reference: 'SS-20261227-ABCDEF', total_due: '1287.50', created_at: now, archived_at: null, test_flag: 0 }],
      appointments: [appointment], weekAppointments: [appointment, { ...appointment, id: 'appt_2', start_at: '2026-12-29T18:30:00.000Z', end_at: '2026-12-29T21:30:00.000Z', reference: 'HC-20261229-ZZZZZZ' }],
    });
    if (p === '/api/admin/leads') return json(route, { leads: [leadRecord, { ...leadRecord, id: 'lead_2', first_name: 'Christopher-James', last_name: 'Van Der Berg-Montgomery', company_name: 'Harborview Vacation Rentals', request_type: 'str_turnover', pipeline_stage: 'qualified' }], total: 2, limit: 50, offset: 0 });
    if (p === '/api/admin/pipeline') {
      if (url.searchParams.get('id')) return json(route, { lead: leadRecord, history: [{ at: now, action: 'Stage changed', detail: 'New to Contacted by Hayli' }], tasks: [{ id: 'task_1', title: 'Call customer', status: 'open', due_date: '2026-12-28' }], estimates: [{ id: 'est_1', estimate_number: 'EST-2026-0042', status: 'accepted', total_cents: 128750 }], communications: [{ id: 'comm_1', channel: 'email', subject: 'Your estimate', created_at: now }] });
      return json(route, { leads: [leadRecord, { ...leadRecord, id: 'lead_2', customer_name: 'Christopher-James Van Der Berg-Montgomery', pipeline_stage: 'qualified', estimated_value_cents: 452000 }], stages: [{ id: 'new', label: 'New' }, { id: 'contacted', label: 'Contacted' }, { id: 'qualified', label: 'Qualified' }, { id: 'proposal', label: 'Proposal' }, { id: 'won', label: 'Won', closed: true }, { id: 'lost', label: 'Lost', closed: true }], owners: [{ id: 'admin_owner', display_name: 'Hayli' }], summary: { openCount: 2, openValueCents: 560750, overdueFollowUps: 1, unassigned: 0 }, canWrite: true });
    }
    if (p === '/api/admin/tasks') return json(route, { tasks: [{ id: 'task_1', title: 'Call customer about recurring schedule and signed agreement', status: 'open', due_date: '2026-12-28', priority: 'high', category: 'follow_up', ...person, detail: 'Customer needs confirmation on start time and pet arrangements.' }], total: 1, summary: { open: 1, overdue: 0, dueToday: 1 }, canWrite: true });
    if (p === '/api/admin/finance') {
      if (url.searchParams.get('view') === 'checkout_sessions') return json(route, { sessions: [{ id: 'cs_1', quote_reference: 'SS-20261227-ABCDEF', updated_at: now, status: 'expired', amount_cents: 128750, classification: { category: 'Abandoned checkout', explanation: 'Customer left the Stripe Checkout page before paying.' }, stripe_session_id: 'cs_test_long_session_reference_1234567890', request_id: 'req_1' }] });
      if (url.searchParams.get('view') === 'credits') return json(route, { credits: [{ id: 'cred_1', source: 'Service recovery credit', remaining_cents: 5000, status: 'active' }] });
      if (url.searchParams.get('id')) return json(route, { invoice, lines: [{ description: 'Deep cleaning service — 6 bedrooms, 4 full bathrooms, 2 half bathrooms and interior windows', total_cents: 128750 }], payments: [{ id: 'pay_1', provider: 'stripe', amount_cents: 48750, status: 'succeeded', created_at: now }], receipts: [{ status: 'sent', sent_at: now }], tips: { payments: [], allocations: [], summary: { collectedCents: 4500, allocatedCents: 0, unallocatedCents: 4500, refundedCents: 0, paidOutCents: 0 } } });
      return json(route, { invoices: [invoice, { ...invoice, id: 'inv_2', number: 'INV-2026-000122', status: 'paid', total_cents: 127500, balance_cents: 0, amount_paid_cents: 127500 }], total: 2, limit: 25, offset: 0, summary: { invoices: { total: 1287500 }, payments: { total: 985000 }, outstanding: { total: 428750 }, gifts: { balance: 25000 } }, services: [{ code: 'residential-cleaning', name: 'Residential Cleaning', taxable: 0 }, { code: 'deep-cleaning', name: 'Deep Cleaning', taxable: 0 }] });
    }
    if (p === '/api/admin/operations') {
      const view = url.searchParams.get('view');
      if (view === 'jobs') return json(route, { jobs: [appointment, { ...appointment, id: 'appt_2', reference: 'HC-20261215-LMNOPQ', status: 'completed' }], team: [{ ...employee, is_solo: 1, is_lead: 1, branch_id: 'branch_pensacola' }] });
      if (view === 'recurring') return json(route, { recurringEnabled: true, recurring: [{ id: 'plan_1', customer_id: 'cust_1', ...person, customer_email: customer.email, frequency: 'biweekly', status: 'active', next_visit_date: '2027-01-11', start_date: '2026-11-01', service_name: 'Recurring Residential Cleaning', price_cents: 24500, labor_hours: 4.5, duration_minutes: 180, crew_size: 2, assigned_names: 'Hayli, Another Employee With Long Name', property_label: property.label, line1: property.line1, city: property.city, state: 'FL', postal_code: '34668', branch_id: 'branch_tampa', notes: 'Customer requests the same crew and unscented products.' }], team: [employee], workerRuns: [{ run_key: '2026-12-26', status: 'completed', plans_scanned: 3, plans_synced: 3, errors: 0, detail_json: '[]' }] });
      if (view === 'occurrences') return json(route, { occurrences: [{ occurrence_date: '2027-01-11', status: 'scheduled', appointment_id: 'appt_1', reference: appointment.reference }] });
      if (view === 'team') return json(route, { team: [employee, { ...employee, id: 'team_2', display_name: 'Another Employee With A Very Long Display Name', email: 'another.employee@example.test', branch_id: 'branch_tampa', branch_ids: ['branch_tampa'] }] });
      return json(route, {});
    }
    if (p === '/api/admin/employees') {
      if (url.searchParams.get('view') === 'member') return json(route, { onboarding: [{ key: 'handbook', title: 'Handbook acknowledgement', status: 'complete' }], training: [{ id: 'trn_1', module_title: 'Residential Deep Cleaning Standards and Safety Certification', status: 'complete', completed_at: now }], performance: [{ id: 'perf_1', title: 'Quarterly quality review', created_at: now, rating: 4.8, notes: 'Consistently high customer feedback and detailed work.' }], expirations: [], documents: [], emergencyContacts: [] });
      if (url.searchParams.get('view') === 'payroll') return json(route, { period: { id: 'payperiod_1', period_start: '2026-12-14', period_end: '2026-12-27', status: 'calculated', branch_id: 'branch_tampa' }, entries: [{ team_member_id: 'team_hayli', display_name: 'Hayli', gross_cents: 184500, regular_minutes: 3600, overtime_minutes: 240, status: 'calculated' }], adjustments: [{ id: 'adj_1', label: 'Travel reimbursement', amount_cents: 4250 }] });
      return json(route, { profiles: [employee], modules: [{ id: 'mod_1', title: 'Customer Privacy and Secure Access Refresher', required: 1 }], assignments: [{ id: 'asg_1', module_title: 'Residential Deep Cleaning Standards and Safety Certification', team_member_name: 'Hayli', status: 'complete', due_date: '2026-12-31' }], inspections: [{ id: 'insp_1', appointment_reference: appointment.reference, team_member_name: 'Hayli', score: 96, status: 'completed', created_at: now }], payroll: [{ id: 'payperiod_1', period_start: '2026-12-14', period_end: '2026-12-27', status: 'calculated', branch_id: 'branch_tampa' }], timeOff: [{ id: 'to_1', team_member_name: 'Hayli', start_at: now, end_at: '2026-12-30T22:00:00.000Z', status: 'approved', reason: 'Personal appointment' }] });
    }
    if (p === '/api/admin/documents') {
      const view = url.searchParams.get('view');
      if (view === 'library') return json(route, { library: { families: [{ familyKey: 'residential-deep', title: 'Residential Deep Cleaning Agreement', category: 'residential', approvedTemplateId: 'doc_1', approvedVersionLabel: 'Version 1.0', approvedSourceKind: 'text', approvedAt: now, legalReviewStatus: 'owner_approved', draftTemplateId: null, draftVersionLabel: null, draftUpdatedAt: null, draftCount: 0, retiredCount: 0, versionCount: 1, packetCount: 2, activePacketCount: 1, packetNames: ['Residential Deep Cleaning Packet'], archivedAt: null, state: 'active' }], drafts: [], totals: { families: 1, approved: 1, drafts: 0, retired: 0, archivedFamilies: 0 } } });
      if (view === 'bundles') return json(route, { bundles: [{ id: 'bundle_1', code: 'customer.deep', name: 'Residential Deep Cleaning Packet With Extended Legal Documents', purpose: 'customer', packet_type: 'deep', document_count: 4, approved_document_count: 4, required_document_count: 3, status: 'active', is_system: 0 }] });
      if (view === 'requests') return json(route, { requests: [signingRequest] });
      if (view === 'reminder-settings') return json(route, { settings: { enabled: false, firstHours: 24, secondHours: 72 } });
      if (view === 'updates') return json(route, { updates: [] });
      if (view === 'request') return json(route, { request: signingRequest, signatures: [], ownerEmail: null, subject: { customerId: 'cust_1', customerName: `${person.first_name} ${person.last_name}` } });
      return json(route, {});
    }
    if (p === '/api/admin/branches') {
      const branchBase = { managerAdminUserId: 'admin_owner', managerName: 'Hayli', gbpProfileId: '', gbpMapsUrl: '', planningCrews: 0, hours: { label: 'Seven days a week, 7:00 a.m. - 7:00 p.m.', workdayStart: '07:00', workdayEnd: '19:00', workdays: [0, 1, 2, 3, 4, 5, 6], holidays: ['2026-12-25', '2027-01-01'] }, staffSummary: { activeBookable: 2 }, pricingSummary: { latestVersion: 1, status: 'published', fingerprint: '2026-10-25.engine-calibration-supportive-tax.v1.49705bdc08ec90b4', publishedAt: now }, lifecycle: 'live', publicName: 'Tampa Bay', publicSlug: 'tampa-bay', regionLabel: 'Tampa Bay: Pasco, Pinellas and Hillsborough Counties', timezone: 'America/New_York', publicPhone: '(850) 426-8479', publicEmail: 'customer-service@sparkling-standard.com', hoursLabel: 'Seven days a week', serviceAreaZips: ['33503', '33510', '33511', '33523', '33525', '33527', '33530', '33534', '33540', '33541', '33542', '33543', '33544', '33545', '33547', '33548', '33549', '33550', '33556', '33558', '33559', '33563', '33565', '33566', '33567', '33569', '33570', '33572', '33573', '33574', '33576', '33578', '33579', '33584', '33592', '33594', '33596', '33597', '33598', '33602', '33603', '33604', '33605', '33606', '33607', '33609', '33610', '33611', '33612', '33613', '33614', '33615', '33616', '33617', '33618', '33619', '33620', '33621', '33624', '33625', '33626', '33629', '33634', '33635', '33637', '33647', '33701', '33702', '33703', '33704', '33705', '33706', '33707', '33708', '33709', '33710', '33711', '33712', '33713', '33714', '33715', '33716', '33744', '33755', '33756', '33759', '33760', '33761', '33762', '33763', '33764', '33765', '33767', '33770', '33771', '33772', '33773', '33774', '33776', '33777', '33778', '33781', '33782', '33785', '33786', '33809', '33810', '33849', '33860', '34610', '34637', '34638', '34639', '34652', '34653', '34654', '34655', '34667', '34668', '34669', '34677', '34679', '34681', '34683', '34684', '34685', '34688', '34689', '34690', '34691', '34695', '34698'], serviceStates: ['FL'], originAddress: 'Ridge Road & US Highway 19', originCity: 'Port Richey', originState: 'FL', originPostalCode: '34668', originLat: 28.2804511, originLng: -82.7172131, originPlaceId: '', travelLimitMiles: 20, services: { residential: 'bookable', str: 'estimate_enabled', commercial: 'estimate_enabled', church: 'estimate_enabled' }, gbpStatus: 'not_created', gbpUrl: '', reviewUrl: '', reviewRequestsEnabled: false, reviewRequestDelayHours: 24, reviewRequestMaxPerCustomer: 1, calendarId: '', calendarName: 'Sparkling Standard - Tampa Bookings', launchNote: 'Configured for launch readiness; public booking off until owner activates.', readiness: { ready: true, blockers: [], warnings: ['google_profile_not_verified'], checklist: [{ key: 'branch_staffing_missing', label: 'At least one active bookable employee', status: 'complete', detail: '2 active bookable employees' }, { key: 'branch_gbp_unverified', label: 'Google Business Profile verified', status: 'warning', detail: 'Optional for website booking.' }] }, calendarBinding: { configured: true, source: 'environment', environmentVariable: 'GOOGLE_CALENDAR_ID_TAMPA', savedValueMatchesEnvironment: null, precedence: 'Saved branch calendar takes precedence over the environment value.' }, configDiagnostics: { origin: { configured: true, source: 'branch_settings', savedOriginConfigured: true, savedAddress: 'Ridge Road & US Highway 19, Port Richey, FL 34668', savedCoordinatesVerifiedAt: now, savedMatchesEnvironment: null, publicBookingPrecedence: 'Saved branch dispatch origin is authoritative.', warning: '' } } };
      const data = { branches: [{ ...branchBase, id: 'branch_pensacola', publicName: 'Pensacola', publicSlug: 'pensacola', timezone: 'America/Chicago', planningCrews: 2 }, { ...branchBase, id: 'branch_tampa' }], managers: [{ id: 'admin_owner', display_name: 'Hayli', email: 'owner@sparkling-standard.com', role_id: 'owner', branch_id: null }] };
      if (url.searchParams.get('view') === 'calendar_status') return json(route, { configured: true, connected: true, reason: '', calendarName: 'Sparkling Standard - Tampa Bookings', timeZone: 'America/New_York', binding: branchBase.calendarBinding });
      return json(route, url.searchParams.get('branchId') ? { branch: data.branches[1], ...data } : data);
    }
    if (p === '/api/admin/dispatch') {
      const team = [{ id: 'team_hayli', name: 'Hayli', email: 'owner@sparkling-standard.com', role: 'solo', status: 'active', bookable: true, branchId: 'branch_pensacola', branchIds: ['branch_pensacola', 'branch_tampa'], services: ['standard', 'deep'], equipment: ['standard-kit'], transportMode: 'independent', canDrive: true, seats: 2, canTransportEquipment: true, maxWeeklyHours: 40, overtimeApproved: true, workdays: [0, 1, 2, 3, 4, 5, 6], workdayStart: '07:00', workdayEnd: '19:00', originConfigured: true, originAddress: '123 Private Employee Home Address Lane, Cantonment, FL 32533', originLat: 30.61, originLng: -87.34, preferredOrigin: 'registered', personalOriginEligible: true, altOriginAddress: '', altOriginLat: null, altOriginLng: null, notes: 'Private notes for dispatch only.', readiness: [], onboarding: { satisfied: true, missing: [] } }];
      return json(route, { unassigned: [{ ...appointment, startAt: appointment.start_at, customer: `${person.first_name} ${person.last_name}`, location: property.line1, serviceCode: 'deep', crewSize: 2 }], jobs: [appointment], decisions: [], recommendations: [], exceptions: [], lanes: [{ name: 'Hayli', jobs: [{ startAt: appointment.start_at, reference: appointment.reference, customer: `${person.first_name} ${person.last_name}`, location: property.line1 }] }], team, settings: { mode: 'analysis_only', autoAssignEnabled: false, paused: true, reassignmentRecommendations: false, minSavingsCents: 2500, maxCandidates: 8, vehicleCostCentsPerMile: 25, travelPayPercent: 50, weights: { travel: 1, miles: 0.2, labor: 0.1, workload: 0.5, continuity: 12, shared: 1 } }, counts: { unassigned: 1, assignedToday: 1, autoAssignedToday: 0, pendingRecommendations: 0, coverageExceptions: 1, dispatchReady: 1, team: 1 }, metadata: { branches: [{ id: 'branch_pensacola', name: 'Pensacola', timezone: 'America/Chicago' }, { id: 'branch_tampa', name: 'Tampa Bay', timezone: 'America/New_York' }] } });
    }
    if (p === '/api/admin/reports') return json(route, { report: { generatedAt: now, customers: { active: 24, archived: 2 }, leads: [{ stage: 'new', count: 5 }], appointments: [{ status: 'completed', count: 36 }], recurring: [{ status: 'active', count: 8 }], invoices: [{ status: 'open', count: 4 }], financial: { quotedCents: 458000, invoicedCents: 1287500, collectedCents: 985000, outstandingCents: 428750, discountCents: 25000, refundedCents: 15000, netCollectedCents: 970000, recurringMonthlyCents: 196000 }, aging: { current: { count: 2, cents: 128750 }, days_1_30: { count: 1, cents: 150000 }, days_31_60: { count: 1, cents: 150000 }, days_61_plus: { count: 0, cents: 0 } }, retention: { repeatCustomerRate: 42.5 }, conversion: { estimateToBookingRate: 34.5, stageCounts: { new: 5, contacted: 3 } }, leadSources: [{ source: 'website', leads: 18, converted: 6, conversionRate: 33.3, revenueCents: 1250000 }], labor: { durationVariance: {}, schedulingUtilization: {} }, workerReliability: {}, quality: {}, profitability: { revenueCents: 985000, grossMarginPercent: 68.3 }, metricDictionary: [{ metric: 'Collected payments', definition: 'Payments marked succeeded.' }] } });
    if (p === '/api/admin/analytics') return json(route, { report: { sessions: 1280, pageViews: 4250, eventCount: 1820, rangeDays: 30, consentVersion: 'v1', funnel: [{ event: 'estimate_start', count: 240, sessions: 180, rateFromSessions: 14.1 }], topPages: [{ path: '/estimate/residential/', views: 820 }], sources: [{ source: 'google', sessions: 740 }], campaigns: [{ campaign: 'tampa_launch', source: 'google', medium: 'cpc', sessions: 120 }] } });
    if (p === '/api/admin/accounts') {
      const view = url.searchParams.get('view');
      if (view === 'admins') return json(route, { admins: [{ id: 'admin_owner', display_name: 'Hayli — Owner and Operator', email: 'owner@sparkling-standard.com', role_id: 'owner', branch_name: '', mfa_enabled: 1, status: 'active' }] });
      if (view === 'sessions') return json(route, { sessions: [{ created_at: now, expires_at: '2027-01-03T15:00:00.000Z', current: true }] });
      return json(route, { audit: [{ created_at: now, actor_name: 'Hayli', action: 'branch.settings_saved', entity_type: 'branch', entity_id: 'branch_tampa', detail: 'Tampa branch settings updated' }], total: 1, limit: 50, offset: 0 });
    }
    if (p === '/api/admin/security') return json(route, { scope: 'all_administrators', sessions: [{ adminName: 'Hayli', adminEmail: 'owner@sparkling-standard.com', role: 'owner', device: 'Chrome on Windows 11 · Tampa Bay Office', networkFingerprint: '192.0.2.0', createdAt: now, lastSeenAt: now, expiresAt: '2027-01-03T15:00:00.000Z', active: true }], events: [{ at: now, adminName: 'Hayli', action: 'Login succeeded', detail: 'Email verification completed.', ip: '192.0.2.1' }] });
    if (p === '/api/admin/readiness') return json(route, { ready: true, checks: [{ key: 'database', label: 'Database', ready: true, detail: 'Connected' }, { key: 'turnstile', label: 'Turnstile', ready: false, detail: 'Owner deferred' }] });
    if (p === '/api/admin/timekeeping') return json(route, { weekStart: '2026-12-21', weekEnd: '2026-12-27', employees: [{ id: 'team_hayli', display_name: 'Hayli', totals: { workMinutes: 2100, overtimeMinutes: 120, breakMinutes: 90, mealMinutes: 30, workLabel: '35h 00m', breakLabel: '1h 30m', mealLabel: '30m', overtimeLabel: '2h 00m', grossLabel: '$1,845.00' }, openInterval: null, missingClockOut: false, lateArrivals: [], intervals: [] }], events: [{ occurred_at: now, display_name: 'Hayli', action: 'clock_in', location_status: 'verified', accuracy_m: 12, lat: 28.28, lng: -82.72 }], corrections: [{ id: 'corr_1', created_at: now, display_name: 'Hayli', message: 'Missed clock out due to mobile connection.' }] });
    if (p === '/api/admin/gifts') return json(route, { configured: true, summary: { issuedCount: 12, activeCount: 4, futureCount: 1, partialCount: 1, outstandingCents: 125000, redeemedCents: 45000 }, records: [{ code: 'SSGC-2026-ABCD-EFGH', purchaserName: person.first_name, purchaserEmail: 'alex@example.test', recipientName: 'Christopher-James Van Der Berg-Montgomery', recipientEmail: 'recipient@example.test', valueCents: 25000, redeemedCents: 5000, remainingCents: 20000, validFromDate: '2026-12-01', status: 'active', activationState: 'Partially redeemed', issuedAt: now, stripeSessionId: 'cs_long_test_reference', message: 'Happy holidays!', history: [], adjustments: [] }] });
    if (p === '/api/admin/reviews') return json(route, { requests: [{ id: 'rev_1', ...person, appointment_start: now, line1: property.line1, city: property.city, branch_id: 'branch_tampa', branch_name: 'Tampa Bay', status: 'queued', scheduled_at: now, sent_at: null, suppressed_reason: '', error_detail: '' }], appointments: [{ id: 'appt_1', customer_id: 'cust_1', ...person, start_at: now, line1: property.line1, city: property.city, branch_id: 'branch_tampa', branch_name: 'Tampa Bay', customer_email: customer.email, review_url: 'https://g.page/r/example/review', review_requests_enabled: 0, customer_review_status: 'never_invited', latest_status: '' }] });
    if (p === '/api/admin/promotions') return json(route, { promotions: [{ id: 'promo_1', name: 'Holiday Deep Cleaning Special With Extended Name', code: 'HOLIDAY15', kind: 'percent', percent: 15, valueCents: 0, scope: 'cleaning', services: ['deep-cleaning'], branches: ['branch_pensacola', 'branch_tampa'], startsAt: now, expiresAt: '2027-01-15T00:00:00.000Z', bookedDeadlineAt: null, redeemedCount: 3, maxRedemptions: 50, status: 'active', displayStatus: 'active', editable: true }], legacyPromotions: [] });
    if (p === '/api/admin/bookings') {
      if (url.searchParams.get('view') === 'job') return json(route, { job: appointment, invoice, documents: [signingRequest], invoices: [invoice], payments: [{ id: 'pay_1', provider: 'stripe', status: 'succeeded', amount_cents: 48750, tip_cents: 4500, received_at: now }], photos: [], communications: [], crew: [{ id: 'team_hayli', display_name: employee.display_name }], changeOrders: [], issueReports: [], timeline: [] });
      return json(route, { jobs: [appointment], appointments: [appointment], requests: [] });
    }
    if (p === '/api/admin/notifications') return json(route, { notifications: [{ id: 'notif_1', title: 'Booking availability degraded for Tampa Bay', explanation: 'Customer-facing month availability exceeded the safe response time repeatedly.', created_at: now, branchId: 'branch_tampa', status: 'unread', read: false }], unread: 1 });
    if (p === '/api/admin/commercial') return json(route, { proposals: [{ id: 'prop_commercial_1', title: 'Gulf Coast Commercial Office Recurring Cleaning Proposal', status: 'draft', facility_name: 'Harborview Office Center', customer_name: person.company_name, total_cents: 425000, updated_at: now }], customers: [{ id: 'cust_1', name: person.company_name }], contracts: [], assets: [] });
    return json(route, {});
  });
}

async function openAdmin(width, height = 844) {
  const context = await browser.newContext({ viewport: { width, height } });
  const page = await context.newPage();
  page.setDefaultTimeout(9000);
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  const postLog = [];
  installMocks(page, postLog);
  await page.goto(BASE + '/admin/', { waitUntil: 'domcontentloaded' });
  await page.locator('[data-admin-app]:not([hidden])').waitFor({ state: 'visible' });
  await page.locator('[data-admin-kpis] .admin-kpi').first().waitFor({ state: 'visible' });
  return { context, page, pageErrors, postLog };
}

async function openDrawer(page) {
  const toggle = page.locator('[data-admin-menu-toggle]');
  if (!(await toggle.isVisible().catch(() => false))) return;
  const expanded = await toggle.getAttribute('aria-expanded');
  if (expanded !== 'true') await toggle.click();
  await page.waitForFunction(() => document.querySelector('.admin-sidebar')?.classList.contains('is-open'));
}

async function goView(page, view) {
  const section = page.locator(`[data-admin-view="${view}"]`);
  if (await section.isVisible().catch(() => false)) return;
  const primary = PRIMARY_BY_VIEW[view] ?? view;
  await openDrawer(page);
  await page.locator(`[data-admin-primary="${primary}"]`).click();
  await page.waitForTimeout(120);
  if (!(await section.isVisible().catch(() => false))) {
    await openDrawer(page);
    await page.locator(`[data-admin-nav="${view}"]`).click();
  }
  await section.waitFor({ state: 'visible' });
  await page.waitForTimeout(260);
}

async function layoutReport(page) {
  return page.evaluate(() => {
    const doc = document.documentElement;
    const vw = window.innerWidth;
    const active = document.querySelector('dialog[open]') || document.querySelector('.admin-view:not([hidden])');
    const offenders = [];
    if (active) {
      for (const element of active.querySelectorAll('*')) {
        const rect = element.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) continue;
        const style = getComputedStyle(element);
        if (style.visibility === 'hidden' || style.display === 'none') continue;
        const thead = element.closest('thead');
        if (thead && getComputedStyle(thead).position === 'absolute') continue;
        let parent = element.parentElement;
        let inHorizontalScroller = false;
        while (parent && parent !== active) {
          const pstyle = getComputedStyle(parent);
          if (/(auto|scroll)/.test(pstyle.overflowX) && parent.scrollWidth > parent.clientWidth + 1) {
            inHorizontalScroller = true;
            break;
          }
          parent = parent.parentElement;
        }
        if (inHorizontalScroller) continue;
        if (rect.right > vw + 1 || rect.left < -1) {
          offenders.push({
            tag: element.tagName.toLowerCase(),
            cls: String(element.className || '').slice(0, 80),
            text: (element.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 45),
            left: Math.round(rect.left),
            right: Math.round(rect.right),
          });
        }
      }
    }
    return {
      pageOverflow: doc.scrollWidth - doc.clientWidth,
      sectionOverflow: active ? active.scrollWidth - active.clientWidth : 0,
      offenders: offenders.slice(0, 8),
      activeTextLength: active?.innerText?.length ?? 0,
    };
  });
}

async function assertLayoutClean(page, label) {
  const report = await layoutReport(page);
  assert.ok(report.pageOverflow <= 1, `${label}: page overflows horizontally by ${report.pageOverflow}px`);
  assert.ok(report.sectionOverflow <= 1, `${label}: active workspace overflows by ${report.sectionOverflow}px`);
  assert.deepEqual(report.offenders, [], `${label}: controls extending outside viewport: ${JSON.stringify(report.offenders)}`);
}

test('every administrative destination and secondary workspace fits a 390px phone with populated records', async () => {
  const { context, page, pageErrors } = await openAdmin(390);
  try {
    const views = ['overview','customers','restrictions','leads','quick-estimate','commercial','reviews','promotions','address-reviews','calendar','recurring','new-booking','dispatch','jobs','finance','gift','employees','timekeeping','careers','documents','reports','pricing','branches','communications','storage','settings'];
    for (const view of views) {
      await goView(page, view);
      await assertLayoutClean(page, `390px ${view}`);
    }
    assert.deepEqual(pageErrors, []);
  } finally {
    await context.close();
  }
});

test('320–430px phone widths keep dense administrative screens contained with touch-friendly controls', async () => {
  const { context, page } = await openAdmin(320);
  try {
    const denseViews = ['overview','customers','calendar','finance','employees','documents','reports','branches','settings'];
    for (const width of [320, 360, 375, 390, 414, 430]) {
      await page.setViewportSize({ width, height: 844 });
      for (const view of denseViews) {
        await goView(page, view);
        await assertLayoutClean(page, `${width}px ${view}`);
      }
    }
    await goView(page, 'settings');
    const ergonomics = await page.evaluate(() => {
      const toggle = document.querySelector('[data-admin-menu-toggle]')?.getBoundingClientRect();
      const bell = document.querySelector('[data-admin-bell]')?.getBoundingClientRect();
      const create = document.querySelector('.admin-topbar__actions .btn')?.getBoundingClientRect();
      const controls = [...document.querySelectorAll('.admin-view:not([hidden]) input:not([type="checkbox"]):not([type="radio"]):not([type="hidden"]), .admin-view:not([hidden]) select, .admin-view:not([hidden]) textarea')];
      return {
        toggle: toggle ? { w: toggle.width, h: toggle.height } : null,
        bell: bell ? { w: bell.width, h: bell.height } : null,
        create: create ? { w: create.width, h: create.height } : null,
        inputFonts: controls.filter((node) => node.getBoundingClientRect().width > 0).map((node) => parseFloat(getComputedStyle(node).fontSize)),
      };
    });
    if (ergonomics.toggle) assert.ok(ergonomics.toggle.h >= 40, 'mobile menu is touch sized');
    if (ergonomics.bell) assert.ok(ergonomics.bell.w >= 40 && ergonomics.bell.h >= 40, 'notification bell is touch sized');
    if (ergonomics.create) assert.ok(ergonomics.create.h >= 40, 'topbar create action is touch sized');
    assert.ok(ergonomics.inputFonts.length > 0, 'settings has visible form controls');
    assert.ok(ergonomics.inputFonts.every((size) => size >= 16), `phone inputs use 16px to prevent iOS zoom: ${ergonomics.inputFonts.join(',')}`);
  } finally {
    await context.close();
  }
});

test('768, 1024 and desktop widths preserve the full admin layout and desktop tables', async () => {
  const { context, page } = await openAdmin(768, 900);
  try {
    for (const width of [768, 1024, 1280, 1440]) {
      await page.setViewportSize({ width, height: 950 });
      for (const view of ['overview','customers','finance','documents','employees','branches','settings']) {
        await goView(page, view);
        await assertLayoutClean(page, `${width}px ${view}`);
      }
    }
    await page.setViewportSize({ width: 1440, height: 950 });
    await goView(page, 'customers');
    const desktop = await page.evaluate(() => {
      const table = document.querySelector('[data-admin-customers] table');
      const sidebar = document.querySelector('.admin-sidebar')?.getBoundingClientRect();
      return { tableDisplay: table ? getComputedStyle(table).display : '', sidebarWidth: sidebar?.width ?? 0 };
    });
    assert.equal(desktop.tableDisplay, 'table', 'desktop keeps the approved table presentation');
    assert.ok(desktop.sidebarWidth >= 220 && desktop.sidebarWidth <= 280, 'desktop sidebar remains the approved rail width');
    await page.setViewportSize({ width: 1024, height: 900 });
    await goView(page, 'customers');
    await assertLayoutClean(page, '1024px customers after resize');
  } finally {
    await context.close();
  }
});

test('Customer 360 tabs, action menus, creation/editing and confirmation dialogs work within a 390px viewport', async () => {
  const { context, page, postLog } = await openAdmin(390);
  try {
    await goView(page, 'customers');
    await page.locator('[data-admin-customers] [data-admin-action="customer-open"]').first().click();
    await page.locator('[data-customer-header]').waitFor({ state: 'visible' });
    for (const tab of ['overview','activity','schedule','jobs','billing','documents','properties','notes']) {
      await page.locator(`[data-customer-tab="${tab}"]`).click();
      await page.waitForTimeout(220);
      await assertLayoutClean(page, `Customer 360 ${tab}`);
      assert.ok(((await page.locator('[data-customer-tabpanel]').innerText()) ?? '').trim().length > 0, `Customer 360 ${tab} renders content`);
    }
    await page.locator('.admin-customer-more-actions summary').click();
    await assertLayoutClean(page, 'customer more-actions menu');
    await page.locator('.admin-customer-more-actions summary').click();

    await page.locator('.admin-customer-admin-menu summary').click();
    await page.locator('.admin-customer-admin-menu form[data-form="customer-archive"] button').click();
    const confirm = page.locator('[data-admin-dialog][open]');
    await confirm.waitFor({ state: 'visible' });
    const dialogBox = await confirm.evaluate((node) => {
      const rect = node.getBoundingClientRect();
      const buttons = [...node.querySelectorAll('.admin-dialog__actions .btn')].map((button) => button.getBoundingClientRect());
      return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, vw: innerWidth, vh: innerHeight, buttons: buttons.map((r) => ({ w: r.width, h: r.height })) };
    });
    assert.ok(dialogBox.left >= 0 && dialogBox.right <= dialogBox.vw + 1 && dialogBox.top >= 0 && dialogBox.bottom <= dialogBox.vh + 1, `confirm dialog stays in viewport: ${JSON.stringify(dialogBox)}`);
    assert.ok(dialogBox.buttons.every((button) => button.h >= 40), 'confirm dialog actions are touch sized');
    await confirm.locator('[data-admin-dialog-cancel]').click();
    await confirm.waitFor({ state: 'hidden' });

    await page.locator('[data-customer-edit-btn]').click();
    await page.locator('.admin-form [name="firstName"]').waitFor({ state: 'visible' });
    await assertLayoutClean(page, 'edit customer form');
    const stack = await page.locator('.admin-form [name="firstName"]').evaluate((input) => {
      const form = input.closest('form');
      const fields = [...form.querySelectorAll('input[name="firstName"], input[name="lastName"], input[name="email"], input[name="phone"]')].map((field) => field.getBoundingClientRect());
      return { columns: getComputedStyle(form).gridTemplateColumns, widths: fields.map((rect) => Math.round(rect.width)), font: getComputedStyle(input).fontSize };
    });
    assert.equal(stack.columns.split(' ').length, 1, 'mobile customer form stacks into one column');
    assert.ok(stack.widths.every((width) => width >= 240), `mobile customer fields use the available width: ${stack.widths.join(',')}`);
    assert.equal(stack.font, '16px', 'mobile customer input font is 16px');

    await page.goto(BASE + '/admin/?view=customers', { waitUntil: 'domcontentloaded' });
    await page.locator('[data-admin-app]:not([hidden])').waitFor({ state: 'visible' });
    await page.locator('[data-customer-directory]').waitFor({ state: 'visible' });
    await page.locator('[data-admin-customer-new]').click();
    await page.locator('[data-form="customer-create"] [name="firstName"]').fill('Mobile');
    await page.locator('[data-form="customer-create"] [name="lastName"]').fill('Customer');
    await page.locator('[data-form="customer-create"] [name="email"]').fill('mobile.customer@example.test');
    await page.locator('[data-form="customer-create"] [name="phone"]').fill('8505550100');
    await page.locator('[data-form="customer-create"] [name="line1"]').fill('123 Mobile Way');
    await page.locator('[data-form="customer-create"] button[type="submit"]').click();
    await page.waitForFunction(() => [...document.querySelectorAll('form[data-form="customer-create"]')].length === 0);
    assert.ok(postLog.some((entry) => entry.path === '/api/admin/customers' && entry.body.action === 'create' && entry.body.firstName === 'Mobile' && entry.body.email === 'mobile.customer@example.test'), 'mobile customer creation submits the entered record');
  } finally {
    await context.close();
  }
});

test('document, invoice, job and dispatch secondary workspaces remain usable at phone widths', async () => {
  const { context, page } = await openAdmin(390);
  try {
    await goView(page, 'documents');
    for (const tab of ['send','requests','library','packets','updates','settings']) {
      await page.locator(`[data-document-tab="${tab}"]`).first().click();
      await page.waitForTimeout(260);
      await assertLayoutClean(page, `documents ${tab}`);
      if (tab === 'requests') {
        const openRequest = page.locator('[data-admin-documents-requests] [data-admin-action="document-request-open"]').first();
        assert.ok(await openRequest.isVisible(), 'signing request can be opened on mobile');
        await openRequest.click();
        await page.locator('[data-document-request-detail] .admin-card').first().waitFor({ state: 'visible' });
        await assertLayoutClean(page, 'signing request detail');
      }
    }
    await goView(page, 'finance');
    await page.locator('[data-admin-invoices] [data-admin-action="invoice-open"]').first().click();
    await page.waitForTimeout(300);
    await assertLayoutClean(page, 'invoice detail');
    const invoiceControls = await page.locator('[data-admin-invoice-detail]').innerText();
    assert.match(invoiceControls, /INV-2026-000123|INV-2026-000122/);

    await goView(page, 'jobs');
    await page.locator('.admin-view:not([hidden]) [data-admin-action="job-open"]').first().click();
    await page.locator('[data-admin-calendar-dialog] .admin-calendar-dialog-card').waitFor({ state: 'visible' });
    await assertLayoutClean(page, 'job detail dialog');
    const jobDialog = page.locator('[data-admin-calendar-dialog] .admin-calendar-dialog-card');
    const jobBox = await jobDialog.evaluate((node) => { const rect = node.getBoundingClientRect(); return { left: rect.left, right: rect.right, vw: innerWidth }; });
    assert.ok(jobBox.left >= 0 && jobBox.right <= jobBox.vw + 1, 'job detail dialog stays inside viewport');
    await jobDialog.locator('[data-calendar-close]').first().click();

    await goView(page, 'dispatch');
    for (const tab of ['team','coverage','settings','history']) {
      await page.locator(`.admin-view:not([hidden]) [data-dispatch-tab="${tab}"]`).click();
      await page.waitForTimeout(180);
      await assertLayoutClean(page, `dispatch ${tab}`);
    }
    await page.locator('.admin-view:not([hidden]) [data-dispatch-tab="team"]').click();
    await page.waitForTimeout(120);
    assert.match((await page.locator('[data-admin-team]').innerText()) ?? '', /Hayli/);
    assert.ok(await page.locator('[data-admin-team-create]').isVisible(), 'team administration form is available');
    await page.locator('.admin-view:not([hidden]) [data-dispatch-tab="settings"]').click();
    const checkbox = await page.locator('[data-dispatch-settings] input[type="checkbox"]').first().evaluate((node) => { const rect = node.getBoundingClientRect(); return { width: rect.width, height: rect.height, padding: getComputedStyle(node).padding }; });
    assert.ok(checkbox.width <= 32 && checkbox.height <= 32, `mobile checkbox is compact rather than stretched: ${JSON.stringify(checkbox)}`);

    await goView(page, 'leads');
    await page.locator('[data-pipeline-open]').first().click();
    const drawer = page.locator('[data-pipeline-drawer][open]');
    await drawer.waitFor({ state: 'visible' });
    await assertLayoutClean(page, 'pipeline drawer');
    const closeBox = await drawer.locator('[data-pipeline-drawer-close]').boundingBox();
    assert.ok(closeBox && closeBox.width >= 56 && closeBox.height >= 40, `pipeline drawer Close remains tappable: ${JSON.stringify(closeBox)}`);
    await drawer.locator('[data-pipeline-drawer-close]').click();
  } finally {
    await context.close();
  }
});

test('mobile Move and billing dialogs fit the phone viewport and remain operable', async () => {
  const { context, page } = await openAdmin(390);
  try {
    await goView(page, 'calendar');
    const dayButtons = page.locator('.admin-week-mobile-days button');
    assert.equal(await dayButtons.count(), 7, 'mobile week agenda has seven day controls');
    await dayButtons.nth(1).click();
    await page.waitForTimeout(180);
    const move = page.locator('.admin-view:not([hidden]) [data-admin-appointment-action="reschedule"]').first();
    assert.ok(await move.isVisible(), 'a scheduled mobile appointment exposes the Move action');
    await move.click();
    await page.locator('[data-admin-calendar-dialog] .admin-calendar-dialog-card').waitFor({ state: 'visible' });
    await assertLayoutClean(page, 'calendar reschedule dialog');
    const dialogBox = await page.locator('[data-admin-calendar-dialog] .admin-calendar-dialog-card').evaluate((node) => {
      const rect = node.getBoundingClientRect();
      return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, vw: innerWidth, vh: innerHeight };
    });
    assert.ok(dialogBox.left >= 0 && dialogBox.right <= dialogBox.vw + 1 && dialogBox.top >= 0 && dialogBox.bottom <= dialogBox.vh + 1, `reschedule dialog fits viewport: ${JSON.stringify(dialogBox)}`);
    await page.locator('[data-admin-calendar-dialog] [data-calendar-close]').first().click();

    await page.goto(BASE + '/admin/?view=customers', { waitUntil: 'domcontentloaded' });
    await page.locator('[data-admin-app]:not([hidden])').waitFor({ state: 'visible' });
    await page.locator('[data-admin-customers] [data-admin-action="customer-open"]').first().click();
    await page.locator('[data-customer-header]').waitFor({ state: 'visible' });
    await page.locator('[data-customer-tab="billing"]').click();
    await page.locator('[data-admin-action="billing-charge-card"]').first().click();
    const chargeDialog = page.locator('[data-admin-charge-dialog][open]');
    await chargeDialog.waitFor({ state: 'visible' });
    await assertLayoutClean(page, 'charge card dialog');
    const chargeBox = await chargeDialog.evaluate((node) => {
      const rect = node.getBoundingClientRect();
      const body = node.querySelector('[data-charge-dialog-body]')?.getBoundingClientRect();
      return { left: rect.left, right: rect.right, width: rect.width, height: rect.height, vw: innerWidth, vh: innerHeight, bodyRight: body?.right ?? 0 };
    });
    assert.ok(chargeBox.width >= chargeBox.vw - 1 && chargeBox.height >= chargeBox.vh - 1, `charge dialog is full-screen: ${JSON.stringify(chargeBox)}`);
    assert.ok(chargeBox.bodyRight <= chargeBox.vw + 1, 'charge dialog body fits the screen');
    const chargeClose = await chargeDialog.locator('[data-charge-close]').boundingBox();
    assert.ok(chargeClose && chargeClose.height >= 40, 'charge dialog Close is touch sized');
    await chargeDialog.locator('[data-charge-close]').click();
  } finally {
    await context.close();
  }
});

test('manual review, branch and billing surfaces keep their essential actions accessible on mobile', async () => {
  const { context, page } = await openAdmin(390);
  try {
    await goView(page, 'reviews');
    for (const selector of ['[data-review-preview-id]', '[data-review-send-id]', '[data-review-state-apply]']) {
      const locator = page.locator(selector).first();
      assert.ok(await locator.isVisible(), `${selector} is available on mobile`);
      const box = await locator.boundingBox();
      assert.ok(box && box.height >= 38, `${selector} is tappable`);
    }
    await goView(page, 'branches');
    const zipScroller = await page.locator('.admin-branch-zip-chips').evaluate((node) => ({ height: node.getBoundingClientRect().height, scrollable: node.scrollHeight > node.clientHeight, overflowY: getComputedStyle(node).overflowY }));
    assert.ok(zipScroller.height <= 220 && zipScroller.scrollable && /auto|scroll/.test(zipScroller.overflowY), `approved ZIP chips stay in a scrollable compact panel: ${JSON.stringify(zipScroller)}`);
    const branchSelect = await page.locator('[data-branch-select]').boundingBox();
    assert.ok(branchSelect && branchSelect.width >= 120 && branchSelect.height >= 38, 'branch selector is usable');
    await goView(page, 'new-booking');
    await assertLayoutClean(page, 'new-booking 390');
    await goView(page, 'quick-estimate');
    await assertLayoutClean(page, 'quick-estimate 390');
    await goView(page, 'recurring');
    await assertLayoutClean(page, 'recurring 390');
    await goView(page, 'gift');
    await assertLayoutClean(page, 'gift 390');
    await page.locator('[data-admin-create-toggle]').click();
    const createPanel = await page.locator('[data-admin-create-panel]').evaluate((node) => {
      const rect = node.getBoundingClientRect();
      return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, vw: innerWidth, vh: innerHeight, visible: !node.hidden };
    });
    assert.ok(createPanel.visible && createPanel.left >= 0 && createPanel.right <= createPanel.vw + 1 && createPanel.top >= 0 && createPanel.bottom <= createPanel.vh + 1, `create menu stays inside the phone viewport: ${JSON.stringify(createPanel)}`);
    await page.locator('[data-admin-create-toggle]').click();
    await page.locator('[data-admin-bell]').click();
    await page.locator('[data-admin-notification-panel]').waitFor({ state: 'visible' });
    const notificationPanel = await page.locator('[data-admin-notification-panel]').evaluate((node) => {
      const rect = node.getBoundingClientRect();
      return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, vw: innerWidth, vh: innerHeight };
    });
    assert.ok(notificationPanel.left >= 0 && notificationPanel.right <= notificationPanel.vw + 1 && notificationPanel.top >= 0 && notificationPanel.bottom <= notificationPanel.vh + 1, `notification panel stays inside the phone viewport: ${JSON.stringify(notificationPanel)}`);
    await assertLayoutClean(page, 'notifications panel');
    await page.locator('[data-admin-notification-close]').click();
  } finally {
    await context.close();
  }
});
