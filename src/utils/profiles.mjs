// Multi-profile + PIN + Kids Mode — pure, injectable storage/crypto.
//
// Storage layout:
//   profiles         -> [{ id, name, color, avatar, isKids, pinHash?, pinSalt? }]
//   activeProfileId  -> string
// Personal data keys are scoped by profileScope/storage. The DEFAULT profile
// keeps the existing unprefixed keys (no migration, no data loss).
//
// Unit-tested with an injected `storage` and `crypto`; never touches the DOM.

import {
  DEFAULT_PROFILE_ID,
  KIDS_AGE_LIMIT,
  createLocalStore,
  profileKeyPrefix,
  scopedKey,
} from "./profileScope.mjs";

export { KIDS_AGE_LIMIT };

export const PROFILE_COLORS = [
  "#e50914",
  "#f5a623",
  "#4caf50",
  "#2196f3",
  "#9c27b0",
  "#ff6b9d",
  "#00bcd4",
  "#8bc34a",
];
export const PROFILE_AVATARS = [
  "default",
  "fox",
  "panda",
  "robot",
  "ghost",
  "cat",
  "alien",
  "star",
];

export const DEFAULT_PROFILE = {
  id: DEFAULT_PROFILE_ID,
  name: "Default",
  color: PROFILE_COLORS[0],
  avatar: "default",
  isKids: false,
};

let _defaultStore = null;
function store(opts) {
  if (opts?.storage) return opts.storage;
  if (!_defaultStore) _defaultStore = createLocalStore();
  return _defaultStore;
}

function cryptoObj(opts) {
  return opts?.crypto || (typeof globalThis !== "undefined" ? globalThis.crypto : null);
}

function readProfiles(opts) {
  const list = store(opts).get("profiles");
  return Array.isArray(list) ? list.filter((p) => p && typeof p.id === "string") : [];
}

function writeProfiles(opts, list) {
  store(opts).set("profiles", list);
}

function randomHex(bytes, opts) {
  const c = cryptoObj(opts);
  const arr = new Uint8Array(bytes);
  if (c?.getRandomValues) {
    c.getRandomValues(arr);
  } else {
    for (let i = 0; i < arr.length; i++) arr[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(arr, (b) => b.toString(16).padStart(2, "0")).join("");
}

function randomId(opts) {
  return `p${Date.now().toString(36)}${randomHex(4, opts)}`;
}

export function isValidPin(pin) {
  return typeof pin === "string" && /^\d{4}$/.test(pin);
}

async function sha256Hex(text, opts) {
  const c = cryptoObj(opts);
  if (!c?.subtle) throw new Error("crypto.subtle unavailable");
  const data = new TextEncoder().encode(text);
  const digest = await c.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

export async function hashPin(pin, opts) {
  if (!isValidPin(pin)) throw new Error("PIN must be 4 digits");
  const pinSalt = randomHex(16, opts);
  const pinHash = await sha256Hex(`${pinSalt}:${pin}`, opts);
  return { pinHash, pinSalt };
}

export async function verifyPin(profile, pin, opts) {
  if (!profile?.pinHash || !profile?.pinSalt) return true;
  if (!isValidPin(pin)) return false;
  try {
    const hash = await sha256Hex(`${profile.pinSalt}:${pin}`, opts);
    return hash === profile.pinHash;
  } catch {
    return false;
  }
}

export function profileIsLocked(profile) {
  return !!(profile && profile.pinHash && profile.pinSalt);
}

export function ensureProfiles(opts) {
  let list = readProfiles(opts);
  let changed = false;
  if (list.length === 0) {
    list = [{ ...DEFAULT_PROFILE }];
    writeProfiles(opts, list);
    changed = true;
  }
  let active = store(opts).get("activeProfileId");
  if (!active || !list.some((p) => p.id === active)) {
    active = list[0]?.id || DEFAULT_PROFILE_ID;
    store(opts).set("activeProfileId", active);
    changed = true;
  }
  return { profiles: list, activeId: active, changed };
}

export function listProfiles(opts) {
  return readProfiles(opts);
}

export function getActiveProfileId(opts) {
  return store(opts).get("activeProfileId") || null;
}

export function getActiveProfile(opts) {
  const id = getActiveProfileId(opts);
  if (!id) return null;
  return readProfiles(opts).find((p) => p.id === id) || null;
}

export function getProfile(id, opts) {
  return readProfiles(opts).find((p) => p.id === id) || null;
}

function sanitizeInput(input) {
  const name = String(input?.name || "").trim().slice(0, 40) || "Profile";
  const color =
    typeof input?.color === "string" && /^#[0-9a-fA-F]{3,8}$/.test(input.color)
      ? input.color
      : PROFILE_COLORS[0];
  const avatar =
    typeof input?.avatar === "string" && PROFILE_AVATARS.includes(input.avatar)
      ? input.avatar
      : "default";
  return { name, color, avatar, isKids: !!input?.isKids };
}

export async function createProfile(input, opts) {
  const list = readProfiles(opts);
  const base = sanitizeInput(input);
  const profile = { id: randomId(opts), ...base };
  if (input?.pin) {
    if (!isValidPin(input.pin)) throw new Error("PIN must be 4 digits");
    const { pinHash, pinSalt } = await hashPin(input.pin, opts);
    profile.pinHash = pinHash;
    profile.pinSalt = pinSalt;
  }
  list.push(profile);
  writeProfiles(opts, list);
  return profile;
}

export async function updateProfile(id, patch, opts) {
  const list = readProfiles(opts);
  const idx = list.findIndex((p) => p.id === id);
  if (idx < 0) return null;
  const current = { ...list[idx] };
  if (
    patch?.name !== undefined ||
    patch?.color !== undefined ||
    patch?.avatar !== undefined ||
    patch?.isKids !== undefined
  ) {
    Object.assign(current, sanitizeInput({ ...list[idx], ...patch }));
  }
  if (patch && "pin" in patch) {
    if (patch.pin === null || patch.pin === "") {
      delete current.pinHash;
      delete current.pinSalt;
    } else {
      if (!isValidPin(patch.pin)) throw new Error("PIN must be 4 digits");
      const { pinHash, pinSalt } = await hashPin(patch.pin, opts);
      current.pinHash = pinHash;
      current.pinSalt = pinSalt;
    }
  }
  list[idx] = current;
  writeProfiles(opts, list);
  return current;
}

function removeProfileKeys(id, opts) {
  const s = store(opts);
  const prefix = profileKeyPrefix(id);
  if (typeof s.removeByPrefix === "function") {
    s.removeByPrefix(prefix);
    return;
  }
  if (typeof s.keys === "function") {
    s.keys()
      .filter((k) => k.startsWith(prefix))
      .forEach((k) => s.remove(k));
  }
}

export function deleteProfile(id, opts) {
  const list = readProfiles(opts);
  if (list.length <= 1) return { ok: false, reason: "last-profile" };
  const idx = list.findIndex((p) => p.id === id);
  if (idx < 0) return { ok: false, reason: "not-found" };
  const [removed] = list.splice(idx, 1);
  writeProfiles(opts, list);
  removeProfileKeys(removed.id, opts);
  const active = store(opts).get("activeProfileId");
  if (active === removed.id) {
    store(opts).set("activeProfileId", list[0]?.id || DEFAULT_PROFILE_ID);
  }
  return { ok: true, removed };
}

export function setActiveProfile(id, opts) {
  const list = readProfiles(opts);
  const profile = list.find((p) => p.id === id);
  if (!profile) return null;
  store(opts).set("activeProfileId", id);
  return profile;
}

export function effectiveAgeLimit(baseLimit, profile) {
  if (profile?.isKids) {
    const n =
      baseLimit === null || baseLimit === undefined || baseLimit === ""
        ? null
        : Number(baseLimit);
    if (n === null || Number.isNaN(n)) return KIDS_AGE_LIMIT;
    return Math.min(n, KIDS_AGE_LIMIT);
  }
  return baseLimit;
}

export function profileStorageKey(profileId, key) {
  return scopedKey(key, {
    id: profileId,
    isDefault: profileId === DEFAULT_PROFILE_ID,
  });
}
