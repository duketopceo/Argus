import { type Config } from '../config.js';
import { type ExecFn } from '../detect.js';
import { type CodeReviewReport, type PreloadedLocalReview } from '../cli/review-shared.js';
import type { CliDeps } from '../cli/shared.js';
export type ReceiptTarget = {
    kind: 'commit';
    parentSha: string;
    commitSha: string;
} | {
    kind: 'worktree';
    headSha: string;
} | {
    kind: 'unborn';
};
export type ReceiptResult = {
    kind: 'success';
    verdict: 'pass' | 'needs_changes' | 'approve';
    findings: number;
    calls: number;
    costUsd: number;
    elapsedMs: number;
    partial: boolean;
    model: string;
} | {
    kind: 'skipped';
    reason: string;
} | {
    kind: 'failed';
    message: string;
    cause?: string;
    fix?: string;
};
export declare function hasReviewCoverage(report: Pick<CodeReviewReport, 'scope' | 'calls'>): boolean;
export interface ReceiptOptions {
    cwd: string;
    env: NodeJS.ProcessEnv;
    out: (line: string) => void;
    err?: (line: string) => void;
    apiKey: string;
    config?: Config;
    exec?: ExecFn;
    createClient?: CliDeps['createClient'];
    now?: () => number;
}
export type ReceiptTargetSelection = {
    kind: 'target';
    target: ReceiptTarget;
    label: string;
    review: PreloadedLocalReview;
} | {
    kind: 'skip';
    reason: string;
} | {
    kind: 'error';
    message: string;
};
export declare function selectReceiptTarget(cwd: string, exec?: ExecFn, excludeDirs?: string[], omitSensitiveNewFiles?: boolean): Promise<ReceiptTargetSelection>;
export declare function runReceipt(opts: ReceiptOptions): Promise<ReceiptResult>;
