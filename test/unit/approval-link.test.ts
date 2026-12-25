import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openLink, signLink } from '../../src/approval-link.ts';

const claims = { approvalId: 'a1', amountCents: 14_000, expiresAt: 1_800_000_000_000 };
const token = signLink(claims, 'key');

test('an unaltered link opens', () => assert.deepEqual(openLink(token, 'key'), claims));

test('changing any single character is refused', () => {
  for (let i = 0; i < token.length; i++) {
    for (const c of ['A', 'B', '9', '_', '.']) {
      if (token[i] !== c) assert.equal(openLink(token.slice(0, i) + c + token.slice(i + 1), 'key'), null, `position ${i}, ${c}`);
    }
  }
});

test('other keys, missing parts and new claims with an old signature are refused', () => {
  const raised = Buffer.from(JSON.stringify(['a1', 1, claims.expiresAt])).toString('base64url');
  for (const bad of ['', '.', 'x', token.split('.')[0]!, `${token}.x`, `${token}=`, `${raised}.${token.split('.')[1]}`])
    assert.equal(openLink(bad, 'key'), null, bad);
  assert.equal(openLink(token, 'other key'), null);
});
