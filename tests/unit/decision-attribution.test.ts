import { describe, expect, it } from 'vitest'
import { DecisionClient } from '../../src/vision/decisions.js'

describe('DecisionClient attribution', () => {
  it('sends the Argus app headers to OpenRouter', async () => {
    let headers: Record<string, string> | undefined
    const fetchStub = (async (_url: unknown, init?: RequestInit) => {
      headers = init?.headers as Record<string, string>
      return Response.json({
        answers: { q: { noul: 1 } },
        model: 'typesafe/jev-1.13-20260917',
        usage: { input_tokens: 1, output_tokens: 1, cost: 0.000001 },
      })
    }) as unknown as typeof fetch
    const client = new DecisionClient({ apiKey: 'test', fetch: fetchStub })

    await client.decide({
      state: {},
      questions: { q: { type: 'noul', instructions: 'Is this attributed?' } },
    })

    expect(headers).toMatchObject({
      'HTTP-Referer': 'https://github.com/duketopceo/Argus',
      'X-Title': 'argus-reviewer',
    })
  })
})
