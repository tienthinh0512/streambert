// Minimal in-memory storage adapter for unit tests (no browser needed).
export function createMemStore(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    get(key) {
      return map.has(key) ? JSON.parse(JSON.stringify(map.get(key))) : null;
    },
    set(key, value) {
      map.set(key, JSON.parse(JSON.stringify(value)));
    },
    remove(key) {
      map.delete(key);
    },
    keys() {
      return [...map.keys()];
    },
    removeByPrefix(prefix) {
      for (const k of [...map.keys()]) {
        if (k.startsWith(prefix)) map.delete(k);
      }
    },
    _dump() {
      return Object.fromEntries(map);
    },
  };
}

export const flush = () => new Promise((r) => setTimeout(r, 0));
