// ── IPC: AuraFlix (auraflix.vip) ─────────────────────────────────────────────
// AuraFlix is an account-free aggregator. It resolves streams from the same
// public catalogues we use (phimapi/ophim, nguonc, vsmov, vicdn, …) and exposes
// a public, CORS-friendly HLS proxy:
//   https://auraflixproxy.auraflix.vip/api/nguonc/m3u8?url=<encoded m3u8>
//   https://auraflixproxy.auraflix.vip/api/nguonc/segment?url=<...>&ref=<...>
//
// Strategy: resolve a real HLS URL from the phimapi catalogue (no login), then
// route it through AuraFlix's proxy. This gives an account-free "high-speed"
// route that also survives hotlink/referer/Cloudflare issues on the origin CDN.

const vietsub = require("./vietsub");

const PROXY = "https://auraflixproxy.auraflix.vip/api/nguonc/m3u8?url=";

async function resolve(args = {}, report = () => {}) {
  try {
    const base = await vietsub.resolveVietnamese("phimapi", args, report);
    if (!base || !base.ok || !base.url) {
      return {
        ok: false,
        error: (base && base.error) || "AuraFlix: không tìm thấy nguồn",
      };
    }
    const isM3u8 = /\.m3u8(\?|$)/i.test(base.url) || /m3u8/i.test(base.url);
    if (!isM3u8) {
      // Non-HLS fallback (rare) — pass through unchanged.
      return {
        ok: true,
        url: base.url,
        referer: base.referer,
        subtitle: null,
        isDirectMp4: base.isDirectMp4,
        sourceName: "AuraFlix",
        matchedTitle: base.matchedTitle,
      };
    }
    return {
      ok: true,
      url: PROXY + encodeURIComponent(base.url),
      referer: "https://auraflix.vip/",
      subtitle: null,
      isDirectMp4: false,
      sourceName: "AuraFlix",
      matchedTitle: base.matchedTitle,
    };
  } catch (e) {
    return { ok: false, error: String(e?.message || e).slice(0, 200) };
  }
}

module.exports = { resolve };
