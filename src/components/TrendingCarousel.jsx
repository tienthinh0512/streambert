import { useState, useEffect, useRef, useCallback, useMemo, memo } from "react";
import { useTranslation } from "react-i18next";
import { imgUrl, isAnimeContent } from "../utils/api";
import { useHoverPreview } from "./HoverPreview";
import { removeTitleFromContinue } from "../utils/progress";
import {
  StarIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  PlayIcon,
  RatingLockIcon,
} from "./Icons";

function InfoCircleIcon({ size = 15 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.1"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="10" />
      <line x1="12" y1="16" x2="12" y2="12" />
      <line x1="12" y1="8" x2="12.01" y2="8" />
    </svg>
  );
}

const NetflixCard = memo(function NetflixCard({
  item,
  index,
  onSelect,
  ageRating,
  restricted,
  isAnime,
  progressPct,
}) {
  const { t } = useTranslation();
  const title = item.title || item.name || "";
  const year = (item.release_date || item.first_air_date || "").slice(0, 4);
  const thumb = imgUrl(item.backdrop_path || item.poster_path, "w780");
  const isTV = item.media_type === "tv";

  const rawDate = item.release_date || item.first_air_date;
  const isUnreleased = useMemo(() => {
    if (!rawDate) return false;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return new Date(rawDate) > today;
  }, [rawDate]);

  const epLabel =
    isTV && item.season != null && item.episode != null
      ? `S${item.season} · E${item.episode}`
      : null;

  const pct =
    typeof progressPct === "number" && progressPct > 0
      ? Math.min(100, Math.max(2, Math.round(progressPct)))
      : 0;

  const { bind: hoverBind, node: hoverNode } = useHoverPreview({
    item,
    restricted,
    ageRating,
    onNavigate: () => onSelect(item),
    onMoreInfo: () => onSelect(item),
  });

  const [menu, setMenu] = useState(null);
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener("click", close);
    window.addEventListener("contextmenu", close);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("contextmenu", close);
    };
  }, [menu]);

  const handleRemoveContinue = (e) => {
    e?.stopPropagation?.();
    removeTitleFromContinue(item);
    setMenu(null);
  };

  return (
    <>
    <article
      className="nf-card"
      role="listitem"
      tabIndex={0}
      aria-label={title}
      onClick={() => onSelect(item)}
      onContextMenu={
        pct > 0
          ? (e) => {
              e.preventDefault();
              e.stopPropagation();
              setMenu({ x: e.clientX, y: e.clientY });
            }
          : undefined
      }
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelect(item);
        }
      }}
      {...hoverBind}
    >
      <div className="nf-card-media">
        {thumb ? (
          <img
            src={thumb}
            alt={title}
            className="nf-card-img"
            draggable={false}
            loading={index > 4 ? "lazy" : "eager"}
          />
        ) : (
          <div className="nf-card-placeholder">
            <span>{title}</span>
          </div>
        )}

        <div className="nf-card-vignette" aria-hidden="true" />

        {isUnreleased && (
          <div className="nf-card-unreleased">
            <RatingLockIcon size={11} />
            <span>{t("trending.comingSoonLabel")}</span>
          </div>
        )}

        {isAnime && <span className="nf-card-anime">{t("trending.anime")}</span>}

        {epLabel && <span className="nf-card-ep">{epLabel}</span>}

        {pct > 0 && (
          <div
            className="nf-card-progress"
            role="progressbar"
            aria-valuenow={pct}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <div
              className="nf-card-progress-fill"
              style={{ width: `${pct}%` }}
            />
          </div>
        )}

        {pct > 0 && (
          <button
            type="button"
            className="nf-card-remove-btn"
            title={t("mediaCard.removeFromContinue")}
            aria-label={t("mediaCard.removeFromContinue")}
            onClick={(e) => {
              e.stopPropagation();
              handleRemoveContinue(e);
            }}
          >
            ✕
          </button>
        )}
      </div>

      <div className="nf-card-panel">
        <div className="nf-card-actions">
          <button
            type="button"
            className="nf-icon-btn nf-icon-btn--play"
            aria-label={`${t("home.play")} ${title}`}
            onClick={(e) => {
              e.stopPropagation();
              onSelect(item);
            }}
          >
            <PlayIcon />
          </button>
          <button
            type="button"
            className="nf-icon-btn"
            aria-label={`${t("home.moreInfo")} ${title}`}
            onClick={(e) => {
              e.stopPropagation();
              onSelect(item);
            }}
          >
            <InfoCircleIcon size={15} />
          </button>
          {item.vote_average > 0 && (
            <span className="nf-card-score">
              <StarIcon size={11} />
              {item.vote_average.toFixed(1)}
            </span>
          )}
        </div>

        <div className="nf-card-title" title={title}>
          {title}
        </div>

        <div className="nf-card-meta">
          {year && <span>{year}</span>}
          {ageRating && (
            <span
              className={`nf-card-cert${restricted ? " nf-card-cert--restricted" : ""}`}
              title={
                restricted
                  ? t("trending.ageRestricted")
                  : t("trending.rated", { cert: ageRating })
              }
            >
              {ageRating}
            </span>
          )}
          <span className="nf-card-type">
            {isTV ? t("common.series") : t("common.movie")}
          </span>
        </div>
      </div>
    </article>

    {menu && (
      <div
        className="context-menu"
        style={{ top: menu.y, left: menu.x }}
        onClick={(e) => e.stopPropagation()}
      >
        <button className="context-menu-item" onClick={handleRemoveContinue}>
          ✕ {t("mediaCard.removeFromContinue")}
        </button>
      </div>
    )}
    {hoverNode}
    </>
  );
});

export default function TrendingCarousel({
  items,
  onSelect,
  title,
  titleHighlight,
  ratingsMap = {},
  headerExtra = null,
  progressMap = null,
  onTitleClick = null,
}) {
  const { t } = useTranslation();
  const trackRef = useRef(null);
  const [canLeft, setCanLeft] = useState(false);
  const [canRight, setCanRight] = useState(false);

  const count = items?.length || 0;

  const updateScroll = useCallback(() => {
    const el = trackRef.current;
    if (!el) return;
    setCanLeft(el.scrollLeft > 12);
    setCanRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 12);
  }, []);

  useEffect(() => {
    updateScroll();
    window.addEventListener("resize", updateScroll, { passive: true });
    return () => window.removeEventListener("resize", updateScroll);
  }, [count, updateScroll]);

  const scrollByPage = (dir) => {
    const el = trackRef.current;
    if (!el) return;
    const step = Math.max(480, el.clientWidth * 0.8);
    el.scrollBy({ left: dir * step, behavior: "smooth" });
  };

  if (!items || count === 0) return null;

  const titleNode = titleHighlight ? (
    <>
      {title}&nbsp;
      <span className="nf-row-title-accent">{titleHighlight}</span>
    </>
  ) : (
    title
  );

  return (
    <section className="nf-row" aria-label={title}>
      <div className="nf-row-header">
        <h2 className="nf-row-title">
          {onTitleClick ? (
            <button type="button" className="nf-title-btn" onClick={onTitleClick}>
              {titleNode}
            </button>
          ) : (
            titleNode
          )}
        </h2>
        {headerExtra || null}
      </div>

      <div className="nf-row-stage">
        {canLeft && (
          <button
            type="button"
            className="nf-row-arrow nf-row-arrow--left"
            onClick={() => scrollByPage(-1)}
            aria-label={t("trending.previous")}
          >
            <ChevronLeftIcon size={28} />
          </button>
        )}

        <div
          className="nf-row-track"
          ref={trackRef}
          onScroll={updateScroll}
          role="list"
        >
          {items.map((item, idx) => {
            const type = item.media_type === "tv" ? "tv" : "movie";
            const rk = `${type}_${item.id}`;
            const rd = ratingsMap[rk] || {};
            let pct = 0;
            if (progressMap) {
              const pk =
                item._pk ||
                (type === "movie"
                  ? `movie_${item.id}`
                  : `tv_${item.id}_s${item.season}e${item.episode}`);
              const raw = progressMap[pk];
              pct = typeof raw === "number" ? raw : Number(raw?.percent ?? raw?.pct ?? 0) || 0;
            }
            return (
              <NetflixCard
                key={`${type}_${item.id}_${idx}`}
                item={item}
                index={idx}
                onSelect={onSelect}
                ageRating={rd.cert}
                restricted={rd.restricted}
                isAnime={isAnimeContent(item)}
                progressPct={pct}
              />
            );
          })}
        </div>

        {canRight && (
          <button
            type="button"
            className="nf-row-arrow nf-row-arrow--right"
            onClick={() => scrollByPage(1)}
            aria-label={t("trending.next")}
          >
            <ChevronRightIcon size={28} />
          </button>
        )}
      </div>
    </section>
  );
}
