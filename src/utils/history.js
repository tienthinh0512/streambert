// Group watch-history entries by title (series) so episodes 1,2,3 collapse to a
// single row showing the most recently watched episode. Movies stay 1:1.
export function groupBySeries(list) {
  const map = new Map();
  for (const h of list || []) {
    if (!h) continue;
    const key = `${h.media_type || "movie"}_${h.id}`;
    const prev = map.get(key);
    if (!prev) {
      map.set(key, { ...h, _episodes: [h] });
    } else {
      const episodes = [...prev._episodes, h];
      if ((h.watchedAt || 0) > (prev.watchedAt || 0)) {
        map.set(key, { ...h, _episodes: episodes });
      } else {
        prev._episodes = episodes;
      }
    }
  }
  return [...map.values()].sort(
    (a, b) => (b.watchedAt || 0) - (a.watchedAt || 0),
  );
}
