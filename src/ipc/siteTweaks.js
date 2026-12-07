// ── Site tweaks ───────────────────────────────────────────────────────────────
// Per-host CSS that is injected into the player webview (and the pop-out
// window) to strip a streaming site down to just its player.
//
// Add a new entry to SITE_RULES to tweak another site. `hosts` matches the
// hostname itself and all its subdomains.

// Builds the CSS that hides the whole page except `selector`, which then fills
// the entire view on a black background.
function onlyElementCss(selector) {
  return `
    html, body {
      overflow: hidden !important;
      background: #000 !important;
    }
    /* Hide everything ... */
    body * {
      visibility: hidden !important;
    }
    /* ... except the target element and its content */
    ${selector},
    ${selector} * {
      visibility: visible !important;
    }
    /* Let the target fill the whole view */
    ${selector} {
      position: fixed !important;
      inset: 0 !important;
      width: 100vw !important;
      height: 100vh !important;
      max-width: none !important;
      margin: 0 !important;
      z-index: 2147483647 !important;
      background: #000 !important;
      overflow: auto !important;
    }
  `;
}

// Builds the CSS that simply hides the given selectors.
function hideCss(...selectors) {
  return `${selectors.join(",\n")} { display: none !important; }`;
}

const SITE_RULES = [
  {
    // KinoHub: player picker + player only
    hosts: ["on.kinohub.vip"],
    css: onlyElementCss("section.player_section"),
  },
  {
    hosts: ["aether.ist"],
    css: hideCss(
      "div:has(> .top-content)",
      // top bar
      ".top-content",
      // Episode selector
      '[id="__overlayRouter::episodes"]',
      '[id="__overlayRouter::episodes"] + button',
      // Back to home button
      'a.tabbable[class*="cancelHover"]',
      // Skip to next episode button
      'button.tabbable.p-2.rounded-full:has(> span.text-xl > svg[width="18"][height="18"])',
    ),
  },
  {
    // HHKungFu watch pages: keep the player AND the server/quality switcher
    // (tiktik/pro/vip4k). The 4K provider can be broken while the 1080 ones
    // still work, so the viewer must be able to switch instead of being stuck.
    hosts: ["hhkungfu.ee"],
    css: `
      html, body { overflow: hidden !important; background: #000 !important; }
      body * { visibility: hidden !important; }
      #halim-player-wrapper, #halim-player-wrapper *,
      #halim-ajax-list-server, #halim-ajax-list-server * { visibility: visible !important; }
      #halim-player-wrapper {
        position: fixed !important; inset: 0 !important;
        width: 100vw !important; height: 100vh !important;
        margin: 0 !important; z-index: 2147483646 !important;
        background: #000 !important;
      }
      #halim-player-wrapper iframe { height: 100% !important; width: 100% !important; }
      #halim-ajax-list-server {
        position: fixed !important; left: 0 !important; right: 0 !important;
        bottom: 0 !important; z-index: 2147483647 !important;
        background: rgba(0,0,0,0.85) !important;
        padding: 8px 10px !important;
        display: flex !important; flex-wrap: wrap !important; gap: 8px !important;
        visibility: visible !important;
      }
    `,
  },
  {
    // JavHDz (javhdz.now/.lol) video pages: keep only the JW player container.
    hosts: ["javhdz.now", "javhdz.lol"],
    css: onlyElementCss("#video"),
  },
  {
    // HoaHinh4K episode pages: keep only the player iframe (CloudBeta refuses
    // top-level playback, so we load the page and show only its iframe)
    hosts: ["hoathinh4k9.top", "hoathinh4k8.top", "hoathinh4k7.top"],
    css: onlyElementCss("#iajosijs9872218hUYuyg"),
  },

  // try to remove popup ads (doesnt really work)
  {
    hosts: ["vidnest.fun"],
    css: hideCss(".popup-selector", "#overlay-id"),
  },
  {
    hosts: ["frembed.uno"],
    css: hideCss(".popup-selector"),
  },
];

function findRule(url) {
  let host;
  try {
    host = new URL(url).hostname;
  } catch {
    return null;
  }
  return (
    SITE_RULES.find((rule) =>
      rule.hosts.some((h) => host === h || host.endsWith("." + h)),
    ) ?? null
  );
}

/**
 * Attach the tweaks to a player webContents (webview or pop-out window).
 * CSS is (re)inserted after every navigation of the main frame.
 */
function attach(wc) {
  if (!wc || wc.isDestroyed()) return;

  const apply = () => {
    try {
      if (wc.isDestroyed()) return;
      const rule = findRule(wc.getURL());
      if (!rule) return;
      // "user" origin: !important beats the site's own !important rules
      wc.insertCSS(rule.css, { cssOrigin: "user" }).catch(() => {});
    } catch {}
  };

  // Early (right after the navigation committed) to avoid a visible flash,
  // plus dom-ready / in-page navigation as fallbacks (SPA route changes).
  wc.on("did-frame-navigate", (_e, _url, _code, _text, isMainFrame) => {
    if (isMainFrame) apply();
  });
  wc.on("dom-ready", apply);
  wc.on("did-navigate-in-page", apply);
}

module.exports = { attach, findRule, SITE_RULES };
