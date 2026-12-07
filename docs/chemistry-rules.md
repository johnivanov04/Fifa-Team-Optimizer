# FC 27 Ultimate Team Chemistry Rules

_Researched 2026-12-05; validated in-game 2026-12-06. Ruleset `fc27` version `2026-12-06` (`src/chemistry/rules.ts`)._

**In-game validation status.** One squad was checked in the FC 27 Web App in
three configurations (V1: baseline, out of position, manager). The engine
matched every observed value: 20/33, 12/33 and 24/33. That is evidence for
the specific mechanics those configurations exercised, listed under
"Validation results". It is **not** a claim of general parity. Several
mechanics remain unobserved (see "Remaining unverified mechanics").

## Evidence levels

- **Official:** stated by EA for FC 27, read directly.
- **Observed:** reproduced in an in-game validation. Applies only to the
  cases exercised, which are stated.
- **Community:** documented by community sites for FC 27. Not confirmed by
  EA for FC 27.
- **Assumption:** no source found. The engine's choice is stated and flagged.
- **Disputed:** sources disagree. The disagreement is recorded, and the
  engine reports both outcomes where possible.

## Sources

| Key       | Source                                                                                                                               | Read                                       |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------ |
| EA-LAUNCH | [EA, Pitch Notes: FC 27 Launch Update](https://www.ea.com/games/ea-sports-fc/fc-27/news/pitch-notes-fc27-launch-update), 14 Sep 2026 | Directly (HTTP 200)                        |
| EA-FUT    | [EA, Pitch Notes: FC 27 FUT Deep Dive](https://www.ea.com/games/ea-sports-fc/fc-27/news/pitch-notes-fc27-fut-deep-dive), 2 Aug 2026  | Directly                                   |
| FIFPLAY   | [FIFPlay, FC 27 Chemistry](https://www.fifplay.com/fc-27-chemistry/) (undated)                                                       | Directly                                   |
| TIMESAVER | [Timesaver.gg, FC 27 chemistry explained](https://timesaver.gg/blog/fc-27-chemistry-explained-icon-hero-link-changes), 15 Sep 2026   | Directly                                   |
| INGAME-V1 | User's in-game checks in the FC 27 Web App, 2026-12-06 (card identities kept locally in `data/validation/`)                          | User-reported                              |
| EA-FIFA23 | EA, FIFA 23 FUT Chemistry Pitch Notes (introduced the current 0–3 system)                                                            | Search summary only; the URL now redirects |
| FIFPLAY-F | [FIFPlay, FC 27 formations](https://www.fifplay.com/fc-27/formations/?mode=fut) and per-formation pages                              | Directly; layouts are images, text only    |

EA-LAUNCH has a "Chemistry Changes" section covering **only** ICONs, Heroes,
Hall of FUT and boosted items. EA published no FC 27 statement on
thresholds, managers or positions. No rule outside that section should be
read as officially unchanged.

## Rules

| #   | Rule                                                                                                                                          | Level                                                                 | Source                                   |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | ---------------------------------------- |
| R1  | Each starter has 0–3 chemistry. Squad chemistry is the sum over the starting XI, at most 33.                                                  | Community                                                             | FIFPLAY                                  |
| R2  | Thresholds (players needed for +1/+2/+3): **Club 2/4/7, Nation 2/5/8, League 3/5/8**. The player counts himself.                              | Community; **partly observed** (see V1)                               | FIFPLAY, TIMESAVER, INGAME-V1            |
| R3  | A player's chemistry = club + league + nation points, capped at 3. Position adjacency no longer matters.                                      | Community                                                             | FIFPLAY                                  |
| R4  | Out of position (slot position not among his positions): 0 chemistry and **no** contribution to club/league/nation counts.                    | **Observed** (V1-X1)                                                  | FIFPLAY, INGAME-V1                       |
| R5  | Any of a player's listed positions (preferred or alternate) counts as in position.                                                            | Community                                                             | FIFPLAY ("multiple preferred positions") |
| R6  | Substitutes and reserves neither receive nor give chemistry. Squad chemistry locks at kick-off.                                               | Community                                                             | FIFPLAY, TIMESAVER                       |
| R7  | **ICONs**: full chemistry in position, **+1 League to every League** in the XI, **+1 Nation (reduced from +2)**.                              | **Official**                                                          | EA-LAUNCH                                |
| R8  | **Heroes**: full chemistry in position, **+1 League (reduced from +2)**, +1 Nation (unchanged).                                               | **Official**                                                          | EA-LAUNCH                                |
| R9  | **Hall of FUT** items "follow the same Chemistry rules as Heroes".                                                                            | **Official**; full chemistry and own-league contribution **observed** | EA-LAUNCH, INGAME-V1                     |
| R10 | Some Campaign / Special items receive boosted chemistry. EA "will be more selective" about this. Which items, and how much, is not published. | Official (existence only)                                             | EA-LAUNCH                                |
| R11 | Men's and women's players link through nation, and through club when their clubs are affiliated. They never link through league.              | Community                                                             | FIFPLAY, TIMESAVER                       |
| R12 | Manager: adds one increment to the nation and league counts (`threshold-count`).                                                              | **Observed, partly** (V1-X2); see below                               | EA-FIFA23, INGAME-V1                     |
| R13 | ICON / Hero / Hall of FUT club contribution: +1 to own club, like a standard card.                                                            | **Assumption**                                                        | none                                     |

### Manager contribution (R12)

**Default rule: `threshold-count`.** The manager adds one increment to his
nation count and one to his league count; starters then earn points from the
normal thresholds.

**In-game evidence (V1-X2).** A Dutch manager with the Bundesliga as his
league was added to the validated squad. The observed result was 24/33,
matching `threshold-count` exactly for every player:

- Four Bundesliga starters had a league count of 4 (+1). With the manager
  it became 5 (+2), and each of them gained exactly 1.
- Two Dutch starters had a nation count of 2 (+1). With the manager it
  became 3, still +1, and they **did not** change.

**What this does not establish:**

- A **nation** increment that crosses a threshold (for example 1→2) has
  not been observed. In X2 the nation count 2→3 crossed nothing.
- A "flat +1 for sharing the manager's **league**" reading also predicts
  24 for X2, so it is **not excluded**. It differs from `threshold-count`
  only when the league increment crosses no threshold.

Results that depend on either unobserved case are marked provisional, with
the affected slots named.

**Historical alternative (contradicted).** FC 27 community guides
(FIFPLAY, TIMESAVER) describe `direct-point`: a starter sharing the
manager's nation **or** league gets +1 chemistry, at most +1. In X2 it
predicted 26/33, with both Dutch starters at 2, but both stayed at 1. The
ruleset no longer evaluates it. `ManagerMode` still supports
`direct-point`, and a ruleset can declare it as an alternative if new
evidence calls for it.

### Consequence of R7 worth checking

Because each ICON adds +1 to **every** league in the XI, two ICONs raise
every league count by 2. A player alone in his league then reaches count 3
and gets +1. The engine implements EA's wording literally; check it in-game.

### Not covered by any source

- Whether ICONs' "+1 League to every League" includes leagues represented
  only by out-of-position players. The engine counts in-position players
  only, consistent with R4.
- Loans: no source says loan items get different chemistry. The engine
  treats them like any card. Whether a loan may be **used** is a lineup
  validity question, handled by a configurable policy.
- Verified club-ID pairs for affiliated men's and women's clubs: none exist.
  The engine links clubs only through affiliations supplied with evidence.

## How the engine applies the rules

1. Contributors are in-position starters (R4, R5, R6).
2. Counts per raw club (or verified affiliation group), league and nation:
   standard +1 each. ICON: +1 nation, +1 own club, +1 to every league among
   contributors. Hero / Hall of FUT: +1 each. A custom boost adds its
   declared amounts.
3. Manager (`threshold-count`, R12): +1 to the manager's nation and league
   counts.
4. Each contributor's points: tiers from R2, summed and capped at 3, plus
   +1 in `direct-point` mode when sharing the manager. ICON / Hero / Hall
   of FUT / full-chemistry boosts get 3 when in position.

**Classifications are never inferred.** Club data has no documented field
identifying ICONs, Heroes, Hall of FUT or boosted items, and rarity codes
are unverified. A card is treated as standard **and the result is marked
provisional** unless the lineup file declares its classification (or sets
`defaultClassification` as an explicit user assertion).

**Provisional** results list every assumption that could change them:

- undeclared classifications;
- a manager case not yet observed in-game: a nation increment that raises a
  tier, or a league increment that does not;
- a disputed rule a ruleset still evaluates (FC 27 currently has none);
- mixed gender codes with unmapped clubs (possible affiliation links);
- a special card sharing a club with standard starters (R13);
- user-declared boosts.

## Formations

Existence: all 15 are listed for FC 27 Ultimate Team in FIFPLAY-F's index
(28 formations). **Only 4-3-3 has a confirmed layout** (in-game, V1). For the
rest, no exact slot layout could be confirmed, because
FIFPLAY-F shows layouts only as images, and EA published none. The layouts
used are the earlier-edition (FC 24–26) layouts. Where FIFPLAY-F's FC 27 text
contradicts them, the formation is marked **disputed**.

| Formation   | Slots used (after GK + back line)   | Status       | Note                                                       |
| ----------- | ----------------------------------- | ------------ | ---------------------------------------------------------- |
| 4-3-3       | CM CM CM · LW ST RW                 | **verified** | Observed in the FC 27 Web App (V1, 2026-12-06)             |
| 4-3-3 (2)   | CM CDM CM · LW ST RW                | community    | FIFPLAY-F: one CDM, two CMs                                |
| 4-3-3 (3)   | CDM CDM CM · LW ST RW               | **disputed** | FIFPLAY-F text: two CMs + one CAM                          |
| 4-3-3 (4)   | CM CAM CM · LW ST RW                | **disputed** | FIFPLAY-F text: three CMs                                  |
| 4-2-3-1     | CDM CDM · CAM CAM CAM · ST          | **disputed** | FIFPLAY-F text: LM, CAM, RM                                |
| 4-2-3-1 (2) | CDM CDM · LM CAM RM · ST            | **disputed** | FIFPLAY-F text: three CAMs (the two variants look swapped) |
| 4-4-2       | LM CM CM RM · ST ST                 | community    |                                                            |
| 4-4-2 (2)   | LM CDM CDM RM · ST ST               | community    | FIFPLAY-F text unspecific                                  |
| 4-2-2-2     | CDM CDM · CAM CAM · ST ST           | community    |                                                            |
| 4-2-4       | CM CM · LW ST ST RW                 | community    |                                                            |
| 4-3-2-1     | CM CM CM · CF CF · ST               | community    | FIFPLAY-F: "narrow supporting forwards"                    |
| 4-3-1-2     | CM CM CM · CAM · ST ST              | community    |                                                            |
| 3-5-2       | (CB×3) CDM CDM LM CAM RM · ST ST    | **disputed** | FIFPLAY-F text: two wing-backs, three central midfielders  |
| 3-4-2-1     | (CB×3) LM CM CM RM · CF CF · ST     | **disputed** | FIFPLAY-F text: wing-backs                                 |
| 5-3-2       | (LWB CB CB CB RWB) CM CM CM · ST ST | community    | FIFPLAY-F: three central midfielders                       |

Back lines: four-back formations use `GK LB LCB RCB RB`. Slot IDs are
stable and unique (`LCB`, `RCDM`, `LST`...). They are listed by
`fc27-club formations`. Any layout can be replaced in a lineup file with an
inline formation (status `user-supplied`). After an in-game check, set the
registry entry to `verified`.

## In-game validation plan

The lineups below are in `data/lineups/` (git-ignored; they reference real
item IDs). For each one, build the XI in the FC 27 squad screen with
exactly the listed cards and slots, then compare the squad chemistry and
each player's chemistry with `fc27-club chemistry <file>`. Also confirm the
formation's slot positions in-game.

| Lineup | Formation | Tests                                                   | Engine prediction                          |
| ------ | --------- | ------------------------------------------------------- | ------------------------------------------ |
| A      | 4-4-2     | 11 same-league players → maximum                        | 33                                         |
| B      | 4-3-3     | Club 5 (+2), League 5/3/3, Nation 4/3/2: mid thresholds | 31 (ST 1, everyone else 3)                 |
| C      | 4-4-2     | 9 in one women's league; two lone players               | 27 (RCM 0, RST 0)                          |
| D      | 4-3-3     | B + manager in the ST's league, nation shared by nobody | 31 (threshold-count); 32 if league-flat +1 |
| E      | 4-3-3     | B with LB and LW swapped (both out of position)         | 24 (LB 0, LW 0, RB 2, ST 1)                |

If in-game results differ, the differences show which rule is wrong:

- **D** (not yet run) now tests the unobserved league case: the manager's
  league increment crosses no threshold. `threshold-count` predicts 31,
  and a "flat +1 for league" reading predicts 32. Its original purpose,
  `direct-point`, was settled by V1-X2.
- **E** tests R4.
- **B** and **C** test the thresholds.
- A card that shows 3 where the engine predicts less may be an ICON, Hero or
  boosted item. Declare it in the lineup file and recalculate.

## Validation results

### V1: FC 27 Web App, standard 4-3-3, no manager (2026-12-06)

The user built a lineup in the official Web App and transcribed squad and
per-player chemistry from the squad screen. Card identities and matching
details are kept locally in `data/validation/` (git-ignored).

**Card identification.** All 11 cards were identified. Ten match snapshot
cards exactly: rating, eligible position, version and label consistency,
confirmed by the user's in-game face stats for the previously ambiguous
cards. One starter (a Gold CB) is **not in the 91-card sample**. It is
represented as a **manually observed record**: no item or asset ID, positions
as observed, nation taken from the snapshot card the user confirmed shares
it, and club and league unknown and not counted. The special ST was
confirmed in-game as a **Hall of FUT** item. Card identities and evidence are
kept locally in `data/validation/`.

**Result.** The engine's rules were not changed.

| Engine input                                      | Squad  | Per-player mismatches          |
| ------------------------------------------------- | ------ | ------------------------------ |
| Confirmed lineup, ST declared Hall of FUT (final) | **20** | **none (11/11 match)**         |
| Same, ST undeclared (default, provisional)        | 18     | ST 1 vs observed 3             |
| Same, ST declared ICON                            | 24     | LW, RW, RB, GK each 1 too high |
| Observed                                          | 20     |                                |

The default run was already marked provisional for exactly the reason that
explains the gap: an undeclared special card.

**What V1 supports:**

| Observation                                                          | Bears on                                                                                 |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| 4-3-3 slots: GK, LB, 2 CB, RB, 3 CM, LW, ST, RW                      | Formation layout: **confirmed**                                                          |
| Any club, league or nation shared with nobody adds 0                 | R2 first thresholds > 1                                                                  |
| League count 4 gives exactly +1 (a GK whose only link is his league) | R2 league threshold for +2 is > 4. This rules out a 2/4/7 league scale.                  |
| Club count 3 + league count 4 sum to 2 (three outfielders)           | R2 club count 3 = +1; R3 additive                                                        |
| Nation count 2 gives +1 (four players)                               | R2 nation first threshold = 2                                                            |
| Two women's cards in different leagues link by nation                | Nation links across leagues (both women's cards, so men's/women's linking is not tested) |
| Hall of FUT ST scores 3 with standard links worth 1                  | R9 / R8: Hall of FUT gets full chemistry in position (**observed**)                      |
| The Hall of FUT ST's league count is needed for two club-mates' 3    | R9 / R8: Hall of FUT adds to its own league (+1 or more; +1 vs +2 not distinguished)     |
| An ICON reading of the ST is contradicted at four slots              | R7 "every league" applied as implemented, and this card is not an ICON                   |
| Squad total = sum of individual values                               | R1                                                                                       |

### V1-X1: out of position (same squad, 2026-12-06)

The 88 LW and the Gold 85 LCM were swapped. Neither is eligible for the
other's slot. There was no manager and no other change.

| Engine (R4)                                      | Observed                                                                                      |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| 12/33. Both swapped players 0; the special RCM 0 | **12/33**. Both swapped players showed out-of-position warnings, and the special RCM showed 0 |

If out-of-position players had still counted toward links, the RCM would
have kept 3 (15/33). The RCM's drop to 0 shows the out-of-position LCM no
longer contributed his club, league or nation. Other per-player values
were not reported individually; they are implied by the total.

### V1-X2: manager (same squad, 2026-12-06)

The baseline lineup was restored and a manager added: Netherlands,
Bundesliga.

| Slot     | GK  | LB  | LCB | RCB | RB  | LCM | CM  | RCM | LW  | ST  | RW  | Total  |
| -------- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | ------ |
| Engine   | 2   | 1   | 1   | 1   | 3   | 3   | 1   | 3   | 3   | 3   | 3   | 24     |
| Observed | 2   | 1   | 1   | 1   | 3   | 3   | 1   | 3   | 3   | 3   | 3   | **24** |

The historical `direct-point` reading predicted 26 (LB 2, CM 2).

### Summary of what V1 (all three configurations) supports

- **Formation:** the 4-3-3 slot layout.
- **R1:** the squad total is the sum of player values.
- **R2, observed points only:**
  - club: count 1 → 0, 3 → +1;
  - league: 1 → 0, 3 → +1, 4 → +1, 5 → +2;
  - nation: 1 → 0, 2 → +1, 3 → +1.
- **R3:** club, league and nation points add up (never above 3 in these
  observations).
- **R4:** out of position gives 0 and removes the player's contributions.
- **R9:** a Hall of FUT card gets full chemistry in position and counts for
  its own league.
- **R12:** `threshold-count` for a league increment that crosses a
  threshold, and for a nation increment that crosses none. `direct-point`
  is contradicted.

Anonymized regression fixtures reproducing all three configurations are in
`test/chemistryValidation.test.ts`. They use invented IDs and the same link
structure.

## Remaining unverified mechanics

| Mechanic                                                                                      | Status                                                                                                         |
| --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| ICONs (R7): full chemistry, +1 every league, +1 nation                                        | Official wording; **not observed**. The "every league" scope includes only in-position players (an assumption) |
| Heroes (R8): +1 vs +2 league                                                                  | Official wording; **not observed**. Hall of FUT's league contribution was observed as "≥ +1" only              |
| Special-card club contribution (R13)                                                          | Assumption; not observed                                                                                       |
| Campaign / boosted chemistry (R10)                                                            | Unknown which items or how much; must be declared per card                                                     |
| Affiliated men's/women's clubs (R11)                                                          | Community only; no verified club pairs; not observed                                                           |
| Men's-to-women's nation links                                                                 | Not observed (V1's nation link was between two women's cards)                                                  |
| Thresholds: club 2, 4, 7; league 8; nation 5, 8                                               | Not observed                                                                                                   |
| 3-point cap with uncapped totals above 3                                                      | Not observed                                                                                                   |
| Manager: nation increment that raises a tier; league increment that does not (league-flat +1) | Not observed; flagged provisional when they apply. Lineup D tests the league case                              |
| Manager League consumable                                                                     | Not observed                                                                                                   |
| Substitutes and reserves (R6), loans                                                          | Not observed                                                                                                   |
| Formation layouts other than 4-3-3                                                            | 8 community, 6 disputed; none observed                                                                         |
| Card classifications                                                                          | Never inferred; one Hall of FUT confirmed by the user. Other specials must be declared                         |
