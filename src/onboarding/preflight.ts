import {
  type Config,
  applyBudgetSetting,
  parseBudgetSetting,
} from '../config.js'
import { resolveBudgetCaps, evaluateCaps, periodSpend, resolveJournalDir } from '../spend.js'
import { reviewModelCandidates } from '../review-model.js'
import { type FetchLike, defaultFetch } from './prompt.js'

export const OPENROUTER_KEY_URL = 'https://openrouter.ai/api/v1/key'
export const OPENROUTER_MODELS_URL = 'https://openrouter.ai/api/v1/models'
const PREFLIGHT_TIMEOUT_MS = 10_000
const EXPIRY_WARNING_WINDOW_MS = 7 * 24 * 60 * 60 * 1000

export type PreflightStatus = 'pass' | 'warn' | 'fail'

export interface PreflightCheck {
  id: string
  label: string
  status: PreflightStatus
  detail: string
  fix?: string
}

export interface KeySummary {
  limitUsd?: number
  remainingUsd?: number
  expiresAt?: string
}

export function formatLimitSummary(summary: KeySummary): string {
  const parts: string[] = []
  if (summary.limitUsd !== undefined) parts.push(`limit $${summary.limitUsd.toFixed(2)}`)
  else parts.push('no finite key limit reported')
  if (summary.remainingUsd !== undefined) parts.push(`remaining $${summary.remainingUsd.toFixed(2)}`)
  else parts.push('remaining spend not reported')
  return parts.join(', ')
}

export interface PreflightResult {
  checks: PreflightCheck[]
  hardFailure: boolean
  key: KeySummary
}

export interface PreflightOptions {
  config: Config
  env: NodeJS.ProcessEnv
  cwd: string
  apiKey: string
  fetch?: FetchLike
  now?: () => number
}

interface ParsedKey {
  limitUsd?: number
  remainingUsd?: number
  isFreeTier?: boolean
  expiresAt?: string
  expiresMs?: number
  hasLimit: boolean
  hasExpiry: boolean
}

interface KeyParseFailure {
  error: string
}

function check(
  id: string,
  label: string,
  status: PreflightStatus,
  detail: string,
  fix?: string,
): PreflightCheck {
  return { id, label, status, detail, ...(fix !== undefined ? { fix } : {}) }
}

function formatUsd(value: number): string {
  return `$${value.toFixed(4)}`
}

function parseExpiry(value: unknown): { raw?: string; ms?: number } | KeyParseFailure {
  if (value === null || value === undefined) return {}
  if (typeof value === 'number' && Number.isFinite(value)) {
    const ms = value < 1_000_000_000_000 ? value * 1000 : value
    const date = new Date(ms)
    if (Number.isNaN(date.getTime())) return { error: 'key expiry is malformed' }
    return { raw: date.toISOString(), ms }
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const date = new Date(value)
    if (Number.isNaN(date.getTime())) return { error: 'key expiry is malformed' }
    return { raw: value, ms: date.getTime() }
  }
  return { error: 'key expiry is malformed' }
}

function isParseFailure(value: unknown): value is KeyParseFailure {
  return typeof value === 'object' && value !== null && 'error' in value
}

function parseKeyPayload(payload: unknown): ParsedKey | KeyParseFailure {
  if (typeof payload !== 'object' || payload === null) return { error: 'key metadata response is malformed' }
  const data = 'data' in payload ? (payload as { data?: unknown }).data : undefined
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    return { error: 'key metadata response is malformed' }
  }
  const record = data as Record<string, unknown>
  const limit = record.limit
  const remaining = record.limit_remaining
  const freeTier = record.is_free_tier
  const parsed: ParsedKey = { hasLimit: false, hasExpiry: false }
  if (limit !== null && limit !== undefined) {
    if (typeof limit !== 'number' || !Number.isFinite(limit)) {
      return { error: 'key spend limit is malformed' }
    }
    parsed.limitUsd = limit
    parsed.hasLimit = true
  }
  if (remaining !== null && remaining !== undefined) {
    if (typeof remaining !== 'number' || !Number.isFinite(remaining)) {
      return { error: 'key remaining spend is malformed' }
    }
    parsed.remainingUsd = remaining
  }
  if (freeTier !== null && freeTier !== undefined) {
    if (typeof freeTier !== 'boolean') return { error: 'key free-tier flag is malformed' }
    parsed.isFreeTier = freeTier
  }
  const expiry = parseExpiry(record.expires_at)
  if (isParseFailure(expiry)) return expiry
  if (expiry.raw !== undefined && expiry.ms !== undefined) {
    parsed.expiresAt = expiry.raw
    parsed.expiresMs = expiry.ms
    parsed.hasExpiry = true
  }
  return parsed
}

function parseModelSlug(slug: string): { endpointSlug: string } | { error: string } {
  const match = /^([A-Za-z0-9][A-Za-z0-9._-]*)\/([A-Za-z0-9][A-Za-z0-9._-]*)(?::([A-Za-z0-9._-]+))?$/.exec(
    slug,
  )
  if (match === null) return { error: `model id "${slug}" is malformed` }
  const base = `${match[1]}/${match[2]}`
  const variant = match[3]
  if (variant === undefined) return { endpointSlug: base }
  if (!['free', 'batch', 'nitro', 'floor', 'exacto', 'online'].includes(variant)) {
    return { error: `model alias ":${variant}" is unknown` }
  }
  return { endpointSlug: variant === 'batch' ? base : `${base}:${variant}` }
}

async function fetchJson(
  url: string,
  apiKey: string,
  doFetch: FetchLike,
): Promise<{ ok: true; status: number; payload: unknown } | { ok: false; status?: number; error: string }> {
  let res: Response
  try {
    res = await doFetch(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(PREFLIGHT_TIMEOUT_MS),
    })
  } catch {
    return { ok: false, error: 'network error' }
  }
  if (!res.ok) return { ok: false, status: res.status, error: `HTTP ${res.status}` }
  try {
    return { ok: true, status: res.status, payload: await res.json() }
  } catch {
    return { ok: false, status: res.status, error: 'malformed JSON response' }
  }
}

function keyRequestFailure(status: number | undefined): string {
  if (status === 401 || status === 403) return 'key was rejected by OpenRouter'
  if (status !== undefined) return `key metadata request failed (HTTP ${status})`
  return 'key metadata request failed'
}

function keyRequestFix(status: number | undefined): string {
  if (status === 401 || status === 403) {
    return 'replace OPENROUTER_API_KEY with a usable key, or unset it and re-run init'
  }
  return 'check network access to openrouter.ai and retry'
}

export async function runPreflight(opts: PreflightOptions): Promise<PreflightResult> {
  const doFetch = opts.fetch ?? defaultFetch
  const now = (opts.now ?? Date.now)()
  const checks: PreflightCheck[] = []
  const keySummary: KeySummary = {}

  if (opts.apiKey === '') {
    checks.push(
      check('key-validity', 'Key validity', 'fail', 'no OpenRouter key is available',
        'set OPENROUTER_API_KEY or authorize a key with init'),
    )
    return { checks, hardFailure: true, key: keySummary }
  }

  const keyRes = await fetchJson(OPENROUTER_KEY_URL, opts.apiKey, doFetch)
  if (!keyRes.ok) {
    const status = keyRes.status
    if (status === 401 || status === 403) {
      checks.push(
        check('key-validity', 'Key validity', 'fail', keyRequestFailure(status), keyRequestFix(status)),
      )
    } else {
      checks.push(
        check('key-validity', 'Key validity', 'fail',
          `${keyRequestFailure(status)}: ${keyRes.error}`, keyRequestFix(status)),
      )
    }
    return { checks, hardFailure: true, key: keySummary }
  }
  const parsedKey = parseKeyPayload(keyRes.payload)
  if (isParseFailure(parsedKey)) {
    checks.push(
      check('key-validity', 'Key validity', 'fail', parsedKey.error,
        'check the key in OpenRouter and retry'),
    )
    return { checks, hardFailure: true, key: keySummary }
  }
  if (parsedKey.limitUsd !== undefined) keySummary.limitUsd = parsedKey.limitUsd
  if (parsedKey.remainingUsd !== undefined) keySummary.remainingUsd = parsedKey.remainingUsd
  if (parsedKey.expiresAt !== undefined) keySummary.expiresAt = parsedKey.expiresAt

  checks.push(check('key-validity', 'Key validity', 'pass', 'OpenRouter accepted the key'))

  let keyUsable = true
  if (parsedKey.limitUsd !== undefined && parsedKey.limitUsd <= 0) {
    keyUsable = false
    checks.push(
      check('key-limit', 'Key spend limit', 'fail',
        `key spend limit is ${formatUsd(parsedKey.limitUsd)}`,
        'raise the key limit in OpenRouter or mint a new key'),
    )
  } else if (parsedKey.remainingUsd !== undefined && parsedKey.remainingUsd <= 0) {
    keyUsable = false
    checks.push(
      check('key-limit', 'Key spend limit', 'fail',
        `key remaining spend is ${formatUsd(parsedKey.remainingUsd)}`,
        'raise the key limit in OpenRouter or mint a new key'),
    )
  } else if (!parsedKey.hasLimit) {
    checks.push(
      check('key-limit', 'Key spend limit', 'warn', 'key has no finite spend limit',
        'set a spend limit on the key in OpenRouter'),
    )
  } else {
    const remaining = parsedKey.remainingUsd !== undefined
      ? `, ${formatUsd(parsedKey.remainingUsd)} remaining`
      : ''
    checks.push(
      check('key-limit', 'Key spend limit', 'pass',
        `limit ${formatUsd(parsedKey.limitUsd ?? 0)}${remaining}`),
    )
  }

  if (parsedKey.hasExpiry && parsedKey.expiresMs !== undefined) {
    if (parsedKey.expiresMs <= now) {
      keyUsable = false
      checks.push(
        check('key-expiry', 'Key expiry', 'fail', `key expired at ${parsedKey.expiresAt ?? 'unknown'}`,
          'mint a new key or replace OPENROUTER_API_KEY'),
      )
    } else if (parsedKey.expiresMs - now <= EXPIRY_WARNING_WINDOW_MS) {
      checks.push(
        check('key-expiry', 'Key expiry', 'warn',
          `key expires within 7 days (${parsedKey.expiresAt ?? 'unknown'})`,
          'rotate the key before it expires'),
      )
    } else {
      checks.push(
        check('key-expiry', 'Key expiry', 'pass', `key expires ${parsedKey.expiresAt ?? 'later'}`),
      )
    }
  } else {
    checks.push(
      check('key-expiry', 'Key expiry', 'warn', 'key has no expiry metadata',
        'set an expiry in OpenRouter to limit exposure'),
    )
  }

  if (parsedKey.isFreeTier === true) {
    checks.push(
      check('free-tier', 'Free tier', 'warn', 'key is on the free tier; quota may be limited',
        'add credit in OpenRouter if paid reviews are expected'),
    )
  } else if (parsedKey.isFreeTier === false) {
    checks.push(check('free-tier', 'Free tier', 'pass', 'key is not on the free tier'))
  }

  checks.push(
    check('account-credit', 'Account credit', 'warn',
      parsedKey.remainingUsd !== undefined && parsedKey.remainingUsd > 0
        ? `remaining key spend is ${formatUsd(parsedKey.remainingUsd)}, but account credit is unverified; a paid review may fail with HTTP 402`
        : 'account credit is unverified; a paid review may fail with HTTP 402',
      'confirm account credit in the OpenRouter dashboard'),
  )

  let localBudget = opts.config.codeReviewBudgetUsd
  const budgetSetting = parseBudgetSetting(opts.env.ARGUS_BUDGET_USD)
  if (budgetSetting.kind === 'invalid') {
    checks.push(
      check('local-budget', 'Local review budget', 'warn',
        `ignoring invalid ARGUS_BUDGET_USD="${opts.env.ARGUS_BUDGET_USD ?? ''}"`,
        'set ARGUS_BUDGET_USD to a non-negative number'),
    )
  } else {
    const applied = applyBudgetSetting(budgetSetting)
    if (applied !== 'keep') localBudget = applied
  }
  if (localBudget === undefined) {
    if (!checks.some((c) => c.id === 'local-budget')) {
      checks.push(
        check('local-budget', 'Local review budget', 'warn', 'local review budget is uncapped',
          'set codeReviewBudgetUsd in config or ARGUS_BUDGET_USD'),
      )
    }
  } else {
    checks.push(
      check('local-budget', 'Local review budget', 'pass', `local budget ${formatUsd(localBudget)}`),
    )
  }
  if (
    localBudget !== undefined &&
    parsedKey.remainingUsd !== undefined &&
    parsedKey.remainingUsd > 0 &&
    parsedKey.remainingUsd < localBudget
  ) {
    checks.push(
      check('key-remaining-budget', 'Key remaining vs budget', 'warn',
        `key remaining ${formatUsd(parsedKey.remainingUsd)} is below the local budget ${formatUsd(localBudget)}`,
        'raise the key limit or lower codeReviewBudgetUsd'),
    )
  }

  const journalDir = resolveJournalDir(opts.config.spendJournalDir, opts.env, opts.cwd)
  const period = periodSpend(journalDir, now)
  if (period.readError) {
    checks.push(
      check('spend-journal', 'Spend journal', 'warn', 'spend journal is unreadable',
        'check permissions on the journal directory'),
    )
  } else if (period.corrupt > 0) {
    checks.push(
      check('spend-journal', 'Spend journal', 'warn',
        `spend journal has ${period.corrupt} corrupt record(s); excluded from period totals`,
        'repair or remove corrupt lines from spend.ndjson'),
    )
  } else {
    checks.push(
      check('spend-journal', 'Spend journal', 'pass',
        `readable (${formatUsd(period.dayUsd)} today, ${formatUsd(period.monthUsd)} this month)`),
    )
  }

  const capWarnings: string[] = []
  const budgetCaps = resolveBudgetCaps(opts.config.budgetCaps, opts.env, (line) => capWarnings.push(line))
  if (budgetCaps === undefined) {
    if (capWarnings.length > 0) {
      checks.push(
        check('budget-caps', 'Period budget caps', 'warn', capWarnings.join('; '),
          'fix ARGUS_BUDGET_DAILY_USD / ARGUS_BUDGET_MONTHLY_USD'),
      )
    } else {
      checks.push(
        check('budget-caps', 'Period budget caps', 'pass', 'no period budget caps configured'),
      )
    }
  } else {
    const verdict = evaluateCaps(budgetCaps, period)
    const details = [...capWarnings, ...verdict.alerts]
    if (verdict.stop !== undefined) details.push(`${verdict.stop}; a review would be skipped before any model call`)
    if (details.length > 0) {
      checks.push(
        check('budget-caps', 'Period budget caps', 'warn', details.join('; '),
          'raise or reset the org period cap before running a review'),
      )
    } else {
      checks.push(
        check('budget-caps', 'Period budget caps', 'pass', 'within configured period caps'),
      )
    }
  }

  if (keyUsable) {
    const modelChecks = await Promise.all(
      reviewModelCandidates(opts.config, opts.env).map(async (model): Promise<PreflightCheck> => {
        const id = `model:${model}`
        const parsedModel = parseModelSlug(model)
        if ('error' in parsedModel) {
          return check(id, `Model ${model}`, 'fail', parsedModel.error,
            'configure a valid OpenRouter model slug')
        }
        const url = `${OPENROUTER_MODELS_URL}/${parsedModel.endpointSlug}/endpoints`
        const modelRes = await fetchJson(url, opts.apiKey, doFetch)
        if (!modelRes.ok) {
          const status = modelRes.status
          let detail: string
          if (status === 404) detail = `model "${model}" was not found`
          else if (status === 401 || status === 403) detail = `model metadata for "${model}" was rejected`
          else if (status !== undefined) detail = `model metadata for "${model}" failed (HTTP ${status})`
          else detail = `model metadata for "${model}" failed: ${modelRes.error}`
          return check(id, `Model ${model}`, 'fail', detail,
            'configure a valid OpenRouter model slug or check network access')
        }
        const payload = modelRes.payload
        const data = typeof payload === 'object' && payload !== null && 'data' in payload
          ? (payload as { data?: unknown }).data
          : undefined
        const endpoints = typeof data === 'object' && data !== null && 'endpoints' in data
          ? (data as { endpoints?: unknown }).endpoints
          : undefined
        if (!Array.isArray(endpoints)) {
          return check(id, `Model ${model}`, 'fail', `model metadata for "${model}" is malformed`,
            'configure a valid OpenRouter model slug or retry')
        }
        if (endpoints.length === 0) {
          return check(id, `Model ${model}`, 'fail', `model "${model}" has no available endpoints`,
            'choose a model with an active OpenRouter endpoint')
        }
        return check(id, `Model ${model}`, 'pass',
          `model endpoint metadata available (${endpoints.length} endpoint${endpoints.length === 1 ? '' : 's'})`)
      }),
    )
    checks.push(...modelChecks)
  }

  return { checks, hardFailure: checks.some((c) => c.status === 'fail'), key: keySummary }
}
