import type { Config } from '../config.js'
import { defaultExec, detectEnvironment } from '../detect.js'
import { resolveOrigin } from '../onboarding/origin.js'
import { formatLimitSummary, runPreflight, type KeySummary, type PreflightCheck } from '../onboarding/preflight.js'
import {
  buildGhSecretEnv,
  inspectSecretPrerequisites,
  listRepositorySecrets,
  SECRET_NAME,
} from '../onboarding/secrets.js'
import { scrubbedExec } from '../onboarding/subprocess.js'
import {
  type CliDeps,
  type Ctx,
  loadCliConfig,
  reportError,
  resolveCheckoutTrust,
} from './shared.js'

const SECRET_STALE_MS = 30 * 24 * 60 * 60 * 1000
const DOCTOR_USAGE = `Usage: argus-reviewer doctor

Read-only diagnosis of local onboarding, key metadata, configured models, and
repository secret age. Never prompts, authorizes, writes files, changes GitHub
state, or runs a model call.

Options:
  -h, --help   Show this help`

interface Tally {
  fail: number
  warn: number
}

function report(
  out: (line: string) => void,
  tally: Tally,
  status: 'PASS' | 'WARN' | 'FAIL',
  label: string,
  detail: string,
  fix?: string,
): void {
  if (status === 'FAIL') tally.fail += 1
  if (status === 'WARN') tally.warn += 1
  out(`${status} ${label}: ${detail}`)
  if (fix !== undefined && status !== 'PASS') out(`  Fix: ${fix}`)
}

function printPreflight(
  out: (line: string) => void,
  tally: Tally,
  checks: PreflightCheck[],
): void {
  for (const check of checks) {
    const status = check.status === 'pass' ? 'PASS' : check.status === 'warn' ? 'WARN' : 'FAIL'
    report(out, tally, status, check.label, check.detail, check.fix)
  }
}

function formatKeySummary(summary: KeySummary): string {
  const expiry = summary.expiresAt !== undefined ? `expires ${summary.expiresAt}` : 'no expiry reported'
  return `${formatLimitSummary(summary)}, ${expiry}`
}

export async function cmdDoctor(args: string[], ctx: Ctx, deps: CliDeps): Promise<number> {
  if (args.includes('-h') || args.includes('--help')) {
    ctx.out(DOCTOR_USAGE)
    return 0
  }
  const exec = scrubbedExec(deps.exec ?? defaultExec)
  const now = (deps.now ?? Date.now)()
  const tally: Tally = { fail: 0, warn: 0 }

  const trustResult = await resolveCheckoutTrust(ctx)
  let config: Config
  try {
    config = await loadCliConfig(ctx, trustResult.trust, { readOnly: true })
  } catch (e) {
    reportError(ctx, e, 'doctor', 'CONFIG_INVALID')
    return 1
  }
  if (trustResult.trust === 'untrusted') {
    report(
      ctx.out,
      tally,
      'WARN',
      'Config',
      'untrusted checkout; project TypeScript config was not executed',
      'run doctor from a trusted local checkout',
    )
  } else {
    report(ctx.out, tally, 'PASS', 'Config', 'loaded trusted config')
  }

  const origin = await resolveOrigin(ctx.cwd, exec)
  const environment = await detectEnvironment(ctx.env, {
    exec,
    ghBaseEnv: buildGhSecretEnv(ctx.env, origin?.ghEnv),
  })
  const ghAuth =
    origin !== undefined
      ? (await inspectSecretPrerequisites({ cwd: ctx.cwd, env: ctx.env, exec, origin })).ghAuth
      : environment.ghAuth
  const gitProbe = await exec('git', ['-C', ctx.cwd, 'rev-parse', '--is-inside-work-tree'], 30_000)
  const insideRepo = gitProbe.code === 0 && gitProbe.stdout.trim() === 'true'
  if (insideRepo) {
    report(ctx.out, tally, 'PASS', 'Repository', 'inside a git repository')
  } else {
    report(
      ctx.out,
      tally,
      'WARN',
      'Repository',
      'not inside a git repository',
      'run doctor from a repository checkout for secret and origin checks',
    )
  }

  if (origin !== undefined) {
    report(ctx.out, tally, 'PASS', 'Origin', `${origin.host} ${origin.repo}`)
  } else if (insideRepo) {
    report(
      ctx.out,
      tally,
      'WARN',
      'Origin',
      'no GitHub origin remote found',
      'git remote add origin https://<host>/<owner>/<name>.git',
    )
  }

  if (ghAuth === true) {
    report(ctx.out, tally, 'PASS', 'gh auth', 'authenticated')
  } else if (ghAuth === false) {
    report(
      ctx.out,
      tally,
      'WARN',
      'gh auth',
      'gh is installed but not authenticated',
      'run gh auth login',
    )
  } else {
    report(
      ctx.out,
      tally,
      'WARN',
      'gh auth',
      'gh CLI is not installed or could not run',
      'install the GitHub CLI and run gh auth login',
    )
  }

  const apiKey = ctx.env.OPENROUTER_API_KEY
  const hasKey = typeof apiKey === 'string' && apiKey.length > 0
  if (hasKey) {
    report(ctx.out, tally, 'PASS', 'Key presence', 'OPENROUTER_API_KEY is present (value not printed)')
  } else {
    report(
      ctx.out,
      tally,
      'WARN',
      'Key presence',
      'OPENROUTER_API_KEY is not set',
      'set OPENROUTER_API_KEY in your shell or run argus-reviewer init',
    )
  }

  if (origin !== undefined && ghAuth === true) {
    const listed = await listRepositorySecrets({ env: ctx.env, exec, origin })
    if (!listed.ok) {
      report(
        ctx.out,
        tally,
        'WARN',
        'Repository secret',
        'could not read repository secrets with gh secret list',
        'check gh permissions and retry',
      )
    } else {
      const secret = listed.secrets.find((s) => s.name === SECRET_NAME)
      if (secret === undefined) {
        report(
          ctx.out,
          tally,
          'WARN',
          'Repository secret',
          `${SECRET_NAME} is absent (value cannot be validated)`,
          `gh secret set ${SECRET_NAME} --repo ${origin.repo}`,
        )
      } else {
        const updatedAt = secret.updatedAt
        const updatedMs = updatedAt !== undefined ? Date.parse(updatedAt) : Number.NaN
        if (updatedAt === undefined || Number.isNaN(updatedMs)) {
          report(
            ctx.out,
            tally,
            'WARN',
            'Repository secret',
            `${SECRET_NAME} is present but updatedAt could not be read (value cannot be validated)`,
            'rotate the secret if its age is unknown',
          )
        } else if (now - updatedMs > SECRET_STALE_MS) {
          report(
            ctx.out,
            tally,
            'WARN',
            'Repository secret',
            `${SECRET_NAME} was last updated ${updatedAt}, older than 30 days (value cannot be validated)`,
            'rotate the key and replace the repository secret',
          )
        } else {
          report(
            ctx.out,
            tally,
            'PASS',
            'Repository secret',
            `${SECRET_NAME} present, updated ${updatedAt} (value cannot be validated)`,
          )
        }
      }
    }
  } else if (origin !== undefined) {
    report(
      ctx.out,
      tally,
      'WARN',
      'Repository secret',
      'skipped because gh is not authenticated',
      'run gh auth login',
    )
  }

  let liveSkipped = false
  if (hasKey) {
    const preflight = await runPreflight({
      config,
      env: ctx.env,
      cwd: ctx.cwd,
      apiKey,
      ...(deps.fetch !== undefined ? { fetch: deps.fetch } : {}),
      now: () => now,
    })
    const keyValidity = preflight.checks.find((c) => c.id === 'key-validity')
    if (keyValidity?.status === 'pass') {
      report(ctx.out, tally, 'PASS', 'Key summary', formatKeySummary(preflight.key))
    } else {
      report(
        ctx.out,
        tally,
        'WARN',
        'Key summary',
        'unavailable because key metadata was not read',
        'fix key validity and rerun doctor',
      )
    }
    printPreflight(ctx.out, tally, preflight.checks)
  } else {
    liveSkipped = true
    report(
      ctx.out,
      tally,
      'WARN',
      'Live preflight',
      'skipped because OPENROUTER_API_KEY is not set',
      'provide a key and rerun doctor for live key and model checks',
    )
  }

  ctx.out(`Summary: ${tally.fail} fail(s), ${tally.warn} warning(s).`)
  ctx.out(liveSkipped ? 'Live checks skipped: no OPENROUTER_API_KEY.' : 'Live checks: ran.')
  return tally.fail > 0 ? 1 : 0
}
