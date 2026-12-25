import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { existsSync } from 'node:fs'

import { loadConfig, resolveConfig } from '../../src/config.js'
import { defaultExec, type ExecFn } from '../../src/detect.js'
import { hasReviewCoverage, runReceipt, selectReceiptTarget } from '../../src/onboarding/receipt.js'
import { appendSpend } from '../../src/spend.js'
import type { VisionClient } from '../../src/engine/loop.js'
import type { CallCost, CallKind } from '../../src/vision/cost.js'
import type { JsonSchema, Message } from '../../src/vision/openrouter.js'
import type { ProviderRules } from '../../src/config.js'

const SENTINEL = 'sk-or-receipt-sentinel-never-print-or-write'
let journalDir = ''
beforeEach(async () => {
  journalDir = await mkdtemp(join(tmpdir(), 'argus-test-receipt-journal-'))
})
afterEach(async () => {
  vi.unstubAllGlobals()
  await rm(journalDir, { recursive: true, force: true })
})
function minEnv(extra: Record<string, string> = {}): Record<string, string> {
  return {
    PATH: process.env.PATH ?? '',
    HOME: process.env.HOME ?? '',
    ARGUS_SPEND_JOURNAL_DIR: journalDir,
    ...extra,
  }
}
const CONFIG_JSON = JSON.stringify({ decisionModel: '' })

class StubClient implements VisionClient {
  calls: { messages: Message[] }[] = []
  constructor(
    private queue: { content: string; costUsd?: number }[],
    private failOnCall?: number,
  ) {}
  async complete(opts: {
    model: string
    messages: Message[]
    schema?: JsonSchema
    provider?: ProviderRules
    kind?: CallKind
  }): Promise<{ id: string; content: string; cost: CallCost; model: string }> {
    this.calls.push({ messages: opts.messages })
    if (this.failOnCall !== undefined && this.calls.length === this.failOnCall) {
      throw new Error('stub model failure')
    }
    const next = this.queue.shift()
    if (next === undefined) throw new Error('StubClient queue exhausted')
    const cost: CallCost = {
      model: opts.model,
      provider: 'stub',
      tokens: 10,
      costUsd: next.costUsd ?? 0.001,
      kind: opts.kind ?? 'code',
    }
    return { id: 'stub', content: next.content, cost, model: opts.model }
  }
}

const PASS = { content: JSON.stringify({ summary: 'ok', verdict: 'pass', findings: [] }) }

function git(dir: string, args: string[]): string {
  return execFileSync(
    'git',
    ['-C', dir, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args],
    { encoding: 'utf8' },
  )
}

async function write(dir: string, files: Record<string, string>): Promise<void> {
  for (const [name, content] of Object.entries(files)) {
    await mkdir(join(dir, name, '..'), { recursive: true })
    await writeFile(join(dir, name), content)
  }
}

async function initRepo(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'argus-receipt-'))
  git(dir, ['init', '-b', 'main'])
  return dir
}

async function commit(dir: string, files: Record<string, string>, msg: string): Promise<void> {
  await write(dir, files)
  git(dir, ['add', '-A'])
  git(dir, ['commit', '--allow-empty', '-m', msg])
}

async function buildReceiptRepo(): Promise<string> {
  const dir = await initRepo()
  await commit(
    dir,
    {
      'argus-reviewer.config.json': CONFIG_JSON,
      'src/base.ts': 'export const base = "BASE_ONLY_CONTENT"\n',
    },
    'base',
  )
  await commit(dir, { 'src/head.ts': 'export const head = "HEAD_ONLY_CONTENT"\n' }, 'head')
  return dir
}

async function configFor(
  cwd: string,
  extra: Record<string, unknown> = {},
): Promise<ReturnType<typeof resolveConfig>> {
  return loadConfig(cwd, { trust: 'trusted' }).then(() =>
    resolveConfig({ decisionModel: '', ...extra }),
  )
}

async function listFiles(dir: string): Promise<string[]> {
  const out: string[] = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name === '.git') continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...(await listFiles(full)))
    else out.push(full)
  }
  return out
}

function outCollector(): { lines: string[]; out: (line: string) => void; text: () => string } {
  const lines: string[] = []
  return {
    lines,
    out: (line: string) => lines.push(line),
    text: () => lines.join('\n'),
  }
}

describe('selectReceiptTarget', () => {
  it('prefers a nonempty last commit over dirty and untracked files', async () => {
    const dir = await buildReceiptRepo()
    await writeFile(join(dir, 'src/head.ts'), 'export const head = "DIRTY_CONTENT"\n')
    await writeFile(join(dir, 'src/untracked.ts'), 'export const u = "UNTRACKED_CONTENT"\n')
    const selected = await selectReceiptTarget(dir)
    expect(selected.kind).toBe('target')
    if (selected.kind !== 'target') return
    expect(selected.target.kind).toBe('commit')
    expect(selected.label).toContain('last commit')
  })

  it('selects working-tree changes when the last commit is empty', async () => {
    const dir = await initRepo()
    await commit(dir, { 'a.ts': 'export const a = 1\n' }, 'base')
    git(dir, ['commit', '--allow-empty', '-m', 'empty'])
    await writeFile(join(dir, 'dirty.ts'), 'export const dirty = 1\n')
    const selected = await selectReceiptTarget(dir)
    expect(selected).toMatchObject({ kind: 'target', target: { kind: 'worktree' } })
  })

  it('skips a clean root-only checkout and falls back for a root commit with dirty files', async () => {
    const clean = await initRepo()
    await commit(clean, { 'a.ts': 'export const a = 1\n' }, 'root')
    const skipped = await selectReceiptTarget(clean)
    expect(skipped).toMatchObject({ kind: 'skip' })

    const dirty = await initRepo()
    await commit(dirty, { 'a.ts': 'export const a = 1\n' }, 'root')
    await writeFile(join(dirty, 'dirty.ts'), 'export const dirty = 1\n')
    expect(await selectReceiptTarget(dirty)).toMatchObject({
      kind: 'target',
      target: { kind: 'worktree' },
    })
  })

  it('reviews unborn files and skips an empty unborn repository', async () => {
    const empty = await initRepo()
    expect(await selectReceiptTarget(empty)).toMatchObject({ kind: 'skip' })

    const unborn = await initRepo()
    await writeFile(join(unborn, 'new.ts'), 'export const n = 1\n')
    expect(await selectReceiptTarget(unborn)).toMatchObject({
      kind: 'target',
      target: { kind: 'unborn' },
    })
  })

  it('skips non-git directories cleanly', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'argus-receipt-nogit-'))
    const selected = await selectReceiptTarget(dir)
    expect(selected).toMatchObject({ kind: 'skip' })
    if (selected.kind === 'skip') expect(selected.reason).toContain('not a git repository')
  })
})

describe('runReceipt', () => {
  it('reviews only the last commit, prints cost and latency, and keeps the sentinel key private', async () => {
    const dir = await buildReceiptRepo()
    await writeFile(join(dir, 'src/head.ts'), 'export const head = "DIRTY_SECRET_TOKEN"\n')
    await writeFile(join(dir, 'src/untracked.ts'), 'export const u = "UNTRACKED_SECRET_TOKEN"\n')
    const client = new StubClient([PASS])
    const out = outCollector()
    const childCalls: { args: string[]; baseEnv: Record<string, string> | undefined; env: unknown }[] =
      []
    const exec: ExecFn = (cmd, args, timeoutMs, env, opts) => {
      childCalls.push({
        args,
        ...(opts?.baseEnv !== undefined ? { baseEnv: { ...opts.baseEnv } } : { baseEnv: undefined }),
        env,
      })
      return defaultExec(cmd, args, timeoutMs, env, opts)
    }
    let seenKey: string | undefined
    const before = process.env.OPENROUTER_API_KEY
    const config = await configFor(dir)
    const result = await runReceipt({
      cwd: dir,
      env: minEnv({ OPENROUTER_API_KEY: SENTINEL }),
      out: out.out,
      err: out.out,
      apiKey: SENTINEL,
      config,
      exec,
      now: (() => {
        const values = [1000, 1340]
        return () => values.shift() ?? 1340
      })(),
      createClient: (_cfg, apiKey) => {
        seenKey = apiKey
        return client
      },
    })
    expect(result).toMatchObject({ kind: 'success', verdict: 'approve', elapsedMs: 340 })
    expect(seenKey).toBe(SENTINEL)
    expect(process.env.OPENROUTER_API_KEY).toBe(before)
    expect(out.text()).toContain('last commit')
    expect(out.text()).toContain('billed review')
    expect(out.text()).toContain('Cost: $0.001000')
    expect(out.text()).toContain('Latency: 340 ms')
    const promptText = JSON.stringify(client.calls.map((c) => c.messages))
    expect(promptText).toContain('HEAD_ONLY_CONTENT')
    expect(promptText).not.toContain('DIRTY_CONTENT')
    expect(promptText).not.toContain('DIRTY_SECRET_TOKEN')
    expect(promptText).not.toContain('UNTRACKED_SECRET_TOKEN')
    expect(childCalls.length).toBeGreaterThan(0)
    expect(
      childCalls.filter((call) => call.args.includes('diff') && call.args.includes('--no-ext-diff')),
    ).toHaveLength(1)
    for (const call of childCalls) {
      expect(JSON.stringify(call.args)).not.toContain(SENTINEL)
      expect(JSON.stringify(call.baseEnv ?? {})).not.toContain(SENTINEL)
      expect(JSON.stringify(call.env ?? {})).not.toContain(SENTINEL)
      expect(call.baseEnv).not.toHaveProperty('OPENROUTER_API_KEY')
    }
    expect(out.text()).not.toContain(SENTINEL)
    for (const file of await listFiles(dir)) {
      const info = await stat(file)
      if (!info.isFile()) continue
      const content = await readFile(file)
      expect(content.toString('utf8')).not.toContain(SENTINEL)
    }
  })

  it('loads base REVIEW.md from git for preloaded local reviews even with a GitHub token', async () => {
    const dir = await initRepo()
    await commit(
      dir,
      {
        'argus-reviewer.config.json': CONFIG_JSON,
        'src/base.ts': 'export const base = "BASE_ONLY_CONTENT"\n',
        'REVIEW.md': '## Rubric\nBASE_POLICY_RUBRIC_SENTINEL\n',
      },
      'base with policy',
    )
    await commit(dir, { 'src/head.ts': 'export const head = "HEAD_ONLY_CONTENT"\n' }, 'head')
    const fetchSpy = vi.fn(async () => new Response('missing', { status: 404 }))
    vi.stubGlobal('fetch', fetchSpy)
    const out = outCollector()
    const model = new StubClient([PASS])
    const result = await runReceipt({
      cwd: dir,
      env: minEnv({ GITHUB_TOKEN: 'test-token' }),
      out: out.out,
      err: out.out,
      apiKey: SENTINEL,
      config: await configFor(dir),
      createClient: () => model,
    })
    expect(result).toMatchObject({ kind: 'success' })
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(JSON.stringify(model.calls.map((call) => call.messages))).toContain(
      'BASE_POLICY_RUBRIC_SENTINEL',
    )
  })

  it('omits secret-like untracked files from the worktree receipt diff', async () => {
    const dir = await initRepo()
    await commit(dir, { 'src/base.ts': 'export const base = 1\n' }, 'base')
    await write(dir, {
      '.env': 'OPENROUTER_API_KEY=ENV_SECRET_SENTINEL\n',
      '.envrc': 'export API_TOKEN=ENVRC_SECRET_SENTINEL\n',
      '.env-prod': 'OPENROUTER_API_KEY=ENV_DASH_SECRET_SENTINEL\n',
      'credentials.json': '{"token":"CREDENTIALS_SECRET_SENTINEL"}\n',
      'src/public.ts': 'export const visible = "PUBLIC_WORKTREE_CONTENT"\n',
    })
    const selected = await selectReceiptTarget(dir, undefined, [], true)
    expect(selected).toMatchObject({ kind: 'target', target: { kind: 'worktree' } })
    const client = new StubClient([PASS])
    const out = outCollector()
    const result = await runReceipt({
      cwd: dir,
      env: minEnv(),
      out: out.out,
      err: out.out,
      apiKey: SENTINEL,
      config: resolveConfig({ decisionModel: '' }),
      createClient: () => client,
    })
    expect(result.kind).toBe('success')
    const prompt = JSON.stringify(client.calls.map((c) => c.messages))
    expect(prompt).toContain('PUBLIC_WORKTREE_CONTENT')
    expect(prompt).not.toContain('ENV_SECRET_SENTINEL')
    expect(prompt).not.toContain('ENVRC_SECRET_SENTINEL')
    expect(prompt).not.toContain('ENV_DASH_SECRET_SENTINEL')
    expect(prompt).not.toContain('CREDENTIALS_SECRET_SENTINEL')
  })

  it('reviews unborn files and skips an empty unborn repo as success', async () => {
    const dir = await initRepo()
    await write(dir, {
      'argus-reviewer.config.json': CONFIG_JSON,
      'src/new.ts': 'export const newFile = "UNBORN_CONTENT"\n',
    })
    const client = new StubClient([PASS])
    const out = outCollector()
    const result = await runReceipt({
      cwd: dir,
      env: minEnv(),
      out: out.out,
      err: out.out,
      apiKey: SENTINEL,
      config: resolveConfig({ decisionModel: '' }),
      createClient: () => client,
    })
    expect(result.kind).toBe('success')
    expect(out.text()).toContain('unborn working tree')
    expect(JSON.stringify(client.calls.map((c) => c.messages))).toContain('UNBORN_CONTENT')

    const empty = await initRepo()
    const emptyOut = outCollector()
    let constructed = false
    const emptyResult = await runReceipt({
      cwd: empty,
      env: minEnv(),
      out: emptyOut.out,
      apiKey: SENTINEL,
      config: resolveConfig({ decisionModel: '' }),
      createClient: () => {
        constructed = true
        return new StubClient([PASS])
      },
    })
    expect(emptyResult).toMatchObject({ kind: 'skipped' })
    expect(constructed).toBe(false)
    expect(emptyOut.text()).toContain('receipt skipped')
  })

  it('skips non-git init directories as success', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'argus-receipt-nogit-run-'))
    const out = outCollector()
    const result = await runReceipt({
      cwd: dir,
      env: minEnv(),
      out: out.out,
      apiKey: SENTINEL,
      config: resolveConfig({ decisionModel: '' }),
      createClient: () => {
        throw new Error('must not construct a model')
      },
    })
    expect(result).toMatchObject({ kind: 'skipped' })
    expect(out.text()).toContain('not a git repository')
  })

  it('keeps the configured report directory out of the receipt diff', async () => {
    const dir = await initRepo()
    await commit(dir, { 'src/keep.ts': 'export const keep = 1\n' }, 'root')
    await write(dir, {
      'src/dirty.ts': 'export const dirty = "DIRTY_RECEIPT_CONTENT"\n',
      'argus-reviewer-report/noise.ts': 'export const noise = "REPORT_NOISE_CONTENT"\n',
    })
    const client = new StubClient([PASS])
    const out = outCollector()
    const result = await runReceipt({
      cwd: dir,
      env: minEnv(),
      out: out.out,
      apiKey: SENTINEL,
      config: resolveConfig({ decisionModel: '' }),
      createClient: () => client,
    })
    expect(result.kind).toBe('success')
    const messages = JSON.stringify(client.calls.map((c) => c.messages))
    expect(messages).toContain('DIRTY_RECEIPT_CONTENT')
    expect(messages).not.toContain('REPORT_NOISE_CONTENT')
  })

  it('falls back to working-tree changes for a root commit', async () => {
    const dir = await initRepo()
    await commit(
      dir,
      {
        'argus-reviewer.config.json': CONFIG_JSON,
        'base.ts': 'export const base = "ROOT_BASE_CONTENT"\n',
      },
      'root',
    )
    await writeFile(join(dir, 'dirty.ts'), 'export const dirty = "ROOT_DIRTY_CONTENT"\n')
    const client = new StubClient([PASS])
    const out = outCollector()
    const result = await runReceipt({
      cwd: dir,
      env: minEnv(),
      out: out.out,
      apiKey: SENTINEL,
      config: resolveConfig({ decisionModel: '' }),
      createClient: () => client,
    })
    expect(result.kind).toBe('success')
    expect(out.text()).toContain('working tree changes')
    const promptText = JSON.stringify(client.calls.map((c) => c.messages))
    expect(promptText).toContain('ROOT_DIRTY_CONTENT')
    expect(promptText).not.toContain('ROOT_BASE_CONTENT')
  })

  it('treats needs_changes as a completed successful receipt', async () => {
    const dir = await buildReceiptRepo()
    const client = new StubClient([
      {
        content: JSON.stringify({
          summary: 'found a bug',
          verdict: 'needs_changes',
          findings: [
            {
              file: 'src/head.ts',
              line: 1,
              severity: 'bug',
              category: 'correctness',
              message: 'L1: bug',
            },
          ],
        }),
      },
    ])
    const out = outCollector()
    const result = await runReceipt({
      cwd: dir,
      env: minEnv(),
      out: out.out,
      apiKey: SENTINEL,
      config: resolveConfig({ decisionModel: '' }),
      createClient: () => client,
    })
    expect(result).toMatchObject({ kind: 'success', verdict: 'needs_changes' })
    expect(out.text()).toContain('Receipt verdict: needs_changes')
  })

  it('fails when code-review exits nonzero', async () => {
    const dir = await buildReceiptRepo()
    const out = outCollector()
    const result = await runReceipt({
      cwd: dir,
      env: minEnv(),
      out: out.out,
      err: out.out,
      apiKey: SENTINEL,
      config: resolveConfig({ decisionModel: '' }),
      createClient: () => {
        throw new Error('model unavailable')
      },
    })
    expect(result.kind).toBe('failed')
    expect(out.text()).toContain('receipt failed')
    expect(out.text()).not.toContain(SENTINEL)
  })

  it('succeeds with partial coverage when the budget is exceeded mid-run', async () => {
    const dir = await initRepo()
    const config = { decisionModel: '', codeReviewBudgetUsd: 0.0001 }
    await commit(
      dir,
      {
        'argus-reviewer.config.json': JSON.stringify(config),
        'src/head.ts': 'export const head = "PARTIAL_CONTENT"\n',
      },
      'base',
    )
    await commit(
      dir,
      { 'src/head.ts': 'export const head = "PARTIAL_CONTENT_2"\n' },
      'tight budget',
    )
    const client = new StubClient([{ ...PASS, costUsd: 0.001 }])
    const out = outCollector()
    const result = await runReceipt({
      cwd: dir,
      env: minEnv(),
      out: out.out,
      err: out.out,
      apiKey: SENTINEL,
      config: resolveConfig(config),
      createClient: () => client,
    })
    expect(result).toMatchObject({ kind: 'success', partial: true })
    expect(result.kind === 'success' && result.calls).toBeGreaterThan(0)
    expect(out.text().toLowerCase()).toContain('partial coverage')
  })

  it('fails with receipt not produced when the budget trips on triage before any chunk', async () => {
    const dir = await initRepo()
    const config = {
      decisionModel: 'stub/decision',
      review: { triage: 'route' },
      codeReviewBudgetUsd: 0.0001,
    }
    await commit(
      dir,
      {
        'argus-reviewer.config.json': JSON.stringify(config),
        'src/head.ts': 'export const head = "TRIAGE_ONLY"\n',
      },
      'base',
    )
    await commit(dir, { 'src/head.ts': 'export const head = "TRIAGE_ONLY_2"\n' }, 'triage')
    const out = outCollector()
    const model = new StubClient([PASS])
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            id: 'decide-1',
            model: 'stub/decision',
            answers: {
              needs_deep_review: { noul: 0.9 },
              risk: { score: 5 },
              top_risk_area: { choice: 'auth', confidence: 0.9 },
            },
            usage: { input_tokens: 1, output_tokens: 1, cost: 0.01 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    )
    const result = await runReceipt({
      cwd: dir,
      env: minEnv(),
      out: out.out,
      err: out.out,
      apiKey: SENTINEL,
      config: resolveConfig(config),
      createClient: () => model,
    })
    expect(result.kind).toBe('failed')
    expect(model.calls).toHaveLength(0)
    expect(out.text()).toContain('receipt not produced')
    expect(out.text()).toContain('before any code chunk was reviewed')
    expect(out.text()).toContain('Cause:')
    expect(out.text()).toContain('Fix:')
    expect(out.text()).not.toContain('Receipt verdict')
  })

  it('resolves checkout trust before loading an unconfigured repository TS config', async () => {
    const dir = await initRepo()
    const marker = join(dir, 'config-executed.marker')
    const hostile = [
      "import { writeFileSync } from 'node:fs'",
      `writeFileSync(${JSON.stringify(marker)}, 'executed')`,
      'export default { decisionModel: "" }',
      '',
    ].join('\n')
    await commit(
      dir,
      { 'argus-reviewer.config.ts': hostile, 'src/base.ts': 'export const base = 1\n' },
      'base',
    )
    await commit(dir, { 'src/head.ts': 'export const head = 2\n' }, 'head')
    const out = outCollector()
    const result = await runReceipt({
      cwd: dir,
      env: minEnv({ ARGUS_UNTRUSTED: '1' }),
      out: out.out,
      err: out.out,
      apiKey: SENTINEL,
      createClient: () => new StubClient([PASS]),
    })
    expect(result).toMatchObject({ kind: 'success' })
    expect(existsSync(marker)).toBe(false)
    expect(out.text()).toContain('trust: untrusted')
  })

  it('fails with receipt not produced on a before-start budget-cap skip', async () => {
    const dir = await initRepo()
    const journalDir = await mkdtemp(join(tmpdir(), 'argus-receipt-cap-'))
    appendSpend(journalDir, { ts: Date.now(), costUsd: 1 })
    const config = {
      decisionModel: '',
      spendJournalDir: journalDir,
      budgetCaps: { dailyUsd: 0.5 },
    }
    await commit(
      dir,
      {
        'argus-reviewer.config.json': JSON.stringify(config),
        'src/head.ts': 'export const head = "CAP_CONTENT"\n',
      },
      'base',
    )
    await commit(dir, { 'src/head.ts': 'export const head = "CAP_CONTENT_2"\n' }, 'capped')
    const out = outCollector()
    let constructed = false
    const result = await runReceipt({
      cwd: dir,
      env: minEnv({ ARGUS_SPEND_JOURNAL_DIR: '' }),
      out: out.out,
      err: out.out,
      apiKey: SENTINEL,
      config: resolveConfig(config),
      createClient: () => {
        constructed = true
        return new StubClient([PASS])
      },
    })
    expect(result.kind).toBe('failed')
    expect(constructed).toBe(false)
    expect(out.text()).toContain('receipt not produced')
    expect(out.text()).toContain('Cause:')
    expect(out.text()).toContain('Fix:')
    expect(out.text()).not.toContain('Receipt verdict')
  })
})

describe('hasReviewCoverage', () => {
  const scope = (chunksReviewed?: number) => ({
    totalFiles: 1,
    reviewedFiles: 1,
    excludedFiles: 0,
    chunksTotal: 1,
    ...(chunksReviewed !== undefined ? { chunksReviewed } : {}),
    excludedSample: [],
  })
  const call: CallCost = { model: 'm', provider: 'p', tokens: 1, costUsd: 0.001, kind: 'code' }

  it('treats triage-only calls with zero reviewed chunks as no review coverage', () => {
    expect(hasReviewCoverage({ scope: scope(0), calls: [call] })).toBe(false)
  })

  it('counts reviewed chunks as coverage even with a budget stop', () => {
    expect(hasReviewCoverage({ scope: scope(1), calls: [] })).toBe(true)
  })

  it('falls back to model calls when scope lacks chunksReviewed', () => {
    expect(hasReviewCoverage({ calls: [call] })).toBe(true)
    expect(hasReviewCoverage({ calls: [] })).toBe(false)
    expect(hasReviewCoverage({ scope: scope(), calls: [call] })).toBe(true)
  })
})
