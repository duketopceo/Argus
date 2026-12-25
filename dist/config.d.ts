import { type ReviewProfile } from './review/packs.js';
import type { Trust } from './trust.js';
export interface ProviderRules {
    only?: string[];
    ignore?: string[];
    order?: string[];
    allow_fallbacks?: boolean;
    require_parameters?: boolean;
}
export interface Target {
    command: string;
    url: string;
    readyTimeoutMs: number;
}
/**
 * Sandbox probe lane: runs authored test probes against
 * `not_exercised` code-review findings inside a hardened Docker container.
 * Opt-in — `enabled` defaults to false. Fork PRs are gated by `allowForks`,
 * the `argus-probe` label, or a trusted author_association (see
 * `evidence/gate.ts`).
 */
export interface Sandbox {
    /** Master switch for the probe lane. Default false. */
    enabled: boolean;
    /**
     * Docker image probes run in — trusted maintainer config (a custom image
     * extends the sandbox's trusted computing base). Default undefined →
     * resolved at probe time as `node:<host Node major>-slim`, because native
     * `node_modules` are ABI-bound to the Node version that installed them.
     */
    image: string | undefined;
    /** Max probes authored/executed per code-review run. Default 3. */
    maxProbes: number;
    /** Hard wall-clock timeout per probe in milliseconds. Default 120_000. */
    timeoutMs: number;
    /** Container memory limit (`--memory`). Default '2g'. */
    memory: string;
    /** Container CPU limit (`--cpus`). Default '2'. */
    cpus: string;
    /** Container PID limit (`--pids-limit`). Default 256. */
    pidsLimit: number;
    /**
     * When true, probes run on fork PRs without further approval. When false,
     * fork PRs require a head-bound `argus-probe` label (the labeled event must
     * postdate the head's pushed_at) or a MEMBER/OWNER/COLLABORATOR
     * author_association. Same-repo PRs are unaffected either way.
     */
    allowForks: boolean;
}
/**
 * Local CLI code-review provider. When `reviewProvider` is `'cli'`, code
 * review runs an installed CLI instead of OpenRouter. Only trusted,
 * non-public, non-fork runs may use it.
 */
export type ReviewProvider = 'openrouter' | 'cli';
export type CliReviewPreset = 'claude-code' | 'codex' | 'custom';
export interface CliReviewConfig {
    preset: CliReviewPreset;
    /** Arbitrary command for preset 'custom', parsed without a shell. */
    command: string | undefined;
    timeoutMs: number;
    maxOutputBytes: number;
}
/**
 * Exploratory lane: free runtime capture today
 * (console/pageerror/failed-request taps render as `observed` findings),
 * bounded act policy later. Opt-in — `enabled` defaults to false. On
 * untrusted checkouts the whole block is stripped by the config allowlist.
 */
export interface Explore {
    /** Master switch for capture + act. Default false. */
    enabled: boolean;
    /** Step cap for the exploratory act policy. Default 20. */
    maxSteps: number;
    /** Model budget for the act policy. Unset = bounded by run budget. */
    budgetUsd: number | undefined;
}
/**
 * Period spend caps aggregated through the host-shared spend journal
 * (issue #22). Calendar day/month in UTC. A period whose cap is unset is
 * unbounded; `alertAtPct` (default `DEFAULT_CAP_ALERT_PCT`) warns when a
 * capped period's spend reaches that share. Non-positive or mis-typed
 * values degrade to unset — a `0` "cap" would stop every run.
 */
export interface BudgetCaps {
    dailyUsd: number | undefined;
    monthlyUsd: number | undefined;
    alertAtPct: number;
}
/**
 * Verified expected state for `verify --app`: at least one of these must
 * hold for the lane to pass — a page that merely loads is never a pass.
 * All configured conditions are ANDed.
 */
export interface AppExpectation {
    /** Substring that must appear in the a11y tree (case-insensitive). */
    text?: string;
    /** Regex source the final page URL must match. */
    url?: string;
    /** Playwright/CSS selector that must resolve at least one node. */
    selector?: string;
}
/**
 * `verify --app` lane: a bounded natural-language task
 * run on the ExploreLoop substrate. Opt-in — the lane is selected by the
 * `--app` flag and this block supplies the task contract. Without `task`
 * and at least one `expected` marker the lane records `blocked`.
 */
export interface AppLane {
    /** Natural-language task the lane must accomplish. */
    task: string | undefined;
    /** Expected-state marker(s) the lane verifies deterministically. */
    expected: AppExpectation | undefined;
    /** Step cap for the task loop. Unset → explore.maxSteps. */
    maxSteps: number | undefined;
    /** Lane USD budget. Unset = bounded by run budget. */
    budgetUsd: number | undefined;
    /** Wall-clock cap in ms. Unset → lane default (120s). */
    timeoutMs: number | undefined;
}
export interface Config {
    model: string;
    escalation_model: string;
    /**
     * Optional specialist model for grounding-correction retries (e.g. a
     * ui-tars-class model that returns bare coordinates). Used only when the
     * primary model's proposed point resolves to the wrong element.
     */
    grounding_model: string | undefined;
    /**
     * Optional code review model. Used by `argus-reviewer code-review` to review
     * PR diffs and post findings. Defaults to the primary `model` if not set.
     */
    code_model: string | undefined;
    /**
     * OpenRouter Decisions API model for typed adjudication (the confidence model). Defaults
     * to the pinned `typesafe/jev-1.13-20260917` — alias slugs like
     * `~typesafe/jev-latest` drift silently and thresholds are calibrated
     * to a version. Set to `''` to disable adjudication (regex-only mode).
     */
    decisionModel: string | undefined;
    /**
     * Hard budget for the `argus-reviewer code-review` lane. Unset follows
     * `budgetUsd` (default $1/run); `0` runs the review lane uncapped. After
     * resolveConfig `undefined` means explicitly unlimited.
     */
    codeReviewBudgetUsd: number | undefined;
    provider: ProviderRules;
    /**
     * Per-run spend cap in USD. Default `DEFAULT_BUDGET_USD` ($1). `0` is the
     * explicit unlimited switch (every command logs a warning). After
     * resolveConfig `undefined` means explicitly unlimited — never "unset".
     */
    budgetUsd: number | undefined;
    /**
     * Host-shared period spend caps (issue #22): aggregated across repos via
     * the spend journal before each run. Trusted-only in effect — the key is
     * not on the untrusted-config allowlist; the workflow-author env channel
     * (`ARGUS_BUDGET_DAILY_USD`/`ARGUS_BUDGET_MONTHLY_USD`) carries the same
     * policy for runs whose repo config is filtered. Unset = no period cap.
     */
    budgetCaps: BudgetCaps | undefined;
    /**
     * Directory holding the shared `spend.ndjson` journal. Unset resolves to
     * `<home>/.argus`; `ARGUS_SPEND_JOURNAL_DIR` overrides both (workflow-author
     * channel). A write location — never honored from an untrusted config.
     */
    spendJournalDir: string | undefined;
    target: Target | undefined;
    cacheDir: string | undefined;
    /** Directory scanned by `argus-reviewer run` for *.test.* files. */
    testsDir: string | undefined;
    /** Directory for JUnit XML + JSON run report output. */
    reportDir: string | undefined;
    /**
     * How many `verify` run manifests the local history keeps
     * (`<reportDir>/manifests/*.json`) — the dashboard/TUI run list reads it.
     * `0` disables archival; unset defaults to 20 at write time.
     */
    reportRetention: number | undefined;
    /**
     * Named secrets for `td.type(name, { secret: true })`. The value is typed
     * locally and never sent to the model — the model only resolves the field.
     */
    secrets: Record<string, string> | undefined;
    /**
     * Optional module path (resolved from cwd) whose default export is invoked
     * with the Playwright `Page` after the driver launches and before any
     * navigation — the seam for `page.route` mocks, tenant seeding, and other
     * pre-navigation setup.
     */
    pageSetup: string | undefined;
    /**
     * OpenRouter request metadata. `trace` is sent in the request body and
     * can be used to attribute spend by repo, PR, or run. `headers` are
     * sent verbatim with every OpenRouter request (e.g. HTTP-Referer, X-Title).
     */
    openrouter: {
        trace?: Record<string, string>;
        headers?: Record<string, string>;
    } | undefined;
    /**
     * Browser engine for Playwright: `chromium`, `firefox`, or `webkit`.
     * Defaults to `chromium`.
     */
    browser: 'chromium' | 'firefox' | 'webkit' | undefined;
    /**
     * Hard limit in milliseconds for Playwright cleanup (context + browser close).
     * Prevents a hung browser from keeping the runner or test suite alive.
     * Defaults to 30 seconds.
     */
    browserTimeoutMs: number | undefined;
    /**
     * Severity levels that block a pre-merge status. Defaults to `['bug']` so
     * `risk`/`nit`/`q` findings are surfaced but do not fail the status.
     */
    severity: string[] | undefined;
    /**
     * Log verbosity — 'debug'|'info'|'warn'|'error'. ARGUS_DEBUG=1 forces
     * 'debug'. Default 'warn'.
     */
    logLevel: 'debug' | 'info' | 'warn' | 'error' | undefined;
    /**
     * Repo globs naming the app surface the tests exercise (e.g. 'ui/src/**').
     * Diff-aware invalidation marks flow caches stale when the diff touches
     * files in this surface's dependency cone.
     */
    sourceGlobs: string[] | undefined;
    /** Path (repo-relative) for the generated repo index. Default 'argus.index.json'. */
    indexPath: string | undefined;
    /** Base ref for diff invalidation (e.g. 'origin/main'); unset = working tree. */
    diffBase: string | undefined;
    /**
     * Max actions `argus-reviewer record` will take before giving up on `done`.
     * Real multi-action flows need headroom — defaults to 40; `record
     * --max-steps <n>` overrides.
     */
    recordStepCap: number | undefined;
    /**
     * Agent Zero instance for delegated tasks (`argus-reviewer delegate`,
     * `heal: 'a0'`, `verify --a0`). `url` is the instance base URL — leave
     * unset to let the `a0` CLI resolve it (saved host, AGENT_ZERO_HOST,
     * Docker discovery). `maxTasks` caps delegations per `verify`/`run`
     * invocation (verify lane default 1, heal default 5); `timeoutMs` is the
     * per-task wall-clock bound for the verify lane. The lane is
     * an explicit opt-in escalation and caps completed delegations at
     * `inconclusive` — the agent's answer is self-reported evidence, never a
     * `passed` verdict (live round-trip proven in #53).
     */
    a0: {
        url: string | undefined;
        maxTasks: number | undefined;
        timeoutMs: number | undefined;
    } | undefined;
    /**
     * Failure escalation for `run`. 'local' (default) heals via the vision
     * model only. 'a0' additionally sends each failed test to Agent Zero for an
     * autonomous second opinion — it clicks through the app and reports whether
     * the app or the expectation is wrong.
     */
    heal: 'local' | 'a0' | undefined;
    /**
     * Committed-recording policy for flow heals. `healWriteback: 'pr'` turns
     * each model heal into a write-back proposal — a reviewable PR updating
     * `tests/argus/flows/*.json` in CI, a working-tree write locally — so
     * replayed recordings survive across runs. Relocation fields only; a heal
     * that rewrote the action payload is suppressed. Default 'off'. The key is
     * not on the untrusted allowlist — a fork PR's config cannot opt itself in.
     */
    flow: {
        healWriteback: 'off' | 'pr';
    };
    /**
     * Sandbox probe lane for `code-review`. Always populated after
     * `resolveConfig` — `enabled: false` by default so the lane is opt-in.
     */
    sandbox: Sandbox;
    /**
     * Exploratory lane. Always populated after `resolveConfig` —
     * `enabled: false` by default so capture is opt-in.
     */
    explore: Explore;
    /**
     * `verify --app` task lane. Always populated after `resolveConfig` —
     * every field unset by default so the lane blocks on missing contract
     * rather than inventing one.
     */
    app: AppLane;
    /**
     * Code-review provider. `openrouter` (default) bills OpenRouter; `cli`
     * runs a trusted local command and never falls back to OpenRouter.
     */
    reviewProvider: ReviewProvider;
    /** Local CLI provider settings (always populated after resolveConfig). */
    cliReview: CliReviewConfig;
    /**
     * Code-review policy knobs. Always populated after `resolveConfig`.
     * `secretsThreshold`: confidence-model `noul` probability at/above which a
     * secret-shaped diff literal is reported as a finding (below →
     * suppressed but audit-recorded). Default 0.3 — tune after dogfooding.
     * `maxComments`: cap on inline review comments posted per run
     * (default 20) — overflow is summarized count-only in the sticky.
     * `severityGate`: consumer-facing alias over `severity` — 'bug'
     * fails on bugs only, 'risk' fails on bug|risk. Unset → `severity`
     * list is authoritative.
     * `triage`: confidence-model pre-review lane — 'off' no call, 'annotate' (default)
     * records risk/deep-review/area into the report + sticky, 'route'
     * additionally swaps the code model to `lowRiskModel` on low-risk
     * diffs. The confidence model routes/annotates, never gates — coverage is constant.
     * `lowRiskModel`: the cheap code-model slug 'route' falls to; unset →
     * route keeps `code_model` (annotate-equivalent).
     * `findingThreshold`: P(false-positive) required to suppress a nit/q
     * finding after confidence-model adjudication — 1.0 (default) is annotate-only,
     * lowering it suppresses progressively more low-confidence nits.
     * bug/risk are never suppressed.
     * `requestChanges`: allow the review event to escalate to
     * REQUEST_CHANGES for proven blockers (probe-reproduced or confidence-model
     * high-confidence). Default true — set false for advisory-only posting.
     * `confidenceFloor`: P(true-positive) floor applied to blocking-severity
     * findings — a bug/risk adjudicated below the floor still posts but does
     * not drive the verdict or the commit-status gate (reproduced evidence
     * and unadjudicated findings are exempt). Default 0.7, matching the
     * reviewEvent high-confidence gate; 0 disables the floor entirely.
     * `reflection`: run the grounding reflection pass — one batched
     * confidence-model decide() that re-reads each model finding against its
     * file's patch and drops findings the diff does not support (any
     * severity; rules-lane findings never enter). Dropped findings stay in
     * the report's reflection audit. Default false — opt-in mechanism.
     * `profiles`: named review lenses appended to the review prompt
     * ('security'|'perf'|'debloat' — see src/review/packs.ts). Unknown names
     * are dropped at config load. Default [] — no extra rubric.
     * `langPacks`: when true (default), each chunk also gets language rubrics
     * auto-selected from its file extensions (#154).
     */
    review: {
        secretsThreshold: number;
        maxComments: number;
        severityGate: 'bug' | 'risk' | undefined;
        triage: 'off' | 'annotate' | 'route';
        lowRiskModel: string | undefined;
        findingThreshold: number;
        confidenceFloor: number;
        reflection: boolean;
        requestChanges: boolean;
        /**
         * `nitsInline` posts nit-severity findings as individual inline review
         * comments. Default false: nits consolidate into the sticky comment's
         * fold instead — inline volume stays limited to actionable severities.
         */
        nitsInline: boolean;
        profiles: ReviewProfile[];
        /** Auto language rubrics from chunk file extensions. Default true. */
        langPacks: boolean;
        /**
         * Glob list of changed paths kept out of the review input. A configured
         * list replaces the defaults (generated, fixture, golden, vendored
         * paths); `[]` excludes nothing.
         */
        exclude: string[];
        /**
         * `realtime` (default) calls the chat API per chunk. `batch` submits all
         * chunks through OpenRouter's async Batch API (cheaper, slower: minutes),
         * falling back to realtime on failure or timeout.
         */
        mode: 'realtime' | 'batch';
        /**
         * Poll deadline for a batch, ms. Must sit inside the CI job timeout
         * (the shipped workflow's is 15 minutes) with room left for a realtime
         * fallback. Default 480000.
         */
        batchTimeoutMs: number;
        /**
         * Model for `mode: 'batch'`, a `:batch` slug (the base slug is what is
         * sent). Separate from `code_model` because not every realtime model has
         * a batch endpoint. Unset: `<review model>:batch` when that slug is known
         * to exist, else DEFAULT_BATCH_MODEL.
         */
        batchModel: string | undefined;
        /**
         * Per-request timeout for realtime review calls, ms (1..900000,
         * default 120000). Reasoning models need more than the default.
         */
        requestTimeoutMs: number;
        /**
         * `{glob, rule}` entries resolved per chunk: a rule lands in a
         * chunk's prompt when its glob matches any file the chunk carries
         * (migrations get migration rules, UI gets a11y rules). Trusted-only
         * in effect — `review` is not on the untrusted-config allowlist.
         */
        instructions: {
            glob: string;
            rule: string;
        }[];
        /**
         * Deterministic ruleset lane's enabled ids. A configured list
         * replaces the default (all registered rules); `[]` disables the lane
         * — including the secrets rule it now carries.
         */
        rules: string[];
        /**
         * Diff-scoped spec generation (`--generate-tests`, `@argus
         * generate`). `enabled` is trusted-only in effect: `review` is not on
         * the untrusted-config allowlist and the lane hard-refuses fork PRs.
         * `maxSpecs` caps authored leafs (default 3); `budgetUsd` is the
         * generation share of codeReviewBudgetUsd (unset = the full lane
         * budget). Wrong-typed values degrade to the off/capped defaults.
         */
        generateTests: {
            enabled: boolean;
            maxSpecs: number;
            budgetUsd: number | undefined;
        };
        /**
         * Route docs-only and dependency-only PRs to a focused light review.
         * Default true; source, workflow, config, policy, and mixed changes
         * remain full reviews. Set false to disable. Trusted-only in effect.
         */
        lightRouting: boolean;
        /**
         * Let the review model call read-only, index-gated repo-context
         * tools (`read_file`, `search_index`, `find_tests_for`) mid-review.
         * Default false — opt-in; needs a `argus.index.json` to gate reads
         * against and is trusted-only in effect (`review` is not on the
         * untrusted-config allowlist).
         */
        repoTools: boolean;
    };
}
export declare const DEFAULT_REQUEST_TIMEOUT_MS = 120000;
export declare const MAX_REQUEST_TIMEOUT_MS = 900000;
export declare const DEFAULT_BATCH_MODEL = "deepseek/deepseek-v4.1-flash:batch";
/** Batch slug for a review: explicit `batchModel`, else `<model>:batch` if known to exist, else the default. */
export declare function resolveBatchModel(reviewModel: string, batchModel: string | undefined): string;
/** Validates a per-request timeout; returns an error message or undefined when valid. */
export declare function checkRequestTimeoutMs(v: unknown): string | undefined;
export type ConfigInput = Partial<Omit<Config, 'provider' | 'sandbox' | 'review' | 'explore' | 'app' | 'cliReview'>> & {
    provider?: Partial<ProviderRules>;
    cliReview?: Partial<CliReviewConfig>;
    sandbox?: Partial<Sandbox>;
    review?: Partial<Omit<Config['review'], 'generateTests'>> & {
        generateTests?: Partial<Config['review']['generateTests']>;
    };
    explore?: Partial<Explore>;
    app?: Partial<AppLane>;
};
export declare const DEFAULT_RECORD_STEP_CAP = 40;
/** Built-in per-run spend cap (USD) when nothing else is configured. */
export declare const DEFAULT_BUDGET_USD = 1;
/** Logged by every paid command when the cap was explicitly disabled. */
export declare const UNCAPPED_WARNING = "warning: spend cap disabled (budgetUsd/ARGUS_BUDGET_USD = 0): this run is UNCAPPED; model spend is unbounded";
/** Default alert share for `budgetCaps` when a period nears its cap. */
export declare const DEFAULT_CAP_ALERT_PCT = 80;
export type BudgetSetting = {
    kind: 'unset';
} | {
    kind: 'invalid';
} | {
    kind: 'unlimited';
} | {
    kind: 'cap';
    usd: number;
};
/** Parse ARGUS_BUDGET_USD / the `budget-usd` action input: `0` = unlimited. */
export declare function parseBudgetSetting(raw: string | undefined): BudgetSetting;
/**
 * Apply an env/action budget setting. Returns the new cap (`undefined` =
 * unlimited) or `'keep'` when the setting is unset/invalid.
 */
export declare function applyBudgetSetting(s: BudgetSetting): number | undefined | 'keep';
export declare const DEFAULT_EXPLORE: Explore;
export declare const DEFAULT_APP: AppLane;
export declare const DEFAULT_SANDBOX: Sandbox;
export declare function defineConfig(input: ConfigInput): ConfigInput;
/** Keep only non-blank string expected-state markers; all-dropped means unconfigured. */
export declare function sanitizeExpectation(input: unknown): AppExpectation | undefined;
/**
 * Which severities fail the review status. `review.severityGate` is the
 * consumer-facing alias over `severity` — 'risk' fails on bug|risk,
 * 'bug' on bugs only; unset → the `severity` list is authoritative.
 */
export declare function resolveBlockSeverities(config: Config): string[];
/**
 * Effective review provider: operator env wins over checkout config.
 * Invalid env values are ignored (and never silently enable CLI mode).
 */
export declare function resolveReviewProvider(env: Record<string, string | undefined>, config: Pick<Config, 'reviewProvider'>): ReviewProvider;
/** Apply operator env overrides for the local CLI provider. */
export declare function applyCliReviewEnv(env: Record<string, string | undefined>, config: Pick<Config, 'cliReview'>): void;
/**
 * Inline-comment cap: `ARGUS_MAX_COMMENTS` (the action's `max-comments`
 * input) wins when it parses as a non-negative integer — it's set by the
 * workflow author, so an untrusted PR config can't reach it (`review`
 * isn't on the untrusted allowlist). Anything else → `review.maxComments`.
 */
export declare function resolveMaxComments(env: Record<string, string | undefined>, config: Config): number;
/**
 * Inline nits: `ARGUS_NITS_INLINE` (the action's `nits-inline` input)
 * wins when it parses as '1'/'true'/'0'/'false' — it's set by the
 * workflow author, so an untrusted PR config can't reach it (`review`
 * isn't on the untrusted allowlist). Anything else → `review.nitsInline`.
 */
export declare function resolveNitsInline(env: Record<string, string | undefined>, config: Config): boolean;
/** Whether docs/deps light routing is enabled (env wins when valid). */
export declare function resolveLightRouting(env: Record<string, string | undefined>, config: Pick<Config, 'review'>): boolean;
/**
 * Validate `review.instructions` entries. Throws naming the entry:
 * a mistyped glob that silently deadens a rule is worse than failing the
 * config load (same contract as `review.requestTimeoutMs`). Shared by the
 * ARGUS_REVIEW_INSTRUCTIONS env path, which catches and warns instead.
 */
export declare function parseInstructions(raw: unknown): {
    glob: string;
    rule: string;
}[];
/**
 * Validate `review.rules` ids against the registry. Unknown ids throw
 * naming the entry: a typo silently deadening a detection rule is worse
 * than failing the config load (same contract as `review.instructions`).
 */
export declare function parseRuleIds(raw: unknown): string[];
export declare function resolveConfig(input?: ConfigInput): Config;
export interface LoadConfigOpts {
    /**
     * Required — there is no default. Every call site must state the
     * checkout's trust so a missed or future caller can't silently execute
     * config code on a hostile tree (see src/trust.ts).
     */
    trust: Trust;
    /** Human-readable note on security-relevant load decisions (e.g. ctx.err). */
    note?: (line: string) => void;
    /** Load TypeScript config without writing any file inside the checkout (doctor). */
    readOnly?: boolean;
}
export declare function loadConfig(cwd: string, opts: LoadConfigOpts): Promise<Config>;
/**
 * Provider slugs the harness recognizes for `provider.only/ignore/order`.
 * Unknown slugs warn but do not fail — OpenRouter's catalog changes
 * faster than this list, so validation is fail-open by design.
 */
export declare const KNOWN_PROVIDER_SLUGS: ReadonlySet<string>;
/** Slugs in the provider rules that are not recognized; callers warn, not fail. */
export declare function unknownProviderSlugs(provider: ProviderRules): string[];
