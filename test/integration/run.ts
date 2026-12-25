import { spawnSync } from 'node:child_process';
import { testStack } from '../stack/stack.ts';

/** Needs only Postgres, unlike the stack tests. CI can bring its own through TEST_DATABASE_URL. */
const own = !process.env.TEST_DATABASE_URL;
try {
  if (own) testStack(['up', '-d', '--wait', 'postgres']);
  process.exitCode = spawnSync(process.execPath, ['--test', 'test/integration/desk.test.ts'], { stdio: 'inherit' }).status ?? 1;
} finally {
  if (own) testStack(['down', '-v']);
}
