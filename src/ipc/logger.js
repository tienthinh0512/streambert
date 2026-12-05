// ── App-wide logger ──────────────────────────────────────────────────────────
// Structured JSON-lines logger for the main process. Writes to
//   <userData>/logs/streambert-<date>.log
// and mirrors to the console. The renderer can send lines over `app-log`
// (exposed as window.electron.log) and every IPC handler/webContents is
// instrumented centrally so the whole app is traceable.

const { app } = require("electron");
const fs = require("fs");
const path = require("path");

const LEVEL_VALUE = { debug: 10, info: 20, warn: 30, error: 40 };
let minLevel = LEVEL_VALUE.debug;
let stream = null;
let logFile = null;

// Fields whose values should not be dumped verbatim.
const SENSITIVE = /(apikey|api_key|token|password|secret|authorization)/i;

function redact(value) {
  if (value == null) return value;
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(redact);
  if (typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = SENSITIVE.test(k) ? "***" : redact(v);
    }
    return out;
  }
  return value;
}

// Small, safe representation of IPC arguments for the trace (never whole pages).
function summarize(value, depth = 0) {
  if (value == null) return value;
  if (typeof value === "string")
    return value.length > 200 ? value.slice(0, 200) + "…" : value;
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (depth > 2) return Array.isArray(value) ? `[${value.length}]` : "{…}";
  if (Array.isArray(value)) return value.map((v) => summarize(v, depth + 1));
  if (typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE.test(k)) {
        out[k] = "***";
        continue;
      }
      out[k] = summarize(v, depth + 1);
    }
    return out;
  }
  return String(value);
}

function init(options = {}) {
  const level = (options.level || process.env.STREAMBERT_LOG_LEVEL || "debug").toLowerCase();
  if (LEVEL_VALUE[level]) minLevel = LEVEL_VALUE[level];
  try {
    const dir = path.join(app.getPath("userData"), "logs");
    fs.mkdirSync(dir, { recursive: true });
    const day = new Date().toISOString().slice(0, 10);
    logFile = path.join(dir, `streambert-${day}.log`);
    stream = fs.createWriteStream(logFile, { flags: "a" });
    stream.on("error", () => {
      stream = null;
    });
  } catch {
    stream = null;
  }
  write("info", "app", "logger initialized", {
    logFile,
    level,
    version: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    electron: process.versions.electron,
  });
}

function write(level, scope, message, meta) {
  if ((LEVEL_VALUE[level] || 20) < minLevel) return;
  const rec = { t: new Date().toISOString(), level, scope, msg: message };
  if (meta !== undefined) rec.meta = redact(meta);
  const line = JSON.stringify(rec);
  if (stream) {
    try {
      stream.write(line + "\n");
    } catch {}
  }
  const fn =
    level === "error" ? console.error : level === "warn" ? console.warn : console.log;
  try {
    fn(`[${scope}] ${message}` + (meta !== undefined ? " " + JSON.stringify(redact(meta)) : ""));
  } catch {}
  // Opportunistic rotation: keep a daily file only.
  return line;
}

function create(scope) {
  const s = String(scope || "app");
  return {
    debug: (m, x) => write("debug", s, m, x),
    info: (m, x) => write("info", s, m, x),
    warn: (m, x) => write("warn", s, m, x),
    error: (m, x) => write("error", s, m, x),
    child: (sub) => create(`${s}:${sub}`),
  };
}

// Wrap ipcMain.handle so every IPC call is timed and logged. Must run before
// handlers are registered.
function instrumentIpc(ipcMain) {
  const orig = ipcMain.handle.bind(ipcMain);
  ipcMain.handle = function (channel, listener) {
    return orig(channel, async (event, ...args) => {
      const log = create(`ipc:${channel}`);
      const started = Date.now();
      log.debug("invoke", { args: summarize(args) });
      try {
        const res = await listener(event, ...args);
        log.info("done", {
          ms: Date.now() - started,
          ok: res && typeof res === "object" ? res.ok : undefined,
          error: res && typeof res === "object" ? res.error : undefined,
          source: res && typeof res === "object" ? res.sourceName : undefined,
          url:
            res && typeof res === "object" && typeof res.url === "string"
              ? summarize(res.url)
              : undefined,
        });
        return res;
      } catch (e) {
        log.error("threw", {
          ms: Date.now() - started,
          error: String(e?.message || e),
        });
        throw e;
      }
    });
  };
}

// Accept log lines from the renderer.
function receiveRendererLogs(ipcMain) {
  ipcMain.on("app-log", (_event, payload = {}) => {
    const level = LEVEL_VALUE[payload.level] ? payload.level : "info";
    write(
      level,
      `renderer:${String(payload.scope || "?").slice(0, 60)}`,
      String(payload.msg || "").slice(0, 2000),
      payload.meta,
    );
  });
}

module.exports = {
  init,
  create,
  instrumentIpc,
  receiveRendererLogs,
  getLogFile: () => logFile,
};
