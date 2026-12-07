const test = require("node:test");
const assert = require("node:assert");
const { _internal } = require("../src/ipc/viTitles.js");

const load = () => import("../src/utils/viTitles.js");

const memStorage = () => {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
  };
};

test("pickViTitle matches by exact TMDB id and type only", () => {
  const items = [
    { name: "Sai ID", tmdb: { id: "999", type: "movie" } },
    { name: "Sử Thi Odyssey", tmdb: { id: "1368337", type: "movie" } },
  ];
  const want = { id: 1368337, type: "movie", title: "The Odyssey" };
  assert.equal(_internal.pickViTitle(items, want), "Sử Thi Odyssey");
  assert.equal(_internal.pickViTitle(items, { ...want, type: "tv" }), null);
  assert.equal(_internal.pickViTitle(items, { ...want, id: 5 }), null);
});

test("pickViTitle ignores a name that is just the original title again", () => {
  const items = [{ name: "Clayface", tmdb: { id: "1400940", type: "movie" } }];
  assert.equal(
    _internal.pickViTitle(items, { id: 1400940, type: "movie", title: "Clayface" }),
    null,
  );
});

test("untranslated finds items whose title equals the original (not vi / ja)", async () => {
  const { untranslated } = await load();
  const data = {
    results: [
      { id: 1, title: "Clayface", original_title: "Clayface", original_language: "en" },
      { id: 2, title: "Điểm Mù", original_title: "You Can See Everything", original_language: "en" },
      { id: 3, name: "Bad Show", original_name: "Bad Show", original_language: "en", media_type: "tv" },
      { id: 4, title: "Phim Việt", original_title: "Phim Việt", original_language: "vi" },
      { id: 5, name: "Anime", original_name: "Anime", original_language: "ja" },
      { id: 6, name: "Someone", media_type: "person" },
    ],
  };
  const keys = untranslated(data).map((x) => x.key);
  assert.deepEqual(keys, ["movie_1", "tv_3"]);
});

test("localizeTitles swaps in the Vietnamese name and caches it", async () => {
  const { localizeTitles } = await load();
  const storage = memStorage();
  const calls = [];
  const fetchBatch = async (entries) => {
    calls.push(entries.map((e) => e.key));
    return { movie_7: "Sử Thi Odyssey" };
  };
  const mk = () => ({
    results: [{ id: 7, title: "The Odyssey", original_title: "The Odyssey", original_language: "en" }],
  });
  const a = await localizeTitles(mk(), { lang: "vi-VN", fetchBatch, storage });
  assert.equal(a.results[0].title, "Sử Thi Odyssey");
  // second fetch is answered from the cache: no new lookup
  const b = await localizeTitles(mk(), { lang: "vi-VN", fetchBatch, storage });
  assert.equal(b.results[0].title, "Sử Thi Odyssey");
  assert.equal(calls.length, 1);
});

test("localizeTitles caches 'not found' and leaves the title alone", async () => {
  const { localizeTitles } = await load();
  const storage = memStorage();
  let n = 0;
  const fetchBatch = async () => {
    n++;
    return { movie_8: null };
  };
  const mk = () => ({ id: 8, title: "Unknown", original_title: "Unknown", original_language: "en" });
  assert.equal((await localizeTitles(mk(), { lang: "vi-VN", fetchBatch, storage })).title, "Unknown");
  await localizeTitles(mk(), { lang: "vi-VN", fetchBatch, storage });
  assert.equal(n, 1);
});

test("localizeTitles does nothing for a non-Vietnamese metadata language", async () => {
  const { localizeTitles } = await load();
  let called = false;
  const data = { id: 9, title: "X", original_title: "X", original_language: "en" };
  await localizeTitles(data, {
    lang: "en-US",
    storage: memStorage(),
    fetchBatch: async () => ((called = true), {}),
  });
  assert.equal(called, false);
});

test("a slow lookup does not block the response but is cached when it lands", async () => {
  const { localizeTitles } = await load();
  const storage = memStorage();
  const fetchBatch = () => new Promise((r) => setTimeout(() => r({ tv_11: "Tên Việt" }), 120));
  const mk = () => ({ id: 11, name: "Show", original_name: "Show", original_language: "en", media_type: "tv" });
  const first = await localizeTitles(mk(), { lang: "vi-VN", fetchBatch, storage, waitMs: 20 });
  assert.equal(first.name, "Show"); // gave up waiting
  await new Promise((r) => setTimeout(r, 200));
  const second = await localizeTitles(mk(), { lang: "vi-VN", fetchBatch, storage });
  assert.equal(second.name, "Tên Việt"); // late answer was cached
});

test("applyCachedTitles puts cached names on items read back from storage", async () => {
  const { applyCachedTitles } = await load();
  const storage = memStorage();
  storage.setItem(
    "streambert_viTitleCache",
    JSON.stringify({ movie_21: { t: "Sử Thi Odyssey", ts: Date.now() }, tv_22: { t: "", ts: Date.now() } }),
  );
  const arr = [
    { id: 21, title: "The Odyssey", original_title: "The Odyssey", original_language: "en" },
    { id: 22, name: "Show", original_name: "Show", original_language: "en", media_type: "tv" },
  ];
  applyCachedTitles(arr, { storage, lang: "vi-VN" });
  assert.equal(arr[0].title, "Sử Thi Odyssey");
  assert.equal(arr[1].name, "Show"); // cached "none" leaves the title alone
  // id -> item map (the saved list) works too, and English metadata is untouched
  const map = { 21: { ...arr[0], title: "The Odyssey" } };
  applyCachedTitles(map, { storage, lang: "en-US" });
  assert.equal(map[21].title, "The Odyssey");
});
