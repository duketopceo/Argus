import { type Config } from '../config.js';
import { type FetchLike } from './prompt.js';
export declare const OPENROUTER_KEY_URL = "https://openrouter.ai/api/v1/key";
export declare const OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models";
export type PreflightStatus = 'pass' | 'warn' | 'fail';
export interface PreflightCheck {
    id: string;
    label: string;
    status: PreflightStatus;
    detail: string;
    fix?: string;
}
export interface KeySummary {
    limitUsd?: number;
    remainingUsd?: number;
    expiresAt?: string;
}
export declare function formatLimitSummary(summary: KeySummary): string;
export interface PreflightResult {
    checks: PreflightCheck[];
    hardFailure: boolean;
    key: KeySummary;
}
export interface PreflightOptions {
    config: Config;
    env: NodeJS.ProcessEnv;
    cwd: string;
    apiKey: string;
    fetch?: FetchLike;
    now?: () => number;
}
export declare function runPreflight(opts: PreflightOptions): Promise<PreflightResult>;
