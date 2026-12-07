// ── IPC: measure response time of candidate player URLs (best-server pick) ───
// Fetched in the main process so the renderer can't be tripped by CORS. Only
// measures headers/TTFB; the body is intentionally not consumed.
const { ipcMain, net } = require("electron");

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

async function measure(url, timeoutMs = 2500) {
  const ctrl =
    typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  const start = Date.now();
  try {
    const opts = {
      method: "GET",
      headers: {
        "User-Agent": UA,
        Accept: "text/html,application/xhtml+xml,*/*",
      },
      redirect: "follow",
    };
    if (ctrl) opts.signal = ctrl.signal;
    const res =
      net && typeof net.fetch === "function"
        ? await net.fetch(url, opts)
        : await fetch(url, opts);
    const ms = Date.now() - start;
    try {
      res.body?.cancel?.();
    } catch {}
    return { ok: !!res.ok, status: res.status, ms };
  } catch {
    return { ok: false, status: 0, ms: Date.now() - start };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function register() {
  ipcMain.handle("probe-urls", async (_e, list = []) => {
    const arr = Array.isArray(list) ? list.slice(0, 24) : [];
    return Promise.all(
      arr.map(async (c) => ({
        id: c?.id,
        ...(await measure(String(c?.url || ""))),
      })),
    );
  });
}

module.exports = { register, _internal: { measure } };
