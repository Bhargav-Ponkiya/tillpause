// Writes workflow.json: webhook -> code -> model (stub) -> notify -> wait for approval -> code -> finish.
import { writeFileSync } from 'node:fs';

const http = (path, body) => ({
  method: 'POST', url: `http://stub:5689${path}`, sendBody: true, specifyBody: 'json', jsonBody: body, options: {},
});
const nodes = [
  ['Request', 'n8n-nodes-base.webhook', 2, { httpMethod: 'POST', path: 'proof', responseMode: 'onReceived', options: {} }],
  ['Check rules', 'n8n-nodes-base.code', 2, { jsCode: `const { id, amount } = $input.first().json.body;
return [{ json: { id, amount, needsApproval: amount > 20 } }];` }],
  ['Model', 'n8n-nodes-base.httpRequest', 4.2, http('/model', "={{ JSON.stringify({ id: $json.id }) }}")],
  ['Ask for approval', 'n8n-nodes-base.httpRequest', 4.2,
    http('/waiting', "={{ JSON.stringify({ id: $('Check rules').first().json.id, resumeUrl: $execution.resumeUrl }) }}")],
  ['Wait for approval', 'n8n-nodes-base.wait', 1.1, { resume: 'webhook', httpMethod: 'POST', options: {} }],
  ['Record decision', 'n8n-nodes-base.code', 2,
    { jsCode: "return [{ json: { id: $('Check rules').first().json.id, decision: $input.first().json.body.decision } }];" }],
  ['Finish', 'n8n-nodes-base.httpRequest', 4.2, http('/done', '={{ JSON.stringify($json) }}')],
].map(([name, type, typeVersion, parameters], i) => ({
  id: `node-${i}`, name, type, typeVersion, parameters, position: [i * 220, 0],
  ...(type.endsWith('webhook') || type.endsWith('wait') ? { webhookId: `proof-${i}` } : {}),
}));
const connections = Object.fromEntries(
  nodes.slice(0, -1).map((n, i) => [n.name, { main: [[{ node: nodes[i + 1].name, type: 'main', index: 0 }]] }]),
);
writeFileSync(new URL('workflow.json', import.meta.url), JSON.stringify(
  [{ id: 'proofApproval0001', name: 'Proof: approval', active: false, nodes, connections, settings: { executionOrder: 'v1' } }], null, 2) + '\n');
