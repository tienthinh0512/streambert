// Renderer-side logger. Forwards structured lines to the main-process logger
// (window.electron.log → app-log IPC) and mirrors to the devtools console.

const send = (level, scope, msg, meta) => {
  try {
    window.electron?.log?.(level, String(scope), String(msg || ""), meta);
  } catch {
    // IPC bridge unavailable (unlikely) — console still works.
  }
  const fn =
    level === "error" ? console.error : level === "warn" ? console.warn : console.log;
  try {
    fn(`[${scope}] ${msg}` + (meta !== undefined ? " " + JSON.stringify(meta) : ""));
  } catch {}
};

export const log = (scope) => ({
  debug: (m, x) => send("debug", scope, m, x),
  info: (m, x) => send("info", scope, m, x),
  warn: (m, x) => send("warn", scope, m, x),
  error: (m, x) => send("error", scope, m, x),
});
