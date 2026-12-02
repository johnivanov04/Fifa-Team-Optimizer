# FC 27 Team Optimizer

Imports an EA FC 27 Ultimate Team club export and, in later phases, will recommend
optimal lineups. See [PROJECT.md](PROJECT.md) for architecture, roadmap and decisions.

## Current status: Phase 1 foundation

- A validated club-data parser and CLI report (Phase 0).
- Provider-based imports with local, immutable club snapshots, comparisons and
  sync status (Phase 1).
- **Live synchronization with EA is not available.** Imports read export files
  you supply. See [docs/integration-research.md](docs/integration-research.md).

```sh
npm install
npm run check        # typecheck + lint + format check + tests + build
npm run club:report -- data/club_sample.json --expected-total 500
npm run build && node dist/cli/main.js import data/club_sample.json --expected-total 500
node dist/cli/main.js status
```

Club exports belong in `data/`, which is git-ignored. Never commit personal club data.
