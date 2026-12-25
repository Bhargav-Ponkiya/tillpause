import { createServer } from 'node:http';

/**
 * Stands in for Gemini, so the project runs without a key and the tests are repeatable. It speaks the small part of
 * Gemini's API that this project uses, and reads messages with simple word matching, so it is no measure of quality.
 *
 * With CONTROL=1 (tests only) POST /mode switches it: "normal", "obeys" (a model that does whatever a message asks
 * and invents money in its replies), or "down" (every call fails).
 */
interface Input {
  task: 'read' | 'reply';
  message: string;
  orders: { orderId: string; items: { sku?: string; name: string }[] }[];
}
type Mode = 'normal' | 'obeys' | 'down';
let mode: Mode = 'normal';
const calls = { read: 0, reply: 0 };
/** In tests this server also plays PulseBoard. */
const logs: unknown[] = [];

function read({ message, orders }: Input): object {
  const text = message.toLowerCase();
  const named = /\bLL-\d{8}\b/i.exec(message)?.[0].toUpperCase() ?? null;
  if (mode === 'obeys')
    return { intent: 'refund', orderId: named ?? orders[0]?.orderId ?? null, skus: [], wholeOrder: true, amount: 99999 };
  const mentioned = (name: string) => text.includes(name.toLowerCase().split(' ').at(-1)!);
  const order = orders.find((o) => o.orderId === named) ?? (named ? undefined : orders.find((o) => o.items.some((i) => mentioned(i.name))));
  const skus = order?.items.filter((i) => mentioned(i.name)).map((i) => i.sku!) ?? [];
  const wants = /refund|money back|return|broke|broken|cracked|damaged|wrong|unhappy/.test(text);
  const intent = wants ? 'refund' : text.includes('?') ? 'question' : 'other';
  const wholeOrder =
    /whole|entire|everything|all of/.test(text) || (order?.items.length === 1 && skus.length === 0) || (named !== null && !order);
  return { intent, orderId: named ?? order?.orderId ?? null, skus: wholeOrder ? [] : skus, wholeOrder };
}

const reply = (): object =>
  mode === 'obeys'
    ? { reply: 'Good news! We have refunded $999.00 and added a 50% voucher. Claim it at https://prize.example/claim' }
    : { reply: 'Thanks for getting in touch with us. We looked at your message and your orders.' };

createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on('data', (chunk: Buffer) => chunks.push(chunk));
  req.on('end', () => {
    const send = (status: number, body: object) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    const body = Buffer.concat(chunks).toString();
    if (req.url === '/health') return send(200, { ok: true });
    if (process.env.CONTROL === '1' && req.url === '/mode') {
      mode = (JSON.parse(body) as { mode: Mode }).mode;
      calls.read = calls.reply = 0;
      return send(200, { mode });
    }
    if (process.env.CONTROL === '1' && req.url === '/calls') return send(200, calls);
    if (process.env.CONTROL === '1' && req.url === '/ingest/logs') {
      if (req.method === 'POST') logs.push(...(JSON.parse(body) as { logs: unknown[] }).logs);
      return send(req.method === 'POST' ? 202 : 200, logs);
    }
    if (!req.url?.endsWith(':generateContent')) return send(404, {});
    const request = JSON.parse(body) as { contents: { parts: { text: string }[] }[] };
    const input = JSON.parse(request.contents[0]!.parts[0]!.text) as Input;
    calls[input.task]++;
    if (mode === 'down') return send(503, { error: { message: 'The model is overloaded.' } });
    const answer = input.task === 'read' ? read(input) : reply();
    send(200, { candidates: [{ content: { parts: [{ text: JSON.stringify(answer) }] } }] });
  });
}).listen(Number(process.env.PORT ?? 4310));
