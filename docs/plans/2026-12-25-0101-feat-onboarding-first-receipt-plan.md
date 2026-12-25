---
title: Onboarding first receipt - Plan
type: feat
date: 2026-12-25
topic: onboarding-first-receipt
artifact_contract: ce-unified-plan/v1
artifact_readiness: implementation-ready
product_contract_source: ce-brainstorm
execution: code
---

# Onboarding first receipt - Plan

## Goal Capsule

- **Objective.** A new user gets from no usable OpenRouter key to a proven local review receipt and a GitHub onboarding PR without discovering a key failure on the first PR.
- **Means.** Extend `argus-reviewer init`, `init --pr`, and a read-only `doctor` with interactive OpenRouter PKCE, zero-spend preflight, confirmed GitHub secret setup, and a local review receipt.
- **Authority.** This plan owns the onboarding flow. The fail-closed health and base-policy ideas are separate PRs.
- **Open blockers.** None.
- **Ships and finishes.** The implementing agent, one PR. Do not merge.

## Product Contract

Product Contract preservation: this section is unchanged from `ce-brainstorm`. R1-R12 keep their IDs, order, and meaning; implementation detail lives below it.

### Summary

Make the first proof of a working setup arrive before the first PR. Interactive `init` and `init --pr` can mint a scoped OpenRouter key, run zero-spend preflight, offer confirmed GitHub secret setup, review a local diff, and print cost and latency. A read-only `doctor` reuses the same preflight checks.

### Problem Frame

Today `init` checks only whether `OPENROUTER_API_KEY` is non-empty. A missing, stale, or unusable key passes local setup and fails on the first PR. The dogfood run hit exactly that 401 from a stale repository secret. The existing `init --pr` custody promise also conflicts with a key-minting flow and must become precise.

### Key Decisions

- **Full first-receipt flow.** (session-settled: user-directed — chosen over proof-first and key-mint slices: the user wants the complete outcome.) Governs R1-R11.
- **Interactive default, loopback then paste-code.** (session-settled: user-directed — chosen over explicit-flag-only and always-PKCE: setup should start in a terminal but not disrupt scripts.) Governs R1, R3.
- **Both `init` and `init --pr` can write the GitHub secret, after confirmation.** (session-settled: user-directed — chosen over `--pr`-only and manual-only: both paths should finish onboarding.) Governs R6, R7.
- **Minted key defaults to $5 and 30 days.** (session-settled: user-directed — chosen over $10/30 days and $1/7 days: enough headroom with a limited exposure window.) Governs R2.
- **Block only hard failures.** (session-settled: user-directed — chosen over warn-only and diagnose-only: invalid or unusable keys must not reach the repo.) Governs R5, R6.
- **Review the last commit, then the working tree.** (session-settled: user-directed — chosen over last-commit-only and working-tree-first: the first receipt should survive clean and uncommitted checkouts when possible.) Governs R9.
- **Receipt failure does not block the onboarding PR.** (session-settled: user-directed — chosen over abort and ask: preflight-clean setup remains useful and the failure is reported separately.) Governs R10.
- **`doctor` is read-only.** (session-settled: user-directed — chosen over diagnose-and-repair and live-key-only: diagnostics must never mutate auth or secrets.) Governs R11.
- **An existing usable shell key skips PKCE.** It can still be offered for GitHub secret setup after confirmation; no secret is copied without that confirmation.

### Requirements

**Key acquisition and guardrails**

- R1. Interactive `init` and `init --pr` use an existing usable shell key when present. With no usable key and a TTY, they start OpenRouter PKCE. Noninteractive runs never start OAuth and retain manual instructions.
- R2. Minted-key authorization prefills a $5 spend limit and a 30-day expiry, editable before authorization.
- R3. PKCE uses a localhost loopback callback when available. If the browser or callback cannot be used, it falls back to a printed authorization URL plus pasted code. Callback state is validated.
- R4. A minted or existing key is never printed, logged, persisted to disk, or committed. It is used only for OpenRouter requests and, after confirmation, GitHub secret input over stdin.

**Preflight and secret setup**

- R5. Before secret setup or receipt, run a zero-spend live preflight covering key validity, limit and remaining spend, free-tier quota context, configured review-model resolution, local budget, and spend-journal access.
- R6. Invalid or rejected keys, exhausted limits, and unusable configured models are hard failures. They stop secret setup, receipt, and `init --pr` PR creation with a nonzero exit. Free-tier, low-limit, budget, and journal findings that do not make the key unusable are warnings.
- R7. After a passing preflight, `init` and `init --pr` offer GitHub secret setup when a repository and authenticated `gh` are available. The write requires explicit confirmation. Replacing an existing `OPENROUTER_API_KEY` requires a separate confirmation.
- R8. Copy in help, docs, the onboarding PR, and output must describe custody accurately: the local CLI reads the key for preflight and model calls and can send it to `gh`; the hosted GitHub App and Worker still never hold an OpenRouter key.

**First receipt**

- R9. The local receipt reviews the last commit against its parent. If no parent or empty diff exists, it reviews local working-tree changes. If that is also empty, it skips with a clear message.
- R10. When preflight passes, the receipt prints a real review result with cost and latency before `init --pr` opens the onboarding PR. If the review fails, the failure is reported, `init --pr` still opens the PR, and the command exits nonzero.

**Diagnostics**

- R11. `argus-reviewer doctor` performs local setup checks plus the same live preflight against an available key, reports hard failures with a nonzero exit, and changes no files, auth, secrets, or GitHub state.
- R12. No automated test reads a real secret or makes a real model call; HTTP boundaries and interactive prompts are covered by isolated tests. A live smoke check may use an existing key through a non-printing runner when available.

### Key Flows

- **Interactive `init`:** detect key -> use it or run PKCE -> preflight -> confirm GitHub secret setup -> local receipt. Hard preflight failures stop after reporting; warnings continue.
- **Interactive `init --pr`:** the same flow, then open the onboarding PR. A receipt failure still allows the PR and exits nonzero.
- **`doctor`:** local checks -> live preflight if a key is available -> report; never mints or writes.

### Acceptance Examples

- **Bad key:** a rejected or exhausted key never writes a GitHub secret, never starts a paid review, and never opens an onboarding PR.
- **Clean checkout with last commit:** the receipt covers the last commit.
- **No parent commit:** the receipt falls back to local working-tree changes, then skips clearly if empty.
- **Review failure after preflight:** the failure is shown, the onboarding PR opens, and the command exits nonzero.
- **Existing repo secret:** the user sees a second explicit prompt before replacement; declining leaves the secret untouched.

### Scope Boundaries

- **Deferred:** hosted GitHub App or Worker changes, key storage on disk, management-key credit lookup, automatic rotation, non-TTY OAuth, and testing every model slug beyond the configured review model.
- **Outside identity:** no hosted Argus service or telemetry; the App and Worker never hold the OpenRouter key; no default model additions.

### Success Criteria

- On a small local diff, the interval from OAuth completion to printed receipt stays under 60 seconds excluding browser time, and preflight makes no model calls.
- Tests cover loopback and paste-code auth, callback state, confirmation and overwrite behavior, hard versus warning preflight outcomes, receipt fallback, receipt failure with PR continuation, read-only `doctor`, and non-disclosure of key values.
- The existing scaffold and docs tests are updated without weakening the custody guarantee.

### Sources

- OpenRouter OAuth PKCE guide: https://openrouter.ai/docs/guides/overview/auth/oauth
- OpenRouter key limits reference: https://openrouter.ai/docs/api-reference/limits
- Current behavior: `src/cli/init.ts`, `src/onboarding/pr.ts`, `src/onboarding/pr-content.ts`, `docs/onboarding.md`.

## Planning Contract

### Key Technical Decisions

- **KTD1. One shared interactive onboarding flow, gated on a TTY.** `src/onboarding/flow.ts` owns key acquisition, preflight, secret setup, and receipt for both `init` and `init --pr`. The interactive gate requires stdin and stdout to both be TTYs and neither `CI` nor `GITHUB_ACTIONS` set; one injected seam exposes this decision. Noninteractive runs keep the current manual path: no prompts, no OAuth, no secret write, and no local review. The flow returns structured outcomes so each command decides whether to create a PR and which exit code to use. An explicit OAuth decline or empty pasted code prints manual instructions and stops later steps as a normal cancellation with exit zero. A failed code exchange prints sanitized manual instructions and exits nonzero. A loopback timeout switches to paste-code instead of aborting. The flow resolves checkout trust before config load; untrusted contexts skip executing project TypeScript config and continue with loader defaults and a warning. Governs R1, R5-R10.
- **KTD2. PKCE is an isolated I/O module.** `src/onboarding/openrouter-auth.ts` generates the verifier and state with Node crypto and builds two S256 authorization URLs prefilled with `limit=5`, `expiration=30-days`, `key_label`, and code challenge. The loopback URL includes `callback_url` and `state`; the paste-code URL omits `callback_url` and does not expect a returned `state`. A loopback server on `127.0.0.1` with an ephemeral port validates state, exchanges the code, and returns the key in memory. The OpenRouter consent page owns edits to limit and expiry; there are no terminal limit or expiry prompts. `src/onboarding/prompt.ts` owns paste-code and confirmation prompts. Loopback waits 120 seconds while printing the authorization URL and a waiting line; pressing Enter switches to paste-code. A browser opener failure, SSH session, or timeout also selects paste-code. Paste-code prints its headless URL, cancels on blank input, re-prompts malformed code input up to three times, and reports an exchange failure once without echoing the code. The key never enters output, logs, errors, URLs, or disk. Governs R1-R4, R12.
- **KTD3. Preflight is a read-only check set with a typed result.** `src/onboarding/preflight.ts` returns checks with `pass`, `warn`, or `fail` status, a detail, and a fix hint, plus non-secret key metadata for the summary. Hard failures are rejected or invalid keys, expired keys, zero key spend limit or zero remaining key spend, network or malformed key responses, invalid config, and an unresolvable or empty configured-model endpoint result. Free-tier state, exhausted local budget cap, missing finite key limit or expiry metadata, expiry within 7 days, uncapped local budget, and spend-journal read, corruption, or cap warnings are warnings. Inference-key metadata does not expose account credit balance, so when remaining key spend is positive or absent the check reports account credit as unverified and warns that a paid review may fail with HTTP 402; it is not a hard failure. Effective review-model precedence is shared with `code-review` so `ARGUS_CODE_MODEL` cannot make doctor check a different model than the receipt runs. The shared resolver returns the effective code model, `review.lowRiskModel` when triage is `route` and it is set, and the resolved batch model when review mode is `batch`; preflight validates every returned model's metadata. Known `:free` and `:batch` variant suffixes resolve endpoint metadata through their base model slug, while an unknown alias or empty endpoint result remains a hard failure. Preflight makes only key and model metadata requests, never a model call. Governs R5, R6, R11, R12.
- **KTD4. GitHub secret writes require confirmation and use stdin only.** `src/onboarding/secrets.ts` resolves the `origin` repository, reuses the existing GitHub host environment, reads secret names with `gh secret list`, asks for explicit consent, asks again before replacement, and writes with `gh secret set` while supplying the value on stdin. `ExecFn` gains an optional stdin field. Both `gh secret list` and `gh secret set` run with an explicit sanitized `baseEnv` that removes `OPENROUTER_API_KEY` while retaining `PATH`, `HOME`, `GH_TOKEN`, `GITHUB_TOKEN`, `ghSubprocessEnv`, and gh/XDG config paths. The key is never placed in argv or child environment. The write prompt names the host, owner/repo, secret name, key source, and key limit/remaining or absence of a limit. The replacement prompt names the value that will be overwritten and that the old value cannot be recovered. Both default to no. If the existing-secret list cannot be read, the flow does not write because it cannot prove the value is absent. Governs R4, R7, R8, R12.
- **KTD5. The receipt reuses `code-review` with a private local target.** `src/onboarding/receipt.ts` selects the last commit when it has a parent and a nonempty diff, then the working tree including untracked files, then a clear skip. Outside a git repository the receipt skips clearly as success because there is no local diff. `loadLocalDiff` gains a diff scope while preserving `--base` merge-base-to-worktree behavior. No public code-review flag is added; the onboarding flow calls an internal code-review entry with the selected target and an explicit in-memory API-key override passed to `createClient`. The receipt prints a progress line naming the target, model, and billed review before the paid call. The report's local head-binding detail names the actual target. Cost comes from the written report, latency is measured locally, and the 60-second goal is reported, never enforced as a timeout. A `needs_changes` verdict and a mid-run budget-exceeded report with completed calls are completed receipts, not failures. A before-start cap skip with no model call is labeled "receipt not produced" with cause and fix, is not presented as a verdict, and counts as a receipt failure while still allowing PR creation. Governs R9, R10.
- **KTD6. `doctor` composes existing checks without side effects.** `src/cli/doctor.ts` resolves checkout trust before loading config, runs environment detection, and runs live preflight only when a key is present. It never prompts, opens OAuth, writes a secret, runs a review, or creates a report. Missing key, missing `gh` auth, no repository, absent repository secret, or a repository secret older than 30 days are warnings; invalid config and any hard preflight check fail with a nonzero exit. The repository-secret check uses read-only `gh secret list` with the sanitized environment and reports presence and `updatedAt`; it cannot verify the secret value. The text report ends with fail and warn counts and says when live checks were skipped. Global `--json` remains the errors-only contract; doctor adds no success JSON output. Governs R11, R12.
- **KTD7. Custody copy is corrected once and propagated.** `src/onboarding/pr-content.ts` remains runtime-neutral and states that the hosted GitHub App and Worker never hold the key, while the local CLI reads it for preflight and review and sends it to `gh` only after confirmation. An existing shell key stays in the shell environment; a minted key is held only in process memory and persists only as a repository secret if the write is confirmed. Interactive `init --pr` passes non-secret secret status and key expiry metadata into PR rendering so the body checklist matches what happened and includes a rotation line for minted keys. The same distinction is applied to CLI messages, README, onboarding docs, and tests. The hosted boundary in `SECURITY.md` stays intact. Governs R8.
- **KTD8. Secret values stay at the I/O boundary.** Auth, preflight, secret write, code review, and diagnostics accept injected `fetch`, prompt, browser, clock, and execution seams. The minted key reaches code review only through the explicit in-memory API-key seam into `createClient`; no code mutates `process.env`. Onboarding subprocesses use scrubbed child environments that omit `OPENROUTER_API_KEY`. Errors are mapped to fixed messages or status codes; upstream bodies and exception text are not echoed when they could contain a key or authorization code. Tests use sentinel strings and fake transports. Governs R4, R12.

### Assumptions

- This is one implementation PR. The two already-open idea PRs remain separate and nothing is merged.
- Plain `init` still writes local scaffold files before the interactive flow starts. A hard preflight failure leaves those files in place, but stops secret setup, receipt, and `init --pr` PR creation.
- Plain `init` can run outside a git repository. With no repository and no key it still follows the interactive auth path, warns that a minted key cannot be saved without repository secret setup, and lets the user decline to manual instructions. The receipt then skips as success because there is no local diff.
- A bad existing shell key is a hard failure, not a reason to silently mint a second key. The user can replace the shell value or unset it and rerun. Repair copy names that fix; the flow does not offer automatic replacement.
- `init --pr` keeps its current noninteractive behavior exactly. The interactive flow runs only when a terminal is present and before branch, worktree, push, or PR mutations.
- Interactive `init --pr` preflights and receipts against the local checkout config. When a local config exists the onboarding PR intentionally omits it, so the post-merge base config may differ; the flow warns instead of fetching or executing another branch's config in this PR.
- An existing open onboarding PR returns early from `init --pr` before the interactive flow. This PR adds no secret-only setup path for that case.
- An attempted secret write that fails is reported and makes the command exit nonzero after any permitted receipt or PR work. Declining the write is not a failure. A later branch, push, or PR-create failure after a confirmed secret write can leave the secret configured without an onboarding PR.
- A skipped receipt because there is no commit, no working-tree diff, or no git repository is success with a clear message. An empty diff after selecting a valid target is a skip, not a failed model call. A before-start cap skip is a receipt failure, not a success skip.
- A reachable OpenRouter consent page is the authority for final minted-key limit and expiry. Preflight reads live key metadata and records expiry when present.
- After preflight passes, the receipt runs without an extra paid-call confirmation prompt; the printed progress line discloses the billed call and the configured local budget caps spend.
- `doctor` runs in a repository or outside one. Outside a repository is a warning because doctor diagnosis still has value there.
- Loading a trusted TypeScript config may use the existing loader's temporary transpile and cleanup. Doctor leaves no repository or user files behind.
- The existing review model defaults and budget defaults are unchanged. No model provider additions are in scope.

### Constraints

- No live key in tests, fixtures, reports, logs, command arguments, or child environments. Sentinel keys are clearly fake.
- No `any`, no `@ts-ignore`, no placeholder comments, and no commented-out code.
- `src/onboarding/pr-content.ts` must remain free of Node imports because the Worker imports it.
- Preserve public `code-review --base` semantics and existing onboarding PR behavior outside the interactive path.
- Keep hosted App and Worker behavior unchanged. Do not add telemetry or hosted key custody.
- Do not commit the worktree `node_modules` symlink or temporary review reports.

### Sequencing

U1 and U2 build I/O and domain modules; U3 depends on the U1 prompt seam and extracts the shared origin resolver used by PR creation, doctor, and secret setup. U4 builds the private receipt path. U5 composes U1-U4 for `init`. U6 adds the pre-PR gate to `init --pr` and uses U3's repository metadata. U7 composes U2, U3, and config loading for doctor. U8 lands custody copy, docs, and generated parity after the command surfaces are stable.

## Implementation Units

### U1. OpenRouter PKCE key acquisition

- **Goal.** A terminal user with no usable key can authorize a scoped OpenRouter key through loopback PKCE or paste-code fallback, while an existing shell key bypasses authorization.
- **Requirements.** R1-R4, R12.
- **Dependencies.** None.
- **Files.** `src/onboarding/openrouter-auth.ts` (new), `src/onboarding/prompt.ts` (new), `src/cli/shared.ts`, `tests/unit/openrouter-auth.test.ts` (new).
- **Approach.** Add injectable prompt, browser-launch, and fetch seams to `CliDeps` with safe defaults. Build two S256 authorization URLs prefilled with `limit=5`, `expiration=30-days`, and `key_label`; the OpenRouter consent page owns user edits, so there are no terminal limit or expiry prompts. The loopback URL includes `callback_url` and `state`; the paste-code URL omits `callback_url` and does not expect a returned `state`. Start a loopback server bound to `127.0.0.1` on an ephemeral port, validate callback state, and close the server on success, timeout, or cancellation. Print the authorization URL and waiting line; wait up to 120 seconds for callback, pressing Enter switches to paste-code, and a browser failure, SSH session, or timeout also selects paste-code. Paste-code prints the headless URL, cancels on blank input, re-prompts malformed input up to three times, and then reports failure with manual instructions. Exchange the code with the verifier and return a discriminated result carrying the key only in memory. Sanitize every failure message. No public `--headless` flag is added.
- **Test Scenarios.** Existing shell key skips PKCE; default `limit=5` and `expiration=30-days` reach the loopback URL and no terminal limit/expiry prompt runs; loopback URL includes `callback_url` and `state`; a bad callback state is rejected while the server keeps waiting; a good state resolves and the server closes; Enter switches to paste-code; browser failure, SSH, and 120-second timeout select paste-code; every paste-code path's URL omits `callback_url`, includes `key_label`, `limit`, `expiration`, and `code_challenge_method=S256`, and does not expect a returned `state`; blank code cancels with manual instructions; malformed code re-prompts up to three times; exchange posts the verifier and returns a key; 4xx, 5xx, and malformed exchange fail without echoing code or key; no test output or call arguments contain the sentinel key.
- **Verification.** `npx vitest run tests/unit/openrouter-auth.test.ts`, `npm run typecheck`, `npm run lint`.

### U2. Zero-spend preflight checks

- **Goal.** The CLI can decide from live metadata and local state whether a key and configured review model are usable before any secret write or paid call.
- **Requirements.** R5, R6, R11, R12.
- **Dependencies.** None.
- **Files.** `src/onboarding/preflight.ts` (new), `src/review-model.ts` (new), `src/cli/code-review.ts`, `tests/unit/preflight.test.ts` (new).
- **Approach.** Resolve candidate review models with the same precedence as `code-review`: the effective code model, `review.lowRiskModel` when triage is `route` and it is set, and the resolved batch model when review mode is `batch`. Query only key metadata and each candidate model's endpoint metadata with the candidate key. Parse key state defensively: rejected or expired keys, zero key spend limit, zero remaining key spend, and transport or parse failures fail; free-tier state, missing finite limit or expiry metadata, expiry within 7 days, positive or absent remaining spend with unverified account credit (possible HTTP 402 on a paid review), remaining below the local budget, and exhausted local budget caps warn. Read local budget configuration, resolved budget caps, and period spend without writing the journal. Treat uncapped budget, unreadable journal, corrupt records, and cap alerts as warnings. Validate every model slug shape, route endpoint metadata per OpenRouter's contract (`:batch` uses the base slug; `:free`, `:nitro`, `:floor`, `:exacto`, and `:online` keep their suffix; unknown aliases fail before fetching), then require a successful metadata response with at least one endpoint for each. Return an ordered check list, a hard-failure flag, a non-secret key summary with limit, remaining, and expiry when present, and a concise fix hint per failed or warned check.
- **Test Scenarios.** Valid paid key with usable model passes with account-credit-unverified warning; 401 and 403 fail; expired key fails; zero key limit or zero remaining key spend fails; exhausted local budget cap warns without failing; missing finite limit or expiry warns; key expiring within 7 days warns; account-credit warning cites possible HTTP 402 but does not fail; network, 5xx, and malformed JSON fail; model 404, empty endpoint list, malformed model ID, and unknown alias fail without fetching; `:free`, `:nitro`, `:floor`, `:exacto`, and `:online` keep their suffix while `:batch` resolves via base slug; free tier warns; remaining below local budget warns; uncapped budget warns; corrupt and unreadable journals warn; `ARGUS_CODE_MODEL` changes the model checked; triage-routed `lowRiskModel` and batch mode's resolved model are also validated; response bodies containing a sentinel key never reach output.
- **Verification.** `npx vitest run tests/unit/preflight.test.ts tests/unit/local-review.test.ts`, `npm run typecheck`, `npm run lint`.

### U3. Confirmed GitHub repository secret write

- **Goal.** After preflight, a user can write the key to the repository secret with explicit consent and a second consent before replacing an existing value, without exposing the value outside stdin.
- **Requirements.** R4, R7, R8, R12.
- **Dependencies.** U1.
- **Files.** `src/onboarding/secrets.ts` (new), `src/onboarding/origin.ts` (new), `src/onboarding/pr.ts`, `src/detect.ts`, `tests/unit/secrets.test.ts` (new), `tests/unit/exec.test.ts` (new), `tests/unit/init-pr.test.ts`.
- **Approach.** Extract shared origin-repository and GitHub-host resolution from `pr.ts` into a module used by secret setup, PR creation, and doctor so they cannot disagree. Add optional stdin to the execution seam and feed it into the child's input stream without argv or environment injection. Both `gh secret list` and `gh secret set` use an explicit sanitized `baseEnv` that omits `OPENROUTER_API_KEY` and retains `PATH`, `HOME`, `GH_TOKEN`, `GITHUB_TOKEN`, `ghSubprocessEnv`, and gh/XDG config paths. List secret names first; a failed list skips the write with a warning. Ask for explicit consent naming the host, owner/repo, secret name, key source, and key limit/remaining or absence of a limit; ask a separate replacement question naming the existing value as unrecoverable when the name exists. Default both confirmations to no. Write only after both required answers are affirmative. Report a failed write without including `gh` stderr that could repeat input.
- **Test Scenarios.** No existing secret and one yes writes once via stdin; no declines write; prompts name host/repo, secret, key source, and limit/remaining; existing secret asks a second question; second no leaves it untouched and second yes writes; replacement prompt names the unrecoverable value; list failure writes nothing; missing origin or unauthenticated `gh` skips with guidance; GHE host environment is preserved in sanitized env; sentinel key is absent from command arguments, child environment, stdout, stderr, and thrown errors; a real `defaultExec` child that prints its environment lacks the sentinel key; default execution sends stdin to a child and returns its stdout.
- **Verification.** `npx vitest run tests/unit/secrets.test.ts tests/unit/exec.test.ts tests/unit/init-pr.test.ts`, `npm run typecheck`, `npm run lint`.

### U4. Last-commit then working-tree receipt

- **Goal.** The receipt reviews the most useful local diff, prints the real verdict, cost, and latency, and distinguishes a completed negative verdict from a failed review.
- **Requirements.** R9, R10, R12.
- **Dependencies.** None.
- **Files.** `src/onboarding/receipt.ts` (new), `src/cli/review-shared.ts`, `src/cli/code-review.ts`, `src/report/manifest.ts`, `tests/unit/receipt.test.ts` (new), `tests/unit/local-review.test.ts`.
- **Approach.** Extend local diff loading with an internal scope: commit-only against an explicit parent, existing worktree behavior, and an unborn working-tree fallback without creating a commit. Outside a git repository, receipt selection skips clearly as success. Receipt selection tries a nonempty last-commit diff, then a nonempty working-tree diff, then skips. Print a progress line naming the target, model, and billed review before the paid call. Run the existing code-review path in-process with the private target and an explicit in-memory API-key override into `createClient`; never mutate `process.env`. Pass an execution seam that strips `OPENROUTER_API_KEY` from child base environments. Read the written report for verdict, findings, calls, budget state, and cost; measure elapsed time. A nonzero code-review or missing report is a failure; a `needs_changes` verdict, mid-run budget-exceeded report with completed calls, or empty-diff skip is not a failure. A before-start cap skip with no model call prints "receipt not produced" with cause and fix, prints no verdict, and counts as a receipt failure. Update report head-binding detail so commit scope is not labeled as a working tree. Leave public `--base` behavior and its tests intact.
- **Test Scenarios.** Clean repo with two commits reviews only the last commit and excludes dirty and untracked files; root commit falls back to working-tree changes; clean initial checkout skips; non-git directory skips clearly as success; dirty repo chooses the working tree; unborn repo with files reviews them; empty unborn repo skips; report cost and latency print; `needs_changes` succeeds; nonzero code-review or missing report fails; mid-run budget-exceeded completed report prints partial coverage and succeeds; before-start cap skip prints "receipt not produced" and fails without a verdict; sentinel minted key reaches `createClient` but is absent from `process.env`, child environment, argv, disk reports, and output; `--base` still includes committed and dirty changes.
- **Verification.** `npx vitest run tests/unit/receipt.test.ts tests/unit/local-review.test.ts`, `npm run typecheck`, `npm run lint`.

### U5. Shared flow and `init` integration

- **Goal.** Interactive plain `init` runs the full key-to-receipt path, while noninteractive scaffolding output and behavior remain stable.
- **Requirements.** R1-R10, R12.
- **Dependencies.** U1, U2, U3, U4.
- **Files.** `src/onboarding/flow.ts` (new), `src/cli/init.ts`, `src/cli/shared.ts`, `tests/unit/init-onboarding.test.ts` (new), `tests/unit/cli.test.ts`, `tests/unit/onboarding-scaffold.test.ts`.
- **Approach.** Resolve checkout trust and load trusted config after scaffold writing and before key authorization so invalid or untrusted TypeScript config fails or is skipped without minting a key. Use an existing env key directly; otherwise run PKCE unless the run is noninteractive. Before PKCE, check origin and `gh` secret-setup prerequisites. When secret setup will be unavailable, warn that a minted key cannot be saved and require confirmation to continue with a session-only PKCE key (default no); declining prints manual instructions and exits zero. Run preflight with a progress line saying no model calls occur and stop on hard failure. On pass, show warnings plus the non-secret key summary: source, limit/remaining when reported, expiry or no expiry, and rotation guidance. Offer secret setup when `origin` and authenticated `gh` are available; if a minted key cannot be written, state that the repository secret is not set and the key is session-only and discarded after this command, with dashboard plus `gh secret set` recovery. After a successful secret write, state that the repository secret is configured and local shell runs still need their own `OPENROUTER_API_KEY` from the OpenRouter dashboard. Then print receipt progress and run the receipt. The flow returns separate hard-failure, auth-cancel, auth-failure, secret-write-failure, receipt-failure, and success outcomes. Plain `init` returns nonzero for any failure; declined secret setup and explicit OAuth cancellation are not failures. Keep non-TTY output and golden behavior unchanged.
- **Test Scenarios.** Noninteractive no-key keeps the existing scaffold stdout and export hint; stdout TTY with piped stdin and a CI pseudo-TTY stay noninteractive and never call prompts, OAuth, preflight, or fetch; interactive env-key happy path writes only after yes and prints receipt plus key expiry; no key runs PKCE with fake browser and fetch; pre-OAuth warning covers unavailable secret setup and defaults to declining a session-only key; OAuth cancel exits zero without secret or receipt; exchange failure exits nonzero; hard preflight stops before secret prompts and model construction; warnings still proceed; progress lines print before preflight and billed receipt; summary shows expiry and rotation guidance; successful secret write notes local shell runs still need their own key; declined secret setup after a minted key reports the secret is not set and the key is session-only; secret write failure still runs receipt and exits nonzero; no repository or unauthenticated `gh` prints guidance; receipt failure exits nonzero; non-git init skips receipt clearly as success; scaffold files remain after preflight failure; noninteractive never calls fetch, preflight, or prompts.
- **Verification.** `npx vitest run tests/unit/init-onboarding.test.ts tests/unit/cli.test.ts tests/unit/onboarding-scaffold.test.ts`, `npm run typecheck`, `npm run lint`.

### U6. `init --pr` pre-PR gate and receipt failure behavior

- **Goal.** `init --pr` runs the same onboarding before it mutates branches or opens a PR, aborts on hard setup failures, and still opens the PR when only the receipt fails.
- **Requirements.** R1, R5-R10.
- **Dependencies.** U5.
- **Files.** `src/onboarding/pr.ts`, `src/cli/init.ts`, `tests/unit/init-pr.test.ts`, `tests/unit/init-onboarding.test.ts`.
- **Approach.** Add an optional pre-PR preparation callback to `initPr` after existing-PR, conflict, flag, and base-branch checks and before branch, worktree, push, or PR creation. Pass the resolved origin repository and GitHub host environment to the flow so secret setup uses the same target as the PR; do not pass unused base data. The callback returns non-secret key metadata and secret status for body rendering and can stop without mutation or allow PR creation while carrying a receipt or secret failure. The rendered onboarding PR body checklist reflects whether the interactive flow already configured the repository secret and includes minted-key expiry and rotation guidance; it does not still say to add the secret after a confirmed write. When a local config exists, output warns that the PR intentionally omits it and post-merge settings may differ from the local preflight config. Preserve the early return for an existing open PR and the current noninteractive path.
- **Test Scenarios.** Hard preflight, OAuth cancel, and config failure do not run worktree, push, or PR commands; receipt failure still opens the PR and exits nonzero; secret write failure still opens the PR and exits nonzero; success opens the PR and exits zero; existing PR returns before the flow; noninteractive `init --pr` command trace and body behavior remain valid; callback receives the exact origin repository and GitHub env used by the PR; interactive body reflects a confirmed secret and expiry instead of a stale add-secret checklist; declined secret leaves the add-secret checklist; existing local config triggers the post-merge config warning.
- **Verification.** `npx vitest run tests/unit/init-pr.test.ts tests/unit/init-onboarding.test.ts`, `npm run typecheck`, `npm run lint`.

### U7. Read-only `doctor`

- **Goal.** A user can diagnose local onboarding and live key state without changing auth, secrets, reports, or GitHub state.
- **Requirements.** R5, R6, R11, R12.
- **Dependencies.** U2, U3.
- **Files.** `src/cli/doctor.ts` (new), `src/cli.ts`, `src/cli/shared.ts`, `tests/unit/doctor.test.ts` (new), `tests/unit/cli-style.test.ts`.
- **Approach.** Add the command to dispatch and the Setup help group. Resolve checkout trust before config load; untrusted contexts skip executing project TypeScript config with a warning and continue with defaults. Reuse environment detection, trusted config loading, preflight, and the shared origin resolver. Report config, repository, git, `gh` auth, key presence, each preflight check, and repository-secret presence/`updatedAt` from read-only `gh secret list` with the sanitized environment. Warn when the secret is absent or older than 30 days, and state that its value cannot be validated. Preflight includes account-credit-unverified warning when key metadata cannot confirm balance. With no key, show a warning and skip live checks. End with fail and warn counts and say when live checks were skipped. Never create a prompt, browser, secret write, review, report, cache, or spend record. Return nonzero only for config failure or hard preflight failures. Keep global `--json` errors-only; doctor adds no success JSON output.
- **Test Scenarios.** Valid key and model exit zero with account-credit warning; hard preflight exits nonzero; no key warns, says live checks skipped, and exits zero without fetch; invalid config fails before fetch; untrusted TypeScript config never executes and warns; missing `gh` auth warns; missing repository secret warns; secret older than 30 days warns; recent secret reports presence without checking value; `gh secret list` child env lacks sentinel key; outside repository warns; no files change; no prompt, browser, secret write, or review seam is called; help lists doctor in Setup and fits 80 columns; success prints text summary and no success JSON object.
- **Verification.** `npx vitest run tests/unit/doctor.test.ts tests/unit/cli-style.test.ts`, `npm run typecheck`, `npm run lint`.

### U8. Custody copy, docs, and generated bundles

- **Goal.** Every user-facing custody statement matches the new local key use while the hosted App and Worker guarantee remains unchanged.
- **Requirements.** R8, R12.
- **Dependencies.** U5, U6, U7.
- **Files.** `src/onboarding/pr-content.ts`, `src/onboarding/pr.ts`, `src/cli/init.ts`, `README.md`, `docs/onboarding.md`, `SECURITY.md` (only if an existing statement is inaccurate), `tests/unit/init-pr.test.ts`, `tests/unit/cli.test.ts`, `action/parity.cjs` (generated), `dist/` (generated), `tests/fixtures/onboarding/` (only if noninteractive output changes).
- **Approach.** Replace the blanket local "never reads or transmits" statement with the precise boundary: hosted App and Worker never hold the key; the local CLI reads it for terminal setup checks and reviews; an existing shell key stays in the shell environment; a minted key is held only in memory and persists only as a repository secret if confirmed; it goes to `gh` only after confirmation over stdin. Keep `pr-content.ts` runtime-neutral. Document interactive versus noninteractive behavior, the stdin-plus-stdout TTY and CI gate, preflight hard versus warning outcomes (including unverified account credit), secret confirmations, receipt fallback and before-start cap failure, expiry/rotation guidance, and doctor. State that local shell runs after secret-only setup still need their own `OPENROUTER_API_KEY`. Add troubleshooting for auth fallback, key preflight, secret replacement, session-only minted keys, non-git init, post-merge config differences, and empty receipt. Audit all repository statements containing key-custody language after edits.
- **Test Scenarios.** PR body states the hosted guarantee and the local CLI behavior without the old blanket claim; noninteractive `init --pr` never reads the sentinel key; help lists doctor and does not list a headless flag; no golden fixture changes unless the noninteractive output intentionally changes; docs cover local shell key need, expiry rotation, non-git receipt skip, and before-start cap failure; docs contain no contradictory promise; parity output regenerates cleanly.
- **Verification.** `npx vitest run tests/unit/init-pr.test.ts tests/unit/cli.test.ts tests/unit/onboarding-scaffold.test.ts`, `npm run build:parity`, `npm run check:parity`, `npm run typecheck`, `npm run lint`.

## Verification Contract

Run targeted tests for each unit as it lands. Then run the repository gates from the repository root:

| Gate | Command | Pass condition |
|---|---|---|
| Types | `npm run typecheck` | Exit 0 |
| Lint | `npm run lint` | Exit 0 |
| Build | `npm run build` | Exit 0 and regenerated `dist/` is committed |
| Full tests | `npm test` | Exit 0, including all new unit tests |
| Parity | `npm run build:parity && npm run check:parity` | Exit 0 with regenerated `action/parity.cjs` |
| Temp leaks | `npm run test:tmp-leaks` | Exit 0 |
| Dist clean | `npm run check:dist` | Exit 0 after generated files are committed |
| Working tree | `git status --short` | Only intended files before commit; clean after commit |

Behavioral checks must cover the hard-versus-warning preflight matrix including unverified account credit and variant models, both auth paths with distinct loopback and paste-code URLs, both secret confirmations, sanitized child environments against real `defaultExec`, last-commit and working-tree receipt selection including non-git and cap skips, key expiry/rotation output, accurate interactive PR body status, stdin/stdout/CI interactive gate, receipt failure with PR continuation, read-only doctor including secret age, noninteractive stability, and sentinel-key non-disclosure. No automated test may use a real key or make a real model call.

When a real key is available through the non-printing runner, run a live zero-spend `doctor` preflight and, if a small local receipt smoke is needed, a budget-capped local review. Capture only the command output, cost, and elapsed time; never print, copy, or commit the key. If no key is available, record that the live smoke was not run and rely on isolated transport tests.

## Definition of Done

- R1-R12 are satisfied without changing their IDs or meaning.
- U1-U8 are implemented and verified, including all listed test scenarios.
- Auth, preflight, secret writes, receipts, and doctor use injected I/O in tests and emit no secret values.
- Noninteractive `init` and `init --pr` retain their prior workflow, minus inaccurate custody copy.
- Interactive `init --pr` cannot create a branch, worktree, push, or PR after a hard setup failure, but still creates the PR after a receipt-only failure and exits nonzero.
- The receipt reports real verdict, cost, and elapsed time, and the 60-second goal is treated as a target rather than a kill timeout.
- Hosted App and Worker custody guarantees remain true, and all local CLI and documentation claims match the implemented behavior.
- `dist/` and `action/parity.cjs` are regenerated as required; typecheck, lint, build, full tests, parity, temp-leak, and dist-clean gates pass.
- Abandoned experiment code, temporary repositories, reports, and the uncommitted `node_modules` symlink are removed or excluded from the commit.
- The implementation is pushed on its branch, the PR is open with the required attribution footer, all required checks are green, and the PR is not merged.
