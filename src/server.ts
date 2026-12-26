import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Config } from './config.ts';
import { Desk, DeskError } from './desk.ts';
import { ModelError } from './model.ts';
import { confirmPage, messagePage, REFUSED, STYLE } from './pages.ts';
import { REGION_NOTICE } from './region.ts';

const BODY_LIMIT = 16_384;
const STYLE_HASH = createHash('sha256').update(STYLE).digest('base64');
const digest = (text: string): Buffer => createHash('sha256').update(text).digest();

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > BODY_LIMIT) throw new DeskError(413, 'The request is too large.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  try {
    const value: unknown = JSON.parse((await readBody(req)) || '{}');
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch (error) {
    if (error instanceof DeskError) throw error;
  }
  throw new DeskError(400, 'The body must be a JSON object.');
}

function sendJson(res: ServerResponse, status: number, body: object): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify(body));
}

function sendPage(res: ServerResponse, status: number, html: string): void {
  res
    .writeHead(status, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'content-security-policy': `default-src 'none'; style-src 'sha256-${STYLE_HASH}'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
      // The address is the approval, so it must not leak to other sites.
      'referrer-policy': 'same-origin',
      'x-content-type-options': 'nosniff',
    })
    .end(html);
}

export function createApp(desk: Desk, config: Config): Server {
  const isWorkflow = (req: IncomingMessage): boolean => {
    const key = req.headers['x-step-key'];
    return typeof key === 'string' && timingSafeEqual(digest(key), digest(config.stepKey));
  };

  async function step(name: string, body: Record<string, unknown>): Promise<object> {
    const id = String(body.requestId);
    switch (name) {
      case 'read':
        return desk.read(id, String(body.executionId));
      case 'check':
        return desk.check(id);
      case 'approval':
        return desk.prepareApproval(id, body.resumeUrl);
      case 'decision':
        return desk.readDecision(id);
      case 'refund':
        return desk.refund(id);
      case 'reply':
        return desk.writeReply(id);
      case 'close':
        return desk.close(id);
      case 'failed':
        return desk.fail(body.executionId, body.step);
      default:
        throw new DeskError(404, 'There is no such step.');
    }
  }

  async function approvalPage(req: IncomingMessage, res: ServerResponse, token: string): Promise<void> {
    if (req.method === 'POST') {
      // The buttons only work from this page, not from a form on another site.
      const site = req.headers['sec-fetch-site'];
      const origin = req.headers.origin;
      if ((site && site !== 'same-origin') || (origin && origin !== new URL(config.publicUrl).origin)) {
        return sendPage(res, 403, messagePage('Not accepted', 'Open the link from the email and press a button on that page.'));
      }
      const pressed = new URLSearchParams(await readBody(req)).get('decision');
      if (pressed !== 'approve' && pressed !== 'reject') return sendPage(res, 400, messagePage('Not accepted', 'No button was pressed.'));
      const result = await desk.press(token, pressed);
      if (result !== 'recorded') return sendPage(res, REFUSED[result].status, messagePage(REFUSED[result].title, REFUSED[result].text));
      return pressed === 'approve'
        ? sendPage(
            res,
            200,
            messagePage(
              'Approved',
              'Your approval is recorded. The rules are checked once more, then the refund is made and the customer gets a reply.',
            ),
          )
        : sendPage(res, 200, messagePage('Declined', 'Your decision is recorded. No refund will be made, and the customer gets a reply.'));
    }
    const view = await desk.viewApproval(token);
    if (view?.state === 'open') return sendPage(res, 200, confirmPage(view));
    const refused = REFUSED[view?.state ?? 'altered'];
    sendPage(res, refused.status, messagePage(refused.title, refused.text));
  }

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = (req.url ?? '/').split('?')[0]!;
    const call = `${req.method} ${path}`;
    if (call === 'GET /health') return sendJson(res, 200, { ok: true, model: config.model.provider, modelName: config.model.name });
    if (call === 'POST /api/shops') return sendJson(res, 201, await desk.openShop());
    if (call === 'POST /api/requests') {
      const blocked = desk.blockedRegion();
      if (blocked) return sendJson(res, 451, { error: REGION_NOTICE[blocked] });
      const body = await readJson(req);
      const id = await desk.submit(body.customerId, body.message);
      desk.start(id).catch((error: Error) => console.error(`Could not start request ${id}: ${error.message}`));
      return sendJson(res, 202, { id });
    }
    const [, area, rest, ...more] = path.split('/');
    if (rest && more.length === 0) {
      if (area === 'approve' && ['GET', 'HEAD', 'POST'].includes(req.method ?? '')) return approvalPage(req, res, rest);
      if (area === 'steps' && req.method === 'POST') {
        if (!isWorkflow(req)) throw new DeskError(401, 'This address is for the workflow only.');
        return sendJson(res, 200, await step(rest, await readJson(req)));
      }
    }
    if (area === 'api' && rest === 'requests' && more.length === 1 && req.method === 'GET')
      return sendJson(res, 200, await desk.show(more[0]!));
    throw new DeskError(404, 'Not found.');
  }

  return createServer((req, res) => {
    route(req, res).catch((error: Error) => {
      if (res.headersSent) return void res.destroy();
      if (error instanceof DeskError) return sendJson(res, error.status, { error: error.message });
      if (error instanceof ModelError) return sendJson(res, 502, { error: error.message });
      console.error(error);
      sendJson(res, 500, { error: 'Something went wrong here.' });
    });
  });
}
