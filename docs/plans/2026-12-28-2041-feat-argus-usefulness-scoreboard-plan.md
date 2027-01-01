---
title: Argus Usefulness Scoreboard - Plan
type: feat
date: 2026-12-28
topic: argus-usefulness-scoreboard
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-brainstorm
execution: code
---

# Argus Usefulness Scoreboard - Plan

## Goal Capsule

- **Objective:** Name Argus's next build from a repeatable usefulness score over a fixed set of real PRs.
- **Means:** Judge every finding from a fixed-corpus replay with a frontier model, beside the replay's existing recall and silence metrics (Key Decision 1; KTD1, KTD2, KTD3).
- **Product authority:** The Product Contract below; implementation choices belong to the Planning Contract.
- **Execution profile:** Durable software plan (`execution: code`).
- **Stop conditions:** A Product Contract requirement cannot be met without changing the contract, or a required verification gate fails.
- **Open blockers:** None.

---

## Product Contract

### Summary

A repeatable usefulness scoreboard for Argus. Each run replays a fixed corpus of real PRs through the current build, and a configurable frontier judge rules every finding real or false. Labeled and clean PRs supply recall and silence checks, and each run saves one comparable result so a change can be shown to help or hurt.

### Problem Frame

Today the only read on Argus's usefulness is ad hoc. The user pastes a batch of findings into a frontier model and gets a count like "12 findings, 3 are real". That leaves no record, no breakdown of which slice produces false findings, and no way to tell whether a change helped.

Two measurement surfaces already exist. The replay harness scores precision and recall from labels, and silence on clean PRs, but never judges finding quality. The judge-scored quality suite samples findings from its own fixture corpus. Neither answers which fix matters next.

### Key Decisions

- **Judge findings on fixed-corpus replays, not posted review history.** (session-settled: user-directed — chosen over a posted-review audit and in-product adjudication: replays compare identical PRs across changes and reuse the existing harness.) Governs R1, R2.
- **Usefulness means real findings, not false findings a frontier model picks apart.** (session-settled: user-directed — the user's own bar from dialogue.) Governs R2, R3.
- **Precision never stands alone.** (session-settled: user-approved — user confirmed the synthesis pairing judged precision with real findings per PR, labeled recall, and clean silence.) Governs R3, R5.

### Requirements

**Scorecard run**

- R1. One command replays a named corpus through the current Argus build and saves a dated scoreboard result.
- R2. A configurable frontier judge scores every finding on every replay PR as real or false with the existing judge rubric; nothing is sampled.
- R3. The scoreboard reports judged precision overall and by finding attribute (severity, category, path type, judge tag), with total real findings per PR beside the rate.
- R4. Each entry and the aggregate report Argus review spend, judge spend, and cost per real finding.

**Recall and silence**

- R5. The replay harness's existing labeled recall and clean-corpus silence metrics appear in the same result as the judged precision.
- R6. Each result records its basis: corpus names, judge model, rubric version, Argus version, and date.

**Comparison**

- R7. Two saved results compare metric by metric, adding judged precision, real findings per PR, and cost metrics to what the existing compare already covers.
- R8. When two results' basis differs (judge model, rubric version, or corpus), the comparison marks them non-comparable and names the difference instead of printing deltas.

### Acceptance Examples

- AE1.
  - **Covers R2, R3.** A replay PR yields zero findings. Its precision is recorded as no findings, not 0% or 100%; it is excluded from the rate and kept in the PR count behind real findings per PR.
- AE2.
  - **Covers R8.** Two saved results used different judge models. The comparison prints a non-comparable notice naming both models and no deltas.

### Success Criteria

- The first scorecard run gives a real-finding baseline over the existing corpora and names the largest source of false findings.
- A run taken after one change shows a metric delta against a matching-basis baseline.

### Scope Boundaries

- **Deferred for later:** missed-issue scanning on unlabeled PRs; new corpus entries; per-review adjudication inside Argus; stored trend history or a dashboard.
- **Outside this product's identity:** telemetry or any collection from external users' repos; posting comments to GitHub; changing the posted review or the review pipeline.
- **Considered and not built:** caching judge verdicts across runs (a stale verdict would mask judge or build drift); sampled judging (excluded by R2); re-judging an existing run without replaying; concurrent judge calls; a CI workflow for the scoreboard.

### Dependencies / Assumptions

- OpenRouter judge access (`OPENROUTER_API_KEY`) as the existing judge uses; the replay harness already fetches each corpus repo.
- The existing judge rubric applies to replay findings unchanged.
- The five existing corpora are the input: 10 labeled (aacr), 5 clean, and 12 unlabeled real PRs (argus 5, dogfood 6, test-sibling 1). Unlabeled PRs carry no missed-issue check.

### Outstanding Questions

- Resolved by planning: default judge model and real/false cutoff (KTD4, KTD8).
- Resolved by planning: result storage and run naming (KTD5).

### Sources / Research

- `scripts/review-eval.mjs` — replay harness: `run` replays each corpus entry through the built CLI and writes results under `docs/audits/eval/`; `compare` prints per-metric deltas (findings, comments, nit%, gen-path, precision, recall, blocking; no cost or latency). Precision and recall apply only to entries with `labels`; silence metrics only to `clean` entries. No LLM judge.
- `evals/review-quality/judge.mjs` — per-finding LLM judge. Scores 1-5 against the diff with tags such as `real`, `vague`, `already_handled`, `fabricated`. Samples 40 high and 20 low findings on `precisionOnly` items only; judges every finding on ground-truth items. Default judge `google/gemini-2.5-flash-lite`. Aggregates include `mean_finding_score`, `fp_rate`, `severity_accuracy`, `judge_cost_usd`, `judged`, `sampled`.
- `evals/review-quality/JUDGE_RUBRIC.md` — rubric: 5 = real problem with concrete fix down to 1 = false positive.
- `evals/review-quality/run.mjs` — fixture corpus (`evals/review-quality/corpus/`) with planted ground truth; separate from the replay corpora.
- `scripts/eval-corpus.*.json` — aacr 10 labeled; clean 5 clean; argus 5, dogfood 6, test-sibling 1 unlabeled.
- Finding fields available for slicing: file, line, severity, category, message, suggestion, p, evidence (`src/report/html.ts`).
- `docs/audits/eval/<tag>.json` — run files list per-entry `metrics`, `stalled`, `exitCode`, `reportPath`.
- `docs/audits/eval/reports/*.json` — kept reports (full `code-review.json`) carry `findings`, `model`, `visionCostUsd`, `costUnknown`, and `diffRange` (`baseSha`, `headSha`); these are the inputs the scoreboard reads.
- `src/cli/review-shared.ts` — `CodeReviewReport` field definitions for `visionCostUsd`, `costUnknown`, `diffRange`.
- `src/vision/cost.ts` — OpenRouter response `usage.cost` is the billed-cost field the repo already reads.
- OpenRouter model catalog, checked 2026-12-28: `anthropic/claude-opus-5.6` is listed.
- `docs/competitive-review.md` — emission variance confound (same code measured at 3 vs 57 findings); a delta needs runs to agree.
- `STRATEGY.md` — key metric "Review findings posted vs. resolved (signal-to-noise)".
- `README.md` — "no hosted service, no telemetry".
- Issue #247 — prior ad hoc read: "~20-30% of findings are real on kurultai PRs" (4 of 20 on #611).

---

## Planning Contract

Product Contract preservation: requirements and acceptance examples unchanged; the two planning-deferred questions resolved in KTD4, KTD5, KTD8; Scope Boundaries gained one considered-and-not-built bullet.

### Key Technical Decisions

KTD1. **Scoreboard as a `score` subcommand** — `node scripts/review-eval.mjs score --corpus <file> [--tag <tag>] [--judge-model <slug>] [--cache <dir>]` replays through the existing `run` path, then judges, and writes `docs/audits/eval/<tag>.scoreboard.json` beside the run file `docs/audits/eval/<tag>.json`. Rationale: R1 is one command; the replay path already owns worktrees, kept reports, and stall tracking. Rejected: a separate script duplicating replay internals; judging inside `run` (every replay would pay judge spend and need the API key, breaking the weekly dogfood workflow). Covers R1.

KTD2. **One shared judge core** — extract rubric loading, `fileDiff`, the batch prompt, the OpenRouter call, and id-checked retry into `scripts/lib/finding-judge.mjs`; `evals/review-quality/judge.mjs` imports the same module and keeps its sampling, defaults, and output schema. `rubricVersion` is a short sha256 over the shared judge instruction text plus `evals/review-quality/JUDGE_RUBRIC.md`, so editing either makes results non-comparable. Rationale: R2 binds the scoreboard to the existing rubric; a second copy would drift. Rejected: copying the judge prompt; importing `judge.mjs` as a module (it runs its CLI main at import). Covers R2, R6.

KTD3. **Every finding judged, per entry, in batches of five** — model and rules findings both; no sampling. Each finding gets the rubric's 1-5 score and tags from the shared prompt. A batch must return every id (one retry, then the scoreboard run fails). Rationale: R2 forbids sampling; per-entry batches attribute judge spend to the entry (R4). Covers R2, R4.

KTD4. **Real means score of 3 or higher** — cutoff matches `judge.mjs`'s existing boundary (`score >= 3` feeds its real set, `score <= 2` its false-positive rate) and the rubric anchor: 3 is a plausible real issue, 2 is speculative or already handled. Fixed, not a flag; written to basis as `realMinScore: 3` so a later change makes results non-comparable (R8). Resolves the Outstanding Question on the real/false cutoff. Covers R3, R8.

KTD5. **Result file and basis** — one JSON result at `docs/audits/eval/<tag>.scoreboard.json`; the default tag is the replay's own timestamp tag. Basis: `{corpora, entries, judgeModel, rubricVersion, argusVersion, reviewModels, realMinScore, date}`. Recorded for provenance (R6): `corpora` the repo-relative corpus path, `argusVersion` the run's `cli` value (short HEAD sha plus `-dirty`), `reviewModels` the models that produced the judged reports, and `date`. Comparability keys: `judgeModel`, `rubricVersion` (KTD2), `entries` (sorted entry names), and `realMinScore`. Provenance-only fields never make results non-comparable: excluding `argusVersion` lets a run after a code, prompt, or rules change compare against its baseline; excluding `date`, `corpora` path, and `reviewModels` lets a model-change experiment compare. Resolves the Outstanding Question on storage and naming. Covers R6, R8.

KTD6. **Spend accounting** — review spend per entry is the kept report's `visionCostUsd` (null when `costUnknown`); judge spend is the sum of OpenRouter `usage.cost` across that entry's judge batches (null when any response omits it); cost per real finding is `(reviewSpendUsd + judgeSpendUsd) / realFindings`, null when there are no real findings or either spend is unknown. The aggregate flags entries with unknown spend. Covers R4.

KTD7. **Diff comes from the cached corpus repo** — for each ran entry the judge sees the reviewed diff from `git diff <baseSha> <headSha>`, using `report.diffRange` with merge-base of the corpus entry's base and head as fallback, sectioned per file and capped at 12k chars as `judge.mjs` does. A ran entry whose diff cannot be produced aborts the scoreboard run: the rubric judges only against supplied diff, so a missing diff would fabricate speculative verdicts. Covers R2.

KTD8. **Default judge model** — `anthropic/claude-opus-5.6`, confirmed present in the live OpenRouter catalog on 2026-12-28; overridden by `--judge-model`, then `JUDGE_MODEL`. The existing quality judge keeps its `google/gemini-2.5-flash-lite` default. Resolves the Outstanding Question on the default judge model. Covers R2.

KTD9. **One compare for both result formats** — `compare` accepts legacy run files and scoreboard results. Judged columns (Δjudged precision, Δreal findings, Δreview spend, Δjudge spend, Δcost per real finding) appear only when both files carry judged entries; when exactly one file carries a basis, or both carry bases whose comparability keys differ, compare prints a notice naming each differing key with both values and prints no deltas. Legacy run pairs keep today's output. Rationale: R7 asks for one metric-by-metric comparison; R8 requires the refusal to be explicit. Covers R7, R8.

### Assumptions

Unconfirmed bets from scoping, kept labeled:

- The five existing corpora in `scripts/eval-corpus.*.json` are the fixed input; no entries are added.
- `dist/cli.js` is built from the current tree before a score run, as `run` already requires; a missing build errors out.
- The corpus repo cache from the replay is readable at judging time; the same `--cache` value is used for replay and diff.
- `OPENROUTER_API_KEY` is available when the command runs. It was unset in the planning shell, so the live smoke run may need the owner's environment.
- Judged finding records are stored inline in the scoreboard JSON; no separate per-finding file.
- No CI workflow changes.

### High-Level Technical Design

Score command data flow:

```mermaid
flowchart TB
  A["score --corpus <file>"] --> B[replay corpus via run]
  B --> C{entry health}
  C -->|stalled or skipped| D[record entry, excluded from judged pools]
  C -->|ran| E[read kept report]
  E --> F{findings}
  F -->|zero| G[record zero-finding entry]
  F -->|one or more| H[build per-file diff from cached repo]
  H --> I[judge batches of 5 with shared core]
  I --> J[entry record: judged, real, spend, finding records]
  G --> K[aggregate and basis]
  J --> K
  D --> K
  K --> L[write scoreboard JSON]
```

Compare decision:

```mermaid
flowchart TB
  A[compare two result files] --> B{basis state}
  B -->|neither carries a basis| F[legacy columns only]
  B -->|exactly one carries a basis| N[print non-comparable notice, no deltas]
  B -->|both carry bases| C{comparability keys match}
  C -->|no| N
  C -->|yes| D{both carry judged entries}
  D -->|yes| E[legacy columns plus judged and cost deltas, then aggregate block]
  D -->|no| F
```

Entry record fields: entry name, health class, copied run metrics, judged findings count, real findings count, judged precision, review spend, judge spend, cost per real finding, and the judged finding records. Aggregate fields: overall judged precision; severity, category, path type, and judge tag buckets; real findings per PR; spends; cost per real finding; ran, stalled, skipped, and zero-finding counts.

### Risks

- Diff truncation at 12k chars per file is inherited from `judge.mjs`; a finding in a very large file may be judged without full context. Named, not changed.
- Review findings are stochastic across runs (`docs/competitive-review.md`); one delta can be noise. The scoreboard makes deltas visible, not statistically significant.
- The default judge is a paid frontier model; judge spend is reported per entry so the cost of a run is visible after the fact.
- The live smoke needs `OPENROUTER_API_KEY`, unset in the planning shell; if it is still absent during implementation, record the smoke as not run with that reason.

---

## Implementation Units

### U1. Shared finding-judge core

- **Goal:** Move the judge mechanics into one reusable module so the scoreboard and the quality eval judge with the same rubric, prompt, and retry rules.
- **Requirements:** R2, R6.
- **Dependencies:** None.
- **Files:** `scripts/lib/finding-judge.mjs` (new), `evals/review-quality/judge.mjs` (modified), `tests/unit/finding-judge.test.ts` (new).
- **Approach:**
  - Extract rubric read, `fileDiff`, batch prompt building, the OpenRouter chat call, and `judgeBatchChecked` into `scripts/lib/finding-judge.mjs`. Keep endpoint, temperature 0, JSON-object response mode, and prompt text unchanged.
  - Export `loadRubric`, `rubricVersion` (short sha256 over the shared judge instruction text plus rubric text), `fileDiff`, and the batch judge returning per-finding `{id, score, tags, reason}` plus `usage: {promptTokens, completionTokens, costUsd}`; `costUsd` reads OpenRouter `usage.cost` and is null when absent.
  - `judge.mjs` keeps its sampling, `SEED`, model default, aggregate fields, and token-price cost estimate; only its internals switch to imports.
- **Patterns to follow:** Existing `evals/review-quality/judge.mjs` behavior; OpenRouter billed cost fields as in `src/vision/cost.ts`; unit tests importing repo scripts as in `tests/unit/review-eval.test.ts`.
- **Test scenarios:**
  - `fileDiff` selects the matching `diff --git` section for a path; falls back to the existing loose match; returns the placeholder when absent.
  - `rubricVersion` is equal for equal prompt and rubric text, differs when either changes, and uses the documented short hash format.
  - The batch judge returns one verdict per requested id; retries once when an id is missing and succeeds on the second response; throws after a second incomplete response; drops unknown ids and reports the count.
  - An HTTP error or non-JSON response throws.
  - Usage cost is `usage.cost` when present and null when omitted.
- **Verification:** `tests/unit/finding-judge.test.ts` passes; `judge.mjs` aggregate fields are unchanged.

### U2. Scoreboard scoring and basis (pure module)

- **Goal:** Compute entry records, aggregate score, and comparability from judged data without I/O.
- **Requirements:** R3, R4, R5, R6, R8; covers AE1.
- **Dependencies:** U1 (verdict shape).
- **Files:** `scripts/lib/usefulness-scoreboard.mjs` (new), `tests/unit/usefulness-scoreboard.test.ts` (new).
- **Approach:**
  - Entry record builder takes one ran entry's copied run metrics, kept-report fields, and judged finding records; returns judged findings count, real count, judged precision (real/judged, null when no findings), review spend, judge spend, cost per real finding, and the judged finding records (file, line, severity, category, path type, score, tags, real flag, reason).
  - Zero-finding ran entries get null precision (recorded as no findings), stay out of the precision denominator, and count in the PR denominator behind real findings per PR; stalled and skipped entries are recorded but excluded from every judged pool and that denominator. (AE1)
  - Aggregate: overall judged precision; breakdowns by severity, category, path type, and judge tag (a multi-tag finding counts in each tag bucket), each bucket `{judged, real, precision}`; real findings per PR; review and judge spend with unknown-spend count; cost per real finding.
  - Basis builder plus `basisMismatches(a, b)` comparing the comparability keys `judgeModel`, `rubricVersion`, `entries`, and `realMinScore`, returning `{key, a, b}` entries in fixed order; provenance-only fields (`date`, `argusVersion`, `corpora`, `reviewModels`) never produce a mismatch.
- **Patterns to follow:** `metricsFromReport` in `scripts/review-eval.mjs` as a pure, unit-tested shape.
- **Test scenarios:**
  - Zero-finding entry yields null precision and zero judged; aggregate precision ignores it while real findings per PR divides by all ran entries (AE1).
  - Score 3 counts real and score 2 counts false; `realMinScore` lands in the basis.
  - Findings across severities, categories, path types, and tags produce correct per-bucket judged, real, and precision; a two-tag finding appears in both tag buckets.
  - Review spend from the report, judge spend summed from batches, cost per real finding computed; null when real findings are zero; null when review `costUnknown`; unknown judge cost nulls cost per real finding and raises the unknown-spend count.
  - Stalled and skipped entries excluded from judged pools, precision, and the per-PR denominator; counts still report them.
  - `basisMismatches` reports judge model, rubric version, entry list, and cutoff changes with both values; a date-only or Argus-version-only difference reports no mismatch, and corpus path or review-model differences alone report no mismatch.
  - Review models list is sorted and unique from the judged reports.
- **Verification:** `tests/unit/usefulness-scoreboard.test.ts` passes.

### U3. `score` command: replay, judge, write result

- **Goal:** One command replays a named corpus, judges every finding, and saves the dated scoreboard result.
- **Requirements:** R1, R2, R4, R5, R6; covers AE1 end to end.
- **Dependencies:** U1 (judge core), U2 (records, aggregate, basis).
- **Files:** `scripts/review-eval.mjs` (modified), `tests/unit/review-eval.test.ts` (modified).
- **Approach:**
  - Make `run` return its summary (`tag`, `cli`, results) to callers without changing its JSON output, console table, or exit codes.
  - Add `score` to the command dispatch and usage line. `score` checks `OPENROUTER_API_KEY` before replaying (exit 2 with a clear message), resolves the judge model (`--judge-model`, then `JUDGE_MODEL`, then `anthropic/claude-opus-5.6`), calls `run`, then judges.
  - Per ran entry: read its kept report and corpus entry, build the reviewed diff from the cached repo via `report.diffRange` (fallback merge-base), section it per file, judge every finding in batches of five with path type attached, and sum judge spend. Replay results drive health and metrics.
  - Build entry records and aggregate with the U2 module, build the basis, then write `docs/audits/eval/<tag>.scoreboard.json` as `{schemaVersion: 1, kind: 'usefulness-scoreboard', tag, basis, entries, aggregate}` only after every entry succeeds; print a per-entry table plus aggregate lines.
  - Any judge or diff failure for a ran entry exits non-zero and writes no scoreboard file; replay outputs already on disk remain.
  - Keep the per-entry orchestration (given run results, loaded report/corpus data, and a judge function) as an exported helper so tests inject a fake judge.
  - Update the script header comment to document `score` and its environment requirements.
- **Patterns to follow:** Existing `run`'s `resolveRepo`, `mergeBase`, `health`, and `printTable`; `judge.mjs` OpenRouter call shape.
- **Test scenarios:**
  - Orchestration over a fixture result set (one ran entry with findings, one stalled, one ran zero-finding): the judge receives every finding of ran entries only; the result file has schemaVersion, kind, tag, basis, entries, aggregate; the stalled entry is excluded; the zero-finding entry is recorded per AE1.
  - Judge throwing on a batch exits non-zero and leaves no scoreboard file.
  - Missing `OPENROUTER_API_KEY` exits 2 before any replay work.
  - The run summary's tag names the scoreboard file when `--tag` is omitted; an explicit tag is used as given.
  - Diff helper against a temp git repo returns the base..head diff and falls back to merge-base when `diffRange` is absent.
- **Execution note:** Cover the orchestration helper and diff helper test-first, then wire the CLI subcommand.
- **Verification:** Extended unit tests pass; live smoke per Verification Contract when the key is available.

### U4. Compare extension with basis check

- **Goal:** Compare any two saved results metric by metric, refusing deltas when bases differ.
- **Requirements:** R7, R8; covers AE2.
- **Dependencies:** U3 (scoreboard result shape).
- **Files:** `scripts/review-eval.mjs` (modified), `tests/unit/review-eval.test.ts` (modified).
- **Approach:**
  - Extract compare's computation and line formatting into exported pure helpers returning output lines; the CLI prints them.
  - Scoreboard pair with matching basis: existing per-entry columns plus Δjudged precision, Δreal findings, Δreview spend, Δjudge spend, Δcost per real finding, then an aggregate block (judged precision, real findings per PR, review spend, judge spend, cost per real finding, ran and stalled counts).
  - Basis check first: when exactly one file carries a basis, or `basisMismatches` returns any entry, print one `not comparable: <key> differs (a=<value>, b=<value>)` line per difference (or name the file lacking a basis) and print no deltas.
  - Legacy run pairs keep today's output; scoreboard against legacy run is non-comparable.
- **Patterns to follow:** Existing `compare` output format and "new entry" handling.
- **Test scenarios:**
  - Two scoreboard results with the same basis differ in judged precision, real findings, and spends: entry deltas and aggregate deltas show correct signs and values.
  - Different judge models (AE2): notice names both models; output has no delta values.
  - Different rubric version, entry list, and cutoff each produce a notice line naming the key and both values.
  - Date-only, Argus-version-only, corpus-path-only, and review-model-only differences compare normally.
  - Legacy run pair produces the existing column set; scoreboard against legacy run prints the non-comparable notice.
- **Execution note:** Write the notice-first tests before the delta columns; they pin the refusal behavior.
- **Verification:** Extended unit tests pass.

---

## Verification Contract

| Check | Command | Applies to | Done signal |
|---|---|---|---|
| Typecheck | `npm run typecheck` | All units | Exit 0 |
| Lint | `npm run lint` | All units | Exit 0 |
| Unit tests | `npm test` | U1 to U4 | Exit 0; includes `tests/unit/finding-judge.test.ts`, `tests/unit/usefulness-scoreboard.test.ts`, extended `tests/unit/review-eval.test.ts` |
| Build | `npm run build` | Live smokes | `dist/cli.js` current |
| Live score smoke | `node scripts/review-eval.mjs score --corpus scripts/eval-corpus.test-sibling.json --tag usefulness-smoke` | R1 to R6 | With `OPENROUTER_API_KEY`: writes scoreboard JSON and prints the table; spends review and judge credit |
| Live compare smoke | `node scripts/review-eval.mjs compare docs/audits/eval/usefulness-smoke.scoreboard.json docs/audits/eval/usefulness-smoke.scoreboard.json` and `node scripts/review-eval.mjs compare docs/audits/eval/aacr-baseline.json docs/audits/eval/usefulness-smoke.scoreboard.json` | R7, R8 | Self-pair prints judged and cost columns with zero deltas; legacy-vs-scoreboard prints the non-comparable notice. No extra judge spend. |

Unit tests run with no network: judge calls are injected. Live smokes are separate gates; when `OPENROUTER_API_KEY` is unavailable, record them not run with the missing key as the reason.

---

## Definition of Done

- U1 to U4 complete; each unit's listed tests exist and pass; `npm run typecheck`, `npm run lint`, and `npm test` exit 0.
- Trace: R1 (U3), R2 (U1, U3), R3 (U2), R4 (U2, U3), R5 (U2, U3), R6 (U1, U2, U3), R7 (U4), R8 (U2, U4); AE1 asserted in U2 and U3 tests, AE2 in U4 tests.
- Live smoke result recorded with its tag, or recorded not run because `OPENROUTER_API_KEY` was unset.
- No new dependencies, no secrets in changes, no workflow or review-pipeline edits, no telemetry, no GitHub posting.
- Cleanup: scratch fixtures and temp repos removed; no dead helper or unused export left behind; `docs/audits/eval/` gains only files the deliberate live smoke produced.
