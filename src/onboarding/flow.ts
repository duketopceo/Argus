import type { Config } from '../config.js'
import { defaultExec, type ExecFn } from '../detect.js'
import { primaryReviewModel } from '../review-model.js'
import type { CliDeps } from '../cli/shared.js'
import { acquireOpenRouterKey, MANUAL_KEY_INSTRUCTIONS } from './openrouter-auth.js'
import type { BrowserOpenFn, FetchLike, PromptFn } from './prompt.js'
import { confirmPrompt, defaultPrompt } from './prompt.js'
import { formatLimitSummary, runPreflight, type KeySummary, type PreflightCheck } from './preflight.js'
import type { RepoOrigin } from './origin.js'
import { scrubbedExec } from './subprocess.js'
import type { PrOnboardingInfo } from './pr-content.js'
import { runReceipt, type ReceiptResult } from './receipt.js'
import {
  inspectSecretPrerequisites,
  setupGitHubSecret,
  type SecretPrerequisites,
  type SecretSetupResult,
} from './secrets.js'

export type OnboardingOutcomeKind =
  | 'success'
  | 'hard-failure'
  | 'auth-cancel'
  | 'auth-failure'
  | 'secret-write-failure'
  | 'receipt-failure'

export interface OnboardingFlowOptions {
  cwd: string
  env: NodeJS.ProcessEnv
  out: (line: string) => void
  err?: (line: string) => void
  config: Config
  exec?: ExecFn
  prompt?: PromptFn
  openBrowser?: BrowserOpenFn
  fetch?: FetchLike
  now?: () => number
  createClient?: CliDeps['createClient']
  origin?: RepoOrigin
  isSSH?: boolean
  loopbackTimeoutMs?: number
  waitForEnter?: (signal: AbortSignal) => Promise<boolean>
}

export interface OnboardingFlowResult {
  kind: OnboardingOutcomeKind
  keySource?: 'shell' | 'minted'
  keySummary?: KeySummary
  secretStatus?: 'configured' | 'not-configured'
  receipt?: ReceiptResult
  body: PrOnboardingInfo
}

function printPreflightChecks(out: (line: string) => void, checks: PreflightCheck[]): void {
  for (const check of checks) {
    if (check.status === 'pass') continue
    out(`${check.status.toUpperCase()} ${check.label}: ${check.detail}`)
    if (check.fix !== undefined) out(`  Fix: ${check.fix}`)
  }
}

function expirySummary(summary: KeySummary): string {
  return summary.expiresAt !== undefined ? `expires ${summary.expiresAt}` : 'no expiry reported'
}

function printKeySummary(
  out: (line: string) => void,
  keySource: 'shell' | 'minted',
  summary: KeySummary,
): void {
  out(`Key source: ${keySource === 'minted' ? 'minted in this session' : 'existing shell key'}`)
  out(`Key limit: ${formatLimitSummary(summary)}`)
  out(`Key expiry: ${expirySummary(summary)}`)
  out(
    summary.expiresAt !== undefined
      ? 'Rotation: before that expiry, mint a new key in OpenRouter and replace OPENROUTER_API_KEY in your shell and repository secret.'
      : 'Rotation: mint a new key in OpenRouter and replace OPENROUTER_API_KEY in your shell and repository secret periodically.',
  )
}

function sessionOnlyCopy(summary: KeySummary, origin: RepoOrigin | undefined): string[] {
  const lines = [
    'Repository secret OPENROUTER_API_KEY is not set; this minted key is session-only and discarded after this command.',
  ]
  const target = origin !== undefined ? origin.repo : 'owner/repo'
  const setCommand = `gh secret set OPENROUTER_API_KEY --repo ${target}`
  lines.push(`Recovery: create a key at https://openrouter.ai/settings/keys, or run: ${setCommand}`)
  if (summary.expiresAt !== undefined) {
    lines.push(`Minted key was requested with a 30-day expiry (${summary.expiresAt}).`)
  }
  return lines
}

function bodyInfo(
  keySource: 'shell' | 'minted',
  summary: KeySummary,
  secretStatus: 'configured' | 'not-configured',
  secretWritten: boolean,
): PrOnboardingInfo {
  if (!secretWritten) return { secretConfigured: secretStatus === 'configured' }
  return {
    secretConfigured: true,
    secretWritten: true,
    keySource,
    ...(summary.expiresAt !== undefined ? { expiresAt: summary.expiresAt } : {}),
  }
}

export async function runOnboardingFlow(opts: OnboardingFlowOptions): Promise<OnboardingFlowResult> {
  const exec = scrubbedExec(opts.exec ?? defaultExec)
  const prompt = opts.prompt ?? defaultPrompt
  const config = opts.config
  const prereq: SecretPrerequisites = await inspectSecretPrerequisites({
    cwd: opts.cwd,
    env: opts.env,
    exec,
    ...(opts.origin !== undefined ? { origin: opts.origin } : {}),
  })
  const origin = prereq.origin ?? opts.origin

  const existingKey = opts.env.OPENROUTER_API_KEY
  let apiKey: string
  let keySource: 'shell' | 'minted'
  if (typeof existingKey === 'string' && existingKey.length > 0) {
    apiKey = existingKey
    keySource = 'shell'
    opts.out('Using existing OPENROUTER_API_KEY from your shell environment.')
  } else {
    if (!prereq.available) {
      opts.out(`Warning: repository secret setup is unavailable (${prereq.reason ?? 'unknown reason'}).`)
      opts.out('A minted key cannot be saved to this repository and will be session-only.')
      const proceed = await confirmPrompt(
        prompt,
        'Continue with a session-only OpenRouter key? It will be discarded after this command.',
      )
      if (!proceed) {
        for (const line of MANUAL_KEY_INSTRUCTIONS) opts.out(line)
        return {
          kind: 'auth-cancel',
          body: { secretConfigured: false },
        }
      }
    }
    const auth = await acquireOpenRouterKey({
      env: opts.env,
      out: opts.out,
      prompt,
      ...(opts.openBrowser !== undefined ? { openBrowser: opts.openBrowser } : {}),
      ...(opts.fetch !== undefined ? { fetch: opts.fetch } : {}),
      ...(opts.isSSH !== undefined ? { isSSH: opts.isSSH } : {}),
      ...(opts.loopbackTimeoutMs !== undefined ? { loopbackTimeoutMs: opts.loopbackTimeoutMs } : {}),
      ...(opts.waitForEnter !== undefined ? { waitForEnter: opts.waitForEnter } : {}),
    })
    if (auth.kind === 'cancelled') {
      return { kind: 'auth-cancel', body: { secretConfigured: false } }
    }
    if (auth.kind === 'failed') {
      opts.out(`Authorization failed: ${auth.message}`)
      return { kind: 'auth-failure', body: { secretConfigured: false } }
    }
    if (auth.kind === 'existing') {
      apiKey = auth.apiKey
      keySource = 'shell'
    } else {
      apiKey = auth.apiKey
      keySource = 'minted'
    }
  }

  opts.out('Checking key and model metadata (no model calls occur).')
  const preflight = await runPreflight({
    config,
    env: opts.env,
    cwd: opts.cwd,
    apiKey,
    ...(opts.fetch !== undefined ? { fetch: opts.fetch } : {}),
    ...(opts.now !== undefined ? { now: opts.now } : {}),
  })
  printPreflightChecks(opts.out, preflight.checks)
  if (preflight.hardFailure) {
    opts.out('Preflight failed; no secret was written and no model call was made.')
    if (keySource === 'minted') {
      for (const line of sessionOnlyCopy(preflight.key, origin)) opts.out(line)
    }
    return { kind: 'hard-failure', keySource, keySummary: preflight.key, body: { secretConfigured: false } }
  }

  printKeySummary(opts.out, keySource, preflight.key)

  let secretStatus: 'configured' | 'not-configured' = 'not-configured'
  let secretWritten = false
  let secretFailure = false
  const secretResult: SecretSetupResult = await setupGitHubSecret({
    cwd: opts.cwd,
    env: opts.env,
    exec,
    prompt,
    apiKey,
    keySource,
    keySummary: preflight.key,
    ...(origin !== undefined ? { origin } : {}),
    prerequisites: prereq,
  })
  if (secretResult.kind === 'written') {
    secretStatus = 'configured'
    secretWritten = true
    opts.out('Repository secret OPENROUTER_API_KEY is configured.')
    opts.out(
      'Local shell runs still need their own OPENROUTER_API_KEY from https://openrouter.ai/settings/keys.',
    )
  } else if (secretResult.kind === 'declined') {
    if (secretResult.existing) {
      secretStatus = 'configured'
      opts.out('Repository secret OPENROUTER_API_KEY already exists and was left unchanged.')
      if (keySource === 'minted') {
        for (const line of sessionOnlyCopy(preflight.key, origin)) opts.out(line)
      }
    } else if (keySource === 'minted') {
      for (const line of sessionOnlyCopy(preflight.key, origin)) opts.out(line)
    } else {
      opts.out('Repository secret OPENROUTER_API_KEY is not set; your shell key remains in your shell environment.')
    }
  } else if (secretResult.kind === 'skipped') {
    opts.out(`Repository secret setup skipped: ${secretResult.reason}.`)
    opts.out(`  ${secretResult.guidance}`)
    if (keySource === 'minted') {
      for (const line of sessionOnlyCopy(preflight.key, origin)) opts.out(line)
    } else {
      opts.out('Your shell key remains in your shell environment.')
    }
  } else {
    secretFailure = true
    opts.out(`Secret setup failed: ${secretResult.message}`)
    if (keySource === 'minted') {
      for (const line of sessionOnlyCopy(preflight.key, origin)) opts.out(line)
    }
  }

  opts.out(`Running the local first-review receipt (${primaryReviewModel(config, opts.env)}).`)
  const receipt = await runReceipt({
    cwd: opts.cwd,
    env: opts.env,
    out: opts.out,
    ...(opts.err !== undefined ? { err: opts.err } : {}),
    apiKey,
    config,
    exec,
    ...(opts.createClient !== undefined ? { createClient: opts.createClient } : {}),
    ...(opts.now !== undefined ? { now: opts.now } : {}),
  })

  const info = bodyInfo(keySource, preflight.key, secretStatus, secretWritten)
  const base = {
    keySource,
    keySummary: preflight.key,
    secretStatus,
    receipt,
    body: info,
  }
  if (receipt.kind === 'failed') {
    return { kind: 'receipt-failure', ...base }
  }
  if (secretFailure) {
    return { kind: 'secret-write-failure', ...base }
  }
  return { kind: 'success', ...base }
}
