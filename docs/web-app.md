# Local Web App (Phases 6 and 6B)

A single-user web app that runs entirely on this computer. It reuses the
existing engines (parser, providers, snapshots, metadata, chemistry, scoring,
optimizer) without changing them. The only optimizer changes are additive: a
progress callback from HiGHS's MIP callback, and an exported constant.

## Architecture

```
Browser (React 19, Vite build in dist-web/)
   │  same-origin fetch, JSON, hash routing (#/overview, #/club, #/optimizer, #/squads)
   ▼
Node HTTP server (src/server/http.ts, node:http, 127.0.0.1:4127)
   │  validation (zod), security checks, static files
   ▼
App service (src/server/app.ts)
   ├─ SnapshotStore / LocalFileProvider / syncToStore   (Phase 1, data/snapshots/)
   ├─ AppState: preferences, saved squads, history       (data/app/, JSON, 0600, atomic)
   ├─ club view: enrichment + scoring for display       (src/server/club.ts)
   ├─ lineup inspect/evaluate                           (src/server/lineupService.ts)
   └─ JobManager ──postMessage──► Worker thread (src/server/worker.ts)
                    ◄─ ready/started/progress/result/error
                       loads HiGHS once; optimizeLineups({ solver: "auto", highs, shouldStop })
```

**Dependencies added:** `react`, `react-dom` (runtime); `vite`,
`@vitejs/plugin-react`, `@types/react`, `@types/react-dom`,
`@playwright/test` (development). All versions are pinned exactly. There is no
UI framework, router, CSS framework, state library or web server framework.
The backend uses only `node:http` and `node:worker_threads`.

**Typed contract:** `src/server/api.ts` defines every request and response
type and is shared by server and frontend (`web/src/types.ts` re-exports it as
types only). Every request body is validated at runtime with strict zod
schemas (`src/server/validation.ts`), which reject unknown keys.

## Endpoints

| Method + path                    | Purpose                                                        |
| -------------------------------- | -------------------------------------------------------------- |
| `GET /api/status`                | Snapshots, honest sync status, worker state                    |
| `GET /api/meta`                  | Formations (with verification), profiles, ruleset version      |
| `GET /api/snapshots`             | Import attempts, newest first                                  |
| `GET /api/club?snapshot&profile` | Cards (verified values only) and overview for one snapshot     |
| `POST /api/import`               | `{fileName, content, expectedTotal}` through LocalFileProvider |
| `GET/PUT /api/preferences`       | Locks, exclusions, declared classifications, search budgets    |
| `POST /api/optimize`             | Starts a job (202) or `409` while one is running               |
| `GET /api/jobs/:id`              | State, elapsed time, budget, real progress, result             |
| `POST /api/jobs/:id/cancel`      | Cooperative cancel (terminates the worker if needed)           |
| `POST /api/lineup/evaluate`      | Recomputes score, chemistry, objective for an XI               |
| `POST /api/lineup/inspect`       | Score explanation, chemistry links, eligible replacements      |
| `GET /api/optimizations/recent`  | Last 20 optimizations                                          |
| `GET/POST /api/squads`           | List / save (from a persisted result and rank, edited or not)  |
| `GET/DELETE /api/squads/:id`     | Reopen (with presence check) / delete                          |
| `GET /api/squads/:id/export`     | Readable plain-text XI                                         |
| `GET /api/results/latest`        | Most recent main result with edits, or `null` (never a 404)    |
| `GET /api/results[/:id]`         | Persisted result summaries / one result with edits             |
| `POST /api/results/:id/edit`     | `{rank, slotId, itemId}`: validated replacement, recalculated  |
| `POST /api/results/:id/undo`     | `{rank}`: removes the last manual change                       |
| `POST /api/results/:id/restore`  | `{rank}`: back to the solver's lineup                          |
| `POST /api/results/:id/inspect`  | Slot analysis and replacements for the current (edited) XI     |

The browser polls `GET /api/jobs/:id` every 400 ms. Polling is enough here:
one user and one job, with no extra protocol.

## Worker model and cancellation

- **One worker, one job at a time.** A second optimization request gets `409`.
  The worker starts on the first job and loads HiGHS once, explicitly. It
  measured 14 ms on the development laptop. The worker is then reused.
- **Messages** (`src/server/workerProtocol.ts`):
  - to the worker: `run {jobId, input, cancel: SharedArrayBuffer}`;
  - from the worker: `ready`, `started`, `progress {nodes, incumbent}`,
    `result`, `error`.

  Messages for any other job ID are ignored, so stale messages cannot
  overwrite a newer job.

- **Progress is real.** It reports node counts and the best objective so far,
  sent from inside HiGHS's MIP interrupt callback and throttled to 250 ms. The
  UI shows elapsed time against the budget and says plainly that this is not a
  completion percentage.
- **Cooperative cancellation.** `Atomics.store` sets a shared flag. Both
  solvers poll it through `shouldStop()`: HiGHS in its interrupt callback,
  branch-and-bound every 1,024 nodes. `AbortSignal` is not used, because it
  cannot fire while the worker is blocked in the synchronous solve.
  **Measured:** with HiGHS mid-solve on 1,200-card clubs (top-5), the job
  reached `cancelled` 6–14 ms after the request in 5 of 5 runs. The test
  waits for a progress message (which only HiGHS's callback sends) before
  cancelling, so the cancel really lands inside the solver call.
- **Results after a cancel.** The optimizer returns only verified lineups,
  each recomputed with the chemistry engine. A cancelled result is marked
  `cancelled` and is never `optimal` overall. A lineup proven before the
  cancel keeps its proven label; the incumbent being searched when the cancel
  arrived is labelled feasible, with its gap.
- **Search budget versus emergency deadlines.** These are separate.
  - The **search budget** (Quick 3 s, Standard 10 s, Thorough 30 s or custom)
    is enforced by the optimizer itself. It stops searching in time and returns
    its best verified lineup. This is the normal path. Tested: a 1.5 s search
    on a 1,200-card club ends `finished` with termination `time-limit` and no
    watchdog involvement.
  - The **emergency deadlines** exist only for a worker that ignores its budget
    or a cancellation:
    1. `overrunGraceMs` (2 s) after the budget ends, the manager raises the stop
       flag with stop reason `budget-overrun`.
    2. `terminateAfterMs` (3 s) after any stop request (user or overrun), the
       worker is terminated.
    3. The job ends `terminated` with **no lineup**, since nothing verified left
       the worker. Its message says whether the user's cancel or the budget
       overrun led to the emergency stop.
    4. A new worker is created for the next job.

  Jobs report `stopReason` (`user`, `budget-overrun` or `null`).

  Measured: termination at exactly the 3 s grace; the next job (with a fresh
  worker) finished normally. Termination is tested with a test-only hook that
  busy-waits without polling, honoured only when `allowTestHooks` is set.

- **Crashes.** A worker error or exit fails the running job with a message.
  The next job starts a new worker. A worker that fails to start fails the
  job too.
- **Fallback.** If HiGHS cannot load in the worker, `auto` uses
  branch-and-bound (tested with a test-only hook).

## Security and privacy

- **Loopback only.** `FC27_HOST` may be `127.0.0.1`, `::1` or `localhost`;
  anything else is refused at start-up.
- **Host header** must name a loopback host (`421` otherwise), which blocks
  DNS rebinding.
- **Origin.** If present, it must be the server's own origin. In
  `npm run dev` the Vite origin on port 5173 is also trusted.
  `Sec-Fetch-Site: cross-site` is rejected.
- **CSRF.** Every state-changing request (POST/PUT/DELETE) needs
  `X-FC27-Client: web` and `Content-Type: application/json`. Browsers cannot
  send either cross-origin without a CORS preflight, which the server never
  approves (no CORS headers at all).
- **Bodies.** JSON is limited to 256 KB and imports to 25 MB; `413` beyond.
- **Imports.** Imports take file content, never a path. File names must be
  plain `*.json` base names. The content goes through the existing
  `LocalFileProvider`, parser and snapshot validation.
- **IDs.** Snapshot, squad and job IDs are validated with strict patterns
  before any file access. File names are derived only from server-generated
  IDs.
- **Static files.** Static files are served only from `dist-web/`. The server
  decodes the path and rejects `..`, backslashes and NUL, then checks that
  the resolved path stays inside the root. Only known file types are served.
- **Response headers.** Every response carries CSP `default-src 'self'` (no
  external scripts, styles, fonts or connections), `frame-ancestors 'none'`,
  `nosniff`, `no-referrer`, COOP and CORP. API responses are `no-store`.
- **Logs.** Logs record the method, route pattern, status and duration only,
  never IDs, bodies or file names. Internal errors are never echoed to
  clients.
- **Data placement.** Personal data lives in `data/` (git-ignored, 0600
  files, 0700 directories). The frontend bundle contains no data, and
  `web/public/` holds only an icon.
- **No outside contact.** The app sends no analytics or telemetry, uses no
  browser storage, loads no external fonts or assets, and never contacts EA
  or FUT.GG. `test/privacy.test.ts` checks all of this.

## Honest labels

| Label                       | Meaning                                                                                                                  |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Optimal under the model     | The search completed: no better XI exists for these cards, this app's scores and the chemistry rules as implemented.     |
| Feasible, not proven        | A valid XI, but the search stopped at a limit or was cancelled; the gap is shown when known. "Search longer" is offered. |
| Provisional chemistry       | Some XI cards have no declared classification and were counted as standard.                                              |
| Heuristic suitability       | Positional scores are this app's estimates, not in-game values.                                                          |
| Incomplete inventory        | The snapshot is not confirmed complete; a better XI may use cards not imported.                                          |
| Unverified formation layout | Only 4-3-3 is verified; others require opt-in and carry a warning.                                                       |

Profile comparisons do not compare positional scores or objectives across
tactical profiles, because each profile is its own model. They show
chemistry, average OVR and shared players instead. Objective comparisons
re-score all lineups with the default balanced objective, so they share one
scale.

## Interactive squad editing (Phase 6B)

Clicking a player on the pitch opens a panel with two tabs:

- **Player:** attributes (key attributes for the best position highlighted),
  the reason for the pick, the positional score breakdown and the chemistry
  links.
- **Replace:** every card outside the XI that is eligible for the slot's
  position, strongest first (up to 40). Each shows its effect on the average
  score, chemistry and objective, all **recalculated for the whole squad**.
  Every teammate's chemistry is recomputed with the Phase 3 engine. Selecting a
  card shows a preview; "Apply replacement" commits it.

The panel also has:

- **Lock to slot:** saved in preferences as `{formationId, slotId, itemId}`.
  It is used by every later optimization of that formation, and the slot
  cannot be replaced until it is unlocked. Locks can also be removed from the
  optimizer's Advanced section.
- **Exclude from optimization:** the card is left out of future runs. The
  lineup on screen is unchanged until the player is replaced or the XI is
  re-optimized.

**Constraints enforced on every replacement.** One rule set
(`src/server/lineupService.ts`) is shared by the replacement list and the
apply endpoint. It mirrors the optimizer:

- eligible for the slot's position;
- not already in the XI (duplicate item);
- no other version of the same player in the XI (duplicate player);
- not excluded;
- the loan policy of the result's settings;
- strict classification mode, when it was used;
- the slot is not locked, and the outgoing card is not locked into every XI;
- the result's **minimum squad chemistry**: a replacement that would take the
  XI below it is blocked ("Squad chemistry would drop to N/33, below this
  result's minimum …"). To allow it, lower the minimum and generate again.

Locks and exclusions are the **union** of the result's own settings and the
current preferences, so an edit can break neither.

Blocked cards are listed with their reason (hidden by default) and cannot be
applied.

**Optimality is never carried over.** An edited lineup has origin `edited`
and optimality `edited`. Its slot-level "why" texts and positional ranks are
dropped. The UI labels it "Edited by hand · not re-optimized" and shows its
numbers next to the solver XI's.

- If edits lead back to exactly the solver's XI, it _is_ the solver's lineup,
  and its original claim applies again.
- "Re-optimize keeping my changes" keeps every hard constraint of the original
  run: minimum chemistry, loan and strict settings, manager, formation, locked
  cards, slot locks and exclusions. It adds any locks and exclusions made
  since, and locks each hand-placed card into its slot. Any new optimality
  claim comes from that run.

**Current settings.** A lineup's labels describe the settings it was generated
with. When current preferences no longer match it, the view says so, lists the
differences and offers "Generate with current settings". An optimal lineup is
then labelled "Optimal for the settings it was generated with". Differences
include:

- an XI card excluded later;
- a card locked into every XI that is missing;
- a slot locked to a different card;
- changed declarations for XI cards.
- **Undo** removes the last change; **Restore solver XI** removes all changes.

## Persistence (Phase 6B)

Every completed optimization with a result is stored in
`data/app/results/<id>.json` (0600, atomic writes; the newest 30 are kept).
Each record holds:

- the snapshot ID;
- the full optimization settings;
- the scoring profile with its version, and the chemistry ruleset version;
- the original solver result, unchanged, including its status, solver, gap
  and runtime;
- the manual edit steps for each lineup (`slotId`, from, to, time);
- the declared classifications in force when the run was submitted. Edits,
  replacement previews and saved squads are evaluated with these, so
  chemistry and the provisional label stay on the run's basis even if
  declarations change later.

Edited lineups are rebuilt from the original plus the steps whenever they are
read, so the original result can never be confused with an edit.

On start-up the app reopens the most recent **main** result. Comparison runs
are stored with purpose `comparison` and never take its place. When a newer
successful import exists than the result's snapshot, the result shows "Based
on an older import" with a re-run action.

**Best-chemistry claims are scoped.** The overview's "best chemistry found"
only combines results with the same chemistry scope (`chemistryScope`). Two
results share a scope when they have the same:

- snapshot and formation(s);
- locked cards, slot locks and exclusions;
- loan and strict settings, and manager;
- declared classifications.

Profile, objective and minimum chemistry do not change what is achievable, so
they do not change the scope. A maximum is called proven only when a completed
chemistry-first search, or a proven 33/33, exists in the same scope. The scope
is shown next to the claim. Results stored before the scope existed never
match another.

## Presets (Phase 6B)

Presets only set existing settings (profile, objective, chemistry weight,
minimum chemistry); formation, search time, loans and locks are kept.

| Preset                     | Settings                                             |
| -------------------------- | ---------------------------------------------------- |
| Best balanced XI           | balanced profile, balanced objective, w = 5, min 0   |
| Best full-chemistry XI     | balanced profile and objective, **min chemistry 33** |
| Maximum individual quality | balanced profile, quality objective                  |
| Counterattacking XI        | counter profile, balanced objective                  |
| Possession XI              | possession profile, balanced objective               |
| Defensive XI               | defensive profile, balanced objective                |

Full chemistry is a hard constraint. If no XI reaches it, the completed search
reports it as infeasible ("No XI reaches 33 chemistry … The requirement was
not relaxed").

## Comparing lineups (Phase 6B)

Any two lineups can be compared: the current result's lineups (original and
edited), comparison runs, or two saved squads. The comparison shows:

- shared players, and players entering and leaving each lineup;
- two pitches with the changed players highlighted;
- a slot-by-slot table;
- the chemistry difference.

Positional scores are compared only when both lineups use the same profile and
version. Objectives are compared only when the objective mode and weight also
match. A plain-language trade-off explains whether one lineup trades
individual quality for chemistry. It uses the default balanced weight (one
chemistry point ≈ 5/33 score points) and says that this weight is a modelling
assumption.

## Saved squads

A saved squad records:

- the lineup and the card display data;
- the snapshot ID;
- the profile and ruleset versions;
- the complete optimize settings.

When a squad is reopened, its cards are checked against the snapshots:

- **Latest complete snapshot newer than the squad:** missing cards are
  reported as probably removed.
- **Latest import is partial:** missing cards are reported as "not seen". A
  partial import does not mean they were removed.

## Limitations

- Live sync is unavailable; only local imports. The UI says so and offers no
  sync button.
- Names, league, nation and club labels appear only from verified metadata
  datasets in `data/metadata/`. None are bundled, so cards show a local
  reference (`#` + the last six digits of the item ID) and raw IDs.
- Running jobs live in memory and are lost on restart. Completed results (with
  edits), saved squads, preferences and history persist.
- One job at a time. Comparisons run their searches one after another.
- Desktop and phone layouts are tested in Chrome only.
- Card media (portraits, club badges, nation identifiers) has reserved fields
  in the card data (`media`, always null) but nothing is displayed until an
  authorized source exists.
- Swapping two players already in the XI between slots is not offered. Each
  edit replaces one slot with a card from outside the XI.
