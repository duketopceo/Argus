import { afterEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import {
  acquireOpenRouterKey,
  buildLoopbackAuthUrl,
  defaultWaitForEnter,
  buildPasteCodeAuthUrl,
  generatePkce,
  OPENROUTER_EXCHANGE_URL,
} from '../../src/onboarding/openrouter-auth.js'
import type { FetchLike } from '../../src/onboarding/prompt.js'

const SENTINEL_KEY = 'sk-or-sentinel-auth-key'
const CODE = 'code-sentinel-123456'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

afterEach(() => {
  vi.useRealTimers()
})

describe('openrouter auth', () => {
  it('uses an existing shell key without prompting or fetching', async () => {
    const prompt = vi.fn()
    const doFetch = vi.fn()
    const openBrowser = vi.fn()
    const result = await acquireOpenRouterKey({
      env: { OPENROUTER_API_KEY: SENTINEL_KEY },
      out: vi.fn(),
      prompt,
      openBrowser,
      fetch: doFetch as unknown as FetchLike,
    })
    expect(result).toEqual({ kind: 'existing', apiKey: SENTINEL_KEY })
    expect(prompt).not.toHaveBeenCalled()
    expect(doFetch).not.toHaveBeenCalled()
    expect(openBrowser).not.toHaveBeenCalled()
  })

  it('builds loopback and paste-code URLs with scoped key defaults', () => {
    const pkce = { verifier: 'v', challenge: 'challenge', state: 'state-1' }
    const loopback = new URL(buildLoopbackAuthUrl('http://127.0.0.1:4321/callback', pkce))
    expect(loopback.origin + loopback.pathname).toBe('https://openrouter.ai/auth')
    expect(loopback.searchParams.get('callback_url')).toBe('http://127.0.0.1:4321/callback')
    expect(loopback.searchParams.get('state')).toBe('state-1')
    expect(loopback.searchParams.get('limit')).toBe('5')
    expect(loopback.searchParams.get('expiration')).toBe('30-days')
    expect(loopback.searchParams.get('key_label')).toBe('Argus onboarding')
    expect(loopback.searchParams.get('code_challenge_method')).toBe('S256')

    const paste = new URL(buildPasteCodeAuthUrl(pkce))
    expect(paste.searchParams.get('callback_url')).toBeNull()
    expect(paste.searchParams.get('state')).toBeNull()
    expect(paste.searchParams.get('limit')).toBe('5')
    expect(paste.searchParams.get('expiration')).toBe('30-days')
    expect(paste.searchParams.get('key_label')).toBe('Argus onboarding')
    expect(paste.searchParams.get('code_challenge_method')).toBe('S256')
  })

  it('generates distinct S256 PKCE verifier, challenge, and state', () => {
    const a = generatePkce()
    const b = generatePkce()
    expect(a.verifier).not.toBe(b.verifier)
    expect(a.state).not.toBe(b.state)
    expect(a.challenge.length).toBeGreaterThan(20)
    expect(a.challenge).not.toBe(a.verifier)
  })

  it('completes loopback PKCE, rejects a bad state, and keeps waiting for the good callback', async () => {
    const out: string[] = []
    const calls: string[] = []
    const doFetch: FetchLike = async (input, init) => {
      calls.push(String(input))
      expect(input).toBe(OPENROUTER_EXCHANGE_URL)
      const body = JSON.parse(String(init?.body)) as { code: string; code_verifier: string }
      expect(body.code).toBe(CODE)
      expect(body.code_verifier.length).toBeGreaterThan(20)
      return jsonResponse({ key: SENTINEL_KEY })
    }
    let stateSeen = ''
    let callbackUrl = ''
    const result = await acquireOpenRouterKey({
      env: {},
      out: (line) => out.push(line),
      prompt: vi.fn(),
      fetch: doFetch,
      openBrowser: async (url) => {
        const parsed = new URL(url)
        stateSeen = parsed.searchParams.get('state') ?? ''
        const callback = parsed.searchParams.get('callback_url')
        if (callback === null) return false
        callbackUrl = callback
        const bad = await fetch(`${callback}?code=${CODE}&state=wrong`)
        expect(bad.status).toBe(400)
        setTimeout(() => {
          void fetch(`${callback}?code=${CODE}&state=${stateSeen}`)
        }, 5)
        return true
      },
    })
    expect(result).toEqual({ kind: 'minted', apiKey: SENTINEL_KEY })
    expect(calls).toEqual([OPENROUTER_EXCHANGE_URL])
    const printed = new URL(lastAuthUrl(out))
    expect(printed.searchParams.get('callback_url')).toBe(callbackUrl)
    expect(callbackUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback/)
    await expect(fetch(`${callbackUrl}?code=${CODE}&state=${stateSeen}`)).rejects.toThrow()
    expect(out.join('\n')).not.toContain(SENTINEL_KEY)
    expect(JSON.stringify(calls)).not.toContain(SENTINEL_KEY)
  })

  it('pauses stdin again when the Enter wait ends on a paused stream', async () => {
    const pause = vi.spyOn(process.stdin, 'pause').mockImplementation(() => process.stdin)
    const resume = vi.spyOn(process.stdin, 'resume').mockImplementation(() => process.stdin)
    const oldTTY = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY')
    const oldFlowing = Object.getOwnPropertyDescriptor(process.stdin, 'readableFlowing')
    try {
      Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true })
      Object.defineProperty(process.stdin, 'readableFlowing', { value: null, configurable: true })
      const controller = new AbortController()
      const waiting = defaultWaitForEnter(controller.signal)
      controller.abort()
      await expect(waiting).resolves.toBe(false)
      expect(resume).toHaveBeenCalled()
      expect(pause).toHaveBeenCalled()
    } finally {
      pause.mockRestore()
      resume.mockRestore()
      if (oldTTY) Object.defineProperty(process.stdin, 'isTTY', oldTTY)
      else Reflect.deleteProperty(process.stdin, 'isTTY')
      if (oldFlowing) Object.defineProperty(process.stdin, 'readableFlowing', oldFlowing)
      else Reflect.deleteProperty(process.stdin, 'readableFlowing')
    }
  })

  it('resolves the Enter wait when stdin ends or is already closed', async () => {
    const stdinDescriptor = Object.getOwnPropertyDescriptor(process, 'stdin')
    const fake = Object.assign(new EventEmitter(), {
      isTTY: true,
      readableFlowing: null as boolean | null,
      readableEnded: false,
      destroyed: false,
      resume: vi.fn(),
      pause: vi.fn(),
    })
    Object.defineProperty(process, 'stdin', { value: fake, configurable: true })
    try {
      const waiting = defaultWaitForEnter(new AbortController().signal)
      fake.emit('end')
      await expect(waiting).resolves.toBe(false)
      expect(fake.resume).toHaveBeenCalled()
      expect(fake.pause).toHaveBeenCalled()
      expect(fake.listenerCount('end')).toBe(0)
      expect(fake.listenerCount('close')).toBe(0)
      expect(fake.listenerCount('data')).toBe(0)

      fake.readableEnded = true
      const alreadyEnded = defaultWaitForEnter(new AbortController().signal)
      await expect(alreadyEnded).resolves.toBe(false)
      expect(fake.resume).toHaveBeenCalledTimes(1)
    } finally {
      if (stdinDescriptor !== undefined) Object.defineProperty(process, 'stdin', stdinDescriptor)
    }
  })

  it('times out a stalled PKCE exchange and returns a failed result', async () => {
    vi.useFakeTimers()
    let seenSignal: AbortSignal | undefined
    const result = acquireOpenRouterKey({
      env: { SSH_CONNECTION: '1 2 3 4' },
      out: () => undefined,
      prompt: async () => CODE,
      fetch: async (_input, init) => {
        seenSignal = init?.signal ?? undefined
        return await new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          )
        })
      },
    })
    await vi.advanceTimersByTimeAsync(15_000)
    await expect(result).resolves.toEqual({
      kind: 'failed',
      message: 'authorization exchange network error',
    })
    expect(seenSignal?.aborted).toBe(true)
  })

  it('switches to paste-code when Enter is pressed during loopback wait', async () => {
    const out: string[] = []
    const result = await acquireOpenRouterKey({
      env: {},
      out: (line) => out.push(line),
      prompt: async () => CODE,
      fetch: async () => jsonResponse({ key: SENTINEL_KEY }),
      openBrowser: async () => true,
      waitForEnter: async () => true,
    })
    expect(result).toEqual({ kind: 'minted', apiKey: SENTINEL_KEY })
    const page = out.join('\n')
    expect(page).toContain('https://openrouter.ai/auth?')
    expect(page).toContain('code_challenge_method=S256')
    const pasteUrl = lastAuthUrl(out)
    expect(pasteUrl).not.toContain('callback_url=')
    expect(pasteUrl).not.toContain('&state=')
  })

  it.each([
    ['browser failure', { openBrowser: async () => false }],
    ['SSH session', { env: { SSH_CONNECTION: '1 2 3 4' } }],
  ])('selects paste-code on %s and omits callback_url', async (_label, overrides) => {
    const out: string[] = []
    let promptCalls = 0
    const result = await acquireOpenRouterKey({
      env: {},
      ...overrides,
      out: (line) => out.push(line),
      prompt: async () => {
        promptCalls += 1
        return CODE
      },
      fetch: async () => jsonResponse({ key: SENTINEL_KEY }),
      openBrowser: overrides.openBrowser ?? (async () => true),
    })
    expect(result).toEqual({ kind: 'minted', apiKey: SENTINEL_KEY })
    expect(promptCalls).toBe(1)
    const page = out.join('\n')
    expect(page).not.toContain('callback_url=')
    expect(page).not.toContain('&state=')
    expect(page).toContain('key_label=Argus+onboarding')
    expect(page).toContain('limit=5')
    expect(page).toContain('expiration=30-days')
    expect(page).toContain('code_challenge_method=S256')
  })

  it('falls back after the loopback timeout', async () => {
    vi.useFakeTimers()
    const out: string[] = []
    const promise = acquireOpenRouterKey({
      env: {},
      out: (line) => out.push(line),
      prompt: async () => '',
      fetch: async () => jsonResponse({ key: SENTINEL_KEY }),
      openBrowser: async () => true,
      waitForEnter: () => new Promise<boolean>(() => undefined),
      loopbackTimeoutMs: 120_000,
    })
    await vi.advanceTimersByTimeAsync(4_000)
    await vi.advanceTimersByTimeAsync(120_000)
    const result = await promise
    expect(result).toEqual({ kind: 'cancelled' })
    expect(lastAuthUrl(out)).toContain('https://openrouter.ai/auth?')
    expect(lastAuthUrl(out)).not.toContain('callback_url=')
  })

  it('cancels on blank paste code and prints manual instructions', async () => {
    const out: string[] = []
    const doFetch = vi.fn()
    const result = await acquireOpenRouterKey({
      env: { SSH_TTY: 'tty' },
      out: (line) => out.push(line),
      prompt: async () => '   ',
      fetch: doFetch as unknown as FetchLike,
    })
    expect(result).toEqual({ kind: 'cancelled' })
    expect(doFetch).not.toHaveBeenCalled()
    expect(out.join('\n')).toContain('OPENROUTER_API_KEY')
    expect(out.join('\n')).toContain('https://openrouter.ai/settings/keys')
  })

  it('re-prompts malformed code up to three times and fails without echoing input', async () => {
    const out: string[] = []
    const answers = ['not a code!!', 'also bad', 'still bad']; let i = 0
    const result = await acquireOpenRouterKey({
      env: { SSH_TTY: 'tty' },
      out: (line) => out.push(line),
      prompt: async () => answers[i++] ?? '',
      fetch: vi.fn() as unknown as FetchLike,
    })
    expect(result.kind).toBe('failed')
    expect(i).toBe(3)
    expect(out.join('\n')).not.toContain('not a code')
  })

  it('exchanges the pasted code with the verifier and hides the key', async () => {
    const out: string[] = []
    const requests: { url: string; body: string }[] = []
    const result = await acquireOpenRouterKey({
      env: { SSH_TTY: 'tty' },
      out: (line) => out.push(line),
      prompt: async () => CODE,
      fetch: async (url, init) => {
        requests.push({ url, body: String(init?.body) })
        return jsonResponse({ key: SENTINEL_KEY })
      },
    })
    expect(result).toEqual({ kind: 'minted', apiKey: SENTINEL_KEY })
    expect(requests).toHaveLength(1)
    expect(requests[0].url).toBe(OPENROUTER_EXCHANGE_URL)
    expect(requests[0].body).not.toContain(SENTINEL_KEY)
    expect(requests[0].body).toContain(CODE)
    expect(out.join('\n')).not.toContain(SENTINEL_KEY)
    expect(out.join('\n')).not.toContain(CODE)
  })

  it.each([
    ['4xx', async () => new Response('unauthorized sentinel-body', { status: 401 })],
    ['5xx', async () => new Response('broken sentinel-body', { status: 503 })],
    ['malformed', async () => new Response('not-json', { status: 200 })],
    ['network', async () => { throw new Error(`network ${SENTINEL_KEY}`) }],
  ])('fails sanitized on %s exchange without echoing code or key', async (_label, doFetch) => {
    const out: string[] = []
    const result = await acquireOpenRouterKey({
      env: { SSH_TTY: 'tty' },
      out: (line) => out.push(line),
      prompt: async () => CODE,
      fetch: doFetch as FetchLike,
    })
    expect(result.kind).toBe('failed')
    const text = out.join('\n')
    expect(text).not.toContain(CODE)
    expect(text).not.toContain(SENTINEL_KEY)
    expect(text).not.toContain('sentinel-body')
  })
})

function lastAuthUrl(lines: string[]): string {
  return [...lines].reverse().find((line) => line.startsWith('https://openrouter.ai/auth?')) ?? ''
}
