# Self-hosted CLI review, light routing, and baseline policy coverage

## Goal

Let Argus use an installed local coding CLI for code review on trusted self-hosted runners, without sending repository tool access to that CLI. Also make docs-only and dependency-only PRs cheaper to review, and close the incremental-baseline policy freshness gap.

## Product Contract

- OpenRouter remains the default review provider.
- A new opt-in local-command provider supports built-in `claude-code` and `codex` presets plus an arbitrary command.
- The CLI receives only the prepared review prompt, diff, and bounded repo-index context on stdin. It runs in an empty temporary directory with no repository tools and a sanitized environment.
- Missing binaries, non-zero exits, timeouts, or invalid review JSON fail closed. Argus never silently falls back to OpenRouter.
- CLI review is allowed only on trusted self-hosted/private runs. Public and fork PRs are refused before any CLI spawn.
- Batch, repo tools, and confidence-model adjudication are disabled or unsupported for CLI review. Cost is reported as unknown unless the CLI reports it.
- Degradation is explicit in the report and sticky comment.
- Docs-only and dependency-only changes route to a light review profile. Classification happens before exclusions so dependency-only lockfile PRs are still reviewed.
- Source, workflow, config, policy, and mixed changes remain full reviews.
- Existing secret scanning, review rules, validation, verdict rules, and health gating still run.
- `skipped-by-design` remains limited to the disabled action and empty diff. Light review is a normal completed review with `clean` or `findings`.
- The incremental baseline marker is honored only when the prior commit's Argus review status records the current protocol hash. Missing or mismatched hashes force a full review.

## Architecture

### Baseline protocol binding

The findings commit status carries the protocol SHA-256 in its `target_url` query string. `fetchReviewedStatus` verifies both the Argus status context and the expected protocol hash. `resolveIncrementalBaseline` receives the active protocol hash and rejects a baseline when the status is absent, stale, or was produced under a different protocol. The sticky marker contract stays unchanged.

### Change-class routing

A pure classifier maps changed paths to `full`, `docs`, or `deps`. `docs` covers documentation text and docs images, excluding policy, agent instruction, workflow, and config paths. `deps` covers manifests and lockfiles only. The classifier runs before `partitionByExclude`. Light classes use the same review pipeline with a class-specific prompt and all files retained. A config/action switch can disable light routing.

### Local CLI provider

A `CliReviewClient` implements the existing `VisionClient.complete` seam. It builds the canonical prompt from the existing message builder, spawns the selected command with stdin, clears environment variables except a minimal allowlist plus explicitly configured values, runs in an empty temp directory, and parses the same JSON review schema. Provider selection lives in config and action inputs. The OpenRouter API key is optional when a CLI provider is selected.

## Failure and safety rules

- Public repos, fork heads, `pull_request_target`, and untrusted config cannot enable the CLI provider.
- Command strings reject shell operators and are parsed as executable plus arguments, never through a shell.
- Intake, prompt, diff, and stdout are bounded.
- CLI stderr is surfaced only as bounded diagnostics, never as review findings.
- Any provider error marks the review `did-not-run` with a typed cause and fix hint.
- No repository credentials, GitHub tokens, OpenRouter keys, or unrelated host secrets enter the child environment.

## Out of scope

- Browser-flow, rules, sandbox, and app lanes using local CLIs.
- Giving the CLI repository tools or filesystem access.
- Automatic OpenRouter fallback.
- Public or fork PR support for local CLI review.
