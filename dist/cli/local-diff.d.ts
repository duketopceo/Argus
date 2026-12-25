import { type ExecFn } from '../detect.js';
import type { PrMeta } from '../evidence/ci.js';
export interface PrFile {
    filename: string;
    previous_filename?: string;
    patch?: string;
}
export type LocalDiffScope = {
    kind: 'commit';
    parentSha: string;
    commitSha?: string;
} | {
    kind: 'unborn';
};
export type LocalDiffResult = {
    files: PrFile[];
    meta: PrMeta & {
        headSha: string;
        baseSha: string;
    };
    diff: string;
} | {
    error: string;
};
export type LoadedLocalDiff = Extract<LocalDiffResult, {
    files: PrFile[];
}>;
export interface PreloadedLocalReview {
    result: LoadedLocalDiff;
    baseLabel: string;
    detail?: string;
}
/**
 * Split `git diff` text into per-file PrFile entries - the local-diff
 * equivalent of the PR-files API response (which also reports `patch`
 * per file). `+++ b/` names new/copied files; `--- a/` covers deletions.
 */
export declare function filesFromUnifiedDiff(diff: string): PrFile[];
export declare const DIFF_PREFIX_FLAGS: string[];
export declare function isSensitiveNewFilePath(name: string): boolean;
export declare function filterUnifiedDiff(diff: string, excluded: string[], omitSensitive: boolean): string;
export declare function loadLocalDiff(cwd: string, baseRef: string | undefined, exec?: ExecFn, opts?: {
    excludeDirs?: string[];
    scope?: LocalDiffScope;
    omitSensitiveNewFiles?: boolean;
}): Promise<LocalDiffResult>;
