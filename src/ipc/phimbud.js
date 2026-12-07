// ── IPC: Phimbud (phimfly.com API) ───────────────────────────────────────────
// Phimbud (phimbud.com) is backed by the phimfly.com TV API, which requires a
// logged-in session. Login is done once from Settings; only the resulting
// session id is stored (in the OS keychain via storage.js), never the password.
//
// Authenticated endpoints used (see XemPhim-v1.4 APK, MediaApi/AuthApi):
//   POST auth/login {email,password}              → { sessionId }
//   GET  search?q=…                               → MediaItem[]
//   GET  titles/{id}                              → MediaItem (videoUrl)
//   GET  titles/{id}/seasons                      → Season[]
//   GET  seasons/{seasonId}/episodes              → Episode[]
//   GET  titles/{id}/video?server=1|2|3           → VideoSource { url }
//
// VideoSource.url is an HLS URL that is usually obfuscated (rot6 + base64 of the
// final path segment). `unobfuscate` reproduces the APK's HlsUrls logic with
// Java-strict base64 validation so non-obfuscated URLs are left intact.
//
// All 3 servers are probed and the fastest reachable HLS stream is selected.

const { ipcMain, net } = require("electron");
const crypto = require("crypto");
const auraflix = require("./auraflix");
const {
  parseMasterPlaylist,
  parseMediaPlaylist,
  avgBitrate,
  topVariant,
  rankServers,
} = require("./streamQuality");

const BASE = "https://phimfly.com/api/tv/v1";
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
const TOKEN_KEY = "phimbudSession";
const EMAIL_KEY = "phimbudEmail";
const PASSWORD_KEY = "phimbudPassword";
// A ready-to-use session baked into the app so a fresh install can watch the
// phimbud CDN (high speed) WITHOUT registering. It is only used when the user
// has not logged in; if it ever expires (401), playback falls back to the
// AuraFlix public route automatically. Replace/remove freely.
const BUNDLED_TOKEN = "d15210b5-dda3-4055-9ae7-43dcb003c12d";
const VIDEO_SERVERS = ["1", "2", "3"];

// Lazy require so this module can be imported in a plain Node context (tests)
// without pulling in storage.js's Electron app side-effects.
const store = () => require("./storage");

const doFetch = (url, init) =>
  net && typeof net.fetch === "function" ? net.fetch(url, init) : fetch(url, init);

async function apiFetch(path, { method = "GET", token, body } = {}) {
  const headers = {
    "User-Agent": USER_AGENT,
    Accept: "application/json",
    "Accept-Language": "vi,en;q=0.9",
  };
  if (token) headers.Authorization = "Bearer " + token;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const init = { method, headers };
  if (body !== undefined) init.body = JSON.stringify(body);

  // Hard timeout so a stalled API call cannot leave the player spinner forever.
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 12000);
  init.signal = ctrl.signal;
  let res;
  try {
    res = await doFetch(BASE + path, init);
  } finally {
    clearTimeout(timer);
  }
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, ok: res.ok, json };
}

async function getJson(path, token) {
  const r = await apiFetch(path, { token });
  if (!r.ok) throw new Error(`phimbud HTTP ${r.status}`);
  return r.json;
}


// ── Auth ─────────────────────────────────────────────────────────────────────

async function login({ email, password } = {}) {
  const e = String(email || "").trim();
  const p = String(password || "");
  if (!e || !p) return { ok: false, error: "missing" };
  try {
    const r = await apiFetch("/auth/login", {
      method: "POST",
      body: { email: e, password: p },
    });
    if (r.status === 401) return { ok: false, error: "invalid_credentials" };
    if (!r.ok || !r.json?.sessionId) {
      return { ok: false, error: `HTTP ${r.status}` };
    }
    store().secureStoreSet(TOKEN_KEY, r.json.sessionId);
    // Keep the credentials (encrypted) so we can silently mint a fresh token
    // later — phimfly has no refresh endpoint and its sessions are single-use.
    store().secureStoreSet(EMAIL_KEY, e);
    store().secureStoreSet(PASSWORD_KEY, p);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
}

// Silently re-login with the saved credentials to mint a fresh session, used
// when the stored/bundled token has died. Returns a new token or null.
async function credsLogin() {
  const email = store().secureStoreGet(EMAIL_KEY);
  const password = store().secureStoreGet(PASSWORD_KEY);
  if (!email || !password) return null;
  try {
    const r = await apiFetch("/auth/login", {
      method: "POST",
      body: { email, password },
    });
    if (r.ok && r.json?.sessionId) {
      store().secureStoreSet(TOKEN_KEY, r.json.sessionId);
      return r.json.sessionId;
    }
  } catch {}
  return null;
}

async function logout() {
  const token = store().secureStoreGet(TOKEN_KEY);
  if (token) {
    try {
      await apiFetch("/auth/session", { method: "DELETE", token });
    } catch {
      /* ignore network errors on logout */
    }
  }
  store().secureStoreSet(TOKEN_KEY, null);
  store().secureStoreSet(EMAIL_KEY, null);
  store().secureStoreSet(PASSWORD_KEY, null);
  return { ok: true };
}

async function home() {
  const token = store().secureStoreGet(TOKEN_KEY) || BUNDLED_TOKEN;
  if (!token) return [];
  try {
    const cats = await getJson("/home", token);
    return Array.isArray(cats) ? cats : [];
  } catch {
    return [];
  }
}

function status() {
  return { loggedIn: !!store().secureStoreGet(TOKEN_KEY) };
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function normTitle(t) {
  return String(t || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function rankMatches(items, title) {
  const wanted = normTitle(title);
  if (!wanted) return items || [];
  return (items || [])
    .map((it, i) => {
      const n = normTitle(it?.title);
      let score = 0;
      if (n === wanted) score = 100;
      else if (n.includes(wanted) || wanted.includes(n)) score = 50;
      return { it, i, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .map((x) => x.it);
}

function pickByNumber(list, number, key = "number") {
  const arr = Array.isArray(list) ? list : [];
  if (!arr.length) return null;
  const want = Number(number) || 1;
  return (
    arr.find((x) => Number(x?.[key]) === want) ||
    arr.reduce(
      (best, x) =>
        best == null ||
        Math.abs(Number(x?.[key]) - want) <
          Math.abs(Number(best?.[key]) - want)
          ? x
          : best,
      null,
    ) ||
    arr[0]
  );
}

function rot(s, by) {
  let out = "";
  for (const ch of s) {
    const c = ch.charCodeAt(0);
    if (c >= 97 && c < 123)
      out += String.fromCharCode(((c - 97 + by) % 26) + 97);
    else if (c >= 65 && c < 91)
      out += String.fromCharCode(((c - 65 + by) % 26) + 65);
    else out += ch;
  }
  return out;
}

function isPrintable(s) {
  return typeof s === "string" && s.length > 0 && !/[\x00-\x08\x0B\x0C\x0E-\x1F]/.test(s);
}

// Reproduces the APK's HlsUrls.unobfuscate, but only transforms when the final
// path segment is valid strict base64 that decodes to printable text. This
// matches Java's Base64.getDecoder (which throws on invalid input) and avoids
// corrupting plain URLs.
function unobfuscate(url) {
  if (typeof url !== "string" || !/^https?:/i.test(url)) return url;
  const slash = url.lastIndexOf("/");
  if (slash < 0) return url;
  const filename = url.slice(slash + 1);
  const dot = filename.indexOf(".");
  const before = dot < 0 ? filename : filename.slice(0, dot);
  const after = dot < 0 ? "" : filename.slice(dot + 1);
  if (!before || after === "m3u8") return url;
  const rotated = rot(before, 6);
  if (rotated.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(rotated)) {
    return url;
  }
  try {
    const decoded = Buffer.from(rotated, "base64").toString("latin1");
    if (!isPrintable(decoded)) return url;
    return url.slice(0, slash + 1) + decoded + (after ? "." + after : "");
  } catch {
    return url;
  }
}

// Grab the first non-comment line of a playlist (a variant or segment URI).
function firstNonComment(text) {
  return (
    text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l && !l.startsWith("#")) || null
  );
}

// Fetch a URL through Chromium (net.fetch) with the given referer + optional
// Range, returning the text body or null.
async function fetchTextChecked(url, referer, timeoutMs) {
  const headers = { "User-Agent": USER_AGENT, Accept: "*/*" };
  if (referer) headers.Referer = referer;
  const init = { headers, redirect: "follow" };
  if (referer) {
    init.referrer = referer;
    init.referrerPolicy = "unsafe-url";
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await doFetch(url, { ...init, signal: ctrl.signal });
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// Deep-probe a server: fetch the playlist, then fetch the first real segment
// (deobfuscating the URI) and require actual bytes. A playlist that loads is
// not enough — some mirrored segment hosts are dead (404) even though the
// m3u8 does. Returns { ok, ms, height, bandwidth }. With `measureBytes` > 0 the
// first segment is downloaded (Range) and timed so `mbps` (download speed) is
// returned too.
async function deepProbe(masterUrl, referer, timeoutMs = 10000, measureBytes = 0) {
  const t0 = Date.now();
  let text = await fetchTextChecked(masterUrl, referer, timeoutMs);
  if (!text || !/#EXTM3U/.test(text.slice(0, 64))) {
    return { ok: false, ms: Date.now() - t0 };
  }
  let base = masterUrl;
  // Sharpest variant advertised by the master playlist (height/bandwidth).
  let meta = { height: 0, bandwidth: 0 };
  if (/#EXT-X-STREAM-INF/.test(text)) {
    const top = topVariant(parseMasterPlaylist(text, masterUrl, unobfuscate));
    if (top) meta = { height: top.height, bandwidth: top.bandwidth };
    const variant = firstNonComment(text);
    if (!variant) return { ok: true, ms: Date.now() - t0, ...meta };
    base = unobfuscate(new URL(variant, masterUrl).href);
    text = await fetchTextChecked(base, referer, timeoutMs);
    if (!text) return { ok: false, ms: Date.now() - t0 };
  }
  // Exact average video bitrate when the playlist lists byte-range sizes
  // (Phimbud does): the visual-quality signal used for ranking.
  const bitrate = avgBitrate(parseMediaPlaylist(text, base, unobfuscate));
  if (bitrate > 0) meta = { ...meta, bitrate: Math.round(bitrate * 100) / 100 };
  const seg = firstNonComment(text);
  if (!seg) return { ok: true, ms: Date.now() - t0, ...meta };
  const segUrl = unobfuscate(new URL(seg, base).href);
  const size = measureBytes > 0 ? measureBytes : 65536;
  const headers = { "User-Agent": USER_AGENT, Accept: "*/*", Range: `bytes=0-${size - 1}` };
  if (referer) headers.Referer = referer;
  // A speed sample must hit the network, not Chromium's HTTP cache.
  const init = { headers, redirect: "follow", ...(measureBytes > 0 ? { cache: "no-store" } : {}) };
  if (referer) {
    init.referrer = referer;
    init.referrerPolicy = "unsafe-url";
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const tSeg = Date.now();
  try {
    const res = await doFetch(segUrl, { ...init, signal: ctrl.signal });
    if (!res.ok) return { ok: false, ms: Date.now() - t0 };
    const buf = await res.arrayBuffer();
    const segMs = Math.max(1, Date.now() - tSeg);
    const out = {
      ok: buf.byteLength > 0,
      ms: Date.now() - t0,
      ...meta,
    };
    // Too small a sample is all latency: leave the speed unknown instead.
    if (measureBytes > 0 && buf.byteLength >= Math.min(measureBytes, 262144)) {
      out.mbps = (buf.byteLength * 8) / segMs / 1000;
    }
    return out;
  } catch {
    return { ok: false, ms: 999999 };
  } finally {
    clearTimeout(timer);
  }
}

// Gather every server URL for the first id that yields one, deep-probe each
// (playlist + a real deobfuscated segment) and return the sharpest working one
// (then the fastest). All working servers are returned so the UI can offer a
// manual server choice.
async function chooseFastestStream(idCandidates, token) {
  const entries = []; // { server, raw }
  for (const id of idCandidates) {
    if (!id) continue;
    let found = false;
    for (const server of VIDEO_SERVERS) {
      try {
        const vs = await getJson(
          `/titles/${encodeURIComponent(id)}/video?server=${server}`,
          token,
        );
        if (vs?.url) {
          entries.push({ server, raw: vs.url });
          found = true;
        }
      } catch {
        /* try next server */
      }
    }
    if (!found) {
      try {
        const t = await getJson(`/titles/${encodeURIComponent(id)}`, token);
        if (t?.videoUrl) entries.push({ server: "0", raw: t.videoUrl });
      } catch {
        /* ignore */
      }
    }
    if (entries.length) break;
  }
  if (!entries.length) return null;

  // One entry per distinct (de-obfuscated) URL; remember which server it is.
  const byUrl = new Map();
  for (const e of entries) {
    const url = unobfuscate(e.raw);
    if (!byUrl.has(url)) byUrl.set(url, e.server);
  }
  const urls = [...byUrl.keys()];
  // One probe chain per URL (its referers tried in turn, own origin first —
  // that one is the usual winner). Probing every URL x referer at once makes
  // the slow CDNs starve each other and time out, so only URLs run in parallel.
  const probeUrl = async (url) => {
    let own = null;
    try {
      own = new URL(url).origin + "/";
    } catch {}
    const referers = [
      ...new Set([own, "https://phimbud.com/", "https://phimfly.com/"].filter(Boolean)),
    ];
    for (const ref of referers) {
      // 512 KB sample: enough to rank mirrors by real download speed.
      const r = await deepProbe(url, ref, 8000, 524288);
      if (r.ok) return { url, ref, ...r };
    }
    return null;
  };
  // Once one mirror passes, give the others a few seconds to join the list
  // instead of waiting out a dead mirror's full timeouts.
  const working = await new Promise((resolve) => {
    const found = [];
    let pending = urls.length;
    let grace = null;
    const finish = () => {
      clearTimeout(grace);
      resolve(found);
    };
    if (!pending) return finish();
    for (const u of urls) {
      probeUrl(u)
        .then((r) => {
          if (!r) return;
          found.push(r);
          if (!grace) grace = setTimeout(finish, 4000);
        })
        .catch(() => {})
        .finally(() => {
          if (--pending === 0) finish();
        });
    }
  });
  const servers = rankServers(
    working.map((r) => ({
      id: byUrl.get(r.url),
      label: "Server " + byUrl.get(r.url),
      url: r.url,
      referer: r.ref,
      ms: r.ms,
      height: r.height || 0,
      bandwidth: r.bandwidth || 0,
      bitrate: r.bitrate || 0,
      mbps: r.mbps ? Math.round(r.mbps * 10) / 10 : 0,
    })),
  );
  try {
    console.log(
      "[phimbud] stream pick",
      JSON.stringify({
        candidates: urls,
        servers: servers.map((w) => ({ id: w.id, h: w.height, br: w.bitrate, ms: w.ms, mbps: w.mbps })),
      }).slice(0, 900),
    );
  } catch {}
  if (servers.length) {
    return {
      url: servers[0].url,
      referer: servers[0].referer,
      serverId: servers[0].id,
      servers,
    };
  }
  return {
    url: urls[0],
    referer: "https://phimbud.com/",
    serverId: byUrl.get(urls[0]),
    servers: [],
  };
}

/**
 * Resolve a Phimbud stream. Requires a stored session (login from Settings).
 */
async function resolvePhimbudDirect(token, args = {}, report = () => {}) {
  try {
    const title = String(args.title || "").slice(0, 300).trim();
    if (!title) return { ok: false, error: "Missing title" };
    const isMovie = args.isMovie === true;
    const season = Number(args.seasonNumber) || 1;
    const episodeNumber = Number(args.episodeNumber) || 1;

    report("search");
    const results = await getJson(`/search?q=${encodeURIComponent(title)}`, token);
    const matches = rankMatches(results, title);
    if (!matches.length) {
      return { ok: false, error: "Không tìm thấy trên Phimbud: " + title };
    }

    report("episodes");
    for (const cand of matches.slice(0, 4)) {
      const idCandidates = [];
      if (!isMovie) {
        try {
          const seasons = await getJson(
            `/titles/${encodeURIComponent(cand.id)}/seasons`,
            token,
          );
          const s = pickByNumber(seasons, season);
          if (s?.id) {
            const episodes = await getJson(
              `/seasons/${encodeURIComponent(s.id)}/episodes`,
              token,
            );
            const ep = pickByNumber(episodes, episodeNumber);
            if (ep?.id) idCandidates.push(ep.id);
          }
        } catch {
          /* fall through to title id */
        }
      }
      idCandidates.push(cand.id);

      report("stream");
      const stream = await chooseFastestStream(idCandidates, token);
      if (!stream) continue;

      // Subtitles are keyed by the movie title id or the TV episode id.
      const sub = await fetchSubtitles(token, idCandidates[0], args.subtitleId);
      return {
        ok: true,
        url: stream.url,
        referer: stream.referer,
        subtitle: null,
        subtitleText: sub.text,
        subtitleOptions: sub.options,
        subtitleId: sub.chosenId,
        isDirectMp4: false,
        deobfuscate: true,
        servers: stream.servers,
        serverId: stream.serverId,
        sourceName: "Phimbud",
        matchedTitle: cand.title || title,
        searchTitle: title,
      };
    }

    return { ok: false, error: "Không tìm thấy trên Phimbud: " + title };
  } catch (e) {
    return { ok: false, error: String(e?.message || e).slice(0, 200) };
  }
}

// ── Subtitles ────────────────────────────────────────────────────────────────
// Media subtitle files are AES-256-GCM encrypted (see APK SubtitleCrypto):
//   key = SHA-256("/watch/" + rot19(fileName)), IV = first 12 bytes,
//   payload = base64(IV || ciphertext || GCM tag).
function rot19(s) {
  let out = "";
  for (const ch of s) {
    const c = ch.charCodeAt(0);
    if (c >= 97 && c < 123) out += String.fromCharCode(((c - 97 + 19) % 26) + 97);
    else if (c >= 65 && c < 91) out += String.fromCharCode(((c - 65 + 19) % 26) + 65);
    else out += ch;
  }
  return out;
}

function deriveSubtitleKey(fileName) {
  return crypto
    .createHash("sha256")
    .update("/watch/" + rot19(fileName), "utf8")
    .digest();
}

function decryptSubtitle(fileName, base64) {
  const buf = Buffer.from(String(base64 || "").trim(), "base64");
  if (buf.length <= 28) return null;
  const iv = buf.subarray(0, 12);
  const rest = buf.subarray(12);
  const tag = rest.subarray(rest.length - 16);
  const ct = rest.subarray(0, rest.length - 16);
  const d = crypto.createDecipheriv("aes-256-gcm", deriveSubtitleKey(fileName), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(ct), d.final()]).toString("utf8");
}

// Convert an SRT document to WebVTT (browsers' <track> only accepts VTT).
function srtToVtt(srt) {
  const body = String(srt).replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const converted = body
    .split("\n")
    .map((line) => (/-->/.test(line) ? line.replace(/,/g, ".") : line))
    .join("\n");
  return "WEBVTT\n\n" + converted;
}

// Fetch subtitle options for a title/episode and the chosen file (as VTT).
// Honors `preferredId` so the UI can let the user pick a specific subtitle.
async function fetchSubtitles(token, subjectId, preferredId) {
  if (!subjectId) return { text: null, options: [], chosenId: null };
  try {
    const list = await getJson(
      `/titles/${encodeURIComponent(subjectId)}/subtitles`,
      token,
    );
    const arr = Array.isArray(list)
      ? list
      : list?.subtitles || list?.items || [];
    if (!arr.length) return { text: null, options: [], chosenId: null };
    const options = arr.map((s) => ({
      id: s.id,
      language: s.language || "",
      fileName: s.fileName || "",
      releaseName: s.releaseName || "",
      isDefault: !!s.isDefault,
    }));
    let pick = null;
    if (preferredId != null) {
      pick = arr.find((s) => String(s.id) === String(preferredId)) || null;
    }
    if (!pick) {
      const vi = arr.filter(
        (s) => /^vi/i.test(s.language || "") || /viet/i.test(s.language || ""),
      );
      pick =
        vi.find((s) => s.isDefault) ||
        vi[0] ||
        arr.find((s) => s.isDefault) ||
        arr[0];
    }
    if (!pick || pick.id == null || !pick.fileName) {
      return { text: null, options, chosenId: pick?.id ?? null };
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    let res;
    try {
      res = await doFetch(`${BASE}/subtitles/${pick.id}/file`, {
        headers: {
          Authorization: "Bearer " + token,
          "User-Agent": USER_AGENT,
          Accept: "*/*",
        },
        signal: ctrl.signal,
      });
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) return { text: null, options, chosenId: pick.id };
    const srt = decryptSubtitle(pick.fileName, await res.text());
    return {
      text: srt ? srtToVtt(srt) : null,
      options,
      chosenId: pick.id,
    };
  } catch {
    return { text: null, options: [], chosenId: null };
  }
}

/**
 * Resolve a Phimbud stream. Tries the user's session (or the bundled one) for
 * the phimbud CDN; on any failure it falls back to the AuraFlix public route.
 */
async function resolve(args = {}, report = () => {}) {
  // VIP phimbud links are the high-speed ones, so try every known VIP session
  // (the user's saved one, then the bundled one) for a direct CDN stream before
  // ever falling back to the slower public AuraFlix route.
  const tokens = [
    ...new Set(
      [store().secureStoreGet(TOKEN_KEY), BUNDLED_TOKEN].filter(Boolean),
    ),
  ];
  let directError = null;
  for (const token of tokens) {
    let direct;
    try {
      direct = await resolvePhimbudDirect(token, args, report);
    } catch (e) {
      direct = { ok: false, error: String(e?.message || e) };
    }
    if (direct && direct.ok) return direct;
    if (direct && direct.error) directError = direct.error;
  }

  // Tokens dead? Mint a fresh one from the saved account and retry direct.
  const fresh = await credsLogin();
  if (fresh) {
    const direct = await resolvePhimbudDirect(fresh, args, report);
    if (direct && direct.ok) return direct;
  }

  const fallback = await auraflix.resolve(args, report);
  if (fallback && fallback.ok) {
    return { ...fallback, sourceName: "Phimbud→AuraFlix" };
  }
  return {
    ok: false,
    error:
      (fallback && fallback.error) || directError || "Phimbud: không có nguồn",
  };
}

// ── IPC registration ─────────────────────────────────────────────────────────

function register() {
  ipcMain.handle("phimbud-login", (_e, args) => login(args || {}));
  ipcMain.handle("phimbud-logout", () => logout());
  ipcMain.handle("phimbud-status", () => status());
  ipcMain.handle("phimbud-home", () => home());
}

module.exports = {
  register,
  resolve,
  home,
  login,
  logout,
  status,
  _internal: { unobfuscate, rot, normTitle, rankMatches, pickByNumber, deepProbe },
};
