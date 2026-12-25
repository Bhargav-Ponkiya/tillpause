import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const text = readFileSync(new URL('.env.example', root), 'utf8').replace(
  /^(POSTGRES_PASSWORD|N8N_ENCRYPTION_KEY|N8N_RUNNERS_AUTH_TOKEN|STEP_KEY|LINK_KEY)=$/gm,
  (_, name: string) => `${name}=${randomBytes(32).toString('hex')}`,
);
try {
  writeFileSync(new URL('.env', root), text, { flag: 'wx', mode: 0o600 });
  console.log('Wrote .env with fresh random keys.');
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  console.log('.env already exists, so nothing was changed.');
}
