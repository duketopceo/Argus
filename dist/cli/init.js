import { DEFAULT_BUDGET_USD, resolveConfig } from '../config.js';
import { defaultExec, detectEnvironment } from '../detect.js';
import { runOnboardingFlow } from '../onboarding/flow.js';
import { buildGhSecretEnv } from '../onboarding/secrets.js';
import { CONFIG_NAMES, DEFAULT_BRANCH as DEFAULT_PR_BRANCH, validateRepo, validateBranch, initPr, } from '../onboarding/pr.js';
import { renderScaffold, scaffoldChecklist } from '../onboarding/scaffold.js';
import { inForeground, playSplash, splashColours } from '../ui/splash.js';
import { keepAliveInteractive, usageError, reportError, isInteractiveOnboarding, resolveCheckoutTrust, loadCliConfig, } from './shared.js';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
const INIT_USAGE = `Usage: argus-reviewer init [options]


Scaffolds a working setup in the current directory:
  argus-reviewer.config.ts               config (target, budget, testsDir)
  tests/argus/smoke.test.ts              a td-API smoke test
  .github/workflows/argus-reviewer.yml   PR workflow using the action
  .github/workflows/argus-mention.yml    @argus PR-comment commands

Then reports which optional features your environment already supports
(OpenRouter key, Playwright browsers, gh auth, Agent Zero).

Options:
  --force   Overwrite files that already exist
  --pr      Open an onboarding pull request instead of writing files here
            (uses your git and gh; interactive mode can write the repository
            secret only after explicit confirmation)
  --repo <owner/name>   With --pr: confirm the target (must match origin)
  --branch <name>       With --pr: branch to use (default argus/onboarding)
  --no-splash   Skip the closing animation (also ARGUS_NO_SPLASH=1)
  -h, --help

--pr refuses to overwrite existing files and, if the branch or an open PR
already exists, reports it instead of creating another.`;
function onboardingFlowOptions(ctx, deps, config, origin) {
    return {
        cwd: ctx.cwd,
        env: ctx.env,
        out: ctx.out,
        err: ctx.err,
        config,
        exec: deps.exec ?? defaultExec,
        ...(deps.prompt !== undefined ? { prompt: deps.prompt } : {}),
        ...(deps.openBrowser !== undefined ? { openBrowser: deps.openBrowser } : {}),
        ...(deps.fetch !== undefined ? { fetch: deps.fetch } : {}),
        ...(deps.now !== undefined ? { now: deps.now } : {}),
        ...(deps.createClient !== undefined ? { createClient: deps.createClient } : {}),
        ...(origin !== undefined ? { origin } : {}),
    };
}
/** `argus-reviewer init --pr` — open an onboarding PR through local git + gh. */
async function cmdInitPr(values, ctx, deps) {
    const branch = values.branch ?? DEFAULT_PR_BRANCH;
    const invalid = (values.force
        ? '--force cannot be combined with --pr (a PR never overwrites files)'
        : undefined) ??
        (values.repo !== undefined ? validateRepo(values.repo) : undefined) ??
        validateBranch(branch);
    if (invalid !== undefined) {
        usageError(ctx, 'init', invalid, 'argus-reviewer init --help');
        return 2;
    }
    const interactive = isInteractiveOnboarding(ctx, deps);
    try {
        const result = await initPr({
            cwd: ctx.cwd,
            exec: deps.exec ?? defaultExec,
            repo: values.repo,
            branch,
            budgetUsd: DEFAULT_BUDGET_USD,
            ...(interactive
                ? {
                    prepare: async (origin) => {
                        const trustResult = await resolveCheckoutTrust(ctx);
                        const config = await loadCliConfig(ctx, trustResult.trust);
                        if (CONFIG_NAMES.some((n) => existsSync(join(ctx.cwd, n)))) {
                            ctx.out('Warning: the onboarding PR intentionally omits your local config; post-merge settings may differ from the local preflight config.');
                        }
                        const flow = await runOnboardingFlow(onboardingFlowOptions(ctx, deps, config, origin));
                        if (flow.kind === 'hard-failure' || flow.kind === 'auth-failure') {
                            return { kind: 'stop', code: 1 };
                        }
                        if (flow.kind === 'auth-cancel')
                            return { kind: 'stop', code: 0 };
                        return {
                            kind: 'continue',
                            exitCode: flow.kind === 'success' ? 0 : 1,
                            onboarding: flow.body,
                        };
                    },
                }
                : {}),
        });
        if (result.kind === 'stopped')
            return result.code;
        ctx.out(result.kind === 'existing'
            ? `onboarding PR already open for ${result.repo} (${result.branch}): ${result.url}`
            : `opened onboarding PR for ${result.repo} (${result.branch}): ${result.url}`);
        if (result.kind === 'existing') {
            ctx.out('Add OPENROUTER_API_KEY as a repository secret before merging if it is not already configured.');
            return 0;
        }
        if (result.onboarding?.secretConfigured === true) {
            ctx.out('Repository secret OPENROUTER_API_KEY is configured. Local shell runs still need their own OPENROUTER_API_KEY.');
        }
        else if (result.onboarding !== undefined) {
            ctx.out('Repository secret OPENROUTER_API_KEY is not set. Add it as a repository secret before merging.');
        }
        else {
            ctx.out('Add OPENROUTER_API_KEY as a repository secret before merging. Noninteractive init --pr did not read your key.');
        }
        return result.exitCode;
    }
    catch (e) {
        reportError(ctx, e, 'init --pr', 'COMMAND_FAILED');
        return 1;
    }
}
/** The share of the environment checks that passed: a quarter each. */
function passedShare(env) {
    const checks = [
        env.openrouterKey,
        env.playwrightBrowsers.length > 0,
        env.ghAuth === true,
        env.a0.version !== undefined || env.a0.host !== undefined,
    ];
    return checks.filter(Boolean).length / checks.length;
}
/** `argus-reviewer init` — scaffold config, a smoke test, and the workflow. */
export async function cmdInit(args, ctx, deps) {
    const { values } = parseArgs({
        args,
        options: {
            force: { type: 'boolean', default: false },
            pr: { type: 'boolean', default: false },
            repo: { type: 'string' },
            branch: { type: 'string' },
            'no-splash': { type: 'boolean', default: false },
            help: { type: 'boolean', short: 'h', default: false },
        },
    });
    if (values.help) {
        ctx.out(INIT_USAGE);
        return 0;
    }
    if (values.pr)
        return cmdInitPr(values, ctx, deps);
    if (values.repo !== undefined || values.branch !== undefined) {
        usageError(ctx, 'init', '--repo and --branch only apply with --pr', 'argus-reviewer init --pr');
        return 2;
    }
    // Detect first so the generated config can auto-enable what is present
    // (e.g. an Agent Zero instance → heal: 'a0').
    const env = await detectEnvironment(ctx.env, {
        ...(deps.exec !== undefined ? { exec: deps.exec } : {}),
        ghBaseEnv: buildGhSecretEnv(ctx.env),
    });
    const hasConfig = CONFIG_NAMES.some((n) => existsSync(join(ctx.cwd, n)));
    const includeConfig = !hasConfig || values.force;
    const files = renderScaffold({ a0Host: env.a0.host, includeConfig });
    // A short finish once everything is written and printed. Leaving it shows the output again.
    const finish = async () => {
        const terminal = deps.terminal ?? (deps.out === undefined ? process : undefined);
        const colours = terminal === undefined ? 0 : splashColours(ctx.env, terminal);
        if (terminal !== undefined &&
            includeConfig &&
            !values['no-splash'] &&
            !ctx.json &&
            style.enabled &&
            keepAliveInteractive(ctx) &&
            colours > 0 &&
            (deps.terminal !== undefined || (await inForeground()))) {
            const outcome = await playSplash({ terminal, colours, share: passedShare(env) });
            if (outcome === 'interrupted')
                return 130;
        }
        return 0;
    };
    // DESIGN.md 7.8: a three-step checklist (files, environment, next
    // command) around the unchanged "What runs and what it costs" block.
    const { style } = ctx;
    const row = (status, text) => `  ${style.glyph(status)} ${text}`;
    const fixLine = (cmd) => `      ${style.role('accent', cmd)}`;
    ctx.out(style.bold('1. Write the setup files'));
    for (const { path: rel, content } of files) {
        const path = join(ctx.cwd, rel);
        if (existsSync(path) && !values.force) {
            ctx.out(row('skipped', `exists, skipping: ${rel}`));
            continue;
        }
        await mkdir(join(path, '..'), { recursive: true });
        await writeFile(path, content, 'utf8');
        ctx.out(row('passed', `wrote ${rel}`));
    }
    if (isInteractiveOnboarding(ctx, deps)) {
        let config;
        try {
            const trustResult = await resolveCheckoutTrust(ctx);
            config = await loadCliConfig(ctx, trustResult.trust);
        }
        catch (e) {
            reportError(ctx, e, 'init', 'CONFIG_INVALID');
            return 1;
        }
        ctx.out('');
        for (const line of scaffoldChecklist(DEFAULT_BUDGET_USD))
            ctx.out(line);
        ctx.out('');
        ctx.out(style.bold('2. Authorize a key, verify setup, and run a first review'));
        const flow = await runOnboardingFlow(onboardingFlowOptions(ctx, deps, config));
        if (flow.kind !== 'success' && flow.kind !== 'auth-cancel')
            return 1;
        return finish();
    }
    ctx.out('');
    ctx.out(style.bold('2. Check the argus-reviewer environment'));
    if (env.openrouterKey) {
        ctx.out(row('passed', 'openrouter key  OPENROUTER_API_KEY set'));
    }
    else {
        ctx.out(row('failed', 'openrouter key  not set (BYOK, required for model calls)'));
        ctx.out(fixLine('export OPENROUTER_API_KEY=sk-or-...'));
    }
    if (env.playwrightBrowsers.length > 0) {
        ctx.out(row('passed', `playwright      ${env.playwrightBrowsers.join(' ')}`));
    }
    else {
        ctx.out(row('unavailable', 'playwright      no browsers (flow and app lanes need one)'));
        ctx.out(fixLine('npx playwright install chromium'));
    }
    if (env.ghAuth === true) {
        ctx.out(row('passed', 'github          gh authenticated'));
    }
    else if (env.ghAuth === false) {
        ctx.out(row('unavailable', 'github          gh not authenticated (enables PR workflows)'));
        ctx.out(fixLine('gh auth login'));
    }
    else {
        ctx.out(row('unavailable', 'github          gh CLI not installed (PR workflows need it)'));
    }
    ctx.out(env.a0.version !== undefined || env.a0.host !== undefined
        ? row('passed', `agent zero      ${env.a0.version !== undefined ? `a0 ${env.a0.version}` : 'CLI not on PATH'}` +
            `${env.a0.host !== undefined ? ` → ${env.a0.host}` : ''}`) + `\n${style.dim('                    opt-in only; see config comments')}`
        : row('skipped', 'agent zero      not found (optional; enables `verify --a0` delegation)'));
    // Pulled from resolveConfig so the shortlist can't drift from defaults.
    const dm = resolveConfig({});
    ctx.out(`    models        vision ${dm.model} (docs/models.md)`);
    ctx.out(`                  code ${dm.code_model}`);
    ctx.out(`                  escalation ${dm.escalation_model}`);
    // Name what leaves the machine, the default spend posture, and
    // the stop path before the user runs anything. Kept verbatim (DESIGN 7.8).
    ctx.out('');
    for (const line of scaffoldChecklist(DEFAULT_BUDGET_USD))
        ctx.out(line);
    ctx.out('');
    ctx.out(style.bold('3. Run the default lane (code review)'));
    ctx.out(fixLine('argus-reviewer verify'));
    ctx.out(style.dim('    Then: point target.url at your app for the flow and app lanes,'));
    ctx.out(style.dim('    record a real flow with argus-reviewer record "...", and add'));
    ctx.out(style.dim('    OPENROUTER_API_KEY to the repo secrets to enable the PR workflow.'));
    if (env.a0.version !== undefined || env.a0.host !== undefined) {
        ctx.out(style.dim('    verify --a0 and heal: a0 are opt-in; suggestions are in the config.'));
    }
    return finish();
}
