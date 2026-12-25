import { describe, expect, it } from 'vitest'
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { main } from '../../src/cli.js'
import type { ExecFn, ExecResult } from '../../src/detect.js'
import type { VisionClient } from '../../src/engine/loop.js'
import type { CallCost, CallKind } from '../../src/vision/cost.js'
import type { JsonSchema, Message } from '../../src/vision/openrouter.js'
import type { ProviderRules } from '../../src/config.js'
import { renderPrBody } from '../../src/onboarding/pr.js'

const SECRET = 'sk-or-v1-SENTINEL-do-not-leak'
const PR_URL = 'https://github.com/acme/widgets/pull/7'
const HEAD_SHA = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const PARENT_SHA = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
const RECEIPT_DIFF = [
  'diff --git a/src/head.ts b/src/head.ts',
  'new file mode 100644',
  '--- /dev/null',
  '+++ b/src/head.ts',
  '@@ -0,0 +1 @@',
  '+export const head = 1',
  '',
].join('\n')
const SHELL_KEY = 'sk-or-shell-pr-sentinel'
const MIN_ENV = { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '' }
const NOW = Date.parse('2026-12-25T12:00:00.000Z')
const EXPIRY = '2027-01-20T00:00:00.000Z'

interface Call {
  cmd: string
  args: string[]
  env: Record<string, string> | undefined
  baseEnv: Record<string, string> | undefined
  stdin: string | undefined
}

interface World {
  origin?: string
  openPr?: string
  localBranch?: boolean
  remoteBranch?: boolean
  noGh?: boolean
  defaultRef?: string
  ghAuth?: boolean
  secrets?: { name: string; updatedAt?: string }[]
  secretSetFail?: boolean
  receipt?: boolean
}

/** A scripted git/gh. Writes to the worktree dir are real files, so tests can read them. */
function fakeExec(world: World): { exec: ExecFn; calls: Call[]; bodies: string[] } {
  const calls: Call[] = []
  const bodies: string[] = []
  const ok = (stdout = ''): ExecResult => ({ code: 0, stdout, stderr: '' })
  const fail = (code = 1, stderr = 'fail'): ExecResult => ({ code, stdout: '', stderr })
  const exec: ExecFn = async (cmd, args, _t, env, opts) => {
    calls.push({
      cmd,
      args,
      env,
      baseEnv: opts?.baseEnv !== undefined ? { ...opts.baseEnv } : undefined,
      stdin: opts?.stdin,
    })
    const a = args.join(' ')
    if (cmd === 'gh') {
      if (world.noGh === true)
        return { code: 127, stdout: '', stderr: 'not found', spawnError: true }
      if (a.startsWith('auth status')) {
        return world.ghAuth === false ? fail(1, 'not logged in') : ok()
      }
      if (a.startsWith('secret list')) {
        return ok(JSON.stringify(world.secrets ?? []))
      }
      if (a.startsWith('secret set')) {
        return world.secretSetFail === true ? fail(1, 'denied') : ok()
      }
      if (a.startsWith('pr list')) {
        return ok(JSON.stringify(world.openPr !== undefined ? [{ url: world.openPr }] : []))
      }
      if (a.startsWith('pr create')) {
        const f = args[args.indexOf('--body-file') + 1] as string
        bodies.push(await readFile(f, 'utf8'))
        return ok(`${PR_URL}\n`)
      }
      return fail()
    }
    // git
    if (world.receipt === true) {
      if (a.includes('rev-parse --is-inside-work-tree')) return ok('true\n')
      if (a.includes('rev-parse --verify HEAD')) return ok(`${HEAD_SHA}\n`)
      if (a.includes('rev-list --parents')) return ok(`${HEAD_SHA} ${PARENT_SHA}\n`)
      if (a.includes('rev-parse HEAD')) return ok(`${HEAD_SHA}\n`)
      if (a.includes('rev-parse --verify ') && a.includes('^{commit}')) return ok(`${PARENT_SHA}\n`)
      if (a.includes(' diff ')) return ok(RECEIPT_DIFF)
    }
    if (a.includes('remote get-url origin')) {
      return world.origin !== undefined ? ok(`${world.origin}\n`) : fail(2)
    }
    if (a.includes('symbolic-ref')) {
      return world.defaultRef !== undefined ? ok(`${world.defaultRef}\n`) : fail()
    }
    if (a.includes('rev-parse --verify')) return world.localBranch === true ? ok('abc\n') : fail(1)
    if (a.includes('ls-remote')) return world.remoteBranch === true ? ok('abc\trefs\n') : fail(2)
    if (a.includes('worktree add')) return ok()
    return ok()
  }
  return { exec, calls, bodies }
}

async function repoDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'argus-initpr-'))
}

async function run(
  argv: string[],
  world: World,
  cwd: string,
): Promise<{ code: number; out: string; err: string; calls: Call[]; bodies: string[] }> {
  const f = fakeExec(world)
  const out: string[] = []
  const err: string[] = []
  const code = await main(['init', ...argv], {
    cwd,
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    isTTY: false,
    isInteractive: false,
    env: { PATH: '/nonexistent', OPENROUTER_API_KEY: SECRET },
    exec: f.exec,
  })
  return { code, out: out.join('\n'), err: err.join('\n'), calls: f.calls, bodies: f.bodies }
}

class StubClient implements VisionClient {
  constructor(private fail = false) {}
  async complete(opts: {
    model: string
    messages: Message[]
    schema?: JsonSchema
    provider?: ProviderRules
    kind?: CallKind
  }): Promise<{ id: string; content: string; cost: CallCost; model: string }> {
    if (this.fail) throw new Error('stub model failure')
    return {
      id: 'stub',
      content: JSON.stringify({ summary: 'ok', verdict: 'pass', findings: [] }),
      cost: {
        model: opts.model,
        provider: 'stub',
        tokens: 10,
        costUsd: 0.001,
        kind: opts.kind ?? 'code',
      },
      model: opts.model,
    }
  }
}

function fakeFetch(opts: { keyStatus?: number; exchangeKey?: string } = {}): {
  fetch: (input: string, _init?: RequestInit) => Promise<Response>
  urls: string[]
} {
  const urls: string[] = []
  return {
    urls,
    fetch: async (input, _init) => {
      const url = String(input)
      urls.push(url)
      if (url.endsWith('/auth/keys')) {
        return new Response(JSON.stringify({ key: opts.exchangeKey ?? 'sk-or-minted-pr-sentinel' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (url.endsWith('/api/v1/key')) {
        if ((opts.keyStatus ?? 200) !== 200) {
          return new Response('rejected', { status: opts.keyStatus ?? 401 })
        }
        return new Response(
          JSON.stringify({
            data: { limit: 5, limit_remaining: 4.5, expires_at: EXPIRY, is_free_tier: false },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      if (url.includes('/api/v1/models/')) {
        return new Response(JSON.stringify({ data: { endpoints: [{ name: 'stub' }] } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      throw new Error(`unexpected fetch ${url}`)
    },
  }
}

async function runInteractive(
  argv: string[],
  world: World,
  cwd: string,
  opts: {
    env?: NodeJS.ProcessEnv
    promptAnswers?: string[]
    clientFail?: boolean
    keyStatus?: number
    fetchImpl?: ReturnType<typeof fakeFetch>
  } = {},
): Promise<{
  code: number
  out: string
  err: string
  calls: Call[]
  bodies: string[]
  prompts: string[]
  fetchUrls: string[]
}> {
  const f = fakeExec(world)
  const fetchImpl = opts.fetchImpl ?? fakeFetch({ ...(opts.keyStatus !== undefined ? { keyStatus: opts.keyStatus } : {}) })
  const out: string[] = []
  const err: string[] = []
  const prompts: string[] = []
  const answers = [...(opts.promptAnswers ?? [])]
  const code = await main(['init', ...argv], {
    cwd,
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    isTTY: true,
    isInteractive: true,
    env: { ...MIN_ENV, ...opts.env },
    exec: f.exec,
    fetch: fetchImpl.fetch,
    now: () => NOW,
    prompt: async (q) => {
      prompts.push(q)
      return answers.shift() ?? ''
    },
    openBrowser: async () => false,
    createClient: () => new StubClient(opts.clientFail === true),
  })
  return {
    code,
    out: out.join('\n'),
    err: err.join('\n'),
    calls: f.calls,
    bodies: f.bodies,
    prompts,
    fetchUrls: fetchImpl.urls,
  }
}

async function interactiveRepo(): Promise<string> {
  const cwd = await repoDir()
  await writeFile(join(cwd, 'argus-reviewer.config.json'), JSON.stringify({ decisionModel: '' }), 'utf8')
  return cwd
}


const WORLD: World = { origin: 'git@github.com:acme/widgets.git', defaultRef: 'origin/main' }
const INTERACTIVE_WORLD: World = { ...WORLD, receipt: true }
const gitArgs = (calls: Call[], needle: string): string[][] =>
  calls
    .filter((c) => c.cmd === 'git' && c.args.slice(2).join(' ').startsWith(needle))
    .map((c) => c.args)

describe('init --pr', () => {
  it('branches, commits the scaffold in a separate worktree, pushes and opens the PR', async () => {
    const cwd = await repoDir()
    const r = await run(['--pr'], WORLD, cwd)
    expect(r.code).toBe(0)
    expect(r.out).toContain(PR_URL)
    const wt = gitArgs(r.calls, 'worktree add')[0] as string[]
    expect(wt).toContain('argus/onboarding')
    expect(wt).toContain('origin/main')
    expect(gitArgs(r.calls, 'commit')).toHaveLength(1)
    expect(gitArgs(r.calls, 'push')[0]).toEqual(
      expect.arrayContaining(['push', '-u', 'origin', 'argus/onboarding']),
    )
    const create = r.calls.find((c) => c.cmd === 'gh' && c.args[1] === 'create') as Call
    expect(create.args).toEqual(
      expect.arrayContaining([
        '--repo',
        'acme/widgets',
        '--head',
        'argus/onboarding',
        '--base',
        'main',
      ]),
    )
    // The user's checkout is never written to.
    expect(existsSync(join(cwd, '.github'))).toBe(false)
    expect(existsSync(join(cwd, 'argus-reviewer.config.ts'))).toBe(false)
  })

  it('stages exactly the scaffold paths', async () => {
    const r = await run(['--pr'], WORLD, await repoDir())
    const add = gitArgs(r.calls, 'add ')[0] as string[]
    expect(add.slice(add.indexOf('--') + 1).sort()).toEqual([
      '.github/workflows/argus-mention.yml',
      '.github/workflows/argus-reviewer.yml',
      'argus-reviewer.config.ts',
      'tests/argus/smoke.test.ts',
    ])
  })

  it('PR body carries checklist, provider statement, budget and stop path', async () => {
    const r = await run(['--pr'], WORLD, await repoDir())
    const body = r.bodies[0] as string
    expect(body).toContain('OPENROUTER_API_KEY')
    expect(body).toContain(
      'https://github.com/acme/widgets/settings/secrets/actions/new?name=OPENROUTER_API_KEY',
    )
    expect(body).toContain('sent to provider')
    expect(body).toContain('default budget')
    expect(body).toContain('$1/run cap')
    expect(body).toContain('how to stop')
    expect(body).toMatch(/uninstall|remove/i)
    expect(body).toContain('.github/workflows/argus-reviewer.yml')
  })

  it('GHE origin: gh calls carry GH_HOST and the secrets link uses the GHE web base', async () => {
    const r = await run(
      ['--pr'],
      { ...WORLD, origin: 'git@ghe.corp.example:acme/widgets.git' },
      await repoDir(),
    )
    expect(r.code).toBe(0)
    const ghCalls = r.calls.filter((c) => c.cmd === 'gh')
    expect(ghCalls.length).toBeGreaterThan(0)
    for (const c of ghCalls) {
      expect(c.env?.GH_HOST).toBe('ghe.corp.example')
    }
    expect(r.bodies[0]).toContain(
      'https://ghe.corp.example/acme/widgets/settings/secrets/actions/new?name=OPENROUTER_API_KEY',
    )
  })

  it('github.com origin: gh calls explicitly target github.com with GH_HOST', async () => {
    const r = await run(['--pr'], WORLD, await repoDir())
    expect(r.code).toBe(0)
    const ghCalls = r.calls.filter((c) => c.cmd === 'gh')
    expect(ghCalls.length).toBeGreaterThan(0)
    for (const c of ghCalls) {
      expect(c.env?.GH_HOST).toBe('github.com')
    }
  })

  it('noninteractive init --pr never reads, prints or transmits OPENROUTER_API_KEY', async () => {
    const r = await run(['--pr'], WORLD, await repoDir())
    const everything = JSON.stringify(r.calls) + r.out + r.err + r.bodies.join('')
    expect(everything).not.toContain(SECRET)
    expect(r.calls.every((c) => c.env === undefined || !('OPENROUTER_API_KEY' in c.env))).toBe(true)
    expect(r.calls.some((c) => c.args.includes('secret'))).toBe(false)
  })

  it('refuses to overwrite existing files, lists them, exits non-zero, runs no write commands', async () => {
    const cwd = await repoDir()
    await mkdir(join(cwd, '.github/workflows'), { recursive: true })
    await writeFile(join(cwd, '.github/workflows/argus-reviewer.yml'), 'mine', 'utf8')
    await mkdir(join(cwd, 'tests/argus'), { recursive: true })
    await writeFile(join(cwd, 'tests/argus/smoke.test.ts'), 'mine', 'utf8')
    const r = await run(['--pr'], WORLD, cwd)
    expect(r.code).not.toBe(0)
    expect(r.err).toContain('.github/workflows/argus-reviewer.yml')
    expect(r.err).toContain('tests/argus/smoke.test.ts')
    expect(r.err).toMatch(/not overwrit|refus/i)
    expect(gitArgs(r.calls, 'worktree')).toHaveLength(0)
    expect(gitArgs(r.calls, 'push')).toHaveLength(0)
    expect(r.calls.some((c) => c.cmd === 'gh' && c.args[1] === 'create')).toBe(false)
    expect(await readFile(join(cwd, '.github/workflows/argus-reviewer.yml'), 'utf8')).toBe('mine')
  })

  it('an existing config is not a conflict: it is left out of the PR', async () => {
    const cwd = await repoDir()
    await writeFile(join(cwd, 'argus-reviewer.config.json'), '{}', 'utf8')
    const r = await run(['--pr'], WORLD, cwd)
    expect(r.code).toBe(0)
    const add = gitArgs(r.calls, 'add ')[0] as string[]
    expect(add).not.toContain('argus-reviewer.config.ts')
  })

  it('--force is rejected with --pr', async () => {
    const r = await run(['--pr', '--force'], WORLD, await repoDir())
    expect(r.code).toBe(2)
    expect(r.calls).toHaveLength(0)
  })

  it('reports the existing open PR and does nothing else', async () => {
    const r = await run(
      ['--pr'],
      { ...WORLD, openPr: 'https://github.com/acme/widgets/pull/3' },
      await repoDir(),
    )
    expect(r.code).toBe(0)
    expect(r.out).toContain('https://github.com/acme/widgets/pull/3')
    expect(r.out).toMatch(/already/i)
    expect(gitArgs(r.calls, 'worktree')).toHaveLength(0)
    expect(gitArgs(r.calls, 'push')).toHaveLength(0)
    expect(r.calls.some((c) => c.cmd === 'gh' && c.args[1] === 'create')).toBe(false)
  })

  it('branch already on the remote without a PR: opens the PR, no new commit or push', async () => {
    const r = await run(['--pr'], { ...WORLD, remoteBranch: true }, await repoDir())
    expect(r.code).toBe(0)
    expect(r.out).toContain(PR_URL)
    expect(gitArgs(r.calls, 'commit')).toHaveLength(0)
    expect(gitArgs(r.calls, 'push')).toHaveLength(0)
    expect(gitArgs(r.calls, 'worktree add')).toHaveLength(0)
  })

  it('branch only local: pushes it, does not recreate or recommit', async () => {
    const r = await run(['--pr'], { ...WORLD, localBranch: true }, await repoDir())
    expect(r.code).toBe(0)
    expect(gitArgs(r.calls, 'push')).toHaveLength(1)
    expect(gitArgs(r.calls, 'commit')).toHaveLength(0)
    expect(gitArgs(r.calls, 'worktree add')).toHaveLength(0)
  })

  it('--repo and --branch are honoured; --repo must match origin', async () => {
    const ok = await run(
      ['--pr', '--repo', 'acme/widgets', '--branch', 'argus/setup'],
      WORLD,
      await repoDir(),
    )
    expect(ok.code).toBe(0)
    expect(gitArgs(ok.calls, 'worktree add')[0]).toContain('argus/setup')
    const bad = await run(['--pr', '--repo', 'other/thing'], WORLD, await repoDir())
    expect(bad.code).not.toBe(0)
    expect(bad.err).toContain('other/thing')
    expect(gitArgs(bad.calls, 'push')).toHaveLength(0)
  })

  it('fails clearly when the checkout has no origin remote', async () => {
    const r = await run(
      ['--pr', '--repo', 'acme/widgets'],
      { defaultRef: 'origin/main' },
      await repoDir(),
    )
    expect(r.code).not.toBe(0)
    expect(r.err).toMatch(/origin/)
  })

  it.each([
    '--repo=a b/c',
    '--repo=owner',
    '--repo=../x/y',
    '--branch=-evil',
    '--branch=a..b',
    '--branch=a b',
  ])('rejects unsafe input %s before running anything', async (flag) => {
    const r = await run(['--pr', flag], WORLD, await repoDir())
    expect(r.code).toBe(2)
    expect(r.calls).toHaveLength(0)
  })

  it('fails clearly when gh is unavailable', async () => {
    const r = await run(['--pr'], { ...WORLD, noGh: true }, await repoDir())
    expect(r.code).not.toBe(0)
    expect(r.err).toMatch(/gh/)
    expect(gitArgs(r.calls, 'push')).toHaveLength(0)
  })

  it('--repo/--branch without --pr is a usage error', async () => {
    const r = await run(['--repo', 'acme/widgets'], WORLD, await repoDir())
    expect(r.code).toBe(2)
  })

  it('plain init is unchanged and runs no git', async () => {
    const cwd = await repoDir()
    const r = await run([], WORLD, cwd)
    expect(r.code).toBe(0)
    expect(r.calls.some((c) => c.cmd === 'git' && c.args.includes('commit'))).toBe(false)
  })
})

describe('renderPrBody', () => {
  it('is deterministic and names only the secret name', () => {
    const a = renderPrBody({ repo: 'acme/widgets', budgetUsd: 2, paths: ['a.yml'] })
    expect(a).toBe(renderPrBody({ repo: 'acme/widgets', budgetUsd: 2, paths: ['a.yml'] }))
    expect(a).toContain('$2/run cap')
    expect(a).not.toMatch(/sk-or-/)
  })

  it('renders rotation guidance only when this run wrote the secret', () => {
    const written = renderPrBody({
      repo: 'acme/widgets',
      budgetUsd: 2,
      paths: ['a.yml'],
      onboarding: {
        secretConfigured: true,
        secretWritten: true,
        keySource: 'minted',
        expiresAt: EXPIRY,
      },
    })
    expect(written).toContain('configured by the interactive')
    expect(written).toContain(`Rotate the minted key before ${EXPIRY}`)

    const existing = renderPrBody({
      repo: 'acme/widgets',
      budgetUsd: 2,
      paths: ['a.yml'],
      onboarding: {
        secretConfigured: true,
        secretWritten: false,
        keySource: 'minted',
        expiresAt: EXPIRY,
      },
    })
    expect(existing).toContain('already configured; the interactive')
    expect(existing).not.toContain('Rotate the')
    expect(existing).not.toContain(EXPIRY)
  })

  it('omits secret metadata and rotation when the secret was not configured', () => {
    const body = renderPrBody({
      repo: 'acme/widgets',
      budgetUsd: 2,
      paths: ['a.yml'],
      onboarding: { secretConfigured: false, keySource: 'minted', expiresAt: EXPIRY },
    })
    expect(body).toContain('### Before merging: add the secret')
    expect(body).not.toContain('Rotate the')
    expect(body).not.toContain(EXPIRY)
    expect(body).not.toContain('configured by the interactive')
  })
})

describe('init --pr interactive onboarding gate', () => {
  it('stops before any worktree, push, or PR mutation on hard preflight failure', async () => {
    const cwd = await interactiveRepo()
    const r = await runInteractive(['--pr'], INTERACTIVE_WORLD, cwd, {
      env: { OPENROUTER_API_KEY: SHELL_KEY },
      keyStatus: 401,
    })
    expect(r.code).toBe(1)
    expect(r.out).toContain('Preflight failed')
    expect(r.prompts).toHaveLength(0)
    expect(gitArgs(r.calls, 'worktree')).toHaveLength(0)
    expect(gitArgs(r.calls, 'push')).toHaveLength(0)
    expect(r.calls.some((c) => c.cmd === 'gh' && c.args[1] === 'create')).toBe(false)
    expect(r.calls.some((c) => c.cmd === 'gh' && c.args.includes('set'))).toBe(false)
  })

  it('stops without mutation when OAuth is cancelled', async () => {
    const cwd = await interactiveRepo()
    const r = await runInteractive(['--pr'], INTERACTIVE_WORLD, cwd, {
      env: { SSH_CONNECTION: '1 2 3 4' },
      promptAnswers: [''],
    })
    expect(r.code).toBe(0)
    expect(r.out).toContain('Authorization cancelled')
    expect(r.fetchUrls).toHaveLength(0)
    expect(gitArgs(r.calls, 'worktree')).toHaveLength(0)
    expect(gitArgs(r.calls, 'push')).toHaveLength(0)
    expect(r.calls.some((c) => c.cmd === 'gh' && c.args[1] === 'create')).toBe(false)
  })

  it('stops without mutation on config failure', async () => {
    const cwd = await repoDir()
    await writeFile(join(cwd, 'argus-reviewer.config.json'), '{bad', 'utf8')
    const r = await runInteractive(['--pr'], INTERACTIVE_WORLD, cwd, {
      env: { OPENROUTER_API_KEY: SHELL_KEY },
    })
    expect(r.code).toBe(1)
    expect(r.fetchUrls).toHaveLength(0)
    expect(gitArgs(r.calls, 'worktree')).toHaveLength(0)
    expect(gitArgs(r.calls, 'push')).toHaveLength(0)
    expect(r.calls.some((c) => c.cmd === 'gh' && c.args[1] === 'create')).toBe(false)
  })

  it('opens the PR with exit 0 on success and carries local-config warning', async () => {
    const cwd = await interactiveRepo()
    const r = await runInteractive(['--pr'], INTERACTIVE_WORLD, cwd, {
      env: { OPENROUTER_API_KEY: SHELL_KEY },
      promptAnswers: ['y'],
    })
    expect(r.code).toBe(0)
    expect(r.out).toContain(PR_URL)
    expect(r.out).toContain('intentionally omits your local config')
    expect(r.out).toContain('post-merge settings may differ')
    const body = r.bodies[0] as string
    expect(body).toContain('configured by the interactive')
    expect(body).toContain('Rotate the key before')
    expect(body).not.toContain('### Before merging: add the secret')
    const secretSet = r.calls.find((c) => c.cmd === 'gh' && c.args.includes('set')) as Call
    expect(secretSet.stdin).toBe(SHELL_KEY)
    expect(secretSet.baseEnv).not.toHaveProperty('OPENROUTER_API_KEY')
    expect(r.calls.every((c) => !('OPENROUTER_API_KEY' in (c.baseEnv ?? {})))).toBe(true)
    const worktreeOrGh = r.calls.filter(
      (c) =>
        c.cmd === 'gh' ||
        (c.cmd === 'git' &&
          (c.args.includes('add') || c.args.includes('commit') || c.args.includes('push'))),
    )
    expect(worktreeOrGh.length).toBeGreaterThan(0)
    for (const call of worktreeOrGh) {
      expect(call.baseEnv).toBeDefined()
    }
    expect(r.calls.every((c) => !('OPENROUTER_API_KEY' in (c.env ?? {})))).toBe(true)
    expect(r.out).not.toContain(SHELL_KEY)
  })

  it('opens the PR but exits nonzero when receipt fails', async () => {
    const cwd = await interactiveRepo()
    const r = await runInteractive(['--pr'], INTERACTIVE_WORLD, cwd, {
      env: { OPENROUTER_API_KEY: SHELL_KEY },
      promptAnswers: ['n'],
      clientFail: true,
    })
    expect(r.code).toBe(1)
    expect(r.bodies).toHaveLength(1)
    expect(gitArgs(r.calls, 'worktree add')).toHaveLength(1)
    expect(gitArgs(r.calls, 'push')).toHaveLength(1)
    expect(r.calls.some((c) => c.cmd === 'gh' && c.args[1] === 'create')).toBe(true)
  })

  it('opens the PR but exits nonzero when secret write fails', async () => {
    const cwd = await interactiveRepo()
    const r = await runInteractive(['--pr'], { ...INTERACTIVE_WORLD, secretSetFail: true }, cwd, {
      env: { OPENROUTER_API_KEY: SHELL_KEY },
      promptAnswers: ['y'],
    })
    expect(r.code).toBe(1)
    expect(r.bodies).toHaveLength(1)
    expect(r.out).toContain('Secret setup failed')
    expect(r.bodies[0]).not.toContain('configured by the interactive')
    expect(r.bodies[0]).toContain('### Before merging: add the secret')
  })

  it('declined secret keeps the add-secret checklist in the PR body', async () => {
    const cwd = await interactiveRepo()
    const r = await runInteractive(['--pr'], INTERACTIVE_WORLD, cwd, {
      env: { OPENROUTER_API_KEY: SHELL_KEY },
      promptAnswers: ['n'],
    })
    expect(r.code).toBe(0)
    expect(r.bodies[0]).toContain('### Before merging: add the secret')
    expect(r.bodies[0]).not.toContain('configured by the interactive')
    expect(r.calls.some((c) => c.cmd === 'gh' && c.args.includes('set'))).toBe(false)
  })

  it('declining replacement leaves an existing secret configured in the PR body', async () => {
    const cwd = await interactiveRepo()
    const r = await runInteractive(
      ['--pr'],
      {
        ...INTERACTIVE_WORLD,
        secrets: [{ name: 'OPENROUTER_API_KEY', updatedAt: '2026-12-01T00:00:00Z' }],
      },
      cwd,
      { env: { OPENROUTER_API_KEY: SHELL_KEY }, promptAnswers: ['y', 'n'] },
    )
    expect(r.code).toBe(0)
    expect(r.out).toContain('already exists and was left unchanged')
    expect(r.bodies[0]).toContain('already configured; the interactive')
    expect(r.bodies[0]).toContain('left it unchanged')
    expect(r.bodies[0]).not.toContain('configured by the interactive')
    expect(r.bodies[0]).not.toContain('Rotate the')
    expect(r.bodies[0]).not.toContain('### Before merging: add the secret')
    expect(r.calls.some((c) => c.cmd === 'gh' && c.args.includes('set'))).toBe(false)
  })

  it('existing PR returns before onboarding flow runs', async () => {
    const cwd = await interactiveRepo()
    const r = await runInteractive(
      ['--pr'],
      { ...INTERACTIVE_WORLD, openPr: 'https://github.com/acme/widgets/pull/3' },
      cwd,
      { env: { OPENROUTER_API_KEY: SHELL_KEY } },
    )
    expect(r.code).toBe(0)
    expect(r.out).toContain('https://github.com/acme/widgets/pull/3')
    expect(r.fetchUrls).toHaveLength(0)
    expect(r.prompts).toHaveLength(0)
    expect(gitArgs(r.calls, 'worktree')).toHaveLength(0)
    expect(r.calls.some((c) => c.cmd === 'gh' && c.args.includes('set'))).toBe(false)
  })

  it('passes exact origin and host env into the safe secret write', async () => {
    const cwd = await interactiveRepo()
    const r = await runInteractive(
      ['--pr'],
      { ...INTERACTIVE_WORLD, origin: 'git@ghe.corp.example:acme/widgets.git' },
      cwd,
      { env: { OPENROUTER_API_KEY: SHELL_KEY }, promptAnswers: ['y'] },
    )
    expect(r.code).toBe(0)
    const secretSet = r.calls.find((c) => c.cmd === 'gh' && c.args.includes('set')) as Call
    expect(secretSet.args).toEqual(['secret', 'set', 'OPENROUTER_API_KEY', '--repo', 'acme/widgets'])
    expect(secretSet.baseEnv?.GH_HOST).toBe('ghe.corp.example')
    expect(r.bodies[0]).toContain('configured by the interactive')
    expect(r.bodies[0]).not.toContain('github.com/acme/widgets/settings/secrets')
    expect(r.out).not.toContain(SHELL_KEY)
  })

  it('noninteractive trace and body remain valid with no key read', async () => {
    const cwd = await interactiveRepo()
    const r = await run(['--pr'], WORLD, cwd)
    expect(r.code).toBe(0)
    expect(r.bodies[0]).toContain('### Before merging: add the secret')
    const everything = JSON.stringify(r.calls) + r.out + r.err + r.bodies.join('')
    expect(everything).not.toContain(SECRET)
    expect(r.calls.some((c) => c.cmd === 'gh' && c.args.includes('set'))).toBe(false)
  })
})
