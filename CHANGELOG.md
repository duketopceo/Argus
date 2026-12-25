# Changelog

All notable changes to argus-reviewer are documented here. The project is
pre-1.0; breaking changes may ship without a major bump until `1.0.0`.

## [Unreleased]

## [0.6.0] — 2026-12-25

First npm release under AGPL-3.0. It replaces 0.5.0, whose `init` writes a
workflow that cannot start. Read "Changed" before you upgrade. Version 0.5.1 was
prepared but never published.

### Added
- **Guided setup** — in a terminal, `init` and `init --pr` check your OpenRouter
  key and models, can create a key with a $5 limit and a 30-day expiry, ask
  before saving the repository secret, and run a billed first review. In CI or
  a pipe they still only write files. `argus-reviewer doctor` diagnoses a setup
  without changing anything (#241).
- **Review health status** — `argus-reviewer/health` says whether Argus reviewed
  this commit, separately from what it found. A missing key, a timeout or a
  moved head is a failure, never a silent pass. `enabled: 'false'` turns
  the reviewer off on purpose and reports that as skipped. Workflows written by
  `init` pin an earlier action, so they get this once the pin moves (#236).
- **`init` splash** — after `argus-reviewer init` writes a new config and prints the
  checklist, a full-screen animated eye plays for three seconds, and small eyes
  wake for each environment check that passed. Any key skips it. It never plays in CI, a pipe, `--json`, without
  color, or in a terminal that is under 60x20 or has fewer than 256 colors;
  `--no-splash`, `ARGUS_NO_SPLASH=1` and `ARGUS_NO_SPINNER=1` turn it off. The
  checklist and files are unchanged. Only cells that change are sent, so it
  stays smooth over SSH. The whole picture, its motion and
  its 256-color form are written in Blood and embedded as an import-free
  WebAssembly module.
- **Review policy in the repository** — a `REVIEW.md` in the root sets review
  profiles, per-path rules and a rubric. Argus reads it only from the base
  commit, so a pull request cannot loosen its own rules. The report records a
  hash of the policy, and `argus-reviewer protocol show` prints it. Workflows
  written by `init` pin an earlier action that ignores `REVIEW.md`, so they get
  this once the pin moves (#238).
- **Language review packs** — each review prompt gets extra rules for the
  languages in the diff. On by default; `review.langPacks: false` or
  `ARGUS_REVIEW_LANG_PACKS=0` turns them off (#204).
- **Daily and monthly spend caps** — `budgetCaps` limits spend across all
  repositories that share a host, using a shared spend journal (#201).
- **Repository lookups during review** — opt-in `review.repoTools` lets the
  review model read files and search the index (#203).
- **GitHub Enterprise Server** — API calls, links and git access use the host
  the runner reports, or `ARGUS_GITHUB_*` outside a runner (#202).
- **Plan/spec-doc severity cap** — findings anchored in a plan, spec, RFC,
  ADR, brainstorm or design document (markdown under `plans/`, `specs/`,
  `rfcs/`, `adrs/`, `brainstorms/`, `proposals/`, or named `*-plan.md`,
  `*-spec.md`, `*-rfc.md`, `*-design.md`) are capped at `nit` unless they
  carry reproduced evidence or cite a non-doc file from the diff, mirroring
  the test-file cap. Plans describe intended state, so "R6 contradicts R4"
  style findings no longer gate the commit status. Ordinary docs (README,
  CHANGELOG, quickstart) are unaffected. The report gains `planDocCapped`,
  shown in the sticky Diagnostics fold, and the review prompt tells the
  model to flag only contradictions that would mislead an implementer.
- **`test-sibling` rules-lane signal** — when a diff's own files prove
  colocated test pairing (a source file whose stem-matched test also
  changed), the rule emits one file-level `nit` naming the highest-churn
  source whose test sibling stayed untouched. The in-diff witness keeps
  it silent on mirror-tree layouts and diffs with no paired change; it is
  disjoint from `missing-test`, which still covers the zero-test diff.
  Eval-gated before registration: one real firing (ollama#8938, legitimate
  gap), zero false-positive findings across the corpus.
- **Walkthrough line in the sticky head** — the chunk review call already
  returned a `summary`; single-chunk reviews parsed and discarded it.
  When the adoption guards pass (verdict match, non-empty model text,
  every finding the prose described survives post-capture filtering, no
  pending budget stop) the report gains `walkthrough` and the sticky
  renders it as a sanitized line above the findings counts — zero added
  model calls or spend. `parseCodeReview` now returns `summary?: string`
  so an absent field is distinguishable from its display fallbacks, and
  the Findings fold's summary lead is sanitized like other model text.
- **Deterministic file bundling** — `planChunks` now packs a source file
  with its test/spec/stories/`__tests__`/`__snapshots__`/generated
  siblings as one bundle, so a finding on `foo.ts` reviews in the same
  chunk as `foo.test.ts`. Bundles larger than the chunk target still pack
  per-unit, preserving hunk-level splits for oversized files.
- **Opt-in grounding reflection** — `review.reflection` (default off) /
  `ARGUS_REVIEW_REFLECTION=1` re-reads each model finding against its
  file's patch through the confidence model and drops ungrounded ones.
  Runs before adjudication, never touches rules-lane findings, degrades
  open on failure, and records a per-finding audit on the report.
  Measured inert on the current corpus — kept opt-in pending evidence.
- **Confidence floor on blocking severities** — `review.confidenceFloor`
  (default `0.7`, matching the existing REQUEST_CHANGES true-positive gate).
  A bug/risk the confidence model scores below the floor still posts with
  its `p` shown but no longer drives `verdict` or the commit-status gate;
  reproduced evidence and unadjudicated findings always gate. Sweep on the
  AACR corpus: blocking precision 0.86 → 1.00 at floor 0.5–0.7. Set `0` to
  restore the pre-floor behavior.
- **Repo-index staleness in the sticky Diagnostics fold** — a `Repo index
  stale: N of M` line when indexed entries no longer match the checkout
  (#181).

### Fixed
- **New installs** — `init` pins an action commit that can install its own CLI.
  Workflows written by npm 0.5.0 and earlier fail at "Prepare pinned Argus
  runtime"; `docs/onboarding.md` has the one-line repair.
- Container jobs whose user does not own the checkout can read its commit, so
  the review is tied to the right head (#211).
- Review prompt suppresses meta-diff cross-reference hallucinations (#184).
- Action bootstraps the pinned ref with `npm ci --omit=dev`; `prepare`/`tsc`
  had broken installs (#179).

### Eval
- Clean-PR silence metric and large-diff clean corpus rows (#180).

### Changed
- **Existing `REVIEW.md` files** — Argus now parses a `REVIEW.md` in the root. If
  yours is ordinary prose or was written for another tool, the review stops with
  `CONFIG_INVALID` before any model call. Rename the file, or put the text
  under a `## Rubric` heading, change its other `##` headings to `###`, and keep
  it under 20,000 characters. Merge that fix into the base branch first; open
  pull requests may then need to merge or rebase to pick it up (#238).
- **`verify` exit code** — a review that did not run now counts as failed, even
  when the flow or app lane passes. This includes a pull request where every
  changed file matches `review.exclude`, such as a lockfile-only change (#236).
- **Playwright** — 1.63.0 to 1.66.1. If you use the flow or app lane, run
  `npx playwright install chromium` after upgrading (#231).
- **License** — changed from MIT to AGPL-3.0-only. Releases up to and including
  v0.5.0 remain available under MIT.
- **README** — starts with a one-command install. Reference detail moved to
  `docs/quickstart.md`.
- **Report and dashboard header** — show the still 24 px mark.

## [0.5.0] — 2026-10-07

Review polish at scale plus the execution-moat lanes. Nits fold into the
sticky comment instead of spamming threads, deterministic rules catch
dependency and test-coverage events without spending model tokens, and a
replayable eval corpus (AACR-Bench + dogfood) measures precision before
prompt or pipeline changes land.

### Added
- **Nit consolidation** — `review.nitsInline` (default `false`) keeps nit
  findings out of inline threads and renders them as one capped fold in
  the sticky comment. `nits-inline` action input / `ARGUS_NITS_INLINE`
  overrides it on untrusted lanes (#174).
- **Deterministic rules lane** — `runRules` registry + `review.rules`
  with `dep-diff` (new dependency/version changes) and `missing-test`
  (source-only diffs) rules; secrets and rules findings share one
  auditable assembly (#152, #174).
- **`argus-reviewer scan <path>`** — audit mode over a repo or subtree
  (#150, #173).
- **Eval harness** — `scripts/review-eval.mjs` replays a corpus of
  base/head pairs through the real code-review path and reports findings,
  nit share, labeled precision/recall, and stalled/skipped entries;
  `scripts/aacr-corpus.mjs` builds the corpus from AACR-Bench and resolves
  live PR heads via the GitHub API (#174).
- **Generated spec lane** — `--generate-tests` / `@argus generate` turn a
  PR diff into authored probes (#161).
- **Incremental review** — verified `lastReviewedSha` baseline so
  follow-up pushes review only the delta (#165).
- **`@argus fix`** — applies posted suggestions as a commit PR (#148, #166).
- **`review.instructions[]`** — per-glob reviewer rules resolved per chunk
  (#164).
- **`code-review --base <ref>`** — local merge-base..worktree review
  (#151, #163).
- **`--keep-alive`** — holds a failed run's target up for local
  inspection (#162).
- **Heal write-back** — sanitized relocation PRs for committed flow
  recordings (#160).
- Weekly dogfood corpus workflow replays six public repos through the
  eval harness (#174).

### Changed
- The action bundle now delegates to `src/` renderers through
  `action/parity.cjs` — comment rendering has one implementation and a
  contract test keeps it honest (#174).

### Fixed
- Model-controlled sticky-comment text is sanitized — markdown links,
  `@mentions`, fence runs, and closing tags can't escape the fold (#174).
- Eval children run with `ARGUS_UNTRUSTED=1` so a fetched checkout's
  config never executes beside ambient credentials; corpus refs require
  exact 40-hex SHAs and reject leading `-` (CWE-88) (#174).
- `dep-diff` no longer leaks dependency-block state across hunks and
  ignores runtime/engine keys (`node`, `npm`, `pnpm`, `yarn`, `bun`,
  `deno`) (#174).
- Probe `SECRET_ENV_RE` covers `AUTH*`/`PASSWD` env reads (#174).
- Dogfood review scope excludes captured eval artifacts — snapshot JSON
  embedding third-party diffs was being flagged as our code (#174).

## [0.4.2] — 2026-10-04

Onboarding and reviewer throughput. `init --pr` opens a ready-to-merge
onboarding PR on your repo, large diffs review in chunks, and a default
spend cap makes runaway cost opt-in rather than default.

### Added
- **`argus-reviewer init --pr`** — scaffolds the workflow on a branch and
  opens an onboarding PR with the secrets checklist, what-is-sent statement,
  and how to stop (#125, App plan U1–U3). `docs/onboarding.md` covers the
  CLI / App / self-hosted-App paths (#126).
- **Chunked review and OpenRouter batch mode** — large diffs review in
  chunks; the batch lane uses a separate model and a configurable request
  timeout (#121, #124).
- **GitHub App webhook worker** (`app/worker/`) — signature verification,
  replay guard, single-repo installation token, and an onboarding PR opened
  on installation events; self-host deploy guide and manifest registration
  (#131, #134, #135).
- **Default budget cap** — $1 per-run spend cap; explicit `0` means
  unlimited (#127).
- Reviewer bake-off eval harness and report under `evals/reviewer-bakeoff/`
  (#123).

### Fixed
- `action.yml` parse failure since v0.4.0 — descriptions containing `': '`
  are now quoted (#133).
- Test temp files are isolated in a per-run TMPDIR removed at teardown;
  cleanup binds to the creating test, and the leak check spawns vitest's
  JS entry so it also works on Windows (#136).

### Docs
- The OCR static-lane plan recorded its dry run: the kill criterion tripped
  (the tool hung on a one-file scan) — **do not integrate** (#137).

## [0.4.1] — 2026-10-04

### Fixed
- The `init` scaffold's `duketopceo/Argus/action@` pin now references the
  v0.4.0 release commit as a full 40-char SHA, so newly scaffolded
  workflows run the action that includes the v0.4.0 finding-quality
  filters — not the pre-release pin the 0.4.0 tarball shipped with.
- Internal rename `TestDriverApi` → `UiDriverApi` (no behavior change).

## Notes recorded between 0.4.1 and 0.4.2

These entries were written under a second `[Unreleased]` heading that was
never renamed at release time. All of them are included in the `v0.5.0`
tag; they were not split per release.

### Changed
- **Every run is capped at $1 by default.** `budgetUsd` now resolves to `1`
  (USD per run) instead of unset, and `codeReviewBudgetUsd` follows it unless
  set. Before, a repo without the init scaffold ran uncapped. The cap covers
  realtime review chunks, synthesis, the flow (vision) lane, explore, the app
  lane, and triage/secrets decisions. Raise it with `budgetUsd: 5` in config,
  `ARGUS_BUDGET_USD=5`, or the action input `budget-usd: 5`. Disable it
  explicitly with `0` (`budgetUsd: 0`, `ARGUS_BUDGET_USD=0`, `budget-usd: 0`);
  uncapped runs log `warning: spend cap disabled ... UNCAPPED`. Invalid or
  negative values keep the $1 cap. Untrusted PR config cannot change the cap.
  Batch review (`review.mode: batch`) now sizes the batch against the
  remaining budget before submitting: a conservative token-based estimate
  trims the batch to the chunks that fit, and the rest run realtime with the
  per-chunk gate (a batch cannot be stopped once submitted). The run summary
  line now reads `total $X of $Y budget`.
- **Default review models changed** (from the reviewer model bake-off, #123).
  Realtime `code_model` is now `deepseek/deepseek-v4-flash` (was
  `deepseek/deepseek-v4.1-flash`): about $0.0001 per demo review, recall 1.00
  and precision 0.93 there, but noisier on real code (about 27% of findings
  judged valid), so the validate step and severity gating stay on. Batch mode
  now uses `deepseek/deepseek-v4.1-flash:batch` (62% judged valid). If you rely
  on the default model, pin the old one with `code_model:
  'deepseek/deepseek-v4.1-flash'` (or `ARGUS_CODE_MODEL`) and set
  `review.requestTimeoutMs: 600000`, since it exceeds the 120 s default
  timeout in realtime. Batch is recommended for large PRs.

### Added
- `review.requestTimeoutMs` / `ARGUS_REQUEST_TIMEOUT_MS`: per-request OpenRouter
  timeout (integer ms, 1 to 900000, default 120000). Invalid values are a
  usage error.
- `review.batchModel` / `--batch-model` / `ARGUS_BATCH_MODEL`: separate model
  for batch mode. Unset, it derives `<code_model>:batch` for models known to
  have a batch endpoint, else `deepseek/deepseek-v4.1-flash:batch`.
- Chunked review for large PRs: files are grouped by directory, oversized
  files split at hunk boundaries, the run stops before a chunk the budget
  cannot cover, and the summary says how many chunks and files were reviewed.
- `review.mode: 'batch'` (also `--mode batch`, `ARGUS_REVIEW_MODE`): review
  through OpenRouter's async Batch API with automatic realtime fallback.
- `code-review --base <ref>` reviews a local merge-base→worktree diff with
  no PR and no posting; the report names the reviewed range and head binding
  is marked `local`. `config.diffBase`/`ARGUS_DIFF_BASE` supply the default
  only when no PR context exists (#151, #163).
- Incremental review on `pull_request` and `@argus review` re-runs: only
  commits since the last *verified* reviewed head are re-diffed. The sticky
  comment carries an `argus:last-reviewed-sha` marker; a stored SHA counts
  only when the compare API proves it an ancestor of the current head and
  the repo's own `argus-reviewer` commit status exists there — forged,
  equal, unreachable or truncated baselines fall back to the full diff.
  `@argus review full` / `--full` / `ARGUS_REVIEW_FULL=1` forces a full
  re-review (#147, #165).
- `@argus fix` opens a PR applying every posted, still-valid inline
  suggestion: comments are re-read from the API, bound to the current head
  commit and Argus's own author login, re-validated against the live diff,
  and committed to `argus/fix-<pr>-<head8>` onto the PR's head branch. The
  head is re-verified before the PR opens; rotated anchors and oversized
  spans are skipped and named. Fork PRs are refused (#148, #166).
- `review.instructions[]` per-glob rules injected into the chunks that carry
  matching files, plus `ARGUS_REVIEW_INSTRUCTIONS` (JSON) and the
  `review-instructions` action input for lanes where PR config never runs
  (#149, #164).
- `run --keep-alive [--keep-alive-ttl <sec>]` and `verify --keep-alive`
  hold a failed lane's argus-booted target for a bounded window so it can be
  inspected in a headed browser; interactive terminals only, CI prints a
  skip line (#146, #162).
- `--generate-tests` / `@argus generate` authors spec coverage from the PR
  diff into a reviewable PR on `argus/generated-tests-<head8>`; on the
  pull_request lane specs are sandbox-validated green first, on the mention
  lane they ship marked unvalidated (#146, #161).
- Flow heal write-back: `flow.healWriteback: 'pr'` / the `heal-writeback`
  action input proposes each model-relocated step back to the repo on
  `argus/flow-heals-<sha7>` — relocation fields only; a heal that rewrote
  the instruction, action kind, text, keys or timing is suppressed (#144, #160).

## [0.4.0] - 2026-10-03

A redesign and a quieter reviewer. Argus now looks and reads the same
everywhere, and review comments carry fewer false alarms.

### Changed
- **One visual language everywhere.** The PR comment, inline review
  comments, commit status, CLI output, terminal UI, desk app and the
  offline `report.html` share one emoji-free design: the same words, the
  same severity labels, the same layout. Evidence reports open offline
  with no network requests.
- **Readable errors.** CLI failures are classified with a stable code, a
  plain summary and a fix line saying what to run next. With `--json`, the
  error is printed as one JSON object on stdout (it used to go to stderr),
  so a pipe captures it.
- **Quieter reviewer.** Files that are generated or fixtures are skipped by
  default (`review.exclude` changes the list), findings that point outside
  the diff are dropped, and findings
  in test files are capped so they cannot crowd out real issues.
- **Spend confirmations.** Paid eval runs show the estimated cost and ask
  before spending anything, in the CLI and in the terminal UI.
- Inline review comments use a new format. Comments posted by older
  versions are still recognised, so upgrading does not repost them.

### Added
- Brand assets: logo, mark and social images, with a reproducible
  `npm run brand` build.
- A new README with a hero image and demo recordings.
- A launch film, "The witness", under `launch/` in the repository. It is
  not part of the npm package.
- `docs/github-app.md` + a commented opt-in block in the `init` scaffold:
  create and install your own GitHub App so Argus can submit APPROVE /
  REQUEST_CHANGES — token minted per run via
  `actions/create-github-app-token`, no webhook, no hosted service. The
  scaffolded action pin now tracks the latest release.

### Notes
- The desk app and the terminal UI remain contributor tools in the
  repository. They are not shipped in the npm package.

## [0.3.1] — 2026-10-01

### Added
- `ARGUS_CODE_MODEL` env override for the review model (#96).

## [0.3.0] — 2026-09-30

### Added
- **CodeRabbit-style review surface** (#92): inline suggestions with
  `suggestion` blocks and a gated `REQUEST_CHANGES` verdict.
- **Formal GitHub review lane** (#91): Argus can submit an APPROVE /
  REQUEST_CHANGES review so its verdict satisfies
  `require_approving_reviews` (see `docs/approval-token.md`).
- **Head-bound four-lane verification** (#88): review, flow, app, and a0
  lanes all bind their verdict to the PR head SHA.
- `code-review --fixture <dir>` offline review against a local fixture.

### Fixed
- Budget float drift tripping the USD cap (#89).
- `cacheDir` default — `record` persisted nothing and wrote empty test
  files (#85).
- CI: `ARGUS_TRUSTED` scoped to non-PR events — the env override beats fork
  detection, so it must not be set on `pull_request` (#83).

### Docs
- README rewritten for clean install + onboarding (#86); AGENTS.md added
  (#90).

## [0.2.0] — 2026-09-21

### Added
- **Confidence model in every lane: triage, adjudication, probe targeting** (#70):
  - PR triage (`triage` report field): confidence-model pre-review signals,
    an area and risk classification that annotates and routes findings but
    never gates the deterministic severity verdict
  - Secrets adjudication (`secretsScan` report field): candidate secrets
    found in the diff are adjudicated by a decision model before surfacing
  - Finding adjudication: typed decision records for model verdicts,
    fail-open on decision-API errors
  - Probe targeting: the confidence model routes probe generation toward
    adjudicated findings
- `code-review --fixture <dir>`: review a local fixture repo
  (`argus-fixture-base` ref as merge base) — enables offline dogfooding
  and demos without a GitHub PR (#70)
- Review-only mode for `run`-less consumers: the action and CLI now
  support review-only invocation (#70)
- Live observability: `live.ndjson` event stream, `scripts/tail-live.mjs`
  watcher, scripted demo via `scripts/demo.mjs` (#70)
- `review` config block for confidence-model lane tuning (#70)

### Security
- **Config-execution trust gate** (#64, fixes #58): executable config
  (`argus-reviewer.config.ts` and variants) only loads when the checkout
  is trusted; untrusted checkouts run with `ARGUS_UNTRUSTED=1` and
  non-executable config only. Previously a hostile PR's config executed
  in the host process beside `OPENROUTER_API_KEY`/`GITHUB_TOKEN`

### Changed
- Open-source readiness: community health files, issue templates,
  Dependabot, CI Node 22/24 matrix (Electron 44 devDep requires ≥22.12)
  (#63)

## [0.1.3] — 2026-09-16

### Added
- **Sandbox probe lane (B.2)**: `code-review` can now generate and execute
  bounded regression probes for `not_exercised` blocking findings. Probes
  run in Docker (non-root, `--network none`, `--read-only`, cap-drop ALL,
  `no-new-privileges`, resource caps, digest-pinnable image) against both
  the PR head and the merge-base; evidence upgrades to `reproduced` only
  when head fails and base passes. Fork PRs require the `argus-probe`
  label bound to the head SHA and always run with `DEFAULT_SANDBOX`
  settings — PR-controlled image/limits/approval config is ignored.
  Opt-in via `sandbox.enabled` + action `sandbox` input (#59)
- Probe-lane results surface in the sticky comment (record count, per-probe
  outcome, skip reason) and the report JSON (#59)
- Probe authoring spend is folded into the shared cost/token ledger (#59)

### Fixed
- Merge-base for base-side probe runs is resolved via the compare API —
  `merge_base_sha` is null on the pulls payload and silently fell back to
  the base-branch tip (#60)
- Generated probe imports are containment-checked from the probe's actual
  write location; `..` escapes and `file:`/`data:` specifiers rejected,
  while legitimate `tests/ → ../src/x` imports still work (#60)
- Probe files are exclusively created (`wx`) — a generated probe can never
  overwrite a consumer's real test file (#60)
- Docker availability smoke check runs the full hardened profile, uses a
  300s timeout covering cold image pulls, and fails closed on spawn
  errors (#60)
- Probe stdout/stderr is control-character-stripped before entering
  comments/reports; node:test output pinned to TAP for stable failure
  classification (#60)

## [0.1.2] — 2026-09-15

### Added
- CI evidence linkage on `code-review` findings — findings carry
  check-run/workflow context where available (Phase B.1, #56)

### Fixed
- `init`-generated workflow now requests `issues: write` — without it the
  sticky comment upsert 403'd on first run (#57)

## [0.1.1] — 2026-09-12

### Fixed
- `.ts` config loading in CommonJS consumer projects: configs are always
  transpiled to ESM (written beside the config so relative imports and
  `node_modules` resolve normally) and `argus-reviewer-e2e` self-imports are
  rewritten to the installed package's real API module (#44)

## [0.1.0] — 2026-09-12

### Added
- Live NDJSON log (`<cacheDir>/live.ndjson`) tailed by the Electron dashboard's
  new Live Log card; `ARGUS_DEBUG` output streams there too (#40)
- Per-run "logs" button in the dashboard streaming `gh run view --log` (#40)
- `npm run app` — Electron dashboard for local observability (#39)
- `npm run watch` — local TUI for PRs, runs, evals, and journals (#38)
- Index-informed code review — context blocks for changed files (#36)
- Grounding → escalation-model fallback for locate (#37)
- Repo index, run journal, and diff-aware cache invalidation
- M3 code review: inline comments, `code_review.budgetUsd`, file chunking,
  severity filter, multi-stage review (#31–#34)

### Changed
- **Rebrand complete**: user-facing `vision-e2e` strings renamed to
  `argus-reviewer` — config default (`argus-reviewer.config.*`), cache dir
  (`.argus-reviewer-cache`), report dir (`argus-reviewer-report`), runner
  labels, DOM overlay ids. `vision-e2e.config.*` still loads as a legacy
  fallback (#8)
- Default review model is `deepseek-v4.1-flash` (#29)

### Fixed
- `liveLog` can no longer hang on Node >= 26 (non-recursive mkdir, atomic
  rotation) and `debug()` can no longer throw on BigInt/cyclic args (#40)
- Action: `cache-dependency-path` + `node-version` inputs — npm cache failed
  for consumers without a root package-lock.json

## [0.0.1] — unreleased baseline

Initial functional build: OpenRouter client with provider routing and a hard
budget cap, Playwright driver with pixel actions, record/replay/heal engine
with screenshot-fingerprint cache, `record`/`run`/`cache` CLI, composite
GitHub Action with sticky PR comment, self-hosted runner registration, and
the `td` test API.
