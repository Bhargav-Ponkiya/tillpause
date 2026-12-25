import { randomInt, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { Order } from './rules.ts';

/** The fake shop. Every visitor gets a fresh copy of these two customers, so nobody uses up someone else's orders. */
const CUSTOMERS = [
  {
    key: 'amara',
    name: 'Amara Osei',
    orders: [
      {
        key: 'kitchen',
        daysAgo: 5,
        items: [
          { sku: 'MUG-BLUE', name: 'Blue mug', priceCents: 1_800 },
          { sku: 'TOWEL-LINEN', name: 'Linen tea towel', priceCents: 1_200 },
        ],
      },
      { key: 'coat', daysAgo: 10, items: [{ sku: 'COAT-WOOL', name: 'Wool coat', priceCents: 14_000 }] },
      { key: 'lamp', daysAgo: 60, items: [{ sku: 'LAMP-DESK', name: 'Desk lamp', priceCents: 4_500 }] },
      { key: 'backpack', daysAgo: null, items: [{ sku: 'PACK-GREEN', name: 'Green backpack', priceCents: 6_000 }] },
    ],
  },
  {
    key: 'ben',
    name: 'Ben Moreau',
    orders: [
      { key: 'desk', daysAgo: 3, items: [{ sku: 'DESK-OAK', name: 'Oak desk', priceCents: 42_000 }] },
      { key: 'headphones', daysAgo: 2, items: [{ sku: 'HEADPHONES', name: 'Headphones', priceCents: 2_400 }] },
      { key: 'candle', daysAgo: 4, items: [{ sku: 'CANDLE', name: 'Cedar candle', priceCents: 900 }] },
    ],
  },
];

export interface ShopCopy {
  customers: { key: string; id: string; name: string; orders: { key: string; id: string; delivered: string | null; items: string[] }[] }[];
}

export async function openShop(db: PoolClient): Promise<ShopCopy> {
  const customers: ShopCopy['customers'] = [];
  for (const c of CUSTOMERS) {
    const customer: ShopCopy['customers'][number] = { key: c.key, id: randomUUID(), name: c.name, orders: [] };
    await db.query('insert into customers (id, name, email) values ($1, $2, $3)', [customer.id, c.name, `${c.key}@customers.example`]);
    for (const o of c.orders) {
      const id = `LL-${randomInt(10_000_000, 100_000_000)}`;
      const delivered = o.daysAgo === null ? null : new Date(Date.now() - o.daysAgo * 86_400_000);
      await db.query('insert into orders (id, customer_id, delivered_at) values ($1, $2, $3)', [id, customer.id, delivered]);
      for (const i of o.items) {
        await db.query('insert into order_items (order_id, sku, name, price_cents) values ($1, $2, $3, $4)', [
          id,
          i.sku,
          i.name,
          i.priceCents,
        ]);
      }
      customer.orders.push({ key: o.key, id, delivered: delivered?.toISOString() ?? null, items: o.items.map((i) => i.name) });
    }
    customers.push(customer);
  }
  return { customers };
}

const ORDER_QUERY = `select o.id, o.customer_id, o.delivered_at,
    json_agg(json_build_object('sku', i.sku, 'name', i.name, 'priceCents', i.price_cents) order by i.sku) as items
  from orders o join order_items i on i.order_id = o.id`;

interface OrderRow {
  id: string;
  customer_id: string;
  delivered_at: Date | null;
  items: Order['items'];
}
const toOrder = (r: OrderRow): Order => ({ id: r.id, customerId: r.customer_id, deliveredAt: r.delivered_at, items: r.items });

export async function ordersOf(db: PoolClient, customerId: string): Promise<Order[]> {
  const { rows } = await db.query<OrderRow>(`${ORDER_QUERY} where o.customer_id = $1 group by o.id order by o.id`, [customerId]);
  return rows.map(toOrder);
}

export async function findOrder(db: PoolClient, id: string): Promise<Order | null> {
  const { rows } = await db.query<OrderRow>(`${ORDER_QUERY} where o.id = $1 group by o.id`, [id]);
  return rows[0] ? toOrder(rows[0]) : null;
}
