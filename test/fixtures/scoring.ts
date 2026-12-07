/**
 * Synthetic scoring cards. All values invented.
 */
import type { DetailedAttributes } from "../../src/metadata/model.js";
import type { CodeRef, ScoringCard } from "../../src/scoring/types.js";

let seq = 0;

export interface ScoringSpec {
  /** PAC SHO PAS DRI DEF PHY (or GK: DIV HAN KIC REF SPD POS with gk: true). */
  face?: [number, number, number, number, number, number];
  gk?: boolean;
  rating?: number;
  positions?: string[];
  detailed?: DetailedAttributes | null;
  ps?: CodeRef[];
  psPlus?: CodeRef[];
  rolesPlus?: CodeRef[];
  rolesPlusPlus?: CodeRef[];
  skillMoves?: number | null;
  weakFoot?: number | null;
  heightCm?: number | null;
  itemId?: number;
}

export function sc(spec: ScoringSpec = {}): ScoringCard {
  seq++;
  const [a, b, c, d, e, f] = spec.face ?? [80, 80, 80, 80, 80, 80];
  return {
    itemId: spec.itemId ?? 5_000 + seq,
    rating: spec.rating ?? 85,
    eligiblePositions: spec.positions ?? (spec.gk ? ["GK"] : ["ST"]),
    face: spec.gk
      ? {
          kind: "goalkeeper",
          diving: a,
          handling: b,
          kicking: c,
          reflexes: d,
          speed: e,
          positioning: f,
        }
      : {
          kind: "outfield",
          pace: a,
          shooting: b,
          passing: c,
          dribbling: d,
          defending: e,
          physical: f,
        },
    detailed: spec.detailed ?? null,
    playStyles: { base: spec.ps ?? [], plus: spec.psPlus ?? [] },
    roles: { plus: spec.rolesPlus ?? [], plusPlus: spec.rolesPlusPlus ?? [] },
    skillMoves: spec.skillMoves ?? null,
    weakFoot: spec.weakFoot ?? null,
    heightCm: spec.heightCm ?? null,
  };
}

export const known = (code: number, label: string): CodeRef => ({ code, label });
export const unknown = (code: number): CodeRef => ({ code, label: null });
