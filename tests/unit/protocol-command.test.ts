import { execFileSync } from 'node:child_process'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { main } from '../../src/cli.js'

const MIN_ENV = {
  PATH: process.env.PATH ?? '',
  HOME: process.env.HOME ?? '',
  ARGUS_SPEND_JOURNAL_DIR: join(tmpdir(), 'argus-test-spend-journal'),
}

function git(dir: string, args: string[]): string {
  return execFileSync('git', ['-C', dir, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], {
    encoding: 'utf8',
  })
}

async function policyRepo(): Promise<{ dir: string; baseSha: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'argus-protocol-cmd-'))
  git(dir, ['init', '-b', 'main'])
  await writeFile(
    join(dir, 'REVIEW.md'),
    'profiles: security\n## Rules\n- `src/**`: base rule\n## Rubric\nBase rubric.\n',
  )
  git(dir, ['add', '-A'])
  git(dir, ['commit', '-m', 'base'])
  const baseSha = git(dir, ['rev-parse', 'HEAD']).trim()
  git(dir, ['checkout', '-b', 'feature'])
  await writeFile(
    join(dir, 'REVIEW.md'),
    'profiles: perf\n## Rules\n- `src/**`: head rule\n## Rubric\nHead rubric.\n',
  )
  git(dir, ['add', '-A'])
  git(dir, ['commit', '-m', 'head'])
  await writeFile(join(dir, 'REVIEW.md'), 'profiles: debloat\n## Rubric\nWorktree rubric.\n')
  return { dir, baseSha }
}

async function run(
  args: string[],
  cwd: string,
  env: Record<string, string> = {},
): Promise<{ code: number; out: string; err: string }> {
  const out: string[] = []
  const err: string[] = []
  const code = await main(args, {
    cwd,
    env: { ...MIN_ENV, ...env },
    out: (line) => out.push(line),
    err: (line) => err.push(line),
  })
  return { code, out: out.join('\n'), err: err.join('\n') }
}

describe('argus protocol show', () => {
  it('reads REVIEW.md from the base commit and ignores head and worktree edits', async () => {
    const { dir, baseSha } = await policyRepo()
    const result = await run(['protocol', 'show', '--base', 'main', '--json'], dir, {
      OPENROUTER_API_KEY: 'super-secret-key-value',
    })
    expect(result.code).toBe(0)
    const payload = JSON.parse(result.out) as {
      sha256: string
      protocol: {
        profiles: string[]
        rubric: string | null
        instructions: { glob: string; rule: string }[]
      }
      base: { ref: string; sha: string; status: string; file: string }
    }
    expect(payload.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(payload.protocol.profiles).toEqual(['security'])
    expect(payload.protocol.instructions).toEqual([{ glob: 'src/**', rule: 'base rule' }])
    expect(payload.protocol.rubric).toBe('Base rubric.')
    expect(payload.base).toMatchObject({
      ref: 'main',
      sha: baseSha,
      status: 'loaded',
      file: 'REVIEW.md',
    })
    expect(result.out).not.toContain('super-secret-key-value')
    expect(result.out).not.toContain('head rule')
    expect(result.out).not.toContain('Worktree rubric')
  })

  it('includes operator env overrides in the printed protocol and hash', async () => {
    const { dir } = await policyRepo()
    const base = await run(['protocol', 'show', '--base', 'main', '--json'], dir)
    const overridden = await run(['protocol', 'show', '--base', 'main', '--json'], dir, {
      ARGUS_REVIEW_PROFILES: 'perf',
      ARGUS_REVIEW_INSTRUCTIONS: '[{"glob":"**","rule":"env rule"}]',
    })
    const basePayload = JSON.parse(base.out) as { sha256: string }
    const envPayload = JSON.parse(overridden.out) as {
      sha256: string
      protocol: { profiles: string[]; instructions: { glob: string; rule: string }[] }
    }
    expect(envPayload.protocol.profiles).toEqual(['perf'])
    expect(envPayload.protocol.instructions).toEqual([{ glob: '**', rule: 'env rule' }])
    expect(envPayload.sha256).not.toBe(basePayload.sha256)
  })

  it('fails with CONFIG_INVALID when the base REVIEW.md is malformed', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'argus-protocol-bad-'))
    git(dir, ['init', '-b', 'main'])
    await writeFile(join(dir, 'REVIEW.md'), 'profiles: not-a-lens\n')
    git(dir, ['add', '-A'])
    git(dir, ['commit', '-m', 'bad base'])
    const result = await run(['protocol', 'show', '--base', 'main', '--json'], dir)
    expect(result.code).toBe(1)
    expect(result.out).toContain('CONFIG_INVALID')
  })

  it('rejects an explicitly empty --base operand', async () => {
    const { dir } = await policyRepo()
    const result = await run(['protocol', 'show', '--base', '', '--json'], dir)
    expect(result.code).toBe(2)
    expect(result.out + result.err).toContain('--base')
  })

  it('prints human-readable provenance and fails on an unknown base ref', async () => {
    const { dir } = await policyRepo()
    const human = await run(['protocol', 'show', '--base', 'main'], dir)
    expect(human.code).toBe(0)
    expect(human.out).toContain('Protocol: ')
    expect(human.out).toContain('REVIEW.md: loaded')
    expect(human.out).toContain('Profiles: security')
    expect(human.out).toContain('- `src/**`: base rule')

    const bad = await run(['protocol', 'show', '--base', 'no-such-ref', '--json'], dir)
    expect(bad.code).toBe(1)
    expect(bad.out).toContain('CONFIG_INVALID')
  })
})
