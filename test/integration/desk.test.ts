import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, test } from 'node:test';
import pg from 'pg';
import type { Config } from '../../src/config.ts';
import { Db } from '../../src/db.ts';
import { Desk, type Next } from '../../src/desk.ts';
import { createApp } from '../../src/server.ts';
import { brokenRules } from '../ledger.ts';
import { DATABASE_URL } from '../stack/stack.ts';

/** The service and a real database. A small server plays both the model and n8n, and the tests call the steps themselves. */
const databaseUrl = process.env.TEST_DATABASE_URL ?? DATABASE_URL;
const db = new Db(databaseUrl);
const sql = new pg.Pool({ connectionString: databaseUrl });
let outside: Server;
let app: Server;
let desk: Desk;
let config: Config;
let url: string;

let modelAnswer: () => object | null;
let workflowStatus = 200;
let woken: string[] = [];

const listen = (server: Server) =>
  new Promise<string>((done) => server.listen(0, '127.0.0.1', () => done(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));

before(async () => {
  outside = createServer((req, res) => {
    req.resume().on('end', () => {
      if (!req.url!.includes('generateContent')) {
        if (workflowStatus === 200) woken.push(req.url!);
        return void res.writeHead(workflowStatus).end();
      }
      const answer = modelAnswer();
      if (!answer) return void res.writeHead(503).end();
      res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(answer) }] } }] }));
    });
  });
  const outsideUrl = await listen(outside);
  config = {
    port: 0,
    databaseUrl,
    publicUrl: 'http://desk.test',
    workflowUrl: `${outsideUrl}/webhook/start`,
    stepKey: 'step',
    linkKey: 'link',
    approvalMinutes: 60,
    managerEmail: 'm@shop.example',
    model: { provider: 'stand-in', baseUrl: outsideUrl, name: 'm', apiKey: '', dailyLimit: 100_000 },
    country: null,
    pulseboard: null,
  };
  await db.migrate();
  desk = new Desk(db, config);
  app = createApp(desk, config);
  url = await listen(app);
});
after(async () => {
  assert.deepEqual(await brokenRules(databaseUrl), []);
  app.close();
  outside.close();
  await sql.end();
  await db.close();
});
beforeEach(() => {
  modelAnswer = () => ({ reply: 'Thank you.' });
  workflowStatus = 200;
  woken = [];
});

const shop = async () => {
  const { customers } = await desk.openShop();
  const [amara, ben] = customers;
  const order = (key: string) => customers.flatMap((c) => c.orders).find((o) => o.key === key)!.id;
  return { amara: amara!.id, ben: ben!.id, order };
};
let run = 0;
/** Brings a request to the point where the rules were checked. */
async function checked(
  customer: string,
  orderId: string | null,
  skus: string[] = [],
  d = desk,
): Promise<{ id: string; next: Next['next'] }> {
  const id = await d.submit(customer, 'Please help');
  modelAnswer = () => ({ intent: 'refund', orderId, skus, wholeOrder: skus.length === 0 });
  await d.read(id, `run-${++run}-${Date.now()}`);
  modelAnswer = () => ({ reply: 'Thank you.' });
  return { id, next: (await d.check(id)).next };
}
async function waiting(customer: string, orderId: string, skus: string[] = [], d = desk): Promise<{ id: string; token: string }> {
  const { id, next } = await checked(customer, orderId, skus, d);
  assert.equal(next, 'approval');
  const mail = (await d.prepareApproval(id, `${new URL(config.workflowUrl).origin}/webhook-waiting/${id}`)) as { link: string };
  return { id, token: mail.link.split('/approve/')[1]! };
}
const refunds = async (id: string) =>
  (await sql.query<{ amount_cents: number }>('select amount_cents from refunds where request_id = $1', [id])).rows.map(
    (r) => r.amount_cents,
  );
const shown = async (id: string) =>
  (await desk.show(id)) as { status: string; outcome: string; reply: string; audit: { event: string; detail: Record<string, unknown> }[] };
const everything = async () =>
  (
    await sql.query<{
      all: string;
    }>(`select md5(concat((select json_agg(r order by id) from requests r), (select json_agg(a order by id) from approvals a),
    (select json_agg(f order by id) from refunds f), (select count(*) from audit_log))) as all`)
  ).rows[0]!.all;

test('a small refund is made once, even when every step runs twice at the same time', async () => {
  const s = await shop();
  const { id, next } = await checked(s.amara, s.order('kitchen'), ['MUG-BLUE']);
  assert.equal(next, 'refund');
  await Promise.all([desk.refund(id), desk.refund(id), desk.refund(id)]);
  assert.deepEqual(await refunds(id), [1_800]);
  const [first, second] = [await desk.writeReply(id), await desk.writeReply(id)];
  assert.deepEqual(first, second);
  assert.match(first.text, /Refund made: \$18\.00 for Blue mug/);
  await Promise.all([desk.close(id), desk.close(id)]);
  assert.equal((await shown(id)).status, 'done');
});

test('two requests for the same item at the same time pay once', async () => {
  const s = await shop();
  const both = await Promise.all(
    [1, 2].map(async () => {
      const id = await desk.submit(s.ben, 'Refund');
      return id;
    }),
  );
  modelAnswer = () => ({ intent: 'refund', orderId: s.order('candle'), skus: [], wholeOrder: true });
  for (const id of both) await desk.read(id, `run-${++run}`);
  for (const id of both) assert.equal((await desk.check(id)).next, 'refund');
  await Promise.all(both.map((id) => desk.refund(id)));
  assert.equal((await Promise.all(both.map(refunds))).flat().length, 1);
  assert.deepEqual((await Promise.all(both.map(async (id) => (await shown(id)).outcome))).sort(), ['refunded', 'refused']);
});

test('two small refunds at the same time cannot slip under the automatic limit together', async () => {
  const s = await shop();
  const candle = await checked(s.ben, s.order('candle'));
  const headphones = await checked(s.ben, s.order('headphones'));
  assert.deepEqual([candle.next, headphones.next], ['refund', 'refund']);
  const next = await Promise.all([desk.refund(candle.id), desk.refund(headphones.id)]);
  assert.deepEqual(next.map((n) => n.next).sort(), ['approval', 'reply']);
});

test('no refund without an approval, whatever the workflow calls', async () => {
  const s = await shop();
  const { id, token } = await waiting(s.amara, s.order('coat'));
  await assert.rejects(desk.refund(id), /not approved/);
  assert.equal((await desk.readDecision(id)).next, 'wait');
  assert.equal(await desk.press(token, 'reject'), 'recorded');
  await assert.rejects(desk.refund(id), /not approved/);
  assert.equal((await desk.readDecision(id)).next, 'reply');
  assert.equal((await shown(id)).outcome, 'rejected');
  assert.deepEqual(await refunds(id), []);
});

test('opening the link any number of times changes nothing', async () => {
  const s = await shop();
  const { token } = await waiting(s.amara, s.order('coat'));
  const start = await everything();
  for (const method of ['GET', 'HEAD', 'GET']) {
    const page = await fetch(`${url}/approve/${token}`, { method });
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-security-policy')!, /default-src 'none'/);
    if (method === 'GET') assert.match(await page.text(), /\$140\.00[\s\S]*Approve refund/);
  }
  assert.equal((await fetch(`${url}/approve/${token}?decision=approve`)).status, 200);
  assert.equal(await everything(), start);
});

test('a link works once, also when two people press at the same time', async () => {
  const s = await shop();
  const { id, token } = await waiting(s.amara, s.order('coat'));
  const results = await Promise.all([desk.press(token, 'approve'), desk.press(token, 'reject'), desk.press(token, 'approve')]);
  assert.deepEqual(results.sort(), ['recorded', 'used', 'used']);
  assert.equal((await fetch(`${url}/approve/${token}`)).status, 409);
  assert.equal((await shown(id)).audit.filter((e) => e.event === 'button_refused').length, 2);
});

test('altered and expired links are refused', async () => {
  const s = await shop();
  const { id, token } = await waiting(s.amara, s.order('coat'));
  const altered = `${token.slice(0, 20)}${token[20] === 'A' ? 'B' : 'A'}${token.slice(21)}`;
  const press = (t: string) => fetch(`${url}/approve/${t}`, { method: 'POST', body: new URLSearchParams({ decision: 'approve' }) });
  assert.equal((await press(altered)).status, 403);
  assert.equal((await fetch(`${url}/approve/${altered}`)).status, 403);
  await sql.query("update approvals set expires_at = now() - interval '1 second' where request_id = $1", [id]);
  assert.equal((await fetch(`${url}/approve/${token}`)).status, 410);
  assert.equal((await press(token)).status, 410);
  assert.equal((await desk.readDecision(id)).next, 'reply');
  assert.equal((await shown(id)).outcome, 'expired');
  assert.equal((await press(token)).status, 410);
  assert.deepEqual(await refunds(id), []);
});

test('the buttons do not work from another site or without a choice', async () => {
  const s = await shop();
  const { id, token } = await waiting(s.amara, s.order('coat'));
  const press = (headers: Record<string, string>, body = 'decision=approve') =>
    fetch(`${url}/approve/${token}`, { method: 'POST', headers, body });
  assert.equal((await press({ origin: 'https://evil.example' })).status, 403);
  assert.equal((await press({ 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await press({}, 'decision=maybe')).status, 400);
  assert.equal((await press({}, 'x'.repeat(20_000))).status, 413);
  assert.equal((await desk.readDecision(id)).next, 'wait');
  assert.equal((await press({ origin: 'http://desk.test', 'sec-fetch-site': 'same-origin' })).status, 200);
});

test('an approved refund is checked again, and refused if the order changed meanwhile', async () => {
  const s = await shop();
  const { id, token } = await waiting(s.amara, s.order('kitchen'));
  assert.equal((await checked(s.amara, s.order('kitchen'), ['MUG-BLUE'])).next, 'reply', 'the same item is already waiting');
  await desk.press(token, 'approve');
  await sql.query("update order_items set price_cents = 1300 where order_id = $1 and sku = 'TOWEL-LINEN'", [s.order('kitchen')]);
  await desk.refund(id);
  assert.equal((await shown(id)).outcome, 'refused');
  assert.deepEqual(await refunds(id), []);
});

test('an approval pays exactly what was approved', async () => {
  const s = await shop();
  const { id, token } = await waiting(s.amara, s.order('coat'));
  await desk.press(token, 'approve');
  assert.equal((await desk.readDecision(id)).next, 'refund');
  await desk.refund(id);
  assert.deepEqual(await refunds(id), [14_000]);
});

test('a decision made while n8n is down is delivered later', async () => {
  const s = await shop();
  const { id, token } = await waiting(s.amara, s.order('coat'));
  workflowStatus = 503;
  await desk.press(token, 'approve');
  await desk.wakeRuns();
  const mine = () => woken.filter((path) => path.includes(id)).length;
  assert.equal(mine(), 0);
  workflowStatus = 200;
  await desk.wakeRuns();
  await desk.wakeRuns();
  assert.equal(mine(), 1);
});

test('two large requests for the same item at the same time open one approval, and approving it pays', async () => {
  const s = await shop();
  const ids = [await desk.submit(s.amara, 'Refund'), await desk.submit(s.amara, 'Refund')];
  modelAnswer = () => ({ intent: 'refund', orderId: s.order('coat'), skus: [], wholeOrder: true });
  for (const id of ids) await desk.read(id, `run-${++run}`);
  const next = await Promise.all(ids.map((id) => desk.check(id)));
  assert.deepEqual(next.map((n) => n.next).sort(), ['approval', 'reply']);
  const id = ids[next.findIndex((n) => n.next === 'approval')]!;
  const { link } = (await desk.prepareApproval(id, config.workflowUrl)) as { link: string };
  assert.equal(await desk.press(link.split('/approve/')[1]!, 'approve'), 'recorded');
  await desk.refund(id);
  assert.deepEqual(await refunds(id), [14_000]);
});

test('a slow approval does not push a request out of the refund window', async () => {
  const s = await shop();
  const { id, token } = await waiting(s.amara, s.order('coat'));
  await sql.query("update orders set delivered_at = now() - interval '31 days' where id = $1", [s.order('coat')]);
  await sql.query("update requests set created_at = now() - interval '2 days' where id = $1", [id]);
  await desk.press(token, 'approve');
  await desk.refund(id);
  assert.deepEqual(await refunds(id), [14_000]);
});

test('a second run for the same request is turned away and changes nothing', async () => {
  const s = await shop();
  const { id, token } = await waiting(s.amara, s.order('coat'));
  await assert.rejects(desk.read(id, 'another run'), /Another run/);
  assert.equal((await shown(id)).status, 'waiting');
  await desk.press(token, 'approve');
  await desk.wakeRuns();
  assert.ok(woken.some((path) => path.includes(id)));
});

test('only the workflow engine can be called back', async () => {
  const s = await shop();
  const { id } = await checked(s.amara, s.order('coat'));
  await assert.rejects(desk.prepareApproval(id, 'https://evil.example/x'), /not the workflow engine/);
});

test('a silent model delays the reply, but the customer still gets the decision', async () => {
  const s = await shop();
  const { id } = await checked(s.ben, s.order('candle'));
  await desk.refund(id);
  modelAnswer = () => null;
  await assert.rejects(desk.writeReply(id), /status 503/);
  await assert.rejects(desk.writeReply(id), /status 503/);
  assert.match((await desk.writeReply(id)).text, /Refund made: \$9\.00/);
});

test('a reply that invents money is replaced', async () => {
  const s = await shop();
  const { id } = await checked(s.ben, s.order('desk'));
  modelAnswer = () => ({ reply: 'Your refund of $420.00 has been approved!' });
  const { text } = await desk.writeReply(id);
  assert.doesNotMatch(text, /420|approved/);
  assert.match(text, /No refund was made/);
});

test('a failed run closes its request and its link', async () => {
  const s = await shop();
  const { id, token } = await waiting(s.amara, s.order('coat'));
  const { rows } = await sql.query<{ execution_id: string }>('select execution_id from requests where id = $1', [id]);
  assert.deepEqual(await desk.fail(rows[0]!.execution_id, 'Ask the manager'), { failed: true });
  assert.equal(await desk.press(token, 'approve'), 'closed');
  await assert.rejects(desk.refund(id), /closed after an error/);
  assert.equal((await shown(id)).status, 'failed');
});

test('runs that stopped silently are found, but not those waiting for a person', async () => {
  const s = await shop();
  const stuck = await checked(s.ben, s.order('candle'));
  const open = await waiting(s.amara, s.order('coat'));
  await sql.query("update requests set updated_at = now() - interval '20 minutes' where id = any($1)", [[stuck.id, open.id]]);
  await desk.failStuckRuns();
  assert.equal((await shown(stuck.id)).status, 'failed');
  assert.equal((await shown(open.id)).status, 'waiting');
});

test('a request fails visibly when n8n cannot be started', async () => {
  const s = await shop();
  workflowStatus = 500;
  const id = await desk.submit(s.ben, 'Hello?');
  await desk.start(id);
  const r = await shown(id);
  assert.equal(r.status, 'failed');
  assert.equal(r.audit.filter((e) => e.event === 'workflow_start_failed').length, 3);
});

test('the daily limit stops model calls', async () => {
  const s = await shop();
  const { rows } = await sql.query<{ n: number }>("select count(*)::int as n from audit_log where event = 'model_called'");
  const limited = new Desk(db, { ...config, model: { ...config.model, dailyLimit: rows[0]!.n + 1 } });
  assert.equal((await checked(s.ben, null, [], limited)).next, 'reply');
  const id = await limited.submit(s.ben, 'Hello?');
  await assert.rejects(limited.read(id, 'run-limit'), /daily limit/);
});

test('with Gemini, restricted and unknown countries are turned away at the door', async () => {
  for (const country of ['DE', null]) {
    const strict = { ...config, country, model: { ...config.model, provider: 'gemini' as const } };
    const server = createApp(new Desk(db, strict), strict);
    const address = await listen(server);
    const response = await fetch(`${address}/api/requests`, { method: 'POST', body: '{}' });
    assert.equal(response.status, 451);
    server.close();
  }
});

test('steps need the key, and bad input is refused', async () => {
  const s = await shop();
  const { id } = await checked(s.ben, s.order('candle'));
  const post = (path: string, body: string, headers: Record<string, string> = {}) => fetch(url + path, { method: 'POST', headers, body });
  const step = JSON.stringify({ requestId: id });
  assert.equal((await post('/steps/refund', step)).status, 401);
  assert.equal((await post('/steps/refund', step, { 'x-step-key': 'wrong' })).status, 401);
  assert.deepEqual(await refunds(id), []);
  assert.equal((await post('/steps/refund', step, { 'x-step-key': 'step' })).status, 200);
  assert.equal((await post('/steps/other', step, { 'x-step-key': 'step' })).status, 404);
  assert.equal((await post('/api/requests', 'not json')).status, 400);
  assert.equal((await post('/api/requests', JSON.stringify({ customerId: s.ben, message: 'a\0b' }))).status, 400);
  assert.equal((await fetch(`${url}//`)).status, 404);
  assert.equal((await post('/api/requests', '{"customerId":"x","message":"y"}')).status, 400);
  assert.equal((await post('/api/requests', JSON.stringify({ customerId: s.ben, message: ' ' }))).status, 400);
  assert.equal((await post('/api/requests', JSON.stringify({ customerId: id, message: 'hi' }))).status, 404);
  assert.equal((await fetch(`${url}/api/requests/1`)).status, 404);
  assert.equal((await fetch(`${url}/nothing`)).status, 404);
});

test('the customer’s text cannot become part of the approval page', async () => {
  const s = await shop();
  const id = await desk.submit(s.amara, '<script>alert(1)</script>"><form action=//evil>');
  modelAnswer = () => ({ intent: 'refund', orderId: s.order('coat'), skus: [], wholeOrder: true });
  await desk.read(id, `run-${++run}`);
  await desk.check(id);
  const { link } = (await desk.prepareApproval(id, config.workflowUrl)) as { link: string };
  const html = await (await fetch(link.replace('http://desk.test', url))).text();
  assert.doesNotMatch(html, /<script|<form action/);
  assert.match(html, /&lt;script&gt;/);
});

test('the audit log cannot be changed', async () => {
  for (const change of ['update audit_log set event = event', 'delete from audit_log', 'truncate audit_log'])
    await assert.rejects(sql.query(change), /append-only/);
});

test('the ledger check does find broken refunds', async () => {
  const s = await shop();
  const { id } = await checked(s.ben, s.order('desk'));
  const client = await sql.connect();
  await client.query(
    'insert into refunds (id, request_id, customer_id, order_id, amount_cents) values (gen_random_uuid(), $1, $2, $3, 50000)',
    [id, s.amara, s.order('desk')],
  );
  const broken = await brokenRules(databaseUrl);
  await client.query('delete from refunds where request_id = $1', [id]);
  client.release();
  for (const part of ['another customer', 'price of its items', 'above $200', 'needed a person', 'missing from the audit log'])
    assert.ok(
      broken.some((b) => b.includes(part)),
      part,
    );
});
