# Adult (18+) Category Integration — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give each 18+ source a native, browsable category page (full list, pagination, filters) using their JSON API where one exists and scraping only where it does not.

**Architecture:** A main-process data module normalizes Pornhub/Eporner/JavHD (API) and Viet69/XvidVN (HTML scrape) into `{items,hasMore,tags}` behind one IPC. A renderer `AdultCategoryPage` renders it in a grid with infinite scroll; Home source rows open it. All adult data stays behind the existing unlock and out of watch history.

**Tech Stack:** Electron main (`net.fetch`), React 18, Vite. Node built-in `node:test` for pure parser tests (no new dependency).

**Spec:** `docs/superpowers/specs/2026-12-05-adult-category-design.md`

## Global Constraints
- Scrape only sources with no usable JSON API (`viet69`, `xvidvn`). API for `pornhub`, `eporner`, `javhd`.
- Every network/scrape path is wrapped so a failure returns an empty result; it must never throw into the UI or block Home.
- All remote fetches run in the main process (`net.fetch`), never the renderer (CORS).
- 18+ rows only render in adult mode; adult content never enters history/continue-watching.
- `npx vite build` must pass; main files must pass `node --check`.

## Review Focus
- A scraper breaking (site HTML changes) yields an empty row, not a crash or an infinite spinner.
- A dead source/network returns empty and the other sources still render.
- A video with a missing/invalid `playUrl` is still safe to click (opens nothing, no error).
- Adult mode off → no adult fetch and no adult rows/history.
- Paging at the end (`hasMore=false`) stops requesting more.

---

### Task 1: Pure parsers and normalizers (with tests)

**Files:**
- Modify: `src/ipc/adult.js` (add exported pure helpers; keep `register`)
- Create: `tests/adult-parse.test.js`

**Interfaces:**
- Produces (exported from `src/ipc/adult.js` as `_internal`):
  - `normalizePornhub(json) -> item[]` where `item = {id:string,title:string,thumb:string,playUrl:string}`; `playUrl = "https://www.pornhub.com/embed/" + id`.
  - `normalizeEporner(json) -> item[]`; `playUrl = "https://www.eporner.com/embed/" + id`.
  - `parseXvidVN(html) -> item[]`; id from `href="/video.<id>/..."`, thumb from img `data-src|data-thumb|src`, title from anchor/img `title|alt`; `playUrl = "https://xvideovn.com/embedframe/" + id`.
  - `parseViet69(html) -> item[]`; find anchors that contain an `img.viedn.net/uploads` thumb; `playUrl` = the anchor href (absolute against `https://viet69.be`); `id` = slug from that href.

- [ ] **Step 1: Write failing tests**

```js
const test = require("node:test");
const assert = require("node:assert");
const { _internal } = require("../src/ipc/adult.js");

test("normalizePornhub maps videos to items with embed", () => {
  const out = _internal.normalizePornhub({ videos: [{ video_id: "abc123", title: "T", default_thumb: "http://t/x.jpg" }] });
  assert.deepStrictEqual(out[0], { id: "abc123", title: "T", thumb: "http://t/x.jpg", playUrl: "https://www.pornhub.com/embed/abc123" });
});

test("normalizeEporner maps videos", () => {
  const out = _internal.normalizeEporner({ videos: [{ id: "MLz", title: "E", default_thumb: { src: "http://e/y.jpg" } }] });
  assert.strictEqual(out[0].playUrl, "https://www.eporner.com/embed/MLz");
  assert.strictEqual(out[0].thumb, "http://e/y.jpg");
});

test("parseXvidVN extracts id/thumb/title", () => {
  const html = `<a href="/video.ommvflh0248/slug" title="Tieu de"><img data-src="http://x/t.jpg" alt="Alt"></a>`;
  const out = _internal.parseXvidVN(html);
  assert.strictEqual(out[0].id, "ommvflh0248");
  assert.strictEqual(out[0].thumb, "http://x/t.jpg");
  assert.strictEqual(out[0].playUrl, "https://xvideovn.com/embedframe/ommvflh0248");
});

test("parseViet69 uses viedn thumbnails + absolute href", () => {
  const html = `<a href="/em-gai-xinh/"><img src="https://img.viedn.net/uploads/2026/12/em-gai-xinh.jpg?width=500"></a>`;
  const out = _internal.parseViet69(html);
  assert.strictEqual(out[0].thumb, "https://img.viedn.net/uploads/2026/12/em-gai-xinh.jpg?width=500");
  assert.strictEqual(out[0].playUrl, "https://viet69.be/em-gai-xinh/");
});

test("parsers tolerate junk without throwing", () => {
  assert.deepStrictEqual(_internal.normalizePornhub(null), []);
  assert.deepStrictEqual(_internal.parseXvidVN(""), []);
  assert.deepStrictEqual(_internal.parseViet69("<div></div>"), []);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `node --test tests/adult-parse.test.js`
Expected: FAIL — `_internal` undefined / functions missing.

- [ ] **Step 3: Implement the helpers** in `src/ipc/adult.js` (pure functions, no `net` calls). Deduplicate by `id`; skip entries without a usable thumb or id; decode HTML entities in titles; wrap each parser body in try/catch returning `[]`. Export via `module.exports._internal`.

- [ ] **Step 4: Run to verify it passes**

Run: `node --test tests/adult-parse.test.js`
Expected: PASS (5/5).

- [ ] **Step 5: (optional) Commit** — skip if the owner prefers no commits this session.

---

### Task 2: Network fetchers, `browse`, IPC, preload

**Files:**
- Modify: `src/ipc/adult.js`, `index.js`, `preload.js`

**Interfaces:**
- Consumes: Task 1 helpers.
- Produces:
  - `async function browse(source, { page = 1, tag = null } = {})` returning `{ items: item[], hasMore: boolean, tags?: string[] }` for `source` in `pornhub|eporner|javhd|viet69|xvidvn`. Pornhub and Eporner paginate; `pornhub` uses `?search=&page=N[&tags[]=tag]`; `eporner` uses `/api/v2/video/search/?per_page=30&page=N[(query/order)]`; `xvidvn`/`viet69` fetch HTML for the requested page (xvidvn `?p=N`, viet69 `/page/N/`); `javhd` single block, `hasMore=false`.
  - IPC handler `"adult-browse"` with args `{ source, page, tag }` returning the same shape.
  - Preload: `adultBrowse: (args) => ipcRenderer.invoke("adult-browse", args)`.

- [ ] **Step 1: Implement `fetchJson`/`fetchHtml`** in `adult.js` using `net.fetch` with a desktop UA and a 12s AbortController timeout; return null on non-2xx/throw.
- [ ] **Step 2: Implement `browse`** per source, calling Task 1 parsers; compute `hasMore` from result size (e.g., `items.length >= 20`) except `javhd` (false). Catch-all returns `{items:[],hasMore:false}`.
- [ ] **Step 3: Wire IPC + preload.** Register `ipcMain.handle("adult-browse", ...)` in `register()`; add `adultBrowse` to `preload.js`. `index.js` already requires+registers `adultIpc`.
- [ ] **Step 4: Verify**

Run: `node --check src/ipc/adult.js && node --check index.js && node --check preload.js`.
Then a main-process smoke via a throwaway electron script (no repo file) calling `browse("pornhub",{page:1})` and `browse("xvidvn",{page:1})` — expect non-empty items. Expected: both return items or empty without throwing.

---

### Task 3: AdultCategoryPage + Home wiring

**Files:**
- Create: `src/pages/AdultCategoryPage.jsx`
- Modify: `src/pages/HomePage.jsx`, `src/App.jsx`, `src/styles/global.css`

**Interfaces:**
- Consumes: `window.electron.adultBrowse({source,page,tag})`.
- Produces:
  - `AdultCategoryPage` props `{ source, title, onBack }`; renders grid of `{id,title,thumb,playUrl}`, infinite scroll via `IntersectionObserver` on a sentinel, optional tag chips (`tags`), and on card click opens `playUrl` via `window.electron.openPipWindow(playUrl, title, null)` with `openExternal` fallback.
  - App: new page `"adultCategory"`; render `<AdultCategoryPage source={selected.source} title={selected.title} onBack={navigateBack} />`; pass `onOpenAdultCategory={(src,title)=>navigate("adultCategory",{source:src,title})}` to HomePage.
  - Home: for each source `[pornhub, eporner, javhd, viet69, xvidvn]`, render an `AdultRow` preview fetched from `adultBrowse({source,page:1})` when adult mode is on; its title opens the category via `onOpenAdultCategory`. Remove the old hardcoded Xvideos scrape/`ADULT_SITES` native assumption; keep site tiles only for sources that fail, if desired. Keep TMDB "Phim 18+" row.

- [ ] **Step 1: Build `AdultCategoryPage`** (grid + infinite scroll + tags + back). Reuse `.cards-grid`/`.nf-card`-style visuals; card shows thumb + title; click opens pip.
- [ ] **Step 2: Add App route + prop** for `adultCategory` and `onOpenAdultCategory`.
- [ ] **Step 3: Rework Home adult section** to preview each source via `adultBrowse` and open the category page; remove dead scrape-only code paths.
- [ ] **Step 4: Verify**

Run: `npx vite build` (expect success). Manual: unlock (logo 5x), open a source row → category grid loads, scroll loads more, click plays, back returns; adult content absent from Library/Continue after playing.

---

## Self-Review
- Spec coverage: API sources (Task 2), scrape sources (Task 1/2), native category page (Task 3), Home titles open it (Task 3), no-history + gating retained (Task 3 reuses existing `_adult`/`addHistory`). Covered.
- Type consistency: `browse`/`adultBrowse` return `{items,hasMore,tags}` consistently; item shape identical across sources.
- Proportion: plan carries decisions/signatures, bodies left to implementer.
