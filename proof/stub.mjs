import { createServer } from 'node:http';

const waiting = {}; // request id -> resume URL
const done = {}; // request id -> how many times the workflow finished

createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  const data = body ? JSON.parse(body) : {};
  let reply = { ok: true };
  if (req.url === '/model') {
    await new Promise((r) => setTimeout(r, 1500)); // about as long as a small hosted model takes
    reply = { reply: `Draft answer for ${data.id}. ` + 'We have looked at your order. '.repeat(20) };
  } else if (req.url === '/waiting') waiting[data.id] = data.resumeUrl;
  else if (req.url === '/done') done[data.id] = (done[data.id] ?? 0) + 1;
  else if (req.url === '/state') reply = { waiting, done };
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(reply));
}).listen(5689);
