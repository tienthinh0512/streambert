import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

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
  const sentinelRef = useRef(null);
  const activeTagRef = useRef(null);
  const reqRef = useRef(0);

  useEffect(() => {
    activeTagRef.current = activeTag;
  }, [activeTag]);

  const load = useCallback(
    async (p, tag) => {
      if (!source) return;
      const gen = ++reqRef.current;
      setLoading(true);
      setError(null);
      try {
        const res = await window.electron?.adultBrowse?.({
          source,
          page: p,
          tag: tag ?? null,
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
    activeTagRef.current = null;
    load(1, null);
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
          load(n, activeTagRef.current);
        }
      },
      { root, rootMargin: "700px 0px", threshold: 0 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [hasMore, loading, page, items.length, load]);

  const selectTag = useCallback(
    (tag) => {
      const next = tag === activeTagRef.current ? null : tag;
      activeTagRef.current = next;
      setActiveTag(next);
      setItems([]);
      setPage(1);
      setHasMore(true);
      setError(null);
      load(1, next);
    },
    [load],
  );

  const openItem = useCallback(
    (it) => {
      if (!it || !it.playUrl) return;
      const label = it.title || title || "18+";
      try {
        if (window.electron?.openPipWindow) {
          window.electron.openPipWindow(it.playUrl, label, null);
        } else {
          window.electron?.openExternal?.(it.playUrl);
        }
      } catch {
        window.electron?.openExternal?.(it.playUrl);
      }
    },
    [title],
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

      {tags.length > 0 && (
        <div className="adult-category-tags">
          {tags.map((tag) => (
            <button
              key={tag}
              type="button"
              className={`adult-category-tag${activeTag === tag ? " active" : ""}`}
              onClick={() => selectTag(tag)}
            >
              {tag}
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
