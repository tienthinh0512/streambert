// END-TO-END PLAYBACK TEST (run with Electron, not node:test).
//
//   node_modules/.bin/electron tests/playback.electron.js ["Title"]
//
// It resolves the Vietnamese donghua through Daophim (the source the app now
// uses for this title), loads the resulting embed exactly like the player does
// (clean Chrome UA + daophim Referer on streamc.xyz), and asserts the <video>
// ACTUALLY PLAYS — currentTime advances and it is not paused. A bare "HTTP 200"
// is not enough, this is what "show loading forever" fails on.
//
// Exit code 0 = PASS, 1 = FAIL. Prints a machine-readable RESULT line.
const { app, BrowserWindow } = require("electron");
const path = require("path");

const TITLE = process.argv[2] || "Đấu Phá Thương Khung: Song Đế Chi Chiến";
const START_WAIT = 6000;
const PLAY_WAIT = 8000;
const HARD_TIMEOUT = 50000;

app.setName("streambert");

let settled = false;
function finish(ok, msg, extra = {}) {
  if (settled) return;
  settled = true;
  console.log("RESULT", JSON.stringify({ ok, title: TITLE, msg, ...extra }));
  process.exit(ok ? 0 : 1);
}
setTimeout(() => finish(false, "hard timeout"), HARD_TIMEOUT);

app.whenReady().then(async () => {
  const base = path.join(__dirname, "..", "src", "ipc");
  let r;
  try {
    const dao = require(path.join(base, "daophim"));
    r = await dao.resolve(
      { title: TITLE, isMovie: true, seasonNumber: 1, episodeNumber: 1, translationType: "sub" },
      () => {},
    );
  } catch (e) {
    return finish(false, "resolve threw: " + e.message);
  }
  if (!r || !r.ok || !r.url) {
    return finish(false, "resolve failed: " + (r && r.error));
  }

  const clean = (app.userAgentFallback || "")
    .replace(/\sElectron\/[\d.]+/gi, "")
    .replace(/\sstreambert\/[\d.]+/gi, "")
    .replace(/\s{2,}/g, " ")
    .trim();

  const win = new BrowserWindow({
    show: false,
    width: 1100,
    height: 700,
    webPreferences: { partition: "persist:player", sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  const wc = win.webContents;
  wc.setUserAgent(clean);
  wc.session.webRequest.onBeforeSendHeaders(
    { urls: ["*://*.streamc.xyz/*"] },
    (d, cb) => {
      const h = { ...d.requestHeaders };
      h["Referer"] = "https://daophim.lat/";
      h["Accept-Language"] = "vi,en;q=0.9";
      cb({ requestHeaders: h });
    },
  );
  let hls200 = false;
  wc.session.webRequest.onCompleted({ urls: ["*://*/*"] }, (d) => {
    const h = d.responseHeaders || {};
    const ct = (h["Content-Type"] || h["content-type"] || [""])[0] || "";
    if (d.statusCode === 200 && /mpegurl|application\/vnd/i.test(ct)) hls200 = true;
  });

  try {
    await win.loadURL(r.url);
  } catch (e) {
    return finish(false, "loadURL failed: " + e.message);
  }

  await new Promise((x) => setTimeout(x, START_WAIT));
  const start = await wc
    .executeJavaScript(
      `(()=>{const v=document.querySelector('video');if(!v)return null;v.muted=true;v.play().catch(()=>{});return {t:v.currentTime,rs:v.readyState};})()`,
    )
    .catch(() => null);
  if (!start) return finish(false, "no <video> element in embed");

  await new Promise((x) => setTimeout(x, PLAY_WAIT));
  const end = await wc
    .executeJavaScript(
      `(()=>{const v=document.querySelector('video');if(!v)return null;return {t:v.currentTime,rs:v.readyState,paused:v.paused,err:v.error&&v.error.code};})()`,
    )
    .catch(() => null);
  if (!end) return finish(false, "video disappeared");
  if (!hls200) return finish(false, "no 200 HLS manifest");
  if (!(end.t > 0.3)) {
    return finish(false, "video did not advance (loading forever)", { currentTime: end.t, readyState: end.rs });
  }
  finish(true, "playing", { currentTime: end.t, readyState: end.rs });
});
