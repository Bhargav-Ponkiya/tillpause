import { setTimeout as sleep } from 'node:timers/promises';
import { compose } from '../../scripts/docker.ts';

export const DATABASE_URL = 'postgres://tillpause:test-only@localhost:4323/tillpause';
export const DESK = 'http://localhost:4320';
export const N8N = 'http://localhost:4321';
export const MAIL = 'http://localhost:4322';
export const STAND_IN = 'http://localhost:4324';

/** Runs `docker compose` on the test copy, which has its own name, ports, data and throwaway keys. */
export function testStack(args: string[], env: Record<string, string> = {}): void {
  const { status, stdout, stderr } = compose(['--env-file', 'test/stack/test.env', ...args], env, true);
  if (status !== 0) throw new Error(`docker compose ${args.join(' ')} failed:\n${`${stdout}\n${stderr}`.slice(-4_000)}`);
}

export async function until<T>(what: string, look: () => Promise<T | null | undefined | false>, seconds = 60): Promise<T> {
  const end = Date.now() + seconds * 1_000;
  for (;;) {
    const found = await look().catch(() => null);
    if (found) return found;
    if (Date.now() > end) throw new Error(`Waited ${seconds} s for: ${what}`);
    await sleep(300);
  }
}
