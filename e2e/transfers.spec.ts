/**
 * Transfers in the browser (Phase 7A, 7A-B): the demonstration market is
 * labelled as such, a plan shows purchases, prices, the current and upgraded
 * XI, its proof status and uncertainty without waiting for any frontier;
 * the frontier is a separate, cancellable job; saving a plan leaves the club
 * unchanged.
 * Synthetic club and synthetic demonstration market only.
 */
import { expect, test, type Page } from "@playwright/test";
import { guard, importClub, SMALL_CLUB, expand } from "./helpers.js";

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

test("a transfer plan from the demonstration market is labelled and hypothetical", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(180_000);
  const problems = guard(page, baseURL ?? "");
  await ensureClub(page);
  const cardsBefore = await page.locator(".pcard").count();

  await page.getByRole("link", { name: "Transfers" }).first().click();
  await expect(page.getByRole("heading", { name: "Transfers", level: 1 })).toBeVisible();

  const generate = page.getByRole("button", { name: /demonstration market/ });
  await generate.click();
  const banner = page.getByRole("note", { name: "Demonstration data" });
  await expect(banner).toBeVisible();
  await expect(banner).toContainText("fictional players with generated prices");

  await page.getByLabel("Coins available").fill("200k");
  await page.getByLabel("Price safety buffer").selectOption("10");
  await expand(page, "Lineup and search settings");
  await page.getByLabel("Search time (whole plan)").selectOption("60000");
  await page.getByRole("button", { name: "Find purchase plan" }).click();

  await expect(page.getByRole("heading", { name: "Purchase plan" })).toBeVisible({
    timeout: 150_000,
  });
  // The status depends on how much search time each solve gets on this machine; either
  // label is honest, and the plan is independently verified either way.
  await expect(
    page.getByText(/^(Proven optimal within the supplied candidates|Feasible, not proven optimal)/),
  ).toBeVisible();
  await expand(page, "Assumptions and data quality");
  await expand(page, "Search details");
  await expand(page, "Price sensitivity");
  await expect(page.getByText(/Independent checks: all \d+ passed/)).toBeVisible();
  await expect(page.getByLabel("Proof status")).toContainText(/Objective (not )?proven best/);
  await expect(page.getByText(/Safety buffer 10%/)).toBeVisible();
  await expect(page.getByRole("table", { name: /Current XI → upgraded XI/ })).toBeVisible();
  // No frontier was computed for the plan.
  await expect(page.getByRole("table", { name: /Best plan at each budget/ })).toHaveCount(0);
  await expect(page.getByText(/Search stages and timing/)).toBeVisible();
  await expect(page.getByRole("table", { name: /costs more than quoted/ })).toBeVisible();
  await expect(page.getByText(/not the whole transfer market/)).toBeVisible();
  await expect(page.getByText(/nothing is sold/).first()).toBeVisible();
  const purchases = page.getByRole("table", { name: /Suggested purchases/ });
  if ((await purchases.count()) > 0) {
    await expect(purchases.getByText("demo").first()).toBeVisible();
  }

  // The frontier is its own job (cancellable; on this small club it may finish first).
  await page.getByRole("button", { name: "Compute budget frontier" }).click();
  await page
    .getByRole("group", { name: "Search progress" })
    .getByRole("button", { name: "Cancel" })
    .click({ timeout: 3_000 })
    .catch(() => undefined);
  const frontierTable = page.getByRole("table", { name: /Best plan at each budget/ });
  await expect(frontierTable).toBeVisible({ timeout: 200_000 });
  await expect(frontierTable.locator("tbody tr")).toHaveCount(9);
  await expect(page.getByRole("columnheader", { name: /Marginal gain/ })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: /Average gain/ })).toBeVisible();

  await page.getByLabel("Name", { exact: true }).fill("E2E plan");
  await page.getByRole("button", { name: "Save plan" }).click();
  await expand(page, /Saved transfer plans/);
  await expect(page.getByRole("button", { name: "E2E plan", exact: true })).toBeVisible();

  // The club is unchanged.
  await page.getByRole("link", { name: "My Club" }).first().click();
  await expect(page.locator(".pcard").first()).toBeVisible();
  expect(await page.locator(".pcard").count()).toBe(cardsBefore);

  // Clean up the saved plan.
  await page.getByRole("link", { name: "Transfers" }).first().click();
  await expand(page, /Saved transfer plans/);
  await page.getByRole("button", { name: "Delete E2E plan" }).click();
  await expect(page.getByRole("button", { name: "E2E plan", exact: true })).toHaveCount(0);
  expect(problems).toEqual([]);
});
