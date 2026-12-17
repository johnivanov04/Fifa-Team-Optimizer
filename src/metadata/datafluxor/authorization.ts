/**
 * Import authorization: the only way to obtain the token that the importer
 * and the dataset builder require. A token is issued only after the license
 * gate passes and the request budget fits; tokens built any other way are
 * rejected, because issued tokens are tracked here.
 */
import {
  evaluateLicense,
  type GrantedLicense,
  type LicenseScope,
  type TransportKind,
} from "./license.js";

export interface ImportAuthorization {
  readonly license: GrantedLicense;
  readonly transportKind: TransportKind;
  readonly issuedAt: string;
  /** Hard cap on requests for this import. */
  readonly maxRequests: number;
}

const issued = new WeakSet<ImportAuthorization>();

export interface AuthorizeInput {
  /** Parsed license file, or undefined when there is none. */
  readonly licenseConfig: unknown;
  readonly now: Date;
  readonly transportKind: TransportKind;
  /** Scopes the chosen strategy needs beyond the required ones. */
  readonly scopes?: readonly LicenseScope[];
  /** Worst-case request count of the plan to run. */
  readonly plannedRequests: number;
  /** Credits the user says remain; the plan must fit. */
  readonly remainingCredits: number;
}

export type AuthorizeResult =
  | { readonly ok: true; readonly authorization: ImportAuthorization }
  | { readonly ok: false; readonly reasons: readonly string[] };

export function authorizeImport(input: AuthorizeInput): AuthorizeResult {
  const decision = evaluateLicense(input.licenseConfig, {
    now: input.now,
    transportKind: input.transportKind,
    ...(input.scopes ? { scopes: input.scopes } : {}),
  });
  const reasons = decision.allowed ? [] : [...decision.reasons];
  if (!Number.isInteger(input.plannedRequests) || input.plannedRequests < 0) {
    reasons.push("The planned request count must be a non-negative integer.");
  } else if (input.plannedRequests > input.remainingCredits) {
    reasons.push(
      `The plan may use up to ${input.plannedRequests} requests but only ${input.remainingCredits} credits remain.`,
    );
  }
  if (!decision.allowed || reasons.length > 0) return { ok: false, reasons };

  const authorization: ImportAuthorization = Object.freeze({
    license: decision.license,
    transportKind: input.transportKind,
    issuedAt: input.now.toISOString(),
    maxRequests: input.plannedRequests,
  });
  issued.add(authorization);
  return { ok: true, authorization };
}

/** Throws unless the token was issued by authorizeImport. */
export function assertAuthorized(authorization: ImportAuthorization): void {
  if (!issued.has(authorization)) {
    throw new ImportNotAuthorizedError(
      "DataFluxor import refused: the authorization was not issued by the license gate.",
    );
  }
}

export class ImportNotAuthorizedError extends Error {
  override readonly name = "ImportNotAuthorizedError";
}
