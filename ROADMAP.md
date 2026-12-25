# Roadmap

Where Argus stands. The latest published version is v0.5.0. Finished work that
is not released yet is under "Unreleased" in [`CHANGELOG.md`](CHANGELOG.md).

**Shipped**

- Review, flow and app lanes, with one PR comment that shows verdict, proof and cost.
- Probes: a sandboxed test that reproduces a suspected bug before Argus blocks on it.
- `init --pr`, incremental review, `scan`, and `@argus fix`.
- Agent Zero hand-off (`verify --a0`). It reports `inconclusive` by design,
  because the agent grades its own work.
- A self-hosted GitHub App that opens the setup pull request.

**Next**

- Policy loaded from the base branch, so a pull request cannot loosen its own
  review rules ([#238](https://github.com/duketopceo/Argus/pull/238)).
- Setup that ends with a real first review
  ([#241](https://github.com/duketopceo/Argus/pull/241)).
- Retry and fallback when a model times out on a large pull request
  ([#240](https://github.com/duketopceo/Argus/issues/240)).
- Hosted GitHub App: built, waiting for public registration.
- Spend alerts and caps across a whole organization
  ([#22](https://github.com/duketopceo/Argus/issues/22)). Per-run and per-host
  caps are on `main`.
- GitHub Enterprise Server first, then GitLab if there is demand
  ([#23](https://github.com/duketopceo/Argus/issues/23)).

**Not planned**

- A managed cloud version. Argus runs on your infrastructure with your key.
- Writing tests with CSS selectors.

Why these choices: [`STRATEGY.md`](STRATEGY.md). How Argus compares with other
reviewers: [`docs/competitive-review.md`](docs/competitive-review.md).
