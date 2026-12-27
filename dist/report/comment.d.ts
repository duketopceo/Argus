import type { LaneId, LaneStatus, RunManifest } from './manifest.js';
import { RunReport } from './run.js';
import { type LaneView, type ProofLevel } from './viewmodel.js';
export declare const SENTINEL = "<!-- argus-reviewer -->";
/**
 * Incremental baseline — the machine-readable marker the sticky comment
 * carries so the next run can offer a new-commits-only diff. Emitted from a
 * completed review's `reviewedHeadSha` (never from skipped or
 * budget-exceeded runs); read back by `code-review`, which verifies the
 * stored SHA via the compare API + the commit status before honoring it —
 * the comment body is attacker-editable.
 */
export declare const LAST_REVIEWED_RE: RegExp;
/**
 * Reference renderer for the sticky PR comment. NOT wired into
 * the action: `action/sticky-comment.cjs` is self-contained CJS and ships the
 * live renderer. This file renders the same grammar from the shared
 * view-model so the golden suite (tests/unit/comment-golden.test.ts) can pin
 * the two against each other: alert verdict card, lane list and findings
 * summary for every body, and the whole manifest-only and missing-key bodies.
 * Keep it honest or the parity suite guards nothing.
 */
export interface CommentMeta {
    /** Argus version shown in the footer. */
    version: string;
    /** Link to the workflow run page (evidence and artifacts). */
    runUrl?: string;
    /**
     * Workspace-relative path of this run's `report.html`. Set only when
     * the manifest is fresh, so the footer never points at a planted file.
     */
    reportHtml?: string;
}
/** The subset of code-review.json the comment head reads. */
export interface CodeReviewInput {
    ok?: boolean;
    skipped?: boolean;
    verdict?: string;
    summary?: string;
    /** Model-authored walkthrough prose (post-guard); rendered as a head line. */
    walkthrough?: string;
    visionCostUsd?: number;
    provenBlockers?: number;
    highConfidenceBlockers?: number;
    findings?: {
        file?: string;
        line?: number;
        severity?: string;
        message?: string;
        p?: number;
        suggestion?: string;
        evidence?: {
            status?: string;
        };
    }[];
    /** Echo of `review.nitsInline` — false renders the consolidated nit fold. */
    nitsInline?: boolean;
    reviewComments?: {
        body?: string;
    }[];
    headBinding?: {
        intendedSha?: string;
        status?: string;
        detail?: string;
    };
    /** Structured producer outcome; legacy reports omit it. */
    outcome?: unknown;
    /** Head SHA a completed review covered; the sticky baseline marker source. */
    reviewedHeadSha?: string;
    /** Incremental-review audit: verified baseline + covered commits. */
    incremental?: {
        since?: string;
        commits?: number;
        rejected?: string;
    };
    /** Generated-spec lane surface: per-spec status + the write PR URL. */
    generated?: {
        records?: {
            status?: string;
            validation?: string;
        }[];
        prUrl?: string;
    };
}
/** The subset of run.json the comment head reads. */
type ReportInput = Pick<RunReport, 'ok' | 'durationMs'> & {
    totals: Pick<RunReport['totals'], 'tests' | 'passed' | 'visionCostUsd'>;
    tests: {
        healEvents?: unknown[];
    }[];
};
/** One sticky-comment input, mirroring the action's five body renderers. */
export interface CommentInput {
    body: 'missing-key' | 'no-report' | 'disabled' | 'manifest' | 'full' | 'review-only';
    ok?: boolean;
    manifest?: RunManifest;
    codeReview?: CodeReviewInput;
    report?: ReportInput;
    reportDir?: string;
}
export type Proof = ProofLevel | 'none' | null;
export interface LaneRow {
    lane: LaneId;
    status: LaneStatus;
    statusLabel?: string;
    result: string;
    proof: Proof;
    spend: string;
}
/** Cell semantics mirror the action: flatten newlines, escape pipes, mask secrets, cap length. */
export declare function cell(s: unknown, max?: number): string;
export declare function code(s: unknown): string;
export declare const MAX_COMMENT_MESSAGE = 500;
/**
 * Model-or-runner-controlled text (message, evidence.detail) landing
 * in a PR comment body. Collapse to a single line, zero-width-break
 * backtick/tilde runs of >=3 so a fake ```suggestion block can't ride the
 * message past the suggestion-side guards, defuse @mentions so findings
 * can't ping arbitrary users, break `](` markdown links, and neutralize
 * `</` tags — a `</details>` in fold-rendered text escapes the fold and
 * injects top-level markdown into the bot's comment.
 */
export declare function sanitizeCommentText(s: string): string;
export declare function plural(n: number, one: string, many?: string): string;
export declare function findingsOf(cr: CodeReviewInput | undefined): NonNullable<CodeReviewInput['findings']>;
export declare function bestFindingProof(cr: CodeReviewInput | undefined): ProofLevel;
export declare function laneProof(lane: LaneId, status: LaneStatus, cr: CodeReviewInput | undefined): Proof;
export declare function manifestRow(lane: LaneView, cr: CodeReviewInput | undefined): LaneRow;
export declare function reproducedCount(cr: CodeReviewInput): number;
export declare function skipPresentation(cr: CodeReviewInput): {
    status: LaneStatus;
    statusLabel: string;
    result: string;
    proof: Proof;
    line: string;
};
/** GitHub alert type for a rendered status label. Colors come from GitHub. */
export declare function alertTypeForStatus(status: string): string;
/** The colored verdict card at the top of the comment. */
export declare function verdictAlert(status: string, verdict: string): string[];
/** One compact line per lane, in canonical order, readable on phones. */
export declare function laneList(rows: LaneRow[]): string[];
/** Headline status and word, shared by the comment and the HTML report. */
export declare function verdictOf(ok: boolean | undefined, aggregate: LaneStatus | undefined, cr: CodeReviewInput | undefined): {
    status: LaneStatus;
    label: string;
};
/** How a lead sentence marks up emphasis, code and plain text. */
export interface LeadFormat {
    strong: (s: string) => string;
    code: (s: unknown) => string;
    text: (s: unknown) => string;
}
/** The verdict line's lead: what the run proved, in one phrase. */
export declare function verdictLead(rows: LaneRow[], cr: CodeReviewInput | undefined, f?: LeadFormat): string;
export declare function manifestDuration(m: RunManifest): number | undefined;
/** First screen of any sticky body: sentinel through the findings summary. */
export declare function renderCommentHead(input: CommentInput): string;
export declare function renderMissingKeyComment(meta: CommentMeta): string;
export declare function renderDisabledComment(meta: CommentMeta): string;
/**
 * Whole manifest-only body (no code-review folds): lane names, status labels,
 * model/cost and head identity come from the shared view-model so the
 * comment agrees with the TUI and dashboard under the contract test.
 */
export declare function renderManifestComment(manifest: RunManifest, meta: CommentMeta): string;
export type CheckConclusion = 'success' | 'failure' | 'neutral';
/** Map a run report (and optional missing-key flag) to a check-run conclusion. */
export declare function conclusionFromReport(report: RunReport | undefined, missingKey?: boolean): CheckConclusion;
export {};
