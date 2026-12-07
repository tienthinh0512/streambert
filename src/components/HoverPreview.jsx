import {
  useState,
  useEffect,
  useRef,
  useCallback,
} from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { tmdbFetch, imgUrl } from "../utils/api";
import { getApiKey, secureStorage, storage } from "../utils/storage";
import {
  isItemInWatchlist,
  toggleItemWatchlist,
} from "../utils/watchlist";
import RemindMeButton from "./RemindMeButton";
import {
  PlayIcon,
  StarIcon,
  BookmarkIcon,
  BookmarkFillIcon,
  RatingLockIcon,
  RatingShieldIcon,
  CloseIcon,
  ChevronDownIcon,
} from "./Icons";

// Session-scoped trailer cache so repeated hovers never re-fetch.
const TRAILER_CACHE = new Map();
let _cachedApiKey = null;

async function resolveTmdbApiKey() {
  const local = getApiKey();
  if (local) return local;
  if (_cachedApiKey) return _cachedApiKey;
  try {
    const sec = await secureStorage.get("apikey");
    if (sec) {
      _cachedApiKey = sec;
      return sec;
    }
  } catch {}
  return null;
}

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
  36: "History",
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

function pickTrailerKey(results) {
  if (!Array.isArray(results)) return null;
  const yt = results.filter((v) => v.site === "YouTube");
  const trailer =
    yt.find((v) => v.type === "Trailer") || yt.find((v) => v.type === "Teaser");
  return trailer?.key || null;
}

function SpeakerIcon({ muted }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
      {muted ? (
        <>
          <line x1="23" y1="9" x2="17" y2="15" />
          <line x1="17" y1="9" x2="23" y2="15" />
        </>
      ) : (
        <>
          <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
          <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
        </>
      )}
    </svg>
  );
}

function HoverPreview({
  item,
  restricted,
  ageRating,
  anchor,
  onPlay,
  onMoreInfo,
  onClose,
  onEnter,
  onLeave,
}) {
  const { t } = useTranslation();
  const [trailerKey, setTrailerKey] = useState(() => {
    const type = item.media_type === "tv" ? "tv" : "movie";
    const cached = TRAILER_CACHE.get(`${type}_${item.id}`);
    return cached === undefined ? null : cached;
  });
  const [muted, setMuted] = useState(true);
  const [playing, setPlaying] = useState(false);
  const webviewRef = useRef(null);
  const [saved, setSaved] = useState(() => isItemInWatchlist(item));

  const title = item.title || item.name || "";
  const year = (item.release_date || item.first_air_date || "").slice(0, 4);
  const rating = Number(item.vote_average) || 0;
  const genres = (item.genre_ids || [])
    .map((id) => GENRES[id])
    .filter(Boolean)
    .slice(0, 3);
  const backdrop = imgUrl(item.backdrop_path || item.poster_path, "w780");
  const type = item.media_type === "tv" ? "tv" : "movie";
  const rawDate = item.release_date || item.first_air_date;
  const unreleased = rawDate
    ? new Date(rawDate) > new Date(new Date().setHours(0, 0, 0, 0))
    : false;

  // Fetch trailer once (cached). Fails soft to the backdrop.
  useEffect(() => {
    const key = `${type}_${item.id}`;
    if (TRAILER_CACHE.has(key)) {
      setTrailerKey(TRAILER_CACHE.get(key));
      return;
    }
    let alive = true;
    resolveTmdbApiKey()
      .then((apiKey) => {
        if (!alive) return null;
        if (!apiKey) {
          setTrailerKey(null);
          return null;
        }
        // include_video_language: vi-VN alone returns no videos for most titles.
        return tmdbFetch(`/${type}/${item.id}/videos?include_video_language=vi,en,null`, apiKey).then((d) => {
          const k = pickTrailerKey(d?.results);
          TRAILER_CACHE.set(key, k);
          if (alive) setTrailerKey(k);
        });
      })
      .catch(() => {
        if (alive) setTrailerKey(null);
      });
    return () => {
      alive = false;
    };
  }, [item.id, type]);

  // Trailer plays in a <webview> on the trailer partition with a non-YouTube
  // referrer: YouTube refuses embeds from the file:// renderer (error 153/152).
  // Mute is applied to the guest; the backdrop stays until playback starts.
  useEffect(() => {
    setPlaying(false);
  }, [trailerKey]);

  useEffect(() => {
    const wv = webviewRef.current;
    if (!wv || !trailerKey) return;
    const applyMute = () => {
      try {
        wv.setAudioMuted(muted);
      } catch {}
    };
    const onPlaying = () => setPlaying(true);
    wv.addEventListener("dom-ready", applyMute);
    wv.addEventListener("media-started-playing", onPlaying);
    applyMute();
    return () => {
      wv.removeEventListener("dom-ready", applyMute);
      wv.removeEventListener("media-started-playing", onPlaying);
    };
  }, [trailerKey, muted]);

  // Keep the watchlist button in sync with app-wide changes.
  useEffect(() => {
    const handler = () => setSaved(isItemInWatchlist(item));
    window.addEventListener("streambert:saved-changed", handler);
    return () => window.removeEventListener("streambert:saved-changed", handler);
  }, [item]);

  // Position: centre over the card, clamp to the viewport.
  const WIDTH = Math.min(380, (typeof window !== "undefined" ? window.innerWidth : 1000) - 16);
  const viewportW = typeof window !== "undefined" ? window.innerWidth : 1000;
  const viewportH = typeof window !== "undefined" ? window.innerHeight : 800;
  let left = anchor.left + anchor.width / 2 - WIDTH / 2;
  left = Math.max(8, Math.min(left, viewportW - WIDTH - 8));
  const estimatedH = 320;
  let top = anchor.top + anchor.height / 2 - estimatedH / 2;
  top = Math.max(8, Math.min(top, viewportH - estimatedH - 8));

  const handlePlay = (e) => {
    e.stopPropagation();
    onClose();
    onPlay?.(item);
  };
  const handleInfo = (e) => {
    e.stopPropagation();
    onClose();
    onMoreInfo?.(item);
  };
  const handleToggleSaved = (e) => {
    e.stopPropagation();
    toggleItemWatchlist(item);
  };

  return (
    <div
      className="hover-preview"
      style={{ top, left, width: WIDTH }}
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
      onClick={(e) => e.stopPropagation()}
      role="dialog"
      aria-label={title}
    >
      <div className="hover-preview-media">
        {backdrop ? (
          <img className="hover-preview-frame" src={backdrop} alt="" />
        ) : (
          <div className="hover-preview-frame hover-preview-placeholder" />
        )}
        {trailerKey && (
          <webview
            key={trailerKey}
            ref={webviewRef}
            className={`hover-preview-trailer${playing ? " is-playing" : ""}`}
            src={`https://www.youtube.com/embed/${trailerKey}?autoplay=1&mute=1&controls=0&modestbranding=1&rel=0&playsinline=1&loop=1&playlist=${trailerKey}`}
            partition="persist:trailer"
            httpreferrer="https://www.themoviedb.org/"
            allowpopups="false"
          />
        )}

        <button
          type="button"
          className="hover-preview-close"
          onClick={(e) => {
            e.stopPropagation();
            onClose();
          }}
          aria-label={t("common.close")}
        >
          <CloseIcon />
        </button>

        {trailerKey && (
          <button
            type="button"
            className="hover-preview-mute"
            onClick={(e) => {
              e.stopPropagation();
              setMuted((m) => !m);
            }}
            aria-label={muted ? "Unmute" : "Mute"}
            title={muted ? "Unmute" : "Mute"}
          >
            <SpeakerIcon muted={muted} />
          </button>
        )}
      </div>

      <div className="hover-preview-body">
        <div className="hover-preview-actions">
          <button
            type="button"
            className="hover-preview-play"
            onClick={handlePlay}
            aria-label={`${t("home.play")} ${title}`}
          >
            <PlayIcon />
          </button>
          <button
            type="button"
            className="hover-preview-icon-btn"
            onClick={handleToggleSaved}
            aria-label={
              saved ? t("mediaCard.removeMyList") : t("mediaCard.addMyList")
            }
            title={saved ? t("mediaCard.removeMyList") : t("mediaCard.addMyList")}
          >
            {saved ? <BookmarkFillIcon /> : <BookmarkIcon />}
          </button>
          <button
            type="button"
            className="hover-preview-icon-btn"
            onClick={handleInfo}
            aria-label={`${t("home.moreInfo")} ${title}`}
            title={t("home.moreInfo")}
          >
            <ChevronDownIcon />
          </button>
          {unreleased && (
            <RemindMeButton item={item} compact style={{ marginLeft: 8 }} />
          )}
          <span className="hover-preview-spacer" />
          {rating > 0 && (
            <span className="hover-preview-score">
              <StarIcon size={12} />
              {rating.toFixed(1)}
            </span>
          )}
        </div>

        <div className="hover-preview-title">{title}</div>

        <div className="hover-preview-meta">
          {year && <span>{year}</span>}
          {ageRating && (
            <span
              className={`hover-preview-cert${restricted ? " hover-preview-cert--restricted" : ""}`}
            >
              {restricted ? (
                <RatingLockIcon size={10} />
              ) : (
                <RatingShieldIcon size={10} />
              )}
              {ageRating}
            </span>
          )}
          <span className="hover-preview-type">
            {type === "tv" ? t("common.series") : t("common.movie")}
          </span>
        </div>

        {genres.length > 0 && (
          <div className="hover-preview-genres">{genres.join(" · ")}</div>
        )}
      </div>
    </div>
  );
}

/**
 * Pointer-only Netflix-style hover preview.
 * Returns hover handlers to spread on a card and a portal node to render.
 * Gets nothing in the way of focus/keyboard, so gamepad navigation is unchanged.
 */
export function useHoverPreview({
  item,
  restricted,
  ageRating,
  onNavigate,
  onMoreInfo,
}) {
  const [anchor, setAnchor] = useState(null);
  const showTimer = useRef(null);
  const hideTimer = useRef(null);
  const cardRef = useRef(null);

  const clearTimers = useCallback(() => {
    if (showTimer.current) clearTimeout(showTimer.current);
    if (hideTimer.current) clearTimeout(hideTimer.current);
    showTimer.current = null;
    hideTimer.current = null;
  }, []);

  const close = useCallback(() => {
    clearTimers();
    setAnchor(null);
  }, [clearTimers]);

  const onMouseEnter = useCallback(
    (e) => {
      // Pointer devices only — never on touch, never on keyboard focus.
      if (
        typeof window === "undefined" ||
        !window.matchMedia ||
        !window.matchMedia("(hover: hover) and (pointer: fine)").matches
      )
        return;
      const v = storage.get("hoverPreviewEnabled");
      if (v === false || v === 0 || v === "0") return;

      cardRef.current = e.currentTarget;
      clearTimers();
      showTimer.current = setTimeout(() => {
        const el = cardRef.current;
        if (!el) return;
        const r = el.getBoundingClientRect();
        setAnchor({
          top: r.top,
          left: r.left,
          width: r.width,
          height: r.height,
        });
      }, 900);
    },
    [clearTimers],
  );

  const onMouseLeave = useCallback(() => {
    if (showTimer.current) {
      clearTimeout(showTimer.current);
      showTimer.current = null;
    }
    if (anchor) {
      if (hideTimer.current) clearTimeout(hideTimer.current);
      // Small grace period so the pointer can travel onto the preview.
      hideTimer.current = setTimeout(() => setAnchor(null), 260);
    }
  }, [anchor]);

  const previewEnter = useCallback(() => {
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current = null;
  }, []);
  const previewLeave = useCallback(() => {
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => setAnchor(null), 160);
  }, []);

  // Close on scroll or Escape while open.
  useEffect(() => {
    if (!anchor) return;
    const onScroll = () => close();
    const onKey = (e) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [anchor, close]);

  // Clear pending timers on unmount (route change etc.).
  useEffect(() => () => clearTimers(), [clearTimers]);

  const node =
    anchor && typeof document !== "undefined"
      ? createPortal(
          <HoverPreview
            item={item}
            restricted={restricted}
            ageRating={ageRating}
            anchor={anchor}
            onPlay={onNavigate}
            onMoreInfo={onMoreInfo || onNavigate}
            onClose={close}
            onEnter={previewEnter}
            onLeave={previewLeave}
          />,
          document.body,
        )
      : null;

  return {
    bind: { onMouseEnter, onMouseLeave },
    node,
  };
}

export default HoverPreview;
