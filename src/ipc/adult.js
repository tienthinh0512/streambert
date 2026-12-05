// ── IPC: 18+ catalog APIs (Pornhub, JavHD) ───────────────────────────────────
// Fetched in the main process (no CORS) and normalized to {id,title,thumb,playUrl}.
const { ipcMain, net } = require("electron");

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

async function fetchJson(url) {
  const res =
    net && typeof net.fetch === "function"
      ? await net.fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" } })
      : await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" } });
  if (!res.ok) throw new Error("HTTP " + res.status);
  return res.json();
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
    return (d.template || []).slice(0, 24).map((v) => {
      const th = v.thumbs || {};
      return {
        id: String(v.id),
        title: v.title || "",
        thumb: th["468x264"] || th["940x530"] || th["374x233"] || "",
        playUrl: v.video || v.videoMedium || "",
      };
    });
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

function register() {
  ipcMain.handle("adult-catalog", async () => {
    const [p, j, x] = await Promise.all([pornhub(), javhd(), xvideos()]);
    return { pornhub: p, javhd: j, xvideos: x };
  });
}

module.exports = { register };
