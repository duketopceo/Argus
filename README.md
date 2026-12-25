<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/brand/export/lockup-dark.svg" />
    <img src="assets/brand/export/lockup-light.svg" alt="Argus" width="240" />
  </picture>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/argus-reviewer-e2e"><img src="https://img.shields.io/npm/v/argus-reviewer-e2e" alt="npm version" /></a>
  <a href="https://github.com/duketopceo/Argus/actions/workflows/ci.yml"><img src="https://github.com/duketopceo/Argus/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-blue" alt="AGPL-3.0 license" /></a>
  <a href="https://github.com/duketopceo/Argus/security/policy"><img src="https://img.shields.io/badge/security-policy-orange" alt="security policy" /></a>
</p>

**Argus reviews your pull request, runs your real app in a browser, and posts a verdict with its exact cost.**

It is a GitHub Action and a CLI. It runs on your infrastructure with your own OpenRouter key: no hosted service, no telemetry, no per-seat pricing. AGPL-3.0 licensed.

## Get started

From a checkout of your GitHub repository, with `git` and the GitHub CLI (`gh auth login`) set up:

```bash
npx -p argus-reviewer-e2e argus-reviewer init --pr
```

This opens a pull request that adds the Argus workflows, a config and a smoke test. Nothing runs until you merge it.

In an interactive terminal, the command first verifies your OpenRouter key and configured models (metadata only, no model calls), can mint a key with a `$5` limit and 30-day expiry through OpenRouter auth, offers to save the repository secret after explicit confirmation, and runs a billed first-review receipt before opening the PR. A failed receipt or secret write still opens the PR but exits nonzero. A hard key/model failure or cancelled auth stops before any branch or PR mutation. Local shell runs still need their own `OPENROUTER_API_KEY` even after the repository secret is saved.

Noninteractive `init --pr` runs (piped stdin, stdout not a terminal, or CI) skip all of that: they never read your key, prompt, fetch key metadata, or run a review. Noninteractive plain `init` only checks whether `OPENROUTER_API_KEY` is set and never prints or sends its value. Then:

1. Confirm `OPENROUTER_API_KEY` is configured as a repository secret. The interactive flow may already have written it; otherwise add it with the link in the PR or `gh secret set OPENROUTER_API_KEY --repo owner/name`.
2. Review and merge the PR. Every pull request after that gets a review.

The npm package is `argus-reviewer-e2e`; `argus-reviewer` is its command. Before the package is installed, `npx` needs `-p argus-reviewer-e2e` to find it (there is no npm package named `argus-reviewer`). `init --pr` uses your own `git` and `gh`, so your credentials do the pushing. Optional flags: `--repo owner/name` (must match the checkout's `origin`) and `--branch <name>` (default `argus/onboarding`). It never overwrites existing files and reports the existing PR instead of opening a second one. Details, defaults, what is sent to the model provider, and troubleshooting: [`docs/onboarding.md`](docs/onboarding.md). Run `npx -p argus-reviewer-e2e argus-reviewer doctor` for a read-only diagnosis of config, key, models, and repository secret age.

### Manual setup

To write the files into your working tree instead of opening a PR:

```bash
npm i -D argus-reviewer-e2e      # the package; the command is argus-reviewer
npx argus-reviewer init          # config, a smoke test, and the PR workflow
```

<img src="docs/assets/demo/init.gif" width="1100" alt="Terminal: argus-reviewer init writes the config, a smoke test and two workflow files, then checks the environment. The OpenRouter key is reported as not set, Playwright chromium is found, and the default lane is code review." />

`init` checks your environment and tells you what is missing. In an interactive terminal it also runs the key authorization, preflight, optional repository-secret setup, and first-review receipt described above. Add `OPENROUTER_API_KEY` to your shell and to the repository secrets, commit the files, and every pull request gets a review.

A GitHub App that opens the onboarding PR on install is live for self-hosting — register your own and it opens the same PR `init --pr` does: [`docs/self-host-app.md`](docs/self-host-app.md). A hosted public App is pending registration; see [`docs/onboarding.md`](docs/onboarding.md).

Record a browser flow once, then replay it on every run:

```bash
npx argus-reviewer record "add an item and check out" --url http://localhost:3000
npx argus-reviewer run
```

A replay that matches the recorded page makes no model call and costs $0. This cast replays a recorded checkout flow with no API key set at all:

<img src="docs/assets/demo/run-cache-hit.gif" width="1100" alt="Terminal: cat shows a test that clicks Place order and asserts the order is confirmed. argus-reviewer run passes it from the cache: passed, 1 of 1 tests, total $0.000000 of a $1.00 budget." />

## What lands on your PR

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/hero-dark.png" />
  <img src="docs/assets/hero-light.png" alt="The Argus sticky comment from a real review run: verdict needs changes, 3 findings with suspected proof and none reproduced, review lane failed, flow lane skipped, metered spend $0.000739." />
</picture>

One sticky comment that updates on every push:

- **Verdict:** approve or needs changes, with each finding linked to a source line.
- **Inline comments:** one batched review, sorted by severity. A finding can carry a `suggestion` block you apply in one click.
- **Proof level:** each finding says whether it is suspected or reproduced. Argus requests changes only for reproduced or adjudicated blockers; everything else stays advisory. `requestChanges: false` keeps it advisory always.
- **Lanes and cost:** what ran, what did not and why, and the dollar cost of the model calls.

The comment is not a GitHub review, so on its own it does not satisfy a required-approval rule. To have Argus submit a real review, supply `approval-token` (a GitHub App token, or a PAT from an account that is not the PR author). An approve also needs `approval-evidence` and a green `approval-check` on the head commit. Details: [`docs/approval-token.md`](docs/approval-token.md).

## Four lanes

`argus-reviewer verify` runs the lanes you select and writes one `run-manifest.json`, which the PR comment renders.

Beside it, verify writes `report.html`: an offline evidence report with the verdict, each lane, findings with suggestions, the flow step timeline, heals and the spend ledger. It is one self-contained file (inline styles, fonts and icons, no network requests), follows your light or dark setting and prints cleanly. It lands at `argus-reviewer-report/report.html` (or your `report-dir`). The action does not upload it; add an upload step for the report directory, and the PR comment footer names the path inside that artifact:

```yaml
- uses: actions/upload-artifact@v4
  if: always()
  with:
    name: argus-reviewer-report-${{ github.run_id }}-${{ github.run_attempt }}
    path: argus-reviewer-report/
```

| Lane | Select with | What it does |
|---|---|---|
| review | default | Reviews the diff and posts findings and a verdict |
| flow | `--flow` (action input `run`) | Replays recorded browser flows, cache first |
| app | `--app --task "..."` plus `--expect-text`, `--expect-url` or `--expect-selector` | Runs one directed task against your live app and checks the expected state |
| a0 | `--a0` (action input `a0`) | Hands the task to your own Agent Zero host in a sandboxed child environment. A finished delegation reports inconclusive, never passed, because the agent's answer is self-reported |

A lane that cannot run says so. Here the review lane has no pull request to read, so it reports skipped with the reason, and the flow lane replays from the cache:

<img src="docs/assets/demo/verify.gif" width="1100" alt="Terminal: argus-reviewer verify --flow. The review lane is skipped because there is no pull request in context; the flow lane passes; total $0.000000 of a $1.00 budget." />

## Status legend

Every lane, in the comment and in the terminal, reports one of six statuses:

| Glyph | Status | Meaning |
|---|---|---|
| `●` | passed | The lane ran and its checks held |
| `⊘` | failed | The lane ran and found a problem |
| `◐` | inconclusive | The lane ran, but its evidence cannot settle the answer |
| `⊖` | blocked | A policy stopped the lane |
| `◌` | unavailable | The lane could not run: a missing key, tool or host |
| `–` | skipped | The lane was not selected, or had nothing to work on |

## Cost

Every OpenRouter call is metered from the provider's per-call price and totaled in the comment. The review in the image above cost **$0.000739**. A flow replay that matches its cache costs $0. `budgetUsd` caps each run (default $1.00; raise it, or set `0` to run uncapped, which logs a warning), and you choose the model for each job (`model`, `code_model`, `escalation_model`).

The action tags every call with `ARGUS_REVIEWER_TRACE` (repository, PR, commit, run), so spend can be attributed per review. See [`docs/quickstart.md`](docs/quickstart.md) for the `openrouter` config block.

## Security

Argus treats pull request content as hostile. Untrusted checkouts never execute config code, fork PRs are gated behind the `argus-probe` label, secrets are filtered from model input and comment output, and the probe sandbox runs with no network and a read-only filesystem. The hosted App and Worker never hold your OpenRouter key; the local CLI reads it for setup checks and reviews and sends it to `gh` over stdin only after confirmation. Threat model: [`SECURITY.md`](SECURITY.md).

## Configuration

`argus-reviewer.config.ts` (or `argus-reviewer.config.json`):

```ts
import { defineConfig } from 'argus-reviewer-e2e'

export default defineConfig({
  model: 'google/gemini-2.5-flash-lite',          // vision: grounding and actions
  code_model: 'deepseek/deepseek-v4-flash',     // diff review
  escalation_model: 'anthropic/claude-sonnet-4',  // risky or complex findings
  budgetUsd: 1.0,                                 // per-run cap in USD; default 1, 0 = unlimited
  target: { url: 'https://your-app.example.com' },
  testsDir: 'e2e',
  reportRetention: 20,                            // archived manifests to keep
})
```

Code review skips generated, fixture and vendored paths by default (`dist/**`, `fixtures/**`, `tests/goldens/**`, lockfiles, `*.generated.*`, `assets/brand/export/**`). Set `review: { exclude: [...] }` to replace that list (`[]` excludes nothing). The sticky comment's Diagnostics fold says how many files were left out.

Nit-severity findings consolidate into a fold on the sticky comment rather than posting inline (`review: { nitsInline: true }` restores one comment each). They stay counted in `code-review.json`'s `findings` either way.

Large PRs are reviewed in chunks (about 6k tokens of diff each, grouped by directory; a single oversized file is split at hunk boundaries) and the findings are merged. The review summary says how many chunks and files were reviewed. When `codeReviewBudgetUsd` cannot cover the next chunk, the run stops before spending it and the summary lists how many files went unreviewed.

Batch mode: `review: { mode: 'batch' }` (or `--mode batch`, or `ARGUS_REVIEW_MODE=batch`; default `realtime`) sends all chunks through OpenRouter's async Batch API instead of one call each. It is slower (minutes; a probe took about six) and is polled until `review.batchTimeoutMs` (default 480000, kept inside the 15-minute job timeout). On failure, timeout, or a single errored request, Argus falls back to realtime for the affected chunks. Cost is metered from the batch usage, and `code-review.json` records `batch.used` / `batch.fellBack`.

Models and timeouts: realtime review uses `code_model` (default `deepseek/deepseek-v4-flash`: cheap but noisier, so the validate step and severity gating stay on). Batch uses `review.batchModel` (`--batch-model`, `ARGUS_BATCH_MODEL`; default `deepseek/deepseek-v4.1-flash:batch`, or `<code_model>:batch` when that model is known to have a batch endpoint). Batch is the recommended mode for large PRs. `review.requestTimeoutMs` (`ARGUS_REQUEST_TIMEOUT_MS`; default 120000, max 900000) is the per-request timeout; raise it for reasoning models such as `deepseek/deepseek-v4.1-flash`. To keep the previous review model, set `code_model: 'deepseek/deepseek-v4.1-flash'` with `review: { requestTimeoutMs: 600000 }`.

Full shape: [`src/config.ts`](src/config.ts). Setup walkthrough: [`docs/quickstart.md`](docs/quickstart.md).

## Contributing

The repository also has a terminal view (`npm run watch`) and a desktop dashboard (`npm run app`). They are contributor tools: they run only from a clone of this repository, and the npm package does not ship them. The casts above are recorded by `npm run demo:record` (see `scripts/demo-record.mjs`). Guidelines: [`CONTRIBUTING.md`](CONTRIBUTING.md).

## License

AGPL-3.0. Free to use and modify, including privately. If you host or distribute a modified version, you must publish your source under the same license. See [`LICENSE`](LICENSE). Using Argus to test your own code does not put that code under the AGPL.

Releases up to and including v0.5.0, including the `argus-reviewer-e2e` npm package versions 0.4.1 to 0.5.0, were published under the MIT License and remain available under MIT.
