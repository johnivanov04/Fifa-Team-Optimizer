/**
 * Builds the club view (cards, overview) from a snapshot. Display values come
 * only from the owned card and verified metadata; unknown values stay null.
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ChemistryClassification } from "../chemistry/types.js";
import type { OwnedPlayer } from "../domain/player.js";
import { enrichPlayer, type EnrichedPlayer } from "../enrichment/enrich.js";
import { MetadataCatalog } from "../metadata/catalog.js";
import type { CodeResolution } from "../metadata/codes.js";
import { LocalMetadataProvider } from "../metadata/providers.js";
import { scorePlayer } from "../scoring/engine.js";
import { toScoringCard } from "../scoring/input.js";
import { SCORING_POSITIONS, type ScoringPosition, type ScoringProfile } from "../scoring/types.js";
import { isCompleteSnapshot, type ClubSnapshot, type SnapshotMeta } from "../snapshots/snapshot.js";
import type {
  ClubCardDto,
  CodeDto,
  OverviewDto,
  PreferencesDto,
  SnapshotSummaryDto,
} from "./api.js";

const SCORING: ReadonlySet<string> = new Set(SCORING_POSITIONS);

export function snapshotSummary(s: SnapshotMeta | ClubSnapshot): SnapshotSummaryDto {
  return {
    id: s.id,
    createdAt: s.createdAt,
    outcome: s.outcome,
    complete: isCompleteSnapshot(s),
    completeness: s.completeness,
    playerCount: "playerCount" in s ? s.playerCount : s.players.length,
    sourceRefs: s.source.refs,
  };
}

/** Local, non-identifying card reference: the last six digits of the item ID. */
export function cardRef(itemId: number): string {
  return `#${String(itemId).slice(-6).padStart(6, "0")}`;
}

/**
 * Loads metadata datasets from a fixed directory (data/metadata/*.json) when
 * present. Never takes a path from a request. Invalid datasets are ignored
 * as a whole, as the metadata layer does.
 */
export async function loadLocalCatalog(dataDir: string): Promise<MetadataCatalog> {
  const dir = join(dataDir, "metadata");
  let names: string[];
  try {
    names = (await readdir(dir)).filter((n) => n.endsWith(".json")).sort();
  } catch {
    return MetadataCatalog.empty();
  }
  if (names.length === 0) return MetadataCatalog.empty();
  const provider = new LocalMetadataProvider({
    paths: names.map((n) => join(dir, n)),
    readFile: (p) => readFile(p, "utf8"),
  });
  const result = await provider.loadMetadata();
  return result.ok ? new MetadataCatalog(result.datasets) : MetadataCatalog.empty();
}

function codes(list: readonly number[], resolved: readonly CodeResolution[]): CodeDto[] {
  return list.map((code, i) => {
    const r = resolved[i];
    return { code, label: r?.status === "resolved" && r.code === code ? r.label : null };
  });
}

const FACE_LABEL: Readonly<Record<string, string>> = {
  pace: "PAC",
  shooting: "SHO",
  passing: "PAS",
  dribbling: "DRI",
  defending: "DEF",
  physical: "PHY",
  diving: "DIV",
  handling: "HAN",
  kicking: "KIC",
  reflexes: "REF",
  speed: "SPD",
  positioning: "POS",
};

function faceOf(p: OwnedPlayer): { label: string; value: number }[] {
  const f = p.attributes.face;
  return f.kind === "outfield"
    ? [
        { label: "PAC", value: f.pace },
        { label: "SHO", value: f.shooting },
        { label: "PAS", value: f.passing },
        { label: "DRI", value: f.dribbling },
        { label: "DEF", value: f.defending },
        { label: "PHY", value: f.physical },
      ]
    : [
        { label: "DIV", value: f.diving },
        { label: "HAN", value: f.handling },
        { label: "KIC", value: f.kicking },
        { label: "REF", value: f.reflexes },
        { label: "SPD", value: f.speed },
        { label: "POS", value: f.positioning },
      ];
}

export interface CardContext {
  readonly profile: ScoringProfile;
  readonly prefs: PreferencesDto;
}

export function toCardDto(p: OwnedPlayer, e: EnrichedPlayer, ctx: CardContext): ClubCardDto {
  const scoring = toScoringCard(p, e);
  const scores = p.positions.eligible
    .filter((pos) => SCORING.has(pos))
    .flatMap((pos) => {
      const s = scorePlayer(scoring, pos as ScoringPosition, ctx.profile);
      return s.baselineScore === null
        ? []
        : [{ position: pos, score: s.baselineScore, coverage: s.coverage.ratio }];
    });
  const best = [...scores].sort((a, b) => b.score - a.score)[0] ?? null;
  const keyAttributes = best
    ? scorePlayer(scoring, best.position as ScoringPosition, ctx.profile)
        .explanation.baselineTerms.filter((t) => t.contribution > 0)
        .sort((a, b) => b.contribution - a.contribution)
        .slice(0, 3)
        .flatMap((t) => {
          const label = FACE_LABEL[t.key];
          return label === undefined ? [] : [label];
        })
    : [];
  const declared = ctx.prefs.classifications[String(p.itemId)];
  const classification: ChemistryClassification = declared ?? "unknown";
  const name = e.fields.name.status === "verified" ? e.fields.name.value : null;
  return {
    itemId: p.itemId,
    ref: cardRef(p.itemId),
    name,
    rating: p.rating,
    preferred: p.positions.preferred,
    alternates: p.positions.alternates,
    eligible: p.positions.eligible,
    isGoalkeeper: p.isGoalkeeper,
    specialVersion: p.versionKind === "alternate",
    face: faceOf(p),
    clubId: p.affiliation.clubId,
    leagueId: p.affiliation.leagueId,
    nationId: p.affiliation.nationId,
    tradeability: p.tradeability,
    loan: p.loan
      ? {
          matchesRemaining: p.loan.matchesRemaining,
          expiresAt:
            p.loan.expiresAtEpochSeconds === null
              ? null
              : new Date(p.loan.expiresAtEpochSeconds * 1000).toISOString(),
        }
      : null,
    playStyles: codes(p.playStyles.base, e.codes.playStyles),
    playStylesPlus: codes(p.playStyles.plus, e.codes.playStylesPlus),
    rolesPlus: codes(p.roles.plus, e.codes.rolesPlus),
    rolesPlusPlus: codes(p.roles.plusPlus, e.codes.rolesPlusPlus),
    skillMovesCode: p.skillMovesCode,
    weakFootCode: p.weakFootCode,
    classification,
    scores: scores.map(({ position, score }) => ({ position, score })),
    bestScore: best ? { position: best.position, score: best.score } : null,
    coverage: best?.coverage ?? 0,
    locked: ctx.prefs.locked.includes(p.itemId),
    excluded: ctx.prefs.excluded.includes(p.itemId),
    keyAttributes,
    media: { portraitUrl: null, clubBadgeUrl: null, nationFlagUrl: null },
  };
}

export function buildCards(
  snapshot: ClubSnapshot,
  catalog: MetadataCatalog,
  ctx: CardContext,
): { cards: ClubCardDto[]; enriched: EnrichedPlayer[] } {
  const enriched = snapshot.players.map((p) => enrichPlayer(p, catalog));
  const cards = snapshot.players.map((p, i) => {
    const e = enriched[i];
    if (!e) throw new Error("Internal error: enrichment length mismatch.");
    return toCardDto(p, e, ctx);
  });
  return { cards, enriched };
}

function countBy<K>(xs: readonly K[]): Map<K, number> {
  const m = new Map<K, number>();
  for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1);
  return m;
}

const POSITION_ORDER = [
  "GK",
  "RB",
  "RWB",
  "CB",
  "LB",
  "LWB",
  "CDM",
  "CM",
  "CAM",
  "RM",
  "LM",
  "RW",
  "LW",
  "CF",
  "ST",
];

export function buildOverview(
  snapshot: ClubSnapshot,
  cards: readonly ClubCardDto[],
  enriched: readonly EnrichedPlayer[],
): OverviewDto {
  const positions = [...countBy(cards.map((c) => c.preferred))]
    .map(([position, count]) => ({ position, count }))
    .sort((a, b) => {
      const ia = POSITION_ORDER.indexOf(a.position);
      const ib = POSITION_ORDER.indexOf(b.position);
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib) || a.position.localeCompare(b.position);
    });
  const ratings = [...countBy(cards.map((c) => c.rating))]
    .map(([rating, count]) => ({ rating, count }))
    .sort((a, b) => b.rating - a.rating);
  let resolvedCodes = 0;
  let totalCodes = 0;
  for (const e of enriched) {
    const c = e.codes;
    const all = [
      c.nation,
      c.league,
      c.club,
      c.chemistryStyle,
      c.rarity,
      c.skillMoves,
      c.weakFoot,
      c.preferredFoot,
      ...c.playStyles,
      ...c.playStylesPlus,
      ...c.rolesPlus,
      ...c.rolesPlusPlus,
    ];
    for (const r of all) {
      if (r === null) continue;
      totalCodes++;
      if (r.status === "resolved") resolvedCodes++;
    }
  }
  return {
    imported: cards.length,
    expectedTotal: snapshot.completeness.expectedTotal,
    completenessStatus: snapshot.completeness.status,
    complete: isCompleteSnapshot(snapshot),
    lastImportAt: snapshot.createdAt,
    positions,
    ratings,
    tradeable: cards.filter((c) => c.tradeability === "tradeable").length,
    untradeable: cards.filter((c) => c.tradeability === "untradeable").length,
    tradeabilityUnknown: cards.filter((c) => c.tradeability === "unknown").length,
    loans: cards.filter((c) => c.loan !== null).length,
    specialVersions: cards.filter((c) => c.specialVersion).length,
    metadata: {
      meanCoverage:
        cards.length === 0 ? 0 : cards.reduce((n, c) => n + c.coverage, 0) / cards.length,
      verifiedNames: cards.filter((c) => c.name !== null).length,
      resolvedCodes,
      totalCodes,
    },
    declaredClassifications: cards.filter((c) => c.classification !== "unknown").length,
  };
}
