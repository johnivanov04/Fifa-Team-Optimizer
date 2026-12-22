/**
 * Builds the club view (cards, overview) from a snapshot. Display values come
 * only from the owned card and verified metadata; unknown values stay null.
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ChemistryClassification } from "../chemistry/types.js";
import type { OwnedPlayer } from "../domain/player.js";
import { enrichPlayer, type EnrichedPlayer, type Resolved } from "../enrichment/enrich.js";
import { MetadataCatalog } from "../metadata/catalog.js";
import type { CodeResolution } from "../metadata/codes.js";
import { LocalMetadataProvider } from "../metadata/providers.js";
import { adjustedModeScore, scorePlayer } from "../scoring/engine.js";
import { CHEMISTRY_LEVELS, type ChemistryStyleTable } from "../scoring/chemistryStyles.js";
import { toScoringCard } from "../scoring/input.js";
import {
  SCORING_POSITIONS,
  type ScoringCard,
  type ScoringMode,
  type ScoringPosition,
  type ScoringProfile,
} from "../scoring/types.js";
import { scoreBreakdown } from "./scoreBreakdown.js";
import { isCompleteSnapshot, type ClubSnapshot, type SnapshotMeta } from "../snapshots/snapshot.js";
import type {
  AffiliationDto,
  CardMetadataDto,
  ClubCardDto,
  CodeDto,
  MetaValueDto,
  OverviewDto,
  PositionScoreDto,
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
  /** The profile, with the scoring reference attached for enhanced modes. */
  readonly profile: ScoringProfile;
  readonly prefs: PreferencesDto;
  /** Default baseline. */
  readonly mode?: ScoringMode;
  /** Inferred PlayStyle labels (enhanced-experimental only). */
  readonly inferredPlayStyles?: ReadonlyMap<number, string>;
  /** For source and freshness of reference records; omitted means unknown. */
  readonly catalog?: MetadataCatalog;
  /** Local chemistry-style table: cards then carry their equipped style and per-level scores. */
  readonly chemistryStyles?: ChemistryStyleTable;
}

function metaValue<T>(
  r: Resolved<T>,
  conflicted: boolean,
  conflictNote = "the owned card and the reference disagree; the owned value is used",
): MetaValueDto<T> {
  if (r.status === "missing") {
    return {
      status: /disagree|conflict/i.test(r.reason) ? "conflicting" : "unavailable",
      value: null,
      note: r.reason,
    };
  }
  if (conflicted) return { status: "conflicting", value: r.value, note: conflictNote };
  return r.status === "verified"
    ? { status: "verified", value: r.value, note: null }
    : { status: "inferred", value: r.value, note: r.reason };
}

function affiliation(id: number | null, r: CodeResolution | null): AffiliationDto {
  if (id === null) return { id: null, name: null, status: "unavailable" };
  if (r?.status === "resolved" && r.code === id) return { id, name: r.label, status: "verified" };
  if (r?.status === "unresolved" && r.reason === "conflicting-mappings") {
    return { id, name: null, status: "conflicting" };
  }
  return { id, name: null, status: "unavailable" };
}

/** "sprintSpeed" → "Sprint Speed", "gkDiving" → "GK Diving". */
function attributeLabel(key: string): string {
  const words = key.replace(/([A-Z])/g, " $1").trim();
  const title = words.charAt(0).toUpperCase() + words.slice(1);
  return title.startsWith("Gk ") ? `GK ${title.slice(3)}` : title;
}

function text(v: unknown): string {
  if (typeof v === "string") return v;
  return v === undefined ? "" : JSON.stringify(v);
}

export function metadataDto(
  p: OwnedPlayer,
  e: EnrichedPlayer,
  catalog?: MetadataCatalog,
): CardMetadataDto {
  const conflicted = new Set(e.conflicts.map((c) => c.field.split(".")[0] ?? c.field));
  const f = e.fields;
  const detailed = metaValue(f.detailedAttributes, conflicted.has("detailedAttributes"));
  const card = catalog?.card(p.resourceId);
  const player = catalog?.player(p.assetId);
  const found = card?.status === "found" ? card : player?.status === "found" ? player : null;
  return {
    name: metaValue(f.name, false),
    shortName: metaValue(f.commonName, false),
    versionName: metaValue(f.versionName, false),
    club: affiliation(p.affiliation.clubId, e.codes.club),
    league: affiliation(p.affiliation.leagueId, e.codes.league),
    nation: affiliation(p.affiliation.nationId, e.codes.nation),
    heightCm: metaValue(f.heightCm, false),
    preferredFoot: metaValue(f.preferredFoot, conflicted.has("preferredFoot")),
    skillMoves: metaValue(f.skillMoves, conflicted.has("skillMoves")),
    weakFoot: metaValue(f.weakFoot, conflicted.has("weakFoot")),
    accelerate: metaValue(f.accelerateType, false),
    detailedAttributes: {
      ...detailed,
      value:
        detailed.value === null
          ? null
          : Object.entries(detailed.value).flatMap(([key, value]) =>
              typeof value === "number" ? [{ key, label: attributeLabel(key), value }] : [],
            ),
    },
    playStyles: metaValue(f.playStyleNames, conflicted.has("playStyleNames")),
    roles: {
      plus: codes(p.roles.plus, e.codes.rolesPlus).map((c) => ({ id: c.code, name: c.label })),
      plusPlus: codes(p.roles.plusPlus, e.codes.rolesPlusPlus).map((c) => ({
        id: c.code,
        name: c.label,
      })),
    },
    source: found
      ? {
          sourceId: found.source.sourceId,
          sourceRef: found.source.sourceRef,
          datasetVersion: found.source.datasetVersion,
          retrievedAt: card?.status === "found" ? (card.record.retrievedAt ?? null) : null,
        }
      : null,
    modifiedFromReference: e.modifiedFromReference,
    conflicts: e.conflicts.map((c) => ({
      field: c.field,
      owned: text(c.owned),
      reference: text(c.reference),
    })),
  };
}

export function toCardDto(
  p: OwnedPlayer,
  e: EnrichedPlayer,
  ctx: CardContext,
  scoringCard?: ScoringCard,
): ClubCardDto {
  const mode = ctx.mode ?? "baseline";
  const scoring =
    scoringCard ??
    toScoringCard(p, e, {
      mode,
      ...(ctx.inferredPlayStyles ? { inferredPlayStyles: ctx.inferredPlayStyles } : {}),
      ...(ctx.chemistryStyles ? { chemistryStyles: ctx.chemistryStyles } : {}),
    });
  const withStyle = scoring.chemistryStyle !== undefined;
  const scores = p.positions.eligible
    .filter((pos) => SCORING.has(pos))
    .flatMap((pos) => {
      const s = scorePlayer(scoring, pos as ScoringPosition, ctx.profile);
      const breakdown = scoreBreakdown(s, mode);
      if (breakdown === null) return [];
      const chemistryLevels = withStyle
        ? CHEMISTRY_LEVELS.map(
            (level) =>
              adjustedModeScore(
                scorePlayer(scoring, pos as ScoringPosition, ctx.profile, {
                  chemistryLevel: level,
                }),
                mode,
              ) ?? breakdown.final,
          )
        : null;
      return [
        {
          position: pos,
          score: breakdown.final,
          coverage: s.coverage.ratio,
          breakdown,
          chemistryLevels,
        },
      ];
    });
  const dto = (x: (typeof scores)[number]): PositionScoreDto => ({
    position: x.position,
    score: x.score,
    breakdown: x.breakdown,
    ...(x.chemistryLevels ? { chemistryLevels: x.chemistryLevels } : {}),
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
  const styleCheck =
    withStyle && best
      ? scorePlayer(scoring, best.position as ScoringPosition, ctx.profile, { chemistryLevel: 3 })
          .chemistryAdjustment
      : undefined;
  const declared = ctx.prefs.classifications[String(p.itemId)];
  const classification: ChemistryClassification = declared ?? "unknown";
  const name = e.fields.name.status === "verified" ? e.fields.name.value : null;
  const shortName = e.fields.commonName.status === "verified" ? e.fields.commonName.value : null;
  return {
    itemId: p.itemId,
    ref: cardRef(p.itemId),
    name,
    shortName,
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
    ...(withStyle
      ? {
          chemistryStyle: {
            id: scoring.chemistryStyle.styleId,
            name: scoring.chemistryStyle.style?.name ?? null,
            scorable: styleCheck?.applied ?? false,
            reason: styleCheck?.reason ?? "No eligible scored position.",
          },
        }
      : {}),
    scores: scores.map(dto),
    bestScore: best ? dto(best) : null,
    coverage: best?.coverage ?? 0,
    locked: ctx.prefs.locked.includes(p.itemId),
    excluded: ctx.prefs.excluded.includes(p.itemId),
    keyAttributes,
    metadata: metadataDto(p, e, ctx.catalog),
    media: { portraitUrl: null, clubBadgeUrl: null, nationFlagUrl: null },
  };
}

/**
 * Club cards in one scoring mode. The scoring cards returned are the very
 * ones the cards were scored with, so lineup evaluation and the optimizer
 * (which receive them) can never disagree with the club view.
 */
export function buildCards(
  snapshot: ClubSnapshot,
  catalog: MetadataCatalog,
  ctx: CardContext,
): { cards: ClubCardDto[]; enriched: EnrichedPlayer[]; scoringCards: Map<number, ScoringCard> } {
  const enriched = snapshot.players.map((p) => enrichPlayer(p, catalog));
  const mode = ctx.mode ?? "baseline";
  const scoringCards = new Map<number, ScoringCard>();
  const cards = snapshot.players.map((p, i) => {
    const e = enriched[i];
    if (!e) throw new Error("Internal error: enrichment length mismatch.");
    // In baseline mode the enrichment is read only by a chemistry-style view.
    const sc = toScoringCard(p, mode === "baseline" && !ctx.chemistryStyles ? null : e, {
      mode,
      ...(ctx.inferredPlayStyles ? { inferredPlayStyles: ctx.inferredPlayStyles } : {}),
      ...(ctx.chemistryStyles ? { chemistryStyles: ctx.chemistryStyles } : {}),
    });
    scoringCards.set(p.itemId, sc);
    return toCardDto(p, e, { ...ctx, catalog }, sc);
  });
  return { cards, enriched, scoringCards };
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
