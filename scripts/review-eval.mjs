#!/usr/bin/env node
// review-eval - offline review-corpus runner and metrics diff.
//
// Corpus JSON: [{ name, repo, base, head, labels?, clean? }]
//   repo    absolute path or https URL (init'd into --cache dir, only the
//           entry's two SHAs fetched - no full clone)
//   base    ref/sha the PR diverged from (merge-base source)
//   head    sha to check out and review
//   labels  optional [{ path, fromLine, toLine, valid, fileLevel?, category?, note? }]
//           ground truth; fileLevel:true matches any finding line on path
//   clean   optional true — the diff is verified free of real issues;
//           emits silence metrics (blockingFindings/flooredBlockers/
//           blockingVerdict) instead of precision/recall
//
// run:     node scripts/review-eval.mjs run --corpus c.json [--tag t]
//            replays each entry in a temp worktree via
//            `node dist/cli.js code-review --base <base>` and writes
//            docs/audits/eval/<tag|timestamp>.json + a metrics table.
// compare: node scripts/review-eval.mjs compare runA.json runB.json
//            prints per-metric deltas (adopt/reject evidence for later changes).
// score:   node scripts/review-eval.mjs score --corpus c.json [--tag t]
//            [--judge-model slug] [--cache dir]
//            replays via run, judges every finding of every ran entry, and
//            writes docs/audits/eval/<tag>.scoreboard.json. Requires
//            OPENROUTER_API_KEY; a failed judge/diff writes no scoreboard.
//
// Env: model/provider config comes from the reviewed repo's own
// argus-reviewer config (trusted lanes only — scheduled/CI runs classify
// untrusted and evaluate with defaults plus ambient env).
// Label match: same path, finding line within label's from..to window.

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { NO_FILE_DIFF, fileDiff, judgeBatchChecked, loadRubric, rubricVersion } from './lib/finding-judge.mjs'
import {
  REAL_MIN_SCORE,
  aggregateScoreboard,
  basisMismatches,
  buildBasis,
  entryRecord,
  healthClass,
  judgedFindingRecord,
} from './lib/usefulness-scoreboard.mjs'

const REPO_ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const CLI = join(REPO_ROOT, 'dist', 'cli.js')

// Test detection shares the rules lane's vocabulary — the harness must
// bucket foo.test.ts/__tests__/test_x.py the same way missing-test does
// (collect.mjs already imports from dist/ for shared definitions). The
// import is best-effort: tally/compare read only run JSONs and must work
// without a build. FALLBACK mirrors src/review/testfiles.ts TEST_PATH.
const TEST_PATH_FALLBACK =
  /(^|\/)(tests?|__tests__|__mocks__|spec|e2e)\/|\.(test|spec)\.[^/]+$|_test\.(go|py|rb)$|(^|\/)test_[^/]+\.py$/
let isTestPath = (p) => TEST_PATH_FALLBACK.test(p.replace(/^\.\//, ''))
try {
  ;({ isTestPath } = await import(new URL('../dist/review/testfiles.js', import.meta.url).href))
} catch {
  /* dist missing - metrics-only subcommands still work */
}

// Slugs carry a hash suffix — github.com/a/b vs github.com/a-b must not
// share a cache dir or a kept-report name.
const slug = (s) =>
  `${s.replace(/[^a-zA-Z0-9-]/g, '_').slice(0, 60)}-${createHash('sha1').update(s).digest('hex').slice(0, 8)}`

const pathType = (p) =>
  /(^|\/)dist\//.test(p) || /\.min\.|\.map$|\.generated\.|(^|\/)generated|\.lock$|[-_]lock\.(json|ya?ml|toml)$|(^|\/)(go\.sum|npm-shrinkwrap\.json)$/.test(p)
    ? 'generated'
    : /(^|\/)docs?\//.test(p) ? 'docs'
    : isTestPath(p) ? 'test'
    : 'src'

const matchLabel = (finding, labels) => {
  const inWindow = (l) =>
    l.path === finding.file &&
    (l.fileLevel === true ||
      (typeof finding.line === 'number' && finding.line >= l.fromLine && finding.line <= l.toLine))
  // Prefer a valid label when several share the window — first-match
  // ordering would let an invalid label shadow the truth at the same line.
  return labels.find((l) => l.valid && inWindow(l)) ?? labels.find(inWindow)
}

// metricsFromReport: pure - unit-testable without a repo.
export function metricsFromReport(report, labels, clean) {
  const findings = report.findings ?? []
  const posted = report.reviewComments ?? []
  const bySeverity = {}
  const byPathType = {}
  for (const f of findings) {
    bySeverity[f.severity] = (bySeverity[f.severity] ?? 0) + 1
    byPathType[pathType(f.file)] = (byPathType[pathType(f.file)] ?? 0) + 1
  }
  const modelFindings = findings.filter((f) => !f.rule)
  const m = {
    ok: report.ok,
    skipped: report.skipped,
    verdict: report.verdict,
    findings: findings.length,
    ruleFindings: findings.length - modelFindings.length,
    comments: posted.length,
    commentsOverflow: report.commentsOverflow ?? 0,
    bySeverity,
    byPathType,
    // What reviewers actually see on generated paths — under nit
    // consolidation, generated-path nits never post, so findings-based
    // bucketing would overstate the noise this metric exists to measure.
    generatedPathComments: posted.filter((c) => pathType(c.path ?? '') === 'generated').length,
    droppedOutsideDiff: report.droppedUnanchored ?? 0,
    droppedReverted: report.droppedReverted ?? 0,
    nitShare: findings.length ? (bySeverity.nit ?? 0) / findings.length : 0,
  }
  if (labels?.length) {
    const hitLabels = new Set()
    let tp = 0
    let tpRules = 0
    for (const f of findings) {
      const l = matchLabel(f, labels)
      if (!l) continue
      if (l.valid) {
        hitLabels.add(l)
        if (f.rule) tpRules++
        else tp++
      }
    }
    const validLabels = labels.filter((l) => l.valid)
    // Precision measures the model lane: rules-lane findings are
    // deterministic nits that can never match a semantic label and would
    // otherwise read as systematic false positives. Recall still credits
    // any lane that catches a labeled issue.
    m.precision = modelFindings.length ? tp / modelFindings.length : 0
    m.recall = validLabels.length ? hitLabels.size / validLabels.length : 0
    m.tp = tp
    m.tpRules = tpRules
    m.validLabels = validLabels.length
  }
  // Clean-row silence: `clean` entries carry no labels because there is
  // nothing to find — the metrics are how loudly the review says so.
  // blockingFindings counts posted bug/risk severities (the union of
  // common gates); flooredBlockers is the subset the confidence floor
  // already de-gated (p < 0.7, matching the shipped default).
  if (clean === true) {
    const BLOCKING = new Set(['bug', 'risk'])
    m.clean = true
    m.blockingFindings = findings.filter((f) => BLOCKING.has(f.severity)).length
    m.flooredBlockers = findings.filter(
      (f) => BLOCKING.has(f.severity) && typeof f.p === 'number' && f.p < 0.7,
    ).length
    m.blockingVerdict = report.verdict === 'needs_changes'
  }
  return m
}

const JUDGE_BATCH = 5
const DEFAULT_SCORE_JUDGE_MODEL = 'anthropic/claude-opus-5.6'

export const scoreboardPath = (tag) =>
  join(REPO_ROOT, 'docs', 'audits', 'eval', `${tag}.scoreboard.json`)

// The diff the reviewer actually saw: report.diffRange pins the exact
// base/head SHAs, falling back to entry base..head merge-base.
export function reviewedDiff(repo, entry, report) {
  const baseSha = report?.diffRange?.baseSha || mergeBase(repo, entry.base, entry.head)
  const headSha = report?.diffRange?.headSha || entry.head
  if (!baseSha) throw new Error(`${entry.name}: no base sha for diff`)
  // Pin the diff format: fileDiff matches `diff --git a/<file> b/<file>`,
  // which operator configs (diff.noprefix, diff.mnemonicprefix,
  // diff.external) otherwise change or replace. Local attributes and textconv
  // drivers can also empty a text diff, so attributes come from the reviewed
  // commit (git >= 2.41) and textconv is off.
  return execFileSync(
    'git',
    [
      '-C',
      repo,
      `--attr-source=${headSha}`,
      '-c',
      'core.quotePath=false',
      '-c',
      'core.attributesFile=/dev/null',
      'diff',
      '--no-ext-diff',
      '--no-textconv',
      '--no-color',
      '--src-prefix=a/',
      '--dst-prefix=b/',
      baseSha,
      headSha,
    ],
    {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    },
  )
}

function findingsOf(report) {
  return Array.isArray(report?.findings) ? report.findings : []
}

// assembleScoreboard: pure orchestration over injected judge/readers.
async function assembleScoreboard({
  summary,
  corpus,
  rubric,
  judgeModel,
  judge,
  readReport,
  buildDiff,
  now = () => new Date().toISOString(),
}) {
  const corpusByName = new Map(corpus.map((e) => [e.name, e]))
  const entries = []
  const reviewModels = new Set()
  for (const r of summary.results) {
    const health = healthClass(r)
    if (health !== 'ran') {
      entries.push(entryRecord({ name: r.name, health, metrics: r.metrics, judged: [] }))
      continue
    }
    const entry = corpusByName.get(r.name)
    if (!entry) throw new Error(`${r.name}: not in corpus`)
    const report = readReport(r, entry)
    if (!report || typeof report !== 'object') throw new Error(`${r.name}: report unavailable`)
    // code-review exits 0 on a budget stop or an invalid model response; such
    // a review is incomplete, so it must not count as a clean completed one.
    if (report.outcome?.outcome === 'did-not-run') {
      entries.push(
        entryRecord({ name: r.name, health: 'stalled', metrics: r.metrics, judged: [] }),
      )
      continue
    }
    const findings = findingsOf(report)
    const judged = []
    let spend = 0
    let spendUnknown = false
    if (report.model) reviewModels.add(report.model)
    if (findings.length > 0) {
      const diff = buildDiff(entry, report)
      const batchable = findings.map((f, i) => ({
        ...f,
        id: `f${i + 1}`,
        item: r.name,
        diff: fileDiff(diff, f.file),
      }))
      // Binary, mode-only, rename-only and deleted files all have a
      // `diff --git` section and are judged from it. No section at all means
      // the judge would score code it never saw.
      const unseen = [...new Set(batchable.filter((f) => f.diff === NO_FILE_DIFF).map((f) => f.file))]
      if (unseen.length > 0) {
        throw new Error(`${r.name}: no diff for reviewed file(s) ${unseen.join(', ')}; not judging`)
      }
      for (let i = 0; i < batchable.length; i += JUDGE_BATCH) {
        const batch = batchable.slice(i, i + JUDGE_BATCH)
        const res = await judge(batch, { rubric, model: judgeModel })
        const cost = res?.usage?.costUsd
        if (typeof cost === 'number' && Number.isFinite(cost)) spend += cost
        else spendUnknown = true
        const verdictById = new Map((res?.findings ?? []).map((v) => [v.id, v]))
        for (const f of batch) {
          const verdict = verdictById.get(f.id)
          if (!verdict) throw new Error(`${r.name}: judge returned no verdict for ${f.id}`)
          judged.push(judgedFindingRecord(f, verdict, pathType(f.file)))
        }
      }
    }
    entries.push(
      entryRecord({
        name: r.name,
        health,
        metrics: r.metrics,
        visionCostUsd: report.visionCostUsd,
        costUnknown: report.costUnknown === true,
        judged,
        judgeSpendUsd: spendUnknown ? null : spend,
      }),
    )
  }
  if (!entries.some((e) => e.health === 'ran')) {
    throw new Error('no corpus entries ran; refusing to write a scoreboard')
  }
  const basis = buildBasis({
    corpora: summary.corpora,
    entries: corpus.map((e) => e.name),
    judgeModel,
    rubricVersion: rubricVersion(rubric),
    argusVersion: summary.cli,
    reviewModels: [...reviewModels],
    realMinScore: REAL_MIN_SCORE,
    date: now(),
  })
  return {
    schemaVersion: 1,
    kind: 'usefulness-scoreboard',
    tag: summary.tag,
    basis,
    entries,
    aggregate: aggregateScoreboard(entries),
  }
}

// scoreWorkflow: the scoreboard file is written only after a full
// successful assemble — a failed judge/diff leaves no partial file.
export async function scoreWorkflow({ outPath, ...rest }) {
  const board = await assembleScoreboard(rest)
  const out = outPath ?? scoreboardPath(board.tag)
  writeFileSync(out, JSON.stringify(board, null, 2))
  return board
}

const usd = (v) => (typeof v === 'number' ? `$${v.toFixed(4)}` : '-')
const pct = (v) => (typeof v === 'number' ? `${Math.round(v * 100)}%` : '-')

function printScoreboard(board) {
  console.log('\n| entry | health | judged | real | precision | review $ | judge $ | $/real |')
  console.log('|---|---|---|---|---|---|---|---|')
  for (const e of board.entries) {
    console.log(
      `| ${e.name} | ${e.health} | ${e.judged} | ${e.real} | ${pct(e.precision)} | ` +
        `${usd(e.reviewSpendUsd)} | ${usd(e.judgeSpendUsd)} | ${usd(e.costPerRealFinding)} |`,
    )
  }
  const a = board.aggregate
  console.log(
    `\naggregate: judged=${a.judged} real=${a.real} precision=${pct(a.precision)} ` +
      `real/PR=${num(a.realFindingsPerPr, 2)} review=${usd(a.reviewSpendUsd)} ` +
      `judge=${usd(a.judgeSpendUsd)} $/real=${usd(a.costPerRealFinding)}`,
  )
  console.log(
    `ran=${a.ranEntries} stalled=${a.stalledEntries} skipped=${a.skippedEntries} ` +
      `zero-finding=${a.zeroFindingEntries}` +
      (a.unknownSpendEntries.length ? ` unknown-spend=${a.unknownSpendEntries.join(',')}` : ''),
  )
}

// score() adapters, extracted so each production wiring is unit-testable.
export function reportReader(root) {
  return (r) => JSON.parse(readFileSync(resolve(root, r.reportPath), 'utf8'))
}

export function diffBuilder(cacheDir) {
  return (entry, report) => reviewedDiff(resolveRepo(entry, cacheDir), entry, report)
}

export function judgeFn(apiKey) {
  return (batch, opts) => judgeBatchChecked(batch, { ...opts, apiKey })
}

async function score(corpusArg, tag, cacheArg, judgeModelArg) {
  const apiKey = process.env.OPENROUTER_API_KEY
  if (!apiKey) {
    console.error('score requires OPENROUTER_API_KEY for judge calls')
    process.exit(2)
  }
  requireCli()
  const corpusPath = resolve(corpusArg)
  const cacheDir = cacheArg ?? join(tmpdir(), 'argus-eval-repos')
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8'))
  const judgeModel = judgeModelArg ?? process.env.JUDGE_MODEL ?? DEFAULT_SCORE_JUDGE_MODEL
  const rubric = loadRubric()
  const summary = await run(corpusPath, tag, cacheDir)
  let board
  try {
    board = await scoreWorkflow({
      summary: { ...summary, corpora: relative(REPO_ROOT, corpusPath) },
      corpus,
      rubric,
      judgeModel,
      judge: judgeFn(apiKey),
      readReport: reportReader(REPO_ROOT),
      buildDiff: diffBuilder(cacheDir),
    })
  } catch (e) {
    console.error(`score failed: ${e?.message ?? e}`)
    process.exit(1)
  }
  const out = scoreboardPath(board.tag)
  console.log(`\nwrote ${relative(REPO_ROOT, out)}`)
  printScoreboard(board)
}

export const git = (cwd, args) =>
  execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim()

// ensureSha: fetch a single commit at depth 1. GitHub serves
// reachable-sha-in-want, so `git fetch origin <sha>` lands any PR commit —
// no clone of the repo's full history needed.
function ensureSha(repo, sha) {
  try {
    execFileSync('git', ['-C', repo, 'cat-file', '-e', `${sha}^{commit}`])
    return
  } catch {
    /* not fetched yet */
  }
  console.error(`  fetch ${sha.slice(0, 12)}`)
  execFileSync('git', ['-C', repo, 'fetch', '--quiet', '--depth', '1', 'origin', sha], {
    stdio: 'inherit',
    timeout: 120_000,
  })
}

// mergeBase: '' when the shallow boundary hides the shared ancestor.
export function mergeBase(repo, a, b) {
  try {
    return git(repo, ['merge-base', a, b])
  } catch {
    return ''
  }
}

// The base and head SHAs share real ancestry (the PR source forked from
// base history), so merge-base exists — depth-1 fetches just hide it. A
// wrong merge-base would make `git diff <base>` report months of branch
// drift instead of the PR diff, so deepen both tips until it surfaces.
function ensureSharedHistory(repo, base, head) {
  let depth = 32
  for (let i = 0; i < 6 && mergeBase(repo, base, head) === ''; i++) {
    // One SHA per fetch: a single multi-ref deepen rewrites .git/shallow
    // twice under one transaction and can lose the race with itself
    // ("shallow file has changed since we read it").
    for (const sha of [base, head]) {
      try {
        execFileSync('git', ['-C', repo, 'fetch', '--quiet', `--deepen=${depth}`, 'origin', sha], {
          stdio: 'inherit',
          timeout: 120_000,
        })
      } catch {
        // deepen failures are tolerated once per round - a shallow root
        // that already reaches the merge-base needs no more history
      }
    }
    depth *= 2
  }
  if (mergeBase(repo, base, head) === '') {
    throw new Error(`no merge-base between ${base.slice(0, 12)} and ${head.slice(0, 12)} after deepening`)
  }
}

export function resolveRepo(entry, cacheDir) {
  const repo = entry.repo
  // A leading '-' injects options into git argv (fetch/worktree add),
  // remote or local (CWE-88).
  for (const sha of [entry.base, entry.head]) {
    if (typeof sha !== 'string' || sha.startsWith('-')) {
      throw new Error(`${entry.name}: invalid SHA ${JSON.stringify(sha)}`)
    }
  }
  // Local paths anchor to REPO_ROOT, not cwd — `repo: "."` in a corpus
  // file means "the repo this harness lives in", wherever it is run from.
  if (!/^https?:\/\//.test(repo)) {
    const local = resolve(REPO_ROOT, repo)
    if (!existsSync(local)) throw new Error(`local repo not found: ${repo}`)
    return local
  }
  const dest = join(cacheDir, slug(repo))
  if (!existsSync(dest)) {
    console.error(`init ${repo} -> ${dest}`)
    mkdirSync(dest, { recursive: true })
    execFileSync('git', ['-C', dest, 'init', '--quiet'])
    execFileSync('git', ['-C', dest, 'remote', 'add', 'origin', repo])
  }
  // Remote entries take exactly a 40-hex SHA — refs could resolve to
  // anything the remote serves and abbreviated hex can't fetch
  // (sha-in-want needs the full OID).
  for (const sha of [entry.base, entry.head]) {
    if (!/^[0-9a-f]{40}$/i.test(sha)) {
      throw new Error(`${entry.name}: ${sha} is not a full 40-hex SHA - remote entries require pinned SHAs`)
    }
  }
  ensureSha(dest, entry.base)
  ensureSha(dest, entry.head)
  ensureSharedHistory(dest, entry.base, entry.head)
  return dest
}

function requireCli() {
  if (!existsSync(CLI)) {
    console.error('dist/cli.js missing - run npm run build first')
    process.exit(2)
  }
}

async function run(corpusPath, tag, cacheDir) {
  requireCli()
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8'))
  const outDir = join(REPO_ROOT, 'docs', 'audits', 'eval')
  const keptDir = join(outDir, 'reports')
  mkdirSync(keptDir, { recursive: true })
  const results = []
  // The run file is rewritten after every entry so a kill mid-run still
  // leaves a valid partial summary for tally and artifact upload.
  const summary = {
    schemaVersion: 1,
    // Sanitized for filename use — a `--tag` with / or .. must not write
    // outside docs/audits/eval.
    tag: (tag ?? new Date().toISOString().replace(/[:.]/g, '-')).replace(/[^\w.-]/g, '-'),
    // Iterating on rules/prompts runs dirty — a bare short SHA would
    // attribute metrics to a commit that doesn't describe the measured
    // code. '-dirty' makes the provenance honest.
    cli:
      git(REPO_ROOT, ['rev-parse', '--short', 'HEAD']) +
      (git(REPO_ROOT, ['status', '--porcelain']) === '' ? '' : '-dirty'),
    entries: 0,
    results,
  }
  const out = join(outDir, `${summary.tag}.json`)
  const flush = () =>
    writeFileSync(
      out,
      JSON.stringify({ ...summary, at: new Date().toISOString(), entries: results.length }, null, 2),
    )
  const stalledEntry = (entry, e, ms = 0) => {
    results.push({
      name: entry.name,
      note: entry.note,
      ms,
      exitCode: 2,
      stalled: true,
      metrics: metricsFromReport({ ok: false, skipped: true }, entry.labels, entry.clean === true),
      error: String(e?.message ?? e).slice(0, 200),
    })
    flush()
    console.error(`${entry.name}: stalled - ${String(e?.message ?? e).slice(0, 120)}`)
  }
  for (const entry of corpus) {
    let repo
    try {
      repo = resolveRepo(entry, cacheDir)
    } catch (e) {
      stalledEntry(entry, e)
      continue
    }
    let wt, reportDir
    // Any per-entry failure (bad head SHA, worktree error) degrades to a
    // stalled result instead of aborting the whole corpus.
    try {
      wt = mkdtempSync(join(tmpdir(), 'argus-eval-wt-'))
      reportDir = mkdtempSync(join(tmpdir(), 'argus-eval-report-'))
      git(repo, ['worktree', 'prune'])
      git(repo, ['worktree', 'add', '--detach', '--force', wt, entry.head])
      const t0 = Date.now()
      let code = 0
      try {
        execFileSync(
          process.execPath,
          [CLI, 'code-review', '--base', entry.base, '--report-dir', reportDir],
          // Corpus trees are third-party code — locally there is no CI
          // event so the child would resolve trusted and import() a
          // fetched argus-reviewer.config.ts beside ambient secrets.
          {
            cwd: wt,
            stdio: 'inherit',
            env: { ...process.env, ARGUS_UNTRUSTED: '1' },
            timeout: 900_000,
          },
        )
      } catch (e) {
        code = e.status ?? 1
      }
      const ms = Date.now() - t0
      const reportPath = join(reportDir, 'code-review.json')
      const report = existsSync(reportPath)
        ? JSON.parse(readFileSync(reportPath, 'utf8'))
        : { ok: false, skipped: true, summary: `exit ${code}` }
      const metrics = metricsFromReport(report, entry.labels, entry.clean === true)
      const stalled = code !== 0 || !existsSync(reportPath)
      // Tag-scoped: an entry-keyed name overwrites the previous run's
      // report while older run files keep dangling reportPath links.
      const keptReport = existsSync(reportPath)
        ? join(keptDir, `${slug(entry.name)}-${summary.tag}.json`)
        : undefined
      if (keptReport) writeFileSync(keptReport, JSON.stringify(report, null, 2))
      results.push({
        name: entry.name,
        note: entry.note,
        ms,
        exitCode: code,
        stalled,
        metrics,
        // The model that produced the findings — ambient ARGUS_CODE_MODEL
        // drift between runs otherwise masquerades as a code regression.
        model: report.spend?.model,
        reportPath: keptReport !== undefined ? relative(REPO_ROOT, keptReport) : undefined,
      })
      flush()
      console.error(
        `${entry.name}: findings=${metrics.findings} comments=${metrics.comments}` +
          (metrics.precision !== undefined
            ? ` precision=${metrics.precision.toFixed(2)} recall=${metrics.recall.toFixed(2)}`
            : '') +
          (metrics.clean === true
            ? ` blocking=${metrics.blockingFindings} floored=${metrics.flooredBlockers}`
            : '') +
          ` (${(ms / 1000).toFixed(0)}s)`,
      )
    } catch (e) {
      stalledEntry(entry, e)
    } finally {
      if (wt) {
        try {
          git(repo, ['worktree', 'remove', '--force', wt])
        } catch {
          rmSync(wt, { recursive: true, force: true })
        }
      }
      if (reportDir) rmSync(reportDir, { recursive: true, force: true })
    }
  }
  flush()
  console.log(`\nwrote ${out}`)
  printTable(results)
  return { tag: summary.tag, cli: summary.cli, results }
}

// Legacy table vocabulary over the one shared classifier in the scoring
// module: a hard stall (nonzero exit, missing report) or a clean-exit skip
// (code-review's skip paths — no diff, all files excluded) both mean the
// entry reviewed nothing; 'yes' vs 'skipped' distinguishes the two.
const HEALTH_BY_CLASS = { ran: 'no', stalled: 'yes', skipped: 'skipped' }
const health = (r) => HEALTH_BY_CLASS[healthClass(r)]

function printTable(results) {
  console.log('\nentry | findings | comments | nit% | gen-path | precision | recall | drop(od/rev) | blk(fl) | stalled')
  for (const r of results) {
    const m = r.metrics
    const stalled = health(r)
    const blk = m.clean === true ? `${m.blockingFindings}(${m.flooredBlockers})` : '-'
    console.log(
      `${r.name} | ${m.findings} | ${m.comments} | ${(m.nitShare * 100).toFixed(0)}% | ` +
        `${m.generatedPathComments} | ${m.precision?.toFixed(2) ?? '-'} | ` +
        `${m.recall?.toFixed(2) ?? '-'} | ${m.droppedOutsideDiff}/${m.droppedReverted} | ${blk} | ${stalled}`,
    )
  }
  const cleanRows = results.filter((r) => r.metrics.clean === true)
  if (cleanRows.length > 0) {
    // Stalled entries reviewed nothing — a stub report's zero-blocker
    // reading is a stall artifact, not silence evidence.
    const ran = cleanRows.filter((r) => health(r) === 'no')
    const silent = ran.filter((r) => r.metrics.blockingFindings === 0).length
    const gated = ran.filter((r) => r.metrics.blockingVerdict === true).length
    console.log(
      `clean rows: ${silent}/${ran.length} silent (0 blocking findings)` +
        (ran.length !== cleanRows.length
          ? ` - ${cleanRows.length - ran.length} stalled or skipped`
          : '') +
        `; ${gated} claimed a blocking verdict`,
    )
  }
}

const fmtValue = (v) =>
  Array.isArray(v) ? v.join(', ') : v === undefined || v === null ? 'missing' : String(v)

// basisNotice: null when the pair is comparable. Legacy pairs (neither
// carries a basis) compare; exactly one basis or any comparability-key
// mismatch refuses deltas.
export function basisNotice(a, b, names = { a: 'a', b: 'b' }) {
  if (!a && !b) return null
  if (!a || !b) return [`not comparable: basis missing in ${a ? names.b : names.a}`]
  const mm = basisMismatches(a, b)
  if (mm.length === 0) return null
  return mm.map(
    ({ key, a: av, b: bv }) =>
      `not comparable: ${key} differs (a=${fmtValue(av)}, b=${fmtValue(bv)})`,
  )
}

const rowHealth = (r) =>
  typeof r?.health === 'string' && r.health in HEALTH_BY_CLASS
    ? HEALTH_BY_CLASS[r.health]
    : health(r)

const signed = (d, digits) => `${d > 0 ? '+' : ''}${d.toFixed(digits)}`
const delta = (a, b, digits) =>
  typeof a === 'number' && typeof b === 'number' ? signed(b - a, digits) : '-'
const num = (v, digits) => (typeof v === 'number' ? v.toFixed(digits) : '-')

// compareLines: pure - returns output lines for the CLI to print.
export function compareLines(aFile, bFile, names) {
  const aRows = aFile.results ?? aFile.entries ?? []
  const bRows = bFile.results ?? bFile.entries ?? []
  const notice = basisNotice(aFile.basis, bFile.basis, names)
  if (notice) return notice
  const judgedMode = Boolean(aFile.basis && bFile.basis)
  const lines = [
    'entry | Δfindings | Δcomments | Δnit% | Δgen-path | Δprecision | Δrecall | Δblk | stalled' +
      (judgedMode ? ' | Δjudged% | Δreal | Δreview$ | Δjudge$ | Δ$/real' : ''),
  ]
  const byName = new Map(aRows.map((r) => [r.name, r]))
  for (const r of bRows) {
    const prev = byName.get(r.name)
    const stalled = rowHealth(r)
    const m0 = prev?.metrics
    const m1 = r.metrics
    if (!m0) {
      lines.push(`${r.name} | new entry`)
      continue
    }
    const d = (k) => (m1[k] - m0[k]).toFixed(2)
    const blkDelta =
      m1.blockingFindings !== undefined &&
      m0.blockingFindings !== undefined &&
      rowHealth(prev) === 'no' &&
      stalled === 'no'
        ? String(m1.blockingFindings - m0.blockingFindings)
        : '-'
    let line =
      `${r.name} | ${m1.findings - m0.findings} | ${m1.comments - m0.comments} | ` +
      `${d('nitShare')} | ${m1.generatedPathComments - m0.generatedPathComments} | ` +
      `${m1.precision !== undefined && m0.precision !== undefined ? d('precision') : '-'} | ` +
      `${m1.recall !== undefined && m0.recall !== undefined ? d('recall') : '-'} | ${blkDelta} | ${stalled}`
    if (judgedMode) {
      // A stalled or skipped row stores zeros and nulls, not observations.
      const both = rowHealth(prev) === 'no' && stalled === 'no'
      const judgedDelta = (k, digits) => (both ? delta(prev[k], r[k], digits) : '-')
      line +=
        ` | ${judgedDelta('precision', 2)}` +
        ` | ${judgedDelta('real', 0)}` +
        ` | ${judgedDelta('reviewSpendUsd', 4)}` +
        ` | ${judgedDelta('judgeSpendUsd', 4)}` +
        ` | ${judgedDelta('costPerRealFinding', 4)}`
    }
    lines.push(line)
  }
  if (judgedMode) {
    const ag0 = aggregateScoreboard(aRows)
    const ag1 = aggregateScoreboard(bRows)
    const aggRow = (label, g) =>
      `${label} | ${num(g.precision, 2)} | ${num(g.realFindingsPerPr, 2)} | ` +
      `${num(g.reviewSpendUsd, 4)} | ${num(g.judgeSpendUsd, 4)} | ` +
      `${num(g.costPerRealFinding, 4)} | ${g.ranEntries} | ${g.stalledEntries}`
    lines.push('aggregate | precision | real/PR | review $ | judge $ | $/real | ran | stalled')
    lines.push(aggRow('a', ag0))
    lines.push(aggRow('b', ag1))
    // Aggregates only cover completed entries, so a delta between different
    // completed sets would compare different PRs.
    const completed = (rows) =>
      JSON.stringify(rows.filter((r) => r.health === 'ran').map((r) => r.name).sort())
    if (completed(aRows) !== completed(bRows)) {
      lines.push('Δ | not comparable: completed entry sets differ')
    } else {
      lines.push(
        `Δ | ${delta(ag0.precision, ag1.precision, 2)} | ` +
          `${delta(ag0.realFindingsPerPr, ag1.realFindingsPerPr, 2)} | ` +
          `${delta(ag0.reviewSpendUsd, ag1.reviewSpendUsd, 4)} | ` +
          `${delta(ag0.judgeSpendUsd, ag1.judgeSpendUsd, 4)} | ` +
          `${delta(ag0.costPerRealFinding, ag1.costPerRealFinding, 4)} | - | -`,
      )
    }
  }
  return lines
}

function compare(aPath, bPath) {
  const a = JSON.parse(readFileSync(aPath, 'utf8'))
  const b = JSON.parse(readFileSync(bPath, 'utf8'))
  for (const line of compareLines(a, b, { a: aPath, b: bPath })) console.log(line)
}

const invokedAsScript =
  process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])
if (invokedAsScript) {
  const [cmd, ...rest] = process.argv.slice(2)
  const arg = (name, dflt) => {
    const i = rest.indexOf(`--${name}`)
    const v = i >= 0 ? rest[i + 1] : undefined
    return v !== undefined && !v.startsWith('--') ? v : dflt
  }
  if (cmd === 'run') {
    const corpus = arg('corpus')
    if (!corpus) {
      console.error('usage: run --corpus <file> [--tag t] [--cache dir]')
      process.exit(2)
    }
    await run(resolve(corpus), arg('tag'), arg('cache', join(tmpdir(), 'argus-eval-repos')))
  } else if (cmd === 'score') {
    const corpus = arg('corpus')
    if (!corpus) {
      console.error('usage: score --corpus <file> [--tag t] [--judge-model slug] [--cache dir]')
      process.exit(2)
    }
    await score(corpus, arg('tag'), arg('cache'), arg('judge-model'))
  } else if (cmd === 'compare') {
    const [a, b] = rest.filter((x) => !x.startsWith('--'))
    if (!a || !b) {
      console.error('usage: compare <runA.json> <runB.json>')
      process.exit(2)
    }
    compare(resolve(a), resolve(b))
  } else if (cmd === 'tally') {
    const [f] = rest.filter((x) => !x.startsWith('--'))
    if (!f) {
      console.error('usage: tally <run.json>  - markdown per-entry table')
      process.exit(2)
    }
    const runFile = JSON.parse(readFileSync(resolve(f), 'utf8'))
    const rows = runFile.results ?? []
    console.log('| entry | findings | comments | nit% | gen-path | stalled |')
    console.log('|---|---|---|---|---|---|')
    for (const r of rows) {
      const m = r.metrics ?? {}
      const stalled = health(r)
      console.log(
        `| ${r.name} | ${m.findings} | ${m.comments} | ` +
          `${Math.round((m.nitShare ?? 0) * 100)}% | ${m.generatedPathComments} | ${stalled} |`,
      )
    }
    // A run where every entry stalled or skipped reviewed nothing - that
    // is a dead lane, not a green week. Partial stays green on purpose.
    if (rows.length > 0 && rows.every((r) => health(r) !== 'no')) {
      console.error(`::error::all ${rows.length} corpus entries stalled or skipped`)
      process.exit(1)
    }
  } else {
    console.error('usage: review-eval.mjs run|score|compare|tally (see header)')
    process.exit(2)
  }
}
