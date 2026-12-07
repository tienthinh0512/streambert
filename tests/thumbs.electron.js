// Adult thumbnail loading test (run with Electron).
//   node_modules/.bin/electron tests/thumbs.electron.js
// Gets a real Pornhub thumb from the catalog, installs the Referer rule on the
// window session, loads it in an <img>, and asserts it decodes (naturalWidth>0).
// Exit 0 = PASS, 1 = FAIL.
const { app, BrowserWindow } = require("electron");
const path = require("path");

app.setName("streambert");
setTimeout(() => {
  console.log("RESULT", JSON.stringify({ ok: false, msg: "timeout" }));
  process.exit(1);
}, 40000);

app.whenReady().then(async () => {
  const { install } = require(path.join(__dirname, "..", "src", "ipc", "thumbReferer"));
  const adult = require(path.join(__dirname, "..", "src", "ipc", "adult"));
  const b = await adult.browse("pornhub", { page: 1 });
  const thumb = b.items && b.items[0] && b.items[0].thumb;
  if (!thumb) {
    console.log("RESULT", JSON.stringify({ ok: false, msg: "no thumb from catalog" }));
    return process.exit(1);
  }

  const win = new BrowserWindow({ show: false, width: 600, height: 400 });
  install(win.webContents.session);
  const html = `<html><body><img id="t" src="${thumb}"></body></html>`;
  await win.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html));
  await new Promise((r) => setTimeout(r, 4000));
  const res = await win.webContents.executeJavaScript(
    `(()=>{const i=document.getElementById('t');return {complete:i.complete,nw:i.naturalWidth,nh:i.naturalHeight};})()`,
  );
  const ok = res && res.complete && res.nw > 0;
  console.log("RESULT", JSON.stringify({ ok, url: thumb.slice(0, 60), ...res }));
  process.exit(ok ? 0 : 1);
});
