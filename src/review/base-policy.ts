import { defaultExec, type ExecFn } from '../detect.js'
import { resolveGitHost } from '../github/host.js'
import {
  MAX_POLICY_BYTES,
  parseReviewPolicy,
  REVIEW_POLICY_FILE,
  type ReviewPolicySource,
} from './protocol.js'

const GIT_SHOW_TIMEOUT_MS = 15_000
const GITHUB_FETCH_TIMEOUT_MS = 15_000
const COMMIT_SHA_RE = /^[0-9a-f]{7,40}$/i

interface PolicyCtx {
  err: (line: string) => void
  env?: Record<string, string | undefined>
}

export type PolicyFetch = (input: string, init?: RequestInit) => Promise<Response>

export interface GithubPolicyRequest {
  repo: string
  token: string
  ctx: PolicyCtx
  fetchImpl?: PolicyFetch
}

export interface LoadBasePolicyInput {
  cwd: string
  baseSha: string | undefined
  github?: GithubPolicyRequest | undefined
  exec?: ExecFn | undefined
}

interface GithubPolicyRead {
  status: 'loaded' | 'absent' | 'error'
  text?: string
  detail?: string
}

function missingPath(stderr: string): boolean {
  return /does not exist in|exists on disk, but not in|path .* does not exist/i.test(stderr)
}

/** Read REVIEW.md from one resolved commit object — never the worktree or HEAD. */
export async function readReviewPolicyFromGit(
  cwd: string,
  sha: string,
  exec: ExecFn = defaultExec,
): Promise<ReviewPolicySource> {
  if (!COMMIT_SHA_RE.test(sha)) {
    return { status: 'unavailable', policy: {}, detail: 'base commit is not a valid SHA' }
  }
  const sizeResult = await exec(
    'git',
    ['-c', 'safe.directory=*', '-C', cwd, 'cat-file', '-s', `${sha}:${REVIEW_POLICY_FILE}`],
    GIT_SHOW_TIMEOUT_MS,
  )
  if (sizeResult.code !== 0) {
    if (missingPath(sizeResult.stderr)) {
      return { status: 'absent', policy: {}, baseSha: sha }
    }
    const detail = sizeResult.stderr.trim().slice(0, 200) || `git exited ${sizeResult.code}`
    return { status: 'unavailable', policy: {}, baseSha: sha, detail }
  }
  const size = Number(sizeResult.stdout.trim())
  if (!Number.isSafeInteger(size) || size < 0) {
    return {
      status: 'unavailable',
      policy: {},
      baseSha: sha,
      detail: 'git returned an invalid blob size',
    }
  }
  if (size > MAX_POLICY_BYTES) {
    throw new Error(`REVIEW.md exceeds ${MAX_POLICY_BYTES} bytes`)
  }
  const result = await exec(
    'git',
    ['-c', 'safe.directory=*', '-C', cwd, 'show', `${sha}:${REVIEW_POLICY_FILE}`],
    GIT_SHOW_TIMEOUT_MS,
  )
  if (result.code !== 0) {
    if (missingPath(result.stderr)) {
      return { status: 'absent', policy: {}, baseSha: sha }
    }
    const detail = result.stderr.trim().slice(0, 200) || `git exited ${result.code}`
    return { status: 'unavailable', policy: {}, baseSha: sha, detail }
  }
  return { status: 'loaded', policy: parseReviewPolicy(result.stdout), baseSha: sha }
}

async function fetchGithubPolicy(
  sha: string,
  github: GithubPolicyRequest,
): Promise<GithubPolicyRead> {
  const apiBase = resolveGitHost(github.ctx.env).apiBase
  const url = `${apiBase}/repos/${github.repo}/contents/${encodeURIComponent(REVIEW_POLICY_FILE)}?ref=${encodeURIComponent(sha)}`
  const fetchImpl = github.fetchImpl ?? fetch
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), GITHUB_FETCH_TIMEOUT_MS)
  try {
    const res = await fetchImpl(url, {
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${github.token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
      },
    })
    if (res.status === 404) return { status: 'absent' }
    if (!res.ok) {
      return { status: 'error', detail: `GitHub contents API returned ${res.status}` }
    }
    const data = (await res.json()) as {
      content?: unknown
      encoding?: unknown
    }
    if (typeof data.content !== 'string' || data.encoding !== 'base64') {
      return { status: 'error', detail: 'GitHub contents API returned no base64 file content' }
    }
    return {
      status: 'loaded',
      text: Buffer.from(data.content, 'base64').toString('utf8'),
    }
  } catch (e) {
    if (e instanceof Error && e.name === 'AbortError') {
      return { status: 'error', detail: 'GitHub contents API timed out' }
    }
    return {
      status: 'error',
      detail: `GitHub contents API failed: ${(e as Error).message}`,
    }
  } finally {
    clearTimeout(timeout)
  }
}

/**
 * Load the declarative policy from the review's base commit. GitHub PR mode
 * fetches the blob at that exact SHA first (shallow PR checkouts may not
 * contain the base object); fixture/local mode, API failures, and ambiguous
 * 404s fall back to git so absence is confirmed against the commit. A parse
 * error throws so an invalid base policy fails closed.
 */
export async function loadBaseReviewPolicy(
  input: LoadBasePolicyInput,
): Promise<ReviewPolicySource> {
  const rawSha = input.baseSha?.trim()
  if (rawSha === undefined || rawSha === '') {
    return { status: 'unavailable', policy: {}, detail: 'base commit unavailable' }
  }
  if (!COMMIT_SHA_RE.test(rawSha)) {
    return { status: 'unavailable', policy: {}, detail: 'base commit is not a valid SHA' }
  }
  const sha = rawSha.toLowerCase()
  let apiDetail: string | undefined

  if (input.github !== undefined && input.github.repo !== '' && input.github.token !== '') {
    const remote = await fetchGithubPolicy(sha, input.github)
    if (remote.status === 'loaded' && remote.text !== undefined) {
      return { status: 'loaded', policy: parseReviewPolicy(remote.text), baseSha: sha }
    }
    apiDetail =
      remote.status === 'error' ? remote.detail : 'GitHub contents API returned 404'
  }

  const local = await readReviewPolicyFromGit(input.cwd, sha, input.exec)
  if (local.status === 'loaded') return local
  if (local.status === 'absent') return local
  return {
    status: 'unavailable',
    policy: {},
    baseSha: sha,
    ...(apiDetail !== undefined
      ? { detail: `${apiDetail}; git: ${local.detail ?? 'unavailable'}` }
      : local.detail !== undefined
        ? { detail: local.detail }
        : {}),
  }
}
