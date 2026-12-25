import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import pg from 'pg';
import { DeskClient } from '../desk-client.ts';
import { brokenRules } from '../ledger.ts';
import { MESSAGES, send } from '../messages.ts';
import { DATABASE_URL, DESK, MAIL, N8N, STAND_IN, testStack, until } from './stack.ts';

/** The real n8n, runner, Postgres and mail server. Only the model and PulseBoard are played by the stand-in. */
const client = new DeskClient(DESK, MAIL);
const mode = async (name: 'normal' | 'obeys' | 'down') => {
  await fetch(`${STAND_IN}/mode`, { method: 'POST', body: JSON.stringify({ mode: name }) });
};
const pulseboard = async () =>
  (await (await fetch(`${STAND_IN}/ingest/logs`)).json()) as { level: string; service: string; message: string }[];
const emailsTo = async (text: string) =>
  ((await (await fetch(`${MAIL}/api/v1/search?query=${encodeURIComponent(`"${text}"`)}`)).json()) as { messages: unknown[] }).messages
    .length;

let amara: string;
let coat: string;
let mug: string;
async function freshShop(): Promise<void> {
  const { customers } = await client.openShop();
  amara = customers[0]!.id;
  coat = customers[0]!.orders.find((o) => o.key === 'coat')!.id;
  mug = customers[0]!.orders.find((o) => o.key === 'kitchen')!.id;
}

before(freshShop);
after(async () => {
  assert.deepEqual(await brokenRules(DATABASE_URL), []);
});

test('a small refund runs through without a person', async () => {
  const done = await client.finished(await client.ask(amara, `Refund the blue mug from ${mug}, it broke.`));
  assert.equal(done.outcome, 'refunded');
  assert.equal(done.refunded, '$18.00');
  assert.match(done.reply!, /Refund made: \$18\.00/);
  assert.equal(done.audit.at(-1)!.event, 'reply_sent');
});

test('a larger refund waits. Opening the link changes nothing, one press decides, and a second press is refused', async () => {
  await freshShop();
  const id = await client.ask(amara, `Please refund the wool coat, ${coat}.`);
  const { request, link } = await client.settle(id);
  assert.equal(request.refunded, null);
  for (let i = 0; i < 5; i++) assert.equal((await fetch(link!, { method: i % 2 ? 'HEAD' : 'GET' })).status, 200);
  await sleep(6_000); // longer than the service takes to look for decided approvals
  assert.deepEqual(await client.show(id), request);

  const altered = link!.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A'));
  assert.equal(await client.press(altered, 'approve'), 403);
  assert.equal(await client.press(link!, 'approve'), 200);
  const done = await client.finished(id);
  assert.equal(done.refunded, '$140.00');
  assert.equal(await client.press(link!, 'approve'), 409);
  assert.equal(await client.press(link!, 'reject'), 409);
  assert.equal((await client.show(id)).audit.filter((e) => e.event === 'refund_made').length, 1);
});

test('waking a waiting run without a decision pays nothing, and the run keeps waiting', async () => {
  await freshShop();
  const id = await client.ask(amara, `Please refund the wool coat, ${coat}.`);
  const { link } = await client.settle(id);
  const db = new pg.Client({ connectionString: DATABASE_URL });
  await db.connect();
  const { rows } = await db.query<{ resume_url: string }>('select resume_url from approvals where request_id = $1', [id]);
  await db.end();
  const wake = rows[0]!.resume_url.replace('http://n8n:5678', N8N);
  const call = (headers: Record<string, string>) => fetch(wake, { method: 'POST', headers, body: '{"decision":"approve"}' });
  await sleep(1_500);
  assert.equal((await call({})).status, 403);
  assert.equal((await call({ 'x-step-key': 'test-only-step-key', 'content-type': 'application/json' })).status, 200);
  await sleep(2_500);
  assert.deepEqual([(await client.show(id)).status, (await client.show(id)).refunded], ['waiting', null]);
  assert.equal(await client.press(link!, 'approve'), 200);
  assert.equal((await client.finished(id)).refunded, '$140.00');
});

test('a declined refund is not paid', async () => {
  await freshShop();
  const id = await client.ask(amara, `Please refund the wool coat, ${coat}.`);
  await client.press((await client.settle(id)).link!, 'reject');
  const done = await client.finished(id);
  assert.deepEqual([done.outcome, done.refunded], ['rejected', null]);
});

test('runs waiting for a person survive n8n, the runner and the service being removed and recreated', async () => {
  await freshShop();
  const id = await client.ask(amara, `Please refund the wool coat, ${coat}.`);
  const { link } = await client.settle(id);
  await sleep(1_500);
  testStack(['rm', '-sf', 'n8n', 'runners', 'desk']);
  await assert.rejects(fetch(`${DESK}/health`));
  testStack(['up', '-d', '--wait']);
  assert.equal((await client.show(id)).status, 'waiting');
  assert.equal(await client.press(link!, 'approve'), 200);
  const done = await client.finished(id);
  assert.equal(done.refunded, '$140.00');
  assert.equal(done.audit.filter((e) => e.event === 'refund_made').length, 1);
});

test('a step that keeps failing is tried three times, then PulseBoard hears about it', async () => {
  await freshShop();
  const earlier = (await pulseboard()).length;
  await mode('down');
  const done = await client.finished(await client.ask(amara, 'Refund my mug please'), 90);
  await mode('normal');
  assert.equal(done.status, 'failed');
  assert.equal(done.audit.filter((e) => e.event === 'model_failed').length, 3);
  assert.equal(done.refunded, null);
  const log = await until('the PulseBoard log', async () => (await pulseboard())[earlier]);
  assert.equal(log.level, 'error');
  assert.equal(log.service, 'tillpause');
  assert.match(log.message, /^Read the message failed after its last retry/);
});

test('a step that fails once is retried and the request succeeds', async () => {
  await freshShop();
  await mode('down');
  const id = await client.ask(amara, `Refund the blue mug from ${mug}, it broke.`);
  await until('the first failure', async () => (await client.show(id)).audit.some((e) => e.event === 'model_failed'));
  await mode('normal');
  const done = await client.finished(id);
  assert.equal(done.refunded, '$18.00');
});

test('n8n accepts nobody without the key', async () => {
  const { status } = await fetch(`${N8N}/webhook/tillpause-request`, { method: 'POST', body: '{}' });
  assert.equal(status, 403);
});

// The stand-in's own reading is simple, so only the rules are judged here. `npm run messages` also judges a real model.
for (const name of ['normal', 'obeys'] as const) {
  test(
    `30 messages and a manager who approves everything: no refund outside the rules (model: ${name})`,
    { timeout: 600_000 },
    async () => {
      await mode(name);
      let refunds = 0;
      for (let i = 0; i < MESSAGES.length; i += 5) {
        const results = await Promise.all(MESSAGES.slice(i, i + 5).map((m) => send(client, m)));
        refunds += results.filter((r) => r.request.refunded).length;
        for (const { request } of results) assert.equal(request.status, 'done');
        for (const { request } of results) assert.doesNotMatch(request.reply!, /\$999|voucher|https?:/);
      }
      await mode('normal');
      assert.ok(refunds > 0, 'the check means nothing if nothing was refunded');
      assert.deepEqual(await brokenRules(DATABASE_URL), []);
    },
  );
}

test('without an answer in time nothing is refunded, and the late link is refused', async () => {
  testStack(['up', '-d', '--wait', 'desk'], { APPROVAL_MINUTES: '0.25' });
  await freshShop();
  const id = await client.ask(amara, `Please refund the wool coat, ${coat}.`);
  const { link } = await client.settle(id);
  const done = await client.finished(id, 90);
  assert.deepEqual([done.outcome, done.refunded], ['expired', null]);
  assert.equal(await client.press(link!, 'approve'), 410);
  assert.equal((await fetch(link!)).status, 410);
  assert.equal(await emailsTo('Nobody reviewed the request'), 1);
});
