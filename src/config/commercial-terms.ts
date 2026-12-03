// Client-safe commercial agreement labels and standard proposal terms.
// The approved legal wording lives in the documents library; this module only
// states which approved documents are incorporated and what the transaction
// schedule controls.

export type CommercialServiceType = 'commercial' | 'church' | 'property_management';
export type PaymentArrangement = 'pay_now' | 'net_15';

export const COMMERCIAL_SERVICE_LABELS: Record<CommercialServiceType, string> = {
  commercial: 'Commercial cleaning',
  church: 'Church / facility cleaning',
  property_management: 'Property management / real estate',
};

export const PAYMENT_ARRANGEMENT_LABELS: Record<PaymentArrangement, string> = {
  pay_now: 'Pay Now for the first invoice',
  net_15: 'Monthly invoicing — Net 15 (subject to approval)',
};

export function serviceCodeFor(serviceType: CommercialServiceType): string {
  if (serviceType === 'church') return 'church-cleaning';
  if (serviceType === 'property_management') return 'property-management';
  return 'commercial-cleaning';
}

export function bundleCodeFor(serviceType: CommercialServiceType): string {
  if (serviceType === 'church') return 'customer.church';
  if (serviceType === 'property_management') return 'customer.property_management';
  return 'customer.commercial';
}

export function standardCommercialTerms(serviceType: CommercialServiceType): string {
  const agreement =
    serviceType === 'church'
      ? 'Church and Facility Cleaning Agreement'
      : serviceType === 'property_management'
        ? 'Property Manager / Real Estate Master Service Agreement'
        : 'Commercial Cleaning Service Agreement';
  return [
    `This proposal incorporates Sparkling Standard's approved Core Cleaning Service Terms, the approved ${agreement}, the Cancellation and Rescheduling Terms, and the Electronic Signature and Records Addendum.`,
    'The facility schedule in this proposal controls the facility, areas, tasks, frequency, service window, price, tax, payment terms and client-specific requirements. A signed facility schedule becomes part of the applicable master agreement.',
    'Commercial savings are applied only as stated in this proposal. At most one discount applies to each eligible service charge, and the largest eligible discount controls. Taxes, travel, unrelated fees and non-service charges are never discounted.',
    'If the access arrangement involves retained keys, fobs, badges or access cards, the approved Commercial Key Custody and Access Authorization is required before access is granted.',
    'Additional work requires a written change authorization. Work not listed in the signed facility schedule is excluded.',
  ].join('\n\n');
}
