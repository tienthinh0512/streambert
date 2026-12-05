# Adult (18+) category integration — design

Date: 2026-12-05
Status: approved (short design)

## Intent / why
The hidden 18+ section currently shows only thin preview rows (Pornhub 30, JavHD 8, Xvideos 24) and row titles do not open a full catalogue like the movie rows do. The owner wants each 18+ site to be browsable in-app like a native category (full list, pagination, category filters), using each site's API where it exists and scraping only where it does not.

## Goals
- A native `AdultCategoryPage`: grid of videos, infinite scroll (pagination), category/tag chips where the source supports them, sort, back.
- Each adult source row on Home opens this page when its title is clicked (same pattern as movie rows).
- Data via API where available: Pornhub (paginated + `tags[]`), Eporner (`/api/v2/video/search` paginated + order), JavHD (small `content_block`, no pagination).
- Scrape only for sources without a usable JSON API: Viet69 (`viet69.be/page/N/`) and XvidVN (`xvideovn.com`).
- Clicking a video plays it in-app (embed for Pornhub/Eporner/XvidVN; open the video page in-app for Viet69).
- Keep existing behaviour: hidden behind adult mode (logo 5x / Ctrl-Alt-A / settings), 18+ content never recorded in history/continue-watching, all-request data fetched in the main process (no CORS).

## Non-goals / anti-goals
- Not translating source titles.
- Not mirroring entire sites; only catalogue browse + play.
- Failure that breaks the rest of the app, or a scraper change silently emptying every row and blocking Home.

## Constraints
- Pornhub webmasters API supports `page` and `tags[]`.
- Eporner has a public JSON API (pagination, order).
- JavHD API returns only a small set, no pagination.
- Viet69 is WordPress with REST disabled; only HTML listing pages (`/page/N/`).
- XvidVN runs on the Xvideos platform (no JSON API); HTML per `/video.{id}`.
- Scrapers are fragile; must degrade to an empty row, never throw into the UI.

## Approaches considered
- A: API-only native — Viet69/Xvideos VN cannot be native (no JSON).
- B: scrape everything — fragile even for sites that have APIs.
- C (chosen): API where available, scrape only for sources without an API. Balances coverage and stability.

## How it will be built (decided)
- Extend `src/ipc/adult.js` with a unified `browse(source, { page, tag })` → `{ items:[{id,title,thumb,playUrl}], hasMore, tags? }`; implement API fetchers (Pornhub, Eporner, JavHD) and HTML scrapers (Viet69, XvidVN). IPC `adult-browse` + preload exposure. All fetches in main process via `net.fetch`, wrapped in try/catch returning empty results.
- Add `AdultCategoryPage` (grid + infinite scroll + tag chips + sort + back), reusing the app's card/grid styling; clicking a card opens `playUrl` in the in-app window (embed or video page).
- Home: adult source rows show a page-1 preview; row titles open `AdultCategoryPage` for that source. Keep the TMDB "Phim 18+" row and the unlock/no-history behaviour.

## Left to the builder
- Exact scrape selectors for Viet69 and XvidVN, and image URL normalization.
- Per-source play URL derivation (embeds vs video page) and handling of sources that fail.
- Tag/category list sourcing per API.
