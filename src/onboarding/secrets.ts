import type { ExecFn } from '../detect.js'
import { formatLimitSummary, type KeySummary } from './preflight.js'
import { type RepoOrigin, resolveOrigin } from './origin.js'
import { type PromptFn, confirmPrompt } from './prompt.js'

export const SECRET_NAME = 'OPENROUTER_API_KEY'
const GH_TIMEOUT_MS = 30_000

const RETAINED_ENV_KEYS = [
  'PATH',
  'HOME',
  'APPDATA',
  'USERPROFILE',
  'GH_TOKEN',
  'GITHUB_TOKEN',
  'GH_ENTERPRISE_TOKEN',
  'GITHUB_ENTERPRISE_TOKEN',
  'GH_CONFIG_DIR',
  'XDG_CONFIG_HOME',
  'XDG_CACHE_HOME',
  'XDG_STATE_HOME',
  'XDG_DATA_HOME',
] as const

export interface SecretEntry {
  name: string
  updatedAt?: string
}

export interface SecretPrerequisites {
  origin?: RepoOrigin
  ghAuth: boolean | undefined
  available: boolean
  reason?: string
}

export interface SecretSetupOptions {
  cwd: string
  env: NodeJS.ProcessEnv
  exec: ExecFn
  prompt?: PromptFn
  apiKey: string
  keySource: 'shell' | 'minted'
  keySummary: KeySummary
  origin?: RepoOrigin
  prerequisites?: SecretPrerequisites
}

export type SecretSetupResult =
  | { kind: 'written' }
  | { kind: 'declined'; existing: boolean }
  | { kind: 'skipped'; reason: string; guidance: string }
  | { kind: 'failed'; message: string }

export function buildGhSecretEnv(
  env: NodeJS.ProcessEnv,
  ghEnv: Record<string, string> = {},
): Record<string, string> {
  const out: Record<string, string> = {}
  const envEntries = Object.entries(env)
  for (const key of RETAINED_ENV_KEYS) {
    let value = env[key]
    if (value === undefined) {
      value = envEntries.find(([entryKey]) => entryKey.toUpperCase() === key)?.[1]
    }
    if (value !== undefined && value !== '') out[key] = value
  }
  for (const [key, value] of Object.entries(ghEnv)) {
    if (key !== 'OPENROUTER_API_KEY' && value !== '') out[key] = value
  }
  delete out.OPENROUTER_API_KEY
  return out
}

export async function inspectSecretPrerequisites(opts: {
  cwd: string
  env: NodeJS.ProcessEnv
  exec: ExecFn
  origin?: RepoOrigin
}): Promise<SecretPrerequisites> {
  let origin = opts.origin
  if (origin === undefined) {
    try {
      origin = await resolveOrigin(opts.cwd, opts.exec)
    } catch {
      origin = undefined
    }
  }
  if (origin === undefined) {
    return { ghAuth: undefined, available: false, reason: 'no GitHub origin remote found' }
  }
  const baseEnv = buildGhSecretEnv(opts.env, origin.ghEnv)
  let authCode: number | undefined
  try {
    const auth = await opts.exec(
      'gh',
      ['auth', 'status', '--hostname', origin.host, '--active'],
      5_000,
      undefined,
      { baseEnv },
    )
    const missingBinary =
      auth.spawnError === true || /ENOENT|not found|no such file/i.test(auth.stderr)
    authCode = missingBinary ? undefined : auth.code
  } catch {
    authCode = undefined
  }
  const ghAuth = authCode === 0 ? true : authCode === undefined ? undefined : false
  if (ghAuth !== true) {
    return {
      origin,
      ghAuth,
      available: false,
      reason: ghAuth === undefined ? 'gh CLI is not available' : 'gh is not authenticated',
    }
  }
  return { origin, ghAuth, available: true }
}

export async function listRepositorySecrets(opts: {
  env: NodeJS.ProcessEnv
  exec: ExecFn
  origin: RepoOrigin
}): Promise<{ ok: true; secrets: SecretEntry[] } | { ok: false }> {
  const baseEnv = buildGhSecretEnv(opts.env, opts.origin.ghEnv)
  try {
    const res = await opts.exec(
      'gh',
      ['secret', 'list', '--repo', opts.origin.repo, '--json', 'name,updatedAt'],
      GH_TIMEOUT_MS,
      undefined,
      { baseEnv },
    )
    if (res.code !== 0) return { ok: false }
    const parsed: unknown = JSON.parse(res.stdout)
    if (!Array.isArray(parsed)) return { ok: false }
    const secrets: SecretEntry[] = []
    for (const entry of parsed) {
      if (typeof entry !== 'object' || entry === null || !('name' in entry)) return { ok: false }
      const name = (entry as { name?: unknown }).name
      if (typeof name !== 'string' || name === '') return { ok: false }
      const updatedAt = (entry as { updatedAt?: unknown }).updatedAt
      if (updatedAt !== undefined && updatedAt !== null && typeof updatedAt !== 'string') {
        return { ok: false }
      }
      secrets.push({
        name,
        ...(typeof updatedAt === 'string' && updatedAt !== '' ? { updatedAt } : {}),
      })
    }
    return { ok: true, secrets }
  } catch {
    return { ok: false }
  }
}

export async function setupGitHubSecret(opts: SecretSetupOptions): Promise<SecretSetupResult> {
  const prompt = opts.prompt
  if (prompt === undefined) {
    return { kind: 'failed', message: 'interactive prompt is unavailable' }
  }
  let prereq = opts.prerequisites
  if (prereq === undefined) {
    prereq = await inspectSecretPrerequisites({
      cwd: opts.cwd,
      env: opts.env,
      exec: opts.exec,
      ...(opts.origin !== undefined ? { origin: opts.origin } : {}),
    })
  }
  const origin = prereq.origin ?? opts.origin
  if (!prereq.available || origin === undefined) {
    const reason = prereq.reason ?? 'repository secret setup is unavailable'
    const guidance = prereq.ghAuth === false
      ? 'run gh auth login, then add OPENROUTER_API_KEY with gh secret set'
      : 'add OPENROUTER_API_KEY to the repository secrets in GitHub settings'
    return { kind: 'skipped', reason, guidance }
  }

  const listed = await listRepositorySecrets({ env: opts.env, exec: opts.exec, origin })
  if (!listed.ok) {
    return {
      kind: 'skipped',
      reason: 'could not read existing repository secrets',
      guidance: 'check gh permissions, then add OPENROUTER_API_KEY with gh secret set',
    }
  }
  const existing = listed.secrets.find((s) => s.name === SECRET_NAME)
  const sourceLabel = opts.keySource === 'minted' ? 'minted in this session' : 'existing shell key'
  const consentQuestion =
    `Store ${SECRET_NAME} as a GitHub Actions secret in ${origin.host} ${origin.repo}? ` +
    `Key source: ${sourceLabel}; ${formatLimitSummary(opts.keySummary)}.`
  if (!(await confirmPrompt(prompt, consentQuestion))) {
    return { kind: 'declined', existing: existing !== undefined }
  }
  if (existing !== undefined) {
    const updated = existing.updatedAt ?? 'unknown'
    const replaceQuestion =
      `${SECRET_NAME} already exists in ${origin.host} ${origin.repo} (updated ${updated}). ` +
      `Replacing it overwrites the existing secret value; the old value cannot be recovered. ` +
      'Replace it?'
    if (!(await confirmPrompt(prompt, replaceQuestion))) {
      return { kind: 'declined', existing: true }
    }
  }

  const baseEnv = buildGhSecretEnv(opts.env, origin.ghEnv)
  try {
    const res = await opts.exec(
      'gh',
      ['secret', 'set', SECRET_NAME, '--repo', origin.repo],
      GH_TIMEOUT_MS,
      undefined,
      { baseEnv, stdin: opts.apiKey },
    )
    if (res.code !== 0) {
      return { kind: 'failed', message: 'failed to write repository secret (gh exited nonzero)' }
    }
    return { kind: 'written' }
  } catch {
    return { kind: 'failed', message: 'failed to write repository secret' }
  }
}
