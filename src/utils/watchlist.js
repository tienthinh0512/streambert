// Watchlist helpers for the hover preview.
// The app owns the real watchlist state; the preview asks App to toggle via a
// custom event (see App.jsx) so saved/savedOrder stay in sync everywhere.

import { storage } from "./storage";

export function watchlistKey(item) {
  if (!item || item.id == null) return null;
  return `${item.media_type === "tv" ? "tv" : "movie"}_${item.id}`;
}

export function isItemInWatchlist(item) {
  const key = watchlistKey(item);
  if (!key) return false;
  const saved = storage.get("saved") || {};
  return !!saved[key];
}

export function toggleItemWatchlist(item) {
  if (!item) return;
  try {
    window.dispatchEvent(
      new CustomEvent("streambert:toggle-save", { detail: { item } }),
    );
  } catch {}
}
