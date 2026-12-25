# Self-hosted CLI review, light routing, and baseline policy coverage — Implementation Plan

## Header

- Status: approved
- Design: `docs/superpowers/specs/2026-12-25-self-hosted-cli-review-design.md`
- Branch: `feat/self-hosted-cli-review`
- Verification: typecheck, lint, unit tests, build, parity check, dist check

## Task 1 — Bind incremental baseline to protocol hash

Files:
- `src/evidence/ci.ts`
- `action/sticky-comment.cjs`
- `src/cli/review-shared.ts`
- `src/cli/code-review.ts`
- `tests/unit/incremental-review.test.ts`
- `tests/unit/comment-golden.test.ts` if fixtures change

Steps:
1. Add protocol query parameter to the findings status target URL in `action/sticky-comment.cjs`, sourced from the review protocol stamp.
2. Extend `fetchReviewedStatus` to accept the expected protocol hash and verify the newest matching status records it.
3. Pass the active protocol hash from `code-review.ts` through `resolveIncrementalBaseline`.
4. Reject equal, incremental, and marker baselines on missing or mismatched protocol status; leave full review as fallback.
5. Add tests for matching hash, missing hash, mismatched hash, and action status URL output.

## Task 2 — Light routing for docs-only and dependency-only changes

Files:
- `src/review/change-class.ts` (new)
- `src/review/scope.ts`
- `src/cli/review-shared.ts`
- `src/cli/code-review.ts`
- `src/config.ts`
- `action/action.yml`
- `docs/quickstart.md`
- `tests/unit/change-class.test.ts` (new)
- `tests/unit/code-review.test.ts`

Steps:
1. Implement pure path classification for `full`, `docs`, and `deps`, with conservative exclusions for policy, agent instructions, workflows, config, and mixed changes.
2. Run classification on all changed files before `partitionByExclude`; keep all files for light classes so lockfiles reach dependency review.
3. Add a class-specific light prompt block while preserving secret, rule, validation, and verdict gates.
4. Add `review.lightRouting` config and matching action input; default on.
5. Record the change class in the review scope and report diagnostics.
6. Add tests for docs, lockfiles, config changes, mixed changes, disabled routing, and excluded-default lockfiles.

## Task 3 — Generic local-command review provider

Files:
- `src/vision/cli.ts` (new)
- `src/review/protocol.ts`
- `src/config.ts`
- `src/cli/shared.ts`
- `src/cli/code-review.ts`
- `action/action.yml`
- `docs/self-hosted-cli.md` (new)
- `docs/quickstart.md`
- `tests/unit/cli-review-provider.test.ts` (new)
- `tests/unit/config.test.ts`
- `tests/unit/action-inputs.test.ts`

Steps:
1. Add config fields for provider (`openrouter` or `cli`), CLI preset/command, timeout, and max output bytes.
2. Implement a local command client that builds the existing prompt, spawns without a shell in an empty temporary directory, sends sanitized env, caps output, and parses the existing review schema.
3. Preset Claude Code and Codex to non-interactive print modes; allow an arbitrary command with shell operators rejected.
4. Gate CLI mode to trusted non-public, non-fork runs and disable batch, repo tools, and confidence-model adjudication.
5. Fail closed on missing binary, timeout, non-zero exit, or invalid JSON; never fall back to OpenRouter.
6. Mark cost unknown and surface explicit degradation in the report and sticky comment.
7. Make `openrouter-api-key` optional in CLI mode and add action inputs.
8. Add tests for successful review, missing binary, failure, timeout, sanitization, empty cwd, refusal on untrusted/public/fork runs, and arbitrary command validation.

## Task 4 — Verification and delivery

Steps:
1. Run focused tests after each task, then the full test suite.
2. Run `npm run typecheck`, `npm run lint`, `npm run build`, `npm run build:parity`, and dist cleanliness checks.
3. Review the diff for secrets, unsafe command execution, and fail-open behavior.
4. Commit in conventional commits with the required trailer.
5. Push the branch, open a PR with test evidence and the public footer, and merge once green.
