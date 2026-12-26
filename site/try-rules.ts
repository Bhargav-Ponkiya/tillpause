import { decideRefund, money, POLICY, type OrderItem, type RefundQuestion } from '../src/rules.ts';
import { byId, el } from './dom.ts';

const ITEMS: OrderItem[] = [
  { sku: 'MUG-BLUE', name: 'Blue mug', priceCents: 1_800 },
  { sku: 'TOWEL-LINEN', name: 'Linen tea towel', priceCents: 1_200 },
  { sku: 'COAT-WOOL', name: 'Wool coat', priceCents: 14_000 },
  { sku: 'DESK-OAK', name: 'Oak desk', priceCents: 42_000 },
];
const TITLES = { automatic: 'Refunded right away', needs_approval: 'A person must approve', refused: 'Refused' };

/** Runs the service's own rules on what the visitor chose. Nothing is sent anywhere. */
export function startRules(): void {
  const input = (id: string): HTMLInputElement => byId<HTMLInputElement>(id);
  byId('items').append(
    ...ITEMS.map((item) =>
      el(
        'label',
        { className: 'tick' },
        el('input', { type: 'checkbox', name: 'item', value: item.sku, id: `item-${item.sku}`, checked: item.sku === 'MUG-BLUE' }),
        el('span', { textContent: item.name }),
        el('span', { className: 'price', textContent: money(item.priceCents) }),
      ),
    ),
  );
  input('auto').value = String(POLICY.autoLimitCents / 100);
  input('max').value = String(POLICY.maxRefundCents / 100);
  input('window').value = String(POLICY.windowDays);

  const update = (): void => {
    const number = (id: string): number => Math.min(10_000, Math.max(0, input(id).valueAsNumber || 0));
    const skus = ITEMS.map((i) => i.sku).filter((sku) => input(`item-${sku}`).checked);
    const days = input('days').valueAsNumber;
    const askedAt = new Date();
    byId('days-out').textContent = days < 0 ? 'not yet' : days === 0 ? 'today' : `${days} ${days === 1 ? 'day' : 'days'} ago`;
    byId('earlier-out').textContent = `$${input('earlier').value}`;

    const question: RefundQuestion = {
      customerId: 'you',
      order: {
        id: 'demo',
        customerId: input('stranger').checked ? 'someone else' : 'you',
        deliveredAt: days < 0 ? null : new Date(askedAt.getTime() - days * 86_400_000),
        items: ITEMS,
      },
      skus,
      refundedSkus: input('again').checked ? skus.slice(0, 1) : [],
      waitingSkus: [],
      autoRefundedCents: number('earlier') * 100,
      askedAt,
    };
    const decision = decideRefund(question, {
      autoLimitCents: Math.round(number('auto') * 100),
      maxRefundCents: Math.round(number('max') * 100),
      windowDays: number('window'),
    });
    const verdict = byId('verdict');
    verdict.dataset.result = decision.result;
    verdict.replaceChildren(el('strong', { textContent: TITLES[decision.result] }), el('p', { textContent: decision.why }));
  };
  byId('rules-form').addEventListener('input', update);
  byId('rules-form').addEventListener('submit', (event) => event.preventDefault());
  update();
}
