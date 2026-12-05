import { storage, STORAGE_KEYS } from "../utils/storage";

// Live preview of the subtitle appearance settings, overlaid on the player.
// Renders a sample cue with the same font size / background the built-in
// player applies via ::cue, so changes in Settings can be checked in place.
export default function SubtitleStylePreview({ show }) {
  if (!show) return null;
  const size = storage.get(STORAGE_KEYS.SUBTITLE_FONT_SIZE) || "medium";
  const bg = storage.get(STORAGE_KEYS.SUBTITLE_BG) || "semi";
  const fs = { small: 16, medium: 22, large: 30, huge: 40 }[size] || 22;
  const bgColor =
    { none: "transparent", semi: "rgba(0,0,0,0.55)", solid: "rgba(0,0,0,0.85)" }[
      bg
    ] || "rgba(0,0,0,0.55)";
  return (
    <div
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        bottom: 72,
        display: "flex",
        justifyContent: "center",
        pointerEvents: "none",
        zIndex: 6,
      }}
    >
      <span
        style={{
          color: "#fff",
          fontSize: fs,
          lineHeight: 1.35,
          background: bgColor,
          padding: "2px 8px",
          borderRadius: 4,
          fontFamily: "'DM Sans', system-ui, sans-serif",
          textShadow: "0 1px 2px rgba(0,0,0,0.9)",
        }}
      >
        Phụ đề mẫu · Subtitle preview
      </span>
    </div>
  );
}
