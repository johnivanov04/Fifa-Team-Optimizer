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

| Phase | Scope                                   | Status                                 |
| ----- | --------------------------------------- | -------------------------------------- |
| 0     | Project foundation and club data parser | Complete                               |
| 1     | Full-club synchronization               | Foundation complete; live sync blocked |
| 2     | Player metadata enrichment              |                                        |
| 3     | Chemistry calculation engine            |                                        |
| 4     | Meta and positional scoring engine      |                                        |
| 5     | Lineup optimization algorithm           |                                        |
| 6     | Frontend and user experience            |                                        |
| 7     | Budget-based transfer recommendations   |                                        |
| 8     | Testing, deployment and release         |                                        |

## Constraints

- Personal club data stays local. `data/` is git-ignored and must never be
  committed, logged to external services or copied into fixtures.
- Test fixtures are synthetic and anonymized (`test/fixtures/builders.ts`).
- No live EA requests, authentication, scraping or automated Web App
  interaction until permitted integration methods have been investigated
  (Phase 1 prerequisite).
- Do not fabricate player information. Unknown means `null`, not a guess.
- Minimal dependencies. Runtime: `zod` only.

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
  cli/run.ts             CLI logic with injected I/O (testable)
  cli/report.ts          `report` rendering (pure)
  cli/syncReport.ts      `import`/`snapshots`/`compare`/`status` rendering (pure)
  cli/main.ts            Process entry point (only file touching fs/stdout)
  index.ts               Public library API
docs/                    Research notes (integration-research.md)
test/                    Vitest suites + synthetic fixture builders
data/                    Local, git-ignored club exports and snapshots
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

## Usage

```sh
npm install
npm run check                      # typecheck, lint, format check, tests, build
npm run club:report -- data/club_sample.json --expected-total <n>
node dist/cli/main.js report page1.json page2.json --json

# Phase 1: snapshots (stored in data/snapshots/)
node dist/cli/main.js import page1.json page2.json --expected-total <n>
node dist/cli/main.js snapshots
node dist/cli/main.js compare latest-complete latest
node dist/cli/main.js status
```

Live synchronization with EA is **not** implemented. No permitted integration
is available to this application (see `docs/integration-research.md`).

## Open questions

1. **Permitted sync method (live-sync blocker).** Researched in
   `docs/integration-research.md`. EA's FC Community API is closed to new
   partners. Approved partners expose no exports. Interception or automation
   falls under EA User Agreement §2 / §7.C. Open lines: what EA's "Download
   your EA data" export contains, EA outreach, and a partner data agreement.
2. **Club endpoint pagination.** How does EA page the club (page size,
   ordering, a total-count header or field)? That decides how a "complete"
   import is detected without user-supplied totals.
3. **Expected-total semantics.** Does the in-game club count include loan
   cards? It affects completeness status.
4. **Code tables.** We need verified mappings for chemistry styles, PlayStyle
   IDs, Role IDs, `rareflag` / `cardsubtypeid`, league / club / nation IDs and
   gender. The source (an official asset file vs. community datasets) and its
   licensing are undecided.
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
