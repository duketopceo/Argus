import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { resolveConfig, type ConfigInput } from '../../src/config.js'
import { runPreflight, OPENROUTER_KEY_URL, OPENROUTER_MODELS_URL } from '../../src/onboarding/preflight.js'
import type { FetchLike } from '../../src/onboarding/prompt.js'

const NOW = Date.UTC(2026, 11, 25, 12, 0, 0)
const SENTINEL_KEY = 'sk-or-sentinel-preflight'
const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

function defaultKey(overrides: Record<string, unknown> = {}) {
  return {
    data: {
      label: 'Argus test',
      limit: 5,
      limit_remaining: 4,
      is_free_tier: false,
      expires_at: new Date(NOW + 30 * 24 * 60 * 60 * 1000).toISOString(),
      ...overrides,
    },
  }
}

function response(body: unknown, status = 200): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function router(opts: {
  key?: () => Response | Promise<Response>
  model?: (url: string) => Response | Promise<Response>
  calls?: string[]
} = {}): FetchLike {
  return async (url) => {
    opts.calls?.push(url)
    if (url === OPENROUTER_KEY_URL) return await (opts.key ?? (() => response(defaultKey())))()
    if (url.startsWith(`${OPENROUTER_MODELS_URL}/`)) {
      return await (opts.model ?? (() => response({ data: { endpoints: [{ name: 'one' }] } })))(url)
    }
    throw new Error(`unexpected url ${url}`)
  }
}

function config(overrides: ConfigInput = {}) {
  return resolveConfig({
    code_model: 'test/model',
    codeReviewBudgetUsd: 1,
    ...overrides,
  })
}

function ids(result: Awaited<ReturnType<typeof runPreflight>>) {
  return result.checks.map((c) => `${c.id}:${c.status}`)
}

describe('preflight', () => {
  it('passes a valid paid key and usable model with only the account-credit warning', async () => {
    const result = await runPreflight({
      config: config(),
      env: {},
      cwd: tmpdir(),
      apiKey: SENTINEL_KEY,
      fetch: router(),
      now: () => NOW,
    })
    expect(result.hardFailure).toBe(false)
    expect(ids(result)).toContain('key-validity:pass')
    expect(ids(result)).toContain('model:test/model:pass')
    const warnings = result.checks.filter((c) => c.status === 'warn')
    expect(warnings.map((c) => c.id)).toEqual(['account-credit'])
    expect(warnings[0].detail).toContain('HTTP 402')
    expect(result.key).toMatchObject({ limitUsd: 5, remainingUsd: 4 })
  })

  it.each([401, 403])('fails hard when the key request returns %i', async (status) => {
    const result = await runPreflight({
      config: config(), env: {}, cwd: tmpdir(), apiKey: SENTINEL_KEY,
      fetch: router({ key: () => response({ error: 'nope' }, status) }),
      now: () => NOW,
    })
    expect(result.hardFailure).toBe(true)
    expect(ids(result)).toContain('key-validity:fail')
  })

  it('fails an expired key', async () => {
    const result = await runPreflight({
      config: config(), env: {}, cwd: tmpdir(), apiKey: SENTINEL_KEY,
      fetch: router({ key: () => response(defaultKey({ expires_at: new Date(NOW - 1000).toISOString() })) }),
      now: () => NOW,
    })
    expect(result.hardFailure).toBe(true)
    expect(ids(result)).toContain('key-expiry:fail')
  })

  it.each([
    ['limit zero', { limit: 0 }],
    ['remaining zero', { limit_remaining: 0 }],
  ])('fails on %s', async (_label, overrides) => {
    const result = await runPreflight({
      config: config(), env: {}, cwd: tmpdir(), apiKey: SENTINEL_KEY,
      fetch: router({ key: () => response(defaultKey(overrides)) }),
      now: () => NOW,
    })
    expect(result.hardFailure).toBe(true)
    expect(ids(result)).toContain('key-limit:fail')
  })

  it('warns on missing limit and expiry metadata without failing', async () => {
    const result = await runPreflight({
      config: config(), env: {}, cwd: tmpdir(), apiKey: SENTINEL_KEY,
      fetch: router({ key: () => response(defaultKey({ limit: null, limit_remaining: null, expires_at: null })) }),
      now: () => NOW,
    })
    expect(result.hardFailure).toBe(false)
    expect(ids(result)).toContain('key-limit:warn')
    expect(ids(result)).toContain('key-expiry:warn')
  })

  it('warns when the key expires within 7 days', async () => {
    const result = await runPreflight({
      config: config(), env: {}, cwd: tmpdir(), apiKey: SENTINEL_KEY,
      fetch: router({ key: () => response(defaultKey({ expires_at: new Date(NOW + 2 * 24 * 60 * 60 * 1000).toISOString() })) }),
      now: () => NOW,
    })
    expect(result.hardFailure).toBe(false)
    expect(ids(result)).toContain('key-expiry:warn')
  })

  it('warns on free tier and uncapped budget', async () => {
    const result = await runPreflight({
      config: config({ codeReviewBudgetUsd: 0 }),
      env: {},
      cwd: tmpdir(),
      apiKey: SENTINEL_KEY,
      fetch: router({
        key: () => response(defaultKey({ is_free_tier: true, limit: 5, limit_remaining: 0.5 })),
      }),
      now: () => NOW,
    })
    expect(result.hardFailure).toBe(false)
    expect(ids(result)).toContain('free-tier:warn')
    expect(ids(result)).toContain('local-budget:warn')
  })

  it('warns when remaining spend is below local budget', async () => {
    const result = await runPreflight({
      config: config({ codeReviewBudgetUsd: 2 }),
      env: {},
      cwd: tmpdir(),
      apiKey: SENTINEL_KEY,
      fetch: router({ key: () => response(defaultKey({ limit_remaining: 1 })) }),
      now: () => NOW,
    })
    expect(result.hardFailure).toBe(false)
    expect(ids(result)).toContain('key-remaining-budget:warn')
  })

  it('warns on an exhausted local cap without failing', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'argus-preflight-'))
    tempDirs.push(dir)
    await writeFile(join(dir, 'spend.ndjson'), JSON.stringify({ ts: NOW, costUsd: 2 }) + '\n')
    const result = await runPreflight({
      config: config({ budgetCaps: { dailyUsd: 1, alertAtPct: 80 } }),
      env: { ARGUS_SPEND_JOURNAL_DIR: dir },
      cwd: dir,
      apiKey: SENTINEL_KEY,
      fetch: router(),
      now: () => NOW,
    })
    expect(result.hardFailure).toBe(false)
    expect(ids(result)).toContain('budget-caps:warn')
    expect(result.checks.find((c) => c.id === 'budget-caps')?.detail).toContain('cap reached')
  })

  it('warns on corrupt and unreadable journals', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'argus-preflight-'))
    tempDirs.push(dir)
    await writeFile(join(dir, 'spend.ndjson'), 'not json\n')
    const corrupt = await runPreflight({
      config: config(), env: { ARGUS_SPEND_JOURNAL_DIR: dir }, cwd: dir, apiKey: SENTINEL_KEY,
      fetch: router(), now: () => NOW,
    })
    expect(corrupt.hardFailure).toBe(false)
    expect(ids(corrupt)).toContain('spend-journal:warn')

    const unreadableDir = await mkdtemp(join(tmpdir(), 'argus-preflight-'))
    tempDirs.push(unreadableDir)
    await mkdir(join(unreadableDir, 'spend.ndjson'))
    const unreadable = await runPreflight({
      config: config(), env: { ARGUS_SPEND_JOURNAL_DIR: unreadableDir }, cwd: unreadableDir, apiKey: SENTINEL_KEY,
      fetch: router(), now: () => NOW,
    })
    expect(unreadable.hardFailure).toBe(false)
    expect(ids(unreadable)).toContain('spend-journal:warn')
  })

  it.each([
    ['network', async () => { throw new Error('offline') }],
    ['5xx', async () => response({ error: 'down' }, 503)],
    ['malformed JSON', async () => new Response('not-json', { status: 200 })],
    ['malformed shape', async () => response({ data: 'wrong' })],
  ])('fails the key check on %s', async (_label, key) => {
    const result = await runPreflight({
      config: config(), env: {}, cwd: tmpdir(), apiKey: SENTINEL_KEY,
      fetch: router({ key }),
      now: () => NOW,
    })
    expect(result.hardFailure).toBe(true)
    expect(ids(result)).toContain('key-validity:fail')
  })

  it('fails model 404 and empty endpoint responses', async () => {
    const notFound = await runPreflight({
      config: config(), env: {}, cwd: tmpdir(), apiKey: SENTINEL_KEY,
      fetch: router({ model: () => response({ error: 'missing' }, 404) }),
      now: () => NOW,
    })
    expect(notFound.hardFailure).toBe(true)
    expect(ids(notFound)).toContain('model:test/model:fail')

    const empty = await runPreflight({
      config: config(), env: {}, cwd: tmpdir(), apiKey: SENTINEL_KEY,
      fetch: router({ model: () => response({ data: { endpoints: [] } }) }),
      now: () => NOW,
    })
    expect(empty.hardFailure).toBe(true)
    expect(ids(empty)).toContain('model:test/model:fail')
  })

  it('fails malformed model IDs and unknown aliases without fetching them', async () => {
    const calls: string[] = []
    const malformed = await runPreflight({
      config: config({ code_model: 'not-a-model' }), env: {}, cwd: tmpdir(), apiKey: SENTINEL_KEY,
      fetch: router({ calls }), now: () => NOW,
    })
    expect(malformed.hardFailure).toBe(true)
    expect(ids(malformed)).toContain('model:not-a-model:fail')
    expect(calls.filter((u) => u.startsWith(OPENROUTER_MODELS_URL))).toHaveLength(0)

    const unknown = await runPreflight({
      config: config({ code_model: 'author/model:weird' }), env: {}, cwd: tmpdir(), apiKey: SENTINEL_KEY,
      fetch: router({ calls }), now: () => NOW,
    })
    expect(unknown.hardFailure).toBe(true)
    expect(ids(unknown)).toContain('model:author/model:weird:fail')
    expect(calls.filter((u) => u.startsWith(OPENROUTER_MODELS_URL))).toHaveLength(0)
  })

  it('routes :free and :batch model variants through the OpenRouter endpoint contract', async () => {
    const calls: string[] = []
    const result = await runPreflight({
      config: config({
        code_model: 'author/model:free',
        review: { mode: 'batch', batchModel: 'author/model:batch' },
      }),
      env: {},
      cwd: tmpdir(),
      apiKey: SENTINEL_KEY,
      fetch: router({ calls }),
      now: () => NOW,
    })
    expect(result.hardFailure).toBe(false)
    const modelCalls = calls.filter((u) => u.startsWith(OPENROUTER_MODELS_URL))
    expect(modelCalls).toEqual([
      `${OPENROUTER_MODELS_URL}/author/model:free/endpoints`,
      `${OPENROUTER_MODELS_URL}/author/model/endpoints`,
    ])
    expect(ids(result)).toContain('model:author/model:free:pass')
    expect(ids(result)).toContain('model:author/model:batch:pass')
  })

  it('preserves :nitro, :floor, :exacto, and :online suffixes in endpoint lookups', async () => {
    const calls: string[] = []
    const result = await runPreflight({
      config: config({
        code_model: 'author/model:nitro',
        review: {
          triage: 'route',
          lowRiskModel: 'author/floor:floor',
        },
      }),
      env: {
        ARGUS_REVIEW_MODE: 'batch',
        ARGUS_BATCH_MODEL: 'author/exacto:exacto',
      },
      cwd: tmpdir(),
      apiKey: SENTINEL_KEY,
      fetch: router({ calls }),
      now: () => NOW,
    })
    const online = await runPreflight({
      config: config({ code_model: 'author/model:online' }),
      env: {},
      cwd: tmpdir(),
      apiKey: SENTINEL_KEY,
      fetch: router({ calls }),
      now: () => NOW,
    })
    expect(result.hardFailure).toBe(false)
    expect(online.hardFailure).toBe(false)
    const modelCalls = calls.filter((u) => u.startsWith(OPENROUTER_MODELS_URL))
    expect(modelCalls).toEqual([
      `${OPENROUTER_MODELS_URL}/author/model:nitro/endpoints`,
      `${OPENROUTER_MODELS_URL}/author/floor:floor/endpoints`,
      `${OPENROUTER_MODELS_URL}/author/exacto:exacto/endpoints`,
      `${OPENROUTER_MODELS_URL}/author/model:online/endpoints`,
    ])
    expect(ids(result)).toContain('model:author/model:nitro:pass')
    expect(ids(result)).toContain('model:author/floor:floor:pass')
    expect(ids(result)).toContain('model:author/exacto:exacto:pass')
    expect(ids(online)).toContain('model:author/model:online:pass')
  })

  it('checks ARGUS_CODE_MODEL and triage-routed lowRiskModel candidates', async () => {
    const calls: string[] = []
    const result = await runPreflight({
      config: config({ review: { triage: 'route', lowRiskModel: 'cheap/model' } }),
      env: { ARGUS_CODE_MODEL: 'env/model' },
      cwd: tmpdir(),
      apiKey: SENTINEL_KEY,
      fetch: router({ calls }),
      now: () => NOW,
    })
    expect(result.hardFailure).toBe(false)
    expect(calls).toContain(`${OPENROUTER_MODELS_URL}/env/model/endpoints`)
    expect(calls).toContain(`${OPENROUTER_MODELS_URL}/cheap/model/endpoints`)
    expect(ids(result)).toContain('model:env/model:pass')
    expect(ids(result)).toContain('model:cheap/model:pass')
  })

  it('never leaks response bodies containing the sentinel key', async () => {
    const result = await runPreflight({
      config: config(), env: {}, cwd: tmpdir(), apiKey: SENTINEL_KEY,
      fetch: router({ key: () => response({ error: `rejected ${SENTINEL_KEY}` }, 401) }),
      now: () => NOW,
    })
    const text = JSON.stringify(result)
    expect(text).not.toContain(SENTINEL_KEY)
  })
})
