/// <reference lib="dom" />
/**
 * Phase 6C-B in the browser: renamed navigation with the old routes still
 * working, scroll reset between pages (not when a panel closes), Transfers
 * settings independent of the Squad Builder, manager choice by name, the
 * Overview keeping to standard results, experimental options grouped, and
 * saved transfer plans on the Saved page.
 * Synthetic club and synthetic demonstration market only.
 */
import { expect, test, type Page } from "@playwright/test";
import { NAMED_LEAGUE } from "./globalSetup.js";
import { advanced, expand, experimental, guard, importClub, SMALL_CLUB } from "./helpers.js";

test.describe.configure({ mode: "serial" });

async function ensureClub(page: Page): Promise<void> {
  await page.goto("/#/club");
  const visible = await page
    .locator(".pcard")
    .first()
    .isVisible()
    .catch(() => false);
  if (!visible) await importClub(page, SMALL_CLUB, 60);
  await expect(page.locator(".pcard").first()).toBeVisible();
}

async function quickXi(page: Page): Promise<void> {
  await advanced(page);
  await page.getByRole("radio", { name: /Quick/ }).click();
  await page.getByRole("button", { name: "Generate XI" }).click();
  await expect(page.getByText("Optimization finished.")).toBeVisible({ timeout: 60_000 });
}

/** The Transfers settings as saved in the local preferences file. */
async function storedTransferSettings(page: Page): Promise<string> {
  const r = await page.request.get("/api/preferences");
  return ((await r.json()) as { transferSettings: string | null }).transferSettings ?? "";
}

/** Puts the Squad Builder back to the application defaults for later tests. */
async function resetSquadBuilder(page: Page): Promise<void> {
  await page.goto("/#/optimizer");
  await page.getByRole("button", { name: "Reset" }).click();
  await expect(page.getByRole("combobox", { name: /^Goal/ })).toHaveValue("balanced");
}

test("renamed navigation keeps the old routes and resets scroll between pages", async ({
  page,
  baseURL,
}) => {
  const problems = guard(page, baseURL ?? "");
  await ensureClub(page);
  const nav = page.getByRole("navigation").first();
  for (const name of ["Overview", "My Club", "Squad Builder", "Transfers", "Saved"])
    await expect(nav.getByRole("link", { name, exact: true })).toBeVisible();
  await expect(nav.getByText("Lineup Optimizer")).toHaveCount(0);
  await expect(nav.getByText("Saved Squads")).toHaveCount(0);

  // Existing routes are unchanged; readable aliases lead to the same pages.
  for (const [hash, heading] of [
    ["optimizer", "Squad Builder"],
    ["squad-builder", "Squad Builder"],
    ["squads", "Saved"],
    ["saved", "Saved"],
    ["my-club", "My Club"],
  ] as const) {
    await page.goto(`/#/${hash}`);
    await expect(page.getByRole("heading", { level: 1, name: heading, exact: true })).toBeVisible();
  }

  // Moving to another page starts at the top.
  await page.goto("/#/club");
  await expect(page.locator(".pcard").nth(20)).toBeVisible();
  await page.evaluate(() => {
    window.scrollTo(0, 900);
  });
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(400);
  await page.getByRole("link", { name: "Squad Builder" }).first().click();
  await expect(page.getByRole("heading", { level: 1, name: "Squad Builder" })).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);

  // Closing a player panel keeps the place in the list.
  await page.getByRole("link", { name: "My Club" }).first().click();
  const card = page.locator(".pcard").nth(45);
  await card.scrollIntoViewIfNeeded();
  const before = await page.evaluate(() => window.scrollY);
  expect(before).toBeGreaterThan(100);
  await card.click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(Math.abs((await page.evaluate(() => window.scrollY)) - before)).toBeLessThan(4);
  expect(problems).toEqual([]);
});

test("Transfers keeps its own settings and copies the Squad Builder only on request", async ({
  page,
  baseURL,
}) => {
  const problems = guard(page, baseURL ?? "");
  await ensureClub(page);
  // Transfers starts from the defaults; its own changes persist across a reload.
  await page.goto("/#/transfers");
  const line = page.getByLabel("Lineup settings");
  await expect(line).toContainText("Balanced style");
  await expect(line).toContainText("minimum chemistry 0");
  await page.getByLabel("Maximum purchases").selectOption("2");
  await page.getByLabel("Price safety buffer").selectOption("10");
  await expect.poll(() => storedTransferSettings(page)).toContain('"maxPurchases":2');
  await page.reload();
  await expect(page.getByLabel("Maximum purchases")).toHaveValue("2");
  await expect(page.getByLabel("Price safety buffer")).toHaveValue("10");

  // Squad Builder changes do not reach Transfers by themselves.
  await page.getByRole("link", { name: "Squad Builder" }).first().click();
  await page.getByLabel("Playing style").selectOption("counter");
  await page.getByLabel("Minimum team chemistry").fill("12");
  await page.getByRole("link", { name: "Transfers" }).first().click();
  await expect(line).toContainText("Balanced style");
  await expect(page.getByLabel("Minimum team chemistry")).toHaveValue("0");

  // Copying is explicit.
  await page.getByRole("button", { name: "Use my Squad Builder settings" }).click();
  await expect(line).toContainText("Fast attacking / counterattacking style");
  await expect(line).toContainText("minimum chemistry 12");
  await expect(page.getByLabel("Maximum purchases")).toHaveValue("2");

  // Changing Transfers does not change the Squad Builder.
  await page.getByLabel("Minimum team chemistry").fill("20");
  await page.getByRole("link", { name: "Squad Builder" }).first().click();
  await expect(page.getByLabel("Minimum team chemistry")).toHaveValue("12");
  await expect(page.getByLabel("Playing style")).toHaveValue("counter");

  // Inline budget validation explains the problem and blocks the search.
  await page.getByRole("link", { name: "Transfers" }).first().click();
  const coins = page.getByLabel("Coins available");
  await coins.fill("-5");
  await expect(coins).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByText("The budget cannot be negative.")).toBeVisible();
  await coins.fill("150k");
  await expect(coins).not.toHaveAttribute("aria-invalid", "true");

  // The settings live in the local preferences file, not in browser storage.
  await expect.poll(() => storedTransferSettings(page)).toContain('"minChemistry":20');
  expect(await page.evaluate(() => window.localStorage.length)).toBe(0);
  const prefs = (await (await page.request.get("/api/preferences")).json()) as object;
  await page.request.put("/api/preferences", {
    data: { ...prefs, transferSettings: null },
    headers: { "x-fc27-client": "web" },
  });
  await resetSquadBuilder(page);
  expect(problems).toEqual([]);
});

test("managers are chosen by name and keep the exact ID", async ({ page, baseURL }) => {
  const problems = guard(page, baseURL ?? "");
  await ensureClub(page);
  await page.goto("/#/optimizer");
  const league = page.getByRole("combobox", { name: "League" });
  await league.fill("synthetic premier");
  await expect(league).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByText(/Pick a league from the list/)).toBeVisible();
  await league.fill(NAMED_LEAGUE.toLowerCase());
  await expect(league).not.toHaveAttribute("aria-invalid", "true");
  await advanced(page);
  const leagueId = page.getByLabel("League ID");
  await expect(leagueId).toHaveValue(/^\d+$/);

  // An ID with no known name stays usable from Advanced and is shown as an ID.
  await leagueId.fill("987654");
  await expect(league).toHaveValue("");
  await expect(league).toHaveAttribute("placeholder", "ID 987654 (set in Advanced)");
  await leagueId.fill("");
  await expect(league).toHaveAttribute("placeholder", "Any");
  expect(problems).toEqual([]);
});

test("experimental options are grouped and the Overview keeps the standard XI", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(150_000);
  const problems = guard(page, baseURL ?? "");
  await ensureClub(page);
  await resetSquadBuilder(page);

  // Experimental options start closed while the defaults are in use.
  const exp = page.locator("summary").filter({ hasText: "Experimental options" });
  await expect(exp).toBeVisible();
  await expect(page.getByLabel("Scoring mode")).toBeHidden();
  await quickXi(page);
  const standardChem = await page
    .locator(".stat", { hasText: "Chemistry" })
    .first()
    .locator(".stat-value")
    .innerText();

  // An experimental search afterwards.
  await experimental(page);
  await page.getByLabel("Scoring mode").selectOption("enhanced-experimental");
  await quickXi(page);
  await expect(page.getByLabel("Scoring used").getByText(/Enhanced experimental/)).toBeVisible();
  await page.getByRole("link", { name: "Overview" }).first().click();
  const xi = page.getByRole("region", { name: "Latest standard XI" });
  await expect(xi.locator(".pitch .mini")).toHaveCount(11);
  const chem = /\d+/.exec(standardChem)?.[0] ?? "?";
  await expect(xi).toContainText(new RegExp(`${chem}\\s*/\\s*33`));
  await expect(xi.getByText(/A newer experimental search \(Enhanced experimental/)).toBeVisible();
  // Inventory coverage as a progress bar (the synthetic club is complete).
  const coverage = page.getByRole("progressbar", { name: "Club cards imported" });
  await expect(coverage).toHaveAttribute("aria-valuenow", "60");
  await expect(coverage).toHaveAttribute("aria-valuemax", "60");

  // Returning to the Squad Builder keeps the experimental section open while it is in use.
  await page.getByRole("link", { name: "Squad Builder" }).first().click();
  await expect(page.getByLabel("Scoring mode")).toBeVisible();
  await expect(page.getByLabel("Scoring mode")).toHaveValue("enhanced-experimental");

  // Back to the defaults for later tests.
  await page.getByLabel("Scoring mode").selectOption("baseline");
  await resetSquadBuilder(page);
  expect(problems).toEqual([]);
});

test("the Saved page lists transfer plans and opens them on Transfers", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(180_000);
  const problems = guard(page, baseURL ?? "");
  await ensureClub(page);
  page.on("dialog", (d) => void d.accept());

  await page.goto("/#/transfers");
  await page.getByRole("button", { name: /demonstration market/ }).click();
  await expect(page.getByRole("note", { name: "Demonstration data" })).toBeVisible();
  await page.getByLabel("Coins available").fill("150,000");
  await expand(page, "Lineup and search settings");
  await page.getByLabel("Search time (whole plan)").selectOption("10000");
  await page.getByRole("button", { name: "Find purchase plan" }).click();
  await expect(page.getByRole("heading", { name: "Purchase plan" })).toBeVisible({
    timeout: 150_000,
  });
  await expect(page.getByLabel("Plan summary")).toContainText("Total cost");
  await page.getByLabel("Name", { exact: true }).fill("UI saved plan");
  await page.getByRole("button", { name: "Save plan" }).click();

  await page.getByRole("link", { name: "Saved", exact: true }).first().click();
  const plans = page.getByRole("list", { name: "Saved transfer plans" });
  await expect(plans.getByText("Hypothetical").first()).toBeVisible();
  await plans.getByRole("button", { name: /^UI saved plan / }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Transfers" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Purchase plan" })).toBeVisible();

  await page.getByRole("link", { name: "Saved", exact: true }).first().click();
  await plans.getByRole("button", { name: "Delete transfer plan UI saved plan" }).click();
  await expect(plans.getByRole("button", { name: /^UI saved plan / })).toHaveCount(0);
  expect(problems).toEqual([]);
});
