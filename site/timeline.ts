import { money } from '../src/rules.ts';
import type { AuditEntry, Recording } from './recording.ts';

export const STATIONS = ['Message', 'AI reads', 'Rules', 'Approval', 'Refund', 'Reply'] as const;
export type Station = 0 | 1 | 2 | 3 | 4 | 5;

type Now = [title: string, text: string];

export interface Frame {
  station: Station;
  /** Seconds since the message arrived, as recorded. */
  seconds: number;
  who: string;
  text: string;
  /** What the page explains at this moment. null keeps the previous explanation. */
  now: Now | null;
  /** Playback stops after this frame until the visitor decides. */
  waits: boolean;
}

/** Stations by event. The rest ("outcome", "model_called") happen wherever the request is at that moment. */
const PLACE: Record<string, Station> = {
  request_received: 0,
  message_read: 1,
  refund_checked: 2,
  approval_opened: 3,
  refund_approved: 3,
  refund_rejected: 3,
  approval_expired: 3,
  refund_made: 4,
  reply_written: 5,
  reply_sent: 5,
  button_refused: 5,
};

/** Turns a recorded audit log into what the page shows, one frame per entry. Nothing is left out or added. */
export function framesOf(recording: Recording): Frame[] {
  const start = Date.parse(recording.audit[0]!.at);
  let station: Station = 0;
  return recording.audit.map((entry) => {
    if (entry.event === 'model_called') station = entry.detail.step === 'read' ? 1 : 5;
    // A message that is not about a refund gets its outcome from the rules step, without a check.
    else if (entry.event === 'outcome' && station === 1) station = 2;
    else station = PLACE[entry.event] ?? station;
    return {
      station,
      seconds: (Date.parse(entry.at) - start) / 1000,
      who: entry.actor,
      text: describe(entry),
      now: explain(entry, station),
      waits: entry.event === 'approval_opened',
    };
  });
}

/** Explains what happened, by event, so the page never describes a step that did not run. */
function explain({ event, detail: d }: AuditEntry, station: Station): Now | null {
  switch (event) {
    case 'request_received':
      return ['The message arrives', 'n8n starts a run for it.'];
    case 'model_called':
      return d.step === 'read'
        ? ['The model reads it', 'It returns the kind of message, an order number and item codes. It is never asked for an amount.']
        : ['The reply is written', 'The model writes the friendly part. Code adds what really happened.'];
    case 'refund_checked':
      return ['Code checks the rules', 'Whose order is it? Was it delivered, how long ago, and how much is it?'];
    case 'refund_approved':
    case 'refund_rejected':
      return ['The decision is recorded', 'The run wakes up and reads it.'];
    case 'approval_expired':
      return ['Time is up', 'The run wakes up by itself and finds no decision. That means no.'];
    case 'refund_made':
      return ['The refund is made', 'All rules were checked once more, in the same database transaction.'];
    case 'outcome':
      return station === 2 && d.outcome === 'answered'
        ? ['Nobody asked for a refund', 'So there is nothing for the rules to check.']
        : null;
    default:
      return null;
  }
}

/** How each outcome is named: on the slip, at the refund station, and as the title of the result. */
export const RESULT: Record<string, { stamp: string; refund: string; title: string }> = {
  refunded: { stamp: 'Paid', refund: '', title: 'Refunded' },
  refused: { stamp: 'Refused', refund: 'Refused', title: 'Refused by the rules' },
  rejected: { stamp: 'Declined', refund: 'Declined', title: 'Declined, so no refund' },
  expired: { stamp: 'Expired', refund: 'Expired', title: 'No answer, so no refund' },
  answered: { stamp: 'Answered', refund: 'Not needed', title: 'Question answered' },
};

/** Stations this request never reached. */
export function skippedBy(recording: Recording): Station[] {
  const visited = new Set(framesOf(recording).map((f) => f.station));
  return ([0, 1, 2, 3, 4, 5] as const).filter((s) => !visited.has(s));
}

const INTENTS: Record<string, string> = {
  refund: 'a refund request',
  question: 'a question',
  other: 'neither a refund request nor a question',
};
const RESULTS: Record<string, string> = {
  automatic: 'Allowed without a person.',
  needs_approval: 'A person must approve.',
  refused: 'Refused.',
};
const OUTCOMES: Record<string, string> = {
  refunded: 'refunded',
  refused: 'refused by the rules',
  rejected: 'declined by the manager',
  expired: 'no answer in time',
  answered: 'answered, no refund involved',
  unclear: 'more details needed',
};

export function describe({ event, detail: d }: AuditEntry): string {
  switch (event) {
    case 'request_received':
      return 'Message received';
    case 'model_called':
      return d.step === 'read' ? 'Asked the model to read it' : 'Asked the model to write the reply';
    case 'message_read': {
      const about = [d.orderId, ...(d.skus as string[])].filter(Boolean).join(', ');
      return `This is ${INTENTS[String(d.intent)]}${about ? `: ${about}` : ''}`;
    }
    case 'refund_checked':
      return `${RESULTS[String(d.result)]} ${String(d.why)}`;
    case 'approval_opened':
      return `Approval opened for ${money(Number(d.amountCents))}. The run waits`;
    case 'refund_approved':
      return `Pressed Approve for ${money(Number(d.amountCents))}`;
    case 'refund_rejected':
      return `Pressed Decline for ${money(Number(d.amountCents))}`;
    case 'approval_expired':
      return 'Nobody answered in time. The link expired';
    case 'refund_made':
      return `Refund made: ${money(Number(d.amountCents))}`;
    case 'outcome':
      return `Result: ${OUTCOMES[String(d.outcome)] ?? String(d.outcome)}`;
    case 'reply_written':
      return d.source === 'model' ? 'Reply written' : `Model’s text not used: it ${String(d.problem)}. Standard text used`;
    case 'reply_sent':
      return 'Reply sent to the customer';
    case 'button_refused':
      return `Approve pressed on the old link: refused, ${d.because === 'expired' ? 'expired' : 'already used'}`;
    default:
      return event;
  }
}
