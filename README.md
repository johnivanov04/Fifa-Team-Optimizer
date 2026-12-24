# FC 27 Team Optimizer

Imports an EA FC 27 Ultimate Team club export and recommends optimal lineups,
through a local web app or the CLI. See [PROJECT.md](PROJECT.md) for
architecture, roadmap and decisions.

## Current status: Phase 6B, local web app

- A validated club-data parser and CLI report (Phase 0).
- Provider-based imports with local, immutable club snapshots, comparisons and
  sync status (Phase 1).
- Metadata enrichment from local, provenance-tagged datasets (Phase 2).
- A chemistry engine with formations, lineup validation and explanations
  (Phase 3), checked in-game for the V1 configurations. See
  [docs/chemistry-rules.md](docs/chemistry-rules.md).
- Heuristic positional scoring with tactical profiles (Phase 4), plus
  opt-in enhanced scoring modes in the CLI and the web app (Phases 4B and
  4B-B): a conservative mode using consistency-checked detailed attributes,
  and an experimental mode that also uses strongly supported, clearly
  labelled inferred PlayStyles. Both use a frozen scoring reference, and the
  web app compares the three modes in a cross-evaluation matrix. Baseline
  stays the default. The scores are **not** measured gameplay performance.
  See [docs/meta-scoring.md](docs/meta-scoring.md).
- Exact lineup optimization (HiGHS MIP with a branch-and-bound fallback)
  (Phase 5). See [docs/lineup-optimization.md](docs/lineup-optimization.md).
- **A local web app** (Phases 6 and 6B): overview, club browser, lineup
  optimizer running in a worker thread, presets, interactive squad editing on
  the pitch (replace, lock, exclude, undo and restore, with honest labels),
  lineup comparisons, and saved squads and results that persist across
  restarts. See [docs/web-app.md](docs/web-app.md).
- **Live synchronization with EA is not available.** Imports read export
  files you supply. See [docs/integration-research.md](docs/integration-research.md).
- **No metadata source is bundled.** See [docs/metadata-research.md](docs/metadata-research.md).
- **DataFluxor metadata: club-scoped import prepared.** The provider's written permission
  for local caching and display is recorded in a git-ignored license file (fail-closed gate).
  `fc27-club import-plan` estimates requests without making any; `fc27-club datafluxor-import`
  is the only command that can make requests, and only with an explicit `--approve-requests`
  budget and a persistent request ledger. The web app reads the local cache only.
  See [docs/datafluxor-adapter.md](docs/datafluxor-adapter.md).
- An optional, **experimental** chemistry-adjusted objective (Phase 4C): each starter's score
  includes their equipped chemistry style's boosts at their own chemistry, from a local
  provider table that is **not verified in-game** (`fc27-club chemistry-styles`, then
  `optimize --objective chemistry-adjusted --chemistry-styles data/chemistry-styles.json`).
  See [docs/chemistry-adjusted-scoring.md](docs/chemistry-adjusted-scoring.md).
- **Experimental**, hypothetical chemistry-style recommendations (Phase 4D): the best compatible
  style per player, position and chemistry level, and an optional joint optimization of
  lineup and styles (`optimize --objective chemistry-adjusted --style-policy optimize`). It
  assumes every consumable is available, with no prices or inventory, and never changes your
  club data.
- A budget-constrained **transfer optimizer** (Phase 7A): the best XI from your cards plus
  affordable purchases from a local market file, jointly optimized with chemistry, with a budget
  frontier and price sensitivity (`fc27-club transfers`, or the **Transfers** page). Plans are
  hypothetical: nothing is bought or sold and your club data never changes. Choose between a
  synthetic **demonstration** market (`fc27-club market-demo`: fictional players with generated
  prices, labelled as such everywhere) and an **imported real market** (Phase 7B-A:
  `fc27-club datafluxor-market-import`, a bounded, approved retrieval of real cards and quoted
  console/PC prices; the web app only reads it). The two are never mixed. Real quotes default to
  the provider's per-card reads no older than 15 minutes; when none qualify, nothing is planned
  (Phase 7B-A2). Optimal means optimal within the supplied candidates. See [docs/transfer-optimization.md](docs/transfer-optimization.md).

## Install

Requires Node.js 22.12 or newer (developed on Node 24).

```sh
npm install
```

## Run the web app

```sh
npm run build && npm start      # production build at http://127.0.0.1:4127
npm run dev                      # development: API on 127.0.0.1:4127, open http://127.0.0.1:5173
```

Both bind to loopback only. In the app:

1. Open **My Club** and choose **Import file** (a club export `.json`).
   Enter the club's total card count so completeness can be confirmed.
2. Optionally declare Icon, Hero or Hall of FUT cards (in the player panel,
   or in **Settings** as JSON), after checking them in-game.
3. Open **Lineup Optimizer**, pick a preset (or adjust the settings) and
   choose **Generate XI**. Click any player for the analysis, replacements,
   or to lock them into the slot. Save the XI under **Saved Squads**.

Environment variables (optional): `FC27_PORT` (4127), `FC27_HOST`
(loopback only), `FC27_DATA_DIR` (`data`).

## Checks

```sh
npm run check        # typecheck (server + web), lint, format check, unit/integration tests, build
npm run test:e2e     # builds, then runs Playwright browser tests in system Chrome (synthetic data)
```

## CLI

```sh
npm run club:report -- data/club_sample.json --expected-total 500
node dist/cli/main.js import data/club_sample.json --expected-total 500
node dist/cli/main.js status
node dist/cli/main.js optimize --explain
```

The full command list is in [PROJECT.md](PROJECT.md#usage).

Club exports, snapshots, metadata, lineups, saved squads and screenshots
belong in `data/`, which is git-ignored. Never commit personal club data.
