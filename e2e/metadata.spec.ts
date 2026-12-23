/**
 * Reference metadata in the browser: player-name search, names on cards,
 * evidence status in the detail drawer. Synthetic data only; no images.
 */
import { expect, test } from "@playwright/test";
import { NAMED, NAMED_LEAGUE } from "./globalSetup.js";
import { guard, importClub, SMALL_CLUB, expand } from "./helpers.js";

test("finds players by name and shows metadata with its evidence status", async ({
  page,
  baseURL,
}) => {
  const problems = guard(page, baseURL ?? "");
  await page.goto("/#/club");
  if (
    !(await page
      .locator(".pcard")
      .first()
      .isVisible()
      .catch(() => false))
  ) {
    await importClub(page, SMALL_CLUB, 60);
  }
  await expect(page.locator(".pcard").first()).toBeVisible();
  const search = page.getByRole("searchbox", { name: "Search" });

  // Accent- and case-insensitive name search, by full or short name.
  await search.fill("quillfeather");
  await expect(page.locator(".pcard")).toHaveCount(1);
  // Cards show the short name; the full name stays the card's accessible name.
  await expect(page.locator(".pcard").first()).toContainText(NAMED[0].common);
  await expect(page.locator(".pcard").first()).toHaveAttribute(
    "aria-label",
    new RegExp(NAMED[0].display),
  );
  await search.fill("MARROWVALE");
  await expect(page.locator(".pcard")).toHaveCount(1);

  // League names come from a code mapping and are searchable too.
  await search.fill(NAMED_LEAGUE.toLowerCase());
  await expect(page.locator(".pcard").first()).toBeVisible();

  await search.fill("Zephyr");
  await page.locator(".pcard").first().click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: NAMED[0].display })).toBeVisible();
  // Overview facts carry their evidence labels.
  await expect(dialog.getByText(`${String(NAMED[0].heightCm)} cm`)).toBeVisible();
  await expect(dialog.getByText(NAMED_LEAGUE).first()).toBeVisible();
  await expect(dialog.getByText("Verified").first()).toBeVisible();
  // No card-version record: detailed attributes and PlayStyles are unavailable, not guessed.
  await expect(dialog.getByText("Unavailable").first()).toBeVisible();
  // Unnamed role IDs are collapsed and never given a guessed name.
  await expand(dialog, /not yet named/);
  await expect(dialog.getByText(/Role \d+\+/).first()).toBeVisible();
  // Source and name evidence sit in the technical and evidence details.
  await expand(dialog, "Technical and evidence details");
  const meta = dialog.getByRole("region", { name: "Reference metadata" });
  await expect(meta.getByText("Source: e2e-synthetic")).toBeVisible();
  await expect(meta.getByText(NAMED[0].common, { exact: true })).toBeVisible();
  // No images are shown anywhere in the drawer.
  await expect(dialog.locator("img")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await search.fill("");
  // Only some affiliation codes are named here, so the IDs notice says so precisely.
  await expect(page.getByText(/appear as IDs where no verified name is loaded/)).toBeVisible();
  expect(problems).toEqual([]);
});
