export declare const DEFAULT_BRANCH = "argus/onboarding";
/** A validation message, or undefined when the repo slug is safe to use in argv and URLs. */
export declare function validateRepo(repo: string): string | undefined;
export declare function validateBranch(branch: string): string | undefined;
export interface PrOnboardingInfo {
    /** True when the repository secret is configured, whether written now or already present. */
    secretConfigured: boolean;
    /** True only when this interactive run wrote OPENROUTER_API_KEY. */
    secretWritten?: boolean;
    keySource?: 'shell' | 'minted';
    /** Non-secret ISO expiry reported by preflight, when present. */
    expiresAt?: string;
}
interface PrBodyInput {
    repo: string;
    /** Default per-run budget in USD, from the resolved config defaults. */
    budgetUsd: number;
    /** Files this PR adds. */
    paths: string[];
    /** Git host web base — defaults to github.com. */
    webBase?: string;
    /** Interactive onboarding metadata; absent for noninteractive PR creation. */
    onboarding?: PrOnboardingInfo;
}
export declare function renderPrBody(input: PrBodyInput): string;
export {};
