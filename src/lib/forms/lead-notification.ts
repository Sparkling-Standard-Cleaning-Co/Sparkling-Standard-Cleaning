// Owner lead-notification presentation layer.
//
// The form provider (Web3Forms, free tier) renders the submitted field names
// and values in order; it does NOT support custom HTML templates on the free
// plan. This module therefore turns the flat, technical field map into an
// ordered, human-readable business summary with clear sections while
// preserving EVERY collected value:
//
//   Inquiry → Contact → Location → Home → Extras → Pricing →
//   Scheduling & notes → Internal verification → More details
//
// Rules:
//  - Pure and dependency-free so it can be unit-tested under `node --test`.
//  - Values stay plain text; no HTML is ever produced or parsed here.
//  - Nothing private is added: no operating origin, no server credentials.
//  - Empty fields are omitted (no "irrelevant/blank question" noise), but any
//    field this module does not explicitly map is preserved under
//    "More details" so information can never be lost.
//  - The customer's notes are passed through verbatim.

import { dirtLevelLabel, parseDirtLevel } from '../estimate/dirt-levels.ts';
import { isSensitivePublicAccessKey } from './public-lead-policy.ts';

const SERVICE_LABELS: Record<string, string> = {
  standard: 'Residential cleaning',
  deep: 'Deep cleaning',
  move_in_out: 'Move-in and move-out cleaning',
  str_turnover: 'Short-term rental turnover',
  house: 'Residential cleaning',
  commercial_cleaning: 'Commercial cleaning',
  church_cleaning: 'Church cleaning',
};

const REQUEST_LABELS: Record<string, string> = {
  reservation_request: 'Reservation request — proposed price, subject to personal confirmation',
  residential_estimate: 'Residential estimate request — not a booking',
  commercial: 'Commercial walkthrough request',
  str: 'Short-term rental turnover request',
  contact: 'Website message',
  facility_estimate: 'Facility estimate request — scope review, not a booking',
};

const FREQUENCY_LABELS: Record<string, string> = {
  weekly: 'Weekly',
  biweekly: 'Every two weeks',
  monthly: 'Monthly',
  one_time: 'One-time',
  per_stay: 'Every turnover',
  as_needed: 'As needed',
  nightly: 'Every night',
};

const PROPERTY_LABELS: Record<string, string> = {
  house: 'House',
  apartment: 'Apartment',
  condo: 'Condo',
  townhome: 'Townhome',
  other: 'Other',
};

const CONDITION_LABELS: Record<string, string> = {
  maintained: 'Maintained',
  average: 'Average',
  needs_attention: 'Needs attention',
  heavy: 'Heavy buildup',
  severe: 'Severe — custom review required',
};

const LAST_CLEAN_LABELS: Record<string, string> = {
  within_month: 'Within the last month',
  one_to_three_months: '1–3 months ago',
  three_to_twelve_months: '3–12 months ago',
  over_a_year: 'More than a year ago',
  never_professional: 'Never professionally cleaned',
  not_sure: 'Not sure',
};

const PET_LABELS: Record<string, string> = {
  none: 'No pets',
  one: 'One pet',
  multiple_shedding: 'Multiple pets / heavy shedding',
};

const FACILITY_LABELS: Record<string, string> = {
  office: 'Office',
  church: 'Church',
  salon: 'Salon / studio',
  gym: 'Gym / fitness',
  retail: 'Retail',
  restaurant: 'Restaurant',
  medical: 'Medical / dental',
  warehouse: 'Warehouse / industrial',
  other: 'Other',
};

const YES_NO_LABELS: Record<string, string> = {
  yes: 'Yes',
  no: 'No',
};

/** Owner-facing interpretation of the server's facility quote verdict. */
const FACILITY_QUOTE_LABELS: Record<string, string> = {
  verified: 'Verified server calculation',
  preliminary: 'Preliminary — travel/scope confirmation required',
  mismatch: 'MISMATCH — server calculation differs; re-quote',
  pricing_disabled: 'Numeric pricing disabled by owner — scope review only',
  unverifiable: 'Could not verify — manual review required',
};

/** Contact-form inquiry type (optional context, never a booking selection). */
const INQUIRY_TYPE_LABELS: Record<string, string> = {
  general_question: 'General question',
  recurring_cleaning: 'Recurring residential cleaning',
  deep_cleaning: 'Deep cleaning',
  move_in_out: 'Move-in or move-out cleaning',
  short_term_rental: 'Short-term rental turnover',
  commercial_cleaning: 'Commercial cleaning',
  church_cleaning: 'Church cleaning',
  residential_inquiry: 'Tampa Bay residential interest',
  commercial_account: 'Tampa Bay commercial account',
  church_facility: 'Tampa Bay church / facility',
  property_management: 'Tampa Bay property management',
  str_opportunity: 'Tampa Bay STR opportunity',
  realtor_partner: 'Tampa Bay realtor partner',
};

const ARRIVAL_LABELS: Record<string, string> = {
  'first-appointment': 'First appointment (exact time)',
  morning: 'Morning window',
  afternoon: 'Afternoon window',
  flexible: 'Flexible',
};

/** STR turnover linen preferences (informational context; never priced automatically). */
const LINEN_LABELS: Record<string, string> = {
  host_provides: 'Host provides fresh linens for each turnover',
  laundry_on_site: 'Wash and dry used linens on site',
  laundry_off_site: 'Discuss off-site laundry',
  not_sure: 'Not sure — advise us',
};

/** Commercial intake labels (informational; the walkthrough confirms pricing). */
const BREAKROOM_LABELS: Record<string, string> = {
  none: 'No kitchen or breakroom',
  breakroom: 'Small breakroom (sink, counters)',
  kitchen: 'Full kitchen',
};

const SPECIALTY_LABELS: Record<string, string> = {
  post_construction: 'Post-construction cleanup',
  floor_resurfacing: 'Floor stripping / resurfacing',
  industrial_kitchen: 'Commercial kitchen deep clean',
  high_rise: 'Multi-floor / elevator building',
  other: 'Other (see notes)',
};

const VERIFICATION_LABELS: Record<string, string> = {
  verified: 'VERIFIED — price and travel confirmed by the server',
  preliminary: 'PRELIMINARY — delivered; needs personal review',
  mismatch: 'MISMATCH — submitted price differs from the server recalculation',
  unverifiable: 'UNVERIFIABLE — could not be checked; review manually',
};

/** Compact verdict labels for the at-a-glance summary line. */
const VERIFICATION_SHORT: Record<string, string> = {
  verified: 'VERIFIED',
  preliminary: 'PRELIMINARY',
  mismatch: 'MISMATCH',
  unverifiable: 'UNVERIFIABLE',
};

const QUALIFICATION_LABELS: Record<string, string> = {
  verified_route: 'Verified route to the confirmed address',
  preliminary_route: 'Preliminary route (address or pin not fully verified)',
  preliminary_zone: 'Preliminary zone estimate (no live route)',
  manual_review: 'Manual review — location could not be verified',
};

function text(fields: Record<string, string>, ...keys: string[]): string {
  for (const key of keys) {
    const value = fields[key];
    if (typeof value === 'string' && value.trim() !== '') return value.trim();
  }
  return '';
}

function humanizeKey(key: string): string {
  const spaced = key.replace(/[_-]+/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2');
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function formatCentral(iso: string): string {
  if (!iso) return '';
  try {
    const formatted = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Chicago',
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(iso));
    return `${formatted} Central`;
  } catch {
    return iso;
  }
}

function formatCoordinate(latRaw: string, lngRaw: string): string {
  const lat = Number.parseFloat(latRaw);
  const lng = Number.parseFloat(lngRaw);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return '';
  return `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
}

function money(value: string): string {
  const parsed = Number.parseFloat(value);
  if (!Number.isFinite(parsed)) return value;
  return `$${parsed.toFixed(2).replace(/\.00$/, '')}`;
}

function requestType(fields: Record<string, string>): string {
  const explicit = text(fields, 'request_type');
  if (explicit === 'facility_estimate') {
    return text(fields, 'estimate_status') === 'estimated'
      ? 'Facility proposal request - preliminary range, not a booking'
      : 'Facility proposal request - scope review, not a booking';
  }
  if (explicit && REQUEST_LABELS[explicit]) return REQUEST_LABELS[explicit] as string;
  if (text(fields, 'recipient_name')) {
    return 'Gift certificate request — confirm details and send a payment link (no payment taken yet)';
  }
  if (text(fields, 'facility_type') || text(fields, 'organization')) {
    return 'Commercial walkthrough request';
  }
  if (text(fields, 'turnover_frequency') || text(fields, 'property_location') || text(fields, 'checkout_time')) {
    return 'Short-term rental turnover request';
  }
  if (text(fields, 'message')) return 'Website message';
  if (explicit) return humanizeKey(explicit);
  return 'Cleaning inquiry';
}

/** Compact request label for the at-a-glance summary line. */
function requestTypeShort(fields: Record<string, string>): string {
  const explicit = text(fields, 'request_type');
  if (explicit === 'reservation_request') return 'Reservation request';
  if (explicit === 'residential_estimate') return 'Estimate request';
  if (explicit === 'facility_estimate') {
    return text(fields, 'estimate_status') === 'estimated'
      ? 'Facility estimate request'
      : 'Facility scope review request';
  }
  if (explicit === 'commercial') return 'Commercial walkthrough request';
  if (explicit === 'str') return 'STR turnover request';
  if (explicit === 'contact') return 'Website message';
  if (text(fields, 'recipient_name')) return 'Gift certificate request';
  if (text(fields, 'facility_type') || text(fields, 'organization')) return 'Commercial walkthrough request';
  if (text(fields, 'turnover_frequency') || text(fields, 'property_location') || text(fields, 'checkout_time')) {
    return 'STR turnover request';
  }
  if (text(fields, 'message')) return 'Website message';
  if (explicit) return humanizeKey(explicit);
  return 'Cleaning inquiry';
}

function serviceLine(fields: Record<string, string>): string {
  const service = text(fields, 'service_type');
  if (service) return SERVICE_LABELS[service] ?? humanizeKey(service);
  const facility = text(fields, 'facility_type');
  if (facility) return `Commercial — ${FACILITY_LABELS[facility] ?? humanizeKey(facility)}`;
  return '';
}

function frequencyLine(fields: Record<string, string>): string {
  const frequency = text(fields, 'frequency', 'turnover_frequency');
  if (!frequency) return '';
  const label = FREQUENCY_LABELS[frequency] ?? humanizeKey(frequency);
  if (text(fields, 'turnover_frequency')) return `Turnovers: ${label}`;
  return label;
}

function locationLines(fields: Record<string, string>): Array<[string, string]> {
  const lines: Array<[string, string]> = [];
  const street = text(fields, 'service_address', 'property_location');
  if (street) lines.push(['Location — Address', street]);
  const unit = text(fields, 'address_unit');
  if (unit) lines.push(['Location — Unit', unit]);
  const city = text(fields, 'address_city');
  const state = text(fields, 'address_state');
  const zip = text(fields, 'zip');
  const region = [city, state].filter(Boolean).join(', ');
  const cityLine = [region, zip].filter(Boolean).join(' ');
  if (cityLine) lines.push(['Location — City / State / ZIP', cityLine]);
  const method = text(fields, 'address_method');
  if (method) {
    lines.push([
      'Location — Address entered via',
      { manual: 'Typed address', gps: 'Device location', pin: 'Map pin' }[method] ?? humanizeKey(method),
    ]);
  }
  const confirmed = text(fields, 'address_confirmed');
  if (confirmed) {
    const precision = text(fields, 'pin_precision');
    const precisionNote =
      precision === 'street'
        ? ' (street-level pin — exact property to confirm personally)'
        : precision === 'approximate'
          ? ' (approximate ZIP-area pin — exact address unverified)'
          : precision === 'gps'
            ? ' (device location pin)'
            : '';
    lines.push(['Location — Destination confirmed', `${confirmed === 'yes' ? 'Yes' : 'No'}${precisionNote}`]);
  }
  const coordinate = formatCoordinate(text(fields, 'pin_latitude'), text(fields, 'pin_longitude'));
  if (coordinate) {
    const adjusted = text(fields, 'pin_adjusted') === 'yes' ? ' (customer moved the pin)' : '';
    lines.push(['Location — Map pin', `${coordinate}${adjusted}`]);
  }
  return lines;
}

function pricingLines(fields: Record<string, string>): Array<[string, string]> {
  const lines: Array<[string, string]> = [];
  const quoted = text(fields, 'quoted_price', 'client_price');
  const proposedTotal = text(fields, 'proposed_total');
  const verifiedTotal = text(fields, 'verified_price');
  // P12: a new recurring arrangement submits its FIRST-VISIT total as the
  // quoted price; the first_visit_total marker relabels it honestly and the
  // ongoing rhythm gets its own explicit line.
  const firstVisitTotal = text(fields, 'first_visit_total');
  if (quoted) {
    lines.push([
      firstVisitTotal ? 'Pricing — First visit (required Deep Cleaning)' : 'Pricing — Customer-proposed price',
      money(quoted),
    ]);
  }
  const ongoingPrice = text(fields, 'ongoing_price_per_visit');
  const ongoingFrequency = text(fields, 'ongoing_frequency');
  if (ongoingPrice) {
    const rhythm = ongoingFrequency ? ` per ${ongoingFrequency} visit` : ' per visit';
    lines.push(['Pricing — Ongoing visits (after the required first deep clean)', `${money(ongoingPrice)}${rhythm}`]);
  }
  // The breakdown total is only shown when it adds information beyond the
  // server-recalculated price line.
  if (proposedTotal && (!verifiedTotal || money(proposedTotal) !== money(verifiedTotal))) {
    lines.push([quoted ? 'Pricing — Server total (breakdown)' : 'Pricing — Proposed price', money(proposedTotal)]);
  }
  const range = text(fields, 'quoted_range');
  if (range) lines.push(['Pricing — Estimated range', range]);
  const estimateRange = [text(fields, 'estimate_low'), text(fields, 'estimate_high')].filter(Boolean);
  if (!range && estimateRange.length === 2) {
    lines.push(['Pricing — Estimate range', `$${estimateRange[0]} – $${estimateRange[1]}`]);
  }
  const base = text(fields, 'base_price');
  if (base) lines.push(['Pricing — Base cleaning price', money(base)]);
  const extras = text(fields, 'extras_subtotal');
  if (extras) lines.push(['Pricing — Extras subtotal', money(extras)]);
  const discountLabel = text(fields, 'addon_incentive');
  const discountAmount = text(fields, 'discount_amount');
  if (discountLabel && discountLabel !== 'None') {
    lines.push([
      'Pricing — Discount applied',
      discountAmount ? `${discountLabel} (−${money(discountAmount)})` : discountLabel,
    ]);
  }
  // A campaign (e.g. SPARKLE100) discount is a customer CLAIM: the code the
  // customer submitted and the redemption duty it creates are shown so the
  // owner can confirm new-customer / one-per-household eligibility before the
  // discount is honored on a booked job.
  const promotionSource = text(fields, 'promotion_source');
  if (promotionSource === 'campaign') {
    const claimedCode = text(fields, 'campaign_code') || text(fields, 'promotion_code');
    if (claimedCode) lines.push(['Pricing — Campaign claim', claimedCode.toUpperCase()]);
    lines.push([
      'Pricing — Campaign redemption',
      'Confirm eligibility (new customer, one per household, first qualifying clean) before honoring the campaign discount.',
    ]);
  }
  const rounded = text(fields, 'rounding_adjustment');
  if (rounded && rounded !== '0.00' && rounded !== '0') {
    lines.push(['Pricing — Rounding adjustment', money(rounded)]);
  }
  const verified = text(fields, 'verified_price');
  if (verified) lines.push(['Pricing — Server recalculated price', money(verified)]);
  const verifiedRange = text(fields, 'verified_range');
  if (verifiedRange) lines.push(['Pricing — Server recalculated range', verifiedRange]);
  const verdict = text(fields, 'quote_verified');
  if (verdict) {
    lines.push(['Pricing — Verification result', VERIFICATION_LABELS[verdict] ?? humanizeKey(verdict)]);
  }
  // Direct-provider fallback (no server verification): the client's figures
  // are explicitly unverified and can never read as a proposed quote.
  const unverifiedPrice = text(fields, 'unverified_client_price');
  if (unverifiedPrice) {
    lines.push(['Pricing — UNVERIFIED client estimate (server verification unavailable — re-quote required)', money(unverifiedPrice)]);
    const unverifiedRange = text(fields, 'unverified_client_range');
    if (unverifiedRange) lines.push(['Pricing — UNVERIFIED client range', unverifiedRange]);
    const unverifiedFirst = text(fields, 'unverified_client_first_visit');
    if (unverifiedFirst) lines.push(['Pricing — UNVERIFIED client first-visit total', money(unverifiedFirst)]);
    const unverifiedOngoing = text(fields, 'unverified_client_ongoing_price');
    if (unverifiedOngoing) {
      const rhythm = text(fields, 'unverified_client_ongoing_frequency');
      lines.push(['Pricing — UNVERIFIED client ongoing per-visit figure', `${money(unverifiedOngoing)}${rhythm ? ` per ${rhythm}` : ''}`]);
    }
  }
  if (verdict === 'mismatch') {
    lines.push([
      'Pricing — ACTION REQUIRED',
      'The submitted price differs from the server recalculation. Review the scope and confirm the correct price with the customer before scheduling.',
    ]);
  }
  const globalAdjustment = text(fields, 'global_adjustment');
  const globalFactor = text(fields, 'global_factor');
  if (globalFactor && globalFactor !== '1' && globalFactor !== '1.00') {
    const direction = Number(globalAdjustment) < 0 ? '−' : '+';
    lines.push([
      'Pricing — Estimate calibration adjustment',
      `${globalFactor}×${globalAdjustment ? ` (${direction}${money(String(Math.abs(Number(globalAdjustment))))})` : ''}`,
    ]);
  }
  const taxNote = text(fields, 'tax_note');
  if (taxNote) lines.push(['Pricing - Sales tax', taxNote]);
  const taxAmount = text(fields, 'tax_amount');
  const taxRate = text(fields, 'tax_rate');
  const taxJurisdiction = text(fields, 'tax_jurisdiction_label', 'tax_jurisdiction');
  if (taxAmount) {
    lines.push([
      'Pricing - Sales tax amount',
      `${money(taxAmount)}${taxRate ? ` at ${taxRate}%` : ''}${taxJurisdiction ? ` (${taxJurisdiction})` : ''}`,
    ]);
  }
  const totalDue = text(fields, 'total_due');
  if (totalDue) lines.push(['Pricing - Total due after tax', money(totalDue)]);
  const taxReview = text(fields, 'tax_review_reason');
  if (taxReview) {
    lines.push([
      'Pricing - Sales tax review',
      'Tax could not be verified for this service address. Confirm the jurisdiction and any exemption before charging.',
    ]);
  }
  const minimum = text(fields, 'minimum_job_applied');
  if (minimum === 'true') lines.push(['Pricing — Minimum job applied', 'Yes']);
  return lines;
}

function formatDriveMinutes(value: string): string {
  const total = Number(value);
  if (!Number.isFinite(total) || total <= 0) return value;
  const minutes = Math.round(total);
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  if (hours === 0) return `${remainder} min`;
  return remainder === 0 ? `${hours} hr` : `${hours} hr ${remainder} min`;
}

function travelLines(fields: Record<string, string>): Array<[string, string]> {
  const lines: Array<[string, string]> = [];
  const qualification = text(fields, 'travel_qualification');
  if (qualification) {
    lines.push(['Travel — Status', QUALIFICATION_LABELS[qualification] ?? humanizeKey(qualification)]);
  }
  const miles = text(fields, 'travel_distance_miles');
  const minutes = text(fields, 'travel_duration_minutes');
  if (miles || minutes) {
    lines.push([
      'Travel — One-way',
      [miles ? `${miles} mi` : '', minutes ? `${formatDriveMinutes(minutes)}` : ''].filter(Boolean).join(' · '),
    ]);
  }
  const method = text(fields, 'travel_method');
  const provider = text(fields, 'travel_provider');
  if (method || provider) {
    lines.push(['Travel — Method', [method, provider].filter(Boolean).join(' · ')]);
  }
  const source = text(fields, 'travel_destination_source');
  if (source) {
    lines.push([
      'Travel — Destination source',
      {
        address_geocode: 'Server-geocoded address',
        zip_centroid: 'ZIP centroid (preliminary)',
        customer_pin: 'Customer-confirmed pin',
        none: 'None',
      }[source] ?? humanizeKey(source),
    ]);
  }
  return lines;
}

/**
 * Builds the ordered, human-readable notification body from the sanitized
 * field map. Field names become email labels; nothing is HTML.
 */
export function buildLeadNotification(fields: Record<string, string>): Record<string, string> {
  const used = new Set<string>();
  const notification: Record<string, string> = {};
  const add = (label: string, value: string, ...consumed: string[]): void => {
    for (const key of consumed) used.add(key);
    if (value && value.trim() !== '') notification[label] = value.trim();
  };
  const addLines = (lines: Array<[string, string]>, consumed: string[]): void => {
    for (const [label, value] of lines) add(label, value);
    for (const key of consumed) used.add(key);
  };

  // ── At a glance (the first rows the owner sees in the inbox) ────────────
  // A compact triage view; the full detail sections follow below. Values are
  // the same facts, never a second interpretation.
  const summaryRequest = [requestTypeShort(fields), serviceLine(fields), frequencyLine(fields)]
    .filter(Boolean)
    .join(' · ');
  add('Summary — Request', summaryRequest);
  const branchName =
    text(fields, 'branch_id') === 'branch_tampa'
      ? 'Tampa Bay'
      : text(fields, 'branch_id') === 'branch_pensacola'
        ? 'Pensacola'
        : '';
  add('Summary - Branch', branchName, 'branch_id');
  const summaryCustomer = [
    text(fields, 'name'),
    text(fields, 'organization'),
    text(fields, 'phone'),
    text(fields, 'email'),
  ]
    .filter(Boolean)
    .join(' · ');
  add('Summary — Customer', summaryCustomer);
  const summaryRegion = [text(fields, 'address_city'), text(fields, 'address_state')]
    .filter(Boolean)
    .join(', ');
  const summaryLocation = [
    text(fields, 'service_address', 'property_location'),
    [summaryRegion, text(fields, 'zip')].filter(Boolean).join(' '),
  ]
    .filter(Boolean)
    .join(', ');
  add('Summary — Location', summaryLocation);

  const summaryPriceParts: string[] = [];
  const proposedPrice = text(fields, 'quoted_price', 'client_price');
  const verifiedPrice = text(fields, 'verified_price');
  if (proposedPrice) summaryPriceParts.push(`Proposed ${money(proposedPrice)}`);
  if (verifiedPrice && (!proposedPrice || money(verifiedPrice) !== money(proposedPrice))) {
    summaryPriceParts.push(`Server ${money(verifiedPrice)}`);
  }
  const estimateRange = text(fields, 'quoted_range');
  const estimateLow = text(fields, 'estimate_low');
  const estimateHigh = text(fields, 'estimate_high');
  if (!proposedPrice && !verifiedPrice && estimateRange) {
    summaryPriceParts.push(`Estimate ${estimateRange}`);
  } else if (!proposedPrice && !verifiedPrice && estimateLow && estimateHigh) {
    summaryPriceParts.push(`Estimate $${money(estimateLow)}–$${money(estimateHigh)}`);
  }
  // P12: a new recurring arrangement also shows its ongoing rhythm up front.
  const ongoingPrice = text(fields, 'ongoing_price_per_visit');
  const ongoingFrequency = text(fields, 'ongoing_frequency');
  if (ongoingPrice) {
    summaryPriceParts.push(
      `Then ${money(ongoingPrice)}${ongoingFrequency ? ` per ${ongoingFrequency}` : ''} ongoing`,
    );
  }
  const verdict = text(fields, 'quote_verified');
  if (verdict && VERIFICATION_SHORT[verdict]) summaryPriceParts.push(VERIFICATION_SHORT[verdict] as string);
  if (text(fields, 'unverified_priced_request') === 'yes') {
    const unverified = text(fields, 'unverified_client_price');
    summaryPriceParts.push(unverified ? `UNVERIFIED ${money(unverified)}` : 'UNVERIFIED price');
  }
  add('Summary — Price', summaryPriceParts.join(' · '));

  const actions: string[] = [];
  if (verdict === 'mismatch') {
    actions.push('Price mismatch — confirm the correct price before scheduling');
  }
  if (text(fields, 'unverified_priced_request') === 'yes') {
    actions.push('UNVERIFIED client estimate (server verification unavailable) — re-quote before confirming');
  }
  if (verdict === 'unverifiable' || text(fields, 'verification_status') === 'authoritative_error') {
    actions.push('Verification could not complete — review manually');
  }
  if (verdict === 'preliminary') actions.push('Travel check pending — confirm the final price');
  if (text(fields, 'travel_qualification') === 'manual_review') {
    actions.push('Location needs manual review (out of area or unverified)');
  }
  if (text(fields, 'preferred_date_note')) actions.push('Preferred date was invalid and discarded');
  if (text(fields, 'pin_precision') === 'street') actions.push('Street-level pin — confirm the exact property');
  if (text(fields, 'pin_precision') === 'approximate') actions.push('Approximate ZIP-area pin — confirm the exact address');
  if (text(fields, 'recipient_name')) {
    actions.push('Gift request — confirm details and send the payment link (no payment taken)');
  }
  if (text(fields, 'payment_choice') === 'pay_now') {
    actions.push('Pay Now selected - verify the separate Stripe paid notice before scheduling');
  }
  if (text(fields, 'payment_choice') === 'proposal_request' || text(fields, 'proposal_request') === 'yes') {
    actions.push('Send the personalized commercial proposal - this is not a booking or a charge');
  }
  if (!text(fields, 'recipient_name') && (text(fields, 'facility_type') || text(fields, 'organization'))) {
    actions.push('Schedule the walkthrough');
  }
  if (text(fields, 'turnover_frequency')) actions.push('Confirm turnover details and the first date');
  if (text(fields, 'service_type') === 'church_cleaning') {
    actions.push('Church request — configured church discount applied after the minimum; confirm scope and any tax exemption');
  }
  if (text(fields, 'supportive_eligible') === 'yes') {
    actions.push('Community Support eligibility discount claimed — confirm eligibility before booking');
  } else if (text(fields, 'supportive_home')) {
    actions.push('Community Support Cleaning requested — review practical accommodations');
  }
  if (text(fields, 'engine_type') === 'commercial' || text(fields, 'engine_type') === 'church') {
    actions.push('Confirm the facility scope and final price personally before scheduling');
  }
  if (text(fields, 'facility_quote_verified') === 'mismatch') {
    actions.push('Facility price MISMATCH — the server price differs; re-quote before confirming');
  }
  if (text(fields, 'facility_quote_verified') === 'preliminary') {
    actions.push('Facility estimate is preliminary — confirm travel and the final scope');
  }
  if (text(fields, 'facility_quote_verified') === 'pricing_disabled') {
    actions.push('Facility numeric pricing is disabled — complete a personal scope review and quote');
  }
  if (text(fields, 'initial_deep_clean_required') === 'yes') {
    actions.push('Initial Deep Cleaning required before recurring maintenance service');
  }
  add('Summary — Action', actions.join(' · '));

  // ── A. New cleaning inquiry ─────────────────────────────────────────────
  add('Inquiry — Type', requestType(fields), 'request_type', 'facility_type');
  add('Inquiry — Service', serviceLine(fields), 'service_type');
  add('Inquiry — Frequency', frequencyLine(fields), 'frequency', 'turnover_frequency');
  add('Inquiry — Help requested', INQUIRY_TYPE_LABELS[text(fields, 'inquiry_type')] ?? text(fields, 'inquiry_type'), 'inquiry_type');
  add('Inquiry — Submitted', formatCentral(text(fields, 'received_at')), 'received_at');
  const preferredDate = text(fields, 'preferred_date', 'walkthrough_date');
  add('Inquiry — Preferred date', preferredDate, 'preferred_date', 'walkthrough_date');
  add('Inquiry — Estimate status', text(fields, 'estimate_status'), 'estimate_status');
  const paymentChoice = text(fields, 'payment_choice');
  if (paymentChoice) {
    add(
      'Inquiry — Payment preference',
      paymentChoice === 'pay_now'
        ? 'Pay Now selected - await the separate Stripe paid notice before treating this as paid'
        : paymentChoice === 'proposal_request'
          ? 'Requested a personalized proposal - no booking, agreement or charge has been created'
          : 'Reserve without upfront payment',
      'payment_choice',
    );
  }
  if (text(fields, 'initial_deep_clean_required') === 'yes') {
    add(
      'Inquiry — Initial Deep Cleaning',
      'REQUIRED before recurring residential maintenance service',
      'initial_deep_clean_required',
    );
    add(
      'Inquiry — Deep Cleaning acknowledged',
      YES_NO_LABELS[text(fields, 'initial_deep_clean_acknowledged')] ?? text(fields, 'initial_deep_clean_acknowledged'),
      'initial_deep_clean_acknowledged',
    );
  }

  // ── B. Customer contact ─────────────────────────────────────────────────
  add('Contact — Name', text(fields, 'name'), 'name');
  add('Contact — Organization', text(fields, 'organization'), 'organization');
  add('Contact — Phone', text(fields, 'phone'), 'phone');
  add('Contact — Email', text(fields, 'email'), 'email');

  // ── Gift certificate request (no payment has been taken) ────────────────
  add('Gift — Recipient name', text(fields, 'recipient_name'), 'recipient_name');
  add('Gift — Recipient email', text(fields, 'recipient_email'), 'recipient_email');
  add('Gift — Preferred value', text(fields, 'gift_value'), 'gift_value');
  add('Gift — Requested delivery date', text(fields, 'delivery_date'), 'delivery_date');
  add('Gift — Personal message', text(fields, 'gift_message'), 'gift_message');

  // ── C. Job location ─────────────────────────────────────────────────────
  addLines(locationLines(fields), [
    'service_address',
    'property_location',
    'address_unit',
    'address_city',
    'address_state',
    'zip',
    'address_method',
    'address_confirmed',
    'pin_precision',
    'pin_latitude',
    'pin_longitude',
    'pin_adjusted',
  ]);

  // ── D. Cleaning requirements ────────────────────────────────────────────
  const property = text(fields, 'property_type');
  add('Home — Property type', PROPERTY_LABELS[property] ?? (property ? humanizeKey(property) : ''), 'property_type');
  add('Home — Approximate size', text(fields, 'square_feet') ? `${text(fields, 'square_feet')} sq ft` : '', 'square_feet');
  add('Home — Cleanable area', text(fields, 'cleanable_sqft') ? `${text(fields, 'cleanable_sqft')} sq ft cleanable` : '', 'cleanable_sqft');
  add('Home — Restrooms', text(fields, 'restroom_count'), 'restroom_count');
  add('Home — Kitchen / breakroom', BREAKROOM_LABELS[text(fields, 'breakroom')] ?? text(fields, 'breakroom'), 'breakroom');
  add('Home — Commercial condition', CONDITION_LABELS[text(fields, 'condition')] ?? (text(fields, 'condition') ? text(fields, 'condition').replaceAll('_', ' ') : ''), 'condition');
  add('Home — Specialty needs', SPECIALTY_LABELS[text(fields, 'specialty_services')] ?? text(fields, 'specialty_services'), 'specialty_services');
  const bedrooms = text(fields, 'bedrooms');
  const fullBaths = text(fields, 'full_baths');
  const halfBaths = text(fields, 'half_baths');
  const rooms = [
    bedrooms ? `${bedrooms} bed` : '',
    fullBaths ? `${fullBaths} full bath` : '',
    halfBaths && halfBaths !== '0' ? `${halfBaths} half bath` : '',
  ].filter(Boolean);
  add('Home — Rooms', rooms.join(' · '), 'bedrooms', 'full_baths', 'half_baths');
  add('Home — Beds to reset', text(fields, 'beds'), 'beds');
  const dirtLevel = parseDirtLevel(text(fields, 'dirt_level'));
  add('Home — Dirt level', dirtLevel ? dirtLevelLabel(dirtLevel) : '', 'dirt_level');
  const condition = text(fields, 'condition');
  add('Home — Condition', CONDITION_LABELS[condition] ?? (condition ? humanizeKey(condition) : ''), 'condition');
  const lastClean = text(fields, 'last_cleaned');
  add('Home — Last professional clean', LAST_CLEAN_LABELS[lastClean] ?? (lastClean ? humanizeKey(lastClean) : ''), 'last_cleaned');
  const pets = text(fields, 'pets');
  add('Home — Pets', PET_LABELS[pets] ?? (pets ? humanizeKey(pets) : ''), 'pets');

  // ── D2. Facility / church / supportive / turnover context ───────────────
  add('Engine — Track', text(fields, 'engine_type'), 'engine_type');
  add('Facility — Workstations', text(fields, 'workstations'), 'workstations');
  add('Facility — Traffic', text(fields, 'traffic'), 'traffic');
  add('Facility — Preferred days', text(fields, 'preferred_days'), 'preferred_days');
  const accessPreference = text(fields, 'access_preference');
  const accessPreferenceLabels: Record<string, string> = {
    someone_present: 'Someone will be present',
    call_on_arrival: 'Call on arrival',
    lockbox_or_key: 'Lockbox or key arrangement',
    other: 'Other — discuss securely',
  };
  add('Facility — Access preference', accessPreferenceLabels[accessPreference] ?? accessPreference, 'access_preference');
  add('Facility — Weekly events', text(fields, 'weekly_events'), 'weekly_events');
  add('Church — Contact role', text(fields, 'contact_role'), 'contact_role');
  add('Church — Sanctuary seats', text(fields, 'sanctuary_seats'), 'sanctuary_seats');
  add('Church — Classrooms', text(fields, 'classroom_count'), 'classroom_count');
  add('Church — Nursery / children spaces', YES_NO_LABELS[text(fields, 'nursery')] ?? text(fields, 'nursery'), 'nursery');
  const churchDiscount = text(fields, 'church_discount_percent');
  add(
    'Church — Discount',
    churchDiscount
      ? `${churchDiscount}% off eligible church cleaning (applied to the confirmed quote; terms ${text(fields, 'church_discount_terms_version') || 'church10'})`
      : '',
    'church_discount_percent',
    'church_discount_terms_version',
  );
  add('Church partnership — Volunteering', YES_NO_LABELS[text(fields, 'partnership_volunteering')] ?? text(fields, 'partnership_volunteering'), 'partnership_volunteering');
  add('Church partnership — Community initiatives', YES_NO_LABELS[text(fields, 'partnership_initiatives')] ?? text(fields, 'partnership_initiatives'), 'partnership_initiatives');
  add('Church partnership — Congregation introduction', YES_NO_LABELS[text(fields, 'partnership_congregation')] ?? text(fields, 'partnership_congregation'), 'partnership_congregation');
  add('Church partnership — Contact requested', YES_NO_LABELS[text(fields, 'partnership_contact')] ?? text(fields, 'partnership_contact'), 'partnership_contact');
  add('Church partnership — Not now', YES_NO_LABELS[text(fields, 'partnership_none')] ?? text(fields, 'partnership_none'), 'partnership_none');
  add('Supportive home — Requested', text(fields, 'supportive_home'), 'supportive_home');
  add('Supportive home — eligibility claimed', YES_NO_LABELS[text(fields, 'supportive_eligible')] ?? text(fields, 'supportive_eligible'), 'supportive_eligible');
  add('Supportive home — What would help', text(fields, 'supportive_support'), 'supportive_support');
  add('Supportive home — Practical notes', text(fields, 'supportive_notes'), 'supportive_notes');
  add('Turnover — Rental properties', text(fields, 'rental_properties'), 'rental_properties');
  add('Facility — Tier', text(fields, 'facility_tier'), 'facility_tier');
  add('Facility — Server cleaning price', text(fields, 'verified_cleaning_price'), 'verified_cleaning_price');
  add('Facility — Server labour hours', text(fields, 'verified_labor_hours'), 'verified_labor_hours');
  add('Facility — Quote check', FACILITY_QUOTE_LABELS[text(fields, 'facility_quote_verified')] ?? text(fields, 'facility_quote_verified'), 'facility_quote_verified');
  add('Facility — Travel status', text(fields, 'facility_travel_status'), 'facility_travel_status');
  add('Facility — Monthly estimate', text(fields, 'monthly_price'), 'monthly_price');
  add('Photos - Attached', text(fields, 'photo_count') ? `${text(fields, 'photo_count')} private photo(s)` : '', 'photo_count');
  add('Photos - Attachment note', text(fields, 'photo_note'), 'photo_note');
  add('Photos - Private references', '', 'photo_keys', 'photo_request_ref');
  add(
    'Photos - Required before confirmation',
    text(fields, 'photo_storage') === 'available'
      ? 'Yes — required before booking confirmation'
      : 'Photo storage unavailable — follow up with the customer',
    'photo_storage',
  );
  add(
    'Photos - Outstanding',
    text(fields, 'photos_outstanding') === 'yes'
      ? 'YES — do not confirm the booking until photos are received and reviewed'
      : 'No',
    'photos_outstanding',
  );
  add(
    'Photos - Customer chose Pay Now, Confirm Later',
    text(fields, 'photos_deferred') === 'yes' ? 'Yes' : 'No',
    'photos_deferred',
  );

  // ── E. Requested extras ─────────────────────────────────────────────────
  const addonLabels = text(fields, 'addons');
  const addonIds = text(fields, 'addon_ids');
  add('Extras — Selected', addonLabels || addonIds, 'addons', 'addon_ids');
  if (addonLabels && addonIds) add('Extras — Add-on ids', addonIds);
  add('Extras — Priced detail', text(fields, 'extras_detail'), 'extras_detail');

  // ── F. Pricing summary ──────────────────────────────────────────────────
  addLines(pricingLines(fields), [
    'quoted_price',
    'first_visit_total',
    'ongoing_price_per_visit',
    'ongoing_frequency',
    'proposed_total',
    'client_price',
    'quoted_range',
    'estimate_low',
    'estimate_high',
    'base_price',
    'extras_subtotal',
    'addon_incentive',
    'discount_amount',
    'promotion_code',
    'promotion_source',
    'rounding_adjustment',
    'verified_price',
    'verified_range',
    'quote_verified',
    'minimum_job_applied',
    'unverified_client_price',
    'unverified_client_range',
    'unverified_client_first_visit',
    'unverified_client_ongoing_price',
    'unverified_client_ongoing_frequency',
    'unverified_priced_request',
    'tax_note',
    'tax_status',
    'tax_category',
    'tax_rate',
    'tax_amount',
    'tax_jurisdiction',
    'tax_jurisdiction_label',
    'tax_source',
    'tax_review_reason',
    'taxable_subtotal',
    'total_due',
    'tax_effective_from',
    'tax_effective_through',
  ]);
  addLines(travelLines(fields), [
    'travel_qualification',
    'travel_distance_miles',
    'travel_duration_minutes',
    'travel_method',
    'travel_provider',
    'travel_destination_source',
  ]);

  // ── G. Scheduling and customer notes ────────────────────────────────────
  add('Scheduling — Arrival preference', ARRIVAL_LABELS[text(fields, 'arrival_preference')] ?? text(fields, 'arrival_preference'), 'arrival_preference');
  add('Scheduling — Preferred start time', text(fields, 'preferred_time'), 'preferred_time');
  add('Scheduling — Preferred days', text(fields, 'preferred_days'), 'preferred_days');
  add('Scheduling — Time preference', text(fields, 'time_preference'), 'time_preference');
  add('Scheduling — Checkout time', text(fields, 'checkout_time'), 'checkout_time');
  add('Scheduling — Check-in time', text(fields, 'checkin_time'), 'checkin_time');
  add('Scheduling — Linen / laundry preference', LINEN_LABELS[text(fields, 'linen_preference')] ?? text(fields, 'linen_preference'), 'linen_preference');
  add('Scheduling — Same-day turnovers', text(fields, 'same_day_turnovers'), 'same_day_turnovers');
  add('Scheduling — Laundry', text(fields, 'laundry'), 'laundry');
  add('Scheduling — Consumables', text(fields, 'consumables'), 'consumables');
  add('Scheduling — Checklist requested', YES_NO_LABELS[text(fields, 'checklist')] ?? text(fields, 'checklist'), 'checklist');
  add('Scheduling — Photos requested', YES_NO_LABELS[text(fields, 'photos')] ?? text(fields, 'photos'), 'photos');
  add('Scheduling — Issue report requested', YES_NO_LABELS[text(fields, 'issue_report')] ?? text(fields, 'issue_report'), 'issue_report');
  add('Scheduling — Interested in recurring', YES_NO_LABELS[text(fields, 'recurring')] ?? text(fields, 'recurring'), 'recurring');
  add('Scheduling — Date note', text(fields, 'preferred_date_note'), 'preferred_date_note');
  add('Notes — Customer (verbatim)', text(fields, 'notes'), 'notes');
  add('Notes — Website message', text(fields, 'message'), 'message');
  add('Notes — Current situation', text(fields, 'current_situation'), 'current_situation');

  if (text(fields, 'booking_hold_status') !== '') {
    add('Appointment - Hold status', text(fields, 'booking_hold_status'), 'booking_hold_status');
    add('Appointment - Slot start', text(fields, 'booking_slot_start'), 'booking_slot_start');
    add('Appointment - Slot end', text(fields, 'booking_slot_end'), 'booking_slot_end');
    add('Appointment - Hold expires', formatCentral(text(fields, 'booking_hold_expires_at')), 'booking_hold_expires_at');
    add('Appointment - Hold reference', text(fields, 'booking_hold_reference'), 'booking_hold_reference');
    add('Appointment - Hold id', text(fields, 'booking_hold_id'), 'booking_hold_id');
    add('Appointment - Request id', text(fields, 'booking_request_id'), 'booking_request_id');
    add('Appointment - Request status', text(fields, 'booking_request_status'), 'booking_request_status');
  }

  // Transactional agreement: server-verified and timestamped before delivery.
  if (text(fields, 'terms_accepted_at') !== '') {
    add(
      'Terms - Accepted',
      text(fields, 'terms_accepted') === 'yes' ? 'Yes - server verified' : '',
      'terms_accepted',
    );
    add('Terms - Terms version', text(fields, 'terms_version'), 'terms_version');
    add('Terms - Policy version', text(fields, 'policy_version'), 'policy_version');
    add('Terms - Accepted at (Central)', formatCentral(text(fields, 'terms_accepted_at')), 'terms_accepted_at');
    add('Terms - Acceptance record', text(fields, 'terms_acceptance_id'), 'terms_acceptance_id');
    add('Terms - Record status', text(fields, 'terms_record_status'), 'terms_record_status');
  }

  // ── H. Internal verification and follow-up ──────────────────────────────
  // Raw machine codes are kept here so the owner can search/filter reliably;
  // the readable verdict lives in the Pricing section.
  add('Internal — Verdict code', text(fields, 'quote_verified'), 'quote_verified');
  add('Internal — Destination source code', text(fields, 'travel_destination_source'), 'travel_destination_source');
  add('Internal — Received at (ISO)', text(fields, 'received_at'), 'received_at');
  add('Internal — Quote reference', text(fields, 'quote_reference'), 'quote_reference');
  add('Internal — Config version (quote)', text(fields, 'quote_config_version'), 'quote_config_version');
  add('Internal — Config version (server)', text(fields, 'server_config_version'), 'server_config_version');
  add('Internal — Config match', text(fields, 'config_version_match'), 'config_version_match');
  add('Internal — Reference format valid', text(fields, 'quote_reference_valid'), 'quote_reference_valid');
  add('Internal — Quote review valid through', text(fields, 'quote_valid_through'), 'quote_valid_through');
  add('Internal — Verification path', text(fields, 'verification_path'), 'verification_path');
  add('Internal — Verification status', text(fields, 'verification_status'), 'verification_status');
  add('Internal — Verification note', text(fields, 'verification_note'), 'verification_note');
  add('Internal — Pin check', text(fields, 'pin_check'), 'pin_check');
  add('Internal — Pin distance from geocode (m)', text(fields, 'pin_distance_from_geocode_meters'), 'pin_distance_from_geocode_meters');
  add('Internal — Pin source', text(fields, 'pin_source'), 'pin_source');
  add('Internal — Estimate confidence', text(fields, 'estimate_confidence'), 'estimate_confidence');
  add('Internal — Pricing category', text(fields, 'pricing_category'), 'pricing_category');
  add('Internal — Estimated labor hours', text(fields, 'estimated_labor_hours'), 'estimated_labor_hours');
  add('Internal — Rate per labor hour', money(text(fields, 'applied_rate_per_labor_hour')), 'applied_rate_per_labor_hour');
  add('Internal — Travel zone', text(fields, 'travel_zone'), 'travel_zone');
  add('Internal — Travel mode', text(fields, 'travel_mode'), 'travel_mode');

  // ── Attribution (lead records only; never sent to analytics) ────────────
  // The website stores first-touch and latest-touch context separately
  // (src/lib/attribution.ts); both are shown with unambiguous labels. Plain
  // utm_* keys remain accepted as a fallback for legacy direct submissions.
  add('Attribution — First-touch source', text(fields, 'first_utm_source'), 'first_utm_source');
  add('Attribution — First-touch medium', text(fields, 'first_utm_medium'), 'first_utm_medium');
  add('Attribution — First-touch campaign', text(fields, 'first_utm_campaign'), 'first_utm_campaign');
  add('Attribution — First-touch content', text(fields, 'first_utm_content'), 'first_utm_content');
  add('Attribution — Latest-touch source', text(fields, 'latest_utm_source', 'utm_source'), 'latest_utm_source', 'utm_source');
  add('Attribution — Latest-touch medium', text(fields, 'latest_utm_medium', 'utm_medium'), 'latest_utm_medium', 'utm_medium');
  add('Attribution — Latest-touch campaign', text(fields, 'latest_utm_campaign', 'utm_campaign'), 'latest_utm_campaign', 'utm_campaign');
  add('Attribution — Latest-touch content', text(fields, 'latest_utm_content', 'utm_content'), 'latest_utm_content', 'utm_content');
  add('Attribution — Google click id', text(fields, 'gclid', 'gbraid', 'wbraid'), 'gclid', 'gbraid', 'wbraid');
  add('Attribution — Latest-touch landing page', text(fields, 'landing_page'), 'landing_page');
  add('Attribution — Latest-touch referrer', text(fields, 'referrer_origin'), 'referrer_origin');

  // ── Anything not mapped above is preserved verbatim ─────────────────────
  for (const [key, value] of Object.entries(fields)) {
    if (used.has(key)) continue;
    if (key === 'extra_ref') continue; // the anti-spam trap never reaches here
    if (isSensitivePublicAccessKey(key)) continue; // never echo access credentials
    if (typeof value !== 'string' || value.trim() === '') continue;
    notification[`More details — ${humanizeKey(key)}`] = value.trim();
    used.add(key);
  }

  return notification;
}
