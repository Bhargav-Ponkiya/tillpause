import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * The two n8n workflows, written as code so changes can be reviewed. `npm run workflows` writes the JSON files that
 * n8n imports; a unit test fails when they are out of date.
 */
const SERVICE = 'http://desk:4300';
const RETRY = { retryOnFail: true, maxTries: 3, waitBetweenTries: 2000 };
const STEP_KEY = { httpHeaderAuth: { id: 'tillpauseStepKey1', name: 'Step key' } };
const MAIL = { smtp: { id: 'tillpauseMailbox1', name: 'Shop mailbox' } };

interface Node {
  name: string;
  type: string;
  typeVersion: number;
  position: [number, number];
  parameters: object;
  [extra: string]: unknown;
}
export interface Workflow {
  id: string;
  name: string;
  active: boolean;
  nodes: Node[];
  connections: Record<string, { main: { node: string; type: 'main'; index: 0 }[][] }>;
  settings: object;
}

const requestId = "$('Request received').first().json.body.requestId";
const post = (name: string, position: [number, number], url: string, body: string, extra: object = {}): Node => ({
  name,
  type: 'n8n-nodes-base.httpRequest',
  typeVersion: 4.2,
  position,
  parameters: {
    method: 'POST',
    url,
    authentication: 'genericCredentialType',
    genericAuthType: 'httpHeaderAuth',
    sendBody: true,
    specifyBody: 'json',
    jsonBody: `={{ JSON.stringify(${body}) }}`,
    options: { timeout: 30000 },
  },
  credentials: STEP_KEY,
  ...RETRY,
  ...extra,
});
const step = (name: string, position: [number, number], path: string, more = ''): Node =>
  post(name, position, `${SERVICE}/steps/${path}`, `{ requestId: ${requestId}${more} }`);
const mail = (name: string, position: [number, number]): Node => ({
  name,
  type: 'n8n-nodes-base.emailSend',
  typeVersion: 2.1,
  position,
  parameters: {
    fromEmail: 'Larch & Loom <hello@shop.example>',
    toEmail: '={{ $json.to }}',
    subject: '={{ $json.subject }}',
    emailFormat: 'text',
    text: '={{ $json.text }}',
    options: { appendAttribution: false },
  },
  credentials: MAIL,
  ...RETRY,
});
const branch = (value: string) => ({
  conditions: {
    options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
    conditions: [{ id: value, leftValue: '={{ $json.next }}', rightValue: value, operator: { type: 'string', operation: 'equals' } }],
    combinator: 'and',
  },
  renameOutput: true,
  outputKey: value,
});

function workflow(id: string, name: string, nodes: Node[], links: Record<string, string[][]>, settings: object = {}): Workflow {
  const to = (node: string) => ({ node, type: 'main', index: 0 }) as const;
  return {
    id,
    name,
    active: false,
    nodes: nodes.map((node, i) => ({ id: `${id}-${i}`, ...node })),
    connections: Object.fromEntries(
      Object.entries(links).map(([from, outputs]) => [from, { main: outputs.map((names) => names.map(to)) }]),
    ),
    settings: { executionOrder: 'v1', ...settings },
  };
}

export const supportRequest = workflow(
  'tillpauseRequest01',
  'Support request',
  [
    {
      name: 'Request received',
      type: 'n8n-nodes-base.webhook',
      typeVersion: 2,
      position: [0, 0],
      webhookId: 'tillpause-request',
      parameters: { httpMethod: 'POST', path: 'tillpause-request', authentication: 'headerAuth', responseMode: 'onReceived', options: {} },
      credentials: STEP_KEY,
    },
    step('Read the message', [220, 0], 'read', ', executionId: $execution.id'),
    step('Check the money rules', [440, 0], 'check'),
    {
      name: 'What next?',
      type: 'n8n-nodes-base.switch',
      typeVersion: 3.2,
      position: [660, 0],
      // An answer that is none of these stops the run with an error instead of ending it quietly.
      parameters: { rules: { values: ['refund', 'approval', 'wait', 'reply'].map(branch) }, options: { fallbackOutput: 'extra' } },
    },
    step('Make the refund', [900, -260], 'refund'),
    step('Prepare the approval', [900, -80], 'approval', ', resumeUrl: $execution.resumeUrl'),
    {
      name: 'Write the approval email',
      type: 'n8n-nodes-base.code',
      typeVersion: 2,
      position: [1120, -80],
      parameters: { jsCode: readFileSync(new URL('approval-email.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n') },
      ...RETRY,
    },
    mail('Ask the manager', [1340, -80]),
    {
      name: 'Wait for a person',
      type: 'n8n-nodes-base.wait',
      typeVersion: 1.1,
      position: [1560, -80],
      webhookId: 'tillpause-decision',
      parameters: {
        resume: 'webhook',
        httpMethod: 'POST',
        incomingAuthentication: 'headerAuth',
        limitWaitTime: true,
        limitType: 'atSpecifiedTime',
        maxDateAndTime: "={{ $('Write the approval email').first().json.waitUntil }}",
        options: {},
      },
      credentials: STEP_KEY,
    },
    step('Read the decision', [1780, -80], 'decision'),
    step('Write the reply', [900, 180], 'reply'),
    mail('Send the reply', [1120, 180]),
    step('Close the request', [1340, 180], 'close'),
    {
      name: 'Unknown step',
      type: 'n8n-nodes-base.stopAndError',
      typeVersion: 1,
      position: [900, 360],
      parameters: { errorMessage: 'The service asked for a step this workflow does not have.' },
    },
  ],
  {
    'Request received': [['Read the message']],
    'Read the message': [['Check the money rules']],
    'Check the money rules': [['What next?']],
    'What next?': [['Make the refund'], ['Prepare the approval'], ['Wait for a person'], ['Write the reply'], ['Unknown step']],
    'Make the refund': [['What next?']],
    'Prepare the approval': [['Write the approval email']],
    'Write the approval email': [['Ask the manager']],
    'Ask the manager': [['Wait for a person']],
    'Wait for a person': [['Read the decision']],
    'Read the decision': [['What next?']],
    'Write the reply': [['Send the reply']],
    'Send the reply': [['Close the request']],
  },
  { errorWorkflow: 'tillpauseFailed001' },
);

const failure = `{ logs: [{
  level: 'error',
  service: 'tillpause',
  message: (($json.execution?.lastNodeExecuted ?? 'Workflow start') + ' failed after its last retry: ' + ($json.execution?.error?.message ?? $json.trigger?.error?.message ?? 'unknown error')).slice(0, 1000),
  metadata: { workflow: $json.workflow?.name, executionId: $json.execution?.id, step: $json.execution?.lastNodeExecuted },
}] }`;

export const failedRun = workflow(
  'tillpauseFailed001',
  'Failed run',
  [
    { name: 'A run failed', type: 'n8n-nodes-base.errorTrigger', typeVersion: 1, position: [0, 0], parameters: {} },
    // Each branch carries on if the other one fails.
    post(
      'Close the request',
      [240, -100],
      `${SERVICE}/steps/failed`,
      '{ executionId: $json.execution?.id, step: $json.execution?.lastNodeExecuted }',
      { onError: 'continueRegularOutput' },
    ),
    // Switched on by prepare.mjs when PULSEBOARD_URL and PULSEBOARD_KEY are set.
    post('Tell PulseBoard', [240, 100], 'http://localhost/ingest/logs', failure, {
      disabled: true,
      credentials: { httpHeaderAuth: { id: 'tillpausePulse001', name: 'PulseBoard key' } },
    }),
  ],
  { 'A run failed': [['Close the request', 'Tell PulseBoard']] },
);

export const files: Record<string, Workflow> = { 'support-request.json': supportRequest, 'failed-run.json': failedRun };
export const toJson = (value: object): string => `${JSON.stringify(value, null, 2)}\n`;

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const [name, value] of Object.entries(files)) writeFileSync(new URL(name, import.meta.url), toJson(value));
}
