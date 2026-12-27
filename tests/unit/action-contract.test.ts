import { execFile } from 'node:child_process'
import { mkdtemp, readFile, writeFile, mkdir, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

// @ts-expect-error plain-node action helper — no type declarations
import { resolvePinnedCli } from '../../action/pinned-cli.mjs'

// @ts-expect-error plain-node action helper — no type declarations
import {
  assertRegularFile,
  assertRegularFileInside,
  parseCommand,
  resolveWorkingDirectory,
  validateBrowser,
  validateBudget,
  validateCodeModel,
  validateMaxComments,
  validateReviewProfiles,
  validateVersion,
} from '../../action/runtime.mjs'

// @ts-expect-error plain-node action helper — no type declarations
import {
  renderBody as renderStickyBody,
  renderManifestBody,
  renderManifestLanes,
  renderReviewOnlyBody,
  run,
  postedDedupKey,
  normalizeFindingMessage as cjsNormalizeFindingMessage,
  parseInlineBody as cjsParseInlineBody,
  fitStatusDescription,
  markHealthPending,
  INLINE_SENTINEL as CJS_INLINE_SENTINEL,
} from '../../action/sticky-comment.cjs'

import { renderReviewComments } from '../../src/cli.js'
import {
  INLINE_SENTINEL,
  inlineDedupKey,
  normalizeFindingMessage,
  parseInlineBody,
} from '../../src/review/inline.js'

import { renderManifestComment } from '../../src/report/comment.js'
import { fixtureLane, fixtureManifest } from '../fixtures/manifest.js'

const execFileAsync = promisify(execFile)
const ACTION = join(process.cwd(), 'action')

function statusOf(body: string): string {
  return /^> ### .*?Argus: (.+)$/m.exec(body)?.[1] ?? ''
}

function laneLines(body: string): string[] {
  return body.split('\n').filter((l) => /^- \*\*(review|flow|app|a0)\*\* · /.test(l))
}

describe('action input contract', () => {
  it('renders fingerprint cache economics in the sticky summary', () => {
    const body = renderStickyBody(
      {
        totals: {
          passed: 1,
          tests: 1,
          visionCalls: 0,
          visionCostUsd: 0,
          sandboxSeconds: 1,
          cacheHits: 3,
          cacheMisses: 2,
          cacheHeals: 1,
          callsByModel: {},
          costByModel: {},
          budgetExceeded: false,
        },
        tests: [],
      },
      undefined,
      'https://github.com/run/1',
      true,
      { comments: [], dropped: 0, cap: 20, overflow: 0, offDiff: 0 },
    )

    expect(body).toContain('**Fingerprint cache:** 3 hit(s) · 2 miss(es) · 1 heal(s)')
  })

  it('renders the Exploratory section only when the lane was enabled', () => {
    const base = {
      totals: {
        passed: 1,
        tests: 1,
        visionCalls: 0,
        visionCostUsd: 0,
        sandboxSeconds: 1,
        callsByModel: {},
        costByModel: {},
        budgetExceeded: false,
      },
      ok: true,
      tests: [
        {
          name: 'landing',
          file: 'tests/landing.test.ts',
          ok: true,
          visionCalls: 0,
          visionCostUsd: 0,
          healEvents: [],
          asserts: [],
          captures: [
            { kind: 'console-error', text: 'seeded console boom', count: 3 },
            {
              kind: 'request-failed',
              text: 'net::ERR_ABORTED',
              url: 'http://127.0.0.1:4000/api/missing',
              count: 1,
            },
          ],
        },
      ],
      artifacts: { videos: [] },
    }
    const inline = { comments: [], dropped: 0, cap: 20, overflow: 0, offDiff: 0 }

    // Lane off → captures present but no section rendered.
    expect(
      renderStickyBody({ ...base }, undefined, undefined, true, inline),
    ).not.toContain('<summary>Exploratory</summary>')

    // Lane on → observed findings with collapsed counts.
    const on = renderStickyBody(
      { ...base, explore: { enabled: true } },
      undefined,
      undefined,
      true,
      inline,
    )
    expect(on).toContain('<summary>Exploratory</summary>')
    expect(on).toContain('observed · console error ×3: `seeded console boom`')
    expect(on).toContain('do not change the verdict')

    // Skip line — unreachable target is explicit, not silent.
    const skipped = renderStickyBody(
      { ...base, explore: { enabled: true, skipped: 'no page loaded — nothing captured' } },
      undefined,
      undefined,
      true,
      inline,
    )
    expect(skipped).toContain('Explore skipped: no page loaded')

    // U4b act pass — step/visited/stopReason summary plus its own captures
    // merged with the per-file ones.
    const acted = renderStickyBody(
      {
        ...base,
        explore: {
          enabled: true,
          steps: 7,
          visited: 2,
          stopReason: 'max-steps',
          visionCalls: 7,
          visionCostUsd: 0.0012,
          captures: [{ kind: 'pageerror', text: 'TypeError: boom', count: 1 }],
        },
      },
      undefined,
      undefined,
      true,
      inline,
    )
    expect(acted).toContain('explored **7** step(s) across **2** page(s)')
    expect(acted).toContain('stopped: max-steps')
    expect(acted).toContain('observed · page error: `TypeError: boom`')
    expect(acted).toContain('observed · console error ×3: `seeded console boom`')
  })

  it('parses trusted CLI argv without a shell and rejects shell operators', () => {
    expect(parseCommand('node dist/cli.js')).toEqual(['node', 'dist/cli.js'])
    expect(parseCommand('npx --no-install argus-reviewer')).toEqual([
      'npx',
      '--no-install',
      'argus-reviewer',
    ])
    expect(parseCommand('"node" \'dist/cli.js\'')).toEqual(['node', 'dist/cli.js'])
    expect(() => parseCommand('node dist/cli.js; touch /tmp/pwn')).toThrow(/shell operators/)
    expect(() => parseCommand('node "dist/cli.js')).toThrow(/unterminated quote/)
  })

  it('validates browser, budget, comment, and pinned-version inputs', () => {
    expect(validateBrowser('firefox')).toBe('firefox')
    expect(() => validateBrowser('safari')).toThrow(/browser/)
    expect(validateBudget('1.25')).toBe(1.25)
    expect(() => validateBudget('-1')).toThrow(/non-negative/)
    expect(validateBudget('0')).toBe(0)
    expect(validateMaxComments('0')).toBe(0)
    expect(() => validateMaxComments('1e2')).toThrow(/integer/)
    expect(validateCodeModel('deepseek/deepseek-r1:free')).toBe('deepseek/deepseek-r1:free')
    expect(() => validateCodeModel('model; rm -rf /')).toThrow(/slug/)
    expect(validateReviewProfiles('security, perf')).toBe('security,perf')
    expect(validateReviewProfiles('')).toBeUndefined()
    expect(() => validateReviewProfiles('security,style')).toThrow(/review-profiles/)
    expect(validateVersion('0.2.0')).toBe('0.2.0')
    expect(() => validateVersion('latest')).toThrow(/pinned semver/)
  })

  it('keeps working-directory and config paths inside the workspace', async () => {
    const root = await mkdtemp(join(tmpdir(), 'argus-action-root-'))
    await mkdir(join(root, 'apps', 'web'), { recursive: true })
    expect(resolveWorkingDirectory(root, 'apps/web')).toBe(join(root, 'apps/web'))
    expect(() => resolveWorkingDirectory(root, '../outside')).toThrow(/inside/)

    const outside = await mkdtemp(join(tmpdir(), 'argus-action-outside-'))
    await symlink(outside, join(root, 'escape'))
    expect(() => resolveWorkingDirectory(root, 'escape')).toThrow(/inside/)
    await writeFile(join(outside, 'review.json'), '{}\n')
    await symlink(outside, join(root, 'config'))
    expect(() => assertRegularFileInside(root, 'config/review.json', 'config')).toThrow(/inside/)

    await symlink(join(outside, 'review.json'), join(root, 'leaf.json'))
    await expect(assertRegularFile(join(root, 'leaf.json'), 'config')).rejects.toThrow(
      /non-symlink/,
    )
  })

  it('declares Marketplace branding (R25): icon eye, color blue', async () => {
    const action = await readFile(join(ACTION, 'action.yml'), 'utf8')
    // Top-level `branding:` block: the key at column 0, its children indented.
    const block = /^branding:\n((?:[ \t]+.*\n)+)/m.exec(action)
    expect(block, 'action.yml has no top-level branding block').not.toBeNull()
    const fields = Object.fromEntries(
      block![1]!
        .split('\n')
        .map((l) => /^\s+([a-z]+):\s*(\S+)\s*$/.exec(l))
        .filter((m): m is RegExpExecArray => m !== null)
        .map((m) => [m[1], m[2]]),
    )
    expect(fields).toEqual({ icon: 'eye', color: 'blue' })
  })

  it('a refused runtime lane says what happened and the fix in the job summary (U5, Q10 wording only)', async () => {
    const action = await readFile(join(ACTION, 'action.yml'), 'utf8')
    const step = /- name: Reject executable lanes on untrusted pull requests\n[\s\S]*?\n {6}run: \|\n((?: {8}.*\n|\n)+)/.exec(action)
    expect(step, 'refusal step not found').not.toBeNull()
    const script = step![1]!
      .split('\n')
      .map((l) => l.slice(8))
      .join('\n')
      .replaceAll('${{ inputs.run }}', 'true')
      .replaceAll('${{ inputs.app }}', 'false')
      .replaceAll('${{ inputs.a0 }}', 'false')
    const dir = await mkdtemp(join(tmpdir(), 'argus-refuse-'))
    const runStep = async (env: Record<string, string>) => {
      const summary = join(dir, `summary-${Object.values(env).join('-')}.md`)
      await writeFile(summary, '')
      const code = await execFileAsync('bash', ['-e', '-c', script], {
        env: { PATH: process.env.PATH ?? '', GITHUB_STEP_SUMMARY: summary, ...env },
      }).then(
        () => 0,
        (e: { code?: number }) => e.code ?? -1,
      )
      return { code, text: await readFile(summary, 'utf8') }
    }

    const fork = await runStep({ EVENT_NAME: 'pull_request', HEAD_FORK: 'true' })
    expect(fork.code).toBe(1)
    expect(fork.text).toContain('**Runtime lanes refused:** this pull request comes from a fork')
    expect(fork.text).toMatch(/^Fix: for fork pull requests, set run: 'false'/m)
    expect(fork.text).not.toContain('\u2014')

    const target = await runStep({ EVENT_NAME: 'pull_request_target', HEAD_FORK: 'false' })
    expect(target.code).toBe(1)
    expect(target.text).toMatch(/^Fix: /m)

    // The trust decision itself is unchanged: a same-repository PR passes silently.
    const same = await runStep({ EVENT_NAME: 'pull_request', HEAD_FORK: 'false' })
    expect(same).toEqual({ code: 0, text: '' })

    const cliFork = await runStep({
      EVENT_NAME: 'pull_request',
      HEAD_FORK: 'true',
      REVIEW_PROVIDER: 'cli',
    })
    expect(cliFork.code).toBe(1)
    expect(cliFork.text).toContain('local CLI review executes a local command')

    const cliTarget = await runStep({
      EVENT_NAME: 'pull_request_target',
      HEAD_FORK: 'false',
      REVIEW_PROVIDER: 'cli',
    })
    expect(cliTarget.code).toBe(1)
    expect(cliTarget.text).toContain('local CLI review does not run on pull_request_target')
  })

  it('uses safe action wiring: pinned bootstrap, no dynamic source evaluation, opt-in runtime install', async () => {
    const action = await readFile(join(ACTION, 'action.yml'), 'utf8')
    expect(action).toContain('argus-version:')
    expect(action).toContain("default: ''")
    expect(action).toContain("default: 'false'")
    expect(action).toContain('install-consumer-dependencies:')
    expect(action).toContain("if: inputs.enabled != 'false' && inputs.install-consumer-dependencies == 'true'")
    expect(action).toContain('node "$ARGUS_ACTION_PATH/cli.mjs" verify')
    expect(action).toContain('ARGUS_VERIFY_FLOW:')
    // U5/U6 — app + a0 lanes surface as opt-in action inputs bridged to
    // the verify env contract; expect markers ride along.
    expect(action).toContain('app-task:')
    expect(action).toContain('app-url:')
    expect(action).toContain('app-expect-text:')
    expect(action).toContain('ARGUS_VERIFY_APP:')
    expect(action).toContain('ARGUS_VERIFY_A0:')
    expect(action).toContain('ARGUS_VERIFY_TASK:')
    expect(action).toContain('ARGUS_VERIFY_EXPECT_TEXT:')
    // Both lanes are executable — they must ride the fork gate.
    expect(action).toContain("inputs.app == 'true'")
    expect(action).toContain("inputs.a0 == 'true'")
    expect(action).not.toContain('code-review --report-dir')
    expect(action).not.toContain('run --report-dir')
    expect(action).not.toContain('new Function')
    expect(action).not.toContain('run: ${{ inputs.cli }}')
    expect(action).not.toContain('sticky-comment.mjs')
    expect(action).not.toMatch(/uses:\s+[^\s]+@v\d+/)
    expect(action).toMatch(/actions\/setup-node@[0-9a-f]{40} # v4/)
    expect(action).toMatch(/actions\/github-script@[0-9a-f]{40} # v7/)
    const pendingAt = action.indexOf('Mark review health pending')
    expect(pendingAt).toBeGreaterThan(action.indexOf('id: bootstrap'))
    expect(pendingAt).toBeLessThan(action.indexOf('Reject executable lanes on untrusted pull requests'))
    expect(action).toContain("if: github.event_name == 'pull_request'")
    expect(action).toContain('markHealthPending')
  })

  it('keeps the repository workflow on a pinned action and runs local action checks without secrets', async () => {
    const workflow = await readFile(
      join(process.cwd(), '.github/workflows/argus-reviewer.yml'),
      'utf8',
    )
    // The trusted pin must be a full SHA in BOTH places and the same one —
    // a CLI built from one commit run through an action at another is
    // incoherent. No literal: the pinned SHA is expected to advance as
    // trusted builds ship, and a literal rots on every bump.
    const actionSha = /uses: duketopceo\/Argus\/action@([0-9a-f]{40})/.exec(workflow)?.[1]
    const cliSha = /ref: ([0-9a-f]{40})\n\s+path: trusted-argus/.exec(workflow)?.[1]
    expect(actionSha).toBeDefined()
    expect(cliSha).toBeDefined()
    expect(actionSha).toBe(cliSha)
    expect(workflow).toContain('ref: ${{ github.event.pull_request.head.sha || github.sha }}')
    expect(workflow).toContain('repository: duketopceo/Argus')
    expect(workflow).toContain('run: rm -rf -- trusted-argus')
    expect(workflow).toContain('path: trusted-argus')
    expect(workflow).toMatch(/name: Install trusted CLI dependencies\n\s+id: trusted-cli/)
    expect(workflow).toContain('npm --prefix "$TRUSTED_ARGUS_DIR" ci --ignore-scripts')
    expect(workflow).not.toContain('cli: node dist/cli.js')
    expect(workflow).not.toMatch(/uses:\s+[^\s]+@v\d+/)
    expect(workflow).toContain('action-contract:')
    expect(workflow).toContain('permissions:\n      contents: read')
    expect(workflow).not.toContain('uses: ./action')
  })

  it('bootstraps a custom CLI and stages a custom config without invoking npm', async () => {
    const root = await mkdtemp(join(tmpdir(), 'argus-action-bootstrap-'))
    const configDir = join(root, 'config')
    const output = join(root, 'github-output')
    await mkdir(configDir, { recursive: true })
    await writeFile(join(configDir, 'review.json'), '{"model":"test/model"}\n')
    await writeFile(output, '')

    await execFileAsync(process.execPath, [join(ACTION, 'bootstrap.mjs')], {
      cwd: root,
      env: {
        ...process.env,
        GITHUB_WORKSPACE: root,
        GITHUB_OUTPUT: output,
        ARGUS_CLI: 'node dist/cli.js',
        ARGUS_ARGUS_VERSION: '',
        ARGUS_CONFIG_PATH: 'config/review.json',
        ARGUS_WORKING_DIRECTORY: '',
        ARGUS_REPORT_DIR: 'reports',
        ARGUS_BROWSER: 'chromium',
        ARGUS_BUDGET_USD: '',
        ARGUS_MAX_COMMENTS: '',
      },
    })

    expect(await readFile(join(root, 'argus-reviewer.config.json'), 'utf8')).toContain('test/model')
    const outputs = await readFile(output, 'utf8')
    expect(outputs).toContain('cli-json=["node","dist/cli.js"]')
    expect(outputs).toContain(`working-directory=${root}`)
    expect(outputs).toContain('report-dir=reports')
  })

  it('defaults to the CLI package installed from the pinned action ref', async () => {
    const root = await mkdtemp(join(tmpdir(), 'argus-action-bundled-'))
    const output = join(root, 'github-output')
    await writeFile(output, '')

    await execFileAsync(process.execPath, [join(ACTION, 'bootstrap.mjs')], {
      cwd: root,
      env: {
        ...process.env,
        GITHUB_WORKSPACE: root,
        GITHUB_OUTPUT: output,
        ARGUS_CLI: '',
        ARGUS_ARGUS_VERSION: '',
        ARGUS_CONFIG_PATH: '',
        ARGUS_WORKING_DIRECTORY: '',
        ARGUS_REPORT_DIR: 'reports',
        ARGUS_BROWSER: 'chromium',
        ARGUS_BUDGET_USD: '',
        ARGUS_MAX_COMMENTS: '',
      },
    })

    const cliLine = (await readFile(output, 'utf8'))
      .split('\n')
      .find((line) => line.startsWith('cli-json='))
    const cli = JSON.parse(cliLine!.slice('cli-json='.length)) as string[]
    expect(cli[0]).toBe(process.execPath)
    // pinned-checkout path: the action runs the committed dist/ in place
    expect(cli[1]).toBe(join(process.cwd(), 'dist', 'cli.js'))
    // …and the emitted CLI is actually launchable
    const help = await execFileAsync(cli[0]!, [cli[1]!, '--help'])
    expect(help.stdout).toContain('argus-reviewer')
  })

  it('resolvePinnedCli installs locked prod deps only when node_modules is absent', () => {
    const calls: { cmd: string; args: string[]; opts: { cwd?: string } }[] = []
    const spawn = (cmd: string, args: string[], opts: { cwd?: string }) => {
      calls.push({ cmd, args, opts })
      return { status: 0 }
    }

    // fresh checkout — no node_modules: must npm ci --omit=dev in the repo root
    const cli = resolvePinnedCli('/repo', {
      existsSync: () => false,
      spawnSync: spawn,
      execPath: '/node',
    })
    expect(calls).toEqual([
      {
        cmd: 'npm',
        args: ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'],
        opts: { stdio: 'inherit', shell: false, cwd: '/repo' },
      },
    ])
    expect(cli).toEqual(['/node', '/repo/dist/cli.js'])

    // node_modules present (dev checkout) — install is skipped entirely
    calls.length = 0
    resolvePinnedCli('/repo', {
      existsSync: () => true,
      spawnSync: spawn,
      execPath: '/node',
    })
    expect(calls).toEqual([])

    // failed install surfaces loudly
    expect(() =>
      resolvePinnedCli('/repo', {
        existsSync: () => false,
        spawnSync: () => ({ status: 1 }),
        execPath: '/node',
      }),
    ).toThrow(/could not install CLI deps/)
  })

  it('rejects a config path that escapes the working directory', async () => {
    const root = await mkdtemp(join(tmpdir(), 'argus-action-escape-'))
    const output = join(root, 'github-output')
    await writeFile(output, '')
    await expect(
      execFileAsync(process.execPath, [join(ACTION, 'bootstrap.mjs')], {
        cwd: root,
        env: {
          ...process.env,
          GITHUB_WORKSPACE: root,
          GITHUB_OUTPUT: output,
          ARGUS_CLI: 'node dist/cli.js',
          ARGUS_CONFIG_PATH: '../outside.json',
          ARGUS_WORKING_DIRECTORY: '',
          ARGUS_REPORT_DIR: 'reports',
          ARGUS_BROWSER: 'chromium',
        },
      }),
    ).rejects.toThrow(/config must stay inside/)
  })
})

// U4/R6: the sticky's first screen (verdict card, lane list, findings
// summary) carries the verdict and honest counts ahead of every fold.
// Whole-body layout is pinned by the goldens in comment-golden.test.ts.
describe('sticky review top block (U4)', () => {
  const runReport = {
    ok: true,
    totals: {
      passed: 1,
      tests: 1,
      visionCalls: 0,
      visionCostUsd: 0,
      sandboxSeconds: 1,
      cacheHits: 0,
      cacheMisses: 0,
      cacheHeals: 0,
      callsByModel: {},
      costByModel: {},
      budgetExceeded: false,
    },
    tests: [],
    artifacts: { videos: [] },
  }

  function review(overrides: Record<string, unknown> = {}) {
    return {
      ok: true,
      skipped: false,
      summary: 'found real problems',
      verdict: 'pass',
      findings: [],
      model: 'test/model',
      tokens: 0,
      visionCostUsd: 0,
      reviewEvent: 'comment',
      provenBlockers: 0,
      highConfidenceBlockers: 0,
      reviewComments: [],
      commentsOverflow: 0,
      maxComments: 20,
      ...overrides,
    }
  }

  it('renders verdict + counts under the sentinel, before the first details section', () => {
    const cr = review({
      verdict: 'needs_changes',
      findings: [
        {
          file: 'a.ts',
          line: 3,
          severity: 'bug',
          message: 'boom',
          evidence: { status: 'reproduced', detail: 'fails on head' },
        },
        { file: 'b.ts', line: 8, severity: 'risk', message: 'hmm' },
        { file: 'c.ts', line: 1, severity: 'nit', message: 'meh' },
      ],
      provenBlockers: 1,
      reviewEvent: 'request_changes',
    })

    const body = renderStickyBody(runReport, cr, 'https://github.com/run/1', false, undefined)

    expect(body.indexOf('<!-- argus-reviewer -->')).toBeLessThan(body.indexOf('> [!CAUTION]'))
    expect(body.indexOf('> [!CAUTION]')).toBeLessThan(body.indexOf('<details>'))
    expect(statusOf(body)).toBe('⊘ needs changes')
    expect(body).toContain('**1 finding reproduced** in `a.ts`')
    expect(body).toContain('◆ 1 bug · ◈ 1 risk · ○ 1 nit\n')
    expect(body.indexOf('◆ 1 bug')).toBeLessThan(body.indexOf('<details>'))
    expect(body).not.toContain('high-confidence')
  })

  it('renders a clean zero-finding block with no proof counts', () => {
    const cr = review({ verdict: 'pass', summary: 'clean diff' })
    const body = renderStickyBody(runReport, cr, 'https://github.com/run/1', true, undefined)

    expect(body).toContain('> [!TIP]\n')
    expect(statusOf(body)).toBe('● clean')
    expect(body).toContain('**No findings**')
    expect(body).toContain('◆ 0 bugs · ◈ 0 risks · ○ 0 nits\n')
    expect(body).not.toContain('reproduced**')
    expect(body).not.toContain('high-confidence')
    expect(body).not.toMatch(/\d+ suggestions? ready/)
  })

  it('counts reproduced and p-only findings separately — p alone is never proven', () => {
    // No serialized counts: exercises the finding-level recount fallback.
    // The p-only blocker counts as high-confidence, never as reproduced.
    const cr = review({
      findings: [
        {
          file: 'a.ts',
          line: 3,
          severity: 'bug',
          message: 'boom',
          evidence: { status: 'reproduced', detail: 'fails on head' },
        },
        { file: 'b.ts', line: 8, severity: 'bug', message: 'confident', p: 0.95 },
        { file: 'c.ts', line: 9, severity: 'bug', message: 'plain' },
      ],
    })
    delete (cr as Record<string, unknown>).provenBlockers
    delete (cr as Record<string, unknown>).highConfidenceBlockers

    const body = renderStickyBody(runReport, cr, 'https://github.com/run/1', false, undefined)

    expect(body).toContain('**1 finding reproduced** in `a.ts`')
    expect(body).toContain('· 1 high-confidence')
    expect(body).not.toContain('2 findings reproduced')
    expect(body).not.toContain('2 high-confidence')
  })

  it('counts only serialized comments that carry a committable suggestion', () => {
    const cr = review({
      findings: [
        { file: 'a.ts', line: 3, severity: 'bug', message: 'boom', suggestion: 'const x = 1' },
        // A second patched finding that never made reviewComments (cap/
        // ineligible) — its suggestion is not committable on the PR.
        { file: 'b.ts', line: 8, severity: 'nit', message: 'meh', suggestion: 'const y = 2' },
      ],
      reviewComments: [
        {
          path: 'a.ts',
          line: 3,
          side: 'RIGHT',
          body:
            '**argus-reviewer bug:** boom\n\n' +
            '````suggestion\nconst x = 1\n````\n\n' +
            '*Suggested change — review before committing.*',
          dedupKey: 'k1',
        },
        {
          path: 'b.ts',
          line: 8,
          side: 'RIGHT',
          body: '**argus-reviewer nit:** meh',
          dedupKey: 'k2',
        },
      ],
    })

    const body = renderStickyBody(runReport, cr, 'https://github.com/run/1', false, undefined)

    expect(body).toContain('· 1 suggestion ready to commit\n')
    expect(body).not.toContain('2 suggestions')
  })

  it('renders no nit fold when nitsInline is true', () => {
    const cr = review({
      nitsInline: true,
      findings: [{ file: 'a.ts', line: 3, severity: 'nit', message: 'meh' }],
    })
    const body = renderStickyBody(runReport, cr, 'https://github.com/run/1', false, undefined)
    expect(body).not.toContain('nit - consolidated')
    expect(body).toContain('○ 1 nit\n')
  })

  it('caps the nit fold at 15 and points overflow at the report', () => {
    const cr = review({
      nitsInline: false,
      findings: Array.from({ length: 18 }, (_, i) => ({
        file: `f${i}.ts`,
        line: i + 1,
        severity: 'nit',
        message: `nit ${i}`,
      })),
    })
    const body = renderStickyBody(runReport, cr, 'https://github.com/run/1', false, undefined)
    expect(body).toContain('18 nits - consolidated')
    expect(body).toContain('+3 more in code-review.json')
  })

  it('renders lineless nits without a :L suffix', () => {
    // missing-test emits file-level findings with no line key.
    const cr = review({
      nitsInline: false,
      findings: [{ file: 'src/a.ts', severity: 'nit', message: 'source-only diff' }],
    })
    const body = renderStickyBody(runReport, cr, 'https://github.com/run/1', false, undefined)
    expect(body).toContain('- `src/a.ts` - ')
    expect(body).not.toMatch(/`src\/a\.ts`:L/)
  })

  it('renders the same top block in the review-only body', () => {
    const cr = review({
      findings: [
        {
          file: 'a.ts',
          line: 3,
          severity: 'bug',
          message: 'boom',
          evidence: { status: 'reproduced', detail: 'fails on head' },
        },
      ],
      provenBlockers: 1,
      reviewEvent: 'request_changes',
    })

    const body = renderReviewOnlyBody(cr, 'https://github.com/run/1', false, undefined)

    expect(body.indexOf('**1 finding reproduced**')).toBeLessThan(body.indexOf('<details>'))
    expect(body).toContain('- **flow** · – skipped · run lane disabled')
  })

  it('states review scope exclusions in Diagnostics', () => {
    const cr = review({
      scope: { totalFiles: 10, reviewedFiles: 7, excludedFiles: 3, excludedSample: ['dist/a.js', 'fixtures/b.json'] },
    })
    const body = renderReviewOnlyBody(cr, 'https://github.com/run/1', false, undefined)
    const diagnostics = body.slice(body.indexOf('<summary>Diagnostics</summary>'))
    expect(diagnostics).toContain('Review scope: 7 of 10 changed files reviewed; 3 excluded by `review.exclude`')
    expect(diagnostics).toContain('dist/a.js')
  })

  it('states protocol hash and base provenance in Diagnostics', () => {
    const cr = review({
      protocol: {
        schemaVersion: 1,
        sha256: 'a'.repeat(64),
        baseStatus: 'loaded',
        baseFile: 'REVIEW.md',
        baseSha: 'b'.repeat(40),
      },
    })
    const body = renderReviewOnlyBody(cr, 'https://github.com/run/1', false, undefined)
    const diagnostics = body.slice(body.indexOf('<summary>Diagnostics</summary>'))
    expect(diagnostics).toContain('Protocol: aaaaaaaaaaaa (REVIEW.md @ bbbbbbbbbbbb)')

    const manifest = fixtureManifest()
    manifest.lanes.review.protocol = {
      schemaVersion: 1,
      sha256: 'c'.repeat(64),
      baseStatus: 'absent',
      baseSha: 'd'.repeat(40),
    }
    const manifestBody = renderManifestBody(manifest, undefined, 'https://github.com/run/1')
    const manifestDiagnostics = manifestBody.slice(
      manifestBody.indexOf('<summary>Diagnostics</summary>'),
    )
    expect(manifestDiagnostics).toContain('Protocol: cccccccccccc (REVIEW.md absent @ dddddddddddd)')
  })

  it('omits a protocol diagnostic whose hash is malformed', () => {
    const cr = review({
      protocol: {
        schemaVersion: 1,
        sha256: 'not-a-sha',
        baseStatus: 'loaded',
        baseFile: 'REVIEW.md',
        baseSha: 'b'.repeat(40),
      },
    })
    const body = renderReviewOnlyBody(cr, 'https://github.com/run/1', false, undefined)
    expect(body).not.toContain('Protocol:')
  })

  it('states dropped findings and reasons in Diagnostics', () => {
    const cr = review({
      validation: { dropped: 3, byReason: { file_not_in_diff: 2, line_outside_diff: 1 }, examples: [] },
    })
    const body = renderReviewOnlyBody(cr, 'https://github.com/run/1', false, undefined)
    const diagnostics = body.slice(body.indexOf('<summary>Diagnostics</summary>'))
    expect(diagnostics).toContain(
      'Findings dropped by validation: 3 (2 file not in the diff, 1 line outside changed hunks)',
    )
  })

  it('states an inconclusive evidence link once, in Diagnostics, not on every finding (U6)', () => {
    const NOTE = 'no repo index; run `argus-reviewer index` first'
    const cr = review({
      findings: [1, 2, 3].map((line) => ({
        file: 'a.ts',
        line,
        severity: 'bug',
        message: `boom ${line}`,
        evidence: { status: 'inconclusive', detail: NOTE },
      })),
    })
    const body = renderReviewOnlyBody(cr, 'https://github.com/run/1', false, undefined)
    const diagnostics = body.slice(body.indexOf('<summary>Diagnostics</summary>'))
    expect(body.split('repo index')).toHaveLength(2)
    expect(diagnostics).toContain(`- CI evidence inconclusive for 3 findings: no repo index; run \`argus-reviewer index\` first`)
  })

  it('states repo-index staleness in Diagnostics only when drifted', () => {
    const cr = review({
      indexStaleness: { generatedAt: '2026-10-01T00:00:00.000Z', checked: 5, stale: 2, missing: 1 },
    })
    const body = renderReviewOnlyBody(cr, 'https://github.com/run/1', false, undefined)
    const diagnostics = body.slice(body.indexOf('<summary>Diagnostics</summary>'))
    expect(diagnostics).toContain('Repo index stale: 2 of 5 reviewed file(s)')

    const clean = review({
      indexStaleness: { generatedAt: '2026-10-01T00:00:00.000Z', checked: 5, stale: 0, missing: 1 },
    })
    const cleanBody = renderReviewOnlyBody(clean, 'https://github.com/run/1', false, undefined)
    expect(cleanBody).not.toContain('Repo index stale')
  })

  it('states a skipped rules lane in Diagnostics (U8)', () => {
    const cr = review({
      secretsScan: { skipped: 'the rules lane is disabled (review.rules)' },
      rulesScan: { skipped: 'the rules lane is disabled (review.rules)' },
    })
    const body = renderReviewOnlyBody(cr, 'https://github.com/run/1', false, undefined)
    const diagnostics = body.slice(body.indexOf('<summary>Diagnostics</summary>'))
    expect(diagnostics).toContain(
      'Secrets scan skipped: the rules lane is disabled (review.rules)',
    )
    expect(diagnostics).toContain(
      'Rules lane skipped: the rules lane is disabled (review.rules)',
    )
  })

  it('states rules-lane hit/suppression/failure counts in Diagnostics (U8)', () => {
    const cr = review({
      rulesScan: {
        ran: ['secrets', 'hardcoded-endpoint', 'leftover-todo', 'sync-in-async'],
        records: [
          { rule: 'secrets', file: 'a.ts', line: 2, detail: 'aws-access-key' },
          {
            rule: 'hardcoded-endpoint',
            file: 'b.ts',
            line: 4,
            detail: 'url-with-ip-host',
            suppressed: 'loopback/unspecified host',
          },
        ],
        failures: [{ rule: 'leftover-todo', error: 'kaboom' }],
      },
    })
    const body = renderReviewOnlyBody(cr, 'https://github.com/run/1', false, undefined)
    const diagnostics = body.slice(body.indexOf('<summary>Diagnostics</summary>'))
    expect(diagnostics).toContain(
      'Rules lane: 4 rule(s), 2 audited hit(s), 1 suppressed, 1 failed',
    )
  })
})

// U3 — the poster consumes the serialized `reviewComments[]`/`reviewEvent`
// surface end-to-end through the `run(runtime)` seam with a mocked octokit.
describe('action review poster (U3)', () => {
  const HEAD = 'a'.repeat(40)
  const POSTER_ENV_KEYS = [
    'OPENROUTER_API_KEY',
    'GITHUB_WORKSPACE',
    'GITHUB_SERVER_URL',
    'GITHUB_RUN_ID',
    'GITHUB_RUN_ATTEMPT',
    'VISION_E2E_WORKING_DIR',
    'ARGUS_REPORT_DIR',
    'ARGUS_RUN_DISABLED',
    'ARGUS_ENABLED',
    'ARGUS_REVIEW_PROVIDER',
  ]

  let workspace: string
  let savedEnv: Record<string, string | undefined>

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), 'argus-poster-'))
    savedEnv = Object.fromEntries(POSTER_ENV_KEYS.map((k) => [k, process.env[k]]))
    process.env.OPENROUTER_API_KEY = 'test-key'
    process.env.GITHUB_WORKSPACE = workspace
    process.env.GITHUB_SERVER_URL = 'https://github.com'
    process.env.GITHUB_RUN_ID = '1'
    delete process.env.GITHUB_RUN_ATTEMPT
    process.env.ARGUS_RUN_DISABLED = '1'
    delete process.env.VISION_E2E_WORKING_DIR
    delete process.env.ARGUS_REPORT_DIR
    delete process.env.ARGUS_ENABLED
    delete process.env.ARGUS_REVIEW_PROVIDER
  })

  afterEach(() => {
    for (const k of POSTER_ENV_KEYS) {
      if (savedEnv[k] === undefined) Reflect.deleteProperty(process.env, k)
      else process.env[k] = savedEnv[k]
    }
  })

  // The CLI serializes the key the poster reconstructs from the body (KTD4).
  function comment(path: string, line: number, body: string) {
    return { path, line, side: 'RIGHT', body, dedupKey: postedDedupKey({ path, line, body }) as string }
  }

  function codeReview(overrides: Record<string, unknown> = {}) {
    return {
      ok: true,
      skipped: false,
      summary: 'summary',
      verdict: 'pass',
      findings: [],
      model: 'test/model',
      tokens: 0,
      visionCostUsd: 0,
      reviewEvent: 'comment',
      provenBlockers: 0,
      highConfidenceBlockers: 0,
      reviewComments: [],
      commentsOverflow: 0,
      maxComments: 20,
      // The poster env pins GITHUB_RUN_ID='1' — a report without this run's
      // nonce is residue and the new freshness gate drops it.
      runNonce: '1',
      headBinding: {
        intendedSha: HEAD,
        checkoutSha: HEAD,
        status: 'match',
        source: 'github',
        detail: 'checkout matches the intended PR head',
      },
      ...overrides,
    }
  }

  async function writeReport(report: Record<string, unknown>) {
    await mkdir(join(workspace, 'argus-reviewer-report'), { recursive: true })
    await writeFile(
      join(workspace, 'argus-reviewer-report', 'code-review.json'),
      JSON.stringify(report),
    )
  }

  function makeRuntime(overrides: Record<string, unknown> = {}) {
    const calls: { method: string; params: Record<string, unknown> }[] = []
    const warnings: string[] = []
    const record =
      (method: string, impl?: (params: Record<string, unknown>) => Promise<unknown>) =>
      async (params: Record<string, unknown>) => {
        calls.push({ method, params })
        if (impl !== undefined) return impl(params)
        return { data: {} }
      }
    const github = {
      rest: {
        pulls: {
          listReviewComments: async () => ({ data: [] }),
          listFiles: async () => ({ data: [] }),
          listReviews: async () => ({ data: [] }),
          get: record('getPull', async () => ({ data: { head: { sha: HEAD } } })),
          createReview: record('createReview'),
          dismissReview: record('dismissReview'),
          ...(overrides.pulls as Record<string, unknown> | undefined),
        },
        issues: {
          listComments: record('listComments', async () => ({ data: [] })),
          createComment: record('createComment'),
          updateComment: record('updateComment'),
        },
        repos: {
          createCommitStatus: record('createCommitStatus'),
          listCommitStatusesForRef: async () => ({ data: [] }),
        },
      },
    }
    const context = {
      actor: 'github-actions[bot]',
      repo: { owner: 'o', repo: 'r' },
      sha: HEAD,
      payload: { pull_request: { number: 7, head: { sha: HEAD } } },
      ...(overrides.context as Record<string, unknown> | undefined),
    }
    const core = { warning: (m: string) => warnings.push(m), setOutput: () => {} }
    return { runtime: { github, context, core }, calls, warnings }
  }

  const A_TS_PATCH = '@@ -1,2 +1,4 @@\n ctx\n+added1\n+added2\n+added3'

  it('posts one batched review with the serialized comments and event', async () => {
    const c = comment('a.ts', 3, '**argus-reviewer bug:** broken `correctness`')
    await writeReport(codeReview({ reviewComments: [c] }))
    const { runtime, calls } = makeRuntime({
      pulls: { listFiles: async () => ({ data: [{ filename: 'a.ts', patch: A_TS_PATCH }] }) },
    })

    await run(runtime)

    const reviews = calls.filter((x) => x.method === 'createReview')
    expect(reviews).toHaveLength(1)
    expect(reviews[0].params.event).toBe('COMMENT')
    expect(reviews[0].params.commit_id).toBe(HEAD)
    const posted = reviews[0].params.comments as Record<string, unknown>[]
    expect(posted).toHaveLength(1)
    expect(posted[0]).toEqual({ path: 'a.ts', line: 3, side: 'RIGHT', body: c.body })
    expect(posted[0].dedupKey).toBeUndefined()
  })

  it('posts REQUEST_CHANGES when the report gates it', async () => {
    await writeReport(codeReview({ reviewEvent: 'request_changes' }))
    const { runtime, calls } = makeRuntime()

    await run(runtime)

    const reviews = calls.filter((x) => x.method === 'createReview')
    expect(reviews).toHaveLength(1)
    expect(reviews[0].params.event).toBe('REQUEST_CHANGES')
    expect(reviews[0].params.body).toContain('<!-- argus-reviewer -->')
  })

  it('skips the review on a head-binding mismatch and still posts the sticky', async () => {
    const c = comment('a.ts', 3, '**argus-reviewer bug:** stale')
    await writeReport(
      codeReview({
        reviewComments: [c],
        headBinding: {
          intendedSha: 'othersha',
          checkoutSha: 'othersha',
          status: 'match',
          source: 'github',
          detail: 'stale report',
        },
      }),
    )
    const { runtime, calls, warnings } = makeRuntime()

    await run(runtime)

    expect(calls.filter((x) => x.method === 'createReview')).toHaveLength(0)
    expect(warnings.some((w) => w.includes('head binding'))).toBe(true)
    expect(calls.filter((x) => x.method === 'createComment')).toHaveLength(1)
  })

  it('retries a failed REQUEST_CHANGES as COMMENT with a downgrade note', async () => {
    const c = comment('a.ts', 3, '**argus-reviewer bug:** broken')
    await writeReport(codeReview({ reviewEvent: 'request_changes', reviewComments: [c] }))
    let attempts = 0
    const { runtime, calls } = makeRuntime({
      pulls: {
        listFiles: async () => ({ data: [{ filename: 'a.ts', patch: A_TS_PATCH }] }),
        createReview: async (params: Record<string, unknown>) => {
          calls.push({ method: 'createReview', params })
          attempts += 1
          if (attempts === 1) {
            throw Object.assign(new Error('Resource not accessible by integration'), {
              status: 403,
            })
          }
          return { data: {} }
        },
      },
    })

    await run(runtime)

    const reviews = calls.filter((x) => x.method === 'createReview')
    expect(reviews).toHaveLength(2)
    expect(reviews[0].params.event).toBe('REQUEST_CHANGES')
    expect(reviews[1].params.event).toBe('COMMENT')
    expect(reviews[1].params.body).toContain('Posted as a comment instead of requesting changes')
    // The raw status stays in a collapsed fold, not the readable sentence.
    expect(reviews[1].params.body).toContain('<details><summary>Diagnostics</summary>')
    expect(reviews[1].params.body).toContain('GitHub API 403: Resource not accessible')
  })

  it('dismisses a prior self CHANGES_REQUESTED before posting', async () => {
    const c = comment('a.ts', 3, '**argus-reviewer bug:** broken')
    await writeReport(codeReview({ reviewComments: [c] }))
    const { runtime, calls } = makeRuntime({
      pulls: {
        listFiles: async () => ({ data: [{ filename: 'a.ts', patch: A_TS_PATCH }] }),
        listReviews: async () => ({
          data: [
            {
              id: 9,
              state: 'CHANGES_REQUESTED',
              user: { login: 'github-actions[bot]' },
              body: '<!-- argus-reviewer -->\nold run',
            },
            {
              id: 10,
              state: 'CHANGES_REQUESTED',
              user: { login: 'alice' },
              body: 'please fix this',
            },
          ],
        }),
      },
    })

    await run(runtime)

    const dismissed = calls.filter((x) => x.method === 'dismissReview')
    expect(dismissed).toHaveLength(1)
    expect(dismissed[0].params.review_id).toBe(9)
    const order = calls.map((x) => x.method)
    expect(order.indexOf('dismissReview')).toBeLessThan(order.indexOf('createReview'))
  })

  it('drops comments whose anchor is not a RIGHT-side diff line', async () => {
    const on = comment('a.ts', 3, '**argus-reviewer bug:** on diff')
    const off = comment('a.ts', 99, '**argus-reviewer risk:** off diff')
    const absent = comment('b.ts', 3, '**argus-reviewer bug:** not in files')
    await writeReport(
      codeReview({
        reviewComments: [on, off, absent],
        findings: [
          { file: 'a.ts', line: 3, severity: 'bug', category: 'correctness', message: 'x' },
        ],
      }),
    )
    const { runtime, calls } = makeRuntime({
      pulls: { listFiles: async () => ({ data: [{ filename: 'a.ts', patch: A_TS_PATCH }] }) },
    })

    await run(runtime)

    const reviews = calls.filter((x) => x.method === 'createReview')
    expect(reviews).toHaveLength(1)
    const posted = reviews[0].params.comments as Record<string, unknown>[]
    expect(posted).toHaveLength(1)
    expect(posted[0].line).toBe(3)
    const sticky = calls.find((x) => x.method === 'createComment')
    expect(sticky?.params.body).toContain('outside the PR diff')
  })

  it('posts nothing for an old-format report without reviewComments', async () => {
    const legacy = codeReview()
    delete (legacy as Record<string, unknown>).reviewComments
    delete (legacy as Record<string, unknown>).reviewEvent
    legacy.findings = [
      { file: 'a.ts', line: 3, severity: 'bug', category: 'correctness', message: 'x' },
    ] as never
    await writeReport(legacy)
    const { runtime, calls } = makeRuntime()

    await run(runtime)

    expect(calls.filter((x) => x.method === 'createReview')).toHaveLength(0)
    expect(calls.filter((x) => x.method === 'createComment')).toHaveLength(1)
    expect(calls.filter((x) => x.method === 'createCommitStatus')).toHaveLength(1)
  })

  it('posts a suggestion-bearing comment body verbatim', async () => {
    const body =
      '**argus-reviewer bug:** fix this\n\n' +
      '````suggestion\nconst x = 1\n````\n\n' +
      '*Suggested change — review before committing.*'
    const c = comment('a.ts', 3, body)
    await writeReport(codeReview({ reviewComments: [c] }))
    const { runtime, calls } = makeRuntime({
      pulls: { listFiles: async () => ({ data: [{ filename: 'a.ts', patch: A_TS_PATCH }] }) },
    })

    await run(runtime)

    const reviews = calls.filter((x) => x.method === 'createReview')
    expect(reviews).toHaveLength(1)
    const posted = reviews[0].params.comments as Record<string, unknown>[]
    expect(posted[0].body).toBe(body)
  })

  it('dedups on the serialized dedupKey reconstructed from a posted body', async () => {
    const body =
      '**argus-reviewer bug:** fix this\n\n' +
      '````suggestion\nconst x = 1\n````\n\n' +
      '*Suggested change — review before committing.*'
    const c = comment('a.ts', 3, body)
    await writeReport(codeReview({ reviewComments: [c] }))
    const { runtime, calls } = makeRuntime({
      pulls: {
        listReviewComments: async () => ({
          data: [
            { path: 'a.ts', line: 3, commit_id: HEAD, body },
            // Same text on an older commit must NOT suppress the finding.
            { path: 'other.ts', line: 5, commit_id: 'oldsha', body: '**argus-reviewer bug:** x' },
          ],
        }),
        listFiles: async () => ({ data: [{ filename: 'a.ts', patch: A_TS_PATCH }] }),
      },
    })

    await run(runtime)

    expect(calls.filter((x) => x.method === 'createReview')).toHaveLength(0)
  })

  it('a code-review.json without this run\'s nonce is dropped — the fallback cannot launder a green status', async () => {
    // The plant vector the nonce closes: ok:true plus the correct (public)
    // head sha is forgeable at commit time. GITHUB_RUN_ID is not — so the
    // report is residue/plant and must be ignored, not trusted.
    const planted = codeReview()
    delete (planted as Record<string, unknown>).runNonce
    await writeReport(planted)
    const { runtime, calls } = makeRuntime({ context: { eventName: 'pull_request' } })

    await run(runtime)

    const statuses = calls.filter((x) => x.method === 'createCommitStatus')
    expect(statuses).toHaveLength(1)
    expect(statuses[0].params.state).toBe('failure')
    expect(statuses[0].params.context).toBe('argus-reviewer/health')
    expect(statuses[0].params.description).toContain('stale or missing report')
    expect(calls.filter((x) => x.method === 'createReview')).toHaveLength(0)
    const sticky = calls.find((x) => x.method === 'createComment')
    expect(sticky?.params.body).toContain('`code-review.json`')
    expect(sticky?.params.body).toContain('head/run binding does not')
  })

  it('a code-review.json with a foreign run id is dropped the same way', async () => {
    await writeReport(codeReview({ runNonce: 'foreign-run' }))
    const { runtime, calls } = makeRuntime({ context: { eventName: 'pull_request' } })

    await run(runtime)

    const statuses = calls.filter((x) => x.method === 'createCommitStatus')
    expect(statuses).toHaveLength(1)
    expect(statuses[0].params.state).toBe('failure')
    expect(statuses[0].params.context).toBe('argus-reviewer/health')
    expect(calls.filter((x) => x.method === 'createReview')).toHaveLength(0)
  })

  it('a run.json with a foreign run id is dropped — it cannot green the flow verdict', async () => {
    // run.json only participates when the run lane wasn't disabled.
    delete process.env.ARGUS_RUN_DISABLED
    await writeReport(codeReview())
    await writeFile(
      join(workspace, 'argus-reviewer-report', 'run.json'),
      JSON.stringify({
        ok: true,
        runNonce: 'foreign-run',
        tests: [],
        totals: { tests: 0, passed: 0, visionCalls: 0, visionCostUsd: 0, sandboxSeconds: 0 },
        artifacts: { videos: [] },
      }),
    )
    const { runtime, calls } = makeRuntime()

    await run(runtime)

    const status = calls.find((x) => x.method === 'createCommitStatus')
    expect(status!.params.state).toBe('failure')
    const sticky = calls.find((x) => x.method === 'createComment')
    expect(sticky?.params.body).toContain('`run.json`')
  })

  it('a run.json carrying this run\'s id is trusted — the nonce binds it', async () => {
    delete process.env.ARGUS_RUN_DISABLED
    await writeReport(codeReview())
    await writeFile(
      join(workspace, 'argus-reviewer-report', 'run.json'),
      JSON.stringify({
        ok: true,
        runNonce: '1',
        tests: [],
        totals: { tests: 0, passed: 0, visionCalls: 0, visionCostUsd: 0, sandboxSeconds: 0 },
        artifacts: { videos: [] },
      }),
    )
    const { runtime, calls } = makeRuntime()

    await run(runtime)

    const status = calls.find((x) => x.method === 'createCommitStatus')
    expect(status!.params.state).toBe('success')
  })

  it('no GITHUB_RUN_ID env means no nonce gate — local and dogfood runs still work', async () => {
    delete process.env.GITHUB_RUN_ID
    const local = codeReview()
    delete (local as Record<string, unknown>).runNonce
    await writeReport(local)
    const { runtime, calls } = makeRuntime()

    await run(runtime)

    const status = calls.find((x) => x.method === 'createCommitStatus')
    expect(status!.params.state).toBe('success')
  })

  describe('Ocellus inline comments, review body and status (U6)', () => {
    const finding = {
      file: 'a.ts',
      line: 3,
      severity: 'bug',
      category: 'correctness',
      message: 'L3: 🔴 bug: `user` can be null. Add guard.',
    }
    const fresh = () => renderReviewComments([finding], 20).comments[0]!
    const LEGACY = '**argus-reviewer bug:** L3: 🔴 bug: `user` can be null. Add guard. `correctness`'
    const onDiff = { listFiles: async () => ({ data: [{ filename: 'a.ts', patch: A_TS_PATCH }] }) }

    it('legacy-to-new: a comment posted before the upgrade still suppresses the new-format re-post', async () => {
      await writeReport(codeReview({ reviewComments: [fresh()] }))
      const { runtime, calls } = makeRuntime({
        pulls: {
          ...onDiff,
          listReviewComments: async () => ({ data: [{ path: 'a.ts', line: 3, commit_id: HEAD, body: LEGACY }] }),
        },
      })
      await run(runtime)
      expect(calls.filter((x) => x.method === 'createReview')).toHaveLength(0)
    })

    it('a new-format comment already on the head is recognized by its sentinel', async () => {
      const c = fresh()
      await writeReport(codeReview({ reviewComments: [c] }))
      const { runtime, calls } = makeRuntime({
        pulls: { ...onDiff, listReviewComments: async () => ({ data: [{ path: 'a.ts', line: 3, commit_id: HEAD, body: c.body }] }) },
      })
      await run(runtime)
      expect(calls.filter((x) => x.method === 'createReview')).toHaveLength(0)
    })

    it('a human comment on the same line is never treated as Argus\'s own', async () => {
      const c = fresh()
      const withoutSentinel = c.body.split('\n').slice(1).join('\n')
      await writeReport(codeReview({ reviewComments: [c] }))
      const { runtime, calls } = makeRuntime({
        pulls: {
          ...onDiff,
          listReviewComments: async () => ({
            data: [
              { path: 'a.ts', line: 3, commit_id: HEAD, body: withoutSentinel },
              { path: 'a.ts', line: 3, commit_id: HEAD, body: `> ${c.body.split('\n').join('\n> ')}\n\nagreed` },
              { path: 'a.ts', line: 3, commit_id: HEAD, body: `> ${LEGACY}` },
            ],
          }),
        },
      })
      await run(runtime)
      const reviews = calls.filter((x) => x.method === 'createReview')
      expect(reviews).toHaveLength(1)
      expect((reviews[0]!.params.comments as { body: string }[])[0]!.body).toBe(c.body)
    })

    it('the review body leads with the verdict glyph and word, without emoji or the tool prefix', async () => {
      await writeReport(
        codeReview({ reviewEvent: 'request_changes', verdict: 'needs_changes', provenBlockers: 2, highConfidenceBlockers: 1 }),
      )
      const { runtime, calls } = makeRuntime()
      await run(runtime)
      const body = calls.find((x) => x.method === 'createReview')!.params.body as string
      expect(body.split('\n')[0]).toBe('<!-- argus-reviewer -->')
      expect(body.split('\n')[1]).toBe('**Argus: ⊘ needs changes** · 2 reproduced blockers · 1 high-confidence blocker')
      expect(body).not.toMatch(/\p{Extended_Pictographic}|\u{FE0F}/u)
      expect(body).not.toContain('\u2014')
      expect(body).not.toContain('**argus-reviewer**')
    })

    it('the commit status mirrors the comment verdict line', async () => {
      await writeReport(
        codeReview({ findings: [finding], visionCostUsd: 0.00421, verdict: 'needs_changes', ok: false }),
      )
      const { runtime, calls } = makeRuntime()
      await run(runtime)
      const status = calls.find((x) => x.method === 'createCommitStatus')!
      expect(status.params.state).toBe('failure')
      expect(status.params.description).toBe('⊘ needs changes · 1 finding · $0.004210')
      const sticky = calls.find((x) => x.method === 'createComment')!.params.body as string
      expect(statusOf(sticky)).toBe('⊘ needs changes')
    })

    it('a clean review reads as the clean verdict', async () => {
      await writeReport(codeReview({ verdict: 'pass', findings: [] }))
      const { runtime, calls } = makeRuntime()
      await run(runtime)
      const status = calls.find((x) => x.method === 'createCommitStatus')!
      expect(status.params.description).toBe('● clean · 0 findings · $0.000000')
    })

    it('a missing key is a did-not-run health failure with cause and hint', async () => {
      delete process.env.OPENROUTER_API_KEY
      const { runtime, calls } = makeRuntime({ context: { eventName: 'pull_request' } })
      await run(runtime)
      const statuses = calls.filter((x) => x.method === 'createCommitStatus')
      expect(statuses).toHaveLength(1)
      expect(statuses[0].params.context).toBe('argus-reviewer/health')
      expect(statuses[0].params.state).toBe('failure')
      expect(statuses[0].params.description).toBe(
        '◌ did not run · missing key · set OPENROUTER_API_KEY',
      )
    })

    it('a CLI review without an OpenRouter key reads evidence instead of missing-key', async () => {
      delete process.env.OPENROUTER_API_KEY
      process.env.ARGUS_REVIEW_PROVIDER = 'cli'
      const { runtime, calls } = makeRuntime({ context: { eventName: 'pull_request' } })
      await run(runtime)
      const statuses = calls.filter((x) => x.method === 'createCommitStatus')
      expect(statuses).toHaveLength(1)
      expect(statuses[0].params.context).toBe('argus-reviewer/health')
      expect(statuses[0].params.state).toBe('failure')
      expect(statuses[0].params.description).not.toContain('missing key')
      expect(statuses[0].params.description).toContain('stale or missing report')
    })

    it('a long status stays within 140 characters and ends cleanly', () => {
      const long = fitStatusDescription(['⊘ needs changes', 'x'.repeat(200), '3 findings', '$1.000000'])
      expect(long.length).toBeLessThanOrEqual(140)
      expect(long.startsWith('⊘ needs changes')).toBe(true)
      expect(long).not.toMatch(/ · ?$|\s$/)
      // Whole segments are dropped before any cut; a single over-long one is cut on a code point.
      expect(fitStatusDescription(['⊘ needs changes', 'a'.repeat(118), '$0.1'])).toBe(`⊘ needs changes · ${'a'.repeat(118)}`)
      const cut = fitStatusDescription([`${'◆'.repeat(150)}`])
      expect([...cut].length).toBeLessThanOrEqual(140)
      expect(cut.endsWith('…')).toBe(true)
      expect(cut.length).toBeLessThanOrEqual(140)
      const astral = fitStatusDescription(['𝐱'.repeat(100)])
      expect(astral.length).toBeLessThanOrEqual(140)
      expect(astral).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/)
      expect(fitStatusDescription(['● clean', '0 findings', '$0.000000'])).toBe('● clean · 0 findings · $0.000000')
    })

    it('keeps the inline parser, normalizer and key equal to the TS copy (KTD2 parity)', () => {
      expect(CJS_INLINE_SENTINEL).toBe(INLINE_SENTINEL)
      const bodies = [
        LEGACY,
        fresh().body,
        renderReviewComments([{ ...finding, severity: 'q', message: '❓ q: why?', suggestion: 'x()' }], 20).comments[0]!.body,
        renderReviewComments([{ ...finding, severity: 'critical', evidence: { status: 'reproduced', detail: 'd' } }], 20)
          .comments[0]!.body,
        '**argus-reviewer nit:** meh',
        '**argus-reviewer risk:** L1-4: 🟡 risk: retry missing `performance`',
        'just a human comment',
        `> ${LEGACY}`,
        '',
      ]
      for (const body of bodies) {
        expect(cjsParseInlineBody(body)).toEqual(parseInlineBody(body))
        expect(postedDedupKey({ path: 'a.ts', line: 3, body })).toBe(inlineDedupKey('a.ts', 3, body))
      }
      for (const m of ['L42: 🔴 bug: x', '🟡 risk: L2: y', '❓️ q: z', 'plain', 'L1-2: nit: w', '']) {
        expect(cjsNormalizeFindingMessage(m)).toBe(normalizeFindingMessage(m))
      }
    })
  })

  describe('posting never fails silently (U5, R9)', () => {
    function withSummary() {
      const entries: string[] = []
      const summary = {
        addRaw(t: string) {
          entries.push(t)
          return summary
        },
        write: async () => summary,
      }
      return { summary, entries }
    }

    function apiError(status: number, message: string, headers: Record<string, string> = {}) {
      return Object.assign(new Error(message), { status, response: { headers } })
    }

    it('finds the sticky on page 2 of 150 comments, updates it and creates none', async () => {
      await writeReport(codeReview())
      const all = Array.from({ length: 150 }, (_, i) => ({
        id: i + 1,
        body: i === 120 ? '<!-- argus-reviewer -->\nold sticky' : `human comment ${i}`,
      }))
      const { runtime, calls } = makeRuntime()
      runtime.github.rest.issues.listComments = async (params: Record<string, unknown>) => {
        calls.push({ method: 'listComments', params })
        const page = (params.page as number | undefined) ?? 1
        const per = (params.per_page as number | undefined) ?? 30
        return { data: all.slice((page - 1) * per, page * per) }
      }

      await run(runtime)

      expect(calls.filter((x) => x.method === 'createComment')).toHaveLength(0)
      const updates = calls.filter((x) => x.method === 'updateComment')
      expect(updates).toHaveLength(1)
      expect(updates[0].params.comment_id).toBe(121)
    })

    it('a 403 on updateComment writes a permission summary, warns, and still sets the status', async () => {
      await writeReport(codeReview())
      const { runtime, calls, warnings } = makeRuntime()
      const { summary, entries } = withSummary()
      Object.assign(runtime.core, { summary })
      runtime.github.rest.issues.listComments = async () => ({
        data: [{ id: 5, body: '<!-- argus-reviewer -->\nold' }],
      })
      runtime.github.rest.issues.updateComment = async () => {
        throw apiError(403, 'Resource not accessible by integration')
      }

      await run(runtime)

      const text = entries.join('\n')
      expect(text).toMatch(/could not update the PR comment/i)
      expect(text).toMatch(/permission/i)
      expect(text).toContain('`pull-requests: write`')
      // The raw API status stays in a Diagnostics fold (R5).
      expect(text).toContain('<summary>Diagnostics</summary>')
      expect(text).toContain('GitHub API 403: Resource not accessible by integration')
      expect(warnings.some((w) => /PR comment/.test(w) && /permission/i.test(w))).toBe(true)
      expect(warnings.join('\n')).not.toContain('403')
      expect(calls.filter((x) => x.method === 'createCommitStatus')).toHaveLength(1)
    })

    it('a 422 on createComment does not throw out of run', async () => {
      await writeReport(codeReview())
      const { runtime, calls, warnings } = makeRuntime()
      Object.assign(runtime.core, { summary: withSummary().summary })
      runtime.github.rest.issues.createComment = async () => {
        throw apiError(422, 'Validation Failed')
      }

      await expect(run(runtime)).resolves.toBeUndefined()
      expect(warnings.some((w) => /rejected/i.test(w))).toBe(true)
      expect(calls.filter((x) => x.method === 'createCommitStatus')).toHaveLength(1)
    })

    it('a rate limit names the reset time', async () => {
      await writeReport(codeReview())
      const { runtime } = makeRuntime()
      const { summary, entries } = withSummary()
      Object.assign(runtime.core, { summary })
      runtime.github.rest.issues.createComment = async () => {
        throw apiError(403, 'API rate limit exceeded', {
          'x-ratelimit-remaining': '0',
          'x-ratelimit-reset': String(Date.UTC(2026, 9, 3, 12, 30) / 1000),
        })
      }

      await run(runtime)

      expect(entries.join('\n')).toMatch(/rate limit.*2026-10-03T12:30:00Z/i)
    })

    it('a failed sticky lookup skips the post rather than risk a duplicate, and still sets the status', async () => {
      await writeReport(codeReview())
      const { runtime, calls, warnings } = makeRuntime()
      Object.assign(runtime.core, { summary: withSummary().summary })
      runtime.github.rest.issues.listComments = async () => {
        throw apiError(500, 'Server Error')
      }

      await run(runtime)

      expect(calls.filter((x) => x.method === 'createComment')).toHaveLength(0)
      expect(warnings.some((w) => /PR comment/.test(w))).toBe(true)
      expect(calls.filter((x) => x.method === 'createCommitStatus')).toHaveLength(1)
    })

    it('a failed commit status is reported too, and run still returns', async () => {
      await writeReport(codeReview())
      const { runtime, warnings } = makeRuntime()
      const { summary, entries } = withSummary()
      Object.assign(runtime.core, { summary })
      runtime.github.rest.repos.createCommitStatus = async () => {
        throw apiError(403, 'Resource not accessible by integration')
      }

      await expect(run(runtime)).resolves.toBeUndefined()
      expect(entries.join('\n')).toMatch(/could not set the commit status/i)
      expect(entries.join('\n')).toContain('`statuses: write`')
      expect(warnings.some((w) => /commit status/.test(w))).toBe(true)
    })

    it('a missing manifest on a pull_request run is named in the comment', async () => {
      await writeReport(codeReview())
      const { runtime, calls } = makeRuntime()
      Object.assign(runtime.context, { eventName: 'pull_request' })

      await run(runtime)

      const body = calls.find((x) => x.method === 'createComment')!.params.body as string
      expect(body).toMatch(/^> \*\*No manifest:\*\*.*Fix: /m)
    })

    it('warnings carry no em-dash (R5)', async () => {
      await writeReport(codeReview({ headBinding: { intendedSha: 'othersha' } }))
      const { runtime, warnings } = makeRuntime()

      await run(runtime)

      expect(warnings.length).toBeGreaterThan(0)
      expect(warnings.join('\n')).not.toContain('\u2014')
    })
  })

  describe('review health statuses (AE1-AE7)', () => {
    const PR = { context: { eventName: 'pull_request' } }
    const headFields = {
      reviewedHeadSha: HEAD,
      diffRange: { headSha: HEAD },
    }
    function statusCalls(calls: { method: string; params: Record<string, unknown> }[]) {
      return calls.filter((x) => x.method === 'createCommitStatus')
    }
    function assertBounded(statuses: { params: Record<string, unknown> }[]) {
      for (const status of statuses) {
        expect((status.params.description as string).length).toBeLessThanOrEqual(140)
      }
    }

    it('AE1 clean: health and findings both succeed on the agreed head', async () => {
      await writeReport(codeReview({ outcome: { outcome: 'clean' }, ...headFields }))
      const { runtime, calls } = makeRuntime(PR)
      await run(runtime)
      const statuses = statusCalls(calls)
      expect(statuses).toHaveLength(2)
      const health = statuses.find((s) => s.params.context === 'argus-reviewer/health')!
      const findings = statuses.find((s) => s.params.context === 'argus-reviewer')!
      expect(health.params.state).toBe('success')
      expect(health.params.description).toBe('● passed · clean review')
      expect(health.params.sha).toBe(HEAD)
      expect(findings.params.state).toBe('success')
      expect(findings.params.sha).toBe(HEAD)
      assertBounded(statuses)
    })

    it('AE2 findings: health succeeds while the findings status fails', async () => {
      await writeReport(
        codeReview({
          ok: false,
          verdict: 'needs_changes',
          outcome: { outcome: 'findings' },
          ...headFields,
        }),
      )
      const { runtime, calls } = makeRuntime(PR)
      await run(runtime)
      const statuses = statusCalls(calls)
      expect(statuses).toHaveLength(2)
      const health = statuses.find((s) => s.params.context === 'argus-reviewer/health')!
      const findings = statuses.find((s) => s.params.context === 'argus-reviewer')!
      expect(health.params.state).toBe('success')
      expect(health.params.description).toBe('● passed · findings reported')
      expect(findings.params.state).toBe('failure')
      expect(health.params.sha).toBe(findings.params.sha)
      assertBounded(statuses)
    })

    it('AE3 missing key: one health failure with cause and hint, no findings status', async () => {
      delete process.env.OPENROUTER_API_KEY
      const { runtime, calls } = makeRuntime(PR)
      await run(runtime)
      const statuses = statusCalls(calls)
      expect(statuses).toHaveLength(1)
      expect(statuses[0].params.context).toBe('argus-reviewer/health')
      expect(statuses[0].params.state).toBe('failure')
      expect(statuses[0].params.description).toBe(
        '◌ did not run · missing key · set OPENROUTER_API_KEY',
      )
      assertBounded(statuses)
    })

    it('AE4 moved live head: health fails on the live head for completed and skipped runs', async () => {
      for (const report of [
        codeReview({ outcome: { outcome: 'clean' }, ...headFields }),
        codeReview({
          ok: false,
          skipped: true,
          outcome: { outcome: 'skipped-by-design', reason: 'empty diff' },
        }),
      ]) {
        await writeReport(report)
        const live = 'b'.repeat(40)
        const { runtime, calls } = makeRuntime({
          ...PR,
          pulls: { get: async () => ({ data: { head: { sha: live } } }) },
        })
        await run(runtime)
        const statuses = statusCalls(calls)
        expect(statuses).toHaveLength(1)
        expect(statuses[0].params.context).toBe('argus-reviewer/health')
        expect(statuses[0].params.state).toBe('failure')
        expect(statuses[0].params.sha).toBe(live)
        expect(statuses[0].params.description).toBe(
          '◌ did not run · head moved · re-run on the new head',
        )
        assertBounded(statuses)
      }
    })

    it('AE5 disabled: health succeeds skipped-by-design and leaves findings unset', async () => {
      process.env.ARGUS_ENABLED = '1'
      await writeReport(codeReview({ outcome: { outcome: 'clean' }, ...headFields }))
      const { runtime, calls } = makeRuntime(PR)
      await run(runtime)
      const statuses = statusCalls(calls)
      expect(statuses).toHaveLength(1)
      expect(statuses[0].params.context).toBe('argus-reviewer/health')
      expect(statuses[0].params.state).toBe('success')
      expect(statuses[0].params.description).toBe('– skipped by design · disabled')
      const sticky = calls.find((x) => x.method === 'createComment')!.params.body as string
      expect(statusOf(sticky)).toBe('– skipped by design')
      assertBounded(statuses)
    })

    it('disabled suppresses inline reviews and findings statuses even when a completed report exists', async () => {
      process.env.ARGUS_ENABLED = '1'
      const inline = comment('a.ts', 3, '**argus-reviewer bug:** should not post')
      await writeReport(
        codeReview({
          reviewComments: [inline],
          reviewEvent: 'request_changes',
          outcome: { outcome: 'findings' },
          ...headFields,
        }),
      )
      const prRun = makeRuntime(PR)
      await run(prRun.runtime)
      expect(prRun.calls.filter((x) => x.method === 'createReview')).toHaveLength(0)
      expect(
        statusCalls(prRun.calls).map((x) => x.params.context),
      ).toEqual(['argus-reviewer/health'])

      const pushRun = makeRuntime({ context: { eventName: 'push', payload: {} } })
      await run(pushRun.runtime)
      expect(statusCalls(pushRun.calls)).toHaveLength(0)
    })

    it.each([
      ['policy exclusion', 'All changed files are excluded by review.exclude.'],
      ['zero lanes', 'No selected lane had work to do.'],
    ])('AE6 %s: health fails as did-not-run and leaves findings unset', async (_name, summary) => {
      await writeReport(
        codeReview({
          ok: false,
          skipped: true,
          summary,
          outcome: { outcome: 'did-not-run', cause: 'no reviewable lanes' },
        }),
      )
      const { runtime, calls } = makeRuntime(PR)
      await run(runtime)
      const statuses = statusCalls(calls)
      expect(statuses).toHaveLength(1)
      expect(statuses[0].params.context).toBe('argus-reviewer/health')
      expect(statuses[0].params.state).toBe('failure')
      expect(statuses[0].params.description).toBe(
        '◌ did not run · no reviewable lanes · adjust review.exclude or lanes',
      )
      assertBounded(statuses)
    })

    it('AE7 empty diff: health succeeds skipped-by-design, not did-not-run', async () => {
      await writeReport(
        codeReview({
          ok: false,
          skipped: true,
          outcome: { outcome: 'skipped-by-design', reason: 'empty diff' },
          ...headFields,
        }),
      )
      const { runtime, calls } = makeRuntime(PR)
      await run(runtime)
      const statuses = statusCalls(calls)
      expect(statuses).toHaveLength(1)
      expect(statuses[0].params.context).toBe('argus-reviewer/health')
      expect(statuses[0].params.state).toBe('success')
      expect(statuses[0].params.description).toBe('– skipped by design · empty diff')
      assertBounded(statuses)
    })

    it('stale report head is head moved, never health success', async () => {
      await writeReport(
        codeReview({
          outcome: { outcome: 'clean' },
          reviewedHeadSha: 'c'.repeat(40),
          diffRange: { headSha: HEAD },
        }),
      )
      const { runtime, calls } = makeRuntime(PR)
      await run(runtime)
      const statuses = statusCalls(calls)
      expect(statuses).toHaveLength(1)
      expect(statuses[0].params.context).toBe('argus-reviewer/health')
      expect(statuses[0].params.state).toBe('failure')
      expect(statuses[0].params.description).toContain('head moved')
    })

    it('live-head read failure fails closed on the event head', async () => {
      await writeReport(codeReview({ outcome: { outcome: 'clean' }, ...headFields }))
      const { runtime, calls } = makeRuntime({
        ...PR,
        pulls: { get: async () => { throw new Error('boom') } },
      })
      await run(runtime)
      const statuses = statusCalls(calls)
      expect(statuses).toHaveLength(1)
      expect(statuses[0].params.context).toBe('argus-reviewer/health')
      expect(statuses[0].params.state).toBe('failure')
      expect(statuses[0].params.sha).toBe(HEAD)
      expect(statuses[0].params.description).toBe(
        '◌ did not run · runtime error · check the workflow logs',
      )
    })

    it('push and issue_comment publish no health; completed findings still publish; skipped leaves findings unset', async () => {
      for (const eventName of ['push', 'issue_comment']) {
        await writeReport(
          codeReview({
            ok: false,
            verdict: 'needs_changes',
            outcome: { outcome: 'findings' },
            ...headFields,
          }),
        )
        const completed = makeRuntime({ context: { eventName, payload: {} } })
        await run(completed.runtime)
        const completedStatuses = statusCalls(completed.calls)
        expect(completedStatuses.map((s) => s.params.context)).toEqual(['argus-reviewer'])
        expect(completedStatuses[0].params.state).toBe('failure')

        await writeReport(
          codeReview({
            ok: false,
            skipped: true,
            outcome: { outcome: 'skipped-by-design', reason: 'empty diff' },
          }),
        )
        const skipped = makeRuntime({ context: { eventName, payload: {} } })
        await run(skipped.runtime)
        expect(statusCalls(skipped.calls)).toHaveLength(0)
      }
    })

    it('pull_request_target publishes neither status', async () => {
      await writeReport(codeReview({ outcome: { outcome: 'clean' }, ...headFields }))
      const { runtime, calls } = makeRuntime({
        context: { eventName: 'pull_request_target' },
      })
      await run(runtime)
      expect(statusCalls(calls)).toHaveLength(0)
    })

    it('refuses to let an older run or attempt overwrite a newer status', async () => {
      for (const target of [
        'https://github.com/o/r/actions/runs/99?pr=7&attempt=1',
        'https://github.com/o/r/actions/runs/1?pr=7&attempt=2',
      ]) {
        await writeReport(codeReview({ outcome: { outcome: 'clean' }, ...headFields }))
        const { runtime, calls } = makeRuntime(PR)
        runtime.github.rest.repos.listCommitStatusesForRef = async () => ({
          data: [
            {
              context: 'argus-reviewer/health',
              state: 'success',
              target_url: target,
              created_at: '2026-12-25T00:00:00Z',
            },
            {
              context: 'argus-reviewer',
              state: 'success',
              target_url: target,
              created_at: '2026-12-25T00:00:00Z',
            },
          ],
        })
        await run(runtime)
        expect(statusCalls(calls)).toHaveLength(0)
      }
    })

    it('fails closed without writing when existing statuses cannot be listed', async () => {
      await writeReport(codeReview({ outcome: { outcome: 'clean' }, ...headFields }))
      const { runtime, calls, warnings } = makeRuntime(PR)
      runtime.github.rest.repos.listCommitStatusesForRef = async () => {
        throw new Error('HTTP 403')
      }
      await run(runtime)
      expect(statusCalls(calls)).toHaveLength(0)
      expect(warnings.length).toBeGreaterThan(0)
    })

    it('publishes a health failure when one head is shared by another PR', async () => {
      await writeReport(codeReview({ outcome: { outcome: 'clean' }, ...headFields }))
      const { runtime, calls } = makeRuntime(PR)
      runtime.github.rest.repos.listCommitStatusesForRef = async () => ({
        data: [
          {
            context: 'argus-reviewer/health',
            state: 'success',
            target_url: 'https://github.com/o/r/actions/runs/99?pr=8&attempt=1',
            created_at: '2026-12-25T00:00:00Z',
          },
          {
            context: 'argus-reviewer',
            state: 'success',
            target_url: 'https://github.com/o/r/actions/runs/99?pr=8&attempt=1',
            created_at: '2026-12-25T00:00:00Z',
          },
        ],
      })
      await run(runtime)
      const statuses = statusCalls(calls)
      expect(statuses).toHaveLength(1)
      expect(statuses[0].params.context).toBe('argus-reviewer/health')
      expect(statuses[0].params.state).toBe('failure')
      expect(statuses[0].params.description).toBe(
        '◌ did not run · head shared by multiple PRs · split the pull requests',
      )
      expect(statuses[0].params.target_url).toBe(
        'https://github.com/o/r/actions/runs/1?pr=7&attempt=1&conflict=8',
      )
    })

    it('preserves a shared-head conflict marker on later writes', async () => {
      await writeReport(codeReview({ outcome: { outcome: 'clean' }, ...headFields }))
      const { runtime, calls } = makeRuntime(PR)
      runtime.github.rest.repos.listCommitStatusesForRef = async () => ({
        data: [
          {
            context: 'argus-reviewer/health',
            state: 'failure',
            target_url:
              'https://github.com/o/r/actions/runs/99?pr=8&attempt=1&conflict=8',
            created_at: '2026-12-25T00:00:00Z',
          },
        ],
      })
      await run(runtime)
      const statuses = statusCalls(calls)
      const health = statuses.find((s) => s.params.context === 'argus-reviewer/health')!
      expect(health.params.state).toBe('failure')
      expect(health.params.target_url).toContain('conflict=8')
    })

    it('keeps the first listed status when timestamps tie', async () => {
      await writeReport(codeReview({ outcome: { outcome: 'clean' }, ...headFields }))
      const { runtime, calls } = makeRuntime(PR)
      runtime.github.rest.repos.listCommitStatusesForRef = async () => ({
        data: [
          {
            context: 'argus-reviewer/health',
            state: 'success',
            target_url: 'https://github.com/o/r/actions/runs/99?pr=7&attempt=1',
            created_at: '2026-12-25T00:00:00Z',
          },
          {
            context: 'argus-reviewer/health',
            state: 'success',
            target_url: 'https://github.com/o/r/actions/runs/1?pr=7&attempt=1',
            created_at: '2026-12-25T00:00:00Z',
          },
          {
            context: 'argus-reviewer',
            state: 'success',
            target_url: 'https://github.com/o/r/actions/runs/99?pr=7&attempt=1',
            created_at: '2026-12-25T00:00:00Z',
          },
        ],
      })
      await run(runtime)
      expect(statusCalls(calls)).toHaveLength(0)
    })

    it('marks health pending at run start with a PR and attempt identity', async () => {
      process.env.GITHUB_RUN_ATTEMPT = '2'
      const { runtime, calls } = makeRuntime(PR)
      const wrote = await markHealthPending(runtime)
      expect(wrote).toBe(true)
      const statuses = statusCalls(calls)
      expect(statuses).toHaveLength(1)
      expect(statuses[0].params).toMatchObject({
        state: 'pending',
        context: 'argus-reviewer/health',
        description: '◌ pending · review in progress',
        sha: HEAD,
        target_url: 'https://github.com/o/r/actions/runs/1?pr=7&attempt=2',
      })

      const push = makeRuntime({ context: { eventName: 'push', payload: {} } })
      expect(await markHealthPending(push.runtime)).toBe(false)
      expect(statusCalls(push.calls)).toHaveLength(0)
    })

    it('one status write failing does not block the other', async () => {
      await writeReport(codeReview({ outcome: { outcome: 'clean' }, ...headFields }))
      const { runtime, calls, warnings } = makeRuntime(PR)
      const original = runtime.github.rest.repos.createCommitStatus
      let writes = 0
      runtime.github.rest.repos.createCommitStatus = async (params: Record<string, unknown>) => {
        writes += 1
        if (writes === 1) throw new Error('first write failed')
        return original(params)
      }
      await run(runtime)
      const statuses = statusCalls(calls)
      expect(statuses).toHaveLength(1)
      expect(statuses[0].params.context).toBe('argus-reviewer')
      expect(statuses[0].params.state).toBe('success')
      expect(warnings.some((w) => /review health commit status/i.test(w))).toBe(true)
    })
  })
})

// U5/AE-C — the PR comment, the TUI, and the dashboard all render the same
// manifest contract. The TS renderer (comment.ts → viewmodel.ts) and the
// action's plain-node block (sticky-comment.cjs) must produce identical lane
// rows from identical input; this test is the agreement enforcement.
describe('manifest comment parity (U5)', () => {
  const manifest = fixtureManifest()

  function laneRows(body: string): string[] {
    return laneLines(body)
  }
  const meta = { version: '0.0.0' }

  it('the action lane block and the shared view-model render identical rows', () => {
    const cjsBody = renderManifestLanes(manifest).join('\n')
    const tsBody = renderManifestComment(manifest, meta)
    const cjsRows = laneRows(cjsBody)
    const tsRows = laneRows(tsBody)
    expect(cjsRows).toHaveLength(4)
    expect(cjsRows).toEqual(tsRows)
    // Status is always a word, never color-only.
    expect(tsRows.join('\n')).toContain('inconclusive')
    expect(tsRows.join('\n')).toContain('unmetered')
  })

  it('the header and cache line agree across renderers', () => {
    const cjsBody = renderManifestBody(manifest, undefined, undefined, meta)
    const tsBody = renderManifestComment(manifest, meta)
    for (const text of [
      '**Lanes**',
      '**Fingerprint cache:** 2 hit(s) · 1 miss(es) · 1 heal(s)',
    ]) {
      expect(cjsBody).toContain(text)
      expect(tsBody).toContain(text)
    }
  })

  it('hostile detail strings — pipes, newlines, and 200+ chars — render identically', () => {
    const hostile = fixtureManifest()
    hostile.lanes.app.reason =
      'line one\nline two | pipe-break ' + 'x'.repeat(250)
    hostile.lanes.flow.reason = 'secret sk-or-v1-leak-here inside'
    const cjsRows = laneRows(renderManifestLanes(hostile).join('\n'))
    const tsRows = laneRows(renderManifestComment(hostile, meta))
    expect(cjsRows).toEqual(tsRows)
    // The token is masked and the pipe is escaped — the raw two-line
    // reason must not break the table row.
    for (const row of tsRows) {
      expect(row).not.toContain('sk-or-v1-leak-here')
    }
    const appRow = tsRows.find((r) => r.includes('**app**')) ?? ''
    expect(appRow).toContain('line one line two \\| pipe-break')
    expect(appRow.match(/(?<!\\)\|/g)).toBeNull()
  })

  it('a verify run with only a manifest renders the lane block in the sticky', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'argus-manifest-sticky-'))
    const saved = {
      OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
      GITHUB_WORKSPACE: process.env.GITHUB_WORKSPACE,
      GITHUB_SERVER_URL: process.env.GITHUB_SERVER_URL,
      GITHUB_RUN_ID: process.env.GITHUB_RUN_ID,
      ARGUS_RUN_DISABLED: process.env.ARGUS_RUN_DISABLED,
      ARGUS_REPORT_DIR: process.env.ARGUS_REPORT_DIR,
    }
    try {
      process.env.OPENROUTER_API_KEY = 'test-key'
      process.env.GITHUB_WORKSPACE = workspace
      process.env.GITHUB_SERVER_URL = 'https://github.com'
      process.env.GITHUB_RUN_ID = '1'
      delete process.env.ARGUS_RUN_DISABLED
      delete process.env.ARGUS_REPORT_DIR
      await mkdir(join(workspace, 'argus-reviewer-report'), { recursive: true })
      const boundManifest = fixtureManifest()
      boundManifest.identity.intendedHeadSha = 'h'.repeat(40)
      boundManifest.identity.runNonce = '1'
      await writeFile(
        join(workspace, 'argus-reviewer-report', 'run-manifest.json'),
        JSON.stringify(boundManifest),
      )
      await writeFile(
        join(workspace, 'argus-reviewer-report', 'code-review.json'),
        JSON.stringify({ ok: true, skipped: false, verdict: 'pass', findings: [], reviewComments: [], runNonce: '1' }),
      )
      const calls: { method: string; params: Record<string, unknown> }[] = []
      const record =
        (method: string, impl?: (params: Record<string, unknown>) => Promise<unknown>) =>
        async (params: Record<string, unknown>) => {
          calls.push({ method, params })
          if (impl !== undefined) return impl(params)
          return { data: {} }
        }
      const runtime = {
        github: {
          rest: {
            pulls: {
              listReviewComments: async () => ({ data: [] }),
              listFiles: async () => ({ data: [] }),
              listReviews: async () => ({ data: [] }),
              createReview: record('createReview'),
              dismissReview: record('dismissReview'),
            },
            issues: {
              listComments: record('listComments', async () => ({ data: [] })),
              createComment: record('createComment'),
              updateComment: record('updateComment'),
            },
            repos: { createCommitStatus: record('createCommitStatus') },
          },
        },
        context: {
          actor: 'github-actions[bot]',
          repo: { owner: 'o', repo: 'r' },
          sha: 'h'.repeat(40),
          payload: { pull_request: { number: 7, head: { sha: 'h'.repeat(40) } } },
        },
        core: { warning: () => {}, setOutput: () => {} },
      }

      await run(runtime)

      const sticky = calls.find((c) => c.method === 'createComment')
      expect(sticky).toBeDefined()
      const body = sticky!.params.body as string
      expect(statusOf(body)).toBe('⊘ failed')
      expect(body).toContain(
        '- **a0** · ◐ inconclusive · delegation returned — self-reported · ▰▱▱▱ suspected · unmetered',
      )
      // The manifest aggregate is the verdict — no run.json exists.
      const status = calls.find((c) => c.method === 'createCommitStatus')
      expect(status!.params.state).toBe('failure')
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) Reflect.deleteProperty(process.env, k)
        else process.env[k] = v
      }
    }
  })

  it('the manifest body masks secret-shaped lane evidence', () => {
    const m = fixtureManifest()
    m.lanes.flow.reason = 'provider rejected sk-or-v1-abcdef12345'
    const body = renderManifestBody(m, undefined, undefined)
    expect(body).not.toContain('sk-or-v1-abcdef12345')
    expect(body).toContain('•••')
  })

  it('a manifest bound to another head is ignored for the verdict and the comment says so', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'argus-stale-manifest-'))
    const saved = {
      OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
      GITHUB_WORKSPACE: process.env.GITHUB_WORKSPACE,
      GITHUB_SERVER_URL: process.env.GITHUB_SERVER_URL,
      GITHUB_RUN_ID: process.env.GITHUB_RUN_ID,
      ARGUS_RUN_DISABLED: process.env.ARGUS_RUN_DISABLED,
      ARGUS_REPORT_DIR: process.env.ARGUS_REPORT_DIR,
    }
    try {
      process.env.OPENROUTER_API_KEY = 'test-key'
      process.env.GITHUB_WORKSPACE = workspace
      process.env.GITHUB_SERVER_URL = 'https://github.com'
      process.env.GITHUB_RUN_ID = '1'
      delete process.env.ARGUS_RUN_DISABLED
      delete process.env.ARGUS_REPORT_DIR
      await mkdir(join(workspace, 'argus-reviewer-report'), { recursive: true })
      // A passing manifest whose identity binds a DIFFERENT head — residue
      // or plant must never launder a verdict for this commit.
      const stale = fixtureManifest()
      stale.aggregate.ok = true
      stale.aggregate.status = 'passed'
      stale.identity.intendedHeadSha = 'f'.repeat(40)
      stale.identity.runNonce = '1'
      await writeFile(
        join(workspace, 'argus-reviewer-report', 'run-manifest.json'),
        JSON.stringify(stale),
      )
      await writeFile(
        join(workspace, 'argus-reviewer-report', 'code-review.json'),
        JSON.stringify({ ok: false, skipped: false, verdict: 'needs_changes', findings: [], reviewComments: [], runNonce: '1' }),
      )
      const calls: { method: string; params: Record<string, unknown> }[] = []
      const record =
        (method: string, impl?: (params: Record<string, unknown>) => Promise<unknown>) =>
        async (params: Record<string, unknown>) => {
          calls.push({ method, params })
          if (impl !== undefined) return impl(params)
          return { data: {} }
        }
      const runtime = {
        github: {
          rest: {
            pulls: {
              listReviewComments: async () => ({ data: [] }),
              listFiles: async () => ({ data: [] }),
              listReviews: async () => ({ data: [] }),
              createReview: record('createReview'),
              dismissReview: record('dismissReview'),
            },
            issues: {
              listComments: record('listComments', async () => ({ data: [] })),
              createComment: record('createComment'),
              updateComment: record('updateComment'),
            },
            repos: { createCommitStatus: record('createCommitStatus') },
          },
        },
        context: {
          actor: 'github-actions[bot]',
          repo: { owner: 'o', repo: 'r' },
          sha: 'h'.repeat(40),
          payload: { pull_request: { number: 7, head: { sha: 'h'.repeat(40) } } },
        },
        core: { warning: () => {}, setOutput: () => {} },
      }

      await run(runtime)

      // code-review.json failed → verdict must stay failure even though a
      // "passing" manifest exists on disk.
      const status = calls.find((c) => c.method === 'createCommitStatus')
      expect(status!.params.state).toBe('failure')
      const sticky = calls.find((c) => c.method === 'createComment')
      const body = sticky!.params.body as string
      // R11: stale is told apart from missing and unreadable, with both SHAs.
      expect(body).toContain('**Manifest stale:** manifest `fffffff` ≠ head unknown')
      expect(body).not.toContain('**a0**')
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) Reflect.deleteProperty(process.env, k)
        else process.env[k] = v
      }
    }
  })

  it('a manifest bound to this head but not this run is ignored — the plant vector', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'argus-nonce-manifest-'))
    const saved = {
      OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
      GITHUB_WORKSPACE: process.env.GITHUB_WORKSPACE,
      GITHUB_SERVER_URL: process.env.GITHUB_SERVER_URL,
      GITHUB_RUN_ID: process.env.GITHUB_RUN_ID,
      ARGUS_RUN_DISABLED: process.env.ARGUS_RUN_DISABLED,
      ARGUS_REPORT_DIR: process.env.ARGUS_REPORT_DIR,
    }
    try {
      process.env.OPENROUTER_API_KEY = 'test-key'
      process.env.GITHUB_WORKSPACE = workspace
      process.env.GITHUB_SERVER_URL = 'https://github.com'
      process.env.GITHUB_RUN_ID = '1'
      delete process.env.ARGUS_RUN_DISABLED
      delete process.env.ARGUS_REPORT_DIR
      await mkdir(join(workspace, 'argus-reviewer-report'), { recursive: true })
      // The head sha is public — a planted manifest can always present it.
      // The run nonce is not, so a perfect-looking manifest with a foreign
      // (or absent) nonce must not launder a verdict.
      const planted = fixtureManifest()
      planted.aggregate.ok = true
      planted.aggregate.status = 'passed'
      planted.identity.intendedHeadSha = 'h'.repeat(40)
      planted.identity.runNonce = '999'
      await writeFile(
        join(workspace, 'argus-reviewer-report', 'run-manifest.json'),
        JSON.stringify(planted),
      )
      await writeFile(
        join(workspace, 'argus-reviewer-report', 'code-review.json'),
        JSON.stringify({ ok: false, skipped: false, verdict: 'needs_changes', findings: [], reviewComments: [], runNonce: '1' }),
      )
      const calls: { method: string; params: Record<string, unknown> }[] = []
      const record =
        (method: string, impl?: (params: Record<string, unknown>) => Promise<unknown>) =>
        async (params: Record<string, unknown>) => {
          calls.push({ method, params })
          if (impl !== undefined) return impl(params)
          return { data: {} }
        }
      const runtime = {
        github: {
          rest: {
            pulls: {
              listReviewComments: async () => ({ data: [] }),
              listFiles: async () => ({ data: [] }),
              listReviews: async () => ({ data: [] }),
              createReview: record('createReview'),
              dismissReview: record('dismissReview'),
            },
            issues: {
              listComments: record('listComments', async () => ({ data: [] })),
              createComment: record('createComment'),
              updateComment: record('updateComment'),
            },
            repos: { createCommitStatus: record('createCommitStatus') },
          },
        },
        context: {
          actor: 'github-actions[bot]',
          repo: { owner: 'o', repo: 'r' },
          sha: 'h'.repeat(40),
          payload: { pull_request: { number: 7, head: { sha: 'h'.repeat(40) } } },
        },
        core: { warning: () => {}, setOutput: () => {} },
      }

      await run(runtime)

      const status = calls.find((c) => c.method === 'createCommitStatus')
      expect(status!.params.state).toBe('failure')
      const sticky = calls.find((c) => c.method === 'createComment')
      const body = sticky!.params.body as string
      expect(body).toContain('**Manifest stale:**')
      expect(body).toContain('came from another workflow run')
      expect(body).not.toContain('**a0**')
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) Reflect.deleteProperty(process.env, k)
        else process.env[k] = v
      }
    }
  })

  it('a shallow manifest-shaped file fails validation — aggregate.ok alone is not evidence', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'argus-forge-manifest-'))
    const saved = {
      OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
      GITHUB_WORKSPACE: process.env.GITHUB_WORKSPACE,
      GITHUB_SERVER_URL: process.env.GITHUB_SERVER_URL,
      GITHUB_RUN_ID: process.env.GITHUB_RUN_ID,
      ARGUS_RUN_DISABLED: process.env.ARGUS_RUN_DISABLED,
      ARGUS_REPORT_DIR: process.env.ARGUS_REPORT_DIR,
    }
    try {
      process.env.OPENROUTER_API_KEY = 'test-key'
      process.env.GITHUB_WORKSPACE = workspace
      process.env.GITHUB_SERVER_URL = 'https://github.com'
      process.env.GITHUB_RUN_ID = '1'
      delete process.env.ARGUS_RUN_DISABLED
      delete process.env.ARGUS_REPORT_DIR
      await mkdir(join(workspace, 'argus-reviewer-report'), { recursive: true })
      // The minimal forge: aggregate.ok + lanes + correct head binding —
      // rejected because it lacks the manifest's full shape (schemaVersion,
      // per-lane usage/budget, known statuses).
      await writeFile(
        join(workspace, 'argus-reviewer-report', 'run-manifest.json'),
        JSON.stringify({
          aggregate: { ok: true, status: 'passed' },
          lanes: {},
          identity: { intendedHeadSha: 'h'.repeat(40) },
        }),
      )
      await writeFile(
        join(workspace, 'argus-reviewer-report', 'code-review.json'),
        JSON.stringify({ ok: false, skipped: false, verdict: 'needs_changes', findings: [], reviewComments: [], runNonce: '1' }),
      )
      const calls: { method: string; params: Record<string, unknown> }[] = []
      const record =
        (method: string, impl?: (params: Record<string, unknown>) => Promise<unknown>) =>
        async (params: Record<string, unknown>) => {
          calls.push({ method, params })
          if (impl !== undefined) return impl(params)
          return { data: {} }
        }
      const runtime = {
        github: {
          rest: {
            pulls: {
              listReviewComments: async () => ({ data: [] }),
              listFiles: async () => ({ data: [] }),
              listReviews: async () => ({ data: [] }),
              createReview: record('createReview'),
              dismissReview: record('dismissReview'),
            },
            issues: {
              listComments: record('listComments', async () => ({ data: [] })),
              createComment: record('createComment'),
              updateComment: record('updateComment'),
            },
            repos: { createCommitStatus: record('createCommitStatus') },
          },
        },
        context: {
          actor: 'github-actions[bot]',
          repo: { owner: 'o', repo: 'r' },
          sha: 'h'.repeat(40),
          payload: { pull_request: { number: 7, head: { sha: 'h'.repeat(40) } } },
        },
        core: { warning: () => {}, setOutput: () => {} },
      }

      await run(runtime)

      const status = calls.find((c) => c.method === 'createCommitStatus')
      expect(status!.params.state).toBe('failure')
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) Reflect.deleteProperty(process.env, k)
        else process.env[k] = v
      }
    }
  })

  it('an all-skipped manifest resolves neutral, not failure — the push-event contract', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'argus-skipped-manifest-'))
    const saved = {
      OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
      GITHUB_WORKSPACE: process.env.GITHUB_WORKSPACE,
      GITHUB_SERVER_URL: process.env.GITHUB_SERVER_URL,
      GITHUB_RUN_ID: process.env.GITHUB_RUN_ID,
      ARGUS_RUN_DISABLED: process.env.ARGUS_RUN_DISABLED,
      ARGUS_REPORT_DIR: process.env.ARGUS_REPORT_DIR,
    }
    try {
      process.env.OPENROUTER_API_KEY = 'test-key'
      process.env.GITHUB_WORKSPACE = workspace
      process.env.GITHUB_SERVER_URL = 'https://github.com'
      process.env.GITHUB_RUN_ID = '1'
      delete process.env.ARGUS_RUN_DISABLED
      delete process.env.ARGUS_REPORT_DIR
      await mkdir(join(workspace, 'argus-reviewer-report'), { recursive: true })
      // Push event shape: no pull_request in the payload; the review lane
      // legitimately skipped. A 'failure' status here punishes a lane that
      // could never run.
      const skipped = fixtureManifest()
      for (const id of ['review', 'flow', 'app', 'a0'] as const) {
        skipped.lanes[id] = fixtureLane(id, { selected: true, status: 'skipped' })
      }
      skipped.aggregate.status = 'skipped'
      skipped.aggregate.ok = false
      skipped.aggregate.calls = 0
      skipped.aggregate.tokens = 0
      skipped.aggregate.costUsd = 0
      skipped.identity.intendedHeadSha = 'h'.repeat(40)
      skipped.identity.runNonce = '1'
      await writeFile(
        join(workspace, 'argus-reviewer-report', 'run-manifest.json'),
        JSON.stringify(skipped),
      )
      const calls: { method: string; params: Record<string, unknown> }[] = []
      const record =
        (method: string, impl?: (params: Record<string, unknown>) => Promise<unknown>) =>
        async (params: Record<string, unknown>) => {
          calls.push({ method, params })
          if (impl !== undefined) return impl(params)
          return { data: {} }
        }
      const runtime = {
        github: {
          rest: {
            pulls: {
              listReviewComments: async () => ({ data: [] }),
              listFiles: async () => ({ data: [] }),
              listReviews: async () => ({ data: [] }),
              createReview: record('createReview'),
              dismissReview: record('dismissReview'),
            },
            issues: {
              listComments: record('listComments', async () => ({ data: [] })),
              createComment: record('createComment'),
              updateComment: record('updateComment'),
            },
            repos: { createCommitStatus: record('createCommitStatus') },
          },
        },
        context: {
          actor: 'github-actions[bot]',
          repo: { owner: 'o', repo: 'r' },
          sha: 'h'.repeat(40),
          payload: {},
        },
        core: { warning: () => {}, setOutput: () => {} },
      }

      await run(runtime)

      expect(calls.filter((c) => c.method === 'createCommitStatus')).toHaveLength(0)
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) Reflect.deleteProperty(process.env, k)
        else process.env[k] = v
      }
    }
  })
})

// Validator parity — the same manifest reaches three independent validators
// (viewmodel.isRunManifest, collect.mjs's stale-dist fallback, and the action
// poster's gate). They are maintained in parallel by design (no shared dep),
// so this corpus is the lockstep enforcement: every entry carries the
// expected verdict, not just "all three agree" — synchronized drift in the
// same wrong direction is the failure mode a bare unanimity check misses.
describe('manifest validator parity', () => {
  const mut = (fn: (m: ReturnType<typeof fixtureManifest>) => void) => {
    const m = fixtureManifest()
    fn(m)
    return m
  }
  const corpus: [string, unknown, boolean][] = [
    ['a well-formed manifest is accepted', fixtureManifest(), true],
    // Deep enough to reach the lane checks — a forge that fails earlier only
    // proves the top-level gate works, not the depth underneath it.
    [
      'shallow forge — lanes present but stripped of usage/budget',
      mut((m) => {
        for (const lane of Object.values(m.lanes)) {
          delete (lane as { usage?: unknown }).usage
          delete (lane as { budget?: unknown }).budget
        }
      }),
      false,
    ],
    ['top-level array', [], false],
    ['schemaVersion drift', mut((m) => ((m as { schemaVersion: number }).schemaVersion = 2)), false],
    ['runId is not a string', mut((m) => ((m as { runId: unknown }).runId = 42)), false],
    ['missing startedAt', mut((m) => delete (m as { startedAt?: string }).startedAt), false],
    ['identity is an array', mut((m) => ((m as { identity: unknown }).identity = [])), false],
    ['identity.runNonce is a number', mut((m) => ((m.identity as { runNonce: unknown }).runNonce = 99)), false],
    ['identity.intendedHeadSha is a number', mut((m) => ((m.identity as { intendedHeadSha: unknown }).intendedHeadSha = 42)), false],
    ['aggregate is null', mut((m) => ((m as { aggregate: unknown }).aggregate = null)), false],
    ['identity is null', mut((m) => ((m as { identity: unknown }).identity = null)), false],
    ['aggregate.ok is a string', mut((m) => ((m.aggregate as { ok: unknown }).ok = 'true')), false],
    ['aggregate.status is not a lane status', mut((m) => ((m.aggregate as { status: string }).status = 'green')), false],
    ['aggregate.calls is a string', mut((m) => ((m.aggregate as { calls: unknown }).calls = '4')), false],
    ['aggregate.tokens is NaN', mut((m) => ((m.aggregate as { tokens: number }).tokens = NaN)), false],
    ['a canonical lane is missing', mut((m) => delete (m.lanes as { app?: unknown }).app), false],
    ['lane.lane mismatches its key', mut((m) => ((m.lanes.app as { lane: string }).lane = 'review')), false],
    ['lane.status is not a lane status', mut((m) => ((m.lanes.flow as { status: string }).status = 'green')), false],
    ['lane.selected is a string', mut((m) => ((m.lanes.review as { selected: unknown }).selected = 'yes')), false],
    ['lane.usage.calls is a string', mut((m) => ((m.lanes.review.usage as { calls: unknown }).calls = 'x')), false],
    ['lane.budget is null', mut((m) => ((m.lanes.a0 as { budget: unknown }).budget = null)), false],
    ['lane.usage is null', mut((m) => ((m.lanes.app as { usage: unknown }).usage = null)), false],
    ['lane itself is null', mut((m) => ((m.lanes as { flow: unknown }).flow = null)), false],
    ['lanes is null', mut((m) => ((m as { lanes: unknown }).lanes = null)), false],
  ]

  it.each(corpus)('all three validators agree: %s', async (_name, m, expected) => {
    const { isRunManifest } = await import('../../src/report/viewmodel.js')
    // @ts-expect-error plain-node collector — no type declarations
    const { validManifest: collectValid } = await import('../../scripts/collect.mjs')
    // @ts-expect-error plain-node action helper — no type declarations
    const { validManifest: stickyValid } = await import('../../action/sticky-comment.cjs')
    const verdicts = [isRunManifest(m), collectValid(m), stickyValid(m)]
    for (const v of verdicts) {
      expect(v, `verdicts ${JSON.stringify(verdicts)}`).toBe(expected)
    }
  })
})
