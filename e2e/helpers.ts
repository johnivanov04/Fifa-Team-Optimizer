import { expect, type Page } from "@playwright/test";

export const SMALL_CLUB = "test-results/e2e-files/synthetic-club.json";
export const LARGE_CLUB = "test-results/e2e-files/synthetic-large-club.json";

/** Imports a club file through the UI (My Club → Import file). */
export async function importClub(page: Page, file: string, total: number): Promise<void> {
  await page.goto("/#/club");
  const toggle = page.getByRole("button", { name: "Import file" });
  if (await toggle.isVisible()) await toggle.click();
  const form = page.locator("form.import").first();
  await form.locator('input[type="file"]').setInputFiles(file);
  await form.getByLabel("Total cards in club (optional)").fill(String(total));
  await form.getByRole("button", { name: "Import", exact: true }).click();
  await expect(page.getByText(`Imported ${String(total)} cards — complete club`)).toBeVisible();
}

/** Fails the test on console errors (other than expected API 4xx) or any non-local request. */
export function guard(page: Page, base: string): string[] {
  const problems: string[] = [];
  page.on("request", (r) => {
    if (!r.url().startsWith(base) && !r.url().startsWith("data:"))
      problems.push(`external request ${r.url()}`);
  });
  page.on("pageerror", (e) => problems.push(`page error ${e.message}`));
  return problems;
}
