import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { fileDiff } from '../../scripts/lib/finding-judge.mjs'
import {
  basisNotice,
  compareLines,
  diffBuilder,
  git,
  judgeFn,
  metricsFromReport,
  reportReader,
  reviewedDiff,
  scoreWorkflow,
  scoreboardPath,
} from '../../scripts/review-eval.mjs'

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url))

const report = {
  ok: true,
  skipped: false,
  verdict: 'needs_changes',
  findings: [
    { file: 'src/a.ts', line: 10, severity: 'blocker', message: 'npe' },
    { file: 'src/b.ts', line: 20, severity: 'nit', message: 'rename' },
    { file: 'dist/b.js', line: 5, severity: 'nit', message: 'lint it' },
    { file: 'docs/x.md', line: 1, severity: 'nit', message: 'typo' },
  ],
  reviewComments: [
    { path: 'src/a.ts', line: 10, side: 'RIGHT', body: 'x', dedupKey: 'k' },
    { path: 'src/b.ts', line: 20, side: 'RIGHT', body: 'y', dedupKey: 'l' },
    { path: 'dist/b.js', line: 5, side: 'RIGHT', body: 'z', dedupKey: 'm' },
  ],
  commentsOverflow: 1,
  droppedUnanchored: 2,
  droppedReverted: 1,
}

describe('metricsFromReport', () => {
  it('counts findings, comments, severities and path types', () => {
    const m = metricsFromReport(report)
    expect(m.findings).toBe(4)
    expect(m.comments).toBe(3)
    expect(m.bySeverity.nit).toBe(3)
    expect(m.bySeverity.blocker).toBe(1)
    expect(m.byPathType.src).toBe(2)
    expect(m.byPathType.generated).toBe(1)
    expect(m.byPathType.docs).toBe(1)
    expect(m.generatedPathComments).toBe(1)
    expect(m.nitShare).toBeCloseTo(0.75)
    expect(m.droppedOutsideDiff).toBe(2)
    expect(m.droppedReverted).toBe(1)
  })

  it('scores labels: precision from matched findings, recall from hit labels', () => {
    const labels = [
      { path: 'src/a.ts', fromLine: 8, toLine: 12, valid: true },
      { path: 'src/b.ts', fromLine: 19, toLine: 21, valid: true },
      { path: 'src/c.ts', fromLine: 1, toLine: 5, valid: true }, // missed
      { path: 'dist/b.js', fromLine: 4, toLine: 6, valid: false }, // invalid label: ignored for tp
    ]
    const m = metricsFromReport(report, labels)
    // findings at a.ts:10 and b.ts:20 hit valid labels; dist finding hits
    // an invalid label (not TP); docs finding hits nothing.
    expect(m.tp).toBe(2)
    expect(m.precision).toBeCloseTo(0.5) // 2 of 4 findings
    expect(m.recall).toBeCloseTo(2 / 3) // 2 of 3 valid labels hit
  })

  it('handles zero findings without NaN', () => {
    const m = metricsFromReport({ ...report, findings: [], reviewComments: [] }, [
      { path: 'x', fromLine: 1, toLine: 2, valid: true },
    ])
    expect(m.nitShare).toBe(0)
    expect(m.precision).toBe(0)
    expect(m.recall).toBe(0)
  })

  it('clean rows emit silence metrics - bug/risk counts and verdict', () => {
    const cleanReport = {
      ok: false,
      skipped: false,
      verdict: 'needs_changes',
      findings: [
        { file: 'src/a.ts', line: 1, severity: 'bug', message: 'b1', p: 0.4 },
        { file: 'src/a.ts', line: 2, severity: 'risk', message: 'r1', p: 0.9 },
        { file: 'src/b.ts', line: 3, severity: 'nit', message: 'n1', p: 0.2 },
      ],
      reviewComments: [],
    }
    const m = metricsFromReport(cleanReport, undefined, true)
    expect(m.clean).toBe(true)
    expect(m.blockingFindings).toBe(2)
    expect(m.flooredBlockers).toBe(1) // only p=0.4 is below the 0.7 floor
    expect(m.blockingVerdict).toBe(true)
    expect(m.precision).toBeUndefined()
  })

  it('clean flag absent → no silence metrics even with labels empty', () => {
    const m = metricsFromReport(report, [])
    expect(m.clean).toBeUndefined()
    expect(m.blockingFindings).toBeUndefined()
  })

  it('fully silent clean row: zero blockers, verdict not blocking', () => {
    const m = metricsFromReport(
      { ok: true, skipped: false, verdict: 'approve', findings: [
        { file: 'src/a.ts', line: 1, severity: 'nit', message: 'n1' },
      ], reviewComments: [] },
      undefined,
      true,
    )
    expect(m.blockingFindings).toBe(0)
    expect(m.flooredBlockers).toBe(0)
    expect(m.blockingVerdict).toBe(false)
  })
})

import { selectPrs, toCorpus } from '../../scripts/aacr-corpus.mjs'

const row = (over) => ({
  project_main_language: 'TypeScript',
  pr_url: 'https://github.com/o/r/pull/1',
  pr_source_commit: 'aaa',
  pr_target_commit: 'bbb',
  pr_change_line_count: '50',
  pr_category: 'x',
  is_ai_comment: 'True',
  note: '',
  path: 'src/a.ts',
  side: 'right',
  source_model: 'm',
  from_line: '10',
  to_line: '12',
  category: 'Logic',
  context: 'line',
  label: 1,
  ...over,
})

describe('selectPrs', () => {
  it('keeps only label=1 right-side rows as labels', () => {
    const rows = [
      row({}),
      row({ label: 0, path: 'src/bad.ts' }),
      row({ side: 'left', path: 'src/old.ts' }),
    ]
    const [pr] = selectPrs(rows)
    expect(pr.labels).toHaveLength(1)
    expect(pr.labels[0].path).toBe('src/a.ts')
    expect(pr.labels[0].valid).toBe(true)
  })

  it('accepts numeric or string labels and drops PRs with no valid labels', () => {
    const rows = [row({ label: 0, pr_url: 'https://github.com/o/r/pull/2' })]
    expect(selectPrs(rows)).toHaveLength(0)
    expect(selectPrs([row({ label: '1' })])).toHaveLength(1)
  })

  it('filters by language and diff size, sorts by diff size, caps count', () => {
    const rows = [
      row({ pr_url: 'https://github.com/o/r/pull/1', pr_change_line_count: '300' }),
      row({ pr_url: 'https://github.com/o/r/pull/2', pr_change_line_count: '10' }),
      row({ pr_url: 'https://github.com/o/r/pull/3', project_main_language: 'C++' }),
    ]
    const prs = selectPrs(rows, { langs: ['TypeScript'], maxLines: 2000, maxPrs: 1 })
    expect(prs).toHaveLength(1)
    expect(prs[0].url).toBe('https://github.com/o/r/pull/2')
    expect(selectPrs(rows, { maxLines: 5 })).toHaveLength(0)
  })

  it('marks file-level labels for path-only matching', () => {
    const [pr] = selectPrs([row({ context: 'File Level' })])
    expect(pr.labels[0].fileLevel).toBe(true)
  })

  it('drops non-canonical pr_urls - look-alike hosts and http never reach the corpus', () => {
    const evil = [
      row({ pr_url: 'https://evilgithub.com/o/r/pull/1' }),
      row({ pr_url: 'http://github.com/o/r/pull/2' }),
      row({ pr_url: 'https://github.com/o/r/pulls/3' }),
      row({ pr_url: 'notaurl' }),
    ]
    expect(selectPrs(evil)).toHaveLength(0)
    const [pr] = selectPrs([row({ pr_url: 'https://github.com/o/r/pull/9/' })])
    expect(pr.repo).toBe('https://github.com/o/r')
    expect(pr.prNum).toBe('9')
  })
})

describe('toCorpus', () => {
  it('emits corpus entries with repo URL, commits, labels', () => {
    // pr_target_commit ('bbb') is target-tip drift - the head comes from
    // the injected resolver (live gh api .head.sha in the CLI path).
    const [entry] = toCorpus(selectPrs([row({})]), () => 'resolved-head')
    expect(entry.name).toBe('aacr-o-r-1')
    expect(entry.repo).toBe('https://github.com/o/r')
    expect(entry.base).toBe('aaa')
    expect(entry.head).toBe('resolved-head')
    expect(entry.labels[0].fromLine).toBe(10)
  })

  it('rejects a missing resolver - drift commits must never be the default', () => {
    expect(() => toCorpus(selectPrs([row({})]))).toThrow(TypeError)
    const [entry] = toCorpus(selectPrs([row({})]), () => null)
    expect(entry.head).toBeNull()
  })
})

describe('metricsFromReport labels', () => {
  it('matches fileLevel labels on path alone', () => {
    const m = metricsFromReport(report, [
      { path: 'docs/x.md', fromLine: 0, toLine: 0, valid: true, fileLevel: true },
    ])
    expect(m.tp).toBe(1)
    expect(m.recall).toBe(1)
  })
})


describe('scoreWorkflow', () => {
  const corpus = [{ name: 'e1' }, { name: 'e2' }, { name: 'e3' }]
  const summary = {
    tag: 't1',
    cli: 'abc123',
    corpora: 'scripts/eval-corpus.aacr.json',
    results: [
      { name: 'e1', exitCode: 0, stalled: false, metrics: { findings: 2 } },
      { name: 'e2', exitCode: 2, stalled: true, metrics: { findings: 0 } },
      { name: 'e3', exitCode: 0, stalled: false, metrics: { findings: 0 } },
    ],
  }
  const reports = {
    e1: {
      model: 'm1',
      visionCostUsd: 0.3,
      findings: [
        { file: 'src/a.ts', line: 1, severity: 'bug', category: 'correctness', message: 'one' },
        { file: 'src/b.test.ts', line: 2, severity: 'nit', message: 'two' },
      ],
    },
    e3: { model: 'm0', visionCostUsd: 0.1, findings: [] },
  }
  const diff = ['src/a.ts', 'src/b.test.ts']
    .map((f) => `diff --git a/${f} b/${f}\n@@ -1 +1 @@\n-x\n+y\n`)
    .join('')
  const makeOut = () => {
    const dir = mkdtempSync(join(tmpdir(), 'argus-score-test-'))
    return { dir, outPath: join(dir, 't1.scoreboard.json') }
  }
  const makeJudge = (calls: string[][]) => async (batch: Array<{ id: string }>) => {
    calls.push(batch.map((b) => b.id))
    return {
      findings: batch.map((b, i) => ({ id: b.id, score: i === 0 ? 4 : 2, tags: ['t'], reason: 'r' })),
      usage: { promptTokens: 1, completionTokens: 1, costUsd: 0.01 },
      unknownIds: [],
    }
  }

  it('judges every finding of ran entries only and writes the result file', async () => {
    const { dir, outPath } = makeOut()
    const calls: string[][] = []
    const board = await scoreWorkflow({
      summary,
      corpus,
      rubric: 'RUBRIC',
      judgeModel: 'anthropic/claude-opus-5.6',
      judge: makeJudge(calls),
      readReport: (r: { name: string }) => reports[r.name],
      buildDiff: () => diff,
      outPath,
      now: () => '2026-12-28T00:00:00.000Z',
    })
    expect(calls).toEqual([['f1', 'f2']])
    expect(board.schemaVersion).toBe(1)
    expect(board.kind).toBe('usefulness-scoreboard')
    expect(board.tag).toBe('t1')
    expect(board.basis).toMatchObject({
      corpora: 'scripts/eval-corpus.aacr.json',
      entries: ['e1', 'e2', 'e3'],
      judgeModel: 'anthropic/claude-opus-5.6',
      argusVersion: 'abc123',
      reviewModels: ['m0', 'm1'],
      realMinScore: 3,
      date: '2026-12-28T00:00:00.000Z',
    })
    expect(board.basis.rubricVersion).toMatch(/^[0-9a-f]{12}$/)
    const names = board.entries.map((e: { name: string }) => e.name)
    expect(names).toEqual(['e1', 'e2', 'e3'])
    const e1 = board.entries[0]
    expect(e1.judged).toBe(2)
    expect(e1.real).toBe(1)
    expect(e1.findings[1].pathType).toBe('test')
    const e2 = board.entries[1]
    expect(e2.health).toBe('stalled')
    expect(e2.judged).toBe(0)
    expect(e2.findings).toEqual([])
    const e3 = board.entries[2]
    expect(e3.precision).toBeNull()
    expect(board.aggregate).toMatchObject({
      judged: 2,
      real: 1,
      realFindingsPerPr: 0.5,
      ranEntries: 2,
      stalledEntries: 1,
      skippedEntries: 0,
      zeroFindingEntries: 1,
      unknownSpendEntries: [],
    })
    expect(board.aggregate.reviewSpendUsd).toBeCloseTo(0.4)
    expect(board.aggregate.judgeSpendUsd).toBeCloseTo(0.01)
    expect(board.aggregate.costPerRealFinding).toBeCloseTo(0.41)
    expect(JSON.parse(readFileSync(outPath, 'utf8'))).toEqual(board)
    rmSync(dir, { recursive: true, force: true })
  })

  it('records a did-not-run review as stalled, not as a clean completed one', async () => {
    const { dir, outPath } = makeOut()
    const board = await scoreWorkflow({
      summary,
      corpus,
      rubric: 'RUBRIC',
      judgeModel: 'm',
      judge: makeJudge([]),
      readReport: (r: { name: string }) =>
        r.name === 'e3'
          ? { ...reports.e3, outcome: { outcome: 'did-not-run', cause: 'runtime error' } }
          : reports.e1,
      buildDiff: () => diff,
      outPath,
    })
    expect(board.entries.find((e: { name: string }) => e.name === 'e3')?.health).toBe('stalled')
    expect(board.aggregate.ranEntries).toBe(1)
    expect(board.aggregate.stalledEntries).toBe(2)
    rmSync(dir, { recursive: true, force: true })
  })

  it('refuses to judge or save when a reviewed file has no diff', async () => {
    const { dir, outPath } = makeOut()
    const calls: string[][] = []
    await expect(
      scoreWorkflow({
        summary,
        corpus,
        rubric: 'RUBRIC',
        judgeModel: 'm',
        judge: makeJudge(calls),
        readReport: (r: { name: string }) => reports[r.name],
        buildDiff: () => 'diff --git a/src/a.ts b/src/a.ts\n@@ -1 +1 @@\n-x\n+y\n',
        outPath,
      }),
    ).rejects.toThrow('e1: no diff for reviewed file(s) src/b.test.ts; not judging')
    expect(calls).toEqual([])
    expect(existsSync(outPath)).toBe(false)
    rmSync(dir, { recursive: true, force: true })
  })

  it('a judge failure rejects and leaves no scoreboard file', async () => {
    const { dir, outPath } = makeOut()
    await expect(
      scoreWorkflow({
        summary,
        corpus,
        rubric: 'RUBRIC',
        judgeModel: 'm',
        judge: async () => {
          throw new Error('judge batch incomplete')
        },
        readReport: (r: { name: string }) => reports[r.name],
        buildDiff: () => diff,
        outPath,
      }),
    ).rejects.toThrow(/incomplete/)
    expect(existsSync(outPath)).toBe(false)
    rmSync(dir, { recursive: true, force: true })
  })

  it('refuses to write a scoreboard when no entry ran', async () => {
    const { dir, outPath } = makeOut()
    const allStalled = {
      tag: 't1',
      cli: 'abc123',
      corpora: 'scripts/eval-corpus.aacr.json',
      results: [
        { name: 'e1', exitCode: 2, stalled: true, metrics: { findings: 0 } },
        { name: 'e2', exitCode: 2, stalled: true, metrics: { findings: 0 } },
        { name: 'e3', exitCode: 1, stalled: false, skipped: true, metrics: { findings: 0 } },
      ],
    }
    await expect(
      scoreWorkflow({
        summary: allStalled,
        corpus,
        rubric: 'RUBRIC',
        judgeModel: 'm',
        judge: async () => {
          throw new Error('judge must not be called')
        },
        readReport: (r: { name: string }) => reports[r.name],
        buildDiff: () => diff,
        outPath,
      }),
    ).rejects.toThrow(/no corpus entries ran/)
    expect(existsSync(outPath)).toBe(false)
    rmSync(dir, { recursive: true, force: true })
  })

  it('scoreboardPath places the result beside the run file', () => {
    expect(scoreboardPath('my-tag')).toMatch(/docs\/audits\/eval\/my-tag\.scoreboard\.json$/)
  })
})

describe('score command', () => {
  const script = fileURLToPath(new URL('../../scripts/review-eval.mjs', import.meta.url))

  it('exits 2 with a clear message when OPENROUTER_API_KEY is missing', () => {
    const r = spawnSync(
      process.execPath,
      [script, 'score', '--corpus', 'scripts/eval-corpus.test-sibling.json', '--tag', 'nokey'],
      { env: { ...process.env, OPENROUTER_API_KEY: '' }, encoding: 'utf8' },
    )
    expect(r.status).toBe(2)
    expect(r.stderr).toContain('OPENROUTER_API_KEY')
    expect(r.stdout).not.toContain('wrote')
    expect(existsSync(scoreboardPath('nokey'))).toBe(false)
  })

  it('exits 1 with score failed and writes no scoreboard when no entry ran', () => {
    const dir = mkdtempSync(join(tmpdir(), 'argus-score-cli-'))
    const corpusPath = join(dir, 'empty.json')
    writeFileSync(corpusPath, '[]')
    const tag = `argus-review-fail-${process.pid}`
    const runFile = join(REPO_ROOT, 'docs', 'audits', 'eval', `${tag}.json`)
    try {
      const r = spawnSync(process.execPath, [script, 'score', '--corpus', corpusPath, '--tag', tag], {
        env: { ...process.env, OPENROUTER_API_KEY: 'test-key' },
        encoding: 'utf8',
      })
      expect(r.status).toBe(1)
      expect(r.stderr).toContain('score failed')
      expect(r.stderr).toContain('no corpus entries ran')
      expect(existsSync(scoreboardPath(tag))).toBe(false)
    } finally {
      rmSync(runFile, { force: true })
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('score adapters', () => {
  it('reportReader resolves reportPath against the given root', () => {
    const dir = mkdtempSync(join(tmpdir(), 'argus-reader-'))
    writeFileSync(join(dir, 'r.json'), JSON.stringify({ ok: true, findings: [] }))
    try {
      expect(reportReader(dir)({ reportPath: 'r.json' })).toEqual({ ok: true, findings: [] })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('judgeFn passes the api key through to the judge request', async () => {
    let auth: string | undefined
    const fetchImpl = async (_url: string, init: { headers: Record<string, string> }) => {
      auth = init.headers.authorization
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{ message: { content: JSON.stringify({ findings: [{ id: 'f1', score: 4, tags: [], reason: 'ok' }] }) } }],
          usage: { prompt_tokens: 3, completion_tokens: 1, cost: 0.01 },
        }),
        text: async () => '',
      }
    }
    const judge = judgeFn('secret-key')
    const res = await judge(
      [{ id: 'f1', item: 'e1', severity: 'bug', file: 'src/a.ts', line: 1, message: 'm', diff: 'd' }],
      { rubric: 'R', model: 'm', fetchImpl },
    )
    expect(auth).toBe('Bearer secret-key')
    expect(res.findings).toHaveLength(1)
    expect(res.usage.costUsd).toBeCloseTo(0.01)
  })
})

describe('reviewedDiff', () => {
  const run = git
  const initRepo = () => {
    const dir = mkdtempSync(join(tmpdir(), 'argus-diff-test-'))
    run(dir, ['init', '-q', '-b', 'main'])
    run(dir, ['config', 'user.email', 't@example.com'])
    run(dir, ['config', 'user.name', 't'])
    run(dir, ['config', 'commit.gpgsign', 'false'])
    writeFileSync(join(dir, 'f.txt'), 'one\n')
    run(dir, ['add', '.'])
    run(dir, ['commit', '-q', '-m', 'base'])
    const base = run(dir, ['rev-parse', 'HEAD'])
    run(dir, ['checkout', '-q', '-b', 'feature'])
    writeFileSync(join(dir, 'f.txt'), 'two\n')
    run(dir, ['commit', '-q', '-am', 'feature'])
    const feat = run(dir, ['rev-parse', 'HEAD'])
    run(dir, ['checkout', '-q', 'main'])
    writeFileSync(join(dir, 'g.txt'), 'added\n')
    run(dir, ['add', '.'])
    run(dir, ['commit', '-q', '-m', 'main'])
    const main = run(dir, ['rev-parse', 'HEAD'])
    return { dir, base, feat, main }
  }

  it('falls back to merge-base of entry base and head when diffRange is absent', () => {
    const { dir, feat, main } = initRepo()
    const diff = reviewedDiff(dir, { name: 'e', base: feat, head: main }, {})
    expect(diff).toContain('g.txt')
    expect(diff).not.toContain('-two')
    rmSync(dir, { recursive: true, force: true })
  })

  it('uses report.diffRange shas when present', () => {
    const { dir, feat, main } = initRepo()
    const diff = reviewedDiff(
      dir,
      { name: 'e', base: 'f'.repeat(40), head: 'e'.repeat(40) },
      { diffRange: { baseSha: feat, headSha: main } },
    )
    expect(diff).toContain('f.txt')
    expect(diff).toContain('-two')
    rmSync(dir, { recursive: true, force: true })
  })

  it('disables core.quotePath so non-ASCII paths stay readable in the diff', () => {
    const { dir, feat } = initRepo()
    try {
      run(dir, ['checkout', '-q', 'feature'])
      writeFileSync(join(dir, 'café.ts'), 'one\n')
      run(dir, ['add', '.'])
      run(dir, ['commit', '-q', '-m', 'add unicode file'])
      writeFileSync(join(dir, 'café.ts'), 'two\n')
      run(dir, ['commit', '-q', '-am', 'change unicode file'])
      const head = run(dir, ['rev-parse', 'HEAD'])
      const diff = reviewedDiff(dir, { name: 'e', base: feat, head }, {})
      expect(diff).toContain('diff --git a/café.ts b/café.ts')
      expect(fileDiff(diff, 'café.ts')).toContain('+two')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('pins a/ b/ prefixes even when diff.noprefix and diff.mnemonicprefix are set', () => {
    const { dir, feat, main } = initRepo()
    run(dir, ['config', 'diff.noprefix', 'true'])
    run(dir, ['config', 'diff.mnemonicprefix', 'true'])
    const diff = reviewedDiff(dir, { name: 'e', base: feat, head: main }, { diffRange: { baseSha: feat, headSha: main } })
    expect(diff).toContain('diff --git a/f.txt b/f.txt')
    rmSync(dir, { recursive: true, force: true })
  })

  it.each([
    // info/attributes outranks --attr-source, so only --no-textconv covers it.
    ['a textconv driver', '.git/info/attributes', '*.txt diff=probe\n'],
    ['a -diff attribute', '.gitattributes', '*.txt -diff\n'],
  ])('keeps the text diff despite %s in the local checkout', (_label, path, attributes) => {
    const { dir, base, feat } = initRepo()
    try {
      run(dir, ['config', 'diff.probe.textconv', 'true'])
      mkdirSync(join(dir, '.git', 'info'), { recursive: true })
      writeFileSync(join(dir, path), attributes)
      const diff = reviewedDiff(dir, { name: 'e', base, head: feat }, {})
      expect(fileDiff(diff, 'f.txt')).toContain('+two')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('keeps a section for binary, mode-only, rename-only and deleted files', () => {
    const { dir } = initRepo()
    try {
      for (const name of ['mode.sh', 'old.txt', 'gone.txt']) writeFileSync(join(dir, name), `${name}\n`)
      run(dir, ['add', '.'])
      run(dir, ['commit', '-q', '-m', 'before'])
      const base = run(dir, ['rev-parse', 'HEAD'])
      writeFileSync(join(dir, 'blob.bin'), Buffer.from([0, 1, 2, 0]))
      run(dir, ['add', 'blob.bin'])
      run(dir, ['update-index', '--chmod=+x', 'mode.sh'])
      run(dir, ['mv', 'old.txt', 'new.txt'])
      run(dir, ['rm', '-q', 'gone.txt'])
      run(dir, ['commit', '-q', '-m', 'after'])
      const head = run(dir, ['rev-parse', 'HEAD'])
      const diff = reviewedDiff(dir, { name: 'e', base, head }, { diffRange: { baseSha: base, headSha: head } })
      expect(fileDiff(diff, 'blob.bin')).toContain('Binary files')
      expect(fileDiff(diff, 'mode.sh')).toContain('new mode 100755')
      expect(fileDiff(diff, 'new.txt')).toContain('rename from old.txt')
      expect(fileDiff(diff, 'gone.txt')).toContain('deleted file mode')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('diffBuilder reads the diff from the entry repo in the cache dir', () => {
    const { dir, feat, main } = initRepo()
    const cache = mkdtempSync(join(tmpdir(), 'argus-diff-cache-'))
    const entry = { name: 'e', base: feat, head: main, repo: relative(REPO_ROOT, dir) }
    try {
      const diff = diffBuilder(cache)(entry, { diffRange: { baseSha: feat, headSha: main } })
      expect(diff).toContain('g.txt')
    } finally {
      rmSync(dir, { recursive: true, force: true })
      rmSync(cache, { recursive: true, force: true })
    }
  })
})


describe('compareLines basis checks', () => {
  const baseBasis = {
    corpora: 'scripts/eval-corpus.aacr.json',
    entries: ['e1', 'e2'],
    judgeModel: 'anthropic/claude-opus-5.6',
    rubricVersion: 'abc123def456',
    argusVersion: 'aaa111',
    reviewModels: ['m1'],
    realMinScore: 3,
    date: '2026-12-28T00:00:00.000Z',
  }
  const entry = (name: string, o: Record<string, unknown> = {}) => ({
    name,
    health: 'ran',
    metrics: {
      findings: 2,
      comments: 2,
      nitShare: 0.5,
      generatedPathComments: 0,
      precision: 0.5,
    },
    judged: 2,
    real: 1,
    precision: 0.5,
    reviewSpendUsd: 0.3,
    judgeSpendUsd: 0.02,
    costPerRealFinding: 0.32,
    findings: [],
    ...o,
  })
  const scoreboard = (basis = {}, entries?: unknown[]) => ({
    schemaVersion: 1,
    kind: 'usefulness-scoreboard',
    tag: 't1',
    basis: { ...baseBasis, ...basis },
    entries: entries ?? [entry('e1'), entry('e2')],
    aggregate: {},
  })
  const legacy = () => ({
    schemaVersion: 1,
    tag: 'old',
    results: [
      {
        name: 'e1',
        exitCode: 0,
        stalled: false,
        metrics: {
          findings: 2,
          comments: 2,
          nitShare: 0.5,
          generatedPathComments: 0,
          precision: 0.5,
        },
      },
    ],
  })
  const text = (lines: string[]) => lines.join('\n')

  it('AE2: different judge models print a notice naming both models and no deltas', () => {
    const a = scoreboard()
    const b = scoreboard({ judgeModel: 'openai/gpt-5.2' })
    const lines = compareLines(a, b)
    expect(text(lines)).toContain('not comparable: judgeModel differs')
    expect(text(lines)).toContain('anthropic/claude-opus-5.6')
    expect(text(lines)).toContain('openai/gpt-5.2')
    expect(text(lines)).not.toContain('Δ')
  })

  it('rubric version, entry list, and cutoff mismatch each name the key and both values', () => {
    expect(text(basisNotice(baseBasis, { ...baseBasis, rubricVersion: 'zzz999999999' }))).toBe(
      'not comparable: rubricVersion differs (a=abc123def456, b=zzz999999999)',
    )
    expect(
      text(basisNotice(baseBasis, { ...baseBasis, entries: ['e1', 'e2', 'e3'] })),
    ).toBe('not comparable: entries differs (a=e1, e2, b=e1, e2, e3)')
    expect(text(basisNotice(baseBasis, { ...baseBasis, realMinScore: 4 }))).toBe(
      'not comparable: realMinScore differs (a=3, b=4)',
    )
    expect(basisNotice(baseBasis, baseBasis)).toBeNull()
  })

  it('scoreboard against legacy run prints the non-comparable notice', () => {
    const lines = compareLines(scoreboard(), legacy())
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain('not comparable: basis missing in')
    expect(text(lines)).not.toContain('Δ')
  })

  it('legacy pair keeps the existing column set and row format', () => {
    const lines = compareLines(legacy(), legacy())
    expect(lines[0]).toBe(
      'entry | Δfindings | Δcomments | Δnit% | Δgen-path | Δprecision | Δrecall | Δblk | stalled',
    )
    expect(lines[1]).toBe('e1 | 0 | 0 | 0.00 | 0 | 0.00 | - | - | no')
    expect(text(lines)).not.toContain('judged')
  })

  it('provenance-only differences compare normally with judged columns', () => {
    const a = scoreboard()
    for (const change of [
      { date: '2027-01-01T00:00:00.000Z' },
      { argusVersion: 'bbb222-dirty' },
      { corpora: 'scripts/other.json' },
      { reviewModels: ['m2'] },
    ]) {
      const b = scoreboard(change)
      expect(basisNotice(a.basis, b.basis)).toBeNull()
      const lines = compareLines(a, b)
      expect(lines[0]).toContain('Δjudged%')
      expect(lines[0]).toContain('Δ$/real')
    }
  })
})

describe('compareLines judged deltas', () => {
  const basis = {
    corpora: 'scripts/eval-corpus.aacr.json',
    entries: ['e1', 'e2'],
    judgeModel: 'anthropic/claude-opus-5.6',
    rubricVersion: 'abc123def456',
    argusVersion: 'aaa111',
    reviewModels: ['m1'],
    realMinScore: 3,
    date: '2026-12-28T00:00:00.000Z',
  }
  const metrics = {
    findings: 2,
    comments: 2,
    nitShare: 0.5,
    generatedPathComments: 0,
    precision: 0.5,
  }
  const entry = (name: string, o: Record<string, unknown> = {}) => {
    const real = typeof o.real === 'number' ? o.real : 1
    return {
      name,
      health: 'ran',
      metrics,
      judged: 2,
      real,
      precision: real / 2,
      reviewSpendUsd: 0.3,
      judgeSpendUsd: 0.02,
      costPerRealFinding: 0.32,
      ...o,
      findings:
        o.findings ??
        Array.from({ length: 2 }, (_, i) => ({
          severity: 'bug',
          category: 'correctness',
          pathType: 'src',
          tags: [],
          real: i < real,
        })),
    }
  }
  const stalled = (name: string) => ({
    name,
    health: 'stalled',
    metrics,
    judged: 0,
    real: 0,
    precision: null,
    reviewSpendUsd: null,
    judgeSpendUsd: null,
    costPerRealFinding: null,
    findings: [],
  })
  const scoreboard = (e1: Record<string, unknown>, entries: unknown[]) => ({
    schemaVersion: 1,
    kind: 'usefulness-scoreboard',
    tag: 't1',
    basis,
    entries,
    aggregate: {},
  })

  it('shows entry judged and cost deltas with correct signs and values', () => {
    const a = scoreboard(entry('e1'), [entry('e1'), stalled('e2')])
    const b = scoreboard(
      entry('e1', {
        real: 2,
        precision: 1,
        reviewSpendUsd: 0.2,
        judgeSpendUsd: 0.02,
        costPerRealFinding: 0.11,
      }),
      [
        entry('e1', {
          real: 2,
          precision: 1,
          reviewSpendUsd: 0.2,
          judgeSpendUsd: 0.02,
          costPerRealFinding: 0.11,
        }),
        stalled('e2'),
      ],
    )
    const lines = compareLines(a, b)
    expect(lines[0]).toBe(
      'entry | Δfindings | Δcomments | Δnit% | Δgen-path | Δprecision | Δrecall | Δblk | stalled' +
        ' | Δjudged% | Δreal | Δreview$ | Δjudge$ | Δ$/real',
    )
    expect(lines[1]).toBe(
      'e1 | 0 | 0 | 0.00 | 0 | 0.00 | - | - | no | +0.50 | +1 | -0.1000 | 0.0000 | -0.2100',
    )
  })

  it('withholds judged deltas when an entry completed in only one run', () => {
    const a = scoreboard(entry('e1'), [entry('e1'), entry('e2', { real: 2, precision: 1 })])
    const b = scoreboard(entry('e1'), [entry('e1'), stalled('e2')])
    const lines = compareLines(a, b)
    expect(lines[2]).toMatch(/^e2 \|.*\| yes \| - \| - \| - \| - \| -$/)
    expect(lines.at(-1)).toBe('Δ | not comparable: completed entry sets differ')
  })

  it('prints an aggregate block with a, b, and delta rows', () => {
    const a = scoreboard(entry('e1'), [entry('e1'), stalled('e2')])
    const b = scoreboard(
      entry('e1', {
        real: 2,
        precision: 1,
        reviewSpendUsd: 0.2,
        judgeSpendUsd: 0.02,
        costPerRealFinding: 0.11,
      }),
      [
        entry('e1', {
          real: 2,
          precision: 1,
          reviewSpendUsd: 0.2,
          judgeSpendUsd: 0.02,
          costPerRealFinding: 0.11,
        }),
        stalled('e2'),
      ],
    )
    const lines = compareLines(a, b)
    const tail = lines.slice(-4)
    expect(tail[0]).toBe('aggregate | precision | real/PR | review $ | judge $ | $/real | ran | stalled')
    expect(tail[1]).toBe('a | 0.50 | 1.00 | 0.3000 | 0.0200 | 0.3200 | 1 | 1')
    expect(tail[2]).toBe('b | 1.00 | 2.00 | 0.2000 | 0.0200 | 0.1100 | 1 | 1')
    expect(tail[3]).toBe('Δ | +0.50 | +1.00 | -0.1000 | 0.0000 | -0.2100 | - | -')
  })

  it('marks unknown spend and zero-judged precision as dashes', () => {
    const unknown = entry('e1', {
      reviewSpendUsd: null,
      costPerRealFinding: null,
      precision: null,
      real: 0,
    })
    const a = scoreboard(entry('e1'), [entry('e1'), stalled('e2')])
    const b = scoreboard(unknown, [unknown, stalled('e2')])
    const lines = compareLines(a, b)
    expect(lines[1]).toBe('e1 | 0 | 0 | 0.00 | 0 | 0.00 | - | - | no | - | -1 | - | 0.0000 | -')
  })

  it('new entry in b is reported as new entry', () => {
    const a = scoreboard(entry('e1'), [entry('e1')])
    const b = scoreboard(entry('e1'), [entry('e1'), entry('e2')])
    const lines = compareLines(a, b)
    expect(lines).toContain('e2 | new entry')
  })
})
