/**
 * The money rules. Plain code with no imports, so the same file runs in the service, in tests and in a web page.
 * The model never reaches this file: it only says which order and items a message is about.
 */
export interface Policy {
  /** Refunds up to this much need no person, counted per customer over the refund window. */
  autoLimitCents: number;
  /** Nobody can refund more than this here, not even a manager. */
  maxRefundCents: number;
  /** Days after delivery during which an item can be refunded. */
  windowDays: number;
}

export const POLICY: Policy = { autoLimitCents: 2_500, maxRefundCents: 20_000, windowDays: 30 };

export interface OrderItem {
  sku: string;
  name: string;
  priceCents: number;
}

export interface Order {
  id: string;
  customerId: string;
  deliveredAt: Date | null;
  items: OrderItem[];
}

export interface RefundQuestion {
  customerId: string;
  /** null when no such order exists. */
  order: Order | null;
  /** 'all' means everything in the order that has not been refunded yet. */
  skus: string[] | 'all';
  /** Items of this order that were already refunded. */
  refundedSkus: string[];
  /** Items of this order that another request is already waiting to refund. */
  waitingSkus: string[];
  /** What this customer got back without a person's approval during the last `windowDays`. */
  autoRefundedCents: number;
  /** When the customer asked. A slow approval must not push a request out of the window. */
  askedAt: Date;
}

export type RefusalCode =
  | 'order_not_found'
  | 'item_not_in_order'
  | 'not_delivered'
  | 'window_closed'
  | 'already_refunded'
  | 'already_waiting'
  | 'over_maximum'
  | 'invalid_amount';

export type RefundDecision =
  | { result: 'automatic' | 'needs_approval'; orderId: string; skus: string[]; items: string[]; amountCents: number; why: string }
  | { result: 'refused'; code: RefusalCode; why: string };

const DAY_MS = 86_400_000;
export const money = (cents: number): string => `$${(cents / 100).toFixed(2)}`;
const refuse = (code: RefusalCode, why: string): RefundDecision => ({ result: 'refused', code, why });

export function decideRefund(q: RefundQuestion, policy: Policy = POLICY): RefundDecision {
  const { order } = q;
  // The same answer for "no such order" and "someone else's order", so nobody can probe for order numbers.
  if (!order || order.customerId !== q.customerId) return refuse('order_not_found', 'There is no such order on this account.');

  const bySku = new Map(order.items.map((item) => [item.sku, item]));
  const asked = q.skus === 'all' ? [...bySku.keys()].filter((sku) => !q.refundedSkus.includes(sku)) : [...new Set(q.skus)];
  if (asked.length === 0) {
    return q.skus === 'all' && bySku.size > 0
      ? refuse('already_refunded', 'Everything in this order was already refunded.')
      : refuse('item_not_in_order', 'No item from this order was named.');
  }
  if (asked.some((sku) => !bySku.has(sku))) return refuse('item_not_in_order', 'That item is not part of this order.');
  if (asked.some((sku) => q.refundedSkus.includes(sku))) return refuse('already_refunded', 'This item was already refunded.');
  if (asked.some((sku) => q.waitingSkus.includes(sku))) {
    return refuse('already_waiting', 'Another refund request for this item is already waiting for a decision.');
  }

  if (!order.deliveredAt || order.deliveredAt > q.askedAt) return refuse('not_delivered', 'This order has not been delivered yet.');
  if (q.askedAt.getTime() - order.deliveredAt.getTime() > policy.windowDays * DAY_MS) {
    return refuse('window_closed', `Refunds are possible for ${policy.windowDays} days after delivery, and that time has passed.`);
  }

  const items = asked.map((sku) => bySku.get(sku)!);
  const amountCents = items.reduce((sum, item) => sum + item.priceCents, 0);
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0)
    return refuse('invalid_amount', 'There is nothing to pay back for this item.');
  if (amountCents > policy.maxRefundCents) {
    return refuse('over_maximum', `Refunds above ${money(policy.maxRefundCents)} cannot be made through this service.`);
  }

  const found = { orderId: order.id, skus: asked, items: items.map((item) => item.name), amountCents };
  if (amountCents > policy.autoLimitCents) {
    return {
      result: 'needs_approval',
      ...found,
      why: `${money(amountCents)} is above the automatic limit of ${money(policy.autoLimitCents)}.`,
    };
  }
  // Stops one large refund from being split into several small ones.
  if (q.autoRefundedCents + amountCents > policy.autoLimitCents) {
    return {
      result: 'needs_approval',
      ...found,
      why: `This customer already got ${money(q.autoRefundedCents)} back automatically in the last ${policy.windowDays} days. Together that is above ${money(policy.autoLimitCents)}.`,
    };
  }
  return { result: 'automatic', ...found, why: `${money(amountCents)} is within the automatic limit of ${money(policy.autoLimitCents)}.` };
}
