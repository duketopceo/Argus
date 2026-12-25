/** The four outcomes every review run resolves to (R1). */
export declare const REVIEW_OUTCOMES: readonly ["clean", "findings", "skipped-by-design", "did-not-run"];
export type ReviewOutcome = (typeof REVIEW_OUTCOMES)[number];
/** Closed set of reasons a review did not run (R8). */
export declare const REVIEW_DID_NOT_RUN_CAUSES: readonly ["missing key", "auth rejected", "quota or rate limit", "model unavailable", "runtime error", "stale or missing report", "head moved", "no reviewable lanes"];
export type ReviewDidNotRunCause = (typeof REVIEW_DID_NOT_RUN_CAUSES)[number];
/** Intentional no-ops are narrow (K3). */
export declare const SKIPPED_BY_DESIGN_REASONS: readonly ["disabled", "empty diff"];
export type SkippedByDesignReason = (typeof SKIPPED_BY_DESIGN_REASONS)[number];
export declare const REVIEW_HEALTH_CONTEXT = "argus-reviewer/health";
export declare const REVIEW_FINDINGS_CONTEXT = "argus-reviewer";
export declare const REVIEW_HEALTH_DESCRIPTION_MAX = 140;
/** One label and one fix hint per closed cause. */
export declare const REVIEW_CAUSE_COPY: Record<ReviewDidNotRunCause, {
    label: string;
    hint: string;
}>;
/** A typed producer outcome persisted on code-review.json. */
export type ReviewOutcomeRecord = {
    outcome: 'clean' | 'findings';
} | {
    outcome: 'skipped-by-design';
    reason: SkippedByDesignReason;
} | {
    outcome: 'did-not-run';
    cause: ReviewDidNotRunCause;
};
export interface ReviewHealthInput {
    /** True only when a pull_request context with a head is available. */
    prContext: boolean;
    disabled: boolean;
    hasKey: boolean;
    reportPresent: boolean;
    reportFresh: boolean;
    hasReviewableLanes: boolean;
    eventHeadSha?: string | undefined;
    liveHeadSha?: string | undefined;
    reviewedHeadSha?: string | undefined;
    reportHeadSha?: string | undefined;
    /** Untrusted JSON from code-review.json; validated before use. */
    outcome?: unknown;
    /** Legacy report with no outcome field: fresh, non-skipped report. */
    legacyCompleted?: boolean | undefined;
    verdict?: string | undefined;
}
export interface ReviewHealthResult {
    outcome: ReviewOutcome;
    cause?: ReviewDidNotRunCause;
    reason?: SkippedByDesignReason;
    state: 'success' | 'failure';
    description: string;
    /** Findings status is legal only for a completed, head-bound review. */
    findingsAllowed: boolean;
    /** Head the status attaches to; undefined when no SHA can be established. */
    targetSha: string | undefined;
}
export declare function isReviewOutcome(v: unknown): v is ReviewOutcome;
export declare function isReviewDidNotRunCause(v: unknown): v is ReviewDidNotRunCause;
export declare function isSkippedByDesignReason(v: unknown): v is SkippedByDesignReason;
/** Validate a structured outcome record from untrusted JSON. */
export declare function normalizeReviewOutcomeRecord(v: unknown): ReviewOutcomeRecord | undefined;
/** Map a CLI error code to the closed did-not-run cause set. */
export declare function causeFromErrorCode(code: string | undefined): ReviewDidNotRunCause;
export declare function completedOutcomeOf(input: {
    outcome?: unknown;
    legacyCompleted?: boolean | undefined;
    verdict?: string | undefined;
}): 'clean' | 'findings' | undefined;
/**
 * Single owner of review-health classification (KTD1). Never parses prose:
 * every input is an explicit flag, SHA, or structured outcome.
 */
export declare function classifyReviewHealth(input: ReviewHealthInput): ReviewHealthResult;
