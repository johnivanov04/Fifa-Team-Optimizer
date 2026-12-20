# FC 27 Positional Scoring: Research and Specification

_Researched 2026-12-06. Scoring profiles version `2026-12-06` (`src/scoring/profiles.ts`)._

**What the scores are:** heuristic estimates of how well a card's attributes
suit a position, using configurable weights that are **subjective starting
hypotheses**. They are **not** measured gameplay performance, have **not**
been fitted to match outcomes, and do **not** reproduce any partner site's
rating formula or dataset.

## Evidence categories

| Category        | Meaning                                                                  |
| --------------- | ------------------------------------------------------------------------ |
| **Official**    | Stated by EA for FC 27 (pitch notes, title-update notes), read directly. |
| **Community**   | Reported by community sites for FC 27; not confirmed by EA.              |
| **Subjective**  | A gameplay preference or judgement (most weights and bonus sizes).       |
| **Engineering** | A modelling choice made for this application.                            |

## Research findings

### Official (EA, FC 27)

| Finding                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Source                                                                                                                  |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| PlayStyles by category. Finishing: Acrobatic, Chip Shot, Dead Ball, Finesse Shot, Gamechanger, Low Driven Shot, Precision Header. Passing: Incisive Pass, Inventive, Long Ball Pass, Pinged Pass, Tiki Taka, Whipped Pass. Ball Control: First Touch, Press Proven, Rapid, Technical, Trickster. Defending: Aerial Fortress, Anticipate, Block, Intercept, Jockey, Slide Tackle. Physical: Bruiser, Enforcer, Long Throw, Quick Step, Relentless. Goalkeeper: 1v1 Close Down, Cross Claimer, Deflector, Far Reach, Far Throw, Footwork. The page says 36 in total but lists 35. | [What are PlayStyles (FC 27)](https://www.ea.com/games/ea-sports-fc/fc-27/news/what-are-playstyles), 25 Sep 2026        |
| PlayStyle+ (gold badge) boosts the same effect further than a regular (silver) PlayStyle.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | same                                                                                                                    |
| Launch balance: Finesse Shot outcomes depend more on attributes; Quick Step's boost reduced, "giving more importance to the Acceleration attribute"; Rapid slightly reduced; Low Driven lost its shot-speed boost; Tiki Taka and Pinged Pass lost trap-error effects; Technical and Precision Header PS vs PS+ gap narrowed; Intercept reach added for high-Interceptions players without the PlayStyle.                                                                                                                                                                        | [Gameplay Deep Dive](https://www.ea.com/games/ea-sports-fc/fc-27/news/pitch-notes-fc27-gameplay-deep-dive), 29 Jul 2026 |
| Off-balance dribbling is driven by Balance, Agility and Dribbling. Manual defenders have increased jockey speed. Clean headers are harder to achieve.                                                                                                                                                                                                                                                                                                                                                                                                                           | same                                                                                                                    |
| Maximum PlayStyles+ per item reduced from five to three. Special items released in FC 27 get Role++ across every role in their primary and secondary positions.                                                                                                                                                                                                                                                                                                                                                                                                                 | [FUT Deep Dive](https://www.ea.com/games/ea-sports-fc/fc-27/news/pitch-notes-fc27-fut-deep-dive), 2 Aug 2026            |
| v1.3.0 (26 Nov 2026): "Shorter players are not able to bump much taller opponents off the ball as easily as before"; right-stick flicks weakened; goalkeeper near-post positioning improved.                                                                                                                                                                                                                                                                                                                                                                                    | [Title Update v1.3.0](https://www.ea.com/games/ea-sports-fc/fc-27/news/fc27-title-update-v1-3-0)                        |

**Not stated by EA for FC 27** (pages read): AcceleRATE thresholds, the
effects of skill moves, weak foot or preferred foot, the per-position role
list, Role+ / Role++ effects beyond "familiarity", and chemistry-style boost
values.

### Community (not confirmed by EA)

| Finding                                                                                                                                                                                                                     | Sources                                                                                                                                                                                               |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Chemistry styles keep FC 26's 3 / 6 / 9-point model, scaled down at lower chemistry. Per-attribute values differ between sites.                                                                                             | [FIFPlay](https://www.fifplay.com/fc-27-chemistry-styles/), [FIFAUTeam](https://fifauteam.com/fc-27-chemistry-styles/), [PlayHub](https://playhub.com/blog/ea-fc/fc-27-chemistry-styles-guide-573400) |
| AcceleRATE (Explosive / Controlled / Lengthy) depends on height, Acceleration, Agility and Strength. FC 27 reportedly narrows the gap between types, and Lengthy was reportedly weakened. FC 27 thresholds are unconfirmed. | [FIFPlay](https://www.fifplay.com/fc-27-accelerate/), [Timesaver](https://timesaver.gg/blog/fc-27-accelerate-update-lengthy-nerf-team-press-changes)                                                  |
| About 37 position/role slots (3–5 roles per outfield position). Sources disagree about which roles are new.                                                                                                                 | [Timesaver](https://timesaver.gg/blog/fc-27-player-roles-explained-all-37-role-familiarity), [FIFAUTeam](https://fifauteam.com/fc-27-roles/)                                                          |
| Pace remains highly valued in competitive play. This is a long-standing community consensus, not measured here.                                                                                                             | general community guides                                                                                                                                                                              |

### Subjective (used as starting hypotheses)

- Which face attributes matter most at each position. See the weights
  below.
- Which PlayStyles help at which position, and by how much.
- How much skill moves, weak foot and height matter.
- The tactical multipliers for the counter, possession and defensive
  profiles.

## Scoring model

### Components

| Component           | Used in             | Status with today's data     | Rule                                                                                                                                                                           |
| ------------------- | ------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| eligibility         | filter              | evaluated                    | The card's own eligible positions. Rankings exclude ineligible cards by default.                                                                                               |
| attributes (face)   | baseline + enriched | **evaluated**                | Σ weight × face attribute (weights sum to 1, so the result is 0-100)                                                                                                           |
| detailed-attributes | enriched            | evaluated where checked      | Category-preserving adjustment (see "Scoring modes"), only when the detailed attributes reproduce the card's own face attributes. Never replaces or duplicates the face score. |
| playstyles          | enriched            | unavailable (codes unmapped) | Verified labels only. PS = table points, PS+ = ×2, capped at +6.                                                                                                               |
| roles               | enriched            | unavailable (codes unmapped) | Verified labels only. Role++ in the selected role +3, Role+ +1.5.                                                                                                              |
| skill-moves         | enriched            | unavailable                  | Attacking positions: (stars − 3) × 0.75                                                                                                                                        |
| weak-foot           | enriched            | unavailable                  | CM and further forward: (stars − 3) × 0.75                                                                                                                                     |
| physical            | enriched            | unavailable                  | GK / CB / ST: (height − 182 cm) / 10 × 0.5, capped at ±1.5                                                                                                                     |
| chemistry-style     | —                   | never applied                | Boost values are unverified. Chemistry is reported separately.                                                                                                                 |

- **baselineScore** uses face attributes only. It is comparable across all
  cards whatever their metadata, so it is **the default ranking key**.
- **enrichedScore** is the baseline plus the detailed adjustment and the
  bonuses the scoring mode admits, clamped to 0–100. It is only comparable between cards with the same
  coverage signature. Ranking by it when coverage differs produces a
  warning.

### Missing data

- Unavailable components add **0**. They are listed with a reason and never
  counted as a weakness.
- Unresolved PlayStyle or Role codes are **not** treated as absence. The
  component is "unavailable" or "partial", and `potentialPoints` gives the
  upper bound they could add.
- Two otherwise identical cards get the **same baseline and share a rank**,
  even if one has richer metadata.
- Only verified values pass from enrichment to scoring. Inferred values
  (for example skill moves borrowed from a reference card) are dropped. The
  one exception is the enhanced-experimental mode's PlayStyle labels, which
  stay marked "inferred" in every component, term and explanation.
- A card without checked detailed attributes gets a detailed adjustment of
  0, and the adjustment is centred so that 0 is the club average at that
  position and role (see "Scoring modes").

### Explanations

Baseline terms (weight × value) sum exactly to the baseline. Enriched terms
plus `clampAdjustment` sum exactly to the enriched score. In a pairwise
comparison, the per-attribute drivers sum exactly to the score difference.
Tests enforce all three.

### Chemistry

Intrinsic scores exclude chemistry. `evaluateLineup` returns each slot's
intrinsic score and its chemistry side by side, passes through the Phase 3
provisional flags, and sets `chemistryAdjustedScore` to null. **The Phase 5
optimizer must add chemistry exactly once**, from the chemistry result.

## Scoring modes (Phase 4B)

Three modes. **Baseline is the default everywhere** (CLI and web app). In
the web app one "Scoring mode" selector, shared by My Club and the
Optimizer, drives club scores, player explanations, optimization, lineup
evaluation, replacements and manual edits. Every result and saved squad
records its mode and scoring reference; edits and re-evaluations of a
result always use them, never the current selection. Results and squads
saved before Phase 4B-B carry no mode and are baseline.

| Mode                    | Ranks by                                              | Uses                                                                                 |
| ----------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `baseline`              | `baselineScore`                                       | Face attributes only. Unchanged from Phase 4.                                        |
| `enhanced-conservative` | `enrichedScore` of a card built with `mode` set to it | Baseline + detailed adjustment + bonuses from verified mappings and values only.     |
| `enhanced-experimental` | `enrichedScore` of a card built with `mode` set to it | Conservative + PlayStyle bonuses from strongly supported **inferred** code mappings. |

CLI: `optimize --score-source <mode> --metadata <file> [--reference <file>]`;
`score`, `rank`, `rank-all`, `compare-players` and `score-coverage` take
`--metadata <file> --score-mode <mode> [--reference <file>]`;
`scoring-reference --metadata <file> --out <file>` writes a frozen reference;
`playstyle-evidence --metadata <file>` prints the inferred mappings and
their evidence.

### Frozen scoring reference

Two inputs of the enhanced modes are population statistics: the
detailed-adjustment centring (below) and the inferred PlayStyle mappings.
Both are stored in a **scoring reference** (`src/enrichment/scoringReference.ts`)
that is built once and then frozen:

- The web server builds it on the first enhanced request, from the latest
  complete snapshot and the local metadata, stores it under
  `data/app/scoring-references/` (git-ignored) and marks it active. It is
  never rewritten or rebuilt implicitly, so importing new cards does not
  move any existing card's enhanced score.
- Each enhanced result stores the reference id. Re-evaluating or editing a
  result whose reference file is missing is refused (409) rather than
  silently re-scored with another reference.
- The CLI uses `--reference <file>` when given; otherwise it builds an
  unfrozen reference from the snapshot and says so on stderr.
- Regenerating is an explicit step (`scoring-reference`), which gives a new
  id; old results keep theirs.

### Detailed adjustment

EA's six outfield face attributes are fixed weighted means of detailed
attributes (`FACE_FORMULAS` in `src/scoring/faceModel.ts`):

- PAC = .45 acceleration + .55 sprint speed
- SHO = .05 att. positioning + .45 finishing + .20 shot power + .20 long shots + .05 volleys + .05 penalties
- PAS = .20 vision + .20 crossing + .05 FK accuracy + .35 short passing + .15 long passing + .05 curve
- DRI = .10 agility + .05 balance + .05 reactions + .30 ball control + .45 dribbling + .05 composure
- DEF = .20 interceptions + .10 heading + .30 def. awareness + .30 standing tackle + .10 sliding tackle
- PHY = .05 jumping + .25 stamina + .50 strength + .20 aggression

PAC, SHO, PAS, DEF and PHY are the long-standing community formulas. The DRI
weights were fitted by least squares and rounded. On every unmodified
outfield card in the local sample, all six reproduce the owned face values
to within rounding. Goalkeeper face attributes are the gk_* detailed
attributes themselves.

**Consistency check (`faceConsistency`).** A card's provider detailed
attributes are used only if, through the formulas above, they reproduce
that card's own EA face attributes to within 1 point per category. This is
a **consistency check, not verification of each attribute**: it bounds each
category's weighted mean, so an error in one low-weight attribute, or
errors that offset each other, can pass (bounds below). Provider values
that disagree with the owned card are ignored and reported, so modified
cards (Evolutions, upgrades, stale data) cannot leak reference stats into
scoring, on top of enrichment's own `modifiedFromReference` withholding.
Scores and the UI call such data "consistency-checked", never "verified".

**Adjustment.** Inside each category c the position's own sub-attribute
mix t replaces EA's mix a:

    G_c = Σ_k (t_ck − a_ck) · d_k
    raw = Σ_c w_c · α · G_c
    adjustment = raw − Σ_c w_c · α · Ḡ_c(position)

- w_c: the position's face weight for c after role multipliers;
- t_ck: the position group's detailed weights restricted to c and
  renormalized (no detailed weight in c: EA's mix stands, so 0);
- a_ck: EA's formula weight; d_k: detailed attribute;
- α (`bonuses.detailedBlend`, default 0.5): blend strength;
- Ḡ_c(position): the mean gap in the frozen reference, over consistency-
  checked outfield cards eligible at the position. Because the offset is
  linear in w and α, one stored table serves every profile, role and blend.

Properties:

- **No double counting.** Σ_k t_ck = Σ_k a_ck = 1, so each category keeps
  its weight w_c. A card whose sub-attributes are equal within a category
  gets 0 there. α = 0 gives exactly the baseline.
- **Missing data is neutral against the reference.** Raw adjustments
  average +0.1 to +1.2 points by position, because elite cards are
  strongest in the sub-attributes positions emphasize. Without centring,
  cards lacking checked data would lose that much just for missing data.
  Centring subtracts the reference mean, so a card without usable data
  (adjustment 0) sits exactly at the reference average. The offset is its
  own explanation term ("reference average at POS").
- **Centring never reorders cards that have data.** The offset is the same
  for every card at a position and role, so it only shifts cards with data
  relative to cards without data, and absolute values.
- **Goalkeepers:** adjustment 0.

**Undetected-error bound.** An error e in one attribute k moves its
category's formula value by a_ck · e, so the check (tolerance 1) can miss
|e| up to 1 / a_ck: 20 points for a weight-.05 attribute (positioning,
volleys, penalties, FK accuracy, curve, balance, reactions, composure,
jumping). Such an error moves the adjustment by at most
w_c · α · |t_ck − a_ck| / a_ck. With the balanced weights the largest single
bound is about 0.94 points (ST, att. positioning); `undetectedErrorBound`
computes it for any position. Any error larger than these bounds is caught.

**Club-dependent vs fixed reference centring.** Phase 4B centred on the
live club average, recomputed on every request. That made every card's
enhanced score depend on which other cards were imported: importing one
new card changed others' scores and could flip a near-tie XI. Phase 4B-B
freezes the population statistics in the reference instead.
Consequences: (1) on the snapshot the reference is built from, scores are
identical to Phase 4B (the reference mean equals the club mean, by
linearity); (2) after later imports, existing cards keep their scores and
new cards are scored against the old reference, so the adjustment no longer
averages exactly 0 over the new club; (3) results are reproducible from
their stored reference id.

### Experimental PlayStyles

`inferPlayStyleMappings` (`src/enrichment/playStyleInference.ts`) reuses
enrichment. Its strong mappings are frozen into the scoring reference, so
importing cards cannot change them silently. For every unmodified, exactly matched card whose per-tier
counts match, it compares the owned trait codes (baseTraits PlayStyles,
iconTraits PlayStyles+) with the reference card's PlayStyle names.

- A name agrees with a code on a card when both are absent, or both are
  present in the same tier. Candidates must agree on every usable card.
- **Strong** means: exactly one candidate, no other code with that
  candidate, at least 2 distinct players carrying it, and the closest rival
  name ruled out by at least 5 distinct players.
- Only strong mappings are scored. Labels are applied to the **owned**
  codes, so every card, including modified and unmatched ones, gets the
  same treatment from its own data.
- Every mapping is "inferred". It rests on the reference source's per-card
  names, not on in-game verification. Points from it carry
  `basis: "inferred"` and "(inferred)" in the term key. A verified mapping,
  when one exists, always takes precedence.

### Excluded from both enhanced modes

| Data                              | Why                                                                                                |
| --------------------------------- | -------------------------------------------------------------------------------------------------- |
| Role+ / Role++                    | No verified role names. Left-side blocks are ambiguous, and inferred role labels are never scored. |
| Skill moves, weak foot            | The code decoding is an inferred pattern.                                                          |
| Height                            | The reference height has no independent check against the owned card.                              |
| Goalkeeper PlayStyle codes        | Their inferred mappings are weak (closest rival ruled out by only 3–4 players).                    |
| AcceleRATE, chemistry-style boost | Provider claims and unverified boosts. Chemistry rules are unchanged.                              |

### Behaviour on the local sample (offline analysis, 2026-12-17)

- Baseline still reproduces the established optimum exactly.
- **Conservative:** the optimum changes several players, but the
  baseline XI scores only about 0.1 objective points below it under the
  same scoring: a tie. ±20% face-weight changes and α between 0.25 and
  1 move it by up to 8 players.
- **Experimental:** the margin over the baseline XI is about 0.7 points.
  Halving or raising the PlayStyle table, capping at 3, or tightening the
  strength threshold switches between two near-equal XIs.
- **Baseline:** robust. ±20% on any single face weight leaves the XI
  unchanged, except physical ×1.2.
- **Not comparable across modes:** objective values differ in scale
  between modes. Experimental adds 0 to 6 PlayStyle points to most cards.
  The web app's comparison runs all three modes and shows a 3×3 matrix
  (each recommended XI evaluated under each mode); values are compared only
  within a column.
- **Bounds:** the enriched score is clamped to 0–100 (and the clamp is an
  explanation term). The highest enhanced score on the local sample is
  about 93, so the clamp never binds there; above 100 it would tie top
  cards.

## Position weights (balanced, subjective)

| Pos       | PAC     | SHO     | PAS     | DRI     | DEF     | PHY     | Roles (first = default)                    |
| --------- | ------- | ------- | ------- | ------- | ------- | ------- | ------------------------------------------ |
| CB        | .20     | –       | .10     | .05     | .40     | .25     | Defender, Stopper, Ball-Playing Defender   |
| LB / RB   | .25     | –       | .20     | .15     | .25     | .15     | Fullback, Wingback, Falseback              |
| LWB / RWB | .25     | –       | .20     | .20     | .20     | .15     | Wingback, Attacking Wingback               |
| CDM       | .10     | –       | .25     | .10     | .35     | .20     | Holding, Deep-Lying Playmaker, Centre-Half |
| CM        | .10     | .10     | .30     | .25     | .15     | .10     | Box-to-Box, Playmaker, Holding             |
| CAM       | .10     | .25     | .30     | .30     | –       | .05     | Playmaker, Shadow Striker                  |
| LM / RM   | .25     | .15     | .25     | .25     | .05     | .05     | Winger, Wide Midfielder                    |
| LW / RW   | .30     | .20     | .15     | .30     | –       | .05     | Winger, Inside Forward                     |
| CF        | .15     | .30     | .20     | .30     | –       | .05     | False 9, Shadow Striker                    |
| ST        | .25     | .40     | .05     | .20     | –       | .10     | Advanced Forward, Poacher, Target Forward  |
| **GK**    | DIV .25 | HAN .15 | KIC .05 | REF .30 | SPD .05 | POS .20 | Goalkeeper, Sweeper Keeper                 |

LWB, RWB and CF go beyond the requested 12 positions because FC 27
formations use them (Phase 5 needs them).

**Tactical profiles.** Each multiplies the balanced weights and then
renormalizes every position:

- **counter:** pace ×1.5, dribbling ×1.15, passing ×0.9, physical ×0.9;
  GK speed ×1.4, kicking ×1.2.
- **possession:** passing ×1.4, dribbling ×1.2, pace ×0.8, physical ×0.85;
  GK kicking ×1.5.
- **defensive:** defending ×1.4, physical ×1.2, shooting ×0.8, dribbling
  ×0.9; GK positioning ×1.2, handling ×1.1.

`--adjust attr=x` applies further user multipliers in the same way.

**Role multipliers.** For example, Target Forward physical ×1.6, Ball-Playing
Defender passing ×1.6, Sweeper Keeper speed ×1.5 and kicking ×1.3. Role
names follow community FC 27 lists. Role bonuses apply only when a verified
role-code mapping's label equals the role name.

**Detailed weights** (used only in the enhanced modes' within-category mix) are defined per position
group (GK, CB, FB, CDM, CM, CAM, WIDE, FWD) over the game's detailed
attributes. Examples: ST: finishing .22, acceleration .12, positioning .12,
sprint speed .10. CB: defensive awareness .20, standing tackle .16,
interceptions .12, strength .10.

## Validation status

- **Unit-tested:** weight normalization, bounds, monotonicity,
  determinism, hand-calculated scores for each position type, missing-data
  fairness, exact explanation reconciliation, and sensitivity behaviour.
- **Not validated:** whether higher scores mean better in-game
  performance. No match outcomes were measured. Treat score gaps of about
  1 point as ties: ±20% weight changes routinely move cards by that much.
