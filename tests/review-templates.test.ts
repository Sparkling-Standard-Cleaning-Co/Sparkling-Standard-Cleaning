import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildReviewRequestEmail,
  normalizeReviewTemplateKey,
  reviewTemplateOptions,
} from '../src/lib/reviews/email.ts';

const BASE = {
  customerName: 'Synthetic Customer',
  branchName: 'Pensacola',
  reviewUrl: 'https://g.page/r/test/review',
};

test('manual review invitations support approved neutral templates with the official review link', () => {
  assert.deepEqual(reviewTemplateOptions().map((option) => option.key), ['standard', 'concise', 'followup']);
  const standard = buildReviewRequestEmail(BASE);
  const concise = buildReviewRequestEmail({ ...BASE, templateKey: 'concise' });
  const followup = buildReviewRequestEmail({ ...BASE, templateKey: 'followup' });
  assert.equal(standard.templateKey, 'standard');
  assert.equal(concise.templateKey, 'concise');
  assert.equal(followup.templateKey, 'followup');
  assert.notEqual(standard.subject, concise.subject);
  assert.notEqual(standard.subject, followup.subject);
  assert.notEqual(standard.html, concise.html);
  for (const email of [standard, concise, followup]) {
    assert.match(email.html, /https:\/\/g\.page\/r\/test\/review/);
    assert.match(email.text, /There is no obligation/);
    assert.match(email.text, /honest feedback/);
    assert.doesNotMatch(`${email.subject} ${email.text}`, /five-star|positive review|discount|incentive|cash|gift/i);
    assert.match(email.html, /Synthetic Customer/);
    assert.match(email.html, /Sparkling Standard Pensacola/);
  }
});

test('unknown template keys fail closed to the standard approved wording', () => {
  assert.equal(normalizeReviewTemplateKey('concise'), 'concise');
  assert.equal(normalizeReviewTemplateKey('  FOLLOWUP '), 'followup');
  assert.equal(normalizeReviewTemplateKey('unapproved-custom'), 'standard');
  assert.equal(normalizeReviewTemplateKey(null), 'standard');
  assert.equal(buildReviewRequestEmail({ ...BASE, templateKey: 'unapproved-custom' }).templateKey, 'standard');
});
