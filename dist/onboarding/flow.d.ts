import type { Config } from '../config.js';
import { type ExecFn } from '../detect.js';
import type { CliDeps } from '../cli/shared.js';
import type { BrowserOpenFn, FetchLike, PromptFn } from './prompt.js';
import { type KeySummary } from './preflight.js';
import type { RepoOrigin } from './origin.js';
import type { PrOnboardingInfo } from './pr-content.js';
import { type ReceiptResult } from './receipt.js';
export type OnboardingOutcomeKind = 'success' | 'hard-failure' | 'auth-cancel' | 'auth-failure' | 'secret-write-failure' | 'receipt-failure';
export interface OnboardingFlowOptions {
    cwd: string;
    env: NodeJS.ProcessEnv;
    out: (line: string) => void;
    err?: (line: string) => void;
    config: Config;
    exec?: ExecFn;
    prompt?: PromptFn;
    openBrowser?: BrowserOpenFn;
    fetch?: FetchLike;
    now?: () => number;
    createClient?: CliDeps['createClient'];
    origin?: RepoOrigin;
    isSSH?: boolean;
    loopbackTimeoutMs?: number;
    waitForEnter?: (signal: AbortSignal) => Promise<boolean>;
}
export interface OnboardingFlowResult {
    kind: OnboardingOutcomeKind;
    keySource?: 'shell' | 'minted';
    keySummary?: KeySummary;
    secretStatus?: 'configured' | 'not-configured';
    receipt?: ReceiptResult;
    body: PrOnboardingInfo;
}
export declare function runOnboardingFlow(opts: OnboardingFlowOptions): Promise<OnboardingFlowResult>;
