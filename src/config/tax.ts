/**
 * Service-location sales-tax configuration.
 *
 * The tax is determined by the jurisdiction where the cleaning is performed,
 * never by a billing address, mailing address or gift-recipient address.
 *
 * Florida rules (official):
 *  - Residential cleaning services are not taxable. Rule 12A-1.0091(1)(b),
 *    F.A.C.; FDOR GT-800015.
 *  - Nonresidential/commercial cleaning is taxable at 6% state plus the
 *    county discretionary sales surtax. Rule 12A-1.0091(1)(a); GT-800015.
 *  - A church is exempt only with a current Florida Consumer's Certificate of
 *    Exemption (Form DR-14) received before the sale and direct payment by the
 *    exempt organization. Rule 12A-1.038; GT-800015.
 *  - County surtax rates below are verified against the FDOR calendar-year
 *    2026 and 2027 DR-15DSS tables. The table fails closed for dates after
 *    2027-12-31 until the next year's rates are verified.
 *  - Hillsborough: 1.5% total surtax (3 x 0.5%), Pasco: 1%, Pinellas: 1%.
 *    See FDOR DR-15DSS 2026/2027 and TIP 26A01-21/25/16.
 *
 * Alabama rules (official):
 *  - Alabama sales tax applies to retail sales of tangible personal property
 *    and public amusements, not generally to building-cleaning services.
 *    Ala. Code §40-23-2; ADOR Sales Tax application.
 *  - Cleaning labor is therefore not taxed by this engine for Alabama service
 *    addresses. Materials/supplies the company purchases are a separate cost
 *    and not a customer tax line. Verify with the owner's tax adviser before
 *    the first Alabama commercial invoice; local business-license taxes are
 *    not sales tax and are not collected here.
 *
 * If the jurisdiction cannot be established safely, the result is
 * `review_required` and online payment is blocked rather than inventing a
 * rate. The owner can still confirm the quote personally.
 *
 * Sources:
 *  - https://floridarevenue.com/Forms_library/current/brochure/gt800015.pdf
 *  - https://www.flrules.org/gateway/ruleNo.asp?id=12A-1.0091
 *  - https://floridarevenue.com/Forms_library/current/dr15dss_26.pdf
 *  - https://pointmatch.floridarevenue.com/General/DiscretionarySalesSurtaxRates.aspx
 *  - https://www.revenue.alabama.gov/tax-types/sales-tax
 *  - https://law.justia.com/codes/alabama/title-40/chapter-23/article-1/division-1/section-40-23-2
 */

export type TaxTreatment = 'not_taxable' | 'taxable' | 'exempt' | 'review_required';

import { tampaZipTaxJurisdictions } from './tax-zip-counties.ts';

export type TaxServiceCategory = 'residential' | 'str' | 'commercial' | 'church' | 'unknown';

export interface ZipTaxJurisdiction {
  state: 'FL' | 'AL';
  /** Known county, or null when one ZIP spans more than one county. */
  county: string | null;
  /** Internal stable key, e.g. FL-Escambia; null when the county is unresolved. */
  key: string | null;
  /** True when the ZIP crosses a county line and the address must decide. */
  ambiguous?: boolean;
}

export interface CountyTaxRate {
  state: 'FL';
  county: string;
  stateRatePercent: number;
  countySurtaxPercent: number;
  /** Combined rate used for the tax line. */
  combinedRatePercent: number;
  effectiveFrom: string;
  effectiveThrough: string;
  source: string;
}

export const taxConfig = {
  /** Engine switch. Turn off only to force every quote to review_required. */
  enabled: true,
  /** The table is verified only through this date; later dates fail closed. */
  ratesVerifiedThrough: '2027-12-31',
  /** Alabama cleaning services are outside the Alabama sales-tax base. */
  alabamaServiceTaxable: false,
  /** Church exemption requires an owner-verified DR-14 on file. */
  churchExemptionRequiresCertificate: true,
  sources: {
    floridaCleaningBrochure:
      'https://floridarevenue.com/Forms_library/current/brochure/gt800015.pdf',
    floridaCleaningRule: 'https://www.flrules.org/gateway/ruleNo.asp?id=12A-1.0091',
    floridaSurtax2026: 'https://floridarevenue.com/Forms_library/current/dr15dss_26.pdf',
    floridaSurtax2027: 'https://floridarevenue.com/Forms_library/current/dr15dss_27.pdf',
    hillsboroughSurtaxTip: 'https://floridarevenue.com/taxes/tips/Documents/TIP_26A01-21.pdf',
    escambiaSurtaxTip: 'https://floridarevenue.com/taxes/tips/Documents/TIP_26A01-16.pdf',
    santaRosaSurtaxTip: 'https://floridarevenue.com/taxes/tips/Documents/TIP_26A01-25.pdf',
    floridaSurtaxTable:
      'https://pointmatch.floridarevenue.com/General/DiscretionarySalesSurtaxRates.aspx',
    alabamaSalesTax: 'https://www.revenue.alabama.gov/tax-types/sales-tax',
    alabamaStatute:
      'https://law.justia.com/codes/alabama/title-40/chapter-23/article-1/division-1/section-40-23-2',
  },
} as const;

/** Calendar-year 2026-2027 Florida surtax rates for the approved service counties. */
export const floridaCountyTaxRates: Record<string, CountyTaxRate> = {
  'FL-Escambia': {
    state: 'FL',
    county: 'Escambia',
    stateRatePercent: 6,
    countySurtaxPercent: 1.5,
    combinedRatePercent: 7.5,
    effectiveFrom: '2026-01-01',
    effectiveThrough: '2027-12-31',
    source: 'FDOR Form DR-15DSS 2026/2027 and TIP 26A01-16',
  },
  'FL-Santa Rosa': {
    state: 'FL',
    county: 'Santa Rosa',
    stateRatePercent: 6,
    countySurtaxPercent: 1,
    combinedRatePercent: 7,
    effectiveFrom: '2026-01-01',
    effectiveThrough: '2027-12-31',
    source: 'FDOR Form DR-15DSS 2026/2027 and TIP 26A01-25',
  },
  'FL-Hillsborough': {
    state: 'FL',
    county: 'Hillsborough',
    stateRatePercent: 6,
    countySurtaxPercent: 1.5,
    combinedRatePercent: 7.5,
    effectiveFrom: '2026-01-01',
    effectiveThrough: '2027-12-31',
    source: 'FDOR Form DR-15DSS 2026/2027 and TIP 26A01-21',
  },
  'FL-Pasco': {
    state: 'FL',
    county: 'Pasco',
    stateRatePercent: 6,
    countySurtaxPercent: 1,
    combinedRatePercent: 7,
    effectiveFrom: '2026-01-01',
    effectiveThrough: '2027-12-31',
    source: 'FDOR Form DR-15DSS 2026/2027',
  },
  'FL-Pinellas': {
    state: 'FL',
    county: 'Pinellas',
    stateRatePercent: 6,
    countySurtaxPercent: 1,
    combinedRatePercent: 7,
    effectiveFrom: '2026-01-01',
    effectiveThrough: '2027-12-31',
    source: 'FDOR Form DR-15DSS 2026/2027',
  },
};

/**
 * Approved service-area ZIPs mapped to their county. This is an intentional,
 * conservative table: a ZIP that is not listed fails closed for taxable
 * services. The approved public territory is the four owner-confirmed
 * counties; no statewide lookup is claimed.
 */
export const zipTaxJurisdictions: Record<string, ZipTaxJurisdiction> = {
  // Escambia County, Florida
  '32501': { state: 'FL', county: 'Escambia', key: 'FL-Escambia' },
  '32502': { state: 'FL', county: 'Escambia', key: 'FL-Escambia' },
  '32503': { state: 'FL', county: 'Escambia', key: 'FL-Escambia' },
  '32504': { state: 'FL', county: 'Escambia', key: 'FL-Escambia' },
  '32505': { state: 'FL', county: 'Escambia', key: 'FL-Escambia' },
  '32506': { state: 'FL', county: 'Escambia', key: 'FL-Escambia' },
  '32507': { state: 'FL', county: 'Escambia', key: 'FL-Escambia' },
  '32508': { state: 'FL', county: 'Escambia', key: 'FL-Escambia' },
  '32511': { state: 'FL', county: 'Escambia', key: 'FL-Escambia' },
  '32514': { state: 'FL', county: 'Escambia', key: 'FL-Escambia' },
  '32526': { state: 'FL', county: 'Escambia', key: 'FL-Escambia' },
  '32533': { state: 'FL', county: 'Escambia', key: 'FL-Escambia' },
  '32534': { state: 'FL', county: 'Escambia', key: 'FL-Escambia' },
  // Santa Rosa County, Florida
  '32530': { state: 'FL', county: 'Santa Rosa', key: 'FL-Santa Rosa' },
  // 32561 spans Pensacola Beach (Escambia) and Gulf Breeze (Santa Rosa); the
  // confirmed address county decides the surtax instead of guessing from ZIP.
  '32561': { state: 'FL', county: null, key: null, ambiguous: true },
  '32563': { state: 'FL', county: 'Santa Rosa', key: 'FL-Santa Rosa' },
  '32565': { state: 'FL', county: 'Santa Rosa', key: 'FL-Santa Rosa' },
  '32566': { state: 'FL', county: 'Santa Rosa', key: 'FL-Santa Rosa' },
  '32570': { state: 'FL', county: 'Santa Rosa', key: 'FL-Santa Rosa' },
  '32571': { state: 'FL', county: 'Santa Rosa', key: 'FL-Santa Rosa' },
  '32577': { state: 'FL', county: 'Escambia', key: 'FL-Escambia' },
  '32583': { state: 'FL', county: 'Santa Rosa', key: 'FL-Santa Rosa' },
  // Baldwin County, Alabama
  '36507': { state: 'AL', county: 'Baldwin', key: 'AL-Baldwin' },
  '36526': { state: 'AL', county: 'Baldwin', key: 'AL-Baldwin' },
  '36527': { state: 'AL', county: 'Baldwin', key: 'AL-Baldwin' },
  '36530': { state: 'AL', county: 'Baldwin', key: 'AL-Baldwin' },
  '36532': { state: 'AL', county: 'Baldwin', key: 'AL-Baldwin' },
  '36535': { state: 'AL', county: 'Baldwin', key: 'AL-Baldwin' },
  '36542': { state: 'AL', county: 'Baldwin', key: 'AL-Baldwin' },
  '36551': { state: 'AL', county: 'Baldwin', key: 'AL-Baldwin' },
  '36561': { state: 'AL', county: 'Baldwin', key: 'AL-Baldwin' },
  '36567': { state: 'AL', county: 'Baldwin', key: 'AL-Baldwin' },
  '36580': { state: 'AL', county: 'Baldwin', key: 'AL-Baldwin' },
  // Escambia County, Alabama
  '36426': { state: 'AL', county: 'Escambia', key: 'AL-Escambia' },
  '36502': { state: 'AL', county: 'Escambia', key: 'AL-Escambia' },
  // Approved Tampa Bay counties: Hillsborough, Pasco, Pinellas (Census ZCTA relationship).
  ...tampaZipTaxJurisdictions,
};
