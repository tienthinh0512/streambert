// ── IPC: Vietnamese (Vietsub / NguonC) resolvers ─────────────────────────────
// Two independent Vietnamese catalogues are supported:
//   • phimapi.com       — the public API behind ophim/kkphim (motchill,
//                         phimbud-style clones, …). Returns direct m3u8 links.
//   • phim.nguonc.com   — NguonC. Returns a hosted embed player URL.
//
// Both search endpoints carry the TMDB/IMDb id, so a title can be matched to the
// exact entry instead of guessing. phimapi streams (m3u8) are fed to the local
// player proxy (set-player-video, same pipeline as HiAnime); NguonC embeds are
// loaded directly in the player webview.
//
// API shapes:
//   phimapi:  GET /v1/api/tim-kiem?keyword=…  → data.items[{ slug, tmdb, … }]
//             GET /phim/{slug}                → episodes[].server_data[]
//                                               { name, slug, link_m3u8 }
//   nguonc:   GET /api/films/search?keyword=…  → items[{ slug, tmdb, … }]
//             GET /api/film/{slug}             → movie.episodes[].items[]
//                                               { name, slug, embed }

const { net } = require("electron");

const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

async function httpJson(url) {
  const init = {
    headers: {
      "User-Agent": USER_AGENT,
      Accept: "application/json",
      "Accept-Language": "vi,en;q=0.9",
    },
  };
  let res;
  if (net && typeof net.fetch === "function") {
    res = await net.fetch(url, init);
  } else {
    res = await fetch(url, init);
  }
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
  return res.json();
}

// ── Shared matching helpers ──────────────────────────────────────────────────

function normTitle(t) {
  return String(t || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

// Parse an episode number from a catalogue episode entry (name/slug).
// "Tập 12" / "tap-12" / name "7" → 12 / 12 / 7; "Full" → 1.
function episodeNumberFrom(entry) {
  const text = `${entry?.name || ""} ${entry?.slug || ""}`;
  const tagged = text.match(/(?:tập|tap|episode|ep)[\s._-]*(\d+)/i);
  if (tagged) return parseInt(tagged[1], 10);
  if (/\bfull\b/i.test(text)) return 1;
  const bare = String(entry?.name || "").match(/^\s*(\d+)\s*$/);
  return bare ? parseInt(bare[1], 10) : null;
}

// Explicit season marker in a catalogue title, e.g. "Phần 2", "Season 3",
// "Mùa 2". Returns null when the title carries no season marker.
function explicitSeason(text) {
  const n = normTitle(text);
  const m = n.match(/(?:phan|season|ss)\s*0?(\d{1,2})\b/);
  if (m) return parseInt(m[1], 10);
  const m2 = n.match(/\bmua\s*0?(\d{1,2})\b/);
  return m2 ? parseInt(m2[1], 10) : null;
}

function seasonCompatible(item, season) {
  const s = explicitSeason(`${item?.slug || ""} ${item?.name || ""}`);
  if (s == null) return true;
  return s === (Number(season) || 1);
}

// Collect the title strings a search hit exposes (VN + original names).
function candidateTitles(item) {
  const out = [
    item?.name,
    item?.origin_name,
    item?.original_name,
    item?.english_name,
  ];
  const alt = item?.alternative_names;
  if (typeof alt === "string") out.push(alt);
  else if (Array.isArray(alt)) out.push(...alt);
  return out.map(normTitle).filter(Boolean);
}

function titleMatches(item, wanted) {
  const w = normTitle(wanted);
  if (!w) return false;
  return candidateTitles(item).some(
    (t) => t.includes(w) || w.includes(t),
  );
}

function tmdbMatches(item, tmdbId) {
  return !!tmdbId && String(item?.tmdb?.id || "") === String(tmdbId);
}

// Order candidates: exact TMDB match, then title match, then correct type, then
// season compatibility. Never drops a candidate.
function rankCandidates(items, { tmdbId, isMovie, season, title }) {
  const list = Array.isArray(items) ? items.slice() : [];
  const score = (it) => {
    let s = 0;
    if (tmdbMatches(it, tmdbId)) s += 1000;
    if (titleMatches(it, title)) s += 400;
    const isSingle = it?.type === "single";
    if (isMovie ? isSingle : !isSingle) s += 50;
    if (seasonCompatible(it, season)) s += 200;
    else s -= 300;
    return s;
  };
  return list
    .map((it, i) => ({ it, i, s: score(it) }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((x) => x.it);
}

// Build the ordered candidate pool: prefer season-compatible entries, fall back
// to all entries only if none are compatible.
function candidatePool(items, opts) {
  const ranked = rankCandidates(items, opts);
  const compatible = ranked.filter((it) => seasonCompatible(it, opts.season));
  return compatible.length ? compatible : ranked;
}

// ── Provider adapters ────────────────────────────────────────────────────────

const providers = {
  phimapi: {
    label: "Vietsub",
    base: "https://phimapi.com",
    async search(keyword) {
      const json = await httpJson(
        `https://phimapi.com/v1/api/tim-kiem?keyword=${encodeURIComponent(keyword)}`,
      );
      return json?.data?.items || [];
    },
    async detail(slug) {
      return httpJson(`https://phimapi.com/phim/${encodeURIComponent(slug)}`);
    },
    extract(detail, { isMovie, episodeNumber }) {
      const entries = [];
      for (const server of detail?.episodes || []) {
        for (const d of server?.server_data || []) {
          if (d && d.link_m3u8) entries.push(d);
        }
      }
      if (!entries.length) return null;
      const entry = isMovie
        ? entries[0]
        : entries.find((e) => episodeNumberFrom(e) === episodeNumber) ||
          entries[episodeNumber - 1];
      if (!entry?.link_m3u8) return null;
      return { url: entry.link_m3u8, directEmbed: false, referer: this.base + "/" };
    },
  },
  nguonc: {
    label: "NguonC",
    base: "https://phim.nguonc.com",
    async search(keyword) {
      const json = await httpJson(
        `https://phim.nguonc.com/api/films/search?keyword=${encodeURIComponent(keyword)}`,
      );
      return json?.items || [];
    },
    async detail(slug) {
      const json = await httpJson(
        `https://phim.nguonc.com/api/film/${encodeURIComponent(slug)}`,
      );
      return json?.movie || null;
    },
    extract(detail, { isMovie, episodeNumber }) {
      const entries = [];
      for (const server of detail?.episodes || []) {
        for (const d of server?.items || []) {
          if (d && d.embed) entries.push(d);
        }
      }
      if (!entries.length) return null;
      const entry = isMovie
        ? entries[0]
        : entries.find((e) => episodeNumberFrom(e) === episodeNumber) ||
          entries[episodeNumber - 1];
      if (!entry?.embed) return null;
      // Hosted embed player → load it directly in the webview (no local proxy).
      return { url: entry.embed, directEmbed: true };
    },
  },
};

// ── Public resolver ──────────────────────────────────────────────────────────

/**
 * Resolve a Vietnamese stream for a movie / TV episode.
 * @param {"phimapi"|"nguonc"} providerId
 * @param {object} args { title, tmdbId, isMovie, seasonNumber, episodeNumber }
 * @param {(stage:string)=>void} [report] progress callback (search|episodes|stream)
 */
async function resolveVietnamese(providerId, args = {}, report = () => {}) {
  try {
    const provider = providers[providerId];
    if (!provider) return { ok: false, error: "Unknown provider" };
    const title = String(args.title || "").slice(0, 300).trim();
    if (!title) return { ok: false, error: "Missing title" };
    const tmdbId = args.tmdbId ? String(args.tmdbId) : null;
    const isMovie = args.isMovie === true;
    const season = Number(args.seasonNumber) || 1;
    const episodeNumber = Number(args.episodeNumber) || 1;

    report("search");
    const items = await provider.search(title);
    if (!items.length) return { ok: false, error: "No results for: " + title };

    report("episodes");
    const pool = candidatePool(items, { tmdbId, isMovie, season, title });

    let examined = 0;
    for (const cand of pool) {
      if (examined >= 6) break;
      // Accept only hits that match by id or by title (avoid random results).
      if (!tmdbMatches(cand, tmdbId) && !titleMatches(cand, title)) continue;
      examined++;

      let detail;
      try {
        detail = await provider.detail(cand.slug);
      } catch {
        continue;
      }
      const stream = provider.extract(detail, { isMovie, episodeNumber });
      if (!stream) continue;

      report("stream");
      const result = {
        ok: true,
        url: stream.url,
        sourceName: provider.label,
        matchedTitle: cand.name || title,
        searchTitle: title,
      };
      // phimapi → route through the local player proxy (m3u8); nguonc → direct embed.
      if (!stream.directEmbed) {
        result.isDirectMp4 = false;
        result.referer = stream.referer;
        result.subtitle = null;
      }
      return result;
    }

    return { ok: false, error: `Not found on ${provider.label}: ${title}` };
  } catch (e) {
    return { ok: false, error: String(e?.message || e).slice(0, 200) };
  }
}

module.exports = {
  resolveVietnamese,
  _internal: {
    normTitle,
    episodeNumberFrom,
    explicitSeason,
    seasonCompatible,
    titleMatches,
    tmdbMatches,
    rankCandidates,
    candidatePool,
    providers,
  },
};
