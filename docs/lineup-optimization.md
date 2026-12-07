# Lineup Optimization (Phase 5)

_Implemented 2026-12-06. Code: `src/optimizer/`._

## Problem

Given owned cards _C_, a formation with slots _S_ (|S| = 11), a positional
score _s(c, slot)_ (Phase 4 baseline by default) and the FC 27 chemistry rules
(Phase 3), choose an assignment _x(c, slot) ∈ {0,1}_.

**Hard constraints**

- each slot gets exactly one card; each card is used at most once;
- at most one card per underlying player (asset ID);
- _x(c, slot) = 1_ only if _c_ is eligible for the slot's position;
- every card exists in the input club (after user exclusions);
- locked cards are selected; position-locked cards are in their slot;
- loan policy: `exclude` (default) drops every loan card; `active` keeps loans
  with matches left or an unexpired time limit (expired or unknown → dropped);
- squad chemistry ≥ _minChem_ (0–33);
- strict mode: cards without a declared chemistry classification are dropped.

**Objective**

```
balanced (default):  mean_slot s(c, slot)  +  w × chem(S) / 33        w = 5 (configurable)
quality:             mean_slot s(c, slot)                            (w = 0)
chemistry-first:     mean_slot s(c, slot)  +  1000 × chem(S)          (lexicographic)
```

_chem(S)_ is the Phase 3 squad chemistry of the **set** of selected cards. It
is a squad-level function, never a per-player score. Because every selected
card is in position (eligibility is a hard constraint), every starter
contributes to links, so _chem_ depends on which cards are chosen, not on
which slot each fills. The chemistry weight _w_ is an **engineering
assumption**, not a measured gameplay effect. Scores are never rounded before
or during optimization. "Maximum quality subject to minimum chemistry" is
`quality` + `minChem`.

## Solver

**Choice: exact branch-and-bound in TypeScript** (`src/optimizer/search.ts`),
seeded by a local-search incumbent (`heuristic.ts`). There is no new runtime
and no external solver.

| Option                                   | Assessment                                                                                                                                                                                                                                                                                      |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CP-SAT (OR-Tools via Python)             | Strong, but needs a second language and runtime plus IPC. Rejected while a TypeScript solution is adequate.                                                                                                                                                                                     |
| MIP (e.g. HiGHS compiled to WebAssembly) | Natural fit: binary slot variables, tier indicators per club/league/nation, chemistry ≤ min(3, Σ tiers). Proven gaps come built in. **Recommended next step for large clubs.** Installing the `highs` npm package was blocked by this environment's permission policy, so it was not evaluated. |
| **Branch-and-bound (chosen)**            | Exact, no dependencies, problem-specific bounds, anytime behaviour with a valid upper bound. Weakness: proof time grows quickly with club size when chemistry matters.                                                                                                                          |
| Beam search / local search alone         | Fast, but gives no optimality guarantee. Used here only to seed the exact search.                                                                                                                                                                                                               |

### Search

- **Variables:** one card per slot, decided slot by slot. Position-locked
  slots come first, then groups of identical positions, ordered by number of
  candidates.
- **Symmetry:** in identical-position slots (e.g. LCB/RCB) card indices must
  increase. This is safe because swapping cards between identical positions
  changes neither score nor chemistry.
- **Swap dominance:** a branch is skipped if exchanging the new card with an
  already placed card would strictly raise the positional sum. The swapped
  branch has the same card set and chemistry and a better objective.
- **Top-N:** with "differ by ≥ 1 player" (the default), one pass keeps the N
  best **distinct card sets**. With a larger difference, one exact search runs
  per alternative, constrained to differ from the earlier ones. Slot
  permutations of the same set never count as alternatives.
- **Nothing else is pruned.** In particular, no low-scoring candidate is
  discarded in advance, because a weaker card may unlock chemistry.

### Bounds (all proven upper bounds on any completion of a node)

1. **Assignment bound:** the max-weight assignment (Hungarian) of the
   remaining slots, with weight = score/11 + w′ × chemUB(card).
   - Each slot keeps only its top-r candidates, which is exact: with r slots
     left, one of a slot's top r is always free.
   - chemUB(card) is a per-player optimistic chemistry: current link counts
     plus the most the remaining slots could add, capped by the number of
     unused cards sharing that club, league or nation.
2. **Positional assignment + joint chemistry:** Hungarian on positional
   scores plus w′ × min(three chemistry bounds):
   - **per-player:** the sum of chemUB;
   - **knapsack:** each future starter adds to exactly one club, one league
     and one nation, so per dimension the r remaining starters are allocated
     to maximize Σ members × tier(count);
   - **deficit:** assigned players' chemistry at current counts, plus the
     most the future starters can add to players still below 3 (a knapsack
     per dimension over those players' ids, gains capped by each deficit),
     plus each remaining slot's best per-candidate chemistry.
3. **Minimum chemistry:** a node is pruned when a chemistry bound is below
   the minimum.

ICON-style "every league" contributions and direct-point managers fall
outside the knapsack forms. Those two bounds are then switched off, and the
search stays exact using the per-player bound.

### Guarantees and status

| Status                     | Meaning                                                                                                                                                                    |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `optimal`                  | Every formation × manager search completed: no lineup scores higher under the model and constraints, and each alternative is the best distinct set after the earlier ones. |
| `feasible`                 | A lineup that satisfies every constraint, found before a time or node limit. It is **not** proven optimal. The reported upper bound is valid, so gap = bound − objective.  |
| `infeasible`               | The search completed (or a pre-check proved it) and no lineup satisfies the constraints. An explanation is given.                                                          |
| `no-solution-before-limit` | The limit was reached without any lineup. Feasibility is unknown.                                                                                                          |
| `invalid-request`          | Contradictory or malformed input (e.g. a card both locked and excluded, minimum chemistry 34).                                                                             |

**Pre-checks** run before searching:

- every slot has an eligible card;
- position locks exist and are eligible;
- locked cards fit some slot;
- a perfect bipartite matching of slots to cards exists (Kuhn's algorithm);
- the requested cards exist and their locks are consistent.

**Chemistry validation.** The solver uses a fast set-chemistry function
mirroring the Phase 3 engine. Every returned lineup is recalculated with the
Phase 3 engine, and the run fails loudly on any disagreement. A property test
checks agreement on 200 random squads covering every profile, manager and
affiliation. Every returned lineup also passes Phase 3 `validateLineup`.

**Ties.** Objectives within 1e-9 are treated as numerical ties and broken by
the sorted item IDs. Alternatives within 1 objective point of #1 are labelled
"practically uncertain". They are not treated as equal.

### Complexity and limits

- The problem is NP-hard in general (chemistry couples the choice of all 11
  cards).
- Worst-case node count is exponential. Practical cost depends on how much
  chemistry is worth relative to positional differences.
- Each node costs O(r² · k) for the assignment bound (k ≤ r² columns) plus
  small knapsacks.
- Defaults: 30 s per run (split across formation × manager searches) and
  50M nodes. Results stay valid at any limit, with the status and gap
  reported.

Measured performance is in the Phase 5 report and in
`test/optimizer.bench.test.ts`. Run it with
`BENCH=1 npx vitest run test/optimizer.bench.test.ts`.

## Explanations

For each slot the result gives:

- the positional score and its rank among every eligible card for that
  position;
- the player's chemistry and the counts behind it;
- the strongest positional alternative not in the XI. Its effect is
  **recalculated for the whole squad**: change in mean score, change in
  chemistry (Phase 3 engine), change in objective, and any constraint it
  would violate.

When a higher-scoring card is passed over, the explanation says that the swap
would lower the overall objective.

## What results do not claim

- Optimality holds only under this application's heuristic positional
  scores (Phase 4) and the chemistry rules as implemented (Phase 3: partly
  community-sourced; validated in-game only for the V1 checks).
- Results cover only the cards in the snapshot. The real club data is
  incomplete (91 of 554 cards).
- Chemistry for cards without a declared classification is provisional, and
  this is flagged. Strict mode excludes such cards.
- Chemistry-style attribute boosts are not modelled.
