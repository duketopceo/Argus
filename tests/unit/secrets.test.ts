import { describe, expect, it } from 'vitest'
import type { ExecFn, ExecResult } from '../../src/detect.js'
import { DecisionClient } from '../../src/vision/decisions.js'
import {
  materializeMergeBaseDiff,
  MAX_CANDIDATES,
  scanDiffForSecrets,
  scanSecrets,
} from '../../src/review/secrets.js'
import { parseCodeReview } from '../../src/cli.js'
import { originFromRemote, parseGitRemote, resolveOrigin } from '../../src/onboarding/origin.js'
import {
  SECRET_NAME,
  buildGhSecretEnv,
  inspectSecretPrerequisites,
  listRepositorySecrets,
  setupGitHubSecret,
} from '../../src/onboarding/secrets.js'

// Credential-shaped literals are built by concatenation — a static
// provider-shaped string trips GitHub push protection.
const SK_LIVE = `sk${'_live_'}${'Fixt'.repeat(6)}`
const SK_LIVE_REMOVED = `sk${'_live_'}${'dead'.repeat(6)}`
const AKIA = `AKIA${'IOSFODNN7EXAMPLE'}`

const DIFF = [
  'diff --git a/docs/keys.md b/docs/keys.md',
  '--- a/docs/keys.md',
  '+++ b/docs/keys.md',
  '@@ -1,2 +1,3 @@',
  ' existing context line',
  `+AWS example: ${AKIA} is documented`,
  '+more context',
  'diff --git a/.env.production b/.env.production',
  '--- /dev/null',
  '+++ b/.env.production',
  '@@ -0,0 +1,2 @@',
  `+STRIPE_KEY=${SK_LIVE}`,
  '+OTHER=value',
  `-REMOVED_KEY=${SK_LIVE_REMOVED}`,
].join('\n')

function jevClient(noulByIdx: number[]): DecisionClient {
  const f = (async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as {
      questions: Record<string, unknown>
    }
    const answers: Record<string, { noul: number }> = {}
    Object.keys(body.questions).forEach((id) => {
      const idx = parseInt(id.replace('cand_', ''), 10)
      answers[id] = { noul: noulByIdx[idx] ?? 0 }
    })
    return new Response(
      JSON.stringify({
        answers,
        model: 'typesafe/jev-1.13-20260917',
        usage: { input_tokens: 100, output_tokens: 10, cost: 0.00001 },
      }),
      { status: 200 },
    )
  }) as unknown as typeof fetch
  return new DecisionClient({ apiKey: 'k', fetch: f })
}

function failingClient(): DecisionClient {
  const f = (async () => new Response('nope', { status: 503 })) as unknown as typeof fetch
  return new DecisionClient({ apiKey: 'k', fetch: f })
}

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

describe('scanDiffForSecrets', () => {
  it('finds secret-shaped literals on added lines with file+line positions', () => {
    const cands = scanDiffForSecrets(DIFF)
    expect(cands).toHaveLength(2)
    expect(cands[0]).toMatchObject({ file: 'docs/keys.md', line: 2, patternClass: 'aws-access-key' })
    expect(cands[1]).toMatchObject({
      file: '.env.production',
      line: 1,
      patternClass: 'stripe-live',
    })
  })

  it('does not scan removed or context lines', () => {
    const cands = scanDiffForSecrets(DIFF)
    expect(cands.every((c) => !c.literal.includes('dead'))).toBe(true)
  })

  it('masks the literal inside contextExcerpt', () => {
    const cands = scanDiffForSecrets(DIFF)
    expect(cands[1]?.contextExcerpt).toContain('***')
    expect(cands[1]?.contextExcerpt).not.toContain(SK_LIVE)
  })

  it('treats +++/--- lines inside a hunk as content, not file headers', () => {
    // A diff line adding `++ x` reads `+++ x` — the pre-hunk-zone parser
    // must not mistake it for a `+++ b/` header and zero out `file`,
    // which would skip every later added line in that file.
    const diff = [
      'diff --git a/x.ts b/x.ts',
      '--- a/x.ts',
      '+++ b/x.ts',
      '@@ -1,2 +1,4 @@',
      ' ctx',
      '--- old double-dash content',
      '+++ new double-plus content',
      `+STRIPE_KEY=${SK_LIVE}`,
    ].join('\n')
    const cands = scanDiffForSecrets(diff)
    expect(cands).toHaveLength(1)
    expect(cands[0]).toMatchObject({ file: 'x.ts', line: 3, patternClass: 'stripe-live' })
  })

  it('carries the raw line for Jev state even when context contains ***', () => {
    const diff = [
      'diff --git a/x.md b/x.md',
      '--- a/x.md',
      '+++ b/x.md',
      '@@ -1,1 +1,1 @@',
      `+note *** STRIPE_KEY=${SK_LIVE}`,
    ].join('\n')
    const cands = scanDiffForSecrets(diff)
    expect(cands).toHaveLength(1)
    expect(cands[0]?.rawText).toContain(SK_LIVE)
    expect(cands[0]?.contextExcerpt).not.toContain(SK_LIVE)
  })

  it('detects private keys, github pats, slack tokens, jwt, generic assignments', () => {
    const diff = [
      '+++ b/f.txt',
      '@@ -0,0 +1,6 @@',
      '+-----BEGIN OPENSSH PRIVATE KEY-----',
      `+tok = ghp_${'abcdefghijklmnopqrstuvwxyz0123456789'}`,
      `+x = xoxb-${'123456789012-abcdefghij'}`,
      `+jwt = eyJ${'hbGciOiJIUzI1NiJ9'}.eyJ${'zdWIiOiIxMjM0NTY3ODkwIn0'}.${'abc123def456'}`,
      '+api_key = "abcd1234efgh5678"',
      '+password = "hunter2"',
    ].join('\n')
    const cands = scanDiffForSecrets(diff)
    const classes = cands.map((c) => c.patternClass)
    expect(classes).toContain('private-key')
    expect(classes).toContain('github-pat')
    expect(classes).toContain('slack-token')
    expect(classes).toContain('jwt')
    expect(classes).toContain('generic-assignment')
    // hunter2 is 7 chars — below the 12-char generic-assignment floor.
    expect(cands.filter((c) => c.literal === 'hunter2')).toHaveLength(0)
  })
})

describe('scanSecrets', () => {
  it('Jev below threshold → suppressed audit record, no finding', async () => {
    const r = await scanSecrets({
      diff: DIFF,
      client: jevClient([0.03, 0.03]),
      threshold: 0.3,
    })
    expect(r.findings).toHaveLength(0)
    expect(r.records).toHaveLength(2)
    expect(r.records.every((rec) => rec.suppressed === true && rec.adjudicated)).toBe(true)
    expect(JSON.stringify(r)).not.toContain(AKIA)
    expect(JSON.stringify(r)).not.toContain(SK_LIVE)
  })

  it('Jev at/above threshold → masked bug finding', async () => {
    const r = await scanSecrets({
      diff: DIFF,
      client: jevClient([0.03, 0.85]),
      threshold: 0.3,
    })
    expect(r.findings).toHaveLength(1)
    expect(r.findings[0]).toMatchObject({ file: '.env.production', severity: 'bug' })
    // KTD2 — adjudicated pLive carries onto the finding as `p` so the
    // review-event gate sees secrets verdicts.
    expect(r.findings[0].p).toBe(0.85)
    expect(r.records[0]?.suppressed).toBe(true)
    expect(r.records[1]?.pLive).toBe(0.85)
    expect(JSON.stringify(r.findings)).not.toContain(SK_LIVE)
  })

  it('Jev failure → every candidate unadjudicated risk finding, nothing suppressed', async () => {
    const r = await scanSecrets({ diff: DIFF, client: failingClient() })
    expect(r.findings).toHaveLength(2)
    expect(r.findings.every((f) => f.severity === 'risk' && f.p === undefined)).toBe(true)
    expect(r.records.every((rec) => rec.adjudicated === false && rec.suppressed === undefined)).toBe(
      true,
    )
  })

  it('no client (decisionModel unset) → regex-only unadjudicated mode', async () => {
    const r = await scanSecrets({ diff: DIFF })
    expect(r.findings).toHaveLength(2)
    expect(r.records.every((rec) => rec.adjudicated === false)).toBe(true)
  })

  it('caps candidates at MAX_CANDIDATES, reports overflow + a synthetic finding', async () => {
    const many = Array.from(
      { length: MAX_CANDIDATES + 25 },
      (_, i) => `+token = "abcd1234efgh5678ijkl${i}"`,
    )
    const diff = ['+++ b/f.txt', '@@ -0,0 +1,75 @@', ...many].join('\n')
    const r = await scanSecrets({ diff })
    expect(r.records).toHaveLength(MAX_CANDIDATES)
    expect(r.overflow).toBe(25)
    // 50 unadjudicated candidates + 1 overflow finding — the over-cap gap
    // must be visible to reviewers, not just counted.
    const overflowFinding = r.findings.find((f) => f.file === '-')
    expect(overflowFinding?.severity).toBe('risk')
    expect(overflowFinding?.message).toContain('25')
  })
})

describe('materializeMergeBaseDiff', () => {
  it('returns the git diff when the base object exists', async () => {
    const exec: ExecFn = async (_cmd, args) => {
      if (args.includes('cat-file')) return { code: 0, stdout: '', stderr: '' }
      if (args.includes('diff')) {
        // Ambient gitconfig (noprefix/dstPrefix/mnemonicPrefix) rewrites
        // the `+++ b/` headers the lane parses — the scan surface must be
        // pinned; quotePath=false keeps non-ASCII paths raw.
        const argv = args.join(' ')
        for (const pin of [
          'diff.mnemonicPrefix=false',
          'diff.noprefix=false',
          'diff.srcPrefix=a/',
          'diff.dstPrefix=b/',
          'core.quotePath=false',
        ]) {
          expect(argv).toContain(pin)
        }
        return { code: 0, stdout: 'diff body', stderr: '' }
      }
      return { code: 1, stdout: '', stderr: 'unexpected' }
    }
    const r = await materializeMergeBaseDiff({ cwd: '/x', baseSha: 'abc123', exec })
    expect(r).toEqual({ diff: 'diff body' })
  })

  it('fetches a missing base with token env, never in argv', async () => {
    let sawFetch = false
    const exec: ExecFn = async (_cmd, args, _t, env) => {
      if (args.includes('cat-file')) return { code: 1, stdout: '', stderr: '' }
      if (args.includes('fetch')) {
        sawFetch = true
        expect(args.join(' ')).not.toContain('x-access-token')
        // The credential itself must not ride argv either (e.g. tok@host).
        expect(args.join(' ')).not.toContain('tok')
        const b64 = env?.GIT_CONFIG_VALUE_0?.split(' ').pop() ?? ''
        expect(Buffer.from(b64, 'base64').toString()).toBe('x-access-token:tok')
        return { code: 0, stdout: '', stderr: '' }
      }
      if (args.includes('diff')) return { code: 0, stdout: 'd', stderr: '' }
      return { code: 1, stdout: '', stderr: '' }
    }
    const r = await materializeMergeBaseDiff({ cwd: '/x', baseSha: 'abc123', token: 'tok', exec })
    expect(sawFetch).toBe(true)
    expect(r).toEqual({ diff: 'd' })
  })

  it('missing base + no token → skipped reason, zero silent loss', async () => {
    const exec: ExecFn = async () => ({ code: 1, stdout: '', stderr: '' })
    const r = await materializeMergeBaseDiff({ cwd: '/x', baseSha: 'abc123', exec })
    expect(r).toMatchObject({ skipped: expect.stringContaining('abc123') })
  })

  it('fetch failure → skipped reason', async () => {
    const exec: ExecFn = async () => ({ code: 1, stdout: '', stderr: 'fetch failed' })
    const r = await materializeMergeBaseDiff({ cwd: '/x', baseSha: 'abc123', token: 't', exec })
    expect(r).toMatchObject({ skipped: expect.any(String) })
  })
})

describe('secret finding wording (U6, R4)', () => {
  const NO_EMOJI = /\p{Extended_Pictographic}/u
  // Strip the explicit severity so parseCodeReview derives it from the text,
  // as it would for a message that lost its field.
  const derived = (message: string) =>
    parseCodeReview(JSON.stringify({ verdict: 'needs_changes', findings: [{ file: 'a', line: 1, message }] }))
      .findings[0]!.severity

  it('uses severity words, never emoji or em-dashes, and still derives the same severity', async () => {
    const adjudicated = await scanSecrets({ diff: DIFF, client: jevClient([0.03, 0.85]), threshold: 0.3 })
    const unadjudicated = await scanSecrets({ diff: DIFF })
    const many = Array.from({ length: MAX_CANDIDATES + 1 }, (_, i) => `+token = "abcd1234efgh5678ijkl${i}"`)
    const overflow = await scanSecrets({ diff: ['+++ b/f.txt', '@@ -0,0 +1,51 @@', ...many].join('\n') })
    const findings = [
      ...adjudicated.findings,
      ...unadjudicated.findings,
      overflow.findings.find((f) => f.file === '-')!,
    ]
    expect(findings.map((f) => f.severity)).toEqual(['bug', 'risk', 'risk', 'risk'])
    for (const f of findings) {
      expect(f.message).not.toMatch(NO_EMOJI)
      expect(f.message).not.toContain('\u2014')
      expect(f.message).toMatch(new RegExp(`^L\\d+: ${f.severity}: `))
      expect(derived(f.message)).toBe(f.severity)
    }
  })
})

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

  it('sets GH_HOST explicitly for github.com origins too', () => {
    expect(ORIGIN.ghEnv).toEqual({ GH_HOST: 'github.com' })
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

describe('buildGhSecretEnv platform and casing', () => {
  it('retains Windows profile vars and enterprise tokens and maps case-insensitive names', () => {
    const env = buildGhSecretEnv(
      {
        Path: 'C:\\Windows\\System32',
        Home: 'C:\\Users\\tester',
        UserProfile: 'C:\\Users\\tester',
        AppData: 'C:\\Users\\tester\\AppData\\Roaming',
        gh_token: 'ghp_token',
        GH_ENTERPRISE_TOKEN: 'ghp_enterprise',
        openrouter_api_key: SENTINEL,
        OPENROUTER_API_KEY: SENTINEL,
      },
      { GH_HOST: 'github.com' },
    )
    expect(env).toEqual({
      PATH: 'C:\\Windows\\System32',
      HOME: 'C:\\Users\\tester',
      USERPROFILE: 'C:\\Users\\tester',
      APPDATA: 'C:\\Users\\tester\\AppData\\Roaming',
      GH_TOKEN: 'ghp_token',
      GH_ENTERPRISE_TOKEN: 'ghp_enterprise',
      GH_HOST: 'github.com',
    })
    expect(JSON.stringify(env)).not.toContain(SENTINEL)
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

  it('reports gh CLI unavailable when the binary cannot spawn', async () => {
    const exec: ExecFn = async (cmd) => {
      if (cmd === 'git') return { code: 0, stdout: 'https://github.com/acme/widgets.git\n', stderr: '' }
      return { code: 127, stdout: '', stderr: 'spawn gh ENOENT', spawnError: true }
    }
    const result = await inspectSecretPrerequisites({
      cwd: '/tmp/repo',
      env: { PATH: '/usr/bin' },
      exec,
    })
    expect(result.available).toBe(false)
    expect(result.ghAuth).toBeUndefined()
    expect(result.reason).toBe('gh CLI is not available')
  })

  it('reports gh CLI unavailable when spawn stderr says command not found', async () => {
    const exec: ExecFn = async (cmd) => {
      if (cmd === 'git') return { code: 0, stdout: 'https://github.com/acme/widgets.git\n', stderr: '' }
      return { code: 127, stdout: '', stderr: 'gh: command not found' }
    }
    const result = await inspectSecretPrerequisites({
      cwd: '/tmp/repo',
      env: { PATH: '/usr/bin' },
      exec,
    })
    expect(result.available).toBe(false)
    expect(result.ghAuth).toBeUndefined()
    expect(result.reason).toBe('gh CLI is not available')
  })

  it('checks gh auth for the origin host with the scrubbed host env', async () => {
    const { exec, calls } = makeExec(secretHandler())
    const result = await inspectSecretPrerequisites({
      cwd: '/tmp/repo',
      env: { PATH: '/usr/bin', OPENROUTER_API_KEY: SENTINEL },
      exec,
    })
    expect(result.available).toBe(true)
    const auth = calls.find((c) => c.cmd === 'gh' && c.args[0] === 'auth')
    expect(auth?.args).toEqual(['auth', 'status', '--hostname', 'github.com', '--active'])
    expect(auth?.opts?.baseEnv?.GH_HOST).toBe('github.com')
    expect(auth?.opts?.baseEnv).not.toHaveProperty('OPENROUTER_API_KEY')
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
