import { describe, expect, it } from 'vitest'
import { existsSync } from 'node:fs'
import { chmod, mkdtemp, readdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { main } from '../../src/cli.js'
import type { ExecFn, ExecResult } from '../../src/detect.js'

const SENTINEL = 'sk-or-doctor-sentinel-never-print'
const EXPIRY = '2027-01-20T00:00:00.000Z'
const NOW = Date.parse('2026-12-25T12:00:00.000Z')
const MIN_ENV = {
  PATH: process.env.PATH ?? '',
  HOME: process.env.HOME ?? '',
  AGENT_ZERO_HOST: 'http://127.0.0.1:1',
}

interface World {
  inside?: boolean
  origin?: string
  ghAuth?: boolean
  ghAuthHost?: string
  ghInstalled?: boolean
  secrets?: { name: string; updatedAt?: string }[]
  secretListFail?: boolean
}

interface Call {
  cmd: string
  args: string[]
  env: Record<string, string> | undefined
  baseEnv: Record<string, string> | undefined
}

function makeExec(world: World): { exec: ExecFn; calls: Call[] } {
  const calls: Call[] = []
  const ok = (stdout = ''): ExecResult => ({ code: 0, stdout, stderr: '' })
  const fail = (code = 1, stderr = 'fail'): ExecResult => ({ code, stdout: '', stderr })
  const exec: ExecFn = async (cmd, args, _t, env, opts) => {
    calls.push({
      cmd,
      args: [...args],
      env,
      baseEnv: opts?.baseEnv !== undefined ? { ...opts.baseEnv } : undefined,
    })
    if (cmd === 'a0') return { code: 127, stdout: '', stderr: 'missing', spawnError: true }
    if (cmd === 'gh') {
      if (world.ghInstalled === false) {
        return { code: 127, stdout: '', stderr: 'missing', spawnError: true }
      }
      const a = args.join(' ')
      if (a.startsWith('auth status')) {
        const hostFlag = args.indexOf('--hostname')
        const checkedHost = hostFlag >= 0 ? args[hostFlag + 1] : undefined
        if (checkedHost !== undefined && world.ghAuthHost !== undefined && checkedHost !== world.ghAuthHost) {
          return fail(1, 'not logged in to host')
        }
        return world.ghAuth === false ? fail(1, 'not logged in') : ok()
      }
      if (a.startsWith('secret list')) {
        return world.secretListFail === true ? fail(1, 'denied') : ok(JSON.stringify(world.secrets ?? []))
      }
      if (a.startsWith('secret set')) return fail(1, 'doctor must never write')
      return fail(1, 'unexpected gh')
    }
    if (cmd === 'git') {
      const a = args.join(' ')
      if (a.includes('rev-parse --is-inside-work-tree')) {
        return world.inside === false ? fail(128) : ok('true\n')
      }
      if (a.includes('remote get-url origin')) {
        return world.origin !== undefined ? ok(`${world.origin}\n`) : fail(2)
      }
      return fail(1)
    }
    return fail(127)
  }
  return { exec, calls }
}

function makeFetch(opts: { keyStatus?: number } = {}): {
  fetch: (input: string, init?: RequestInit) => Promise<Response>
  urls: string[]
} {
  const urls: string[] = []
  return {
    urls,
    fetch: async (input) => {
      const url = String(input)
      urls.push(url)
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

async function runDoctor(
  cwd: string,
  world: World = {},
  opts: {
    env?: NodeJS.ProcessEnv
    keyStatus?: number
    fetchImpl?: ReturnType<typeof makeFetch>
    execWorld?: ReturnType<typeof makeExec>
    spawnGuard?: { called: string[] }
  } = {},
): Promise<{
  code: number
  out: string
  err: string
  calls: Call[]
  fetchUrls: string[]
}> {
  const execWorld = opts.execWorld ?? makeExec(world)
  const fetchImpl = opts.fetchImpl ?? makeFetch({ ...(opts.keyStatus !== undefined ? { keyStatus: opts.keyStatus } : {}) })
  const out: string[] = []
  const err: string[] = []
  const guard = opts.spawnGuard
  const code = await main(['doctor'], {
    cwd,
    env: { ...MIN_ENV, ...opts.env },
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    exec: execWorld.exec,
    fetch: fetchImpl.fetch,
    now: () => NOW,
    prompt: async () => {
      guard?.called.push('prompt')
      throw new Error('doctor must not prompt')
    },
    openBrowser: async () => {
      guard?.called.push('openBrowser')
      throw new Error('doctor must not open browser')
    },
    createClient: () => {
      guard?.called.push('createClient')
      throw new Error('doctor must not create a model client')
    },
  })
  return {
    code,
    out: out.join('\n'),
    err: err.join('\n'),
    calls: execWorld.calls,
    fetchUrls: fetchImpl.urls,
  }
}

describe('doctor', () => {
  it('valid key and model exit 0 with account-credit warning, no writes, and no side-effect seams', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'argus-doctor-'))
    const before = (await readdir(cwd)).sort()
    const guard = { called: [] as string[] }
    const execWorld = makeExec({
      origin: 'git@github.com:acme/widgets.git',
      secrets: [{ name: 'OPENROUTER_API_KEY', updatedAt: '2026-12-20T00:00:00Z' }],
    })
    const r = await runDoctor(
      cwd,
      {},
      {
        env: { OPENROUTER_API_KEY: SENTINEL },
        execWorld,
        spawnGuard: guard,
      },
    )
    expect(r.code).toBe(0)
    expect(r.out).toContain('PASS Key validity')
    expect(r.out).toContain('PASS Key summary')
    expect(r.out).toContain('WARN Account credit')
    expect(r.out).toContain('PASS Repository secret')
    expect(r.out).toContain('value cannot be validated')
    expect(r.out).not.toContain(SENTINEL)
    expect(r.out).not.toContain('sk-or-')
    expect(() => JSON.parse(r.out.trim())).toThrow()
    expect(guard.called).toEqual([])
    expect(execWorld.calls.some((c) => c.cmd === 'gh' && c.args.includes('set'))).toBe(false)
    expect((await readdir(cwd)).sort()).toEqual(before)
  })

  it('scopes the gh auth check to the origin host', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'argus-doctor-'))
    const matched = makeExec({ origin: 'git@ghe.example.com:acme/widgets.git', ghAuthHost: 'ghe.example.com' })
    const ok = await runDoctor(cwd, {}, { execWorld: matched })
    expect(ok.code).toBe(0)
    expect(ok.out).toContain('PASS gh auth')
    const auth = matched.calls.find((call) => call.cmd === 'gh' && call.args.includes('--hostname'))
    expect(auth?.args).toEqual(['auth', 'status', '--hostname', 'ghe.example.com', '--active'])

    const mismatched = makeExec({ origin: 'git@github.com:acme/widgets.git', ghAuthHost: 'ghe.example.com' })
    const warn = await runDoctor(cwd, {}, { execWorld: mismatched })
    expect(warn.code).toBe(0)
    expect(warn.out).toContain('WARN gh auth')
    expect(warn.out).toContain('gh is not authenticated')
    expect(mismatched.calls.some((call) => call.cmd === 'gh' && call.args.includes('secret'))).toBe(false)
  })

  it('hard preflight exits nonzero', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'argus-doctor-'))
    const r = await runDoctor(
      cwd,
      { origin: 'git@github.com:acme/widgets.git' },
      { env: { OPENROUTER_API_KEY: SENTINEL }, keyStatus: 401 },
    )
    expect(r.code).toBe(1)
    expect(r.out).toContain('FAIL Key validity')
    expect(r.out).not.toContain('PASS Key summary')
    expect(r.out).toContain('WARN Key summary')
    expect(r.out).toContain('unavailable because key metadata was not read')
    expect(r.out).toContain('1 fail(s)')
    expect(r.out).not.toContain(SENTINEL)
  })

  it('no key warns, skips live checks, exits 0, and makes no fetch', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'argus-doctor-'))
    const r = await runDoctor(cwd, { ghInstalled: false, origin: undefined }, { env: {} })
    expect(r.code).toBe(0)
    expect(r.out).toContain('WARN Key presence')
    expect(r.out).toContain('Live checks skipped: no OPENROUTER_API_KEY.')
    expect(r.out).toContain('skipped because OPENROUTER_API_KEY is not set')
    expect(r.fetchUrls).toHaveLength(0)
  })

  it('invalid config fails before any fetch', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'argus-doctor-'))
    await writeFile(join(cwd, 'argus-reviewer.config.json'), '{bad', 'utf8')
    const fetchImpl = makeFetch()
    const r = await runDoctor(cwd, {}, { env: { OPENROUTER_API_KEY: SENTINEL }, fetchImpl })
    expect(r.code).toBe(1)
    expect(fetchImpl.urls).toHaveLength(0)
    expect(r.out).toBe('')
  })

  it('untrusted TypeScript config never executes and warns', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'argus-doctor-'))
    const marker = join(cwd, 'executed.marker')
    await writeFile(
      join(cwd, 'argus-reviewer.config.ts'),
      `import { writeFileSync } from 'node:fs'\nwriteFileSync(${JSON.stringify(marker)}, 'ran')\nexport default {}\n`,
      'utf8',
    )
    const r = await runDoctor(
      cwd,
      { ghInstalled: false, origin: undefined },
      { env: { ARGUS_UNTRUSTED: '1' } },
    )
    expect(r.code).toBe(0)
    expect(r.out).toContain('untrusted checkout; project TypeScript config was not executed')
    expect(existsSync(marker)).toBe(false)
    expect(r.err).toContain('ignored')
  })

  it('loads a trusted TypeScript config read-only without writing into the checkout', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'argus-doctor-readonly-'))
    await writeFile(join(cwd, 'helper.js'), 'export const budget = 2\n', 'utf8')
    await writeFile(
      join(cwd, 'argus-reviewer.config.ts'),
      "import { budget } from './helper.js'\nexport default { codeReviewBudgetUsd: budget }\n",
      'utf8',
    )
    await chmod(join(cwd, 'helper.js'), 0o444)
    await chmod(join(cwd, 'argus-reviewer.config.ts'), 0o444)
    await chmod(cwd, 0o555)
    try {
      const r = await runDoctor(cwd, { ghInstalled: false, origin: undefined }, { env: {} })
      expect(r.code).toBe(0)
      expect(r.out).toContain('PASS Config')
      expect(r.out).toContain('loaded trusted config')
      expect(r.err).not.toContain('CONFIG_INVALID')
      expect((await readdir(cwd)).sort()).toEqual(['argus-reviewer.config.ts', 'helper.js'])
    } finally {
      await chmod(cwd, 0o755)
    }
  })

  it('warns on missing gh auth, absent secret, stale secret, and unreadable secret list', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'argus-doctor-'))
    const unauth = await runDoctor(
      cwd,
      { origin: 'git@github.com:acme/widgets.git', ghAuth: false },
      { env: {} },
    )
    expect(unauth.code).toBe(0)
    expect(unauth.out).toContain('WARN gh auth')
    expect(unauth.out).toContain('skipped because gh is not authenticated')

    const absent = await runDoctor(
      cwd,
      { origin: 'git@github.com:acme/widgets.git', secrets: [] },
      { env: {} },
    )
    expect(absent.out).toContain('WARN Repository secret')
    expect(absent.out).toContain('OPENROUTER_API_KEY is absent')

    const stale = await runDoctor(
      cwd,
      {
        origin: 'git@github.com:acme/widgets.git',
        secrets: [{ name: 'OPENROUTER_API_KEY', updatedAt: '2026-01-01T00:00:00Z' }],
      },
      { env: {} },
    )
    expect(stale.out).toContain('older than 30 days')

    const unreadable = await runDoctor(
      cwd,
      { origin: 'git@github.com:acme/widgets.git', secretListFail: true },
      { env: {} },
    )
    expect(unreadable.out).toContain('could not read repository secrets')
  })

  it('secret listing receives a sanitized environment without the key sentinel', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'argus-doctor-'))
    const execWorld = makeExec({
      origin: 'git@github.com:acme/widgets.git',
      secrets: [{ name: 'OPENROUTER_API_KEY', updatedAt: '2026-12-20T00:00:00Z' }],
    })
    const r = await runDoctor(cwd, {}, { env: { OPENROUTER_API_KEY: SENTINEL }, execWorld })
    expect(r.code).toBe(0)
    const list = execWorld.calls.find((c) => c.cmd === 'gh' && c.args.includes('list')) as Call
    expect(list.args).toEqual(['secret', 'list', '--repo', 'acme/widgets', '--json', 'name,updatedAt'])
    expect(list.baseEnv).not.toHaveProperty('OPENROUTER_API_KEY')
    expect(JSON.stringify(list)).not.toContain(SENTINEL)
  })

  it('warns outside a git repository and when origin is missing', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'argus-doctor-'))
    const r = await runDoctor(cwd, { inside: false, ghInstalled: false }, { env: {} })
    expect(r.code).toBe(0)
    expect(r.out).toContain('WARN Repository')
    expect(r.out).toContain('not inside a git repository')
    const noOrigin = await runDoctor(cwd, { inside: true, ghInstalled: false }, { env: {} })
    expect(noOrigin.out).toContain('WARN Origin')
    expect(noOrigin.out).toContain('no GitHub origin remote')
  })

  it('help lists doctor in Setup within 80 columns', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'argus-doctor-'))
    const lines: string[] = []
    const code = await main(['--help'], {
      cwd,
      env: { ...MIN_ENV },
      out: (l) => lines.push(l),
      err: () => undefined,
    })
    expect(code).toBe(0)
    const helpLines = lines.join('\n').split('\n')
    const start = helpLines.findIndex((l) => l.includes('Setup'))
    const doctorIndex = helpLines.findIndex((l) => l.includes('argus-reviewer doctor'))
    const setupHelpIndex = helpLines.findIndex((l) => l.includes('argus-reviewer --help'))
    expect(start).toBeGreaterThanOrEqual(0)
    expect(doctorIndex).toBeGreaterThan(start)
    expect(doctorIndex).toBeLessThan(setupHelpIndex)
    const doctorLine = helpLines[doctorIndex] as string
    expect(doctorLine.length).toBeLessThanOrEqual(80)
    expect(helpLines.filter((l) => l.length > 80)).toEqual([])

    const helpOut: string[] = []
    const helpCode = await main(['doctor', '--help'], {
      cwd,
      env: { ...MIN_ENV },
      out: (l) => helpOut.push(l),
      err: () => undefined,
    })
    expect(helpCode).toBe(0)
    expect(helpOut.join('\n')).toContain('Usage: argus-reviewer doctor')
    expect(helpOut.join('\n')).toContain('Read-only diagnosis')
  })
})
