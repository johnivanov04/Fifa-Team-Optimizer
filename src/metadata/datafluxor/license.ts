/**
 * Fail-closed license gate for DataFluxor imports.
 *
 * No import may run unless a local license configuration records that the
 * applicable data-usage rights were established, by whom, in which document,
 * and for which uses. A missing, unreadable, incomplete, expired or
 * insufficient configuration blocks the import. There is no override flag.
 *
 * The configuration lives under data/ (git-ignored), so a grant is never
 * shipped with the code.
 */
import { z } from "zod";

/**
 * Not under data/metadata/: every JSON file there is loaded as a metadata
 * dataset, and one invalid file empties the catalog.
 */
export const DEFAULT_LICENSE_PATH = "data/datafluxor/license.json";

/** Uses a grant can cover. */
export const LICENSE_SCOPES = [
  /** Calling the FUT Data API with the user's key. */
  "api-access",
  /** Keeping retrieved metadata on this machine between runs. */
  "local-storage",
  /** Computing scores and rankings from the metadata. */
  "derived-metrics",
  /** Retrieving catalogue pages beyond the user's own cards. */
  "catalogue-mirror",
  /**
   * Retrieving prospective transfer candidates through documented, filtered
   * catalogue queries (a bounded sample, not a catalogue mirror).
   */
  "market-candidates",
  /** Retrieving and caching console and PC market prices. */
  "market-prices",
] as const;
export type LicenseScope = (typeof LICENSE_SCOPES)[number];

/** Scopes every import needs. */
export const REQUIRED_SCOPES: readonly LicenseScope[] = [
  "api-access",
  "local-storage",
  "derived-metrics",
];

const text = z.string().trim().min(1);
const isoDate = z.iso.date();

const NotEstablishedSchema = z.strictObject({
  provider: z.literal("datafluxor"),
  status: z.literal("not-established"),
  note: text.exactOptional(),
});

/**
 * A later written update from the provider that changes what the grant
 * covers. Recorded as received; nothing in it is inferred.
 */
const AmendmentSchema = z.strictObject({
  /** When the provider's update was received (ISO 8601 with offset). */
  receivedAt: z.iso.datetime({ offset: true }),
  /** Where it is recorded (e.g. "support reply, reference …"). */
  documentRef: text,
  supportReference: text.exactOptional(),
  /** Scopes this update newly covers. */
  addsScopes: z.array(z.enum(LICENSE_SCOPES)).min(1),
  /** Uses the provider confirmed, in plain language. */
  permits: z.array(text).min(1),
  conditions: z.array(text).exactOptional(),
  prohibitions: z.array(text).exactOptional(),
  /** Uses the provider permits but this configuration deliberately does not enable. */
  notAuthorizedHere: z.array(text).exactOptional(),
  unresolved: z.array(text).exactOptional(),
});
export type LicenseAmendment = z.infer<typeof AmendmentSchema>;

const GrantedSchema = z.strictObject({
  provider: z.literal("datafluxor"),
  status: z.literal("granted"),
  /** Who granted the rights (the provider, or the rights holder it names). */
  licensor: text,
  /** Where the grant is recorded (e.g. "support response, reference …"). */
  documentRef: text,
  /** Provider's ticket or case reference, when there is one. */
  supportReference: text.exactOptional(),
  /** Date the grant was recorded in this configuration. */
  recordedAt: isoDate,
  /** Date of the grant itself. Left out when the correspondence does not state it. */
  grantedAt: isoDate.exactOptional(),
  /** Left out when no expiry was stated. */
  expiresAt: isoDate.exactOptional(),
  scopes: z.array(z.enum(LICENSE_SCOPES)).min(1),
  /** Stated provenance of the provider's data. */
  dataProvenance: text,
  /** Plain-language terms, copied into every dataset's provenance. */
  licenseSummary: text,
  /** Verbatim statements from the provider. */
  quotes: z.array(text).exactOptional(),
  /** Conditions attached to the grant (e.g. key stays server-side). */
  conditions: z.array(text).exactOptional(),
  /** Uses the provider prohibits. */
  prohibitions: z.array(text).exactOptional(),
  /** Uses deliberately not authorized by this configuration. */
  notAuthorizedHere: z.array(text).exactOptional(),
  /** Questions the grant leaves open (e.g. upstream provenance). */
  unresolved: z.array(text).exactOptional(),
  /** Later provider updates, oldest first. Every added scope must also be in `scopes`. */
  amendments: z.array(AmendmentSchema).exactOptional(),
  /** The user reviewed the grant. Must be literally true. */
  confirmedByUser: z.literal(true),
  /** Test configurations: may only authorize synthetic fixture transports. */
  fixtureOnly: z.boolean().exactOptional(),
});

export const LicenseConfigSchema = z.discriminatedUnion("status", [
  NotEstablishedSchema,
  GrantedSchema,
]);
export type LicenseConfig = z.infer<typeof LicenseConfigSchema>;
export type GrantedLicense = z.infer<typeof GrantedSchema>;

/**
 * "saved-responses": responses already retrieved and stored locally, rebuilt
 * without any new request.
 */
export type TransportKind = "synthetic-fixture" | "network" | "saved-responses";

export type LicenseDecision =
  | { readonly allowed: true; readonly license: GrantedLicense }
  | { readonly allowed: false; readonly reasons: readonly string[] };

export interface LicenseCheck {
  readonly now: Date;
  readonly transportKind: TransportKind;
  /** Extra scopes this import needs (e.g. "catalogue-mirror"). */
  readonly scopes?: readonly LicenseScope[];
}

const BLOCKED_NOTE =
  "Real DataFluxor imports stay blocked until the applicable data-usage rights are established.";

/**
 * Decides whether an import may run. `config` is the parsed license file, or
 * undefined when there is none. Anything short of a complete, current grant
 * covering every needed scope is a refusal.
 */
export function evaluateLicense(config: unknown, check: LicenseCheck): LicenseDecision {
  if (config === undefined || config === null) {
    return { allowed: false, reasons: [`No license configuration found. ${BLOCKED_NOTE}`] };
  }
  const parsed = LicenseConfigSchema.safeParse(config);
  if (!parsed.success) {
    return {
      allowed: false,
      reasons: [
        `License configuration is invalid (${parsed.error.issues
          .slice(0, 3)
          .map((i) => `${i.path.map(String).join(".") || "(root)"}: ${i.message}`)
          .join("; ")}). ${BLOCKED_NOTE}`,
      ],
    };
  }
  const license = parsed.data;
  if (license.status !== "granted") {
    return { allowed: false, reasons: [`License status is "not-established". ${BLOCKED_NOTE}`] };
  }

  const reasons: string[] = [];
  const today = check.now.toISOString().slice(0, 10);
  if (license.grantedAt !== undefined && license.grantedAt > today) {
    reasons.push(`The grant starts on ${license.grantedAt}.`);
  }
  if (license.recordedAt > today)
    reasons.push(`The grant is recorded as of ${license.recordedAt}.`);
  if (license.expiresAt !== undefined && license.expiresAt < today) {
    reasons.push(`The grant expired on ${license.expiresAt}.`);
  }
  for (const a of license.amendments ?? []) {
    if (a.receivedAt.slice(0, 10) > today)
      reasons.push(`An amendment is dated in the future (${a.receivedAt}).`);
    const notListed = a.addsScopes.filter((s) => !license.scopes.includes(s));
    if (notListed.length > 0)
      reasons.push(`An amendment adds scopes not listed in "scopes": ${notListed.join(", ")}.`);
  }
  const needed = [...new Set([...REQUIRED_SCOPES, ...(check.scopes ?? [])])];
  const missing = needed.filter((s) => !license.scopes.includes(s));
  if (missing.length > 0) reasons.push(`The grant does not cover: ${missing.join(", ")}.`);
  if (license.fixtureOnly === true && check.transportKind !== "synthetic-fixture") {
    reasons.push(
      "This is a test-only (fixtureOnly) configuration; it cannot authorize real imports.",
    );
  }
  return reasons.length > 0
    ? { allowed: false, reasons: [...reasons, BLOCKED_NOTE] }
    : { allowed: true, license };
}

/** Reads the license file; any read or parse failure means "no configuration". */
export async function readLicenseConfig(
  path: string,
  readFile: (path: string) => Promise<string>,
): Promise<{ config: unknown; problem: string | null }> {
  let textContent: string;
  try {
    textContent = await readFile(path);
  } catch {
    return { config: undefined, problem: null };
  }
  try {
    return { config: JSON.parse(textContent) as unknown, problem: null };
  } catch {
    return { config: undefined, problem: "License file is not valid JSON." };
  }
}
