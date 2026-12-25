import { describe, expect, it } from 'vitest'

import {
  REVIEW_CAUSE_COPY,
  REVIEW_DID_NOT_RUN_CAUSES,
  REVIEW_FINDINGS_CONTEXT,
  REVIEW_HEALTH_CONTEXT,
  REVIEW_HEALTH_DESCRIPTION_MAX,
  causeFromErrorCode,
  classifyReviewHealth,
  normalizeReviewOutcomeRecord,
  type ReviewHealthInput,
} from '../../src/report/health.js'
import { ERROR_CODES } from '../../src/ui/errors.js'

const HEAD = 'a'.repeat(40)
const OTHER = 'b'.repeat(40)

const base: ReviewHealthInput = {
  prContext: true,
  disabled: false,
  hasKey: true,
  reportPresent: true,
  reportFresh: true,
  hasReviewableLanes: true,
  eventHeadSha: HEAD,
  liveHeadSha: HEAD,
  reviewedHeadSha: HEAD,
  reportHeadSha: HEAD,
  outcome: { outcome: 'clean' },
  verdict: 'pass',
}

const run = (patch: Partial<ReviewHealthInput>) => classifyReviewHealth({ ...base, ...patch })

describe('review health classifier (KTD1)', () => {
  it('exposes stable status context names', () => {
    expect(REVIEW_FINDINGS_CONTEXT).toBe('argus-reviewer')
    expect(REVIEW_HEALTH_CONTEXT).toBe('argus-reviewer/health')
  })

  it('classifies a clean completed review', () => {
    const r = run({})
    expect(r).toMatchObject({
      outcome: 'clean',
      state: 'success',
      findingsAllowed: true,
      targetSha: HEAD,
    })
    expect(r.description).toBe('● passed · clean review')
  })

  it('classifies a findings completed review as healthy', () => {
    const r = run({ outcome: { outcome: 'findings' }, verdict: 'needs_changes' })
    expect(r).toMatchObject({
      outcome: 'findings',
      state: 'success',
      findingsAllowed: true,
      targetSha: HEAD,
    })
    expect(r.description).toBe('● passed · findings reported')
  })

  it('supports legacy completed reports without a structured outcome', () => {
    expect(run({ outcome: undefined, legacyCompleted: true, verdict: 'pass' }).outcome).toBe('clean')
    expect(run({ outcome: undefined, legacyCompleted: true, verdict: 'needs_changes' }).outcome).toBe('findings')
  })

  it('classifies disabled as skipped-by-design on the agreed head', () => {
    const r = run({ disabled: true, hasKey: false, reportPresent: false })
    expect(r).toMatchObject({
      outcome: 'skipped-by-design',
      reason: 'disabled',
      state: 'success',
      findingsAllowed: false,
      targetSha: HEAD,
    })
    expect(r.description).toBe('– skipped by design · disabled')
  })

  it('fails a disabled run whose head moved on the live head', () => {
    const r = run({ disabled: true, liveHeadSha: OTHER })
    expect(r).toMatchObject({
      outcome: 'did-not-run',
      cause: 'head moved',
      state: 'failure',
      findingsAllowed: false,
      targetSha: OTHER,
    })
  })

  it('classifies an empty diff as skipped-by-design only when bound to the live head', () => {
    const r = run({ outcome: { outcome: 'skipped-by-design', reason: 'empty diff' } })
    expect(r).toMatchObject({
      outcome: 'skipped-by-design',
      reason: 'empty diff',
      state: 'success',
      findingsAllowed: false,
    })
    expect(r.description).toBe('– skipped by design · empty diff')
    expect(run({
      outcome: { outcome: 'skipped-by-design', reason: 'empty diff' },
      reviewedHeadSha: undefined,
    }).cause).toBe('stale or missing report')
    expect(run({
      outcome: { outcome: 'skipped-by-design', reason: 'empty diff' },
      reportHeadSha: undefined,
    }).cause).toBe('stale or missing report')
    expect(run({
      outcome: { outcome: 'skipped-by-design', reason: 'empty diff' },
      reviewedHeadSha: OTHER,
    }).cause).toBe('head moved')
  })

  it('never turns a report claiming disabled into a green skip', () => {
    const r = run({ outcome: { outcome: 'skipped-by-design', reason: 'disabled' } })
    expect(r.outcome).toBe('did-not-run')
    expect(r.cause).toBe('runtime error')
    expect(r.state).toBe('failure')
  })

  it('missing key wins over report freshness and always fails closed', () => {
    const r = run({
      hasKey: false,
      reportPresent: false,
      reportFresh: false,
      liveHeadSha: OTHER,
    })
    expect(r).toMatchObject({
      outcome: 'did-not-run',
      cause: 'missing key',
      state: 'failure',
      findingsAllowed: false,
    })
    expect(r.description).toContain('◌ did not run · missing key · set OPENROUTER_API_KEY')
  })

  it('missing key keeps the event head when no live head is known', () => {
    const r = run({ hasKey: false, liveHeadSha: undefined })
    expect(r.cause).toBe('missing key')
    expect(r.targetSha).toBe(HEAD)
  })

  it('classifies no PR context as a failure, never green', () => {
    const r = run({ prContext: false, eventHeadSha: undefined, liveHeadSha: undefined })
    expect(r.outcome).toBe('did-not-run')
    expect(r.cause).toBe('runtime error')
    expect(r.state).toBe('failure')
    expect(r.targetSha).toBeUndefined()
  })

  it('binds a moved live head failure to the live head', () => {
    const r = run({ liveHeadSha: OTHER })
    expect(r).toMatchObject({
      outcome: 'did-not-run',
      cause: 'head moved',
      state: 'failure',
      findingsAllowed: false,
      targetSha: OTHER,
    })
    expect(r.description).toContain('◌ did not run · head moved · re-run on the new head')
  })

  it('classifies a report from an older reviewed SHA as head moved', () => {
    const r = run({ reviewedHeadSha: OTHER })
    expect(r.cause).toBe('head moved')
    expect(r.targetSha).toBe(HEAD)
  })

  it('classifies a report bound to an older report SHA as head moved', () => {
    const r = run({ reportHeadSha: OTHER })
    expect(r.cause).toBe('head moved')
  })

  it('classifies a missing report as stale or missing report', () => {
    const r = run({ reportPresent: false })
    expect(r.cause).toBe('stale or missing report')
    expect(r.state).toBe('failure')
    expect(r.description).toContain('stale or missing report · re-run the workflow')
  })

  it('classifies a stale report as stale or missing report', () => {
    const r = run({ reportFresh: false })
    expect(r.cause).toBe('stale or missing report')
    expect(r.state).toBe('failure')
  })

  it('requires reviewed and report heads for a completed review', () => {
    expect(run({ reviewedHeadSha: undefined }).cause).toBe('stale or missing report')
    expect(run({ reportHeadSha: undefined }).cause).toBe('stale or missing report')
  })

  it('classifies policy-excluded and zero-lane runs as no reviewable lanes', () => {
    const r = run({ outcome: undefined, legacyCompleted: false, hasReviewableLanes: false })
    expect(r).toMatchObject({
      outcome: 'did-not-run',
      cause: 'no reviewable lanes',
      state: 'failure',
      findingsAllowed: false,
    })
    expect(r.description).toContain('◌ did not run · no reviewable lanes · adjust review.exclude or lanes')
  })

  it('falls back to runtime error for an unclassified fresh report', () => {
    const r = run({ outcome: undefined, legacyCompleted: false })
    expect(r.outcome).toBe('did-not-run')
    expect(r.cause).toBe('runtime error')
    expect(r.state).toBe('failure')
    expect(r.findingsAllowed).toBe(false)
  })

  it('keeps a structured did-not-run cause before no-reviewable-lanes', () => {
    const r = run({
      outcome: { outcome: 'did-not-run', cause: 'auth rejected' },
      hasReviewableLanes: false,
    })
    expect(r.cause).toBe('auth rejected')
  })

  it('every closed did-not-run cause has a failing description under 140 characters', () => {
    for (const cause of REVIEW_DID_NOT_RUN_CAUSES) {
      const r = run({ outcome: { outcome: 'did-not-run', cause } })
      expect(r.outcome).toBe('did-not-run')
      expect(r.state).toBe('failure')
      expect(r.findingsAllowed).toBe(false)
      expect(r.description).toContain('◌ did not run')
      expect(r.description).toContain(REVIEW_CAUSE_COPY[cause].label)
      expect(r.description).toContain(REVIEW_CAUSE_COPY[cause].hint)
      expect(r.description.length).toBeLessThanOrEqual(REVIEW_HEALTH_DESCRIPTION_MAX)
    }
  })

  it('all outcome descriptions fit the commit-status limit', () => {
    const descriptions = [
      run({}).description,
      run({ outcome: { outcome: 'findings' } }).description,
      run({ disabled: true }).description,
      run({ outcome: { outcome: 'skipped-by-design', reason: 'empty diff' } }).description,
      ...REVIEW_DID_NOT_RUN_CAUSES.map(
        (cause) => run({ outcome: { outcome: 'did-not-run', cause } }).description,
      ),
    ]
    for (const description of descriptions) {
      expect(description.length).toBeLessThanOrEqual(REVIEW_HEALTH_DESCRIPTION_MAX)
    }
  })

  it('findings status is allowed only for clean and findings outcomes', () => {
    const results = [
      run({}),
      run({ outcome: { outcome: 'findings' } }),
      run({ disabled: true }),
      run({ outcome: { outcome: 'skipped-by-design', reason: 'empty diff' } }),
      run({ outcome: { outcome: 'did-not-run', cause: 'runtime error' } }),
      run({ reportPresent: false }),
      run({ outcome: undefined, legacyCompleted: false, hasReviewableLanes: false }),
    ]
    for (const result of results) {
      expect(result.findingsAllowed).toBe(result.outcome === 'clean' || result.outcome === 'findings')
    }
  })

  it('rejects malformed structured outcomes', () => {
    expect(normalizeReviewOutcomeRecord({ outcome: 'did-not-run' })).toBeUndefined()
    expect(normalizeReviewOutcomeRecord({ outcome: 'skipped-by-design', reason: 'whatever' })).toBeUndefined()
    expect(normalizeReviewOutcomeRecord({ outcome: 'nope' })).toBeUndefined()
    expect(normalizeReviewOutcomeRecord('did-not-run')).toBeUndefined()
    expect(normalizeReviewOutcomeRecord({ outcome: 'did-not-run', cause: 'not a cause' })).toBeUndefined()
  })

  it('maps every CLI error code to the closed cause set', () => {
    const expected: Record<string, string> = {
      OPENROUTER_KEY_MISSING: 'missing key',
      OPENROUTER_KEY_REJECTED: 'auth rejected',
      OPENROUTER_OUT_OF_CREDIT: 'quota or rate limit',
      OPENROUTER_RATE_LIMITED: 'quota or rate limit',
      PROVIDER_UNAVAILABLE: 'model unavailable',
      CONFIG_INVALID: 'runtime error',
      MANIFEST_UNREADABLE: 'runtime error',
      A0_UNREACHABLE: 'runtime error',
      USAGE: 'runtime error',
      COMMAND_FAILED: 'runtime error',
      INTERNAL: 'runtime error',
    }
    for (const code of ERROR_CODES) {
      expect(causeFromErrorCode(code)).toBe(expected[code])
    }
    expect(causeFromErrorCode(undefined)).toBe('runtime error')
  })
})
