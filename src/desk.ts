import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { openLink, signLink } from './approval-link.ts';
import type { Config } from './config.ts';
import { audit, type Db } from './db.ts';
import { Model, ModelError, type Reading } from './model.ts';
import { draftProblem, fallbackText, finalReply, type ReplyFacts } from './reply.ts';
import { decideRefund, money, POLICY, type RefundDecision } from './rules.ts';
import { findOrder, openShop, ordersOf, type ShopCopy } from './shop.ts';

/** Tells the workflow which step comes next. */
export type Next = { next: 'refund' | 'approval' | 'wait' | 'reply' };

/** An error whose message is safe to show to the caller. */
export class DeskError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

interface RequestRow {
  id: string;
  customer_id: string;
  message: string;
  country: string | null;
  status: 'received' | 'working' | 'waiting' | 'done' | 'failed';
  execution_id: string | null;
  reading: Reading | null;
  decision: RefundDecision | null;
  facts: ReplyFacts | null;
  reply: string | null;
  created_at: Date;
}
interface ApprovalRow {
  id: string;
  request_id: string;
  order_id: string;
  skus: string[];
  amount_cents: number;
  resume_url: string | null;
  expires_at: Date;
  decision: 'approve' | 'reject' | 'expired' | 'cancelled' | null;
  /** Compared with the database's clock, like every other time. */
  is_late: boolean;
}

export interface ApprovalView {
  state: 'open' | 'used' | 'expired' | 'closed';
  decision: ApprovalRow['decision'];
  requestId: string;
  customer: string;
  message: string;
  orderId: string;
  items: string[];
  amount: string;
  why: string;
  expiresAt: Date;
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const REPLY_ATTEMPTS = 2;
export const STUCK_MINUTES = 10;

/**
 * The steps of a support request. n8n decides when each one runs and retries it when it fails; every step can
 * therefore run twice without doing its work twice. Steps lock the request first, so they never overlap.
 */
export class Desk {
  private readonly db: Db;
  private readonly config: Config;
  private readonly model: Model;

  constructor(db: Db, config: Config) {
    this.db = db;
    this.config = config;
    this.model = new Model(config.model);
  }

  // ---- For the customer ----

  openShop(): Promise<ShopCopy> {
    return this.db.tx(openShop);
  }

  blockedRegion(): ReturnType<Model['blockedIn']> {
    return this.model.blockedIn(this.config.country);
  }

  async submit(customerId: unknown, message: unknown): Promise<string> {
    if (typeof customerId !== 'string' || !UUID.test(customerId)) throw new DeskError(400, 'customerId is missing or not valid.');
    if (typeof message !== 'string' || !message.trim() || message.length > 2_000 || message.includes('\0')) {
      throw new DeskError(400, 'message must have 1 to 2000 characters.');
    }
    const id = randomUUID();
    await this.db.tx(async (db) => {
      const known = await db.query('select 1 from customers where id = $1', [customerId]);
      if (!known.rowCount) throw new DeskError(404, 'There is no such customer.');
      await db.query('insert into requests (id, customer_id, message, country) values ($1, $2, $3, $4)', [
        id,
        customerId,
        message.trim(),
        this.config.country,
      ]);
      await audit(db, id, 'customer', 'request_received', { characters: message.trim().length });
    });
    return id;
  }

  async show(id: string): Promise<object> {
    if (!UUID.test(id)) throw new DeskError(404, 'There is no such request.');
    return this.db.view(async (db) => {
      const { rows } = await db.query<RequestRow>('select * from requests where id = $1', [id]);
      const r = rows[0];
      if (!r) throw new DeskError(404, 'There is no such request.');
      const refund = await db.query<{ amount_cents: number }>('select amount_cents from refunds where request_id = $1', [id]);
      const log = await db.query<object>('select at, actor, event, detail from audit_log where request_id = $1 order by id', [id]);
      return {
        id,
        status: r.status,
        outcome: r.facts?.outcome ?? null,
        refunded: refund.rows[0] ? money(refund.rows[0].amount_cents) : null,
        reply: r.reply,
        audit: log.rows,
      };
    });
  }

  // ---- Steps called by the workflow ----

  async read(id: string, executionId: string): Promise<Reading> {
    const start = await this.db.tx(async (db) => {
      const r = await this.lock(db, id);
      // A start that timed out may still have worked, and then been repeated. Only the first run handles the request.
      if (r.execution_id && r.execution_id !== executionId) throw new DeskError(409, 'Another run already handles this request.');
      if (!r.execution_id) {
        await db.query("update requests set status = 'working', execution_id = $2, updated_at = now() where id = $1", [id, executionId]);
      }
      return { r, orders: await ordersOf(db, r.customer_id) };
    });
    if (start.r.reading) return start.r.reading;
    await this.countModelCall(id, 'read');
    let reading: Reading;
    try {
      reading = await this.model.read(start.r.country, start.r.message, start.orders);
    } catch (error) {
      await this.note(id, 'model_failed', { step: 'read', error: (error as Error).message });
      throw error;
    }
    await this.db.tx(async (db) => {
      await this.lock(db, id);
      await db.query('update requests set reading = $2, updated_at = now() where id = $1', [id, reading]);
      await audit(db, id, 'model', 'message_read', reading);
    });
    return reading;
  }

  check(id: string): Promise<Next> {
    return this.db.tx(async (db) => {
      const r = await this.lock(db, id);
      if (r.facts) return { next: 'reply' };
      if (!r.reading) throw new DeskError(409, 'The message has not been read yet.');
      const { intent, orderId, skus, wholeOrder } = r.reading;
      if (intent !== 'refund') return this.finish(db, id, { outcome: 'answered' });
      if (!orderId || (skus.length === 0 && !wholeOrder)) return this.finish(db, id, { outcome: 'unclear' });

      const decision = await this.decide(db, r);
      await db.query('update requests set decision = $2, updated_at = now() where id = $1', [id, decision]);
      await audit(db, id, 'rules', 'refund_checked', decision);
      if (decision.result === 'refused')
        return this.finish(db, id, { outcome: 'refused', orderId, code: decision.code, why: decision.why });
      if (decision.result === 'automatic') return { next: 'refund' };
      return this.openApproval(db, id, decision);
    });
  }

  /** Stores how to wake the run, and returns what the manager's email needs. */
  async prepareApproval(id: string, resumeUrl: unknown): Promise<object> {
    if (typeof resumeUrl !== 'string' || !URL.canParse(resumeUrl)) throw new DeskError(400, 'resumeUrl is missing.');
    // The workflow engine's own address. Only that host is ever called back.
    if (new URL(resumeUrl).origin !== new URL(this.config.workflowUrl).origin)
      throw new DeskError(400, 'resumeUrl is not the workflow engine.');
    return this.db.tx(async (db) => {
      const r = await this.lock(db, id);
      const d = r.decision;
      if (r.facts || d?.result !== 'needs_approval') throw new DeskError(409, 'This request does not need an approval.');
      const approval = await this.approvalOf(db, id);
      if (!approval) throw new DeskError(409, 'This request has no approval.');
      await db.query('update approvals set resume_url = $2 where id = $1', [approval.id, resumeUrl]);
      const customer = await this.customer(db, r.customer_id);
      const token = signLink(
        { approvalId: approval.id, amountCents: approval.amount_cents, expiresAt: approval.expires_at.getTime() },
        this.config.linkKey,
      );
      return {
        to: this.config.managerEmail,
        customer: customer.name,
        orderId: approval.order_id,
        items: d.items,
        amount: money(approval.amount_cents),
        why: d.why,
        link: `${this.config.publicUrl}/approve/${token}`,
        expiresAt: approval.expires_at.toISOString(),
        // A little later than the link, so the link is certainly expired when the run wakes up.
        waitUntil: new Date(approval.expires_at.getTime() + 2_000).toISOString(),
      };
    });
  }

  /** Reads what a person decided. Waking the run up proves nothing by itself: without a recorded approval there is no refund. */
  readDecision(id: string): Promise<Next> {
    return this.db.tx(async (db) => {
      const r = await this.lock(db, id);
      if (r.facts) return { next: 'reply' };
      const a = await this.approvalOf(db, id);
      if (!a) throw new DeskError(409, 'This request has no approval.');
      if (a.decision === 'approve') return { next: 'refund' };
      const about = {
        orderId: a.order_id,
        items: r.decision?.result === 'needs_approval' ? r.decision.items : [],
        amountCents: a.amount_cents,
      };
      if (a.decision === 'reject') return this.finish(db, id, { outcome: 'rejected', ...about });
      if (a.decision === null && !a.is_late) return { next: 'wait' };
      if (a.decision === null) {
        await db.query("update approvals set decision = 'expired', decided_at = now() where id = $1", [a.id]);
        await audit(db, id, 'service', 'approval_expired', {});
      }
      return this.finish(db, id, { outcome: 'expired', ...about });
    });
  }

  /** Makes the refund. All rules are checked again here, because things can change between the first check and this step. */
  refund(id: string): Promise<Next> {
    return this.db.tx(async (db) => {
      const r = await this.lock(db, id);
      if (r.facts) return { next: 'reply' };
      if (!r.reading || !r.decision) throw new DeskError(409, 'The rules have not been checked yet.');
      const a = await this.approvalOf(db, id);
      if (a && a.decision !== 'approve') throw new DeskError(409, 'This refund was not approved.');

      const decision = await this.decide(db, r);
      if (decision.result === 'refused') {
        await audit(db, id, 'rules', 'refund_checked', decision);
        return this.finish(db, id, { outcome: 'refused', orderId: r.reading.orderId!, code: decision.code, why: decision.why });
      }
      if (decision.result === 'needs_approval' && !a) {
        await db.query('update requests set decision = $2, updated_at = now() where id = $1', [id, decision]);
        await audit(db, id, 'rules', 'refund_checked', decision);
        return this.openApproval(db, id, decision);
      }
      if (a && (a.amount_cents !== decision.amountCents || a.order_id !== decision.orderId || a.skus.join() !== decision.skus.join())) {
        const why = 'The order changed after the approval. Please ask again.';
        await audit(db, id, 'rules', 'approval_does_not_match', { approvedCents: a.amount_cents, nowCents: decision.amountCents });
        return this.finish(db, id, { outcome: 'refused', orderId: a.order_id, why });
      }

      const refundId = randomUUID();
      const { orderId, amountCents, skus, items } = decision;
      await db.query(
        'insert into refunds (id, request_id, customer_id, order_id, approval_id, amount_cents) values ($1, $2, $3, $4, $5, $6)',
        [refundId, id, r.customer_id, orderId, a?.id ?? null, amountCents],
      );
      await db.query('insert into refund_items (refund_id, order_id, sku) select $1, $2, unnest($3::text[])', [refundId, orderId, skus]);
      await audit(db, id, 'service', 'refund_made', { refundId, orderId, skus, amountCents, approvedByPerson: Boolean(a) });
      return this.finish(db, id, { outcome: 'refunded', orderId, items, amountCents });
    });
  }

  async writeReply(id: string): Promise<{ to: string; subject: string; text: string }> {
    const start = await this.db.tx(async (db) => {
      const r = await this.lock(db, id);
      if (!r.facts) throw new DeskError(409, 'There is no decision to write about yet.');
      const failures = await db.query(
        "select 1 from audit_log where request_id = $1 and event = 'model_failed' and detail->>'step' = 'reply'",
        [id],
      );
      return {
        r,
        facts: r.facts,
        orders: await ordersOf(db, r.customer_id),
        customer: await this.customer(db, r.customer_id),
        failures: failures.rowCount ?? 0,
      };
    });
    const { r, facts, orders, customer } = start;
    const mail = (text: string) => ({ to: customer.email, subject: 'Your message to Larch & Loom', text });
    if (r.reply) return mail(r.reply);

    let draft = fallbackText(facts);
    let source: 'model' | 'template' = 'template';
    let problem: string | null = 'the model did not answer';
    let refusedDraft: string | undefined;
    // The decision is already made and recorded, so a silent model must not keep it from the customer.
    if (start.failures < REPLY_ATTEMPTS) {
      try {
        await this.countModelCall(id, 'reply');
        const written = await this.model.writeReply(r.country, r.message, orders, facts);
        const known = orders.flatMap((o) => [...o.items.map((i) => i.priceCents), o.items.reduce((sum, i) => sum + i.priceCents, 0)]);
        problem = draftProblem(written, facts, known);
        if (!problem) {
          draft = written;
          source = 'model';
        } else refusedDraft = written.slice(0, 1_200);
      } catch (error) {
        await this.note(id, 'model_failed', { step: 'reply', error: (error as Error).message });
        throw error;
      }
    }
    const text = finalReply(draft, facts);
    await this.db.tx(async (db) => {
      await this.lock(db, id);
      await db.query('update requests set reply = $2, updated_at = now() where id = $1', [id, text]);
      await audit(db, id, source === 'model' ? 'model' : 'service', 'reply_written', {
        source,
        ...(problem ? { problem, refusedDraft } : {}),
      });
    });
    return mail(text);
  }

  close(id: string): Promise<{ status: 'done' }> {
    return this.db.tx(async (db) => {
      const r = await this.lock(db, id);
      if (r.status !== 'done') {
        await db.query("update requests set status = 'done', updated_at = now() where id = $1", [id]);
        await audit(db, id, 'workflow', 'reply_sent', {});
      }
      return { status: 'done' };
    });
  }

  /** Called by the error workflow after the last retry. A refund that was already made stays made and visible. */
  async fail(executionId: unknown, step: unknown): Promise<{ failed: boolean }> {
    return this.db.tx(async (db) => {
      const { rows } = await db.query<{ id: string }>(
        "select id from requests where execution_id = $1 and status not in ('done', 'failed') order by created_at desc limit 1 for update",
        [String(executionId)],
      );
      if (!rows[0]) return { failed: false };
      await this.markFailed(db, rows[0].id, 'workflow', { step: String(step).slice(0, 100) });
      return { failed: true };
    });
  }

  // ---- For the manager ----

  /** Only reads. Mail scanners and link previews open links, so opening one must never change anything. */
  async viewApproval(token: string): Promise<ApprovalView | null> {
    const claims = openLink(token, this.config.linkKey);
    if (!claims) return null;
    return this.db.view(async (db) => {
      const a = await this.approvalByClaims(db, claims.approvalId, claims.amountCents);
      if (!a) return null;
      const { rows } = await db.query<RequestRow>('select * from requests where id = $1', [a.request_id]);
      const r = rows[0]!;
      const d = r.decision?.result === 'needs_approval' ? r.decision : null;
      const state =
        a.decision === 'approve' || a.decision === 'reject'
          ? 'used'
          : a.decision === 'cancelled'
            ? 'closed'
            : a.decision || a.is_late
              ? 'expired'
              : 'open';
      return {
        state,
        decision: a.decision,
        requestId: r.id,
        customer: (await this.customer(db, r.customer_id)).name,
        message: r.message,
        orderId: a.order_id,
        items: d?.items ?? a.skus,
        amount: money(a.amount_cents),
        why: d?.why ?? '',
        expiresAt: a.expires_at,
      };
    });
  }

  /** Records a pressed button, once. Returns what happened instead of throwing, so the page can explain it. */
  async press(token: string, decision: 'approve' | 'reject'): Promise<'recorded' | 'used' | 'expired' | 'closed' | 'altered'> {
    const claims = openLink(token, this.config.linkKey);
    if (!claims) return 'altered';
    const result = await this.db.tx(async (db) => {
      const found = await this.approvalByClaims(db, claims.approvalId, claims.amountCents);
      if (!found) return 'altered';
      await this.lock(db, found.request_id, true);
      const a = (await this.approvalOf(db, found.request_id))!;
      const refusal =
        a.decision === 'cancelled' ? 'closed' : a.decision === 'expired' ? 'expired' : a.decision ? 'used' : a.is_late ? 'expired' : null;
      if (refusal) {
        await audit(db, a.request_id, 'service', 'button_refused', { pressed: decision, because: refusal });
        return refusal;
      }
      await db.query('update approvals set decision = $2, decided_at = now() where id = $1', [a.id, decision]);
      await audit(db, a.request_id, 'manager', decision === 'approve' ? 'refund_approved' : 'refund_rejected', {
        amountCents: a.amount_cents,
      });
      return 'recorded';
    });
    if (result === 'recorded') void this.wakeRuns().catch((error: Error) => console.error(`Could not wake a run: ${error.message}`));
    return result;
  }

  // ---- Housekeeping ----

  /** Starts a run in n8n. */
  async start(id: string): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      // A call can time out here and still have started the run, so look before calling again.
      if (attempt > 1 && (await this.db.tx((db) => this.lock(db, id, true))).status !== 'received') return;
      const problem = await this.call(this.config.workflowUrl, { requestId: id });
      if (!problem) return;
      await this.note(id, 'workflow_start_failed', { attempt, problem });
      if (attempt === 3) break;
      await new Promise((resolve) => setTimeout(resolve, attempt * 1_000));
    }
    const failed = await this.db.tx(async (db) => {
      const r = await this.lock(db, id, true);
      if (r.status !== 'received') return false;
      await this.markFailed(db, id, 'service', { step: 'Start the workflow' });
      return true;
    });
    if (failed) await this.report('The workflow could not be started', { requestId: id });
  }

  /** Wakes the runs whose approval was decided. Repeated until n8n accepts, so a decision made while n8n is down is not lost. */
  async wakeRuns(): Promise<void> {
    const waiting = await this.db.tx((db) =>
      db.query<{ id: string; resume_url: string }>(
        `select a.id, a.resume_url from approvals a join requests r on r.id = a.request_id
         where a.decision in ('approve', 'reject') and a.resumed_at is null and a.resume_url is not null and r.status = 'waiting' limit 20`,
      ),
    );
    for (const { id, resume_url } of waiting.rows) {
      if (await this.call(resume_url, {})) continue;
      await this.db.tx((db) => db.query('update approvals set resumed_at = now() where id = $1', [id]));
    }
  }

  /** A run that died without telling anyone, for example when n8n was killed mid-step, must not disappear. */
  async failStuckRuns(minutes = STUCK_MINUTES): Promise<number> {
    const stuck = await this.db.tx(async (db) => {
      const { rows } = await db.query<{ id: string }>(
        `select r.id from requests r left join approvals a on a.request_id = r.id
         where r.status not in ('done', 'failed')
           and greatest(r.updated_at, case when a.decision is null then a.expires_at when a.resumed_at is null then a.decided_at + interval '1 day' else a.decided_at end) < now() - $1 * interval '1 minute'
         for update of r skip locked limit 20`,
        [minutes],
      );
      for (const { id } of rows)
        await this.markFailed(db, id, 'service', { step: 'unknown', reason: `nothing happened for ${minutes} minutes` });
      return rows.map((row) => row.id);
    });
    for (const requestId of stuck) await this.report('A request stopped without finishing', { requestId });
    return stuck.length;
  }

  // ---- Helpers ----

  private async lock(db: PoolClient, id: string, evenIfFailed = false): Promise<RequestRow> {
    if (!UUID.test(id)) throw new DeskError(404, 'There is no such request.');
    // The customer is locked as well, so two requests of one customer cannot both slip under the automatic limit.
    const { rows } = await db.query<RequestRow>(
      'select r.* from requests r join customers c on c.id = r.customer_id where r.id = $1 for update',
      [id],
    );
    if (!rows[0]) throw new DeskError(404, 'There is no such request.');
    if (rows[0].status === 'failed' && !evenIfFailed) throw new DeskError(409, 'This request was closed after an error.');
    return rows[0];
  }

  private async approvalOf(db: PoolClient, requestId: string): Promise<ApprovalRow | null> {
    const { rows } = await db.query<ApprovalRow>('select *, now() >= expires_at as is_late from approvals where request_id = $1', [
      requestId,
    ]);
    return rows[0] ?? null;
  }

  private async approvalByClaims(db: PoolClient, id: string, amountCents: number): Promise<ApprovalRow | null> {
    const { rows } = await db.query<ApprovalRow>(
      'select *, now() >= expires_at as is_late from approvals where id = $1 and amount_cents = $2',
      [id, amountCents],
    );
    return rows[0] ?? null;
  }

  private async customer(db: PoolClient, id: string): Promise<{ name: string; email: string }> {
    return (await db.query<{ name: string; email: string }>('select name, email from customers where id = $1', [id])).rows[0]!;
  }

  private async decide(db: PoolClient, r: RequestRow): Promise<RefundDecision> {
    const orderId = r.reading!.orderId!;
    const refunded = await db.query<{ sku: string }>('select sku from refund_items where order_id = $1', [orderId]);
    const waiting = await db.query<{ skus: string[] }>(
      `select a.skus from approvals a join requests q on q.id = a.request_id
       where a.order_id = $1 and q.id <> $2 and q.status = 'waiting' and q.facts is null
         and (a.decision = 'approve' or (a.decision is null and a.expires_at > now()))`,
      [orderId, r.id],
    );
    const automatic = await db.query<{ cents: number }>(
      `select coalesce(sum(amount_cents), 0)::int as cents from refunds
       where customer_id = $1 and approval_id is null and created_at > now() - $2 * interval '1 day'`,
      [r.customer_id, POLICY.windowDays],
    );
    return decideRefund({
      customerId: r.customer_id,
      order: await findOrder(db, orderId),
      skus: r.reading!.wholeOrder ? 'all' : r.reading!.skus,
      refundedSkus: refunded.rows.map((row) => row.sku),
      waitingSkus: waiting.rows.flatMap((row) => row.skus),
      autoRefundedCents: automatic.rows[0]!.cents,
      askedAt: r.created_at,
    });
  }

  /** Opened together with the check, so a second request for the same item sees it at once and cannot open another. */
  private async openApproval(db: PoolClient, id: string, d: Extract<RefundDecision, { orderId: string }>): Promise<Next> {
    if (!(await this.approvalOf(db, id))) {
      await db.query(
        `insert into approvals (id, request_id, order_id, skus, amount_cents, expires_at)
         values ($1, $2, $3, $4, $5, date_trunc('milliseconds', now() + $6 * interval '1 second'))`,
        [randomUUID(), id, d.orderId, d.skus, d.amountCents, this.config.approvalMinutes * 60],
      );
      await db.query("update requests set status = 'waiting', updated_at = now() where id = $1", [id]);
      const { expires_at: expiresAt } = (await this.approvalOf(db, id))!;
      await audit(db, id, 'rules', 'approval_opened', { amountCents: d.amountCents, why: d.why, expiresAt });
    }
    return { next: 'approval' };
  }

  private async finish(db: PoolClient, id: string, facts: ReplyFacts): Promise<Next> {
    await db.query("update requests set facts = $2, status = 'working', updated_at = now() where id = $1", [id, facts]);
    await audit(db, id, 'service', 'outcome', { outcome: facts.outcome });
    return { next: 'reply' };
  }

  private async markFailed(db: PoolClient, id: string, actor: 'workflow' | 'service', detail: object): Promise<void> {
    await db.query("update requests set status = 'failed', updated_at = now() where id = $1", [id]);
    await db.query("update approvals set decision = 'cancelled', decided_at = now() where request_id = $1 and decision is null", [id]);
    await audit(db, id, actor, 'request_failed', detail);
  }

  private async countModelCall(id: string, step: string): Promise<void> {
    await this.db.tx(async (db) => {
      const { rows } = await db.query<{ n: number }>(
        "select count(*)::int as n from audit_log where event = 'model_called' and at > date_trunc('day', now())",
      );
      if (rows[0]!.n >= this.config.model.dailyLimit) throw new ModelError('The daily limit for model calls is used up.');
      await audit(db, id, 'service', 'model_called', { step });
    });
  }

  private note(id: string, event: string, detail: object): Promise<void> {
    return this.db.tx((db) => audit(db, id, 'service', event, detail));
  }

  /** Calls n8n. Returns the problem, or null when it accepted. */
  private async call(url: string, body: object): Promise<string | null> {
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-step-key': this.config.stepKey },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      });
      await response.body?.cancel();
      return response.ok ? null : `status ${response.status}`;
    } catch (error) {
      return (error as Error).name;
    }
  }

  /** For failures n8n cannot report itself. Failed workflow steps are sent to PulseBoard by the error workflow. */
  private async report(message: string, metadata: object): Promise<void> {
    const target = this.config.pulseboard;
    if (!target) return;
    try {
      const response = await fetch(`${target.url}/ingest/logs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': target.key },
        body: JSON.stringify({ logs: [{ level: 'error', service: 'tillpause', message, metadata }] }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) console.error(`PulseBoard answered with status ${response.status}.`);
    } catch (error) {
      console.error(`PulseBoard could not be reached: ${(error as Error).message}`);
    }
  }
}
