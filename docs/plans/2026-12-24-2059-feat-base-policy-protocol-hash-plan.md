---
title: "feat: Base-branch declarative review policy with protocol hash"
type: feat
date: 2026-12-24
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-brainstorm
---

# Base-branch declarative review policy with protocol hash

## Goal Capsule

Let repo owners customize review prompts in a committed, declarative `REVIEW.md`.
Load it only from the base commit, never the PR head or working tree.
Publish a canonical SHA-256 of the effective review protocol in the manifest and sticky diagnostics.
Add `argus protocol show` so an owner can inspect the effective policy and hash locally.

## Product Contract

- **R1 — Declarative policy file.** A root-level `REVIEW.md` declares review lenses, language-pack enablement, per-path rules, and optional freeform rubric text. The format is human-readable Markdown with constrained metadata and sections. Malformed declarations fail loudly rather than silently weakening the policy.
- **R2 — Base-ref only.** Review runs load `REVIEW.md` from the review base commit. Never from the PR head, the checked-out worktree, or an uncommitted file. If the base commit or file is unavailable, record that status and continue with non-base policy sources; do not fall back to other revisions.
- **R3 — Precedence.** Effective policy starts from existing trusted config values. Fields explicitly declared in base `REVIEW.md` override those values. Existing `ARGUS_REVIEW_*` operator env variables still override effective values. Untrusted checkouts continue to ignore `review.*` config.
- **R4 — Canonical protocol hash.** Canonicalize the effective prompt policy (profiles, language packs, per-path rules, rubric) and compute a full SHA-256. The hash changes when any effective prompt-policy input changes. Formatting-only differences in `REVIEW.md` do not change it.
- **R5 — Audit surfaces.** Add the protocol stamp to `code-review.json`, propagate it to the review lane in `run-manifest.json`, and render the short hash plus base provenance in sticky Diagnostics. Existing manifests without the optional field remain valid.
- **R6 — Inspect command.** `argus protocol show [--base <ref>] [--json]` prints the effective policy, provenance, and full hash. It reads the base file through git and never prints config secrets.
- **R7 — Prompt use.** Review chunk prompts include the base policy's per-path rules, lenses, language packs, and optional rubric. The report records the same protocol that shaped those prompts.

### Out of scope for this slice

- Retiring `ARGUS_REVIEW_*` env variables or action inputs (preserved as operator overrides).
- A `~/.argus` local overlay.
- `argus config explain` (broader config output risks exposing secrets).
- Review cache keying (no review-prompt cache exists in the repo).
- A hash-pin mismatch mode (no expected-hash pin exists yet).
- Repo-local executable skills or prompt files beyond `REVIEW.md`.

## Implementation Plan

### File format

`REVIEW.md` at repo root:

```markdown
# Review policy

profiles: security, perf
lang-packs: true

## Rules

- `db/**`: Check migration reversibility.
- `src/ui/**`: Ensure keyboard accessibility.

## Rubric

Prefer explicit error handling over silent fallbacks.
```

- Metadata lines are parsed case-insensitively before sections: `profiles:` and `lang-packs:` (also accept `language-packs:`).
- Section headings: `## Rules` and `## Rubric` (case-insensitive).
- Rules are bullets `- <glob>: <rule>`; the glob may be wrapped in backticks.
- Unknown profile names, invalid booleans, malformed rule bullets, or an oversized document (64 KiB) throw.
- Absent field = fall back to config. Explicit empty list / `lang-packs: false` overrides config.

### Code changes

1. Add `src/review/protocol.ts`
   - `parseReviewPolicy(text)`: constrained parser.
   - `resolveEffectiveProtocol(config, basePolicy, env, warn?)`: precedence and existing env override parsing.
   - `hashProtocol(protocol)`: recursive sorted-key canonical JSON + SHA-256.
   - Types `ReviewPolicy`, `ReviewProtocol`, `ReviewProtocolStamp`.
2. Add `src/review/base-policy.ts`
   - `readReviewPolicyFromGit(cwd, sha, exec)`: `git show <sha>:REVIEW.md`; validates SHA before use.
   - `readReviewPolicyFromGithub(repo, sha, token, ctx, fetchImpl?)`: Contents API at exact base SHA; 404 = absent.
   - `loadBaseReviewPolicy(...)`: base-only orchestration with status `loaded | absent | unavailable`.
3. Wire `src/cli/code-review.ts`
   - After base SHA resolution, load base policy and resolve effective protocol.
   - Pass protocol rubric into `buildCodeReviewMessages`.
   - Add protocol stamp to report and skipped reports when available.
   - Move profile/lang-pack/instruction env override parsing into the protocol resolver; keep reflection/mode env handling in place.
4. Wire manifest and diagnostics
   - Add optional `protocol` to `LaneManifest`; propagate from `code-review.json` in `src/pipeline/verify.ts`.
   - Add `protocol` to `CodeReviewReport` and `ReviewReport`.
   - Render `Protocol: <12-hex> (REVIEW.md @ <base short sha>)` in `action/sticky-comment.cjs` Diagnostics and `src/report/comment.ts` manifest diagnostics when present and valid.
5. Add `src/cli/protocol.ts` and register `protocol show` in `src/cli.ts` plus help text.
   - Resolve base: `--base`, then `diffBase`, `ARGUS_DIFF_BASE`, `GITHUB_BASE_REF`, then `origin/main` or `main`.
   - Resolve base commit, load base policy via git, load config with trust, apply env overrides, print policy + hash.
6. Docs and prompts
   - Add rubric block support to `buildCodeReviewMessages`.
   - Document `REVIEW.md` and base-only semantics in `docs/quickstart.md`, `SECURITY.md`, and action input descriptions.

### Tests

- `tests/unit/protocol.test.ts`: parser validation, precedence, canonical hash stability and sensitivity, env overrides, rubric normalization.
- `tests/unit/protocol-command.test.ts`: temp git repo with differing base/head `REVIEW.md`; show uses base only, ignores worktree edits; JSON output; env changes hash.
- Extend fixture review tests: prompt receives base `REVIEW.md` rules, not head edits; `code-review.json` records protocol with base SHA.
- `tests/unit/pipeline.test.ts`: `run-manifest.json` review lane carries protocol from report; old manifests without it still validate.
- `tests/unit/action-contract.test.ts` and `tests/unit/comment.test.ts`: sticky Diagnostics shows the protocol line; malformed hash is not rendered.

### Verification

- `npm test`
- `npm run lint`
- `npm run typecheck`
- `npm run build`
- `npm run build:parity`
- `npm run check:parity`
- `npm run check:dist`
