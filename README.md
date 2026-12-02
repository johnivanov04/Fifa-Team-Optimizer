# FC 27 Team Optimizer

Imports an EA FC 27 Ultimate Team club export and, in later phases, will recommend
optimal lineups. See [PROJECT.md](PROJECT.md) for architecture, roadmap and decisions.

## Current status: Phase 0

A validated club-data parser and CLI report.

```sh
npm install
npm run check        # typecheck + lint + format check + tests + build
npm run club:report -- data/club_sample.json --expected-total 500
```

Club exports belong in `data/`, which is git-ignored. Never commit personal club data.
