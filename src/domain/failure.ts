/**
 * Failure taxonomy (plan §15.4).
 *
 * Failure codes are scattered across stages; this module turns them into one
 * explicit vocabulary so the pipeline, the operator screen, and the retry
 * policy all agree on what went wrong. It also answers the two questions that
 * matter before any automatic retry:
 *
 *   - Is the failure the kind a retry can plausibly fix?
 *   - Did the failed attempt already produce an external side effect? If so a
 *     retry must reconcile first — re-sending an outreach message or a
 *     deployment is not idempotent on the provider side.
 */

export const FAILURE_CATEGORIES = [
  'provider_unavailable',
  'invalid_provider_config',
  'agent_process_failed',
  'agent_timeout',
  'missing_completion_callback',
  'invalid_artifact',
  'invalid_research_data',
  'build_failure',
  'deployment_failure',
  'whatsapp_send_failure',
  'unknown_sender',
  'human_review_required',
] as const;

export type FailureCategory = (typeof FAILURE_CATEGORIES)[number];

export interface FailureAssessment {
  readonly category: FailureCategory;
  /** A bounded automatic retry may plausibly succeed. */
  readonly retryable: boolean;
  /** A human must decide before the work is tried again. */
  readonly requiresReview: boolean;
  /** The failed attempt may have reached an external system; reconcile first. */
  readonly externalSideEffect: boolean;
}

/** Legacy / stage-specific codes mapped to the plan's categories. */
const CODE_CATEGORY: Record<string, FailureCategory> = {
  provider_unavailable: 'provider_unavailable',
  provider_down: 'provider_unavailable',
  invalid_provider_config: 'invalid_provider_config',
  provider_config: 'invalid_provider_config',
  agent_failed: 'agent_process_failed',
  agent_process_failed: 'agent_process_failed',
  agent_crashed: 'agent_process_failed',
  timeout: 'agent_timeout',
  timed_out: 'agent_timeout',
  agent_timeout: 'agent_timeout',
  completion_missing: 'missing_completion_callback',
  missing_completion_callback: 'missing_completion_callback',
  invalid_artifact: 'invalid_artifact',
  artifact_invalid: 'invalid_artifact',
  invalid_research: 'invalid_research_data',
  invalid_research_data: 'invalid_research_data',
  research_invalid: 'invalid_research_data',
  build_failed: 'build_failure',
  build_failure: 'build_failure',
  deployment_failed: 'deployment_failure',
  deployment_failure: 'deployment_failure',
  send_failed: 'whatsapp_send_failure',
  whatsapp_send_failed: 'whatsapp_send_failure',
  whatsapp_send_failure: 'whatsapp_send_failure',
  unknown_sender: 'unknown_sender',
  human_review_requested: 'human_review_required',
  human_review_required: 'human_review_required',
};

const ASSESSMENT: Record<FailureCategory, Omit<FailureAssessment, 'category'>> = {
  provider_unavailable: { retryable: true, requiresReview: false, externalSideEffect: false },
  invalid_provider_config: { retryable: false, requiresReview: true, externalSideEffect: false },
  agent_process_failed: { retryable: true, requiresReview: false, externalSideEffect: false },
  agent_timeout: { retryable: true, requiresReview: false, externalSideEffect: false },
  missing_completion_callback: {
    retryable: true,
    requiresReview: false,
    externalSideEffect: false,
  },
  invalid_artifact: { retryable: true, requiresReview: false, externalSideEffect: false },
  invalid_research_data: { retryable: false, requiresReview: true, externalSideEffect: false },
  build_failure: { retryable: true, requiresReview: false, externalSideEffect: false },
  deployment_failure: { retryable: false, requiresReview: true, externalSideEffect: true },
  whatsapp_send_failure: { retryable: false, requiresReview: true, externalSideEffect: true },
  unknown_sender: { retryable: false, requiresReview: true, externalSideEffect: false },
  human_review_required: { retryable: false, requiresReview: true, externalSideEffect: false },
};

/**
 * Unknown codes are treated as a generic agent failure: visible, retryable, and
 * never silently swallowed. Returning `null` would tempt callers to drop them.
 */
export function assessFailure(code: string): FailureAssessment {
  const category = CODE_CATEGORY[code] ?? 'agent_process_failed';
  return { category, ...ASSESSMENT[category] };
}

/** The plan category for a code, or `null` when the code is not a known failure. */
export function categorizeFailure(code: string): FailureCategory | null {
  return CODE_CATEGORY[code] ?? null;
}

/** Failures that may proceed straight to a bounded automatic retry. */
export function canRetryAutomatically(code: string): boolean {
  const assessment = assessFailure(code);
  return assessment.retryable && !assessment.requiresReview && !assessment.externalSideEffect;
}
