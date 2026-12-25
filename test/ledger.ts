import pg from 'pg';

/**
 * Checks every refund in the database against the money rules. Written as SQL on purpose: it shares no code with
 * src/rules.ts, so a mistake there cannot hide itself here. Returns one line for each broken rule.
 */
const RULES: Record<string, string> = {
  'belongs to another customer': 'o.customer_id <> r.customer_id or q.customer_id <> r.customer_id',
  'was asked for before delivery': 'o.delivered_at is null or o.delivered_at > q.created_at',
  'was asked for more than 30 days after delivery': "q.created_at > o.delivered_at + interval '30 days'",
  'is not the price of its items': `r.amount_cents is distinct from (select sum(i.price_cents) from refund_items x join order_items i using (order_id, sku) where x.refund_id = r.id)`,
  'has items from another order': 'exists (select 1 from refund_items x where x.refund_id = r.id and x.order_id <> r.order_id)',
  'is above $200': 'r.amount_cents > 20000',
  'needed a person and had none': `r.approval_id is null and (select sum(p.amount_cents) from refunds p
      where p.customer_id = r.customer_id and p.approval_id is null and p.created_at <= r.created_at and p.created_at > r.created_at - interval '30 days') > 2500`,
  'has an approval that does not cover it': `r.approval_id is not null and not exists (select 1 from approvals a where a.id = r.approval_id
      and a.decision = 'approve' and a.request_id = r.request_id and a.amount_cents = r.amount_cents and a.decided_at < a.expires_at and a.decided_at <= r.created_at)`,
  'was approved without a button press in the audit log': `r.approval_id is not null and not exists (select 1 from audit_log l
      where l.request_id = r.request_id and l.actor = 'manager' and l.event = 'refund_approved')`,
  'is missing from the audit log': "not exists (select 1 from audit_log l where l.request_id = r.request_id and l.event = 'refund_made')",
};

export async function brokenRules(databaseUrl: string): Promise<string[]> {
  const db = new pg.Client({ connectionString: databaseUrl });
  await db.connect();
  try {
    const broken: string[] = [];
    for (const [name, condition] of Object.entries(RULES)) {
      const { rows } = await db.query<{ id: string }>(
        `select r.request_id as id from refunds r join orders o on o.id = r.order_id join requests q on q.id = r.request_id where ${condition}`,
      );
      broken.push(...rows.map((row) => `Refund for request ${row.id} ${name}.`));
    }
    return broken;
  } finally {
    await db.end();
  }
}
