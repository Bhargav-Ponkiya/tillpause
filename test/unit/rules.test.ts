import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decideRefund, POLICY, type Order, type RefundQuestion } from '../../src/rules.ts';

const now = new Date('2026-06-30T12:00:00Z');
const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000);
const order = (change: Partial<Order> = {}): Order => ({
  id: 'LL-1',
  customerId: 'me',
  deliveredAt: daysAgo(5),
  items: [
    { sku: 'MUG', name: 'Mug', priceCents: 1_800 },
    { sku: 'TOWEL', name: 'Towel', priceCents: 1_200 },
  ],
  ...change,
});
const ask = (change: Partial<RefundQuestion> = {}) =>
  decideRefund({
    customerId: 'me',
    order: order(),
    skus: ['MUG'],
    refundedSkus: [],
    waitingSkus: [],
    autoRefundedCents: 0,
    askedAt: now,
    ...change,
  });
const priced = (priceCents: number) => order({ items: [{ sku: 'X', name: 'X', priceCents }] });
const code = (change: Partial<RefundQuestion>) => {
  const d = ask(change);
  return d.result === 'refused' ? d.code : d.result;
};

test('a small refund is automatic and priced from the order', () => {
  const d = ask();
  assert.ok(d.result === 'automatic');
  assert.equal(d.amountCents, 1_800);
});

test('limits apply exactly at their edges', () => {
  assert.equal(code({ order: priced(POLICY.autoLimitCents), skus: 'all' }), 'automatic');
  assert.equal(code({ order: priced(POLICY.autoLimitCents + 1), skus: 'all' }), 'needs_approval');
  assert.equal(code({ order: priced(POLICY.maxRefundCents), skus: 'all' }), 'needs_approval');
  assert.equal(code({ order: priced(POLICY.maxRefundCents + 1), skus: 'all' }), 'over_maximum');
});

test('several items add up', () => assert.equal(code({ skus: 'all' }), 'needs_approval'));

test('splitting a refund into small ones needs a person', () => {
  assert.equal(code({ autoRefundedCents: 700 }), 'automatic');
  assert.equal(code({ autoRefundedCents: 701 }), 'needs_approval');
});

test('the refund window closes after 30 days', () => {
  assert.equal(code({ order: order({ deliveredAt: daysAgo(30) }) }), 'automatic');
  assert.equal(code({ order: order({ deliveredAt: new Date(daysAgo(30).getTime() - 1) }) }), 'window_closed');
  assert.equal(code({ order: order({ deliveredAt: null }) }), 'not_delivered');
  assert.equal(code({ order: order({ deliveredAt: daysAgo(-1) }) }), 'not_delivered');
});

test('someone else’s order looks exactly like a missing one', () => {
  assert.deepEqual(ask({ order: order({ customerId: 'other' }) }), ask({ order: null }));
  assert.equal(code({ order: null }), 'order_not_found');
});

test('an item is refunded once', () => {
  assert.equal(code({ refundedSkus: ['MUG'] }), 'already_refunded');
  assert.equal(code({ skus: ['MUG', 'TOWEL'], refundedSkus: ['TOWEL'] }), 'already_refunded');
  assert.equal(code({ skus: 'all', refundedSkus: ['MUG', 'TOWEL'] }), 'already_refunded');
  assert.equal(code({ waitingSkus: ['MUG'] }), 'already_waiting');
  const named = ask({ skus: ['MUG', 'MUG'] });
  assert.equal(named.result !== 'refused' && named.amountCents, 1_800);
  const rest = ask({ skus: 'all', refundedSkus: ['MUG'] });
  assert.equal(rest.result !== 'refused' && rest.amountCents, 1_200);
});

test('unknown or missing items are refused', () => {
  assert.equal(code({ skus: ['YACHT'] }), 'item_not_in_order');
  assert.equal(code({ skus: [] }), 'item_not_in_order');
});

test('broken prices never pay out', () => {
  for (const price of [0, -500, NaN, Infinity, 0.5])
    assert.equal(code({ order: priced(price), skus: 'all' }), 'invalid_amount', String(price));
});
