# FC 27 Ultimate Team Chemistry Rules

_Researched 2026-12-05. Ruleset `fc27` version `2026-12-05` (`src/chemistry/rules.ts`)._

**None of these rules has been validated in-game yet.** The engine's results
are calculations under the rules below. They are not a claim of parity with
the game until the validation lineups (end of this document) are checked.

## Evidence levels

- **Official:** stated by EA for FC 27, read directly.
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
| EA-FIFA23 | EA, FIFA 23 FUT Chemistry Pitch Notes (introduced the current 0–3 system)                                                            | Search summary only; the URL now redirects |
| FIFPLAY-F | [FIFPlay, FC 27 formations](https://www.fifplay.com/fc-27/formations/?mode=fut) and per-formation pages                              | Directly; layouts are images, text only    |

EA-LAUNCH has a "Chemistry Changes" section covering **only** ICONs, Heroes,
Hall of FUT and boosted items. EA published no FC 27 statement on
thresholds, managers or positions. No rule outside that section should be
read as officially unchanged.

## Rules

| #   | Rule                                                                                                                                          | Level                                             | Source                                   |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- | ---------------------------------------- |
| R1  | Each starter has 0–3 chemistry. Squad chemistry is the sum over the starting XI, at most 33.                                                  | Community                                         | FIFPLAY                                  |
| R2  | Thresholds (players needed for +1/+2/+3): **Club 2/4/7, Nation 2/5/8, League 3/5/8**. The player counts himself.                              | Community (carried over from FC 26 per TIMESAVER) | FIFPLAY, TIMESAVER                       |
| R3  | A player's chemistry = club + league + nation points, capped at 3. Position adjacency no longer matters.                                      | Community                                         | FIFPLAY                                  |
| R4  | Out of position (slot position not among his positions): 0 chemistry and **no** contribution to club/league/nation counts.                    | Community                                         | FIFPLAY                                  |
| R5  | Any of a player's listed positions (preferred or alternate) counts as in position.                                                            | Community                                         | FIFPLAY ("multiple preferred positions") |
| R6  | Substitutes and reserves neither receive nor give chemistry. Squad chemistry locks at kick-off.                                               | Community                                         | FIFPLAY, TIMESAVER                       |
| R7  | **ICONs**: full chemistry in position, **+1 League to every League** in the XI, **+1 Nation (reduced from +2)**.                              | **Official**                                      | EA-LAUNCH                                |
| R8  | **Heroes**: full chemistry in position, **+1 League (reduced from +2)**, +1 Nation (unchanged).                                               | **Official**                                      | EA-LAUNCH                                |
| R9  | **Hall of FUT** items "follow the same Chemistry rules as Heroes".                                                                            | **Official**                                      | EA-LAUNCH                                |
| R10 | Some Campaign / Special items receive boosted chemistry. EA "will be more selective" about this. Which items, and how much, is not published. | Official (existence only)                         | EA-LAUNCH                                |
| R11 | Men's and women's players link through nation, and through club when their clubs are affiliated. They never link through league.              | Community                                         | FIFPLAY, TIMESAVER                       |
| R12 | Manager: see the dispute below.                                                                                                               | **Disputed**                                      | EA-FIFA23 vs FIFPLAY/TIMESAVER           |
| R13 | ICON / Hero / Hall of FUT club contribution: +1 to own club, like a standard card.                                                            | **Assumption**                                    | none                                     |

### Disputed: manager contribution (R12)

- **EA-FIFA23** (official, but four editions old): managers "contribute 1
  increment of Chemistry towards their given Nationality & League". The
  manager adds one to the nation and league **counts** (`threshold-count`).
- **FIFPLAY / TIMESAVER** (FC 27 community): a starter who shares the
  manager's league or nation gets **+1 chemistry**, at most +1 per player
  (`direct-point`).

The two give different results. Example: a lone player in a league gets 0
under `threshold-count` (count 2 < 3) but +1 under `direct-point`. The engine
uses `threshold-count` by default, because it is the only EA wording and it
matches the brief's "manager contributions to thresholds". It always
calculates the alternative too, and when they differ the result is
provisional and both totals are shown. Validation lineup D separates the
two.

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
3. `threshold-count` manager: +1 to the manager's nation and league counts.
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
- a disputed manager rule whose two readings differ;
- mixed gender codes with unmapped clubs (possible affiliation links);
- a special card sharing a club with standard starters (R13);
- user-declared boosts.

## Formations

Existence: all 15 are listed for FC 27 Ultimate Team in FIFPLAY-F's index
(28 formations). **No exact slot layout could be confirmed**, because
FIFPLAY-F shows layouts only as images, and EA published none. The layouts
used are the earlier-edition (FC 24–26) layouts. Where FIFPLAY-F's FC 27 text
contradicts them, the formation is marked **disputed**.

| Formation   | Slots used (after GK + back line)   | Status       | Note                                                       |
| ----------- | ----------------------------------- | ------------ | ---------------------------------------------------------- |
| 4-3-3       | CM CM CM · LW ST RW                 | community    | FIFPLAY-F: "three-man midfield"                            |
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

| Lineup | Formation | Tests                                                   | Engine prediction                               |
| ------ | --------- | ------------------------------------------------------- | ----------------------------------------------- |
| A      | 4-4-2     | 11 same-league players → maximum                        | 33                                              |
| B      | 4-3-3     | Club 5 (+2), League 5/3/3, Nation 4/3/2: mid thresholds | 31 (ST 1, everyone else 3)                      |
| C      | 4-4-2     | 9 in one women's league; two lone players               | 27 (RCM 0, RST 0)                               |
| D      | 4-3-3     | B + manager in the ST's league, nation shared by nobody | 31 under threshold-count; 32 under direct-point |
| E      | 4-3-3     | B with LB and LW swapped (both out of position)         | 24 (LB 0, LW 0, RB 2, ST 1)                     |

If in-game results differ, the differences show which rule is wrong:

- **D** settles the manager dispute.
- **E** tests R4.
- **B** and **C** test the thresholds.
- A card that shows 3 where the engine predicts less may be an ICON, Hero or
  boosted item. Declare it in the lineup file and recalculate.
