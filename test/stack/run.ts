import { spawnSync } from 'node:child_process';
import { testStack } from './stack.ts';

/** Starts a separate copy of the whole system, tests it from outside, and removes it. KEEP=1 leaves it running. */
try {
  testStack(['down', '-v', '--remove-orphans']);
  testStack(['up', '-d', '--build', '--wait', '--quiet-pull']);
  process.exitCode = spawnSync(process.execPath, ['--test', 'test/stack/system.test.ts'], { stdio: 'inherit' }).status ?? 1;
} finally {
  if (!process.env.KEEP) testStack(['down', '-v', '--remove-orphans']);
}
