# Metadata Source Research: FC 27 Player Reference Data

_Researched 2026-12-05. Re-verify before acting on it: terms and access change._

## Question

Which source can legitimately supply FC 27 player reference data for this
application? That means names, IDs, card versions, detailed attributes,
height and body type, skill moves and weak foot, PlayStyles, Roles,
club/league/nation and chemistry-style mappings, Icon/Hero classes and
formations.

## Bottom line

**No source is currently both suitable and cleared for use.**

- The richest sources (FUT.GG, FUTBIN, FUTWIZ) offer no public API or data
  licence that we could find. Their terms pages refused automated reads, so
  their terms are **unverified**. FUT.GG is being contacted (pending).
- EA's official Ratings Database is public, but it has no export or API, covers
  only launch Gold/Silver/Bronze items, and sits under an EA agreement that
  restricts copying content.
- Community datasets (Kaggle and similar) are scraped. A licence label from an
  uploader is not a licence from EA or the rights holders.
- No FC 27 database licensed for third-party use was found.

**Therefore** Phase 2 ships the metadata contracts and a local enrichment
engine, with **no bundled data and no built-in code mappings**. Reference
data enters only through local dataset files that carry provenance, and
every code mapping needs explicit evidence.

Publicly accessible data is **not** treated as licensed for automated
collection or redistribution.

## Evidence levels

- **Confirmed:** read directly on the primary source.
- **Reported:** from search summaries or secondary sources; primary page
  unreachable.
- **Unknown:** not found.

## Sources evaluated

### 1. EA SPORTS FC Ratings Database (official)

[ea.com/games/ea-sports-fc/ratings](https://www.ea.com/games/ea-sports-fc/ratings), read 2026-12-05.

| Aspect       | Finding                                                                                                                                                                                                                                                                                                                                               | Level     |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| Fields       | Table columns: rank, player, nation, team, position, OVR, PAC, SHO, PAS, DRI, DEF, PHY. A "Find Players by PlayStyle" section lists PlayStyles+ (e.g. "Low Driven Shot+"). Height, body type, skill moves, weak foot, roles and detailed attributes were not visible in the fetched text.                                                             | Confirmed |
| Coverage     | "The Player Ratings table reflects the Gold, Silver, and Bronze Player Items available in Ultimate Team '27 at launch." "It does not reflect other types of Player Items (e.g. Heroes, Icons, or Campaign Player Items), including those added after release." Showing 19,789 results.                                                                | Confirmed |
| Specials/Evo | Not covered. See the coverage quote above.                                                                                                                                                                                                                                                                                                            | Confirmed |
| Updates      | The page refers to "the database update on 10 Sep". There is no ongoing in-season update schedule.                                                                                                                                                                                                                                                    | Confirmed |
| Export/API   | None offered.                                                                                                                                                                                                                                                                                                                                         | Confirmed |
| Terms        | No data-reuse terms on the page. The EA User Agreement (May 14, 2026) §2: "You may not access, copy, modify or distribute any EA Service, Content or Entitlements" and "may not … attempt to extract or otherwise use … data from EA Services" unless "expressly authorized by EA or permitted by law". The licence is for "your non-commercial use". | Confirmed |
| Numeric IDs  | Team pages use numeric IDs in their URLs (e.g. `/ratings/teams-ratings/fc-barcelona/241`). Whether these equal Ultimate Team `teamid` values is **not verified**.                                                                                                                                                                                     | Reported  |
| Cost         | Free to view.                                                                                                                                                                                                                                                                                                                                         | Confirmed |

**Verdict:** accurate and official, but it lacks most needed fields and every
special card, and it is not licensed for automated collection. A user may
read it manually.

### 2. EA FC Community API

See [integration-research.md](integration-research.md). It is limited to
FUT.GG, FUTBIN and FUTWIZ, and EA is "not accepting requests at this time".
Whether it carries reference metadata (names, attribute definitions) as well
as account data is **unknown**. Not available to us.

### 3. FUT.GG

| Aspect       | Finding                                                                                                                      | Level     |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------- | --------- |
| Completeness | EA-synced user clubs "squads, Evolutions, players" (GG Club page, read 2026-12-01). The user's own club synced successfully. | Confirmed |
| Card data    | Full FC 27 card database including special versions (widely known; not re-verified here).                                    | Reported  |
| Public API   | None documented.                                                                                                             | Unknown   |
| Terms        | [fut.gg/terms](https://www.fut.gg/terms/) returned HTTP 403 to an automated read, so the terms are unverified.               | Unknown   |
| Status       | The user has contacted FUT.GG's parent company about developer access, exports and data licensing. A response is pending.    | (project) |

**Verdict:** the best candidate on completeness, especially specials and
Evolutions. Usable **only** under an explicit agreement. A publicly
reachable shared-club page or player page is not permission to collect it
automatically.

### 4. FUTBIN

| Aspect       | Finding                                                                                                                                                                                                                                     | Level    |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| Completeness | Full card database including specials (widely known; not re-verified).                                                                                                                                                                      | Reported |
| Public API   | No official API was found. A third-party marketplace listing ([Parse.bot](https://parse.bot/marketplace/1b6234f9-0dfb-4cca-99b4-2d6d37aec6a7/futbin-com-api)) resells scraped FUTBIN data and states that FUTBIN publishes no official API. | Reported |
| Terms        | [futbin.com/terms](https://www.futbin.com/terms) returned HTTP 403. FUTBIN blocks automated access.                                                                                                                                         | Unknown  |

**Verdict:** not usable without an agreement. Scraper resellers are excluded:
reselling does not create a licence.

### 5. FUTWIZ

No API or data licence was found. Pages return 403 to automated fetches.
Same verdict as FUTBIN.

### 6. SoFIFA

| Aspect       | Finding                                                                                                                                                                                           | Level    |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| Completeness | Base-game (career mode) players: detailed attributes, height, body type, skill moves and weak foot. No Ultimate Team special cards, Evolutions, chemistry styles or Roles++.                      | Reported |
| Origin       | A [Sportmonks case study](https://www.sportmonks.com/customers/sofifa/) says SoFIFA takes real-world football data from Sportmonks, and previously "scraped player data from unofficial sources". | Reported |
| Terms        | Not found.                                                                                                                                                                                        | Unknown  |

**Verdict:** wrong scope for Ultimate Team cards, and licensing is unclear.
Not recommended.

### 7. Community datasets (Kaggle and mirrors)

FC 24 and FC 25 datasets exist (e.g. a [FC 25 dataset](https://baselight.app/u/kaggle/dataset/nyagami_ea_sports_fc_25_database_ratings_and_stats)
described as "derived from EA SPORTS Website using web scraping"). An
EAFC26 dataset is labelled GPL-3 by its uploader. **No FC 27 dataset was
found.** Licence labels come from uploaders, not EA or the rights holders.

**Verdict:** not cleared, outdated, and base cards only. Excluded.

### 8. Commercial real-world football data (Sportmonks, Opta and similar)

These are properly licensed APIs, but they cover real-world players and
statistics, not EA ratings, card versions, PlayStyles or EA numeric IDs.
They could at most name real clubs and leagues, but there is no verified
mapping to EA's IDs. **Verdict:** does not meet the need.

### 9. Game-file extraction, Web App asset files

Reading the game's or the Web App's data files involves reverse engineering
or automated requests to EA (User Agreement §2, §7.C). **Excluded.**

### 10. User-curated local dataset (implemented path)

The user records facts they can see in their own game, for example a card's
skill-move stars or nation, together with the item it was observed on.

| Aspect       | Assessment                                                                                                                                     |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Completeness | Low for per-player data. **High for small code tables**: the 91-card sample has 5 skill-move, 4 weak-foot, 2 foot and 9 chemistry-style codes. |
| Accuracy     | As good as the observation; each mapping records its evidence.                                                                                 |
| Licensing    | The user's own observation for personal use. Nothing is redistributed. The files live in git-ignored `data/`.                                  |
| Updates      | Manual.                                                                                                                                        |
| Cost         | Time only.                                                                                                                                     |
| Specials/Evo | Observed per owned card, so it handles them naturally.                                                                                         |

**Verdict:** the only route available today. It is practical for code tables
(skill moves, weak foot, foot, chemistry styles, a handful of nations and
leagues) but not for names or detailed attributes at scale.

## Comparison

| Source               | Complete | Specials/Evo | Licence for our use    | Updates      | Cost | Status    |
| -------------------- | -------- | ------------ | ---------------------- | ------------ | ---- | --------- |
| EA Ratings Database  | Low      | No           | No (EA UA §2)          | Launch + Sep | Free | Excluded  |
| EA Community API     | ?        | ?            | Closed                 | Live         | ?    | Blocked   |
| FUT.GG               | High     | Yes          | Pending agreement      | Live         | ?    | **Await** |
| FUTBIN / FUTWIZ      | High     | Yes          | None; terms unverified | Live         | ?    | Excluded  |
| SoFIFA               | Medium   | No           | Unknown                | Periodic     | Free | Excluded  |
| Kaggle datasets      | Medium   | No           | Uploader label only    | One-off      | Free | Excluded  |
| Real-world data APIs | N/A      | No           | Yes, wrong data        | Live         | Paid | No fit    |
| Game/Web App files   | High     | Yes          | No (EA UA §2/§7.C)     | n/a          | n/a  | Excluded  |
| User-curated dataset | Low/High | Yes          | Yes (personal)         | Manual       | Time | **Use**   |

## Recommendation

1. **Primary (pending):** a written data agreement with FUT.GG's parent
   company covering card metadata (including specials and Evolutions) and,
   ideally, a user-consented club export. Implement a `licensed-source`
   provider only after the agreement defines the format and terms.
2. **Now:** user-curated local datasets for code tables, verified by
   in-game observation of owned cards. `unresolved` lists exactly which codes
   to look up, most common first.
3. **Do not:** scrape partner sites or the public shared-club page, use
   scraper resellers, import community dumps, or extract game files.

## Dataset format

A dataset is one JSON file, validated strictly: unknown keys are errors.
Keep real datasets in `data/metadata/`, which is git-ignored. Example
(synthetic values):

```json
{
  "schemaVersion": 1,
  "provenance": {
    "sourceId": "user-curated",
    "sourceName": "My in-game observations",
    "license": "Personal use; own observations",
    "datasetVersion": "2026-12-05",
    "retrievedAt": "2026-12-05T12:00:00Z"
  },
  "players": [{ "assetId": 123456, "name": { "display": "Example Player" }, "heightCm": 180 }],
  "cards": [{ "resourceId": 123456, "assetId": 123456, "skillMoves": 4, "weakFoot": 3 }],
  "codes": {
    "skillMoves": [
      {
        "code": 3,
        "label": "4 stars",
        "value": 4,
        "evidence": {
          "source": "In-game card view",
          "method": "Opened owned card with skillmoves code 3; it shows 4 stars",
          "verifiedAt": "2026-12-05"
        }
      }
    ]
  },
  "formations": []
}
```

Every mapping must carry `evidence` (source, method, date). A mapping for one
code says nothing about neighbouring codes: no offsets are assumed.

## Open questions

1. FUT.GG response: scope, format, terms, retention, cost.
2. Do EA Ratings Database team IDs equal Ultimate Team `teamid` values? This
   could be checked manually with the user's own cards.
3. Is `skillmoves` stars − 1? The real sample has codes 0–4, with GKs at 0,
   which is consistent but unverified. One in-game observation per code
   would settle it.
4. How are Evolutions represented in club data (new `resourceId`, extra
   fields)? Still unseen in an export.

## Sources

- EA Ratings Database: https://www.ea.com/games/ea-sports-fc/ratings (read 2026-12-05)
- EA User Agreement (May 14, 2026): https://www.ea.com/legal/user-agreement (read; §2, §7)
- EA, What are PlayStyles (FC 27): https://www.ea.com/games/ea-sports-fc/fc-27/news/what-are-playstyles (search summary: 36 PlayStyles in six categories)
- EA forum, Full FC 27 player database: https://forums.ea.com/blog/ea-sports-fc-game-info-hub-en/full-fc-27-player-database/13662296 (403; search summary)
- FUT.GG terms: https://www.fut.gg/terms/ (403)
- FUTBIN terms: https://www.futbin.com/terms (403)
- Parse.bot FUTBIN listing: https://parse.bot/marketplace/1b6234f9-0dfb-4cca-99b4-2d6d37aec6a7/futbin-com-api (search summary)
- Sportmonks, SoFIFA customer story: https://www.sportmonks.com/customers/sofifa/ (search summary)
- Baselight mirror, Kaggle FC 25 dataset: https://baselight.app/u/kaggle/dataset/nyagami_ea_sports_fc_25_database_ratings_and_stats (search summary)
- Recharge.com FC 27 database (unofficial, "not affiliated with or endorsed by EA SPORTS"): https://www.recharge.com/blog/en-gb/fc-27-player-ratings-database (search summary)
