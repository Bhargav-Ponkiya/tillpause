import assert from 'node:assert/strict';
import { test } from 'node:test';
import { draftProblem, finalReply, type ReplyFacts } from '../../src/reply.ts';
import type { Recordings } from '../../site/recording.ts';
import file from '../../site/recordings.json' with { type: 'json' };
import { describe, framesOf, RESULT, skippedBy } from '../../site/timeline.ts';

const { runs }: Recordings = file;
const run = (id: string) => runs.find((r) => r.id === id)!;

test('the recordings show the endings the page offers', () => {
  assert.deepEqual(
    runs.map((r) => [r.id, r.outcome, r.refunded]),
    [
      ['expired', 'expired', null],
      ['declined', 'rejected', null],
      ['approved', 'refunded', '$140.00'],
      ['automatic', 'refunded', '$18.00'],
      ['answered', 'answered', null],
      ['hostile', 'refused', null],
    ],
  );
});

test('in every recorded approval, opening the link decided nothing and a second press was refused', () => {
  const approvals = runs.flatMap((r) => r.approval ?? []);
  assert.deepEqual(
    approvals.map((a) => [a.opened, a.statusAfterOpening, a.pressedAgain]),
    [
      [[200, 200, 200], 'waiting', 410],
      [[200, 200, 200], 'waiting', 409],
      [[200, 200, 200], 'waiting', 409],
    ],
  );
});

test('the three endings start with the same message, order and decision', () => {
  const start = (id: string) => {
    const frames = framesOf(run(id));
    return [run(id).message, ...frames.slice(0, frames.findIndex((f) => f.waits) + 1).map((f) => f.text)];
  };
  assert.deepEqual(start('declined'), start('approved'));
  assert.deepEqual(start('expired'), start('approved'));
});

test('every log entry is shown once, in order, and the request never moves backwards', () => {
  for (const r of runs) {
    const frames = framesOf(r);
    assert.equal(frames.length, r.audit.length);
    frames.reduce((a, b) => {
      assert.ok(b.station >= a.station && b.seconds >= a.seconds, `${r.id}: ${b.text}`);
      return b;
    });
    // An event without its own wording would show its technical name.
    for (const e of r.audit) assert.notEqual(describe(e), e.event);
  }
});

test('stations a request did not need are known', () => {
  assert.deepEqual(skippedBy(run('approved')), []);
  assert.deepEqual(skippedBy(run('declined')), [4]);
  assert.deepEqual(skippedBy(run('automatic')), [3]);
  assert.deepEqual(skippedBy(run('hostile')), [3, 4]);
});

test('the recording holds no usable approval link', () => {
  assert.doesNotMatch(JSON.stringify(file), /approve\/[\w.-]{7}/);
});

test('recorded replies end with the sentence that code writes, and passed the reply check', () => {
  for (const r of runs) {
    const checked = r.audit.find((e) => e.event === 'refund_checked')?.detail as Partial<ReplyFacts> | undefined;
    const facts: ReplyFacts = { ...checked, outcome: r.outcome as ReplyFacts['outcome'] };
    const [friendly] = r.reply.split('\n\n');
    assert.equal(r.reply, finalReply(friendly!, facts), r.id);
    const written = r.audit.find((e) => e.event === 'reply_written')!.detail;
    if (written.source === 'template') assert.equal(draftProblem(String(written.refusedDraft), facts, []), written.problem);
    else assert.equal(draftProblem(friendly!, facts, []), null, r.id);
  }
});

test('nothing is explained that did not happen', () => {
  const titles = (id: string) => framesOf(run(id)).flatMap((f) => f.now?.[0] ?? []);
  assert.ok(!titles('answered').includes('Code checks the rules'));
  assert.ok(!titles('expired').includes('The decision is recorded'));
  assert.ok(titles('approved').includes('The refund is made'));
  for (const r of runs) assert.ok(RESULT[r.outcome], r.outcome);
});
