/**
 * A synthetic DEMONSTRATION market (Phase 7A): fictional players with
 * generated prices, so the transfer optimizer can be tried without any real
 * market data. Nothing here is a real player, card or price, and the dataset
 * says so (`synthetic: true`), as does every screen that shows it.
 *
 * Players are fictional ("Demo Player 12"), with resource and asset IDs in a
 * reserved range that no real card uses here. Only the club, league and
 * nation IDs are taken from the owned club, so chemistry links are realistic.
 * Detailed attributes reproduce each card's face attributes exactly.
 */
import { FACE_FORMULAS } from "../scoring/faceModel.js";
import type { DetailedAttribute } from "../metadata/model.js";
import type { MarketCandidate, MarketPlatform } from "./market.js";
import { MARKET_SCHEMA_VERSION } from "./market.js";

/** Synthetic IDs start here (far from real card IDs). */
export const DEMO_RESOURCE_BASE = 1_900_000_000;
export const DEMO_ASSET_BASE = 1_800_000_000;
export const DEMO_SOURCE = "Synthetic demonstration market: fictional players, generated prices";

export interface DemoMarketOptions {
  readonly seed: number;
  readonly size: number;
  readonly nowEpochMs: number;
  /** Platform most quotes are for; about 10% are quoted for the other one. */
  readonly platform: MarketPlatform;
  /** Club/league/nation triples to draw affiliations from (e.g. the owned club's). */
  readonly affiliations: readonly {
    readonly clubId: number | null;
    readonly leagueId: number | null;
    readonly nationId: number | null;
  }[];
}

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

interface Archetype {
  readonly positions: readonly string[];
  /** Offsets from the rating for pace, shooting, passing, dribbling, defending, physical. */
  readonly shape: readonly [number, number, number, number, number, number];
  readonly weight: number;
}
const ARCHETYPES: readonly Archetype[] = [
  { positions: ["CB"], shape: [-8, -30, -12, -14, 3, 2], weight: 18 },
  { positions: ["LB", "LWB"], shape: [3, -20, -4, -3, -6, -6], weight: 8 },
  { positions: ["RB", "RWB"], shape: [3, -20, -4, -3, -6, -6], weight: 8 },
  { positions: ["CDM", "CM"], shape: [-8, -12, -2, -4, -3, 0], weight: 10 },
  { positions: ["CM", "CAM"], shape: [-4, -4, 2, 2, -16, -8], weight: 10 },
  { positions: ["CAM", "CF"], shape: [-1, -1, 1, 3, -35, -14], weight: 6 },
  { positions: ["LW", "LM"], shape: [6, -3, -3, 3, -36, -16], weight: 7 },
  { positions: ["RW", "RM"], shape: [6, -3, -3, 3, -36, -16], weight: 7 },
  { positions: ["ST"], shape: [3, 3, -12, 0, -45, -2], weight: 16 },
  { positions: ["GK"], shape: [0, 0, 0, 0, 0, 0], weight: 8 },
];

const ARCHETYPES_FALLBACK: Archetype = {
  positions: ["ST"],
  shape: [3, 3, -12, 0, -45, -2],
  weight: 0,
};

/** Quoted price shape: roughly exponential in rating (demonstration only). */
function priceFor(rating: number, r: () => number): number {
  const base = 1_500 * Math.pow(1.55, rating - 78);
  return Math.max(200, Math.round((base * (0.7 + 0.7 * r())) / 100) * 100);
}

const clamp = (v: number) => Math.max(25, Math.min(99, Math.round(v)));

/** Detailed attributes that reproduce outfield face attributes exactly (same values per formula). */
function detailedFor(face: Readonly<Record<keyof typeof FACE_FORMULAS, number>>) {
  const out: Partial<Record<DetailedAttribute, number>> = {};
  for (const [cat, formula] of Object.entries(FACE_FORMULAS)) {
    const v = face[cat as keyof typeof FACE_FORMULAS];
    for (const k of Object.keys(formula) as DetailedAttribute[]) out[k] = v;
  }
  return out;
}

export function generateDemoMarket(o: DemoMarketOptions): {
  readonly schemaVersion: typeof MARKET_SCHEMA_VERSION;
  readonly synthetic: true;
  readonly source: string;
  readonly generatedAt: string;
  readonly candidates: readonly MarketCandidate[];
} {
  const r = rng(o.seed);
  const total = ARCHETYPES.reduce((n, a) => n + a.weight, 0);
  const pickArchetype = (): Archetype => {
    let x = r() * total;
    for (const a of ARCHETYPES) {
      x -= a.weight;
      if (x <= 0) return a;
    }
    return ARCHETYPES[ARCHETYPES.length - 1] ?? ARCHETYPES_FALLBACK;
  };
  const other: MarketPlatform = o.platform === "console" ? "pc" : "console";
  const candidates: MarketCandidate[] = [];
  for (let n = 1; n <= o.size; n++) {
    const a = pickArchetype();
    // Ratings 76-93, most in the low-to-mid 80s.
    const rating = Math.min(93, 76 + Math.floor(Math.pow(r(), 1.6) * 18));
    const aff =
      o.affiliations.length > 0 && r() < 0.75
        ? (o.affiliations[Math.floor(r() * o.affiliations.length)] ?? null)
        : null;
    const gk = a.positions[0] === "GK";
    const jitter = () => Math.round((r() - 0.5) * 6);
    const s = a.shape;
    const face = gk
      ? {
          kind: "goalkeeper" as const,
          diving: clamp(rating + jitter()),
          handling: clamp(rating - 2 + jitter()),
          kicking: clamp(rating - 10 + jitter()),
          reflexes: clamp(rating + 2 + jitter()),
          speed: clamp(rating - 30 + jitter()),
          positioning: clamp(rating - 1 + jitter()),
        }
      : {
          kind: "outfield" as const,
          pace: clamp(rating + s[0] + jitter()),
          shooting: clamp(rating + s[1] + jitter()),
          passing: clamp(rating + s[2] + jitter()),
          dribbling: clamp(rating + s[3] + jitter()),
          defending: clamp(rating + s[4] + jitter()),
          physical: clamp(rating + s[5] + jitter()),
        };
    const detailed =
      face.kind === "goalkeeper"
        ? {
            gkDiving: face.diving,
            gkHandling: face.handling,
            gkKicking: face.kicking,
            gkReflexes: face.reflexes,
            gkPositioning: face.positioning,
          }
        : detailedFor(face);
    // Quote ages 0-48 h, mostly recent: about a fifth are older than 24 h (stale by default).
    const hoursAgo = Math.floor(Math.pow(r(), 3) * 48);
    candidates.push({
      candidateId: `demo-${String(n).padStart(4, "0")}`,
      resourceId: DEMO_RESOURCE_BASE + n,
      assetId: DEMO_ASSET_BASE + n,
      name: `Demo Player ${String(n)}`,
      shortName: `Demo ${String(n)}`,
      versionName: "Demo",
      rating,
      positions: { preferred: a.positions[0] ?? "ST", eligible: [...a.positions] },
      affiliation: {
        clubId: aff?.clubId ?? 900_001 + Math.floor(r() * 40),
        leagueId: aff?.leagueId ?? 900_101 + Math.floor(r() * 8),
        nationId: aff?.nationId ?? 900_201 + Math.floor(r() * 30),
      },
      genderCode: null,
      classification: { value: "standard", basis: "synthetic" },
      face,
      detailed,
      playStyles: { base: [], plus: [] },
      chemistryStyleId: null,
      price: {
        coins: priceFor(rating, r),
        platform: r() < 0.1 ? other : o.platform,
        observedAt: new Date(o.nowEpochMs - hoursAgo * 3_600_000).toISOString(),
        kind: "quoted",
      },
      provenance: { source: "synthetic-demo", note: "Fictional player and generated price." },
    });
  }
  return {
    schemaVersion: MARKET_SCHEMA_VERSION,
    synthetic: true,
    source: DEMO_SOURCE,
    generatedAt: new Date(o.nowEpochMs).toISOString(),
    candidates,
  };
}
