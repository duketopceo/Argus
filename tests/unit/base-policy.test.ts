import { execFileSync } from 'node:child_process'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  loadBaseReviewPolicy,
  readReviewPolicyFromGit,
  type PolicyFetch,
} from '../../src/review/base-policy.js'

function git(dir: string, args: string[]): string {
  return execFileSync('git', ['-C', dir, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], {
    encoding: 'utf8',
  })
}

async function repoWithPolicy(baseText: string | undefined, headText: string): Promise<{
  dir: string
  baseSha: string
}> {
  const dir = await mkdtemp(join(tmpdir(), 'argus-policy-'))
  git(dir, ['init', '-b', 'main'])
  await writeFile(join(dir, 'README.md'), 'base\n')
  if (baseText !== undefined) await writeFile(join(dir, 'REVIEW.md'), baseText)
  git(dir, ['add', '-A'])
  git(dir, ['commit', '--allow-empty', '-m', 'base'])
  const baseSha = git(dir, ['rev-parse', 'HEAD']).trim()
  await writeFile(join(dir, 'REVIEW.md'), headText)
  git(dir, ['add', '-A'])
  git(dir, ['commit', '--allow-empty', '-m', 'head'])
  return { dir, baseSha }
}

describe('readReviewPolicyFromGit', () => {
  it('reads REVIEW.md from the requested base commit, not the worktree or HEAD', async () => {
    const { dir, baseSha } = await repoWithPolicy(
      '## Rules\n- `src/**`: base rule\n',
      '## Rules\n- `src/**`: head rule\n',
    )
    await writeFile(join(dir, 'REVIEW.md'), '## Rules\n- `src/**`: worktree rule\n')
    const source = await readReviewPolicyFromGit(dir, baseSha)
    expect(source.status).toBe('loaded')
    expect(source.policy.instructions).toEqual([{ glob: 'src/**', rule: 'base rule' }])
  })

  it('reports absent when the base commit predates REVIEW.md', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'argus-policy-'))
    git(dir, ['init', '-b', 'main'])
    await writeFile(join(dir, 'README.md'), 'base\n')
    git(dir, ['add', '-A'])
    git(dir, ['commit', '--allow-empty', '-m', 'base'])
    const baseSha = git(dir, ['rev-parse', 'HEAD']).trim()
    const source = await readReviewPolicyFromGit(dir, baseSha)
    expect(source.status).toBe('absent')
    expect(source.baseSha).toBe(baseSha)
  })

  it('rejects an oversized base REVIEW.md before git show hits its output cap', async () => {
    const { dir, baseSha } = await repoWithPolicy(
      `## Rubric\n${'x'.repeat(4 * 1024 * 1024)}`,
      '## Rules\n- `src/**`: head rule\n',
    )
    await expect(readReviewPolicyFromGit(dir, baseSha)).rejects.toThrow(/exceeds/)
  })
})

describe('loadBaseReviewPolicy', () => {
  it('fetches the blob at the exact base SHA from the GitHub contents API', async () => {
    const { baseSha } = await repoWithPolicy(undefined, '## Rules\n- `src/**`: head rule\n')
    const calls: { url: string; init: RequestInit | undefined }[] = []
    const fetchImpl: PolicyFetch = async (url, init) => {
      calls.push({ url, init })
      return new Response(
        JSON.stringify({
          encoding: 'base64',
          content: Buffer.from('## Rules\n- `src/**`: api base rule\n').toString('base64'),
        }),
        { status: 200 },
      )
    }
    const source = await loadBaseReviewPolicy({
      cwd: tmpdir(),
      baseSha,
      github: {
        repo: 'owner/repo',
        token: 'test-token',
        ctx: { err: () => {}, env: {} },
        fetchImpl,
      },
    })
    expect(source.status).toBe('loaded')
    expect(source.policy.instructions).toEqual([{ glob: 'src/**', rule: 'api base rule' }])
    expect(calls[0]?.url).toContain(`/repos/owner/repo/contents/REVIEW.md?ref=${baseSha}`)
    expect(calls[0]?.init?.headers).toMatchObject({ Authorization: 'Bearer test-token' })
  })

  it('falls back to git when the contents API reports 404', async () => {
    const { dir, baseSha } = await repoWithPolicy(
      '## Rules\n- `src/**`: base rule\n',
      '## Rules\n- `src/**`: head rule\n',
    )
    const fetchImpl: PolicyFetch = async () => new Response('missing', { status: 404 })
    const source = await loadBaseReviewPolicy({
      cwd: dir,
      baseSha,
      github: {
        repo: 'owner/repo',
        token: 'test-token',
        ctx: { err: () => {}, env: {} },
        fetchImpl,
      },
    })
    expect(source.status).toBe('loaded')
    expect(source.policy.instructions).toEqual([{ glob: 'src/**', rule: 'base rule' }])
  })

  it('treats 404 as absent only when git confirms REVIEW.md is absent', async () => {
    const { dir, baseSha } = await repoWithPolicy(
      undefined,
      '## Rules\n- `src/**`: head rule\n',
    )
    const fetchImpl: PolicyFetch = async () => new Response('missing', { status: 404 })
    const source = await loadBaseReviewPolicy({
      cwd: dir,
      baseSha,
      github: {
        repo: 'owner/repo',
        token: 'test-token',
        ctx: { err: () => {}, env: {} },
        fetchImpl,
      },
    })
    expect(source.status).toBe('absent')
  })

  it('returns unavailable on 404 when git cannot resolve the base commit', async () => {
    const fetchImpl: PolicyFetch = async () => new Response('missing', { status: 404 })
    const source = await loadBaseReviewPolicy({
      cwd: tmpdir(),
      baseSha: 'a'.repeat(40),
      github: {
        repo: 'owner/repo',
        token: 'test-token',
        ctx: { err: () => {}, env: {} },
        fetchImpl,
      },
    })
    expect(source.status).toBe('unavailable')
    expect(source.detail).toContain('GitHub contents API returned 404')
  })

  it('falls back to git when the contents API fails non-404', async () => {
    const { dir, baseSha } = await repoWithPolicy(
      '## Rules\n- `src/**`: base rule\n',
      '## Rules\n- `src/**`: head rule\n',
    )
    const fetchImpl: PolicyFetch = async () => new Response('boom', { status: 500 })
    const source = await loadBaseReviewPolicy({
      cwd: dir,
      baseSha,
      github: {
        repo: 'owner/repo',
        token: 'test-token',
        ctx: { err: () => {}, env: {} },
        fetchImpl,
      },
    })
    expect(source.status).toBe('loaded')
    expect(source.policy.instructions).toEqual([{ glob: 'src/**', rule: 'base rule' }])
  })

  it('records unavailable when no valid base SHA is available', async () => {
    const source = await loadBaseReviewPolicy({ cwd: tmpdir(), baseSha: undefined })
    expect(source).toMatchObject({ status: 'unavailable', policy: {} })
  })

  it('throws on invalid base policy so the run fails closed', async () => {
    const { dir, baseSha } = await repoWithPolicy(
      'profiles: not-a-lens\n',
      '## Rules\n- `src/**`: head rule\n',
    )
    await expect(loadBaseReviewPolicy({ cwd: dir, baseSha })).rejects.toThrow(
      /unknown review profile/,
    )
  })
})
