// Resolve the actual playable target for an 18+ item before opening the
// in-app player. JavHD -> full mp4 via player_api; Viet69 -> HLS m3u8;
// everything else keeps its embed/page URL (played in a webview).
export async function resolveAdultPlay(item, source) {
  if (!item) return null;
  let url = item.playUrl;
  let referer;
  if (source === "javhd") {
    // The extracted m3u8 is CDN-locked (403 without a browser context), so play
    // the site's own JW page in the webview instead (it plays fine in-browser).
    url = item.playUrl;
    referer = "https://javhdz.now/";
  } else if (source === "viet69") {
    // Viet69 exposes a preview id; its HLS is a stable CDN path we can build
    // directly and play in the app's player (no page load / "opens the web").
    if (item.previewId) {
      url = `https://cdn2.vscd.net/${item.previewId}/playlist.m3u8`;
      referer = "https://viet69.be/";
    } else {
      try {
        const r = await window.electron?.adultResolve?.({ source: "viet69", id: item.playUrl });
        if (r?.url) {
          url = r.url;
          referer = "https://viet69.be/";
        }
      } catch {}
    }
  }
  if (!url) return null;
  return {
    url,
    referer,
    title: item.title || "18+",
    stream: /\.m3u8(\?|$)/i.test(url),
  };
}
