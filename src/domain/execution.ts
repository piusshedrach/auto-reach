/**
 * Agent execution lifecycle.
 *
 * Kept separate from the business and pipeline machines: an execution is one
 * attempt to run one external agent, and its terminal state is evidence, not a
 * workflow decision. The pipeline advances only after the execution manager
 * validates the artifact the agent produced.
 */

export const AGENT_EXECUTION_STATUSES = [
  'queued',
  'running',
  'completed',
  'awaiting_review',
  'failed',
  'timed_out',
  'cancelled',
] as const;

export type AgentExecutionStatus = (typeof AGENT_EXECUTION_STATUSES)[number];

/**
 * `awaiting_review` is terminal for *this execution*: the agent finished (or
 * asked for a decision), and only a human may move the pipeline on. It is not
 * a success state and never advances a stage by itself.
 */
export const TERMINAL_EXECUTION_STATUSES: readonly AgentExecutionStatus[] = [
  'completed',
  'awaiting_review',
  'failed',
  'timed_out',
  'cancelled',
];

export function isTerminalExecutionStatus(status: AgentExecutionStatus): boolean {
  return TERMINAL_EXECUTION_STATUSES.includes(status);
}

/**
 * What a validated completion means for the stage. `awaiting_review` is not a
 * failure: the artifact parsed, but it is incomplete or the agent asked for a
 * human decision. The pipeline parks instead of advancing.
 */
export type CompletionOutcome =
  | { status: 'advanced' }
  | { status: 'awaiting_review'; reason: string; missingInformation: string[] };

/** Error codes that map to a specific terminal state rather than `failed`. */
export const EXECUTION_ERROR_STATUS: Record<string, AgentExecutionStatus> = {
  timeout: 'timed_out',
  timed_out: 'timed_out',
  cancelled: 'cancelled',
  cancel: 'cancelled',
};
