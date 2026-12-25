import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import {
  type BrowserOpenFn,
  type FetchLike,
  type PromptFn,
  defaultFetch,
  defaultOpenBrowser,
  defaultPrompt,
} from './prompt.js'

export const OPENROUTER_AUTH_URL = 'https://openrouter.ai/auth'
export const OPENROUTER_EXCHANGE_URL = 'https://openrouter.ai/api/v1/auth/keys'
export const KEY_LIMIT_USD = 5
export const KEY_EXPIRATION_DAYS = 30
export const KEY_LABEL = 'Argus onboarding'
export const LOOPBACK_TIMEOUT_MS = 120_000
const EXCHANGE_TIMEOUT_MS = 15_000

export const MANUAL_KEY_INSTRUCTIONS = [
  'Set OPENROUTER_API_KEY in your shell from https://openrouter.ai/settings/keys,',
  'or add it as a repository secret in GitHub.',
]

export interface PkcePair {
  verifier: string
  challenge: string
  state: string
}

export interface AuthOptions {
  env: NodeJS.ProcessEnv
  out: (line: string) => void
  prompt?: PromptFn
  openBrowser?: BrowserOpenFn
  fetch?: FetchLike
  isSSH?: boolean
  loopbackTimeoutMs?: number
  waitForEnter?: (signal: AbortSignal) => Promise<boolean>
}

export type AuthResult =
  | { kind: 'existing'; apiKey: string }
  | { kind: 'minted'; apiKey: string }
  | { kind: 'cancelled' }
  | { kind: 'failed'; message: string }

export function generatePkce(): PkcePair {
  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  const state = randomBytes(24).toString('base64url')
  return { verifier, challenge, state }
}

function applyCommonParams(url: URL, challenge: string): URL {
  url.searchParams.set('limit', String(KEY_LIMIT_USD))
  url.searchParams.set('expiration', `${KEY_EXPIRATION_DAYS}-days`)
  url.searchParams.set('key_label', KEY_LABEL)
  url.searchParams.set('code_challenge', challenge)
  url.searchParams.set('code_challenge_method', 'S256')
  return url
}

export function buildLoopbackAuthUrl(callbackUrl: string, pkce: PkcePair): string {
  const url = applyCommonParams(new URL(OPENROUTER_AUTH_URL), pkce.challenge)
  url.searchParams.set('callback_url', callbackUrl)
  url.searchParams.set('state', pkce.state)
  return url.toString()
}

export function buildPasteCodeAuthUrl(pkce: PkcePair): string {
  return applyCommonParams(new URL(OPENROUTER_AUTH_URL), pkce.challenge).toString()
}

function isLikelySsh(env: NodeJS.ProcessEnv): boolean {
  return Boolean(env.SSH_CONNECTION || env.SSH_TTY || env.SSH_CLIENT)
}

function isValidAuthCode(code: string): boolean {
  return /^[A-Za-z0-9._~-]{8,512}$/.test(code)
}

export function defaultWaitForEnter(signal: AbortSignal): Promise<boolean> {
  if (!process.stdin.isTTY) return Promise.resolve(false)
  return new Promise((resolve) => {
    const wasFlowing = process.stdin.readableFlowing === true
    let settled = false
    const finish = (value: boolean) => {
      if (settled) return
      settled = true
      process.stdin.off('data', onData)
      process.stdin.off('end', onEnd)
      process.stdin.off('close', onEnd)
      signal.removeEventListener('abort', onAbort)
      if (!wasFlowing) process.stdin.pause()
      resolve(value)
    }
    const onData = (chunk: Buffer | string) => {
      const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8')
      if (text.includes('\n') || text.includes('\r')) finish(true)
    }
    const onEnd = () => finish(false)
    const onAbort = () => finish(false)
    if (signal.aborted || process.stdin.readableEnded || process.stdin.destroyed) {
      finish(false)
      return
    }
    signal.addEventListener('abort', onAbort, { once: true })
    process.stdin.on('data', onData)
    process.stdin.once('end', onEnd)
    process.stdin.once('close', onEnd)
    process.stdin.resume()
  })
}

type CallbackOutcome =
  | { kind: 'code'; code: string }
  | { kind: 'closed' }

async function runLoopback(
  pkce: PkcePair,
  opts: {
    out: (line: string) => void
    openBrowser: BrowserOpenFn
    timeoutMs: number
    waitForEnter: (signal: AbortSignal) => Promise<boolean>
  },
): Promise<{ kind: 'code'; code: string } | { kind: 'fallback' }> {
  let resolveCode: ((value: CallbackOutcome) => void) | undefined
  const callback = new Promise<CallbackOutcome>((resolve) => {
    resolveCode = resolve
  })
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    if (url.pathname !== '/callback') {
      res.writeHead(404, { Connection: 'close' })
      res.end('Not found')
      return
    }
    const state = url.searchParams.get('state')
    const code = url.searchParams.get('code')
    if (state !== pkce.state) {
      res.writeHead(400, { Connection: 'close' })
      res.end('Invalid state')
      return
    }
    if (code === null || !isValidAuthCode(code)) {
      res.writeHead(400, { Connection: 'close' })
      res.end('Missing authorization code')
      return
    }
    res.writeHead(200, { Connection: 'close', 'Content-Type': 'text/plain' })
    res.end('Authorization received. Return to your terminal.')
    resolveCode?.({ kind: 'code', code })
  })
  server.on('connection', (socket) => socket.on('error', () => undefined))

  let port: number
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => resolve())
    })
    const address = server.address() as AddressInfo
    port = address.port
  } catch {
    return { kind: 'fallback' }
  }

  const closeServer = () => new Promise<void>((resolve) => {
    server.close(() => resolve())
    server.closeAllConnections?.()
  })

  const callbackUrl = `http://127.0.0.1:${port}/callback`
  const authUrl = buildLoopbackAuthUrl(callbackUrl, pkce)
  let opened: boolean
  try {
    opened = await opts.openBrowser(authUrl)
  } catch {
    opened = false
  }
  if (!opened) {
    await closeServer()
    return { kind: 'fallback' }
  }

  opts.out(authUrl)
  opts.out('Waiting for the OpenRouter callback... press Enter to use paste-code.')

  const controller = new AbortController()
  const enter = opts.waitForEnter(controller.signal).catch(() => false)
  let timer: ReturnType<typeof setTimeout> | undefined
  const timedOut = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), opts.timeoutMs)
  })
  const outcome = await Promise.race([
    callback.then((value) => ({ kind: value.kind === 'code' ? 'code' as const : 'closed' as const, value })),
    enter.then((pressed) =>
      pressed ? { kind: 'enter' as const } : new Promise<never>(() => undefined),
    ),
    timedOut.then(() => ({ kind: 'timeout' as const })),
  ])
  controller.abort()
  if (timer !== undefined) clearTimeout(timer)
  await closeServer()
  if (outcome.kind === 'code' && outcome.value.kind === 'code') {
    return { kind: 'code', code: outcome.value.code }
  }
  return { kind: 'fallback' }
}

async function pasteCodeFlow(
  pkce: PkcePair,
  opts: { out: (line: string) => void; prompt: PromptFn; fetch: FetchLike },
): Promise<AuthResult> {
  const url = buildPasteCodeAuthUrl(pkce)
  opts.out('Open this URL to authorize Argus:')
  opts.out(url)
  let code: string | undefined
  for (let attempt = 0; attempt < 3; attempt++) {
    const answer = await opts.prompt('Paste the authorization code (leave blank to cancel): ')
    const candidate = answer.trim()
    if (candidate === '') {
      opts.out('Authorization cancelled.')
      for (const line of MANUAL_KEY_INSTRUCTIONS) opts.out(line)
      return { kind: 'cancelled' }
    }
    if (isValidAuthCode(candidate)) {
      code = candidate
      break
    }
    opts.out('That code is not valid. Paste the code OpenRouter showed you.')
  }
  if (code === undefined) {
    opts.out('Authorization failed after three invalid code attempts.')
    for (const line of MANUAL_KEY_INSTRUCTIONS) opts.out(line)
    return { kind: 'failed', message: 'invalid authorization code' }
  }
  return await exchangeCode(code, pkce.verifier, opts)
}

async function exchangeCode(
  code: string,
  verifier: string,
  opts: { out: (line: string) => void; fetch: FetchLike },
): Promise<AuthResult> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), EXCHANGE_TIMEOUT_MS)
  try {
    let res: Response
    try {
      res = await opts.fetch(OPENROUTER_EXCHANGE_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code,
          code_verifier: verifier,
          code_challenge_method: 'S256',
        }),
        signal: controller.signal,
      })
    } catch {
      opts.out('Authorization exchange failed: network error.')
      for (const line of MANUAL_KEY_INSTRUCTIONS) opts.out(line)
      return { kind: 'failed', message: 'authorization exchange network error' }
    }
    if (!res.ok) {
      const status = res.status >= 400 && res.status <= 599 ? res.status : 'unknown'
      opts.out(`Authorization exchange failed (HTTP ${status}).`)
      for (const line of MANUAL_KEY_INSTRUCTIONS) opts.out(line)
      return { kind: 'failed', message: `authorization exchange failed (HTTP ${status})` }
    }
    let parsed: unknown
    try {
      parsed = await res.json()
    } catch {
      parsed = undefined
    }
    const key = typeof parsed === 'object' && parsed !== null && 'key' in parsed
      ? (parsed as { key?: unknown }).key
      : undefined
    if (typeof key !== 'string' || key.length === 0) {
      opts.out('Authorization exchange returned an unusable response.')
      for (const line of MANUAL_KEY_INSTRUCTIONS) opts.out(line)
      return { kind: 'failed', message: 'authorization exchange returned no key' }
    }
    opts.out('OpenRouter key authorized for this session.')
    return { kind: 'minted', apiKey: key }
  } finally {
    clearTimeout(timer)
  }
}

export async function acquireOpenRouterKey(opts: AuthOptions): Promise<AuthResult> {
  const existing = opts.env.OPENROUTER_API_KEY
  if (typeof existing === 'string' && existing.length > 0) {
    return { kind: 'existing', apiKey: existing }
  }
  const prompt = opts.prompt ?? defaultPrompt
  const openBrowser = opts.openBrowser ?? defaultOpenBrowser
  const doFetch = opts.fetch ?? defaultFetch
  const pkce = generatePkce()
  const ssh = opts.isSSH ?? isLikelySsh(opts.env)
  let code: string | undefined
  if (!ssh) {
    const loopback = await runLoopback(pkce, {
      out: opts.out,
      openBrowser,
      timeoutMs: opts.loopbackTimeoutMs ?? LOOPBACK_TIMEOUT_MS,
      waitForEnter: opts.waitForEnter ?? defaultWaitForEnter,
    })
    if (loopback.kind === 'code') code = loopback.code
  }
  if (code !== undefined) {
    opts.out('OpenRouter callback received; exchanging authorization code.')
    return await exchangeCode(code, pkce.verifier, { out: opts.out, fetch: doFetch })
  }
  return await pasteCodeFlow(pkce, { out: opts.out, prompt, fetch: doFetch })
}
