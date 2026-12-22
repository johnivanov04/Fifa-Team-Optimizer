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
chemistry-adjusted:  mean_slot s_k(c, slot), k = c's own chemistry  (experimental, no w)
```

`chemistry-adjusted` (Phase 4C, optional) scores each starter with their
equipped chemistry style's boosts at their individual chemistry, from a local
provider table that is not verified in-game. It needs that table, adds no
chemistry term, and keeps every constraint. See
[chemistry-adjusted-scoring.md](chemistry-adjusted-scoring.md) for the model and
the exact MIP and branch-and-bound formulations. With the optional,
hypothetical `optimize` style policy (Phase 4D), s_k(c, slot) is instead the
best score over every compatible style; that is exact because a style affects
only its own card and never chemistry.

_chem(S)_ is the Phase 3 squad chemistry of the **set** of selected cards. It
is a squad-level function, never a per-player score. Because every selected
card is in position (eligibility is a hard constraint), every starter
contributes to links, so _chem_ depends on which cards are chosen, not on
which slot each fills. The chemistry weight _w_ is an **engineering
assumption**, not a measured gameplay effect. Scores are never rounded before
or during optimization. "Maximum quality subject to minimum chemistry" is
`quality` + `minChem`.

## Solver

**Two exact solvers** behind one interface, both seeded by a local-search
incumbent (`heuristic.ts`):

- branch-and-bound in TypeScript (`search.ts`, Phase 5A);
- a MIP solved by HiGHS in WebAssembly (`highs.ts`, Phase 5B).

`solver: "auto"` (the default) chooses between them as described in "Solver
selection".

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
- Defaults: a 10 s CLI budget (20 s for library callers who set no limit),
  shared across formation × manager searches and alternatives, and 50M
  branch-and-bound nodes. Results stay valid at any limit, with the status
  and gap reported.

Measured performance is in the Phase 5 report and in
`test/optimizer.bench.test.ts`. Run it with
`BENCH=1 npx vitest run test/optimizer.bench.test.ts`.

## MIP formulation (HiGHS backend, Phase 5B)

`src/optimizer/highs.ts` builds one mixed-integer program per formation ×
manager search, solved by HiGHS (WebAssembly). Every chemistry rule is
represented **exactly**. Nothing is approximated, and the model's chemistry
equals the Phase 3 engine's at every integer-feasible point.

**Sets.** Pool cards _C_ (after exclusions, loan policy and strict mode).
Position groups _G_: the formation's slots grouped by position (for example
LCB+RCB form group CB, with capacity _k_g_ = 2). Clubs (after affiliation
grouping), leagues and nations _D_. Tier thresholds _t_1 < t_2 < t_3_ per
dimension (FC 27: club 2/4/7, league 3/5/8, nation 2/5/8).

**Variables**

| Variable          | Domain       | Meaning                                                                 |
| ----------------- | ------------ | ----------------------------------------------------------------------- |
| x(c,g)            | {0,1}        | card c fills a slot of group g (only for eligible pairs)                |
| y(c) = Σ_g x(c,g) | (expr.)      | card c is selected                                                      |
| z(d,id,k)         | {0,1}        | the count of id in dimension d reaches tier k                           |
| chem(c)           | [0,3]        | chemistry of standard card c                                            |
| u(c)              | {0,1}        | switch for min(3, ·)                                                    |
| r(l), w(i,l)      | {0,1}, [0,1] | league l represented; ICON i adds to l (only if ICON-style cards exist) |

**Constraints**

1. Each group is filled exactly: Σ_c x(c,g) = k_g.
2. One version per player: Σ_{c ∈ asset a} y(c) ≤ 1. This also gives "each
   card at most once".
3. Locks: y(c) = 1. Position locks fix x(c, group(slot)) = 1, and the card is
   placed in its exact slot when decoding.
4. Diversity and no-good cuts for alternatives: Σ_{c ∈ earlier set} y(c) ≤
   11 − k.
5. **Counts:** n(d,id) = Σ_c contrib_d(c)·y(c) + manager(d,id) + (leagues
   only) Σ_i every(i)·w(i,l). These are linear expressions.
6. **Tier indicators, two-sided:**
   - t_k·z ≤ n, so z = 1 forces n ≥ t_k;
   - n − M·z ≤ t_k − 1, so z = 0 forces n ≤ t_k − 1.

   Counts are integers, so z = 1 **exactly** when n ≥ t_k. M = maxCount −
   (t_k − 1). Tiers that can never be reached are fixed at 0; tiers reached by
   the manager alone are fixed at 1.

7. **Per-card chemistry**, with S(c) = Σ z over c's club, league and nation
   tiers (+1 for a direct-point manager share). chem = min(3, S) when y = 1,
   else 0:
   - chem ≤ 3y and chem ≤ S;
   - chem ≥ 3 − M(1−u) − M(1−y);
   - chem ≥ S − M·u − M(1−y), with M = 10.

   If y = 1 and u = 1, these force chem = 3 and require S ≥ 3. If y = 1 and
   u = 0, they force chem = S and require S ≤ 3. If y = 0, chem = 0. So chem =
   min(3, S) exactly.

8. Full-chemistry cards (ICON, Hero, Hall of FUT, full custom boosts)
   contribute 3·y(c) directly.
9. **ICON every-league.** Represented means r(l) ≤ Σ_{c∈l} y(c) and r(l) ≥ y(c)
   for every c in l. The product w = y(i)·r(l) is linearized with w ≤ y,
   w ≤ r and w ≥ y + r − 1.
10. Minimum chemistry: Σ chem(c) + Σ_full 3y(c) ≥ minChem.

**Objective (maximize):** Σ x(c,g)·s(c,g)/11 + w′·(Σ chem + Σ_full 3y),
the same objective as branch-and-bound.

**Symmetry.** Grouping identical positions removes slot permutations from
the model. Equivalent-slot duplicates cannot be expressed.

**Top-N.** The k-th lineup is solved with no-good cuts against the k−1
earlier ones. Each alternative's `optimality` is reported separately: it is
`optimal` only if its own solve, and every other formation × manager search's
first solve, was proven.

**Tolerances.** The settings are `mip_rel_gap = 0` and `mip_abs_gap = 1e-7`.
HiGHS's default relative gap of 1e-4 would allow about 0.009 objective points
on an objective near 89, which is larger than real differences between
lineups. A lineup is reported `optimal` only when HiGHS returns status
Optimal **and** (dual bound − objective) ≤ 1e-6. Every solution is decoded
and **recomputed** from scores and the Phase 3 engine, so no MIP rounding
reaches the result. It is then checked against every constraint. A failed
check, or any HiGHS error, triggers a fall-back to branch-and-bound with a
warning.

**Warm start.** The local-search lineup is passed as a complete, consistent
start vector (x, z, chem, u), so HiGHS has an incumbent immediately. It is
skipped when ICON-style cards are present.

**Budget.** One end-to-end budget is shared across formations, managers and
alternatives. Each search gets (remaining budget) / (remaining searches).
Model construction counts against it, and HiGHS's `time_limit` is set to
what remains after construction.

**Cancellation.** An `AbortSignal` is checked by branch-and-bound every 1,024
nodes and by HiGHS's MIP interrupt callback. The best lineup so far is
returned, with status `feasible` and termination `cancelled`.

## Dependency: `highs`

| Check        | Result                                                                                        |
| ------------ | --------------------------------------------------------------------------------------------- |
| Package      | `highs@1.15.4`, pinned exactly in `package.json`, recorded in `package-lock.json`             |
| Source       | github.com/lovasoa/highs-js (WebAssembly build of HiGHS from the University of Edinburgh)     |
| License      | MIT (package, including the HiGHS copyright)                                                  |
| Provenance   | npm registry signature verified; SLSA provenance attestation present (`npm audit signatures`) |
| Dependencies | none; no install scripts                                                                      |
| Advisories   | `npm audit`: 0 vulnerabilities (checked 2026-12-07)                                           |
| Size         | about 4 MB unpacked (single `.wasm` plus a JS loader)                                         |
| Runtime      | Node ≥ 22 (tested on 24.4). Single-threaded WebAssembly; the solve runs **synchronously**     |
| Why          | Branch-and-bound could not prove optimality on 554/1,000-card clubs within 30 s (Phase 5A)    |

## Solver selection (measured, Phase 5B)

Both solvers ran on identical inputs, objectives and end-to-end budgets: the
real 91-card sample (one card declared Hall of FUT from an in-game check), and synthetic
554-card and 1,000-card clubs (three seeds each, `test/fixtures/syntheticClub.ts`).
Machine: Apple Silicon laptop, Node 24.4, single thread. In the tables, "opt"
means proven optimal and "feas" means feasible with an absolute gap to a
valid bound. The 1–5 s rows were measured after the warm-start fix; the 10 s
and 30 s rows come from the first run (the fix affects only short budgets).

**Balanced objective, top-1: objective (gap) at each budget**

| Club (seed) | Solver | 1 s           | 3 s           | 5 s           | 10 s          | 30 s       |
| ----------- | ------ | ------------- | ------------- | ------------- | ------------- | ---------- |
| real 91     | HiGHS  | 89.050 (0.42) | **opt** 2.7 s | **opt** 2.6 s | opt           | opt        |
|             | B&B    | 89.050 (1.15) | 89.050 (1.15) | 89.050 (1.15) | 89.127 (1.07) | opt 11.9 s |
| 554 (1)     | HiGHS  | **opt** 0.9 s | opt 1.0 s     | opt           | opt           | opt        |
|             | B&B    | 93.582 (0.48) | (0.48)        | (0.48)        | (0.48)        | opt 10.8 s |
| 554 (2)     | HiGHS  | 93.009 (0.26) | **opt** 1.4 s | opt           | opt           | opt        |
|             | B&B    | 92.826 (1.07) | 93.055 (0.84) | (0.84)        | (0.84)        | (0.84)     |
| 554 (3)     | HiGHS  | **opt** 0.6 s | opt           | opt           | opt           | opt        |
|             | B&B    | 93.027 (0.87) | (0.87)        | (0.87)        | (0.87)        | (0.87)     |
| 1,000 (1)   | HiGHS  | 93.518 (0.08) | **opt** 1.6 s | opt           | opt           | opt        |
|             | B&B    | 93.518 (0.67) | (0.67)        | (0.67)        | (0.67)        | (0.67)     |
| 1,000 (2)   | HiGHS  | 93.047 (0.82) | 93.117 (0.44) | 93.126 (0.37) | **opt** 9.6 s | opt        |
|             | B&B    | 93.047 (1.20) | 93.108 (1.14) | (1.14)        | 93.109 (1.14) | (1.14)     |
| 1,000 (3)   | HiGHS  | 93.745 (0.55) | 93.809 (0.25) | **opt** 4.8 s | opt           | opt        |
|             | B&B    | 93.745 (0.77) | 93.809 (0.71) | (0.71)        | (0.71)        | (0.71)     |

**Branch-and-bound on the larger clubs.** Among the six synthetic 554- and
1,000-card instances above, branch-and-bound proved optimality for exactly
**one** within 30 s (554, seed 1, in 10.8 s). The other five ended `feasible`
at every budget. Checked against the raw benchmark records on 2026-12-07; an
earlier Phase 5B summary (outside this document) said two, which was wrong.

**Other scenarios (1,000 cards, seed 1; 554 behaves the same or better)**

| Scenario         | HiGHS 5 s        | B&B 5 s       | HiGHS 30 s | B&B 30 s |
| ---------------- | ---------------- | ------------- | ---------- | -------- |
| quality only     | opt 0.6 s        | opt **0.5 s** | opt        | opt      |
| chemistry-first  | opt 1.9 s        | gap 0.67      | opt        | gap 0.67 |
| min chemistry 30 | opt 1.8 s        | gap 0.67      | opt        | gap 0.67 |
| min chemistry 33 | opt 1.3 s        | gap 0.67      | opt        | gap 0.67 |
| 3 formations     | feas, #1 proven  | gap 0.69      | opt 7.4 s  | gap 0.69 |
| top-5            | feas (#1 proven) | gap 0.67      | opt 12.0 s | gap 0.67 |

On the real sample, top-5 with HiGHS proves all five in about 14 s and the
first two well within 10 s.

**Other measurements**

- Model construction: 1–2 ms (91 cards), 2–6 ms (554), 4–16 ms (1,000).
- WebAssembly load: 13–22 ms cold (fresh process), about 0 ms warm (cached).
  Module import: about 4 ms.
- First feasible lineup: about 0.1 s (from the local-search warm start).
- Budget compliance: 0 of 114 runs exceeded their budget after reserving
  min(150 ms, 5%) for verification and explanations. The first run overshot
  by up to 67 ms before that reserve existed.
- Peak process RSS: about 0.5 GB for the whole benchmark process (both
  solvers, all runs). Per-solve memory was not isolated.
- **Agreement:** every objective HiGHS proved optimal equals the best value
  branch-and-bound found on the same instance. Wherever both proved
  optimality, the values are identical.
- At very small budgets the HiGHS bound can be uninformative (for example a
  bound near 2,900 at 1 s with three formations). It is still a valid upper
  bound.

### Recommendation

- **Default: `auto`.** HiGHS for any objective involving chemistry (balanced,
  chemistry-first, minimum chemistry), branch-and-bound for pure quality
  (equally fast, no MIP needed), and branch-and-bound as an automatic
  fall-back if HiGHS fails, cannot load, or a HiGHS solution fails
  verification. Library callers get HiGHS by passing a `loadHighs()` instance;
  the CLI loads it automatically.
- **Club size:** HiGHS is the better choice at every size measured (91, 554
  and 1,000). No size-based switch is needed.
- **Time limits:**
  - interactive "quick": 3 s (typically proven at 554 cards; gap ≤ 0.45 at
    1,000);
  - **default: 10 s** (CLI default; proves #1 on every measured club);
  - "thorough": 30 s (top-5 and multiple formations).
- **Incomplete results:** always show the best lineup found, its status
  (`feasible`) and the absolute gap. Treat gaps below about 1 objective point
  as practically uncertain rather than as clear losses. Offer "search longer"
  rather than hiding the result. Per-lineup `optimality` tells the UI which
  alternatives are proven.

## Execution model and frontend readiness

> Implemented in Phase 6 as described below; see
> [web-app.md](web-app.md#worker-model-and-cancellation) for the worker,
> watchdog and measured cancellation behaviour.

**The result exposes:**

- `status`, `cancelled`, `solver` and per-search `termination`;
- the best lineup first (`lineups[0]`), with objective, mean positional
  score, chemistry, `chemistryProvisional` and assumptions;
- `upperBound` and `gap`, plus per-lineup `optimality`;
- `runtimeMs`, and per-search `buildMs` and `firstFeasibleMs`;
- input completeness (`club`).

**Blocking.** Both solvers run **synchronously**. HiGHS's WebAssembly `run()`
and the branch-and-bound loop block the JavaScript thread for the whole
budget. Run inline inside a Node HTTP server or a browser UI thread, they
would freeze request handling or rendering for up to the time limit.

**Minimal strategy for Phase 6:**

1. Run each optimization in a `worker_threads` Worker (Node) or a Web Worker
   (browser), one at a time per worker. Each worker calls `loadHighs()` once
   (about 15 ms) and reuses it.
2. Stream progress with `postMessage` from the `onProgress` callback. Posting
   works from a blocked worker because the receiver is another thread.
3. **Cancellation:** an `AbortSignal` cannot fire inside a blocked worker.
   Use the new `shouldStop()` hook with a `SharedArrayBuffer` flag set by the
   main thread through `Atomics.store`. Both solvers poll it: branch-and-bound
   every 1,024 nodes, HiGHS through its MIP interrupt callback. Keep
   `worker.terminate()` as a hard stop.
4. Return the structured `OptimizationResult` as is. It is plain data and
   safe to `postMessage`.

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
- Chemistry-style attribute boosts are modelled only by the experimental
  chemistry-adjusted objective, from an unverified provider table.
