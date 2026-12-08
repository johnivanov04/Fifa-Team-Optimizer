# FC 27 Ultimate Team Optimizer — Project Notes

Living document: architecture, roadmap, technical decisions, constraints and
open questions. Update it whenever one of those changes.

## Vision

Import a user's entire FC 27 Ultimate Team club and recommend the strongest
starting lineups, taking into account chemistry, the gameplay meta, attributes,
PlayStyles/PlayStyles+, Roles+/Roles++, positional eligibility and formation.
Later, recommend purchases and upgrades within a coin budget.

Full-club synchronization is a core requirement. Manual player entry and
screenshot recognition are not priorities.

## Roadmap

| Phase | Scope                                   | Status                                                                            |
| ----- | --------------------------------------- | --------------------------------------------------------------------------------- |
| 0     | Project foundation and club data parser | Complete                                                                          |
| 1     | Full-club synchronization               | 1A complete; 1B (live sync) blocked                                               |
| 2     | Player metadata enrichment              | Engine complete; awaiting licensed data                                           |
| 3     | Chemistry calculation engine            | Complete; V1 validated in-game (3 configurations)                                 |
| 4     | Meta and positional scoring engine      | Complete (heuristic; not outcome-validated)                                       |
| 5     | Lineup optimization algorithm           | Complete (B&B + HiGHS MIP; proven optimal on 554/1,000 synthetic clubs in ≤ 10 s) |
| 6     | Frontend and user experience            | Complete (6: local web app; 6B: interactive editing, persistence, presets)        |
| 7     | Budget-based transfer recommendations   |                                                                                   |
| 8     | Testing, deployment and release         |                                                                                   |

## Constraints

- Personal club data stays local. `data/` is git-ignored and must never be
  committed, logged to external services or copied into fixtures.
- Test fixtures are synthetic and anonymized (`test/fixtures/builders.ts`).
- No live EA requests, authentication, scraping or automated Web App
  interaction until permitted integration methods have been investigated
  (Phase 1 prerequisite).
- Do not fabricate player information. Unknown means `null`, not a guess.
- No numeric-code mapping without recorded evidence. No assumed offsets.
- Publicly reachable data (e.g. a shared FUT.GG club page) is not licensed
  data. It is never collected automatically.
- Minimal dependencies. Runtime: `zod` and `highs` (MIT, WebAssembly MIP
  solver, exact pin 1.15.4; justification and checks in
  `docs/lineup-optimization.md`), and `react`/`react-dom` for the web UI.
  Development: `vite`, `@vitejs/plugin-react`, `@playwright/test` (all
  exact pins).
- The web app binds to loopback only, accepts requests only from its own
  origin, never accepts filesystem paths from requests, and sends nothing to
  third parties (see `docs/web-app.md`).

## Architecture

```
src/
  raw/schema.ts          Zod schemas for EA's wire format (no interpretation)
  domain/player.ts       Normalized OwnedPlayer model
  domain/diagnostics.ts  Diagnostic type and codes
  parser/normalize.ts    One raw record -> OwnedPlayer | rejected | skipped (pure)
  parser/parseClub.ts    Envelope validation, multi-source merge, de-dup, completeness
  parser/util.ts         Small helpers (canonical JSON, path conversion)
  analysis/summary.ts    Aggregate statistics over OwnedPlayer[] (pure)
  providers/types.ts     ClubDataProvider contract, capabilities, SyncError
  providers/localFile.ts LocalFileProvider: user-supplied export files
  providers/mock.ts      MockClubProvider: synthetic paginated source (tests)
  snapshots/snapshot.ts  ClubSnapshot model, creation, validation schema, hash
  snapshots/store.ts     Immutable, atomic, owner-only file store
  snapshots/diff.ts      Snapshot comparison (added/removed/not seen/modified)
  sync/sync.ts           Run provider -> snapshot -> store; sync status
  metadata/model.ts      PlayerMetadata, CardMetadata, code domains, provenance
  metadata/schema.ts     Strict Zod validation for metadata dataset files
  metadata/codes.ts      Code tables (built-in: empty), conflict-aware resolution
  metadata/catalog.ts    Index over datasets by assetId/resourceId; ambiguity
  metadata/providers.ts  MetadataProvider contract, Local/Mock providers
  enrichment/enrich.ts   OwnedPlayer + catalog -> EnrichedPlayer (precedence rules)
  enrichment/report.ts   Coverage, unresolved codes, conflicts, missing fields
  chemistry/types.ts     Formation, lineup, profile, ruleset and result types
  chemistry/rules.ts     Versioned rulesets (FC27_RULESET) with per-rule evidence
  chemistry/formations.ts Formation registry with verification status
  chemistry/engine.ts    calculateChemistry: pure, deterministic scoring
  chemistry/validate.ts  Lineup validity (separate from scoring), loan policy
  chemistry/lineupFile.ts Lineup JSON schema; snapshot -> StartingLineup adapter
  scoring/types.ts       ScoringProfile, PlayerScore, components, coverage, explanations
  scoring/profiles.ts    Versioned weight profiles (balanced/counter/possession/defensive), validation
  scoring/engine.ts      scorePlayer, rankPlayers, comparePlayers, rankingSensitivity (pure)
  scoring/input.ts       OwnedPlayer (+ verified enrichment) -> ScoringCard
  scoring/lineup.ts      Intrinsic scores beside chemistry for a lineup (never combined)
  optimizer/types.ts     OptimizeRequest / OptimizationResult / RecommendedLineup
  optimizer/search.ts    Exact branch-and-bound (bounds, symmetry, fast set chemistry)
  optimizer/heuristic.ts Local-search incumbent (never reported as optimal on its own)
  optimizer/highs.ts     HiGHS MIP model (exact two-sided chemistry), solve, decode
  optimizer/optimize.ts  Validation, pre-checks, formations × managers, engine recheck, explanations
  optimizer/input.ts     OwnedPlayer + declared classifications -> OptimizerCard
  cli/run.ts             CLI logic with injected I/O (testable)
  cli/report.ts          `report` rendering (pure)
  cli/syncReport.ts      `import`/`snapshots`/`compare`/`status` rendering (pure)
  cli/metadataReport.ts  `metadata`/`enrich`/`coverage`/`unresolved`/`conflicts` rendering
  cli/chemistryReport.ts `formations`/`chemistry` rendering
  cli/scoringReport.ts   `profiles`/`score`/`rank`/`rank-all`/`compare-players`/`score-coverage`
  cli/optimizeReport.ts  `optimize` rendering
  cli/main.ts            Process entry point (only file touching fs/stdout)
  server/api.ts          Typed HTTP contract shared with the frontend (types only)
  server/validation.ts   Strict zod schemas for every request body
  server/http.ts         node:http server: routing, Host/Origin/CSRF checks, limits, static files
  server/app.ts          Application service: snapshots, imports, club view, jobs, squads
  server/club.ts         Card DTOs (verified values only) and club overview
  server/lineupService.ts XI evaluation and slot inspection with recalculated alternatives
  server/state.ts        Preferences, saved squads, history (data/app/, atomic, 0600)
  server/jobs.ts         JobManager: one worker, cancel flag, watchdog, terminate + recreate
  server/worker.ts       Worker thread: loads HiGHS once, runs optimizeLineups
  server/workerProtocol.ts Typed worker messages
  server/main.ts         Web server entry point (loopback only)
  index.ts               Public library API
web/                     React frontend (Vite): pages, components, pure lib/ (tested)
e2e/                     Playwright browser tests (system Chrome, synthetic data)
scripts/dev.mjs          One-command development (tsc --watch, API, Vite)
docs/                    Research notes and specs (integration-, metadata-research, chemistry-rules,
                         meta-scoring, lineup-optimization)
test/                    Vitest suites + synthetic fixture builders
data/                    Local, git-ignored club exports, snapshots, metadata datasets, lineups,
                         validation evidence, optimizer results
```

Data flow:

```
JSON text --(cli: JSON.parse)--> unknown
  --parseClubSources--> envelope check per source
    --normalizeItem (per record)--> OwnedPlayer + diagnostics
  --> de-dup by item ID, aggregate unknown fields, completeness
  --> ClubImportResult { players, rejected, skipped, diagnostics, counts, completeness }
  --summarizeClub--> ClubSummary --> text/JSON report
```

Phase 1 sync flow:

```
ClubDataProvider.importClub()  (LocalFileProvider | MockClubProvider | future authorized provider)
  --> ProviderImport { ok, result | error + partial, sourceRefs, expectedTotal }
  --runProviderImport--> exceptions contained as PROVIDER_ERROR
  --createSnapshot--> ClubSnapshot (outcome, completeness, players, hash)
  --SnapshotStore.save--> data/snapshots/<id>.json (atomic, immutable, 0600)
  --compareSnapshots / computeSyncStatus--> CLI
```

Phase 2 enrichment flow:

```
metadata dataset JSON --MetadataProvider (Local | Mock | future licensed)--> validated datasets + DatasetRef
  --> MetadataCatalog (players by assetId, cards by resourceId, code tables; conflicts -> ambiguous)
ClubSnapshot.players --enrichPlayers(catalog)--> EnrichedPlayer[] (owned record untouched)
  --buildEnrichmentReport--> coverage / unresolved / conflicts --> CLI
```

Layers depend only downward (`cli` → `sync` → `snapshots`/`providers` →
`analysis`/`parser` → `domain`/`raw`).
Later phases (chemistry, scoring, optimizer) should consume `OwnedPlayer`
only, never raw EA JSON, so the import format can change without touching them.

## Technical decisions

**TypeScript (strict) + Node ≥ 22, ESM.** Extra strictness on:
`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`,
`noPropertyAccessFromIndexSignature`. TypeScript is pinned to `~6.0` because
`typescript-eslint` 8.x does not support TS ≥ 6.1 / 7 yet.

**Zod 4 for runtime validation.** One source of truth for the raw format,
split into `REQUIRED_ITEM_SHAPE` and `OPTIONAL_ITEM_SHAPE`.

**Three-tier validation per record.**

1. _Required_ fields (id, itemType, assetId, resourceId, rating, positions,
   attributeArray): any failure rejects the record with an `error` diagnostic
   per issue. The record is kept in `result.rejected`, so nothing is silently
   dropped.
2. _Optional_ fields: validated one by one. A malformed value produces an
   `INVALID_FIELD` warning and is treated as absent; the card still imports.
   Optional fields present on every real card (`EXPECTED_OPTIONAL_FIELDS`)
   produce `MISSING_EXPECTED_FIELD` warnings when absent.
3. _Unknown_ fields are preserved verbatim in `OwnedPlayer.unknownFields` and
   reported once per field name (info).

**Null over guesses.** Missing market average → `null`, not 0. Missing
`untradeable` → `tradeability: "unknown"`. The only defaulting is
trait/role arrays → `[]`, because EA omits these keys when empty (observed:
cards carry `iconTraits` without `baseTraits` and vice versa; no empty arrays
are ever sent).

**Raw codes are not decoded.** Chemistry style, skill moves, weak foot,
preferred foot, gender, rarity, card subtype, PlayStyle and Role IDs are kept
as raw numbers in `*Code` / `*Id` fields. Decoding them is Phase 2
(metadata enrichment), where it can be verified against a reference source.
Fields whose meaning is unclear are kept under `OwnedPlayer.undocumented`
with EA's original names.

**Interpretations made (with evidence).**

| Interpretation                                           | Evidence                                                                                           |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `attributeArray` = PAC SHO PAS DRI DEF PHY               | Long-standing FUT convention; values consistent with positions (CBs high in slots 5–6).            |
| GK `attributeArray` = DIV HAN KIC REF SPD POS            | Slot 5 is markedly lower (speed-like) only on goalkeepers.                                         |
| `playStyle` = chemistry style, **not** PlayStyles        | Value is the same "basic" code on almost every outfielder and a different single code on every GK. |
| `baseTraits` / `iconTraits` = PlayStyles / PS+           | Disjoint per card; GK-only IDs appear only on GKs.                                                 |
| `plusRoles` / `plusPlusRoles` = Role+ / Role++           | Disjoint ranges (low IDs vs. 100+).                                                                |
| `assetId` = player identity, `resourceId` = card version | Special versions share `assetId` with the base card; `resourceId = assetId + k·2²⁴`.               |
| `versionKind: "alternate"` when `resourceId ≠ assetId`   | Structural; does not rely on `rareflag`, which does not reliably separate specials.                |
| `MATCH_LOAN.loanValue` = matches remaining               | Equals the top-level `loans` field.                                                                |
| `USER_TIME_LIMIT_LOAN.loanValue` = expiry epoch s        | Value lies in the same range as item `timestamp`s.                                                 |
| Goalkeeper ⇔ `preferredPosition === "GK"`                | Direct.                                                                                            |

**Duplicates.** De-duplication is by EA item `id` across all sources.
Identical repeats (key-order-insensitive) are dropped with an info
diagnostic, which is expected with overlapping pages. Conflicting repeats keep
the **first** occurrence and emit a warning that names the differing fields.
The same player owned as multiple items (base + special, or owned + loan copy
of the same version) is **not** a duplicate.

**Completeness.** The club response has no total count, so completeness is
`unknown` unless the caller supplies `expectedTotal` (CLI:
`--expected-total`). Observed = imported + rejected player records
(duplicates and non-player items excluded).

**Non-player items** (`itemType` ≠ `"player"`) are skipped with a warning,
so club dumps that include consumables or staff still import.

**CLI exit codes.** 0 = success (warnings allowed), 1 = import produced
error diagnostics or a snapshot import failed or was interrupted, 2 = usage
error, unreadable/invalid-JSON input (`report`), or unknown snapshot.

### Phase 1 decisions

**Provider boundary returns normalized data.** A provider maps its own
format to `OwnedPlayer` and returns a `ClubImportResult`. Nothing downstream
sees EA's raw JSON or any provider-specific format, so an authorized provider
can be added as one new class. Providers return failures rather than throwing;
`runProviderImport` contains unexpected exceptions.

**Capabilities are declared, not inferred.** `liveSync`,
`requiresUserExport`, `reportsClubTotal`, `guaranteesFullClub` and
`supportsCancellation`. Both current providers declare `liveSync: false`.
The `authorized-api` kind is reserved; no endpoints or auth flows are
implemented or assumed.

**Every attempt becomes a snapshot**, including failures. Outcomes are
`succeeded`, `failed` (nothing usable) or `interrupted` (stopped part-way,
partial data kept). Status reporting needs a record of failed attempts.

**Completeness is conservative.**

- A snapshot is _complete_ only if the import succeeded and the observed
  count equals the expected total.
- Failed or interrupted imports are never complete, even if the counts line
  up.
- The expected total comes from the user (`--expected-total`), or from a
  provider that reports one. User input wins.
- Rejected-but-present cards count as observed.

**Removal safety.** `compareSnapshots` reports a card as _removed_ only when
the target snapshot is complete. Otherwise the card is _not seen_, with status
unknown. Symmetrically, additions are flagged unconfirmed when the base is
incomplete. Cards rejected as invalid in either snapshot are _unverifiable_,
never added or removed. Market prices and match statistics are excluded from
"modified" because they change constantly.

**Snapshot storage.**

- One JSON file per snapshot under `data/snapshots/` (git-ignored).
- IDs are UTC timestamp plus random suffix, so they sort chronologically.
- Writes go to a temp file, then a rename. Saving never overwrites. Files are
  0600 and the directory 0700.
- On load, every file is fully validated: Zod schema, unique item IDs,
  outcome/completeness consistency, and content hash. Corrupt files and
  leftover temp files are reported, not fatal.
- IDs are validated before use, so `../` paths cannot escape the store.
- "Latest complete" is derived from the stored snapshots, never kept as a
  pointer, so it cannot go stale or be clobbered.

**Duplicate detection** works at two levels:

- Duplicate item IDs within an import are handled by the parser (Phase 0) and
  rejected in stored snapshots.
- A re-import whose card data is identical to an earlier snapshot is detected
  by content hash and noted. It is still saved as a new observation.

**Privacy.**

- Snapshots store source file _basenames_ only, never directory paths.
- `src/` must not use network APIs, child processes or cookies. A test
  enforces this.
- Tests assert that `data/` is ignored and has no tracked files.

### Phase 6 decisions

**Stack.**

- React 19 with Vite, plain CSS and hash routing.
- A native `node:http` server, no framework.
- `worker_threads` for optimization.
- Polling for job status.

These are the fewest moving parts that still keep the UI responsive while
the synchronous solver runs. Details: `docs/web-app.md`.

**One worker, one job.** HiGHS is loaded once per worker. A second request
gets `409`. Cancellation uses a `SharedArrayBuffer` flag (6–14 ms measured
during HiGHS solves). A watchdog terminates a stuck worker at budget + 5 s
and creates a new one. A terminated job never reports a lineup.

**Honest UI labels.** The UI distinguishes:

- optimal under the model;
- feasible (with gap and "Search longer");
- provisional chemistry;
- heuristic suitability;
- incomplete inventory;
- unverified formation.

Progress shows elapsed time and solver nodes, never an invented percentage.
Profile comparisons never compare positional scores across profiles.

**Display data.** Cards show only verified values. Without metadata a card
shows a local reference and raw league, nation and club IDs. Classifications
are declared by the user, never inferred.

**Local state.** Preferences, saved squads and history are JSON in
`data/app/` (atomic writes, 0600). A saved squad records its snapshot, profile
and ruleset versions and its settings. On reopening, missing cards are
reported as removed only against a newer complete snapshot.

### Phase 6B decisions

**Manual edits are server-side and replayable.**

- A persisted result keeps the original solver output unchanged, plus a list
  of edit steps per lineup.
- Edited lineups are recalculated from scratch on every read, with the same
  engines as the optimizer.
- Every replacement goes through one rule set: eligibility, duplicate item or
  player, exclusions, loan policy, strict mode, slot locks.

**No optimality after edits.** An edited lineup has optimality `edited` and
the UI says it is not re-optimized. A new claim needs a new run ("Re-optimize
keeping my changes" locks the changed slots and optimizes the rest). Edits
that lead back to the solver's exact XI restore its original claim, because it
is the same lineup.

**Slot locks are preferences.** `positionLocks` (formation, slot, card) are
saved and used by later optimizations of that formation.

**Results persist; comparison runs don't displace them.** Completed results
live in `data/app/results/` (newest 30 kept). Each optimize request carries
`purpose: "main" | "comparison"`, and only main results become "most recent".

**Presets set settings only.** Full chemistry is a hard `minChemistry: 33`
and is never relaxed. Infeasibility is reported as such.

**Watchdog.** The search budget is the optimizer's own stopping rule. The
emergency deadlines (overrun grace 2 s, terminate after 3 s) apply only to a
worker that does not honour it, and the job records why it was stopped.

**First run.** The client asks for the club only after `/api/status` reports
`hasClub`, and the latest-result endpoint returns `null` instead of a 404, so
a fresh install logs no errors.

### Phase 5 decisions

**Objective.** `mean positional score + w × chemistry / 33`, with w = 5 by
default. The weight is an engineering assumption. Other modes: `quality`
(w = 0) and `chemistry-first` (lexicographic). Minimum chemistry is a hard
constraint. Chemistry is a function of the selected set, never a per-player
score. Scores are the Phase 4 baselines (comparable across metadata
coverage); there is an optional rating-only mode for comparison.

**Exact branch-and-bound in TypeScript**, seeded by local search.
`docs/lineup-optimization.md` covers the bounds, symmetry handling, swap
dominance and statuses. Results are `optimal` only when every search
completed. Limits give `feasible`, with a valid upper bound and gap. Low-
scoring candidates are never pruned in advance.

**Engine is the reference.** Every returned lineup is recalculated with the
Phase 3 chemistry engine and validator. A disagreement with the solver's fast
chemistry is a hard error.

**Formations.** Only verified layouts are used by default (4-3-3).
Unverified layouts need an explicit opt-in and carry their status.

**Classifications.** Declared through a local JSON file. Undeclared cards are
treated as standard with a provisional flag. Strict mode excludes them.

**Phase 5B: HiGHS MIP backend** (approved dependency `highs@1.15.4`).

- **Exact model:** two-sided tier indicators and an exact min(3, ·) per
  card, with ICON every-league links linearized. Identical positions are
  grouped, so equivalent-slot permutations do not exist.
- **Defaults:** `solver: "auto"` (HiGHS for chemistry objectives,
  branch-and-bound for quality-only and as the fall-back on any HiGHS error
  or verification failure) and a 10 s CLI budget.
- **Claims:** optimality only with HiGHS status Optimal and a gap ≤ 1e-6
  (`mip_rel_gap = 0`).
- **Verification:** every solution is recomputed and checked independently.
- **Cancellation:** `AbortSignal` and `shouldStop()`; the latter is for
  worker threads.

### Phase 4 decisions

**Scores are heuristics.** Weights are subjective starting hypotheses
(`docs/meta-scoring.md`). They are not fitted to outcomes and are not a
partner site's formula. Every score carries `kind: "heuristic"`.

**Two scores per card.**

- `baselineScore` uses face attributes only. It is comparable across all
  cards and is the default ranking key.
- `enrichedScore` uses detailed attributes (replacing the face score,
  never added to it) plus bonuses from verified data. It is comparable only
  between equal coverage signatures; ranking by it otherwise warns.

**Missing is not bad.** Unavailable components add 0 and are listed with
reasons. Unresolved PlayStyle and Role codes are never treated as absence;
`potentialPoints` bounds their possible effect. Identical cards share a
rank whatever their metadata.

**Profiles are versioned and validated.** Weights are non-negative and sum
to 1 per position. GK uses goalkeeper attributes only. Tactical profiles
and `--adjust` multiply the weights and renormalize. Roles reweight within
a position.

**Chemistry stays separate.** `evaluateLineup` reports intrinsic scores and
chemistry side by side. There is no chemistry-adjusted score, because
chemistry-style boosts are unverified. Phase 5 must add chemistry exactly
once.

**Explanations reconcile exactly.** Terms sum to the scores, and pairwise
drivers sum to the score difference. Tests enforce this.

### Phase 3 decisions

**Rules are data, with evidence.** `ChemistryRuleset` is versioned
(`fc27` / `2026-12-05`). Every rule carries an evidence level (official /
community / assumption) and a disputed flag. Details and sources are in
`docs/chemistry-rules.md`.

**The engine sees IDs only.** Input is `ChemistryCard`: item and asset ID,
raw club/league/nation IDs, gender code, eligible positions, a declared
profile and loan info. There are no names, providers or metadata imports;
a test enforces the import boundary.

**Classifications are declared, never inferred.** Standard / ICON / Hero /
Hall of FUT / custom-boost / unknown. Unknown is calculated as standard, and
the result is provisional. Rarity codes are never used.

**Validity and scoring are separate.** `validateLineup` reports problems:

- empty or unknown slots;
- duplicate items, or two versions of one player;
- loans under a policy (`allow` / `disallow` / `allow-active`);
- missing items;
- out-of-position players (a warning).

`calculateChemistry` scores any lineup, including invalid ones.

**Disputes are calculated, not hidden.**

- A ruleset can declare an alternative manager reading. The engine then
  calculates both and reports both totals whenever they differ.
- For FC 27, the in-game check V1-X2 supported `threshold-count` and
  contradicted the community `direct-point` reading. The ruleset (version
  2026-12-06) therefore evaluates no alternative.
- The two manager cases not yet observed are flagged per lineup, with the
  slots named:
  - a nation increment that raises a tier;
  - a league increment that does not.

**In-game validation (V1, 2026-12-06).** The engine matched all three
observed configurations of one squad: 20/33 baseline, 12/33 out of
position, and 24/33 with a manager.

- Evidence and card identities are local, in `data/validation/`.
- Anonymized regression fixtures are in `test/chemistryValidation.test.ts`.
- What this does and does not establish is listed in
  `docs/chemistry-rules.md` ("Validation results" and "Remaining
  unverified mechanics").

**Formations carry verification status.** Only 4-3-3 is `verified`
(observed in-game, V1). Six are
`disputed` because FC 27 community text contradicts earlier layouts. Lineup
files may define an inline formation (`user-supplied`).

**Observed records.** A lineup file may contain a starter recorded by hand
from an in-game screen when the card is not in the snapshot. Such a starter:

- has no item or asset ID;
- uses only the positions the user observed;
- takes its club, league and nation from a named snapshot card the user
  confirmed shares them, or leaves them unknown and uncounted. Raw IDs are
  never accepted.

These starters are reported separately, validation warns about them, and
the result is provisional.

**Affiliated clubs** link only through groups supplied with evidence in the
lineup file. None are built in. Mixed-gender XIs with unmapped clubs are
flagged.

### Phase 2 decisions

**Three identity levels.** `PlayerMetadata` (assetId: the person),
`CardMetadata` (resourceId: one card version), and the `OwnedPlayer` item
(possibly evolved). Matching uses these identifiers only, never names.

**Owned card wins.** Reference data never overwrites anything the owned card
carries. Differences become `conflicts`. A difference in a card-defining
field (rating, positions, face attributes, PlayStyles, Roles) sets
`modifiedFromReference`, which covers Evolutions, in-game updates and stale
references alike. A club or nation difference is a conflict but not a
modification.

**Verified / inferred / missing.**

- _Verified_: from player identity (assetId), the exact card version
  (resourceId, with a matching assetId), or a code mapping with evidence.
  Detailed attributes are verified only when the owned card matches its
  reference.
- _Inferred_: card-level values borrowed from the player's base card for a
  special version, or a reference star/foot value that cannot be checked
  because the owned code has no verified mapping.
- _Missing_: everything else, with a reason. Detailed attributes are never
  borrowed across versions and are withheld from modified cards.

**Wrong matches and conflicts are not used.** A card record whose assetId
contradicts the owned card is an `identity-mismatch`. Sources that disagree
about a record or a code make it `ambiguous` / `conflicting-mappings`; no
source silently wins.

**Partial enrichment never rejects a card.** Missing metadata leaves fields
`missing`. The owned record is returned unchanged.

**Code tables.** Thirteen domains: nation, league, club, PlayStyle,
PlayStyle+, Role, Role+, Role++, chemistry style, rarity, preferred foot,
skill moves, weak foot. The built-in tables are empty because no mapping has
been verified. Dataset mappings require `evidence` (source, method, date).
An unknown code stays `unresolved`. A mapping for one code implies nothing
about neighbouring codes.

**Datasets.** One strict JSON file per dataset (unknown keys are errors),
with mandatory provenance: source, licence, version and retrieval time.
Each is content-hashed. Only file basenames are recorded. Loading is
all-or-nothing per command. Enrichment is derived on demand and is not
stored. Format: `docs/metadata-research.md`.

## Usage

```sh
npm install
npm run build && npm start         # web app at http://127.0.0.1:4127 (loopback only)
npm run dev                        # dev: API + Vite at http://127.0.0.1:5173
npm run test:e2e                   # Playwright browser tests (system Chrome)
npm run check                      # typecheck, lint, format check, tests, build
npm run club:report -- data/club_sample.json --expected-total <n>
node dist/cli/main.js report page1.json page2.json --json

# Phase 1: snapshots (stored in data/snapshots/)
node dist/cli/main.js import page1.json page2.json --expected-total <n>
node dist/cli/main.js snapshots
node dist/cli/main.js compare latest-complete latest
node dist/cli/main.js status

# Phase 2: metadata (datasets are local files; keep real ones in data/metadata/)
node dist/cli/main.js metadata data/metadata/my-dataset.json
node dist/cli/main.js enrich latest --metadata data/metadata/my-dataset.json
node dist/cli/main.js coverage latest [--metadata <file>]
node dist/cli/main.js unresolved latest     # which codes still need a verified mapping
node dist/cli/main.js conflicts latest --metadata <file>

# Phase 3: chemistry (lineup files reference owned item IDs; keep them in data/lineups/)
node dist/cli/main.js formations
node dist/cli/main.js chemistry data/lineups/my-xi.json [--snapshot latest] [--json]
node dist/cli/main.js chemistry my-xi.json --manager-nation <id> --manager-league <id>

# Phase 4: positional scoring (heuristic)
node dist/cli/main.js profiles
node dist/cli/main.js rank ST [--profile counter] [--role poacher] [--sensitivity]
node dist/cli/main.js rank-all --limit 5
node dist/cli/main.js score <itemId> [--position CM]
node dist/cli/main.js compare-players CB <itemId> <itemId>
node dist/cli/main.js score-coverage
node dist/cli/main.js chemistry my-xi.json --score-profile balanced

# Phase 5: lineup optimization
node dist/cli/main.js optimize                                  # best 5 balanced 4-3-3 XIs
node dist/cli/main.js optimize --min-chemistry 33 --count 1
node dist/cli/main.js optimize --objective quality --profile counter
node dist/cli/main.js optimize --lock-position ST=<itemId> --exclude <itemId> --loans active
node dist/cli/main.js optimize --classifications data/validation/classifications.json --explain
node dist/cli/main.js optimize --formation 4-4-2 --allow-unverified --time-limit 60
node dist/cli/main.js optimize --solver branch-and-bound      # force the 5A solver (default: auto)
```

Lineup file (all fields except `formation` and `starters` are optional):

```json
{
  "formation": "4-3-3",
  "starters": [
    { "slot": "GK", "itemId": 123 },
    { "slot": "ST", "itemId": 456, "classification": "icon" }
  ],
  "substitutes": [789],
  "manager": { "nationId": 14, "leagueId": 13 },
  "defaultClassification": "standard",
  "affiliatedClubs": [{ "clubIds": [1, 2], "evidence": "checked in-game" }],
  "loanPolicy": "allow-active"
}
```

Live synchronization with EA is **not** implemented. No permitted integration
is available to this application (see `docs/integration-research.md`).
No metadata source is bundled or downloaded, and no code mapping is built in
(see `docs/metadata-research.md`). Chemistry results are validated in-game only
for the V1 configurations (see `docs/chemistry-rules.md`).

## Open questions

1. **Permitted sync method (live-sync blocker).** Researched in
   `docs/integration-research.md`. EA's FC Community API is closed to new
   partners. Approved partners expose no exports. Interception or automation
   falls under EA User Agreement §2 / §7.C. EA's data access requests
   (standard and additional) did not include Ultimate Team inventory. FUT.GG
   synced the user's club, and the shared-club page is public (21 pages),
   but that is not permission to collect it. FUT.GG's parent company has
   been contacted about access, exports and licensing; awaiting a reply.
2. **Club endpoint pagination.** How does EA page the club (page size,
   ordering, a total-count header or field)? That decides how a "complete"
   import is detected without user-supplied totals.
3. **Expected-total semantics.** Does the in-game club count include loan
   cards? It affects completeness status.
4. **Code tables and metadata source.** Evaluated in
   `docs/metadata-research.md`: no cleared source exists. The primary
   candidate is a FUT.GG agreement (pending). In the meantime, the user can
   verify small code tables (skill moves, weak foot, foot, chemistry styles)
   by in-game observation. `gender` and `cardsubtypeid` have no domain yet.
5. **Role++ encoding.** Role++ IDs sit in the 100s and Role+ IDs below 50.
   Is Role++ = Role ID + 100? Some special cards list 20+ Role++ entries and
   no Role+, possibly "++ in every role at every position". This needs
   confirming.
6. **Skill-move / weak-foot codes.** Is `skillmoves` 0-based (stars − 1)? All
   GKs show 0, which suggests yes. `weakfootabilitytypecode` looks 1-based.
   Unconfirmed, so both stay raw codes.
7. **Undocumented fields.** Meaning of `groups`, `rankId`, `gradingScore`,
   `pile`, `hyperCosmetics`, `owners`, `contract`, `formation`, and the
   statistics arrays. Most are probably irrelevant to lineup optimization.
8. **Item ID precision.** IDs are currently ~10¹², well within
   `Number.MAX_SAFE_INTEGER`. Unsafe IDs are rejected rather than silently
   rounded; if EA ever exceeds 2⁵³, switch to string IDs with a lossless JSON
   parser.
9. **Evolutions.** How evolved cards are represented in the payload
   (`resourceId`, extra fields) is unknown until one appears in an export.
10. **Unverified chemistry mechanics.** Listed in `docs/chemistry-rules.md`,
    "Remaining unverified mechanics". The open items are:
    - ICON and Hero rules in practice;
    - affiliated men's/women's clubs;
    - boosted campaign items;
    - the untested threshold points;
    - the 3-point cap;
    - two manager cases;
    - substitutes and loans;
    - 14 formation layouts.

    Lineups A–E remain available for further in-game checks.

11. **Scoring validity.** Do higher heuristic scores predict better in-game
    results? Nothing is measured yet, and the weights are subjective. Gaps
    of about 1 point are within weight uncertainty.
12. **Solver scale (resolved in 5B).** HiGHS proves optimality on all
    measured 554- and 1,000-card clubs within 10 s. Still open: real full-club
    data (only 91 of 554 cards are available) and per-solve memory profiling.
13. **Web app scope.** Running jobs are kept in memory; completed results,
    edits, squads and preferences persist (6B). A multi-job queue is
    unnecessary for one user. Swapping two XI players between slots is not
    offered yet.
