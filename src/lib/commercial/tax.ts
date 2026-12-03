/**
 * Commercial service-location sales-tax classification.
 *
 * Florida law (Rule 12A-1.0091, F.A.C.; FDOR GT-800015):
 *   - nonresidential building-interior cleaning is taxable;
 *   - residential cleaning and residential common areas are not taxable;
 *   - pressure washing a building exterior, parking lot or parking structure
 *     is not taxable;
 *   - exterior window cleaning is listed as taxable nonresidential cleaning;
 *   - a current Florida Consumer's Certificate of Exemption (Form DR-14)
 *     supports an exempt sale only when the exempt organization pays directly.
 *
 * The rate comes from the confirmed service address, never from a billing
 * address. An unresolved address or classification fails closed. A documented
 * owner override is the only way to finalize an otherwise unresolved taxable
 * proposal at zero tax.
 */
import {
  floridaCountyTaxRates,
  zipTaxJurisdictions,
  type CountyTaxRate,
} from '../../config/tax.ts';

export type CommercialTaxClass =
  | ''
  | 'nonresidential_cleaning'
  | 'residential_cleaning'
  | 'residential_common_area'
  | 'exterior_pressure_washing'
  | 'exterior_window_cleaning'
  | 'non_taxable_other'
  | 'unresolved';

export type CommercialTaxTreatment =
  | 'taxable'
  | 'exempt'
  | 'not_taxable'
  | 'review_required'
  | 'override_zero_tax';

export interface CommercialTaxAddress {
  state?: string | null;
  county?: string | null;
  zip?: string | null;
  city?: string | null;
  /** True only when the county came from a verified address provider or owner verification. */
  countyVerified?: boolean;
}

export interface CommercialTaxExemptionRecord {
  id: string;
  certificateNumber: string;
  status: 'verified' | 'pending' | 'expired' | 'missing' | 'revoked';
  effectiveDate: string;
  expirationDate: string;
  documentReference?: string;
  verifiedAt?: string;
}

export interface CommercialZeroTaxOverride {
  zeroTax: boolean;
  reason: string;
  evidence: string;
  approvedByAdminUserId?: string;
  approvedAt?: string;
}

export interface CommercialTaxLineLike {
  amountCents?: number;
  monthlyCents?: number;
  taxClass?: string;
}

export interface CommercialTaxScopeLike {
  locations?: Array<{
    areas?: Array<{
      tasks?: CommercialTaxLineLike[];
    }>;
  }>;
  oneTimeCharges?: CommercialTaxLineLike[];
  addOns?: CommercialTaxLineLike[];
}

export interface CommercialTaxJurisdiction {
  key: string | null;
  label: string | null;
  state: 'FL' | 'AL' | null;
  county: string | null;
  rate: CountyTaxRate | null;
  effectiveFrom: string | null;
  effectiveThrough: string | null;
  source: string | null;
  reviewReason: string | null;
  note: string;
}

export interface CommercialTaxDecision {
  version: 1;
  treatment: CommercialTaxTreatment;
  jurisdiction: CommercialTaxJurisdiction;
  rateBps: number;
  stateRateBps: number;
  countySurtaxBps: number;
  taxableLineCount: number;
  nontaxableLineCount: number;
  unresolvedLineCount: number;
  exemptionValid: boolean;
  exemptionBasis: string;
  exemptionId: string | null;
  override: CommercialZeroTaxOverride | null;
  canFinalize: boolean;
  canPublish: boolean;
  note: string;
  snapshot: Record<string, unknown>;
}

/**
 * The company's Florida sales-tax registration/remittance status is not
 * evidenced in the repository. Never present this as registered until the
 * owner supplies the actual certificate and reporting credentials.
 */
export const COMMERCIAL_TAX_REGISTRATION = {
  status: 'owner_verification_required' as const,
  label: 'Florida sales-tax registration not verified in this system',
  ownerAction:
    'Confirm the active Florida annual resale/sales-tax registration and DR-15 filing access before collecting live sales tax. Enter the verified registration in the owner records; this software does not claim registration without evidence.',
} as const;

export const COMMERCIAL_TAX_CLASS_LABELS: Record<CommercialTaxClass, string> = {
  '': 'Default for this agreement',
  nonresidential_cleaning: 'Nonresidential interior cleaning (taxable)',
  residential_cleaning: 'Residential cleaning (not taxable)',
  residential_common_area: 'Residential common areas (not taxable)',
  exterior_pressure_washing: 'Exterior pressure washing / parking areas (not taxable)',
  exterior_window_cleaning: 'Exterior window cleaning (taxable)',
  non_taxable_other: 'Other documented non-taxable line',
  unresolved: 'Unresolved — review required',
};

const TAX_CLASSES = new Set<CommercialTaxClass>([
  '',
  'nonresidential_cleaning',
  'residential_cleaning',
  'residential_common_area',
  'exterior_pressure_washing',
  'exterior_window_cleaning',
  'non_taxable_other',
  'unresolved',
]);

export function normalizedCommercialTaxClass(value: unknown): CommercialTaxClass {
  const normalized = String(value ?? '').trim().toLowerCase() as CommercialTaxClass;
  return TAX_CLASSES.has(normalized) ? normalized : 'unresolved';
}

function normalizeState(value: unknown): 'FL' | 'AL' | null {
  const normalized = String(value ?? '').trim().toUpperCase();
  if (normalized === 'FL' || normalized === 'FLORIDA') return 'FL';
  if (normalized === 'AL' || normalized === 'ALABAMA') return 'AL';
  return null;
}

function normalizeZip(value: unknown): string | null {
  const match = String(value ?? '').trim().match(/^(\d{5})(?:-\d{4})?$/);
  return match ? (match[1] as string) : null;
}

function normalizeCounty(value: unknown): string {
  return String(value ?? '')
    .trim()
    .replace(/\s+County$/i, '')
    .replace(/\s+/g, ' ');
}

function countyRate(county: string): { key: string; rate: CountyTaxRate } | null {
  const wanted = county.toLowerCase();
  for (const [key, rate] of Object.entries(floridaCountyTaxRates)) {
    if (rate.county.toLowerCase() === wanted) return { key, rate };
  }
  return null;
}

function taxDateKey(at: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Chicago',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(at);
}

function reviewJurisdiction(
  input: {
    state: 'FL' | 'AL' | null;
    county: string | null;
    key?: string | null;
    rate?: CountyTaxRate | null;
  },
  reason: string,
  note: string,
): CommercialTaxJurisdiction {
  return {
    key: input.key ?? null,
    label: input.rate ? `${input.rate.county} County, ${input.rate.state}` : null,
    state: input.state,
    county: input.county,
    rate: input.rate ?? null,
    effectiveFrom: input.rate?.effectiveFrom ?? null,
    effectiveThrough: input.rate?.effectiveThrough ?? null,
    source: input.rate?.source ?? null,
    reviewReason: reason,
    note,
  };
}

/**
 * Resolves the service-location jurisdiction. The verified county controls;
 * an unambiguous ZIP is the next fallback; a ZIP that crosses a county line
 * requires the verified county. Alabama is never assumed taxable or exempt.
 */
export function resolveCommercialTaxJurisdiction(
  address: CommercialTaxAddress,
  at: Date = new Date(),
): CommercialTaxJurisdiction {
  const state = normalizeState(address.state);
  const zip = normalizeZip(address.zip);
  const zipInfo = zip ? zipTaxJurisdictions[zip] ?? null : null;
  const statedCounty = normalizeCounty(address.county);

  if (!state) {
    return reviewJurisdiction(
      { state: null, county: statedCounty || null },
      'service_state_required',
      'The confirmed service state is required before tax can be determined.',
    );
  }
  if (zipInfo && zipInfo.state !== state) {
    return reviewJurisdiction(
      { state, county: statedCounty || zipInfo.county },
      'state_zip_conflict',
      'The confirmed state and ZIP do not agree. Confirm the service address before finalizing tax.',
    );
  }
  if (state === 'AL') {
    return reviewJurisdiction(
      { state, county: statedCounty || null },
      'alabama_verification_required',
      'Alabama service tax treatment, registration and local requirements require owner and tax-adviser verification. Tax is not assumed.',
    );
  }

  const zipCounty = zipInfo?.county ?? '';
  if (statedCounty && zipCounty && statedCounty.toLowerCase() !== zipCounty.toLowerCase()) {
    return reviewJurisdiction(
      { state, county: statedCounty },
      'county_zip_conflict',
      'The verified county and ZIP disagree. Confirm the service address before finalizing tax.',
    );
  }
  if (zipInfo && zipInfo.state === 'FL' && zipInfo.county === null) {
    return reviewJurisdiction(
      { state, county: statedCounty || null },
      'county_required_for_ambiguous_zip',
      'This ZIP includes more than one Florida county. Select the verified service county before tax can be calculated.',
    );
  }

  const county = statedCounty || zipCounty;
  if (!county) {
    return reviewJurisdiction(
      { state, county: null },
      'service_address_required',
      'The confirmed service address is needed before tax can be determined.',
    );
  }
  const match = countyRate(county);
  if (!match) {
    return reviewJurisdiction(
      { state, county },
      'county_rate_not_verified',
      `${county} County is outside the verified rate table. The owner must verify the applicable Florida rate.`,
    );
  }
  const date = taxDateKey(at);
  if (date < match.rate.effectiveFrom || date > match.rate.effectiveThrough) {
    return reviewJurisdiction(
      {
        state,
        county,
        key: match.key,
        rate: match.rate,
      },
      'rate_not_verified_for_date',
      `The ${match.rate.county} County rate is not verified for ${date}. The owner must verify the current rate.`,
    );
  }
  return {
    key: match.key,
    label: `${match.rate.county} County, ${match.rate.state}`,
    state,
    county: match.rate.county,
    rate: match.rate,
    effectiveFrom: match.rate.effectiveFrom,
    effectiveThrough: match.rate.effectiveThrough,
    source: match.rate.source,
    reviewReason: null,
    note: `Florida sales tax of ${match.rate.combinedRatePercent}% applies (${match.rate.stateRatePercent}% state + ${match.rate.countySurtaxPercent}% ${match.rate.county} County surtax).`,
  };
}

/** Default class for a new line when the owner has not selected one. */
export function defaultCommercialTaxClass(
  serviceType: string,
  facilityUse?: string | null,
): CommercialTaxClass {
  if (serviceType === 'church' || serviceType === 'commercial') return 'nonresidential_cleaning';
  if (serviceType === 'property_management') {
    const use = String(facilityUse ?? '').trim().toLowerCase();
    if (use === 'residential' || use === 'residential_common_area' || use === 'str') {
      return 'residential_common_area';
    }
    if (use === 'facility' || use === 'commercial') return 'nonresidential_cleaning';
    return 'unresolved';
  }
  return 'unresolved';
}

/**
 * True = taxable, false = not taxable, null = unresolved. Historical scopes
 * without a class remain taxable, matching the original engine.
 */
export function commercialTaxClassIsTaxable(value: unknown): boolean | null {
  const taxClass = normalizedCommercialTaxClass(value);
  if (taxClass === '' || taxClass === 'nonresidential_cleaning' || taxClass === 'exterior_window_cleaning') {
    return true;
  }
  if (
    taxClass === 'residential_cleaning' ||
    taxClass === 'residential_common_area' ||
    taxClass === 'exterior_pressure_washing' ||
    taxClass === 'non_taxable_other'
  ) {
    return false;
  }
  return null;
}

export function commercialScopeTaxLines(scope: CommercialTaxScopeLike): CommercialTaxLineLike[] {
  const lines: CommercialTaxLineLike[] = [];
  for (const location of scope.locations ?? []) {
    for (const area of location.areas ?? []) {
      for (const task of area.tasks ?? []) lines.push(task);
    }
  }
  for (const charge of scope.oneTimeCharges ?? []) lines.push(charge);
  for (const addOn of scope.addOns ?? []) lines.push(addOn);
  return lines;
}

/**
 * Whether the certificate is current and usable for this sale. A certificate
 * alone never auto-exempts: it must be verified, have a number, and be in
 * force on the sale date (or verified within the last year when it has no
 * printed expiration date).
 */
export function commercialExemptionIsValid(
  record: CommercialTaxExemptionRecord | null | undefined,
  at: Date = new Date(),
): boolean {
  if (!record) return false;
  if (record.status !== 'verified') return false;
  if (!record.certificateNumber.trim()) return false;
  const date = taxDateKey(at);
  if (record.effectiveDate && date < record.effectiveDate) return false;
  if (record.expirationDate) return date <= record.expirationDate;
  if (record.verifiedAt) {
    const verified = record.verifiedAt.slice(0, 10);
    return verified >= `${Number(date.slice(0, 4)) - 1}${date.slice(4)}`;
  }
  return false;
}

export function commercialTaxExemptionBasis(record: CommercialTaxExemptionRecord): string {
  return `Florida Consumer's Certificate of Exemption (Form DR-14) ${record.certificateNumber} on file; exempt organization pays directly.`;
}

function validOverride(override: CommercialZeroTaxOverride | null | undefined): boolean {
  return Boolean(
    override &&
      override.zeroTax &&
      override.reason.trim().length >= 10 &&
      override.evidence.trim().length >= 3 &&
      override.approvedByAdminUserId,
  );
}

/**
 * Produces the authoritative tax decision for a commercial proposal. The
 * caller still computes the taxable base after discounts; this decision
 * determines whether tax may be charged, exempted or must be reviewed.
 */
export function resolveCommercialTaxDecision(input: {
  serviceType: string;
  scope: CommercialTaxScopeLike;
  address: CommercialTaxAddress;
  exemption?: CommercialTaxExemptionRecord | null;
  override?: CommercialZeroTaxOverride | null;
  facilityUse?: string | null;
  at?: Date;
}): CommercialTaxDecision {
  const at = input.at ?? new Date();
  const jurisdiction = resolveCommercialTaxJurisdiction(input.address, at);
  const lines = commercialScopeTaxLines(input.scope);
  let taxableLineCount = 0;
  let nontaxableLineCount = 0;
  let unresolvedLineCount = 0;
  for (const line of lines) {
    const amountCents = Math.round(Number(line.amountCents ?? line.monthlyCents) || 0);
    if (amountCents <= 0) continue;
    const explicit = normalizedCommercialTaxClass(line.taxClass);
    const taxClass =
      explicit === '' ? defaultCommercialTaxClass(input.serviceType, input.facilityUse) : explicit;
    const taxable = commercialTaxClassIsTaxable(taxClass);
    if (taxable === true) taxableLineCount += 1;
    else if (taxable === false) nontaxableLineCount += 1;
    else unresolvedLineCount += 1;
  }

  const exemption = input.exemption ?? null;
  const exemptionValid =
    input.serviceType === 'church' && commercialExemptionIsValid(exemption, at);
  const override = input.override ?? null;
  const overrideValid = validOverride(override);

  let treatment: CommercialTaxTreatment;
  let rateBps = 0;
  let canFinalize = false;
  let canPublish = false;
  let note = '';

  if (overrideValid) {
    treatment = 'override_zero_tax';
    canFinalize = true;
    canPublish = true;
    note = 'Owner-approved documented zero-tax override. Review the supporting evidence before sending.';
  } else if (unresolvedLineCount > 0) {
    treatment = 'review_required';
    note = 'One or more service lines have an unresolved tax classification. Classify every line or record a documented owner override before publishing.';
  } else if (exemptionValid && exemption) {
    treatment = 'exempt';
    canFinalize = true;
    canPublish = true;
    note = `Exempt sale: ${commercialTaxExemptionBasis(exemption)}`;
  } else if (taxableLineCount === 0 && nontaxableLineCount > 0) {
    treatment = 'not_taxable';
    canFinalize = true;
    canPublish = true;
    note = 'All classified service lines are outside the Florida taxable cleaning base.';
  } else if (taxableLineCount > 0 && jurisdiction.reviewReason) {
    treatment = 'review_required';
    note = jurisdiction.note;
  } else if (taxableLineCount > 0 && jurisdiction.rate) {
    treatment = 'taxable';
    rateBps = Math.round(jurisdiction.rate.combinedRatePercent * 100);
    canFinalize = true;
    canPublish = true;
    note = jurisdiction.note;
    if (input.serviceType === 'church' && exemption && !exemptionValid) {
      note += ' The recorded exemption certificate is not current; tax applies unless a current certificate is verified.';
    }
  } else {
    treatment = 'review_required';
    note = 'The tax treatment could not be established. Record the service classification or a documented owner override.';
  }

  const snapshot = {
    version: 1,
    treatment,
    jurisdictionKey: jurisdiction.key,
    jurisdictionLabel: jurisdiction.label,
    state: jurisdiction.state,
    county: jurisdiction.county,
    rateBps,
    stateRateBps: jurisdiction.rate ? Math.round(jurisdiction.rate.stateRatePercent * 100) : 0,
    countySurtaxBps: jurisdiction.rate
      ? Math.round(jurisdiction.rate.countySurtaxPercent * 100)
      : 0,
    effectiveFrom: jurisdiction.effectiveFrom,
    effectiveThrough: jurisdiction.effectiveThrough,
    source: jurisdiction.source,
    reviewReason: jurisdiction.reviewReason,
    taxableLineCount,
    nontaxableLineCount,
    unresolvedLineCount,
    exemptionId: exemptionValid && exemption ? exemption.id : null,
    exemptionBasis: exemptionValid && exemption ? commercialTaxExemptionBasis(exemption) : '',
    overrideReason: overrideValid ? override?.reason ?? '' : '',
    overrideEvidence: overrideValid ? override?.evidence ?? '' : '',
    overrideApprovedByAdminUserId: overrideValid ? override?.approvedByAdminUserId ?? '' : '',
    overrideApprovedAt: overrideValid ? override?.approvedAt ?? '' : '',
    note,
  };

  return {
    version: 1,
    treatment,
    jurisdiction,
    rateBps,
    stateRateBps: Number(snapshot.stateRateBps),
    countySurtaxBps: Number(snapshot.countySurtaxBps),
    taxableLineCount,
    nontaxableLineCount,
    unresolvedLineCount,
    exemptionValid,
    exemptionBasis: snapshot.exemptionBasis,
    exemptionId: snapshot.exemptionId,
    override: overrideValid ? override : null,
    canFinalize,
    canPublish,
    note,
    snapshot,
  };
}
