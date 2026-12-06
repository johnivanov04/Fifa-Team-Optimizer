# Integration Research: Full-Club Synchronization

_Researched 2026-12-01; updated 2026-12-05. Re-verify before acting on it: this area is changing quickly._

## Question

How can this application obtain a user's **entire** FC 27 Ultimate Team club
automatically, through a method that is permitted, without manual player entry
or screenshot recognition?

## Bottom line

**No permitted automatic sync is available to this application today.**

- EA's official FC Community API exists, but access is limited to three
  approved partners, and EA states it is not accepting requests from others.
- Those partners can import full clubs into their own sites. None of the
  pages we could read offers an export or a third-party API.
- EA's User Agreement prohibits third-party programs that collect information
  from or through the game, which rules out building our own interception or
  automation.

The application therefore ships a provider architecture with **user-supplied
local files** as the only working source, and a slot for an authorized provider
once one exists.

## Update 2026-12-05

Reported by the user; these are first-hand project results, not web research.

| Development                                                                                               | Consequence                                                                                                                                                                                                                                                                                |
| --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| EA's standard **and** additional data access requests did not include Ultimate Team inventory.            | The DSAR route (Section 4) is **closed** as a club source. Open question 1 is answered: no.                                                                                                                                                                                                |
| FUT.GG successfully synchronized the user's full club.                                                    | Confirms that partner whole-club sync works for FC 27. It does not give **us** access.                                                                                                                                                                                                     |
| The user's FUT.GG shared-club URL opens without authentication; the public inventory spans 21 pages.      | Public reachability is **not** permission. Fetching those pages from code would be automated collection from a partner site, which is out of scope (and FUT.GG's terms are unverified: 403 to automated reads). The application does not fetch, parse or document scraping of these pages. |
| The user contacted FUT.GG's parent company about authorized developer access, exports and data licensing. | This is now the **primary** path for both club sync and card metadata. Awaiting a response. No provider is built until an agreement defines the format and terms.                                                                                                                          |

**Status:** live full-club synchronization remains **blocked** (Phase 1B).

## Evidence levels

- **Confirmed:** read directly on the primary source (quoted).
- **Reported:** found only in secondary sources or search-engine summaries;
  the primary page was unreachable.
- **Unknown:** no source found; listed as an open question.

## 1. EA FC Community API

Primary source: [Pitch Notes: FC 26 Community API Update](https://www.ea.com/games/ea-sports-fc/news/pitch-notes-fc26-community-api-update),
published 27 July 2026, read directly.

| Finding                                                                                                                                                                                                   | Level                                                         |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| The FC Community API lets approved sites "access certain EA SPORTS FC™ account data to help support features on their platforms."                                                                         | Confirmed                                                     |
| Data at launch: "Ultimate Team data such as players, formations, tactics, and more. Additional data types may become available as the program evolves."                                                   | Confirmed                                                     |
| Partners: FUT.GG, FUTBIN, FUTWIZ, "the only three approved websites at this time."                                                                                                                        | Confirmed                                                     |
| On other sites: "We are not accepting requests at this time." No application process, developer portal or timeline is published.                                                                          | Confirmed                                                     |
| Consent model: the user completes "a secure EA login flow" and grants "permission to make specific requests to FC services on your behalf." Partners "do not receive your EA password."                   | Confirmed                                                     |
| Retention: partners "may retain pulled account specific data for up to 28 days." Data the user saves on a partner site falls under that site's policies.                                                  | Confirmed                                                     |
| Warning: an EA login flow on any other site "claiming to offer FC API access … should not be trusted."                                                                                                    | Confirmed                                                     |
| The article is titled for FC 26 and does not mention FC 27. Partner pages (below) describe FC 27 club sync, so the program appears to have carried over.                                                  | Confirmed (FC 26 title); FC 27 coverage reported via partners |
| Whether "players" means the user's full owned card inventory. EA's article does not say.                                                                                                                  | Unknown from EA; partners claim whole-club sync               |
| The protocol (e.g. OAuth), endpoints, rate limits and scopes. None are published.                                                                                                                         | Unknown                                                       |
| EA help article [Connect your EA Account to FC community sites](https://help.ea.com/en/articles/ea-sports-fc/community-api/). It timed out twice; a search summary says it lists the same three partners. | Reported                                                      |
| An EA Direct post on X ([link](https://x.com/EASFCDirect/status/2081782408869724622)) names FUT.GG and FUTWIZ at launch. One secondary summary says FUTBIN followed a day later.                          | Reported                                                      |

**Implication:** our application cannot obtain Community API access. A
partner's access does not extend to us, and the API cannot be called on a
user's behalf from our code. We must not imitate the EA login flow, which EA
explicitly warns users about.

## 2. Approved partners' club import

| Partner                                                                                    | What we found                                                                                                                                                                                                                                                               | Level     |
| ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| **FUT.GG** ([GG Club](https://www.fut.gg/gg-club/), read directly; title references FC 27) | "Bring your whole club with you: squads, Evolutions, players, tactics and stats, synced straight from EA SPORTS FC™." "As an approved EA community partner, we connect through EA's official system." **No export, download, or third-party API is mentioned.**             | Confirmed |
| **FUTBIN** ([My Club](https://www.futbin.com/27/my-club), HTTP 403 to automated fetch)     | Search summaries: link the EA account, press "Import my club", import completes within minutes, re-import after a cooldown, labelled beta. A FUTBIN post ([X](https://x.com/FUTBIN/status/2103514870628876499)) says: "Import your entire FC 27 Club". No export was found. | Reported  |
| **FUTWIZ** ([Squad Sync](https://www.futwiz.com/futwiz-sync), HTTP 403 to automated fetch) | Search summaries: connect the EA account through the official API, squads import automatically, re-sync any time, free account required. No export was found. Older FUTWIZ Sync pages describe a legacy Chrome extension that read the Web App; they are historical.        | Reported  |

**Implication:** partners can import a user's full club into **their** sites.
We found no supported way to get that data **out** to another application. Any
such route would need an explicit agreement with a partner, and would be
subject to EA's 28-day retention rule and the partner's own terms. We must not
scrape partner sites: FUTBIN and FUTWIZ actively block automated access, and
a third-party project reports the same for FUTBIN.

## 3. EA terms relevant to other integration methods

Source: [EA User Agreement](https://tos.ea.com/legalapp/WEBTERMS/US/en/PC/), "Last Updated: May 14, 2026", read directly. Sections 1–14 were verified verbatim; Sections 15–17 were not verified.

- §2 License: "You may not reverse engineer or attempt to extract or
  otherwise use source code or other data from EA Services, unless expressly
  authorized by EA or permitted by law."
- §7.C defines an "Unauthorized Third-Party Program" to include one that
  "intercepts, 'mines', or otherwise collects information from or through the
  game", or that lets users bypass or modify "the game interface … in any way
  not expressly authorized by EA". EA may terminate the license and account.
- §1: "You are responsible for the activity on your EA Account; it's yours,
  don't share it." This rules out collecting user credentials.
- An explicit ban on "bots", "automation" or "scraping" was not found
  verbatim. §2 and §7.C cover that ground in substance.
- FC Ultimate Team–specific rules on the Web App or Companion App and
  third-party tools could not be read (help.ea.com timed out).

**Implications:**

- Automated Web App requests, browser extensions that intercept Web App
  traffic, credential or cookie collection, and partner-site scraping are
  **out of scope**. They fall within §2 or §7.C, or EA's explicit warning.
- **Manually saving one's own Web App response** (how
  `data/club_sample.json` was obtained) is not automation, but it is
  arguably "extracting data from EA Services". Whether EA treats it as
  permitted is **unconfirmed**. The application accepts such files, but it does
  not produce them, automate them, or instruct users to capture them. Users
  should make their own judgement. A single Web App response also covers only
  part of a club (the sample holds 91 of 554 cards).

## 4. User's statutory data access (DSAR)

- EA's help article [How to access your EA Account data](https://help.ea.com/en/articles/ea-account/access-your-ea-account-data/)
  (reported via search summary) describes Account settings → Security and
  Privacy → "Download your EA data", delivered as **HTML**, usually within
  two hours. Fuller requests go through EA Help or the
  [privacy portal](https://www.ea.com/legal/privacy-portal).
- **Update 2026-12-05:** the user's standard and additional data access
  requests did **not** include Ultimate Team club inventory. This route
  does not provide club data.
- This is the one route that is clearly permitted, because it rests on the
  user's legal right to their own data. It is slow (manual and periodic), and
  its suitability depends entirely on its contents.

## 5. Licensed FC 27 player databases (Phase 2 input)

Superseded by the fuller evaluation in [metadata-research.md](metadata-research.md).

| Finding                                                                                                                                                                                                                                                                                       | Level    |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| No official EA developer portal or licensed player-data API was found. A third-party directory ([apis.io](https://apis.io/providers/electronic-arts/)) lists only the Community API.                                                                                                          | Reported |
| Community datasets exist, e.g. [Kaggle EAFC26 Player Database](https://www.kaggle.com/datasets/flynn28/eafc26-player-database) (GPL-3 label applied by the uploader) and tools that parse game files. None shows a licence **from EA** or the rights holders (leagues, clubs, player unions). | Reported |
| FC 27 licensing terms, pricing or rights-holder agreements for ratings data.                                                                                                                                                                                                                  | Unknown  |

**Implication:** a dataset's open-source licence label does not mean the
underlying data is cleared. Name or metadata enrichment for IDs (leagues,
PlayStyles, roles) needs a deliberate licensing decision in Phase 2. Until
then, keep raw IDs and consider a user-supplied mapping file.

## Recommendations

1. **Now (implemented):** local file import through the `ClubDataProvider`
   abstraction, with snapshots, completeness tracking and conservative
   diffing (a partial import never implies removals). Supports multi-file
   imports so overlapping exports merge correctly.
2. ~~Ask the user to test the DSAR export once.~~ **Done (2026-12-05):**
   neither the standard nor the additional request included Ultimate Team
   inventory. No `DsarExportProvider` will be built.
3. **Contact EA** (Community API program) to register interest. There is no
   application process, so this is outreach only. Monitor the Pitch Notes and
   help page for changes.
4. **Partner agreement (in progress).** FUT.GG's parent company has been
   contacted about developer access, exports and data licensing. Awaiting a
   response. Treat it as a business and legal question, not an engineering
   task. Until an agreement exists, the public shared-club page must not be
   collected automatically.
5. **Do not build:** Web App automation, interception extensions, credential
   or cookie handling, partner scraping, or any imitation of the EA login
   flow.
6. **Phase 2:** decide on a licensed (or user-supplied) metadata source before
   decoding IDs. See [metadata-research.md](metadata-research.md).

## Open questions

1. ~~Does EA's "Download your EA data" export include Ultimate Team club
   items?~~ No (user's standard and additional requests, 2026-12-05).
2. Will EA open the Community API to more developers, and on what terms?
3. Would any partner offer a user-consented export or data-sharing agreement?
   FUT.GG's parent company was contacted; response pending.
4. Do FUT.GG's terms permit any reuse of shared-club pages (for example a
   manual, user-initiated export)? Unverified: the terms page refused
   automated reads.
5. Does EA consider manually saved Web App responses for personal analysis
   acceptable under §2?
6. Which FC Ultimate Team–specific rules on third-party tools are published on
   help.ea.com? The site was unreachable during this research.

## Sources

- EA, Pitch Notes: FC 26 Community API Update: https://www.ea.com/games/ea-sports-fc/news/pitch-notes-fc26-community-api-update (read)
- EA Help, Connect your EA Account to FC community sites: https://help.ea.com/en/articles/ea-sports-fc/community-api/ (timed out; search summary only)
- EA SPORTS FC Direct on X: https://x.com/EASFCDirect/status/2081782408869724622 (search summary)
- FUT.GG GG Club: https://www.fut.gg/gg-club/ (read)
- FUTBIN My Club: https://www.futbin.com/27/my-club (403; search summary)
- FUTBIN on X: https://x.com/FUTBIN/status/2103514870628876499 (search summary)
- FUTWIZ Squad Sync: https://www.futwiz.com/futwiz-sync (403; search summary)
- EA User Agreement: https://tos.ea.com/legalapp/WEBTERMS/US/en/PC/ (read, §1–14 verbatim)
- EA Help, How to access your EA Account data: https://help.ea.com/en/articles/ea-account/access-your-ea-account-data/ (search summary)
- EA Privacy portal: https://www.ea.com/legal/privacy-portal (search result)
- apis.io, Electronic Arts: https://apis.io/providers/electronic-arts/ (search summary)
- Kaggle, EAFC26 Player Database: https://www.kaggle.com/datasets/flynn28/eafc26-player-database (search summary)
- culturageek.com.ar, FUTBIN FC 27 account linking (secondary): https://culturageek.com.ar/futbin-fc-27-vincular-cuenta/
