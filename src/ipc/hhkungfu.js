// ── IPC: HHKungFu (hhkungfu.ee) ──────────────────────────────────────────────
// Vietnamese donghua catalogue on the "Halim" WordPress theme. No public API.
//   GET /?s=<title>                 → search page, series cards (thumbnail-link)
//   GET /<series>                   → series page, episode links
//                                     (/watch-<slug>/tap-<n>-sv<k>.html)
//   GET /watch-<slug>/tap-…-sv1.html → watch page
//
// The watch page loads its player over AJAX (player.php) and drops a public
// embed (streamfree.vip) into the page with a correct Referer. That embed plays
// without an account, so we simply hand the watch URL to the app's webview and
// let the site mount its own player. A matching siteTweaks rule strips the page
// chrome so only the player is visible.
//
// The episode page carries the requested tap in its URL, so loading that exact
// URL plays that episode — no login, no VIP.

const { net } = require("electron");
const log = require("./logger").create("source:hhkungfu");

const BASE = "https://hhkungfu.ee";
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

const doFetch = (url, init) =>
  net && typeof net.fetch === "function" ? net.fetch(url, init) : fetch(url, init);

async function fetchText(url, { referer, timeout = 15000 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const headers = {
      "User-Agent": USER_AGENT,
      Accept: "text/html,application/xhtml+xml",
      "Accept-Language": "vi,en;q=0.9",
    };
    if (referer) headers.Referer = referer;
    const res = await doFetch(url, { headers, redirect: "follow", signal: ctrl.signal });
    if (!res.ok) throw new Error(`hhkungfu HTTP ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

// ── Text helpers ─────────────────────────────────────────────────────────────

function norm(s) {
  return String(s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function decodeEntities(s) {
  return String(s)
    .replace(/&#0?39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function explicitSeason(text) {
  const n = norm(text);
  const m = n.match(/(?:phan|season|ss)\s*0?(\d{1,2})\b/);
  if (m) return parseInt(m[1], 10);
  const m2 = n.match(/\b(\d{1,2})\s*$/);
  return m2 ? parseInt(m2[1], 10) : null;
}

// ── Search ───────────────────────────────────────────────────────────────────

// The site's HTML search drops results when the query contains ":" (it returns
// zero hits for the movie's exact title). The WP REST endpoint tokenises the
// same query and strips the colon fine, so search through REST instead.
async function restSearch(query) {
  const url =
    `${BASE}/wp-json/wp/v2/posts?search=${encodeURIComponent(query)}` +
    "&_fields=id,slug,title&per_page=20";
  let list;
  try {
    list = JSON.parse(await fetchText(url, { referer: BASE + "/" }));
  } catch {
    return [];
  }
  if (!Array.isArray(list)) return [];
  return list
    .filter((x) => x && x.slug && x.title)
    .map((x) => ({
      title: decodeEntities(x.title.rendered || ""),
      url: `${BASE}/${x.slug}`,
    }));
}

async function searchSeries(title) {
  // Drop punctuation that breaks the site's search, keep diacritics (the
  // catalogue is Vietnamese and needs them).
  const cleaned = title
    .replace(/[:：\-–—|/\\]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const beforeColon = title.split(/[:：]/)[0].trim();
  const words = cleaned.split(" ").filter(Boolean);
  const queries = [
    cleaned,
    beforeColon,
    words.length > 3 ? words.slice(-3).join(" ") : null,
  ];
  const tried = new Set();
  const merged = [];
  const seen = new Set();
  for (const q of queries) {
    if (!q || tried.has(q)) continue;
    tried.add(q);
    const list = await restSearch(q);
    for (const it of list) {
      if (seen.has(it.url)) continue;
      seen.add(it.url);
      merged.push(it);
    }
    if (merged.length) break; // first query that yields candidates is enough
  }
  return merged;
}

function rankSeries(list, title, season, isMovie) {
  const wanted = norm(title);
  if (!wanted) return list;
  const scored = [];
  for (const it of list) {
    const n = norm(it.title);
    let score = 0;
    if (n === wanted) score = 100;
    else if (n.includes(wanted) || wanted.includes(n)) score = 30;
    // token overlap with the requested title (distinguishes "Song Đế Chi Chiến"
    // from the numbered "Phần N" seasons)
    const tokens = new Set(wanted.split(" "));
    const hits = n.split(" ").filter((w) => w && tokens.has(w)).length;
    score += hits * 8;
    if (!score) continue;
    const isMovieLike = /\b(ova|movie|dien anh)\b/.test(n);
    if (isMovie) {
      if (isMovieLike) score += 25;
      const cs = explicitSeason(it.title);
      if (cs) score -= 10;
    } else if (isMovieLike) {
      score -= 15;
    }
    const cs = explicitSeason(it.title);
    if (season && cs === season) score += 30;
    else if (season && cs && cs !== season) score -= 30;
    scored.push({ it, score });
  }
  return scored.sort((a, b) => b.score - a.score).map((x) => x.it);
}

// ── Episodes ─────────────────────────────────────────────────────────────────

// /watch-<slug>/tap-<code>-sv<k>.html where <code> is a number ("220"), a
// numbered OVA ("100-ova1") or a single full movie ("full").
function parseEpisodes(html) {
  const numeric = new Map(); // "220" -> { url, ova, sv }
  let fullUrl = null;
  const re =
    /href="(https:\/\/hhkungfu\.ee\/watch-[^"]+\/tap-(.+?)-sv([0-9])\.html)"/g;
  let m;
  while ((m = re.exec(html))) {
    const url = m[1];
    const code = m[2];
    const sv = parseInt(m[3], 10);
    const numMatch = code.match(/^([0-9]+)(?:-ova([0-9]+))?$/);
    if (numMatch) {
      const num = numMatch[1];
      const ova = numMatch[2] ? 1 : 0;
      const cur = numeric.get(num);
      if (!cur || cur.ova > ova || (cur.ova === ova && sv < cur.sv)) {
        numeric.set(num, { url, ova, sv });
      }
    } else if (!fullUrl) {
      // e.g. "full" — a one-part movie
      fullUrl = url;
    }
  }
  return { numeric, fullUrl };
}

function pickEpisode(eps, episodeNumber, isMovie) {
  const { numeric, fullUrl } = eps;
  if (isMovie && fullUrl) return fullUrl;
  const nums = [...numeric.keys()].sort((a, b) => parseFloat(a) - parseFloat(b));
  if (!nums.length) return fullUrl;
  const oneBased = nums.some((x) => parseFloat(x) === 1);
  if (oneBased) {
    const want = String(episodeNumber);
    for (const num of nums) {
      if (num === want || parseFloat(num) === Number(want)) {
        return numeric.get(num).url;
      }
    }
  }
  const idx = Math.max(0, (Number(episodeNumber) || 1) - 1);
  const pick = nums[idx] ?? nums[nums.length - 1];
  return pick != null ? numeric.get(pick).url : fullUrl;
}

// ── Resolve ──────────────────────────────────────────────────────────────────

async function resolve(args = {}, report = () => {}) {
  try {
    const title = String(args.title || "").slice(0, 300).trim();
    if (!title) return { ok: false, error: "Missing title" };
    const isMovie = args.isMovie === true;
    const season = Number(args.seasonNumber) || 1;
    const episodeNumber = Number(args.episodeNumber) || 1;

    report("search");
    const results = await searchSeries(title);
    const ranked = rankSeries(results, title, season, isMovie);
    log.info("search", {
      title,
      season,
      isMovie,
      candidates: ranked.slice(0, 5).map((r) => r.title),
    });
    if (!ranked.length) {
      return { ok: false, error: "Không tìm thấy trên HHKungFu: " + title };
    }

    report("episodes");
    const series = ranked[0];
    const seriesHtml = await fetchText(series.url, { referer: BASE + "/" });
    const episodes = parseEpisodes(seriesHtml);
    if (!episodes.numeric.size && !episodes.fullUrl) {
      return { ok: false, error: "Không có tập trên HHKungFu: " + series.title };
    }
    const watchUrl = pickEpisode(
      episodes,
      isMovie ? 1 : episodeNumber,
      isMovie,
    );
    log.info("episode", {
      series: series.title,
      url: watchUrl,
      numericCount: episodes.numeric.size,
      hasFull: !!episodes.fullUrl,
    });
    if (!watchUrl) {
      return { ok: false, error: `Không có tập ${episodeNumber} trên HHKungFu` };
    }
    report("stream");
    // The watch page mounts the public player itself (with the right Referer
    // for streamfree.vip). siteTweaks strips everything except the player.
    return {
      ok: true,
      url: watchUrl,
      sourceName: "HHKungFu",
      matchedTitle: series.title,
      searchTitle: title,
    };
  } catch (e) {
    log.error("resolve failed", { error: String(e?.message || e) });
    return { ok: false, error: String(e?.message || e).slice(0, 200) };
  }
}

module.exports = {
  resolve,
  _internal: { norm, searchSeries, rankSeries, parseEpisodes, pickEpisode },
};
