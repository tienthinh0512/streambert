import test from "node:test";
import assert from "node:assert";
import {
  chunk,
  traktItemsToKeys,
  anilistCollectionToKeys,
  anilistIdMapFromCache,
  anilistTmdbToIdMapFromCache,
  anilistPushEntries,
  buildAniListMutation,
  pushAniListEntries,
  refreshTraktToken,
  pollTraktDeviceToken,
  syncTrakt,
  unionKeys,
  parseKey,
  localToTraktPayload,
  computeTraktSync,
  mergeIntoLocalSaved,
  mergeIntoLocalWatched,
  withinHistoryWindow,
  normalizeWatchedKeys,
  TRAKT_HISTORY_MAX_DAYS,
} from "../src/utils/cloudSync.mjs";
import { createMemStore } from "./_memstore.mjs";

test("Trakt payloads map to local keys", () => {
  const keys = traktItemsToKeys([
    { movie: { ids: { tmdb: 10 } } },
    { show: { ids: { tmdb: 20 } } },
    { movie: { ids: { imdb: "tt1" } } },
  ]);
  assert.deepStrictEqual(keys, ["movie_10", "tv_20"]);
});

test("AniList ids resolve to TMDB keys for PLANNING/CURRENT/COMPLETED", () => {
  const idToTmdb = { "11": 101, "12": 102, "13": 103, "14": 104 };
  const out = anilistCollectionToKeys(
    {
      lists: [
        {
          entries: [
            { status: "PLANNING", media: { id: 1, idMal: 11 } },
            { status: "CURRENT", media: { id: 2, idMal: 12 } },
            { status: "COMPLETED", media: { id: 3, idMal: 13 } },
            { status: "DROPPED", media: { id: 4, idMal: 14 } },
          ],
        },
      ],
    },
    idToTmdb,
  );
  assert.deepStrictEqual(out.watchlistKeys, ["tv_101"]);
  assert.deepStrictEqual(out.watchedKeys, ["tv_102", "tv_103"]);
  assert.strictEqual(out.skipped, 0);
});

test("AniList entries with no known TMDB id are skipped, not invented", () => {
  const out = anilistCollectionToKeys(
    {
      lists: [
        {
          entries: [
            { status: "PLANNING", media: { id: 1, idMal: 11 } },
            { status: "CURRENT", media: { id: 2, idMal: 99 } },
          ],
        },
      ],
    },
    { "11": 101 },
  );
  assert.deepStrictEqual(out.watchlistKeys, ["tv_101"]);
  assert.deepStrictEqual(out.watchedKeys, []);
  assert.strictEqual(out.skipped, 1);
});

test("AniList id fallback: idMal missing, AniList id resolves", () => {
  const out = anilistCollectionToKeys(
    {
      lists: [
        { entries: [{ status: "CURRENT", media: { id: 900 } }] },
      ],
    },
    { "900": 55 },
  );
  assert.deepStrictEqual(out.watchedKeys, ["tv_55"]);
  assert.strictEqual(out.skipped, 0);
});

test("anilistIdMapFromCache builds AniList/MAL -> TMDB maps", () => {
  const cache = {
    "ANIME__tmdb_123": { data: { id: 900, idMal: 500 }, ts: 1 },
    "ANIME__tmdb_456": { data: { id: 901 }, ts: 1 },
    "ANIME__some title": { data: { id: 902, idMal: 502 }, ts: 1 },
  };
  const map = anilistIdMapFromCache(cache);
  assert.strictEqual(map["900"], 123);
  assert.strictEqual(map["500"], 123);
  assert.strictEqual(map["901"], 456);
  assert.strictEqual(map["502"], undefined); // title-keyed cache entry has no TMDB id
});

test("anilistTmdbToIdMapFromCache builds TMDB -> AniList id map", () => {
  const cache = { "ANIME__tmdb_123": { data: { id: 900, idMal: 500 } } };
  const map = anilistTmdbToIdMapFromCache(cache);
  assert.strictEqual(map["123"], 900);
});

test("anilistPushEntries only includes mappable TV keys with the requested status", () => {
  const tmdbToId = { "123": 900 };
  const plan = anilistPushEntries(
    ["tv_123", "tv_999", "movie_5"],
    tmdbToId,
    "PLANNING",
  );
  assert.deepStrictEqual(plan, [{ mediaId: 900, status: "PLANNING" }]);
  const done = anilistPushEntries(["tv_123"], tmdbToId, "COMPLETED");
  assert.deepStrictEqual(done, [{ mediaId: 900, status: "COMPLETED" }]);
});

test("buildAniListMutation aliases entries and push is chunked/fail-soft", async () => {
  const mutation = buildAniListMutation([
    { mediaId: 1, status: "PLANNING" },
    { mediaId: 2, status: "COMPLETED" },
  ]);
  assert.match(mutation, /m0: SaveMediaListEntry\(mediaId: 1, status: PLANNING\)/);
  assert.match(mutation, /m1: SaveMediaListEntry\(mediaId: 2, status: COMPLETED\)/);

  let calls = 0;
  const fakeFetch = async () => {
    calls++;
    return { ok: true, status: 200, json: async () => ({ data: {} }) };
  };
  const entries = Array.from({ length: 45 }, (_, i) => ({
    mediaId: i + 1,
    status: "PLANNING",
  }));
  const res = await pushAniListEntries({
    token: "t",
    entries,
    fetch: fakeFetch,
  });
  assert.strictEqual(res.pushed, 45);
  assert.strictEqual(calls, 3); // 20 + 20 + 5
  assert.deepStrictEqual(res.errors, []);
});

test("pushAniListEntries collects errors per chunk and continues", async () => {
  let calls = 0;
  const fakeFetch = async () => {
    calls++;
    if (calls === 1) return { ok: false, status: 500, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({ data: {} }) };
  };
  const entries = Array.from({ length: 25 }, (_, i) => ({
    mediaId: i + 1,
    status: "PLANNING",
  }));
  const res = await pushAniListEntries({
    token: "t",
    entries,
    fetch: fakeFetch,
  });
  assert.strictEqual(res.pushed, 5); // second chunk of 5 succeeded
  assert.strictEqual(res.errors.length, 1);
});

test("merge is union-only and never deletes local entries", () => {
  const local = { movie_1: { id: 1, title: "Mine" } };
  const merged = mergeIntoLocalSaved(local, ["movie_1", "movie_2"]);
  assert.strictEqual(merged.movie_1.title, "Mine");
  assert.ok(merged.movie_2);
  assert.strictEqual(Object.keys(merged).length, 2);

  const w = mergeIntoLocalWatched({ tv_1: true }, ["tv_1", "tv_2"]);
  assert.deepStrictEqual(Object.keys(w).sort(), ["tv_1", "tv_2"]);
});

test("computeTraktSync unions both directions and reports pushes", () => {
  const plan = computeTraktSync({
    localSavedKeys: ["movie_1", "movie_3"],
    localWatchedKeys: ["tv_9"],
    remoteWatchlistKeys: ["movie_1", "tv_2"],
    remoteWatchedKeys: ["tv_9", "movie_4"],
  });
  // Local + remote are all present (no deletion).
  assert.deepStrictEqual([...plan.savedKeys].sort(), [
    "movie_1",
    "movie_3",
    "tv_2",
  ]);
  assert.deepStrictEqual([...plan.watchedKeys].sort(), [
    "movie_4",
    "tv_9",
  ]);
  assert.deepStrictEqual(plan.pulled, { watchlist: 1, watched: 1 });
  assert.deepStrictEqual(plan.push.watchlist, ["movie_3"]);
  assert.deepStrictEqual(plan.push.history, []);
});

test("unionKeys adds only missing keys", () => {
  const out = unionKeys(["movie_1"], ["movie_1", "movie_2"]);
  assert.deepStrictEqual(out.added, ["movie_2"]);
  assert.strictEqual(out.keys.length, 2);
});

test("chunk splits into 100-sized batches", () => {
  const batches = chunk(Array.from({ length: 205 }, (_, i) => i));
  assert.deepStrictEqual(
    batches.map((b) => b.length),
    [100, 100, 5],
  );
});

test("episode-level watched keys normalise to title keys", () => {
  const out = normalizeWatchedKeys([
    "tv_5_s1e2",
    "tv_5_s1e3",
    "movie_9",
    "tv_6",
    "bad",
  ]);
  assert.deepStrictEqual(out.sort(), ["movie_9", "tv_5", "tv_6"]);
});

test("history window respects the 30-day limit", () => {
  assert.strictEqual(TRAKT_HISTORY_MAX_DAYS, 30);
  const now = new Date("2024-02-01").getTime();
  assert.strictEqual(withinHistoryWindow(now - 5 * 86400000, now), true);
  assert.strictEqual(withinHistoryWindow(now - 40 * 86400000, now), false);
  assert.strictEqual(withinHistoryWindow(undefined, now), true);
});

test("localToTraktPayload splits movies and shows", () => {
  const p = localToTraktPayload(["movie_5", "tv_6", "bad"]);
  assert.deepStrictEqual(p.movies, [{ ids: { tmdb: 5 } }]);
  assert.deepStrictEqual(p.shows, [{ ids: { tmdb: 6 } }]);
  assert.deepStrictEqual(parseKey("tv_6"), { type: "tv", id: 6 });
  assert.strictEqual(parseKey("nope"), null);
});

test("syncAniList watched wins: a title in both lists is pushed COMPLETED only", async () => {
  const store = createMemStore();
  store.set("saved", { tv_123: { id: 123 }, tv_999: { id: 999 } });
  store.set("watched", { tv_123_s1e1: true });
  const anilistCache = {
    ANIME__tmdb_123: { data: { id: 900, idMal: 500 } },
  };
  const mutations = [];
  const fakeFetch = async (_url, opts) => {
    const body = JSON.parse(opts.body);
    if (body.query.includes("MediaListCollection")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: {
            Viewer: {
              MediaListCollection: {
                lists: [
                  {
                    entries: [
                      { status: "PLANNING", media: { id: 900, idMal: 500 } },
                    ],
                  },
                ],
              },
            },
          },
        }),
      };
    }
    mutations.push(body.query);
    return { ok: true, status: 200, json: async () => ({ data: {} }) };
  };
  const { syncAniList } = await import("../src/utils/cloudSync.mjs");
  const res = await syncAniList({
    token: "t",
    storage: store,
    anilistCache,
    fetch: fakeFetch,
  });
  // Watched wins: no PLANNING mutation for tv_123; exactly one COMPLETED.
  assert.strictEqual(res.pushed.watchlist, 0);
  assert.strictEqual(res.pushed.watched, 1);
  assert.strictEqual(mutations.length, 1);
  assert.match(mutations[0], /COMPLETED/);
  assert.doesNotMatch(mutations[0], /PLANNING/);
  assert.ok(store.get("saved").tv_123);
  assert.strictEqual(store.get("watched").tv_123_s1e1, true); // local preserved
});

test("syncAniList pushes PLANNING for a watchlist-only mapped entry", async () => {
  const store = createMemStore();
  store.set("saved", { tv_456: { id: 456 } });
  store.set("watched", {});
  const mutations = [];
  const fakeFetch = async (_url, opts) => {
    const body = JSON.parse(opts.body);
    if (body.query.includes("MediaListCollection")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: { Viewer: { MediaListCollection: { lists: [] } } },
        }),
      };
    }
    mutations.push(body.query);
    return { ok: true, status: 200, json: async () => ({ data: {} }) };
  };
  const { syncAniList } = await import("../src/utils/cloudSync.mjs");
  const res = await syncAniList({
    token: "t",
    storage: store,
    anilistCache: { ANIME__tmdb_456: { data: { id: 901 } } },
    fetch: fakeFetch,
  });
  assert.strictEqual(res.pushed.watchlist, 1);
  assert.strictEqual(res.pushed.watched, 0);
  assert.strictEqual(mutations.length, 1);
  assert.match(mutations[0], /PLANNING/);
});

test("Trakt device token poll includes the required client_secret", async () => {
  let sent;
  const fakeFetch = async (_url, opts) => {
    sent = JSON.parse(opts.body);
    return { ok: true, status: 200, json: async () => ({ access_token: "a" }) };
  };
  await pollTraktDeviceToken("cid", "dev", {
    clientSecret: "sec",
    fetch: fakeFetch,
  });
  assert.deepStrictEqual(sent, {
    code: "dev",
    client_id: "cid",
    client_secret: "sec",
    device_code: "dev",
  });
});

test("refreshTraktToken sends the documented refresh body", async () => {
  let body;
  const fakeFetch = async (_url, opts) => {
    body = JSON.parse(opts.body);
    return {
      ok: true,
      status: 200,
      json: async () => ({ access_token: "new", refresh_token: "r2" }),
    };
  };
  await refreshTraktToken({
    refreshToken: "r1",
    clientId: "cid",
    clientSecret: "sec",
    fetch: fakeFetch,
  });
  assert.deepStrictEqual(body, {
    refresh_token: "r1",
    client_id: "cid",
    client_secret: "sec",
    grant_type: "refresh_token",
    redirect_uri: "urn:ietf:wg:oauth:2.0:oob",
  });
});

test("syncTrakt refreshes on 401 and retries once", async () => {
  const store = createMemStore();
  store.set("saved", {});
  store.set("watched", {});
  let failedOnce = false;
  let refreshCalls = 0;
  let onTokenCalls = 0;
  const fakeFetch = async (url) => {
    if (url.endsWith("/oauth/token")) {
      refreshCalls++;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          access_token: "new-token",
          refresh_token: "r2",
          expires_in: 604800,
        }),
      };
    }
    if (url.includes("/sync/")) {
      if (!failedOnce) {
        failedOnce = true;
        return { ok: false, status: 401, json: async () => [] };
      }
      return { ok: true, status: 200, json: async () => [] };
    }
    return { ok: true, status: 200, json: async () => [] };
  };
  const res = await syncTrakt({
    token: "old-token",
    clientId: "cid",
    clientSecret: "sec",
    refreshToken: "r1",
    fetch: fakeFetch,
    onToken: async () => {
      onTokenCalls++;
    },
    storage: store,
  });
  assert.strictEqual(refreshCalls, 1);
  assert.strictEqual(onTokenCalls, 1);
  assert.strictEqual(res.authFailed, false);
  assert.deepStrictEqual(res.errors, []);
});

test("syncTrakt clears auth when refresh fails", async () => {
  const store = createMemStore();
  store.set("saved", {});
  store.set("watched", {});
  let failedOnce = false;
  let authFailedCalls = 0;
  const fakeFetch = async (url) => {
    if (url.endsWith("/oauth/token")) {
      return { ok: false, status: 401, json: async () => ({}) };
    }
    if (url.includes("/sync/")) {
      if (!failedOnce) {
        failedOnce = true;
        return { ok: false, status: 401, json: async () => [] };
      }
    }
    return { ok: true, status: 200, json: async () => [] };
  };
  const res = await syncTrakt({
    token: "old-token",
    clientId: "cid",
    clientSecret: "sec",
    refreshToken: "r1",
    fetch: fakeFetch,
    onAuthFailed: async () => {
      authFailedCalls++;
    },
    storage: store,
  });
  assert.strictEqual(res.authFailed, true);
  assert.strictEqual(authFailedCalls, 1);
});
