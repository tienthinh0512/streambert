import test from "node:test";
import assert from "node:assert";
import {
  addReminder,
  removeReminder,
  toggleReminder,
  isReminded,
  listReminders,
  dueReminders,
  markNotified,
  remindersStorageKey,
} from "../src/utils/reminders.mjs";
import { createMemStore } from "./_memstore.mjs";

const item = {
  id: 42,
  media_type: "movie",
  title: "Future Film",
  release_date: "2030-01-01",
};

test("add / isReminded / list / remove", () => {
  const store = createMemStore();
  const entry = addReminder(item, { storage: store });
  assert.strictEqual(entry.key, "movie_42");
  assert.strictEqual(isReminded(item, { storage: store }), true);
  assert.strictEqual(listReminders({ storage: store }).length, 1);
  removeReminder(item, { storage: store });
  assert.strictEqual(isReminded(item, { storage: store }), false);
});

test("toggle add then remove", () => {
  const store = createMemStore();
  assert.strictEqual(toggleReminder(item, { storage: store }), true);
  assert.strictEqual(toggleReminder(item, { storage: store }), false);
  assert.strictEqual(listReminders({ storage: store }).length, 0);
});

test("due check only returns released, unnotified reminders", () => {
  const store = createMemStore();
  addReminder({ id: 1, media_type: "movie", releaseDate: "2020-01-01" }, { storage: store });
  addReminder({ id: 2, media_type: "tv", releaseDate: "2999-01-01" }, { storage: store });
  const due = dueReminders({ storage: store }, new Date("2024-01-01"));
  assert.deepStrictEqual(due.map((e) => e.key), ["movie_1"]);
  // Notify dedupe: once marked, it is never returned again.
  markNotified(["movie_1"], { storage: store });
  assert.strictEqual(dueReminders({ storage: store }, new Date("2024-01-01")).length, 0);
});

test("per-profile prefixes keep entries isolated", () => {
  const store = createMemStore();
  addReminder(item, { storage: store, profileId: "kid" });
  assert.strictEqual(
    remindersStorageKey("kid"),
    "p_kid_reminders",
  );
  assert.strictEqual(isReminded(item, { storage: store, profileId: "kid" }), true);
  assert.strictEqual(isReminded(item, { storage: store }), false);
});
