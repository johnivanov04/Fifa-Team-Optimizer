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

| Component           | Used in             | Status with today's data     | Rule                                                                                                                                  |
| ------------------- | ------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| eligibility         | filter              | evaluated                    | The card's own eligible positions. Rankings exclude ineligible cards by default.                                                      |
| attributes (face)   | baseline + enriched | **evaluated**                | Σ weight × face attribute (weights sum to 1, so the result is 0-100)                                                                  |
| detailed-attributes | enriched            | unavailable (no metadata)    | **Replaces** the face score when every weighted detailed attribute is verified. It is never added to it, so nothing is counted twice. |
| playstyles          | enriched            | unavailable (codes unmapped) | Verified labels only. PS = table points, PS+ = ×2, capped at +6.                                                                      |
| roles               | enriched            | unavailable (codes unmapped) | Verified labels only. Role++ in the selected role +3, Role+ +1.5.                                                                     |
| skill-moves         | enriched            | unavailable                  | Attacking positions: (stars − 3) × 0.75                                                                                               |
| weak-foot           | enriched            | unavailable                  | CM and further forward: (stars − 3) × 0.75                                                                                            |
| physical            | enriched            | unavailable                  | GK / CB / ST: (height − 182 cm) / 10 × 0.5, capped at ±1.5                                                                            |
| chemistry-style     | —                   | never applied                | Boost values are unverified. Chemistry is reported separately.                                                                        |

- **baselineScore** uses face attributes only. It is comparable across all
  cards whatever their metadata, so it is **the default ranking key**.
- **enrichedScore** is the attribute score plus bonuses from verified data,
  clamped to 0–100. It is only comparable between cards with the same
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
  (for example skill moves borrowed from a reference card) are dropped.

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

**Detailed weights** (used only when verified) are defined per position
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
