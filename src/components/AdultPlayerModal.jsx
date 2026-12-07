import { useEffect, useRef, useState } from "react";

// In-app 18+ player (full-screen, MAIN window). Direct HLS streams (.m3u8) play
// through the app's own local player (hls.js + proxy) so only the video shows —
// never the source website. mp4 and hosted embeds load in a webview.
export default function AdultPlayerModal() {
  const wvRef = useRef(null);
  const [state, setState] = useState({
    open: false,
    url: null,
    title: "18+",
    loading: false,
    seq: 0,
  });

  useEffect(() => {
    const h = async (e) => {
      const d = e.detail || {};
      if (!d.url) return;
      const title = d.title || "18+";
      const isHls = d.stream === true || /\.m3u8(\?|$)/i.test(d.url);

      if (isHls && window.electron?.setPlayerVideo) {
        setState((s) => ({
          open: true,
          url: null,
          title,
          loading: true,
          seq: s.seq + 1,
        }));
        try {
          const r = await window.electron.setPlayerVideo({
            url: d.url,
            referer: d.referer,
          });
          if (r?.playerUrl) {
            setState((s) => ({
              open: true,
              url: r.playerUrl,
              title,
              loading: false,
              seq: s.seq + 1,
            }));
            return;
          }
        } catch {}
        setState((s) => ({
          open: true,
          url: d.url,
          title,
          loading: false,
          seq: s.seq + 1,
        }));
        return;
      }

      setState((s) => ({
        open: true,
        url: d.url,
        title,
        loading: false,
        seq: s.seq + 1,
      }));
    };
    window.addEventListener("streambert:adult-play", h);
    return () => window.removeEventListener("streambert:adult-play", h);
  }, []);

  // Autoplay the JavHDz JW player once its page loads (Electron allows unmuted
  // programmatic play). Retries until jwplayer is available after redirects.
  useEffect(() => {
    const wv = wvRef.current;
    if (!wv) return;
    const onReady = () => {
      let url = "";
      try {
        url = wv.getURL();
      } catch {}
      if (!/javhdz\.(now|lol)/i.test(url)) return;
      wv.executeJavaScript(
        "(function(){var n=0;function go(){try{if(window.jwplayer){var p=window.jwplayer();if(p&&typeof p.play==='function'){p.play();return;}}}catch(e){}if(n++<30)setTimeout(go,400);}go();})()",
      ).catch(() => {});
    };
    wv.addEventListener("dom-ready", onReady);
    return () => wv.removeEventListener("dom-ready", onReady);
  }, [state.url, state.seq]);

  if (!state.open) return null;

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 9999,
        background: "#000",
        display: "flex",
        flexDirection: "column",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
          padding: "10px 16px",
          background: "#111",
          color: "#fff",
        }}
      >
        <span
          style={{
            fontSize: 14,
            fontWeight: 600,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}
        >
          {state.title}
        </span>
        <button
          className="btn btn-ghost"
          onClick={() => setState((s) => ({ ...s, open: false }))}
        >
          ✕ Đóng
        </button>
      </div>
      {state.loading || !state.url ? (
        <div
          style={{
            flex: 1,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            color: "#bbb",
            fontSize: 15,
          }}
        >
          Đang mở trình phát…
        </div>
      ) : (
        <webview
          ref={wvRef}
          key={state.seq}
          src={state.url}
          partition="persist:player"
          allowpopups="false"
          style={{ flex: 1, border: "none", background: "#000" }}
        />
      )}
    </div>
  );
}
