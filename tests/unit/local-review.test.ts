import { afterEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { loadLocalDiff, main } from '../../src/cli.js'
import type { VisionClient } from '../../src/engine/loop.js'
import type { CallCost, CallKind } from '../../src/vision/cost.js'
import type { JsonSchema, Message } from '../../src/vision/openrouter.js'
import type { ProviderRules } from '../../src/config.js'

const MIN_ENV = { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', ARGUS_SPEND_JOURNAL_DIR: join(tmpdir(), 'argus-test-spend-journal') }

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
    const cost: CallCost = { model: opts.model, provider: 'stub', tokens: 10, costUsd: 0.001, kind: opts.kind ?? 'code' }
    return { id: 'stub', content: next.content, cost, model: opts.model }
  }
}

/**
 * Build a git repo at `dir`: baseFiles committed on `main`, headFiles
 * committed on `feature` (checked out), dirtyFiles left uncommitted.
 */
function materializeRepo(
  dir: string,
  baseFiles: Record<string, string>,
  headFiles: Record<string, string>,
  dirtyFiles: Record<string, string> = {},
): void {
  const git = (args: string[]) =>
    execFileSync('git', ['-C', dir, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args])
  const write = (files: Record<string, string>) => {
    for (const [name, content] of Object.entries(files)) {
      execFileSync('mkdir', ['-p', join(dir, name, '..')])
      execFileSync('sh', ['-c', `cat > ${join(dir, name)}`], { input: content })
    }
  }
  execFileSync('git', ['-C', dir, 'init', '-b', 'main'])
  write(baseFiles)
  git(['add', '-A'])
  git(['commit', '--allow-empty', '-m', 'base'])
  git(['checkout', '-b', 'feature'])
  write(headFiles)
  git(['add', '-A'])
  git(['commit', '--allow-empty', '-m', 'head'])
  write(dirtyFiles) // uncommitted — lands via `git diff <merge-base>` (worktree)
}

const PASS = { content: JSON.stringify({ summary: 'ok', verdict: 'pass', findings: [] }) }

async function writeConfig(
  cwd: string,
  reportDir: string,
  extra: Record<string, unknown> = {},
): Promise<void> {
  // decisionModel '' disables adjudication — deterministic regex-only lane.
  await writeFile(
    join(cwd, 'argus-reviewer.config.json'),
    JSON.stringify({ decisionModel: '', reportDir, ...extra }),
  )
}

describe('loadLocalDiff', () => {
  it('resolves base, diffs merge-base vs the working tree', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'argus-local-'))
    materializeRepo(
      dir,
      { 'src/a.ts': 'export const a = 1\n' },
      { 'src/a.ts': 'export const a = 2\n' },
      { 'src/dirty.ts': 'export const dirty = 1\n' },
    )
    const res = await loadLocalDiff(dir, 'main')
    expect('error' in res).toBe(false)
    if ('error' in res) return
    // Committed head change AND the uncommitted file are both present.
    expect(res.files.map((f) => f.filename).sort()).toEqual(['src/a.ts', 'src/dirty.ts'])
    expect(res.meta.isFork).toBe(false)
    expect(res.meta.headSha).toMatch(/^[0-9a-f]{40}$/)
    expect(res.meta.baseSha).toMatch(/^[0-9a-f]{40}$/)
    expect(res.diff).toContain('+export const dirty = 1')
  })

  it('pins a commit scope to the requested SHA even after HEAD moves', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'argus-local-'))
    materializeRepo(dir, { 'src/a.ts': 'export const a = 1\n' }, { 'src/a.ts': 'export const a = 2\n' })
    const rev = (ref: string): string =>
      execFileSync('git', ['-C', dir, 'rev-parse', ref], { encoding: 'utf8' }).trim()
    const baseSha = rev('main')
    const headSha = rev('HEAD')
    await writeFile(join(dir, 'src/a.ts'), 'export const a = 3\n')
    execFileSync('git', ['-C', dir, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-am', 'later'])
    const res = await loadLocalDiff(dir, undefined, undefined, {
      scope: { kind: 'commit', parentSha: baseSha, commitSha: headSha },
    })
    expect('error' in res).toBe(false)
    if ('error' in res) return
    expect(res.meta.headSha).toBe(headSha)
    expect(res.meta.baseSha).toBe(baseSha)
    expect(res.files.map((f) => f.filename)).toEqual(['src/a.ts'])
    expect(res.diff).toContain('+export const a = 2')
    expect(res.diff).not.toContain('export const a = 3')
  })

  it('omits sensitive files and excluded dirs from a commit diff', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'argus-local-'))
    materializeRepo(
      dir,
      { 'src/a.ts': 'export const a = 1\n' },
      {
        'src/ok.ts': 'export const ok = true\n',
        'docs/skip.md': 'skip\n',
        '.env': 'SECRET_SENTINEL=1\n',
        'id_ed25519': 'PRIVATE_KEY_SENTINEL\n',
        'certs/service.pfx': 'PFX_SENTINEL\n',
        'auth.token': 'TOKEN_SENTINEL\n',
        '.npmrc': '//registry/:_authToken=NPM_SENTINEL\n',
        '.git-credentials': 'https://user:CRED_SENTINEL@example.com\n',
        '.htpasswd': 'user:HASH_SENTINEL\n',
      },
    )
    const rev = (ref: string): string =>
      execFileSync('git', ['-C', dir, 'rev-parse', ref], { encoding: 'utf8' }).trim()
    const res = await loadLocalDiff(dir, undefined, undefined, {
      scope: { kind: 'commit', parentSha: rev('main'), commitSha: rev('HEAD') },
      excludeDirs: [join(dir, 'docs')],
      omitSensitiveNewFiles: true,
    })
    expect('error' in res).toBe(false)
    if ('error' in res) return
    expect(res.files.map((f) => f.filename)).toEqual(['src/ok.ts'])
    expect(res.diff).not.toMatch(/SENTINEL/)
  })

  it('omits sensitive untracked files and excluded dirs from a worktree diff', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'argus-local-'))
    materializeRepo(dir, { 'src/a.ts': 'x\n' }, { 'src/a.ts': 'y\n' })
    await writeFile(join(dir, '.env'), 'SECRET_SENTINEL=1\n')
    await writeFile(join(dir, 'src/dirty.ts'), 'export const dirty = 1\n')
    execFileSync('mkdir', ['-p', join(dir, 'cache')])
    await writeFile(join(dir, 'cache/temp.ts'), 'export const temp = 1\n')
    const res = await loadLocalDiff(dir, 'main', undefined, {
      excludeDirs: [join(dir, 'cache')],
      omitSensitiveNewFiles: true,
    })
    expect('error' in res).toBe(false)
    if ('error' in res) return
    expect(res.files.map((f) => f.filename).sort()).toEqual(['src/a.ts', 'src/dirty.ts'])
    expect(res.diff).not.toContain('SECRET_SENTINEL')
    expect(res.diff).not.toContain('cache/temp.ts')
  })

  it('returns a clean error when the base ref does not resolve', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'argus-local-'))
    materializeRepo(dir, { 'a.ts': 'x\n' }, { 'a.ts': 'y\n' })
    const res = await loadLocalDiff(dir, 'no-such-ref')
    expect('error' in res).toBe(true)
    if ('error' in res) expect(res.error).toContain('no-such-ref')
  })
})

describe('code-review --base', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('reviews the local diff with zero GitHub calls; report binds to the worktree', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'argus-local-'))
    materializeRepo(
      repo,
      { 'src/a.ts': 'export const a = 1\n' },
      { 'src/a.ts': 'export const a = 2\n', 'cfg.env': 'api_key = "demo0123456789abcdef"\n' },
      { 'src/dirty.ts': 'export const dirty = 7\n' },
    )
    const reportDir = join(repo, 'report')
    await writeConfig(repo, reportDir)
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    const client = new StubClient([
      {
        content: JSON.stringify({
          summary: 'found a bug',
          verdict: 'needs_changes',
          findings: [
            { file: 'src/dirty.ts', line: 1, severity: 'bug', category: 'correctness', message: 'L1: bug' },
          ],
        }),
      },
    ])
    // No GITHUB_TOKEN / GITHUB_REPOSITORY — any api.github.com call fails.
    const code = await main(['code-review', '--base', 'main', '--report-dir', reportDir], {
      cwd: repo,
      env: { ...MIN_ENV, OPENROUTER_API_KEY: 'test-key' },
      out: () => {},
      err: () => {},
      createClient: () => client,
    })
    expect(code).toBe(0)
    expect(fetchSpy).not.toHaveBeenCalled()
    const report = JSON.parse(await readFile(join(reportDir, 'code-review.json'), 'utf8'))
    expect(report.skipped).toBe(false)
    expect(report.verdict).toBe('needs_changes')
    // The dirty worktree file reached the model — dirty checkouts are covered.
    expect(report.findings.some((f: { file: string }) => f.file === 'src/dirty.ts')).toBe(true)
    // The secrets lane ran on the materialized diff (no second shell-out).
    expect(report.secretsScan.records).toHaveLength(1)
    expect(report.headBinding.source).toBe('local')
    expect(report.headBinding.status).toBe('not_applicable')
    expect(report.headBinding.detail).toContain('working tree')
    expect(report.diffRange.base).toBe('main')
    expect(report.diffRange.headSha).toMatch(/^[0-9a-f]{40}$/)
    expect(report.diffRange.baseSha).toMatch(/^[0-9a-f]{40}$/)
    const live = await readFile(join(repo, '.argus-reviewer-cache', 'live.ndjson'), 'utf8')
    expect(live).toContain('local diff')
  })

  it('passes clean on an empty diff with zero model calls', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'argus-local-'))
    materializeRepo(repo, { 'a.ts': 'x\n' }, {})
    const reportDir = join(repo, 'report')
    // No config file — any file written inside the repo is itself an
    // untracked local change and would (correctly) enter the diff.
    // HEAD == merge-base(main, HEAD) → empty diff.
    const code = await main(['code-review', '--base', 'main', '--report-dir', reportDir], {
      cwd: repo,
      env: { ...MIN_ENV, OPENROUTER_API_KEY: 'test-key' },
      out: () => {},
      err: () => {},
      createClient: () => {
        throw new Error('model must not be constructed on an empty diff')
      },
    })
    expect(code).toBe(0)
    const report = JSON.parse(await readFile(join(reportDir, 'code-review.json'), 'utf8'))
    expect(report.skipped).toBe(true)
    expect(report.ok).toBe(true)
    expect(report.verdict).toBe('pass')
    expect(report.findings).toHaveLength(0)
    expect(report.diffRange.base).toBe('main')
  })

  it('exits 2 with a usage error on an unresolvable base — zero spend', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'argus-local-'))
    materializeRepo(repo, { 'a.ts': 'x\n' }, { 'a.ts': 'y\n' })
    const reportDir = join(repo, 'report')
    await writeConfig(repo, reportDir)
    const err: string[] = []
    const code = await main(['code-review', '--base', 'nope', '--report-dir', reportDir], {
      cwd: repo,
      env: { ...MIN_ENV, OPENROUTER_API_KEY: 'test-key' },
      out: () => {},
      err: (l) => err.push(l),
      createClient: () => {
        throw new Error('model must not be constructed on a bad base ref')
      },
    })
    expect(code).toBe(2)
    expect(err.join('\n')).toContain('nope')
  })

  it('rejects --base combined with --fixture', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'argus-local-'))
    materializeRepo(repo, { 'a.ts': 'x\n' }, { 'a.ts': 'y\n' })
    const err: string[] = []
    const code = await main(
      ['code-review', '--base', 'main', '--fixture', repo],
      { cwd: repo, env: MIN_ENV, out: () => {}, err: (l) => err.push(l) },
    )
    expect(code).toBe(2)
    expect(err.join('\n')).toContain('--fixture')
  })

  it('serializes rulesScan audit fields into code-review.json', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'argus-local-'))
    materializeRepo(repo, { 'a.ts': 'x\n' }, { 'a.ts': 'y\n', 'src/t.ts': '// TODO: ship\n' })
    const reportDir = join(repo, 'report')
    await writeConfig(repo, reportDir)
    const code = await main(['code-review', '--base', 'main', '--report-dir', reportDir], {
      cwd: repo,
      env: { ...MIN_ENV, OPENROUTER_API_KEY: 'test-key' },
      out: () => {},
      err: () => {},
      createClient: () => new StubClient([PASS]),
    })
    expect(code).toBe(0)
    const report = JSON.parse(await readFile(join(reportDir, 'code-review.json'), 'utf8'))
    expect(Array.isArray(report.rulesScan.ran)).toBe(true)
    expect(report.rulesScan.ran).toContain('leftover-todo')
    // The TODO hit is audited — and it unioned into findings with rule provenance.
    const todo = report.findings.find(
      (f: { rule?: string }) => f.rule === 'leftover-todo',
    )
    expect(todo).toBeDefined()
    expect(report.rulesScan.records.some((r: { rule: string }) => r.rule === 'leftover-todo')).toBe(
      true,
    )
  })

  it('a model-pass plus a rules-lane nit leaves verdict/summary/facade consistent', async () => {
    // R8 — verdict derives post-union: a deterministic finding must move
    // 'pass' to 'approve', matching ok/reviewEvent.
    const repo = await mkdtemp(join(tmpdir(), 'argus-local-'))
    materializeRepo(repo, { 'a.ts': 'x\n' }, { 'a.ts': 'y\n', 'src/t.ts': '// TODO: fix\n' })
    const reportDir = join(repo, 'report')
    await writeConfig(repo, reportDir)
    const code = await main(['code-review', '--base', 'main', '--report-dir', reportDir], {
      cwd: repo,
      env: { ...MIN_ENV, OPENROUTER_API_KEY: 'test-key' },
      out: () => {},
      err: () => {},
      createClient: () => new StubClient([PASS]),
    })
    expect(code).toBe(0)
    const report = JSON.parse(await readFile(join(reportDir, 'code-review.json'), 'utf8'))
    expect(report.verdict).toBe('approve')
    expect(report.ok).toBe(true)
    expect(report.reviewEvent).toBe('comment')
    expect(report.summary).toContain('low-severity finding')
  })

  it('a rules-lane blocker flips verdict to needs_changes — not just ok', async () => {
    // severityGate 'risk' makes the unadjudicated secret (severity risk)
    // blocking: pre-union verdict would be 'pass' while ok said false —
    // the post-union derivation must agree. reviewEvent stays 'comment':
    // that gate needs a PROVEN blocker (p or reproduced evidence), and an
    // unadjudicated hit degrades open by design.
    const repo = await mkdtemp(join(tmpdir(), 'argus-local-'))
    materializeRepo(
      repo,
      { 'a.ts': 'x\n' },
      { 'a.ts': 'y\n', 'cfg.env': 'api_key = "demo0123456789abcdef"\n' },
    )
    const reportDir = join(repo, 'report')
    await writeConfig(repo, reportDir, { review: { severityGate: 'risk' } })
    const code = await main(['code-review', '--base', 'main', '--report-dir', reportDir], {
      cwd: repo,
      env: { ...MIN_ENV, OPENROUTER_API_KEY: 'test-key' },
      out: () => {},
      err: () => {},
      createClient: () => new StubClient([PASS]),
    })
    expect(code).toBe(0)
    const report = JSON.parse(await readFile(join(reportDir, 'code-review.json'), 'utf8'))
    expect(report.verdict).toBe('needs_changes')
    expect(report.ok).toBe(false)
    expect(report.reviewEvent).toBe('comment')
    expect(report.summary).toContain('blocking severity')
  })

  it('review.rules: [] disables the lane — skipped audits, zero findings', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'argus-local-'))
    materializeRepo(
      repo,
      { 'a.ts': 'x\n' },
      { 'a.ts': 'y\n', 'cfg.env': 'api_key = "demo0123456789abcdef"\n' },
    )
    const reportDir = join(repo, 'report')
    await writeConfig(repo, reportDir, { review: { rules: [] } })
    const code = await main(['code-review', '--base', 'main', '--report-dir', reportDir], {
      cwd: repo,
      env: { ...MIN_ENV, OPENROUTER_API_KEY: 'test-key' },
      out: () => {},
      err: () => {},
      createClient: () => new StubClient([PASS]),
    })
    expect(code).toBe(0)
    const report = JSON.parse(await readFile(join(reportDir, 'code-review.json'), 'utf8'))
    // Both lanes report the same skip reason — 'disabled', not 'clean'.
    expect(report.secretsScan.skipped).toBe('the rules lane is disabled (review.rules)')
    expect(report.rulesScan.skipped).toBe('the rules lane is disabled (review.rules)')
    // The planted secret never surfaced — the lane truly did not run.
    expect(report.findings).toHaveLength(0)
    expect(report.verdict).toBe('pass')
  })

  it('ARGUS_DIFF_BASE selects local mode only when no PR context exists', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'argus-local-'))
    materializeRepo(repo, { 'a.ts': 'x\n' }, { 'a.ts': 'y\n' })
    const reportDir = join(repo, 'report')
    await writeConfig(repo, reportDir)
    const client = new StubClient([PASS])
    const code = await main(['code-review', '--report-dir', reportDir], {
      cwd: repo,
      env: { ...MIN_ENV, OPENROUTER_API_KEY: 'test-key', ARGUS_DIFF_BASE: 'main' },
      out: () => {},
      err: () => {},
      createClient: () => client,
    })
    expect(code).toBe(0)
    expect(client.calls).toHaveLength(1)
    const report = JSON.parse(await readFile(join(reportDir, 'code-review.json'), 'utf8'))
    expect(report.headBinding.source).toBe('local')
    expect(report.diffRange.base).toBe('main')
  })

  it('does not let ARGUS_DIFF_BASE hijack a real PR review', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'argus-local-'))
    materializeRepo(repo, { 'a.ts': 'x\n' }, { 'a.ts': 'y\n' })
    const reportDir = join(repo, 'report')
    await writeConfig(repo, reportDir)
    const urls: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        urls.push(url)
        if (url.includes('/pulls/7/files')) {
          return new Response(
            JSON.stringify([{ filename: 'a.ts', patch: '@@ -1 +1 @@\n-x\n+y', status: 'modified' }]),
          )
        }
        if (url.endsWith('/pulls/7')) {
          return new Response(
            JSON.stringify({
              head: { sha: 'a'.repeat(40), repo: { fork: false } },
              base: { sha: 'b'.repeat(40), ref: 'main' },
              author_association: 'OWNER',
              labels: [],
            }),
          )
        }
        if (url.includes('/compare/')) {
          return new Response(JSON.stringify({ merge_base_commit: { sha: 'b'.repeat(40) } }))
        }
        if (url.includes('/check-runs')) {
          return new Response(JSON.stringify({ check_runs: [] }))
        }
        return new Response('not found', { status: 404 })
      }),
    )
    const client = new StubClient([PASS])
    const code = await main(['code-review', '--report-dir', reportDir], {
      cwd: repo,
      env: {
        ...MIN_ENV,
        OPENROUTER_API_KEY: 'test-key',
        GITHUB_TOKEN: 'ghp_test',
        // The action's diff-base input is flow-lane invalidation — it must
        // not flip this real PR review into local mode.
        ARGUS_DIFF_BASE: 'main',
        ARGUS_REVIEWER_TRACE: JSON.stringify({ repo: 'o/r', pr: '7' }),
      },
      out: () => {},
      err: () => {},
      createClient: () => client,
    })
    expect(code).toBe(0)
    // PR mode ran: files came from the API, not the local merge-base diff.
    expect(urls.some((u) => u.includes('/pulls/7/files'))).toBe(true)
    const report = JSON.parse(await readFile(join(reportDir, 'code-review.json'), 'utf8'))
    expect(report.headBinding.source).toBe('github')
    // U4 names the reviewed range on PR runs — built from PR metadata
    // (merge base -> head), never from ARGUS_DIFF_BASE.
    expect(report.diffRange).toEqual({
      base: 'main',
      baseSha: 'b'.repeat(40),
      headSha: 'a'.repeat(40),
    })
  })
})
