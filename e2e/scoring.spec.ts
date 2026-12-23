/**
 * Scoring modes in the browser: one selector drives My Club scores and the
 * optimizer; player details explain the score with its evidence; the
 * comparison runs every mode and shows a 3×3 cross-evaluation matrix.
 * Synthetic club and metadata only.
 */
import { expect, test, type Page } from "@playwright/test";
import { guard, importClub, SMALL_CLUB, advanced, experimental } from "./helpers.js";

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

test("scoring modes change club scores and explanations, never silently", async ({
  page,
  baseURL,
}) => {
  const problems = guard(page, baseURL ?? "");
  await ensureClub(page);
  const mode = page.getByLabel("Scoring mode");
  await expect(mode).toHaveValue("baseline");

  // Baseline: the explanation is face attributes only.
  await page.locator(".pcard").first().click();
  let dialog = page.getByRole("dialog");
  const breakdown = dialog.getByLabel(/Score breakdown at/);
  await expect(breakdown.getByText("Face-stat score only")).toBeVisible();
  await expect(breakdown.getByText("Detailed attribute adjustment")).toHaveCount(0);
  await page.keyboard.press("Escape");

  // Enhanced conservative: detailed adjustment, consistency-checked, no PlayStyle points.
  await mode.selectOption("enhanced-conservative");
  await expect(page.getByText(/Adds the detailed-attribute mix/)).toBeVisible();
  await page.locator(".pcard").first().click();
  dialog = page.getByRole("dialog");
  const cons = dialog.getByLabel(/Score breakdown at/);
  await expect(cons.getByText("Enhanced conservative")).toBeVisible();
  await expect(cons.getByText("Baseline positional score")).toBeVisible();
  await expect(cons.getByText("Detailed attribute adjustment")).toBeVisible();
  await expect(cons.getByText("PlayStyle contributions")).toBeVisible();
  await expect(cons.getByText("Final positional score")).toBeVisible();
  await expect(cons.locator(".chip-inferred")).toHaveCount(0);
  await cons.getByText("Evidence and missing data").click();
  await expect(cons.getByText(/Roles never add points/)).toBeVisible();
  await page.keyboard.press("Escape");

  // Enhanced experimental: inferred PlayStyle points are labelled as inferred.
  await mode.selectOption("enhanced-experimental");
  await expect(page.getByText(/INFERRED code mappings/)).toBeVisible();
  await page.locator(".pcard").first().click();
  dialog = page.getByRole("dialog");
  const exp = dialog.getByLabel(/Score breakdown at/);
  await expect(exp.getByText("Includes inferred PlayStyles")).toBeVisible();
  await expect(exp.locator(".chip-inferred").first()).toContainText("inferred");
  await page.keyboard.press("Escape");

  // The optimizer shares the same selection; put it back to the default.
  await page.goto("/#/optimizer");
  const optMode = page.getByLabel("Scoring mode");
  await expect(optMode).toHaveValue("enhanced-experimental");
  await optMode.selectOption("baseline");
  expect(problems).toEqual([]);
});

test("compares the three modes with a cross-evaluation matrix", async ({ page, baseURL }) => {
  const problems = guard(page, baseURL ?? "");
  await ensureClub(page);
  await page.goto("/#/optimizer");
  await page.getByRole("radio", { name: "Scoring modes" }).click();
  await page.getByRole("button", { name: /Run comparison \(3 searches\)/ }).click();
  const matrix = page.getByRole("region", { name: "Cross-evaluation of scoring modes" });
  await expect(matrix).toBeVisible({ timeout: 60_000 });
  await expect(matrix.getByText("Compare down a column, not across")).toBeVisible();
  await expect(
    matrix.getByText(/Raw objective values from different scoring modes are not/),
  ).toBeVisible();
  const table = matrix.locator("table.cross-matrix");
  await expect(table).toBeVisible({ timeout: 30_000 });
  await expect(table.locator("tbody tr")).toHaveCount(3);
  await expect(table.getByRole("columnheader", { name: /^Scored as / })).toHaveCount(3);
  // Every column has a best XI (ties possible), and no cell failed.
  expect(await table.getByText("best", { exact: true }).count()).toBeGreaterThanOrEqual(3);
  await expect(table.getByText("unavailable")).toHaveCount(0);
  await expect(matrix.getByText(/relies on inferred PlayStyle mappings/)).toBeVisible();
  expect(problems).toEqual([]);
});

test("the experimental chemistry-adjusted objective is labelled and explained", async ({
  page,
  baseURL,
}) => {
  const problems = guard(page, baseURL ?? "");
  await ensureClub(page);

  // Player details: the equipped style and the score at each chemistry level.
  await page.locator(".pcard").first().click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Chemistry style")).toBeVisible();
  await expect(dialog.getByRole("table", { name: "Score by individual chemistry" })).toBeVisible();
  await expect(dialog.getByText(/not verified in-game/).first()).toBeVisible();
  await page.keyboard.press("Escape");

  await page.goto("/#/optimizer");
  await expect(page.getByLabel("Scoring mode")).toHaveValue("baseline");
  await experimental(page);
  await page.getByRole("radio", { name: "Chem-adjusted" }).click();
  await expect(page.getByRole("note").getByText(/not verified in-game/)).toBeVisible();
  // The goal selector shows the experimental goal and is locked while it is on.
  await expect(page.getByRole("combobox", { name: /^Goal/ })).toBeDisabled();
  await advanced(page);
  await expect(page.getByLabel(/Chemistry weight/)).toBeDisabled();
  await page.getByRole("radio", { name: /Thorough/ }).click();
  await page.getByRole("button", { name: "Generate XI" }).click();
  await expect(page.getByText("Optimization finished.")).toBeVisible({ timeout: 45_000 });
  await expect(
    page.getByLabel("Scoring used").getByText("Chemistry-adjusted (experimental)"),
  ).toBeVisible();

  // The slot explanation shows unadjusted → style → chemistry → boost → adjusted.
  await page.locator(".pitch .mini").first().click();
  const slot = page.getByRole("dialog");
  const b = slot.getByLabel(/Score breakdown at/);
  await expect(b.getByText("Unadjusted positional score")).toBeVisible();
  await expect(b.getByText("Equipped chemistry style")).toBeVisible();
  await expect(b.getByText("Individual chemistry")).toBeVisible();
  await expect(b.getByText("Chemistry-style adjustment")).toBeVisible();
  await expect(b.getByText("Final adjusted positional score")).toBeVisible();
  await page.keyboard.press("Escape");

  // Leave the default objective for the other tests.
  await page.getByRole("radio", { name: "Standard goal" }).click();
  expect(problems).toEqual([]);
});

test("chemistry-style recommendations and the optimized-styles policy are labelled", async ({
  page,
  baseURL,
}) => {
  const problems = guard(page, baseURL ?? "");
  await ensureClub(page);

  // Player details: compatible styles for a position and chemistry level.
  await page.locator(".pcard").first().click();
  const dialog = page.getByRole("dialog");
  const recs = dialog.getByRole("region", { name: "Chemistry-style recommendation" });
  await expect(recs.getByText("Recommended chemistry style")).toBeVisible();
  await expect(recs.getByRole("table", { name: /compatible styles/ })).toBeVisible();
  await dialog.getByLabel("Style chemistry level").selectOption("0");
  await expect(recs.getByText("No change recommended.")).toBeVisible();
  await page.keyboard.press("Escape");

  await page.goto("/#/optimizer");
  await experimental(page);
  await page.getByRole("radio", { name: "Chem-adjusted" }).click();
  await expect(page.getByRole("radio", { name: "Use equipped styles" })).toBeChecked();
  await page.getByRole("radio", { name: "Optimize styles" }).click();
  await expect(page.getByRole("note").getByText(/no prices or inventory/)).toBeVisible();
  await advanced(page);
  await page.getByRole("radio", { name: /Thorough/ }).click();
  await page.getByRole("button", { name: "Generate XI" }).click();
  await expect(page.getByText("Optimization finished.")).toBeVisible({ timeout: 45_000 });
  await expect(
    page.getByLabel("Scoring used").getByText("Optimized styles (hypothetical)"),
  ).toBeVisible();

  // Squad summary: equipped and recommended style for every starter.
  const summary = page.getByRole("group", { name: "Chemistry styles" });
  await expect(summary.getByLabel("Style summary")).toBeVisible();
  await expect(
    summary.getByRole("table", { name: "Equipped and recommended chemistry styles" }),
  ).toBeVisible();

  // Slot explanation: the top compatible styles for that slot and chemistry.
  await page.locator(".pitch .mini").first().click();
  const slot = page.getByRole("dialog");
  await expect(slot.getByRole("region", { name: "Chemistry-style recommendation" })).toBeVisible();
  await page.keyboard.press("Escape");

  // Chemistry versus quality: both policies at every minimum chemistry.
  await page.getByRole("radio", { name: "Chemistry vs quality" }).click();
  await page.getByRole("button", { name: /Run comparison \(14 searches\)/ }).click();
  const frontier = page.getByRole("region", { name: "Chemistry versus quality" });
  await expect(frontier.getByRole("table")).toHaveCount(2);
  await expect(page.getByText("Comparing…")).toBeHidden({ timeout: 120_000 });
  await expect(frontier.getByText(/optimal|no lineup reaches it/).first()).toBeVisible();

  // Leave the defaults for the other tests.
  await page.getByRole("radio", { name: "Use equipped styles" }).click();
  await page.getByRole("radio", { name: "Standard goal" }).click();
  expect(problems).toEqual([]);
});
