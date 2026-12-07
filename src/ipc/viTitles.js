// ── IPC: Vietnamese titles for TMDB items TMDB has no vi translation for ──────
// With language=vi-VN TMDB falls back to the original title when a title has no
// Vietnamese translation, so many rows show English / Chinese names. The
// Vietnamese catalogues (phimapi, NguonC) carry the TMDB id next to their own
// Vietnamese name, so the title is matched by that id — exact, never by guess.

const vietsub = require("./vietsub");

const norm = (t) => vietsub._internal.normTitle(t);

// Pick the Vietnamese name for TMDB item { id, type, title } from catalogue
// search hits. Only an exact TMDB id (+ type when the hit states one) counts,
// and a "name" that is just the original title again is no translation.
function pickViTitle(items, { id, type, title }) {
  for (const it of Array.isArray(items) ? items : []) {
    if (String(it?.tmdb?.id || "") !== String(id)) continue;
    const hitType = it?.tmdb?.type;
    if (hitType && hitType !== type) continue;
    const name = String(it?.name || "").trim();
    if (name && norm(name) !== norm(title)) return name;
  }
  return null;
}

async function lookup(entry, searchers) {
  for (const search of searchers) {
    try {
      const name = pickViTitle(await search(entry.title), entry);
      if (name) return name;
    } catch {
      // catalogue down: try the next one
    }
  }
  return null;
}

const withTimeout = (p, ms) =>
  Promise.race([p, new Promise((resolve) => setTimeout(() => resolve(null), ms))]);

// entries: [{ key, id, type: "movie"|"tv", title }] -> { [key]: name | null }
async function resolveBatch(entries, { concurrency = 4, perItemMs = 5000 } = {}) {
  const { providers } = vietsub._internal;
  const searchers = [providers.phimapi, providers.nguonc].map(
    (p) => (kw) => p.search(kw),
  );
  const out = {};
  let next = 0;
  const worker = async () => {
    while (next < entries.length) {
      const e = entries[next++];
      out[e.key] = await withTimeout(lookup(e, searchers), perItemMs);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, entries.length) }, worker));
  return out;
}

function register() {
  const { ipcMain } = require("electron");
  ipcMain.handle("vi-titles", async (_e, list = []) => {
    const entries = (Array.isArray(list) ? list : [])
      .slice(0, 24)
      .map((x) => ({
        key: String(x?.key || "").slice(0, 40),
        id: Number(x?.id) || 0,
        type: x?.type === "tv" ? "tv" : "movie",
        title: String(x?.title || "").slice(0, 200).trim(),
      }))
      .filter((x) => x.key && x.id && x.title);
    return resolveBatch(entries);
  });
}

module.exports = { register, _internal: { pickViTitle, resolveBatch } };
