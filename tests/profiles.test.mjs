import test from "node:test";
import assert from "node:assert";
import {
  ensureProfiles,
  createProfile,
  deleteProfile,
  listProfiles,
  getActiveProfile,
  hashPin,
  verifyPin,
  effectiveAgeLimit,
  profileStorageKey,
  KIDS_AGE_LIMIT,
} from "../src/utils/profiles.mjs";
import { scopedKey } from "../src/utils/profileScope.mjs";
import { createMemStore } from "./_memstore.mjs";

const opts = (store) => ({ storage: store, crypto: globalThis.crypto });

test("first run creates a Default profile with unprefixed keys", () => {
  const store = createMemStore();
  const { profiles, activeId } = ensureProfiles(opts(store));
  assert.strictEqual(profiles.length, 1);
  assert.strictEqual(profiles[0].id, "default");
  assert.strictEqual(activeId, "default");
  assert.strictEqual(profileStorageKey("default", "saved"), "saved");
  assert.strictEqual(
    scopedKey("saved", { id: "default", isDefault: true }),
    "saved",
  );
});

test("non-default profiles namespace personal keys", () => {
  assert.strictEqual(profileStorageKey("abc123", "saved"), "p_abc123_saved");
  assert.strictEqual(
    scopedKey("progress", { id: "abc123", isDefault: false }),
    "p_abc123_progress",
  );
  // Non-personal keys stay global.
  assert.strictEqual(
    scopedKey("playerSource", { id: "abc123", isDefault: false }),
    "playerSource",
  );
});

test("ensureProfiles is migration-safe (keeps existing active profile)", () => {
  const store = createMemStore({
    profiles: [{ id: "default", name: "Default", isKids: false }],
    activeProfileId: "default",
  });
  const res = ensureProfiles(opts(store));
  assert.strictEqual(res.changed, false);
  assert.strictEqual(res.activeId, "default");
});

test("create / switch / delete profiles and refuse deleting the last", async () => {
  const store = createMemStore();
  ensureProfiles(opts(store));
  const p2 = await createProfile({ name: "Kid", isKids: true }, opts(store));
  assert.strictEqual(listProfiles(opts(store)).length, 2);
  assert.strictEqual(p2.isKids, true);

  const del1 = deleteProfile(p2.id, opts(store));
  assert.strictEqual(del1.ok, true);
  const delLast = deleteProfile("default", opts(store));
  assert.strictEqual(delLast.ok, false);
  assert.strictEqual(delLast.reason, "last-profile");
});

test("deleting a profile removes its prefixed keys", async () => {
  const store = createMemStore();
  ensureProfiles(opts(store));
  const p2 = await createProfile({ name: "Two" }, opts(store));
  store.set(`p_${p2.id}_saved`, { movie_1: true });
  store.set(`p_${p2.id}_progress`, { movie_1: 50 });
  store.set("saved", { movie_2: true });
  deleteProfile(p2.id, opts(store));
  const keys = store.keys();
  assert.ok(!keys.includes(`p_${p2.id}_saved`));
  assert.ok(!keys.includes(`p_${p2.id}_progress`));
  assert.ok(keys.includes("saved"), "default profile data must survive");
});

test("PIN is hashed (never plaintext) and verifies correctly", async () => {
  const { pinHash, pinSalt } = await hashPin("1234", opts(createMemStore()));
  assert.match(pinHash, /^[0-9a-f]{64}$/);
  assert.notStrictEqual(pinHash, "1234");
  assert.ok(pinSalt);
  const profile = { pinHash, pinSalt };
  assert.strictEqual(await verifyPin(profile, "1234", opts(createMemStore())), true);
  assert.strictEqual(await verifyPin(profile, "0000", opts(createMemStore())), false);
  assert.strictEqual(await verifyPin({}, "0000", opts(createMemStore())), true);
});

test("createProfile with PIN stores hash, not the PIN", async () => {
  const store = createMemStore();
  ensureProfiles(opts(store));
  const p = await createProfile({ name: "Locked", pin: "4321" }, opts(store));
  assert.ok(p.pinHash);
  assert.ok(p.pinSalt);
  assert.ok(!("pin" in p));
  assert.strictEqual(await verifyPin(p, "4321", opts(store)), true);
});

test("Kids profile caps the age limit at PG/TV-PG", () => {
  assert.strictEqual(effectiveAgeLimit(null, { isKids: true }), KIDS_AGE_LIMIT);
  assert.strictEqual(effectiveAgeLimit(13, { isKids: true }), KIDS_AGE_LIMIT);
  assert.strictEqual(effectiveAgeLimit(3, { isKids: true }), 3);
  assert.strictEqual(effectiveAgeLimit(18, { isKids: false }), 18);
});
