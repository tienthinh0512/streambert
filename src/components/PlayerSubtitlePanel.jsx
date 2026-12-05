import { useState } from "react";
import { useTranslation } from "react-i18next";
import { storage, STORAGE_KEYS } from "../utils/storage";

const FS = { small: "15px", medium: "21px", large: "30px", huge: "42px" };
const BG = {
  none: "transparent",
  semi: "rgba(0,0,0,0.55)",
  solid: "rgba(0,0,0,0.85)",
};
function cueCss(font, bg) {
  return `::cue{color:#fff;font-size:${FS[font] || FS.medium};line-height:1.35;background-color:${BG[bg] || BG.semi};font-family:'DM Sans',system-ui,sans-serif;text-shadow:0 1px 2px rgba(0,0,0,.9);}`;
}

// In-player subtitle editor: font size + background, applied live to the
// built-in player (via injected cue CSS) and saved for future playback.
export default function PlayerSubtitlePanel({ open, onClose, onApplyStyle }) {
  const { t } = useTranslation();
  const [font, setFont] = useState(
    () => storage.get(STORAGE_KEYS.SUBTITLE_FONT_SIZE) || "medium",
  );
  const [bg, setBg] = useState(
    () => storage.get(STORAGE_KEYS.SUBTITLE_BG) || "semi",
  );

  if (!open) return null;

  const update = (nextFont, nextBg) => {
    setFont(nextFont);
    setBg(nextBg);
    storage.set(STORAGE_KEYS.SUBTITLE_FONT_SIZE, nextFont);
    storage.set(STORAGE_KEYS.SUBTITLE_BG, nextBg);
    try {
      onApplyStyle?.(cueCss(nextFont, nextBg));
    } catch {}
  };

  const label = { fontSize: 12, color: "var(--text3)", marginBottom: 4 };
  const sel = {
    width: "100%",
    background: "var(--surface2)",
    color: "var(--text)",
    border: "1px solid var(--border)",
    borderRadius: 8,
    padding: "6px 8px",
    fontSize: 13,
    cursor: "pointer",
  };

  return (
    <div
      style={{
        position: "absolute",
        right: 16,
        bottom: 72,
        width: 250,
        zIndex: 30,
        background: "var(--surface)",
        border: "1px solid var(--border)",
        borderRadius: 12,
        padding: 14,
        boxShadow: "0 16px 40px rgba(0,0,0,0.45)",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          marginBottom: 10,
        }}
      >
        <span style={{ fontSize: 13, fontWeight: 600, color: "var(--text)" }}>
          {t("settings.subtitles.appearanceTitle")}
        </span>
        <button
          onClick={onClose}
          style={{
            background: "transparent",
            border: "none",
            color: "var(--text3)",
            cursor: "pointer",
            fontSize: 14,
          }}
          aria-label={t("common.close")}
        >
          ✕
        </button>
      </div>

      <div style={{ marginBottom: 10 }}>
        <div style={label}>{t("settings.subtitles.fontSize")}</div>
        <select
          value={font}
          onChange={(e) => update(e.target.value, bg)}
          style={sel}
        >
          <option value="small">{t("settings.subtitles.fontSmall")}</option>
          <option value="medium">{t("settings.subtitles.fontMedium")}</option>
          <option value="large">{t("settings.subtitles.fontLarge")}</option>
          <option value="huge">{t("settings.subtitles.fontHuge")}</option>
        </select>
      </div>

      <div style={{ marginBottom: 12 }}>
        <div style={label}>{t("settings.subtitles.background")}</div>
        <select
          value={bg}
          onChange={(e) => update(font, e.target.value)}
          style={sel}
        >
          <option value="none">{t("settings.subtitles.bgNone")}</option>
          <option value="semi">{t("settings.subtitles.bgSemi")}</option>
          <option value="solid">{t("settings.subtitles.bgSolid")}</option>
        </select>
      </div>

      <div style={{ ...label, marginBottom: 6 }}>
        {t("movie.subtitlePreview")}
      </div>
      <div
        style={{
          minHeight: 54,
          display: "flex",
          alignItems: "flex-end",
          justifyContent: "center",
          background: "#000",
          borderRadius: 8,
          padding: 8,
        }}
      >
        <span
          style={{
            color: "#fff",
            fontSize: FS[font] || FS.medium,
            lineHeight: 1.35,
            background: BG[bg] || BG.semi,
            padding: "1px 6px",
            borderRadius: 4,
            textAlign: "center",
            fontFamily: "'DM Sans', system-ui, sans-serif",
            textShadow: "0 1px 2px rgba(0,0,0,0.9)",
          }}
        >
          Phụ đề mẫu
        </span>
      </div>
    </div>
  );
}
