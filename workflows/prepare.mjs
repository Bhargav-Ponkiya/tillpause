// Runs once in the n8n image before n8n starts: writes the credentials and workflows to import into /tmp/import.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const { STEP_KEY, PULSEBOARD_URL, PULSEBOARD_KEY, SMTP_HOST, SMTP_PORT } = process.env;
if (!STEP_KEY) throw new Error('STEP_KEY is not set.');
const header = (id, name, headerName, value) => ({ id, name, type: 'httpHeaderAuth', data: { name: headerName, value } });
const read = (name) => JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8'));

const failed = read('failed-run.json');
if (PULSEBOARD_URL && PULSEBOARD_KEY) {
  const node = failed.nodes.find((n) => n.name === 'Tell PulseBoard');
  node.disabled = false;
  node.parameters.url = `${PULSEBOARD_URL.replace(/\/$/, '')}/ingest/logs`;
}

mkdirSync('/tmp/import', { recursive: true });
// n8n encrypts these with its own key while importing. The files disappear with this container.
writeFileSync(
  '/tmp/import/credentials.json',
  JSON.stringify([
    header('tillpauseStepKey1', 'Step key', 'x-step-key', STEP_KEY),
    header('tillpausePulse001', 'PulseBoard key', 'x-api-key', PULSEBOARD_KEY || 'not set'),
    {
      id: 'tillpauseMailbox1',
      name: 'Shop mailbox',
      type: 'smtp',
      data: { user: '', password: '', host: SMTP_HOST, port: Number(SMTP_PORT), secure: false, disableStartTls: true, hostName: '' },
    },
  ]),
  { mode: 0o600 },
);
writeFileSync('/tmp/import/workflows.json', JSON.stringify([failed, read('support-request.json')]));
