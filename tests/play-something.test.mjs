import test from "node:test";
import assert from "node:assert";
import {
  itemKey,
  isRestrictedAge,
  filterAllowedItems,
  dedupeRows,
  pickSomething,
} from "../src/utils/playSomething.mjs";

const seq = (values) => {
  let i = 0;
  return () => values[i++ % values.length];
};

test("itemKey normalises media type", () => {
  assert.strictEqual(itemKey({ media_type: "tv", id: 5 }), "tv_5");
  assert.strictEqual(itemKey({ id: 9 }), "movie_9");
  assert.strictEqual(itemKey(null), null);
});

test("isRestrictedAge respects null settings", () => {
  assert.strictEqual(isRestrictedAge(18, null), false);
  assert.strictEqual(isRestrictedAge(null, 13), false);
  assert.strictEqual(isRestrictedAge(18, 13), true);
  assert.strictEqual(isRestrictedAge(13, 13), false);
});

test("filterAllowedItems drops restricted cached titles", () => {
  const items = [
    { media_type: "movie", id: 1 },
    { media_type: "movie", id: 2 },
    { media_type: "tv", id: 3 },
  ];
  const ratingsCache = { movie_2_US: { minAge: 18 } };
  const out = filterAllowedItems(items, {
    ageLimit: 13,
    ratingCountry: "US",
    ratingsCache,
  });
  assert.deepStrictEqual(
    out.map((x) => itemKey(x)),
    ["movie_1", "tv_3"],
  );
});

test("dedupeRows keeps earlier rows and strips later duplicates", () => {
  const rec = [{ media_type: "movie", id: 1 }, { media_type: "movie", id: 2 }];
  const because = [{ media_type: "movie", id: 2 }, { media_type: "movie", id: 3 }];
  const [a, b] = dedupeRows([rec, because]);
  assert.deepStrictEqual(a.map(itemKey), ["movie_1", "movie_2"]);
  assert.deepStrictEqual(b.map(itemKey), ["movie_3"]);
});

test("pickSomething prefers unfinished and skips last/current", () => {
  const preferred = [
    { item: { media_type: "movie", id: 10 }, key: "movie_10" },
    { item: { media_type: "movie", id: 11 }, key: "movie_11" },
  ];
  const fallback = [
    { item: { media_type: "movie", id: 20 }, key: "movie_20" },
  ];
  const picked = pickSomething({
    preferred,
    fallback,
    lastKey: "movie_10",
    currentKey: "movie_20",
    random: () => 0,
  });
  assert.strictEqual(picked.key, "movie_11");
});

test("pickSomething falls back when preferred is empty", () => {
  const fallback = [
    { item: { media_type: "tv", id: 30 }, key: "tv_30" },
    { item: { media_type: "tv", id: 31 }, key: "tv_31" },
  ];
  const picked = pickSomething({
    preferred: [],
    fallback,
    random: seq([0.99]),
  });
  assert.strictEqual(picked.key, "tv_31");
});

test("pickSomething returns null when only the last/current remain", () => {
  const picked = pickSomething({
    preferred: [{ item: { media_type: "movie", id: 1 }, key: "movie_1" }],
    fallback: [],
    lastKey: "movie_1",
  });
  assert.strictEqual(picked, null);
});
