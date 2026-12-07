import { useState, useEffect, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { tmdbFetch, imgUrl } from "../utils/api";
import { storage } from "../utils/storage";
import {
  isRestricted,
  getAgeLimitSetting,
  getRatingCountry,
} from "../utils/ageRating";
import { filterAllowedItems } from "../utils/playSomething.mjs";
import RemindMeButton from "../components/RemindMeButton";
import TrailerModal from "../components/TrailerModal";

const GENRES = {
  28: "Action",
  12: "Adventure",
  16: "Animation",
  35: "Comedy",
  80: "Crime",
  99: "Documentary",
  18: "Drama",
  10751: "Family",
  14: "Fantasy",
  27: "Horror",
  10402: "Music",
  9648: "Mystery",
  10749: "Romance",
  878: "Sci-Fi",
  53: "Thriller",
  10752: "War",
  37: "Western",
  10759: "Action & Adventure",
  10765: "Sci-Fi & Fantasy",
};

function startOfToday() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}

function daysUntil(dateStr) {
  if (!dateStr) return null;
  const d = new Date(`${dateStr.slice(0, 10)}T00:00:00`);
  if (Number.isNaN(d.getTime())) return null;
  const ms = d.getTime() - startOfToday().getTime();
  return Math.round(ms / (1000 * 60 * 60 * 24));
}

function pickTrailerKey(results) {
  if (!Array.isArray(results)) return null;
  const yt = results.filter((v) => v.site === "YouTube");
  const trailer =
    yt.find((v) => v.type === "Trailer") || yt.find((v) => v.type === "Teaser");
  return trailer?.key || null;
}

export default function ComingSoonPage({ apiKey, onSelect }) {
  const { t, i18n } = useTranslation();
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [trailer, setTrailer] = useState(null); // { key, title }
  const [trailerLoading, setTrailerLoading] = useState(null);

  const load = useCallback(() => {
    if (!apiKey) {
      setLoading(false);
      return;
    }
    let alive = true;
    setLoading(true);
    setError(null);
    const tomorrow = new Date(startOfToday().getTime() + 86400000);
    const tomorrowStr = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, "0")}-${String(tomorrow.getDate()).padStart(2, "0")}`;
    Promise.all([
      tmdbFetch("/movie/upcoming", apiKey),
      tmdbFetch(
        `/discover/tv?first_air_date.gte=${tomorrowStr}&sort_by=popularity.desc`,
        apiKey,
      ).catch(() => ({ results: [] })),
      tmdbFetch("/tv/on_the_air", apiKey).catch(() => ({ results: [] })),
    ])
      .then(([movies, upcomingTv, onAirTv]) => {
        if (!alive) return;
        const today = startOfToday().getTime();
        const seen = new Set();
        const raw = [
          ...(movies?.results || []).map((m) => ({
            ...m,
            media_type: "movie",
            _date: m.release_date,
            _title: m.title || m.name,
          })),
          ...[...(upcomingTv?.results || []), ...(onAirTv?.results || [])].map(
            (s) => ({
              ...s,
              media_type: "tv",
              _date: s.first_air_date,
              _title: s.name || s.title,
            }),
          ),
        ]
          .filter((it) => {
            if (!it._date || !it.id) return false;
            const k = `${it.media_type}_${it.id}`;
            if (seen.has(k)) return false;
            const d = new Date(`${it._date.slice(0, 10)}T00:00:00`);
            if (Number.isNaN(d.getTime()) || d.getTime() <= today) return false;
            seen.add(k);
            return true;
          })
          .sort((a, b) => a._date.localeCompare(b._date));

        const ageLimit = getAgeLimitSetting(storage);
        const ratingCountry = getRatingCountry(storage);
        const ratingsCache = storage.get("ratingsCache") || {};
        const allowed = filterAllowedItems(raw, {
          ageLimit,
          ratingCountry,
          ratingsCache,
        });
        setItems(allowed);
        setLoading(false);
      })
      .catch(() => {
        if (alive) {
          setError(t("comingSoon.error"));
          setLoading(false);
        }
      });
    return () => {
      alive = false;
    };
  }, [apiKey, t]);

  useEffect(() => {
    const cleanup = load();
    return cleanup;
  }, [load]);

  const openTrailer = useCallback(
    async (item) => {
      const type = item.media_type === "tv" ? "tv" : "movie";
      setTrailerLoading(item.id);
      try {
        const data = await tmdbFetch(`/${type}/${item.id}/videos`, apiKey);
        const key = pickTrailerKey(data?.results);
        if (key) setTrailer({ key, title: item._title });
      } catch {
        // fail soft: no trailer
      } finally {
        setTrailerLoading(null);
      }
    },
    [apiKey],
  );

  const locale = i18n.language === "vi" ? "vi-VN" : "en-US";

  const formatDate = (dateStr) => {
    try {
      return new Date(`${dateStr.slice(0, 10)}T00:00:00`).toLocaleDateString(
        locale,
        { year: "numeric", month: "long", day: "numeric" },
      );
    } catch {
      return dateStr;
    }
  };

  return (
    <div className="fade-in" style={{ padding: "32px 8px 80px" }}>
      <div
        className="settings-section-title"
        style={{ fontSize: 28, marginBottom: 6 }}
      >
        {t("comingSoon.title")}
      </div>
      <div style={{ color: "var(--text3)", fontSize: 14, marginBottom: 28 }}>
        {t("comingSoon.subtitle")}
      </div>

      {loading && (
        <div className="loader">
          <div className="spinner" />
        </div>
      )}

      {!loading && error && (
        <div style={{ color: "var(--text3)", padding: "24px 0" }}>{error}</div>
      )}

      {!loading && !error && items.length === 0 && (
        <div style={{ color: "var(--text3)", padding: "24px 0" }}>
          {t("comingSoon.empty")}
        </div>
      )}

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))",
          gap: 22,
        }}
      >
        {items.map((item) => {
          const dateStr = item._date;
          const days = daysUntil(dateStr);
          const overview = item.overview || "";
          const genres = (item.genre_ids || [])
            .map((id) => GENRES[id])
            .filter(Boolean)
            .slice(0, 3);
          const restricted = isRestricted(
            (storage.get("ratingsCache") || {})[
              `${item.media_type}_${item.id}_${getRatingCountry(storage)}`
            ]?.minAge,
            getAgeLimitSetting(storage),
          );
          return (
            <div
              key={`${item.media_type}_${item.id}`}
              style={{
                background: "var(--surface2)",
                border: "1px solid var(--border)",
                borderRadius: 12,
                overflow: "hidden",
                display: "flex",
                flexDirection: "column",
              }}
            >
              <div style={{ position: "relative", aspectRatio: "2/3" }}>
                {item.poster_path ? (
                  <img
                    src={imgUrl(item.poster_path, "w342")}
                    alt={item._title}
                    loading="lazy"
                    style={{
                      width: "100%",
                      height: "100%",
                      objectFit: "cover",
                    }}
                  />
                ) : (
                  <div
                    style={{
                      width: "100%",
                      height: "100%",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      color: "var(--text3)",
                      background: "var(--surface3)",
                    }}
                  >
                    ?
                  </div>
                )}
                <span
                  style={{
                    position: "absolute",
                    top: 8,
                    left: 8,
                    background: "rgba(0,0,0,0.75)",
                    color: "#fff",
                    fontSize: 11,
                    fontWeight: 700,
                    padding: "3px 8px",
                    borderRadius: 6,
                  }}
                >
                  {days != null && days > 0
                    ? t("comingSoon.inDays", { days })
                    : t("comingSoon.today")}
                </span>
              </div>
              <div
                style={{
                  padding: 12,
                  display: "flex",
                  flexDirection: "column",
                  gap: 8,
                  flex: 1,
                }}
              >
                <div
                  style={{ fontWeight: 700, fontSize: 15, lineHeight: 1.3 }}
                  title={item._title}
                >
                  {item._title}
                </div>
                <div style={{ fontSize: 12, color: "var(--text3)" }}>
                  {formatDate(dateStr)}
                  {" · "}
                  {item.media_type === "tv"
                    ? t("common.series")
                    : t("common.movie")}
                </div>
                {genres.length > 0 && (
                  <div style={{ fontSize: 12, color: "var(--text2)" }}>
                    {genres.join(" · ")}
                  </div>
                )}
                {overview && (
                  <div
                    style={{
                      fontSize: 12,
                      color: "var(--text3)",
                      lineHeight: 1.5,
                      display: "-webkit-box",
                      WebkitLineClamp: 3,
                      WebkitBoxOrient: "vertical",
                      overflow: "hidden",
                    }}
                  >
                    {overview}
                  </div>
                )}
                <div
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    gap: 6,
                    marginTop: "auto",
                    paddingTop: 8,
                  }}
                >
                  <button
                    type="button"
                    className="btn btn-secondary"
                    style={{ fontSize: 12, padding: "6px 10px" }}
                    disabled={trailerLoading === item.id}
                    onClick={() => openTrailer(item)}
                  >
                    {trailerLoading === item.id
                      ? t("comingSoon.loadingTrailer")
                      : t("comingSoon.trailer")}
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    style={{ fontSize: 12, padding: "6px 10px" }}
                    onClick={() =>
                      onSelect?.({
                        ...item,
                        media_type: item.media_type,
                        title: item.media_type === "movie" ? item._title : undefined,
                        name: item.media_type === "tv" ? item._title : undefined,
                      })
                    }
                  >
                    {t("comingSoon.details")}
                  </button>
                  {!restricted && <RemindMeButton item={item} compact />}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {trailer && (
        <TrailerModal
          trailerKey={trailer.key}
          title={trailer.title}
          onClose={() => setTrailer(null)}
        />
      )}
    </div>
  );
}
