// IntroDB (https://introdb.app) — community intro / recap / outro timestamps.
// Mirrors the structure of aniSkip.js: 7-day localStorage cache, fail-soft.
//
// IntroDB is keyed by IMDb id, not TMDB id, so we resolve the show's IMDb id
// from TMDB external ids first. Reads need no API key.
// Response shape:
//   { intro: { start_sec, end_sec, ... }, recap, outro, no_intro, ... }

import { tmdbFetch } from "./api";

const INTRODB_API = "https://api.introdb.app";
const CACHE_KEY = "streambert_tvskipCache";
const CACHE_TTL = 1000 * 60 * 60 * 24 * 7; // 7 days

function getCache() {
  try {
    return JSON.parse(localStorage.getItem(CACHE_KEY) || "{}");
  } catch {
    return {};
  }
}

function setCache(cache) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
  } catch {}
}

export function clearTVSkipCache() {
  try {
    localStorage.removeItem(CACHE_KEY);
  } catch {}
}

function segmentToTiming(seg) {
  if (!seg) return undefined;
  const start = Number(
    seg.start_sec != null
      ? seg.start_sec
      : seg.start_ms != null
        ? seg.start_ms / 1000
        : NaN,
  );
  const end = Number(
    seg.end_sec != null
      ? seg.end_sec
      : seg.end_ms != null
        ? seg.end_ms / 1000
        : NaN,
  );
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start)
    return undefined;
  return { startTime: start, endTime: end };
}

/**
 * Fetch intro/recap/outro timings for a TV episode, with 7-day cache.
 * @param {number} tmdbId   TMDB show id
 * @param {string} apiKey   TMDB API key (for external_ids resolution)
 * @param {number} season
 * @param {number} episode
 * @returns {{ intro?, recap?, outro? } | null}
 */
export async function fetchTVSkipTimings(tmdbId, apiKey, season, episode) {
  if (!tmdbId || season == null || episode == null) return null;

  const cacheKey = `${tmdbId}_${season}_${episode}`;
  const cache = getCache();
  const hit = cache[cacheKey];
  if (hit && Date.now() < hit.expiresAt) return hit.data;

  try {
    const ext = await tmdbFetch(`/tv/${tmdbId}/external_ids`, apiKey);
    const imdbId = ext?.imdb_id;
    if (!imdbId) {
      cache[cacheKey] = { data: null, expiresAt: Date.now() + CACHE_TTL };
      setCache(cache);
      return null;
    }

    const res = await fetch(
      `${INTRODB_API}/segments?imdb_id=${encodeURIComponent(imdbId)}` +
        `&season=${season}&episode=${episode}`,
    );
    // Transient/unknown errors: fail soft without poisoning the cache.
    if (!res.ok) return null;

    const data = await res.json();
    const result = {};
    if (!data.no_intro) {
      const s = segmentToTiming(data.intro);
      if (s) result.intro = s;
    }
    if (!data.no_recap) {
      const s = segmentToTiming(data.recap);
      if (s) result.recap = s;
    }
    if (!data.no_outro) {
      const s = segmentToTiming(data.outro);
      if (s) result.outro = s;
    }

    const timings = Object.keys(result).length > 0 ? result : null;
    cache[cacheKey] = { data: timings, expiresAt: Date.now() + CACHE_TTL };
    setCache(cache);
    return timings;
  } catch {
    return null;
  }
}
