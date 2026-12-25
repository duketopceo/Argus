import { afterEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { main } from '../../src/cli.js'
import { fetchPrFiles, hasUsablePatch } from '../../src/cli/review-shared.js'
import type { VisionClient } from '../../src/engine/loop.js'
import type { CallCost, CallKind } from '../../src/vision/cost.js'
import type { JsonSchema, Message } from '../../src/vision/openrouter.js'
import type { ProviderRules } from '../../src/config.js'

const MIN_ENV = {
  PATH: process.env.PATH ?? '',
  HOME: process.env.HOME ?? '',
  ARGUS_SPEND_JOURNAL_DIR: join(tmpdir(), 'argus-test-spend-journal'),
}

class StubClient implements VisionClient {
  constructor(private readonly queue: { content: string }[]) {}
  async complete(opts: {
    model: string
    messages: Message[]
    schema?: JsonSchema
    provider?: ProviderRules
    kind?: CallKind
  }): Promise<{ id: string; content: string; cost: CallCost; model: string }> {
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

class ThrowingClient implements VisionClient {
  constructor(
    private readonly error: Error & { code?: string },
    private readonly counter: { count: number },
  ) {}
  async complete(): Promise<never> {
    this.counter.count += 1
    throw this.error
  }
}

const PASS = JSON.stringify({ summary: 'ok', verdict: 'pass', findings: [] })
const FINDINGS = JSON.stringify({
  summary: 'one bug',
  verdict: 'needs_changes',
  findings: [
    {
      file: 'src.ts',
      line: 1,
      severity: 'bug',
      category: 'correctness',
      message: 'L1: Broken export',
    },
  ],
})

async function materializeRepo(
  dir: string,
  reportDir: string,
  options: { change?: boolean; config?: Record<string, unknown> } = {},
): Promise<void> {
  const git = (args: string[]) =>
    execFileSync('git', ['-C', dir, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args])
  execFileSync('git', ['init', '-b', 'main', dir])
  await mkdir(join(dir, 'src'), { recursive: true })
  await writeFile(join(dir, 'src.ts'), 'export const value = 1\n')
  await writeFile(
    join(dir, 'argus-reviewer.config.json'),
    JSON.stringify({ decisionModel: '', reportDir, ...options.config }),
  )
  git(['add', '-A'])
  git(['commit', '-m', 'base'])
  if (options.change === false) return
  git(['checkout', '-b', 'feature'])
  await writeFile(join(dir, 'src.ts'), 'export const value = 2\n')
  git(['add', '-A'])
  git(['commit', '-m', 'feature'])
}

async function runReview(
  repo: string,
  extraEnv: Record<string, string> = {},
  client: VisionClient = new StubClient([]),
  args: string[] = ['--base', 'main'],
): Promise<{
  code: number
  output: string
  report: Record<string, unknown>
}> {
  const out: string[] = []
  const err: string[] = []
  const code = await main(['code-review', ...args, '--report-dir', join(repo, 'report')], {
    cwd: repo,
    env: { ...MIN_ENV, OPENROUTER_API_KEY: 'test-key', ...extraEnv },
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    createClient: () => client,
  })
  const report = JSON.parse(await readFile(join(repo, 'report', 'code-review.json'), 'utf8')) as Record<
    string,
    unknown
  >
  return { code, output: `${out.join('\n')}\n${err.join('\n')}`, report }
}

async function makeDir(): Promise<{ repo: string; reportDir: string }> {
  const root = await mkdtemp(join(tmpdir(), 'argus-outcomes-'))
  const repo = join(root, 'repo')
  const reportDir = join(root, 'report')
  await mkdir(repo, { recursive: true })
  await mkdir(reportDir, { recursive: true })
  return { repo, reportDir }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('producer review outcomes', () => {
  it('records an empty local diff as skipped by design', async () => {
    const { repo, reportDir } = await makeDir()
    await materializeRepo(repo, reportDir, { change: false })
    const { code, report } = await runReview(repo)
    expect(code).toBe(0)
    expect(report.skipped).toBe(true)
    expect(report.outcome).toEqual({ outcome: 'skipped-by-design', reason: 'empty diff' })
  })

  it('records an all-excluded diff as did not run for no reviewable lanes', async () => {
    const { repo, reportDir } = await makeDir()
    await materializeRepo(repo, reportDir, { config: { review: { exclude: ['src.ts'] } } })
    const { code, report } = await runReview(repo)
    expect(code).toBe(0)
    expect(report.skipped).toBe(true)
    expect(report.outcome).toEqual({ outcome: 'did-not-run', cause: 'no reviewable lanes' })
  })

  it('records a clean completed review with head provenance', async () => {
    const { repo, reportDir } = await makeDir()
    await materializeRepo(repo, reportDir)
    const { code, report } = await runReview(repo, {}, new StubClient([{ content: PASS }]))
    expect(code).toBe(0)
    expect(report.skipped).toBe(false)
    expect(report.outcome).toEqual({ outcome: 'clean' })
    expect(typeof report.reviewedHeadSha).toBe('string')
    const range = report.diffRange as { base: string; baseSha: string; headSha: string }
    expect(range.base).toBe('main')
    expect(range.baseSha).toMatch(/^[0-9a-f]{40}$/)
    expect(range.headSha).toBe(report.reviewedHeadSha)
  })

  it('records findings from a completed review', async () => {
    const { repo, reportDir } = await makeDir()
    await materializeRepo(repo, reportDir)
    const { code, report } = await runReview(repo, {}, new StubClient([{ content: FINDINGS }]))
    expect(code).toBe(0)
    expect(report.verdict).toBe('needs_changes')
    expect(report.outcome).toEqual({ outcome: 'findings' })
  })

  it('records an invalid model response as did not run, never clean', async () => {
    const { repo, reportDir } = await makeDir()
    await materializeRepo(repo, reportDir)
    const { code, report } = await runReview(repo, {}, new StubClient([{ content: 'not json' }]))
    expect(code).toBe(0)
    expect(report.skipped).toBe(false)
    expect(report.verdict).toBe('needs_changes')
    expect(report.summary).toContain('model response(s) were invalid')
    expect(report.outcome).toEqual({ outcome: 'did-not-run', cause: 'runtime error' })
  })

  it('records missing GitHub token as did not run', async () => {
    const { repo, reportDir } = await makeDir()
    await materializeRepo(repo, reportDir, { change: false })
    const { code, report } = await runReview(
      repo,
      { ARGUS_REVIEWER_TRACE: JSON.stringify({ repo: 'o/r', pr: '7' }) },
      undefined,
      [],
    )
    expect(code).toBe(0)
    expect(report.skipped).toBe(true)
    expect(report.outcome).toEqual({ outcome: 'did-not-run', cause: 'runtime error' })
  })

  it('maps provider failures to safe causes without leaking raw text', async () => {
    const cases: { code: string | undefined; cause: string; label: string }[] = [
      { code: 'OPENROUTER_KEY_REJECTED', cause: 'auth rejected', label: 'auth rejected' },
      { code: 'OPENROUTER_RATE_LIMITED', cause: 'quota or rate limit', label: 'quota or rate limit' },
      { code: 'PROVIDER_UNAVAILABLE', cause: 'model unavailable', label: 'model unavailable' },
      { code: 'SOMETHING_ELSE', cause: 'runtime error', label: 'runtime error' },
      { code: undefined, cause: 'runtime error', label: 'runtime error' },
    ]
    for (const testCase of cases) {
      const { repo, reportDir } = await makeDir()
      await materializeRepo(repo, reportDir)
      const error = Object.assign(
        new Error('provider body sk-secret-provider-body ghp_secret_token'),
        testCase.code === undefined ? {} : { code: testCase.code },
      )
      const calls = { count: 0 }
      const client = new ThrowingClient(error, calls)
      const { code, output, report } = await runReview(repo, {}, client)
      expect(code).toBe(1)
      expect(calls.count).toBe(1)
      expect(report.skipped).toBe(true)
      expect(report.outcome).toEqual({ outcome: 'did-not-run', cause: testCase.cause })
      expect(report.summary).toBe(`Code review skipped: review did not run: ${testCase.label}`)
      expect(output).not.toContain('sk-secret-provider-body')
      expect(output).not.toContain('ghp_secret_token')
      const serialized = JSON.stringify(report)
      expect(serialized).not.toContain('sk-secret-provider-body')
      expect(serialized).not.toContain('ghp_secret_token')
    }
  })

  it('distinguishes failed and empty PR file fetches', async () => {
    const ctx = {
      cwd: tmpdir(),
      env: {},
      out: () => {},
      err: () => {},
    } as Parameters<typeof fetchPrFiles>[3]
    vi.stubGlobal('fetch', async () => new Response('boom', { status: 500 }))
    expect(await fetchPrFiles('o/r', '7', 'tok', ctx)).toBeUndefined()

    vi.stubGlobal('fetch', async () => new Response(JSON.stringify([]), { status: 200 }))
    expect(await fetchPrFiles('o/r', '7', 'tok', ctx)).toEqual([])
  })

  it('retains changed files whose patch text is absent', async () => {
    const ctx = {
      cwd: tmpdir(),
      env: {},
      out: () => {},
      err: () => {},
    } as Parameters<typeof fetchPrFiles>[3]
    vi.stubGlobal(
      'fetch',
      async () => new Response(JSON.stringify([{ filename: 'empty.ts' }]), { status: 200 }),
    )
    expect(await fetchPrFiles('o/r', '7', 'tok', ctx)).toEqual([{ filename: 'empty.ts' }])
    expect(hasUsablePatch([{ patch: '' }])).toBe(false)
    expect(hasUsablePatch([{}])).toBe(false)
    expect(hasUsablePatch([{ patch: '@@ -1 +1 @@' }])).toBe(true)
  })
})
