import test from "node:test";
import assert from "node:assert";
import {
  nextEpisodeAfter,
  shouldQueueNext,
  shouldDeleteWatched,
} from "../src/utils/smartDownloads.mjs";

const today = new Date("2020-06-01T00:00:00");
const data = {
  seasons: [
    {
      season_number: 1,
      episodes: [
        { episode_number: 1, air_date: "2020-01-01" },
        { episode_number: 2, air_date: "2020-01-02" },
      ],
    },
    {
      season_number: 2,
      episodes: [
        { episode_number: 1, air_date: "2020-02-01" },
        { episode_number: 2, air_date: "2099-01-01" },
      ],
    },
  ],
};

test("next episode in the same season", () => {
  assert.deepStrictEqual(nextEpisodeAfter(data, 1, 1, today), {
    season: 1,
    episode: 2,
  });
});

test("season rollover to the next released episode", () => {
  assert.deepStrictEqual(nextEpisodeAfter(data, 1, 2, today), {
    season: 2,
    episode: 1,
  });
});

test("skips unreleased and returns null at the last episode", () => {
  // S2E2 is unreleased, so it is skipped and there is nothing after it.
  assert.strictEqual(nextEpisodeAfter(data, 2, 1, today), null);
  assert.strictEqual(nextEpisodeAfter(data, 2, 2, today), null);
});

test("unreleased-only next episode yields null", () => {
  const onlyFuture = {
    seasons: [
      {
        season_number: 1,
        episodes: [
          { episode_number: 1, air_date: "2020-01-01" },
          { episode_number: 2, air_date: "2099-01-01" },
        ],
      },
    ],
  };
  assert.strictEqual(nextEpisodeAfter(onlyFuture, 1, 1, today), null);
});

test("shouldQueueNext requires enabled and a real next episode", () => {
  assert.strictEqual(
    shouldQueueNext({ enabled: true, next: { season: 1, episode: 2 } }),
    true,
  );
  assert.strictEqual(
    shouldQueueNext({ enabled: true, next: null }),
    false,
  );
  assert.strictEqual(
    shouldQueueNext({ enabled: false, next: { season: 1, episode: 2 } }),
    false,
  );
  assert.strictEqual(
    shouldQueueNext({
      enabled: true,
      next: { season: 1, episode: 2 },
      alreadyDownloaded: true,
    }),
    false,
  );
});

test("delete-watched guard never removes the currently playing file", () => {
  const download = { filePath: "/x.mkv", status: "completed", mediaType: "tv" };
  assert.strictEqual(
    shouldDeleteWatched({ enabled: true, download, watchedKey: "tv_1_s1e1" }),
    true,
  );
  assert.strictEqual(
    shouldDeleteWatched({
      enabled: true,
      download,
      watchedKey: "tv_1_s1e1",
      currentKey: "tv_1_s1e1",
    }),
    false,
  );
  assert.strictEqual(
    shouldDeleteWatched({ enabled: false, download, watchedKey: "tv_1_s1e1" }),
    false,
  );
  assert.strictEqual(
    shouldDeleteWatched({
      enabled: true,
      download: { ...download, isLocalOnly: true },
      watchedKey: "tv_1_s1e1",
    }),
    false,
  );
  assert.strictEqual(
    shouldDeleteWatched({
      enabled: true,
      download: { ...download, filePath: null },
      watchedKey: "tv_1_s1e1",
    }),
    false,
  );
});
