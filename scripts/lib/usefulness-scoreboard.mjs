// Pure usefulness-scoreboard scoring and basis logic.
//
// No I/O: review-eval.mjs score gathers reports, diffs, and judge verdicts,
// then hands them here. Compare uses basisMismatches to refuse deltas across
// non-comparable runs.

export const REAL_MIN_SCORE = 3

// Keys that change what the numbers mean. Provenance-only fields (date,
// argusVersion, corpora path, reviewModels) never block comparison.
export const COMPARABILITY_KEYS = ['judgeModel', 'rubricVersion', 'entries', 'realMinScore']

export function healthClass(r) {
  if (r?.stalled === true || (r.exitCode !== undefined && r.exitCode !== 0)) return 'stalled'
  return r?.metrics?.skipped ? 'skipped' : 'ran'
}

export function judgedFindingRecord(finding, verdict, ptype) {
  const score = typeof verdict?.score === 'number' ? verdict.score : null
  return {
    file: finding.file,
    line: finding.line ?? null,
    severity: finding.severity ?? null,
    category: finding.category ?? null,
    pathType: ptype,
    score,
    tags: verdict?.tags ?? [],
    real: score !== null && score >= REAL_MIN_SCORE,
    reason: verdict?.reason ?? '',
  }
}

export function entryRecord({
  name,
  health,
  metrics,
  visionCostUsd,
  costUnknown,
  judged = [],
  judgeSpendUsd,
}) {
  const findings = health === 'ran' ? judged : []
  const real = findings.filter((f) => f.real).length
  const reviewSpendUsd =
    health === 'ran' && costUnknown !== true && typeof visionCostUsd === 'number'
      ? visionCostUsd
      : null
  const judgeSpend = health === 'ran' && typeof judgeSpendUsd === 'number' ? judgeSpendUsd : null
  const costPerRealFinding =
    real > 0 && reviewSpendUsd !== null && judgeSpend !== null
      ? (reviewSpendUsd + judgeSpend) / real
      : null
  return {
    name,
    health,
    metrics: metrics ?? null,
    judged: findings.length,
    real,
    precision: findings.length ? real / findings.length : null,
    reviewSpendUsd,
    judgeSpendUsd: judgeSpend,
    costPerRealFinding,
    findings,
  }
}

const bucketize = (findings, keyOf) => {
  const out = {}
  for (const f of findings) {
    for (const key of keyOf(f)) {
      if (key === null || key === undefined) continue
      out[key] ??= { judged: 0, real: 0 }
      out[key].judged++
      if (f.real) out[key].real++
    }
  }
  for (const b of Object.values(out)) b.precision = b.judged ? b.real / b.judged : null
  return out
}

export function aggregateScoreboard(entries) {
  const ran = entries.filter((e) => e.health === 'ran')
  const findings = ran.flatMap((e) => e.findings ?? [])
  const real = findings.filter((f) => f.real).length
  const sumKnown = (pick) => {
    const vals = ran.map(pick)
    return vals.some((v) => v === null || v === undefined)
      ? null
      : vals.reduce((s, v) => s + v, 0)
  }
  const reviewSpendUsd = sumKnown((e) => e.reviewSpendUsd)
  const judgeSpendUsd = sumKnown((e) => e.judgeSpendUsd)
  const unknownSpendEntries = ran
    .filter((e) => e.reviewSpendUsd === null || e.judgeSpendUsd === null)
    .map((e) => e.name)
  return {
    judged: findings.length,
    real,
    precision: findings.length ? real / findings.length : null,
    realFindingsPerPr: ran.length ? real / ran.length : null,
    bySeverity: bucketize(findings, (f) => [f.severity ?? 'unknown']),
    byCategory: bucketize(findings, (f) => [f.category ?? 'unknown']),
    byPathType: bucketize(findings, (f) => [f.pathType ?? 'unknown']),
    byTag: bucketize(findings, (f) => f.tags ?? []),
    reviewSpendUsd,
    judgeSpendUsd,
    costPerRealFinding:
      real > 0 && reviewSpendUsd !== null && judgeSpendUsd !== null
        ? (reviewSpendUsd + judgeSpendUsd) / real
        : null,
    unknownSpendEntries,
    ranEntries: ran.length,
    stalledEntries: entries.filter((e) => e.health === 'stalled').length,
    skippedEntries: entries.filter((e) => e.health === 'skipped').length,
    zeroFindingEntries: ran.filter((e) => (e.findings ?? []).length === 0).length,
  }
}

export function buildBasis({
  corpora,
  entries,
  judgeModel,
  rubricVersion,
  argusVersion,
  reviewModels,
  realMinScore = REAL_MIN_SCORE,
  date,
}) {
  return {
    corpora,
    entries: [...entries].sort(),
    judgeModel,
    rubricVersion,
    argusVersion,
    reviewModels: [...new Set(reviewModels ?? [])].sort(),
    realMinScore,
    date,
  }
}

const sameValue = (a, b) =>
  Array.isArray(a) || Array.isArray(b)
    ? JSON.stringify(a) === JSON.stringify(b)
    : Object.is(a, b)

export function basisMismatches(a, b) {
  const out = []
  for (const key of COMPARABILITY_KEYS) {
    const av = a?.[key]
    const bv = b?.[key]
    if (!sameValue(av, bv)) out.push({ key, a: av, b: bv })
  }
  return out
}
