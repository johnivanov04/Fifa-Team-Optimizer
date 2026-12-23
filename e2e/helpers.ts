import { expect, type Locator, type Page } from "@playwright/test";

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

/** Opens a collapsible section (a <details> with this summary text) unless it is already open. */
export async function expand(scope: Page | Locator, summary: string | RegExp): Promise<void> {
  const s = scope.locator("summary").filter({ hasText: summary }).first();
  await expect(s).toBeVisible();
  const open = await s.evaluate((el) => (el.parentElement as HTMLDetailsElement).open);
  if (!open) await s.click();
}

/** The Squad Builder's Advanced settings (search time, lineups, weight, loans, locks). */
export async function advanced(page: Page): Promise<void> {
  await expand(page, "Advanced settings");
}

/** The Squad Builder's Experimental options (scoring modes, chemistry-adjusted, style policy). */
export async function experimental(page: Page): Promise<void> {
  await expand(page, "Experimental options");
}
