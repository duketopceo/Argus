import type { ExecFn } from '../detect.js';
import { type KeySummary } from './preflight.js';
import { type RepoOrigin } from './origin.js';
import { type PromptFn } from './prompt.js';
export declare const SECRET_NAME = "OPENROUTER_API_KEY";
export interface SecretEntry {
    name: string;
    updatedAt?: string;
}
export interface SecretPrerequisites {
    origin?: RepoOrigin;
    ghAuth: boolean | undefined;
    available: boolean;
    reason?: string;
}
export interface SecretSetupOptions {
    cwd: string;
    env: NodeJS.ProcessEnv;
    exec: ExecFn;
    out: (line: string) => void;
    prompt?: PromptFn;
    apiKey: string;
    keySource: 'shell' | 'minted';
    keySummary: KeySummary;
    origin?: RepoOrigin;
    prerequisites?: SecretPrerequisites;
}
export type SecretSetupResult = {
    kind: 'written';
} | {
    kind: 'declined';
    existing: boolean;
} | {
    kind: 'skipped';
    reason: string;
    guidance: string;
} | {
    kind: 'failed';
    message: string;
};
export declare function buildGhSecretEnv(env: NodeJS.ProcessEnv, ghEnv?: Record<string, string>): Record<string, string>;
export declare function inspectSecretPrerequisites(opts: {
    cwd: string;
    env: NodeJS.ProcessEnv;
    exec: ExecFn;
    origin?: RepoOrigin;
}): Promise<SecretPrerequisites>;
export declare function listRepositorySecrets(opts: {
    env: NodeJS.ProcessEnv;
    exec: ExecFn;
    origin: RepoOrigin;
}): Promise<{
    ok: true;
    secrets: SecretEntry[];
} | {
    ok: false;
}>;
export declare function setupGitHubSecret(opts: SecretSetupOptions): Promise<SecretSetupResult>;
