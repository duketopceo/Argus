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

**AI code review for your pull requests, with the exact cost on every review.**

Argus is a GitHub Action and a CLI. It runs in your own GitHub Actions with your own [OpenRouter](https://openrouter.ai) key (one account for many AI models). There is no hosted service, no telemetry and no seat price. It can also test your running app in a browser.

Came for the eye? [It's down here](#the-eye).

## Install

You need Node 20.19 or later, `git` and the [GitHub CLI](https://cli.github.com) (`gh auth login`). In your repository:

```bash
npx -y github:duketopceo/Argus init --pr
```

In a terminal, it walks you through setup:

1. Uses the `OPENROUTER_API_KEY` in your shell, or opens OpenRouter so you can create a key with a $5 limit. That key expires after 30 days, so replace it before then.
2. Asks before it saves that key as a repository secret.
3. Reviews your last commit, so you see a real result. This is billed to your key and capped at $1 by default.
4. Opens a pull request with the workflows, a config and a smoke test. It never overwrites a file.

Merge that pull request, and later ones from branches in your repository get a review. GitHub does not share secrets with pull requests from forks or Dependabot, so Argus cannot review those by default.

If you did not save a key in step 2, get one at [openrouter.ai/settings/keys](https://openrouter.ai/settings/keys) and run `gh secret set OPENROUTER_API_KEY`. To get the files in your working tree without a pull request, leave out `--pr`. Options, defaults and what is sent to the model provider: [`docs/onboarding.md`](docs/onboarding.md).

## What lands on your PR

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/hero-dark.png" />
  <img src="docs/assets/hero-light.png" alt="The Argus sticky comment from a real review run: verdict needs changes, 3 findings with suspected proof and none reproduced, review lane failed, flow lane skipped, metered spend $0.000739." />
</picture>

One comment that updates on every push:

- **Verdict:** approve or needs changes, with each finding linked to a source line.
- **Inline comments:** sorted by severity. Many carry a fix you apply in one click.
- **Proof:** a finding is marked suspected until something backs it up. Only a bug that a second model rates as likely, or that a test reproduced, can request changes. The reproducing tests are off by default.
- **Cost:** what ran, what did not and why, and what the model calls cost.

Inline comments arrive as a GitHub review, which can request changes. Argus never approves a pull request unless you set that up: [`docs/approval-token.md`](docs/approval-token.md).

## Cost

Argus is free. You pay OpenRouter for model calls, and GitHub for Actions minutes if your plan charges for them. The review above cost **$0.000739**. Each kind of check stops at $1.00 per run unless you change `budgetUsd`.

## Test your app in a browser

This part is optional. Record a flow (a series of steps in your app) once, then replay it on every run. It needs a browser, your app running, and `OPENROUTER_API_KEY` in your shell for the recording:

```bash
npm i -D argus-reviewer-e2e
npx playwright install chromium
npx argus-reviewer record "add an item and check out" --url http://localhost:3000
npx argus-reviewer run --url http://localhost:3000
```

A replay that still matches the page makes no model call and costs $0:

<img src="docs/assets/demo/run-cache-hit.gif" width="1100" alt="Terminal: cat shows a test that clicks Place order and asserts the order is confirmed. argus-reviewer run passes it from the cache: passed, 1 of 1 tests, total $0.000000 of a $1.00 budget." />

Argus calls each kind of check a lane. `argus-reviewer verify` runs the ones you pick and writes one offline HTML report:

| Lane | Select with | What it does |
|---|---|---|
| review | default | Reviews the diff and posts findings and a verdict |
| flow | `--flow` | Replays recorded browser flows |
| app | `--app --task "..."` plus an `--expect-*` check | Does one task in your live app and checks the result |
| a0 | `--a0` | Hands the task to your own [Agent Zero](https://agent-zero.ai) agent. It reports inconclusive, because the agent grades its own work |

Details: [`docs/quickstart.md`](docs/quickstart.md#the-verify-lanes--review--flow--app--a0).

## Configuration

`init` writes `argus-reviewer.config.ts`. These are the settings people change most, shown with their defaults:

```ts
import { defineConfig } from 'argus-reviewer-e2e'

export default defineConfig({
  code_model: 'deepseek/deepseek-v4-flash',       // reviews the diff
  model: 'google/gemini-2.5-flash-lite',          // reads the page in browser tests
  escalation_model: 'moonshotai/kimi-k2.5',       // backup for `model` in browser tests
  budgetUsd: 1.0,                                 // cap per run in USD; 0 = no cap
})
```

Every option: [`src/config.ts`](src/config.ts). Large pull requests, model choice and review rules: [`docs/quickstart.md`](docs/quickstart.md).

## Security

Argus treats pull request content as hostile. It never executes config code from a fork. Pull requests from branches in your own repository are trusted, so their `argus-reviewer.config.ts` runs in the job next to your key. The optional tests that reproduce a bug run in a sandbox with no network, and only trusted authors or a label can start them on a fork.

The diff goes to your model provider as it is, including any secret someone committed. Detected secrets are masked in what Argus posts. Threat model: [`SECURITY.md`](SECURITY.md).

## The eye

<img src="assets/showcase/eye.webp" width="720" alt="A terminal eye drawn in colored text characters follows a mouse pointer while a peacock tail of smaller eyes opens around it and changes color with each click." />

In Greek myth, Argus was the watchman with a hundred eyes. Hera moved them to the peacock's tail.

The eye is written in [Blood](https://github.com/anomalyco/blood) and compiled to WebAssembly. The clip is a longer showreel. When `argus-reviewer init` finishes, the same eye plays for three seconds without the peacock tail, and any key skips it. It is on `main` now and reaches npm with the next release. To see it today, in a color terminal of at least 60x20:

```bash
cd "$(mktemp -d)"
npx -y github:duketopceo/Argus init
```

That writes four setup files into a new temporary folder. If it asks about an OpenRouter key, press Enter to skip. Source: [`assets/splash/`](assets/splash/) for the terminal eye, [`assets/showcase/`](assets/showcase/) for the clip above.

## Contributing

The repository also has a terminal view (`npm run watch`) and a desktop dashboard (`npm run app`). They are contributor tools: they run only from a clone of this repository, and the npm package does not ship them. The casts above are recorded by `npm run demo:record` (see `scripts/demo-record.mjs`). Guidelines: [`CONTRIBUTING.md`](CONTRIBUTING.md).

## License

AGPL-3.0. Free to use and modify, including privately. If you distribute a modified version, or let others use one over a network, you must offer them its source under the same license. Using Argus on your own code does not put that code under the AGPL. See [`LICENSE`](LICENSE).

`main` is AGPL-3.0. Every npm release up to and including 0.5.0 is MIT and stays that way.
