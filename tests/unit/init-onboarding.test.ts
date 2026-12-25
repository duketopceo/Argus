import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const readlineState = vi.hoisted(() => ({ answer: 'y', questions: [] as string[] }))

vi.mock('node:readline/promises', () => ({
  createInterface: () => ({
    question: async (question: string) => {
      readlineState.questions.push(question)
      return readlineState.answer
    },
    once: () => undefined,
    close: () => undefined,
  }),
}))

import { main } from '../../src/cli.js'
import { isInteractiveOnboarding, type Ctx } from '../../src/cli/shared.js'
import { defaultExec, type ExecFn } from '../../src/detect.js'
import type { VisionClient } from '../../src/engine/loop.js'
import type { CallCost, CallKind } from '../../src/vision/cost.js'
import type { JsonSchema, Message } from '../../src/vision/openrouter.js'
import type { ProviderRules } from '../../src/config.js'

const SHELL_KEY = 'sk-or-shell-sentinel-never-print'
const MINTED_KEY = 'sk-or-minted-sentinel-never-print'
let journalDir = ''
beforeEach(async () => {
  journalDir = await mkdtemp(join(tmpdir(), 'argus-test-init-flow-journal-'))
})
afterEach(async () => {
  await rm(journalDir, { recursive: true, force: true })
})
function minEnv(extra: Record<string, string> = {}): Record<string, string> {
  return {
    PATH: process.env.PATH ?? '',
    HOME: process.env.HOME ?? '',
    ARGUS_SPEND_JOURNAL_DIR: journalDir,
    ...extra,
  }
}
const CONFIG_JSON = JSON.stringify({ decisionModel: '' })
const EXPIRY = '2027-01-20T00:00:00.000Z'
const NOW = Date.parse('2026-12-25T12:00:00.000Z')
const PASS = { content: JSON.stringify({ summary: 'ok', verdict: 'pass', findings: [] }) }

class StubClient implements VisionClient {
  calls: Message[][] = []
  constructor(
    private queue: { content: string; costUsd?: number }[],
    private fail = false,
  ) {}
  async complete(opts: {
    model: string
    messages: Message[]
    schema?: JsonSchema
    provider?: ProviderRules
    kind?: CallKind
  }): Promise<{ id: string; content: string; cost: CallCost; model: string }> {
    this.calls.push(opts.messages)
    if (this.fail) throw new Error('stub model failure')
    const next = this.queue.shift()
    if (next === undefined) throw new Error('StubClient queue exhausted')
    return {
      id: 'stub',
      content: next.content,
      cost: {
        model: opts.model,
        provider: 'stub',
        tokens: 10,
        costUsd: next.costUsd ?? 0.001,
        kind: opts.kind ?? 'code',
      },
      model: opts.model,
    }
  }
}

function git(dir: string, args: string[]): string {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')),
  )
  return execFileSync(
    'git',
    ['-C', dir, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args],
    { encoding: 'utf8', env },
  )
}

async function write(dir: string, files: Record<string, string>): Promise<void> {
  for (const [name, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir, name)), { recursive: true })
    await writeFile(join(dir, name), content)
  }
}

async function makeRepo(opts: { remote?: boolean } = {}): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'argus-init-flow-'))
  git(dir, ['init', '-b', 'main'])
  await write(dir, { 'argus-reviewer.config.json': CONFIG_JSON, 'src/base.ts': 'export const base = 1\n' })
  git(dir, ['add', '-A'])
  git(dir, ['commit', '-m', 'base'])
  await write(dir, { 'src/head.ts': 'export const head = "HEAD_FLOW_CONTENT"\n' })
  git(dir, ['add', '-A'])
  git(dir, ['commit', '-m', 'head'])
  if (opts.remote !== false) {
    git(dir, ['remote', 'add', 'origin', 'https://github.com/acme/widgets.git'])
  }
  return dir
}

async function makeNonGit(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'argus-init-flow-nogit-'))
  await writeFile(join(dir, 'argus-reviewer.config.json'), CONFIG_JSON)
  return dir
}

type ExecCall = {
  cmd: string
  args: string[]
  env: Record<string, string> | undefined
  baseEnv: Record<string, string> | undefined
  stdin: string | undefined
}

function makeExec(world: {
  ghAuth?: boolean
  secrets?: { name: string; updatedAt?: string }[]
  secretSetCode?: number
  secretListFail?: boolean
} = {}): { exec: ExecFn; calls: ExecCall[] } {
  const calls: ExecCall[] = []
  const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' })
  const fail = (code = 1, stderr = 'fail') => ({ code, stdout: '', stderr })
  const exec: ExecFn = async (cmd, args, timeoutMs, env, opts) => {
    calls.push({
      cmd,
      args: [...args],
      env,
      baseEnv: opts?.baseEnv !== undefined ? { ...opts.baseEnv } : undefined,
      stdin: opts?.stdin,
    })
    if (cmd === 'a0') return fail(127, 'not found')
    if (cmd === 'gh') {
      const a = args.join(' ')
      if (a.startsWith('auth status')) {
        return world.ghAuth === false ? fail(1, 'not logged in') : ok()
      }
      if (a.startsWith('secret list')) {
        return world.secretListFail === true ? fail(1, 'denied') : ok(JSON.stringify(world.secrets ?? []))
      }
      if (a.startsWith('secret set')) return world.secretSetCode === undefined || world.secretSetCode === 0 ? ok() : fail(world.secretSetCode)
      return fail(1, 'unexpected gh')
    }
    return defaultExec(cmd, args, timeoutMs, env, opts)
  }
  return { exec, calls }
}

function makeFetch(opts: {
  keyStatus?: number
  keyData?: Record<string, unknown>
  exchangeKey?: string
  exchangeStatus?: number
} = {}): {
  fetch: (input: string, init?: RequestInit) => Promise<Response>
  urls: string[]
  authHeaders: string[]
  exchanges: string[]
  onKeyFetch?: () => void
} {
  const urls: string[] = []
  const authHeaders: string[] = []
  const exchanges: string[] = []
  const state: {
    fetch: (input: string, init?: RequestInit) => Promise<Response>
    urls: string[]
    authHeaders: string[]
    exchanges: string[]
    onKeyFetch?: () => void
  } = {
    fetch: async (input, init) => {
      const url = String(input)
      urls.push(url)
      if (url.endsWith('/auth/keys')) {
        exchanges.push(String(init?.body ?? ''))
        if ((opts.exchangeStatus ?? 200) !== 200) {
          return new Response('failed', { status: opts.exchangeStatus ?? 500 })
        }
        return new Response(JSON.stringify({ key: opts.exchangeKey ?? MINTED_KEY }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      const headers = init?.headers as Record<string, string> | undefined
      if (headers?.Authorization) authHeaders.push(headers.Authorization)
      if (url.endsWith('/api/v1/key')) {
        state.onKeyFetch?.()
        if ((opts.keyStatus ?? 200) !== 200) {
          return new Response('rejected', { status: opts.keyStatus ?? 401 })
        }
        return new Response(
          JSON.stringify({
            data: opts.keyData ?? {
              limit: 5,
              limit_remaining: 4.5,
              expires_at: EXPIRY,
              is_free_tier: false,
            },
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
    urls,
    authHeaders,
    exchanges,
  }
  return state as never
}

interface InteractiveRunOptions {
  env?: NodeJS.ProcessEnv
  omitPrompt?: boolean
  promptAnswers?: string[]
  client?: StubClient
  fetch?: ReturnType<typeof makeFetch>
  exec?: ReturnType<typeof makeExec>
  openBrowser?: (url: string) => Promise<boolean>
  onPrompt?: (question: string) => void
}

async function runInteractiveInit(
  cwd: string,
  opts: InteractiveRunOptions = {},
): Promise<{
  code: number
  out: string
  err: string
  prompts: string[]
  exec: ReturnType<typeof makeExec>
  fetch: ReturnType<typeof makeFetch>
  keys: (string | undefined)[]
  browserUrls: string[]
}> {
  const outLines: string[] = []
  const errLines: string[] = []
  const prompts: string[] = []
  const keys: (string | undefined)[] = []
  const answers = [...(opts.promptAnswers ?? [])]
  const exec = opts.exec ?? makeExec()
  const fetch = opts.fetch ?? makeFetch()
  const client = opts.client ?? new StubClient([PASS])
  const browserUrls: string[] = []
  const code = await main(['init'], {
    cwd,
    env: minEnv(opts.env),
    out: (l) => outLines.push(l),
    err: (l) => errLines.push(l),
    isTTY: true,
    isInteractive: true,
    exec: exec.exec,
    fetch: fetch.fetch,
    now: () => NOW,
    ...(opts.omitPrompt === true
      ? {}
      : {
          prompt: async (q) => {
            prompts.push(q)
            opts.onPrompt?.(q)
            return answers.shift() ?? ''
          },
        }),
    openBrowser: async (url) => {
      browserUrls.push(url)
      return opts.openBrowser ? opts.openBrowser(url) : false
    },
    createClient: (_cfg, apiKey) => {
      keys.push(apiKey)
      return client
    },
  })
  return { code, out: outLines.join('\n'), err: errLines.join('\n'), prompts, exec, fetch, keys, browserUrls }
}

describe('interactive init onboarding', () => {
  beforeEach(() => {
    readlineState.answer = 'y'
    readlineState.questions = []
  })

  it('keeps noninteractive no-key output and never calls prompts, fetch, or model construction', async () => {
    const cwd = await makeNonGit()
    const out: string[] = []
    let fetchCalled = false
    let prompted = false
    let constructed = false
    const code = await main(['init'], {
      cwd,
      out: (l) => out.push(l),
      err: () => undefined,
      isTTY: false,
      isInteractive: false,
      env: minEnv(),
      fetch: async () => {
        fetchCalled = true
        throw new Error('no fetch in noninteractive init')
      },
      prompt: async () => {
        prompted = true
        return ''
      },
      createClient: () => {
        constructed = true
        throw new Error('no client in noninteractive init')
      },
    })
    expect(code).toBe(0)
    expect(fetchCalled).toBe(false)
    expect(prompted).toBe(false)
    expect(constructed).toBe(false)
    expect(out.join('\n')).toContain('export OPENROUTER_API_KEY=sk-or-...')
    expect(out.join('\n')).toContain('2. Check the argus-reviewer environment')
  })

  it('requires both stdin and stdout TTY and ignores CI markers', () => {
    const stdin = process.stdin as { isTTY?: boolean }
    const stdout = process.stdout as { isTTY?: boolean }
    const oldIn = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY')
    const oldOut = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY')
    try {
      Object.defineProperty(process.stdin, 'isTTY', { value: false, configurable: true })
      Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true })
      expect(isInteractiveOnboarding({ env: {} } as Ctx, {})).toBe(false)

      Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true })
      Object.defineProperty(process.stdout, 'isTTY', { value: false, configurable: true })
      expect(isInteractiveOnboarding({ env: {} } as Ctx, {})).toBe(false)
      Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true })
      expect(isInteractiveOnboarding({ env: {} } as Ctx, {})).toBe(true)
      expect(isInteractiveOnboarding({ env: { CI: '1' } } as Ctx, {})).toBe(false)
      expect(isInteractiveOnboarding({ env: { GITHUB_ACTIONS: 'true' } } as Ctx, {})).toBe(false)
    } finally {
      if (oldIn) Object.defineProperty(process.stdin, 'isTTY', oldIn)
      else delete stdin.isTTY
      if (oldOut) Object.defineProperty(process.stdout, 'isTTY', oldOut)
      else delete stdout.isTTY
    }
  })

  it('stdout TTY with piped stdin stays noninteractive and never calls prep seams', async () => {
    const cwd = await makeNonGit()
    let called = false
    const stdin = process.stdin as { isTTY?: boolean }
    const stdout = process.stdout as { isTTY?: boolean }
    const oldIn = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY')
    const oldOut = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY')
    Object.defineProperty(process.stdin, 'isTTY', { value: false, configurable: true })
    Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true })
    try {
      const code = await main(['init'], {
        cwd,
        out: () => undefined,
        err: () => undefined,
        isTTY: true,
        env: minEnv(),
        fetch: async () => {
          called = true
          throw new Error('no fetch')
        },
        prompt: async () => {
          called = true
          return ''
        },
        createClient: () => {
          called = true
          throw new Error('no client')
        },
      })
      expect(code).toBe(0)
      expect(called).toBe(false)
    } finally {
      if (oldIn) Object.defineProperty(process.stdin, 'isTTY', oldIn)
      else delete stdin.isTTY
      if (oldOut) Object.defineProperty(process.stdout, 'isTTY', oldOut)
      else delete stdout.isTTY
    }
  })

  it('env-key happy path confirms secret, runs receipt, and prints expiry and rotation guidance', async () => {
    const cwd = await makeRepo()
    const exec = makeExec()
    const client = new StubClient([PASS])
    const r = await runInteractiveInit(cwd, {
      env: { OPENROUTER_API_KEY: SHELL_KEY },
      promptAnswers: ['y'],
      exec,
      client,
    })
    expect(r.code).toBe(0)
    expect(r.prompts).toHaveLength(1)
    expect(r.prompts[0]).toContain('acme/widgets')
    expect(r.keys).toEqual([SHELL_KEY])
    expect(r.out).toContain('Repository secret OPENROUTER_API_KEY is configured')
    expect(r.out).toContain('Local shell runs still need their own OPENROUTER_API_KEY')
    expect(r.out).toContain('Key expiry:')
    expect(r.out).toContain('Rotation:')
    expect(r.out).toContain('Receipt verdict: approve')
    expect(r.out).toContain('WARN Account credit')
    expect(r.out).not.toContain(SHELL_KEY)
    expect(r.out).toContain('What runs and what it costs:')
    expect(r.out.indexOf('What runs and what it costs:')).toBeLessThan(
      r.out.indexOf('2. Authorize a key'),
    )
    const secretSet = exec.calls.find((c) => c.cmd === 'gh' && c.args.includes('set')) as ExecCall
    expect(secretSet.stdin).toBe(SHELL_KEY)
    expect(JSON.stringify(secretSet.args)).not.toContain(SHELL_KEY)
    expect(secretSet.baseEnv).not.toHaveProperty('OPENROUTER_API_KEY')
    expect(process.env.OPENROUTER_API_KEY).not.toBe(SHELL_KEY)
  })

  it('uses the production readline prompt when no prompt seam is injected', async () => {
    const cwd = await makeRepo()
    const exec = makeExec()
    const client = new StubClient([PASS])
    const r = await runInteractiveInit(cwd, {
      omitPrompt: true,
      env: { OPENROUTER_API_KEY: SHELL_KEY },
      exec,
      client,
    })
    expect(r.code).toBe(0)
    expect(readlineState.questions).toHaveLength(1)
    expect(readlineState.questions[0]).toContain('Store OPENROUTER_API_KEY')
    const secretSet = exec.calls.find((c) => c.cmd === 'gh' && c.args.includes('set'))
    expect(secretSet?.stdin).toBe(SHELL_KEY)
  })

  it('no key uses PKCE paste-code authorization with fake fetch and secret confirmation', async () => {
    const cwd = await makeRepo()
    const exec = makeExec()
    const client = new StubClient([PASS])
    const fetch = makeFetch({ exchangeKey: MINTED_KEY })
    const r = await runInteractiveInit(cwd, {
      env: { SSH_CONNECTION: '1 2 3 4' },
      promptAnswers: ['auth-code-12345678', 'y'],
      exec,
      fetch,
      client,
    })
    expect(r.code).toBe(0)
    expect(r.fetch.exchanges).toHaveLength(1)
    const exchangeBody = JSON.parse(r.fetch.exchanges[0] as string) as {
      code: string
      code_verifier: string
      code_challenge_method: string
    }
    expect(exchangeBody.code).toBe('auth-code-12345678')
    expect(exchangeBody.code_challenge_method).toBe('S256')
    expect(exchangeBody.code_verifier.length).toBeGreaterThan(10)
    expect(r.keys).toEqual([MINTED_KEY])
    expect(r.out).not.toContain(MINTED_KEY)
    expect(r.out).not.toContain('auth-code-12345678')
    const secretSet = exec.calls.find((c) => c.cmd === 'gh' && c.args.includes('set')) as ExecCall
    expect(secretSet.stdin).toBe(MINTED_KEY)
    expect(JSON.stringify(secretSet.args)).not.toContain(MINTED_KEY)
  })

  it('pre-OAuth unavailable secret setup warns, defaults to decline, and exits zero', async () => {
    const cwd = await makeNonGit()
    const fetch = makeFetch()
    const r = await runInteractiveInit(cwd, {
      promptAnswers: [''],
      fetch,
    })
    expect(r.code).toBe(0)
    expect(r.prompts).toHaveLength(1)
    expect(r.prompts[0]).toContain('session-only')
    expect(r.out).toContain('secret setup is unavailable')
    expect(r.out).toContain('Set OPENROUTER_API_KEY')
    expect(r.fetch.urls).toHaveLength(0)
    expect(r.keys).toHaveLength(0)
    expect(existsSync(join(cwd, 'argus-reviewer.config.json'))).toBe(true)
  })

  it('OAuth cancel exits zero without secret write or receipt', async () => {
    const cwd = await makeRepo()
    const exec = makeExec()
    const fetch = makeFetch()
    const r = await runInteractiveInit(cwd, {
      env: { SSH_CONNECTION: '1 2 3 4' },
      promptAnswers: [''],
      exec,
      fetch,
    })
    expect(r.code).toBe(0)
    expect(r.out).toContain('Authorization cancelled')
    expect(r.keys).toHaveLength(0)
    expect(exec.calls.some((c) => c.cmd === 'gh' && c.args.includes('set'))).toBe(false)
    expect(fetch.urls).toHaveLength(0)
  })

  it('exchange failure exits nonzero and leaves scaffold files', async () => {
    const cwd = await makeRepo()
    const fetch = makeFetch({ exchangeStatus: 500 })
    const r = await runInteractiveInit(cwd, {
      env: { SSH_CONNECTION: '1 2 3 4' },
      promptAnswers: ['auth-code-12345678'],
      fetch,
    })
    expect(r.code).toBe(1)
    expect(r.out).toContain('Authorization failed')
    expect(r.keys).toHaveLength(0)
    expect(existsSync(join(cwd, 'tests/argus/smoke.test.ts'))).toBe(true)
    expect(existsSync(join(cwd, '.github/workflows/argus-reviewer.yml'))).toBe(true)
  })

  it('hard preflight stops before secret prompts and model construction', async () => {
    const cwd = await makeRepo()
    const exec = makeExec()
    const fetch = makeFetch({ keyStatus: 401 })
    const r = await runInteractiveInit(cwd, {
      env: { OPENROUTER_API_KEY: SHELL_KEY },
      promptAnswers: ['y'],
      exec,
      fetch,
    })
    expect(r.code).toBe(1)
    expect(r.prompts).toHaveLength(0)
    expect(r.keys).toHaveLength(0)
    expect(r.out).toContain('FAIL Key validity')
    expect(r.out).toContain('Preflight failed')
    expect(exec.calls.some((c) => c.cmd === 'gh' && c.args.includes('set'))).toBe(false)
    expect(existsSync(join(cwd, '.github/workflows/argus-reviewer.yml'))).toBe(true)
  })

  it('prints progress before preflight and before the billed receipt, and proceeds past warnings', async () => {
    const cwd = await makeRepo()
    const lines: string[] = []
    let sawProgressBeforeFetch = false
    const fetch = makeFetch()
    fetch.onKeyFetch = () => {
      sawProgressBeforeFetch = lines.some((l) => l.includes('no model calls occur'))
    }
    const client = new StubClient([PASS])
    const code = await main(['init'], {
      cwd,
      env: minEnv({ OPENROUTER_API_KEY: SHELL_KEY }),
      out: (l) => {
        lines.push(l)
      },
      err: () => undefined,
      isTTY: true,
      isInteractive: true,
      exec: makeExec().exec,
      fetch: fetch.fetch,
      now: () => NOW,
      prompt: async () => 'n',
      createClient: () => client,
    })
    expect(code).toBe(0)
    expect(sawProgressBeforeFetch).toBe(true)
    const text = lines.join('\n')
    const checking = text.indexOf('no model calls occur')
    const receipt = text.indexOf('Running the local first-review receipt')
    const target = text.indexOf('Receipt target:')
    expect(checking).toBeGreaterThanOrEqual(0)
    expect(receipt).toBeGreaterThan(checking)
    expect(target).toBeGreaterThan(receipt)
    expect(text).toContain('WARN Account credit')
    expect(text).toContain('Receipt verdict: approve')
  })

  it('declined secret after a minted key reports session-only key and recovery', async () => {
    const cwd = await makeRepo()
    const exec = makeExec()
    const fetch = makeFetch()
    const client = new StubClient([PASS])
    const r = await runInteractiveInit(cwd, {
      env: { SSH_CONNECTION: '1 2 3 4' },
      promptAnswers: ['auth-code-12345678', 'n'],
      exec,
      fetch,
      client,
    })
    expect(r.code).toBe(0)
    expect(r.out).toContain('Repository secret OPENROUTER_API_KEY is not set')
    expect(r.out).toContain('session-only')
    expect(r.out).toContain('Recovery:')
    expect(r.keys).toEqual([MINTED_KEY])
    expect(exec.calls.some((c) => c.cmd === 'gh' && c.args.includes('set'))).toBe(false)
  })

  it('minted key with a hard preflight failure reports session-only recovery', async () => {
    const cwd = await makeRepo()
    const exec = makeExec()
    const fetch = makeFetch({ keyStatus: 401 })
    const client = new StubClient([PASS])
    const r = await runInteractiveInit(cwd, {
      env: { SSH_CONNECTION: '1 2 3 4' },
      promptAnswers: ['auth-code-12345678'],
      exec,
      fetch,
      client,
    })
    expect(r.code).toBe(1)
    expect(r.out).toContain('Preflight failed')
    expect(r.out).toContain('session-only')
    expect(r.out).toContain('Recovery:')
    expect(r.keys).toEqual([])
    expect(fetch.exchanges).toHaveLength(1)
    expect(fetch.authHeaders).toContain(`Bearer ${MINTED_KEY}`)
    expect(exec.calls.some((c) => c.cmd === 'gh' && c.args.includes('set'))).toBe(false)
  })

  it('minted key with an existing secret reports session-only recovery', async () => {
    const cwd = await makeRepo()
    const exec = makeExec({
      secrets: [{ name: 'OPENROUTER_API_KEY', updatedAt: '2026-12-20T00:00:00Z' }],
    })
    const fetch = makeFetch()
    const client = new StubClient([PASS])
    const r = await runInteractiveInit(cwd, {
      env: { SSH_CONNECTION: '1 2 3 4' },
      promptAnswers: ['auth-code-12345678', 'n'],
      exec,
      fetch,
      client,
    })
    expect(r.code).toBe(0)
    expect(r.out).toContain('already exists and was left unchanged')
    expect(r.out).toContain('session-only')
    expect(r.out).toContain('Recovery:')
    expect(r.keys).toEqual([MINTED_KEY])
    expect(exec.calls.some((c) => c.cmd === 'gh' && c.args.includes('set'))).toBe(false)
  })

  it('minted key with a secret write failure reports session-only recovery', async () => {
    const cwd = await makeRepo()
    const exec = makeExec({ secretSetCode: 1 })
    const fetch = makeFetch()
    const client = new StubClient([PASS])
    const r = await runInteractiveInit(cwd, {
      env: { SSH_CONNECTION: '1 2 3 4' },
      promptAnswers: ['auth-code-12345678', 'y'],
      exec,
      fetch,
      client,
    })
    expect(r.code).toBe(1)
    expect(r.out).toContain('Secret setup failed')
    expect(r.out).toContain('session-only')
    expect(r.out).toContain('Recovery:')
    expect(r.keys).toEqual([MINTED_KEY])
  })

  it('secret write failure still runs the receipt and exits nonzero', async () => {
    const cwd = await makeRepo()
    const exec = makeExec({ secretSetCode: 1 })
    const client = new StubClient([PASS])
    const r = await runInteractiveInit(cwd, {
      env: { OPENROUTER_API_KEY: SHELL_KEY },
      promptAnswers: ['y'],
      exec,
      client,
    })
    expect(r.code).toBe(1)
    expect(r.out).toContain('Secret setup failed')
    expect(r.out).toContain('Receipt verdict: approve')
    expect(r.keys).toEqual([SHELL_KEY])
  })

  it('receipt failure exits nonzero', async () => {
    const cwd = await makeRepo()
    const exec = makeExec()
    const client = new StubClient([], true)
    const r = await runInteractiveInit(cwd, {
      env: { OPENROUTER_API_KEY: SHELL_KEY },
      promptAnswers: ['n'],
      exec,
      client,
    })
    expect(r.code).toBe(1)
    expect(r.out).toContain('receipt failed')
  })

  it('non-git init skips receipt clearly as success', async () => {
    const cwd = await makeNonGit()
    const exec = makeExec({ ghAuth: false })
    const client = new StubClient([PASS])
    const r = await runInteractiveInit(cwd, {
      env: { OPENROUTER_API_KEY: SHELL_KEY },
      exec,
      client,
    })
    expect(r.code).toBe(0)
    expect(r.out).toContain('no GitHub origin remote found')
    expect(r.out).toContain('not a git repository')
    expect(r.out).toContain('receipt skipped')
    expect(r.keys).toHaveLength(0)
  })

  it('unauthenticated gh prints guidance and skips secret setup', async () => {
    const cwd = await makeRepo()
    const exec = makeExec({ ghAuth: false })
    const r = await runInteractiveInit(cwd, {
      env: { OPENROUTER_API_KEY: SHELL_KEY },
      exec,
    })
    expect(r.code).toBe(0)
    expect(r.out).toContain('gh auth login')
    expect(r.prompts).toHaveLength(0)
    expect(exec.calls.some((c) => c.cmd === 'gh' && c.args.includes('set'))).toBe(false)
  })
})
