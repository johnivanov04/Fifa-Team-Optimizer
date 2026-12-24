# Budget-constrained transfer optimization (Phase 7A, audited in 7A-B)

The transfer optimizer answers: _with this many coins, which cards from a
supplied list of market candidates should I buy so that my best starting XI
improves the most?_ It is **offline and hypothetical**: it reads a local market
file, buys and sells nothing, and never changes the owned-card snapshot.

There are two local markets, chosen explicitly and never mixed in one search:

- **Demonstration market** (`data/market/market.json`): `market-demo` (CLI)
  and "Generate demonstration market" (web) write fictional players ("Demo
  Player 12") with generated prices; every screen and report says so.
- **Imported real market** (`data/market/datafluxor/market.json`, Phase 7B-A):
  real card versions with quoted console and PC prices, retrieved by the CLI
  from DataFluxor in a bounded, approved import. See
  [Real market data](#real-market-data-phase-7b-a). The web app reads it and
  never contacts the provider.

Nothing is scraped, and no market data is bundled or committed.

## Market candidates

A market file (`schemaVersion: 1`, see `src/transfers/market.ts`) lists
candidates separately from owned cards. Each candidate has:

| Field                                        | Meaning                                                                                                        |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `candidateId`                                | The file's own ID for the listing.                                                                             |
| `resourceId`, `assetId`                      | Exact card version and underlying player.                                                                      |
| `name`, `shortName`, `versionName`, `rating` | Identity for display.                                                                                          |
| `positions.preferred`, `positions.eligible`  | Known FC 27 positions only.                                                                                    |
| `affiliation`                                | Club, league and nation IDs (for chemistry).                                                                   |
| `classification`                             | `standard`, `icon`, `hero`, `hall-of-fut` or `unknown`, with its basis: `declared`, `synthetic` or `provider`. |
| `face`, `detailed`                           | Face attributes (outfield or goalkeeper) and optional detailed attributes.                                     |
| `playStyles`                                 | Numeric PlayStyle and PlayStyle+ codes.                                                                        |
| `chemistryStyleId`                           | The style recorded on the listing, or null.                                                                    |
| `price`                                      | `coins`, `platform` (`console` or `pc`), `observedAt` and `kind: "quoted"`.                                    |
| `provenance`                                 | Source and note.                                                                                               |

### Safeguards (fail closed)

- A candidate is **rejected** for any of:
  - a missing, zero, negative or fractional price (an unknown price is never read as 0);
  - a missing or invalid identity;
  - unknown positions, or a preferred position that isn't eligible;
  - goalkeeper attributes on an outfield card (or the reverse);
  - detailed attributes that don't reproduce the card's face attributes (incompatible metadata);
  - an observation time in the future;
  - a duplicate ID, or the same version listed twice for one platform.

  A malformed file is refused outright.

- **Platforms never mix.** Candidates priced for another platform are only counted.
- **Freshness.** A quote older than the configurable age (default 24 h) is flagged as stale, or excluded under the `exclude` policy.
- **Prices are quotes.** Every price is reported as a quoted observation, not a guaranteed purchase price.
- **Already owned.** A candidate whose exact version is already owned is left out: there's nothing to buy.
- **Never owned items.** Candidates enter the optimizer with negative solver keys (`-1, -2, …`), chemistry origin `market` and no item ID. They are never given owned-item IDs and are never added to the club.

### How candidates are scored

Candidates are scored exactly like owned cards, under the same configuration:

- **Frozen inputs.** The same frozen scoring reference and chemistry-style table are used, never rebuilt because candidates were added.
- **Same evidence rules as owned cards:**
  - Detailed attributes count only in the enhanced modes.
  - PlayStyle names come only from the reference's inferred map, and only in enhanced-experimental.
  - Roles, skill moves, weak foot and height aren't used.
- **Classification.** A provider's claim is never activated: a candidate whose classification basis is `provider` counts as `unknown` (provisional chemistry), as for owned cards.
- **No Evolutions.** Candidates are unmodified, tradeable card versions, since evolved cards can't be traded.
- **Assumed chemistry style.** Every purchase is labelled with one of:
  - **listing**: the listing records a style, and the purchase is scored with it;
  - **unknown**: the listing records none, so it is scored with **no** style (no boosts);
  - **hypothetical**: under the `optimize` style policy, its best compatible style. This assumes the consumable is available.

  A price never includes a consumable, and **consumable costs are not in the budget**. The plan view shows a warning whenever hypothetical styles are used.

- **Synthetic identities.** A demonstration candidate that shares any resource or asset ID with an owned card is rejected. Fictional players can never be merged with, or mistaken for, an owned card. A real candidate of an owned version is "already owned"; a real candidate of an owned player in another version stays available, and the one-version-per-player rule applies.

## Mathematical formulation

Let `O` be the owned cards and `M` the market candidates, with positive whole
**budgeted** prices `p_c` (the quote, or with a safety buffer `β` the quote ×
(1 + β) rounded **up**; quotes themselves are never changed and a missing or
zero price is rejected, never read as 0). The existing lineup model has, for every card `c` and slot `s`, a
binary `x[c,s]`, plus the chemistry variables, and it already enforces:

- each slot is filled;
- each card is used at most once;
- each `assetId` appears at most once, which now spans owned and market cards;
- eligibility, locks, exclusions and loans;
- the manager and the minimum chemistry.

Let `y_c = Σ_s x[c,s] ∈ {0,1}` (card `c` starts).

**Budget and purchase limit, with no new variables:**

    Σ_{c∈M} p_c · y_c ≤ B          (coins)
    Σ_{c∈M} y_c       ≤ K          (purchases, 0 ≤ K ≤ 11)

Each candidate is a distinct card used at most once, so it is charged at most
once. Owned cards cost nothing, and an unselected candidate costs nothing.

**Objective: unchanged.**

- Balanced, quality and chemistry-first: `mean positional score + w_c · chemistry`.
- Chemistry-adjusted: the mean of the card-slot-level scores, using the Phase 4C/4D variables.

The chemistry bonus is never added to the chemistry-adjusted objective.

**Stages (lexicographic).** One plan runs up to three optimizer stages:

1. **Owned-only:** the best owned-only XI. It is also a known feasible plan: it buys nothing.
2. **Maximize:** maximise the objective subject to the budget. Let `v*` be the best objective of every validated lineup known: the maximize result, the owned-only XI, and in a frontier the previous budget's plan.
3. **Cheapest:** only when the best known plan spends coins. Add `objective ≥ v* − τ` (`τ = 10⁻⁶`) and **minimise** `12 · Σ_{c∈M} p_c y_c + Σ_{c∈M} y_c`.

The recommendation is the best validated lineup among all of them. Take the
highest objective; within `τ` of it, the fewest coins, then the fewest
purchases. So a stage stopped at its limit **never** leads to a plan worse than
one already known, the owned-only XI in particular. The plan records which
lineup was used (`source`).

**Proof status, per stage.**

- `proof.objective` is `proven` only when the maximize stage completed. No plan within the budget is better by more than `τ`.
- `proof.cheapest` is one of:
  - `proven`: the cheapest stage completed, so no plan reaching the objective costs less;
  - `nothing-bought`: zero coins, minimal by definition;
  - `not-proven`.
- The plan's status is `optimal` only when both are proven. A plan whose objective is proven but whose cheapest stage stopped is `feasible`; it is never called the cheapest.

**Numerical tolerances.**

| Tolerance        | Value                                   | Where                                          |
| ---------------- | --------------------------------------- | ---------------------------------------------- |
| HiGHS gaps       | `mip_rel_gap = 0`, `mip_abs_gap = 10⁻⁷` | proven objective is exact to 10⁻⁷              |
| Equal objectives | `τ = 10⁻⁶`                              | cheapest-stage floor and plan selection        |
| Score check      | 10⁻⁹ per slot                           | independent verification                       |
| Objective check  | 10⁻⁶                                    | independent verification                       |
| Coins            | exact integers                          | budget, spend and the 12·coins + purchases key |

`τ` is well above the solver tolerance and far below any displayed
difference: scores are shown to 0.001.

Because coins are whole numbers and purchases ≤ 11 < 12, minimising
`12·coins + purchases` is exactly "fewest coins, then fewest purchases". Pass 1
solves the original problem, so spending nothing is always allowed whenever
the owned cards alone can field a valid XI. A purchase is recommended only
when it raises the objective by more than `τ`.

**Time limit.** A job has **one** limit, shared by its stages:

- the owned-only stage gets a quarter;
- maximize gets two thirds of what remains;
- the cheapest stage gets the rest.

Unused time rolls forward, so allowances overlap but never exceed what is
left. About 5% (at most 1 s) is held back for validation. A frontier shares
its limit across budgets, each getting an equal share of what remains. Every
plan reports, per stage, the time allowed, the wall time, problem compilation
and HiGHS model construction, plus validation time and the total.

**Solvers.**

- **HiGHS:** the budget and purchase rows are added to the existing MIP, and pass 2 replaces the cost vector. There is no separate solver.
- **Branch-and-bound** stays valid:
  - candidates that cost more than the budget on their own are removed up front;
  - the coins and purchases committed so far are tracked, and a branch that would exceed either limit is pruned;
  - every existing upper bound relaxes a problem that has no budget, so it is still a valid bound with one, because the budget only removes solutions;
  - in pass 2 the threshold is the floor, and branches whose committed spend already exceeds the cheapest plan found are pruned.

  The warm-start heuristic respects the budget.

**Original XI.** The best owned-only XI is computed under the identical
configuration, which is the same as a budget of 0. It reproduces the ordinary
optimizer exactly: 89.127 at 30/33 for the balanced baseline.

- **No owned-only XI exists** (proven infeasible): there is no comparison. Objective changes are null and the plan says so.
- **Owned-only stage stopped unproven:** the comparison may overstate the improvement, and the plan warns about this.
- **The transfer search finds a better owned-only lineup** (zero purchases): that lineup becomes the comparison, with a note.

**Monotonicity.** With only the budget changing, the feasible set grows with
`B`, so the proven optimal objective can't decrease. In a frontier, each budget
is also offered the previous budget's plan as a fallback. The recommended
objective therefore never decreases, even when a search is unproven. The
frontier tests assert this.

**Optimality scope.** "Optimal" means proven best, then cheapest, **within the
supplied candidates and the configured constraints**. It says nothing about
cards that aren't in the market file.

### Independent verification

Every returned plan is re-checked without the solvers:

- coins within the budget;
- purchases within the limit;
- the reported spend matches;
- no player appears twice;
- every starter is eligible for their slot;
- locks and exclusions are kept;
- owned starters are owned items, and purchases have market keys;
- chemistry recomputed by the Phase 3 engine;
- the minimum chemistry is met;
- every slot's score recomputed by the scoring engine;
- the objective recomputed.

A failed check withholds the plan.

### Budget frontier and price sensitivity

- **Frontier: a separate job.** A plan never waits for it. It solves the same configuration at 0; 25,000; 50,000; 100,000; 150,000; 250,000; 500,000 and 1,000,000 coins, plus the requested budget. It reports for each budget:
  - spend and purchases;
  - the change in objective;
  - chemistry;
  - both efficiency measures;
  - time and per-stage proof status.

  Cancelling keeps the budgets already solved, and lists the rest as not computed.

- **Two efficiency measures, labelled apart:**
  - **Average efficiency:** total objective change × 10,000 / quoted coins spent.
  - **Marginal efficiency:** change in objective over the previous budget × 10,000 / increase in budget.

  Marginal returns **need not fall** as the budget grows. A larger budget can unlock a better combination, and the report claims no diminishing returns.

- **No gain and dominated rows.**
  - **No gain:** a smaller budget's plan is as good (within `τ`), so the extra budget bought nothing.
  - **Dominated:** another row is at least as good and costs no more (budgeted coins), and is strictly better in one. With fallbacks this should not occur, but it is reported if it does.
- **Price sensitivity.** Each plan is re-priced at +10%, +20% and +30% of its quotes (rounded up), and the report says whether it still fits the budget.
  - `--price-increase <pct>` re-plans with raised quotes.
  - `--price-buffer` / **Price safety buffer** (0, 5, 10 or 20%) plans with the budget enforced on buffered prices. The quoted and the budgeted cost are shown separately.

## Displaced players

Players who lose their starting place **stay in the club**. Nothing is sold,
and sales aren't used to fund purchases. Selling, market fees, tradeability and
price uncertainty belong to a later phase. Plans also list:

- owned bench cards who enter the XI;
- owned starters who move to another slot.

## Saved plans

The web app saves plans under `data/app/transfer-plans/`, kept apart from
squads, results and snapshots, and every saved plan is marked
`hypothetical: true`. The market file is `data/market/market.json`. Both are
git-ignored, like everything under `data/`. The demonstration generator never
overwrites a market file that isn't itself demonstration data.

## Using it

```
fc27-club market-demo --out data/market/market.json --size 500
fc27-club transfers --market data/market/market.json --budget 150000 \
  --max-purchases 3 --formation 4-3-3 --price-buffer 10
fc27-club transfers --market data/market/market.json --budget 150000 \
  --max-purchases 3 --formation 4-3-3 --frontier --time-limit 180
```

`--time-limit` is the whole run's limit, shared by its stages.

All optimize options apply except multi-formation and multi-lineup options, including:

- the scoring source;
- the reference;
- the objective;
- the style table and policy;
- minimum chemistry;
- locks, exclusions, loans, the manager and classifications.

In the web app, open **Transfers**.

## Real market data (Phase 7B-A)

**Permission.** A later written update from DataFluxor (recorded locally,
with the license configuration) permits retrieving transfer candidates,
paging and filtering the catalogue through documented endpoints, and caching
and refreshing console and PC prices, for personal and commercial use. Raw
data and API access may not be resold, sublicensed or given to third
parties; keys stay server-side; quotas may not be circumvented; use must
comply with EA's terms. DataFluxor is not affiliated with EA and does not
disclose how it collects data, so this is **not** authorization from EA and
does not settle upstream data rights. The local configuration enables the
`market-candidates` and `market-prices` scopes only: no full catalogue import
(`catalogue-mirror`), no price refresh endpoint, no artwork.

**Import** (`fc27-club datafluxor-market-import`, CLI only):

- `--dry-run` prints the planned requests; a live run needs the license
  scopes, the persistent request ledger, `DATAFLUXOR_API_KEY` and
  `--approve-requests` covering the plan's hard maximum.
- The pilot plan: one page (100 cards, details included, console-priced,
  at most 250,000 coins) per position (GK, CB, LB, RB, CM, LW, RW, ST, with
  alternative positions included), per chemistry league (`--leagues`), and
  one cheapest-first page of 87+ cards; then at most 2 console and 1 PC
  price requests of 500 EA ids. Hard maximum 15 requests.
- Requests go through the one HTTP transport: documented paths only,
  sequential, at least 3.5 s apart, never retried, counted in the ledger
  before they are sent, stopped by any error, authentication or rate-limit
  response, unexpected credit cost, or schema mismatch.
- Saved responses (`data/datafluxor/market-responses/<import>/`) keep no
  image or asset fields. `--from-saved <dir>` rebuilds the market from them
  without a request, reproducing the same dataset.
- Each import is archived (`data/market/datafluxor/imports/<import>.json` and
  `.report.json`). The current market is replaced only by a complete import
  with at least one candidate; an interrupted one is kept as `.partial.json`.

**Normalization rules** (`src/transfers/datafluxorMarket.ts`):

| Field           | Rule                                                                                                                                                                                                                                                                                                                                                                              |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Identity        | EA item id (card version) and base player id, both required. Replaced club-move copies and cards the provider marks as not in game are rejected. The same EA id returned with a different provider card, player or rating is a conflict and rejected. The provider's card id is kept only as provenance.                                                                          |
| Positions       | List records carry only the main position. A card returned by a single-position query with alternative positions included (`pos=X&alt=1`) is eligible at X by that documented filter. Nothing else is assumed: `positionsEvidence` is `primary-only` or `primary-and-filter`. Goalkeepers stay GK only.                                                                           |
| Attributes      | Face attributes are required. Detailed attributes are kept only when they reproduce the face attributes (the owned-card check); otherwise they are left out and the card is scored like one without detail.                                                                                                                                                                       |
| PlayStyles      | Kept as the provider's names, never turned into EA codes. Scored only in experimental mode, only for names the frozen reference maps to exactly one code (as inferred).                                                                                                                                                                                                           |
| Classification  | The provider's card group is recorded as a provider claim. Chemistry treats every purchase as a standard card (provisional) until its type is declared.                                                                                                                                                                                                                           |
| Chemistry style | Listings record none, so `chemistryStyleId` is null (unknown); the equipped-style policy gives no boosts, and no consumable is in any price.                                                                                                                                                                                                                                      |
| Prices          | One candidate per platform. The dedicated price endpoint is preferred (it must name the same provider card), then the list record's per-market quote, then its summary price; the source is recorded. Zero ("nothing listed"), pending, no-market and missing prices are unknown, never 0. The observation time is the quote's own (`observed_at`), so ages are computed from it. |

**Optimization.** `transfers --market data/market/datafluxor/market.json`
(CLI) or "Market data: Imported real market" (web). A real market rejects
synthetic candidates and the demonstration market rejects provider
candidates; neither file stands in for the other. A real card version the
user already owns is "already owned", not a purchase; other versions of an
owned player remain available (one version per player still applies).
Results and saved plans record the market kind, the import id and time, and
every purchase's quote and observation time, so a saved plan can be
reproduced. Recommendations are **preliminary**: the candidates are a sample,
the club data is partial (a suggestion may be a player already owned outside
the imported cards), and "optimal" applies only to the supplied candidates.

## Market data quality (Phase 7B-A2)

An offline audit of the cached pilot responses against the documented schema
(OpenAPI 1.4.0) found no adapter misreading. The platform mapping (`ps` →
console), units (coins), `0` = nothing listed, and observation times were
read correctly. The suspicious quotes are **provider-supplied values**: what
the adapter lacked was a check of each players-list price against the
provider's own per-card evidence. Nothing is corrected or re-priced; an
unsupported quote is rejected with its reason.

**Two kinds of observation.** Each price item says where its price comes from
(`price_source`): `card` is the provider's latest per-card read of the card's
own listings (with `listings` and the EA price range `price_range_min` /
`price_range_max`); `list` is a newer players-list price, which carries no
listings or range of its own. The adapter records `price.exact` (true for a
per-card read) and the card's latest per-card read (`price.perCardRead`).

**Rejected quotes** (`quoteSupport` in `src/transfers/market.ts`):

| Problem                | Rule                                                                                                                                            |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `list-without-listing` | A players-list price whose card's last per-card read found nothing listed or no EA price range (several were Icon and Hero cards at 750 coins). |
| `list-outside-range`   | A players-list price outside the card's EA price range.                                                                                         |
| `at-ea-maximum`        | A per-card read whose lowest listing sits at the EA maximum (`at_range_max`): the true price is unknown.                                        |

**Quote policy** (`--quotes`, web "Quotes"): `per-card` (default for real
markets) uses only per-card reads; a real quote without the flag is not
assumed to be one. `any` (exploratory) also uses supported players-list
prices. Per-card only gives fewer candidates (155 of the 643 console cards in
the pilot); neither kind guarantees a purchase at the quoted price.

**Freshness.** For a real market the defaults follow the provider's quote
threshold: 15 minutes (`--max-price-age 0.25`), stale quotes excluded. The
demonstration market keeps 24 hours, flagged. Quote ages are measured when a
plan is made, from each quote's own observation time, which is reported apart
from the import time. When nothing is fresh enough the CLI exits with code 3
and the website shows why; neither switches to stale or demonstration prices.
Offline research must say so: `--as-of <time>` measures ages at a recorded
time and labels the result HISTORICAL; `--stale flag` or a longer threshold
uses old quotes, flagged as stale. Saved plans keep their quotes and
observation times.

**Positions.** The extra positions come only from single-position queries
with the documented `alt=1` ("also matches alternative positions"). Every
owned card that appeared in such a page at a position other than its main one
is eligible there in the EA export (18 of 18), and every owned card's provider
main position matches EA's (46 of 46). League and price pages assign nothing.
Cards seen only in those pages stay at their main position.

**Special cards** (`--special`, web "Icon, Hero and promo cards"): provider
labels are claims, so chemistry scores these cards as standard cards. That
may overestimate or underestimate their chemistry. `exclude` leaves out every
card whose provider label is not "standard"; no new chemistry rule is added.

**Progress.** During the cheapest-plan stage, the solver's objective is an
internal cost (−(12 × coins + purchases)). Progress now reports the spend of
the cheapest plan found so far instead of showing that value as the best
objective.

## Requirements still open for real market data

1. **Upstream rights.** DataFluxor's permission does not establish EA's rights or the provider's collection methods.
2. **Alternative positions.** List records do not carry them; the single-card endpoint does (1 request per card).
3. **Special card types.** Provider claims stay inactive until declared (`--special exclude` leaves them out).
4. **Listing chemistry styles.** Not recorded by the provider.
5. **Wording.** Prices remain quotes: tax, availability and price movement mean a plan can't promise a purchase price.
