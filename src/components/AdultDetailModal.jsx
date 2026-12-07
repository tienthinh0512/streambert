import { useEffect, useState } from "react";
import { resolveAdultPlay } from "../utils/adultPlay";

// In-app 18+ detail screen: shows artwork, title, source, description and tags
// (enriched from the source page where available), then a Play button that
// resolves the real stream and hands off to the player modal.
const SOURCE_LABEL = {
  pornhub: "Pornhub",
  eporner: "Eporner",
  javhd: "JavHD",
  viet69: "Viet69",
  xvidvn: "XvidVN",
};

function prettyTag(t) {
  return String(t || "")
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export default function AdultDetailModal() {
  const [state, setState] = useState({ open: false, item: null, source: "" });
  const [detail, setDetail] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const h = (e) => {
      const d = e.detail || {};
      if (!d.item) return;
      setBusy(false);
      setDetail(null);
      setState({ open: true, item: d.item, source: d.source || "" });
    };
    window.addEventListener("streambert:adult-detail", h);
    return () => window.removeEventListener("streambert:adult-detail", h);
  }, []);

  // Enrich with description/tags for the opened item (best-effort).
  const itemId = state.item?.id;
  useEffect(() => {
    if (!state.open || !itemId) return;
    let alive = true;
    Promise.resolve(
      window.electron?.adultDetail?.({ source: state.source, id: itemId, url: state.item?.playUrl }),
    )
      .then((d) => {
        if (alive && d) setDetail(d);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [state.open, itemId, state.source]);

  if (!state.open || !state.item) return null;
  const it = state.item;
  const label = SOURCE_LABEL[state.source] || "18+";
  const title = (detail && detail.title) || it.title || "18+";
  const tags = (detail && Array.isArray(detail.tags) ? detail.tags : []).slice(0, 12);
  const close = () => setState((s) => ({ ...s, open: false }));

  const play = async () => {
    setBusy(true);
    const p = await resolveAdultPlay(it, state.source);
    setBusy(false);
    if (!p) return;
    window.dispatchEvent(new CustomEvent("streambert:adult-play", { detail: p }));
    close();
  };

  return (
    <div
      onClick={close}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 9800,
        background: "rgba(0,0,0,0.82)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 20,
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: "min(600px, 94vw)",
          maxHeight: "90vh",
          overflowY: "auto",
          background: "#141414",
          borderRadius: 14,
          overflow: "hidden",
          boxShadow: "0 20px 60px rgba(0,0,0,0.6)",
          color: "#fff",
        }}
      >
        <div style={{ position: "relative" }}>
          {it.thumb ? (
            <img
              src={it.thumb}
              alt=""
              style={{
                width: "100%",
                aspectRatio: "16 / 9",
                objectFit: "cover",
                display: "block",
                background: "#222",
              }}
            />
          ) : (
            <div style={{ aspectRatio: "16 / 9", background: "#222" }} />
          )}
          <span
            style={{
              position: "absolute",
              top: 10,
              left: 10,
              background: "rgba(0,0,0,0.6)",
              padding: "2px 9px",
              borderRadius: 999,
              fontSize: 12,
              fontWeight: 600,
            }}
          >
            {label}
          </span>
          {it.sub && (
            <span
              style={{
                position: "absolute",
                top: 10,
                left: 10,
                transform: "translateY(26px)",
                background: "rgba(0,0,0,0.6)",
                color: "#ffce54",
                padding: "2px 8px",
                borderRadius: 999,
                fontSize: 11,
                fontWeight: 600,
              }}
            >
              SUB
            </span>
          )}
          <button
            className="btn btn-ghost"
            onClick={close}
            aria-label="Đóng"
            style={{ position: "absolute", top: 8, right: 8 }}
          >
            ✕
          </button>
        </div>
        <div style={{ padding: 16 }}>
          <h3 style={{ margin: "0 0 8px", fontSize: 18, lineHeight: 1.35 }}>{title}</h3>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 10,
              marginBottom: 12,
              color: "#9aa0a6",
              fontSize: 13,
            }}
          >
            <span>{label}</span>
            {Number.isFinite(it.views) && it.views > 0 && (
              <span>· {Number(it.views).toLocaleString()} lượt xem</span>
            )}
          </div>

          {detail && detail.description && (
            <p
              style={{
                margin: "0 0 12px",
                color: "#c7ccd1",
                fontSize: 13,
                lineHeight: 1.55,
              }}
            >
              {detail.description}
            </p>
          )}

          {tags.length > 0 && (
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                gap: 6,
                marginBottom: 16,
              }}
            >
              {tags.map((tag) => (
                <span
                  key={tag}
                  style={{
                    background: "rgba(255,255,255,0.08)",
                    border: "1px solid rgba(255,255,255,0.14)",
                    color: "#c7ccd1",
                    borderRadius: 999,
                    padding: "2px 9px",
                    fontSize: 11,
                  }}
                >
                  {prettyTag(tag)}
                </span>
              ))}
            </div>
          )}

          <button
            className="btn btn-primary"
            onClick={play}
            disabled={busy}
            style={{ width: "100%", padding: "10px 0", fontSize: 15 }}
          >
            {busy ? "Đang mở…" : "▶ Phát"}
          </button>
        </div>
      </div>
    </div>
  );
}
