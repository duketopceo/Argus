import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { loadConfig, type Config } from '../config.js'
import { defaultExec, type ExecFn } from '../detect.js'
import { primaryReviewModel } from '../review-model.js'
import { cmdCodeReview } from '../cli/code-review.js'
import { loadLocalDiff, type CodeReviewReport, type PreloadedLocalReview } from '../cli/review-shared.js'
import type { CliDeps, Ctx } from '../cli/shared.js'
import { PLAIN } from '../ui/style.js'
import { scrubbedExec, stripOpenRouterKey } from './subprocess.js'
import { resolveTrust } from '../trust.js'

export type ReceiptTarget =
  | { kind: 'commit'; parentSha: string; commitSha: string }
  | { kind: 'worktree'; headSha: string }
  | { kind: 'unborn' }

export type ReceiptResult =
  | {
      kind: 'success'
      verdict: 'pass' | 'needs_changes' | 'approve'
      findings: number
      calls: number
      costUsd: number
      elapsedMs: number
      partial: boolean
      model: string
    }
  | { kind: 'skipped'; reason: string }
  | {
      kind: 'failed'
      message: string
      cause?: string
      fix?: string
    }

export function hasReviewCoverage(
  report: Pick<CodeReviewReport, 'scope' | 'calls'>,
): boolean {
  const chunksReviewed = report.scope?.chunksReviewed
  return chunksReviewed !== undefined ? chunksReviewed > 0 : report.calls.length > 0
}

export interface ReceiptOptions {
  cwd: string
  env: NodeJS.ProcessEnv
  out: (line: string) => void
  err?: (line: string) => void
  apiKey: string
  config?: Config
  exec?: ExecFn
  createClient?: CliDeps['createClient']
  now?: () => number
}

export type ReceiptTargetSelection =
  | { kind: 'target'; target: ReceiptTarget; label: string; review: PreloadedLocalReview }
  | { kind: 'skip'; reason: string }
  | { kind: 'error'; message: string }

function receiptExcludeDirs(cwd: string, config: Config): string[] {
  return [
    resolve(cwd, config.cacheDir ?? '.argus-reviewer-cache'),
    resolve(cwd, config.reportDir ?? 'argus-reviewer-report'),
  ]
}

export async function selectReceiptTarget(
  cwd: string,
  exec: ExecFn = defaultExec,
  excludeDirs: string[] = [],
  omitSensitiveNewFiles = false,
): Promise<ReceiptTargetSelection> {
  const inside = await exec('git', ['-C', cwd, 'rev-parse', '--is-inside-work-tree'], 30_000)
  if (inside.code !== 0 || inside.stdout.trim() !== 'true') {
    return { kind: 'skip', reason: 'not a git repository - no local diff to review' }
  }
  const head = await exec('git', ['-C', cwd, 'rev-parse', '--verify', 'HEAD'], 30_000)
  if (head.code !== 0) {
    const unborn = await loadLocalDiff(cwd, undefined, exec, {
      excludeDirs,
      scope: { kind: 'unborn' },
      omitSensitiveNewFiles,
    })
    if ('error' in unborn) return { kind: 'error', message: unborn.error }
    if (unborn.files.length === 0) {
      return { kind: 'skip', reason: 'unborn repository has no files to review' }
    }
    return {
      kind: 'target',
      target: { kind: 'unborn' },
      label: 'unborn working tree',
      review: {
        result: unborn,
        baseLabel: 'unborn',
        detail: 'local diff is bound to the unborn working tree, not a pushed head',
      },
    }
  }
  const headSha = head.stdout.trim()
  const parents = await exec('git', ['-C', cwd, 'rev-list', '--parents', '-n', '1', 'HEAD'], 30_000)
  if (parents.code !== 0) {
    return { kind: 'error', message: `git rev-list failed: ${parents.stderr.trim().slice(0, 200)}` }
  }
  const tokens = parents.stdout.trim().split(/\s+/).filter((t) => t !== '')
  const parentSha = tokens.length > 1 ? tokens[1] : undefined
  if (parentSha !== undefined) {
    const commit = await loadLocalDiff(cwd, undefined, exec, {
      excludeDirs,
      scope: { kind: 'commit', parentSha, commitSha: headSha },
      omitSensitiveNewFiles,
    })
    if ('error' in commit) return { kind: 'error', message: commit.error }
    if (commit.files.length > 0) {
      return {
        kind: 'target',
        target: { kind: 'commit', parentSha, commitSha: headSha },
        label: `last commit ${headSha.slice(0, 8)}`,
        review: {
          result: commit,
          baseLabel: 'HEAD^',
          detail: 'local diff is bound to the last commit, not a pushed head',
        },
      }
    }
  }
  const worktree = await loadLocalDiff(cwd, 'HEAD', exec, { excludeDirs, omitSensitiveNewFiles })
  if ('error' in worktree) return { kind: 'error', message: worktree.error }
  if (worktree.files.length > 0) {
    return {
      kind: 'target',
      target: { kind: 'worktree', headSha },
      label: 'working tree changes',
      review: { result: worktree, baseLabel: 'HEAD' },
    }
  }
  return {
    kind: 'skip',
    reason:
      parentSha === undefined
        ? 'no parent commit and no working-tree changes'
        : 'last commit and working tree have no changes',
  }
}

function readReportText(path: string): Promise<string | undefined> {
  return readFile(path, 'utf8').catch(() => undefined)
}

export async function runReceipt(opts: ReceiptOptions): Promise<ReceiptResult> {
  const now = opts.now ?? Date.now
  const err = opts.err ?? opts.out
  let config: Config
  try {
    if (opts.config !== undefined) {
      config = opts.config
    } else {
      const trust = await resolveTrust({ env: opts.env, note: err })
      config = await loadConfig(opts.cwd, { note: err, trust: trust.trust })
    }
  } catch (e) {
    return { kind: 'failed', message: `receipt config failed: ${(e as Error).message}` }
  }
  const baseExec = opts.exec ?? defaultExec
  const exec = scrubbedExec(baseExec)
  const excludeDirs = receiptExcludeDirs(opts.cwd, config)
  const selected = await selectReceiptTarget(opts.cwd, exec, excludeDirs, true)
  if (selected.kind === 'error') {
    return { kind: 'failed', message: `receipt selection failed: ${selected.message}` }
  }
  if (selected.kind === 'skip') {
    opts.out(`receipt skipped: ${selected.reason}.`)
    return { kind: 'skipped', reason: selected.reason }
  }

  const model = primaryReviewModel(config, opts.env)
  opts.out(
    `Receipt target: ${selected.label} (${model}) - this is a billed review.`,
  )

  const reportDir = await mkdtemp(join(tmpdir(), 'argus-onboarding-receipt-'))
  const reportPath = join(reportDir, 'code-review.json')
  const envWithoutKey = stripOpenRouterKey(opts.env)
  const ctx: Ctx = {
    cwd: opts.cwd,
    env: envWithoutKey,
    out: opts.out,
    err,
    style: PLAIN,
    width: 80,
    json: false,
    debug: false,
    isTTY: false,
    rerun: 'argus-reviewer init',
  }
  const deps: CliDeps = {
    cwd: opts.cwd,
    env: envWithoutKey,
    out: opts.out,
    err,
    exec,
    ...(opts.createClient !== undefined ? { createClient: opts.createClient } : {}),
  }
  const started = now()
  let exitCode: number
  try {
    exitCode = await cmdCodeReview(
      ['--report-dir', reportDir],
      ctx,
      deps,
      { apiKey: opts.apiKey, preloadedLocalReview: selected.review },
    )
    const elapsedMs = Math.max(0, now() - started)
    if (exitCode !== 0) {
      opts.out(`receipt failed: code review exited ${exitCode}.`)
      return { kind: 'failed', message: `code review exited ${exitCode}` }
    }
    const raw = await readReportText(reportPath)
    if (raw === undefined) {
      opts.out('receipt failed: code review did not write a report.')
      return { kind: 'failed', message: 'code review did not write a report' }
    }
    let report: CodeReviewReport
    try {
      report = JSON.parse(raw) as CodeReviewReport
    } catch {
      opts.out('receipt failed: code review report is not valid JSON.')
      return { kind: 'failed', message: 'code review report is not valid JSON' }
    }
    if (report.skipped) {
      if (report.skipReason === 'budget-cap' && report.calls.length === 0) {
        const cause = report.summary
        const fix = 'raise the period budget cap in config or wait for the cap period to reset'
        opts.out('receipt not produced: review stopped before any model call.')
        opts.out(`Cause: ${cause}`)
        opts.out(`Fix: ${fix}`)
        return { kind: 'failed', message: 'receipt not produced', cause, fix }
      }
      opts.out(`receipt skipped: ${report.summary}`)
      return { kind: 'skipped', reason: report.summary }
    }
    const calls = report.calls.length
    if (report.budgetExceeded && !hasReviewCoverage(report)) {
      const cause = 'the local review budget stopped the run before any code chunk was reviewed'
      const fix = 'raise the local code-review budget or wait for period caps to reset'
      opts.out('receipt not produced: review stopped before any code chunk was reviewed.')
      opts.out(`Cause: ${cause}`)
      opts.out(`Fix: ${fix}`)
      return { kind: 'failed', message: 'receipt not produced', cause, fix }
    }
    const findings = report.findings.length
    opts.out(`Receipt verdict: ${report.verdict}`)
    opts.out(`Findings: ${findings}`)
    opts.out(`Cost: $${report.visionCostUsd.toFixed(6)}`)
    opts.out(`Latency: ${elapsedMs} ms (goal: under 60000 ms)`)
    if (report.budgetExceeded) {
      opts.out(
        `partial coverage: local budget exceeded after ${calls} call(s); findings cover reviewed chunks only.`,
      )
    }
    return {
      kind: 'success',
      verdict: report.verdict,
      findings,
      calls,
      costUsd: report.visionCostUsd,
      elapsedMs,
      partial: report.budgetExceeded,
      model: report.model,
    }
  } finally {
    await rm(reportDir, { recursive: true, force: true })
  }
}
