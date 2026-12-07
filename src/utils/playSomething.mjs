// Pure, dependency-free helpers for the "Play Something" random picker.
// Kept as a plain ESM module so it can be unit-tested with node:test without
// pulling in the renderer (React / browser globals).

/** Stable key for a media item: "<movie|tv>_<id>". */
export function itemKey(item) {
  if (!item || item.id == null) return null;
  const type = item.media_type === "tv" ? "tv" : "movie";
  return `${type}_${item.id}`;
}

/** True when a content min-age exceeds the active age-limit setting. */
export function isRestrictedAge(minAge, ageLimitSetting) {
  if (ageLimitSetting === null || ageLimitSetting === undefined) return false;
  if (minAge === null || minAge === undefined) return false;
  return minAge > ageLimitSetting;
}

/**
 * Drop items blocked by the age filter.
 * `ratingsCache` is the shape persisted by useRatings:
 *   { "<type>_<id>_<country>": { cert, minAge, ts } }
 * Items with no cached rating are treated as allowed (minAge unknown), matching
 * the runtime ageRating.isRestricted behaviour.
 */
export function filterAllowedItems(
  items,
  { ageLimit, ratingCountry = "US", ratingsCache = {} } = {},
) {
  if (!Array.isArray(items)) return [];
  if (ageLimit === null || ageLimit === undefined) return items.filter(Boolean);
  return items.filter((item) => {
    const key = itemKey(item);
    if (!key) return false;
    const id = key.slice(key.indexOf("_") + 1);
    const type = item.media_type === "tv" ? "tv" : "movie";
    const cached = ratingsCache[`${type}_${id}_${ratingCountry}`];
    const minAge = cached?.minAge;
    return !isRestrictedAge(minAge, ageLimit);
  });
}

/**
 * Dedupe rows so a title appears in at most one row. Earlier rows win.
 * Returns an array of arrays in the same order, with duplicates stripped from
 * later rows. This is the single place rows are de-duplicated.
 */
export function dedupeRows(rows) {
  const seen = new Set();
  const out = [];
  for (const row of rows || []) {
    const filtered = [];
    for (const item of row || []) {
      const key = itemKey(item);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      filtered.push(item);
    }
    out.push(filtered);
  }
  return out;
}

/**
 * Pick a random item, never the same title twice in a row and never the title
 * currently being watched. Prefers `preferred` (unfinished items) and falls
 * back to `fallback` (any allowed item, e.g. trending) when that is empty.
 * `random` is injectable for deterministic tests.
 * @returns {{item: object, key: string} | null}
 */
export function pickSomething({
  preferred = [],
  fallback = [],
  lastKey = null,
  currentKey = null,
  random = Math.random,
} = {}) {
  const usable = (arr) =>
    (arr || []).filter((entry) => {
      const key = entry?.key || itemKey(entry?.item || entry);
      return key && key !== lastKey && key !== currentKey;
    });

  const chooseFrom = (arr) => {
    if (!arr.length) return null;
    const entry = arr[Math.floor(random() * arr.length)];
    const item = entry.item || entry;
    return { item, key: entry.key || itemKey(item) };
  };

  return chooseFrom(usable(preferred)) || chooseFrom(usable(fallback)) || null;
}
