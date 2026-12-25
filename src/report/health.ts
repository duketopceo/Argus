import { LANE_STATUS_LABEL, STATUS_GLYPH } from './viewmodel.js'

/** The four outcomes every review run resolves to (R1). */
export const REVIEW_OUTCOMES = ['clean', 'findings', 'skipped-by-design', 'did-not-run'] as const
export type ReviewOutcome = (typeof REVIEW_OUTCOMES)[number]

/** Closed set of reasons a review did not run (R8). */
export const REVIEW_DID_NOT_RUN_CAUSES = [
  'missing key',
  'auth rejected',
  'quota or rate limit',
  'model unavailable',
  'runtime error',
  'stale or missing report',
  'head moved',
  'no reviewable lanes',
] as const
export type ReviewDidNotRunCause = (typeof REVIEW_DID_NOT_RUN_CAUSES)[number]

/** Intentional no-ops are narrow (K3). */
export const SKIPPED_BY_DESIGN_REASONS = ['disabled', 'empty diff'] as const
export type SkippedByDesignReason = (typeof SKIPPED_BY_DESIGN_REASONS)[number]

export const REVIEW_HEALTH_CONTEXT = 'argus-reviewer/health'
export const REVIEW_FINDINGS_CONTEXT = 'argus-reviewer'
export const REVIEW_HEALTH_DESCRIPTION_MAX = 140

/** One label and one fix hint per closed cause. */
export const REVIEW_CAUSE_COPY: Record<ReviewDidNotRunCause, { label: string; hint: string }> = {
  'missing key': { label: 'missing key', hint: 'set OPENROUTER_API_KEY' },
  'auth rejected': { label: 'auth rejected', hint: 'rotate OPENROUTER_API_KEY' },
  'quota or rate limit': { label: 'quota or rate limit', hint: 'check credit or retry later' },
  'model unavailable': { label: 'model unavailable', hint: 'check the model or retry later' },
  'runtime error': { label: 'runtime error', hint: 'check the workflow logs' },
  'stale or missing report': { label: 'stale or missing report', hint: 're-run the workflow' },
  'head moved': { label: 'head moved', hint: 're-run on the new head' },
  'no reviewable lanes': { label: 'no reviewable lanes', hint: 'adjust review.exclude or lanes' },
}

/** A typed producer outcome persisted on code-review.json. */
export type ReviewOutcomeRecord =
  | { outcome: 'clean' | 'findings' }
  | { outcome: 'skipped-by-design'; reason: SkippedByDesignReason }
  | { outcome: 'did-not-run'; cause: ReviewDidNotRunCause }

export interface ReviewHealthInput {
  /** True only when a pull_request context with a head is available. */
  prContext: boolean
  disabled: boolean
  hasKey: boolean
  reportPresent: boolean
  reportFresh: boolean
  hasReviewableLanes: boolean
  eventHeadSha?: string | undefined
  liveHeadSha?: string | undefined
  reviewedHeadSha?: string | undefined
  reportHeadSha?: string | undefined
  /** Untrusted JSON from code-review.json; validated before use. */
  outcome?: unknown
  /** Legacy report with no outcome field: fresh, non-skipped report. */
  legacyCompleted?: boolean | undefined
  verdict?: string | undefined
}

export interface ReviewHealthResult {
  outcome: ReviewOutcome
  cause?: ReviewDidNotRunCause
  reason?: SkippedByDesignReason
  state: 'success' | 'failure'
  description: string
  /** Findings status is legal only for a completed, head-bound review. */
  findingsAllowed: boolean
  /** Head the status attaches to; undefined when no SHA can be established. */
  targetSha: string | undefined
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

export function isReviewOutcome(v: unknown): v is ReviewOutcome {
  return typeof v === 'string' && (REVIEW_OUTCOMES as readonly string[]).includes(v)
}

export function isReviewDidNotRunCause(v: unknown): v is ReviewDidNotRunCause {
  return typeof v === 'string' && (REVIEW_DID_NOT_RUN_CAUSES as readonly string[]).includes(v)
}

export function isSkippedByDesignReason(v: unknown): v is SkippedByDesignReason {
  return typeof v === 'string' && (SKIPPED_BY_DESIGN_REASONS as readonly string[]).includes(v)
}

/** Validate a structured outcome record from untrusted JSON. */
export function normalizeReviewOutcomeRecord(v: unknown): ReviewOutcomeRecord | undefined {
  if (!isRecord(v)) return undefined
  switch (v.outcome) {
    case 'clean':
    case 'findings':
      return { outcome: v.outcome }
    case 'skipped-by-design':
      return isSkippedByDesignReason(v.reason)
        ? { outcome: 'skipped-by-design', reason: v.reason }
        : undefined
    case 'did-not-run':
      return isReviewDidNotRunCause(v.cause)
        ? { outcome: 'did-not-run', cause: v.cause }
        : undefined
    default:
      return undefined
  }
}

/** Map a CLI error code to the closed did-not-run cause set. */
export function causeFromErrorCode(code: string | undefined): ReviewDidNotRunCause {
  switch (code) {
    case 'OPENROUTER_KEY_MISSING':
      return 'missing key'
    case 'OPENROUTER_KEY_REJECTED':
      return 'auth rejected'
    case 'OPENROUTER_OUT_OF_CREDIT':
    case 'OPENROUTER_RATE_LIMITED':
      return 'quota or rate limit'
    case 'PROVIDER_UNAVAILABLE':
    case 'MODEL_UNAVAILABLE':
      return 'model unavailable'
    default:
      return 'runtime error'
  }
}

function isHeadSha(v: string | undefined): v is string {
  return typeof v === 'string' && /^[0-9a-f]{40}$/i.test(v)
}

function didNotRun(cause: ReviewDidNotRunCause, targetSha: string | undefined): ReviewHealthResult {
  const copy = REVIEW_CAUSE_COPY[cause]
  return {
    outcome: 'did-not-run',
    cause,
    state: 'failure',
    description: `${STATUS_GLYPH.unavailable} did not run · ${copy.label} · ${copy.hint}`,
    findingsAllowed: false,
    targetSha,
  }
}

function skippedByDesign(reason: SkippedByDesignReason, targetSha: string | undefined): ReviewHealthResult {
  return {
    outcome: 'skipped-by-design',
    reason,
    state: 'success',
    description: `${STATUS_GLYPH.skipped} ${LANE_STATUS_LABEL.skipped} by design · ${reason}`,
    findingsAllowed: false,
    targetSha,
  }
}

function completed(
  outcome: 'clean' | 'findings',
  targetSha: string,
  reviewedHeadSha?: string,
): ReviewHealthResult {
  return {
    outcome,
    state: 'success',
    description:
      `${STATUS_GLYPH.passed} ${LANE_STATUS_LABEL.passed} · ` +
      (outcome === 'clean' ? 'clean review' : 'findings reported'),
    findingsAllowed: true,
    targetSha: reviewedHeadSha ?? targetSha,
  }
}

export function completedOutcomeOf(input: {
  outcome?: unknown
  legacyCompleted?: boolean | undefined
  verdict?: string | undefined
}): 'clean' | 'findings' | undefined {
  const record = normalizeReviewOutcomeRecord(input.outcome)
  if (record?.outcome === 'clean' || record?.outcome === 'findings') return record.outcome
  if (record !== undefined || input.legacyCompleted !== true) return undefined
  if (input.verdict === 'needs_changes') return 'findings'
  if (input.verdict === 'pass' || input.verdict === 'approve') return 'clean'
  return undefined
}

/**
 * Single owner of review-health classification (KTD1). Never parses prose:
 * every input is an explicit flag, SHA, or structured outcome.
 */
export function classifyReviewHealth(input: ReviewHealthInput): ReviewHealthResult {
  const target = input.liveHeadSha ?? input.eventHeadSha
  const hasPrHeads = input.prContext && isHeadSha(input.eventHeadSha) && isHeadSha(input.liveHeadSha)

  if (input.disabled) {
    if (!hasPrHeads) return didNotRun('runtime error', target)
    if (input.liveHeadSha !== input.eventHeadSha) {
      return didNotRun('head moved', input.eventHeadSha)
    }
    return skippedByDesign('disabled', input.liveHeadSha)
  }

  if (!input.hasKey) return didNotRun('missing key', target)

  if (!hasPrHeads) return didNotRun('runtime error', target)

  if (input.liveHeadSha !== input.eventHeadSha) {
    return didNotRun('head moved', input.eventHeadSha)
  }

  if (!input.reportPresent || !input.reportFresh) {
    return didNotRun('stale or missing report', input.liveHeadSha)
  }

  const record = normalizeReviewOutcomeRecord(input.outcome)
  if (record?.outcome === 'did-not-run') {
    return didNotRun(record.cause, input.liveHeadSha)
  }

  if (record?.outcome === 'skipped-by-design' && record.reason === 'empty diff') {
    if (!isHeadSha(input.reviewedHeadSha) || !isHeadSha(input.reportHeadSha)) {
      return didNotRun('stale or missing report', input.liveHeadSha)
    }
    if (input.reviewedHeadSha !== input.liveHeadSha || input.reportHeadSha !== input.liveHeadSha) {
      return didNotRun('head moved', input.liveHeadSha)
    }
    return skippedByDesign('empty diff', input.liveHeadSha)
  }

  if (record?.outcome === 'clean' || record?.outcome === 'findings') {
    if (!isHeadSha(input.reviewedHeadSha) || !isHeadSha(input.reportHeadSha)) {
      return didNotRun('stale or missing report', input.liveHeadSha)
    }
    if (input.reviewedHeadSha !== input.liveHeadSha || input.reportHeadSha !== input.liveHeadSha) {
      return didNotRun('head moved', input.liveHeadSha)
    }
    return completed(record.outcome, input.liveHeadSha, input.reviewedHeadSha)
  }

  if (record === undefined && input.legacyCompleted === true) {
    if (!isHeadSha(input.reviewedHeadSha) || !isHeadSha(input.reportHeadSha)) {
      return didNotRun('stale or missing report', input.liveHeadSha)
    }
    if (input.reviewedHeadSha !== input.liveHeadSha || input.reportHeadSha !== input.liveHeadSha) {
      return didNotRun('head moved', input.liveHeadSha)
    }
    const outcome = completedOutcomeOf(input)
    if (outcome !== undefined) return completed(outcome, input.liveHeadSha, input.reviewedHeadSha)
  }

  if (!input.hasReviewableLanes) return didNotRun('no reviewable lanes', input.liveHeadSha)

  return didNotRun('runtime error', input.liveHeadSha)
}
