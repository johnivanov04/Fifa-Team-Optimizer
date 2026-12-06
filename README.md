# FC 27 Team Optimizer

Imports an EA FC 27 Ultimate Team club export and, in later phases, will recommend
optimal lineups. See [PROJECT.md](PROJECT.md) for architecture, roadmap and decisions.

## Current status: Phase 2 enrichment engine

- A validated club-data parser and CLI report (Phase 0).
- Provider-based imports with local, immutable club snapshots, comparisons and
  sync status (Phase 1).
- Metadata enrichment of snapshots from local, provenance-tagged datasets,
  with coverage, unresolved-code and conflict reports (Phase 2).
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
```

Club exports and metadata datasets belong in `data/`, which is git-ignored. Never commit personal club data.
