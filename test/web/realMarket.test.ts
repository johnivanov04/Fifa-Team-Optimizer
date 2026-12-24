/**
 * The Transfers page's market choice (Phase 7B-A): the demonstration market
 * stays the default, the choice is saved with the other transfer settings,
 * sent with every request, and explained when the chosen market is missing.
 */
import { describe, expect, it } from "vitest";
import {
  DEFAULT_TRANSFER_LINEUP,
  DEFAULT_TRANSFER_SETTINGS,
  FRESHNESS_HOURS,
  MARKET_LABEL,
  MARKETS,
  PRICE_SOURCE_LABEL,
  planBlockedReason,
  readTransferSettings,
  transferRequest,
  withMarket,
  writeTransferSettings,
} from "../../web/src/lib/transfers.js";

describe("the market choice on Transfers", () => {
  it("defaults to the demonstration market and offers exactly the two markets", () => {
    expect(DEFAULT_TRANSFER_SETTINGS.market).toBe("demo");
    expect(readTransferSettings(null).transfer.market).toBe("demo");
    expect([...MARKETS]).toEqual(["demo", "real"]);
    expect(MARKET_LABEL.demo).toMatch(/demonstration/i);
    expect(MARKET_LABEL.real).toMatch(/real/i);
  });

  it("is saved with the transfer settings and falls back to the default when invalid", () => {
    const transfer = { ...DEFAULT_TRANSFER_SETTINGS, market: "real" as const };
    expect(
      readTransferSettings(writeTransferSettings(transfer, DEFAULT_TRANSFER_LINEUP)).transfer
        .market,
    ).toBe("real");
    expect(
      readTransferSettings(JSON.stringify({ transfer: { market: "both" } })).transfer.market,
    ).toBe("demo");
  });

  it("is sent with every plan and frontier request", () => {
    for (const market of MARKETS) {
      for (const task of ["plan", "frontier"] as const) {
        const req = transferRequest(
          DEFAULT_TRANSFER_LINEUP,
          { ...DEFAULT_TRANSFER_SETTINGS, market },
          { locked: [], excluded: [] },
          null,
          null,
          task,
        );
        expect("problem" in req ? null : req.market).toBe(market);
      }
    }
  });

  it("explains a missing market in terms of the market chosen", () => {
    const blocked = {
      ready: true,
      running: false,
      frontierRunning: false,
      marketAvailable: false,
      budgetValid: true,
    };
    expect(planBlockedReason({ ...blocked, market: "real" })).toMatch(/command-line tool/);
    expect(planBlockedReason({ ...blocked, market: "demo" })).toMatch(/demonstration market/);
  });

  it("names every price source the adapter records", () => {
    for (const k of ["prices-endpoint", "list-quote", "list-summary"])
      expect(PRICE_SOURCE_LABEL[k]).toBeTruthy();
  });

  it("switches to each market's freshness defaults: 15 minutes, stale excluded and per-card reads for real", () => {
    const real = withMarket(DEFAULT_TRANSFER_SETTINGS, "real");
    expect(real).toMatchObject({
      market: "real",
      maxPriceAgeHours: 0.25,
      stalePolicy: "exclude",
      quoteQuality: "per-card",
    });
    // A research override is kept until the market is switched again.
    const research = { ...real, maxPriceAgeHours: 8760, stalePolicy: "flag" as const };
    expect(withMarket(research, "demo")).toMatchObject({
      market: "demo",
      maxPriceAgeHours: 24,
      stalePolicy: "flag",
    });
    expect(withMarket(withMarket(research, "demo"), "real").maxPriceAgeHours).toBe(0.25);
    // The special-card choice is the user's and survives a market switch.
    expect(
      withMarket({ ...DEFAULT_TRANSFER_SETTINGS, specialPolicy: "exclude" }, "real").specialPolicy,
    ).toBe("exclude");
    expect(FRESHNESS_HOURS[0]).toBe(0.25);
  });

  it("saves and sends the quote and special-card policies, rejecting unknown values", () => {
    const t = {
      ...withMarket(DEFAULT_TRANSFER_SETTINGS, "real"),
      quoteQuality: "any" as const,
      specialPolicy: "exclude" as const,
    };
    const back = readTransferSettings(writeTransferSettings(t, DEFAULT_TRANSFER_LINEUP)).transfer;
    expect(back).toMatchObject({
      quoteQuality: "any",
      specialPolicy: "exclude",
      maxPriceAgeHours: 0.25,
    });
    const bad = readTransferSettings(
      JSON.stringify({
        transfer: { quoteQuality: "all", specialPolicy: "icons", maxPriceAgeHours: 0.001 },
      }),
    ).transfer;
    expect(bad).toMatchObject({
      quoteQuality: "per-card",
      specialPolicy: "assume-standard",
      maxPriceAgeHours: 24,
    });
    const req = transferRequest(
      DEFAULT_TRANSFER_LINEUP,
      t,
      { locked: [], excluded: [] },
      null,
      null,
    );
    expect("problem" in req ? null : req).toMatchObject({
      quoteQuality: "any",
      specialPolicy: "exclude",
      maxPriceAgeHours: 0.25,
      stalePolicy: "exclude",
    });
  });

  it("gives real-market settings saved before the quote policy the real market's defaults", () => {
    const old = JSON.stringify({
      version: 1,
      transfer: { market: "real", maxPriceAgeHours: 24, stalePolicy: "flag", budget: 90_000 },
    });
    expect(readTransferSettings(old).transfer).toMatchObject({
      market: "real",
      budget: 90_000,
      maxPriceAgeHours: 0.25,
      stalePolicy: "exclude",
      quoteQuality: "per-card",
    });
    // Saved after the change: the user's own research override is kept.
    const research = JSON.stringify({
      version: 1,
      transfer: {
        market: "real",
        maxPriceAgeHours: 8760,
        stalePolicy: "flag",
        quoteQuality: "any",
      },
    });
    expect(readTransferSettings(research).transfer).toMatchObject({
      maxPriceAgeHours: 8760,
      stalePolicy: "flag",
      quoteQuality: "any",
    });
    // Demonstration settings are untouched.
    const demo = JSON.stringify({ transfer: { market: "demo", maxPriceAgeHours: 6 } });
    expect(readTransferSettings(demo).transfer).toMatchObject({
      maxPriceAgeHours: 6,
      stalePolicy: "flag",
    });
  });

  it("blocks planning with an explanation when the real market has no usable prices", () => {
    const ok = {
      ready: true,
      running: false,
      frontierRunning: false,
      marketAvailable: true,
      budgetValid: true,
      market: "real" as const,
    };
    expect(planBlockedReason(ok)).toBeNull();
    expect(planBlockedReason({ ...ok, emptyReason: "No usable real-market candidate" })).toMatch(
      /No usable real-market prices/,
    );
  });
});
