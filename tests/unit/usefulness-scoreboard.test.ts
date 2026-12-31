import { describe, expect, it } from 'vitest'

import {
  REAL_MIN_SCORE,
  aggregateScoreboard,
  basisMismatches,
  buildBasis,
  entryRecord,
  healthClass,
  judgedFindingRecord,
} from '../../scripts/lib/usefulness-scoreboard.mjs'

const finding = (over = {}) => ({
  file: 'src/a.ts',
  line: 10,
  severity: 'bug',
  category: 'correctness',
  ...over,
})

const record = (over = {}) => ({
  file: 'src/a.ts',
  line: 10,
  severity: 'bug',
  category: 'correctness',
  pathType: 'src',
  score: 4,
  tags: ['real'],
  real: true,
  reason: 'ok',
  ...over,
})

const ranRecord = (over = {}) =>
  entryRecord({
    name: 'e1',
    health: 'ran',
    metrics: { findings: 2 },
    visionCostUsd: 0.5,
    costUnknown: false,
    judged: [record(), record({ score: 2, real: false, tags: ['vague'] })],
    judgeSpendUsd: 0.1,
    ...over,
  })

describe('healthClass', () => {
  it('classifies stalled, skipped, and ran results', () => {
    expect(healthClass({ stalled: true, exitCode: 2 })).toBe('stalled')
    expect(healthClass({ stalled: false, exitCode: 1 })).toBe('stalled')
    expect(healthClass({ stalled: false, exitCode: 0, metrics: { skipped: true } })).toBe('skipped')
    expect(healthClass({ stalled: false, exitCode: 0, metrics: {} })).toBe('ran')
  })
})

describe('judgedFindingRecord', () => {
  it('keeps the finding attributes, path type, verdict, and real flag', () => {
    const r = judgedFindingRecord(finding({ rule: 'missing-test' }), { score: 3, tags: ['real'], reason: 'r' }, 'test')
    expect(r).toEqual({
      file: 'src/a.ts',
      line: 10,
      severity: 'bug',
      category: 'correctness',
      pathType: 'test',
      score: 3,
      tags: ['real'],
      real: true,
      reason: 'r',
    })
  })

  it('cutoff is score 3: 3 is real, 2 is not', () => {
    expect(judgedFindingRecord(finding(), { score: 3, tags: [], reason: '' }, 'src').real).toBe(true)
    expect(judgedFindingRecord(finding(), { score: 2, tags: [], reason: '' }, 'src').real).toBe(false)
    expect(REAL_MIN_SCORE).toBe(3)
  })
})

describe('entryRecord', () => {
  it('computes judged precision, spends, and cost per real finding', () => {
    const e = ranRecord()
    expect(e.judged).toBe(2)
    expect(e.real).toBe(1)
    expect(e.precision).toBeCloseTo(0.5)
    expect(e.reviewSpendUsd).toBe(0.5)
    expect(e.judgeSpendUsd).toBe(0.1)
    expect(e.costPerRealFinding).toBeCloseTo(0.6)
    expect(e.findings).toHaveLength(2)
  })

  it('zero-finding ran entry has null precision (AE1)', () => {
    const e = entryRecord({
      name: 'empty',
      health: 'ran',
      metrics: { findings: 0 },
      visionCostUsd: 0.2,
      costUnknown: false,
      judged: [],
      judgeSpendUsd: 0,
    })
    expect(e.precision).toBeNull()
    expect(e.judged).toBe(0)
    expect(e.real).toBe(0)
    expect(e.costPerRealFinding).toBeNull()
    expect(e.reviewSpendUsd).toBe(0.2)
  })

  it('unknown review cost nulls review spend and cost per real finding', () => {
    const e = ranRecord({ costUnknown: true })
    expect(e.reviewSpendUsd).toBeNull()
    expect(e.costPerRealFinding).toBeNull()
  })

  it('unknown judge cost nulls judge spend and cost per real finding', () => {
    const e = ranRecord({ judgeSpendUsd: null })
    expect(e.judgeSpendUsd).toBeNull()
    expect(e.costPerRealFinding).toBeNull()
  })
})

describe('aggregateScoreboard', () => {
  const entries = [
    ranRecord({
      name: 'a',
      judged: [
        record({ severity: 'bug', category: 'correctness', pathType: 'src', tags: ['real', 'good_fix'] }),
        record({ severity: 'nit', category: 'style', pathType: 'docs', tags: ['vague'], real: false, score: 2 }),
      ],
      visionCostUsd: 1,
      judgeSpendUsd: 0.5,
    }),
    ranRecord({
      name: 'b',
      judged: [
        record({ severity: 'bug', category: 'correctness', pathType: 'src', tags: ['real'] }),
        record({ severity: 'bug', category: 'security', pathType: 'src', tags: ['security_real'], real: false, score: 1 }),
      ],
      visionCostUsd: 0.5,
      judgeSpendUsd: 0.5,
    }),
    entryRecord({
      name: 'empty',
      health: 'ran',
      metrics: { findings: 0 },
      visionCostUsd: 0.25,
      costUnknown: false,
      judged: [],
      judgeSpendUsd: 0,
    }),
    entryRecord({ name: 'stall', health: 'stalled', metrics: {}, judged: [] }),
    entryRecord({ name: 'skip', health: 'skipped', metrics: {}, judged: [] }),
  ]
  const agg = aggregateScoreboard(entries)

  it('computes overall judged precision from ran entries only (AE1)', () => {
    // 4 judged across a and b; empty contributes none; 2 real.
    expect(agg.judged).toBe(4)
    expect(agg.real).toBe(2)
    expect(agg.precision).toBeCloseTo(0.5)
  })

  it('real findings per PR divides by all ran entries including zero-finding ones', () => {
    expect(agg.realFindingsPerPr).toBeCloseTo(2 / 3)
  })

  it('breakdowns by severity, category, path type, and tag', () => {
    expect(agg.bySeverity.bug).toEqual({ judged: 3, real: 2, precision: 2 / 3 })
    expect(agg.bySeverity.nit).toEqual({ judged: 1, real: 0, precision: 0 })
    expect(agg.byCategory.correctness).toEqual({ judged: 2, real: 2, precision: 1 })
    expect(agg.byCategory.security).toEqual({ judged: 1, real: 0, precision: 0 })
    expect(agg.byCategory.style).toEqual({ judged: 1, real: 0, precision: 0 })
    expect(agg.byPathType.src).toEqual({ judged: 3, real: 2, precision: 2 / 3 })
    expect(agg.byPathType.docs).toEqual({ judged: 1, real: 0, precision: 0 })
  })

  it('a multi-tag finding counts in each tag bucket', () => {
    expect(agg.byTag.real).toEqual({ judged: 2, real: 2, precision: 1 })
    expect(agg.byTag.good_fix).toEqual({ judged: 1, real: 1, precision: 1 })
    expect(agg.byTag.vague).toEqual({ judged: 1, real: 0, precision: 0 })
    expect(agg.byTag.security_real).toEqual({ judged: 1, real: 0, precision: 0 })
  })

  it('counts a repeated tag once per finding', () => {
    const dup = aggregateScoreboard([
      ranRecord({ judged: [record({ tags: ['real', 'real'] })] }),
    ])
    expect(dup.byTag.real).toEqual({ judged: 1, real: 1, precision: 1 })
  })

  it('reports spends, cost per real finding, and counts', () => {
    expect(agg.reviewSpendUsd).toBeCloseTo(1.75)
    expect(agg.judgeSpendUsd).toBeCloseTo(1.0)
    expect(agg.costPerRealFinding).toBeCloseTo(2.75 / 2)
    expect(agg.unknownSpendEntries).toEqual([])
    expect(agg.ranEntries).toBe(3)
    expect(agg.stalledEntries).toBe(1)
    expect(agg.skippedEntries).toBe(1)
    expect(agg.zeroFindingEntries).toBe(1)
  })

  it('unknown spend on any ran entry flags it and nulls the aggregate spend and cost per real', () => {
    const agg2 = aggregateScoreboard([
      ranRecord({ name: 'a' }),
      ranRecord({ name: 'b', costUnknown: true }),
    ])
    expect(agg2.unknownSpendEntries).toEqual(['b'])
    expect(agg2.reviewSpendUsd).toBeNull()
    expect(agg2.costPerRealFinding).toBeNull()
  })

  it('zero real findings nulls cost per real finding', () => {
    const agg3 = aggregateScoreboard([
      ranRecord({ judged: [record({ real: false, score: 1 })], judgeSpendUsd: 0.1 }),
    ])
    expect(agg3.costPerRealFinding).toBeNull()
  })
})

describe('basis', () => {
  const basis = buildBasis({
    corpora: 'scripts/eval-corpus.aacr.json',
    entries: ['b', 'a'],
    judgeModel: 'anthropic/claude-opus-5.6',
    rubricVersion: 'abc123',
    argusVersion: 'deadbeef',
    reviewModels: ['m2', 'm1', 'm2'],
    date: '2026-12-28T00:00:00.000Z',
  })

  it('sorts entries and dedupes/sorts review models, and records the cutoff', () => {
    expect(basis.entries).toEqual(['a', 'b'])
    expect(basis.reviewModels).toEqual(['m1', 'm2'])
    expect(basis.realMinScore).toBe(3)
    expect(basis.rubricVersion).toBe('abc123')
  })

  it('compares judge model, rubric version, entry list, and cutoff', () => {
    const other = { ...basis, judgeModel: 'other', rubricVersion: 'zzz', entries: ['a'], realMinScore: 4 }
    expect(basisMismatches(basis, other)).toEqual([
      { key: 'judgeModel', a: 'anthropic/claude-opus-5.6', b: 'other' },
      { key: 'rubricVersion', a: 'abc123', b: 'zzz' },
      { key: 'entries', a: ['a', 'b'], b: ['a'] },
      { key: 'realMinScore', a: 3, b: 4 },
    ])
  })

  it('date-only and Argus-version-only differences report no mismatch', () => {
    expect(basisMismatches(basis, { ...basis, date: 'later', argusVersion: 'other' })).toEqual([])
  })

  it('corpus path or review-model differences alone report no mismatch', () => {
    expect(
      basisMismatches(basis, { ...basis, corpora: 'other.json', reviewModels: ['m9'] }),
    ).toEqual([])
  })
})

describe('aggregateScoreboard bucket keys from model output', () => {
  it('counts prototype-named tags and categories', () => {
    const names = ['constructor', 'toString', '__proto__']
    const agg = aggregateScoreboard([
      entryRecord({
        name: 'e1',
        health: 'ran',
        metrics: {},
        visionCostUsd: 0.1,
        judged: names.map((n) => record({ tags: [n], category: n })),
        judgeSpendUsd: 0.01,
      }),
    ])
    const saved = JSON.parse(JSON.stringify(agg))
    for (const buckets of [saved.byTag, saved.byCategory]) {
      expect(Object.keys(buckets).sort()).toEqual([...names].sort())
      for (const n of names) {
        expect(Object.getOwnPropertyDescriptor(buckets, n)?.value).toEqual({ judged: 1, real: 1, precision: 1 })
      }
    }
  })
})
