import { describe, expect, it } from 'vitest'

import {
  hashProtocol,
  parseReviewPolicy,
  resolveEffectiveProtocol,
  stampReviewProtocol,
  type ReviewProtocol,
} from '../../src/review/protocol.js'

const CONFIG = {
  profiles: ['perf'] as const,
  langPacks: true,
  instructions: [{ glob: 'src/**', rule: 'config rule' }],
}

describe('parseReviewPolicy', () => {
  it('parses metadata, rules, and rubric from the constrained format', () => {
    const policy = parseReviewPolicy(
      [
        '# Review policy',
        '',
        'profiles: security, perf',
        'lang-packs: false',
        '',
        '## Rules',
        '- `db/**`: Check migration reversibility.',
        '- src/ui/**: Ensure keyboard accessibility.',
        '',
        '## Rubric',
        'Prefer explicit error handling.',
        'Call out swallowed exceptions.',
        '',
      ].join('\n'),
    )
    expect(policy).toEqual({
      profiles: ['security', 'perf'],
      langPacks: false,
      instructions: [
        { glob: 'db/**', rule: 'Check migration reversibility.' },
        { glob: 'src/ui/**', rule: 'Ensure keyboard accessibility.' },
      ],
      rubric: 'Prefer explicit error handling.\nCall out swallowed exceptions.',
    })
  })

  it('treats an explicit empty sections as overrides and ignores HTML comments', () => {
    const policy = parseReviewPolicy(
      [
        'profiles:',
        '## Rules',
        '<!-- - `src/**`: commented rule -->',
        '## Rubric',
        '<!-- hide me -->',
      ].join('\n'),
    )
    expect(policy).toEqual({ profiles: [], instructions: [] })
  })

  it('rejects unknown profiles, bad booleans, malformed rules, and unknown sections', () => {
    expect(() => parseReviewPolicy('profiles: security, unknown')).toThrow(/unknown review profile/)
    expect(() => parseReviewPolicy('lang-packs: maybe')).toThrow(/must be true or false/)
    expect(() => parseReviewPolicy('## Rules\nnot a bullet')).toThrow(/must be a "- <glob>: <rule>" bullet/)
    expect(() => parseReviewPolicy('## Rules\n- `src/**` missing colon')).toThrow(/bullet/)
    expect(() => parseReviewPolicy('## Rules\n- `src/**: unmatched tick')).toThrow(/bullet/)
    expect(() => parseReviewPolicy('## Rules\n- src/**`: unmatched tick')).toThrow(/bullet/)
    expect(() => parseReviewPolicy('## Rules\n# silently dropped heading')).toThrow(
      /unsupported heading in Rules section/,
    )
    expect(() => parseReviewPolicy('## Rulez\n- `src/**`: typo')).toThrow(/unsupported section/)
    expect(() => parseReviewPolicy('profile: security')).toThrow(/unsupported metadata/)
    expect(() => parseReviewPolicy('## Rubric\n' + 'x'.repeat(20_001))).toThrow(/rubric exceeds/)
  })
})

describe('resolveEffectiveProtocol', () => {
  it('layers config, base policy, then operator env overrides', () => {
    const base = parseReviewPolicy(
      [
        'profiles: security',
        'lang-packs: false',
        '## Rules',
        '- `db/**`: base rule',
        '## Rubric',
        'base rubric',
      ].join('\n'),
    )
    const fromBase = resolveEffectiveProtocol(CONFIG, base, {})
    expect(fromBase.profiles).toEqual(['security'])
    expect(fromBase.langPacks).toBe(false)
    expect(fromBase.instructions).toEqual([{ glob: 'db/**', rule: 'base rule' }])
    expect(fromBase.rubric).toBe('base rubric')

    const overridden = resolveEffectiveProtocol(CONFIG, base, {
      ARGUS_REVIEW_PROFILES: 'perf, debloat, bogus',
      ARGUS_REVIEW_LANG_PACKS: '1',
      ARGUS_REVIEW_INSTRUCTIONS: '[{"glob":"**","rule":"env rule"}]',
    })
    expect(overridden.profiles).toEqual(['perf', 'debloat'])
    expect(overridden.langPacks).toBe(true)
    expect(overridden.instructions).toEqual([{ glob: '**', rule: 'env rule' }])
  })

  it('falls back to config when base fields are absent and warns on invalid env JSON', () => {
    const warnings: string[] = []
    const protocol = resolveEffectiveProtocol(
      CONFIG,
      {},
      { ARGUS_REVIEW_INSTRUCTIONS: '{bad' },
      (line) => warnings.push(line),
    )
    expect(protocol.profiles).toEqual(['perf'])
    expect(protocol.langPacks).toBe(true)
    expect(protocol.instructions).toEqual(CONFIG.instructions)
    expect(warnings.join('\n')).toContain('ARGUS_REVIEW_INSTRUCTIONS')
  })
})

describe('hashProtocol', () => {
  const baseline: ReviewProtocol = {
    schemaVersion: 1,
    profiles: ['security'],
    langPacks: true,
    instructions: [{ glob: 'db/**', rule: 'Reversible migrations.' }],
    rubric: 'Be terse.',
  }

  it('is stable across parsed formatting changes and sensitive to policy changes', () => {
    const formatted = parseReviewPolicy(
      [
        'profiles: security',
        'lang-packs: true',
        '## Rules',
        '- `db/**`: Reversible migrations.',
        '## Rubric',
        '',
        'Be terse.',
        '',
      ].join('\n'),
    )
    const fromParsed = resolveEffectiveProtocol(
      { profiles: [], langPacks: false, instructions: [] },
      formatted,
      {},
    )
    expect(hashProtocol(fromParsed)).toBe(hashProtocol(baseline))
    expect(hashProtocol({ ...baseline, profiles: ['security', 'perf'] })).not.toBe(
      hashProtocol(baseline),
    )
    expect(hashProtocol({ ...baseline, langPacks: false })).not.toBe(hashProtocol(baseline))
    expect(hashProtocol({ ...baseline, rubric: 'Be verbose.' })).not.toBe(hashProtocol(baseline))
    expect(hashProtocol(baseline)).toMatch(/^[0-9a-f]{64}$/)
  })

  it('stamps loaded base provenance without putting provenance into the hash', () => {
    const loaded = stampReviewProtocol(baseline, { status: 'loaded', baseSha: 'abc1234' })
    expect(loaded.baseFile).toBe('REVIEW.md')
    expect(loaded.baseStatus).toBe('loaded')
    expect(loaded.sha256).toBe(hashProtocol(baseline))
    const absent = stampReviewProtocol(baseline, { status: 'absent', baseSha: 'def5678' })
    expect(absent.baseFile).toBeUndefined()
    expect(absent.sha256).toBe(loaded.sha256)
  })
})
