import { createHash } from 'node:crypto'

import { parseInstructions } from '../config.js'
import { isReviewProfile, type ReviewProfile } from './packs.js'

export const REVIEW_POLICY_FILE = 'REVIEW.md'
export const REVIEW_PROTOCOL_SCHEMA_VERSION = 1 as const

export const MAX_POLICY_BYTES = 64 * 1024
const MAX_POLICY_RULES = 200
const MAX_RUBRIC_CHARS = 20_000

export interface ReviewInstruction {
  glob: string
  rule: string
}

/** Declarative policy fields declared by a committed REVIEW.md. */
export interface ReviewPolicy {
  profiles?: ReviewProfile[]
  langPacks?: boolean
  instructions?: ReviewInstruction[]
  rubric?: string
}

/** Effective prompt policy after config, base policy, and operator overrides. */
export interface ReviewProtocol {
  schemaVersion: typeof REVIEW_PROTOCOL_SCHEMA_VERSION
  profiles: ReviewProfile[]
  langPacks: boolean
  instructions: ReviewInstruction[]
  rubric: string | null
}

export type BasePolicyStatus = 'loaded' | 'absent' | 'unavailable'

/** Audit stamp recorded with a review and surfaced in manifest diagnostics. */
export interface ReviewProtocolStamp {
  schemaVersion: typeof REVIEW_PROTOCOL_SCHEMA_VERSION
  sha256: string
  baseStatus: BasePolicyStatus
  baseFile?: typeof REVIEW_POLICY_FILE
  baseSha?: string
}

export interface ReviewPolicySource {
  status: BasePolicyStatus
  policy: ReviewPolicy
  baseSha?: string
  detail?: string
}

interface ReviewConfigFields {
  profiles: readonly ReviewProfile[]
  langPacks: boolean
  instructions: readonly ReviewInstruction[]
}

function uniqueProfiles(values: readonly string[]): ReviewProfile[] {
  return [...new Set(values.filter(isReviewProfile))]
}

function parseBoolean(raw: string, key: string): boolean {
  const value = raw.trim().toLowerCase()
  if (value === 'true' || value === 'on' || value === '1') return true
  if (value === 'false' || value === 'off' || value === '0') return false
  throw new Error(`${key} must be true or false, got ${JSON.stringify(raw.trim())}`)
}

function parseRuleBullet(line: string, index: number): ReviewInstruction {
  const bullet = /^[-*]\s+(.+)$/.exec(line)
  if (bullet === null) {
    throw new Error(`REVIEW.md Rules line ${index} must be a "- <glob>: <rule>" bullet`)
  }
  const body = bullet[1] ?? ''
  const match = /^(?:`([^`]+)`|([^:`]+?))\s*:\s*(.+)$/.exec(body)
  const glob = (match?.[1] ?? match?.[2] ?? '').trim()
  const rule = (match?.[3] ?? '').trim()
  if (glob === '' || rule === '') {
    throw new Error(
      `REVIEW.md Rules line ${index} must be a "- <glob>: <rule>" bullet with non-empty values`,
    )
  }
  return { glob, rule }
}

/**
 * Parse the constrained, declarative REVIEW.md format. Unknown sections,
 * malformed metadata, bad profile names, and malformed bullets throw: a
 * silent typo must not deaden the owner's review policy.
 */
export function parseReviewPolicy(text: string): ReviewPolicy {
  if (Buffer.byteLength(text, 'utf8') > MAX_POLICY_BYTES) {
    throw new Error(`REVIEW.md exceeds ${MAX_POLICY_BYTES} bytes`)
  }
  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  const withoutComments = normalized.replace(/<!--[\s\S]*?-->/g, '')
  const lines = withoutComments.split('\n')

  const policy: ReviewPolicy = {}
  let section: 'preamble' | 'rules' | 'rubric' = 'preamble'
  let sawRules = false
  let sawRubric = false
  const rules: ReviewInstruction[] = []
  const rubricLines: string[] = []

  for (let i = 0; i < lines.length; i += 1) {
    const lineNo = i + 1
    const raw = lines[i] ?? ''
    const line = raw.trimEnd()
    const trimmed = line.trim()

    const heading = /^(#{1,6})\s+(.+?)\s*$/.exec(trimmed)
    if (heading !== null) {
      const level = heading[1]?.length ?? 0
      const name = (heading[2] ?? '').trim().toLowerCase()
      if (level === 1) {
        if (section === 'preamble') continue
        if (section === 'rubric') {
          rubricLines.push(line)
          continue
        }
        throw new Error(`REVIEW.md line ${lineNo}: unsupported heading in Rules section`)
      }
      if (level === 2) {
        if (name === 'rules') {
          if (sawRules) throw new Error(`REVIEW.md line ${lineNo}: duplicate Rules section`)
          sawRules = true
          section = 'rules'
          continue
        }
        if (name === 'rubric') {
          if (sawRubric) throw new Error(`REVIEW.md line ${lineNo}: duplicate Rubric section`)
          sawRubric = true
          section = 'rubric'
          continue
        }
        throw new Error(`REVIEW.md line ${lineNo}: unsupported section "${heading[2] ?? ''}"`)
      }
      if (section === 'rubric') {
        rubricLines.push(line)
        continue
      }
      throw new Error(`REVIEW.md line ${lineNo}: unsupported heading depth`)
    }

    if (section === 'rules') {
      if (trimmed !== '') rules.push(parseRuleBullet(trimmed, lineNo))
      continue
    }
    if (section === 'rubric') {
      rubricLines.push(line)
      continue
    }

    if (trimmed === '') continue
    if (section !== 'preamble') {
      throw new Error(`REVIEW.md line ${lineNo}: unexpected content outside a section`)
    }

    const metadata = /^([A-Za-z][A-Za-z-]*)\s*:\s*(.*)$/.exec(trimmed)
    if (metadata === null) {
      throw new Error(`REVIEW.md line ${lineNo}: unsupported metadata`)
    }
    const key = (metadata[1] ?? '').toLowerCase()
    const value = metadata[2] ?? ''
    if (key === 'profiles') {
      if (policy.profiles !== undefined) {
        throw new Error(`REVIEW.md line ${lineNo}: duplicate profiles declaration`)
      }
      const names = value
        .split(',')
        .map((name) => name.trim())
        .filter((name) => name !== '')
      for (const name of names) {
        if (!isReviewProfile(name)) {
          throw new Error(
            `REVIEW.md line ${lineNo}: unknown review profile "${name}" (known: security, perf, debloat)`,
          )
        }
      }
      policy.profiles = uniqueProfiles(names)
    } else if (key === 'lang-packs' || key === 'language-packs') {
      if (policy.langPacks !== undefined) {
        throw new Error(`REVIEW.md line ${lineNo}: duplicate language-pack declaration`)
      }
      policy.langPacks = parseBoolean(value, `REVIEW.md line ${lineNo} ${key}`)
    } else {
      throw new Error(`REVIEW.md line ${lineNo}: unsupported metadata "${metadata[1] ?? ''}"`)
    }
  }

  if (rules.length > MAX_POLICY_RULES) {
    throw new Error(`REVIEW.md declares ${rules.length} rules; maximum is ${MAX_POLICY_RULES}`)
  }
  if (rules.length > 0) policy.instructions = rules
  else if (sawRules) policy.instructions = []

  const rubric = rubricLines.join('\n').trim()
  if (rubric.length > MAX_RUBRIC_CHARS) {
    throw new Error(`REVIEW.md rubric exceeds ${MAX_RUBRIC_CHARS} characters`)
  }
  if (rubric !== '') policy.rubric = rubric

  return policy
}

/** Resolve the policy actually sent to the review model. */
export function resolveEffectiveProtocol(
  config: ReviewConfigFields,
  base: ReviewPolicy,
  env: Record<string, string | undefined>,
  warn?: (line: string) => void,
): ReviewProtocol {
  let profiles = uniqueProfiles(base.profiles ?? config.profiles)
  let langPacks = base.langPacks ?? config.langPacks
  let instructions = (base.instructions ?? config.instructions).map((entry) => ({
    glob: entry.glob.trim(),
    rule: entry.rule.trim(),
  }))
  const rubric = base.rubric?.trim() || null

  const envProfiles = env.ARGUS_REVIEW_PROFILES?.trim()
  if (envProfiles !== undefined && envProfiles !== '') {
    profiles = uniqueProfiles(envProfiles.split(',').map((name) => name.trim()))
  }

  const envLangPacks = env.ARGUS_REVIEW_LANG_PACKS?.trim().toLowerCase()
  if (envLangPacks !== undefined && envLangPacks !== '') {
    if (envLangPacks === '0' || envLangPacks === 'false' || envLangPacks === 'off') {
      langPacks = false
    } else if (envLangPacks === '1' || envLangPacks === 'true' || envLangPacks === 'on') {
      langPacks = true
    }
  }

  const envInstructions = env.ARGUS_REVIEW_INSTRUCTIONS?.trim()
  if (envInstructions !== undefined && envInstructions !== '') {
    try {
      instructions = parseInstructions(JSON.parse(envInstructions))
    } catch (e) {
      warn?.(`warning: ignoring invalid ARGUS_REVIEW_INSTRUCTIONS: ${(e as Error).message}`)
    }
  }

  return {
    schemaVersion: REVIEW_PROTOCOL_SCHEMA_VERSION,
    profiles,
    langPacks,
    instructions,
    rubric,
  }
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>
    const keys = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort()
    return `{${keys
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
      .join(',')}}`
  }
  return JSON.stringify(value)
}

function normalizeProtocol(protocol: ReviewProtocol): ReviewProtocol {
  return {
    schemaVersion: REVIEW_PROTOCOL_SCHEMA_VERSION,
    profiles: uniqueProfiles(protocol.profiles),
    langPacks: protocol.langPacks,
    instructions: protocol.instructions.map((entry) => ({
      glob: entry.glob.trim(),
      rule: entry.rule.trim(),
    })),
    rubric: protocol.rubric?.trim() || null,
  }
}

/** Stable SHA-256 over the normalized effective prompt policy. */
export function hashProtocol(protocol: ReviewProtocol): string {
  return createHash('sha256').update(canonicalJson(normalizeProtocol(protocol))).digest('hex')
}

export function stampReviewProtocol(
  protocol: ReviewProtocol,
  source: Pick<ReviewPolicySource, 'status' | 'baseSha'>,
): ReviewProtocolStamp {
  return {
    schemaVersion: REVIEW_PROTOCOL_SCHEMA_VERSION,
    sha256: hashProtocol(protocol),
    baseStatus: source.status,
    ...(source.status === 'loaded' ? { baseFile: REVIEW_POLICY_FILE } : {}),
    ...(source.baseSha !== undefined ? { baseSha: source.baseSha } : {}),
  }
}

export function canonicalProtocolJson(protocol: ReviewProtocol): string {
  return canonicalJson(normalizeProtocol(protocol))
}
