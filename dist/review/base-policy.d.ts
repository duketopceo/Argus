import { type ExecFn } from '../detect.js';
import { type ReviewPolicySource } from './protocol.js';
interface PolicyCtx {
    err: (line: string) => void;
    env?: Record<string, string | undefined>;
}
export type PolicyFetch = (input: string, init?: RequestInit) => Promise<Response>;
export interface GithubPolicyRequest {
    repo: string;
    token: string;
    ctx: PolicyCtx;
    fetchImpl?: PolicyFetch;
}
export interface LoadBasePolicyInput {
    cwd: string;
    baseSha: string | undefined;
    github?: GithubPolicyRequest | undefined;
    exec?: ExecFn | undefined;
}
/** Read REVIEW.md from one resolved commit object — never the worktree or HEAD. */
export declare function readReviewPolicyFromGit(cwd: string, sha: string, exec?: ExecFn): Promise<ReviewPolicySource>;
/**
 * Load the declarative policy from the review's base commit. GitHub PR mode
 * fetches the blob at that exact SHA first (shallow PR checkouts may not
 * contain the base object); fixture/local mode, API failures, and ambiguous
 * 404s fall back to git so absence is confirmed against the commit. A parse
 * error throws so an invalid base policy fails closed.
 */
export declare function loadBaseReviewPolicy(input: LoadBasePolicyInput): Promise<ReviewPolicySource>;
export {};
