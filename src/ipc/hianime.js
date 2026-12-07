// ── IPC: HiAnime (hianime.at) episode resolver + local player server ──────────
// Re-implementation of the scraping method used by ani-cli (v5.1.6):
//   1. GET  /search?keyword=…                       → HTML, parse <h3 class="film-name">
//   2. GET  /api/theme/episode/list/{numericId}      → episode list (data-id / data-number)
//   3. GET  /api/theme/episode/servers?episodeId=…   → server list, pick "ZokoAnime"
//   4. data-hash is base64(embed url); the embed page ships `window.__P="<blob>"`
//   5. blob = base64(json XOR "otaku-embed-v1") → { src: "<master.m3u8>", subtitles: [...] }
//   6. master playlist is fetched with the embed origin as Referer
//
// Requests go through Electron's `net.fetch` (Chromium network stack, so the TLS
// fingerprint looks like a real browser, the equivalent of ani-cli's
// curl-impersonate). If it is unavailable we fall back to Node's https module.

const { app, ipcMain, net } = require("electron");
const vietsub = require("./vietsub");
const phimbud = require("./phimbud");
const daophim = require("./daophim");
const auraflix = require("./auraflix");
const hoathinh4k = require("./hoathinh4k");
const hhkungfu = require("./hhkungfu");
const logger = require("./logger");
const { probeBitrate, rankCandidates } = require("./streamQuality");
const https = require("https");
const http = require("http");
const fs = require("fs");
const dns = require("dns").promises;
const netMod = require("net");
const crypto = require("crypto");

const BASE_URL = "https://hianime.at";
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
const OBFUSCATION_KEY = Buffer.from("otaku-embed-v1", "utf8");
const SERVER_NAME = "ZokoAnime";
const MAX_TEXT_BYTES = 5 * 1024 * 1024; // scraped pages / playlists are never larger

// Keep-alive pools: HLS playback issues hundreds of small requests to one host.
const httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 16 });
const httpAgent = new http.Agent({ keepAlive: true, maxSockets: 16 });

// ── SSRF guard ────────────────────────────────────────────────────────────────
// URLs come from a third-party site (embed url, stream url, subtitles) and are
// requested from the main process / the local proxy, so they must never point
// at loopback or private networks.

function isPrivateIp(ip) {
  if (netMod.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224
    );
  }
  if (netMod.isIPv6(ip)) {
    const l = ip.toLowerCase();
    const mapped = l.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateIp(mapped[1]);
    return (
      l === "::" ||
      l === "::1" ||
      l.startsWith("fc") ||
      l.startsWith("fd") ||
      /^fe[89ab]/.test(l)
    );
  }
  return true;
}

async function assertPublicUrl(urlStr) {
  let u;
  try {
    u = new URL(urlStr);
  } catch {
    throw new Error("Invalid url");
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") {
    throw new Error("Blocked protocol");
  }
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (netMod.isIP(host)) {
    if (isPrivateIp(host)) throw new Error("Blocked address");
    return u;
  }
  if (host === "localhost" || host.endsWith(".localhost")) {
    throw new Error("Blocked address");
  }
  let addrs;
  try {
    addrs = await dns.lookup(host, { all: true });
  } catch {
    // Node's resolver can fail for DoH-only / Chromium-resolvable hosts.
    // Let Chromium (net.fetch) resolve it, rather than 403 the request.
    return u;
  }
  if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) {
    throw new Error("Blocked address");
  }
  return u;
}

// ── HTTP helpers ──────────────────────────────────────────────────────────────

function nodeGet(urlStr, headers, timeoutMs, hops = 0) {
  return new Promise((resolve, reject) => {
    let u;
    try {
      u = new URL(urlStr);
    } catch {
      return reject(new Error("invalid url: " + urlStr));
    }
    const lib = u.protocol === "http:" ? http : https;
    const req = lib.request(
      {
        hostname: u.hostname,
        port: u.port || undefined,
        path: u.pathname + u.search,
        method: "GET",
        headers: { "Accept-Encoding": "identity", ...headers },
        agent: lib === https ? httpsAgent : httpAgent,
      },
      (res) => {
        if (
          res.statusCode >= 300 &&
          res.statusCode < 400 &&
          res.headers.location &&
          hops < 8
        ) {
          res.resume();
          const loc = new URL(res.headers.location, urlStr).href;
          return assertPublicUrl(loc)
            .then(() => resolve(nodeGet(loc, headers, timeoutMs, hops + 1)))
            .catch(reject);
        }
        const chunks = [];
        let size = 0;
        res.on("data", (c) => {
          size += c.length;
          if (size > MAX_TEXT_BYTES) {
            req.destroy(new Error("response too large"));
            return;
          }
          chunks.push(c);
        });
        res.on("end", () =>
          resolve({
            status: res.statusCode,
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        );
      },
    );
    req.on("error", reject);
    req.setTimeout(timeoutMs, () => {
      req.destroy();
      reject(new Error("timeout"));
    });
    req.end();
  });
}

// Fetches a URL as text. `referer` is optional. Returns { status, body }.
async function hianimeGet(urlStr, { referer, accept } = {}) {
  await assertPublicUrl(urlStr);
  const headers = {
    "User-Agent": USER_AGENT,
    Accept: accept || "*/*",
    "Accept-Language": "en-US,en;q=0.9",
  };
  if (referer) headers["Referer"] = referer;

  if (net && typeof net.fetch === "function") {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 12000);
    try {
      const init = { headers, redirect: "follow", signal: ctrl.signal };
      if (referer) {
        init.referrer = referer;
        init.referrerPolicy = "unsafe-url";
      }
      const res = await net.fetch(urlStr, init);
      // the redirect target is only known afterwards → reject private hosts
      if (res.url && res.url !== urlStr) await assertPublicUrl(res.url);
      const len = parseInt(res.headers.get("content-length") || "0", 10);
      if (len > MAX_TEXT_BYTES) throw new Error("response too large");
      const body = await res.text();
      if (body.length > MAX_TEXT_BYTES) throw new Error("response too large");
      return { status: res.status, body };
    } catch (e) {
      if (e?.name === "AbortError") throw new Error("timeout");
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }
  return nodeGet(urlStr, headers, 12000);
}

// Same as hianimeGet, but throws on anything that is not 2xx and detects the
// Cloudflare challenge page.
async function hianimeCurl(urlStr, opts) {
  const res = await hianimeGet(urlStr, opts);
  if (/<title>\s*Just a moment/i.test(res.body)) {
    throw new Error("Blocked by Cloudflare (HiAnime)");
  }
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`Request failed: HTTP ${res.status} from ${urlStr}`);
  }
  return res.body;
}

function decodeEntities(s) {
  return String(s)
    .replace(/&#0?39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

// The theme API wraps its HTML in JSON (escaped quotes/slashes). Return plain
// HTML text no matter whether the payload is JSON or raw HTML.
function unwrapApiHtml(body) {
  let text = body;
  try {
    const json = JSON.parse(body);
    const parts = [];
    const walk = (v) => {
      if (typeof v === "string") parts.push(v);
      else if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === "object") Object.values(v).forEach(walk);
    };
    walk(json);
    if (parts.length) text = parts.join("\n");
  } catch {
    // not JSON → use the raw text
  }
  return text.replace(/\\"/g, '"').replace(/\\\//g, "/").replace(/\\/g, "");
}

function getAttr(tagText, name) {
  const m = tagText.match(new RegExp(`${name}="([^"]*)"`));
  return m ? m[1] : null;
}

// ── Embed config de-obfuscation ───────────────────────────────────────────────
// base64(json XOR "otaku-embed-v1"), key repeated cyclically.

function deobfuscateBlob(blob) {
  const buf = Buffer.from(blob, "base64");
  const out = Buffer.alloc(buf.length);
  for (let i = 0; i < buf.length; i++) {
    out[i] = buf[i] ^ OBFUSCATION_KEY[i % OBFUSCATION_KEY.length];
  }
  return out.toString("utf8");
}

// ── Scraping ──────────────────────────────────────────────────────────────────

// Returns [{ id, title, jname }]
async function hianimeSearch(query) {
  const q = encodeURIComponent(query).replace(/%20/g, "+");
  const html = await hianimeCurl(`${BASE_URL}/search?keyword=${q}`, {
    accept: "text/html",
  });
  // the top-10 sidebar repeats the result markup → cut it off
  const main = html.split('id="main-sidebar"')[0];
  const results = [];
  const re = /<h3 class="film-name">([\s\S]*?)<\/h3>/g;
  let m;
  while ((m = re.exec(main))) {
    const anchor = m[1].match(/<a\s+([^>]*)>/);
    if (!anchor) continue;
    const href = getAttr(anchor[1], "href");
    const title = getAttr(anchor[1], "title");
    if (!href || !title) continue;
    const id = href.split("?")[0].replace(/\/+$/, "").split("/").pop();
    if (!id) continue;
    const jname = getAttr(anchor[1], "data-jname");
    results.push({
      id,
      title: decodeEntities(title),
      jname: jname ? decodeEntities(jname) : null,
    });
  }
  return results;
}

// Returns [{ epId, number }] for a show slug such as "one-piece-100"
async function hianimeEpisodes(showId) {
  const numericId = showId.slice(showId.lastIndexOf("-") + 1);
  if (!/^\d+$/.test(numericId)) throw new Error("Invalid show id");
  const body = await hianimeCurl(
    `${BASE_URL}/api/theme/episode/list/${numericId}`,
    { referer: BASE_URL + "/" },
  );
  const html = unwrapApiHtml(body);
  const episodes = [];
  for (const chunk of html.split("ep-item").slice(1)) {
    const number = getAttr(chunk, "data-number");
    const epId = getAttr(chunk, "data-id");
    // ids from other providers have the same shape → check the slug in the link
    if (!number || !epId || !/^\d+$/.test(epId)) continue;
    if (!chunk.includes(`/watch/${showId}?ep=`)) continue;
    episodes.push({ epId, number });
  }
  return episodes;
}

// Resolves a stream for one episode. Returns
// { masterUrl, referer, malId, subtitle, resolution } or throws.
async function hianimeStream(epId, mode) {
  const body = await hianimeCurl(
    `${BASE_URL}/api/theme/episode/servers?episodeId=${epId}`,
    { referer: BASE_URL + "/" },
  );
  const html = unwrapApiHtml(body);

  // only the ZokoAnime embed is understood by deobfuscateBlob
  let hash = null;
  for (const chunk of html.split("server-item").slice(1)) {
    if (
      getAttr(chunk, "data-type") === mode &&
      getAttr(chunk, "data-server-name") === SERVER_NAME
    ) {
      hash = getAttr(chunk, "data-hash");
      if (hash) break;
    }
  }
  if (!hash) throw new Error(`No ${SERVER_NAME} server for ${mode}`);

  const embedUrl = Buffer.from(hash, "base64").toString("utf8").trim();
  if (!/^https?:\/\//i.test(embedUrl)) throw new Error("Invalid embed url");

  // the stream host wants the embed site as referer; the embed url carries the MAL id
  const referer = embedUrl.replace(/^(https?:\/\/[^/]*).*$/, "$1/");
  const malMatch = embedUrl.match(/\/mal\/(\d+)\//);
  const malId = malMatch ? parseInt(malMatch[1], 10) : null;

  const embedHtml = await hianimeCurl(embedUrl);
  const blobMatch = embedHtml.match(/window\.__P="([^"]*)"/);
  if (!blobMatch) throw new Error("Embed config not found");

  const jsonText = deobfuscateBlob(blobMatch[1]);
  let masterUrl = null;
  let subtitle = null;
  try {
    const cfg = JSON.parse(jsonText);
    const findM3u8 = (v) => {
      if (typeof v === "string") return /\.m3u8/i.test(v) ? v : null;
      if (Array.isArray(v)) {
        for (const x of v) {
          const r = findM3u8(x);
          if (r) return r;
        }
      } else if (v && typeof v === "object") {
        if (typeof v.src === "string" && /\.m3u8/i.test(v.src)) return v.src;
        for (const x of Object.values(v)) {
          const r = findM3u8(x);
          if (r) return r;
        }
      }
      return null;
    };
    masterUrl = findM3u8(cfg);
    const subs = Array.isArray(cfg.subtitles) ? cfg.subtitles : [];
    const def = subs.find((s) => s && s.default) || null;
    subtitle = def?.src || null;
  } catch {
    // JSON.parse failed → same regexes as ani-cli
    const m = jsonText.match(/"src":"([^"]*\.m3u8[^"]*)"/);
    masterUrl = m ? m[1] : null;
    const sub = jsonText
      .split(/\},\s*\{/)
      .find((c) => /"default":true/.test(c) && /"src":"/.test(c));
    subtitle = sub ? (sub.match(/"src":"([^"]*)"/) || [])[1] || null : null;
  }
  if (!masterUrl) throw new Error("No m3u8 source in embed config");
  masterUrl = masterUrl.replace(/\\\//g, "/");
  if (subtitle) subtitle = subtitle.replace(/\\\//g, "/");

  // hls.js reads the master playlist itself and picks the levels
  const resolution = "auto";

  return { masterUrl, referer, malId, subtitle, resolution };
}

// ── AniList: resolve correct season title for S2+ ────────────────────────────

function sanitizeTitle(t) {
  return t
    .replace(/[''`´]/g, "")
    .replace(/[:!.]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeTitle(t) {
  return String(t || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function anilistSeasonTitle(baseTitle, seasonNumber) {
  return new Promise((resolve) => {
    const resolveS1 = seasonNumber <= 1;
    const query = `query($search:String){Media(search:$search,type:ANIME,sort:SEARCH_MATCH){title{english romaji}episodes relations{edges{relationType node{type format title{english romaji}episodes startDate{year}seasonYear}}}}}`;
    const body = JSON.stringify({ query, variables: { search: baseTitle } });
    const opts = {
      hostname: "graphql.anilist.co",
      path: "/",
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "Content-Length": Buffer.byteLength(body),
      },
    };

    const fallback = {
      title: baseTitle,
      romaji: null,
      episodes: null,
      nextTitle: null,
      nextRomaji: null,
    };

    const req = https.request(opts, (res) => {
      let data = "";
      res.on("data", (c) => (data += c));
      res.on("end", () => {
        try {
          const json = JSON.parse(data);
          const media = json?.data?.Media;
          if (!media) return resolve(fallback);

          const s1Romaji = media?.title?.romaji || null;
          const s1Episodes = media?.episodes || null;
          const sequels = (media.relations?.edges || [])
            .filter(
              (e) =>
                e.relationType === "SEQUEL" &&
                e.node.type === "ANIME" &&
                (e.node.format === "TV" || e.node.format === "TV_SHORT"),
            )
            .sort((a, b) => {
              const ya = a.node.startDate?.year || a.node.seasonYear || 9999;
              const yb = b.node.startDate?.year || b.node.seasonYear || 9999;
              return ya - yb;
            });

          const getTitle = (node) =>
            node.title?.english || node.title?.romaji || null;
          const getRomaji = (node) => node.title?.romaji || null;

          if (resolveS1) {
            const next = sequels[0]?.node ?? null;
            return resolve({
              title: media.title?.english || baseTitle,
              romaji: s1Romaji,
              episodes: s1Episodes,
              nextTitle: next ? getTitle(next) : null,
              nextRomaji: next ? getRomaji(next) : null,
            });
          }

          const target = sequels[seasonNumber - 2];
          if (!target) return resolve({ ...fallback, romaji: s1Romaji });

          const nextNode = sequels[seasonNumber - 1]?.node ?? null;
          resolve({
            title: getTitle(target.node) || baseTitle,
            romaji: getRomaji(target.node) || s1Romaji,
            episodes: target.node.episodes || null,
            nextTitle: nextNode ? getTitle(nextNode) : null,
            nextRomaji: nextNode ? getRomaji(nextNode) : null,
          });
        } catch {
          resolve(fallback);
        }
      });
    });
    req.on("error", () => resolve(fallback));
    req.setTimeout(8000, () => {
      req.destroy();
      resolve(fallback);
    });
    req.write(body);
    req.end();
  });
}

// ── Show cache (episode lists rarely change within a session) ────────────────

const SHOW_CACHE_TTL = 10 * 60 * 1000;
const _episodeCache = new Map(); // showId -> { ts, episodes }

async function cachedEpisodes(showId) {
  const hit = _episodeCache.get(showId);
  if (hit && Date.now() - hit.ts < SHOW_CACHE_TTL) return hit.episodes;
  const episodes = await hianimeEpisodes(showId);
  if (episodes.length) _episodeCache.set(showId, { ts: Date.now(), episodes });
  return episodes;
}

// ── Local player server ───────────────────────────────────────────────────────
// All media requests go through /proxy so the stream host always sees the right
// Referer. HLS playlists are rewritten so every sub-playlist, segment, key and
// audio rendition is proxied too.
//
// Hardening: the server only listens on 127.0.0.1, every route needs a random
// per-session token (so other local processes / web pages cannot use it as an
// open proxy), the Host header must match (DNS-rebinding), proxied targets must
// be public http(s) hosts, and the player page runs under a strict CSP.

let _playerServer = null;
let _serverToken = crypto.randomBytes(24).toString("hex");
let _currentVideoUrl = null;
let _currentVideoReferer = BASE_URL + "/";
let _currentVideoSubtitle = null;
let _currentVideoSubtitleText = null;
let _currentSubtitleFontSize = "medium";
let _currentSubtitleBg = "semi";
let _currentVideoStartTime = 0;
let _currentDeobfuscate = false;
// "max" = lock the sharpest level and buffer ahead before playing (default);
// "auto" = let hls.js adapt the level to the measured bandwidth.
let _currentQualityMode = "max";

function proxied(u) {
  return `/proxy?t=${_serverToken}&url=${encodeURIComponent(u)}`;
}

function escapeHtmlAttr(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

// JSON that is safe inside an inline <script>
function jsonForScript(v) {
  return JSON.stringify(v)
    .replace(/</g, "\\u003c")
    .replace(new RegExp("[\\u2028\\u2029]", "g"), "");
}

// Phimbud (and similar) obfuscates the URIs inside HLS playlists too (keys and
// segments), not just the initial URL. Reproduce the APK's HlsUrls.unobfuscate
// (rot6 + strict base64) so the proxy requests the real names.
function deobfuscateUrl(url) {
  if (typeof url !== "string" || !/^https?:/i.test(url)) return url;
  const slash = url.lastIndexOf("/");
  if (slash < 0) return url;
  const filename = url.slice(slash + 1);
  const dot = filename.indexOf(".");
  const before = dot < 0 ? filename : filename.slice(0, dot);
  const after = dot < 0 ? "" : filename.slice(dot + 1);
  if (!before || after === "m3u8") return url;
  let rotated = "";
  for (const ch of before) {
    const c = ch.charCodeAt(0);
    if (c >= 97 && c < 123) rotated += String.fromCharCode(((c - 97 + 6) % 26) + 97);
    else if (c >= 65 && c < 91) rotated += String.fromCharCode(((c - 65 + 6) % 26) + 65);
    else rotated += ch;
  }
  if (rotated.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(rotated)) {
    return url;
  }
  try {
    const decoded = Buffer.from(rotated, "base64").toString("latin1");
    if (!decoded || /[\x00-\x08\x0B\x0C\x0E-\x1F]/.test(decoded)) return url;
    return url.slice(0, slash + 1) + decoded + (after ? "." + after : "");
  } catch {
    return url;
  }
}

function rewritePlaylist(text, playlistUrl) {
  const abs = (u) => {
    let href = new URL(u, playlistUrl).href;
    if (_currentDeobfuscate) href = deobfuscateUrl(href);
    return href;
  };
  return text
    .split(/\r?\n/)
    .map((line) => {
      const t = line.trim();
      if (!t) return line;
      if (t.startsWith("#")) {
        return line.replace(
          /URI="([^"]+)"/g,
          (_, u) => `URI="${proxied(abs(u))}"`,
        );
      }
      return proxied(abs(t));
    })
    .join("\n");
}

function buildPlayerHtml(videoUrl, startTime, subtitleUrl, subtitleText, nonce) {
  const fsMap = { small: "15px", medium: "21px", large: "30px", huge: "42px" };
  const bgMap = {
    none: "transparent",
    semi: "rgba(0,0,0,0.55)",
    solid: "rgba(0,0,0,0.85)",
  };
  const cueFont = fsMap[_currentSubtitleFontSize] || fsMap.medium;
  const cueBg = bgMap[_currentSubtitleBg] || bgMap.semi;
  const cueCss = `::cue{color:#fff;font-size:${cueFont};line-height:1.35;background-color:${cueBg};font-family:'DM Sans',system-ui,sans-serif;text-shadow:0 1px 2px rgba(0,0,0,.9);}`;
  let track = "";
  if (subtitleText) {
    track = `<track id="subtrack" kind="subtitles" srclang="vi" label="Tiếng Việt" default>`;
  } else if (subtitleUrl) {
    track = `<track kind="subtitles" src="${escapeHtmlAttr(proxied(subtitleUrl))}" srclang="en" label="Subtitles" default>`;
  }
  const start = Number.isFinite(Number(startTime)) ? Number(startTime) : 0;
  const maxMode = _currentQualityMode === "max";
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8">
<style>*{margin:0;padding:0;box-sizing:border-box}html,body{width:100%;height:100%;background:#000;overflow:hidden}video{width:100%;height:100%;object-fit:contain;display:block}#buf{position:fixed;inset:0;display:flex;align-items:center;justify-content:center;pointer-events:none;opacity:0;transition:opacity .2s ease;z-index:2147483646}#buf.on{opacity:1}#buf span{background:rgba(0,0,0,.6);color:#fff;padding:8px 16px;border-radius:999px;font:600 14px 'DM Sans',system-ui,sans-serif;text-shadow:0 1px 3px #000}</style>
<style id="cue-style">${cueCss}</style>
</head><body>
<video id="v" controls playsinline>${track}</video>
<div id="buf"><span id="bufTxt"></span></div>
<script nonce="${nonce}" src="/hls.js?t=${_serverToken}"></script>
<script nonce="${nonce}">
  const video=document.getElementById('v');
  const buf=document.getElementById('buf'),bufTxt=document.getElementById('bufTxt');
  const MAX=${maxMode};
  const PRE=15,REBUF=12;
  const ahead=()=>{try{const b=video.buffered;for(let i=0;i<b.length;i++){if(video.currentTime>=b.start(i)-0.3&&video.currentTime<=b.end(i)+0.3)return b.end(i)-video.currentTime;}}catch(e){}return 0;};
  // A hole right after the playhead is a seam between buffered ranges, not a
  // lack of data: playback must keep running so hls.js can jump over it.
  const gapAhead=()=>{try{const b=video.buffered;for(let i=0;i<b.length;i++){const d=b.start(i)-video.currentTime;if(d>0&&d<2)return true;}}catch(e){}return false;};
  const setBuf=(on)=>buf.classList.toggle('on',on);
  let waitTimer=null,started=false;
  // Sharpest-first: do not start (or resume after a stall) until a cushion is buffered.
  function playWhenBuffered(target,timeout){
    if(!MAX){video.play().catch(()=>{});return;}
    clearInterval(waitTimer);
    const t0=Date.now();
    setBuf(true);
    waitTimer=setInterval(()=>{
      const a=ahead();
      bufTxt.textContent='Đang đệm '+Math.min(Math.floor(a),target)+'/'+target+'s';
      if(a>=target||gapAhead()||Date.now()-t0>timeout||video.ended){
        clearInterval(waitTimer);waitTimer=null;setBuf(false);
        video.play().catch(()=>{});
      }
    },400);
  }
  video.addEventListener('playing',()=>{started=true;setBuf(false);});
  video.addEventListener('waiting',()=>{
    if(MAX&&started&&!waitTimer&&!video.seeking&&!video.ended&&!gapAhead()){video.pause();playWhenBuffered(REBUF,30000);}
  });
  const subText=${jsonForScript(subtitleText || null)};
  if(subText){const t=document.getElementById('subtrack');if(t){t.src=URL.createObjectURL(new Blob([subText],{type:'text/vtt'}));}}
  const src=${jsonForScript(proxied(videoUrl))};
  const startTime=${start};
  if(window.Hls&&Hls.isSupported()){
    const cfg={autoStartLoad:false};
    if(MAX){cfg.maxBufferLength=90;cfg.maxMaxBufferLength=120;cfg.maxBufferSize=100*1000*1000;}
    const hls=new Hls(cfg);
    hls.loadSource(src);hls.attachMedia(video);
    hls.on(Hls.Events.MANIFEST_PARSED,()=>{
      const levels=hls.levels||[];
      // sharpest level by height, then bitrate (not by array order)
      let top=0;
      levels.forEach((L,i)=>{const T=levels[top];if((L.height||0)>(T.height||0)||((L.height||0)===(T.height||0)&&(L.bitrate||0)>(T.bitrate||0)))top=i;});
      if(MAX){hls.startLevel=top;hls.currentLevel=top;}
      hls.startLoad(startTime>0?startTime:-1);
      playWhenBuffered(PRE,25000);
      // Manual quality selector (Auto + each HLS level).
      try{
        if(levels.length>1){
          const sel=document.createElement('select');
          sel.style.cssText='position:fixed;top:10px;right:10px;z-index:2147483647;background:rgba(0,0,0,.62);color:#fff;border:1px solid rgba(255,255,255,.22);border-radius:8px;padding:6px 8px;font-size:13px;cursor:pointer;outline:none';
          const auto=document.createElement('option');auto.value='-1';auto.text='Tự động';sel.appendChild(auto);
          levels.forEach((L,i)=>{const o=document.createElement('option');o.value=String(i);o.text=(L.height?L.height+'p':'Nguồn '+(i+1))+(L.bitrate?' · '+(L.bitrate/1e6).toFixed(1)+' Mbps':'');sel.appendChild(o);});
          sel.value=MAX?String(top):'-1';
          sel.addEventListener('change',()=>{const v=parseInt(sel.value,10);hls.currentLevel=v;});
          document.body.appendChild(sel);
        }
      }catch(e){}
    });
  }else if(video.canPlayType('application/vnd.apple.mpegurl')){
    video.src=src;
    if(startTime>0)video.addEventListener('loadedmetadata',()=>{video.currentTime=startTime;},{once:true});
    video.play().catch(()=>{});
  }
</script>
</body></html>`;
}

async function proxyRequest(target, req, res) {
  let targetUrl;
  try {
    targetUrl = await assertPublicUrl(target);
  } catch {
    res.writeHead(403);
    res.end();
    return;
  }

  // Fetch through Electron's Chromium network stack (net.fetch) rather than the
  // Node https module: some stream hosts (Cloudflare-fronted, TLS-fingerprinted)
  // reject Node's TLS handshake while accepting Chromium's. This is what made
  // some sources (e.g. Phimbud) hang forever on the "loading" spinner even
  // though the probe succeeded.
  const headers = {
    "User-Agent": USER_AGENT,
    Accept: "*/*",
  };
  if (_currentVideoReferer) headers.Referer = _currentVideoReferer;
  if (req.headers["range"]) headers["Range"] = req.headers["range"];

  const init = { method: "GET", headers, redirect: "follow" };
  if (_currentVideoReferer) {
    // Chromium honours the `referrer` init; the Referer header alone may be
    // stripped by the Fetch implementation. Set both to be safe.
    init.referrer = _currentVideoReferer;
    init.referrerPolicy = "unsafe-url";
  }
  let upstream;
  try {
    const doFetch =
      net && typeof net.fetch === "function"
        ? net.fetch
        : (u, cfg) => fetch(u, cfg);
    upstream = await doFetch(targetUrl.href, init);
  } catch (e) {
    console.log("[proxy] fetch error", targetUrl.href, String(e?.message || e));
    if (!res.headersSent) res.writeHead(502);
    res.end();
    return;
  }

  const status = upstream.status || 502;
  let finalUrl = targetUrl.href;
  try {
    if (upstream.url) finalUrl = upstream.url;
    await assertPublicUrl(finalUrl);
  } catch {
    if (!res.headersSent) res.writeHead(403);
    res.end();
    return;
  }

  const contentType = String(upstream.headers.get("content-type") || "");
  const finalPath = (() => {
    try {
      const u = new URL(finalUrl);
      return u.pathname + u.search;
    } catch {
      return finalUrl;
    }
  })();
  const isPlaylist =
    /\.m3u8(\?|$)/i.test(finalPath) || /mpegurl/i.test(contentType);
  if (isPlaylist || status >= 400) {
    console.log("[proxy]", status, contentType, finalPath.slice(0, 100));
  }

  if (isPlaylist && status === 200) {
    let text;
    try {
      text = await upstream.text();
      if (Buffer.byteLength(text) > MAX_TEXT_BYTES) throw new Error("too large");
    } catch {
      if (!res.headersSent) res.writeHead(502);
      res.end();
      return;
    }
    let out = text;
    try {
      if (text.trimStart().startsWith("#EXTM3U")) {
        out = rewritePlaylist(text, finalUrl);
      }
    } catch {
      if (!res.headersSent) res.writeHead(502);
      res.end();
      return;
    }
    res.writeHead(200, {
      "Content-Type": "application/vnd.apple.mpegurl",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    res.end(out);
    return;
  }

  const passHeaders = {};
  for (const h of [
    "content-type",
    "content-length",
    "content-range",
    "accept-ranges",
    "last-modified",
    "etag",
  ]) {
    const v = upstream.headers.get(h);
    if (v) passHeaders[h] = v;
  }
  passHeaders["Cache-Control"] = "no-store";
  passHeaders["X-Content-Type-Options"] = "nosniff";
  res.writeHead(status, passHeaders);

  if (!upstream.body) {
    res.end();
    return;
  }
  let nodeStream;
  try {
    nodeStream = require("stream").Readable.fromWeb(upstream.body);
  } catch {
    // Fallback: buffer the body (only for small non-playlist responses).
    try {
      const buf = Buffer.from(await upstream.arrayBuffer());
      res.end(buf);
    } catch {
      res.end();
    }
    return;
  }
  nodeStream.on("error", () => {
    if (!res.headersSent) res.writeHead(502);
    res.end();
  });
  res.on("close", () => nodeStream.destroy());
  nodeStream.pipe(res);
}

let _hlsJs = null;
function loadHlsJs() {
  if (_hlsJs) return _hlsJs;
  _hlsJs = fs.readFileSync(require.resolve("hls.js/dist/hls.min.js"));
  return _hlsJs;
}

function getPlayerServer() {
  if (_playerServer) return Promise.resolve(_playerServer);
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      // DNS-rebinding guard + token check
      const port = server.address()?.port;
      if (req.method !== "GET" || req.headers.host !== `127.0.0.1:${port}`) {
        res.writeHead(403);
        res.end();
        return;
      }
      const url = new URL(req.url, "http://127.0.0.1");
      const given = Buffer.from(url.searchParams.get("t") || "");
      const want = Buffer.from(_serverToken);
      if (
        given.length !== want.length ||
        !crypto.timingSafeEqual(given, want)
      ) {
        res.writeHead(403);
        res.end();
        return;
      }

      if (url.pathname === "/player") {
        const nonce = crypto.randomBytes(16).toString("base64");
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
          "Referrer-Policy": "no-referrer",
          "Content-Security-Policy":
            `default-src 'none'; script-src 'self' 'nonce-${nonce}'; ` +
            "style-src 'unsafe-inline'; media-src 'self' blob:; " +
            "connect-src 'self'; worker-src blob:; img-src 'self' data:",
        });
        res.end(
          buildPlayerHtml(
            _currentVideoUrl || "",
            _currentVideoStartTime || 0,
            _currentVideoSubtitle,
            _currentVideoSubtitleText,
            nonce,
          ),
        );
        return;
      }

      if (url.pathname === "/hls.js") {
        // load first: if hls.js is missing (npm install not run) nothing has
        // been written yet, so the error response below is still possible
        let script;
        try {
          script = loadHlsJs();
        } catch (e) {
          console.error(
            "[hianime] hls.js not found:",
            e.message,
          );
          res.writeHead(500, { "Content-Type": "text/plain" });
          res.end("hls.js missing");
          return;
        }
        res.writeHead(200, {
          "Content-Type": "application/javascript",
          "Cache-Control": "private, max-age=86400",
          "X-Content-Type-Options": "nosniff",
        });
        res.end(script);
        return;
      }

      if (url.pathname === "/proxy") {
        const target = url.searchParams.get("url");
        if (!target) {
          res.writeHead(400);
          res.end();
          return;
        }
        proxyRequest(target, req, res);
        return;
      }

      res.writeHead(404);
      res.end();
    });

    server.listen(0, "127.0.0.1", () => {
      _playerServer = server;
      resolve(server);
    });
    server.on("error", reject);
  });
}

// ── Show / episode resolution ────────────────────────────────────────────────

const SHOW_LOOKUP_TTL = 30 * 60 * 1000;
const _showCache = new Map(); // normalized candidates -> { ts, show }

// Finds the HiAnime show for the given title candidates. Prefers an exact
// (normalized) title match over the first search hit. Candidates that normalize
// to the same string are searched only once; results are cached.
async function findShow(candidates) {
  const seen = new Set();
  const unique = candidates.filter((c) => {
    const n = normalizeTitle(c);
    if (!n || seen.has(n)) return false;
    seen.add(n);
    return true;
  });
  const cacheKey = [...seen].join("|");
  const hit = _showCache.get(cacheKey);
  if (hit && Date.now() - hit.ts < SHOW_LOOKUP_TTL) return hit.show;

  let fallback = null;
  let found = null;
  for (const candidate of unique) {
    let results;
    try {
      results = await hianimeSearch(candidate);
    } catch (e) {
      if (/Cloudflare/i.test(e.message)) throw e;
      continue;
    }
    if (!results.length) continue;
    const exact = results.find(
      (r) =>
        seen.has(normalizeTitle(r.title)) ||
        (r.jname && seen.has(normalizeTitle(r.jname))),
    );
    if (exact) {
      found = exact;
      break;
    }
    if (!fallback) fallback = results[0];
  }
  const show = found || fallback;
  if (show) {
    if (_showCache.size > 200)
      _showCache.delete(_showCache.keys().next().value);
    _showCache.set(cacheKey, { ts: Date.now(), show });
  }
  return show;
}

// ── IPC input validation ──────────────────────────────────────────────────────

const asString = (v, max = 300) =>
  typeof v === "string" ? v.slice(0, max) : "";
const asPosInt = (v, fallback) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 && n < 100000 ? n : fallback;
};

// ── Vietnamese sources: shared resolver + auto-pick helpers ───────────────────
const VN_SOURCES = ["phimbud", "daophim", "nguonc", "vietsub", "auraflix"];

// Retry a resolver with an "OVA" stripped from the title when the exact title
// misses (some catalogues index the OVA without the marker, so an OVA-titled
// movie otherwise fails everywhere).
async function resolveVnSource(source, args, report) {
  const tryWithVariants = async (fn) => {
    let r = await fn(args);
    if (r && r.ok) return r;
    const t = String(args.title || "");
    const alt = t
      .replace(/\bOVA\b/gi, "")
      .replace(/\s+:/g, ":")
      .replace(/\s{2,}/g, " ")
      .trim();
    if (alt && alt !== t) r = await fn({ ...args, title: alt });
    return r;
  };
  switch (source) {
    case "vietsub":
      return tryWithVariants((a) => vietsub.resolveVietnamese("phimapi", a, report));
    case "nguonc":
      return tryWithVariants((a) => vietsub.resolveVietnamese("nguonc", a, report));
    case "phimbud":
      return tryWithVariants((a) => phimbud.resolve(a, report));
    case "daophim":
      return tryWithVariants((a) => daophim.resolve(a, report));
    case "auraflix":
      return tryWithVariants((a) => auraflix.resolve(a, report));
    default:
      return null;
  }
}

// Real average video bitrate (+ advertised top variant) of an HLS result that
// did not report its own quality. Every URL is checked like the proxy does
// (public hosts only) and fetched through Chromium, bypassing its cache.
async function measureHls(url, referer, timeoutMs = 9000) {
  const doFetch = net && typeof net.fetch === "function" ? net.fetch : fetch;
  const fetchFn = async (u, { referer: ref, range } = {}) => {
    await assertPublicUrl(u);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const headers = { "User-Agent": USER_AGENT, Accept: "*/*" };
      if (ref) headers.Referer = ref;
      if (range) headers.Range = range;
      const init = {
        headers,
        redirect: "follow",
        cache: "no-store",
        signal: ctrl.signal,
      };
      if (ref) {
        init.referrer = ref;
        init.referrerPolicy = "unsafe-url";
      }
      return await doFetch(u, init);
    } finally {
      clearTimeout(timer);
    }
  };
  try {
    return await probeBitrate(url, referer, { fetchFn });
  } catch {
    return null;
  }
}

// ── IPC registration ──────────────────────────────────────────────────────────

function register() {
  // Hard cap for the scraped sources so a stalled host can never leave the
  // renderer's loading screen spinning forever.
  const withTimeout = (promise, ms, label) =>
    Promise.race([
      promise,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error(`${label} timeout after ${ms}ms`)), ms),
      ),
    ]);
  ipcMain.handle("set-player-video", async (_, args = {}) => {
    const url = asString(args.url, 4096);
    const referer = asString(args.referer, 2048) || BASE_URL + "/";
    const subtitle = asString(args.subtitle, 4096) || null;
    // only public http(s) targets may ever reach the local proxy
    await assertPublicUrl(url);
    await assertPublicUrl(referer);
    if (subtitle) await assertPublicUrl(subtitle);
    _currentVideoUrl = url;
    _currentVideoReferer = referer;
    _currentVideoSubtitle = subtitle;
    _currentVideoSubtitleText =
      typeof args.subtitleText === "string"
        ? args.subtitleText.slice(0, 4_000_000)
        : null;
    _currentSubtitleFontSize = ["small", "medium", "large", "huge"].includes(
      args.subtitleFontSize,
    )
      ? args.subtitleFontSize
      : "medium";
    _currentSubtitleBg = ["none", "semi", "solid"].includes(args.subtitleBg)
      ? args.subtitleBg
      : "semi";
    _currentVideoStartTime = asPosInt(args.startTime, 0);
    _currentDeobfuscate = args.deobfuscate === true;
    _currentQualityMode = args.qualityMode === "auto" ? "auto" : "max";
    const server = await getPlayerServer();
    return {
      playerUrl: `http://127.0.0.1:${server.address().port}/player?t=${_serverToken}`,
    };
  });

  // Race the Vietnamese sources for a movie and return the best one: real HLS
  // first, then sharpest, then fastest. `prefer` (a source that won recently)
  // is tried alone first so repeat opens skip the race.
  ipcMain.handle("resolve-best", async (event, args = {}) => {
    const log = logger.create("resolve:best");
    const title = asString(args.title);
    if (!title) return { ok: false, error: "Missing title" };
    // Movies by default; series pass isMovie:false with the season/episode.
    const base = {
      title,
      tmdbId: Number(args.tmdbId) || undefined,
      isMovie: args.isMovie !== false,
      seasonNumber: asPosInt(args.seasonNumber, 1) || 1,
      episodeNumber: asPosInt(args.episodeNumber, 1) || 1,
      translationType: "sub",
    };
    const send = (stage) => {
      try {
        if (!event.sender.isDestroyed()) {
          event.sender.send("hianime-progress", { stage });
        }
      } catch {
        // renderer went away
      }
    };
    const noop = () => {};
    const evaluate = async (source) => {
      const t0 = Date.now();
      let res;
      try {
        res = await withTimeout(resolveVnSource(source, base, noop), 22000, source);
      } catch {
        return null;
      }
      if (!res || !res.ok || !res.url) return null;
      // Phimbud's own AuraFlix fallback duplicates the AuraFlix candidate.
      if (source === "phimbud" && res.sourceName === "Phimbud→AuraFlix") return null;
      const hls = res.isDirectMp4 !== undefined;
      let q = { height: 0, bandwidth: 0, bitrate: 0, mbps: 0 };
      if (hls) {
        const top = Array.isArray(res.servers) ? res.servers[0] : null;
        if (top) {
          q = {
            height: top.height || 0,
            bandwidth: top.bandwidth || 0,
            bitrate: top.bitrate || 0,
            mbps: top.mbps || 0,
          };
        }
        // Sources that did not measure themselves: read the real bitrate.
        if (!q.bitrate) {
          const m = await measureHls(res.url, res.referer);
          if (m) q = { ...q, height: q.height || m.height, bandwidth: q.bandwidth || m.bandwidth, bitrate: m.bitrate || 0 };
        }
      }
      return { source, res, kind: hls ? "hls" : "embed", ...q, ms: Date.now() - t0 };
    };
    try {
      send("search");
      if (VN_SOURCES.includes(args.prefer)) {
        const c = await evaluate(args.prefer);
        if (c && c.kind === "hls") {
          log.info("cached winner", { source: c.source, height: c.height });
          return { ok: true, source: c.source, res: c.res, ranked: [], cached: true };
        }
      }
      const results = [];
      let capped = false;
      await new Promise((resolve) => {
        let pending = VN_SOURCES.length;
        let grace = null;
        const hard = setTimeout(() => {
          capped = true; // slow sources were cut off: the ranking is incomplete
          resolve();
        }, 18000);
        const finish = () => {
          clearTimeout(hard);
          clearTimeout(grace);
          resolve();
        };
        for (const s of VN_SOURCES) {
          evaluate(s)
            .then((c) => {
              if (!c) return;
              results.push(c);
              send("stream");
              // Only an exceptionally high bitrate ends the race early; otherwise
              // wait for the slower sources, which often carry the best picture.
              if (!grace && c.kind === "hls" && c.bitrate >= 8) {
                grace = setTimeout(finish, 2000);
              }
            })
            .catch(() => {})
            .finally(() => {
              if (--pending === 0) finish();
            });
        }
      });
      const ranked = rankCandidates(results);
      log.info("ranked", {
        ranked: ranked.map((c) => ({
          s: c.source,
          k: c.kind,
          h: c.height,
          br: c.bitrate,
          mbps: c.mbps,
          ms: c.ms,
        })),
      });
      // Embed-only results cannot be measured or driven by the local player, so
      // auto never overrides the viewer's own source with one.
      if (!ranked.length || ranked[0].kind !== "hls") {
        return { ok: false, error: "No HLS source has this title" };
      }
      return {
        ok: true,
        source: ranked[0].source,
        res: ranked[0].res,
        capped,
        ranked: ranked.map((c) => ({
          source: c.source,
          kind: c.kind,
          height: c.height,
          bitrate: c.bitrate,
          mbps: c.mbps,
          ms: c.ms,
        })),
      };
    } catch (e) {
      return { ok: false, error: String(e?.message || e).slice(0, 200) };
    }
  });

  ipcMain.handle("resolve-hianime", async (event, args = {}) => {
    const log = logger.create(`resolve:${args.source || "hianime"}`);
    // progress events drive the loading screen in the renderer
    const report = (stage) => {
      log.info("stage", { stage });
      try {
        if (!event.sender.isDestroyed()) {
          event.sender.send("hianime-progress", { stage });
        }
      } catch {
        // renderer went away, nothing to report to
      }
    };
    try {
      // Vietnamese sources (Vietsub / NguonC / Phimbud / DaoPhim / AuraFlix)
      // share one resolver and the same progress/loader pipeline as HiAnime.
      if (VN_SOURCES.includes(args.source)) {
        return await resolveVnSource(args.source, args, report);
      }
      if (args.source === "hoathinh4k") {
        const r = await withTimeout(
          hoathinh4k.resolve(args, report),
          40000,
          "hoathinh4k",
        );
        if (r.ok) return r;
        // HoaHinh4K hides many titles behind a VIP wall for guests (the player
        // embed is not in the HTML at all). HHKungFu carries the same Vietnamese
        // donghua catalogue and its player is public, so try it before the app
        // falls back to a non-Vietnamese source.
        return await withTimeout(
          hhkungfu.resolve(args, report),
          30000,
          "hhkungfu",
        );
      }
      if (args.source === "hhkungfu") {
        return await withTimeout(
          hhkungfu.resolve(args, report),
          30000,
          "hhkungfu",
        );
      }
      const title = asString(args.title);
      if (!title) return { ok: false, error: "Missing title" };
      const isMovie = args.isMovie === true;
      const season = asPosInt(args.seasonNumber, 1) || 1;
      const episodeNumber = asPosInt(args.episodeNumber, 1) || 1;
      const mode = args.translationType === "dub" ? "dub" : "sub";
      report("search");

      // 1. AniList season title lookup (S2+ have their own HiAnime entry)
      const anilistResult = isMovie
        ? {
            title,
            romaji: null,
            episodes: null,
            nextTitle: null,
            nextRomaji: null,
          }
        : await anilistSeasonTitle(title, season);

      let searchTitle = anilistResult.title;
      let adjustedEpisodeNumber = episodeNumber;

      if (
        !isMovie &&
        anilistResult.episodes &&
        episodeNumber > anilistResult.episodes &&
        anilistResult.nextTitle
      ) {
        adjustedEpisodeNumber = episodeNumber - anilistResult.episodes;
        searchTitle = anilistResult.nextTitle;
      }

      // 2. Build search candidate list
      const candidates = [
        ...new Set([
          searchTitle,
          sanitizeTitle(searchTitle),
          ...(anilistResult.romaji && searchTitle === anilistResult.title
            ? [anilistResult.romaji]
            : []),
          ...(anilistResult.nextRomaji &&
          searchTitle === anilistResult.nextTitle
            ? [anilistResult.nextRomaji]
            : []),
          title,
          sanitizeTitle(title),
        ]),
      ].filter(Boolean);

      // 3. Search HiAnime (cached per title)
      const show = await findShow(candidates);
      if (!show) return { ok: false, error: "No results for: " + searchTitle };

      // 4. Episode list → episode id
      report("episodes");
      const episodes = await cachedEpisodes(show.id);
      if (!episodes.length) {
        return { ok: false, error: "No episodes found for: " + show.title };
      }
      const wantedNumber = isMovie ? "1" : String(adjustedEpisodeNumber);
      const episode =
        episodes.find((e) => e.number === wantedNumber) ||
        episodes.find((e) => parseFloat(e.number) === Number(wantedNumber)) ||
        (isMovie ? episodes[0] : null);
      if (!episode) {
        return { ok: false, error: "Episode " + wantedNumber + " not found" };
      }

      // 5. Stream (servers → embed → de-obfuscate)
      report("stream");
      const stream = await hianimeStream(episode.epId, mode);
      return {
        ok: true,
        url: stream.masterUrl,
        resolution: stream.resolution,
        sourceName: SERVER_NAME,
        isDirectMp4: false,
        referer: stream.referer,
        subtitle: stream.subtitle,
        malId: stream.malId,
        searchTitle,
        matchedTitle: show.title,
      };
    } catch (e) {
      return { ok: false, error: String(e?.message || e).slice(0, 200) };
    }
  });

  // Debug helper, only available in development builds
  ipcMain.handle("debug-hianime", async (_, args = {}) => {
    if (app.isPackaged) return { error: "disabled in packaged builds" };
    try {
      if (args.epId) {
        const stream = await hianimeStream(
          String(args.epId),
          args.mode || "sub",
        );
        return stream;
      }
      if (args.showId) {
        const episodes = await hianimeEpisodes(args.showId);
        return { count: episodes.length, episodes: episodes.slice(0, 50) };
      }
      const season = args.season || 1;
      const resolved = await anilistSeasonTitle(args.title || "", season);
      const results = await hianimeSearch(resolved.title);
      return { resolvedTitle: resolved, results };
    } catch (e) {
      return { error: e.message };
    }
  });
}

module.exports = {
  register,
  // exported for tests
  _internal: {
    deobfuscateBlob,
    unwrapApiHtml,
    rewritePlaylist,
    normalizeTitle,
    buildPlayerHtml,
  },
};
