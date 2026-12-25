---
title: "Init eye splash - Plan"
type: feat
date: 2026-12-24
artifact_contract: ce-unified-plan/v1
artifact_readiness: implementation-ready
product_contract_source: ce-plan-bootstrap
execution: code
---

# Init eye splash - Plan

## Goal Capsule

**Objective:** a person who runs `argus-reviewer init` in a capable terminal
meets Argus, the hundred-eyed watcher, for three seconds after the checklist.
Everyone else sees exactly what they see today.

**Means:** play the Blood-language eye, compiled to WebAssembly, from a small
TypeScript player (KTD1, KTD3).

**Authority:** the user's request, then `DESIGN.md`, then this plan.

**Stop conditions:** stop if the splash can change `init`'s files, output,
exit code or run in a pipe or CI job, or if any tested exit leaves the
terminal altered.

**Ships and finishes:** one PR to `main`. Do not merge, publish or release.

---

## Product Contract

### Summary

`init` ends with a full-screen animated eye for three seconds.
Small eyes wake as checks pass. Then the terminal is restored and the current
checklist prints unchanged.

### Problem Frame

`init` is the first thing a new user runs, and it is a plain list. The product
is named for Argus Panoptes, and nothing in the first run shows that.

### Key Decisions

- **Two registers** (session-settled: user-approved; chosen over relaxing
  A1 to make this the brand eye, which would touch every glyph and icon spec).
  Governs R8.
- **Play it in `init`, not at npm install** (session-settled: user-approved;
  install scripts are often disabled and must not take over a terminal).
  Governs R1.
- **Waking eyes report real checks** (session-settled: user-approved; chosen
  over a timer, which would claim progress that did not happen). Governs R3.

### Requirements

- **R1.** `argus-reviewer init` plays the splash once, after a new config
  is written and the checklist is printed. It does not play when the config
  already existed (session-settled: user-directed; replaces playing it first).
- **R2.** The splash is skipped unless every condition holds: stdin and stdout
  are terminals, no `CI` or `GITHUB_ACTIONS`, colour is on, the terminal
  reports at least 256 colours or has a `TERM` known to have 24-bit colour, the size is at least 60x20, and `--json`,
  `--no-splash`, `ARGUS_NO_SPLASH`, `ARGUS_NO_SPINNER`, `--pr` and `--help`
  are absent.
- **R3.** A quarter of the small eyes wake for each check that passes:
  OpenRouter key, Playwright browser, `gh` auth, Agent Zero.
- **R4.** Any key ends the splash at once. It ends by itself after three
  seconds. Mouse play extends it, to at most 20 seconds.
- **R5.** Every exit restores the main screen, cursor, mouse mode and raw mode.
  This covers a key, the timer, Ctrl+C, SIGTERM, SIGHUP and a render failure.
- **R6.** Ctrl+C during the splash ends the command as an interrupt. The setup
  is already complete.
- **R7.** After the splash, or when it is skipped or fails, `init` prints the
  same lines, writes the same files and returns the same code as before.
- **R8.** `DESIGN.md` records the eye as a splash-only exception. The Ocellus
  mark stays the product mark everywhere else.
- **R9.** The mouse aims the light. A click on the sky sends a ring of light,
  and a click on the eye makes it water.

### Acceptance Examples

- **AE1.** Covers R2, R7. `init | cat` contains no escape sequences.
- **AE2.** Covers R3. With no key, no browser, no `gh` and no Agent Zero, the
  caption stays at "0 of N eyes awake".
- **AE3.** Covers R5, R6. Ctrl+C mid-splash exits by SIGINT, restores the
  terminal and leaves the files and checklist in place.

### Scope Boundaries

- No change to the mark, glyphs, spinner, desk app, report or PR comment.
- No splash for `init --pr` or any other command.
- No new runtime dependency.

---

## Planning Contract

### Key Technical Decisions

- **KTD1. Embed the WASM as base64 in a generated TypeScript module.** This
  follows `src/report/brand-assets.generated.ts`. `tsc` then ships it, and
  `check:dist` guards it. A separate binary would need a copy step. Load it by
  dynamic import so other commands pay nothing.
- **KTD2. Commit the Blood source** under `assets/splash/`. The package is
  AGPL, so the source must travel with the binary. The generated module
  carries Blood's MIT notice because its standard library is compiled in.
- **KTD3. The WASM only draws.** It has no imports, so it cannot reach files,
  network or the terminal. TypeScript owns input, timing and restore.
- **KTD4. Play last.** `init` has nothing left to do, so the splash cannot
  delay or lose any of its work.
- **KTD5. Detect 24-bit colour with Node's `WriteStream.getColorDepth`.** The
  eye has no 16-colour form, so weaker terminals get the plain checklist.
- **KTD6. Re-raise signals after restoring**, so the shell sees the real
  cause. Raw mode turns Ctrl+C into byte 3, which is raised as SIGINT.
- **KTD7. Drop frames when stdout is backed up.** A slow SSH link then sees a
  lower frame rate instead of a growing delay.
- **KTD8. Take terminals through `CliDeps`.** An injected `out` disables the
  splash unless a test also injects a terminal, as `isTTY` does today.

### Assumptions

- 30 frames per second needs an exception to the 100 ms rule in DESIGN §10.
- `ARGUS_NO_SPINNER` signals a dislike of motion, so it also skips the splash.

---

## Implementation Units

### U1. WASM export and embedded module

**Goal:** one draw call that carries light, woken eyes and the latest click.
**Requirements:** R3, R9. **Dependencies:** none.
**Files:** `assets/splash/*`, `scripts/build-splash.mjs`,
`src/ui/splash-wasm.generated.ts`, `eslint.config.js` if needed.
**Approach:** extend `frame.blood` with click position and age, plus exports
that map a cell to eye units. Generate the module from the built `.wasm`.
**Test scenarios:** the module has no imports; a frame has the right rows and
columns; bad sizes return 0; a click changes the frame; 0 and 104 woken eyes
give captions of 0 and all.
**Verification:** `tests/unit/splash.test.ts`.

### U2. Player

**Goal:** play, listen, end and restore. **Requirements:** R2, R4, R5, R6, R9.
**Dependencies:** U1. **Files:** `src/ui/splash.ts`, `tests/unit/splash.test.ts`.
**Approach:** `splashAllowed` is pure. `playSplash` takes a terminal and a
promise of the passed-check count. It resolves when finished and never throws.
**Test scenarios:** each skip rule alone; key ends it; mouse reports do not,
even split across chunks; the timer ends it; restore is
written once after key, timer, Ctrl+C, signal and render failure; listeners
are removed.
**Verification:** `tests/unit/splash.test.ts`.

### U3. Hook into `init`

**Goal:** connect it with no other change. **Requirements:** R1, R3, R6, R7.
**Dependencies:** U2. **Files:** `src/cli/init.ts`, `src/cli/shared.ts`,
`tests/unit/cli.test.ts`.
**Test scenarios:** output is identical with and without the splash;
`--no-splash` works; a failing terminal still leaves a complete `init`.
**Verification:** unit tests, then a real pseudo-terminal run for AE1 to AE3.

### U4. Documentation

**Goal:** record the exception and the way to turn it off. **Requirements:** R8.
**Dependencies:** U3. **Files:** `DESIGN.md`, `docs/onboarding.md`,
`CHANGELOG.md`, `assets/demo/shell-profile.sh`.
**Test expectation:** none, prose only.

### U5. Terminal dry runs and output size

**Goal:** keep the eye smooth on slow links. **Requirements:** R2, R7.
**Dependencies:** U2. **Files:** `assets/splash/`, `src/ui/splash.ts`,
`tests/unit/splash.test.ts`.
**Approach:** send only the cells that differ from the screen, ignoring colour
changes of one step (4 of 255). Fall back to the 256-colour table. Both are in
Blood, with the light's motion and the waking eyes; TypeScript keeps only input,
timing and terminal state. Recognise foot, Ghostty, kitty, Alacritty and
WezTerm by `TERM`, because SSH usually drops `COLORTERM`.
**Verification:** a replay test compares the screen with whole frames; run the
packed tarball with `npx` across terminal settings, tmux, SSH and slow links.

---

## Verification Contract

- `npm run typecheck`, `npm run lint`, `npm run build`, `npm run check:dist`,
  `npm run check:parity`, `npm test`, `npm run smoke:dashboard`
- `npm --prefix app/worker test`
- `node scripts/consumer-smoke.mjs <tarball>` against the packed package
- Pseudo-terminal runs of the built CLI: key, timer, Ctrl+C, SIGTERM, SIGHUP

## Definition of Done

- R1 to R9 hold, and AE1 to AE3 were observed on the built CLI.
- Every Verification Contract command passes, or the PR names the exception.
- `dist/` is committed with the new files.
- No abandoned code remains in the diff.
