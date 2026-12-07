# FC 27 Team Optimizer

Imports an EA FC 27 Ultimate Team club export and, in later phases, will recommend
optimal lineups. See [PROJECT.md](PROJECT.md) for architecture, roadmap and decisions.

## Current status: Phase 5 lineup optimization

- A validated club-data parser and CLI report (Phase 0).
- Provider-based imports with local, immutable club snapshots, comparisons and
  sync status (Phase 1).
- Metadata enrichment of snapshots from local, provenance-tagged datasets,
  with coverage, unresolved-code and conflict reports (Phase 2).
- A chemistry engine with formations, lineup validation and per-player
  explanations (Phase 3). **Not yet validated in-game.** See
  [docs/chemistry-rules.md](docs/chemistry-rules.md).
- Heuristic positional scoring and ranking with explanations, coverage
  reporting and tactical profiles (Phase 4). The scores are **not** measured
  gameplay performance. See [docs/meta-scoring.md](docs/meta-scoring.md).
- Exact lineup optimization (HiGHS MIP with a branch-and-bound fallback) over the snapshot's cards,
  with chemistry, locks, loans, managers and explanations (Phase 5). See
  [docs/lineup-optimization.md](docs/lineup-optimization.md).
- **Live synchronization with EA is not available.** Imports read export files
  you supply. See [docs/integration-research.md](docs/integration-research.md).
- **No metadata source is bundled.** No licensed source is available yet, and
  no numeric-code mapping is built in. See
  [docs/metadata-research.md](docs/metadata-research.md).

```sh
npm install
npm run check        # typecheck + lint + format check + tests + build
npm run club:report -- data/club_sample.json --expected-total 500
npm run build && node dist/cli/main.js import data/club_sample.json --expected-total 500
node dist/cli/main.js status
node dist/cli/main.js coverage latest --metadata data/metadata/my-dataset.json
node dist/cli/main.js formations
node dist/cli/main.js chemistry data/lineups/my-xi.json
node dist/cli/main.js rank-all --limit 5
node dist/cli/main.js optimize --explain
```

Club exports, metadata datasets and lineup files belong in `data/`, which is git-ignored. Never commit personal club data.
