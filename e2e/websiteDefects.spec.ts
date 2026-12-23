/**
 * Phase 6C-A browser regressions (synthetic club, metadata and style table):
 * player style recommendations before any chemistry-adjusted search, no
 * page-wide horizontal overflow at any width, comparison results only under
 * their own tab (also while another comparison runs), and readable names on
 * results stored before metadata existed.
 */
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { guard, importClub, SMALL_CLUB, advanced, experimental, expand } from "./helpers.js";

const DATA = "test-results/e2e-data";
const WIDTHS = [1920, 1440, 1280, 768, 390, 360] as const;
const HEADERS = { "x-fc27-client": "web" };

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

/** The whole page never scrolls sideways at any width (wide tables scroll inside). */
async function expectNoPageOverflow(page: Page, what: string): Promise<void> {
  const height = page.viewportSize()?.height ?? 900;
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(150);
    const { scroll, client } = await page.evaluate(() => ({
      scroll: document.documentElement.scrollWidth,
      client: document.documentElement.clientWidth,
    }));
    expect(scroll, `${what} at ${String(width)} px`).toBeLessThanOrEqual(client);
  }
  await page.setViewportSize({ width: 1440, height });
}

async function generate(page: Page): Promise<void> {
  await advanced(page);
  await page.getByRole("radio", { name: /Quick/ }).click();
  await page.getByRole("button", { name: "Generate XI" }).click();
  await expect(page.getByText("Optimization finished.")).toBeVisible({ timeout: 60_000 });
}

test("player style recommendations work before any chemistry-adjusted search", async ({
  page,
  baseURL,
}) => {
  const problems = guard(page, baseURL ?? "");
  await ensureClub(page);
  // As on a data folder where no chemistry-adjusted search has frozen the table.
  rmSync(join(DATA, "app", "chemistry-styles"), { recursive: true, force: true });
  await page.reload();
  await page.locator(".pcard").filter({ hasNotText: "GK" }).first().click();
  const drawer = page.getByRole("dialog");
  await expect(
    drawer.getByRole("region", { name: "Chemistry-style recommendation" }),
  ).toBeVisible();
  await expect(drawer.getByText(/Style recommendations unavailable/)).toHaveCount(0);
  await expect(drawer.getByText(/this lineup was generated with/)).toHaveCount(0);
  expect(problems).toEqual([]);
});

test("optimizer results, comparisons and transfer plans never widen the page", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(300_000);
  const problems = guard(page, baseURL ?? "");
  await ensureClub(page);
  await page.goto("/#/optimizer");

  // Balanced result.
  await experimental(page);
  await page.getByRole("radio", { name: "Standard goal" }).click();
  await page.getByRole("combobox", { name: /^Goal/ }).selectOption("balanced");
  await generate(page);
  await expectNoPageOverflow(page, "balanced result");

  // Chemistry-adjusted result with the wide style table.
  await page.getByRole("radio", { name: "Chem-adjusted" }).click();
  await page.getByRole("radio", { name: "Optimize styles" }).click();
  await generate(page);
  const styles = page.getByRole("group", { name: "Chemistry styles" });
  await expect(styles).toBeVisible();
  await expectNoPageOverflow(page, "chemistry-adjusted result");
  // The style table stays readable: at desktop width it is not squeezed into
  // the side column (the full row is at least as wide as the pitch).
  const tableBox = await styles.locator("table").boundingBox();
  const pitchBox = await page.locator(".lineup-pitch").boundingBox();
  expect(tableBox?.width ?? 0).toBeGreaterThanOrEqual(pitchBox?.width ?? Infinity);

  // A slot explanation with style recommendations.
  await page.locator(".pitch .mini").first().click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expectNoPageOverflow(page, "slot explanation");
  await page.keyboard.press("Escape");

  // Comparisons: scoring modes (cross-evaluation) and chemistry vs quality.
  await experimental(page);
  await page.getByRole("radio", { name: "Standard goal" }).click();
  await page.getByRole("combobox", { name: /^Goal/ }).selectOption("balanced");
  await page.getByRole("radio", { name: "Scoring modes" }).click();
  await page.getByRole("button", { name: /Run comparison/ }).click();
  await expect(page.getByRole("region", { name: "Cross-evaluation of scoring modes" })).toBeVisible(
    { timeout: 120_000 },
  );
  await expectNoPageOverflow(page, "scoring-mode comparison");
  await page.getByRole("radio", { name: "Chemistry vs quality" }).click();
  await page.getByRole("button", { name: /Run comparison/ }).click();
  await expect(page.getByRole("button", { name: /Run comparison/ })).toBeVisible({
    timeout: 240_000,
  });
  await expect(page.getByRole("region", { name: "Chemistry versus quality" })).toBeVisible();
  await expectNoPageOverflow(page, "chemistry-vs-quality comparison");

  // A transfer plan on the demonstration market.
  await page.goto("/#/transfers");
  const regen = page.getByRole("button", { name: /demonstration market/ });
  await regen.click();
  await expect(page.getByRole("note", { name: "Demonstration data" })).toBeVisible();
  await page.getByLabel("Coins available").fill("150,000");
  await expand(page, "Lineup and search settings");
  await page.getByLabel("Search time (whole plan)").selectOption("10000");
  await page.getByRole("button", { name: "Find purchase plan" }).click();
  await expect(page.getByRole("heading", { name: "Purchase plan" })).toBeVisible({
    timeout: 150_000,
  });
  await expectNoPageOverflow(page, "transfer plan");
  expect(problems).toEqual([]);
});

test("comparison results appear only under their own tab, also while another runs", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(240_000);
  const problems = guard(page, baseURL ?? "");
  await ensureClub(page);
  await page.goto("/#/optimizer");
  const runButton = page.getByRole("button", { name: /Run comparison/ });
  const crossEval = page.getByRole("region", { name: "Cross-evaluation of scoring modes" });
  const frontier = page.getByRole("region", { name: "Chemistry versus quality" });
  const runsTable = page.getByRole("table", { name: "Comparison runs" });

  await page.getByRole("radio", { name: "Scoring modes" }).click();
  await runButton.click();
  await expect(crossEval).toBeVisible({ timeout: 120_000 });
  await expect(page.getByLabel("Comparison inputs")).toContainText("Ran");

  // Another tab never shows these results.
  await page.getByRole("radio", { name: "Objectives" }).click();
  await expect(crossEval).toHaveCount(0);
  await expect(runsTable).toHaveCount(0);
  await expect(page.getByLabel("Comparison inputs")).toHaveCount(0);

  // Start chemistry vs quality, then switch tabs while it runs.
  await page.getByRole("radio", { name: "Chemistry vs quality" }).click();
  await expect(frontier).toHaveCount(0);
  await runButton.click();
  await expect(page.getByRole("button", { name: "Stop" })).toBeVisible();
  await page.getByRole("radio", { name: "Scoring modes" }).click();
  // Its own (finished) results, the running note, and nothing from the frontier.
  await expect(crossEval).toBeVisible();
  await expect(frontier).toHaveCount(0);
  await expect(page.getByText(/The Chemistry vs quality comparison is running/)).toBeVisible();
  await expect(runButton).toBeDisabled();
  await expect(page.getByRole("button", { name: "Stop" })).toHaveCount(0);

  // Back on its own tab: the running comparison, which can be stopped.
  await page.getByRole("radio", { name: "Chemistry vs quality" }).click();
  await expect(crossEval).toHaveCount(0);
  await expect(frontier).toBeVisible();
  await page.getByRole("button", { name: "Stop" }).click();
  await expect(runButton).toBeEnabled({ timeout: 120_000 });
  // Scoring modes still show their own results afterwards.
  await page.getByRole("radio", { name: "Scoring modes" }).click();
  await expect(crossEval).toBeVisible();
  expect(problems).toEqual([]);
});

test("results stored before metadata existed show names, unchanged", async ({ page, baseURL }) => {
  const problems = guard(page, baseURL ?? "");
  await ensureClub(page);
  const club = (await (await page.request.get("/api/club")).json()) as {
    cards: { itemId: number; name: string | null; shortName: string | null }[];
  };
  const named = club.cards.find((c) => c.shortName === "Quillfeather");
  if (!named) throw new Error("synthetic named card missing");

  // A main result with the named card locked in, like any saved result.
  const prefs = (await (await page.request.get("/api/preferences")).json()) as {
    budgets: { quick: number };
  };
  const start = await page.request.post("/api/optimize", {
    headers: HEADERS,
    data: {
      snapshotId: null,
      formationIds: ["4-3-3"],
      allowUnverified: false,
      profileId: "balanced",
      objective: "balanced",
      chemistryWeight: 5,
      minChemistry: 0,
      includeActiveLoans: false,
      lockedItems: [named.itemId],
      excludedItems: [],
      positionLocks: [],
      manager: null,
      count: 1,
      timeLimitMs: prefs.budgets.quick,
      strictChemistry: false,
      scoringMode: "baseline",
    },
  });
  expect(start.status()).toBe(202);
  const { id } = (await start.json()) as { id: string };
  await expect
    .poll(
      async () =>
        ((await (await page.request.get(`/api/jobs/${id}`)).json()) as { state: string }).state,
      { timeout: 60_000 },
    )
    .toBe("finished");

  // Make the stored record look like one saved before metadata existed.
  const file = join(DATA, "app", "results", `${id}.json`);
  const record = JSON.parse(readFileSync(file, "utf8")) as {
    result: { cards: Record<string, { name: unknown; shortName?: unknown }> };
  };
  for (const c of Object.values(record.result.cards)) {
    c.name = null;
    // Records saved before metadata have no shortName field at all.
    delete c.shortName;
  }
  const stored = JSON.stringify(record, null, 2);
  writeFileSync(file, stored);

  await page.goto("/#/optimizer");
  await page.reload();
  const card = page.locator(".pitch .mini", { hasText: "Quillfeather" });
  await expect(card).toBeVisible();
  await expect(card.locator(".mini-name")).toHaveAttribute(
    "title",
    /matched by exact card version/,
  );
  // Cards without verified metadata keep their reference, honestly labelled.
  const unnamed = page.locator(".pitch .mini-name", { hasText: /^#\d{6}$/ }).first();
  await expect(unnamed).toHaveAttribute("title", /No verified name for this card version/);
  // The stored record was not rewritten.
  expect(readFileSync(file, "utf8")).toBe(stored);
  expect(problems).toEqual([]);
});
