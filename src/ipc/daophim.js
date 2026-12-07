// ── IPC: DaoPhim (api.daophim.lat) ───────────────────────────────────────────
// Public, unauthenticated catalogue API used by daophim.lat.
//   GET /phim?keyword=…   → { data: { items: [ { id, name, originName, slug,
//                            year, type, tmdb, … } ] } }
//   GET /phim/{slug}      → detail incl. `servers[].taps[]` where each tap has
//                            `linkM3u8` (direct HLS, sometimes) and `linkEmbed`
//                            (hosted player). `tmdb.id` allows exact matching.
//
// Every available server tap is probed; a working direct m3u8 is preferred
// (enables the local player + progress + download), otherwise the fastest
// reachable embed is returned to be loaded directly in the player webview.

const { net } = require("electron");
const { parseMasterPlaylist, topVariant, rankServers } = require("./streamQuality");

const BASE = "https://api.daophim.lat";
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

const doFetch = (url, init) =>
  net && typeof net.fetch === "function" ? net.fetch(url, init) : fetch(url, init);

async function getJson(path) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 12000);
  try {
    const res = await doFetch(BASE + path, {
      headers: {
        "User-Agent": USER_AGENT,
        Accept: "application/json",
        "Accept-Language": "vi,en;q=0.9",
      },
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`daophim HTTP ${res.status}`);
    return res.json();
  } finally {
    clearTimeout(timer);
  }
}

// ── Matching / selection helpers ─────────────────────────────────────────────

function normTitle(t) {
  return String(t || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function episodeNumberFrom(tap) {
  const text = `${tap?.name || ""} ${tap?.slug || ""} ${tap?.filename || ""}`;
  const m = text.match(/(?:tập|tap|episode|ep)[\s._-]*0*(\d+)/i);
  if (m) return parseInt(m[1], 10);
  const bare = String(tap?.filename || tap?.name || "").match(/^\s*(\d+)\s*$/);
  return bare ? parseInt(bare[1], 10) : null;
}

function explicitSeason(text) {
  const n = normTitle(text);
  const m = n.match(/(?:phan|season|ss)\s*0?(\d{1,2})\b/);
  if (m) return parseInt(m[1], 10);
  const m2 = n.match(/\bmua\s*0?(\d{1,2})\b/);
  return m2 ? parseInt(m2[1], 10) : null;
}

function rankMatches(items, title) {
  const wanted = normTitle(title);
  if (!wanted) return items || [];
  return (items || [])
    .map((it, i) => {
      const names = [it?.name, it?.originName].map(normTitle).filter(Boolean);
      let score = 0;
      for (const n of names) {
        if (n === wanted) score = Math.max(score, 100);
        else if (n.includes(wanted) || wanted.includes(n))
          score = Math.max(score, 50);
      }
      return { it, i, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .map((x) => x.it);
}

// ── Probing (pick fastest reachable source) ──────────────────────────────────

async function probe(url, { referer, wantM3u8 = false, timeoutMs = 4500 } = {}) {
  const started = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const headers = { "User-Agent": USER_AGENT, Accept: "*/*" };
    if (referer) headers.Referer = referer;
    const res = await doFetch(url, {
      headers,
      redirect: "follow",
      signal: ctrl.signal,
    });
    const ms = Date.now() - started;
    if (!res.ok) return { ok: false, ms };
    if (wantM3u8) {
      const body = await res.text();
      if (!/#EXTM3U/.test(body.slice(0, 2048))) return { ok: false, ms };
      const top = topVariant(parseMasterPlaylist(body, url));
      return { ok: true, ms, height: top?.height || 0, bandwidth: top?.bandwidth || 0 };
    } else {
      try {
        await res.body?.cancel?.();
      } catch {}
    }
    return { ok: true, ms };
  } catch {
    return { ok: false, ms: 999999 };
  } finally {
    clearTimeout(timer);
  }
}

// Build every playable candidate for the requested movie/episode, then choose:
// fastest working direct m3u8 if any, else fastest working embed.
async function chooseStream(detail, { isMovie, episodeNumber }) {
  const servers = Array.isArray(detail?.servers) ? detail.servers : [];
  const m3u8 = [];
  const embeds = [];
  for (const s of servers) {
    const taps = Array.isArray(s?.taps) ? s.taps : [];
    if (!taps.length) continue;
    let tap;
    if (isMovie) tap = taps[0];
    else
      tap =
        taps.find((t) => episodeNumberFrom(t) === episodeNumber) ||
        taps[episodeNumber - 1];
    if (!tap) continue;
    if (tap.linkM3u8) m3u8.push({ url: tap.linkM3u8, server: s.providerCode });
    if (tap.linkEmbed) embeds.push({ url: tap.linkEmbed, server: s.providerCode });
  }

  // Probe direct m3u8 candidates (try a couple of referers, pick fastest).
  if (m3u8.length) {
    const jobs = [];
    for (const c of m3u8) {
      let own = null;
      try {
        own = new URL(c.url).origin + "/";
      } catch {}
      const referers = [...new Set(["https://daophim.lat/", own].filter(Boolean))];
      for (const ref of referers) {
        jobs.push(
          probe(c.url, { referer: ref, wantM3u8: true }).then((r) => ({
            ...c,
            ref,
            ...r,
          })),
        );
      }
    }
    const ok = (await Promise.all(jobs))
      .filter((r) => r.ok)
      .sort((a, b) => a.ms - b.ms);
    if (ok.length) {
      // One row per server (its fastest referer), sharpest first.
      const seen = new Set();
      const list = [];
      for (const r of ok) {
        if (seen.has(r.url)) continue;
        seen.add(r.url);
        list.push({
          id: String(r.server || "server") + (list.length ? "-" + list.length : ""),
          label: String(r.server || "Server " + (list.length + 1)),
          url: r.url,
          referer: r.ref,
          ms: r.ms,
          height: r.height || 0,
          bandwidth: r.bandwidth || 0,
        });
      }
      const servers = rankServers(list);
      return {
        url: servers[0].url,
        referer: servers[0].referer,
        directEmbed: false,
        sourceName: servers[0].label || "DaoPhim",
        serverId: servers[0].id,
        servers,
      };
    }
  }

  // Fall back to hosted embeds (fastest reachable).
  if (embeds.length) {
    const results = await Promise.all(
      embeds.map((c) => probe(c.url, { wantM3u8: false }).then((r) => ({ ...c, ...r }))),
    );
    const ok = results.filter((r) => r.ok).sort((a, b) => a.ms - b.ms);
    const pick = ok[0] || embeds[0];
    return { url: pick.url, directEmbed: true, sourceName: pick.server || "DaoPhim" };
  }

  return null;
}

/**
 * Resolve a DaoPhim stream (embed or direct m3u8).
 */
async function resolve(args = {}, report = () => {}) {
  try {
    const title = String(args.title || "").slice(0, 300).trim();
    if (!title) return { ok: false, error: "Missing title" };
    const tmdbId = args.tmdbId ? String(args.tmdbId) : null;
    const isMovie = args.isMovie === true;
    const season = Number(args.seasonNumber) || 1;
    const episodeNumber = Number(args.episodeNumber) || 1;

    report("search");
    const list = await getJson(`/phim?keyword=${encodeURIComponent(title)}`);
    const items = list?.data?.items || [];
    const ranked = rankMatches(items, title);
    if (!ranked.length) {
      return { ok: false, error: "Không tìm thấy trên DaoPhim: " + title };
    }

    report("episodes");
    // Fetch a few candidate details and prefer an exact TMDB id match.
    const exact = [];
    let titleFallback = null;
    for (const cand of ranked.slice(0, 4)) {
      let detail;
      try {
        detail = await getJson(`/phim/${encodeURIComponent(cand.slug)}`);
      } catch {
        continue;
      }
      if (!titleFallback) titleFallback = detail;
      if (tmdbId && String(detail?.tmdb?.id || "") === tmdbId) exact.push(detail);
    }
    let detail = null;
    if (exact.length) {
      detail =
        season > 1
          ? exact.find(
              (d) => explicitSeason(`${d?.slug || ""} ${d?.name || ""}`) === season,
            ) || exact[0]
          : exact[0];
    } else {
      detail = titleFallback;
    }
    if (!detail) return { ok: false, error: "Không tải được thông tin phim: " + title };

    report("stream");
    const stream = await chooseStream(detail, { isMovie, episodeNumber });
    if (!stream) {
      return { ok: false, error: "Không có luồng phát trên DaoPhim: " + title };
    }

    const out = {
      ok: true,
      url: stream.url,
      sourceName: "DaoPhim",
      matchedTitle: detail.name || title,
      searchTitle: title,
    };
    if (!stream.directEmbed) {
      out.isDirectMp4 = false;
      out.referer = stream.referer;
      out.subtitle = null;
      out.servers = stream.servers;
      out.serverId = stream.serverId;
    }
    return out;
  } catch (e) {
    return { ok: false, error: String(e?.message || e).slice(0, 200) };
  }
}

module.exports = {
  resolve,
  _internal: { normTitle, episodeNumberFrom, explicitSeason, rankMatches },
};
