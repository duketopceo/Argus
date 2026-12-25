# Self-hosted CLI review

Argus defaults to OpenRouter. On a trusted self-hosted runner you can select a
local coding CLI for the code-review lane instead, so review traffic stays on
your machine.

## Requirements

- A **private** repository, a **same-repository** pull request, and a trusted
  checkout. Fork PRs, `pull_request_target`, and public repositories are
  refused before the CLI starts.
- The CLI already installed and authenticated for the runner user.
- `review-provider: cli` and no `openrouter-api-key` requirement. Do not set
  `OPENROUTER_API_KEY` on the runner for CLI review.

## Action inputs

```yaml
- uses: duketopceo/Argus/action@<pinned-sha>
  with:
    review-provider: cli
    cli-review-preset: claude-code # claude-code, codex, or custom
    # cli-review-command: /usr/local/bin/my-agent --review
    # cli-review-timeout-ms: '300000'
```

| Input | Environment | Default |
|---|---|---|
| `review-provider` | `ARGUS_REVIEW_PROVIDER` | `openrouter` |
| `cli-review-preset` | `ARGUS_CLI_REVIEW_PRESET` | `claude-code` |
| `cli-review-command` | `ARGUS_CLI_REVIEW_COMMAND` | empty |
| `cli-review-timeout-ms` | `ARGUS_CLI_REVIEW_TIMEOUT_MS` | `300000` |
| `review-light-routing` | `ARGUS_REVIEW_LIGHT_ROUTING` | config default `true` |

For direct CLI use, config keys are `reviewProvider`, `cliReview.preset`,
`cliReview.command`, `cliReview.timeoutMs`, and `review.lightRouting`. Action
inputs set the corresponding `ARGUS_*` variables and take precedence over config.

## Presets and commands

- `claude-code`: `claude -p --output-format text`
- `codex`: `codex exec --skip-git-repo-check --sandbox read-only -`
- `custom`: requires `cliReview.command` / `cli-review-command`, parsed as an
  executable plus arguments. Argus never runs it through a shell; shell
  operators are rejected.

The CLI receives the normal review prompt on stdin: the prepared diff, bounded
repo-index context, policy rules, and JSON review schema. It runs in an empty
temporary directory with a minimal environment (`PATH`, `HOME`, `TMPDIR`,
locale, and platform basics). GitHub tokens, OpenRouter keys, and unrelated
host secrets are not passed.

## Limits and failure behavior

CLI review is code-review only. Batch API calls, repo tools, confidence-model
triage/adjudication, sandbox probes, and generated tests are disabled. The
report and sticky Diagnostics name those limits and mark billed cost as
unknown. A missing binary, non-zero exit, timeout, oversized output, or invalid
JSON fails closed as `did-not-run`; Argus never falls back to OpenRouter.

## Light routing

Docs-only and dependency-only pull requests use a smaller prompt. Classification
runs before `review.exclude`, so dependency-only lockfile PRs are still
reviewed. Docs changes keep documentation accuracy and link checks; dependency
changes focus on lifecycle scripts, registries, pinning, integrity, and
manifest/lockfile consistency.

Sensitive paths (`REVIEW.md`, `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`,
`SKILL.md`, `.github/`, `.claude/`, `.cursor/`, `.codex/`, workflows) and mixed
changes stay on the full prompt. Light review is still a completed review with
`clean` or `findings`; it is never `skipped-by-design`. Set
`review-light-routing: 'false'` or `review.lightRouting: false` to turn it off.

## Incremental baseline protocol binding

A sticky `argus:last-reviewed-sha` marker is honored only when the reviewed
commit has an `argus-reviewer` status whose `target_url` records the current
review protocol hash (`?protocol=<sha256>`). Missing or mismatched hashes force
a full review, so a policy change cannot inherit an older review baseline.
