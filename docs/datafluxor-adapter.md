# DataFluxor metadata adapter (Phase 2B-B: live integration prepared)

Status as of 2026-12-15:

- **Provider permission recorded.** DataFluxor's written support response (reference recorded locally) permits caching its data locally and displaying it in our own application. The local license configuration records that grant for **club-scoped metadata enrichment only**.
- **A network transport exists, in the CLI import process only** (`src/cli/datafluxorHttp.ts`). The web server and frontend never reach it; they read the local cache.
- **Live club-scoped imports have run (Phase 2B-C)** under explicit request approvals, at 1 credit per request (header-confirmed). Request accounting and the imported metadata stay in git-ignored local files. Every live request still needs an explicit `--approve-requests` budget, the persistent request ledger and `DATAFLUXOR_API_KEY`.
- **Unexpected billing stops a run:** a response reporting a credit cost above 1 (header or body) halts the transport.
- **Saved response copies are club-scoped:** only owned card records are kept; other cards, prices and image references are dropped before writing.
- **Upstream provenance is unresolved:** the provider states its catalogue is built from public FC 27 market data; that has not been independently verified, and EA's artwork rights are not established.
- **Market data (Phase 7B-A).** A later written update from the provider (recorded locally) adds transfer candidates and console/PC prices. The local configuration records it as an amendment enabling the `market-candidates` and `market-prices` scopes; a bounded pilot import has run under an explicit 15-request approval. See [transfer-optimization.md](transfer-optimization.md#real-market-data-phase-7b-a).

Code: `src/metadata/datafluxor/`. Tests use only synthetic fixtures (`test/fixtures/datafluxor.ts`).

## Where it fits

```
DataFluxor responses ─► normalize ─► buildDataFluxorDataset ─► MetadataDataset (EA-keyed) ─► MetadataCatalog ─► enrichPlayer
        ▲                                   │
        │ (injected transport;              └─► provider sidecar (DataFluxor-keyed, never read by enrichment)
        │  none shipped)
   runImport ◄── authorizeImport ◄── license gate + plan budget
        ▲
   planImport (offline estimate; `fc27-club import-plan`)
```

- The adapter produces an ordinary `MetadataDataset`, so enrichment, scoring and the web app do not know where the data came from.
- A future import writes the dataset under `data/metadata/`, where the existing `LocalMetadataProvider` (`--metadata`) loads it.

## Identifier separation

| DataFluxor field                                     | Goes to                                             | Notes                                                                                     |
| ---------------------------------------------------- | --------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `ea_id`                                              | `CardMetadata.resourceId`                           | EA card-version id. 0 = no exact EA id → record skipped                                   |
| `player_id`                                          | `CardMetadata.assetId`, `PlayerMetadata.assetId`    | Base player id                                                                            |
| `club_id`, `league_id`, `nation_id`                  | `affiliation`, `PlayerMetadata.nationId`            | Matched EA ids on all cross-checked cards (card endpoints only; `/prices` was wrong once) |
| `roles_plus[].id`, `roles_plus_plus[].id`            | `CardMetadata.roles` (EA role codes)                | Evidence: `ROLE_ID_EVIDENCE` (14/14 cards). Can be switched off (`roleIds: "omit"`)       |
| `card_id`                                            | **sidecar only**                                    | Provider id                                                                               |
| `play_styles[].id`, `play_styles_plus[].id`          | **sidecar only**                                    | DataFluxor numbering, **not** EA trait codes                                              |
| role names                                           | **sidecar only** (`providerRoleLabels`, unverified) | Never a tactical-role mapping (see below)                                                 |
| `rarity_id`, `rarity`, `rarity_name`, `rarity_group` | sidecar `cardType`; `rarity_name` → `versionName`   | Provider card type                                                                        |

## Field normalization

| Field                   | Rule                                                                                                                                                                                                                                           |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Player name             | `name` → `display` (Unicode NFC, collapsed whitespace). A different `short_name` → `common`. Versions whose names differ by more than case → player record left out                                                                            |
| Height                  | `height_cm`, 100–250, otherwise dropped                                                                                                                                                                                                        |
| Preferred foot          | `R`/`L` (or `right`/`left`) → `right`/`left`, otherwise dropped                                                                                                                                                                                |
| Skill moves / weak foot | Star values 1–5, otherwise dropped. **No EA code mapping is created** (the owned card's codes stay unmapped; reference stars appear as "inferred")                                                                                             |
| Rating                  | 1–99                                                                                                                                                                                                                                           |
| Face attributes         | `stats` mapped to EA `attributeArray` order. Outfield: PAC SHO PAS DRI DEF PHY. Goalkeeper: DIV HAN KIC REF SPD POS. Stats whose kind contradicts the position are dropped                                                                     |
| Positions               | Only from records with `alt_positions` (single-card endpoint). List records leave positions unset                                                                                                                                              |
| Detailed attributes     | 29 outfield keys (`fk_accuracy` → `freeKickAccuracy`, …)                                                                                                                                                                                       |
| Goalkeepers             | 5 `gk_*` keys → `gkDiving`, `gkHandling`, `gkKicking`, `gkPositioning`, `gkReflexes`. Coverage is measured against 5 for goalkeepers and 29 for outfielders. Outfield attributes on a goalkeeper are kept; `gk_*` on an outfielder are dropped |
| Named PlayStyles        | `CardMetadata.playStyleNames {base, plus}`, only when **every** entry has a name and both lists are present                                                                                                                                    |
| Classification          | group `icon` → icon, `hero` → hero, `gold`/`silver`/`bronze` → standard. **`promo` → unset**, because it includes Hall of FUT and other cards whose chemistry treatment the group does not describe. Unknown groups → unset with a warning     |
| Never copied            | Prices, quotes, sales, history, images, asset lists, artwork                                                                                                                                                                                   |

Out-of-range values are dropped with an issue, never clamped. Duplicates per `ea_id`:

- current records win over replaced club-move copies;
- two current records that disagree are both dropped.

## The owned card stays authoritative

The existing enrichment rules apply unchanged. Owned rating, positions, face attributes, PlayStyle/Role codes, affiliation, loans, tradeability and Evolution changes are never overwritten.

- A difference becomes a conflict and marks the card `modifiedFromReference`.
- On a modified card, reference detailed attributes **and** named PlayStyles are withheld.
- New, card-defining checks: `playStyleNames.baseCount` / `plusCount`. A different PlayStyle count proves the owned card differs, for example an Evolution that added a PlayStyle.

## Named PlayStyles without a complete EA code table

- Scoring already keys PlayStyle bonuses by name.
- New enrichment field: `fields.playStyleNames`. It is:
  - **verified** only when every owned trait code decodes, through verified code mappings, to exactly the reference names;
  - **inferred** otherwise. Equal counts are **not** treated as proof of equal PlayStyles. The reason says so.
  - **missing** when the card is modified, matched only through another version (never borrowed), or has no names.
- Scoring reads only verified values, so **scoring is unchanged** by this phase.
- Once a verified EA trait-code table exists (from any evidence-backed dataset), the same field becomes "verified" with no further change.

## Roles

- Role ids pass through as EA role codes.
- Role names are not used:
  - Role+ entries were always unnamed in the evaluation, and 28% of Role++ entries were unnamed;
  - some names repeat across ids, because an EA role id encodes role × position;
  - scoring matches roles by name.
- Role labels need a separate, verified role-code table that includes the position.

## License gate (fail-closed)

- The configuration is read from `data/datafluxor/license.json` (git-ignored). It is not under `data/metadata/`, where every JSON file is loaded as a dataset.
- `evaluateLicense` blocks when the file is:
  - missing or unreadable;
  - `"status": "not-established"`;
  - schema-invalid: there are no unknown keys and no override flags, and `confirmedByUser` must be literally `true`;
  - not yet started, or expired;
  - missing a needed scope;
  - `fixtureOnly` while the transport is not the synthetic fixture transport;
  - recorded with a future `recordedAt` date.

Required scopes:

- `api-access`, `local-storage`, `derived-metrics`;
- plus `catalogue-mirror` for bulk catalogue strategies;
- plus `market-candidates` and `market-prices` for the market import (Phase 7B-A).

A granted file records:

- `licensor`, `documentRef`, optional `supportReference`
- `recordedAt` (required), optional `grantedAt` / `expiresAt`: left out when the correspondence does not state them, never invented
- `scopes`
- `dataProvenance`
- `licenseSummary`
- optional `quotes`, `conditions`, `prohibitions`, `notAuthorizedHere`, `unresolved`
- optional `amendments`: later provider updates, each with its receipt time, document reference, the scopes it adds (which must also be listed in `scopes`), what it permits, and its conditions, prohibitions, uses not enabled here and open questions. An amendment dated in the future blocks every import.
- `confirmedByUser: true`

The current local configuration (not in Git) records:

- **scopes:** `api-access`, `local-storage`, `derived-metrics`, `market-candidates`, `market-prices`. `catalogue-mirror` is not enabled, so bulk catalogue strategies stay blocked;
- **amendment (2026-12-23):** the provider's market permission, recorded as relayed by the user, with its prohibitions (no resale, sublicensing, third-party raw access or bulk downloads for third parties; no quota or rate-limit circumvention) and its open question (collection methods undisclosed; not affiliated with EA);
- **quotes:** the provider's own wording on local caching and display, and on where its data comes from (kept only in the local file);
- **conditions:** key stays server-side; comply with EA's terms; images may be displayed but not redistributed;
- **prohibitions:** reselling, sublicensing, or giving third parties raw data or API access;
- **not authorized here:** bulk catalogue downloads and artwork, even though the provider permits display;
- **unresolved:** upstream collection methods, EA artwork rights, and the date of the response (so no `grantedAt`/`expiresAt`).

The licensor, document and provenance are copied into every dataset's provenance.

`authorizeImport` issues the only token that `runImport` and `buildDataFluxorDataset` accept:

- it is issued only when the license passes and the plan's worst case fits the remaining credits;
- tokens are tracked, so a hand-built token is refused.

Example of a configuration that keeps imports blocked:

```json
{ "provider": "datafluxor", "status": "not-established", "note": "Inquiry sent; awaiting terms." }
```

## Import planner

`fc27-club import-plan [--snapshot latest] [--cache-dir data/datafluxor] [--catalogue counts.json] [--remaining-credits n]` makes **no requests**. It reads the record cache and the request ledger (remaining credits) and reports:

| Strategy                          | Requests                                                                                                                                       | Notes                                                                                     |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `league-partitions` (recommended) | one `/cards?league_id=…&min_rating=…&max_rating=…&sort=rating_desc&limit=100&details=1` per owned league, up to `--max-pages` each (default 2) | Cards without a league use per-card. Truncated partitions are reported, not paged further |
| `per-card`                        | n + ⌈n/500⌉ (exact)                                                                                                                            | `/prices` id resolution, then `/cards/{card_id}`. Includes alternate positions            |
| `gold-and-special`                | ⌈(gold + promo + icon + hero)/100⌉                                                                                                             | Needs `--catalogue`. Partial coverage. Needs `catalogue-mirror` scope                     |
| `full-catalogue`                  | ⌈total/100⌉                                                                                                                                    | Needs `--catalogue` and the `catalogue-mirror` scope. Never recommended automatically     |

- **Cache:** owned versions in the record cache (or a real `sourceId: "datafluxor"` dataset) retrieved less than `--max-age-days` ago (default 30) are skipped. Synthetic datasets never count as cache.
- **Copies:** copies of one version are fetched once.
- **Duration:** estimated with 3.5 s between requests.

For a club of about a hundred cards, the evaluation estimated roughly 17–34 requests by league partitions, versus one request per card.

## Live import (`datafluxor-import`)

The only command that can contact DataFluxor. Modes:

| Command                                                  | Requests | What it does                                                                        |
| -------------------------------------------------------- | -------- | ----------------------------------------------------------------------------------- |
| `datafluxor-import --init-allowance <n>`                 | 0        | Creates the request ledger with the credits you state. Never overwrites one         |
| `datafluxor-import --from-saved <file> [--from-saved …]` | 0        | Caches owned-card records from locally saved responses and rebuilds the dataset     |
| `datafluxor-import --approve-requests <n>`               | ≤ n      | Live import of uncached owned cards (`league-partitions`, or `--strategy per-card`) |

A live run refuses to start, without sending anything, unless:

- the license gate passes for a network transport and the club-scoped scopes;
- `--approve-requests` covers the plan's **hard maximum** (worst case), and the ledger's remaining credits cover it;
- the ledger exists and is valid, and no other import holds its lock;
- `DATAFLUXOR_API_KEY` is set.

Output (all under git-ignored `data/`):

- `data/datafluxor/records.json`: club-scoped record cache, one record per owned EA resourceId, with its retrieval time and origin. Only documented fields the adapter reads are kept: no prices, quotes, sales, history or image references.
- `data/datafluxor/sidecar.json`: provider identifiers (card_id, slug), kept apart from EA ids.
- `data/datafluxor/responses/`: scrubbed copies of live responses.
- `data/datafluxor/request-ledger.json`: the persistent ledger.
- `data/metadata/datafluxor.json`: the EA-keyed dataset the app loads, rebuilt from the cache every run. Each card carries its own `retrievedAt`; club, league and nation names are stored as code mappings with evidence.

### HTTP transport safeguards (`src/cli/datafluxorHttp.ts`)

- One fixed origin, `https://datafluxor.com`; only `GET` on `/api/v1/fut/cards`, `/api/v1/fut/cards/{card_id}` and `/api/v1/fut/prices`, with documented query parameters only. Anything else is refused before it is counted.
- The key comes only from `DATAFLUXOR_API_KEY` and travels only in the `X-API-Key` header. It is scrubbed from saved responses, kept headers, ledger entries and error messages. Only a short list of response headers is kept (no cookies).
- `redirect: "error"`, and any 3xx that reaches the transport is refused. Every request has a 20 s timeout. Responses over 8 MiB are refused.
- At least 3.5 s between requests, including across runs (the ledger stores the last end time). Strictly sequential. Never retried.
- **Counted before sending:** each request is written to the ledger before it goes out, so failures, timeouts and crashes count against both the run's approved budget and the account allowance.
- After HTTP 401, 402, 403 or 429, or any other failure, the transport halts and sends nothing more in that run.

The privacy test allows `fetch()` in this one file, and checks that the provider host and key header appear nowhere else, that `process.env` is read only here and in the server entry point, and that nothing reachable from `src/server/` or `web/src/` imports the transport, the import command or the ledger.

### Display

The web server loads `data/metadata/*.json` and shows, per card: names and short name, card version, club/league/nation names, height, foot, skill moves, weak foot, AcceleRATE, detailed attributes, named PlayStyles, role ids (names only from verified mappings), source and freshness. Each value is marked verified, inferred, conflicting or unavailable. Baseline scores, chemistry classifications (user-declared only) and owned values are unchanged; inferred PlayStyles and roles add no bonus. No images are shown.

## What remains blocked

**By licensing scope (as recorded):**

1. Bulk strategies (`gold-and-special`, `full-catalogue`): the provider permits catalogue paging, but the `catalogue-mirror` scope is not enabled until a full import is approved.
2. The price refresh endpoint: not part of any approved import.
3. Artwork: player photos, card backgrounds and badges are never imported or shown, although the provider permits display; EA's rights are not established.
4. Redistribution of raw data or API access to anyone else (prohibited by the provider).

**Unresolved provenance:** DataFluxor's upstream collection methods are not independently verified; the grant has no stated date or expiry.

**By missing evidence:**

1. EA PlayStyle trait-code table. The evaluation inferred 23 ids and left 8 ambiguous, and inference is not verification. Until it exists, named PlayStyles stay "inferred" and do not reach scoring.
2. A tactical-role label table by position. Provider names are incomplete and ambiguous.
3. Skill-move / weak-foot / foot code decoding. The offset pattern was seen on 14 cards, but `codes.ts` rejects pattern evidence, so star values stay "inferred".
4. Hall of FUT and other promo chemistry classifications. The provider's group cannot express them; they stay unset.
5. Goalkeeper face order DIV HAN KIC REF SPD POS was observed on one goalkeeper. It needs more goalkeepers or an in-game check.
6. Chemistry-style boost values. The provider's table is unverified in-game; see [chemistry-adjusted-scoring.md](chemistry-adjusted-scoring.md).
7. Role-id equivalence beyond the 14 cross-checked cards (switchable with `roleIds: "omit"`).
