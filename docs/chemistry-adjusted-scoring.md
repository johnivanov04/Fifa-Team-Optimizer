# Chemistry-adjusted optimization (experimental, Phase 4C)

Status: **implemented as an optional, experimental objective.** Baseline scoring
and the `balanced` objective stay the defaults. The `quality`, `balanced` and
`chemistry-first` objectives are unchanged: they never include chemistry-style
boosts.

## Evidence status

| Mechanic                                                          | Status                                                                                     |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| The EA export's `attributeArray` is unboosted                     | Checked offline (eight non-Basic styled cards matched the provider's base face stats)      |
| EA `playStyle` is the equipped chemistry-style id                 | Checked offline (GK styles only on goalkeepers)                                            |
| The 24 styles, their attributes and their boosts at chemistry 1–3 | **Provider data, not verified in-game**                                                    |
| Boosts are 1×/2×/3× the chemistry-1 value                         | Observed in the provider table; the code does **not** assume it and reads each level       |
| Attributes cap at 99                                              | Provider table field `max_attribute`; not verified in-game                                 |
| Chemistry 0 gives no boost                                        | Provider table (no level-0 entry); not verified in-game                                    |
| How boosted detailed attributes change face values                | Inferred from the face formulas (consistency-checked on owned cards); not verified in-game |

Every result that uses the objective is labelled experimental, in the CLI and in
the web app.

## Data

- `fc27-club chemistry-styles <saved response> --out data/chemistry-styles.json`
  converts a saved provider response, offline, into a validated table. The
  conversion makes no request.
- The table records its source, the provider's version and update time, when it
  was retrieved, and `evidence: "provider"`. Its id (`cs-` + 12 hex digits) is
  a hash of the content, so any change gives a new id.
- Validation fails closed. The whole table is rejected for:
  - unknown attributes or style types;
  - missing chemistry levels;
  - non-integer or negative boosts;
  - a boost that decreases with chemistry;
  - a style without a chemistry-3 boost;
  - duplicate ids.
- `data/` is git-ignored. Tests use invented styles with deliberately
  non-proportional boosts (`test/fixtures/chemistryStyles.ts`).
- The server freezes the table it used under `data/app/chemistry-styles/<id>.json`
  and never overwrites a frozen copy. Each chemistry-adjusted result stores the
  table id; re-evaluating, inspecting or editing it uses that frozen table. If the
  frozen table is missing, the server refuses with an error and does not fall
  back to the current one.

## Per-card boosts

For a card with equipped style `s` and individual chemistry `k ∈ {0,1,2,3}`:

- `b_a(s, k)` is the table's boost to detailed attribute `a` at level `k`; `b_a(s, 0) = 0`.
- `d_a` is the card's **unboosted** detailed attribute.
- The applied boost is `δ_a(k) = min(cap, d_a + b_a(s, k)) − d_a`, with the cap
  from the table (99).

Boosts apply only when all of these hold. Otherwise the card gets **no boost**,
the reason is shown, and nothing is estimated:

1. the style id is in the table, and its kind (outfield/goalkeeper) matches the card;
2. the card has detailed attributes from its **exact** card version;
3. the card is not modified from that version (Evolutions, upgrades and stale data are withheld);
4. outfield detail passes the face-consistency check (the EA formulas reproduce
   every owned face value).

Goalkeeper styles boost goalkeeper attributes plus acceleration. Goalkeeper
detail has no acceleration value, so that boost is listed as "not scored" and
never guessed.

Stored attributes are never changed. Boosts are computed per evaluation and
applied once.

## Score effect

Each detailed attribute has an effective weight `ω_a` at the position. It is
derived from the scoring profile, so a boost changes the score exactly as the
same change to the attribute would:

- Baseline mode: `ω_a = w_c · α_{c,a}`. Here `w_c` is the position's weight for
  face category `c`, and `α_{c,a}` is the attribute's coefficient in the
  category's face formula. The weights in a category sum to `w_c`.
- Enhanced modes: `ω_a = w_c · α_{c,a} + w_c · β · (t_{c,a} − α_{c,a})` when the
  detailed-attribute mix applies (`β` = detailed blend, `t` = position target
  mix). This is the same linear term as the existing detailed adjustment, so it
  also sums to `w_c` per category.
- Goalkeepers: `ω_a = w_c` for each goalkeeper attribute's own category; speed
  has no detailed counterpart.

The adjusted score is `S_adj(k) = S(0) + Σ_a ω_a · δ_a(k)`. In enhanced modes
it is clamped to 0–100, like the unadjusted score.

- **Chemistry 0 reproduces the unadjusted score exactly** in every mode, since
  δ = 0. This is tested.
- **No double counting.** A +1 boost to every attribute adds exactly +1, because
  the weights in each category sum to `w_c` and the face weights sum to 1. This
  is tested.
- PlayStyle points and the PlayStyle evidence rules are unchanged; boosts do not
  touch PlayStyles. Roles still add nothing.

**Deviation from the original proposal (rule 3).** The proposal left face
attributes unboosted. In baseline mode the score depends **only** on face
attributes, so that rule would have made the mode a no-op with the default
scoring. Boosts therefore flow through the face formulas into the face
categories. This relies on the face formulas, which are consistency-checked on
owned cards but not verified in-game.

## Objective

```
maximize  (1/11) Σ_slots S_adj(card, slot, chem(card))
subject to  every existing constraint
```

- **Chemistry weight.** There is no chemistry-weight term, because chemistry now
  counts through the boosts. A non-zero `chemistryWeight` is a usage error in the
  library, the CLI and the API, and the web app disables the weight field.
- **Constraints kept:** minimum chemistry (a hard constraint), locks, position
  locks, exclusions, slot eligibility, no duplicate player, manager settings,
  loan policy, strict chemistry and alternative diversity.
- **How it relates to the other objectives:**
  - `quality` ignores chemistry, `balanced` adds `w × chemistry / 33`, and
    `chemistry-first` maximizes chemistry and then quality. All three use
    unadjusted scores.
  - For "maximum chemistry with boosts", use `chemistry-adjusted` with a minimum
    chemistry of 33.
  - `chemistry-adjusted` with no boostable card is the `quality` optimization.
- **Scale.** Raw objective values from different objectives, scoring modes or
  style tables are not comparable. Compare lineups by evaluating them under one
  configuration: `/api/lineup/evaluate` or the Compare panel.

## Solvers

Scores are precomputed per card, eligible slot position and chemistry level:
`L[c][p][k]`, k = 0…3.

### MIP (HiGHS)

- **Cards that always have chemistry 3** (Icons, Heroes and the like) use
  `L[c][p][3]` directly in the assignment cost.
- **Every other card `c`** whose scores differ across levels gets:
  - binary level indicators `e_{c,1} ≥ e_{c,2} ≥ e_{c,3}`, with `chem_c = e_{c,1} + e_{c,2} + e_{c,3}`;
  - continuous `w_{c,k,g} ∈ [0,1]` for each slot group `g`, with
    `w_{c,k,g} ≤ x_{c,g}` and `Σ_g w_{c,k,g} = e_{c,k}`.
- **Objective term:**
  `Σ_g x_{c,g} L[c][g][0]/11 + Σ_k Σ_g w_{c,k,g} (L[c][g][k] − L[c][g][k−1])/11`.
- **Why this is exact:**
  - `chem_c` is already integral and forced to `min(3, S_c) · y_c` by the
    existing chemistry rows.
  - The `e` indicators are therefore exactly the step indicators of `chem_c`.
  - A card is in exactly one group, so each `w` equals `e_k` for that group.
  - The scores need not grow with chemistry; increments may be negative.
- The decoded lineup is re-evaluated exactly with the Phase 3 engine. A mismatch
  with the solver's objective (above 1e-6) is an error, never reported as
  optimal.

### Branch-and-bound

- **Upper bounds.** The positional upper bound for a card in a slot is
  `max_{k ≤ chemUB} L[c][p][k]`, where `chemUB` is the chemistry the card could
  still reach. This is valid without assuming scores rise with chemistry.
- **Bounds switched off.** Two bounds that assume fixed scores are disabled for
  this objective: the early break on sorted scores, and the second positional
  bound.
- **Swap dominance** uses the worst case over chemistry levels. A swap is pruned
  only if it is better at every level.
- Leaves are evaluated with each starter's exact individual chemistry.

### Checks (tests)

- Both solvers match exhaustive enumeration on random small styled clubs, and
  the enumeration shares no code with the solvers. Clubs vary styles, missing
  detail, wrong-kind styles and unknown ids. The checks also cover minimum
  chemistry, locks, position locks, exclusions, and enhanced scores.
- Node-limited branch-and-bound never reports an upper bound below the proven optimum.
- In the MIP, the true chemistry and level variables satisfy every row, and the
  model objective equals the exact objective. Any other chemistry value for a
  card violates a row.

## Known bias: incomplete metadata

A card without usable detailed attributes gets no boost, while its rivals get
up to about +3 at chemistry 3. Such cards are therefore **under-rated relative
to boosted cards**, and the optimizer prefers cards with metadata. The deficit
is reported per slot and per card ("no boost: …"). It is not corrected, because
correcting it would mean inventing attributes or boosts.

- On a full club with 2% of cards unboostable, the selection did not change.
- In a sensitivity run that withheld detail from 15% of cards, the XI changed in
  3 of 5 random draws, each time replacing starters without detail.
- **Mitigation:** complete the metadata, or compare against the `quality` and
  `balanced` objectives, which do not have this bias.

## Not implemented

- Recommending a different chemistry style. The equipped style is always used.
- An in-game check of the table.
- Transfer suggestions.
