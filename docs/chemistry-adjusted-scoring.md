# Proposed: chemistry-adjusted scoring mode (not implemented)

Status: **proposal only.** No scoring weight, chemistry rule or optimizer objective changes in this phase. Scoring keeps reporting "Chemistry-style boosts not applied", and lineups keep `chemistryAdjustedScore: null`.

## Facts this rests on (2026-12-14 evaluation)

- The EA club export's `attributeArray` is **unboosted**. Eight cards with a non-Basic chemistry style applied matched the provider's base face stats exactly.
- The EA field `playStyle` is the equipped **chemistry style** id (250–273). GK styles (269–273) appeared only on goalkeepers.
- The provider's chemistry-style table lists 24 styles with boosts at chemistry 1, 2 and 3.
  - Every boost is exactly 1×, 2× and 3× the chemistry-1 value.
  - Attributes cap at 99, and chemistry 0 gives no boost.
  - The table is **unverified in-game**; that is the blocker.
- The current optimizer objective is `mean positional score + w × chemistry / 33` (or chemistry-first). Chemistry points stand in for everything chemistry does, including attribute boosts.

## The double-counting risk

- If boosted attributes enter the positional score **and** the objective still adds `w × chemistry`, the same chemistry is rewarded twice.
- The same happens if boosts are applied to stored attributes and then again in lineup evaluation.

## Rules

1. **Store only unboosted values.**
   - Owned and reference attributes are persisted unboosted.
   - A source whose stats disagree with the owned base is a conflict, never a "boosted copy".
2. **Apply the boost once, at lineup evaluation:** as a function of the card, its single equipped (or recommended) style, and that player's chemistry in the slot (0–3).
   - Never at enrichment, in a score cache, or in a snapshot.
3. **Detailed attributes only.** Face attributes stay unboosted: the formulas that derive face values from detailed attributes are not verified, so the baseline score is unchanged.
4. **A separate, explicit term.**
   - The `chemistry-style` score component becomes Σ weight × (min(99, base + boost) − base).
   - It is reported per slot and can be switched off, so totals remain auditable.
5. **A separate objective mode, `chemistry-adjusted`:**
   - objective = mean of chemistry-adjusted slot scores;
   - `chemistryWeight` forced to 0;
   - `--min-chemistry` stays a hard constraint.
   - The existing `balanced`, `quality` and `chemistry-first` modes are unchanged, and documented as excluding boosts.
   - Combining `chemistry-adjusted` with a non-zero chemistry weight is a usage error.
6. **One style per player.** A recommended style replaces the equipped `chemistryStyleId`; it never stacks.
7. **Solver.**
   - The boost depends on both the slot's weights and the player's chemistry, so precompute delta(card, slot, level) for levels 0–3. The 99 cap makes it non-linear.
   - Select it with per-(card, slot) level indicators linked to the existing `chem[c]` variable.
   - Keep the existing check that the engine and solver agree, extended to the adjusted objective.
8. **Provenance.**
   - The boost table enters as a dataset section with source, version and retrieval date.
   - A table that changes version invalidates saved adjusted results.

## Tests the mode would need

- Chemistry 0 gives zero delta, and the 99 cap holds.
- The boost is applied exactly once per lineup; stored attributes are unchanged after evaluation.
- `chemistry-adjusted` refuses a non-zero chemistry weight.
- The engine and MIP give equal objectives on adjusted lineups.
- The existing modes give byte-identical results before and after the feature.

## Blocked until

1. An in-game spot check of at least one styled card at chemistry 3 matches the table.
2. The provider's licensing allows storing and using the table, or the table comes from another permitted source.
3. The user approves changing the optimizer's objective options.
