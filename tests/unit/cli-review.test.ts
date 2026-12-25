import { describe, expect, it } from 'vitest'
import { existsSync } from 'node:fs'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  applyCliReviewEnv,
  resolveConfig,
  resolveLightRouting,
  resolveReviewProvider,
} from '../../src/config.js'
import {
  CliReviewClient,
  cliReviewCommand,
  parseCliReviewCommand,
  sanitizeCliReviewEnv,
} from '../../src/vision/cli.js'

const MESSAGES = [{ role: 'user' as const, content: [{ type: 'text' as const, text: 'review this diff' }] }]

async function makeScript(source: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'argus-cli-fixture-'))
  const path = join(dir, 'cli.mjs')
  await writeFile(path, source)
  return path
}

function clientFor(script: string, maxOutputBytes = 100_000, timeoutMs = 5000): CliReviewClient {
  return new CliReviewClient({
    preset: 'custom',
    command: `${process.execPath} ${script}`,
    timeoutMs,
    maxOutputBytes,
    env: { ...process.env, OPENROUTER_API_KEY: 'secret', GITHUB_TOKEN: 'secret' },
  })
}

describe('local CLI review client', () => {
  it('runs the command in an empty temp cwd with sanitized env and returns JSON', async () => {
    const script = await makeScript(`
      let input = '';
      process.stdin.on('data', (chunk) => { input += chunk });
      process.stdin.on('end', () => {
        process.stdout.write(JSON.stringify({
          summary: 'ok', verdict: 'pass', findings: [],
          cwd: process.cwd(),
          hasOpenrouter: process.env.OPENROUTER_API_KEY !== undefined,
          hasGithub: process.env.GITHUB_TOKEN !== undefined,
          sawPrompt: input.includes('review this diff'),
          sawSchema: input.includes('"type":"object"'),
        }));
      });
    `)
    const client = clientFor(script)
    const result = await client.complete({
      model: 'local-test',
      messages: MESSAGES,
      schema: { name: 'review', schema: { type: 'object' } },
    })
    const parsed = JSON.parse(result.content) as {
      cwd: string
      hasOpenrouter: boolean
      hasGithub: boolean
      sawPrompt: boolean
      sawSchema: boolean
    }
    expect(parsed.sawPrompt).toBe(true)
    expect(parsed.sawSchema).toBe(true)
    expect(parsed.hasOpenrouter).toBe(false)
    expect(parsed.hasGithub).toBe(false)
    expect(existsSync(parsed.cwd)).toBe(false)
    expect(result.cost).toMatchObject({ provider: 'cli', tokens: 0, costUsd: 0 })
  })

  it('fails closed for a missing executable, nonzero exit, timeout, and oversized output', async () => {
    const missing = new CliReviewClient({
      preset: 'custom',
      command: 'argus-no-such-cli-binary-xyz',
      timeoutMs: 1000,
      maxOutputBytes: 1000,
    })
    await expect(missing.complete({ model: 'x', messages: MESSAGES })).rejects.toMatchObject({
      code: 'COMMAND_FAILED',
      message: expect.stringContaining('executable not found'),
    })

    const failing = clientFor(await makeScript('process.stderr.write("boom"); process.exit(2)'))
    await expect(failing.complete({ model: 'x', messages: MESSAGES })).rejects.toMatchObject({
      code: 'COMMAND_FAILED',
      message: expect.stringContaining('boom'),
    })

    const slow = clientFor(await makeScript('setInterval(() => {}, 1000)'), 1000, 100)
    await expect(slow.complete({ model: 'x', messages: MESSAGES })).rejects.toMatchObject({
      code: 'COMMAND_FAILED',
      message: expect.stringContaining('timed out'),
    })

    const huge = clientFor(await makeScript('process.stdout.write("x".repeat(1000))'), 20)
    await expect(huge.complete({ model: 'x', messages: MESSAGES })).rejects.toMatchObject({
      code: 'COMMAND_FAILED',
      message: expect.stringContaining('exceeded'),
    })
  })

  it('returns plain text when no schema is requested and rejects invalid schema JSON', async () => {
    const prose = clientFor(await makeScript('process.stdout.write("  plain answer\\n")'))
    const result = await prose.complete({ model: 'x', messages: MESSAGES })
    expect(result.content).toBe('plain answer')

    const invalid = clientFor(await makeScript('process.stdout.write("not json")'))
    await expect(
      invalid.complete({
        model: 'x',
        messages: MESSAGES,
        schema: { name: 'review', schema: { type: 'object' } },
      }),
    ).rejects.toMatchObject({
      code: 'COMMAND_FAILED',
      message: expect.stringContaining('invalid JSON'),
    })
  })

  it('rejects shell syntax in commands', () => {
    expect(() => parseCliReviewCommand('claude -p; rm -rf /')).toThrow(/shell operators/)
    expect(() => parseCliReviewCommand('claude -p | cat')).toThrow(/shell operators/)
    expect(() => parseCliReviewCommand('claude -p $(whoami)')).toThrow(/shell operators/)
    expect(() => parseCliReviewCommand('claude "unterminated')).toThrow(/unterminated/)
    expect(parseCliReviewCommand('"/path with space/bin" --flag')).toEqual([
      '/path with space/bin',
      '--flag',
    ])
  })

  it('builds preset commands and rejects custom without a command', () => {
    expect(cliReviewCommand({ preset: 'claude-code', command: undefined })).toEqual([
      'claude',
      '-p',
      '--output-format',
      'text',
    ])
    expect(cliReviewCommand({ preset: 'codex', command: undefined })[0]).toBe('codex')
    expect(() => cliReviewCommand({ preset: 'custom', command: undefined })).toThrow(/requires a command/)
    expect(sanitizeCliReviewEnv({
      PATH: '/bin',
      HOME: '/home/tester',
      OPENROUTER_API_KEY: 'secret',
      GITHUB_TOKEN: 'secret',
      ARGUS_CUSTOM: 'x',
    })).toEqual({ PATH: '/bin', HOME: '/home/tester' })
  })
})

describe('CLI provider config', () => {
  it('defaults to OpenRouter, claude-code preset, and light routing on', () => {
    const config = resolveConfig({})
    expect(config.reviewProvider).toBe('openrouter')
    expect(config.cliReview).toMatchObject({ preset: 'claude-code', timeoutMs: 300_000 })
    expect(config.review.lightRouting).toBe(true)
  })

  it('resolves provider, CLI preset, timeout, and light routing overrides', () => {
    const config = resolveConfig({
      reviewProvider: 'cli',
      cliReview: { preset: 'codex', command: 'codex exec', timeoutMs: 12_000 },
      review: { lightRouting: false },
    })
    expect(config.reviewProvider).toBe('cli')
    expect(config.cliReview).toMatchObject({ preset: 'codex', command: 'codex exec', timeoutMs: 12_000 })
    expect(config.review.lightRouting).toBe(false)
    expect(resolveReviewProvider({ ARGUS_REVIEW_PROVIDER: 'cli' }, config)).toBe('cli')
    expect(resolveReviewProvider({ ARGUS_REVIEW_PROVIDER: 'nonsense' }, { reviewProvider: 'cli' })).toBe('cli')
    expect(resolveLightRouting({ ARGUS_REVIEW_LIGHT_ROUTING: '0' }, config)).toBe(false)
    expect(resolveLightRouting({ ARGUS_REVIEW_LIGHT_ROUTING: 'true' }, { review: config.review })).toBe(true)
    const mutable = resolveConfig({})
    applyCliReviewEnv(
      {
        ARGUS_CLI_REVIEW_PRESET: 'custom',
        ARGUS_CLI_REVIEW_COMMAND: 'my-agent --flag',
        ARGUS_CLI_REVIEW_TIMEOUT_MS: '9000',
      },
      mutable,
    )
    expect(mutable.cliReview).toMatchObject({
      preset: 'custom',
      command: 'my-agent --flag',
      timeoutMs: 9000,
    })
  })
})
