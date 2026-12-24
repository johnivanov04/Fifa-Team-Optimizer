/// <reference lib="dom" />
/**
 * Phase 7B-A in the browser: the Transfers page offers an explicit choice
 * between the demonstration market and an imported real market. Without an
 * imported market the page says how one is imported (the command-line tool)
 * and blocks the search; the website itself never contacts the provider, so
 * every request stays on the local server. Synthetic club only.
 */
import { expect, test } from "@playwright/test";
import { guard, importClub, SMALL_CLUB } from "./helpers.js";

test("Transfers chooses the market explicitly and explains a missing real market", async ({
  page,
  baseURL,
}) => {
  const problems = guard(page, baseURL ?? "");
  const external: string[] = [];
  page.on("request", (r) => {
    if (!r.url().startsWith(baseURL ?? "")) external.push(r.url());
  });
  await page.goto("/#/club");
  const visible = await page
    .locator(".pcard")
    .first()
    .isVisible()
    .catch(() => false);
  if (!visible) await importClub(page, SMALL_CLUB, 60);

  await page.goto("/#/transfers");
  const choice = page.getByLabel("Market data");
  await expect(choice).toHaveValue("demo");

  await choice.selectOption("real");
  await expect(page.getByText(/never contacts the provider/).first()).toBeVisible();
  await expect(page.getByText(/command-line tool/).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Generate demonstration market" })).toHaveCount(0);
  const plan = page.getByRole("button", { name: "Find purchase plan" });
  await expect(plan).toHaveAttribute("aria-disabled", "true");
  await expect(
    page.getByRole("status").filter({ hasText: "No imported real market yet" }),
  ).toBeVisible();

  // The choice is saved with the other transfer settings and survives a reload.
  await expect
    .poll(async () => {
      const r = await page.request.get("/api/preferences");
      return ((await r.json()) as { transferSettings: string | null }).transferSettings ?? "";
    })
    .toContain('"market":"real"');
  await page.reload();
  await expect(page.getByLabel("Market data")).toHaveValue("real");

  // Back to the default for later tests.
  await page.getByLabel("Market data").selectOption("demo");
  await expect(page.getByLabel("Market data")).toHaveValue("demo");
  const prefs = (await (await page.request.get("/api/preferences")).json()) as object;
  await page.request.put("/api/preferences", {
    data: { ...prefs, transferSettings: null },
    headers: { "x-fc27-client": "web" },
  });
  expect(external).toEqual([]);
  expect(problems).toEqual([]);
});
