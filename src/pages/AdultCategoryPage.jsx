import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

// Sub-sort tabs shown when the source reports native ordering support.
const MODES = [
  { id: "hot", key: "common.category.adultSort.hot" },
  { id: "new", key: "common.category.adultSort.new" },
  { id: "trending", key: "common.category.adultSort.trending" },
  { id: "views", key: "common.category.adultSort.views" },
];

function formatViews(n) {
  if (!Number.isFinite(n) || n <= 0) return "";
  if (n >= 1e9) return (n / 1e9).toFixed(n >= 1e10 ? 0 : 1).replace(/\.0$/, "") + "B";
  if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e7 ? 0 : 1).replace(/\.0$/, "") + "M";
  if (n >= 1e3) return (n / 1e3).toFixed(n >= 1e4 ? 0 : 1).replace(/\.0$/, "") + "K";
  return String(n);
}

// Native 18+ category browser. Data comes from the main-process
// `adultBrowse` IPC (API/scrape normalized); failures resolve to an empty
// result so this page never crashes. Nothing here touches watch history —
// cards open the in-app window directly.
export default function AdultCategoryPage({ source, title, onBack }) {
  const { t } = useTranslation();
  const [items, setItems] = useState([]);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const [error, setError] = useState(null);
  const [tags, setTags] = useState([]);
  const [activeTag, setActiveTag] = useState(null);
  const [sort, setSort] = useState("default");
  const [mode, setMode] = useState("default");
  const [sorts, setSorts] = useState([]);
  const [query, setQuery] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const sentinelRef = useRef(null);
  const activeTagRef = useRef(null);
  const modeRef = useRef("default");
  const queryRef = useRef("");
  const reqRef = useRef(0);

  useEffect(() => {
    activeTagRef.current = activeTag;
  }, [activeTag]);

  const load = useCallback(
    async (p, tag, modeParam, queryParam) => {
      if (!source) return;
      const gen = ++reqRef.current;
      setLoading(true);
      setError(null);
      try {
        const res = await window.electron?.adultBrowse?.({
          source,
          page: p,
          tag: tag ?? null,
          sort: modeParam || null,
          query: queryParam || null,
          enrich: true,
        });
        if (gen !== reqRef.current) return;
        const r = res || {};
        const arr = Array.isArray(r.items)
          ? r.items.filter((x) => x && x.id != null)
          : [];
        if (p === 1) {
          setItems(arr);
          setHasMore(Boolean(r.hasMore) && arr.length > 0);
        } else {
          setItems((prev) => {
            const seen = new Set(prev.map((x) => `${x.id}`));
            const fresh = arr.filter((x) => !seen.has(`${x.id}`));
            setHasMore(Boolean(r.hasMore) && fresh.length > 0);
            return [...prev, ...fresh];
          });
        }
        if (Array.isArray(r.tags)) setTags(r.tags);
        else if (!tag) setTags([]);
        if (Array.isArray(r.sorts)) setSorts(r.sorts);
      } catch (e) {
        if (gen !== reqRef.current) return;
        setError(String(e?.message || e));
        setHasMore(false);
      } finally {
        if (gen === reqRef.current) {
          setLoading(false);
          if (p === 1) setLoaded(true);
        }
      }
    },
    [source],
  );

  // Initial load / source change.
  useEffect(() => {
    setItems([]);
    setPage(1);
    setHasMore(true);
    setError(null);
    setLoaded(false);
    setTags([]);
    setActiveTag(null);
    setMode("default");
    setSorts([]);
    setQuery("");
    setSearchInput("");
    activeTagRef.current = null;
    modeRef.current = "default";
    queryRef.current = "";
    load(1, null, "default", "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source]);

  // Infinite scroll.
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el) return;
    const root = document.querySelector(".main") || null;
    const io = new IntersectionObserver(
      (entries) => {
        if (
          entries[0] &&
          entries[0].isIntersecting &&
          hasMore &&
          !loading &&
          items.length > 0
        ) {
          const n = page + 1;
          setPage(n);
          load(n, activeTagRef.current, modeRef.current, queryRef.current);
        }
      },
      { root, rootMargin: "700px 0px", threshold: 0 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [hasMore, loading, page, items.length, load]);

  const resetAndLoad = useCallback(
    (nextTag, nextMode, nextQuery) => {
      setItems([]);
      setPage(1);
      setHasMore(true);
      setError(null);
      load(1, nextTag, nextMode, nextQuery);
    },
    [load],
  );

  const selectTag = useCallback(
    (tag) => {
      const next = tag === activeTagRef.current ? null : tag;
      activeTagRef.current = next;
      setActiveTag(next);
      resetAndLoad(next, modeRef.current, queryRef.current);
    },
    [resetAndLoad],
  );

  const selectMode = useCallback(
    (next) => {
      const value = next === modeRef.current ? "default" : next;
      modeRef.current = value;
      setMode(value);
      resetAndLoad(activeTagRef.current, value, queryRef.current);
    },
    [resetAndLoad],
  );

  const submitSearch = useCallback(
    (e) => {
      e.preventDefault();
      const next = searchInput.trim();
      queryRef.current = next;
      setQuery(next);
      resetAndLoad(activeTagRef.current, modeRef.current, next);
    },
    [resetAndLoad, searchInput],
  );

  const clearSearch = useCallback(() => {
    setSearchInput("");
    queryRef.current = "";
    setQuery("");
    resetAndLoad(activeTagRef.current, modeRef.current, "");
  }, [resetAndLoad]);

  const openItem = useCallback(
    (it) => {
      if (!it) return;
      window.dispatchEvent(
        new CustomEvent("streambert:adult-detail", {
          detail: { item: it, source },
        }),
      );
    },
    [source],
  );

  const displayItems = useMemo(() => {
    const arr = [...items];
    if (sort === "title") {
      const ttl = (x) => String(x?.title || "").toLowerCase();
      arr.sort((a, b) => ttl(a).localeCompare(ttl(b), "vi"));
    }
    return arr;
  }, [items, sort]);

  return (
    <div className="fade-in">
      <div className="library-header">
        <button
          className="btn btn-ghost"
          onClick={onBack}
          style={{ marginBottom: 12 }}
        >
          ← {t("common.back")}
        </button>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 16,
            flexWrap: "wrap",
          }}
        >
          <div className="library-title">{title || ""}</div>
          <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <select
              value={sort}
              onChange={(e) => setSort(e.target.value)}
              aria-label={t("common.category.sort.default")}
              style={{
                background: "var(--surface2)",
                color: "var(--text)",
                border: "1px solid var(--border)",
                borderRadius: 8,
                padding: "6px 10px",
                fontSize: 13,
                cursor: "pointer",
              }}
            >
              <option value="default">
                {t("common.category.sort.default")}
              </option>
              <option value="title">{t("common.category.sort.title")}</option>
            </select>
          </label>
        </div>
      </div>

      <form className="adult-category-search" onSubmit={submitSearch}>
        <input
          type="search"
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
          placeholder={t("common.category.adultSearch.placeholder")}
          aria-label={t("common.category.adultSearch.placeholder")}
        />
        <button type="submit" className="btn btn-secondary">
          {t("common.category.adultSearch.submit")}
        </button>
        {query && (
          <button type="button" className="btn btn-ghost" onClick={clearSearch}>
            {t("common.category.adultSearch.clear")}
          </button>
        )}
      </form>

      {sorts.length > 0 && (
        <div className="adult-category-tags">
          <button
            type="button"
            className={`adult-category-tag${mode === "default" ? " active" : ""}`}
            onClick={() => selectMode("default")}
          >
            {t("common.category.sort.default")}
          </button>
          {MODES.filter((m) => sorts.includes(m.id)).map((m) => (
            <button
              key={m.id}
              type="button"
              className={`adult-category-tag${mode === m.id ? " active" : ""}`}
              onClick={() => selectMode(m.id)}
            >
              {t(m.key)}
            </button>
          ))}
        </div>
      )}

      {tags.length > 0 && (
        <div className="adult-category-tags">
          {tags.map((tag) => (
            <button
              key={tag}
              type="button"
              className={`adult-category-tag${activeTag === tag ? " active" : ""}`}
              onClick={() => selectTag(tag)}
            >
              {String(tag)
                .replace(/-\d+$/, "")
                .replace(/-/g, " ")
                .replace(/\b\w/g, (c) => c.toUpperCase())}
            </button>
          ))}
        </div>
      )}

      {error && (
        <div style={{ color: "var(--text2)", padding: "0 48px 16px" }}>
          {error}
        </div>
      )}

      <div className="adult-category-grid">
        {displayItems.map((it) => (
          <button
            key={it.id}
            type="button"
            className="adult-category-card"
            onClick={() => openItem(it)}
            title={it.title}
          >
            <div className="adult-category-thumb">
              {it.thumb ? (
                <img src={it.thumb} alt="" loading="lazy" />
              ) : (
                <span className="adult-category-noimg">18+</span>
              )}
              {it.sub && <span className="adult-category-sub">SUB</span>}
              {Number.isFinite(it.views) && it.views > 0 && (
                <span className="adult-category-views">
                  {formatViews(it.views)} {t("common.category.adultViews")}
                </span>
              )}
            </div>
            <span className="adult-category-title">{it.title}</span>
          </button>
        ))}
      </div>

      {loaded && !loading && !error && displayItems.length === 0 && (
        <div
          style={{
            textAlign: "center",
            color: "var(--text3)",
            fontSize: 13,
            padding: "24px 48px 40px",
          }}
        >
          {t("library.emptyTitle")}
        </div>
      )}

      {source === "javhd" && !hasMore && !query && (
        <div
          style={{
            display: "flex",
            justifyContent: "center",
            padding: "8px 0 32px",
          }}
        >
          <button
            className="btn btn-secondary"
            onClick={() =>
              window.dispatchEvent(
                new CustomEvent("streambert:adult-play", {
                  detail: { url: "https://javhd.com/en/", title: "JavHD" },
                }),
              )
            }
          >
            Mở JavHD để xem thêm ↗
          </button>
        </div>
      )}

      <div ref={sentinelRef} style={{ height: 1 }} />

      {loading && (
        <div className="loader" style={{ padding: "24px 0 40px" }}>
          <div className="spinner" />
        </div>
      )}

      {!hasMore && displayItems.length > 0 && (
        <div
          style={{
            textAlign: "center",
            color: "var(--text3)",
            fontSize: 13,
            paddingBottom: 40,
          }}
        >
          —
        </div>
      )}
    </div>
  );
}
