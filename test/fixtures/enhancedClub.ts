/**
 * A synthetic club plus a synthetic metadata dataset that exercises the
 * enhanced scoring modes: detailed attributes that are consistent with each
 * card's face attributes (but not uniform, so the sub-attribute mix matters),
 * varied PlayStyle codes with invented names (so PlayStyle inference has
 * evidence), and deliberate gaps (cards without detailed data, goalkeepers).
 * Every name, ID and value is invented and deterministic.
 */
import type { FaceAttributes } from "../../src/domain/player.js";
import type { DetailedAttribute, DetailedAttributes } from "../../src/metadata/model.js";
import { FACE_FORMULAS, faceConsistency } from "../../src/scoring/faceModel.js";
import { OUTFIELD_FACE } from "../../src/scoring/types.js";
import { syntheticRawClub, type RawClubOptions } from "./rawClub.js";

/** Invented PlayStyle codes and names (not EA's). */
export const SYNTHETIC_PLAYSTYLES: readonly (readonly [number, string])[] = [
  [901, "Finesse Shot"],
  [902, "Power Shot"],
  [903, "Incisive Pass"],
  [904, "Technical"],
  [905, "Rapid"],
  [906, "Intercept"],
  [907, "Anticipate"],
  [908, "Bruiser"],
];
const GK_CODE: readonly [number, string] = [950, "Far Reach"];

type Raw = Record<string, unknown>;

/** The raw club with varied PlayStyle codes (outfield: 2 base + sometimes 1 plus). */
export function enhancedRawClub(options: RawClubOptions = {}): { itemData: Raw[] } {
  const club = syntheticRawClub(options) as { itemData: Raw[] };
  const n = SYNTHETIC_PLAYSTYLES.length;
  club.itemData = club.itemData.map((item, i) => {
    if (item["preferredPosition"] === "GK") return { ...item, baseTraits: [GK_CODE[0]] };
    const a = i % n;
    const b = (i * 3 + 1) % n === a ? (a + 1) % n : (i * 3 + 1) % n;
    const p = (i * 5 + 2) % n;
    const code = (k: number) => SYNTHETIC_PLAYSTYLES[k]?.[0] ?? 0;
    const plus = p !== a && p !== b && i % 2 === 0 ? [code(p)] : [];
    return { ...item, baseTraits: [code(a), code(b)], iconTraits: plus };
  });
  return club;
}

function faceOf(attrs: readonly number[]): FaceAttributes {
  const [pace = 0, shooting = 0, passing = 0, dribbling = 0, defending = 0, physical = 0] = attrs;
  return { kind: "outfield", pace, shooting, passing, dribbling, defending, physical };
}

/**
 * Detailed attributes whose EA formula reproduces each face value: the
 * category's attributes alternate above and below the face value by an amount
 * that cancels under the formula weights; falls back to uniform values when
 * rounding would break consistency.
 */
export function consistentDetailed(attrs: readonly number[], spread: number): DetailedAttributes {
  const face = faceOf(attrs);
  const out: Partial<Record<DetailedAttribute, number>> = {};
  OUTFIELD_FACE.forEach((cat) => {
    const v = face.kind === "outfield" ? face[cat] : 0;
    const keys = Object.keys(FACE_FORMULAS[cat]) as DetailedAttribute[];
    const w = (k: DetailedAttribute) => FACE_FORMULAS[cat][k] ?? 0;
    const up = keys.filter((_, i) => i % 2 === 0);
    const down = keys.filter((_, i) => i % 2 === 1);
    const wu = up.reduce((n, k) => n + w(k), 0);
    const wd = down.reduce((n, k) => n + w(k), 0);
    for (const k of up) out[k] = Math.min(99, Math.max(1, v + spread));
    for (const k of down)
      out[k] = Math.min(99, Math.max(1, Math.round(v - (spread * wu) / Math.max(wd, 1e-9))));
  });
  const detailed = out as DetailedAttributes;
  if (faceConsistency(face, detailed).consistent) return detailed;
  const flat: Partial<Record<DetailedAttribute, number>> = {};
  OUTFIELD_FACE.forEach((cat) => {
    for (const k of Object.keys(FACE_FORMULAS[cat]) as DetailedAttribute[])
      flat[k] = face.kind === "outfield" ? face[cat] : 0;
  });
  return flat;
}

/** A metadata dataset (local file format) for `raw`; cards with i % 10 === 9 get no detail. */
export function enhancedMetadata(raw: { itemData: Raw[] }): unknown {
  const names = new Map<number, string>([...SYNTHETIC_PLAYSTYLES, GK_CODE]);
  const label = (codes: unknown) =>
    (Array.isArray(codes) ? (codes as number[]) : []).map(
      (c) => names.get(c) ?? `Code ${String(c)}`,
    );
  return {
    schemaVersion: 1,
    provenance: {
      sourceId: "synthetic-enhanced",
      sourceName: "Synthetic enhanced-scoring fixture",
      license: "Test use only",
      datasetVersion: "1",
      retrievedAt: "2026-12-15T00:00:00Z",
    },
    players: raw.itemData.map((x, i) => ({
      assetId: x["assetId"],
      name: { display: `Synthetic Enhanced ${String(i + 1)}`, common: `Enhanced${String(i + 1)}` },
    })),
    cards: raw.itemData.map((x, i) => {
      const gk = x["preferredPosition"] === "GK";
      const attrs = x["attributeArray"] as number[];
      return {
        resourceId: x["resourceId"],
        assetId: x["assetId"],
        rating: x["rating"],
        ...(gk || i % 10 === 9
          ? {}
          : { detailedAttributes: consistentDetailed(attrs, ((i * 7) % 9) - 4) }),
        playStyleNames: { base: label(x["baseTraits"]), plus: label(x["iconTraits"]) },
      };
    }),
    codes: {},
    formations: [],
  };
}
