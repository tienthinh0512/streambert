// ── Vietnamese titles for TMDB items without a vi translation ────────────────
// With language=vi-VN TMDB returns the ORIGINAL title when a title has no
// Vietnamese translation (English, Chinese, Korean names…). Those items are
// looked up in the Vietnamese catalogues by exact TMDB id (main process,
// src/ipc/viTitles.js) and cached, so every list/detail fetched through
// tmdbFetch shows the Vietnamese name. Anime (ja) is left alone: the anime
// flows search AniList/HiAnime with the title and must keep a romaji/English one.

const CACHE_KEY = "streambert_viTitleCache";
const TTL = 30 * 24 * 3600 * 1000; // a Vietnamese name found
const NEG_TTL = 7 * 24 * 3600 * 1000; // nothing found: retry after a week
const MAX_ENTRIES = 3000;

function loadCache(storage) {
  try {
    return JSON.parse(storage.getItem(CACHE_KEY) || "{}") || {};
  } catch {
    return {};
  }
}

function saveCache(storage, cache) {
  try {
    const keys = Object.keys(cache);
    if (keys.length > MAX_ENTRIES) {
      keys
        .sort((a, b) => (cache[a].ts || 0) - (cache[b].ts || 0))
        .slice(0, keys.length - MAX_ENTRIES)
        .forEach((k) => delete cache[k]);
    }
    storage.setItem(CACHE_KEY, JSON.stringify(cache));
  } catch {
    // storage full / unavailable: the lookup just repeats next time
  }
}

// Every TMDB movie/tv object inside a response (list results, credits, a
// collection's parts, or the response itself) that TMDB left untranslated.
export function untranslated(data) {
  const pool = [];
  if (data && typeof data === "object") {
    pool.push(data);
    for (const k of ["results", "cast", "crew", "parts", "known_for"]) {
      if (Array.isArray(data[k])) pool.push(...data[k]);
    }
  }
  const out = [];
  for (const o of pool) {
    if (!o || typeof o !== "object" || !o.id || o.media_type === "person") continue;
    const hasTitle = o.title !== undefined || o.original_title !== undefined;
    const shown = hasTitle ? o.title : o.name;
    const original = hasTitle ? o.original_title : o.original_name;
    if (!shown || !original || shown !== original) continue;
    const lang = o.original_language;
    if (!lang || lang === "vi" || lang === "ja") continue;
    const type = o.media_type === "tv" || (!hasTitle && o.media_type !== "movie") ? "tv" : "movie";
    out.push({ o, hasTitle, key: `${type}_${o.id}`, id: o.id, type, title: original });
  }
  return out;
}

function fresh(entry, now) {
  if (!entry) return false;
  return now - (entry.ts || 0) < (entry.t ? TTL : NEG_TTL);
}

function apply(list, cache, now) {
  const missing = [];
  for (const it of list) {
    const e = cache[it.key];
    if (fresh(e, now)) {
      if (e.t) it.hasTitle ? (it.o.title = e.t) : (it.o.name = e.t);
    } else {
      missing.push(it);
    }
  }
  return missing;
}

const inflight = new Map(); // key -> true while a lookup for it is running

// Localise `data` in place (mutates and returns it). `fetchBatch(entries)`
// resolves to { [key]: name | null }. Waits at most `waitMs` for uncached
// items; a late answer is still cached for the next fetch.
export async function localizeTitles(
  data,
  { lang, fetchBatch, storage, waitMs = 2500, now = Date.now } = {},
) {
  try {
    if (!fetchBatch || !storage || !String(lang || "").startsWith("vi")) return data;
    const list = untranslated(data);
    if (!list.length) return data;
    const cache = loadCache(storage);
    const t = now();
    const missing = apply(list, cache, t);
    const todo = [];
    const seen = new Set();
    for (const it of missing) {
      if (seen.has(it.key) || inflight.has(it.key)) continue;
      seen.add(it.key);
      todo.push(it);
    }
    if (!todo.length) return data;
    todo.forEach((it) => inflight.set(it.key, true));
    const request = fetchBatch(
      todo.slice(0, 24).map(({ key, id, type, title }) => ({ key, id, type, title })),
    )
      .then((res) => {
        const store = loadCache(storage);
        const stamp = now();
        for (const it of todo) {
          // only a definite answer is cached (a missing key means "unknown")
          if (res && it.key in res) store[it.key] = { t: res[it.key] || "", ts: stamp };
        }
        saveCache(storage, store);
        return store;
      })
      .catch(() => null)
      .finally(() => todo.forEach((it) => inflight.delete(it.key)));
    const store = await Promise.race([
      request,
      new Promise((resolve) => setTimeout(() => resolve(null), waitMs)),
    ]);
    if (store) apply(list, store, now());
  } catch {
    // never let localisation break a TMDB response
  }
  return data;
}

function currentLang() {
  try {
    const raw = localStorage.getItem("streambert_tmdbLang");
    return raw ? JSON.parse(raw) : "vi-VN";
  } catch {
    return "vi-VN";
  }
}

// Sync: put already-cached Vietnamese names onto items read back from storage
// (trending cache, saved list, history) that never go through tmdbFetch.
// `items` is an array or an id -> item map; returns it (mutated in place).
export function applyCachedTitles(items, { storage, lang, now = Date.now } = {}) {
  try {
    const store = storage || (typeof localStorage !== "undefined" ? localStorage : null);
    if (!store || !items || !String(lang || currentLang()).startsWith("vi")) return items;
    const list = untranslated({
      results: Array.isArray(items) ? items : Object.values(items),
    });
    if (list.length) apply(list, loadCache(store), now());
  } catch {
    // storage unavailable: leave the titles as they are
  }
  return items;
}
