// ── IPC: 18+ catalog APIs (Pornhub, JavHD) ───────────────────────────────────
// Fetched in the main process (no CORS) and normalized to {id,title,thumb,playUrl}.
const { ipcMain, net } = require("electron");

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

const PORNHUB_TAGS = ["milf","anal","teen","asian","big-tits","creampie","pov","amateur","lesbian","threesome"];

async function fetchJson(url) {
  const res =
    net && typeof net.fetch === "function"
      ? await net.fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" } })
      : await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" } });
  if (!res.ok) throw new Error("HTTP " + res.status);
  return res.json();
}

// GET arbitrary text/JSON with a desktop UA, redirects and a 12s timeout.
// Never throws: returns null on non-2xx/failure.
async function fetchText(url) {
  const ctrl =
    typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), 12000) : null;
  try {
    const opts = {
      headers: { "User-Agent": UA, Accept: "text/html,application/json" },
      redirect: "follow",
    };
    if (ctrl) opts.signal = ctrl.signal;
    const res =
      net && typeof net.fetch === "function"
        ? await net.fetch(url, opts)
        : await fetch(url, opts);
    if (!res || !res.ok) return null;
    return await res.text();
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function thumbOf(v) {
  const t = v.default_thumb ?? v.thumb;
  if (typeof t === "string") return t;
  if (t && typeof t === "object") return t.thumbnail || t.src || "";
  return "";
}

async function pornhub() {
  try {
    const d = await fetchJson("https://www.pornhub.com/webmasters/search?search=");
    return (d.videos || []).slice(0, 24).map((v) => ({
      id: v.video_id,
      title: v.title,
      thumb: thumbOf(v),
      playUrl: `https://www.pornhub.com/embed/${v.video_id}`,
    }));
  } catch {
    return [];
  }
}

async function javhd() {
  try {
    const d = await fetchJson("https://javhd.com/en/api/content_block?block=new");
    return normalizeJavhd(d).slice(0, 24);
  } catch {
    return [];
  }
}

async function xvideos() {
  try {
    const res =
      net && typeof net.fetch === "function"
        ? await net.fetch("https://www.xvideos.com/best", {
            headers: { "User-Agent": UA, Accept: "text/html" },
          })
        : await fetch("https://www.xvideos.com/best", {
            headers: { "User-Agent": UA, Accept: "text/html" },
          });
    if (!res.ok) return [];
    const html = await res.text();
    const out = [];
    const seen = new Set();
    const re =
      /<a[^>]+href="(\/video\.[a-z0-9]+\/[^"]+)"[^>]*>[\s\S]*?<img\b([^>]*)>/gi;
    let m;
    while ((m = re.exec(html)) && out.length < 24) {
      const href = m[1];
      const attrs = m[2];
      const thumb = (attrs.match(/(?:data-src|data-thumb|src)="([^"]+)"/) || [])[1];
      const alt = (attrs.match(/alt="([^"]*)"/i) || [])[1] || "";
      const mm = href.match(/\/video\.([a-z0-9]+)\//i);
      if (!mm || !thumb) continue;
      const id = mm[1];
      if (seen.has(id)) continue;
      seen.add(id);
      out.push({
        id,
        title: alt,
        thumb,
        playUrl: `https://www.xvideos.com/embedframe/${id}`,
      });
    }
    return out;
  } catch {
    return [];
  }
}

// ── Pure parsers / normalizers (no network; exported for tests) ──────────────
function safeFromCode(code) {
  try {
    return String.fromCodePoint(code);
  } catch {
    return "";
  }
}

function decodeEntities(s) {
  if (s == null) return "";
  return String(s)
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => safeFromCode(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => safeFromCode(parseInt(d, 10)))
    .replace(/&nbsp;/gi, " ")
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&");
}

function getAttr(tag, name) {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(
    "(?:^|\\s)" + esc + "\\s*=\\s*(\"([^\"]*)\"|'([^']*)'|([^\\s>]+))",
    "i",
  );
  const m = tag.match(re);
  if (!m) return "";
  return m[2] ?? m[3] ?? m[4] ?? "";
}

function normalizePornhub(json) {
  try {
    const videos = json && Array.isArray(json.videos) ? json.videos : [];
    const out = [];
    const seen = new Set();
    for (const v of videos) {
      if (!v) continue;
      const id = v.video_id != null ? String(v.video_id) : "";
      const thumb = thumbOf(v);
      if (!id || !thumb || seen.has(id)) continue;
      seen.add(id);
      out.push({
        id,
        title: decodeEntities(v.title || ""),
        thumb: decodeEntities(thumb),
        playUrl: `https://www.pornhub.com/embed/${id}`,
      });
    }
    return out;
  } catch {
    return [];
  }
}

function normalizeEporner(json) {
  try {
    const videos = json && Array.isArray(json.videos) ? json.videos : [];
    const out = [];
    const seen = new Set();
    for (const v of videos) {
      if (!v) continue;
      const id = v.id != null ? String(v.id) : "";
      const thumb = thumbOf(v);
      if (!id || !thumb || seen.has(id)) continue;
      seen.add(id);
      out.push({
        id,
        title: decodeEntities(v.title || ""),
        thumb: decodeEntities(thumb),
        playUrl: `https://www.eporner.com/embed/${id}`,
      });
    }
    return out;
  } catch {
    return [];
  }
}

function normalizeJavhd(json) {
  try {
    const tpl = json && Array.isArray(json.template) ? json.template : [];
    const out = [];
    for (const d of tpl) {
      if (!d) continue;
      const id = d.id != null ? String(d.id) : "";
      if (!id) continue;
      const th = d.thumbs || {};
      out.push({
        id,
        title: d.title || "",
        thumb: th["468x264"] || th["940x530"] || th["374x233"] || "",
        playUrl: d.video || d.videoMedium || "",
      });
    }
    return out;
  } catch {
    return [];
  }
}

function parseXvidVN(html) {
  try {
    if (typeof html !== "string" || !html) return [];
    const out = [];
    const seen = new Set();
    const anchorRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = anchorRe.exec(html))) {
      const attrs = m[1] || "";
      const inner = m[2] || "";
      const href = getAttr(attrs, "href");
      const hm = href.match(/\/video\.([a-z0-9]+)\//i);
      if (!hm) continue;
      const id = hm[1];
      const imgM = inner.match(/<img\b([^>]*)>/i);
      let thumb = "";
      if (imgM) {
        thumb =
          getAttr(imgM[1], "data-src") ||
          getAttr(imgM[1], "data-thumb") ||
          getAttr(imgM[1], "src");
      }
      if (!thumb || seen.has(id)) continue;
      seen.add(id);
      let title = getAttr(attrs, "title");
      if (!title && imgM) {
        title = getAttr(imgM[1], "title") || getAttr(imgM[1], "alt");
      }
      out.push({
        id,
        title: decodeEntities(title),
        thumb: decodeEntities(thumb),
        playUrl: `https://xvideovn.com/embedframe/${id}`,
      });
    }
    return out;
  } catch {
    return [];
  }
}

function parseViet69(html) {
  try {
    if (typeof html !== "string" || !html) return [];
    const out = [];
    const seen = new Set();
    const anchorRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = anchorRe.exec(html))) {
      const attrs = m[1] || "";
      const inner = m[2] || "";
      const href = decodeEntities(getAttr(attrs, "href"));
      if (!href) continue;
      const imgM = inner.match(/<img\b([^>]*)>/i);
      if (!imgM) continue;
      const rawThumb =
        getAttr(imgM[1], "data-src") ||
        getAttr(imgM[1], "data-original") ||
        getAttr(imgM[1], "src");
      const thumb = decodeEntities(rawThumb);
      if (!thumb || !/img\.viedn\.net\/uploads/i.test(thumb)) continue;
      let abs;
      try {
        abs = new URL(href, "https://viet69.be");
      } catch {
        continue;
      }
      const segs = abs.pathname.split("/").filter(Boolean);
      const id = segs.length ? segs[segs.length - 1] : "";
      if (!id || seen.has(id)) continue;
      seen.add(id);
      let title = getAttr(attrs, "title");
      if (!title) {
        title = getAttr(imgM[1], "title") || getAttr(imgM[1], "alt");
      }
      out.push({
        id,
        title: decodeEntities(title),
        thumb,
        playUrl: abs.href,
      });
    }
    return out;
  } catch {
    return [];
  }
}

function parseJsonText(txt) {
  if (!txt) return null;
  try {
    return JSON.parse(txt);
  } catch {
    return null;
  }
}

// ── Unified browse API ──────────────────────────────────────────────────────
// Returns { items, hasMore } for the requested source/page. Never throws.
async function browse(source, { page = 1, tag = null } = {}) {
  const p = Number(page) > 0 ? Number(page) : 1;
  try {
    switch (source) {
      case "pornhub": {
        let url = `https://www.pornhub.com/webmasters/search?search=&page=${p}`;
        if (tag) url += `&tags[]=${encodeURIComponent(tag)}`;
        const json = parseJsonText(await fetchText(url));
        const raw = json && Array.isArray(json.videos) ? json.videos.length : 0;
        return {
          items: normalizePornhub(json),
          hasMore: raw >= 20,
          tags: PORNHUB_TAGS,
        };
      }
      case "eporner": {
        const url =
          "https://www.eporner.com/api/v2/video/search/" +
          `?query=${encodeURIComponent(tag || "")}` +
          `&per_page=30&page=${p}&thumbsize=medium&order=top-weekly`;
        const json = parseJsonText(await fetchText(url));
        const raw = json && Array.isArray(json.videos) ? json.videos.length : 0;
        return { items: normalizeEporner(json), hasMore: raw >= 20 };
      }
      case "javhd": {
        const json = parseJsonText(
          await fetchText("https://javhd.com/en/api/content_block?block=new"),
        );
        return { items: normalizeJavhd(json), hasMore: false };
      }
      case "xvidvn": {
        const html = (await fetchText(`https://xvideovn.com/?p=${p}`)) || "";
        // ponytail: raw anchor count is a coarse hasMore proxy; refine only if paging misfires.
        const raw = (html.match(/\/video\.[a-z0-9]+\//gi) || []).length;
        return { items: parseXvidVN(html), hasMore: raw >= 10 };
      }
      case "viet69": {
        const html = (await fetchText(`https://viet69.be/page/${p}/`)) || "";
        // ponytail: raw thumbnail count is a coarse hasMore proxy; refine only if paging misfires.
        const raw = (html.match(/img\.viedn\.net\/uploads/gi) || []).length;
        return { items: parseViet69(html), hasMore: raw >= 10 };
      }
      default:
        return { items: [], hasMore: false };
    }
  } catch {
    return { items: [], hasMore: false };
  }
}

function register() {
  ipcMain.handle("adult-catalog", async () => {
    const [p, j, x] = await Promise.all([pornhub(), javhd(), xvideos()]);
    return { pornhub: p, javhd: j, xvideos: x };
  });
  ipcMain.handle("adult-browse", (_e, args = {}) => {
    const a = args || {};
    return browse(a.source, { page: a.page, tag: a.tag });
  });
}

module.exports = {
  register,
  browse,
  _internal: {
    normalizePornhub,
    normalizeEporner,
    parseXvidVN,
    parseViet69,
  },
};
