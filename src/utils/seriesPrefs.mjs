// Per-series playback preferences (source + subtitle) with LRU eviction.
// Pure and unit-testable: accepts injected storage + clock.

import { createLocalStore } from "./profileScope.mjs";

export const SERIES_PREFS_KEY = "seriesPrefs";
export const MAX_SERIES_PREFS = 200;

let _defaultStore = null;
function store(opts) {
  if (opts?.storage) return opts.storage;
  if (!_defaultStore) _defaultStore = createLocalStore();
  return _defaultStore;
}

function now(opts) {
  return typeof opts?.now === "function" ? opts.now() : Date.now();
}

function validId(tvId) {
  return tvId !== null && tvId !== undefined && String(tvId).trim() !== "";
}

function entryKey(tvId) {
  return `tv_${tvId}`;
}

function readAll(opts) {
  const raw = store(opts).get(SERIES_PREFS_KEY);
  return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
}

function writeAll(obj, opts) {
  store(opts).set(SERIES_PREFS_KEY, obj);
}

function evict(obj) {
  const keys = Object.keys(obj);
  if (keys.length <= MAX_SERIES_PREFS) return;
  keys
    .sort((a, b) => (obj[a]?.updatedAt || 0) - (obj[b]?.updatedAt || 0))
    .slice(0, keys.length - MAX_SERIES_PREFS)
    .forEach((k) => delete obj[k]);
}

export function getSeriesPrefs(tvId, opts) {
  if (!validId(tvId)) return null;
  const entry = readAll(opts)[entryKey(tvId)];
  return entry && typeof entry === "object" ? { ...entry } : null;
}

function updateEntry(tvId, opts, patch) {
  if (!validId(tvId)) return null;
  const all = readAll(opts);
  const key = entryKey(tvId);
  const prev = all[key] || {};
  all[key] = { ...prev, ...patch, updatedAt: now(opts) };
  evict(all);
  writeAll(all, opts);
  return { ...all[key] };
}

export function setSeriesSource(tvId, sourceId, opts) {
  if (typeof sourceId !== "string" || !sourceId) {
    return getSeriesPrefs(tvId, opts);
  }
  return updateEntry(tvId, opts, { sourceId });
}

export function setSeriesSubtitle(tvId, { lang, enabled } = {}, opts) {
  const patch = {};
  if (typeof lang === "string" && lang) patch.subtitleLang = lang;
  if (typeof enabled === "boolean") patch.subtitleEnabled = enabled;
  if (Object.keys(patch).length === 0) return getSeriesPrefs(tvId, opts);
  return updateEntry(tvId, opts, patch);
}

export function clearSeriesPrefs(tvId, opts) {
  if (!validId(tvId)) return false;
  const all = readAll(opts);
  const key = entryKey(tvId);
  if (!(key in all)) return false;
  delete all[key];
  writeAll(all, opts);
  return true;
}

export function countSeriesPrefs(opts) {
  return Object.keys(readAll(opts)).length;
}
