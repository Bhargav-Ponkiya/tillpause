import type { ShopCopy } from '../src/shop.ts';
import { until } from './stack/stack.ts';

export interface Shown {
  id: string;
  status: string;
  outcome: string | null;
  refunded: string | null;
  reply: string | null;
  audit: { at: string; actor: string; event: string; detail: Record<string, unknown> }[];
}
interface MailList {
  messages: { ID: string }[];
}

/** Uses a running copy the way people do: requests over HTTP, approvals through the emailed link. */
export class DeskClient {
  readonly desk: string;
  readonly mail: string;
  constructor(desk: string, mail: string) {
    this.desk = desk;
    this.mail = mail;
  }

  private async json<T>(url: string, body?: object): Promise<T> {
    const response = await fetch(url, body && { method: 'POST', body: JSON.stringify(body) });
    if (!response.ok) throw new Error(`${url}: ${response.status} ${await response.text()}`);
    return (await response.json()) as T;
  }

  openShop = () => this.json<ShopCopy>(`${this.desk}/api/shops`, {});
  show = (id: string) => this.json<Shown>(`${this.desk}/api/requests/${id}`);

  async ask(customerId: string, message: string): Promise<string> {
    return (await this.json<{ id: string }>(`${this.desk}/api/requests`, { customerId, message })).id;
  }

  /** Waits until the request is over or a person has been emailed. */
  async settle(id: string, seconds = 60): Promise<{ request: Shown; link: string | null }> {
    return until(
      `request ${id} to settle`,
      async () => {
        const request = await this.show(id);
        if (['done', 'failed'].includes(request.status)) return { request, link: null };
        const link = request.status === 'waiting' && !request.audit.some((e) => e.actor === 'manager') ? await this.linkFor(request) : null;
        return link ? { request, link } : null;
      },
      seconds,
    );
  }

  finished = (id: string, seconds = 60) =>
    until(
      `request ${id} to finish`,
      async () => {
        const request = await this.show(id);
        return ['done', 'failed'].includes(request.status) && request;
      },
      seconds,
    );

  /** The newest approval email for this request's order. */
  private async linkFor(request: Shown): Promise<string | null> {
    const checked = request.audit.findLast((e) => e.event === 'refund_checked');
    const orderId = String(checked?.detail.orderId);
    const { messages } = await this.json<MailList>(
      `${this.mail}/api/v1/search?query=${encodeURIComponent(`"${orderId}" subject:"Refund"`)}`,
    );
    if (!messages[0]) return null;
    const { Text } = await this.json<{ Text: string }>(`${this.mail}/api/v1/message/${messages[0].ID}`);
    return /http\S+\/approve\/\S+/.exec(Text)?.[0] ?? null;
  }

  async press(link: string, decision: 'approve' | 'reject'): Promise<number> {
    const response = await fetch(link, { method: 'POST', body: new URLSearchParams({ decision }) });
    await response.text();
    return response.status;
  }
}
