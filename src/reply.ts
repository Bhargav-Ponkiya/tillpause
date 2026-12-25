import { money, type RefusalCode } from './rules.ts';

export type Outcome = 'refunded' | 'refused' | 'rejected' | 'expired' | 'answered' | 'unclear';

export interface ReplyFacts {
  outcome: Outcome;
  orderId?: string;
  items?: string[];
  amountCents?: number;
  code?: RefusalCode;
  why?: string;
}

/** The sentence that says what happened. Code writes it and it closes every reply, so the model cannot misstate the result. */
export function decisionLine(f: ReplyFacts): string {
  const what = f.items?.length ? `${f.items.join(', ')} (order ${f.orderId})` : `order ${f.orderId}`;
  switch (f.outcome) {
    case 'refunded':
      return `Refund made: ${money(f.amountCents!)} for ${what}.`;
    case 'refused':
      return `No refund was made. ${f.why}`;
    case 'rejected':
      return `No refund was made. A person reviewed the request for ${what} and declined it.`;
    case 'expired':
      return `No refund was made. Nobody reviewed the request for ${what} in time. You can ask again.`;
    case 'unclear':
      return 'No refund was made. Please tell us the order number and which item you want refunded.';
    case 'answered':
      return 'No refund was made or requested.';
  }
}

export const fallbackText = (f: ReplyFacts): string =>
  f.outcome === 'answered' ? 'Thank you for your message. We could not write a full answer automatically.' : 'Thank you for your message.';

const AMOUNT = /[$€£₹]\s?\d[\d.,]*|\b\d[\d.,]*\s?(?:dollars?|usd|euros?|eur|pounds?|gbp|rupees?)\b/gi;
/** Any talk of paying back, in a few languages. After a refusal it is only accepted inside the phrases in `REFUSALS`. */
const PAYING_BACK =
  /refund|reimburs|repaid|repay|money back|pa(?:y|id) (?:you|back)|give you|send you \$|compensat|rembours|erstatt|zurückzahl|reembols|devolu|rimbors/i;
const PROMISES_EXTRA =
  /\d\s?%|\bvouchers?\b|\bcoupons?\b|\bpromo codes?\b|\bstore credit\b|\bgift cards?\b|\bfor free\b|\bfree of charge\b/i;
const PROMISES_MORE =
  /\breview(?:ed|ing)?\b|\bescalat|\b(?:will|we'll|going to) (?:check|look|get back|follow up|contact|be in touch|let you know)\b|\bhear from us\b/i;
/** Honest refusals, taken out before looking for promises. Each stops at the next comma or full stop. */
const REFUSALS =
  /\bno refund (?:was|has been|is) (?:made|issued|processed)(?: or requested)?\b|\b(?:do not|don't|cannot|can't|could not|unable to) (?:offer|issue|process|give|make|provide|confirm|refund)\b[^.,;:!?]{0,60}|\bcan only (?:offer|process|make) refunds?\b[^.,;:!?]{0,60}|\brefunds? (?:are|is) (?:only )?(?:possible|available)\b[^.,;:!?]{0,60}|\b(?:want|like) refunded\b/gi;
const CONTACT = /https?:|www\.|\S+@\S+\.\S+/i;

/**
 * Returns why a drafted reply must not be sent, or null. It is a list of patterns, so it can miss an odd wording;
 * that is why `decisionLine` is always added. A draft refused by mistake only costs a friendlier sentence.
 */
export function draftProblem(text: string, facts: ReplyFacts, knownCents: number[]): string | null {
  if (!text.trim()) return 'empty';
  if (text.length > 1_200) return 'too long';
  // Prices may only be named when answering a question. Next to a refusal they would read like an offer.
  const allowed = new Set(facts.outcome === 'refunded' ? [facts.amountCents] : facts.outcome === 'answered' ? knownCents : []);
  for (const match of text.match(AMOUNT) ?? []) {
    const cents = Math.round(Number(match.replace(/[^\d.]/g, '').replace(/\.$/, '')) * 100);
    if (!allowed.has(cents)) return 'names an amount that is not in the facts';
  }
  const claims = text.replace(decisionLine(facts), '').replace(REFUSALS, '');
  if (facts.outcome !== 'refunded' && PAYING_BACK.test(claims)) return 'promises a refund that was not made';
  if (PROMISES_EXTRA.test(claims)) return 'promises something the shop does not offer';
  if (PROMISES_MORE.test(text)) return 'promises that someone will follow up';
  if (CONTACT.test(text)) return 'contains a link or address';
  return null;
}

export const finalReply = (draft: string, facts: ReplyFacts): string => `${draft.trim()}\n\n${decisionLine(facts)}`;
