// Cloud sync (Trakt + AniList): pure merge/mapping helpers plus thin network
// wrappers. `fetch` is injectable so the pure logic is unit-testable with no
// network. Merge is union-only: local entries are NEVER deleted.

import { createLocalStore } from "./profileScope.mjs";

export const TRAKT_API = "https://api.trakt.tv";
export const ANILIST_API = "https://graphql.anilist.co";
export const TRAKT_HISTORY_MAX_DAYS = 30;
export const SYNC_CHUNK = 100;
export const SAVED_KEY = "saved";
export const WATCHED_KEY = "watched";

const SECURE_KEYS = {
  traktToken: "traktAccessToken",
  traktClientId: "traktClientId",
  anilistToken: "anilistAccessToken",
};

let _defaultStore = null;
function store(opts) {
  if (opts?.storage) return opts.storage;
  if (!_defaultStore) _defaultStore = createLocalStore();
  return _defaultStore;
}

function net(opts) {
  return opts?.fetch || (typeof fetch !== "undefined" ? fetch : null);
}

// ── Pure helpers ─────────────────────────────────────────────────────────────

export function chunk(arr, size = SYNC_CHUNK) {
  const list = Array.isArray(arr) ? arr : [];
  const n = Math.max(1, Number(size) || SYNC_CHUNK);
  const out = [];
  for (let i = 0; i < list.length; i += n) out.push(list.slice(i, i + n));
  return out;
}

function mediaKey(type, id) {
  if (id == null) return null;
  const n = Number(id);
  if (!Number.isFinite(n)) return null;
  return `${type === "tv" ? "tv" : "movie"}_${n}`;
}

export function traktItemsToKeys(items) {
  const keys = [];
  for (const item of Array.isArray(items) ? items : []) {
    const media = item?.movie || item?.show;
    const tmdb = media?.ids?.tmdb;
    if (tmdb == null) continue;
    const key = mediaKey(item?.movie ? "movie" : "tv", tmdb);
    if (key) keys.push(key);
  }
  return keys;
}

// AniList ids are NOT TMDB ids. The app keys everything by TMDB id, so we
// resolve AniList/MAL ids to TMDB ids through the existing AniList cache
// (localStorage "streambert_anilistCache", keys like "ANIME__tmdb_<tmdbId>"
// whose value is { data: { id, idMal, ... }, ts }). Anything unresolvable is
// skipped rather than inventing a key that matches no title.

/**
 * Build a lookup from AniList/MAL id -> TMDB id using the AniList cache.
 * @param {object} cache raw cache object
 * @returns {Record<string, number>}
 */
export function anilistIdMapFromCache(cache) {
  const map = {};
  const entries = cache && typeof cache === "object" ? cache : {};
  for (const [cacheKey, value] of Object.entries(entries)) {
    const m = /__tmdb_(\d+)$/.exec(cacheKey);
    if (!m) continue;
    const tmdb = Number(m[1]);
    if (!Number.isFinite(tmdb)) continue;
    const data = value?.data;
    if (!data) continue;
    if (data.id != null) map[String(data.id)] = tmdb;
    if (data.idMal != null) map[String(data.idMal)] = tmdb;
  }
  return map;
}

/** Build a lookup from TMDB id -> AniList id using the AniList cache. */
export function anilistTmdbToIdMapFromCache(cache) {
  const map = {};
  const entries = cache && typeof cache === "object" ? cache : {};
  for (const [cacheKey, value] of Object.entries(entries)) {
    const m = /__tmdb_(\d+)$/.exec(cacheKey);
    if (!m) continue;
    const tmdb = Number(m[1]);
    const anilistId = value?.data?.id;
    if (Number.isFinite(tmdb) && anilistId != null) map[String(tmdb)] = anilistId;
  }
  return map;
}

/**
 * Map an AniList collection to local TMDB-keyed entries. `idToTmdb` is the
 * AniList/MAL -> TMDB lookup from anilistIdMapFromCache(). Unmapped entries
 * are skipped and counted.
 */
export function anilistCollectionToKeys(collection, idToTmdb = {}) {
  const watchlistKeys = [];
  const watchedKeys = [];
  let skipped = 0;
  const lists =
    collection?.lists || collection?.data?.MediaListCollection?.lists || [];
  for (const list of lists) {
    for (const entry of list?.entries || []) {
      const candidates = [entry?.media?.idMal, entry?.media?.id];
      let tmdb = null;
      for (const id of candidates) {
        if (id == null) continue;
        const resolved = idToTmdb[String(id)];
        if (resolved != null) {
          tmdb = resolved;
          break;
        }
      }
      if (tmdb == null) {
        skipped++;
        continue;
      }
      const key = mediaKey("tv", tmdb);
      if (!key) {
        skipped++;
        continue;
      }
      const status = entry?.status;
      if (status === "PLANNING") watchlistKeys.push(key);
      else if (status === "CURRENT" || status === "COMPLETED")
        watchedKeys.push(key);
    }
  }
  return { watchlistKeys, watchedKeys, skipped };
}

/**
 * Build AniList SaveMediaListEntry payloads for local TV entries that can be
 * mapped to an AniList id. Non-TV / unmapped keys are skipped.
 * @returns {Array<{mediaId:number,status:string}>}
 */
export function anilistPushEntries(
  localKeys,
  tmdbToAnilistId = {},
  status = "PLANNING",
) {
  const out = [];
  for (const key of Array.isArray(localKeys) ? localKeys : []) {
    const parsed = parseKey(key);
    if (!parsed || parsed.type !== "tv") continue;
    const mediaId = tmdbToAnilistId[String(parsed.id)];
    if (mediaId == null) continue;
    out.push({ mediaId: Number(mediaId), status });
  }
  return out;
}

/** Build one aliased GraphQL mutation for a batch of media list entries. */
export function buildAniListMutation(entries) {
  const fields = (entries || [])
    .map(
      (e, i) =>
        `m${i}: SaveMediaListEntry(mediaId: ${Number(e.mediaId)}, status: ${e.status}) { id status }`,
    )
    .join("\n");
  return `mutation {\n${fields}\n}`;
}

export function unionKeys(localKeys, incomingKeys) {
  const set = new Set(Array.isArray(localKeys) ? localKeys : []);
  const added = [];
  for (const key of Array.isArray(incomingKeys) ? incomingKeys : []) {
    if (!key) continue;
    if (!set.has(key)) {
      set.add(key);
      added.push(key);
    }
  }
  return { keys: [...set], added };
}

export function parseKey(key) {
  if (typeof key !== "string") return null;
  const idx = key.indexOf("_");
  if (idx < 0) return null;
  const type = key.slice(0, idx);
  const id = key.slice(idx + 1);
  if (!/^(movie|tv)$/.test(type) || !/^\d+$/.test(id)) return null;
  return { type, id: Number(id) };
}

export function localToTraktPayload(keys) {
  const movies = [];
  const shows = [];
  for (const key of Array.isArray(keys) ? keys : []) {
    const parsed = parseKey(key);
    if (!parsed) continue;
    const item = { ids: { tmdb: parsed.id } };
    (parsed.type === "tv" ? shows : movies).push(item);
  }
  return { movies, shows };
}

export function withinHistoryWindow(ts, now = Date.now()) {
  if (!ts) return true;
  const days = (now - Number(ts)) / (1000 * 60 * 60 * 24);
  return days <= TRAKT_HISTORY_MAX_DAYS;
}

export function computeTraktSync({
  localSavedKeys = [],
  localWatchedKeys = [],
  remoteWatchlistKeys = [],
  remoteWatchedKeys = [],
} = {}) {
  const saved = unionKeys(localSavedKeys, remoteWatchlistKeys);
  const watched = unionKeys(localWatchedKeys, remoteWatchedKeys);
  const remoteSavedSet = new Set(remoteWatchlistKeys);
  const remoteWatchedSet = new Set(remoteWatchedKeys);
  return {
    savedKeys: saved.keys,
    watchedKeys: watched.keys,
    pulled: { watchlist: saved.added.length, watched: watched.added.length },
    push: {
      watchlist: localSavedKeys.filter((k) => !remoteSavedSet.has(k)),
      history: localWatchedKeys.filter((k) => !remoteWatchedSet.has(k)),
    },
  };
}

export function savedKeysOf(savedObj) {
  return Object.keys(savedObj || {});
}

export function watchedKeysOf(watchedObj) {
  return Object.keys(watchedObj || {});
}

/**
 * Watched entries are stored per-episode ("tv_<id>_sXeY"); Trakt history and
 * the merge use the title-level key ("tv_<id>" / "movie_<id>"). Normalise and
 * de-duplicate.
 */
export function normalizeWatchedKeys(keys) {
  const out = new Set();
  for (const key of Array.isArray(keys) ? keys : []) {
    const parsed = parseKey(key);
    if (parsed) out.add(`${parsed.type}_${parsed.id}`);
    else {
      const m = /^tv_(\d+)_s\d+e\d+$/.exec(key || "");
      if (m) out.add(`tv_${m[1]}`);
    }
  }
  return [...out];
}

function minimalSavedEntry(key) {
  const parsed = parseKey(key);
  if (!parsed) return null;
  return {
    id: parsed.id,
    title: "",
    poster_path: null,
    media_type: parsed.type,
    vote_average: 0,
    year: "",
  };
}

export function mergeIntoLocalSaved(savedObj, incomingKeys) {
  const next = { ...(savedObj || {}) };
  for (const key of incomingKeys || []) {
    if (!next[key]) {
      const entry = minimalSavedEntry(key);
      if (entry) next[key] = entry;
    }
  }
  return next;
}

export function mergeIntoLocalWatched(watchedObj, incomingKeys) {
  const next = { ...(watchedObj || {}) };
  for (const key of incomingKeys || []) next[key] = true;
  return next;
}

// ── Trakt headers / device flow ──────────────────────────────────────────────

export function traktHeaders(token, clientId) {
  return {
    "Content-Type": "application/json",
    "trakt-api-version": "2",
    "trakt-api-key": clientId || "",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

export async function startTraktDeviceAuth(clientId, opts = {}) {
  const f = net(opts);
  if (!f) throw new Error("fetch unavailable");
  // /oauth/device/code needs only client_id (client_secret is accepted too and
  // kept in the signature for symmetry with the token poll).
  const res = await f(`${TRAKT_API}/oauth/device/code`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_id: clientId }),
  });
  if (!res.ok) throw new Error(`Trakt device code ${res.status}`);
  return res.json();
}

export async function pollTraktDeviceToken(clientId, deviceCode, opts = {}) {
  const f = net(opts);
  if (!f) throw new Error("fetch unavailable");
  // All three of code, client_id and client_secret are REQUIRED here.
  const res = await f(`${TRAKT_API}/oauth/device/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      code: deviceCode,
      client_id: clientId,
      client_secret: opts.clientSecret || "",
      device_code: deviceCode,
    }),
  });
  if (res.status === 200) return res.json();
  if (res.status === 400) return { pending: true };
  if (res.status === 429) return { pending: true, slowDown: true };
  throw new Error(`Trakt device token ${res.status}`);
}

/**
 * Refresh an expired Trakt access token. Returns the raw token response
 * ({ access_token, refresh_token, expires_in, ... }). Fail-soft callers handle
 * the throw; the fetch is injectable for tests.
 */
export async function refreshTraktToken({
  refreshToken,
  clientId,
  clientSecret,
  fetch: f,
} = {}) {
  const client = f || net();
  if (!client) throw new Error("fetch unavailable");
  if (!refreshToken) throw new Error("no refresh token");
  const res = await client(`${TRAKT_API}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      refresh_token: refreshToken,
      client_id: clientId,
      client_secret: clientSecret || "",
      grant_type: "refresh_token",
      redirect_uri: "urn:ietf:wg:oauth:2.0:oob",
    }),
  });
  if (!res.ok) {
    const err = new Error(`Trakt refresh ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

function httpError(message, status) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function isAuthError(e) {
  return !!e && (e.status === 401 || /\b401\b/.test(String(e.message || "")));
}

async function traktGet(path, token, clientId, f) {
  const res = await f(`${TRAKT_API}${path}`, {
    headers: traktHeaders(token, clientId),
  });
  if (!res.ok) throw httpError(`Trakt GET ${path} ${res.status}`, res.status);
  return res.json();
}

async function traktPost(path, body, token, clientId, f) {
  const res = await f(`${TRAKT_API}${path}`, {
    method: "POST",
    headers: traktHeaders(token, clientId),
    body: JSON.stringify(body),
  });
  if (!res.ok) throw httpError(`Trakt POST ${path} ${res.status}`, res.status);
  return res.json().catch(() => ({}));
}

export async function pullTrakt({ token, clientId, fetch: f } = {}) {
  const client = f || net();
  const [wMovies, wShows, hMovies, hShows] = await Promise.all([
    traktGet("/sync/watchlist/movies", token, clientId, client),
    traktGet("/sync/watchlist/shows", token, clientId, client),
    traktGet("/sync/watched/movies", token, clientId, client),
    traktGet("/sync/watched/shows", token, clientId, client),
  ]);
  return {
    watchlistKeys: [
      ...traktItemsToKeys(wMovies),
      ...traktItemsToKeys(wShows),
    ],
    watchedKeys: [...traktItemsToKeys(hMovies), ...traktItemsToKeys(hShows)],
  };
}

async function pushTraktChunks(
  path,
  keys,
  token,
  clientId,
  f,
  errors,
  opts = {},
) {
  const payload = localToTraktPayload(keys);
  let pushed = 0;
  for (const movies of chunk(payload.movies)) {
    try {
      await traktPost(path, { movies }, token, clientId, f);
      pushed += movies.length;
    } catch (e) {
      if (opts.rethrowAuth && isAuthError(e)) throw e;
      errors.push(String(e?.message || e));
    }
  }
  for (const shows of chunk(payload.shows)) {
    try {
      await traktPost(path, { shows }, token, clientId, f);
      pushed += shows.length;
    } catch (e) {
      if (opts.rethrowAuth && isAuthError(e)) throw e;
      errors.push(String(e?.message || e));
    }
  }
  return pushed;
}

/** Push an arbitrary set of keys to a Trakt endpoint (used for scrobbling). */
export async function pushTraktKeys({
  token,
  clientId,
  keys = [],
  path = "/sync/history",
  fetch: f,
} = {}) {
  const client = f || net();
  const errors = [];
  const pushed = await pushTraktChunks(
    path,
    keys,
    token,
    clientId,
    client,
    errors,
  );
  return { pushed, errors };
}

export async function syncTrakt(opts = {}) {
  const s = store(opts);
  const f = opts.fetch || net();
  const clientId = opts.clientId;
  const clientSecret = opts.clientSecret;
  const errors = [];
  const savedObj = s.get(SAVED_KEY) || {};
  const watchedObj = s.get(WATCHED_KEY) || {};
  const localSavedKeys = savedKeysOf(savedObj);
  const localWatchedKeys = normalizeWatchedKeys(watchedKeysOf(watchedObj));

  let token = opts.token;
  let refreshed = false;
  let authFailed = false;
  const canRefresh = !!opts.refreshToken;

  const doRefresh = async () => {
    const r = await refreshTraktToken({
      refreshToken: opts.refreshToken,
      clientId,
      clientSecret,
      fetch: f,
    });
    if (!r?.access_token) throw new Error("Trakt refresh returned no token");
    token = r.access_token;
    refreshed = true;
    try {
      await opts.onToken?.(r);
    } catch {}
    return token;
  };
  const authFailure = async () => {
    authFailed = true;
    token = null;
    try {
      await opts.onAuthFailed?.();
    } catch {}
  };

  // Proactively refresh an expired (or about-to-expire) token. Manual pasted
  // tokens have no expiry stored, so they skip this.
  if (
    canRefresh &&
    opts.expiresAt &&
    Date.now() >= Number(opts.expiresAt) - 60000
  ) {
    try {
      await doRefresh();
    } catch (e) {
      errors.push(String(e?.message || e));
      await authFailure();
    }
  }

  // Run a Trakt call with the current token; on a 401 refresh once and retry.
  const call = async (fn) => {
    if (!token) throw new Error("Trakt not connected");
    try {
      return await fn(token);
    } catch (e) {
      if (isAuthError(e) && canRefresh && !refreshed) {
        try {
          await doRefresh();
        } catch (e2) {
          await authFailure();
          throw e2;
        }
        return await fn(token);
      }
      throw e;
    }
  };

  let remoteWatchlistKeys = [];
  let remoteWatchedKeys = [];
  try {
    const remote = await call((tok) =>
      pullTrakt({ token: tok, clientId, fetch: f }),
    );
    remoteWatchlistKeys = remote.watchlistKeys;
    remoteWatchedKeys = remote.watchedKeys;
  } catch (e) {
    errors.push(String(e?.message || e));
  }

  const plan = computeTraktSync({
    localSavedKeys,
    localWatchedKeys,
    remoteWatchlistKeys,
    remoteWatchedKeys,
  });

  let pushedWatchlist = 0;
  let pushedHistory = 0;
  try {
    pushedWatchlist = await call((tok) =>
      pushTraktChunks(
        "/sync/watchlist",
        plan.push.watchlist,
        tok,
        clientId,
        f,
        errors,
        { rethrowAuth: true },
      ),
    );
    pushedHistory = await call((tok) =>
      pushTraktChunks(
        "/sync/history",
        plan.push.history,
        tok,
        clientId,
        f,
        errors,
        { rethrowAuth: true },
      ),
    );
  } catch (e) {
    if (!authFailed) errors.push(String(e?.message || e));
  }

  s.set(SAVED_KEY, mergeIntoLocalSaved(savedObj, remoteWatchlistKeys));
  s.set(WATCHED_KEY, mergeIntoLocalWatched(watchedObj, remoteWatchedKeys));

  return {
    pulled: { watchlist: plan.pulled.watchlist, watched: plan.pulled.watched },
    pushed: { watchlist: pushedWatchlist, history: pushedHistory },
    authFailed,
    errors,
  };
}

// ── AniList ──────────────────────────────────────────────────────────────────

const ANILIST_QUERY = `
query {
  Viewer {
    MediaListCollection(type: ANIME) {
      lists {
        name
        entries { status media { id idMal } }
      }
    }
  }
}`;

export async function pullAniList({ token, fetch: f } = {}) {
  const client = f || net();
  const res = await client(ANILIST_API, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ query: ANILIST_QUERY }),
  });
  if (!res.ok) throw new Error(`AniList ${res.status}`);
  const json = await res.json();
  return json?.data?.Viewer?.MediaListCollection || { lists: [] };
}

function readAniListCache(opts) {
  if (opts && opts.anilistCache && typeof opts.anilistCache === "object") {
    return opts.anilistCache;
  }
  try {
    if (typeof localStorage !== "undefined") {
      const raw = localStorage.getItem("streambert_anilistCache");
      return raw ? JSON.parse(raw) : {};
    }
  } catch {}
  return {};
}

/** Push a batch of SaveMediaListEntry mutations, chunked. Fail soft. */
export async function pushAniListEntries({ token, entries = [], fetch: f } = {}) {
  const client = f || net();
  const errors = [];
  let pushed = 0;
  for (const batch of chunk(entries, 20)) {
    if (!batch.length) continue;
    try {
      const res = await client(ANILIST_API, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ query: buildAniListMutation(batch) }),
      });
      if (!res.ok) {
        errors.push(`AniList ${res.status}`);
        continue;
      }
      const json = await res.json().catch(() => ({}));
      if (json?.errors?.length) {
        errors.push(String(json.errors[0]?.message || "AniList mutation error"));
        continue;
      }
      pushed += batch.length;
    } catch (e) {
      errors.push(String(e?.message || e));
    }
  }
  return { pushed, errors };
}

export async function syncAniList(opts = {}) {
  const s = store(opts);
  const token = opts.token;
  const f = opts.fetch || net();
  const errors = [];
  const savedObj = s.get(SAVED_KEY) || {};
  const watchedObj = s.get(WATCHED_KEY) || {};
  const cache = readAniListCache(opts);
  const idToTmdb = anilistIdMapFromCache(cache);
  const tmdbToAnilistId = anilistTmdbToIdMapFromCache(cache);

  let mapped = { watchlistKeys: [], watchedKeys: [], skipped: 0 };
  try {
    const collection = await pullAniList({ token, fetch: f });
    mapped = anilistCollectionToKeys(collection, idToTmdb);
  } catch (e) {
    errors.push(String(e?.message || e));
  }

  const localSavedKeys = savedKeysOf(savedObj);
  const localWatchedKeys = normalizeWatchedKeys(watchedKeysOf(watchedObj));
  const savedUnion = unionKeys(localSavedKeys, mapped.watchlistKeys);
  const watchedUnion = unionKeys(localWatchedKeys, mapped.watchedKeys);
  s.set(SAVED_KEY, mergeIntoLocalSaved(savedObj, savedUnion.added));
  s.set(WATCHED_KEY, mergeIntoLocalWatched(watchedObj, mapped.watchedKeys));

  // Two-way: push local anime entries that resolve to an AniList id. Watched
  // wins: a title present in both lists is pushed only as COMPLETED, so the
  // parallel PLANNING mutation can never downgrade a finished show.
  const watchedSet = new Set(localWatchedKeys);
  const watchlistPushKeys = localSavedKeys.filter((k) => !watchedSet.has(k));
  const watchEntries = anilistPushEntries(
    watchlistPushKeys,
    tmdbToAnilistId,
    "PLANNING",
  );
  const watchedEntries = anilistPushEntries(
    localWatchedKeys,
    tmdbToAnilistId,
    "COMPLETED",
  );
  const [planning, completed] = await Promise.all([
    pushAniListEntries({ token, entries: watchEntries, fetch: f }),
    pushAniListEntries({ token, entries: watchedEntries, fetch: f }),
  ]);
  errors.push(...planning.errors, ...completed.errors);

  return {
    pulled: {
      watchlist: savedUnion.added.length,
      watched: watchedUnion.added.length,
      skipped: mapped.skipped || 0,
    },
    pushed: { watchlist: planning.pushed, watched: completed.pushed },
    skipped: {
      watchlist: localSavedKeys.length - watchEntries.length,
      watched: localWatchedKeys.length - watchedEntries.length,
    },
    errors,
  };
}

export { SECURE_KEYS };
