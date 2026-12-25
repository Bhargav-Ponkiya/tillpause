import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { failedRun, files, supportRequest, toJson } from '../../workflows/build.ts';

const read = (name: string) => readFileSync(new URL(`../../workflows/${name}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

test('the JSON files match build.ts', () => {
  for (const [name, value] of Object.entries(files))
    assert.equal(read(name), toJson(value), `${name} is out of date: run "npm run workflows"`);
});

test('every step that calls something retries, and a final failure starts the error workflow', () => {
  for (const node of [...supportRequest.nodes, ...failedRun.nodes]) {
    if (!/httpRequest|emailSend|\.code$/.test(node.type)) continue;
    assert.equal(node.retryOnFail, true, node.name);
    assert.equal(node.maxTries, 3, node.name);
  }
  assert.deepEqual((supportRequest.settings as { errorWorkflow: string }).errorWorkflow, failedRun.id);
});

test('every connection points at a node that exists', () => {
  for (const { nodes, connections } of Object.values(files)) {
    const names = new Set(nodes.map((n) => n.name));
    for (const [from, { main }] of Object.entries(connections))
      for (const name of [from, ...main.flat().map((l) => l.node)]) assert.ok(names.has(name), name);
  }
});

test('the only way to the refund step is the service’s answer', () => {
  const into = Object.entries(supportRequest.connections).filter(([, { main }]) => main.flat().some((l) => l.node === 'Make the refund'));
  assert.deepEqual(
    into.map(([from]) => from),
    ['What next?'],
  );
});

test('the approval email has the facts and the link', () => {
  const facts = {
    to: 'm@shop.example',
    customer: 'Amara',
    orderId: 'LL-1',
    items: ['Coat', 'Hat'],
    amount: '$140.00',
    why: 'It is large.',
    link: 'http://x/approve/t',
    expiresAt: '2026-01-01T10:00:00.000Z',
    waitUntil: '2026-01-01T10:00:02.000Z',
  };
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  const run = new Function('$input', read('approval-email.js')) as (
    input: object,
  ) => { json: { subject: string; text: string; waitUntil: string } }[];
  const [mail] = run({ first: () => ({ json: facts }) });
  assert.equal(mail!.json.subject, 'Refund $140.00 for Amara?');
  assert.equal(mail!.json.waitUntil, facts.waitUntil);
  for (const part of ['LL-1', 'Coat, Hat', 'It is large.', facts.link, 'Thu, 01 Jan 2026 10:00:00 GMT'])
    assert.ok(mail!.json.text.includes(part), part);
});
