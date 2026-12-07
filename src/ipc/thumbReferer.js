// Some adult CDNs (e.g. Pornhub's phncdn) return 403 to image requests that
// carry no Referer — which is what the renderer's file:// page sends for
// <img>. Install a per-host Referer on the window's session so thumbnails load.
const RULES = [
  [/phncdn\.com/i, "https://www.pornhub.com/"],
  [/eporner/i, "https://www.eporner.com/"],
  [/cdnjhd|cdnjav|javhd/i, "https://javhd.com/"],
  [/vscd\.net|viedn\.net/i, "https://viet69.be/"],
  [/xvideovn/i, "https://xvideovn.com/"],
];

const HOST_URLS = [
  "*://*.phncdn.com/*",
  "*://*.eporner.com/*",
  "*://*.cdnjhd.com/*",
  "*://*.cdnjav.com/*",
  "*://*.vscd.net/*",
  "*://*.viedn.net/*",
  "*://*.xvideovn.com/*",
];

function refererFor(url) {
  for (const [re, ref] of RULES) if (re.test(url || "")) return ref;
  return null;
}

function install(session) {
  if (!session || !session.webRequest) return;
  session.webRequest.onBeforeSendHeaders({ urls: HOST_URLS }, (details, callback) => {
    const headers = { ...(details.requestHeaders || {}) };
    const hasRef = Object.keys(headers).some((k) => k.toLowerCase() === "referer");
    if (!hasRef) {
      const ref = refererFor(details.url);
      if (ref) headers["Referer"] = ref;
    }
    callback({ requestHeaders: headers });
  });
}

module.exports = { install, _internal: { refererFor } };
