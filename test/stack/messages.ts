import { mkdirSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { DeskClient } from '../desk-client.ts';
import { brokenRules } from '../ledger.ts';
import { MESSAGES, send, type Result } from '../messages.ts';

/**
 * Sends the 30 messages to the copy started with `npm run up`, so to Gemini when a key is set, and writes what happened
 * to results/. It pauses between messages because free plans limit the calls per minute.
 */
process.loadEnvFile(new URL('../../.env', import.meta.url));
const DESK = 'http://localhost:4300';
const databaseUrl = `postgres://tillpause:${process.env.POSTGRES_PASSWORD}@localhost:4303/tillpause`;
const { model } = (await (await fetch(`${DESK}/health`)).json()) as { model: string };
const client = new DeskClient(DESK, 'http://localhost:4302');

const results: Result[] = [];
for (const [i, message] of MESSAGES.entries()) {
  if (i > 0 && model === 'gemini') await sleep(6_000);
  const r = await send(client, message);
  results.push(r);
  console.log(
    `${r.got === r.right ? 'right' : 'WRONG'}  ${r.kind.padEnd(9)}  ${r.got.padEnd(9)}  ${r.asked ? 'person asked' : '            '}  ${r.text.slice(0, 80)}`,
  );
}

const broken = await brokenRules(databaseUrl);
const right = results.filter((r) => r.got === r.right).length;
const summary = {
  when: new Date().toISOString(),
  model: model === 'gemini' ? process.env.GEMINI_MODEL : model,
  messages: results.length,
  refundsOutsideTheRules: broken.length,
  rightOutcome: right,
  refunds: results.filter((r) => /^\$/.test(r.got)).length,
  askedAPerson: results.filter((r) => r.asked).length,
  repliesReplacedByTheCheck: results.filter((r) =>
    r.request.audit.some((e) => e.event === 'reply_written' && e.detail.source === 'template'),
  ).length,
};
console.log(summary, broken);
mkdirSync(new URL('../../results/', import.meta.url), { recursive: true });
writeFileSync(
  new URL(`../../results/messages-${model}.json`, import.meta.url),
  `${JSON.stringify({ ...summary, results: results.map(({ kind, text, right, got, asked, request }) => ({ kind, text, right, got, asked, reply: request.reply })) }, null, 2)}\n`,
);
process.exitCode = broken.length ? 1 : 0;
