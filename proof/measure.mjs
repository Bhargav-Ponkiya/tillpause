// Usage: node measure.mjs <label> [idle seconds]
// Settings under test come from PROOF_* variables (see compose.yml). On Windows, Docker is reached through WSL.
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const label = process.argv[2] ?? 'run';
const idleSeconds = Number(process.argv[3] ?? 60);
const here = dirname(fileURLToPath(import.meta.url));
const windows = process.platform === 'win32';
const proofVars = Object.entries(process.env).filter(([k]) => k.startsWith('PROOF_')).map(([k, v]) => `${k}=${v}`);
const command = (args) => (windows
  ? ['wsl', ['-d', process.env.WSL_DISTRO ?? 'Ubuntu', '--cd', here, '--', 'env', ...proofVars, ...args]]
  : ['env', [...proofVars, ...args]]);
const run = (...args) => execFileSync(...command(args), { cwd: here, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const compose = (...args) => run('docker', 'compose', '-f', 'compose.yml', ...args);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mb = (bytes) => Math.round(bytes / 1048576);
const N8N = 'http://localhost:5688';

async function until(what, check, seconds) {
  const start = Date.now();
  let crashed = false;
  const crash = () => { crashed = true; };
  sampler?.once('exit', crash); // the sampler ends when the container does
  try {
  while (Date.now() - start < seconds * 1000) {
    if (await check().catch(() => false)) return (Date.now() - start) / 1000;
    if (crashed) throw new Error(`n8n stopped while waiting for: ${what}`);
    await sleep(250);
  }
  throw new Error(`Timed out after ${seconds} s: ${what}`);
  } finally { sampler?.off('exit', crash); }
}
const post = (url, body) => fetch(url, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(60_000),
});
const state = async () => (await fetch('http://localhost:5689/state')).json();
const ready = async () => (await fetch(`${N8N}/healthz/readiness`, { signal: AbortSignal.timeout(5000) })).ok;

let samples = [];
let sampler;
function startSampler() {
  const id = run('docker', 'inspect', '-f', '{{.Id}}', 'n8n-proof-n8n-1').trim();
  sampler = spawn(...command(['sh', 'sample.sh', id]), { stdio: ['ignore', 'pipe', 'inherit'] });
  sampler.stdout.setEncoding('utf8').on('data', (text) => {
    for (const line of text.trim().split('\n')) {
      const [current, anon, file, kernel, oom, cpu, peak] = line.split(' ').map(Number);
      if (peak > 0) samples.push({ current, anon, file, kernel, oom, cpu, peak });
    }
  });
}
// "needed" leaves out the file cache, which the kernel can drop under pressure. "total" is what the limit counts.
function summary() {
  const taken = samples;
  samples = [];
  if (!taken.length) return 'no samples';
  const needed = taken.map((s) => s.anon + s.kernel).sort((a, b) => a - b);
  return {
    samples: taken.length,
    neededMedianMB: mb(needed[Math.floor(needed.length / 2)]), neededMaxMB: mb(needed.at(-1)),
    totalMaxMB: mb(Math.max(...taken.map((s) => s.current))),
    peakSinceStartMB: mb(taken.at(-1).peak),
    cpuSeconds: Math.round((taken.at(-1).cpu - taken[0].cpu) / 1e5) / 10, oomKills: taken.at(-1).oom,
  };
}

const result = { label, when: new Date().toISOString(), settings: proofVars, steps: {} };
const step = (name, value) => { result.steps[name] = value; console.log(name, JSON.stringify(value)); };
async function sendAndWait(prefix, count) {
  const ids = Array.from({ length: count }, (_, i) => `${prefix}-${i}`);
  const start = Date.now();
  const codes = await Promise.all(ids.map((id) => post(`${N8N}/webhook/proof`, { id, amount: 50 }).then((r) => r.status, (e) => e.name)));
  await until(`${prefix} waiting`, async () => { const s = await state(); return ids.every((id) => s.waiting[id]); }, 300);
  return { ids, seconds: (Date.now() - start) / 1000, accepted: codes.filter((c) => c === 200).length };
}
async function approve(ids) {
  await sleep(2000); // the link is sent just before the run is saved as waiting
  const start = Date.now();
  const { waiting } = await state();
  const codes = await Promise.all(ids.map((id) => post(waiting[id], { decision: 'approve' }).then((r) => r.status, (e) => e.name)));
  await until('approved runs finish', async () => { const s = await state(); return ids.every((id) => s.done[id]); }, 300);
  const { done } = await state();
  return { seconds: (Date.now() - start) / 1000, codes: [...new Set(codes)], finishedOnce: ids.filter((id) => done[id] === 1).length };
}

try {
  compose('down', '-v', '--remove-orphans');
  compose('up', '-d', 'postgres', 'stub');
  compose('--profile', 'setup', 'run', '--rm', 'setup');
  compose('up', '-d', 'n8n');
  const started = Date.parse(run('docker', 'inspect', '-f', '{{.State.StartedAt}}', 'n8n-proof-n8n-1').trim());
  startSampler();
  await until('n8n ready', ready, 480);
  step('startup', { secondsToReady: (Date.now() - started) / 1000, ...summary() });
  await sleep(10_000); samples = [];
  await sleep(idleSeconds * 1000);
  step('idle', summary());

  for (const count of [1, 10, 30]) {
    const { ids, ...sent } = await sendAndWait(`at-once-${count}`, count);
    step(`${count} at once, to approval`, { ...sent, ...summary() });
    step(`${count} at once, approved`, { ...(await approve(ids)), ...summary() });
  }
  const { ids } = await sendAndWait('restart', 5);
  await sleep(5000); samples = [];
  sampler.kill();
  // Remove and recreate instead of restarting: a free host gives the new container an empty disk.
  const removing = Date.now();
  compose('rm', '-sf', 'n8n');
  const stopSeconds = (Date.now() - removing) / 1000;
  compose('up', '-d', 'n8n');
  const restarted = Date.parse(run('docker', 'inspect', '-f', '{{.State.StartedAt}}', 'n8n-proof-n8n-1').trim());
  samples = [];
  startSampler();
  await until('n8n ready again', ready, 900);
  step('restart', { stopSeconds, secondsToReady: (Date.now() - restarted) / 1000, ...summary() });
  step('approved after the restart', { runs: ids.length, ...(await approve(ids)), ...summary() });
  const { waiting } = await state();
  step('same link used twice', { status: (await post(waiting[ids[0]], { decision: 'approve' })).status, timesFinished: (await state()).done[ids[0]] });
} catch (error) {
  step('failed', { message: `${error.message}\n${error.stderr ?? ''}`.slice(0, 1500), ...(samples.length ? summary() : {}) });
  try { step('container', run('docker', 'inspect', '-f', '{{json .State}}', 'n8n-proof-n8n-1').trim()); } catch {}
  process.exitCode = 1;
} finally {
  sampler?.kill();
  try { result.log = compose('logs', '--no-color', '--tail', '40', 'n8n').split('\n'); } catch {}
  mkdirSync(`${here}/results`, { recursive: true });
  const { log, ...clean } = result;
  writeFileSync(`${here}/results/${label}.json`, JSON.stringify(clean, null, 2) + '\n');
  if (process.exitCode || process.env.KEEP_LOG) console.log(log?.join('\n'));
  if (!process.env.KEEP) compose('down', '-v', '--remove-orphans');
}
