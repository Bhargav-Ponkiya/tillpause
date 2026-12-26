/** One entry of the service's audit log. */
export interface AuditEntry {
  at: string;
  actor: string;
  event: string;
  detail: Record<string, unknown>;
}

export interface Recording {
  id: string;
  customer: string;
  message: string;
  outcome: string;
  refunded: string | null;
  reply: string;
  /** null when nobody had to be asked. */
  approval: {
    /** HTTP status each time the link was opened without pressing anything. */
    opened: number[];
    statusAfterOpening: string;
    /** HTTP status when Approve was pressed after the request was over. */
    pressedAgain: number;
    email: { subject: string; text: string };
  } | null;
  audit: AuditEntry[];
}

export interface Recordings {
  recordedAt: string;
  model: string;
  approvalMinutes: number;
  runs: Recording[];
}
