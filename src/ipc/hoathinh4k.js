// ── IPC: HoaHinh4K (hoathinh4k9.top) ─────────────────────────────────────────
// Vietnamese 4K donghua ("hoạt hình") catalogue. WordPress site, no public API.
//   GET /?s=<title>        → search page, series cards (title + category link)
//   GET /<series>          → series page, episode list (tap-<n>-….html links)
//   GET /tap-<n>-….html    → episode page; non-VIP episodes embed the player
//                            (player.cloudbeta.win | iframe.mediadelivery.net)
//
// The player embeds are public and play WITHOUT an account, even though the
// site gates the episode behind a "VIP" notice in its own UI. So the "hack":
// scrape the episode page, pull the real embed URL out of the .video iframe and
// load that embed in the app's webview directly (the embed handles CloudBeta's
// encrypted HLS by itself — we never need to decrypt it).
//
// When the base server is VIP-gated we retry the 4K/60fps server; whichever
// returns an embed first wins. If both are gated we let the app fail over.

const { net } = require("electron");
const log = require("./logger").create("source:hoathinh4k");

const BASE = "https://hoathinh4k9.top";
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
    if (!res.ok) throw new Error(`hoathinh4k HTTP ${res.status}`);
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

// Series cards on the search page carry title="<series name>" + href="<category>".
// Skip episode posts (tap-…) and any non-site links.
function parseSeriesResults(html) {
  const out = [];
  const seen = new Set();
  const re = /<a\b([^>]*)>/g;
  let m;
  while ((m = re.exec(html))) {
    const attrs = m[1];
    const href = (attrs.match(/href="([^"]+)"/) || [])[1];
    const title = (attrs.match(/title="([^"]+)"/) || [])[1];
    if (!href || !title) continue;
    if (!href.startsWith(BASE + "/")) continue;
    const path = href.slice(BASE.length);
    if (!/^\/[a-z0-9-]+$/i.test(path)) continue;
    if (path.includes("/tap-")) continue;
    if (seen.has(href)) continue;
    seen.add(href);
    out.push({ title: decodeEntities(title), url: href });
  }
  return out;
}

function rankSeries(list, title, season, isMovie) {
  const wanted = norm(title);
  if (!wanted) return list;
  const scored = [];
  for (const it of list) {
    const n = norm(it.title);
    let score = 0;
    if (n === wanted) score = 100;
    else if (n.includes(wanted) || wanted.includes(n)) score = 60;
    else continue;
    // Movie entries are tagged "(Movie) …" on the site.
    if (isMovie && /\bmovie\b/.test(n)) score += 25;
    if (!isMovie && /\bmovie\b/.test(n)) score -= 15;
    // Prefer the requested season/part when the catalogue splits by "Phần N".
    const cs = explicitSeason(it.title);
    if (season && cs === season) score += 30;
    else if (season && cs && cs !== season) score -= 30;
    scored.push({ it, score });
  }
  return scored.sort((a, b) => b.score - a.score).map((x) => x.it);
}

// ── Episodes ─────────────────────────────────────────────────────────────────

// Episode anchors look like /tap-220-<slug>.html?type_server=4k-30fps
function parseEpisodes(html) {
  const map = new Map(); // "220" -> base tap url (no query)
  const re = /href="(https:\/\/hoathinh4k9\.top\/tap-[^"?#]+\.html)/g;
  let m;
  while ((m = re.exec(html))) {
    const url = m[1];
    const num = (url.match(/\/tap-([0-9]+(?:-[0-9]+)?)-/) || [])[1];
    if (!num) continue;
    if (!map.has(num)) map.set(num, url);
  }
  return map;
}

function pickEpisode(map, episodeNumber) {
  const nums = [...map.keys()].sort((a, b) => parseFloat(a) - parseFloat(b));
  if (!nums.length) return null;
  // If the catalogue is 1-based (its lowest episode is 1), the tap number is the
  // episode number. Otherwise numbering is absolute across parts → use the
  // requested episode's ordinal position within this series instead.
  const oneBased = nums.some((x) => parseFloat(x) === 1);
  if (oneBased) {
    const want = String(episodeNumber);
    if (map.has(want)) return map.get(want);
    for (const num of nums) {
      if (num.split("-")[0] === want || parseFloat(num) === Number(want)) {
        return map.get(num);
      }
    }
  }
  const idx = Math.max(0, (Number(episodeNumber) || 1) - 1);
  const pick = nums[idx] ?? nums[nums.length - 1];
  return pick != null ? map.get(pick) : null;
}

// ── Player embed extraction ──────────────────────────────────────────────────

function extractEmbed(html) {
  // Prefer the theme's fixed player iframe; fall back to any non-empty embed.
  const known =
    html.match(
      /id="iajosijs9872218hUYuyg"[^>]*\bsrc="(https?:\/\/[^"]+)"/,
    ) || html.match(/<iframe[^>]*\bsrc="(https?:\/\/(?:player\.cloudbeta\.win|iframe\.mediadelivery\.net)\/embed\/[^"]+)"/);
  if (known) return decodeEntities(known[1]).replace(/&amp;/g, "&");
  const any = html.match(/<iframe[^>]*\bsrc="(https?:\/\/[^"]*\/embed\/[^"]+)"/);
  if (any) return decodeEntities(any[1]).replace(/&amp;/g, "&");
  return null;
}

async function findPlayerPage(tapUrl) {
  // base = site's default 4K/30fps server; the 4K/60fps server is a second host.
  const variants = [tapUrl, `${tapUrl}?type_server=4k-60fps`];
  for (const url of variants) {
    let html;
    try {
      html = await fetchText(url, { referer: BASE + "/" });
    } catch {
      continue;
    }
    const embed = extractEmbed(html);
    if (embed) return { pageUrl: url, embed };
  }
  return null;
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
    const searchHtml = await fetchText(
      `${BASE}/?s=${encodeURIComponent(title)}`,
      { referer: BASE + "/" },
    );
    const results = parseSeriesResults(searchHtml);
    const ranked = rankSeries(results, title, season, isMovie);
    log.info("search", {
      title,
      season,
      isMovie,
      candidates: ranked.slice(0, 5).map((r) => r.title),
    });
    if (!ranked.length) {
      return { ok: false, error: "Không tìm thấy trên HoaHinh4K: " + title };
    }

    report("episodes");
    const series = ranked[0];
    const seriesHtml = await fetchText(series.url, { referer: BASE + "/" });
    const episodes = parseEpisodes(seriesHtml);
    if (!episodes.size) {
      return { ok: false, error: "Không có tập trên HoaHinh4K: " + series.title };
    }
    const tapUrl = pickEpisode(episodes, isMovie ? 1 : episodeNumber);
    log.info("episode", { series: series.title, url: tapUrl });
    if (!tapUrl) {
      return { ok: false, error: `Không có tập ${episodeNumber} trên HoaHinh4K` };
    }

    report("stream");
    const player = await findPlayerPage(tapUrl);
    log.info("embed", { tapUrl, pageUrl: player?.pageUrl, embed: player?.embed });
    if (!player) {
      return {
        ok: false,
        error: "Tập này đang khóa VIP trên HoaHinh4K: " + series.title,
      };
    }

    // Return the tap PAGE, not the extracted embed: CloudBeta (and most players
    // on this theme) refuse top-level playback and redirect to /404 when
    // `window.self === window.top`. Loading the page makes the site mount the
    // player inside its own iframe, where it plays. siteTweaks then hides the
    // page chrome so only the player is visible.
    return {
      ok: true,
      url: player.pageUrl,
      sourceName: "HoaHinh4K",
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
  _internal: { norm, parseSeriesResults, rankSeries, parseEpisodes, extractEmbed },
};
