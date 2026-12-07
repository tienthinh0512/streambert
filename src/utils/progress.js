// Continue Watching removal helpers.
//
// A title is "in Continue Watching" because it has saved playback progress.
// Removing it from Continue Watching means dropping that title's progress
// entries only — history, watchlist and every other title are untouched.
// Both the hover X button and the right-click context menu call the single
// removeTitleFromContinue() function below.

import { storage, STORAGE_KEYS } from "./storage";

/** True when a progress key belongs to the given title. */
function keyMatchesTitle(key, item) {
  if (!key || !item || item.id == null) return false;
  const type = item.media_type === "tv" ? "tv" : "movie";
  if (type === "movie") return key === `movie_${item.id}`;
  return key === `tv_${item.id}` || key.startsWith(`tv_${item.id}_`);
}

/**
 * Pure: return a copy of `progressObj` with every entry for `item` removed.
 * Other titles' entries are preserved.
 */
export function stripTitleProgress(progressObj, item) {
  const out = {};
  for (const [key, value] of Object.entries(progressObj || {})) {
    if (!keyMatchesTitle(key, item)) out[key] = value;
  }
  return out;
}

/**
 * Remove one title from Continue Watching: clear its saved progress and let
 * the app know to refresh. Does not delete history or watchlist entries.
 */
export function removeTitleFromContinue(item) {
  if (!item || item.id == null) return;
  const prev = storage.get(STORAGE_KEYS.WATCH_PROGRESS) || {};
  const next = stripTitleProgress(prev, item);
  storage.set(STORAGE_KEYS.WATCH_PROGRESS, next);
  try {
    window.dispatchEvent(new CustomEvent("streambert:progress-changed"));
  } catch {}
}
