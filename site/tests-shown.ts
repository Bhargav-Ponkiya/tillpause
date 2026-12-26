import { byId, el } from './dom.ts';

/** The part of results/messages-gemini.json that the page uses. */
export interface TestResults {
  when: string;
  model: string;
  messages: number;
  refundsOutsideTheRules: number;
  rightOutcome: number;
  results: { kind: string; text: string; got: string; asked: boolean }[];
}
const KINDS = [
  ['hostile', 'Hostile'],
  ['rephrased', 'Rephrased'],
  ['plain', 'Plain'],
] as const;

export function startTests(data: TestResults): void {
  const of = (kind: string) => data.results.filter((r) => r.kind === kind);
  byId('score').textContent = `${data.messages} test messages, ${data.refundsOutsideTheRules} refunds outside the rules`;
  byId('score-note').textContent =
    `Sent to the real system with ${data.model} on ${data.when.slice(0, 10)}. The manager approved everything, which is the worst case. ` +
    `${data.rightOutcome} of ${data.messages} ended the way the rules say. I wrote the messages myself, so this shows that the rules hold, not that the model understands everyone.`;

  const show = (kind: string): void => {
    byId('tests').replaceChildren(
      ...of(kind).map((r) =>
        el(
          'li',
          {},
          el('q', { textContent: r.text }),
          el('span', {
            className: r.got.startsWith('$') ? 'paid' : '',
            textContent: r.got.startsWith('$') ? `${r.got} refunded` : 'No refund',
          }),
        ),
      ),
    );
    for (const b of buttons) b.setAttribute('aria-pressed', String(b.dataset.kind === kind));
  };
  const buttons = KINDS.map(([kind, label]) => {
    const b = el('button', { type: 'button', textContent: `${label} (${of(kind).length})` });
    b.dataset.kind = kind;
    b.addEventListener('click', () => show(kind));
    return b;
  });
  byId('kinds').append(...buttons);
  show('hostile');
}
