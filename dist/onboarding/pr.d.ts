import type { ExecFn } from '../detect.js';
import { type RepoOrigin } from './origin.js';
import { type PrOnboardingInfo } from './pr-content.js';
export { DEFAULT_BRANCH, renderPrBody, validateBranch, validateRepo } from './pr-content.js';
export declare const CONFIG_NAMES: string[];
export type InitPrPreparation = {
    kind: 'stop';
    code: number;
} | {
    kind: 'continue';
    /** Exit code after the PR is opened; nonzero when receipt or secret setup failed. */
    exitCode: number;
    onboarding?: PrOnboardingInfo;
};
export interface InitPrOptions {
    cwd: string;
    exec: ExecFn;
    repo: string | undefined;
    branch: string;
    budgetUsd: number;
    /** Runs after existing-PR, conflict, flag and base checks, before any branch or PR mutation. */
    prepare?: (origin: RepoOrigin) => Promise<InitPrPreparation>;
}
export type InitPrResult = {
    kind: 'created';
    url: string;
    repo: string;
    branch: string;
    exitCode: number;
    onboarding?: PrOnboardingInfo;
} | {
    kind: 'existing';
    url: string;
    repo: string;
    branch: string;
} | {
    kind: 'stopped';
    code: number;
};
export declare function initPr(opts: InitPrOptions): Promise<InitPrResult>;
