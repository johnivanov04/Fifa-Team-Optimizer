/**
 * Chemistry versus quality (EXPERIMENTAL): the best chemistry-adjusted XI
 * under each minimum-chemistry requirement, for both style policies.
 */
import { fmt2, STYLE_POLICY_LABEL } from "../lib/format.js";
import { FRONTIER_POLICIES, frontierRows } from "../lib/frontier.js";
import type { ResultRecordDto } from "../types.js";
import { Badge } from "./ui.js";

const signed = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : "±"}${fmt2(Math.abs(n))}`;

export function ChemistryFrontier({
  runs,
}: {
  runs: readonly {
    readonly key: string;
    readonly record: ResultRecordDto | null;
    readonly state: "waiting" | "running" | "done" | "error";
  }[];
}) {
  const rows = frontierRows(runs);
  const stateOf = new Map(runs.map((r) => [r.key, r.state]));
  return (
    <section aria-label="Chemistry versus quality">
      {FRONTIER_POLICIES.map((policy) => (
        <div key={policy} className="table-wrap">
          <table className="table table-compact">
            <caption>
              {STYLE_POLICY_LABEL[policy]}{" "}
              {policy === "optimize" && <Badge tone="warn">hypothetical styles</Badge>}
            </caption>
            <thead>
              <tr>
                <th scope="col">Min chemistry</th>
                <th scope="col" className="num">
                  Chemistry
                </th>
                <th scope="col" className="num">
                  Adjusted quality
                </th>
                <th scope="col" className="num">
                  vs unrestricted
                </th>
                <th scope="col" className="num">
                  {policy === "optimize" ? "Style changes" : "Possible style changes"}
                </th>
                <th scope="col" className="num">
                  XI changes
                </th>
                <th scope="col" className="num">
                  Time
                </th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {rows
                .filter((r) => r.policy === policy)
                .map((r) => {
                  const state = stateOf.get(r.key);
                  return (
                    <tr key={r.key}>
                      <th scope="row">{r.minChemistry === 0 ? "none" : r.minChemistry}</th>
                      <td className="num">
                        {r.chemistry === null ? "—" : `${String(r.chemistry)}/33`}
                      </td>
                      <td className="num">{r.quality === null ? "—" : fmt2(r.quality)}</td>
                      <td className="num">
                        {r.deltaVsUnrestricted === null || r.minChemistry === 0
                          ? "—"
                          : signed(r.deltaVsUnrestricted)}
                      </td>
                      <td className="num">{r.styleChanges ?? "—"}</td>
                      <td className="num">
                        {r.xiChanges === null || r.minChemistry === 0 ? "—" : r.xiChanges}
                      </td>
                      <td className="num">
                        {r.runtimeMs === null ? "—" : `${(r.runtimeMs / 1000).toFixed(1)} s`}
                      </td>
                      <td>
                        {state === "waiting" && <span className="muted">Waiting</span>}
                        {state === "running" && <span className="muted">Searching…</span>}
                        {state === "error" && <Badge tone="bad">No result</Badge>}
                        {state === "done" && (
                          <Badge
                            tone={
                              r.status === "optimal"
                                ? "green"
                                : r.status === "feasible"
                                  ? "warn"
                                  : "bad"
                            }
                          >
                            {r.status === "infeasible" ? "no lineup reaches it" : r.status}
                          </Badge>
                        )}
                      </td>
                    </tr>
                  );
                })}
            </tbody>
          </table>
        </div>
      ))}
      <p className="muted small">
        Adjusted quality is the mean chemistry-adjusted positional score (provider style boosts, not
        verified in-game). Compare rows within one table: optimized styles are hypothetical and
        assume any compatible style can be applied. A requirement no lineup can meet is reported,
        never relaxed.
      </p>
    </section>
  );
}
