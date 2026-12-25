import { describe, expect, it } from 'vitest'
import type { ExecFn, ExecResult } from '../../src/detect.js'
import { originFromRemote, parseGitRemote, resolveOrigin } from '../../src/onboarding/origin.js'
import {
  SECRET_NAME,
  buildGhSecretEnv,
  inspectSecretPrerequisites,
  listRepositorySecrets,
  setupGitHubSecret,
} from '../../src/onboarding/secrets.js'

const SENTINEL = 'sk-or-sentinel-secret-setup-never-leak'
const ORIGIN = originFromRemote({ host: 'github.com', repo: 'acme/widgets' })
const GHE_ORIGIN = originFromRemote({ host: 'ghe.example.com', repo: 'acme/widgets' })

interface Call {
  cmd: string
  args: string[]
  env: Record<string, string> | undefined
  opts: { baseEnv?: Record<string, string>; stdin?: string } | undefined
}

function ok(stdout = ''): ExecResult {
  return { code: 0, stdout, stderr: '' }
}

function fail(stderr = 'boom'): ExecResult {
  return { code: 1, stdout: '', stderr }
}

function makeExec(
  handler: (call: Call) => ExecResult | Promise<ExecResult> = () => ok(),
): { exec: ExecFn; calls: Call[] } {
  const calls: Call[] = []
  const exec: ExecFn = async (cmd, args, _timeoutMs, env, opts) => {
    const call = { cmd, args, env, opts }
    calls.push(call)
    return handler(call)
  }
  return { exec, calls }
}

function promptFrom(answers: boolean[]) {
  const questions: string[] = []
  const prompt = async (question: string) => {
    questions.push(question)
    const answer = answers.shift()
    if (answer === undefined) throw new Error('unexpected prompt')
    return answer ? 'yes' : 'no'
  }
  return { prompt, questions }
}

function secretHandler(secrets: Array<{ name: string; updatedAt?: string }> = []) {
  return (call: Call): ExecResult => {
    if (call.cmd === 'git' && call.args.includes('get-url')) {
      return ok('https://github.com/acme/widgets.git\n')
    }
    if (call.cmd === 'gh' && call.args[0] === 'auth') return ok()
    if (call.cmd === 'gh' && call.args[0] === 'secret' && call.args[1] === 'list') {
      return ok(JSON.stringify(secrets))
    }
    if (call.cmd === 'gh' && call.args[0] === 'secret' && call.args[1] === 'set') return ok()
    return fail('unexpected command')
  }
}

describe('origin resolution', () => {
  it('parses https, ssh, GHE, and .git remotes', () => {
    expect(parseGitRemote('https://github.com/acme/widgets.git')).toEqual({
      host: 'github.com',
      repo: 'acme/widgets',
    })
    expect(parseGitRemote('git@github.com:acme/widgets.git')).toEqual({
      host: 'github.com',
      repo: 'acme/widgets',
    })
    expect(parseGitRemote('https://ghe.example.com/acme/widgets')).toEqual({
      host: 'ghe.example.com',
      repo: 'acme/widgets',
    })
    expect(parseGitRemote('not a remote')).toBeUndefined()
  })

  it('discards credentials embedded in an https remote', () => {
    const parsed = parseGitRemote('https://ghp_SENTINEL@github.com/acme/widgets.git')
    expect(parsed).toEqual({ host: 'github.com', repo: 'acme/widgets' })
    const origin = originFromRemote(parsed as { host: string; repo: string })
    expect(JSON.stringify(origin)).not.toContain('ghp_SENTINEL')
    expect(origin.webBase).toBe('https://github.com')
  })

  it('resolveOrigin derives webBase and gh host env', async () => {
    const { exec } = makeExec((call) =>
      ok(call.args.includes('origin') ? 'git@ghe.example.com:acme/widgets.git\n' : ''),
    )
    const origin = await resolveOrigin('/tmp/repo', exec)
    expect(origin).toEqual({
      host: 'ghe.example.com',
      repo: 'acme/widgets',
      webBase: 'https://ghe.example.com',
      ghEnv: { GH_HOST: 'ghe.example.com' },
    })
  })

  it('resolveOrigin returns undefined with no origin or an unparseable remote', async () => {
    const missing = makeExec(() => fail('no such remote'))
    expect(await resolveOrigin('/tmp/repo', missing.exec)).toBeUndefined()
    const bad = makeExec(() => ok('file:///tmp/local-repo\n'))
    expect(await resolveOrigin('/tmp/repo', bad.exec)).toBeUndefined()
  })
})

describe('buildGhSecretEnv', () => {
  it('retains only allowlisted gh env and removes OPENROUTER_API_KEY', () => {
    const env = buildGhSecretEnv(
      {
        PATH: '/usr/bin',
        HOME: '/home/tester',
        GH_TOKEN: 'ghp_token',
        GITHUB_TOKEN: 'ghs_token',
        GH_CONFIG_DIR: '/home/tester/.config/gh',
        XDG_CONFIG_HOME: '/home/tester/.config',
        XDG_CACHE_HOME: '/home/tester/.cache',
        XDG_STATE_HOME: '/home/tester/.local/state',
        OPENROUTER_API_KEY: SENTINEL,
        AWS_SECRET_ACCESS_KEY: 'aws-secret-not-for-gh',
      },
      { GH_HOST: 'ghe.example.com' },
    )
    expect(env).toEqual({
      PATH: '/usr/bin',
      HOME: '/home/tester',
      GH_TOKEN: 'ghp_token',
      GITHUB_TOKEN: 'ghs_token',
      GH_CONFIG_DIR: '/home/tester/.config/gh',
      XDG_CONFIG_HOME: '/home/tester/.config',
      XDG_CACHE_HOME: '/home/tester/.cache',
      XDG_STATE_HOME: '/home/tester/.local/state',
      GH_HOST: 'ghe.example.com',
    })
    expect(env).not.toHaveProperty('OPENROUTER_API_KEY')
    expect(env).not.toHaveProperty('AWS_SECRET_ACCESS_KEY')
  })
})

describe('setupGitHubSecret', () => {
  it('writes once via stdin when absent and the user confirms', async () => {
    const { exec, calls } = makeExec(secretHandler())
    const { prompt, questions } = promptFrom([true])
    const out: string[] = []
    const result = await setupGitHubSecret({
      cwd: '/tmp/repo',
      env: { PATH: '/usr/bin', OPENROUTER_API_KEY: SENTINEL },
      exec,
      out: (line) => out.push(line),
      prompt,
      apiKey: SENTINEL,
      keySource: 'minted',
      keySummary: { limitUsd: 5, remainingUsd: 4.5, expiresAt: '2027-01-24T00:00:00Z' },
    })
    expect(result).toEqual({ kind: 'written' })
    expect(questions).toHaveLength(1)
    expect(questions[0]).toContain('github.com')
    expect(questions[0]).toContain('acme/widgets')
    expect(questions[0]).toContain(SECRET_NAME)
    expect(questions[0]).toContain('minted in this session')
    expect(questions[0]).toContain('limit $5.00')
    expect(questions[0]).toContain('remaining $4.50')

    const writes = calls.filter((c) => c.args[0] === 'secret' && c.args[1] === 'set')
    expect(writes).toHaveLength(1)
    expect(writes[0]?.args).toEqual(['secret', 'set', SECRET_NAME, '--repo', 'acme/widgets'])
    expect(writes[0]?.opts?.stdin).toBe(SENTINEL)
    expect(writes[0]?.env).toBeUndefined()
    expect(writes[0]?.opts?.baseEnv).not.toHaveProperty('OPENROUTER_API_KEY')
    expect(JSON.stringify(calls.map((c) => ({ cmd: c.cmd, args: c.args, env: c.env, baseEnv: c.opts?.baseEnv })))).not.toContain(SENTINEL)
    expect(JSON.stringify(result)).not.toContain(SENTINEL)
    expect(out.join('\n')).not.toContain(SENTINEL)
  })

  it('declines without writing and uses default no semantics via confirmPrompt', async () => {
    const { exec, calls } = makeExec(secretHandler())
    const { prompt } = promptFrom([false])
    const result = await setupGitHubSecret({
      cwd: '/tmp/repo',
      env: { PATH: '/usr/bin' },
      exec,
      out: () => undefined,
      prompt,
      apiKey: SENTINEL,
      keySource: 'shell',
      keySummary: {},
    })
    expect(result).toEqual({ kind: 'declined', existing: false })
    expect(calls.some((c) => c.args[1] === 'set')).toBe(false)
  })

  it('states absent key limit when summary is empty', async () => {
    const { exec } = makeExec(secretHandler())
    const { prompt, questions } = promptFrom([false])
    await setupGitHubSecret({
      cwd: '/tmp/repo',
      env: { PATH: '/usr/bin' },
      exec,
      out: () => undefined,
      prompt,
      apiKey: SENTINEL,
      keySource: 'shell',
      keySummary: {},
    })
    expect(questions[0]).toContain('existing shell key')
    expect(questions[0]).toContain('no finite key limit reported')
    expect(questions[0]).toContain('remaining spend not reported')
  })

  it('asks a second replacement question and leaves the secret untouched on no', async () => {
    const { exec, calls } = makeExec(
      secretHandler([{ name: SECRET_NAME, updatedAt: '2026-12-01T00:00:00Z' }]),
    )
    const { prompt, questions } = promptFrom([true, false])
    const result = await setupGitHubSecret({
      cwd: '/tmp/repo',
      env: { PATH: '/usr/bin' },
      exec,
      out: () => undefined,
      prompt,
      apiKey: SENTINEL,
      keySource: 'minted',
      keySummary: { limitUsd: 5 },
    })
    expect(result).toEqual({ kind: 'declined', existing: true })
    expect(questions).toHaveLength(2)
    expect(questions[1]).toContain('cannot be recovered')
    expect(questions[1]).toContain('overwrites')
    expect(questions[1]).toContain(SECRET_NAME)
    expect(calls.some((c) => c.args[1] === 'set')).toBe(false)
  })

  it('writes after both consents when the secret exists', async () => {
    const { exec, calls } = makeExec(
      secretHandler([{ name: SECRET_NAME, updatedAt: '2026-12-01T00:00:00Z' }]),
    )
    const { prompt, questions } = promptFrom([true, true])
    const result = await setupGitHubSecret({
      cwd: '/tmp/repo',
      env: { PATH: '/usr/bin' },
      exec,
      out: () => undefined,
      prompt,
      apiKey: SENTINEL,
      keySource: 'shell',
      keySummary: { limitUsd: 5 },
    })
    expect(result).toEqual({ kind: 'written' })
    expect(questions).toHaveLength(2)
    expect(calls.filter((c) => c.args[1] === 'set')).toHaveLength(1)
  })

  it('skips the write when existing-secret listing fails', async () => {
    const { exec, calls } = makeExec((call) => {
      if (call.cmd === 'git') return ok('https://github.com/acme/widgets.git')
      if (call.cmd === 'gh' && call.args[0] === 'auth') return ok()
      if (call.cmd === 'gh' && call.args[1] === 'list') return fail('permission denied')
      return ok()
    })
    const { prompt, questions } = promptFrom([])
    const result = await setupGitHubSecret({
      cwd: '/tmp/repo',
      env: { PATH: '/usr/bin' },
      exec,
      out: () => undefined,
      prompt,
      apiKey: SENTINEL,
      keySource: 'shell',
      keySummary: {},
    })
    expect(result).toMatchObject({ kind: 'skipped' })
    expect(questions).toHaveLength(0)
    expect(calls.some((c) => c.args[1] === 'set')).toBe(false)
  })

  it('skips with guidance when origin is missing', async () => {
    const { exec, calls } = makeExec((call) => {
      if (call.cmd === 'git') return fail('no origin')
      return ok()
    })
    const { prompt, questions } = promptFrom([])
    const result = await setupGitHubSecret({
      cwd: '/tmp/repo',
      env: { PATH: '/usr/bin' },
      exec,
      out: () => undefined,
      prompt,
      apiKey: SENTINEL,
      keySource: 'shell',
      keySummary: {},
    })
    expect(result).toMatchObject({ kind: 'skipped', reason: expect.stringContaining('origin') })
    expect(result.kind === 'skipped' && result.guidance.length > 0).toBe(true)
    expect(questions).toHaveLength(0)
    expect(calls.some((c) => c.args[1] === 'set')).toBe(false)
  })

  it('skips with guidance when gh is not authenticated', async () => {
    const { exec, calls } = makeExec((call) => {
      if (call.cmd === 'git') return ok('https://github.com/acme/widgets.git')
      if (call.cmd === 'gh' && call.args[0] === 'auth') return fail('not logged in')
      return ok()
    })
    const { prompt, questions } = promptFrom([])
    const result = await setupGitHubSecret({
      cwd: '/tmp/repo',
      env: { PATH: '/usr/bin' },
      exec,
      out: () => undefined,
      prompt,
      apiKey: SENTINEL,
      keySource: 'shell',
      keySummary: {},
    })
    expect(result).toMatchObject({ kind: 'skipped', reason: 'gh is not authenticated' })
    expect(result.kind === 'skipped' && result.guidance).toContain('gh auth login')
    expect(questions).toHaveLength(0)
    expect(calls.some((c) => c.args[1] === 'set')).toBe(false)
  })

  it('preserves GHE host env in the sanitized env for list and set', async () => {
    const { exec, calls } = makeExec(secretHandler())
    const { prompt } = promptFrom([true])
    const result = await setupGitHubSecret({
      cwd: '/tmp/repo',
      env: { PATH: '/usr/bin', OPENROUTER_API_KEY: SENTINEL },
      exec,
      out: () => undefined,
      prompt,
      origin: GHE_ORIGIN,
      apiKey: SENTINEL,
      keySource: 'shell',
      keySummary: {},
    })
    expect(result).toEqual({ kind: 'written' })
    const ghCalls = calls.filter((c) => c.cmd === 'gh')
    expect(ghCalls.length).toBeGreaterThanOrEqual(3)
    for (const call of ghCalls) {
      expect(call.env).toBeUndefined()
      expect(call.opts?.baseEnv?.GH_HOST).toBe('ghe.example.com')
      expect(call.opts?.baseEnv).not.toHaveProperty('OPENROUTER_API_KEY')
    }
  })

  it('reports a failed write without echoing gh stderr or the sentinel', async () => {
    const { exec } = makeExec((call) => {
      if (call.cmd === 'git') return ok('https://github.com/acme/widgets.git')
      if (call.cmd === 'gh' && call.args[0] === 'auth') return ok()
      if (call.cmd === 'gh' && call.args[1] === 'list') return ok('[]')
      if (call.cmd === 'gh' && call.args[1] === 'set') {
        return fail(`fatal: echoed input ${SENTINEL}`)
      }
      return ok()
    })
    const { prompt } = promptFrom([true])
    const result = await setupGitHubSecret({
      cwd: '/tmp/repo',
      env: { PATH: '/usr/bin' },
      exec,
      out: () => undefined,
      prompt,
      apiKey: SENTINEL,
      keySource: 'shell',
      keySummary: {},
    })
    expect(result.kind).toBe('failed')
    expect(JSON.stringify(result)).not.toContain(SENTINEL)
    expect(JSON.stringify(result)).not.toContain('fatal')
  })

  it('sanitizes a thrown exec error that includes the sentinel', async () => {
    const { exec } = makeExec((call) => {
      if (call.cmd === 'git') return ok('https://github.com/acme/widgets.git')
      if (call.cmd === 'gh' && call.args[0] === 'auth') return ok()
      if (call.cmd === 'gh' && call.args[1] === 'list') return ok('[]')
      throw new Error(`exec exploded with ${SENTINEL}`)
    })
    const { prompt } = promptFrom([true])
    const result = await setupGitHubSecret({
      cwd: '/tmp/repo',
      env: { PATH: '/usr/bin' },
      exec,
      out: () => undefined,
      prompt,
      apiKey: SENTINEL,
      keySource: 'shell',
      keySummary: {},
    })
    expect(result.kind).toBe('failed')
    expect(JSON.stringify(result)).not.toContain(SENTINEL)
    expect(JSON.stringify(result)).not.toContain('exploded')
  })
})

describe('inspectSecretPrerequisites and listRepositorySecrets', () => {
  it('reports unavailable when gh auth fails', async () => {
    const { exec } = makeExec((call) => {
      if (call.cmd === 'git') return ok('https://github.com/acme/widgets.git')
      return fail('nope')
    })
    const result = await inspectSecretPrerequisites({
      cwd: '/tmp/repo',
      env: { PATH: '/usr/bin' },
      exec,
    })
    expect(result.available).toBe(false)
    expect(result.reason).toBe('gh is not authenticated')
    expect(result.origin?.repo).toBe('acme/widgets')
  })

  it('returns parsed secret list and fails on malformed payloads', async () => {
    const ready = makeExec(secretHandler([{ name: 'OPENROUTER_API_KEY' }]))
    const listed = await listRepositorySecrets({
      env: { PATH: '/usr/bin' },
      exec: ready.exec,
      origin: ORIGIN,
    })
    expect(listed).toEqual({ ok: true, secrets: [{ name: 'OPENROUTER_API_KEY' }] })

    const bad = makeExec(() => ok('{"not":"an-array"}'))
    expect(
      await listRepositorySecrets({ env: {}, exec: bad.exec, origin: ORIGIN }),
    ).toEqual({ ok: false })

    const badEntry = makeExec(() => ok('[{"updatedAt":"2026-01-01"}]'))
    expect(
      await listRepositorySecrets({ env: {}, exec: badEntry.exec, origin: ORIGIN }),
    ).toEqual({ ok: false })
  })
})
