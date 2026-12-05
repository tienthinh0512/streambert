import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import MediaCard from "../components/MediaCard";
import { tmdbFetch } from "../utils/api";

export default function CategoryPage({ spec, apiKey, onSelect, onBack }) {
  const { t } = useTranslation();
  const [items, setItems] = useState([]);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const [error, setError] = useState(null);
  const [sort, setSort] = useState("default");
  const sentinelRef = useRef(null);

  const load = useCallback(
    async (p) => {
      if (!apiKey || !spec) return;
      setLoading(true);
      setError(null);
      try {
        const reqs = Array.isArray(spec.requests) ? spec.requests : [];
        const arrays = await Promise.all(
          reqs.map((r) => {
            const sep = r.path.includes("?") ? "&" : "?";
            return tmdbFetch(`${r.path}${sep}page=${p}`, apiKey)
              .then((d) =>
                (d.results || []).map((i) => ({ ...i, media_type: r.type })),
              )
              .catch(() => []);
          }),
        );
        const seen = new Set();
        const uniq = arrays.flat().filter((x) => {
          if (!x || x.id == null) return false;
          const k = `${x.media_type}_${x.id}`;
          if (seen.has(k)) return false;
          seen.add(k);
          return true;
        });
        setItems((prev) => (p === 1 ? uniq : [...prev, ...uniq]));
        setHasMore(uniq.length > 0 && p < 20);
      } catch (e) {
        setError(String(e?.message || e));
      } finally {
        setLoading(false);
      }
    },
    [apiKey, spec],
  );

  useEffect(() => {
    setItems([]);
    setPage(1);
    setHasMore(true);
    load(1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spec && spec.key]);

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
          load(n);
        }
      },
      { root, rootMargin: "700px 0px", threshold: 0 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [hasMore, loading, page, items.length, load]);

  const displayItems = useMemo(() => {
    const arr = [...items];
    if (sort === "rating") {
      arr.sort((a, b) => (b.vote_average || 0) - (a.vote_average || 0));
    } else if (sort === "year") {
      const y = (x) =>
        Number((x.release_date || x.first_air_date || "").slice(0, 4)) || 0;
      arr.sort((a, b) => y(b) - y(a));
    } else if (sort === "title") {
      const ttl = (x) => String(x.title || x.name || "").toLowerCase();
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
          <div className="library-title">{spec?.title || ""}</div>
          <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span style={{ fontSize: 12, color: "var(--text3)" }}>
              {t("library.sortOrder")}
            </span>
            <select
              value={sort}
              onChange={(e) => setSort(e.target.value)}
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
              <option value="rating">
                {t("common.category.sort.rating")}
              </option>
              <option value="year">{t("common.category.sort.year")}</option>
              <option value="title">{t("common.category.sort.title")}</option>
            </select>
          </label>
        </div>
      </div>

      {error && (
        <div style={{ color: "var(--text2)", padding: "0 48px 16px" }}>
          {error}
        </div>
      )}

      <div className="cards-grid" style={{ padding: "0 48px 24px" }}>
        {displayItems.map((item) => (
          <MediaCard
            key={`${item.media_type}_${item.id}`}
            item={item}
            onClick={() => onSelect(item)}
          />
        ))}
      </div>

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
