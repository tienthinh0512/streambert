import { useRef, useState, useEffect, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { imgUrl } from "../utils/api";
import { ChevronLeftIcon, ChevronRightIcon, PlayIcon } from "./Icons";

function InfoIcon({ size = 14 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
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

function RankNumber({ rank }) {
  const isTwoDigits = rank >= 10;
  return (
    <svg
      className={`top10-rank-svg${isTwoDigits ? " top10-rank-svg--double" : ""}`}
      viewBox={isTwoDigits ? "0 0 132 150" : "0 0 92 150"}
      aria-hidden="true"
    >
      <text
        x={isTwoDigits ? "66" : "46"}
        y="138"
        textAnchor="middle"
        className="top10-rank-text"
      >
        {rank}
      </text>
    </svg>
  );
}

// Netflix-style "Top 10" row: oversized outlined SVG rank numbers tucked against poster art.
export default function Top10Row({ items, title, onSelect, onTitleClick }) {
  const { t } = useTranslation();
  const scrollRef = useRef(null);
  const [canLeft, setCanLeft] = useState(false);
  const [canRight, setCanRight] = useState(false);

  const updateScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    setCanLeft(el.scrollLeft > 12);
    setCanRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 12);
  }, []);

  useEffect(() => {
    updateScroll();
    window.addEventListener("resize", updateScroll, { passive: true });
    return () => window.removeEventListener("resize", updateScroll);
  }, [items, updateScroll]);

  const scrollByPage = (dir) => {
    const el = scrollRef.current;
    if (!el) return;
    const step = Math.max(420, el.clientWidth * 0.78);
    el.scrollBy({ left: dir * step, behavior: "smooth" });
  };

  if (!items || items.length === 0) return null;

  return (
    <section className="nf-row top10-section" aria-label={title}>
      <div className="nf-row-header">
        <h2 className="nf-row-title">
          {onTitleClick ? (
            <button type="button" className="nf-title-btn" onClick={onTitleClick}>
              {title}
            </button>
          ) : (
            title
          )}
        </h2>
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
          className="top10-scroll"
          ref={scrollRef}
          onScroll={updateScroll}
          role="list"
        >
          {items.slice(0, 10).map((item, i) => {
            const itemTitle = item.title || item.name || "";
            const rank = i + 1;
            const year = (item.release_date || item.first_air_date || "").slice(
              0,
              4,
            );
            return (
              <div
                key={`${item.media_type || "movie"}_${item.id}`}
                className={`top10-item${rank === 10 ? " top10-item--ten" : ""}`}
                role="listitem"
                tabIndex={0}
                aria-label={`#${rank} ${itemTitle}`}
                onClick={() => onSelect(item)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onSelect(item);
                  }
                }}
              >
                <RankNumber rank={rank} />
                <div className="top10-poster">
                  {item.poster_path ? (
                    <img
                      src={imgUrl(item.poster_path, "w342")}
                      alt={itemTitle}
                      loading={i > 5 ? "lazy" : "eager"}
                      draggable={false}
                    />
                  ) : (
                    <span className="top10-noimg">{itemTitle}</span>
                  )}
                  <div className="top10-poster-overlay">
                    <div className="top10-poster-actions">
                      <button
                        type="button"
                        className="nf-icon-btn nf-icon-btn--play nf-icon-btn--sm"
                        aria-label={`${t("home.play")} ${itemTitle}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelect(item);
                        }}
                      >
                        <PlayIcon />
                      </button>
                      <button
                        type="button"
                        className="nf-icon-btn nf-icon-btn--sm"
                        aria-label={`${t("home.moreInfo")} ${itemTitle}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelect(item);
                        }}
                      >
                        <InfoIcon size={13} />
                      </button>
                    </div>
                    <div className="top10-poster-title">{itemTitle}</div>
                    {year && <div className="top10-poster-year">{year}</div>}
                  </div>
                </div>
              </div>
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
