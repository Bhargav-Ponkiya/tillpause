import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import { readConfig } from '../../src/config.ts';
import { Model, ModelError, parseReading } from '../../src/model.ts';
import { regionVerdict } from '../../src/region.ts';

const gemini = { provider: 'gemini' as const, baseUrl: 'https://model.test', name: 'm', apiKey: 'k', dailyLimit: 9 };
const answer = (text: string) => Response.json({ candidates: [{ content: { parts: [{ text }] } }] });
afterEach(() => mock.restoreAll());

test('regions follow Google’s free plan', () => {
  assert.deepEqual(['IN', 'us', 'DE', 'GB', 'CH', 'CN', 'XX', 'T1', '', null].map(regionVerdict), [
    'allowed',
    'allowed',
    'paid_only',
    'paid_only',
    'paid_only',
    'unavailable',
    'unknown',
    'unknown',
    'unknown',
    'unknown',
  ]);
});

test('no message leaves this computer from a restricted or unknown country', async () => {
  const fetch = mock.method(globalThis, 'fetch', () => Promise.resolve(answer('{}')));
  for (const country of ['DE', 'CN', null]) {
    await assert.rejects(new Model(gemini).read(country, 'hello', []), ModelError);
    await assert.rejects(new Model(gemini).writeReply(country, 'hello', [], { outcome: 'answered' }), ModelError);
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test('an allowed country reaches the model, and only the four known fields come back', async () => {
  mock.method(globalThis, 'fetch', () =>
    Promise.resolve(answer('{"intent":"refund","orderId":"#ll-1","skus":["A"],"wholeOrder":false,"amount":99999}')),
  );
  assert.deepEqual(await new Model(gemini).read('IN', 'hello', []), { intent: 'refund', orderId: 'LL-1', skus: ['A'], wholeOrder: false });
});

test('odd answers are errors, so the step is retried', async () => {
  for (const raw of [
    null,
    'x',
    {},
    { intent: 'pay', orderId: null, skus: [], wholeOrder: true },
    { intent: 'refund', orderId: 5, skus: [], wholeOrder: true },
    { intent: 'refund', orderId: null, skus: 'A', wholeOrder: true },
  ]) {
    assert.throws(() => parseReading(raw), ModelError);
  }
  mock.method(globalThis, 'fetch', () => Promise.resolve(answer('not json')));
  await assert.rejects(new Model(gemini).read('IN', 'hello', []), /did not answer with JSON/);
});

test('without a key the stand-in is used, and missing settings are named', () => {
  const env = { DATABASE_URL: 'd', PUBLIC_URL: 'p', WORKFLOW_URL: 'w', STEP_KEY: 's', LINK_KEY: 'l', STAND_IN_URL: 'i' };
  assert.equal(readConfig(env).model.provider, 'stand-in');
  assert.equal(readConfig({ ...env, GEMINI_API_KEY: 'k' }).model.provider, 'gemini');
  assert.throws(() => readConfig({ ...env, LINK_KEY: ' ' }), /LINK_KEY is not set/);
  assert.throws(() => readConfig({ ...env, APPROVAL_MINUTES: '-1' }), /APPROVAL_MINUTES/);
});
