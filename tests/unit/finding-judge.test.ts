import { describe, expect, it } from 'vitest'

import {
  JUDGE_PROMPT,
  fileDiff,
  judgeBatch,
  judgeBatchChecked,
  loadRubric,
  rubricVersion,
} from '../../scripts/lib/finding-judge.mjs'

const batch = [
  {
    id: 'f1',
    item: 'entry-a',
    severity: 'bug',
    category: 'correctness',
    file: 'src/a.ts',
    line: 10,
    message: 'missing await',
    diff: 'diff --git a/src/a.ts b/src/a.ts\n@@ -1 +1 @@\n-x\n+y',
  },
  {
    id: 'f2',
    item: 'entry-a',
    severity: 'nit',
    file: 'src/b.ts',
    line: 2,
    message: 'rename',
    diff: '(file diff not found)',
  },
]

const okFetch = (content: unknown, usage: unknown = { prompt_tokens: 10, completion_tokens: 5, cost: 0.0123 }) => {
  const calls: string[] = []
  const fn = async (_url: string, init: { body: string }) => {
    calls.push(init.body)
    return {
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: JSON.stringify(content) } }], usage }),
      text: async () => '',
    }
  }
  return { fn, calls }
}

describe('fileDiff', () => {
  const diff = [
    'diff --git a/src/a.ts b/src/a.ts',
    '@@ -1 +1 @@',
    '-x',
    '+y',
    'diff --git a/src/c.ts b/src/c.ts',
    '@@ -1 +1 @@',
    '-p',
    '+q',
  ].join('\n')

  it('selects the exact diff section for a path', () => {
    expect(fileDiff(diff, 'src/a.ts')).toContain('diff --git a/src/a.ts')
    expect(fileDiff(diff, 'src/a.ts')).not.toContain('src/c.ts')
  })

  it('falls back to a loose b-side match', () => {
    const renamed = 'diff --git a/old.ts b/src/new.ts\n@@ -1 +1 @@\n-a\n+b'
    expect(fileDiff(renamed, 'src/new.ts')).toContain('+b')
  })

  it('matches destination paths on the header, not hunk content', () => {
    const decoy = [
      'diff --git a/a.txt b/a.txt',
      '@@ -1 +1 @@',
      '-old',
      '+a hunk line mentioning  b/src/new.ts',
      'diff --git a/old.ts b/src/new.ts',
      '@@ -1 +1 @@',
      '-a',
      '+real change',
    ].join('\n')
    const hit = fileDiff(decoy, 'src/new.ts')
    expect(hit).toContain('+real change')
    expect(hit).not.toContain('a.txt')
  })

  it('returns the placeholder when the file is absent', () => {
    expect(fileDiff(diff, 'src/missing.ts')).toBe('(file diff not found)')
  })

  it('caps each section at 12000 characters', () => {
    const giant = 'diff --git a/src/big.ts b/src/big.ts\n' + 'x'.repeat(20000)
    expect(fileDiff(giant, 'src/big.ts').length).toBe(12000)
  })
})

describe('rubricVersion', () => {
  it('is stable for equal prompt and rubric text', () => {
    expect(rubricVersion('same text')).toBe(rubricVersion('same text'))
  })

  it('changes when rubric text changes', () => {
    expect(rubricVersion('rubric one')).not.toBe(rubricVersion('rubric two'))
  })

  it('uses the documented short sha256 format', () => {
    expect(rubricVersion('x')).toMatch(/^[0-9a-f]{12}$/)
  })
})

describe('loadRubric', () => {
  it('reads the repo judge rubric', () => {
    const rubric = loadRubric()
    expect(rubric).toContain('Score 1-5')
  })
})

describe('judgeBatch', () => {
  it('sends the rubric and every id, and returns verdicts with usage', async () => {
    const { fn, calls } = okFetch({
      findings: [
        { id: 'f1', score: 4, tags: ['real'], reason: 'ok' },
        { id: 'f2', score: 2, tags: ['vague'], reason: 'no' },
      ],
    })
    const r = await judgeBatch(batch, { rubric: 'RUBRIC', model: 'm', apiKey: 'k', fetchImpl: fn })
    expect(r.findings.map((f: { id: string }) => f.id)).toEqual(['f1', 'f2'])
    expect(r.usage).toEqual({ promptTokens: 10, completionTokens: 5, costUsd: 0.0123 })
    const body = JSON.parse(calls[0])
    expect(body.model).toBe('m')
    expect(body.temperature).toBe(0)
    expect(body.response_format).toEqual({ type: 'json_object' })
    expect(body.messages[0].content).toBe('RUBRIC')
    expect(body.messages[1].content).toContain('f1')
    expect(body.messages[1].content).toContain('f2')
    expect(body.messages[1].content).toContain(JUDGE_PROMPT)
  })

  it('returns null cost when OpenRouter omits usage.cost', async () => {
    const { fn } = okFetch({ findings: [] }, { prompt_tokens: 1, completion_tokens: 1 })
    const r = await judgeBatch(batch, { rubric: 'r', model: 'm', apiKey: 'k', fetchImpl: fn })
    expect(r.usage.costUsd).toBeNull()
  })

  it('throws on an HTTP error', async () => {
    const fn = async () => ({ ok: false, status: 500, text: async () => 'boom', json: async () => ({}) })
    await expect(judgeBatch(batch, { rubric: 'r', model: 'm', apiKey: 'k', fetchImpl: fn })).rejects.toThrow(
      /500/,
    )
  })

  it('throws on a non-JSON response body', async () => {
    const fn = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: 'not json' } }], usage: {} }),
      text: async () => '',
    })
    await expect(judgeBatch(batch, { rubric: 'r', model: 'm', apiKey: 'k', fetchImpl: fn })).rejects.toThrow(
      /non-JSON/,
    )
  })

  it('carries billed usage on the non-JSON error', async () => {
    const fn = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{ message: { content: 'not json' } }],
        usage: { prompt_tokens: 3, completion_tokens: 4, cost: 0.01 },
      }),
      text: async () => '',
    })
    await expect(
      judgeBatch(batch, { rubric: 'r', model: 'm', apiKey: 'k', fetchImpl: fn }),
    ).rejects.toMatchObject({ usage: { promptTokens: 3, completionTokens: 4, costUsd: 0.01 } })
  })
})

describe('judgeBatchChecked', () => {
  it('retries once when an id is missing and sums usage from both billed attempts', async () => {
    let n = 0
    const fn = async () => {
      n++
      const content =
        n === 1
          ? { findings: [{ id: 'f1', score: 3, tags: [], reason: '' }] }
          : {
              findings: [
                { id: 'f1', score: 3, tags: [], reason: '' },
                { id: 'f2', score: 1, tags: [], reason: '' },
              ],
            }
      // The first response is billed too, so its usage must reach the caller.
      const usage = n === 1 ? { prompt_tokens: 5, completion_tokens: 2, cost: 0.01 } : { prompt_tokens: 7, completion_tokens: 3, cost: 0.02 }
      return {
        ok: true,
        status: 200,
        json: async () => ({ choices: [{ message: { content: JSON.stringify(content) } }], usage }),
        text: async () => '',
      }
    }
    const r = await judgeBatchChecked(batch, { rubric: 'r', model: 'm', apiKey: 'k', fetchImpl: fn })
    expect(n).toBe(2)
    expect(r.findings).toHaveLength(2)
    expect(r.usage.promptTokens).toBe(12)
    expect(r.usage.completionTokens).toBe(5)
    expect(r.usage.costUsd).toBeCloseTo(0.03)
  })

  it('keeps costUsd null when any billed attempt omitted cost', async () => {
    let n = 0
    const fn = async () => {
      n++
      const content =
        n === 1
          ? { findings: [{ id: 'f1', score: 3, tags: [], reason: '' }] }
          : {
              findings: [
                { id: 'f1', score: 3, tags: [], reason: '' },
                { id: 'f2', score: 1, tags: [], reason: '' },
              ],
            }
      const usage = n === 1 ? { prompt_tokens: 5, completion_tokens: 2 } : { prompt_tokens: 7, completion_tokens: 3, cost: 0.02 }
      return {
        ok: true,
        status: 200,
        json: async () => ({ choices: [{ message: { content: JSON.stringify(content) } }], usage }),
        text: async () => '',
      }
    }
    const r = await judgeBatchChecked(batch, { rubric: 'r', model: 'm', apiKey: 'k', fetchImpl: fn })
    expect(r.usage.costUsd).toBeNull()
    expect(r.usage.promptTokens).toBe(12)
  })

  it('throws after a second incomplete response', async () => {
    const fn = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{ message: { content: JSON.stringify({ findings: [{ id: 'f1', score: 3 }] }) } }],
        usage: {},
      }),
      text: async () => '',
    })
    await expect(
      judgeBatchChecked(batch, { rubric: 'r', model: 'm', apiKey: 'k', fetchImpl: fn }),
    ).rejects.toThrow(/incomplete/)
  })

  it('sums usage when a malformed response is retried', async () => {
    let n = 0
    const fn = async () => {
      n++
      if (n === 1) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [{ message: { content: 'not json' } }],
            usage: { prompt_tokens: 5, completion_tokens: 2, cost: 0.01 },
          }),
          text: async () => '',
        }
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  findings: [
                    { id: 'f1', score: 3, tags: [], reason: '' },
                    { id: 'f2', score: 1, tags: [], reason: '' },
                  ],
                }),
              },
            },
          ],
          usage: { prompt_tokens: 7, completion_tokens: 3, cost: 0.02 },
        }),
        text: async () => '',
      }
    }
    const r = await judgeBatchChecked(batch, { rubric: 'r', model: 'm', apiKey: 'k', fetchImpl: fn })
    expect(n).toBe(2)
    expect(r.usage.promptTokens).toBe(12)
    expect(r.usage.completionTokens).toBe(5)
    expect(r.usage.costUsd).toBeCloseTo(0.03)
  })

  it('keeps costUsd null when a retried malformed response omitted cost', async () => {
    let n = 0
    const fn = async () => {
      n++
      if (n === 1) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [{ message: { content: 'not json' } }],
            usage: { prompt_tokens: 5, completion_tokens: 2 },
          }),
          text: async () => '',
        }
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  findings: [
                    { id: 'f1', score: 3, tags: [], reason: '' },
                    { id: 'f2', score: 1, tags: [], reason: '' },
                  ],
                }),
              },
            },
          ],
          usage: { prompt_tokens: 7, completion_tokens: 3, cost: 0.02 },
        }),
        text: async () => '',
      }
    }
    const r = await judgeBatchChecked(batch, { rubric: 'r', model: 'm', apiKey: 'k', fetchImpl: fn })
    expect(r.usage.costUsd).toBeNull()
    expect(r.usage.promptTokens).toBe(12)
  })

  it('retries duplicate verdict ids and sums usage from both attempts', async () => {
    let n = 0
    const fn = async () => {
      n++
      const findings =
        n === 1
          ? [
              { id: 'f1', score: 4, tags: [], reason: '' },
              { id: 'f1', score: 2, tags: [], reason: '' },
              { id: 'f2', score: 1, tags: [], reason: '' },
            ]
          : [
              { id: 'f1', score: 4, tags: [], reason: '' },
              { id: 'f2', score: 1, tags: [], reason: '' },
            ]
      const usage = n === 1 ? { prompt_tokens: 5, completion_tokens: 2, cost: 0.01 } : { prompt_tokens: 7, completion_tokens: 3, cost: 0.02 }
      return {
        ok: true,
        status: 200,
        json: async () => ({ choices: [{ message: { content: JSON.stringify({ findings }) } }], usage }),
        text: async () => '',
      }
    }
    const r = await judgeBatchChecked(batch, { rubric: 'r', model: 'm', apiKey: 'k', fetchImpl: fn })
    expect(n).toBe(2)
    expect(r.findings).toHaveLength(2)
    expect(r.findings.find((f: { id: string }) => f.id === 'f1').score).toBe(4)
    expect(r.usage.costUsd).toBeCloseTo(0.03)
  })

  it('fails when duplicate verdict ids remain after retry', async () => {
    const fn = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        choices: [
          {
            message: {
              content: JSON.stringify({
                findings: [
                  { id: 'f1', score: 4, tags: [], reason: '' },
                  { id: 'f1', score: 2, tags: [], reason: '' },
                  { id: 'f2', score: 1, tags: [], reason: '' },
                ],
              }),
            },
          },
        ],
        usage: {},
      }),
      text: async () => '',
    })
    await expect(
      judgeBatchChecked(batch, { rubric: 'r', model: 'm', apiKey: 'k', fetchImpl: fn }),
    ).rejects.toThrow(/duplicate id/)
  })

  it('retries missing or non-numeric scores, then rejects out-of-range scores', async () => {
    let n = 0
    const fn = async () => {
      n++
      const findings =
        n === 1
          ? [
              { id: 'f1', tags: [], reason: '' },
              { id: 'f2', score: 1, tags: [], reason: '' },
            ]
          : [
              { id: 'f1', score: 4, tags: [], reason: '' },
              { id: 'f2', score: 1, tags: [], reason: '' },
            ]
      return {
        ok: true,
        status: 200,
        json: async () => ({ choices: [{ message: { content: JSON.stringify({ findings }) } }], usage: { prompt_tokens: 1, completion_tokens: 1, cost: 0.01 } }),
        text: async () => '',
      }
    }
    const r = await judgeBatchChecked(batch, { rubric: 'r', model: 'm', apiKey: 'k', fetchImpl: fn })
    expect(n).toBe(2)
    expect(r.findings.find((f: { id: string }) => f.id === 'f1').score).toBe(4)

    const bad = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        choices: [
          {
            message: {
              content: JSON.stringify({
                findings: [
                  { id: 'f1', score: 99, tags: [], reason: '' },
                  { id: 'f2', score: 1, tags: [], reason: '' },
                ],
              }),
            },
          },
        ],
        usage: {},
      }),
      text: async () => '',
    })
    await expect(
      judgeBatchChecked(batch, { rubric: 'r', model: 'm', apiKey: 'k', fetchImpl: bad }),
    ).rejects.toThrow(/invalid score for f1/)
  })

  it('drops unknown ids and reports the count', async () => {
    const { fn } = okFetch({
      findings: [
        { id: 'f1', score: 4, tags: [], reason: '' },
        { id: 'f2', score: 2, tags: [], reason: '' },
        { id: 'x9', score: 5, tags: [], reason: '' },
      ],
    })
    const r = await judgeBatchChecked(batch, { rubric: 'r', model: 'm', apiKey: 'k', fetchImpl: fn })
    expect(r.findings.map((f: { id: string }) => f.id)).toEqual(['f1', 'f2'])
    expect(r.unknownIds).toEqual(['x9'])
  })
})

describe('judge response validation and deadline', () => {
  const good = ['f1', 'f2'].map((id) => ({ id, score: 4, tags: ['real'], reason: '' }))
  const respond = (content: unknown, cost: number) => ({
    ok: true,
    status: 200,
    json: async () => ({
      choices: [{ message: { content: JSON.stringify(content) } }],
      usage: { prompt_tokens: 1, completion_tokens: 1, cost },
    }),
    text: async () => '',
  })
  const sequence = (first: unknown) => {
    let n = 0
    return async () => (++n === 1 ? respond(first, 0.05) : respond({ findings: good }, 0.02))
  }

  it.each([
    ['null content', null],
    ['findings not an array', { findings: {} }],
    ['a null finding', { findings: [null] }],
    ['string tags', { findings: good.map((f) => ({ ...f, tags: 'real' })) }],
  ])('retries %s and keeps the billed usage', async (_label, first) => {
    const r = await judgeBatchChecked(batch, { rubric: 'r', model: 'm', apiKey: 'k', fetchImpl: sequence(first) })
    expect(r.findings).toHaveLength(2)
    expect(r.usage.costUsd).toBeCloseTo(0.07)
  })

  it('aborts a request that never settles', async () => {
    const hang = (_url: string, init: { signal: AbortSignal }) =>
      new Promise((_resolve, reject) => {
        const keepAlive = setTimeout(() => reject(new Error('no abort')), 5_000)
        init.signal.addEventListener('abort', () => {
          clearTimeout(keepAlive)
          reject(init.signal.reason)
        })
      })
    await expect(
      judgeBatchChecked(batch, { rubric: 'r', model: 'm', apiKey: 'k', fetchImpl: hang, timeoutMs: 20 }),
    ).rejects.toThrow(/timeout|aborted/i)
  })
})

describe('spend of an attempt that returned no usage', () => {
  const findings = ['f1', 'f2'].map((id) => ({ id, score: 4, tags: [], reason: '' }))
  const ok = {
    ok: true,
    status: 200,
    json: async () => ({
      choices: [{ message: { content: JSON.stringify({ findings }) } }],
      usage: { prompt_tokens: 1, completion_tokens: 1, cost: 0.02 },
    }),
    text: async () => '',
  }

  it.each([
    [
      'a connection failure',
      async () => {
        throw new Error('fetch failed')
      },
    ],
    ['an HTTP error', async () => ({ ok: false, status: 502, text: async () => 'bad gateway' })],
  ])('is unknown after %s, even when the retry succeeds', async (_label, first) => {
    let n = 0
    const fetchImpl = async () => (++n === 1 ? first() : ok)
    const r = await judgeBatchChecked(batch, { rubric: 'r', model: 'm', apiKey: 'k', fetchImpl })
    expect(n).toBe(2)
    expect(r.usage.costUsd).toBeNull()
    expect(r.usage.promptTokens).toBe(1)
  })
})
