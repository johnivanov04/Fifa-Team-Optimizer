/**
 * Transfers page logic (Phase 7A): the request matches the optimizer settings
 * and the server schema, and plan views label owned cards and purchases apart.
 */
import { describe, expect, it } from "vitest";
import type { TransferViewDto } from "../../src/server/api.js";
import { TransferRequestSchema } from "../../src/server/validation.js";
import { DEFAULT_SETTINGS } from "../../web/src/lib/settings.js";
import {
  DEFAULT_TRANSFER_SETTINGS,
  parseCoins,
  playerRef,
  quoteAge,
  styleBasisText,
  transferRequest,
} from "../../web/src/lib/transfers.js";

const prefs = { locked: [5], excluded: [9] };

describe("transfer requests", () => {
  it("are valid against the server schema and carry the optimizer settings and saved locks", () => {
    const r = transferRequest(DEFAULT_SETTINGS, DEFAULT_TRANSFER_SETTINGS, prefs, null, null);
    if ("problem" in r) throw new Error(r.problem);
    expect(TransferRequestSchema.safeParse(r).success).toBe(true);
    expect(r).toMatchObject({
      formationId: "4-3-3",
      profileId: DEFAULT_SETTINGS.profileId,
      scoringMode: "baseline",
      objective: "balanced",
      chemistryWeight: DEFAULT_SETTINGS.chemistryWeight,
      lockedItems: [5],
      excludedItems: [9],
      budget: 150_000,
      maxPurchases: 3,
      platform: "console",
      task: "plan",
      priceBufferPct: 0,
    });
  });

  it("ask for a plan or a separate frontier, with an optional price buffer", () => {
    const f = transferRequest(
      DEFAULT_SETTINGS,
      { ...DEFAULT_TRANSFER_SETTINGS, priceBufferPct: 10, searchMs: 180_000 },
      prefs,
      null,
      null,
      "frontier",
    );
    if ("problem" in f) throw new Error(f.problem);
    expect(f.task).toBe("frontier");
    expect(f.priceBufferPct).toBe(10);
    expect(TransferRequestSchema.safeParse(f).success).toBe(true);
    expect(TransferRequestSchema.safeParse({ ...f, priceBufferPct: 7 }).success).toBe(false);
  });

  it("describe known, unknown and hypothetical purchase styles apart", () => {
    expect(styleBasisText({ basis: "not-used", styleId: null, styleName: null })).toBeNull();
    expect(styleBasisText({ basis: "listing", styleId: 3, styleName: "Striker Kit" })).toBe(
      "Striker Kit (from the listing)",
    );
    expect(styleBasisText({ basis: "unknown", styleId: null, styleName: null })).toMatch(
      /none listed \(scored without boosts\)/,
    );
    expect(styleBasisText({ basis: "hypothetical", styleId: 3, styleName: "Striker Kit" })).toMatch(
      /hypothetical; consumable not in the budget/,
    );
  });

  it("send no chemistry weight and the style policy only with the chemistry-adjusted objective", () => {
    const adj = transferRequest(
      { ...DEFAULT_SETTINGS, objective: "chemistry-adjusted", stylePolicy: "optimize" },
      DEFAULT_TRANSFER_SETTINGS,
      prefs,
      null,
      null,
    );
    if ("problem" in adj) throw new Error(adj.problem);
    expect([adj.chemistryWeight, adj.stylePolicy]).toEqual([0, "optimize"]);
    const plain = transferRequest(
      { ...DEFAULT_SETTINGS, stylePolicy: "optimize" },
      DEFAULT_TRANSFER_SETTINGS,
      prefs,
      null,
      null,
    );
    if ("problem" in plain) throw new Error(plain.problem);
    expect(plain.stylePolicy).toBe("equipped");
  });

  it("need exactly one formation", () => {
    const r = transferRequest(
      { ...DEFAULT_SETTINGS, formationIds: ["4-3-3", "4-4-2"] },
      DEFAULT_TRANSFER_SETTINGS,
      prefs,
      null,
      null,
    );
    expect("problem" in r).toBe(true);
  });
});

describe("display helpers", () => {
  it("parse coin amounts and never read bad text as zero", () => {
    expect(parseCoins("150,000")).toBe(150_000);
    expect(parseCoins("150k")).toBe(150_000);
    expect(parseCoins("1.5m")).toBe(1_500_000);
    expect(parseCoins("0")).toBe(0);
    for (const bad of ["", "-5", "abc", "1.5", "12kk"]) expect(parseCoins(bad)).toBeNull();
  });

  it("describe quote ages", () => {
    expect(quoteAge(0.4)).toBe("under 1 h old");
    expect(quoteAge(30)).toBe("30 h old");
    expect(quoteAge(72)).toBe("3 days old");
  });

  it("tell owned cards and purchases apart", () => {
    const view = {
      cards: {
        "7": {
          itemId: 7,
          ref: "ab12",
          name: null,
          shortName: null,
          rating: 85,
          preferred: "ST",
        },
      },
      candidates: {
        "-1": {
          key: -1,
          name: "Demo Player 1",
          shortName: "Demo 1",
          versionName: "Demo",
          rating: 88,
          preferred: "CB",
        },
      },
    } as unknown as TransferViewDto;
    expect(playerRef(view, 7)).toMatchObject({ name: "Card ab12", purchase: null });
    expect(playerRef(view, -1)).toMatchObject({ name: "Demo 1", owned: null });
    expect(playerRef(view, -1).purchase?.name).toBe("Demo Player 1");
  });
});
