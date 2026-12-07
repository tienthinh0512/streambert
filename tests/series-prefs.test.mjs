import test from "node:test";
import assert from "node:assert";
import {
  getSeriesPrefs,
  setSeriesSource,
  setSeriesSubtitle,
  clearSeriesPrefs,
  countSeriesPrefs,
  MAX_SERIES_PREFS,
} from "../src/utils/seriesPrefs.mjs";
import { createMemStore } from "./_memstore.mjs";

test("get/set source and subtitle with validation", () => {
  const store = createMemStore();
  assert.strictEqual(getSeriesPrefs(10, { storage: store }), null);
  setSeriesSource(10, "hianime", { storage: store });
  setSeriesSubtitle(10, { lang: "vi", enabled: true }, { storage: store });
  const prefs = getSeriesPrefs(10, { storage: store });
  assert.strictEqual(prefs.sourceId, "hianime");
  assert.strictEqual(prefs.subtitleLang, "vi");
  assert.strictEqual(prefs.subtitleEnabled, true);

  // Invalid inputs are ignored, valid state preserved.
  setSeriesSource(10, 123, { storage: store });
  setSeriesSubtitle(10, { lang: 5, enabled: "yes" }, { storage: store });
  const after = getSeriesPrefs(10, { storage: store });
  assert.strictEqual(after.sourceId, "hianime");
  assert.strictEqual(after.subtitleLang, "vi");
  assert.strictEqual(after.subtitleEnabled, true);
});

test("LRU eviction caps at 200 entries, oldest first", () => {
  const store = createMemStore();
  let t = 0;
  const opts = { storage: store, now: () => t++ };
  for (let i = 0; i < MAX_SERIES_PREFS; i++) {
    setSeriesSource(1000 + i, "vidsrc", opts);
  }
  assert.strictEqual(countSeriesPrefs({ storage: store }), MAX_SERIES_PREFS);
  // Touch the newest (1000) so the oldest (999) is the eviction victim instead.
  setSeriesSource(1000, "vidfast", opts);
  setSeriesSource(9999, "hianime", opts);
  assert.strictEqual(countSeriesPrefs({ storage: store }), MAX_SERIES_PREFS);
  assert.strictEqual(getSeriesPrefs(1000, { storage: store }).sourceId, "vidfast");
  assert.strictEqual(getSeriesPrefs(9999, { storage: store }).sourceId, "hianime");
});

test("clear removes the series entry", () => {
  const store = createMemStore();
  setSeriesSource(77, "vidsrc", { storage: store });
  assert.strictEqual(clearSeriesPrefs(77, { storage: store }), true);
  assert.strictEqual(getSeriesPrefs(77, { storage: store }), null);
});
