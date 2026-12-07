/**
 * Synthetic clubs for optimizer benchmarks. Distributions roughly follow the
 * real 91-card sample: position mix, alternate positions, a few dominant
 * leagues (Zipf-like), ~8 clubs per league, ~60 nations, face stats 60-97,
 * ~5% loans. All values are invented.
 */
import type { OptimizerCard } from "../../src/optimizer/types.js";
import { oc, rng } from "./optimizer.js";

const POSITIONS: [string, number, string[]][] = [
  // [preferred, weight, possible alternates]
  ["GK", 8, []],
  ["CB", 11, ["CDM", "RB", "LB"]],
  ["LB", 6, ["LM", "LWB", "CB"]],
  ["RB", 6, ["RM", "RWB", "CB"]],
  ["CDM", 7, ["CM", "CB"]],
  ["CM", 9, ["CDM", "CAM"]],
  ["CAM", 14, ["CM", "ST", "LW", "RW"]],
  ["LM", 7, ["LW", "RM", "LB"]],
  ["RM", 7, ["RW", "LM", "RB"]],
  ["LW", 5, ["LM", "ST", "RW"]],
  ["RW", 4, ["RM", "ST", "LW"]],
  ["ST", 16, ["CF", "LW", "RW", "CAM"]],
];

/** Typical face profile per position (PAC SHO PAS DRI DEF PHY or GK six). */
const SHAPE: Record<string, [number, number, number, number, number, number]> = {
  GK: [86, 84, 76, 87, 55, 85],
  CB: [76, 50, 70, 70, 87, 84],
  LB: [86, 62, 78, 80, 80, 76],
  RB: [86, 62, 78, 80, 80, 76],
  CDM: [74, 70, 82, 80, 82, 82],
  CM: [78, 78, 86, 85, 72, 76],
  CAM: [84, 84, 86, 88, 55, 72],
  LM: [89, 80, 83, 86, 50, 70],
  RM: [89, 80, 83, 86, 50, 70],
  LW: [91, 83, 80, 88, 42, 70],
  RW: [91, 83, 80, 88, 42, 70],
  ST: [88, 88, 72, 84, 40, 80],
};

export function syntheticClub(size: number, seed: number): OptimizerCard[] {
  const r = rng(seed);
  const total = POSITIONS.reduce((n, p) => n + p[1], 0);
  const pickPos = () => {
    let x = r() * total;
    for (const p of POSITIONS) if ((x -= p[1]) < 0) return p;
    return POSITIONS[0] ?? ["GK", 1, []];
  };
  const zipf = (n: number, s: number) => {
    const w = Array.from({ length: n }, (_, i) => 1 / (i + 1) ** s);
    const sum = w.reduce((a, b) => a + b, 0);
    return () => {
      let x = r() * sum;
      for (let i = 0; i < n; i++) if ((x -= w[i] ?? 0) < 0) return i;
      return n - 1;
    };
  };
  const league = zipf(30, 1.1);
  const nation = zipf(60, 1.0);
  const cards: OptimizerCard[] = [];
  for (let i = 0; i < size; i++) {
    const [pos, , alts] = pickPos();
    const nAlt = Math.floor(r() * Math.min(3, alts.length + 1));
    const positions = [pos, ...alts.slice(0, nAlt)];
    const quality = -8 + r() * 14; // card strength offset
    const shape = SHAPE[pos] ?? [80, 80, 80, 80, 80, 80];
    const face = shape.map((v) =>
      Math.max(30, Math.min(97, Math.round(v + quality + (r() - 0.5) * 8))),
    ) as [number, number, number, number, number, number];
    const l = league();
    const loan =
      r() < 0.05
        ? { matchesRemaining: 1 + Math.floor(r() * 10), expiresAtEpochSeconds: null }
        : undefined;
    cards.push(
      oc({
        positions,
        face,
        league: 100 + l,
        club: 1000 + l * 10 + Math.floor(r() * 8),
        nation: 500 + nation(),
        rating: Math.round(82 + quality * 0.8 + r() * 2),
        ...(loan ? { loan } : {}),
      }),
    );
  }
  return cards;
}
