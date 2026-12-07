import { useState, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { CloseIcon, DownloadIcon } from "./Icons";
import { storage, STORAGE_KEYS } from "../utils/storage";
import { buildDownloadJob } from "../utils/downloadJob";

function episodeUnreleased(airDate) {
  if (!airDate) return false;
  const d = new Date(`${airDate.slice(0, 10)}T00:00:00`);
  if (Number.isNaN(d.getTime())) return false;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return d > today;
}

export default function BatchDownloadModal({
  onClose,
  item,
  season,
  episodes = [],
  mediaName,
  posterPath,
  downloads = [],
  source,
  onEnqueue,
}) {
  const { t } = useTranslation();
  const [selected, setSelected] = useState(() => new Set());
  const [includeSubs, setIncludeSubs] = useState(
    () =>
      storage.get(STORAGE_KEYS.SUBTITLE_ENABLED) !== 0 &&
      storage.get(STORAGE_KEYS.SUBTITLE_ENABLED) !== "0",
  );

  const downloadedEpisodes = useMemo(() => {
    const set = new Set();
    for (const d of downloads || []) {
      if (
        d.mediaType === "tv" &&
        String(d.tmdbId) === String(item?.id) &&
        String(d.season) === String(season) &&
        (d.status === "completed" ||
          d.status === "downloading" ||
          d.status === "local")
      ) {
        set.add(Number(d.episode));
      }
    }
    return set;
  }, [downloads, item?.id, season]);

  const eligible = useMemo(
    () =>
      episodes.filter(
        (ep) =>
          !episodeUnreleased(ep.air_date) &&
          !downloadedEpisodes.has(Number(ep.episode_number)),
      ),
    [episodes, downloadedEpisodes],
  );

  const toggle = (num) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(num)) next.delete(num);
      else next.add(num);
      return next;
    });
  };

  const selectAll = () => setSelected(new Set(eligible.map((e) => Number(e.episode_number))));
  const selectNone = () => setSelected(new Set());

  const confirm = () => {
    const jobs = [];
    for (const ep of eligible) {
      if (!selected.has(Number(ep.episode_number))) continue;
      jobs.push(
        buildDownloadJob({
          tmdbId: item.id,
          mediaType: "tv",
          title: mediaName,
          season,
          episode: ep.episode_number,
          name: `${mediaName} S${season}E${ep.episode_number}`,
          posterPath,
          source,
          includeSubtitles: includeSubs,
        }),
      );
    }
    if (jobs.length) onEnqueue?.(jobs);
    onClose?.();
  };

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 99999,
        background: "rgba(0,0,0,0.75)",
        backdropFilter: "blur(6px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 24,
      }}
      onClick={onClose}
    >
      <div
        style={{
          background: "var(--surface)",
          border: "1px solid var(--border)",
          borderRadius: 14,
          width: 620,
          maxWidth: "95vw",
          maxHeight: "86vh",
          display: "flex",
          flexDirection: "column",
          boxShadow: "0 24px 64px rgba(0,0,0,0.6)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "16px 20px",
            borderBottom: "1px solid var(--border)",
          }}
        >
          <div style={{ fontSize: 16, fontWeight: 700 }}>
            {t("batchDownload.title", { season })}
          </div>
          <button
            className="btn btn-ghost"
            onClick={onClose}
            aria-label={t("common.close")}
            title={t("common.close")}
          >
            <CloseIcon />
          </button>
        </div>

        <div style={{ padding: "12px 20px", display: "flex", gap: 10 }}>
          <button className="btn btn-ghost btn--sm" onClick={selectAll}>
            {t("batchDownload.selectAll")}
          </button>
          <button className="btn btn-ghost btn--sm" onClick={selectNone}>
            {t("batchDownload.selectNone")}
          </button>
          <label
            style={{
              marginLeft: "auto",
              display: "flex",
              alignItems: "center",
              gap: 8,
              fontSize: 13,
            }}
          >
            <input
              type="checkbox"
              checked={includeSubs}
              onChange={(e) => setIncludeSubs(e.target.checked)}
            />
            {t("batchDownload.includeSubtitles")}
          </label>
        </div>

        <div style={{ overflow: "auto", padding: "0 20px", flex: 1 }}>
          {eligible.length === 0 && (
            <div style={{ color: "var(--text3)", padding: "20px 0", fontSize: 13 }}>
              {t("batchDownload.none")}
            </div>
          )}
          {episodes.map((ep) => {
            const num = Number(ep.episode_number);
            const released = !episodeUnreleased(ep.air_date);
            const already = downloadedEpisodes.has(num);
            const disabled = !released || already;
            return (
              <label
                key={num}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 10,
                  padding: "8px 0",
                  borderBottom: "1px solid var(--border)",
                  opacity: disabled ? 0.45 : 1,
                  cursor: disabled ? "default" : "pointer",
                  fontSize: 13,
                }}
              >
                <input
                  type="checkbox"
                  disabled={disabled}
                  checked={selected.has(num)}
                  onChange={() => toggle(num)}
                />
                <span style={{ fontWeight: 600 }}>E{num}</span>
                <span style={{ color: "var(--text2)", flex: 1 }}>
                  {ep.name || ""}
                </span>
                {already && (
                  <span style={{ color: "#4caf50", fontSize: 11 }}>
                    {t("batchDownload.downloaded")}
                  </span>
                )}
                {!released && (
                  <span style={{ color: "var(--text3)", fontSize: 11 }}>
                    {t("batchDownload.unreleased")}
                  </span>
                )}
              </label>
            );
          })}
        </div>

        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "flex-end",
            gap: 10,
            padding: "14px 20px",
            borderTop: "1px solid var(--border)",
          }}
        >
          <span style={{ fontSize: 12, color: "var(--text3)", marginRight: "auto" }}>
            {t("batchDownload.selected", { count: selected.size })}
          </span>
          <button className="btn btn-ghost" onClick={onClose}>
            {t("settings.common.cancel")}
          </button>
          <button
            className="btn btn-primary"
            onClick={confirm}
            disabled={selected.size === 0}
          >
            <DownloadIcon /> {t("batchDownload.start")}
          </button>
        </div>
      </div>
    </div>
  );
}
