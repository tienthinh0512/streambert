// Profile-aware storage scoping — dependency-free ESM helper.
//
// Kept as `.mjs` so pure modules can import it under node:test (the app's .js
// files are treated as CommonJS by Node). storage.js imports this module too;
// it must never import storage.js (would create a cycle).

export const DEFAULT_PROFILE_ID = "default";
export const KIDS_AGE_LIMIT = 7;
export const STORAGE_PREFIX = "streambert_";

// Personal keys that are scoped per profile. Everything else (theme, player
// source, downloads registry, …) stays global on purpose.
export const PERSONAL_KEYS = new Set([
  "history",
  "saved",
  "savedOrder",
  "progress",
  "watched",
  "reminders",
  "ageLimit",
  "episodeReleaseCache",
  "notifyNewEpisode",
]);

function currentLocalStorage() {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

function readRaw(rawKey) {
  try {
    const ls = currentLocalStorage();
    if (!ls) return null;
    const raw = ls.getItem(STORAGE_PREFIX + rawKey);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function isPersonalKey(key) {
  return PERSONAL_KEYS.has(key);
}

/**
 * Read the active profile's minimal metadata straight from localStorage.
 * @returns {{id: string, isKids: boolean, isDefault: boolean} | null}
 */
export function getActiveProfileMeta() {
  const id = readRaw("activeProfileId");
  if (!id) return null;
  const profiles = readRaw("profiles") || [];
  const profile = Array.isArray(profiles)
    ? profiles.find((p) => p && p.id === id)
    : null;
  if (!profile) return null;
  return {
    id: profile.id,
    isKids: !!profile.isKids,
    isDefault: profile.id === DEFAULT_PROFILE_ID,
  };
}

export function isKidsActive() {
  return !!getActiveProfileMeta()?.isKids;
}

/**
 * Map a logical storage key to its profile-scoped raw key.
 * Default / unknown profile keeps the unprefixed legacy key.
 */
export function scopedKey(key, meta = getActiveProfileMeta()) {
  if (!meta) return key;
  if (meta.isDefault) return key;
  if (!isPersonalKey(key)) return key;
  return `p_${meta.id}_${key}`;
}

export function profileKeyPrefix(profileId) {
  return `p_${profileId}_`;
}

/**
 * A localStorage-backed store matching storage.js key layout (prefix + profile
 * scoping). Used as the default by pure modules; tests inject their own store.
 */
export function createLocalStore() {
  // Keys that already carry a profile prefix ("p_<id>_") are already scoped;
  // scoping them again would double-prefix. Everything else is scoped here.
  const rawKey = (key) => (key.startsWith("p_") ? key : scopedKey(key));
  return {
    get(key) {
      try {
        const ls = currentLocalStorage();
        if (!ls) return null;
        const raw = ls.getItem(STORAGE_PREFIX + rawKey(key));
        return raw ? JSON.parse(raw) : null;
      } catch {
        return null;
      }
    },
    set(key, value) {
      try {
        const ls = currentLocalStorage();
        if (!ls) return;
        ls.setItem(STORAGE_PREFIX + rawKey(key), JSON.stringify(value));
      } catch {}
    },
    remove(key) {
      try {
        const ls = currentLocalStorage();
        if (!ls) return;
        ls.removeItem(STORAGE_PREFIX + rawKey(key));
      } catch {}
    },
    keys() {
      try {
        const ls = currentLocalStorage();
        if (!ls) return [];
        return Object.keys(ls)
          .filter((k) => k.startsWith(STORAGE_PREFIX))
          .map((k) => k.slice(STORAGE_PREFIX.length));
      } catch {
        return [];
      }
    },
    removeByPrefix(rawPrefix) {
      try {
        const ls = currentLocalStorage();
        if (!ls) return;
        const full = STORAGE_PREFIX + rawPrefix;
        Object.keys(ls)
          .filter((k) => k.startsWith(full))
          .forEach((k) => ls.removeItem(k));
      } catch {}
    },
  };
}
