import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  assertAuthorized,
  authorizeImport,
  ImportNotAuthorizedError,
  type ImportAuthorization,
} from "../src/metadata/datafluxor/authorization.js";
import { buildDataFluxorDataset } from "../src/metadata/datafluxor/dataset.js";
import {
  DEFAULT_LICENSE_PATH,
  evaluateLicense,
  readLicenseConfig,
} from "../src/metadata/datafluxor/license.js";
import { dfCard, fixtureLicense } from "./fixtures/datafluxor.js";

const NOW = new Date("2026-12-15T12:00:00Z");
const fixture = { now: NOW, transportKind: "synthetic-fixture" as const };
const network = { now: NOW, transportKind: "network" as const };
const realGrant = (o: Record<string, unknown> = {}) => fixtureLicense({ fixtureOnly: false, ...o });

function reasons(d: ReturnType<typeof evaluateLicense>): string {
  return d.allowed ? "" : d.reasons.join(" | ");
}

describe("license gate fails closed", () => {
  it("blocks when there is no configuration", () => {
    const d = evaluateLicense(undefined, network);
    expect(d.allowed).toBe(false);
    expect(reasons(d)).toMatch(/No license configuration/);
  });

  it("blocks a 'not-established' configuration", () => {
    const d = evaluateLicense({ provider: "datafluxor", status: "not-established" }, network);
    expect(d.allowed).toBe(false);
    expect(reasons(d)).toMatch(/not-established/);
  });

  it.each([
    ["missing user confirmation", { confirmedByUser: undefined }],
    ["user confirmation false", { confirmedByUser: false }],
    ["no document reference", { documentRef: "" }],
    ["no data provenance", { dataProvenance: undefined }],
    ["unknown scope", { scopes: ["api-access", "everything"] }],
    ["unknown key", { override: true }],
    ["wrong provider", { provider: "other" }],
  ])("blocks an invalid grant (%s)", (_label, patch) => {
    const d = evaluateLicense(realGrant(patch), network);
    expect(d.allowed).toBe(false);
    expect(reasons(d)).toMatch(/invalid/);
  });

  it("blocks a grant missing a required scope", () => {
    const d = evaluateLicense(realGrant({ scopes: ["api-access", "derived-metrics"] }), network);
    expect(reasons(d)).toMatch(/does not cover: local-storage/);
  });

  it("requires the catalogue-mirror scope for bulk retrieval", () => {
    expect(evaluateLicense(realGrant(), { ...network, scopes: ["catalogue-mirror"] }).allowed).toBe(
      false,
    );
    const withScope = realGrant({
      scopes: ["api-access", "local-storage", "derived-metrics", "catalogue-mirror"],
    });
    expect(evaluateLicense(withScope, { ...network, scopes: ["catalogue-mirror"] }).allowed).toBe(
      true,
    );
  });

  it("blocks expired and not-yet-started grants", () => {
    expect(reasons(evaluateLicense(realGrant({ expiresAt: "2026-12-14" }), network))).toMatch(
      /expired/,
    );
    expect(reasons(evaluateLicense(realGrant({ grantedAt: "2027-01-01" }), network))).toMatch(
      /starts on/,
    );
    expect(evaluateLicense(realGrant({ expiresAt: "2026-12-15" }), network).allowed).toBe(true);
  });

  it("never lets a test-only grant authorize a network import", () => {
    expect(evaluateLicense(fixtureLicense(), fixture).allowed).toBe(true);
    const d = evaluateLicense(fixtureLicense(), network);
    expect(d.allowed).toBe(false);
    expect(reasons(d)).toMatch(/test-only/);
  });

  it("reads a missing license file as 'no configuration' and reports bad JSON", async () => {
    const missing = await readLicenseConfig("x.json", () => Promise.reject(new Error("ENOENT")));
    expect(missing).toEqual({ config: undefined, problem: null });
    const bad = await readLicenseConfig("x.json", () => Promise.resolve("{not json"));
    expect(bad.config).toBeUndefined();
    expect(bad.problem).toMatch(/not valid JSON/);
  });

  it("keeps the default license file under the git-ignored data/ folder", () => {
    expect(DEFAULT_LICENSE_PATH.startsWith("data/")).toBe(true);
    const root = join(import.meta.dirname, "..");
    expect(() =>
      execFileSync("git", ["check-ignore", "-q", "--no-index", DEFAULT_LICENSE_PATH], {
        cwd: root,
        stdio: "ignore",
      }),
    ).not.toThrow();
  });
});

describe("a grant recorded from provider correspondence", () => {
  /** Same shape as a real configuration: no grant date or expiry was stated. */
  const correspondence = () => {
    const doc = realGrant({
      supportReference: "SYN-0001",
      recordedAt: "2026-12-15",
      quotes: ["Synthetic quoted permission."],
      conditions: ["The API key must remain server-side."],
      prohibitions: ["Reselling raw data."],
      notAuthorizedHere: ["Bulk catalogue downloads.", "Artwork."],
      unresolved: ["Upstream collection methods are not independently verified."],
    });
    delete doc["grantedAt"];
    return doc;
  };

  it("authorizes club-scoped network imports and saved-response rebuilds without a grant date", () => {
    expect(evaluateLicense(correspondence(), network).allowed).toBe(true);
    expect(
      evaluateLicense(correspondence(), { now: NOW, transportKind: "saved-responses" }).allowed,
    ).toBe(true);
  });

  it("does not authorize bulk catalogue retrieval", () => {
    const d = evaluateLicense(correspondence(), { ...network, scopes: ["catalogue-mirror"] });
    expect(reasons(d)).toMatch(/catalogue-mirror/);
  });

  it("requires a recorded date that is not in the future, and confirmation by the user", () => {
    expect(evaluateLicense({ ...correspondence(), recordedAt: undefined }, network).allowed).toBe(
      false,
    );
    expect(
      reasons(evaluateLicense({ ...correspondence(), recordedAt: "2026-12-16" }, network)),
    ).toMatch(/recorded as of 2026-12-16/);
    expect(evaluateLicense({ ...correspondence(), confirmedByUser: false }, network).allowed).toBe(
      false,
    );
  });

  it("rejects unknown fields rather than silently accepting invented permissions", () => {
    expect(evaluateLicense({ ...correspondence(), artworkAllowed: true }, network).allowed).toBe(
      false,
    );
  });
});

describe("import authorization", () => {
  const base = {
    licenseConfig: fixtureLicense(),
    now: NOW,
    transportKind: "synthetic-fixture" as const,
    plannedRequests: 5,
    remainingCredits: 990,
  };

  it("issues a token only when the license passes and the plan fits the budget", () => {
    const r = authorizeImport(base);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.authorization.maxRequests).toBe(5);
      expect(() => {
        assertAuthorized(r.authorization);
      }).not.toThrow();
    }
  });

  it("refuses without a license, and for a network transport under a test grant", () => {
    expect(authorizeImport({ ...base, licenseConfig: undefined }).ok).toBe(false);
    expect(authorizeImport({ ...base, transportKind: "network" }).ok).toBe(false);
  });

  it("refuses a plan that exceeds the remaining credits", () => {
    const r = authorizeImport({ ...base, plannedRequests: 991 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reasons.join(" ")).toMatch(/991 requests but only 990/);
  });

  it("rejects a forged token everywhere it is required", () => {
    const forged: ImportAuthorization = {
      license: fixtureLicense() as never,
      transportKind: "synthetic-fixture",
      issuedAt: NOW.toISOString(),
      maxRequests: 100,
    };
    expect(() => {
      assertAuthorized(forged);
    }).toThrow(ImportNotAuthorizedError);
    expect(() =>
      buildDataFluxorDataset([dfCard(1)], { authorization: forged, retrievedAt: NOW }),
    ).toThrow(ImportNotAuthorizedError);
  });
});
