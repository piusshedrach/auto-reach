/**
 * Auto-Reach — lifecycle state machines.
 *
 * This module answers the two questions the implementation plan leaves open:
 *
 *   1. What may happen next to a business?
 *   2. What may happen next inside one website generation?
 *
 * Rules of this module:
 *
 *   - It is pure. No I/O, no database, no clock reads, no network. Everything
 *     it needs arrives in `TransitionContext`.
 *   - Nothing outside this module may write `businesses.status` or
 *     `pipeline_runs.status`. Application services ask here for permission,
 *     then persist the answer.
 *   - Agents never call this. Agents produce artifacts; services decide.
 *
 * Two machines live here because they are coupled: a business enters
 * `in_pipeline`, and the pipeline run decides whether it reaches `deployed`.
 * Keeping them apart avoids one 35-state enum where every status has to
 * encode "which stage and how did that stage go".
 */

/* ================================================================== */
/* 1. Business lifecycle                                              */
/* ================================================================== */

export const BUSINESS_STATUSES = [
  'imported',
  'suppressed',
  'outreach_pending',
  'outreach_failed',
  'awaiting_response',
  'in_conversation',
  'not_interested',
  'opted_out',
  'follow_up_later',
  'pipeline_pending',
  'in_pipeline',
  'deployed',
  'human_review',
  'completed',
  'closed',
] as const;

export type BusinessStatus = (typeof BUSINESS_STATUSES)[number];

/**
 * No automated transition may leave these states.
 * `not_interested` is terminal *for automation* — a human may reopen it via
 * `human_review`, but nothing automated may contact the business again.
 */
export const TERMINAL_BUSINESS_STATUSES: readonly BusinessStatus[] = [
  'suppressed',
  'not_interested',
  'opted_out',
  'completed',
  'closed',
];

export type BusinessEvent =
  | 'import.accepted'
  | 'import.suppressed'
  | 'outreach.sent'
  | 'outreach.failed'
  | 'outreach.retry'
  | 'outreach.exhausted'
  | 'outreach.no_response'
  | 'followup.due'
  | 'message.received'
  | 'classification.completed'
  | 'optout.detected'
  | 'pipeline.started'
  | 'pipeline.deployed'
  | 'pipeline.failed'
  | 'followup.sent'
  | 'review.approved'
  | 'review.rejected';

/** The nine categories the implementation plan defines for reply classification. */
export type ClassificationCategory =
  | 'interested'
  | 'not_interested'
  | 'automated_reply'
  | 'requesting_information'
  | 'requesting_call'
  | 'follow_up_later'
  | 'opt_out'
  | 'ambiguous'
  | 'other';

/** Below this confidence, an `interested` classification is routed to a human. */
export const MIN_INTERESTED_CONFIDENCE = 0.6;

/** Declarative list of work a transition obliges the caller to perform. */
export type SideEffect =
  | 'enqueue_outreach'
  | 'record_send_attempt'
  | 'arm_response_timer'
  | 'cancel_pending_tasks'
  | 'write_suppression'
  | 'enqueue_classification'
  | 'enqueue_pipeline'
  | 'create_pipeline_run'
  | 'send_preview'
  | 'schedule_followup'
  | 'park_for_review'
  | 'close_pipeline_run';

/* --------------------------- pipeline run -------------------------- */

export const PIPELINE_RUN_STATUSES = [
  'queued',
  'researching',
  'research_review',
  'research_failed',
  'designing',
  'design_failed',
  'developing',
  'development_failed',
  'deploying',
  'deployment_failed',
  'deployed',
  'failed',
  'cancelled',
] as const;

export type PipelineRunStatus = (typeof PIPELINE_RUN_STATUSES)[number];

/* ------------------------------ context ---------------------------- */

export interface TransitionContext {
  business: {
    status: BusinessStatus;
    /** Outbound send attempts so far (not agent attempts). */
    outreachAttempts: number;
    /** Where a parked business should resume. Required to leave `human_review`. */
    resumeState: BusinessStatus | null;
  };
  /** True when the phone number is on the suppression / opt-out list. */
  suppressed: boolean;
  classification: { category: ClassificationCategory; confidence: number } | null;
  pipelineRun: { status: PipelineRunStatus } | null;
  /** When the follow-up timer is due, if one is armed. */
  followUpDueAt: Date | null;
  now: Date;
}

export type Guard = (ctx: TransitionContext) => boolean;

export interface Transition {
  readonly from: BusinessStatus;
  readonly to: BusinessStatus;
  readonly event: BusinessEvent;
  /** Evaluated in declaration order; the first passing transition wins. */
  readonly guard: Guard;
  /** Human-readable guard name, for logs and error messages. */
  readonly guardName: string;
  readonly effects: readonly SideEffect[];
}

/* ------------------------------ guards ----------------------------- */

/** Outbound send attempts before a business is parked for a human. */
export const MAX_OUTREACH_ATTEMPTS = 3;

const always: Guard = () => true;

const notSuppressed: Guard = (ctx) => !ctx.suppressed;

const attemptsRemain: Guard = (ctx) =>
  ctx.business.outreachAttempts < MAX_OUTREACH_ATTEMPTS;

const attemptsExhausted: Guard = (ctx) =>
  ctx.business.outreachAttempts >= MAX_OUTREACH_ATTEMPTS;

const isCategory =
  (category: ClassificationCategory): Guard =>
  (ctx) =>
    ctx.classification?.category === category;

const confidentCategory =
  (category: ClassificationCategory, min: number): Guard =>
  (ctx) =>
    ctx.classification?.category === category &&
    ctx.classification.confidence >= min;

const needsHuman: Guard = (ctx) => {
  const c = ctx.classification;
  if (!c) return false;
  if (c.confidence < MIN_INTERESTED_CONFIDENCE) return true;
  return (
    c.category === 'requesting_information' ||
    c.category === 'requesting_call' ||
    c.category === 'ambiguous'
  );
};

const followUpDue: Guard = (ctx) =>
  ctx.followUpDueAt !== null && ctx.followUpDueAt.getTime() <= ctx.now.getTime();

const runDeployed: Guard = (ctx) => ctx.pipelineRun?.status === 'deployed';

const runUnrecoverable: Guard = (ctx) =>
  ctx.pipelineRun?.status === 'failed' || ctx.pipelineRun?.status === 'cancelled';

const resumingTo =
  (status: BusinessStatus): Guard =>
  (ctx) =>
    ctx.business.resumeState === status;

/* --------------------------- transition table ---------------------- */

/**
 * Order matters. Guards for the same (from, event) pair are tried top to
 * bottom and the first match wins — that is how one `classification.completed`
 * event fans out into five possible destinations.
 */
export const BUSINESS_TRANSITIONS: readonly Transition[] = [
  // --- intake -------------------------------------------------------
  {
    from: 'imported',
    to: 'suppressed',
    event: 'import.suppressed',
    guard: always,
    guardName: 'always',
    effects: [],
  },
  {
    from: 'imported',
    to: 'outreach_pending',
    event: 'import.accepted',
    guard: notSuppressed,
    guardName: 'notSuppressed',
    effects: ['enqueue_outreach'],
  },

  // --- outreach -----------------------------------------------------
  {
    from: 'outreach_pending',
    to: 'awaiting_response',
    event: 'outreach.sent',
    guard: always,
    guardName: 'always',
    effects: ['record_send_attempt', 'arm_response_timer'],
  },
  {
    from: 'outreach_pending',
    to: 'outreach_failed',
    event: 'outreach.failed',
    guard: attemptsRemain,
    guardName: 'attemptsRemain',
    effects: ['record_send_attempt'],
  },
  {
    from: 'outreach_pending',
    to: 'human_review',
    event: 'outreach.failed',
    guard: attemptsExhausted,
    guardName: 'attemptsExhausted',
    effects: ['park_for_review'],
  },
  {
    from: 'outreach_failed',
    to: 'outreach_pending',
    event: 'outreach.retry',
    guard: (ctx) => attemptsRemain(ctx) && notSuppressed(ctx),
    guardName: 'attemptsRemain && notSuppressed',
    effects: ['enqueue_outreach'],
  },
  {
    from: 'outreach_failed',
    to: 'human_review',
    event: 'outreach.exhausted',
    guard: attemptsExhausted,
    guardName: 'attemptsExhausted',
    effects: ['park_for_review'],
  },

  // --- waiting for a reply ------------------------------------------
  {
    from: 'awaiting_response',
    to: 'in_conversation',
    event: 'message.received',
    guard: always,
    guardName: 'always',
    effects: ['enqueue_classification'],
  },
  {
    from: 'awaiting_response',
    to: 'follow_up_later',
    event: 'outreach.no_response',
    guard: always,
    guardName: 'always',
    effects: ['schedule_followup'],
  },

  // --- conversation -------------------------------------------------
  {
    from: 'in_conversation',
    to: 'in_conversation',
    event: 'message.received',
    guard: always,
    guardName: 'always',
    effects: ['enqueue_classification'],
  },
  {
    from: 'in_conversation',
    to: 'not_interested',
    event: 'classification.completed',
    guard: isCategory('not_interested'),
    guardName: 'category=not_interested',
    effects: ['cancel_pending_tasks'],
  },
  {
    from: 'in_conversation',
    to: 'human_review',
    event: 'classification.completed',
    guard: needsHuman,
    guardName: 'needsHuman',
    effects: ['park_for_review'],
  },
  {
    from: 'in_conversation',
    to: 'pipeline_pending',
    event: 'classification.completed',
    guard: confidentCategory('interested', MIN_INTERESTED_CONFIDENCE),
    guardName: 'category=interested && confident',
    effects: ['enqueue_pipeline'],
  },
  {
    from: 'in_conversation',
    to: 'follow_up_later',
    event: 'classification.completed',
    guard: isCategory('follow_up_later'),
    guardName: 'category=follow_up_later',
    effects: ['schedule_followup'],
  },
  {
    from: 'in_conversation',
    to: 'awaiting_response',
    event: 'classification.completed',
    guard: (ctx) =>
      ctx.classification?.category === 'automated_reply' ||
      ctx.classification?.category === 'other',
    guardName: 'category in (automated_reply, other)',
    effects: ['arm_response_timer'],
  },

  // --- follow-up ----------------------------------------------------
  {
    from: 'follow_up_later',
    to: 'outreach_pending',
    event: 'followup.due',
    guard: (ctx) => followUpDue(ctx) && notSuppressed(ctx),
    guardName: 'followUpDue && notSuppressed',
    effects: ['enqueue_outreach'],
  },

  // --- pipeline -----------------------------------------------------
  {
    from: 'pipeline_pending',
    to: 'in_pipeline',
    event: 'pipeline.started',
    guard: always,
    guardName: 'always',
    effects: ['create_pipeline_run'],
  },
  {
    from: 'in_pipeline',
    to: 'deployed',
    event: 'pipeline.deployed',
    guard: runDeployed,
    guardName: 'run.status=deployed',
    effects: ['send_preview', 'close_pipeline_run'],
  },
  {
    from: 'in_pipeline',
    to: 'human_review',
    event: 'pipeline.failed',
    guard: runUnrecoverable,
    guardName: 'run.status in (failed, cancelled)',
    effects: ['park_for_review', 'close_pipeline_run'],
  },

  // --- deployed -----------------------------------------------------
  {
    from: 'deployed',
    to: 'completed',
    event: 'followup.sent',
    guard: always,
    guardName: 'always',
    effects: [],
  },
  {
    from: 'deployed',
    to: 'in_conversation',
    event: 'message.received',
    guard: always,
    guardName: 'always',
    effects: ['enqueue_classification'],
  },

  // --- human review -------------------------------------------------
  {
    from: 'human_review',
    to: 'closed',
    event: 'review.rejected',
    guard: always,
    guardName: 'always',
    effects: [],
  },
  {
    from: 'human_review',
    to: 'outreach_pending',
    event: 'review.approved',
    guard: resumingTo('outreach_pending'),
    guardName: 'resumeState=outreach_pending',
    effects: ['enqueue_outreach'],
  },
  {
    from: 'human_review',
    to: 'in_conversation',
    event: 'review.approved',
    guard: resumingTo('in_conversation'),
    guardName: 'resumeState=in_conversation',
    effects: ['enqueue_classification'],
  },
  {
    from: 'human_review',
    to: 'pipeline_pending',
    event: 'review.approved',
    guard: resumingTo('pipeline_pending'),
    guardName: 'resumeState=pipeline_pending',
    effects: ['enqueue_pipeline'],
  },
  {
    from: 'human_review',
    to: 'in_pipeline',
    event: 'review.approved',
    guard: resumingTo('in_pipeline'),
    guardName: 'resumeState=in_pipeline',
    effects: [],
  },
  {
    from: 'human_review',
    to: 'deployed',
    event: 'review.approved',
    guard: resumingTo('deployed'),
    guardName: 'resumeState=deployed',
    effects: ['send_preview'],
  },
];

/* --------------------------- evaluation ---------------------------- */

export class IllegalTransitionError extends Error {
  constructor(
    readonly from: BusinessStatus,
    readonly event: BusinessEvent,
    readonly reason: 'terminal' | 'no_matching_transition' | 'unknown',
    detail?: string,
  ) {
    super(
      `Illegal transition: business in '${from}' cannot handle '${event}' (${reason})` +
        (detail ? ` — ${detail}` : ''),
    );
    this.name = 'IllegalTransitionError';
  }
}

export interface TransitionResult {
  readonly from: BusinessStatus;
  readonly to: BusinessStatus;
  readonly event: BusinessEvent;
  readonly guardName: string;
  readonly effects: readonly SideEffect[];
}

export function isTerminal(status: BusinessStatus): boolean {
  return TERMINAL_BUSINESS_STATUSES.includes(status);
}

/**
 * Opt-out is global: it may fire from any non-terminal state and always wins.
 * Modelling it as 11 near-identical table rows would be noise, so it is
 * handled here — and only here — to keep one code path.
 */
export function applyBusinessEvent(
  event: BusinessEvent,
  ctx: TransitionContext,
): TransitionResult {
  const from = ctx.business.status;

  if (event === 'optout.detected' && !isTerminal(from)) {
    return {
      from,
      to: 'opted_out',
      event,
      guardName: 'global:optout',
      effects: ['write_suppression', 'cancel_pending_tasks'],
    };
  }

  if (isTerminal(from)) {
    throw new IllegalTransitionError(from, event, 'terminal');
  }

  for (const t of BUSINESS_TRANSITIONS) {
    if (t.from !== from || t.event !== event) continue;
    if (!t.guard(ctx)) continue;
    return {
      from,
      to: t.to,
      event,
      guardName: t.guardName,
      effects: t.effects,
    };
  }

  throw new IllegalTransitionError(from, event, 'no_matching_transition');
}

/** Dry-run: does this event have any destination from here? */
export function canApply(event: BusinessEvent, ctx: TransitionContext): boolean {
  try {
    applyBusinessEvent(event, ctx);
    return true;
  } catch {
    return false;
  }
}

/* ================================================================== */
/* 2. Pipeline run (one website generation)                           */
/* ================================================================== */

export type PipelineRunEvent =
  | 'run.claimed'
  | 'research.completed'
  | 'research.review_requested'
  | 'research.approved'
  | 'research.rejected'
  | 'research.failed'
  | 'research.retry'
  | 'design.completed'
  | 'design.failed'
  | 'design.retry'
  | 'development.completed'
  | 'development.failed'
  | 'development.retry'
  | 'deploy.completed'
  | 'deploy.failed'
  | 'deploy.retry'
  | 'run.abandoned'
  | 'run.cancelled';

export interface RunContext {
  status: PipelineRunStatus;
  /** Attempts at the *current* stage, not the whole run. */
  stageAttempts: number;
  maxStageAttempts: number;
}

export interface RunTransition {
  readonly from: PipelineRunStatus;
  readonly to: PipelineRunStatus;
  readonly event: PipelineRunEvent;
  readonly guard: (ctx: RunContext) => boolean;
  readonly guardName: string;
}

const stageRemains = (ctx: RunContext) => ctx.stageAttempts < ctx.maxStageAttempts;
const stageExhausted = (ctx: RunContext) => ctx.stageAttempts >= ctx.maxStageAttempts;
const ok: (ctx: RunContext) => boolean = () => true;

export const PIPELINE_RUN_TRANSITIONS: readonly RunTransition[] = [
  { from: 'queued', to: 'researching', event: 'run.claimed', guard: ok, guardName: 'always' },

  { from: 'researching', to: 'designing', event: 'research.completed', guard: ok, guardName: 'always' },
  { from: 'researching', to: 'research_review', event: 'research.review_requested', guard: ok, guardName: 'always' },
  { from: 'research_review', to: 'designing', event: 'research.approved', guard: ok, guardName: 'always' },
  { from: 'research_review', to: 'researching', event: 'research.retry', guard: ok, guardName: 'always' },
  { from: 'research_review', to: 'failed', event: 'research.rejected', guard: ok, guardName: 'always' },
  { from: 'research_review', to: 'cancelled', event: 'run.cancelled', guard: ok, guardName: 'always' },
  { from: 'researching', to: 'research_failed', event: 'research.failed', guard: stageRemains, guardName: 'stageRemains' },
  { from: 'researching', to: 'failed', event: 'research.failed', guard: stageExhausted, guardName: 'stageExhausted' },
  { from: 'research_failed', to: 'researching', event: 'research.retry', guard: stageRemains, guardName: 'stageRemains' },

  { from: 'designing', to: 'developing', event: 'design.completed', guard: ok, guardName: 'always' },
  { from: 'designing', to: 'design_failed', event: 'design.failed', guard: stageRemains, guardName: 'stageRemains' },
  { from: 'designing', to: 'failed', event: 'design.failed', guard: stageExhausted, guardName: 'stageExhausted' },
  { from: 'design_failed', to: 'designing', event: 'design.retry', guard: stageRemains, guardName: 'stageRemains' },

  { from: 'developing', to: 'deploying', event: 'development.completed', guard: ok, guardName: 'always' },
  { from: 'developing', to: 'development_failed', event: 'development.failed', guard: stageRemains, guardName: 'stageRemains' },
  { from: 'developing', to: 'failed', event: 'development.failed', guard: stageExhausted, guardName: 'stageExhausted' },
  { from: 'development_failed', to: 'developing', event: 'development.retry', guard: stageRemains, guardName: 'stageRemains' },

  { from: 'deploying', to: 'deployed', event: 'deploy.completed', guard: ok, guardName: 'always' },
  { from: 'deploying', to: 'deployment_failed', event: 'deploy.failed', guard: stageRemains, guardName: 'stageRemains' },
  { from: 'deploying', to: 'failed', event: 'deploy.failed', guard: stageExhausted, guardName: 'stageExhausted' },
  { from: 'deployment_failed', to: 'deploying', event: 'deploy.retry', guard: stageRemains, guardName: 'stageRemains' },

  // Escape hatches from anywhere non-terminal.
  { from: 'queued', to: 'cancelled', event: 'run.cancelled', guard: ok, guardName: 'always' },
  { from: 'researching', to: 'cancelled', event: 'run.cancelled', guard: ok, guardName: 'always' },
  { from: 'designing', to: 'cancelled', event: 'run.cancelled', guard: ok, guardName: 'always' },
  { from: 'developing', to: 'cancelled', event: 'run.cancelled', guard: ok, guardName: 'always' },
  { from: 'deploying', to: 'cancelled', event: 'run.cancelled', guard: ok, guardName: 'always' },
  { from: 'failed', to: 'cancelled', event: 'run.abandoned', guard: ok, guardName: 'always' },
];

export const TERMINAL_RUN_STATUSES: readonly PipelineRunStatus[] = [
  'deployed',
  'failed',
  'cancelled',
];

export function applyRunEvent(
  event: PipelineRunEvent,
  ctx: RunContext,
): { from: PipelineRunStatus; to: PipelineRunStatus; guardName: string } {
  for (const t of PIPELINE_RUN_TRANSITIONS) {
    if (t.from !== ctx.status || t.event !== event) continue;
    if (!t.guard(ctx)) continue;
    return { from: t.from, to: t.to, guardName: t.guardName };
  }
  throw new Error(
    `Illegal pipeline transition: run in '${ctx.status}' cannot handle '${event}'`,
  );
}

/* ================================================================== */
/* 3. Self-check — call from tests to catch table typos               */
/* ================================================================== */

export function validateMachines(): string[] {
  const problems: string[] = [];

  for (const t of BUSINESS_TRANSITIONS) {
    if (!BUSINESS_STATUSES.includes(t.from)) problems.push(`unknown from: ${t.from}`);
    if (!BUSINESS_STATUSES.includes(t.to)) problems.push(`unknown to: ${t.to}`);
    if (isTerminal(t.from)) problems.push(`transition out of terminal state: ${t.from}`);
  }

  // Every non-terminal status must be reachable from `imported`.
  const reachable = new Set<BusinessStatus>(['imported']);
  let changed = true;
  while (changed) {
    changed = false;
    for (const t of BUSINESS_TRANSITIONS) {
      if (reachable.has(t.from) && !reachable.has(t.to)) {
        reachable.add(t.to);
        changed = true;
      }
    }
  }
  for (const s of BUSINESS_STATUSES) {
    if (!reachable.has(s) && s !== 'opted_out') problems.push(`unreachable status: ${s}`);
  }

  // Every non-terminal status must have at least one exit.
  for (const s of BUSINESS_STATUSES) {
    if (isTerminal(s)) continue;
    if (!BUSINESS_TRANSITIONS.some((t) => t.from === s)) {
      problems.push(`dead-end status: ${s}`);
    }
  }

  for (const t of PIPELINE_RUN_TRANSITIONS) {
    if (!PIPELINE_RUN_STATUSES.includes(t.from)) problems.push(`unknown run from: ${t.from}`);
    if (!PIPELINE_RUN_STATUSES.includes(t.to)) problems.push(`unknown run to: ${t.to}`);
  }

  return problems;
}
