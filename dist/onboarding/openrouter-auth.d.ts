import { type BrowserOpenFn, type FetchLike, type PromptFn } from './prompt.js';
export declare const OPENROUTER_AUTH_URL = "https://openrouter.ai/auth";
export declare const OPENROUTER_EXCHANGE_URL = "https://openrouter.ai/api/v1/auth/keys";
export declare const KEY_LIMIT_USD = 5;
export declare const KEY_EXPIRATION_DAYS = 30;
export declare const KEY_LABEL = "Argus onboarding";
export declare const LOOPBACK_TIMEOUT_MS = 120000;
export declare const MANUAL_KEY_INSTRUCTIONS: string[];
export interface PkcePair {
    verifier: string;
    challenge: string;
    state: string;
}
export interface AuthOptions {
    env: NodeJS.ProcessEnv;
    out: (line: string) => void;
    prompt?: PromptFn;
    openBrowser?: BrowserOpenFn;
    fetch?: FetchLike;
    isSSH?: boolean;
    loopbackTimeoutMs?: number;
    waitForEnter?: (signal: AbortSignal) => Promise<boolean>;
}
export type AuthResult = {
    kind: 'existing';
    apiKey: string;
} | {
    kind: 'minted';
    apiKey: string;
} | {
    kind: 'cancelled';
} | {
    kind: 'failed';
    message: string;
};
export declare function generatePkce(): PkcePair;
export declare function buildLoopbackAuthUrl(callbackUrl: string, pkce: PkcePair): string;
export declare function buildPasteCodeAuthUrl(pkce: PkcePair): string;
export declare function defaultWaitForEnter(signal: AbortSignal): Promise<boolean>;
export declare function acquireOpenRouterKey(opts: AuthOptions): Promise<AuthResult>;
