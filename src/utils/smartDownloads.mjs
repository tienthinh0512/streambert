// Smart Downloads — pure helpers (no browser globals at module scope).
//
// Settings: "smartDownloadsEnabled" / "smartDownloadsDeleteWatched".

import { createLocalStore } from "./profileScope.mjs";

export const SMART_DOWNLOADS_ENABLED = "smartDownloadsEnabled";
export const SMART_DOWNLOADS_DELETE_WATCHED = "smartDownloadsDeleteWatched";

let _defaultStore = null;
function store(opts) {
  if (opts?.storage) return opts.storage;
  if (!_defaultStore) _defaultStore = createLocalStore();
  return _defaultStore;
}

export function isSmartDownloadsEnabled(opts) {
  const v = store(opts).get(SMART_DOWNLOADS_ENABLED);
  return v === true || v === 1 || v === "1";
}

export function isDeleteWatchedEnabled(opts) {
  const v = store(opts).get(SMART_DOWNLOADS_DELETE_WATCHED);
  return v === true || v === 1 || v === "1";
}

function todayStr(today) {
  const d = today || new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function released(ep, today) {
  if (!ep?.air_date) return false;
  return ep.air_date.slice(0, 10) <= todayStr(today);
}

function seasonsOf(tvData) {
  if (Array.isArray(tvData)) return tvData;
  return Array.isArray(tvData?.seasons) ? tvData.seasons : [];
}

/**
 * Next released episode after (season, episode): same season first, then the
 * first released episode of the next season. Returns null when nothing newer.
 */
export function nextEpisodeAfter(tvData, season, episode, today) {
  const s = Number(season);
  const e = Number(episode);
  if (!Number.isFinite(s) || !Number.isFinite(e)) return null;
  const seasons = seasonsOf(tvData)
    .filter((x) => x && Number.isFinite(Number(x.season_number)))
    .sort((a, b) => Number(a.season_number) - Number(b.season_number));

  const current = seasons.find((x) => Number(x.season_number) === s);
  if (current) {
    const eps = (current.episodes || [])
      .filter((ep) => Number(ep.episode_number) > e)
      .sort((a, b) => Number(a.episode_number) - Number(b.episode_number));
    const nextReleased = eps.find((ep) => released(ep, today));
    if (nextReleased) {
      return { season: s, episode: Number(nextReleased.episode_number) };
    }
  }

  for (const next of seasons) {
    if (Number(next.season_number) <= s) continue;
    const eps = (next.episodes || [])
      .slice()
      .sort((a, b) => Number(a.episode_number) - Number(b.episode_number));
    const firstReleased = eps.find((ep) => released(ep, today));
    if (firstReleased) {
      return {
        season: Number(next.season_number),
        episode: Number(firstReleased.episode_number),
      };
    }
  }
  return null;
}

export function shouldQueueNext({ enabled, next, alreadyDownloaded } = {}) {
  return !!enabled && !!next && !alreadyDownloaded;
}

/**
 * Guard for deleting a just-watched download. Never deletes when the setting is
 * off, the item is untracked/local-only or missing a file, or it is the
 * download that is currently playing.
 */
export function shouldDeleteWatched({
  enabled,
  download,
  watchedKey,
  currentKey,
} = {}) {
  if (!enabled || !download || !watchedKey) return false;
  if (currentKey && watchedKey === currentKey) return false;
  if (download.isLocalOnly) return false;
  if (!download.filePath) return false;
  return download.status === "completed" || download.status === "local";
}

export function episodeDownloadKey(season, episode) {
  return `s${season}e${episode}`;
}
