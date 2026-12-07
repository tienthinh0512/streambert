// "Remind Me" for unreleased titles — pure, injectable storage.
//
// Entries live under the (profile-scoped) "reminders" key:
//   [{ key, id, media_type, title, releaseDate, notified }]
// All exports accept optional `storage`/`profileId` so they can be tested
// without a browser and namespaced per profile in the real app.

import { createLocalStore, profileKeyPrefix } from "./profileScope.mjs";

export const REMINDERS_KEY = "reminders";

let _defaultStore = null;
function store(opts) {
  if (opts?.storage) return opts.storage;
  if (!_defaultStore) _defaultStore = createLocalStore();
  return _defaultStore;
}

// `profileId` is intended for injected stores (tests / callers that manage
// their own namespacing). The default createLocalStore already applies profile
// scoping via scopedKey and skips keys that already start with "p_", so the
// default path (no profileId) never double-prefixes.
export function remindersStorageKey(profileId) {
  if (!profileId) return REMINDERS_KEY;
  return `${profileKeyPrefix(profileId)}${REMINDERS_KEY}`;
}

function keyFor(opts) {
  return remindersStorageKey(opts?.profileId);
}

function read(opts) {
  const raw = store(opts).get(keyFor(opts));
  return Array.isArray(raw) ? raw.filter((e) => e && e.key) : [];
}

function write(list, opts) {
  store(opts).set(keyFor(opts), list);
}

export function reminderKey(item) {
  if (!item || item.id == null) return null;
  const type = item.media_type === "tv" ? "tv" : "movie";
  return `${type}_${item.id}`;
}

function normalize(item) {
  const key = item?.key || reminderKey(item);
  if (!key || item?.id == null) return null;
  return {
    key,
    id: item.id,
    media_type: item.media_type === "tv" ? "tv" : "movie",
    title: String(item.title || item.name || ""),
    poster_path: item.poster_path || null,
    releaseDate: String(
      item.releaseDate || item.release_date || item.first_air_date || "",
    ),
    notified: !!item.notified,
  };
}

export function listReminders(opts) {
  return read(opts);
}

export function isReminded(item, opts) {
  const key = reminderKey(item);
  if (!key) return false;
  return read(opts).some((e) => e.key === key);
}

export function addReminder(item, opts) {
  const entry = normalize(item);
  if (!entry) return null;
  const list = read(opts);
  const existing = list.find((e) => e.key === entry.key);
  if (existing) return existing;
  list.push(entry);
  write(list, opts);
  return entry;
}

export function removeReminder(item, opts) {
  const key = reminderKey(item);
  if (!key) return false;
  const list = read(opts);
  const next = list.filter((e) => e.key !== key);
  if (next.length === list.length) return false;
  write(next, opts);
  return true;
}

export function toggleReminder(item, opts) {
  if (isReminded(item, opts)) {
    removeReminder(item, opts);
    return false;
  }
  addReminder(item, opts);
  return true;
}

export function markNotified(keys, opts) {
  const set = new Set(Array.isArray(keys) ? keys : [keys]);
  const list = read(opts).map((e) =>
    set.has(e.key) ? { ...e, notified: true } : e,
  );
  write(list, opts);
  return list;
}

function todayStr(today) {
  const d = today || new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function isReleased(entry, today) {
  if (!entry?.releaseDate) return false;
  return entry.releaseDate.slice(0, 10) <= todayStr(today);
}

export function dueReminders(opts, today) {
  return read(opts).filter((e) => e && !e.notified && isReleased(e, today));
}

export function upcomingReminders(opts, today) {
  return read(opts).filter((e) => e && !isReleased(e, today));
}
