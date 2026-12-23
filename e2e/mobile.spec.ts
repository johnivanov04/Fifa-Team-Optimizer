/// <reference lib="dom" />
/**
 * Phone layout: bottom navigation, no horizontal scrolling, usable pitch.
 */
import { expect, test } from "@playwright/test";
import { importClub, SMALL_CLUB } from "./helpers.js";

test("mobile layout works end to end without horizontal scrolling", async ({ page }) => {
  await importClub(page, SMALL_CLUB, 60);
  for (const hash of ["overview", "club", "optimizer", "transfers", "squads"]) {
    await page.goto(`/#/${hash}`);
    await page.waitForLoadState("networkidle");
    const [scroll, width] = await page.evaluate(() => [
      document.documentElement.scrollWidth,
      window.innerWidth,
    ]);
    expect(scroll, hash).toBeLessThanOrEqual(width);
  }
  await page.getByRole("link", { name: "Squad Builder" }).click();
  await page.getByRole("button", { name: "Generate XI" }).click();
  await expect(page.locator(".pitch .mini")).toHaveCount(11, { timeout: 30_000 });
  const box = await page.locator(".pitch").boundingBox();
  const vw = page.viewportSize()?.width ?? 0;
  expect(box?.width ?? 0).toBeGreaterThan(vw * 0.8);
  expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(vw);
  const rects = await page.$$eval(".lineup .pitch .mini", (els) =>
    els.map((e) => {
      const r = e.getBoundingClientRect();
      return [r.x, r.y, r.width, r.height] as const;
    }),
  );
  for (const [i, a] of rects.entries())
    for (const b of rects.slice(i + 1))
      expect(
        a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3],
      ).toBe(false);
  await page.locator(".pitch .mini").nth(10).click();
  await expect(page.getByRole("dialog").getByText("Why this player")).toBeVisible();
});

test("phone: short navigation labels, collapsed filters, results before settings", async ({
  page,
}) => {
  await page.goto("/#/club");
  const nav = page.getByRole("navigation").first();
  // Short visible labels; the full names stay the accessible names.
  await expect(nav.getByRole("link", { name: "Squad Builder" })).toContainText("Squad");
  await expect(nav.getByRole("link", { name: "Squad Builder" })).toBeVisible();
  // Filters are collapsed until asked for.
  await expect(page.getByRole("combobox", { name: /^League/ })).toBeHidden();
  await page.locator("summary").filter({ hasText: "Filters" }).click();
  await expect(page.getByRole("combobox", { name: /^League/ })).toBeVisible();

  await nav.getByRole("link", { name: "Squad Builder" }).click();
  await page.getByRole("button", { name: "Generate XI" }).click();
  await expect(page.locator(".pitch .mini")).toHaveCount(11, { timeout: 30_000 });
  const result = await page.getByRole("heading", { name: "Recommended XI" }).boundingBox();
  const settings = await page.getByRole("heading", { name: "Settings", exact: true }).boundingBox();
  expect(result?.y ?? 9999).toBeLessThan(settings?.y ?? 0);
  await page.getByRole("button", { name: "Edit settings" }).click();
  await expect(page.getByRole("combobox", { name: /^Formation/ })).toBeFocused();
  await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeInViewport();
});
