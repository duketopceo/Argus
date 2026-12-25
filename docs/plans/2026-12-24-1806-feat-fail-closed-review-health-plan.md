---
title: "Fail-Closed Review Health - Plan"
type: feat
date: 2026-12-24
topic: fail-closed-review-health
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-brainstorm
artifact_readiness: implementation-ready
execution: code
---

# Fail-Closed Review Health - Plan

## Goal Capsule

**Objective:** A pull request cannot show a green Argus review when Argus failed to review it, and every green review is tied to the head commit it judged.

**Means:** Publish review health as its own commit status and classify every run as clean, findings, skipped-by-design, or did-not-run.

**Product authority:** ce-brainstorm dialogue on 2026-12-24. This plan covers fail-closed review health only; deferred follow-ons are listed under Scope Boundaries.

**Open blockers:** None.

## Product Contract

### Summary

Argus will report review health separately from review findings. Health turns red whenever the reviewer cannot produce a valid verdict, while intentional no-ops stay green and visibly distinct. A PR with a broken review setup can no longer look like a passing review.

### Problem Frame

A required `argus-reviewer` check can be green when the review never ran. Missing keys, zero applicable lanes, and skipped execution currently map to a neutral conclusion that the commit-status surface can only publish as success. The result is a pass-shaped signal for work that was never reviewed. Operators need review availability to fail loudly and independently of code findings.

### Key Decisions

- K1. **Review health gets its own commit status.** `argus-reviewer/health` reports availability; `argus-reviewer` keeps the findings verdict. (session-settled: user-directed — chosen over one combined context: separate contexts let branch protection require availability independently and keep did-not-run distinct from findings.) Governs R5, R7.
- K2. **Every run resolves to one of four outcomes.** clean, findings, skipped-by-design, or did-not-run. (session-settled: user-directed — chosen over three outcomes with an intentional cause: intentional no-ops need a green health state that still names itself separately.) Governs R1–R4.
- K3. **Intentional no-op is narrow.** Only a disabled action or an empty diff counts as skipped-by-design. (session-settled: user-directed — chosen over including policy exclusions: a green skip should mean nothing needed review, not that review was configured away.) Governs R3, R4.
- K4. **Health measures availability, not code quality.** Clean and findings runs both pass health. (session-settled: user-approved — chosen over folding findings into health: findings already has its own verdict.) Governs R6.
- K5. **Findings status means a review completed.** Only completed reviews receive a findings verdict; no-review outcomes leave that status unset. (session-settled: user-directed for did-not-run — chosen over success with a skipped label: no findings status should claim a verdict. Extending the same rule to skipped-by-design is inferred.) Governs R7.
- K6. **The first slice is minimal.** Preflight, `argus doctor`, branch-protection guidance, log scrubbing, and the deferred follow-ons below wait. (session-settled: user-directed — chosen over expanding the plan: keep fail-closed health focused.)

### Requirements

**Outcome model**

- R1. Every run that reaches the review action resolves to exactly one outcome: clean, findings, skipped-by-design, or did-not-run.
- R2. Clean means a valid review completed against the current head with no blocking findings; findings means the same with one or more blocking findings.
- R3. Skipped-by-design means the action is explicitly disabled or the PR has no reviewable diff.
- R4. Did-not-run covers every other non-verdict case, including missing or invalid key, auth rejection, quota or rate-limit failure, unavailable model, runtime failure, stale or missing report, moved head, policy-excluded lanes, and zero-lane runs.

```mermaid
flowchart TD
  A[Run starts] --> B{Action disabled or no reviewable diff?}
  B -->|yes| S[skipped-by-design]
  B -->|no| C{Valid review against current head?}
  C -->|no| D[did-not-run]
  C -->|clean| CL[clean]
  C -->|blocking findings| F[findings]
  S --> SG[health success · findings unset]
  CL --> CG[health success · findings success]
  F --> FG[health success · findings failure]
  D --> DG[health failure · cause and fix hint · findings unset]
```

**Health and findings statuses**

- R5. Review health publishes as the separate commit status context `argus-reviewer/health` on the head the run judges: the reviewed head for completed reviews, the live PR head for moved-head failures, and the event head only when it still matches the live PR head for skipped-by-design.
- R6. `argus-reviewer/health` posts success only for clean, findings, and skipped-by-design; did-not-run and any unclassified run post failure.
- R7. `argus-reviewer` keeps its current success or failure verdict for completed reviews and is left unset whenever no review completed.

**Cause and visibility**

- R8. Each did-not-run names one typed cause in the health status description, from a closed set: missing key, auth rejected, quota or rate limit, model unavailable, runtime error, stale or missing report, head moved, or no reviewable lanes.
- R9. Each did-not-run includes a one-line fix hint in the health status description where one is known, and its user-facing presentation uses the existing unavailable glyph `◌` so it never reads as clean.

**Head binding**

- R10. Any health success from a completed review is bound to the exact head SHA that produced the review. A skipped-by-design health success requires the live PR head to equal the evaluated event head. A stale report or any moved head is did-not-run and cannot yield health success.

### Key Flows

- F1. Completed review
  - **Trigger:** Review runs against the current head and produces a valid report.
  - **Outcome:** Health posts success on that head; findings status posts the existing verdict.
  - **Covers R2, R5–R7, R10.**
- F2. Failed review
  - **Trigger:** Any did-not-run condition occurs.
  - **Outcome:** Health posts failure with a typed cause and known fix hint; findings status stays unset.
  - **Covers R4–R10.**
- F3. Intentional no-op
  - **Trigger:** Action is disabled or the PR has no reviewable diff.
  - **Outcome:** Health posts success for skipped-by-design; findings status stays unset.
  - **Covers R3, R5–R7.**

### Acceptance Examples

- AE1. Clean review
  - **Given:** A valid review against the current head finds no blocking findings.
  - **When:** It publishes statuses.
  - **Then:** `argus-reviewer/health` is success, `argus-reviewer` is success, and both attach to the reviewed head.
  - **Covers R2, R5–R7, R10.**
- AE2. Findings review
  - **Given:** A valid review against the current head finds at least one blocking finding.
  - **When:** It publishes statuses.
  - **Then:** `argus-reviewer/health` is success and `argus-reviewer` is failure.
  - **Covers R2, R5–R7.**
- AE3. Missing key
  - **Given:** The required API key is absent.
  - **When:** The action runs.
  - **Then:** Health is failure with the missing-key cause and a fix hint; findings status is unset and no green is posted.
  - **Covers R4–R9.**
- AE4. Head moved
  - **Given:** A report exists for an older head and the PR head changes before publication.
  - **When:** Statuses publish.
  - **Then:** Health reports did-not-run with the head-moved cause; findings status is unset; the new head has no green.
  - **Covers R4, R5–R10.**
- AE5. Disabled action
  - **Given:** Review is explicitly disabled.
  - **When:** The workflow runs.
  - **Then:** The outcome is skipped-by-design; health is success and findings status is unset.
  - **Covers R3, R5–R7.**
- AE6. Policy exclusion leaves no lanes
  - **Given:** Configuration excludes every lane that would apply.
  - **When:** The action runs.
  - **Then:** The outcome is did-not-run with the no-reviewable-lanes cause; health is failure and findings status is unset.
  - **Covers R3–R9.**
- AE7. Empty diff
  - **Given:** The PR has no reviewable diff.
  - **When:** The workflow runs.
  - **Then:** The outcome is skipped-by-design; health is success and findings status is unset.
  - **Covers R3, R5–R7.**

### Scope Boundaries

**Deferred for later**

- Preflight checks for key validity, quota, and model slug before lanes run.
- `argus doctor` for local diagnosis.
- Branch-protection setup guidance in the scaffold; enabling normally-closed enforcement still requires requiring `argus-reviewer/health`.
- Log scrubbing for runner paths.
- Security hardening, broader hashing or artifact-integrity work, and accounts.
- OpenRouter SDK adoption and an optional alternative-provider slot for repos that choose a red-team provider such as openuncensored.com.
- Publishing review-health commit statuses on non-PR events such as `push` and `issue_comment` mention replies.

**Outside this product's identity**

- Changing review lanes, severity rules, model selection, or provider routing.
- Collapsing review health and findings into one status.

### Dependencies / Assumptions

- Normally-closed enforcement depends on repository operators requiring `argus-reviewer/health` in branch protection; a missing required status blocks by GitHub's default behavior.
- GitHub commit statuses cannot express a neutral state, so unset is the only non-verdict state for the findings status.
- Branch protection evaluates the PR head SHA that Argus posts against.
- Existing lane state and head-binding data are reused; this plan adds no new review lane or reporting model.

### Sources / Research

- `DESIGN.md` §7.9 establishes why Argus uses a commit status rather than a check run.
- `action/sticky-comment.cjs` shows the current neutral-to-success mapping for skipped runs and missing keys.
- `action/emit-review.mjs` shows that stale-report and head-moved refusal currently exist on the approval path, not the findings status.
- `src/report/manifest.ts` and `src/report/viewmodel.ts` already define lane states, aggregate statuses, glyphs, run identity, and head binding.
- `src/onboarding/scaffold.ts` grants status write permission but contains no required-check guidance.

## Planning Contract

### Key Technical Decisions

- KTD1. **Derive outcomes in one pure, shared classifier.** Add `src/report/health.ts` as the only owner of the outcome union, closed cause set, cause and hint copy, description copy, and health projection. It imports `STATUS_GLYPH` and `LANE_STATUS_LABEL` from `src/report/viewmodel.ts` rather than duplicating glyphs or status labels. The action post step consumes it through `action/parity-entry.mjs` and generated `action/parity.cjs`; the TypeScript comment renderer imports it directly. Inputs are the explicit disabled flag, missing-key signal, report presence and freshness, manifest aggregate, structured code-review outcome, reviewed/event/live head SHAs, and PR context. The classifier never parses human-readable skip text. Precedence is explicit disabled, then missing key, then head mismatch and stale/missing evidence, then a structured did-not-run cause, then empty diff, then a valid completed review, then no-reviewable-lanes, then a runtime-error fallback. Tests table every branch and prove each description fits the 140-character commit-status limit while retaining glyph, cause, and hint.

- KTD2. **Persist structured outcomes from the producer and write a failure report on catch.** Extend `CodeReviewReport` with an optional structured outcome record carrying the four-state outcome and optional typed cause. Keep it optional for old reports and fixtures. `src/cli/code-review.ts` passes a typed outcome to every skip call. Missing key, rejected key, quota/rate limit, unavailable model, runtime failure, policy exclusion, zero-lane, head-bound skip, empty diff, and unchanged reviewed head become distinct producer records. Split `fetchPrFiles` returning no array (API failure) from an empty array (no reviewable diff): the former is runtime error, the latter skipped-by-design. On the existing command catch path, write a minimal did-not-run report with a `CliError` code mapped through the shared mapper before returning; do not overwrite a report that already persisted successfully. That turns today's auth rejection into a typed `auth rejected` outcome instead of "report was not produced". The catch report and its stage/debug log lines use only the mapped typed cause and allowlisted fields, never the raw exception message or provider response body. Tests assert no credential or raw provider text reaches either.

- KTD3. **Do not infer disabled from the flow-lane input.** Add a separate optional `enabled` action input defaulting to `true`, with `run` left as the browser-flow lane selector. When `enabled` is false, skip review-producing steps but still run the post step, which passes an explicit disabled signal. The existing `ARGUS_RUN_DISABLED` is not reused for health because it already means "flow lane off while code review runs". Document both inputs in `action/action.yml`. A workflow or job skipped before the composite action cannot publish health; that remains fail-closed and is not an intentional no-op.

- KTD4. **Resolve the live PR head before publication and publish health only on `pull_request`.** `argus-reviewer/health` publishes only when the event is exactly `pull_request`. The post step reads the live head with `pulls.get` before writing health. Completed reviews publish health success only when the live head, event head, reviewed head, and report head agree. Skipped-by-design health success requires the live head to equal the event head whose empty-diff or disabled state was evaluated. Any moved head, including after a skipped-by-design run, publishes health failure with `head moved` on the new live head and leaves findings unset. If the live-head read fails, publish a runtime-error health failure on the event head when present; if no SHA can be established, publish nothing. `push`, `issue_comment`, and `pull_request_target` publish no health status. Existing completed-review findings status behavior stays unchanged on `push` and `issue_comment`; no-review outcomes leave findings unset per K5, and `pull_request_target` publishes neither status. The live-head read failure is not swallowed into a green skip.

- KTD5. **Post the two contexts independently.** Refactor the post step so health status publication and findings status publication are separate guarded writes. A findings post failure must not prevent the health failure or success; a health post failure must not suppress a completed review's findings verdict. A completed review posts `argus-reviewer/health` success and the existing success/failure `argus-reviewer` verdict on the same reviewed head. No-review outcomes call only the health writer; the findings context is left unset. Health descriptions are built by KTD1 and never routed through the findings-verdict description builder, which may drop trailing segments. Keep the existing `conclusion` action output meaning unchanged; branch protection enforces the two commit statuses. Document that GitHub cannot delete an older status on the same SHA, so a same-head rerun can leave a prior findings status in place; health still changes state and must be the required check.

- KTD6. **Use the unavailable glyph in both the status and the comment.** `argus-reviewer/health` failure descriptions start with `◌ did not run · <cause> · <hint>`. Skipped-by-design uses the existing skip presentation `– skipped by design · <reason>`, never `◌`. Update both the TypeScript renderer in `src/report/comment.ts` and hand-maintained CJS sticky renderer so the missing-key, no-report, policy-skip, and disabled states agree. Completed-review comment rendering stays unchanged. Regenerate goldens with the existing golden workflow.

- KTD7. **Encode discovered error classes as static guards where lint can see them.** Add ESLint rules that require every local `skip()` call in `src/cli/code-review.ts` to pass a typed outcome argument, and forbid literal `argus-reviewer` or `argus-reviewer/health` context names in `action/sticky-comment.cjs` so context names come only from the shared parity module. Runtime-only cases remain covered by table-driven contract tests: every closed cause maps to one label and hint, every structured failure code maps to a cause, no-review outcomes never call the findings writer, and a missing report or moved head never yields health success.

### Implementation Constraints

- No new runtime dependency, provider, lane, report schema version, or account surface.
- Keep old manifests and code-review reports readable; new outcome fields are optional.
- Do not post health statuses on non-PR events, including `pull_request_target`; this is an explicit confirmed scope boundary.
- Do not change the findings verdict semantics, review prompts, model selection, budget logic, or approval path.
- Never log, persist, or place an API key or provider response body in a report, status, or comment.
- Generated files `action/parity.cjs` and `dist/` must be rebuilt and committed with source changes.

## Implementation Units

### U1. Shared review-health vocabulary and classifier

- **Goal:** One pure module resolves evidence into the four outcomes, eight causes, labels, fix hints, health conclusion, status description, and whether findings status is allowed.
- **Requirements:** R1–R4, R6, R8–R10; KTD1.
- **Files:** `src/report/health.ts` (new), `action/parity-entry.mjs`, `tests/unit/review-health.test.ts` (new), `tests/unit/comment.test.ts` only if shared exports require it.
- **Approach:** Define the outcome and cause unions in the shared module, plus a single cause/hint table, importing `STATUS_GLYPH` and `LANE_STATUS_LABEL` from `src/report/viewmodel.ts`. Classify explicit disable first, then missing key, live/event/reviewed head mismatch, stale or missing report/manifest, structured did-not-run cause, skipped-by-design empty diff, completed clean versus findings, no-reviewable-lanes, and runtime fallback. Mark findings publication allowed only for clean and findings. Build health descriptions independently of the existing findings description fitter and assert the 140-character limit. Export the module through the parity entry so the CJS action consumes the same implementation. Do not include GitHub API reads in this module.
- **Test scenarios:** Table for each outcome; each closed cause; missing key; policy exclusion; zero-lane; empty diff; disabled; stale nonce/report; report from older SHA; live head moved; no PR context; unclassified state; description length and glyph; findings allowed only for completed outcomes; fallback never yields success.
- **Dependencies:** None.
- **Done when:** Unit tests pass and no caller can get green health from an unclassified or missing-report input.

### U2. Producer-side structured outcomes and failure reports

- **Goal:** Every code-review skip and failure persists a typed outcome so the publisher does not have to infer it from missing files or prose.
- **Requirements:** R1–R4, R8, R10; KTD2, KTD7.
- **Files:** `src/cli/review-shared.ts`, `src/cli/code-review.ts`, related skip/report tests under `tests/unit/`, `eslint.config.js`.
- **Approach:** Add optional structured outcome data to `CodeReviewReport` and route all skip sites through a helper that requires an outcome argument. Classify no reviewable diff and unchanged/incremental-empty head as skipped-by-design empty diff; map fetch failure, missing trace/token, budget/cap stop, and fixture skip to did-not-run with the `runtime error` cause and an actionable hint; classify all `review.exclude` matches and zero-lane cases as no reviewable lanes; map provider auth rejection to `auth rejected`, quota/cap failures to `quota or rate limit`, and unavailable model codes to `model unavailable`. Convert the command catch to write a minimal did-not-run report using the existing error classification and closed-cause mapper when no successful report was written. Preserve the real `fetchPrFiles` error path and do not collapse it into an empty diff. Build the catch log too from the mapped cause only, never a raw exception message. Add both ESLint guards: the single-argument `skip()` guard, and the literal status-context guard for `action/sticky-comment.cjs`.
- **Test scenarios:** Existing skip tests updated to assert structured outcomes; fetch API failure versus empty list; all files excluded; missing token/trace; missing key; 401 auth rejected; 429/quota; unavailable model code; generic runtime exception; report file written on catch; no secret or raw provider text in the report or logged line; successful report not overwritten on late failure; unchanged head and incremental-empty outcome; head-bound report fields remain intact; one-argument `skip()` fails lint; a literal `argus-reviewer/health` in `action/sticky-comment.cjs` fails lint.
- **Dependencies:** U1.
- **Done when:** Every skip site and command failure produces one typed outcome and the publisher can distinguish skip-by-design from every did-not-run cause without string matching.

### U3. Explicit action disable control

- **Goal:** An operator can deliberately turn review off while still letting the post step publish skipped-by-design health.
- **Requirements:** R3, R7, AE5; KTD3.
- **Files:** `action/action.yml`, `action/bootstrap.mjs` only if input plumbing requires it, `tests/unit/action-yaml.test.ts`, action contract tests.
- **Approach:** Add the `enabled` input with default `true`; keep `run` unchanged. Gate review-producing steps so a disabled action does no review work, including bootstrap, index, mention, verify, approval submission, and runtime installs. Leave the post step under `if: always()` and pass a dedicated disabled signal. Explain the difference between `enabled` and `run` in the input descriptions. Status behavior for disabled runs belongs to U4.
- **Test scenarios:** YAML exposes `enabled` default true and distinct `run` semantics; review-producing steps are gated off when disabled; post still runs and receives the disabled signal; `run: false` still runs code review; skipped workflow/job still produces no status (not represented as disabled).
- **Dependencies:** U1.
- **Done when:** A disabled action runs no review-producing step and still passes an explicit disabled signal to the post step; U4 verifies the published outcome.

### U4. Live-head binding and independent status publication

- **Goal:** Publish `argus-reviewer/health` on every `pull_request` run where a head SHA can be established, publish `argus-reviewer` only for completed reviews against the live head, and bind both to the correct SHA.
- **Requirements:** R5–R10, AE1–AE7; KTD4, KTD5.
- **Files:** `action/sticky-comment.cjs`, generated `action/parity.cjs`, `action/action.yml` status/output docs if needed, `tests/unit/action-contract.test.ts` and new focused health status tests.
- **Approach:** Refactor the post path around the shared classifier. Gate health publication to `context.eventName === 'pull_request'`; publish no health on `pull_request_target`, `push`, or `issue_comment`. Read the live PR head before writing health. Determine target SHA: agreed reviewed head for completed reviews; live head for moved-head failures. For disabled or skipped-by-design, publish health success only when the live head equals the event head; if the live head moved, publish `head moved` failure on the new live head. For a live-head read failure, publish runtime-error failure on the event head when present. Write health first and findings second through independent guarded calls; associate each failure with its own warning/comment. Remove the current neutral-to-success collapse from the findings path and skip the findings call for all no-review outputs, including non-PR runs. Preserve the existing findings description builder for completed verdicts only; completed-review findings status still publishes on `push` and `issue_comment` as before, while `pull_request_target` publishes neither status. For completed PR results, pass all four head checks; for any mismatch, health becomes did-not-run and the findings writer is skipped. The action contract test runtime must provide `pulls.get`. Keep the current action output semantics, including any neutral output, documented as non-enforcing.
- **Test scenarios:** Clean and findings post two statuses on the agreed SHA with correct states; missing key posts one health failure with cause/hint and no findings call; missing report and stale report post did-not-run; policy exclusion and zero-lane post did-not-run no-reviewable-lanes; empty diff and disabled post health success skipped-by-design and no findings; moved live head posts health failure on new SHA for completed and skipped-by-design runs; stale report head posts head moved; live-head read failure posts fail-closed runtime failure; issue_comment and push post no health, with completed push findings still posting and skipped push findings left unset; pull_request_target posts neither status; one status write throws and the other still posts; all descriptions stay under the limit; existing `run: false` review contract remains.
- **Dependencies:** U1, U2, U3.
- **Done when:** The full AE matrix passes and no code path can publish health success for a did-not-run outcome or publish findings without a completed head-bound review.

### U5. Did-not-run presentation, docs, and generated artifacts

- **Goal:** User-visible comments, docs, and generated action bundles describe the same outcome model.
- **Requirements:** R8, R9; KTD6, KTD7.
- **Files:** `src/report/comment.ts`, `action/sticky-comment.cjs`, `action/parity.cjs`, `dist/`, `DESIGN.md` §7.9 and nearby status docs, golden fixtures under `tests/` and `tests/unit/comment-golden.test.ts`, parity/dist checks. Leave `CONCEPTS.md` untouched unless its owner removes the pre-existing edits.
- **Approach:** Route missing-key, missing-report, policy-skip, and disabled comment states through the shared outcome labels. Show `◌ did not run` with cause and hint for did-not-run, `– skipped by design` for intentional no-op, and leave completed comment bodies intact. Document the two contexts, PR-only scope, disabled input, same-SHA findings limitation, and the requirement to make `argus-reviewer/health` the required branch-protection check. Rebuild parity and dist through the repository scripts.
- **Test scenarios:** Golden updates for missing key and missing report; comment snapshot for disabled and empty diff; CJS/TS renderer parity; `npm run check:parity`; `npm run check:dist`; docs mention both contexts and the PR-only boundary.
- **Dependencies:** U1, U4.
- **Done when:** Comments, docs, goldens, generated bundles, and status descriptions agree, and parity/dist checks are clean.

## Verification Contract

- Run `npm run typecheck` after each unit.
- Run `npm run lint` after U2 and U5; the new ESLint guards must fail on a one-argument skip call and a literal hardcoded health context.
- Run focused tests after each unit:
  - `npm test -- tests/unit/review-health.test.ts`
  - `npm test -- tests/unit/action-contract.test.ts tests/unit/action-yaml.test.ts`
  - `npm test -- tests/unit/comment.test.ts tests/unit/comment-golden.test.ts tests/unit/head-binding.test.ts`
  - related `review-scope`, incremental, pipeline, local-review, and onboarding scaffold tests.
- Run the full `npm test` suite before shipping.
- Run `npm run build`, `npm run build:parity`, `npm run check:parity`, and `npm run check:dist`.
- Acceptance matrix:
  - AE1 clean: health success, findings success, same head.
  - AE2 findings: health success, findings failure, same head.
  - AE3 missing key: health failure with missing-key label/hint, findings unset, no green.
  - AE4 moved head: health failure with head-moved label on new head, findings unset.
  - AE5 disabled: health success skipped-by-design, findings unset.
  - AE6 policy exclusion/zero lanes: health failure no-reviewable-lanes, findings unset.
  - AE7 empty diff: health success skipped-by-design, findings unset.
- Negative checks: stale report, missing report, live-head read failure, status write failure, non-PR event, and unclassified report never produce health success.
- CI expectation: `action-contract`, eslint, typecheck, tests, and parity/dist checks pass; no launch blockers.

## Definition of Done

- All five units complete with the requirements and acceptance examples above.
- The four-outcome classifier is the only source of health copy and conclusions; tests cover the full closed cause set.
- Producer skips/failures carry structured outcomes, including the auth-rejection catch that currently leaves only a missing report.
- Disabled action posts skipped-by-design health while still leaving findings unset.
- PR-only status publication, live-head verification, independent status writes, and fail-closed behavior are tested.
- `◌` appears for did-not-run in statuses and comments; skipped-by-design remains visibly distinct.
- ESLint guards, goldens, docs, `action/parity.cjs`, and `dist/` are updated.
- Full test suite, lint, typecheck, build, parity, and dist checks pass locally and in CI.
- No secrets, credentials, provider responses, or new runtime dependencies enter the diff.

## Risks, Dependencies, and System Impact

- **Branch protection remains the enforcement point.** Posting health failure is not enough if repository branch protection does not require `argus-reviewer/health`. The guidance is deferred, but docs must state the required check.
- **Same-SHA status persistence.** GitHub cannot delete an old commit status. A did-not-run run after an earlier completed review on the same SHA leaves the earlier `argus-reviewer` verdict in place, while health changes to failure. Requiring health closes the gap.
- **Live-head API dependency.** The post step needs a successful `pulls.get`. Read failure fails closed on the event head; if no head is available, nothing is published. This may create a failure on transient API errors but cannot produce a green.
- **Health stays PR-only.** `push`, `issue_comment`, and `pull_request_target` publish no health status. Completed-review findings statuses still publish through the existing path on `push` and `issue_comment`; no-review outcomes leave findings unset. A workflow skipped before the action cannot post a skipped-by-design success.
- **Report compatibility.** New outcome fields are optional, and existing validators in the action must tolerate old reports. The action still treats a missing or malformed report as did-not-run.
- **Parity coupling.** `action/sticky-comment.cjs` requires generated `action/parity.cjs`; source and generated bundles must move together. `check:parity` is the guard.
- **No data migration.** No database, account, provider, or network schema changes. System impact is limited to action input/output, code-review report optional fields, comment rendering, and CI statuses.
