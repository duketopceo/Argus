import { type Ctx, type CliDeps } from './shared.js';
export interface CodeReviewInternalOptions {
    apiKey?: string;
    localTarget?: {
        kind: 'commit';
        parentSha: string;
    } | {
        kind: 'worktree';
    } | {
        kind: 'unborn';
    };
    extraExcludeDirs?: string[];
    omitSensitiveNewFiles?: boolean;
}
export declare function cmdCodeReview(args: string[], ctx: Ctx, deps: CliDeps, internal?: CodeReviewInternalOptions): Promise<number>;
