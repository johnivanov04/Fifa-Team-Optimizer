/// <reference lib="dom" />
/**
 * Main journey: Load club → Configure → Generate XI → Inspect player →
 * Save squad → Reopen. Plus responsiveness and cancellation during a long
 * optimization, and keyboard access.
 */
import { expect, test } from "@playwright/test";
import { guard, importClub, LARGE_CLUB, SMALL_CLUB, advanced, expand } from "./helpers.js";

test("load club, configure, generate, inspect, save and reopen", async ({ page, baseURL }) => {
  const problems = guard(page, baseURL ?? "");

  // Load club
  await importClub(page, SMALL_CLUB, 60);
  await expect(page.locator(".pcard")).toHaveCount(60);
  await page.goto("/#/overview");
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
  await expect(page.getByText("Local imports only")).toBeVisible();

  // Configure: defaults are the verified 4-3-3, balanced, quick search
  await page.getByRole("button", { name: "Build my best XI" }).click();
  await expect(page).toHaveURL(/#\/optimizer/);
  await expect(page.getByRole("combobox", { name: /^Formation/ })).toHaveValue("4-3-3");
  await expect(page.getByRole("combobox", { name: /^Goal/ })).toHaveValue("balanced");
  await advanced(page);
  await expect(page.getByRole("radio", { name: /Quick/ })).toHaveAttribute("aria-checked", "true");
  await page.getByLabel("Number of lineups").fill("2");
  // Two lineups are asserted below, so give the search enough time to find
  // both on a slow machine: within the 3 s Quick budget that depends on CPU speed.
  await page.getByRole("radio", { name: /Thorough/ }).click();

  // Generate XI. Wait for THIS job: the page reopens the previous result, so
  // its "Recommended XI" heading can already be on screen.
  await page.getByRole("button", { name: "Generate XI" }).click();
  await expect(page.getByText("Optimization finished.")).toBeVisible({ timeout: 45_000 });
  await expect(page.getByRole("heading", { name: "Recommended XI" })).toBeVisible();
  await expect(page.locator(".pitch .mini")).toHaveCount(11);
  await expect(page.getByRole("tab")).toHaveCount(2);
  await expect(page.getByText("Provisional chemistry").first()).toBeVisible();
  // Scores are labelled as this app's estimates, in the technical details.
  await expand(page, "Technical details");
  await expect(page.getByText(/not in-game ratings/).first()).toBeVisible();
  const chemistry = await page
    .locator(".stat", { hasText: "Chemistry" })
    .locator(".stat-value")
    .innerText();
  expect(chemistry).toMatch(/^\d+\s*\/33$/);

  // Inspect player
  await page.locator(".pitch .mini").first().click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Why this player")).toBeVisible();
  await expect(dialog.getByText("Positional score explanation")).toBeVisible();
  await expect(dialog.getByText("Chemistry contributions")).toBeVisible();
  await dialog.getByRole("radio", { name: "Replace" }).click();
  await expect(dialog.getByText(/cards? outside the XI can play/)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  // Save squad
  await page.getByLabel("Save this XI as").fill("E2E Weekend XI");
  await page.getByRole("button", { name: "Save squad" }).click();
  await expect(page.getByText("Saved “E2E Weekend XI”.")).toBeVisible();

  // Reopen
  await page.getByRole("link", { name: "Saved", exact: true }).click();
  await page.getByRole("button", { name: /E2E Weekend XI/ }).click();
  await expect(page.getByRole("heading", { name: "E2E Weekend XI" })).toBeVisible();
  await expect(page.locator(".pitch .mini")).toHaveCount(11);
  await expect(page.getByText("All 11 cards are in the latest complete snapshot.")).toBeVisible();
  await expect(
    page.locator(".squad", { hasText: "E2E Weekend XI" }).getByRole("link", { name: "Export" }),
  ).toHaveAttribute("href", /\/api\/squads\/[0-9a-f]{16}\/export$/);

  expect(problems).toEqual([]);
});

test("club filters, search, details and lock/exclude", async ({ page }) => {
  await page.goto("/#/club");
  await expect(page.locator(".pcard").first()).toBeVisible();
  await page.getByRole("searchbox", { name: "Search" }).fill("#000011");
  await expect(page.locator(".pcard")).toHaveCount(1);
  await page.getByRole("searchbox", { name: "Search" }).fill("");
  await expand(page, "Filters");
  await page.getByLabel("Loans").selectOption("yes");
  await expect(page.locator(".pcard")).toHaveCount(2);
  await page.getByRole("button", { name: "Clear filters" }).click();
  await page.getByRole("radio", { name: "Table" }).click();
  await expect(page.locator("table tbody tr")).toHaveCount(60);
  await page.getByRole("radio", { name: "Grid" }).click();

  await page.locator(".pcard").first().click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Attributes", exact: true })).toBeVisible();
  await expect(dialog.getByText("Name not verified").first()).toBeVisible();
  await dialog.getByRole("button", { name: "Exclude" }).click();
  await expect(dialog.getByRole("button", { name: "Include again" })).toBeVisible();
  await dialog.getByRole("button", { name: "Include again" }).click();
  await expect(dialog.getByRole("button", { name: "Exclude" })).toBeVisible();
  await page.keyboard.press("Escape");
});

test("UI stays responsive during a long optimization, which can be cancelled", async ({ page }) => {
  await importClub(page, LARGE_CLUB, 1200);
  await page.goto("/#/optimizer");
  await advanced(page);
  await page.getByLabel("Number of lineups").fill("5");
  await page.getByRole("radio", { name: "Custom" }).click();
  await page.getByLabel("Duration (seconds, 1–120)").fill("40");
  await page.getByRole("button", { name: "Generate XI" }).click();
  await expect(page.getByText("Searching")).toBeVisible({ timeout: 15_000 });

  // While the worker searches, the page keeps responding to input.
  const started = Date.now();
  await page.getByRole("link", { name: "My Club" }).click();
  await page.getByRole("searchbox", { name: "Search" }).fill("#001199");
  await expect(page.locator(".pcard")).toHaveCount(1);
  const frame = await page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        const t = performance.now();
        requestAnimationFrame(() => {
          resolve(performance.now() - t);
        });
      }),
  );
  expect(frame).toBeLessThan(200);
  expect(Date.now() - started).toBeLessThan(5_000);
  await expect(page.locator(".nav-live")).toBeVisible();

  await page.getByRole("link", { name: "Squad Builder" }).click();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByText(/^Stopped/)).toBeVisible({ timeout: 10_000 });
  // A cancelled run is never reported as optimal as a whole. Individual
  // lineups proven before the cancel may still be labelled optimal.
  const recent = (await (await page.request.get("/api/optimizations/recent")).json()) as {
    jobId: string;
  }[];
  const job = (await (await page.request.get(`/api/jobs/${recent[0]?.jobId ?? ""}`)).json()) as {
    state: string;
    result: { status: string; cancelled: boolean } | null;
  };
  expect(job.state).toBe("cancelled");
  if (job.result) {
    expect(job.result.cancelled).toBe(true);
    expect(job.result.status).not.toBe("optimal");
    // Either the returned lineup is unproven, or it was proven but the run stopped early.
    await expect(page.getByText(/^(Not proven optimal|Search stopped early)$/)).toBeVisible();
  } else {
    await expect(page.getByText("Stopped before any lineup was found.")).toBeVisible();
  }
});

test("keyboard navigation reaches every page and opens player details", async ({ page }) => {
  await page.goto("/#/overview");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Skip to content" })).toBeFocused();
  for (const name of ["Overview", "My Club", "Squad Builder", "Transfers", "Saved"]) {
    await page.getByRole("link", { name, exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { level: 1, name, exact: true })).toBeVisible();
  }
  await page.getByRole("link", { name: "My Club" }).focus();
  await page.keyboard.press("Enter");
  await page.locator(".pcard").first().focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.getByRole("button", { name: "Close" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.locator(".pcard").first()).toBeFocused();
});
