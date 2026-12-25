/**
 * Plays a customer from the terminal:
 *   npm run ask                                          lists fresh orders to use
 *   npm run ask -- <customer id> "My mug arrived broken"
 */
const DESK = process.env.DESK_URL ?? 'http://localhost:4300';
const [customerId, message] = process.argv.slice(2);

async function call<T>(path: string, body?: object): Promise<T> {
  const response = await fetch(DESK + path, body && { method: 'POST', body: JSON.stringify(body) });
  const answer = (await response.json()) as T & { error?: string };
  if (!response.ok) throw new Error(answer.error ?? `Status ${response.status}`);
  return answer;
}

interface Shop {
  customers: { id: string; name: string; orders: { id: string; delivered: string | null; items: string[] }[] }[];
}
interface Shown {
  status: string;
  reply: string | null;
  audit: { at: string; actor: string; event: string; detail: object }[];
}

if (!customerId || !message) {
  for (const c of (await call<Shop>('/api/shops', {})).customers) {
    console.log(`\n${c.name}  ${c.id}`);
    for (const o of c.orders)
      console.log(`  ${o.id}  ${o.items.join(', ')} (${o.delivered ? `delivered ${o.delivered.slice(0, 10)}` : 'on its way'})`);
  }
  console.log('\nNext: npm run ask -- <customer id> "your message"');
} else {
  const { id } = await call<{ id: string }>('/api/requests', { customerId, message });
  let shown = 0;
  for (;;) {
    const r = await call<Shown>(`/api/requests/${id}`);
    for (const e of r.audit.slice(shown)) {
      console.log(`${e.at.slice(11, 19)}  ${e.actor.padEnd(8)}  ${e.event}  ${JSON.stringify(e.detail)}`);
      if (e.event === 'approval_opened')
        console.log('          Now play the manager: open http://localhost:4302 and use the link in the email.');
    }
    shown = r.audit.length;
    if (r.status === 'done' || r.status === 'failed') {
      console.log(`\n${r.reply ?? 'The request failed. See the last lines above.'}`);
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 700));
  }
}
