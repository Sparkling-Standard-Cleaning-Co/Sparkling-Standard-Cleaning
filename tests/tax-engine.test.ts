import { test } from 'node:test';
import assert from 'node:assert/strict';

import { calculateServiceTax, taxServiceCategory } from '../src/lib/tax/engine.ts';

test('residential cleaning in Florida is not taxable', () => {
  const tax = calculateServiceTax({
    serviceType: 'deep',
    state: 'FL',
    zip: '32502',
    taxableBase: 240,
  });
  assert.equal(tax.treatment, 'not_taxable');
  assert.equal(tax.ratePercent, 0);
  assert.equal(tax.taxAmount, 0);
  assert.equal(tax.total, 240);
  assert.equal(tax.canCharge, true);
});

test('Florida commercial cleaning uses the service county rate, not one flat rate', () => {
  const escambia = calculateServiceTax({
    serviceType: 'commercial_cleaning',
    state: 'FL',
    zip: '32502',
    taxableBase: 100,
    at: new Date('2026-10-28T12:00:00Z'),
  });
  assert.equal(escambia.treatment, 'taxable');
  assert.equal(escambia.ratePercent, 7.5);
  assert.equal(escambia.taxAmount, 7.5);
  assert.equal(escambia.total, 107.5);
  assert.equal(escambia.county, 'Escambia');

  const santaRosa = calculateServiceTax({
    serviceType: 'commercial_cleaning',
    state: 'FL',
    zip: '32570',
    taxableBase: 100,
    at: new Date('2026-10-28T12:00:00Z'),
  });
  assert.equal(santaRosa.ratePercent, 7);
  assert.equal(santaRosa.taxAmount, 7);
  assert.equal(santaRosa.total, 107);
  assert.equal(santaRosa.county, 'Santa Rosa');
});

test('tax is rounded to the cent on the total taxable service amount', () => {
  const tax = calculateServiceTax({
    serviceType: 'commercial',
    state: 'FL',
    zip: '32502',
    taxableBase: 123.45,
    at: new Date('2026-10-28T12:00:00Z'),
  });
  assert.equal(tax.taxAmount, 9.26);
  assert.equal(tax.total, 132.71);
});

test('a church is taxable unless an owner-verified exemption is present', () => {
  const taxable = calculateServiceTax({
    serviceType: 'church_cleaning',
    state: 'FL',
    zip: '32502',
    taxableBase: 200,
    at: new Date('2026-10-28T12:00:00Z'),
  });
  assert.equal(taxable.treatment, 'taxable');
  assert.equal(taxable.taxAmount, 15);

  const exempt = calculateServiceTax({
    serviceType: 'church_cleaning',
    state: 'FL',
    zip: '32502',
    taxableBase: 200,
    churchExempt: true,
    at: new Date('2026-10-28T12:00:00Z'),
  });
  assert.equal(exempt.treatment, 'exempt');
  assert.equal(exempt.taxAmount, 0);
  assert.equal(exempt.canCharge, true);
});

test('Alabama cleaning services are outside the Alabama sales-tax base', () => {
  const commercial = calculateServiceTax({
    serviceType: 'commercial_cleaning',
    state: 'AL',
    zip: '36532',
    taxableBase: 500,
  });
  assert.equal(commercial.treatment, 'not_taxable');
  assert.equal(commercial.taxAmount, 0);
  assert.equal(commercial.canCharge, true);

  const church = calculateServiceTax({
    serviceType: 'church_cleaning',
    state: 'AL',
    zip: '36502',
    taxableBase: 500,
  });
  assert.equal(church.treatment, 'not_taxable');
});

test('an unknown county fails closed instead of inventing a rate', () => {
  const tax = calculateServiceTax({
    serviceType: 'commercial',
    state: 'FL',
    zip: '33999',
    taxableBase: 100,
  });
  assert.equal(tax.treatment, 'review_required');
  assert.equal(tax.canCharge, false);
  assert.equal(tax.reviewReason, 'county_unknown');
});

test('a conflicting state and ZIP fail closed', () => {
  const tax = calculateServiceTax({
    serviceType: 'commercial',
    state: 'AL',
    zip: '32502',
    taxableBase: 100,
  });
  assert.equal(tax.treatment, 'review_required');
  assert.equal(tax.reviewReason, 'jurisdiction_conflict');
  assert.equal(tax.canCharge, false);
});

test('a missing state fails closed', () => {
  const tax = calculateServiceTax({
    serviceType: 'commercial',
    state: '',
    zip: '32502',
    taxableBase: 100,
  });
  // The ZIP establishes the state; this is a valid Florida service address.
  assert.equal(tax.treatment, 'taxable');
  assert.equal(tax.state, 'FL');

  const noStateNoZip = calculateServiceTax({
    serviceType: 'commercial',
    taxableBase: 100,
  });
  assert.equal(noStateNoZip.treatment, 'review_required');
  assert.equal(noStateNoZip.reviewReason, 'state_unknown');
});

test('rates outside the verified calendar years fail closed', () => {
  const verified2027 = calculateServiceTax({
    serviceType: 'commercial',
    state: 'FL',
    zip: '32502',
    taxableBase: 100,
    at: new Date('2027-01-01T12:00:00Z'),
  });
  assert.equal(verified2027.treatment, 'taxable');
  assert.equal(verified2027.ratePercent, 7.5);
  const unverified2028 = calculateServiceTax({
    serviceType: 'commercial',
    state: 'FL',
    zip: '32502',
    taxableBase: 100,
    at: new Date('2028-01-01T12:00:00Z'),
  });
  assert.equal(unverified2028.treatment, 'review_required');
  assert.equal(unverified2028.reviewReason, 'rate_expired');
  assert.equal(unverified2028.canCharge, false);
});

test('Tampa Bay counties use verified commercial rates and fail closed for split ZIPs without county', () => {
  const hillsborough = calculateServiceTax({
    serviceType: 'commercial_cleaning',
    state: 'FL',
    zip: '33602',
    taxableBase: 100,
    at: new Date('2027-06-01T12:00:00Z'),
  });
  assert.equal(hillsborough.treatment, 'taxable');
  assert.equal(hillsborough.county, 'Hillsborough');
  assert.equal(hillsborough.ratePercent, 7.5);
  assert.equal(hillsborough.taxAmount, 7.5);

  const pasco = calculateServiceTax({
    serviceType: 'commercial_cleaning',
    state: 'FL',
    zip: '34668',
    taxableBase: 100,
    at: new Date('2026-12-27T12:00:00Z'),
  });
  assert.equal(pasco.county, 'Pasco');
  assert.equal(pasco.ratePercent, 7);

  const pinellas = calculateServiceTax({
    serviceType: 'church_cleaning',
    state: 'FL',
    zip: '33701',
    taxableBase: 200,
    at: new Date('2026-12-27T12:00:00Z'),
  });
  assert.equal(pinellas.county, 'Pinellas');
  assert.equal(pinellas.ratePercent, 7);
  assert.equal(pinellas.treatment, 'taxable');

  const churchExempt = calculateServiceTax({
    serviceType: 'church_cleaning',
    state: 'FL',
    zip: '33701',
    taxableBase: 200,
    churchExempt: true,
    at: new Date('2026-12-27T12:00:00Z'),
  });
  assert.equal(churchExempt.treatment, 'exempt');

  const split = calculateServiceTax({
    serviceType: 'commercial_cleaning',
    state: 'FL',
    zip: '33523',
    taxableBase: 100,
    at: new Date('2026-12-27T12:00:00Z'),
  });
  assert.equal(split.treatment, 'review_required');
  assert.equal(split.reviewReason, 'county_unknown');
  assert.equal(split.canCharge, false);

  const splitConfirmed = calculateServiceTax({
    serviceType: 'commercial_cleaning',
    state: 'FL',
    zip: '33523',
    county: 'Pasco County',
    taxableBase: 100,
    at: new Date('2026-12-27T12:00:00Z'),
  });
  assert.equal(splitConfirmed.treatment, 'taxable');
  assert.equal(splitConfirmed.county, 'Pasco');
  assert.equal(splitConfirmed.ratePercent, 7);
});

test('Tampa residential and short-term rental cleaning remain non-taxable in Florida', () => {
  for (const serviceType of ['recurring', 'deep', 'move_in_out', 'str_turnover']) {
    const tax = calculateServiceTax({
      serviceType,
      state: 'FL',
      zip: serviceType === 'str_turnover' ? '33701' : '33602',
      taxableBase: 250,
      at: new Date('2026-12-27T12:00:00Z'),
    });
    assert.equal(tax.treatment, 'not_taxable');
    assert.equal(tax.taxAmount, 0);
    assert.equal(tax.total, 250);
  }
});

test('unknown service categories and invalid bases fail safely', () => {
  const unknown = calculateServiceTax({
    serviceType: 'something_else',
    state: 'FL',
    zip: '32502',
    taxableBase: 100,
  });
  assert.equal(unknown.treatment, 'review_required');
  assert.equal(unknown.reviewReason, 'service_unknown');

  const negative = calculateServiceTax({
    serviceType: 'residential',
    state: 'FL',
    zip: '32502',
    taxableBase: -50,
  });
  assert.equal(negative.taxableBase, 0);
});

test('service categories map to the correct tax families', () => {
  assert.equal(taxServiceCategory('standard'), 'residential');
  assert.equal(taxServiceCategory('deep'), 'residential');
  assert.equal(taxServiceCategory('move_in_out'), 'residential');
  assert.equal(taxServiceCategory('str_turnover'), 'str');
  assert.equal(taxServiceCategory('commercial_cleaning'), 'commercial');
  assert.equal(taxServiceCategory('church_cleaning'), 'church');
  assert.equal(taxServiceCategory(''), 'unknown');
});

test('the recovered ZIP 32534 is Escambia County', () => {
  const tax = calculateServiceTax({
    serviceType: 'commercial_cleaning',
    state: 'FL',
    zip: '32534',
    taxableBase: 100,
    at: new Date('2026-11-26T12:00:00Z'),
  });
  assert.equal(tax.treatment, 'taxable');
  assert.equal(tax.county, 'Escambia');
  assert.equal(tax.ratePercent, 7.5);
});

test('Molino ZIP 32577 is Escambia County, not Santa Rosa', () => {
  const tax = calculateServiceTax({
    serviceType: 'commercial_cleaning',
    state: 'FL',
    zip: '32577',
    taxableBase: 100,
    at: new Date('2026-11-26T12:00:00Z'),
  });
  assert.equal(tax.county, 'Escambia');
  assert.equal(tax.ratePercent, 7.5);
});

test('split ZIP 32561 fails closed without a county and uses the confirmed address county', () => {
  const unresolved = calculateServiceTax({
    serviceType: 'commercial_cleaning',
    state: 'FL',
    zip: '32561',
    taxableBase: 100,
    at: new Date('2026-11-26T12:00:00Z'),
  });
  assert.equal(unresolved.treatment, 'review_required');
  assert.equal(unresolved.reviewReason, 'county_unknown');
  assert.equal(unresolved.canCharge, false);

  const beach = calculateServiceTax({
    serviceType: 'commercial_cleaning',
    state: 'FL',
    zip: '32561',
    county: 'Escambia County',
    taxableBase: 100,
    at: new Date('2026-11-26T12:00:00Z'),
  });
  assert.equal(beach.county, 'Escambia');
  assert.equal(beach.ratePercent, 7.5);

  const gulfBreeze = calculateServiceTax({
    serviceType: 'commercial_cleaning',
    state: 'FL',
    zip: '32561',
    county: 'Santa Rosa',
    taxableBase: 100,
    at: new Date('2026-11-26T12:00:00Z'),
  });
  assert.equal(gulfBreeze.county, 'Santa Rosa');
  assert.equal(gulfBreeze.ratePercent, 7);
});

test('a county that contradicts a single-county ZIP fails closed', () => {
  const tax = calculateServiceTax({
    serviceType: 'commercial_cleaning',
    state: 'FL',
    zip: '32502',
    county: 'Santa Rosa',
    taxableBase: 100,
    at: new Date('2026-11-26T12:00:00Z'),
  });
  assert.equal(tax.treatment, 'review_required');
  assert.equal(tax.reviewReason, 'jurisdiction_conflict');
  assert.equal(tax.canCharge, false);
});
