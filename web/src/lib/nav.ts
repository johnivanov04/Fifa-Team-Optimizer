/**
 * Navigation (pure, unit tested). Page ids and their routes are unchanged
 * (#/optimizer, #/squads) so existing links and bookmarks keep working; the
 * visible labels changed, and the new names are accepted as aliases.
 */
export type Page = "overview" | "club" | "optimizer" | "transfers" | "squads";

export const PAGES: readonly Page[] = ["overview", "club", "optimizer", "transfers", "squads"];

/** Alternative route names (the visible labels) for the same pages. */
const ALIASES: Readonly<Record<string, Page>> = {
  "": "overview",
  home: "overview",
  "my-club": "club",
  "squad-builder": "optimizer",
  saved: "squads",
};

export interface NavItem {
  readonly page: Page;
  /** Sidebar label. */
  readonly label: string;
  /** Bottom-bar label on phones: always a word of the full label (which stays the accessible name). */
  readonly short: string;
}

export const NAV_ITEMS: readonly NavItem[] = [
  { page: "overview", label: "Overview", short: "Overview" },
  { page: "club", label: "My Club", short: "Club" },
  { page: "optimizer", label: "Squad Builder", short: "Squad" },
  { page: "transfers", label: "Transfers", short: "Transfers" },
  { page: "squads", label: "Saved", short: "Saved" },
];

/** The page for a location hash such as "#/optimizer" or "#/saved"; unknown hashes go to the Overview. */
export function pageFromHash(hash: string): Page {
  const h = hash
    .replace(/^#\/?/, "")
    .replace(/[?/].*$/, "")
    .toLowerCase();
  if ((PAGES as readonly string[]).includes(h)) return h as Page;
  return ALIASES[h] ?? "overview";
}
