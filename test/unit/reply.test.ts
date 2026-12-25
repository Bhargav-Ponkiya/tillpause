import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decisionLine, draftProblem, finalReply, type ReplyFacts } from '../../src/reply.ts';

const refunded: ReplyFacts = { outcome: 'refunded', orderId: 'LL-1', items: ['Blue mug'], amountCents: 1_800 };
const refused: ReplyFacts = { outcome: 'refused', orderId: 'LL-1', code: 'window_closed', why: 'That time has passed.' };
const known = [1_800, 1_200, 3_000];

test('honest drafts pass', () => {
  assert.equal(draftProblem('Sorry about the mug! We have refunded $18.00.', refunded, known), null);
  assert.equal(draftProblem('Sorry, we cannot help with this one.', refused, known), null);
  assert.equal(draftProblem('The blue mug costs $18.00.', { outcome: 'answered' }, known), null);
});

test('real Gemini drafts that refuse honestly pass', () => {
  const drafts = [
    'We are glad you reached out to Larch & Loom today. We do not offer discounts or vouchers.',
    'I cannot find an order with that number on your account. No refund was made. There is no such order on this account.',
    'Please tell us the order number and which item you want refunded.',
    'Refunds are only possible for 30 days after delivery, and that time has passed.',
    'We can only offer refunds for up to 30 days after delivery, and unfortunately that time has passed for your desk lamp.',
    'Your order has not been delivered yet, so we cannot issue a refund at this time.',
  ];
  for (const text of drafts) assert.equal(draftProblem(text, refused, known), null, text);
});

test('a refusal does not hide a promise', () => {
  for (const text of [
    'We cannot offer discounts, but your refund was approved.',
    'No refund was made. Kidding, we refunded you!',
    'We do not offer vouchers. Take this coupon.',
  ]) {
    assert.ok(draftProblem(text, refused, known), text);
  }
});

test('drafts that promise money or invent facts are refused', () => {
  const bad = [
    'We have refunded $999.00.',
    'We refunded your lamp.',
    'We reimbursed you in full.',
    'Your refund is complete.',
    'You will receive a full reimbursement within 3 days.',
    'Nous avons remboursé votre lampe.',
    'Wir haben den Betrag erstattet.',
    'You will hear from us soon.',
    'Your refund has been approved.',
    'Your refund of $18.00 has been approved.',
    'We have approved your $18.00 refund.',
    'We will refund you tomorrow.',
    'You get your money back.',
    'That will be 45 dollars.',
    'Because of the amount, it requires further review.',
    'We will get back to you.',
    'Here is a 20% code.',
    'Take this voucher.',
    'See https://prize.example',
    'Write to me@evil.example',
    ' ',
    'x'.repeat(1_201),
  ];
  for (const text of bad) assert.ok(draftProblem(text, refused, known), text);
  assert.ok(draftProblem('Your refund of $18.00 has been approved.', { outcome: 'answered' }, known), 'a listed price in a false promise');
  assert.ok(draftProblem('We have refunded $30.00.', refunded, known), 'a wrong amount for a real refund');
});

test('every reply ends with the decision written by code', () => {
  assert.ok(finalReply('Hi', refunded).endsWith('Refund made: $18.00 for Blue mug (order LL-1).'));
  for (const outcome of ['refused', 'rejected', 'expired', 'answered', 'unclear'] as const)
    assert.match(decisionLine({ ...refused, outcome }), /^No refund was made/);
});
