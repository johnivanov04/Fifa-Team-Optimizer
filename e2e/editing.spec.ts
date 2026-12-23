/// <reference lib="dom" />
/**
 * Interactive squad editing: preview and apply replacements, invalid
 * replacements, lock/exclude from the pitch, undo/restore, saving an edited
 * squad, persistence across reloads, presets, comparison and pitch fit.
 */
import { expect, test, type Page } from "@playwright/test";
import { SMALL_CLUB, advanced, importClub } from "./helpers.js";

test.describe.configure({ mode: "serial" });

async function openSlot(page: Page, position: string) {
  await page
    .locator(".pitch .mini", {
      has: page.locator(".mini-pos", { hasText: new RegExp(`^${position}$`) }),
    })
    .first()
    .click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Why this player")).toBeVisible();
  return dialog;
}

const labels = (page: Page) => page.locator(".lineup .labels");

/**
 * Generates an XI that these tests then require to be proven optimal.
 *
 * Optimality is a wall-clock outcome: the search is proven only if it finishes
 * inside its budget. The synthetic 60-card club needs about 1.8 s of solver
 * time when the machine is idle, which is 61% of the 3 s "Quick" budget, so any
 * slowdown of about 1.65× or more (other processes, CPU throttling) turns
 * "optimal" into "feasible" and the label assertions fail. Reproduced with 24
 * busy-loop processes on a 12-core machine. The search stops as soon as
 * optimality is proven, so the "Thorough" budget (30 s) costs nothing when the
 * machine is fast and gives a 16× margin when it is not.
 */
async function generateProvenXi(page: Page): Promise<void> {
  await advanced(page);
  await page.getByRole("radio", { name: /Thorough/ }).click();
  await page.getByRole("button", { name: "Generate XI" }).click();
  // Wait for this job, not for the previous test's result (the page reopens it).
  await expect(page.getByText("Optimization finished.")).toBeVisible({ timeout: 45_000 });
  await expect(labels(page).getByText("Optimal under the model")).toBeVisible();
}

test("edit the XI from the pitch, with honest labels, undo and restore", async ({ page }) => {
  await importClub(page, SMALL_CLUB, 60);
  await page.goto("/#/optimizer");
  await generateProvenXi(page);

  // Browse replacements, preview, apply.
  let dialog = await openSlot(page, "ST");
  await dialog.getByRole("radio", { name: "Replace" }).click();
  await dialog.locator(".replace-list button.link").first().click();
  await expect(dialog.getByText("Preview")).toBeVisible();
  await expect(dialog.locator(".preview .stat", { hasText: "Chemistry" })).toContainText("/33");
  await dialog.getByRole("button", { name: "Apply replacement" }).click();
  await expect(dialog).toBeHidden();

  // The edit is labelled and the optimality claim is gone.
  await expect(page.locator(".edit-bar")).toContainText("Edited by hand");
  await expect(labels(page).getByText("Edited by hand · not re-optimized")).toBeVisible();
  await expect(labels(page).getByText("Optimal under the model")).toHaveCount(0);
  await expect(
    page.getByText("Edited by hand; not re-optimized, so no optimality is claimed"),
  ).toBeVisible();
  await expect(page.locator(".stat", { hasText: "Chemistry" }).first()).toContainText(
    "vs solver XI",
  );
  await expect(page.locator(".pitch .mini.is-edited")).toHaveCount(1);

  // Invalid replacements are shown with a reason and cannot be applied.
  dialog = await openSlot(page, "LB");
  await dialog.getByRole("radio", { name: "Replace" }).click();
  await dialog.getByLabel("Only cards allowed by the current settings").uncheck();
  const loanRow = dialog.locator("tr", { hasText: "Loan cards are excluded" }).first();
  await expect(loanRow).toBeVisible();
  await loanRow.locator("button.link").click();
  await expect(dialog.getByText("Not allowed")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Apply replacement" })).toHaveCount(0);
  await page.keyboard.press("Escape");

  // Lock a player into its slot from the pitch, then unlock.
  dialog = await openSlot(page, "LW");
  await dialog.getByRole("button", { name: "Lock to LW" }).click();
  await expect(dialog.getByRole("button", { name: "Unlock LW" })).toBeVisible();
  await dialog.getByRole("radio", { name: "Replace" }).click();
  await expect(dialog.getByText("No allowed replacements")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".pitch .mini", { has: page.locator(".mini-lock") })).toHaveCount(1);
  await advanced(page);
  await expect(page.locator("fieldset", { hasText: "Slot locks for 4-3-3" })).toContainText("LW:");
  dialog = await openSlot(page, "LW");
  await dialog.getByRole("button", { name: "Unlock LW" }).click();
  await expect(dialog.getByRole("button", { name: "Lock to LW" })).toBeVisible();
  // Exclude and include again.
  await dialog.getByRole("button", { name: "Exclude from optimization" }).click();
  await expect(dialog.getByRole("button", { name: "Include again" })).toBeVisible();
  await dialog.getByRole("button", { name: "Include again" }).click();
  await expect(dialog.getByRole("button", { name: "Exclude from optimization" })).toBeVisible();
  await page.keyboard.press("Escape");

  // Undo restores the solver XI and its claim.
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.locator(".edit-bar")).toHaveCount(0);
  await expect(labels(page).getByText("Optimal under the model")).toBeVisible();

  // Two edits, then restore.
  for (const pos of ["ST", "CM"]) {
    dialog = await openSlot(page, pos);
    await dialog.getByRole("radio", { name: "Replace" }).click();
    await dialog.locator(".replace-list button.link").first().click();
    await dialog.getByRole("button", { name: "Apply replacement" }).click();
    await expect(dialog).toBeHidden();
  }
  await expect(page.locator(".edit-bar")).toContainText("2 changes");
  await page.getByRole("button", { name: "Restore solver XI" }).click();
  await expect(page.locator(".edit-bar")).toHaveCount(0);
  await expect(labels(page).getByText("Optimal under the model")).toBeVisible();
});

test("save an edited squad, reopen it, and keep edits across reloads", async ({ page }) => {
  await page.goto("/#/optimizer");
  await expect(page.getByRole("heading", { name: "Recommended XI" })).toBeVisible();
  const dialog = await openSlot(page, "RW");
  await dialog.getByRole("radio", { name: "Replace" }).click();
  await dialog.locator(".replace-list button.link").first().click();
  await dialog.getByRole("button", { name: "Apply replacement" }).click();
  await expect(page.locator(".edit-bar")).toBeVisible();

  // Persistence: the latest result and its edit survive a reload.
  await page.reload();
  await expect(page.getByText(/Saved result from/)).toBeVisible();
  await expect(page.locator(".edit-bar")).toContainText("1 change");

  await page.getByLabel("Save this XI as").fill("E2E edited XI");
  await page.getByRole("button", { name: "Save squad" }).click();
  await expect(page.getByText("Saved “E2E edited XI” (edited by hand).")).toBeVisible();
  await page.getByRole("link", { name: "Saved", exact: true }).click();
  const row = page.locator(".squad", { hasText: "E2E edited XI" });
  await expect(row.getByText("Edited by hand")).toBeVisible();
  await row.getByRole("button", { name: /E2E edited XI/ }).click();
  await expect(page.getByRole("heading", { name: "E2E edited XI" })).toBeVisible();
  await expect(page.getByText("No optimality is claimed for the edited XI.")).toBeVisible();
  await expect(page.locator(".pitch .mini.is-edited")).toHaveCount(1);

  // The overview shows the latest XI as edited.
  await page.getByRole("link", { name: "Overview" }).click();
  await expect(page.locator(".hero-xi").getByText("Edited by hand")).toBeVisible();
  await expect(page.locator(".hero-xi .pitch .mini")).toHaveCount(11);
});

test("goal, playing style and chemistry settings; comparison explains the trade-off", async ({
  page,
}) => {
  await page.goto("/#/optimizer");
  const minChem = page.getByLabel("Minimum team chemistry");
  await minChem.fill("33");
  await expect(minChem).toHaveValue("33");
  await page.getByLabel("Playing style").selectOption("counter");
  await expect(page.getByText(/Favours pace and dribbling/)).toBeVisible();
  await page.getByRole("combobox", { name: /^Goal/ }).selectOption("quality");
  await advanced(page);
  await expect(page.getByLabel(/Chemistry weight/)).toBeDisabled();
  // Reset restores the application defaults.
  await page.getByRole("button", { name: "Reset" }).click();
  await expect(page.getByRole("combobox", { name: /^Goal/ })).toHaveValue("balanced");
  await expect(page.getByLabel("Playing style")).toHaveValue("balanced");
  await expect(minChem).toHaveValue("0");
  await expect(page.getByLabel(/Chemistry weight/)).toHaveValue("5");

  await page.getByRole("button", { name: /Run comparison/ }).click();
  await expect(page.getByText("Comparing…")).toBeVisible();
  await expect(page.getByText("Comparing…")).toBeHidden({ timeout: 60_000 });
  const pair = page.getByRole("region", { name: "Compare two lineups" });
  await expect(pair.getByText("Trade-off")).toBeVisible();
  await expect(pair.locator(".diff-pitches .pitch")).toHaveCount(2);
  await expect(pair.getByText(/Shared players/)).toBeVisible();
  // The comparison runs did not replace the main result.
  await page.reload();
  await expect(page.locator(".edit-bar")).toContainText("1 change");
});

test("the whole XI fits a desktop viewport with no overlapping cards", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/#/optimizer");
  await expect(page.locator(".pitch .mini")).toHaveCount(11);
  const pitch = await page.locator(".lineup .pitch").boundingBox();
  expect(pitch?.height ?? 9999).toBeLessThanOrEqual(900 - 140);
  const rects = await page.$$eval(".lineup .pitch .mini", (els) =>
    els.map((e) => {
      const r = e.getBoundingClientRect();
      return [r.x, r.y, r.width, r.height] as const;
    }),
  );
  for (const [i, a] of rects.entries())
    for (const b of rects.slice(i + 1)) {
      const overlap =
        a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3];
      expect(overlap).toBe(false);
    }
  expect(rects[0]?.[2] ?? 0).toBeGreaterThanOrEqual(78);
});

test("changing locks or exclusions flags the lineup as out of date with current settings", async ({
  page,
}) => {
  await page.goto("/#/optimizer");
  await page.getByRole("button", { name: "Reset" }).click();
  await generateProvenXi(page);
  const banner = page.getByText("This lineup no longer matches your current settings");
  await expect(banner).toHaveCount(0);

  const dialog = await openSlot(page, "CM");
  await dialog.getByRole("button", { name: "Exclude from optimization" }).click();
  await expect(dialog.getByRole("button", { name: "Include again" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(banner).toBeVisible();
  await expect(page.getByText(/\([LR]?CM\) is now excluded from optimization/)).toBeVisible();
  await expect(
    labels(page).getByText("Optimal for the settings it was generated with"),
  ).toBeVisible();
  await expect(labels(page).getByText("Differs from current settings")).toBeVisible();
  await expect(labels(page).getByText("Optimal under the model")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Generate with current settings" })).toBeVisible();

  const again = await openSlot(page, "CM");
  await again.getByRole("button", { name: "Include again" }).click();
  await expect(again.getByRole("button", { name: "Exclude from optimization" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(banner).toHaveCount(0);
  await expect(labels(page).getByText("Optimal under the model")).toBeVisible();
});
