import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { useTranslation } from "react-i18next";
import MediaCard from "../components/MediaCard";
import TrendingCarousel from "../components/TrendingCarousel";
import Top10Row from "../components/Top10Row";
import {
  PlayIcon,
  StarIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ShuffleIcon,
} from "../components/Icons";
import { imgUrl, tmdbFetch } from "../utils/api";
import { applyCachedTitles } from "../utils/viTitles";
import { useRatings, getRatingForItem } from "../utils/useRatings";
import { isRestricted } from "../utils/ageRating";
import { storage } from "../utils/storage";
import { loadHomeLayout, loadHomeViewMode } from "../utils/homeLayout";
import {
  itemKey,
  pickSomething,
  dedupeRows,
} from "../utils/playSomething.mjs";

// The very last "Play Something" pick is also remembered at module level so a
// rapid double click can never pick the same title twice, even before the
// localStorage write lands.
let LAST_PLAY_KEY = null;
const PLAY_LAST_STORAGE = "streambert_playSomethingLast";
function readLastPlayKey() {
  try {
    const raw = localStorage.getItem(PLAY_LAST_STORAGE);
    if (raw) return JSON.parse(raw) || LAST_PLAY_KEY;
  } catch {}
  return LAST_PLAY_KEY;
}
function rememberLastPlayKey(key) {
  LAST_PLAY_KEY = key;
  try {
    localStorage.setItem(PLAY_LAST_STORAGE, JSON.stringify(key));
  } catch {}
}

// Vietnamese / Asian catalogue rows (TMDB discover so they open with the
// existing TMDB-driven detail/player pages). Mirrors the sections typical of
// Vietnamese streaming sites.
// One 18+ source preview row. Fetches page 1 via the main-process
// `adultBrowse` IPC; the title opens the native category page, thumbnails
// open the in-app window. Only mounted when adult mode is on (parent gates
// it), so no adult fetch happens while locked. Failures resolve to an empty
// row and never break Home.
function AdultSourceRow({ source, label, onOpenCategory, onPlay }) {
  const [items, setItems] = useState([]);
  useEffect(() => {
    let alive = true;
    Promise.resolve(window.electron?.adultBrowse?.({ source, page: 1 }))
      .then((r) => {
        if (!alive) return;
        const arr = Array.isArray(r?.items) ? r.items : [];
        setItems(arr.filter((x) => x && x.id != null).slice(0, 12));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [source]);

  if (items.length === 0) return null;
  return (
    <div className="adult-api-row">
      <div className="section-title">
        <button
          type="button"
          className="nf-title-btn"
          onClick={() => onOpenCategory?.(source, label)}
        >
          {label}
        </button>
      </div>
      <div className="adult-media-grid">
        {items.map((it) => (
          <button
            key={it.id}
            className="adult-media"
            onClick={() => onPlay(it, source)}
            title={it.title}
          >
            {it.thumb ? (
              <img src={it.thumb} alt="" loading="lazy" />
            ) : (
              <span className="adult-media-noimg" />
            )}
            <span className="adult-media-title">{it.title}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

const ADULT_SOURCES = [
  { source: "pornhub", label: "Pornhub" },
  { source: "eporner", label: "Eporner" },
  { source: "javhd", label: "JavHD" },
  { source: "viet69", label: "Viet69" },
  { source: "xvidvn", label: "XvidVN" },
];

const DISCOVER_ROWS = {
  vnTheater: { type: "movie", url: "/movie/now_playing?region=VN" },
  vnMovies: {
    type: "movie",
    url: "/discover/movie?with_original_language=vi&sort_by=popularity.desc",
  },
  kDrama: {
    type: "tv",
    url: "/discover/tv?with_original_language=ko&sort_by=popularity.desc",
  },
  cDrama: {
    type: "tv",
    url: "/discover/tv?with_original_language=zh&sort_by=popularity.desc",
  },
};

/**
 * Extract up to `count` unique, recently watched items from the user's
 * history (within the last 30 days).  Returns newest-first and dedupes
 * by TMDB id + media_type so we don't fire duplicate API calls.
 */
function getRecentHistoryItems(history, count = 3) {
  if (!history || history.length === 0) return [];
  const thirtyDaysAgo = Date.now() - 30 * 24 * 60 * 60 * 1000;
  const recent = history
    .filter((h) => h.watchedAt && h.watchedAt > thirtyDaysAgo)
    .sort((a, b) => b.watchedAt - a.watchedAt);

  const seen = new Set();
  const unique = [];
  for (const item of recent) {
    const key = `${item.media_type || "movie"}_${item.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(item);
    if (unique.length >= count) break;
  }
  return unique;
}

function InfoCircleIcon({ size = 20 }) {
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

const TMDB_GENRES_EN = {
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

const TMDB_GENRES_VI = {
  28: "Hành động",
  12: "Phiêu lưu",
  16: "Hoạt hình",
  35: "Hài",
  80: "Hình sự",
  99: "Tài liệu",
  18: "Chính kịch",
  10751: "Gia đình",
  14: "Giả tưởng",
  36: "Lịch sử",
  27: "Kinh dị",
  10402: "Âm nhạc",
  9648: "Bí ẩn",
  10749: "Lãng mạn",
  878: "Khoa học viễn tưởng",
  53: "Gây cấn",
  10752: "Chiến tranh",
  37: "Viễn Tây",
  10759: "Hành động & Phiêu lưu",
  10765: "Viễn tưởng & Kỳ ảo",
};

function WifiOffIcon({ size = 44 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M2 2l20 20" />
      <path d="M8.5 16.5a5 5 0 0 1 7 0" />
      <path d="M5 12.5a10 10 0 0 1 4-2.3" />
      <path d="M19 12.5a10 10 0 0 0-3-2" />
      <path d="M2 8.8a15 15 0 0 1 3.6-2.2" />
      <path d="M22 8.8a15 15 0 0 0-9.4-2.6" />
      <circle cx="12" cy="20" r="1" />
    </svg>
  );
}

// ── Phimbud catalogue -> TMDB id resolution (cached) ─────────────────────────
// Phimbud/phimfly items carry their own ids (no TMDB id), so each title is
// resolved once via a TMDB search and cached. Used to also source the Vietnam
// trending rows from Phimbud, as requested.
const PB_TMDB_CACHE = "phimbudTmdbMap";
function loadPbMap() {
  try {
    return JSON.parse(localStorage.getItem(PB_TMDB_CACHE) || "{}");
  } catch {
    return {};
  }
}
function savePbMap(m) {
  try {
    localStorage.setItem(PB_TMDB_CACHE, JSON.stringify(m));
  } catch {}
}
function dedupeItems(arr) {
  const seen = new Set();
  return arr.filter((x) => {
    if (!x) return false;
    const k = `${x.media_type || "movie"}_${x.id}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
async function resolvePhimbudTrending(apiKey, signal) {
  try {
    const cats = await window.electron?.phimbudHome?.();
    if (!Array.isArray(cats) || cats.length === 0) return { movies: [], tv: [] };
    const cat =
      cats.find((c) => /thịnh hành|thinh hanh/i.test(c.title || "")) || cats[0];
    const items = (cat.items || []).slice(0, 8);
    const cache = loadPbMap();
    const resolveOne = async (it) => {
      // The saved map keeps the title TMDB had at the time: refresh it from the
      // Vietnamese-title cache.
      if (cache[it.id]) return applyCachedTitles([cache[it.id]])[0];
      const type = it.type === "TV_SHOW" ? "tv" : "movie";
      try {
        const r = await tmdbFetch(
          `/search/${type}?query=${encodeURIComponent(it.title)}`,
          apiKey,
          { signal },
        );
        const hit =
          (r.results || []).find((x) => x.poster_path) ||
          (r.results || [])[0];
        if (!hit) return null;
        const mapped = { ...hit, media_type: type };
        cache[it.id] = mapped;
        return mapped;
      } catch {
        return null;
      }
    };
    const resolved = (await Promise.all(items.map(resolveOne))).filter(Boolean);
    savePbMap(cache);
    return {
      movies: resolved.filter((x) => x.media_type === "movie"),
      tv: resolved.filter((x) => x.media_type === "tv"),
    };
  } catch {
    return { movies: [], tv: [] };
  }
}

export default function HomePage({
  trending,
  trendingTV,
  loading,
  onSelect,
  progress,
  inProgress,
  offline,
  onRetry,
  watched,
  onMarkWatched,
  onMarkUnwatched,
  history,
  apiKey,
  onOpenCategory,
  onOpenAdultCategory,
}) {
  const { t, i18n } = useTranslation();
  const [heroIdx, setHeroIdx] = useState(0);
  const [heroPaused, setHeroPaused] = useState(false);

  const [recommendedItems, setRecommendedItems] = useState([]);
  const [topRatedItems, setTopRatedItems] = useState([]);
  const [discoverRows, setDiscoverRows] = useState({});
  const [becauseItems, setBecauseItems] = useState([]);
  const [animationItems, setAnimationItems] = useState([]);
  const [cnAnimationItems, setCnAnimationItems] = useState([]);
  const [adultMode, setAdultMode] = useState(() => {
    const v = storage.get("adultMode");
    return v === 1 || v === true || v === "1";
  });
  const [adultItems, setAdultItems] = useState([]);
  const adultRef = useRef(null);
  const [becauseTitle, setBecauseTitle] = useState(null);
  const [trendingMode, setTrendingMode] = useState(() =>
    storage.get("trendingRegion") === "vn" ? "vn" : "global",
  );
  const [vnTrending, setVnTrending] = useState([]);
  const [vnTrendingTV, setVnTrendingTV] = useState([]);

  // Load layout config (order + visibility) once on mount
  const [layout] = useState(() => loadHomeLayout());
  const { order: rowOrder, visible: rowVisible } = layout;

  const viewMode = "carousel"; // rows are always carousel

  // Recent history titles (newest first, de-duplicated). "Recommended" uses
  // the most recent title; "Because you watched" uses a *different* one when
  // the user has more than one recent title.
  const recentSources = useMemo(() => getRecentHistoryItems(history, 3), [history]);
  const becauseSource = recentSources[1] || recentSources[0] || null;

  // "Because you watched <a recent title different from Recommended>" — built
  // from watch history.
  useEffect(() => {
    if (!apiKey || offline || !becauseSource || becauseSource.id == null) return;
    const src = becauseSource;
    const type = src.media_type === "tv" ? "tv" : "movie";
    const controller = new AbortController();
    let alive = true;
    tmdbFetch(`/${type}/${src.id}/recommendations`, apiKey, {
      signal: controller.signal,
    })
      .then((d) => {
        if (!alive) return;
        setBecauseTitle(src.title || src.name || null);
        setBecauseItems(
          (d.results || []).slice(0, 20).map((i) => ({ ...i, media_type: type })),
        );
      })
      .catch((e) => {
        if (e.name !== "AbortError") console.warn("Because fetch failed", e);
      });
    return () => {
      alive = false;
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiKey, offline, becauseSource?.id, becauseSource?.media_type]);

  useEffect(() => {
    const h = (e) => {
      const v = e.detail;
      if (v === "vn" || v === "global") setTrendingMode(v);
    };
    window.addEventListener("streambert:trending-region-changed", h);
    return () =>
      window.removeEventListener("streambert:trending-region-changed", h);
  }, []);

  const activeTrending = useMemo(
    () =>
      trendingMode === "vn"
        ? vnTrending
        : trending.map((i) => ({ ...i, media_type: "movie" })),
    [trendingMode, vnTrending, trending],
  );
  const activeTrendingTV = useMemo(
    () =>
      trendingMode === "vn"
        ? vnTrendingTV
        : trendingTV.map((i) => ({ ...i, media_type: "tv" })),
    [trendingMode, vnTrendingTV, trendingTV],
  );
  const heroItems = useMemo(() => {
    const src = activeTrending.length > 0 ? activeTrending : trending;
    return src.filter((i) => i && (i.backdrop_path || i.poster_path)).slice(0, 5);
  }, [activeTrending, trending]);

  useEffect(() => {
    setHeroIdx(0);
  }, [trendingMode]);

  useEffect(() => {
    if (heroItems.length <= 1 || heroPaused) return;
    if (
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    ) {
      return;
    }
    const timer = setInterval(() => {
      setHeroIdx((prev) => (prev + 1) % heroItems.length);
    }, 8500);
    return () => clearInterval(timer);
  }, [heroItems.length, heroPaused]);

  const hero = heroItems[heroIdx] || activeTrending[0] || trending[0];
  const heroGenres = useMemo(() => {
    if (!hero?.genre_ids?.length) return [];
    const map = i18n.language?.startsWith("vi") ? TMDB_GENRES_VI : TMDB_GENRES_EN;
    return hero.genre_ids
      .map((id) => map[id])
      .filter(Boolean)
      .slice(0, 3);
  }, [hero, i18n.language]);

  // All items for batch ratings fetch
  const allItems = useMemo(
    () => [
      ...inProgress,
      ...activeTrending,
      ...activeTrendingTV,
      ...recommendedItems,
      ...topRatedItems,
      ...Object.values(discoverRows).flat(),
      ...animationItems,
      ...cnAnimationItems,
      ...becauseItems,
      ...adultItems,
    ],
    [
      inProgress,
      activeTrending,
      activeTrendingTV,
      recommendedItems,
      topRatedItems,
      discoverRows,
      animationItems,
      cnAnimationItems,
      becauseItems,
      adultItems,
    ],
  );

  const { ratingsMap, ageLimitSetting } = useRatings(allItems);

  const getRating = useCallback(
    (item) => getRatingForItem(item, ratingsMap),
    [ratingsMap],
  );
  useEffect(() => {
    // Re-read the source of truth rather than trusting the event payload: a
    // Kids profile forces adultMode off on read, so the in-memory state must
    // follow storage (the logo 5-click can never re-enable 18+ for Kids).
    const h = () => {
      const v = storage.get("adultMode");
      setAdultMode(v === 1 || v === true || v === "1");
    };
    window.addEventListener("streambert:adult-mode-changed", h);
    return () => window.removeEventListener("streambert:adult-mode-changed", h);
  }, []);

  // 18+ content lives only in the dedicated hidden "adult" row.
  const vis = useCallback((arr) => arr || [], []);

  // Open an 18+ video in the in-app window. Never touches history.
  const openAdultPlay = useCallback((it, source) => {
    if (!it) return;
    window.dispatchEvent(
      new CustomEvent("streambert:adult-detail", {
        detail: { item: it, source },
      }),
    );
  }, []);

  const itemRestricted = useCallback(
    (item) =>
      isRestricted(getRatingForItem(item, ratingsMap).minAge, ageLimitSetting),
    [ratingsMap, ageLimitSetting],
  );

  // Enrich ratingsMap with restricted flag for carousels
  const enrichedRatingsMap = useMemo(() => {
    const out = {};
    for (const [k, v] of Object.entries(ratingsMap)) {
      out[k] = { ...v, restricted: isRestricted(v.minAge, ageLimitSetting) };
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ratingsMap, ageLimitSetting]);

  // Filter recommended items that exceed age limit setting
  const filteredRecommendedItems = useMemo(() => {
    return recommendedItems.filter((item) => !itemRestricted(item));
  }, [recommendedItems, itemRestricted]);

  // Single-source de-dupe across the "Recommended" and "Because you watched"
  // rows: Recommended keeps priority, Because loses any overlap.
  const [dedupedRecommendedItems, dedupedBecauseItems] = useMemo(
    () => dedupeRows([filteredRecommendedItems, becauseItems]),
    [filteredRecommendedItems, becauseItems],
  );

  // "Play Something": random, age-aware pick from unfinished Continue Watching
  // first, then recommendations / because / trending. Never repeats the last
  // pick and never enters a restricted title.
  const handlePlaySomething = useCallback(() => {
    const preferred = [];
    const fallback = [];
    const seen = new Set();
    const collect = (arr, bucket) => {
      for (const it of arr || []) {
        if (!it || it.id == null) continue;
        const key = itemKey(it);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        if (itemRestricted(it)) continue;
        bucket.push({ item: it, key });
      }
    };
    collect(inProgress, preferred); // unfinished items win
    collect(dedupedRecommendedItems, fallback);
    collect(dedupedBecauseItems, fallback);
    collect(activeTrending, fallback);
    collect(activeTrendingTV, fallback);

    const picked = pickSomething({
      preferred,
      fallback,
      lastKey: readLastPlayKey(),
    });
    if (!picked) return;
    rememberLastPlayKey(picked.key);
    onSelect(picked.item);
  }, [
    inProgress,
    dedupedRecommendedItems,
    dedupedBecauseItems,
    activeTrending,
    activeTrendingTV,
    itemRestricted,
    onSelect,
  ]);

  // Fetch personalised recommendations from multiple recent history items
  useEffect(() => {
    if (!apiKey || offline || !history || history.length === 0) return;
    const sources = getRecentHistoryItems(history, 3);
    if (sources.length === 0) return;

    const controller = new AbortController();

    // Build a Set of already-watched TMDB ids for dedup
    const watchedIds = new Set(
      (history || []).map((h) => `${h.media_type || "movie"}_${h.id}`),
    );

    // For each source, try /recommendations first, fall back to /similar
    const fetches = sources.map((source) => {
      const type = source.media_type === "tv" ? "tv" : "movie";
      return tmdbFetch(`/${type}/${source.id}/recommendations`, apiKey, {
        signal: controller.signal,
      })
        .then((data) => {
          const results = (data.results || []).map((i) => ({
            ...i,
            media_type: type,
          }));
          if (results.length > 0) return results;
          // Fall back to /similar if /recommendations returned nothing
          return tmdbFetch(`/${type}/${source.id}/similar`, apiKey, {
            signal: controller.signal,
          }).then((d) =>
            (d.results || []).map((i) => ({ ...i, media_type: type })),
          );
        })
        .catch(() => []);
    });

    Promise.all(fetches)
      .then((arrays) => {
        // Interleave results from each source for variety
        const merged = [];
        const maxLen = Math.max(...arrays.map((a) => a.length));
        for (let i = 0; i < maxLen; i++) {
          for (const arr of arrays) {
            if (arr[i]) merged.push(arr[i]);
          }
        }

        // Deduplicate and filter out already-watched items
        const seen = new Set();
        const deduped = merged.filter((item) => {
          const key = `${item.media_type}_${item.id}`;
          if (seen.has(key) || watchedIds.has(key)) return false;
          seen.add(key);
          return true;
        });

        setRecommendedItems(deduped.slice(0, 20));
      })
      .catch((e) => {
        if (e.name !== "AbortError")
          console.warn("Recommendations fetch failed", e);
      });

    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiKey, offline, history?.length]);

  // Fetch top rated movies + TV, merge and shuffle
  useEffect(() => {
    if (!apiKey || offline) return;
    const controller = new AbortController();
    Promise.all([
      tmdbFetch("/movie/top_rated?page=1", apiKey, {
        signal: controller.signal,
      }),
      tmdbFetch("/tv/top_rated?page=1", apiKey, { signal: controller.signal }),
    ])
      .then(([moviesData, tvData]) => {
        const movies = (moviesData.results || [])
          .slice(0, 8)
          .map((i) => ({ ...i, media_type: "movie" }));
        const tv = (tvData.results || [])
          .slice(0, 8)
          .map((i) => ({ ...i, media_type: "tv" }));
        // Interleave movies and TV for variety
        const merged = [];
        const max = Math.max(movies.length, tv.length);
        for (let i = 0; i < max; i++) {
          if (movies[i]) merged.push(movies[i]);
          if (tv[i]) merged.push(tv[i]);
        }
        setTopRatedItems(merged);
      })
      .catch((e) => {
        if (e.name !== "AbortError") console.warn("Top rated fetch failed", e);
      });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiKey, offline]);

  // Fetch Vietnam-popular trending when VN mode is selected
  useEffect(() => {
    if (trendingMode !== "vn" || !apiKey || offline) return;
    const controller = new AbortController();
    let alive = true;
    Promise.all([
      tmdbFetch("/movie/popular?region=VN", apiKey, {
        signal: controller.signal,
      }),
      tmdbFetch("/discover/tv?watch_region=VN&sort_by=popularity.desc", apiKey, {
        signal: controller.signal,
      }),
    ])
      .then(([mv, tv]) => {
        if (!alive) return;
        setVnTrending(
          (mv.results || []).map((i) => ({ ...i, media_type: "movie" })),
        );
        setVnTrendingTV(
          (tv.results || []).map((i) => ({ ...i, media_type: "tv" })),
        );
        // Also source the Vietnam lists from Phimbud (resolved to TMDB ids).
        resolvePhimbudTrending(apiKey, controller.signal)
          .then((pb) => {
            if (!alive) return;
            if (pb.movies.length)
              setVnTrending((prev) => dedupeItems([...pb.movies, ...prev]));
            if (pb.tv.length)
              setVnTrendingTV((prev) => dedupeItems([...pb.tv, ...prev]));
          })
          .catch(() => {});
      })
      .catch((e) => {
        if (e.name !== "AbortError")
          console.warn("VN trending fetch failed", e);
      });
    return () => {
      alive = false;
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trendingMode, apiKey, offline]);

  // Fetch Animation (genre 16) — movies + series merged
  useEffect(() => {
    if (!apiKey || offline || !rowVisible.animation) return;
    const controller = new AbortController();
    let alive = true;
    Promise.all([
      tmdbFetch("/discover/movie?with_genres=16&sort_by=popularity.desc", apiKey, {
        signal: controller.signal,
      }),
      tmdbFetch("/discover/tv?with_genres=16&sort_by=popularity.desc", apiKey, {
        signal: controller.signal,
      }),
    ])
      .then(([mv, tv]) => {
        if (!alive) return;
        const movies = (mv.results || []).map((i) => ({ ...i, media_type: "movie" }));
        const series = (tv.results || []).map((i) => ({ ...i, media_type: "tv" }));
        const out = [];
        const max = Math.max(movies.length, series.length);
        for (let i = 0; i < max; i++) {
          if (movies[i]) out.push(movies[i]);
          if (series[i]) out.push(series[i]);
        }
        setAnimationItems(out.slice(0, 20));
      })
      .catch((e) => {
        if (e.name !== "AbortError")
          console.warn("Animation fetch failed", e);
      });
    return () => {
      alive = false;
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiKey, offline, rowVisible.animation]);

  // Fetch Chinese Animation (donghua) — movies + series merged
  useEffect(() => {
    if (!apiKey || offline || !rowVisible.cnAnimation) return;
    const controller = new AbortController();
    let alive = true;
    Promise.all([
      tmdbFetch(
        "/discover/movie?with_genres=16&with_original_language=zh&sort_by=popularity.desc",
        apiKey,
        { signal: controller.signal },
      ),
      tmdbFetch(
        "/discover/tv?with_genres=16&with_original_language=zh&sort_by=popularity.desc",
        apiKey,
        { signal: controller.signal },
      ),
    ])
      .then(([mv, tv]) => {
        if (!alive) return;
        const movies = (mv.results || []).map((i) => ({ ...i, media_type: "movie" }));
        const series = (tv.results || []).map((i) => ({ ...i, media_type: "tv" }));
        const out = [];
        const max = Math.max(movies.length, series.length);
        for (let i = 0; i < max; i++) {
          if (movies[i]) out.push(movies[i]);
          if (series[i]) out.push(series[i]);
        }
        setCnAnimationItems(out.slice(0, 20));
      })
      .catch((e) => {
        if (e.name !== "AbortError")
          console.warn("Chinese animation fetch failed", e);
      });
    return () => {
      alive = false;
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiKey, offline, rowVisible.cnAnimation]);

  // Fetch 18+ catalogue (only when unlocked)
  useEffect(() => {
    if (!apiKey || offline || !adultMode) return;
    const controller = new AbortController();
    let alive = true;
    Promise.all([
      tmdbFetch(
        "/discover/movie?certification_country=US&certification=R&sort_by=popularity.desc",
        apiKey,
        { signal: controller.signal },
      ),
      tmdbFetch(
        "/discover/movie?certification_country=US&certification=NC-17&sort_by=popularity.desc",
        apiKey,
        { signal: controller.signal },
      ),
    ])
      .then(([r, nc]) => {
        if (!alive) return;
        const all = [...(r.results || []), ...(nc.results || [])].map((i) => ({
          ...i,
          media_type: "movie",
          _adult: true,
        }));
        const seen = new Set();
        const uniq = all.filter((x) => {
          const k = `movie_${x.id}`;
          if (seen.has(k)) return false;
          seen.add(k);
          return true;
        });
        setAdultItems(uniq.slice(0, 20));
      })
      .catch((e) => {
        if (e.name !== "AbortError") console.warn("Adult fetch failed", e);
      });
    return () => {
      alive = false;
      controller.abort();
    };
  }, [apiKey, offline, adultMode]);

  // When the hidden 18+ mode is unlocked, scroll to its section.
  useEffect(() => {
    if (!adultMode) return;
    const t = setTimeout(() => {
      try {
        adultRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      } catch {}
    }, 500);
    return () => clearTimeout(t);
  }, [adultMode]);

  // Fetch Vietnamese / Asian catalogue rows (only the visible ones)
  useEffect(() => {
    if (!apiKey || offline) return;
    const ids = Object.keys(DISCOVER_ROWS).filter((id) => rowVisible[id]);
    if (ids.length === 0) return;
    const controller = new AbortController();
    let alive = true;
    Promise.all(
      ids.map((id) => {
        const cfg = DISCOVER_ROWS[id];
        return tmdbFetch(cfg.url, apiKey, { signal: controller.signal })
          .then((d) => [
            id,
            (d.results || [])
              .slice(0, 12)
              .map((i) => ({ ...i, media_type: cfg.type })),
          ])
          .catch(() => [id, []]);
      }),
    )
      .then((pairs) => {
        if (!alive) return;
        const out = {};
        for (const [id, arr] of pairs) out[id] = arr;
        setDiscoverRows(out);
      })
      .catch((e) => {
        if (e.name !== "AbortError")
          console.warn("Discover rows fetch failed", e);
      });
    return () => {
      alive = false;
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiKey, offline]);

  // Stable pre-built item arrays for carousels, capped at 10
  const trendingMovieItems = useMemo(
    () => activeTrending.slice(0, 10),
    [activeTrending],
  );
  const trendingTVItems = useMemo(
    () => activeTrendingTV.slice(0, 10),
    [activeTrendingTV],
  );

  const trendingSwitch = (
    <span
      role="group"
      aria-label={t("home.trendingMode.label")}
      className="nf-region-switch"
    >
      {[
        { v: "vn", l: t("home.trendingMode.vn") },
        { v: "global", l: t("home.trendingMode.global") },
      ].map((o) => (
        <button
          key={o.v}
          type="button"
          onClick={() => {
            setTrendingMode(o.v);
            storage.set("trendingRegion", o.v);
            try {
              window.dispatchEvent(
                new CustomEvent("streambert:trending-region-changed", {
                  detail: o.v,
                }),
              );
            } catch {}
          }}
          aria-pressed={trendingMode === o.v}
          className={`nf-region-btn${trendingMode === o.v ? " nf-region-btn--active" : ""}`}
        >
          {o.l}
        </button>
      ))}
    </span>
  );

  const specForRow = (id) => {
    const vn = trendingMode === "vn";
    const trendingMv = vn
      ? [{ type: "movie", path: "/movie/popular?region=VN" }]
      : [{ type: "movie", path: "/trending/movie/week" }];
    const trendingTv = vn
      ? [{ type: "tv", path: "/discover/tv?watch_region=VN&sort_by=popularity.desc" }]
      : [{ type: "tv", path: "/trending/tv/week" }];
    switch (id) {
      case "trendingMovies":
        return { key: id, title: t("home.rows.trendingMovies"), requests: trendingMv };
      case "trendingTV":
        return { key: id, title: t("home.rows.trendingTV"), requests: trendingTv };
      case "top10":
        return { key: id, title: t("home.rows.top10"), requests: trendingMv };
      case "topRated":
        return {
          key: id,
          title: t("home.rows.topRated"),
          requests: [
            { type: "movie", path: "/movie/top_rated" },
            { type: "tv", path: "/tv/top_rated" },
          ],
        };
      case "recommended": {
        const src = history && history[0];
        if (!src) return null;
        const type = src.media_type === "tv" ? "tv" : "movie";
        return {
          key: id,
          title: t("home.rows.recommended"),
          requests: [{ type, path: `/${type}/${src.id}/recommendations` }],
        };
      }
      case "adult":
        return {
          key: id,
          title: t("home.rows.adult"),
          requests: [
            { type: "movie", path: "/discover/movie?certification_country=US&certification=R&sort_by=popularity.desc" },
            { type: "movie", path: "/discover/movie?certification_country=US&certification=NC-17&sort_by=popularity.desc" },
          ],
        };
      case "cnAnimation":
        return {
          key: id,
          title: t("home.rows.cnAnimation"),
          requests: [
            { type: "movie", path: "/discover/movie?with_genres=16&with_original_language=zh&sort_by=popularity.desc" },
            { type: "tv", path: "/discover/tv?with_genres=16&with_original_language=zh&sort_by=popularity.desc" },
          ],
        };
      case "animation":
        return {
          key: id,
          title: t("home.rows.animation"),
          requests: [
            { type: "movie", path: "/discover/movie?with_genres=16&sort_by=popularity.desc" },
            { type: "tv", path: "/discover/tv?with_genres=16&sort_by=popularity.desc" },
          ],
        };
      case "vnTheater":
      case "vnMovies":
      case "kDrama":
      case "cDrama": {
        const cfg = DISCOVER_ROWS[id];
        return cfg
          ? { key: id, title: t(`home.rows.${id}`), requests: [{ type: cfg.type, path: cfg.url }] }
          : null;
      }
      case "because": {
        const src = becauseSource;
        if (!src || !becauseTitle) return null;
        const type = src.media_type === "tv" ? "tv" : "movie";
        return {
          key: id,
          title: t("home.rows.because", { title: becauseTitle }),
          requests: [{ type, path: `/${type}/${src.id}/recommendations` }],
        };
      }
      default:
        return null;
    }
  };

  return (
    <div className="fade-in home-page">
      {/* ── Offline ── */}
      {offline && (
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            minHeight: "60vh",
            gap: 16,
            color: "var(--text2)",
          }}
        >
          <div style={{ color: "var(--text3)", lineHeight: 0 }}><WifiOffIcon size={44} /></div>
          <div style={{ fontSize: 20, fontWeight: 600, color: "var(--text)" }}>
            {t("home.offline.title")}
          </div>
          <div style={{ fontSize: 14, color: "var(--text3)" }}>
            {t("home.offline.text")}
          </div>
          <button
            className="btn btn-primary"
            style={{ marginTop: 8 }}
            onClick={onRetry}
          >
            {t("home.offline.retry")}
          </button>
        </div>
      )}

      {!offline && loading && (
        <div className="loader">
          <div className="spinner" />
        </div>
      )}

      {/* ── Cinematic Billboard Hero ── */}
      {!loading && hero && (
        <section
          className="nf-hero"
          aria-label={hero.title || hero.name}
          onMouseEnter={() => setHeroPaused(true)}
          onMouseLeave={() => setHeroPaused(false)}
          onFocus={() => setHeroPaused(true)}
          onBlur={() => setHeroPaused(false)}
        >
          <div
            key={`${hero.media_type || "movie"}_${hero.id}`}
            className="nf-hero-bg"
            style={{
              backgroundImage: `url(${imgUrl(hero.backdrop_path || hero.poster_path, "original")})`,
            }}
          />
          <div className="nf-hero-vignette" aria-hidden="true" />

          <div className="nf-hero-content">
            <h1 className="nf-hero-title">{hero.title || hero.name}</h1>

            <div className="nf-hero-meta">
              <span className="nf-hero-rank-badge">
                <span className="nf-hero-rank-num">#{heroIdx + 1}</span>
                <span>
                  {trendingMode === "vn"
                    ? t("home.heroRankVn")
                    : t("home.heroRankGlobal")}
                </span>
              </span>
              {hero.vote_average > 0 && (
                <span className="nf-hero-rating">
                  <StarIcon size={13} />
                  {hero.vote_average.toFixed(1)}
                </span>
              )}
              {(hero.release_date || hero.first_air_date) && (
                <span>{(hero.release_date || hero.first_air_date).slice(0, 4)}</span>
              )}
              {getRating(hero)?.cert && (
                <span className="nf-hero-cert">{getRating(hero).cert}</span>
              )}
              {heroGenres.length > 0 && (
                <span className="nf-hero-genres">
                  {heroGenres.join(" · ")}
                </span>
              )}
            </div>

            {hero.overview && (
              <p className="nf-hero-overview">{hero.overview}</p>
            )}

            <div className="nf-hero-actions">
              <button
                type="button"
                className="nf-btn-play"
                onClick={() => onSelect(hero)}
              >
                <PlayIcon />
                <span>{t("home.play")}</span>
              </button>
              <button
                type="button"
                className="nf-btn-info"
                onClick={() => onSelect(hero)}
              >
                <InfoCircleIcon size={20} />
                <span>{t("home.moreInfo")}</span>
              </button>
              <button
                type="button"
                className="nf-btn-random"
                onClick={handlePlaySomething}
              >
                <ShuffleIcon />
                <span>{t("home.playSomething")}</span>
              </button>
            </div>
          </div>

          {heroItems.length > 1 && (
            <div className="nf-hero-controls">
              <button
                type="button"
                className="nf-hero-nav"
                aria-label={t("trending.previous")}
                onClick={() =>
                  setHeroIdx(
                    (prev) => (prev - 1 + heroItems.length) % heroItems.length,
                  )
                }
              >
                <ChevronLeftIcon size={18} />
              </button>
              <div className="nf-hero-indicators" role="tablist">
                {heroItems.map((h, i) => (
                  <button
                    key={h.id}
                    type="button"
                    role="tab"
                    aria-selected={i === heroIdx}
                    aria-label={h.title || h.name}
                    className={`nf-hero-dot${i === heroIdx ? " nf-hero-dot--active" : ""}`}
                    onClick={() => setHeroIdx(i)}
                  />
                ))}
              </div>
              <button
                type="button"
                className="nf-hero-nav"
                aria-label={t("trending.next")}
                onClick={() =>
                  setHeroIdx((prev) => (prev + 1) % heroItems.length)
                }
              >
                <ChevronRightIcon size={18} />
              </button>
            </div>
          )}
        </section>
      )}

      {/* ── Rows in user-configured order ── */}
      <div className="nf-rows-stack">
      {rowOrder.map((id) => {
        if (!rowVisible[id]) return null;
        const rowSpec = specForRow(id);
        const titleClick =
          rowSpec && onOpenCategory ? () => onOpenCategory(rowSpec) : undefined;

        if (id === "continue") {
          if (inProgress.length === 0) return null;
          return (
            <TrendingCarousel
              key="continue"
              items={inProgress}
              title={t("home.rows.continue")}
              onSelect={onSelect}
              ratingsMap={enrichedRatingsMap}
              onTitleClick={titleClick}
              progressMap={progress}
            />
          );
        }

        // Render a section as a flat cards-grid (list view)
        const renderList = (key, title, titleHighlight, items) => {
          if (!items || items.length === 0) return null;
          return (
            <div key={key} className="section">
              <div className="section-title">
                {titleHighlight ? (
                  <>
                    {title}&nbsp;
                    <span style={{ color: "var(--red)" }}>
                      {titleHighlight}
                    </span>
                  </>
                ) : (
                  title
                )}
              </div>
              <div className="cards-grid">
                {items.map((item) => {
                  const type = item.media_type === "tv" ? "tv" : "movie";
                  const rk = `${type}_${item.id}`;
                  const rd = enrichedRatingsMap[rk] || {};
                  return (
                    <MediaCard
                      key={`${item.media_type}_${item.id}`}
                      item={item}
                      onClick={() => onSelect(item)}
                      progress={0}
                      watched={watched}
                      onMarkWatched={onMarkWatched}
                      onMarkUnwatched={onMarkUnwatched}
                      ageRating={rd.cert}
                      restricted={rd.restricted}
                    />
                  );
                })}
              </div>
            </div>
          );
        };

        if (id === "adult") {
          if (!adultMode) return null;
          return (
            <div key="adult" ref={adultRef} className="adult-section">
              {adultItems.length > 0 && (
                <TrendingCarousel
                  items={adultItems}
                  title={t("home.rows.adult")}
                  onSelect={onSelect}
                  ratingsMap={enrichedRatingsMap}
                  onTitleClick={titleClick}
                />
              )}
              {ADULT_SOURCES.map((s) => (
                <AdultSourceRow
                  key={s.source}
                  source={s.source}
                  label={s.label}
                  onOpenCategory={onOpenAdultCategory}
                  onPlay={openAdultPlay}
                />
              ))}
            </div>
          );
        }

        if (id === "cnAnimation") {
          if (cnAnimationItems.length === 0) return null;
          return (
            <TrendingCarousel
              key="cnAnimation"
              items={vis(cnAnimationItems)}
              title={t("home.rows.cnAnimation")}
              onSelect={onSelect}
              ratingsMap={enrichedRatingsMap}
              onTitleClick={titleClick}
            />
          );
        }

        if (id === "animation") {
          if (animationItems.length === 0) return null;
          return (
            <TrendingCarousel
              key="animation"
              items={vis(animationItems)}
              title={t("home.rows.animation")}
              onSelect={onSelect}
              ratingsMap={enrichedRatingsMap}
              onTitleClick={titleClick}
            />
          );
        }

        if (id === "because") {
          if (dedupedBecauseItems.length === 0) return null;
          const title = becauseTitle
            ? t("home.rows.because", { title: becauseTitle })
            : t("home.rows.becauseLabel");
          return (
            <TrendingCarousel
              key="because"
              items={vis(dedupedBecauseItems)}
              title={title}
              onSelect={onSelect}
              ratingsMap={enrichedRatingsMap}
              onTitleClick={titleClick}
            />
          );
        }

        if (id === "top10") {
          const items = activeTrending.slice(0, 10);
          if (items.length === 0) return null;
          return (
            <Top10Row
              key="top10"
              items={vis(items)}
              title={t("home.rows.top10")}
              onSelect={onSelect}
              onTitleClick={titleClick}
            />
          );
        }

        if (DISCOVER_ROWS[id]) {
          const items = discoverRows[id] || [];
          if (items.length === 0) return null;
          const title = t(`home.rows.${id}`);
          if (viewMode === "list") return renderList(id, title, null, items);
          return (
            <TrendingCarousel
              key={id}
              items={vis(items)}
              title={title}
              onSelect={onSelect}
              ratingsMap={enrichedRatingsMap}
              onTitleClick={titleClick}
            />
          );
        }

        if (id === "recommended") {
          if (dedupedRecommendedItems.length === 0) return null;
          if (viewMode === "list")
            return renderList(
              "recommended",
              t("home.rows.recommended"),
              null,
              dedupedRecommendedItems,
            );
          return (
            <TrendingCarousel
              key="recommended"
              items={vis(dedupedRecommendedItems)}
              title={t("home.rows.recommended")}
              onSelect={onSelect}
              ratingsMap={enrichedRatingsMap}
              onTitleClick={titleClick}
            />
          );
        }

        if (id === "trendingMovies") {
          if (trendingMovieItems.length === 0) return null;
          if (viewMode === "list")
            return renderList(
              "trendingMovies",
              t("home.rows.trendingMovies"),
              null,
              trendingMovieItems,
            );
          return (
            <TrendingCarousel
              key="trendingMovies"
              items={vis(trendingMovieItems)}
              title={t("home.rows.trendingMovies")}
              onSelect={onSelect}
              ratingsMap={enrichedRatingsMap}
              onTitleClick={titleClick}
              headerExtra={trendingSwitch}
            />
          );
        }

        if (id === "trendingTV") {
          if (trendingTVItems.length === 0) return null;
          if (viewMode === "list")
            return renderList(
              "trendingTV",
              t("home.rows.trendingTV"),
              null,
              trendingTVItems,
            );
          return (
            <TrendingCarousel
              key="trendingTV"
              items={vis(trendingTVItems)}
              title={t("home.rows.trendingTV")}
              onSelect={onSelect}
              ratingsMap={enrichedRatingsMap}
              onTitleClick={titleClick}
              headerExtra={trendingSwitch}
            />
          );
        }

        if (id === "topRated") {
          if (topRatedItems.length === 0) return null;
          if (viewMode === "list")
            return renderList("topRated", t("home.rows.topRated"), null, topRatedItems);
          return (
            <TrendingCarousel
              key="topRated"
              items={vis(topRatedItems)}
              title={t("home.rows.topRated")}
              onSelect={onSelect}
              ratingsMap={enrichedRatingsMap}
              onTitleClick={titleClick}
            />
          );
        }

        return null;
      })}
      </div>
    </div>
  );
}
