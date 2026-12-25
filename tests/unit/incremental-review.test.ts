import { afterEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { main } from '../../src/cli.js'
import type { VisionClient } from '../../src/engine/loop.js'
import { parseMention } from '../../src/mention.js'
import type { CallCost, CallKind } from '../../src/vision/cost.js'
import type { JsonSchema, Message } from '../../src/vision/openrouter.js'
import type { ProviderRules } from '../../src/config.js'
import { hashProtocol, resolveEffectiveProtocol } from '../../src/review/protocol.js'

const MIN_ENV = { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', ARGUS_SPEND_JOURNAL_DIR: join(tmpdir(), 'argus-test-spend-journal') }

const HEAD = 'a'.repeat(40)
const PREV = 'b'.repeat(40)
const MERGE_BASE = 'c'.repeat(40)
const DEFAULT_PROTOCOL = hashProtocol(
  resolveEffectiveProtocol({ profiles: [], langPacks: true, instructions: [] }, {}, {}),
)
const DEFAULT_STATUS_URL = `https://github.com/o/r/actions/runs/1?pr=1&attempt=1&protocol=${DEFAULT_PROTOCOL}`

class StubClient implements VisionClient {
  calls: { kind: CallKind | undefined; model: string; messages: Message[] }[] = []
  constructor(private queue: { content: string }[]) {}
  async complete(opts: {
    model: string
    messages: Message[]
    schema?: JsonSchema
    provider?: ProviderRules
    kind?: CallKind
  }): Promise<{ id: string; content: string; cost: CallCost; model: string }> {
    this.calls.push({ kind: opts.kind, model: opts.model, messages: opts.messages })
    const next = this.queue.shift()
    if (next === undefined) throw new Error('StubClient queue exhausted')
    const cost: CallCost = {
      model: opts.model,
      provider: 'stub',
      tokens: 10,
      costUsd: 0.001,
      kind: opts.kind ?? 'code',
    }
    return { id: 'stub', content: next.content, cost, model: opts.model }
  }
}

const PASS = JSON.stringify({ summary: 'ok', verdict: 'pass', findings: [] })

/** Minimal git repo so readCheckoutSha / the secrets lane's base probe run. */
async function materializeRepo(dir: string, reportDir: string): Promise<string> {
  const git = (args: string[]) =>
    execFileSync('git', ['-C', dir, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args])
  execFileSync('git', ['-C', dir, 'init', '-b', 'main'])
  await writeFile(join(dir, 'src.ts'), 'export const value = 1\n')
  await writeFile(
    join(dir, 'argus-reviewer.config.json'),
    JSON.stringify({ decisionModel: '', reportDir }),
  )
  git(['add', '-A'])
  git(['commit', '-m', 'head'])
  return execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
}

const response = (body: unknown) =>
  ({
    ok: true,
    status: 200,
    statusText: 'OK',
    json: async () => body,
  }) as Response

const NOT_FOUND = { ok: false, status: 404, statusText: 'Not Found', json: async () => ({}) } as Response

interface FetchRoutes {
  /** Sticky-comment body when a baseline marker exists; undefined → no marker. */
  stickyBody?: string
  /** compare(status) for the candidate..head call; '404' maps to undefined. */
  compareStatus?: string
  /** Files the compare call returns on incremental verification. */
  compareFiles?: { filename: string; patch: string }[]
  compareCommits?: number
  /** PR head returned by /pulls/1; defaults to HEAD fixture SHA. */
  headSha?: string
  /** Whether the candidate SHA carries the argus-reviewer commit status. */
  reviewedStatus?: boolean
  /** Repository visibility for the local CLI gate (default private). */
  repoPrivate?: boolean
  /** Whether the PR head comes from a fork. */
  fork?: boolean
  /** target_url on the reviewed status; defaults to the current protocol. */
  statusTargetUrl?: string
  /** Files the pulls/files fallback returns. */
  prFiles?: { filename: string; patch?: string }[]
}

/**
 * Route api.github.com calls the way a real PR-context run does:
 * /pulls (meta + merge-base compare), /issues/comments (sticky baseline),
 * /commits/<sha>/status (the forge check), /compare (incremental files).
 */
function stubGitHub(routes: FetchRoutes) {
  const seen: string[] = []
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const url = String(input)
    seen.push(url)
    if (url.includes('/issues/1/comments')) {
      return response(
        routes.stickyBody !== undefined ? [{ body: routes.stickyBody }] : [{ body: 'plain comment' }],
      )
    }
    // Commit-status check — the candidate SHA (PREV) and, on the
    // equal-to-head path, HEAD itself.
    if (/^https:\/\/api\.github\.com\/repos\/o\/r\/commits\/[0-9a-f]+\/status/.test(url)) {
      return response({
        statuses:
          routes.reviewedStatus === true
            ? [{ context: 'argus-reviewer', state: 'success', target_url: routes.statusTargetUrl ?? DEFAULT_STATUS_URL }]
            : [],
      })
    }
    if (url.includes('/compare/')) {
      if (url.includes(`/compare/${PREV}`)) {
        if (routes.compareStatus === '404') return NOT_FOUND
        return response({
          status: routes.compareStatus ?? 'ahead',
          total_commits: routes.compareCommits ?? 2,
          merge_base_commit: { sha: PREV },
          files: routes.compareFiles ?? [
            { filename: 'src/new.ts', patch: '@@ -0,0 +1 @@\n+export const n = 1' },
          ],
        })
      }
      // fetchPrMeta's merge-base derivation.
      return response({ merge_base_commit: { sha: MERGE_BASE } })
    }
    if (/^https:\/\/api\.github\.com\/repos\/o\/r$/.test(url)) {
      return response({ private: routes.repoPrivate ?? true })
    }
    if (url.includes('/pulls/1/files')) {
      return response(
        routes.prFiles ?? [
          { filename: 'src.ts', patch: '@@ -1 +1 @@\n-old\n+new' },
          { filename: 'src/old.ts', patch: '@@ -1 +1 @@\n-a\n+b' },
        ],
      )
    }
    if (url.includes('/pulls/1')) {
      return response({
        head: { sha: routes.headSha ?? HEAD, repo: { fork: routes.fork ?? false } },
        base: { sha: 'f'.repeat(40), ref: 'main' },
        author_association: 'MEMBER',
        labels: [],
      })
    }
    if (url.includes('/check-runs')) return response({ check_runs: [] })
    throw new Error(`unexpected fetch: ${url}`)
  })
  return seen
}

function runReview(cwd: string, reportDir: string, client: StubClient, args: string[] = [], env: Record<string, string> = {}) {
  return main(['code-review', '--report-dir', reportDir, ...args], {
    cwd,
    env: {
      ...MIN_ENV,
      GITHUB_REPOSITORY: 'o/r',
      GITHUB_TOKEN: 'token',
      OPENROUTER_API_KEY: 'test-key',
      ARGUS_REVIEWER_TRACE: JSON.stringify({ repo: 'o/r', pr: '1' }),
      ...env,
    },
    out: () => undefined,
    err: () => undefined,
    createClient: () => client,
  })
}

const STICKY = (sha: string) =>
  `<!-- argus-reviewer -->\n### Argus: passed\n...\n<!-- argus:last-reviewed-sha:${sha} -->`

describe('parseMention — review full', () => {
  it('captures the full arg on review', () => {
    expect(parseMention('@argus review full')).toEqual({ name: 'review', arg: 'full' })
    expect(parseMention('@argus review')).toEqual({ name: 'review' })
    expect(parseMention('@argus review nonsense')).toEqual({ name: 'review', arg: 'nonsense' })
  })
})

describe('code-review — incremental baseline', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('honors a verified baseline: covers only base..head, names the range', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'argus-inc-'))
    const reportDir = join(cwd, 'report')
    const headSha = await materializeRepo(cwd, reportDir)
    const seen = stubGitHub({
      headSha,
      stickyBody: STICKY(PREV),
      reviewedStatus: true,
      compareStatus: 'ahead',
      compareCommits: 2,
    })
    const client = new StubClient([{ content: PASS }])
    const code = await runReview(cwd, reportDir, client)
    expect(code).toBe(0)
    // The incremental diff came from compare — the pulls/files endpoint never ran.
    expect(seen.some((u) => u.includes('/pulls/1/files'))).toBe(false)
    expect(seen.some((u) => u.includes(`/compare/${PREV}...${headSha}`))).toBe(true)
    const report = JSON.parse(await readFile(join(reportDir, 'code-review.json'), 'utf8'))
    expect(report.incremental).toEqual({ since: PREV, commits: 2 })
    expect(report.diffRange).toEqual({ base: 'last-reviewed', baseSha: PREV, headSha })
    expect(report.reviewedHeadSha).toBe(headSha)
    expect(client.calls.length).toBeGreaterThan(0)
    const prompt = JSON.stringify(client.calls.map((c) => c.messages))
    expect(prompt).toContain('src/new.ts')
    expect(prompt).not.toContain('src/old.ts')
  })

  it('equal-to-head: informational skip, no model calls, marker preserved', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'argus-inc-'))
    const reportDir = join(cwd, 'report')
    await materializeRepo(cwd, reportDir)
    stubGitHub({ stickyBody: STICKY(HEAD), reviewedStatus: true })
    const client = new StubClient([])
    const code = await runReview(cwd, reportDir, client)
    expect(code).toBe(0)
    const report = JSON.parse(await readFile(join(reportDir, 'code-review.json'), 'utf8'))
    expect(report.skipped).toBe(true)
    expect(report.summary).toContain('unchanged')
    // The baseline survives the informational run — the next push diffs from it.
    expect(report.reviewedHeadSha).toBe(HEAD)
    expect(report.incremental).toEqual({ since: HEAD, commits: 0 })
    expect(report.diffRange).toEqual({ base: 'last-reviewed', baseSha: HEAD, headSha: HEAD })
    expect(client.calls).toHaveLength(0)
  })

  it('did-not-run when every retained file lacks a patch after exclusions', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'argus-inc-'))
    const reportDir = join(cwd, 'report')
    await materializeRepo(cwd, reportDir)
    stubGitHub({
      prFiles: [
        { filename: 'dist/bundle.js', patch: '@@ -1 +1 @@\n-old\n+new' },
        { filename: 'src.ts' },
      ],
    })
    const client = new StubClient([])
    const code = await runReview(cwd, reportDir, client)
    expect(code).toBe(0)
    const report = JSON.parse(await readFile(join(reportDir, 'code-review.json'), 'utf8'))
    expect(report.outcome).toMatchObject({ outcome: 'did-not-run', cause: 'runtime error' })
    expect(report.summary).toContain('without patch text')
    expect(report.reviewedHeadSha).toBeUndefined()
    expect(client.calls).toHaveLength(0)
  })

  it('forged marker: ancestor SHA with no Argus status falls back to the full diff', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'argus-inc-'))
    const reportDir = join(cwd, 'report')
    await materializeRepo(cwd, reportDir)
    const seen = stubGitHub({
      stickyBody: STICKY(PREV),
      reviewedStatus: false, // the PR author edited the comment — no Argus run exists there
      compareStatus: 'ahead',
    })
    const client = new StubClient([{ content: PASS }])
    const errs: string[] = []
    const code = await main(['code-review', '--report-dir', reportDir], {
      cwd,
      env: {
        ...MIN_ENV,
        GITHUB_REPOSITORY: 'o/r',
        GITHUB_TOKEN: 'token',
        OPENROUTER_API_KEY: 'test-key',
        ARGUS_REVIEWER_TRACE: JSON.stringify({ repo: 'o/r', pr: '1' }),
      },
      out: () => undefined,
      err: (l: string) => errs.push(l),
      createClient: () => client,
    })
    expect(code).toBe(0)
    expect(seen.some((u) => u.includes('/pulls/1/files'))).toBe(true)
    const report = JSON.parse(await readFile(join(reportDir, 'code-review.json'), 'utf8'))
    expect(report.incremental.rejected).toContain('current review protocol')
    expect(report.incremental.since).toBeUndefined()
    expect(report.diffRange.baseSha).toBe(MERGE_BASE)
    expect(errs.some((l) => l.includes('forged'))).toBe(true)
  })

  it('rejects a reviewed status whose protocol marker is missing', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'argus-inc-'))
    const reportDir = join(cwd, 'report')
    await materializeRepo(cwd, reportDir)
    const seen = stubGitHub({
      stickyBody: STICKY(PREV),
      reviewedStatus: true,
      statusTargetUrl: 'https://github.com/o/r/actions/runs/1?pr=1&attempt=1',
      compareStatus: 'ahead',
    })
    const client = new StubClient([{ content: PASS }])
    const code = await runReview(cwd, reportDir, client)
    expect(code).toBe(0)
    expect(seen.some((u) => u.includes('/pulls/1/files'))).toBe(true)
    const report = JSON.parse(await readFile(join(reportDir, 'code-review.json'), 'utf8'))
    expect(report.incremental.rejected).toContain('current review protocol')
  })

  it('rejects a reviewed status whose protocol marker is from another policy', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'argus-inc-'))
    const reportDir = join(cwd, 'report')
    await materializeRepo(cwd, reportDir)
    const seen = stubGitHub({
      stickyBody: STICKY(PREV),
      reviewedStatus: true,
      statusTargetUrl: `https://github.com/o/r/actions/runs/1?protocol=${'f'.repeat(64)}`,
      compareStatus: 'ahead',
    })
    const client = new StubClient([{ content: PASS }])
    const code = await runReview(cwd, reportDir, client)
    expect(code).toBe(0)
    expect(seen.some((u) => u.includes('/pulls/1/files'))).toBe(true)
    const report = JSON.parse(await readFile(join(reportDir, 'code-review.json'), 'utf8'))
    expect(report.incremental.rejected).toContain('current review protocol')
  })

  it('force-push: a diverged stored SHA falls back to the full diff', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'argus-inc-'))
    const reportDir = join(cwd, 'report')
    await materializeRepo(cwd, reportDir)
    const seen = stubGitHub({
      stickyBody: STICKY(PREV),
      reviewedStatus: true,
      compareStatus: 'diverged',
    })
    const client = new StubClient([{ content: PASS }])
    const code = await runReview(cwd, reportDir, client)
    expect(code).toBe(0)
    expect(seen.some((u) => u.includes('/pulls/1/files'))).toBe(true)
    const report = JSON.parse(await readFile(join(reportDir, 'code-review.json'), 'utf8'))
    expect(report.incremental.rejected).toContain('not an ancestor')
  })

  it('unreachable in a shallow clone: full diff with a named reason', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'argus-inc-'))
    const reportDir = join(cwd, 'report')
    await materializeRepo(cwd, reportDir)
    stubGitHub({ stickyBody: STICKY(PREV), compareStatus: '404' })
    const client = new StubClient([{ content: PASS }])
    const code = await runReview(cwd, reportDir, client)
    expect(code).toBe(0)
    const report = JSON.parse(await readFile(join(reportDir, 'code-review.json'), 'utf8'))
    expect(report.incremental.rejected).toContain('unreachable')
  })

  it('no marker on the sticky: full diff, no rejection record', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'argus-inc-'))
    const reportDir = join(cwd, 'report')
    const headSha = await materializeRepo(cwd, reportDir)
    stubGitHub({ headSha, stickyBody: '<!-- argus-reviewer -->\n### Argus: passed\n' })
    const client = new StubClient([{ content: PASS }])
    const code = await runReview(cwd, reportDir, client)
    expect(code).toBe(0)
    const report = JSON.parse(await readFile(join(reportDir, 'code-review.json'), 'utf8'))
    expect(report.incremental).toBeUndefined()
    expect(report.reviewedHeadSha).toBe(headSha)
  })

  it.each([
    { args: ['--full'], env: {} },
    { args: [] as string[], env: { ARGUS_REVIEW_FULL: '1' } },
  ])(
    '--full and ARGUS_REVIEW_FULL bypass the baseline entirely ($args / $env)',
    async ({ args, env }) => {
      const cwd = await mkdtemp(join(tmpdir(), 'argus-inc-'))
      const reportDir = join(cwd, 'report')
      await materializeRepo(cwd, reportDir)
      const seen = stubGitHub({ stickyBody: STICKY(PREV), reviewedStatus: true })
      const client = new StubClient([{ content: PASS }])
      const code = await runReview(cwd, reportDir, client, args, env)
      expect(code).toBe(0)
      // Forced full: the sticky baseline is never even read.
      expect(seen.some((u) => u.includes('/issues/1/comments'))).toBe(false)
      const report = JSON.parse(await readFile(join(reportDir, 'code-review.json'), 'utf8'))
      expect(report.incremental).toBeUndefined()
    },
  )

  it('light routing sends a docs-only diff through the docs prompt', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'argus-inc-'))
    const reportDir = join(cwd, 'report')
    await materializeRepo(cwd, reportDir)
    stubGitHub({
      prFiles: [{ filename: 'docs/guide.md', patch: '@@ -0,0 +1 @@\n+# Guide' }],
    })
    const client = new StubClient([{ content: PASS }])
    const code = await runReview(cwd, reportDir, client, [], { OPENROUTER_API_KEY: '' })
    expect(code).toBe(0)
    expect(JSON.stringify(client.calls.map((c) => c.messages))).toContain('Light review — documentation only')
    const report = JSON.parse(await readFile(join(reportDir, 'code-review.json'), 'utf8'))
    expect(report.scope.changeClass).toBe('docs')
    expect(report.scope.excludedFiles).toBe(0)
  })

  it('light routing keeps lockfiles for a dependency-only diff despite review.exclude', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'argus-inc-'))
    const reportDir = join(cwd, 'report')
    await materializeRepo(cwd, reportDir)
    stubGitHub({
      prFiles: [{ filename: 'package-lock.json', patch: '@@ -1 +1 @@\n-old\n+new' }],
    })
    const client = new StubClient([{ content: PASS }])
    const code = await runReview(cwd, reportDir, client)
    expect(code).toBe(0)
    expect(JSON.stringify(client.calls.map((c) => c.messages))).toContain('dependency manifests or lockfiles only')
    const report = JSON.parse(await readFile(join(reportDir, 'code-review.json'), 'utf8'))
    expect(report.scope.changeClass).toBe('deps')
    expect(report.scope.excludedFiles).toBe(0)
    expect(report.scope.reviewedFiles).toBe(1)
  })

  it('light routing can be disabled and keeps sensitive docs paths on full review', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'argus-inc-'))
    const reportDir = join(cwd, 'report')
    await materializeRepo(cwd, reportDir)
    stubGitHub({
      prFiles: [{ filename: 'docs/guide.md', patch: '@@ -0,0 +1 @@\n+# Guide' }],
    })
    const disabledClient = new StubClient([{ content: PASS }])
    await runReview(cwd, reportDir, disabledClient, [], { ARGUS_REVIEW_LIGHT_ROUTING: 'false' })
    expect(JSON.stringify(disabledClient.calls.map((c) => c.messages))).not.toContain('Light review —')

    const cwd2 = await mkdtemp(join(tmpdir(), 'argus-inc-'))
    const reportDir2 = join(cwd2, 'report')
    await materializeRepo(cwd2, reportDir2)
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/issues/1/comments')) return response([{ body: 'plain comment' }])
      if (url.includes('/pulls/1/files')) {
        return response([{ filename: '.github/instructions.md', patch: '@@ -0,0 +1 @@\n+rule' }])
      }
      if (url.includes('/pulls/1')) {
        return response({ head: { sha: HEAD, repo: { fork: false } }, base: { sha: 'f'.repeat(40), ref: 'main' }, author_association: 'MEMBER', labels: [] })
      }
      if (url.includes('/check-runs')) return response({ check_runs: [] })
      if (url.includes('/compare/')) return response({ merge_base_commit: { sha: MERGE_BASE } })
      throw new Error(`unexpected fetch: ${url}`)
    })
    const sensitiveClient = new StubClient([{ content: PASS }])
    await runReview(cwd2, reportDir2, sensitiveClient)
    expect(JSON.stringify(sensitiveClient.calls.map((c) => c.messages))).not.toContain('Light review —')
    const report = JSON.parse(await readFile(join(reportDir2, 'code-review.json'), 'utf8'))
    expect(report.scope.changeClass).toBe('full')
  })

  it('CLI provider runs on a trusted private same-repo PR and records limits plus unknown cost', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'argus-inc-'))
    const reportDir = join(cwd, 'report')
    await materializeRepo(cwd, reportDir)
    stubGitHub({ prFiles: [{ filename: 'src.ts', patch: '@@ -1 +1 @@\n-old\n+new' }], repoPrivate: true })
    const client = new StubClient([{ content: PASS }])
    const code = await runReview(cwd, reportDir, client, [], {
      ARGUS_REVIEW_PROVIDER: 'cli',
      OPENROUTER_API_KEY: '',
    })
    expect(code).toBe(0)
    const report = JSON.parse(await readFile(join(reportDir, 'code-review.json'), 'utf8'))
    expect(report.reviewProvider).toBe('cli')
    expect(report.costUnknown).toBe(true)
    expect(report.degradations.join(' ')).toContain('local CLI review')
    expect(client.calls.length).toBeGreaterThan(0)
  })

  it('CLI provider refuses public repositories and fork PRs before any model call', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'argus-inc-'))
    const reportDir = join(cwd, 'report')
    await materializeRepo(cwd, reportDir)
    stubGitHub({ prFiles: [{ filename: 'src.ts', patch: '@@ -1 +1 @@\n-old\n+new' }], repoPrivate: false })
    const publicClient = new StubClient([{ content: PASS }])
    await runReview(cwd, reportDir, publicClient, [], {
      ARGUS_REVIEW_PROVIDER: 'cli',
      OPENROUTER_API_KEY: '',
    })
    const report = JSON.parse(await readFile(join(reportDir, 'code-review.json'), 'utf8'))
    expect(report.outcome).toMatchObject({ outcome: 'did-not-run' })
    expect(report.summary).toContain('private repository')
    expect(publicClient.calls).toHaveLength(0)

    const cwd2 = await mkdtemp(join(tmpdir(), 'argus-inc-'))
    const reportDir2 = join(cwd2, 'report')
    await materializeRepo(cwd2, reportDir2)
    stubGitHub({ prFiles: [{ filename: 'src.ts', patch: '@@ -1 +1 @@\n-old\n+new' }], repoPrivate: true, fork: true })
    const forkClient = new StubClient([{ content: PASS }])
    await runReview(cwd2, reportDir2, forkClient, [], {
      ARGUS_REVIEW_PROVIDER: 'cli',
      OPENROUTER_API_KEY: '',
    })
    const forkReport = JSON.parse(await readFile(join(reportDir2, 'code-review.json'), 'utf8'))
    expect(forkReport.outcome).toMatchObject({ outcome: 'did-not-run' })
    expect(forkReport.summary).toContain('trusted, same-repository, private')
    expect(forkClient.calls).toHaveLength(0)
  })
})
