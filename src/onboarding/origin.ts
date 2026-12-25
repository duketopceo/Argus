import type { ExecFn } from '../detect.js'
import { ghSubprocessEnv } from '../github/host.js'
import { scrubbedExec } from './subprocess.js'

export interface RepoOrigin {
  host: string
  repo: string
  webBase: string
  ghEnv: Record<string, string>
}

/**
 * {host, repo} from a git remote URL — https or ssh, github.com or a GHE
 * host, with or without .git. Credentials embedded in an https remote are
 * discarded so they never reach output or PR links.
 */
export function parseGitRemote(url: string): { host: string; repo: string } | undefined {
  const trimmed = url.trim()
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed)
      if (parsed.port !== '' || parsed.search !== '' || parsed.hash !== '') return undefined
      const host = parsed.hostname
      if (!/^[A-Za-z0-9.-]+$/.test(host)) return undefined
      const path = parsed.pathname.replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '')
      if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(path)) return undefined
      return { host, repo: path }
    } catch {
      return undefined
    }
  }
  const m = trimmed.match(
    /^git@([A-Za-z0-9.-]+):([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?\/?$/,
  )
  return m?.[1] !== undefined && m[2] !== undefined ? { host: m[1], repo: m[2] } : undefined
}

export function originFromRemote(remote: { host: string; repo: string }): RepoOrigin {
  const webBase = `https://${remote.host}`
  return {
    host: remote.host,
    repo: remote.repo,
    webBase,
    ghEnv: { ...ghSubprocessEnv(webBase), GH_HOST: remote.host },
  }
}

export async function resolveOrigin(
  cwd: string,
  exec: ExecFn,
  timeoutMs = 30_000,
): Promise<RepoOrigin | undefined> {
  const result = await scrubbedExec(exec)(
    'git',
    ['-C', cwd, 'remote', 'get-url', 'origin'],
    timeoutMs,
  )
  if (result.code !== 0) return undefined
  const parsed = parseGitRemote(result.stdout)
  return parsed === undefined ? undefined : originFromRemote(parsed)
}
