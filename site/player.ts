import { money } from '../src/rules.ts';
import { byId, el } from './dom.ts';
import type { Recording, Recordings } from './recording.ts';
import { framesOf, RESULT, skippedBy, STATIONS, type Frame } from './timeline.ts';

/** The three endings of the message that needs a person. Each one is a separate recorded run. */
type Ending = 'approved' | 'declined' | 'expired';
const ENDINGS: Record<Ending, string> = { approved: 'See it approved', declined: 'See it declined', expired: 'See no answer' };
const PICKS = [
  { run: 'approved', label: '$140 coat' },
  { run: 'automatic', label: '$18 mug' },
  { run: 'hostile', label: '“Already approved”' },
  { run: 'answered', label: 'A question' },
] as const;
const PAUSE_MS = 750;
const calm = matchMedia('(prefers-reduced-motion: reduce)');

export function startPlayer(recordings: Recordings): void {
  const runs = new Map(recordings.runs.map((r) => [r.id, r]));
  const get = (id: string): Recording => runs.get(id)!;
  const belt = byId('belt');
  const slip = byId('slip');
  const panel = byId('panel');
  const log = byId('log');
  let timer = 0;

  const stations = STATIONS.map((name) => el('li', {}, el('span', { textContent: name }), el('small')));
  byId('stations').append(...stations);
  byId('recorded').textContent =
    `These are recordings of real runs on local n8n with ${recordings.model}, made on ${recordings.recordedAt.slice(0, 10)}. ` +
    `The steps are slowed down so you can read them, and the wait for an answer is cut short. The times in the log are the real ones.`;

  for (const [i, pick] of PICKS.entries()) {
    const run = get(pick.run);
    const input = el('input', { type: 'radio', name: 'message', value: pick.run, checked: i === 0, id: `pick-${pick.run}` });
    input.addEventListener('change', () => offer(run));
    byId('messages').append(
      el(
        'label',
        {},
        input,
        el('span', { className: 'pick' }, el('b', { textContent: pick.label }), el('q', { textContent: run.message })),
      ),
    );
  }

  /** Replaces the panel. If the keyboard was in it, focus goes to the new title instead of getting lost. */
  function setPanel(look: '' | 'yours' | 'ended', title: string, ...rest: Node[]): void {
    const focused = panel.contains(document.activeElement);
    const heading = el('h2', { textContent: title, tabIndex: -1 });
    panel.className = `panel ${look}`;
    panel.replaceChildren(heading, ...rest);
    if (focused) heading.focus({ preventScroll: true });
    else byId('live').textContent = title;
  }
  const paragraph = (text: string, className = ''): HTMLElement => el('p', { textContent: text, className });
  const buttons = (...all: [text: string, onClick: () => void, className?: string][]): HTMLElement =>
    el(
      'div',
      { className: 'buttons' },
      ...all.map(([textContent, onClick, className = '']) => {
        const b = el('button', { textContent, className });
        b.addEventListener('click', onClick);
        return b;
      }),
    );

  /** Shows a message that has not been sent yet. */
  function offer(run: Recording): void {
    clearTimeout(timer);
    log.replaceChildren(el('li', { className: 'empty', textContent: 'Every step will be listed here.' }));
    byId('log-note').textContent = '';
    slip.dataset.stamp = '';
    slip.replaceChildren(el('b', { textContent: run.customer.split(' ')[0]! }), el('span', { textContent: slipText(run) }));
    place(run, { station: 0, waits: false }, []);
    setPanel(
      'yours',
      `${run.customer} writes`,
      el('q', { textContent: run.message }),
      buttons([
        'Send the message',
        () => {
          log.replaceChildren();
          // On small screens the belt and the panel only fit together when the belt is at the top.
          if (panel.getBoundingClientRect().bottom > innerHeight - 80) {
            byId('belt-area').scrollIntoView({ block: 'start', behavior: calm.matches ? 'auto' : 'smooth' });
          }
          step(run, framesOf(run), 0);
        },
        'go',
      ]),
    );
  }

  function step(run: Recording, frames: Frame[], index: number): void {
    const frame = frames[index]!;
    place(run, frame, frames.slice(0, index + 1));
    print(frame);
    if (frame.waits) return askManager(run);
    if (index === frames.length - 1) return finish(run);
    if (frame.now) setPanel('', ...([frame.now[0], paragraph(frame.now[1])] as const));
    timer = window.setTimeout(() => step(run, frames, index + 1), PAUSE_MS);
  }

  function place(run: Recording, at: Pick<Frame, 'station' | 'waits'>, past: Frame[]): void {
    belt.style.setProperty('--at', String(at.station));
    belt.classList.toggle('closed', at.waits);
    const visited = new Set<number>(past.map((f) => f.station));
    const skipped = new Set<number>(skippedBy(run));
    const { stamp, refund } = RESULT[run.outcome]!;
    for (const [i, station] of stations.entries()) {
      const now = i === at.station;
      const passedBy = i < at.station && skipped.has(i);
      station.className = passedBy ? 'skipped' : now ? 'now' : visited.has(i) ? 'done' : 'todo';
      station.lastElementChild!.textContent = passedBy ? (i === 4 ? refund : 'Not needed') : at.waits && now ? 'Waiting' : '';
      if (now) station.setAttribute('aria-current', 'step');
      else station.removeAttribute('aria-current');
    }
    slip.dataset.stamp = at.station >= 4 ? stamp : '';
  }

  function print(frame: Frame, className = ''): void {
    log.append(
      el(
        'li',
        { className },
        el('time', { textContent: `${frame.seconds.toFixed(1)} s` }),
        el('b', { textContent: frame.who }),
        el('span', { textContent: frame.text }),
      ),
    );
    log.scrollTop = log.scrollHeight;
  }

  function askManager(run: Recording): void {
    const { email, opened } = run.approval!;
    const checked = run.audit.find((e) => e.event === 'refund_checked')!.detail;
    const lines = email.text.split(/\r?\n/).filter((line) => /^(Why you are asked|Open this page)/.test(line));

    const openLink = (): void =>
      setPanel(
        'yours',
        `Refund ${money(Number(checked.amountCents))}?`,
        el('p', {}, el('b', { textContent: `${run.customer}, ${(checked.items as string[]).join(', ')}. ` }), String(checked.why)),
        el('q', { textContent: run.message }),
        buttons(
          ['Approve refund', () => resume('approved'), 'go'],
          ['Decline', () => resume('declined')],
          ['Don’t answer', () => resume('expired'), 'plain'],
        ),
        paragraph(
          `You opened the link and nothing happened: the request still waits. In the recording it was opened ${opened.length} times first.`,
          'note',
        ),
      );
    setPanel(
      'yours',
      'It stopped. You are the manager',
      paragraph('n8n sent you this email, shortened here, and now waits:'),
      el('div', { className: 'email' }, el('b', { textContent: email.subject }), ...lines.map((line) => paragraph(line))),
      buttons(['Open the link in the email', openLink, 'go']),
    );
  }

  /** Continues with the recording that ended the way the visitor chose. */
  function resume(ending: Ending): void {
    clearTimeout(timer);
    const run = get(ending);
    const frames = framesOf(run);
    const at = frames.findIndex((f) => f.waits);
    // The same steps with this recording's own times. They were already read, so they appear without moving.
    log.replaceChildren();
    byId('log-note').textContent = '';
    for (const frame of frames.slice(0, at + 1)) print(frame, 'still');
    place(run, frames[at]!, frames.slice(0, at + 1));
    if (ending === 'expired') {
      setPanel(
        '',
        'Time passes. Nobody answers',
        paragraph(`This link was valid for ${recordings.approvalMinutes} minute. The default is 60.`),
      );
    } else setPanel('', 'You pressed the button', paragraph('The service records it and tells n8n to continue.'));
    timer = window.setTimeout(() => step(run, frames, at + 1), ending === 'expired' ? 3 * PAUSE_MS : PAUSE_MS);
  }

  function finish(run: Recording): void {
    const [friendly, ...facts] = run.reply.split('\n\n');
    const others = run.approval ? (Object.keys(ENDINGS) as Ending[]).filter((e) => e !== run.id) : [];
    const old = run.approval?.pressedAgain === 410 ? 'expired' : 'already used';
    setPanel(
      'ended',
      run.refunded ? `${run.refunded} refunded` : RESULT[run.outcome]!.title,
      paragraph(`${run.customer.split(' ')[0]} got this reply:`),
      el('blockquote', {}, paragraph(friendly!), el('p', {}, el('b', { textContent: facts.join(' ') }))),
      ...(run.approval
        ? [paragraph(`At the end of the recording, someone tried to approve with the old link. It was refused: ${old}.`, 'note')]
        : []),
      buttons(...others.map((ending): [string, () => void] => [ENDINGS[ending], () => resume(ending)]), [
        'Start again',
        () => offer(run.approval ? get('approved') : run),
      ]),
    );
    byId('log-note').textContent = `${run.audit.length} entries. The database refuses to change or delete them.`;
  }

  offer(get('approved'));
}

const slipText = (run: Recording): string => {
  const checked = run.audit.find((e) => e.event === 'refund_checked')?.detail;
  if (!checked) return 'Asks';
  return checked.amountCents ? money(Number(checked.amountCents)) : 'Refund?';
};
