import { parseArgs } from 'node:util'

import { defaultExec, type ExecFn } from '../detect.js'
import { loadBaseReviewPolicy } from '../review/base-policy.js'
import {
  canonicalProtocolJson,
  hashProtocol,
  resolveEffectiveProtocol,
  REVIEW_POLICY_FILE,
  REVIEW_PROTOCOL_SCHEMA_VERSION,
  type ReviewPolicySource,
  type ReviewProtocol,
} from '../review/protocol.js'
import {
  type CliDeps,
  type Ctx,
  loadCliConfig,
  reportError,
  resolveCheckoutTrust,
  usageError,
} from './shared.js'

export const PROTOCOL_USAGE = `Usage: argus-reviewer protocol show [options]


Prints the effective review protocol, its canonical SHA-256 hash, and the
base-commit provenance of REVIEW.md. Reads the base commit through git,
never the worktree or HEAD.

Options:
  --base <ref>   Base ref to inspect (defaults to diffBase, ARGUS_DIFF_BASE,
                 GITHUB_BASE_REF, origin/main, then main)
  -h, --help     Show this help

Env overrides (ARGUS_REVIEW_PROFILES, ARGUS_REVIEW_LANG_PACKS,
ARGUS_REVIEW_INSTRUCTIONS) are applied before hashing.`

const GIT_TIMEOUT_MS = 15_000
const COMMIT_SHA_RE = /^[0-9a-f]{7,40}$/i
const BASE_CANDIDATES = ['origin/main', 'main'] as const

async function resolveRefSha(
  cwd: string,
  ref: string,
  exec: ExecFn,
): Promise<string | undefined> {
  if (ref === '' || ref.startsWith('-')) return undefined
  const result = await exec(
    'git',
    ['-c', 'safe.directory=*', '-C', cwd, 'rev-parse', '--verify', `${ref}^{commit}`],
    GIT_TIMEOUT_MS,
  )
  if (result.code !== 0) return undefined
  const sha = result.stdout.trim()
  return COMMIT_SHA_RE.test(sha) ? sha.toLowerCase() : undefined
}

async function mergeBaseWithHead(
  cwd: string,
  sha: string,
  exec: ExecFn,
): Promise<string | undefined> {
  const result = await exec(
    'git',
    ['-c', 'safe.directory=*', '-C', cwd, 'merge-base', sha, 'HEAD'],
    GIT_TIMEOUT_MS,
  )
  if (result.code !== 0) return undefined
  const mb = result.stdout.trim()
  return COMMIT_SHA_RE.test(mb) ? mb.toLowerCase() : undefined
}

function renderProtocol(protocol: ReviewProtocol, sha256: string, base: {
  ref: string | undefined
  sha: string | undefined
  status: string
  detail?: string
}): string[] {
  const lines = [
    `Protocol: ${sha256}`,
    `Base: ${base.sha ?? 'unknown'}${base.ref !== undefined ? ` (${base.ref})` : ''}`,
    `REVIEW.md: ${base.status}${base.detail !== undefined ? ` (${base.detail})` : ''}`,
    `Profiles: ${protocol.profiles.length > 0 ? protocol.profiles.join(', ') : '(none)'}`,
    `Language packs: ${protocol.langPacks ? 'on' : 'off'}`,
    `Rules: ${protocol.instructions.length}`,
  ]
  for (const rule of protocol.instructions) lines.push(`- \`${rule.glob}\`: ${rule.rule}`)
  lines.push('Rubric:')
  if (protocol.rubric === null) lines.push('(none)')
  else lines.push(...protocol.rubric.split('\n'))
  return lines
}

/** `argus protocol show` — inspect the same effective protocol a review uses. */
export async function cmdProtocol(args: string[], ctx: Ctx, deps: CliDeps): Promise<number> {
  const subcommand = args[0]
  if (subcommand === undefined || subcommand === '--help' || subcommand === '-h' || subcommand === 'help') {
    ctx.out(PROTOCOL_USAGE)
    return 0
  }
  if (subcommand !== 'show') {
    usageError(ctx, 'protocol', `unknown protocol subcommand: ${subcommand}`, 'argus-reviewer protocol show')
    return 2
  }
  const { values } = parseArgs({
    args: args.slice(1),
    allowPositionals: false,
    options: {
      help: { type: 'boolean', short: 'h', default: false },
      base: { type: 'string' },
    },
  })
  if (values.help) {
    ctx.out(PROTOCOL_USAGE)
    return 0
  }
  if (values.base !== undefined && values.base.trim() === '') {
    usageError(
      ctx,
      'protocol',
      '--base requires a non-empty ref',
      'argus-reviewer protocol show --base main',
    )
    return 2
  }

  const trustResult = await resolveCheckoutTrust(ctx)
  const config = await loadCliConfig(ctx, trustResult.trust)
  const exec = deps.exec ?? defaultExec

  const explicitBase = values.base?.trim()
  const configuredBase =
    (config.diffBase ?? '').trim() ||
    (ctx.env.ARGUS_DIFF_BASE ?? '').trim() ||
    (ctx.env.GITHUB_BASE_REF ?? '').trim()
  const candidates =
    explicitBase !== undefined && explicitBase !== ''
      ? [explicitBase]
      : [...new Set([configuredBase, ...BASE_CANDIDATES].filter((ref) => ref !== ''))]

  let baseRef: string | undefined
  let baseSha: string | undefined
  for (const ref of candidates) {
    const resolved = await resolveRefSha(ctx.cwd, ref, exec)
    if (resolved !== undefined) {
      baseRef = ref
      baseSha = (await mergeBaseWithHead(ctx.cwd, resolved, exec)) ?? resolved
      break
    }
  }
  if (baseSha === undefined) {
    reportError(
      ctx,
      new Error(`base ref not found (tried ${candidates.join(', ') || 'none'})`),
      'protocol show',
      'CONFIG_INVALID',
    )
    return 1
  }

  let source: ReviewPolicySource
  try {
    source = await loadBaseReviewPolicy({ cwd: ctx.cwd, baseSha, exec })
  } catch (e) {
    reportError(ctx, e, `${REVIEW_POLICY_FILE} at base ${baseSha}`, 'CONFIG_INVALID')
    return 1
  }
  if (source.status === 'unavailable') {
    ctx.err(
      `warning: base ${REVIEW_POLICY_FILE} unavailable at ${source.baseSha ?? baseSha}` +
        `${source.detail !== undefined ? `: ${source.detail}` : ''}`,
    )
  }
  const protocol = resolveEffectiveProtocol(config.review, source.policy, ctx.env, ctx.err)
  const sha256 = hashProtocol(protocol)

  if (ctx.json) {
    const payload = {
      schemaVersion: REVIEW_PROTOCOL_SCHEMA_VERSION,
      sha256,
      canonical: canonicalProtocolJson(protocol),
      protocol,
      base: {
        ref: baseRef,
        sha: source.baseSha ?? baseSha,
        status: source.status,
        file: source.status === 'loaded' ? REVIEW_POLICY_FILE : null,
        ...(source.detail !== undefined ? { detail: source.detail } : {}),
      },
    }
    ctx.out(JSON.stringify(payload, null, 2))
    return 0
  }

  for (const line of renderProtocol(protocol, sha256, {
    ref: baseRef,
    sha: source.baseSha ?? baseSha,
    status: source.status,
    ...(source.detail !== undefined ? { detail: source.detail } : {}),
  })) {
    ctx.out(line)
  }
  return 0
}
