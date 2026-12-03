import {
  standardCommercialTerms,
  type CommercialServiceType,
} from '../../config/commercial-terms.ts';
import {
  renderProposalHtml,
  type BillingFrequency,
  type ProposalScope,
  type ProposalTotals,
} from './service.ts';

export interface FacilityScheduleInput {
  fields: Record<string, string>;
  amountCents: number;
  cleaningAmountCents: number;
  taxCents: number;
  taxRatePercent: number;
  serviceType: CommercialServiceType;
  customerName: string;
  legalBusinessName: string;
  propertyLine: string;
}

function billingFrequency(value: string): BillingFrequency {
  const normalized = value.trim().toLowerCase();
  if (normalized === 'quarterly') return 'quarterly';
  if (normalized === 'annual' || normalized === 'annually') return 'annual';
  if (normalized === 'one-time' || normalized === 'one_time' || normalized === 'per visit') return 'per_visit';
  return 'monthly';
}

function numberField(fields: Record<string, string>, key: string): string {
  return (fields[key] ?? '').trim();
}

/**
 * Builds the customer-specific facility schedule that joins the approved
 * commercial/church master agreement and core terms. This is transaction
 * data, not a replacement for the approved legal wording.
 */
export function buildFacilityScheduleHtml(input: FacilityScheduleInput): string {
  const { fields } = input;
  const frequency = numberField(fields, 'frequency') || 'monthly';
  const serviceType = input.serviceType;
  const locationName = numberField(fields, 'organization') || input.customerName || 'Facility';
  const address = input.propertyLine || numberField(fields, 'service_address');
  const notes = [
    numberField(fields, 'facility_type') ? `Facility type: ${numberField(fields, 'facility_type')}` : '',
    numberField(fields, 'cleanable_sqft') ? `Cleanable square footage: ${numberField(fields, 'cleanable_sqft')}` : '',
    numberField(fields, 'restroom_fixtures') ? `Restroom fixtures: ${numberField(fields, 'restroom_fixtures')}` : '',
    numberField(fields, 'condition') ? `Condition: ${numberField(fields, 'condition')}` : '',
    numberField(fields, 'flooring') ? `Flooring: ${numberField(fields, 'flooring')}` : '',
    numberField(fields, 'first_clean') ? `First cleaning: ${numberField(fields, 'first_clean')}` : '',
    numberField(fields, 'specialty_services') ? `Specialty needs: ${numberField(fields, 'specialty_services')}` : '',
  ]
    .filter(Boolean)
    .join(' ? ');
  const scope: ProposalScope = {
    locations: [
      {
        propertyId: numberField(fields, 'property_id'),
        name: locationName,
        address,
        notes,
        areas: [
          {
            name:
              serviceType === 'church'
                ? 'Church and facility cleaning'
                : 'Commercial facility cleaning',
            notes: notes,
            tasks: [
              {
                name: 'Recurring facility cleaning per the approved schedule',
                frequency,
                monthlyCents: Math.max(0, Math.round(input.cleaningAmountCents)),
              },
            ],
          },
        ],
      },
    ],
    oneTimeCharges: [],
    addOns: [],
    supplies: 'Sparkling Standard provides standard cleaning supplies unless the signed facility schedule states otherwise.',
    equipment: 'Standard equipment is included. Specialty equipment is included only when separately scoped and approved.',
    crewRequirements: 'Crew size and required qualifications are confirmed by Sparkling Standard before service.',
    scheduleNotes: [
      numberField(fields, 'preferred_date') ? `Requested start: ${numberField(fields, 'preferred_date')}` : '',
      numberField(fields, 'time_preference') ? `Preferred window: ${numberField(fields, 'time_preference')}` : '',
      numberField(fields, 'preferred_days') ? `Preferred days: ${numberField(fields, 'preferred_days')}` : '',
    ]
      .filter(Boolean)
      .join(' ? '),
    accessArrangements:
      numberField(fields, 'access_notes') ||
      'Access, alarm and key/fob arrangements are confirmed with the facility contact before service.',
    specialRequirements:
      numberField(fields, 'specialty_services') ||
      'No additional special facility requirement was recorded at checkout.',
    exclusions:
      'Work not listed in this signed facility schedule is excluded. Additional work requires written authorization.',
  };
  const totals: ProposalTotals = {
    recurringTotalCents: Math.max(0, Math.round(input.cleaningAmountCents)),
    oneTimeTotalCents: 0,
    discountCents: 0,
    taxCents: Math.max(0, Math.round(input.taxCents)),
    firstInvoiceTotalCents: Math.max(0, Math.round(input.amountCents)),
    firstCleaningBaseCents: 0,
    firstInvoiceDiscountCents: 0,
    recurringDiscountCents: 0,
    ongoingInvoiceTotalCents: Math.max(0, Math.round(input.amountCents)),
    appliedDiscounts: [],
    appliedOfferLabels: [],
    ruleVersion: '',
    agreementTerm: 'month_to_month',
    agreementStartDate: '',
    agreementEndDate: '',
    legacyManualDiscount: false,
    margin: null,
  };
  return renderProposalHtml({
    proposalNumber: numberField(fields, 'quote_reference') || 'Facility proposal',
    title:
      serviceType === 'church'
        ? 'Church Facility Cleaning Proposal and Schedule'
        : 'Commercial Facility Cleaning Proposal and Schedule',
    customerName: input.customerName,
    propertyLine: address,
    serviceType,
    billingFrequency: billingFrequency(frequency),
    paymentTerms: 'Paid at checkout for the first invoice.',
    paymentArrangement: 'pay_now',
    expirationDate: '',
    notes,
    terms: standardCommercialTerms(serviceType),
    legalBusinessName: input.legalBusinessName,
    signerName: numberField(fields, 'name'),
    signerTitle: numberField(fields, 'authorized_representative_title'),
    billingContactName: numberField(fields, 'billing_contact_name') || numberField(fields, 'name'),
    billingContactEmail: numberField(fields, 'billing_contact_email') || numberField(fields, 'email'),
    responsiblePayer: numberField(fields, 'responsible_payer') || numberField(fields, 'organization'),
    facilityContactName: numberField(fields, 'facility_contact_name') || numberField(fields, 'name'),
    facilityContactEmail: numberField(fields, 'facility_contact_email') || numberField(fields, 'email'),
    facilityContactPhone: numberField(fields, 'facility_contact_phone') || numberField(fields, 'phone'),
    accessCustody: numberField(fields, 'access_authorization') === 'yes',
    scope,
    totals,
  });
}
