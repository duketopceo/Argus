# Argus Roadmap

**Current as of 2026-12-25.** Main is at `5c782b4` after #237. This file is
the single orientation view; detailed units stay in the linked plans, and the
older overlay table is historical, not live.

## Definition of done

Argus is at the next stable milestone when all four are true:

1. **Review trust loop is closed.** Review health is visible on pull-request
   runs, policy is declarative on the base branch, and the confidence floor is
   enforced in the shipped reviewer. A skipped workflow is never green.
2. **First run reaches a receipt.** A new user can install, connect an
   OpenRouter key or BYOK key, write repository secrets only with confirmation,
   and receive a real first review on the last commit, falling back as planned.
   Receipt failure still opens the onboarding PR and reports the failure.
3. **Release and pin are current.** The merged work is versioned, changelogged,
   tagged, published, and `.github/workflows/argus-reviewer.yml` points at that
   release rather than v0.5.0.
4. **The frontier is explicit.** Remaining scale and ecosystem work is either
   scheduled with an owner or deliberately parked with a demand trigger.

## Now: land the rework stack

| Work | PR / branch | State on 2026-12-25 | Done when |
|---|---|---|---|
| Fail-closed review health (Idea 1) | #236 `feat/fail-closed-review-health` | Approved, merge conflict (`DIRTY`) | Rebased; tests pass; four outcomes; `argus-reviewer/health` is separate; explicit no-op only; workflow/job skip stays fail-closed; head move goes red |
| Declarative base-branch policy (Idea 2) | #238 `feat/base-branch-declarative-policy` | All normal checks green, `REVIEW_REQUIRED` | Human review accepted; base-commit policy load, protocol hash, and trust boundary verified |
| First-receipt onboarding (Idea 3) | #241 `feat/onboarding-first-receipt` | `CHANGES_REQUESTED` (CodeRabbit), Cursor requests human review | Valid review findings resolved; high-risk human review; full flow and receipt acceptance criteria pass |
| Init eye splash finish | #239 `feat/init-splash-finish` | Approved, `CLEAN` | Merged after final green check |
| Alert glance eye | #237 `feat/alert-glance-eye` | Merged (`5c782b4`) | Done |

The old pinned `argus-reviewer` check on these PRs runs v0.5.0. Its
below-confidence-floor findings are known noise; do not weaken current code or
configuration to satisfy that old check. The fix is the release-and-pin step
below.

## Next: release and pin

1. Merge #239 when green.
2. Rebase #236, resolve conflicts, rerun its tests, and merge.
3. Land #238 and #241 after human review; resolve only reproduced review
   findings.
4. Run the repository checks, the action contract, and a representative
   dogfood PR. Confirm the health outcome and blocker gate behave as designed.
5. Bump `package.json`, update `CHANGELOG.md`, tag the first release after
   v0.5.0, and publish through the release workflow.
6. Move `.github/workflows/argus-reviewer.yml` from v0.5.0 to the new tag.
   Confirm a pull-request run publishes `argus-reviewer/health`, and that a
   skipped-by-design disabled action is the only non-red no-op.

## Then: scale and ops backlog

These are the remaining units worth sequencing after the release gate.

| Priority | Unit | Scope | First slice |
|---|---|---|---|
| P1 | U9 Runner health dashboard | Show runner state without adding a server | Read `live.ndjson` first; add a desk panel before any GitHub runner API |
| P1 | U10 Org spend alerts and caps | Cross-run budget visibility with no server | Per-repo config plus a CI step summing prior run manifests |
| P2 | U11 GitHub Enterprise | Same GitHub API surface | GHE only; defer GitLab until there is demand and a test tenant |
| P2 | A0 verification follow-up | Keep the shipped `inconclusive` seam truthful | #53 was proven via #109; track upstream marketplace listing agent0ai/a0-plugins#572 |
| Parked | U12 MCP server | New protocol surface | Revisit only with named user demand |
| Parked | U13 Session replay viewer | New UI surface | Revisit only with named user demand |

## Plan and brainstorm ledger

- Fail-closed health, base policy, and first-receipt decisions:
  [`docs/plans/2026-12-25-0101-feat-onboarding-first-receipt-plan.md`](docs/plans/2026-12-25-0101-feat-onboarding-first-receipt-plan.md)
- Init eye splash:
  [`docs/plans/2026-12-24-001-feat-init-eye-splash-plan.md`](docs/plans/2026-12-24-001-feat-init-eye-splash-plan.md)
- Post-launch proof, execution-backed review, A0 depth, scale:
  [`docs/plans/2026-09-14-006-feat-post-launch-roadmap-plan.md`](docs/plans/2026-09-14-006-feat-post-launch-roadmap-plan.md)
- Competitive roadmap:
  [`docs/plans/2026-10-04-0003-feat-competitive-roadmap-plan.md`](docs/plans/2026-10-04-0003-feat-competitive-roadmap-plan.md)
- Review polish and scale:
  [`docs/plans/2026-10-07-1900-feat-review-polish-scale-plan.md`](docs/plans/2026-10-07-1900-feat-review-polish-scale-plan.md)
- Install pathway coverage and rollout:
  [`docs/plans/2026-10-08-001-feat-install-pathway-coverage-rollout-plan.md`](docs/plans/2026-10-08-001-feat-install-pathway-coverage-rollout-plan.md)
- Insight-first open-source review requirements:
  [`docs/brainstorms/2026-09-23-insight-first-open-source-review-requirements.md`](docs/brainstorms/2026-09-23-insight-first-open-source-review-requirements.md)

## Historical snapshot

Shipped before this roadmap: v0.4.x GitHub App onboarding and `init --pr`;
v0.5.0 nit consolidation, deterministic rules, `scan`, eval corpus, incremental
review, `@argus fix`, per-path instructions, `code-review --base`, keep-alive,
heal write-back, and the generated-spec lane. See [`CHANGELOG.md`](CHANGELOG.md)
for the authoritative history.

Working rule: each new phase gets a detailed plan under `docs/plans/` before
code; this file stays a short pointer plus live status so an agent can orient
in one read.
