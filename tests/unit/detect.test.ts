import { describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  defaultExec,
  defaultProbe,
  detectEnvironment,
  resolveA0Host,
  type ExecFn,
} from '../../src/detect.js'

const missing: ExecFn = async () => ({ code: 1, stdout: '', stderr: 'ENOENT: no such file' })

describe('defaultProbe', () => {
  async function withServer(
    handler: (req: { url?: string }, res: import('node:http').ServerResponse) => void,
    run: (base: string) => Promise<void>,
  ): Promise<void> {
    const server: Server = createServer(handler)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const { port } = server.address() as AddressInfo
      await run(`http://127.0.0.1:${port}`)
    } finally {
      server.close()
    }
  }

  it('follows a login redirect and finds the marker on the final page', async () => {
    // Login-gated instances 302 `/` → `/login`; the marker check must apply
    // to the page the host actually serves, not the redirect stub.
    await withServer(
      (req, res) => {
        if (req.url === '/') {
          res.writeHead(302, { location: '/login' }).end('<html>Redirecting...</html>')
          return
        }
        res.writeHead(200, { 'content-type': 'text/html' }).end('<html><title>Agent Zero</title></html>')
      },
      async (base) => {
        expect(await defaultProbe(base, 5_000)).toBe(true)
      },
    )
  })

  it('rejects a redirect to a page without the marker', async () => {
    await withServer(
      (req, res) => {
        if (req.url === '/') {
          res.writeHead(302, { location: '/other' }).end()
          return
        }
        res.writeHead(200).end('<html><title>Grafana</title></html>')
      },
      async (base) => {
        expect(await defaultProbe(base, 5_000)).toBe(false)
      },
    )
  })

  it('rejects a host that serves no marker at all', async () => {
    await withServer(
      (_req, res) => res.writeHead(200).end('<html>hello</html>'),
      async (base) => {
        expect(await defaultProbe(base, 5_000)).toBe(false)
      },
    )
  })
})

describe('resolveA0Host', () => {
  it('prefers AGENT_ZERO_HOST env over everything', async () => {
    const home = await mkdtemp(join(tmpdir(), 'argus-detect-'))
    const probe = async () => {
      throw new Error('probe should not run')
    }
    const res = await resolveA0Host({ AGENT_ZERO_HOST: 'https://a0.example.com' }, { home, probe })
    expect(res).toEqual({ host: 'https://a0.example.com', source: 'env' })
  })

  it('falls back to ~/.agent-zero/.env', async () => {
    const home = await mkdtemp(join(tmpdir(), 'argus-detect-'))
    await mkdir(join(home, '.agent-zero'), { recursive: true })
    await writeFile(
      join(home, '.agent-zero', '.env'),
      'AGENT_ZERO_COMPUTER_USE_ENABLED=1\nAGENT_ZERO_HOST=https://a0.internal\n',
    )
    const res = await resolveA0Host({}, { home, probe: async () => false })
    expect(res).toEqual({ host: 'https://a0.internal', source: 'dotfile' })
  })

  it('probes localhost:5080 as a last resort', async () => {
    const home = await mkdtemp(join(tmpdir(), 'argus-detect-'))
    const res = await resolveA0Host({}, { home, probe: async () => true })
    expect(res).toEqual({ host: 'http://localhost:5080', source: 'probe' })
  })

  it('returns undefined when nothing resolves', async () => {
    const home = await mkdtemp(join(tmpdir(), 'argus-detect-'))
    const res = await resolveA0Host({}, { home, probe: async () => false })
    expect(res.host).toBeUndefined()
    expect(res.source).toBeUndefined()
  })
})

describe('detectEnvironment', () => {
  it('reports a fully-equipped environment', async () => {
    const home = await mkdtemp(join(tmpdir(), 'argus-detect-'))
    await mkdir(join(home, '.cache', 'ms-playwright', 'chromium-1148'), { recursive: true })
    await mkdir(join(home, '.cache', 'ms-playwright', 'webkit-2100'), { recursive: true })

    const exec: ExecFn = async (cmd) =>
      cmd === 'a0'
        ? { code: 0, stdout: '2.12\n', stderr: '' }
        : { code: 0, stdout: '', stderr: '' } // gh auth status

    const report = await detectEnvironment(
      { OPENROUTER_API_KEY: 'sk-test', AGENT_ZERO_HOST: 'https://a0.example.com' },
      { exec, home, probe: async () => false },
    )
    expect(report.openrouterKey).toBe(true)
    expect(report.ghAuth).toBe(true)
    expect(report.playwrightBrowsers.sort()).toEqual(['chromium', 'webkit'])
    expect(report.a0.version).toBe('2.12')
    expect(report.a0.host).toBe('https://a0.example.com')
    expect(report.a0.hostSource).toBe('env')
  })

  it('reports a bare environment without throwing', async () => {
    const home = await mkdtemp(join(tmpdir(), 'argus-detect-'))
    const report = await detectEnvironment({}, { exec: missing, home, probe: async () => false })
    expect(report.openrouterKey).toBe(false)
    expect(report.ghAuth).toBeUndefined()
    expect(report.playwrightBrowsers).toEqual([])
    expect(report.a0.version).toBeUndefined()
    expect(report.a0.host).toBeUndefined()
  })

  it('distinguishes gh-installed-but-unauthenticated from gh-missing', async () => {
    const home = await mkdtemp(join(tmpdir(), 'argus-detect-'))
    const unauthenticated: ExecFn = async (cmd) =>
      cmd === 'gh'
        ? { code: 1, stdout: '', stderr: 'You are not logged into any GitHub hosts' }
        : { code: 1, stdout: '', stderr: 'ENOENT' }
    const report = await detectEnvironment({}, { exec: unauthenticated, home, probe: async () => false })
    expect(report.ghAuth).toBe(false)
  })

  it('spawns the a0 --version probe under the child allowlist — secrets never reach detection', async () => {
    const home = await mkdtemp(join(tmpdir(), 'argus-detect-'))
    const calls: { cmd: string; opts?: { baseEnv?: Record<string, string> } }[] = []
    const exec: ExecFn = async (cmd, _args, _timeout, _env, opts) => {
      calls.push({ cmd, ...(opts !== undefined ? { opts } : {}) })
      return { code: 1, stdout: '', stderr: 'ENOENT' }
    }
    await detectEnvironment(
      {
        PATH: '/usr/bin',
        HOME: '/home/x',
        OPENROUTER_API_KEY: 'sk-or-secret',
        GITHUB_TOKEN: 'ghp_secret',
      },
      { exec, home, probe: async () => false },
    )
    const a0Call = calls.find((c) => c.cmd === 'a0')
    expect(a0Call?.opts?.baseEnv).toEqual({ PATH: '/usr/bin', HOME: '/home/x' })
    // gh is first-party tooling — it keeps ambient env (no baseEnv override).
    const ghCall = calls.find((c) => c.cmd === 'gh')
    expect(ghCall?.opts).toBeUndefined()
  })

  it('onboarding callers can scrub the gh auth probe environment', async () => {
    const home = await mkdtemp(join(tmpdir(), 'argus-detect-'))
    const calls: { cmd: string; opts?: { baseEnv?: Record<string, string> } }[] = []
    const exec: ExecFn = async (cmd, _args, _timeout, _env, opts) => {
      calls.push({ cmd, ...(opts !== undefined ? { opts } : {}) })
      return { code: 1, stdout: '', stderr: 'ENOENT' }
    }
    await detectEnvironment(
      { PATH: '/usr/bin', HOME: '/home/x', OPENROUTER_API_KEY: 'sk-or-secret' },
      {
        exec,
        home,
        probe: async () => false,
        ghBaseEnv: { PATH: '/usr/bin', HOME: '/home/x' },
      },
    )
    const ghCall = calls.find((c) => c.cmd === 'gh')
    expect(ghCall?.opts?.baseEnv).toEqual({ PATH: '/usr/bin', HOME: '/home/x' })
    expect(JSON.stringify(ghCall)).not.toContain('sk-or-secret')
  })
})

describe('defaultExec', () => {
  it('honors baseEnv as the complete base — ambient secrets never reach the child', async () => {
    // Run the real executor (no stub) with the sentinel live in ambient env:
    // a regression that merges process.env over baseEnv would print it.
    const saved = process.env.ARGUS_SENTINEL
    process.env.ARGUS_SENTINEL = 'ambient-secret'
    try {
      const res = await defaultExec(
        process.execPath,
        ['-p', 'process.env.ARGUS_SENTINEL ?? "absent"'],
        5_000,
        undefined,
        { baseEnv: { PATH: process.env.PATH ?? '' } },
      )
      expect(res.code).toBe(0)
      expect(res.stdout.trim()).toBe('absent')
    } finally {
      if (saved === undefined) delete process.env.ARGUS_SENTINEL
      else process.env.ARGUS_SENTINEL = saved
    }
  })

  it('opts env still overlays on top of baseEnv', async () => {
    const res = await defaultExec(
      process.execPath,
      ['-p', 'process.env.ARGUS_SENTINEL ?? "absent"'],
      5_000,
      { ARGUS_SENTINEL: 'from-opts' },
      { baseEnv: { PATH: process.env.PATH ?? '' } },
    )
    expect(res.stdout.trim()).toBe('from-opts')
  })
})
