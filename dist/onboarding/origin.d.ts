import type { ExecFn } from '../detect.js';
export interface RepoOrigin {
    host: string;
    repo: string;
    webBase: string;
    ghEnv: Record<string, string>;
}
/**
 * {host, repo} from a git remote URL — https or ssh, github.com or a GHE
 * host, with or without .git. Credentials embedded in an https remote are
 * discarded so they never reach output or PR links.
 */
export declare function parseGitRemote(url: string): {
    host: string;
    repo: string;
} | undefined;
export declare function originFromRemote(remote: {
    host: string;
    repo: string;
}): RepoOrigin;
export declare function resolveOrigin(cwd: string, exec: ExecFn, timeoutMs?: number): Promise<RepoOrigin | undefined>;
