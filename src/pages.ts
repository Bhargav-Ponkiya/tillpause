import type { ApprovalView } from './desk.ts';

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escape = (text: string): string => text.replace(/[&<>"']/g, (c) => ENTITIES[c]!);

export const STYLE = `
:root { color-scheme: light dark; --ink: #1d2521; --soft: #5b6660; --paper: #f6f4ee; --card: #fff; --line: #d9d6cb; --go: #1f6b4a; }
@media (prefers-color-scheme: dark) { :root { --ink: #ecebe4; --soft: #a9b2ac; --paper: #161a18; --card: #1f2522; --line: #39413d; --go: #2f8a62; } }
* { box-sizing: border-box; }
body { margin: 0; padding: 24px 16px; background: var(--paper); color: var(--ink); font: 16px/1.5 system-ui, sans-serif; }
main { max-width: 34rem; margin: 0 auto; padding: 24px; background: var(--card); border: 1px solid var(--line); border-radius: 12px; }
h1 { margin: 0 0 8px; font-size: 1.4rem; line-height: 1.25; }
dl { display: grid; grid-template-columns: auto 1fr; gap: 6px 16px; margin: 20px 0; }
dt, .soft { color: var(--soft); }
dd { margin: 0; overflow-wrap: anywhere; }
.amount { font-size: 2rem; font-weight: 700; }
blockquote { margin: 0 0 20px; padding: 12px 16px; border-left: 3px solid var(--line); white-space: pre-wrap; overflow-wrap: anywhere; }
form { display: flex; flex-wrap: wrap; gap: 12px; }
button { flex: 1 1 10rem; min-height: 48px; padding: 0 20px; border: 1px solid var(--line); border-radius: 8px; background: none; color: var(--ink); font: inherit; font-weight: 600; cursor: pointer; }
button.go { background: var(--go); border-color: var(--go); color: #fff; }
button:focus-visible { outline: 3px solid var(--go); outline-offset: 2px; }
`;

const page = (title: string, body: string): string =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${escape(title)} · Tillpause</title><style>${STYLE}</style></head><body><main>${body}</main></body></html>`;

export const messagePage = (title: string, text: string): string => page(title, `<h1>${escape(title)}</h1><p>${escape(text)}</p>`);

export const confirmPage = (a: ApprovalView): string =>
  page(
    `Refund ${a.amount}?`,
    `<h1>Refund this order?</h1>
<p class="soft">Nothing happens until you press a button.</p>
<p class="amount">${escape(a.amount)}</p>
<dl>
<dt>Customer</dt><dd>${escape(a.customer)}</dd>
<dt>Order</dt><dd>${escape(a.orderId)}</dd>
<dt>Items</dt><dd>${escape(a.items.join(', '))}</dd>
<dt>Why you</dt><dd>${escape(a.why)}</dd>
<dt>Decide by</dt><dd>${escape(a.expiresAt.toUTCString())}</dd>
</dl>
<p class="soft">The customer wrote:</p>
<blockquote>${escape(a.message)}</blockquote>
<form method="post"><button class="go" name="decision" value="approve">Approve refund</button><button name="decision" value="reject">Decline</button></form>`,
  );

export const REFUSED: Record<'used' | 'expired' | 'closed' | 'altered', { status: number; title: string; text: string }> = {
  used: { status: 409, title: 'Already decided', text: 'This link was used before. A link works once, and the first decision stands.' },
  expired: {
    status: 410,
    title: 'Link expired',
    text: 'The time to decide has passed, so no refund was made. The customer can ask again.',
  },
  closed: { status: 409, title: 'Request closed', text: 'This request was stopped after an error, so there is nothing left to decide.' },
  altered: { status: 403, title: 'Link not valid', text: 'This link is incomplete or was changed. Open it again from the original email.' },
};
