# Onboarding

Argus runs in your GitHub Actions with your own OpenRouter key. Onboarding a repository means adding two workflow files, a config and a smoke test, then ensuring one repository secret exists. There are three paths.

| Path | Status | What you do |
|---|---|---|
| CLI `init --pr` | Available now | Run one command, optionally verify or mint a key and save the secret, merge the PR |
| GitHub App (hosted) | Built; pending public registration | Install the App on selected repos; it opens the same onboarding PR |
| Self-hosted App | Available now | Register and run your own copy of the App — [`self-host-app.md`](self-host-app.md) |

Plain `argus-reviewer init` (writes the files into your working tree) remains the manual path. From 0.6.0, the first run in an interactive terminal ends with a three-second animation; press any key to skip it, or turn it off with `--no-splash` or `ARGUS_NO_SPLASH=1`.

## Path 1: CLI `init --pr` (available now)

Run from a checkout of the repository you want to onboard. You need `git` and the GitHub CLI, authenticated (`gh auth login`).

```bash
npx -y github:duketopceo/Argus init --pr
```

This runs the current `main`. The npm package has the same command from 0.6.0.
Do not set up with npm 0.5.0 or earlier: those versions have no guided setup and
write a workflow that fails before the review starts.

Options:

- `--repo <owner/name>`: confirms the target. It must match the checkout's `origin`; it cannot redirect the push.
- `--branch <name>`: branch to use. Default `argus/onboarding`.
- `--force` cannot be combined with `--pr`.

What it does:

1. Reads the `origin` remote to find the repository, and asks `gh` whether an open PR from the branch already exists. If one does, it prints that PR and stops.
2. Refuses to overwrite files. If any file it would add already exists, it lists them and stops. An existing `argus-reviewer.config.*` or `vision-e2e.config.*` is kept and left out of the PR.
3. Commits the scaffold on a new branch from `origin/<default branch>` inside a temporary git worktree (your checkout is not touched), pushes it, and opens the PR with `gh pr create`.

Files added: `argus-reviewer.config.ts`, `tests/argus/smoke.test.ts`, `.github/workflows/argus-reviewer.yml`, `.github/workflows/argus-mention.yml`.

The generated workflows use `pull_request` (never `pull_request_target`), `persist-credentials: false`, a pinned action SHA and explicit least-privilege `permissions`. The mention workflow checks out the base ref, not the PR head.

Without a terminal to ask in, such as CI or a pipe, plain `init` writes the files and lists what is missing:

<img src="assets/demo/init.gif" width="1100" alt="Terminal: argus-reviewer init writes the config, a smoke test and two workflow files, then checks the environment. The OpenRouter key is reported as not set, Playwright chromium is found, and the default lane is code review." />

### Interactive onboarding

Interactive mode runs only when both stdin and stdout are terminals and neither `CI` nor `GITHUB_ACTIONS` is set. A CI pseudo-TTY, piped stdin, or redirected stdout stays noninteractive. Noninteractive `init --pr` keeps the original workflow: scaffold files in a PR, does not prompt, read `OPENROUTER_API_KEY`, fetch key metadata, or run a model, and lets the PR checklist link to the secret page. Noninteractive plain `init` writes local scaffold files, checks only whether `OPENROUTER_API_KEY` is set, and never prints or sends the value.

In an interactive terminal, plain `init` writes the scaffold first, then loads config and runs the onboarding flow. Interactive `init --pr` runs the flow after its existing-PR, overwrite, flag, and base checks, before creating a branch, worktree, commit, push, or PR:

1. **Key.** Use an existing nonempty `OPENROUTER_API_KEY` from the shell. Otherwise, if a GitHub origin and authenticated `gh` are available, start OpenRouter PKCE authorization. The browser callback uses loopback on `127.0.0.1`; SSH sessions or a loopback timeout fall back to pasting the authorization code. Minted keys request a `$5` limit and a 30-day expiry. If secret setup is unavailable, the command warns that a minted key will be session-only and asks before continuing (default no). Cancelling authorization exits 0. Exchange failure exits 1. Scrolling progress says metadata checks make no model calls.
2. **Preflight.** Read-only checks validate the key, configured key limit/expiry metadata, and the configured review models: the effective code model, `review.lowRiskModel` when triage routes low-risk files and the model is set, and the batch model when batch review is enabled. A hard failure (for example an invalid key or missing configured model) stops before secret prompts or model construction and exits 1. Warnings proceed. One warning is always present for key checks: remaining key spend is shown when reported, but account credit cannot be verified, so a paid review may still fail with HTTP 402.
3. **Key summary and rotation.** On pass, the command prints the key source, limit and remaining spend, expiry or that none was reported, and rotation guidance: mint a new key in OpenRouter and replace `OPENROUTER_API_KEY` in the shell and repository secret before expiry.
4. **Repository secret.** With a GitHub origin and authenticated `gh`, the command lists secret names, then asks before writing `OPENROUTER_API_KEY`. The prompt names the host, `owner/repo`, secret name, key source, and key limit/remaining. If the secret already exists, a separate confirmation says the existing value is overwritten and cannot be recovered (default no). The value goes to `gh secret set` over stdin only — never argv or the child environment — and `gh` receives an allowlisted child environment without `OPENROUTER_API_KEY`. A failed list skips the write. A failed write still runs the receipt, opens the PR in `--pr` mode, and exits nonzero. Declining is not a failure. If `OPENROUTER_API_KEY` already exists and replacement is declined, it is left unchanged and reported as configured. Otherwise, for a minted key the command reports that the secret is not set, the key is session-only and discarded after the command, and gives dashboard and `gh secret set` recovery steps. After a successful write, local shell runs still need their own `OPENROUTER_API_KEY`.
5. **First-review receipt.** The command prints that receipt is billed, then runs the normal local code-review path with the in-memory key and tries the last commit's nonempty diff first, then working-tree changes. Secret-like untracked or unborn files (`.env*`, `*.pem`, `*.key`, `id_rsa*`, `id_ed25519*`, `credentials*`, `.npmrc`, `.netrc`) are omitted from a receipt working-tree diff. Outside a git repository, or with no changes, receipt is skipped as success. The receipt reports verdict, finding count, cost, and latency. A `needs changes` verdict or a mid-run budget cap with completed calls is not a failure. A cap that stops the review before any code chunk was reviewed prints `receipt not produced` with a cause and fix and exits nonzero. Receipt errors exit nonzero; in `--pr` mode the PR still opens. Local scaffold writes remain after a failure.
6. **PR body in `--pr` mode.** A confirmed write marks the repository-secret checklist item checked, reports it as written by this run, and adds rotation guidance when key expiry or a minted key was reported. An existing secret left unchanged is reported as unchanged, without rotation guidance. A declined, skipped, or failed write keeps the add-secret checklist. If the checkout already had a local config, the command omits that config from the PR and warns about it; review the PR diff and commit any intended config change separately after merging. Existing PRs are reported before the flow runs.

### Local CLI custody

The hosted Argus App and Worker never hold, see, proxy, or log your OpenRouter key. The local CLI reads the key for terminal setup checks and reviews. An existing shell key stays in your shell environment; a minted key is held in memory and persists only as a repository secret after confirmation. After confirmation, the local CLI sends the key to `gh` over stdin only. The PR itself contains no key value.

## Path 2: GitHub App (hosted — pending registration)

The App is a thin onboarding and identity layer: you install it on selected repositories and it opens the same onboarding PR that `init --pr` does, generated from the same scaffold module so the two cannot drift. The App and its webhook Worker are built and the Worker is deployed; the public App registration is pending — the install link lands when it is listed. Until then, use Path 1 or self-host (Path 3).

Known v1 limits: `repository_selection: all` delivers no repo list (the install is a no-op — pick *selected repositories*); more than ~3–4 fresh repos in one delivery are `deferred` with no retry queue — re-add them or run `init --pr` there.

The boundary is fixed and stated in [`SECURITY.md`](../SECURITY.md): the App and its webhook Worker never hold an OpenRouter key, never check out or run customer code, and never run reviews. Reviews keep running in your Actions with your key. A later, optional phase may add a bot identity and check runs; the fork pull request trust rules would not change.

## Path 3: self-hosted App (available now)

For organizations that will not install a third-party App: `app/register/manifest.mjs` generates a one-page form that registers the same App under your own account, and `app/worker/` deploys as its webhook Worker on your own Cloudflare account. Full walkthrough: [`self-host-app.md`](self-host-app.md).

## Secrets checklist

- [ ] `OPENROUTER_API_KEY` as a repository secret (Settings, Secrets and variables, Actions). Interactive `init` may have written it after confirmation. Direct link: `https://github.com/<owner>/<repo>/settings/secrets/actions/new?name=OPENROUTER_API_KEY`, or `gh secret set OPENROUTER_API_KEY --repo <owner>/<repo>` from your own terminal. Local shell runs still need their own `OPENROUTER_API_KEY`.
- [ ] Optional, only if you want Argus to submit real approving or change-requesting reviews: a GitHub App token and the `approval-evidence` and `approval-check` inputs. See [`approval-token.md`](approval-token.md) and [`github-app.md`](github-app.md).
- [ ] Optional, for flow heal write-back PRs and generated-spec PRs: flip `contents: read` to `write` in the workflow's job permissions, set the `heal-writeback: 'pr'` action input and/or `review.generateTests.enabled: true` in the trusted config. See "Flow heal write-back" and the `@argus generate` section in [`quickstart.md`](quickstart.md).
- [ ] Do not commit keys to the config or test files. Values in `secrets` are interpolated into test steps and sent to the target app.

## Doctor

`npx -y github:duketopceo/Argus doctor` is read-only diagnosis. It never prompts, opens a browser, authorizes a key, writes files, changes GitHub state, runs a review, or spends money. It reports config trust and load status, repository/origin detection, `gh auth` status, whether `OPENROUTER_API_KEY` is present without printing it or its prefix, repository secret presence and `updatedAt` age, and with a key runs the same metadata preflight (no model calls).

- Recent repository secret: PASS, with a note that the stored value cannot be validated. Missing secret, unreadable list, unknown `updatedAt`, or older than 30 days: WARN.
- No key: WARN and `Live checks skipped: no OPENROUTER_API_KEY.`, exit 0.
- Hard preflight failure: exit 1. Warnings alone exit 0.
- Untrusted checkout: project TypeScript config is never executed and a WARN is printed. Invalid config fails before any fetch.
- `gh secret list` runs with an allowlisted environment that omits `OPENROUTER_API_KEY`.

## What is sent to the model provider

From the checklist `init` prints and puts in the PR body (`scaffoldChecklist` in `src/onboarding/scaffold.ts`): PR diffs, page screenshots and DOM snapshots, and review prompts, sent through your OpenRouter key. Do not run it against pages containing secrets or personal data you are not willing to share with the provider you configure ([`SECURITY.md`](../SECURITY.md)). There is no hosted Argus service and no telemetry in this path.

## Defaults

Verified against `src/config.ts` and `src/onboarding/scaffold.ts`.

| Setting | Default |
|---|---|
| Budget | The scaffolded `argus-reviewer.config.ts` sets `budgetUsd: 1`, a $1 per-run cap. Replays served from the cache cost $0. The same $1 cap is the built-in default, so a config without `budgetUsd` is capped too. The action input `budget-usd` (env `ARGUS_BUDGET_USD`) overrides it; raise it with a larger number, or set `0` to run uncapped (Argus logs a warning). |
| Review model (realtime) | `code_model: 'deepseek/deepseek-v4-flash'` |
| Batch model | `review.batchModel`, default `deepseek/deepseek-v4.1-flash:batch` (or `<code_model>:batch` when that model is known to have a batch endpoint) |
| Review mode | `review.mode`: `realtime` (default) or `batch`. Also `--mode` and `ARGUS_REVIEW_MODE`. |
| Per-request timeout | `review.requestTimeoutMs`, default 120000 ms, maximum 900000 (`ARGUS_REQUEST_TIMEOUT_MS`) |

To change any of these, edit `argus-reviewer.config.ts`. Batch mode and timeouts are explained in [`quickstart.md`](quickstart.md#batch-mode).

## Stop or uninstall

- Remove `.github/workflows/argus-reviewer.yml` and `.github/workflows/argus-mention.yml`, or
- delete the `OPENROUTER_API_KEY` repository secret (reviews stop, nothing else changes).
- Optionally delete `argus-reviewer.config.ts` and `tests/argus/`.

If you have not merged the onboarding PR, close it and delete the branch; nothing has run.

## Troubleshooting

- **`could not query pull requests with gh`**: `gh` is not installed or not authenticated. Install the GitHub CLI and run `gh auth login`.
- **`this checkout has no GitHub remote named origin`**: add one, for example `git remote add origin https://github.com/<owner>/<name>.git`.
- **`--repo ... does not match this checkout's origin`**: run the command from a checkout of that repository, or drop `--repo`.
- **`refusing to overwrite existing files`**: one or more scaffold files already exist. Move or delete them, or run plain `argus-reviewer init`, which keeps your versions unless you pass `--force`.
- **Branch already exists**: if an open PR exists for the branch, the command prints it and stops. If only the branch exists on the remote, it reuses the branch and opens the PR. If it exists only locally, it pushes it and opens the PR. Use `--branch <name>` to pick a different one.
- **`could not determine the default branch`**: run `git remote set-head origin --auto`.
- **`could not create the onboarding branch from origin/<base>`**: run `git fetch origin` and retry.
- **The review job fails at "Prepare pinned Argus runtime"**: npm 0.5.0 and earlier wrote a workflow with this fault. In both Argus workflow files, change the `duketopceo/Argus/action@...` line to `duketopceo/Argus/action@8a762ab45c49c23c0b8b482cc346385c47d4433f`.
- **A Dependabot or fork pull request gets no review**: GitHub does not give those runs your secrets, so Argus has no key. Depending on the version, the check shows as skipped or failed; a green "skipped" does not mean the code was reviewed. For Dependabot, add `OPENROUTER_API_KEY` to the repository's Dependabot secrets.
- **Reviews do not start after merging**: confirm the `OPENROUTER_API_KEY` secret exists on the repository and that Actions are enabled. Run `npx -y github:duketopceo/Argus doctor`; it reports secret presence/age and key/model metadata without printing the key.
- **Browser authorization did not return**: on SSH or when the local loopback callback times out, `init` falls back to pasting the authorization code. To cancel, leave the code blank. To skip OAuth, export an existing `OPENROUTER_API_KEY` in the shell and rerun, or create a key at `https://openrouter.ai/settings/keys` and run `gh secret set OPENROUTER_API_KEY --repo <owner>/<repo>`.
- **Key preflight failed**: a hard FAIL (invalid key, missing configured model, unavailable endpoint) stops before any secret write or model call. Check the printed Fix, replace an expired/revoked key, or adjust the configured model. The account-credit warning is expected even when key spend is reported, because account credit is unverified; paid review may fail with HTTP 402 until credit is added.
- **Secret replacement**: if `OPENROUTER_API_KEY` already exists, the command asks for a second confirmation before overwriting it because the old value cannot be recovered. Declining leaves the existing secret and your shell key alone. To replace it later, rerun `init` or run `gh secret set OPENROUTER_API_KEY --repo <owner>/<repo>`.
- **Minted key is session-only**: when no GitHub origin or authenticated `gh` is available, or secret setup was declined, the minted key is discarded when the command exits. Create a key in the OpenRouter dashboard or rerun in an authenticated repository checkout and confirm the secret write. Local shell runs always need their own `OPENROUTER_API_KEY`.
- **`init` is non-git**: receipt selection skips with a clear message and exits successfully; no PR or repository secret can be created. Run `init --pr` from a git checkout with a GitHub `origin` to open an onboarding PR, or use plain `init` for files and add the secret manually.
- **Post-merge settings differ from preflight**: when the checkout already has a local config, `init --pr` intentionally omits it from the PR and warns about it. Inspect the PR diff; commit any intended config change separately after merging.
- **Receipt skipped or empty**: no changes, an unborn/empty tree, or no git repository causes `receipt skipped` with the reason and is not a failure. A receipt stopped by a budget cap before any code chunk was reviewed instead prints `receipt not produced` with cause and fix and exits nonzero; raise the relevant budget cap or wait for its period reset.
