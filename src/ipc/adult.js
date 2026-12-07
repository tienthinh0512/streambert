// ── IPC: 18+ catalog APIs (Pornhub, JavHD) ───────────────────────────────────
// Fetched in the main process (no CORS) and normalized to {id,title,thumb,playUrl}.
const { ipcMain, net } = require("electron");

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

const PORNHUB_TAGS = ["milf","anal","teen","asian","big-tits","creampie","pov","amateur","lesbian","threesome"];
// Viet69 category pages (server-rendered) usable as tag filters "like the site".
const VIET69_TAGS = ["sex-viet","sinh-vien","teen","bdsm","camera","check-hang","may-bay-ba-gia"];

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
async function fetchText(url, ua) {
  const ctrl =
    typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), 12000) : null;
  try {
    const opts = {
      headers: { "User-Agent": ua || UA, Accept: "text/html,application/json" },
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

// Node fetch for jsavhdz-style server-rendered pages (net.fetch stalls on them).
async function fetchNodeHtml(url, timeoutMs = 12000) {
  const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": UA, "Accept-Language": "vi,en;q=0.9" },
      redirect: "follow",
      signal: ctrl ? ctrl.signal : undefined,
    });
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

// JavHD exposes its whole catalog (~19k videos) at /justadded/all/{page} as JSON
// when asked as an XHR. The `template` string is <thumb-component> markup with
// id/thumb/title — far more than the 8-item public content_block API.
async function fetchJavhdXhr(url) {
  const opts = {
    method: "POST",
    headers: {
      "User-Agent": UA,
      Accept: "application/json",
      "X-Requested-With": "XMLHttpRequest",
      Referer: "https://javhd.com/en/",
    },
  };
  const res =
    net && typeof net.fetch === "function"
      ? await net.fetch(url, opts)
      : await fetch(url, opts);
  if (!res.ok) throw new Error("HTTP " + res.status);
  return res.json();
}

async function fetchJavhdPage(page, sort) {
  const slug =
    sort === "hot" || sort === "trending"
      ? "popular"
      : sort === "views"
        ? "top"
        : "justadded";
  return fetchJavhdXhr(
    `https://javhd.com/en/japanese-porn-videos/${slug}/all/${page}`,
  );
}

// ── JavHD per-item enrichment (Vietnamese title + subtitle) ──────────────────
// The listing only carries English titles; the Vietnamese one lives in the
// video's studio room JSON (videoTranslations[locale=vi]). Resolve each item's
// studio via the /en/id/<id> redirect, then read that studio's cached JSON.
const _studioCache = new Map();
async function fetchFinalUrl(url) {
  const opts = { headers: { "User-Agent": UA, Accept: "text/html,*/*" }, redirect: "follow" };
  const res =
    net && typeof net.fetch === "function"
      ? await net.fetch(url, opts)
      : await fetch(url, opts);
  return { url: (res && res.url) || "", ok: !!(res && res.ok) };
}
async function loadStudioVideos(studio) {
  if (_studioCache.has(studio)) return _studioCache.get(studio);
  const map = new Map();
  try {
    const j = await fetchJavhdXhr(
      `https://javhd.com/en/studio/room/${encodeURIComponent(studio)}?sorting=newest&category=all`,
    );
    for (const rv of (j && j.roomVideos) || []) {
      const v = (rv && rv.video) || {};
      const id = String((rv && rv.videoId) || v.id || "");
      if (id) map.set(id, v);
      const slug = String(v.slug || (v.path ? String(v.path).split("/").pop() : ""));
      if (slug) map.set("slug:" + slug, v);
    }
  } catch {}
  _studioCache.set(studio, map);
  return map;
}
async function enrichJavhdVi(items) {
  let i = 0;
  const worker = async () => {
    while (i < items.length) {
      const it = items[i++];
      try {
        const f = await fetchFinalUrl(
          `https://javhd.com/en/id/${encodeURIComponent(it.id)}`,
        );
        if (!f.ok) continue;
        const m = f.url.match(/\/studio\/room\/([^/]+)\/video\//);
        if (!m) continue;
        const map = await loadStudioVideos(m[1]);
        const slug = (f.url.split("/video/")[1] || "").split(/[?#]/)[0];
        const v = map.get(String(it.id)) || (slug ? map.get("slug:" + slug) : null);
        if (!v) continue;
        const vi = (v.videoTranslations || []).find((t) => t.locale === "vi");
        if (vi && vi.title) {
          it.title = vi.title;
          it.sub = true;
        }
      } catch {}
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, items.length) }, worker));
  return items;
}

async function javhd() {
  try {
    const r = await fetchJavhdzPage({ page: 1 });
    return r.items.slice(0, 24);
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

// Common Latin/Vietnamese named entities the source sites emit in titles.
const NAMED_ENTITIES = {
  agrave: "à", aacute: "á", acirc: "â", atilde: "ã", auml: "ä", aring: "å",
  aelig: "æ", ccedil: "ç", egrave: "è", eacute: "é", ecirc: "ê", euml: "ë",
  igrave: "ì", iacute: "í", icirc: "î", iuml: "ï", ntilde: "ñ",
  ograve: "ò", oacute: "ó", ocirc: "ô", otilde: "õ", ouml: "ö", oslash: "ø",
  ugrave: "ù", uacute: "ú", ucirc: "û", uuml: "ü", yacute: "ý", ydieresis: "ÿ",
  abreve: "ă", dstrok: "đ",
  Agrave: "À", Aacute: "Á", Acirc: "Â", Atilde: "Ã", Auml: "Ä", Aring: "Å",
  Ccedil: "Ç", Egrave: "È", Eacute: "É", Ecirc: "Ê", Euml: "Ë",
  Igrave: "Ì", Iacute: "Í", Icirc: "Î", Iuml: "Ï", Ntilde: "Ñ",
  Ograve: "Ò", Oacute: "Ó", Ocirc: "Ô", Otilde: "Õ", Ouml: "Ö", Oslash: "Ø",
  Ugrave: "Ù", Uacute: "Ú", Ucirc: "Û", Uuml: "Ü", Yacute: "Ý",
  Abreve: "Ă", Dstrok: "Đ",
  hellip: "…", mdash: "—", ndash: "–", rsquo: "’", lsquo: "‘",
  ldquo: "“", rdquo: "”", laquo: "«", raquo: "»", middot: "·", bull: "•",
  deg: "°", euro: "€", copy: "©", reg: "®", trade: "™", times: "×",
  divide: "÷", frac12: "½", frac14: "¼", frac34: "¾",
};

function decodeEntities(s) {
  if (s == null) return "";
  return String(s)
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => safeFromCode(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => safeFromCode(parseInt(d, 10)))
    .replace(/&([a-z][a-z0-9]+);/gi, (m0, name) => NAMED_ENTITIES[name] ?? m0)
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

// Normalize a view-count token ("51372", "51,372", "9.07M", "220k") to an int.
function toViews(x) {
  if (x == null) return null;
  if (typeof x === "number") return Number.isFinite(x) ? Math.round(x) : null;
  const s = String(x).trim().replace(/,/g, "").replace(/\s+/g, "");
  const m = s.match(/^([0-9]+(?:\.[0-9]+)?)([kKmMbB])?$/);
  if (!m) return null;
  let n = parseFloat(m[1]);
  if (!Number.isFinite(n)) return null;
  const suf = (m[2] || "").toLowerCase();
  if (suf === "k") n *= 1e3;
  else if (suf === "m") n *= 1e6;
  else if (suf === "b") n *= 1e9;
  return Math.round(n);
}

// Pull a view count that follows an item anchor, stopping at the next item so
// one item never borrows its neighbour's number.
function viewsAfter(html, from, countRe, boundaryRe) {
  const window = html.slice(from, from + 2000);
  const cut = boundaryRe ? window.search(boundaryRe) : -1;
  const scope = cut > 0 ? window.slice(0, cut) : window;
  const m = scope.match(countRe);
  return m ? toViews(m[1]) : null;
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
        views: toViews(v.views),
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
        views: toViews(v.views),
      });
    }
    return out;
  } catch {
    return [];
  }
}

function parseJavhdTemplate(template) {
  if (typeof template !== "string" || !template) return [];
  const out = [];
  const seen = new Set();
  const tagRe = /<thumb-component\b([\s\S]*?)\/?>/gi;
  let m;
  while ((m = tagRe.exec(template))) {
    const attrs = m[1] || "";
    const link = getAttr(attrs, "link-content");
    const vid = getAttr(attrs, "video-id");
    const idm = link && link.match(/\/id\/(\d+)/i);
    const id = (idm && idm[1]) || vid;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      title: getAttr(attrs, "title") || "",
      thumb: getAttr(attrs, "url-thumb") || "",
      playUrl: link || `https://javhd.com/en/id/${id}`,
      source: "javhd",
      views: toViews(getAttr(attrs, "views")),
    });
  }
  return out;
}

function parseXvidVN(html) {
  try {
    if (typeof html !== "string" || !html) return [];
    // One chunk per listing card. The card's own Vietnamese title lives in the
    // title anchor, so parse per-card instead of per-anchor to keep it.
    const chunks = /class="(?:frame-block|thumb-block)/i.test(html)
      ? html.split(/(?=<div[^>]*class="(?:frame-block|thumb-block))/i)
      : [html];
    const out = [];
    const seen = new Set();
    for (const chunk of chunks) {
      const hrefM = chunk.match(/href="(\/video\.[a-z0-9]+\/[^"]*)"/i);
      if (!hrefM) continue;
      const hm = hrefM[1].match(/\/video\.([a-z0-9]+)\//i);
      if (!hm) continue;
      const id = hm[1];
      if (seen.has(id)) continue;
      const imgM = chunk.match(/<img\b([^>]*)>/i);
      const thumb = imgM
        ? getAttr(imgM[1], "data-src") ||
          getAttr(imgM[1], "data-thumb") ||
          getAttr(imgM[1], "src")
        : "";
      if (!thumb) continue;
      seen.add(id);
      const titleM = chunk.match(/<a\b[^>]*\btitle="([^"]*)"/i);
      let title = titleM ? titleM[1] : "";
      if (!title && imgM) {
        title = getAttr(imgM[1], "title") || getAttr(imgM[1], "alt");
      }
      const vM = chunk.match(
        /([0-9.,]+\s*[kKmMbB]?)\s*<span[^>]*>\s*(?:Lượt xem|Views)\s*<\/span>/i,
      );
      out.push({
        id,
        title: decodeEntities(title),
        thumb: decodeEntities(thumb),
        playUrl: `https://xvideovn.com/embedframe/${id}`,
        views: vM ? toViews(vM[1]) : null,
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
        views: viewsAfter(
          html,
          anchorRe.lastIndex,
          /class="count"[^>]*>([^<]+)</i,
          /class="clip-link/i,
        ),
      });
    }
    return out;
  } catch {
    return [];
  }
}

// Viet69 app bridge (mobile app API): the WordPress admin-ajax action
// `app_load_videos` (GET, needs the page nonce) returns the whole video grid
// as JSON: data.html (items) + data.pagination {total,total_pages,...}.
function parseViet69Ajax(html) {
  if (typeof html !== "string" || !html) return [];
  const out = [];
  const seen = new Set();
  const anchorRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = anchorRe.exec(html))) {
    const attrs = m[1] || "";
    const inner = m[2] || "";
    const cls = getAttr(attrs, "class");
    if (!/clip-link/i.test(cls)) continue;
    const imgM = inner.match(/<img\b([^>]*)>/i);
    const thumb = decodeEntities(
      (imgM && (getAttr(imgM[1], "src") || getAttr(imgM[1], "data-src"))) || "",
    );
    if (!thumb) continue;
    const href = decodeEntities(getAttr(attrs, "href"));
    let abs;
    try {
      abs = new URL(href, "https://viet69.be");
    } catch {
      continue;
    }
    const idAttr = getAttr(attrs, "data-id");
    const id = idAttr || abs.pathname.split("/").filter(Boolean).pop() || "";
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const title = decodeEntities(
      getAttr(attrs, "title") || (imgM && getAttr(imgM[1], "alt")) || "",
    );
    const previewId = decodeEntities(getAttr(attrs, "data-preview-id") || "");
    out.push({
      id,
      title,
      thumb,
      playUrl: abs.href,
      previewId: previewId || undefined,
      views: viewsAfter(
        html,
        anchorRe.lastIndex,
        /class="count"[^>]*>([^<]+)</i,
        /class="clip-link/i,
      ),
    });
  }
  return out;
}

let viet69Nonce = null;
async function viet69GetNonce() {
  if (viet69Nonce) return viet69Nonce;
  const html = await fetchText("https://viet69.be/");
  const m = html && html.match(/"nonce":"([a-z0-9]+)"/i);
  if (m) viet69Nonce = m[1];
  return viet69Nonce;
}

async function fetchViet69Ajax(page) {
  const build = (nonce) =>
    "https://viet69.be/wp-admin/admin-ajax.php?" +
    new URLSearchParams({
      action: "app_load_videos",
      nonce,
      page: String(page),
      category: "",
      orderby: "date",
    }).toString();
  let nonce = await viet69GetNonce();
  if (!nonce) return null;
  let json = parseJsonText(await fetchText(build(nonce)));
  if (!json) {
    viet69Nonce = null;
    nonce = await viet69GetNonce();
    if (!nonce) return null;
    json = parseJsonText(await fetchText(build(nonce)));
  }
  return json;
}

function parseJsonText(txt) {
  if (!txt) return null;
  try {
    return JSON.parse(txt);
  } catch {
    return null;
  }
}

// ── Sub-sort modes + search ─────────────────────────────────────────────────
// `sorts` is the set of tabs a source can actually honor server-side. Sources
// without native ordering list none, so the UI hides the tab row for them.
const SORTS = {
  pornhub: ["hot", "new", "trending", "views"],
  eporner: ["hot", "new", "trending", "views"],
  javhd: ["hot", "new", "trending", "views"],
  xvidvn: ["hot", "new", "trending", "views"],
  viet69: ["hot", "new", "trending", "views"],
};

// Map a UI mode to the source's ordering param. Unknown/default → null so the
// source falls back to its natural order.
function modeOrder(source, sort) {
  if (!sort || sort === "default") return null;
  if (source === "pornhub") {
    if (sort === "new") return "newest";
    if (sort === "hot") return "rating";
    if (sort === "trending" || sort === "views") return "mostviewed";
    return null;
  }
  if (source === "eporner") {
    if (sort === "new") return "latest";
    if (sort === "hot") return "top-weekly";
    if (sort === "trending") return "top-monthly";
    if (sort === "views") return "most-popular";
    return null;
  }
  return null;
}

// JavHD search results come back as the same XHR JSON+template shape as the
// catalog pages, but the endpoint needs an X-Requested-With header.
async function fetchJavhdSearch(q, page) {
  const url =
    `https://javhd.com/en/search?q=${encodeURIComponent(q)}` +
    `&page=${Number(page) > 0 ? Number(page) : 1}`;
  const opts = {
    headers: {
      "User-Agent": UA,
      Accept: "application/json",
      "X-Requested-With": "XMLHttpRequest",
      Referer: "https://javhd.com/en/",
    },
  };
  const res =
    net && typeof net.fetch === "function"
      ? await net.fetch(url, opts)
      : await fetch(url, opts);
  if (!res || !res.ok) return null;
  return res.json();
}

// ── Unified browse API ──────────────────────────────────────────────────────
// Returns { items, hasMore, sorts, tags? } for the requested source/page.
// `sort` is a UI mode (hot/new/trending/views); `query` is a local search
// string scoped to this page. Never throws.
async function browse(source, { page = 1, tag = null, sort = null, query = null, enrich = false } = {}) {
  const p = Number(page) > 0 ? Number(page) : 1;
  const q = typeof query === "string" ? query.trim() : "";
  const sorts = SORTS[source] || [];
  try {
    switch (source) {
      case "pornhub": {
        let url = `https://www.pornhub.com/webmasters/search?search=${encodeURIComponent(q)}&page=${p}`;
        const order = modeOrder("pornhub", sort);
        if (order) url += `&ordering=${order}`;
        if (tag) url += `&tags[]=${encodeURIComponent(tag)}`;
        const json = parseJsonText(await fetchText(url));
        const raw = json && Array.isArray(json.videos) ? json.videos.length : 0;
        return {
          items: normalizePornhub(json),
          hasMore: raw >= 20,
          tags: PORNHUB_TAGS,
          sorts,
        };
      }
      case "eporner": {
        const order = modeOrder("eporner", sort) || "top-weekly";
        const url =
          "https://www.eporner.com/api/v2/video/search/" +
          `?query=${encodeURIComponent(q)}` +
          `&per_page=30&page=${p}&thumbsize=medium&order=${order}`;
        const json = parseJsonText(await fetchText(url));
        const raw = json && Array.isArray(json.videos) ? json.videos.length : 0;
        return { items: normalizeEporner(json), hasMore: raw >= 20, sorts };
      }
      case "javhd": {
        const jvSorts = ["new", "trending"];
        const r = await fetchJavhdzPage({ page: p, tag, query: q, sort });
        return {
          items: r.items,
          hasMore: r.hasMore && p < 300,
          sorts: jvSorts,
          tags: JVZ_CATEGORIES,
        };
      }
      case "xvidvn": {
        let url;
        if (q) {
          url = `https://xvideovn.com/?k=${encodeURIComponent(q)}&p=${p}`;
        } else if (sort && sort !== "default") {
          // /new?sort= backs the site's own ordering menu; pagination is /new/{p}.
          const order =
            sort === "hot"
              ? "rating"
              : sort === "views" || sort === "trending"
                ? "views"
                : "uploaddate";
          url =
            p > 1
              ? `https://xvideovn.com/new/${p}?sort=${order}`
              : `https://xvideovn.com/new?sort=${order}`;
        } else {
          url = `https://xvideovn.com/?p=${p}`;
        }
        const html = (await fetchText(url)) || "";
        // ponytail: raw anchor count is a coarse hasMore proxy; refine only if paging misfires.
        const raw = (html.match(/\/video\.[a-z0-9]+\//gi) || []).length;
        return { items: parseXvidVN(html), hasMore: raw >= 10, sorts };
      }
      case "viet69": {
        // Category/tag pages are server-rendered and parse with the HTML parser.
        if (tag) {
          const html =
            (await fetchText(`https://viet69.be/${encodeURIComponent(tag)}/page/${p}/`)) || "";
          const raw = (html.match(/img\.viedn\.net\/uploads/gi) || []).length;
          return { items: parseViet69(html), hasMore: raw >= 10, sorts, tags: VIET69_TAGS };
        }
        // Default/new use the app bridge (richest markup). The bridge ignores
        // ordering, so hot/views read the site's own ranked listing pages.
        if (!q && (!sort || sort === "default" || sort === "new")) {
          const json = await fetchViet69Ajax(p);
          const frag = json && json.data && json.data.html;
          if (frag) {
            const pg = json.data.pagination || {};
            const totalPages = Number(pg.total_pages) || 0;
            return {
              items: parseViet69Ajax(frag),
              hasMore: totalPages ? p < totalPages : true,
              sorts,
              tags: VIET69_TAGS,
            };
          }
        }
        let url;
        if (q) {
          url = `https://viet69.be/page/${p}/?s=${encodeURIComponent(q)}`;
        } else if (sort === "hot") {
          url = `https://viet69.be/yeu-thich/page/${p}/`;
        } else if (sort === "views" || sort === "trending") {
          url = `https://viet69.be/xem-nhieu/page/${p}/`;
        } else {
          url = `https://viet69.be/page/${p}/`;
        }
        const html = (await fetchText(url)) || "";
        const raw = (html.match(/img\.viedn\.net\/uploads/gi) || []).length;
        return { items: parseViet69(html), hasMore: raw >= 10, sorts, tags: VIET69_TAGS };
      }
      default:
        return { items: [], hasMore: false, sorts };
    }
  } catch {
    return { items: [], hasMore: false, sorts };
  }
}

// JavHD: the site serves guests a 1-min trailer, but player_api without
// `is_trailer` returns the FULL video sources. Resolve on click:
// content page -> content-id (videoId) -> player_api -> best mp4 source.
async function resolveJavhd(contentId) {
  const page = await fetchText(
    `https://javhd.com/en/id/${encodeURIComponent(contentId)}`,
  );
  if (!page) return null;
  const m =
    page.match(/content-id="(\d+)"/) ||
    page.match(/player_api\?videoId=(\d+)/);
  const videoId = m && m[1];
  if (!videoId) return null;
  const body = await fetchText(
    `https://javhd.com/en/player_api?videoId=${videoId}`,
  );
  if (!body) return null;
  try {
    const j = JSON.parse(body);
    const srcs = Array.isArray(j.sources) ? j.sources : [];
    const pick =
      srcs.find((s) => s.res === 1080) ||
      srcs.find((s) => s.res === 720) ||
      srcs.find((s) => s.type === "video/mp4") ||
      srcs[0];
    return pick && pick.src ? pick.src : null;
  } catch {
    return null;
  }
}

// Viet69 video pages embed the real stream as <video data-src="…m3u8">. Extract
// it so the app plays HLS in the in-app player instead of loading the website.
const VN_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1";
async function resolveViet69(pageUrl) {
  if (typeof pageUrl !== "string" || !pageUrl) return null;
  const html = await fetchText(pageUrl, VN_UA);
  if (!html) return null;
  const m =
    html.match(/data-src="(https?:\/\/[^"]+\.(?:m3u8|mp4)[^"]*)"/i) ||
    html.match(/(https?:\/\/[^"'\s]+\.(?:m3u8|mp4)[^"'\s]*)/i);
  return m ? decodeEntities(m[1]) : null;
}

// JavHD video page exposes a description meta + /category/<tag> links; use them
// to build a real detail view (works for any video, unlike the capped studio JSON).
async function fetchJavhdDetail(id) {
  const html = await fetchText(`https://javhd.com/en/id/${encodeURIComponent(id)}`);
  if (!html) return {};
  const out = {};
  const mDesc =
    html.match(/<meta[^>]+name="description"[^>]+content="([^"]*)"/i) ||
    html.match(/<meta[^>]+content="([^"]*)"[^>]+name="description"/i);
  if (mDesc) out.description = decodeEntities(mDesc[1]);
  const mTitle =
    html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i) ||
    html.match(/<meta[^>]+property="og:title"[^>]+content="([^"]*)"/i);
  if (mTitle) out.title = decodeEntities(mTitle[1].replace(/<[^>]+>/g, "").trim());
  const tags = [];
  const re = /\/category\/([a-z0-9-]+)"/gi;
  let m;
  while ((m = re.exec(html))) if (!tags.includes(m[1])) tags.push(m[1]);
  if (tags.length) out.tags = tags.slice(0, 12);
  return out;
}

// ── JavHDz (javhdz.now): Vietnamese JAV site, server-rendered ───────────────
const JVZ = "https://javhdz.now";
const JVZ_CATEGORIES = ["uncensored-3", "censored-2", "beauty-4"];

function parseJavhdzListing(html) {
  if (typeof html !== "string" || !html) return [];
  const map = new Map();
  const aRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = aRe.exec(html))) {
    const attrs = m[1] || "";
    const inner = m[2] || "";
    const href = getAttr(attrs, "href");
    const hm = href && href.match(/^\/([a-z0-9-]+)-(\d+)\.html$/i);
    if (!hm) continue;
    const id = hm[2];
    const imgM = inner.match(/<img\b([^>]*)>/i);
    const thumb = decodeEntities((imgM && getAttr(imgM[1], "src")) || "");
    const title = decodeEntities(
      getAttr(attrs, "title") || (imgM && getAttr(imgM[1], "alt")) || "",
    );
    const vm = inner.match(/class="ribbon-viewed">([\d.,]+)</i);
    const views = vm ? Number(vm[1].replace(/[^0-9]/g, "")) : 0;
    const sub = /class="ribbon-sub"[^>]*>\s*vietsub/i.test(inner);
    const abs = thumb ? (thumb.startsWith("http") ? thumb : JVZ + thumb) : "";
    const existing = map.get(id);
    if (existing) {
      if (views > (existing.views || 0)) existing.views = views;
      if (sub) existing.sub = true;
      if (!existing.thumb && abs) existing.thumb = abs;
      if (!existing.title && title) existing.title = title;
      continue;
    }
    if (!abs) continue;
    map.set(id, { id, title, thumb: abs, playUrl: JVZ + href, sub, views });
  }
  return [...map.values()];
}

async function fetchJavhdzPage({ page = 1, tag = null, query = null, sort = null } = {}) {
  let url;
  if (query) url = `${JVZ}/?s=${encodeURIComponent(query)}`;
  else if (tag) url = `${JVZ}/category/${encodeURIComponent(tag)}/page/${page}/`;
  else if (sort === "trending" || sort === "hot" || sort === "views")
    url = page > 1 ? `${JVZ}/trending/page/${page}/` : `${JVZ}/trending/`;
  else url = page > 1 ? `${JVZ}/page/${page}/` : `${JVZ}/`;
  const html = await fetchNodeHtml(url);
  const items = parseJavhdzListing(html || "");
  return { items, hasMore: items.length > 0 };
}

async function resolveJavhdz(detailUrl) {
  const html = await fetchNodeHtml(detailUrl);
  if (!html) return null;
  const m = html.match(/window\.atob\("([A-Za-z0-9+/=]+)"\)/);
  if (m) {
    try {
      const u = Buffer.from(m[1], "base64").toString("utf8");
      if (/^https?:\/\//.test(u)) return u;
    } catch {}
  }
  const m2 = html.match(/https?:\/\/[^"'\s]+\.m3u8[^"'\s]*/);
  return m2 ? m2[0] : null;
}

async function fetchJavhdzDetail(detailUrl) {
  const html = await fetchNodeHtml(detailUrl);
  if (!html) return {};
  const out = {};
  const md = html.match(/<meta[^>]+name="description"[^>]+content="([^"]*)"/i);
  if (md) out.description = decodeEntities(md[1]);
  const mt = html.match(/<title>([^<]+)<\/title>/i);
  if (mt) out.title = decodeEntities(mt[1].split("|")[0].trim());
  const tags = [];
  const re = /\/category\/([a-z0-9-]+)\//gi;
  let m;
  while ((m = re.exec(html))) if (!tags.includes(m[1])) tags.push(m[1]);
  if (tags.length) out.tags = tags.slice(0, 12);
  return out;
}

function register() {
  ipcMain.handle("adult-catalog", async () => {
    const [p, j, x] = await Promise.all([pornhub(), javhd(), xvideos()]);
    return { pornhub: p, javhd: j, xvideos: x };
  });
  ipcMain.handle("adult-detail", async (_e, args) => {
    const a = args || {};
    try {
      if (a.source === "javhd") return await fetchJavhdzDetail(a.url || a.id);
    } catch {}
    return {};
  });
  ipcMain.handle("adult-resolve", async (_e, args) => {
    const a = args || {};
    try {
      if (a.source === "javhd") return { url: await resolveJavhdz(a.id) };
      if (a.source === "viet69") return { url: await resolveViet69(a.id) };
    } catch {}
    return { url: null };
  });
  ipcMain.handle("adult-browse", (_e, args = {}) => {
    const a = args || {};
    return browse(a.source, {
      page: a.page,
      tag: a.tag,
      sort: a.sort,
      query: a.query,
      enrich: a.enrich === true,
    });
  });
}

module.exports = {
  register,
  browse,
  resolveJavhd,
  resolveViet69,
  fetchJavhdDetail,
  resolveJavhdz,
  _internal: {
    normalizePornhub,
    normalizeEporner,
    parseXvidVN,
    parseViet69,
    parseViet69Ajax,
    parseJavhdTemplate,
    modeOrder,
    SORTS,
  },
};
