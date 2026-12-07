// Download queue: FIFO with a concurrency cap, cancel + dedupe, and a status
// state machine. The job starter is injected so the queue is unit-testable and
// can be driven in the renderer by window.electron.
//
// Status transitions: queued -> downloading -> done | error | cancelled.

export const MAX_CONCURRENT = 2;

export function createDownloadQueue({
  start,
  maxConcurrent = MAX_CONCURRENT,
  onChange,
} = {}) {
  const cap = Math.max(1, Number(maxConcurrent) || MAX_CONCURRENT);
  const items = new Map();
  const order = [];
  const subscribers = new Set();
  let active = 0;
  let pumping = false;

  function notify() {
    const snap = list();
    if (typeof onChange === "function") {
      try {
        onChange(snap);
      } catch {}
    }
    for (const cb of subscribers) {
      try {
        cb(snap);
      } catch {}
    }
  }

  function list() {
    let position = 0;
    return order
      .map((id) => items.get(id))
      .filter(Boolean)
      .map((it) => {
        const copy = { ...it };
        if (copy.status === "queued") copy.position = ++position;
        delete copy._promise;
        return copy;
      });
  }

  function enqueue(rawItems) {
    const listIn = Array.isArray(rawItems) ? rawItems : [rawItems];
    let added = 0;
    for (const raw of listIn) {
      if (!raw || raw.id == null) continue;
      const id = String(raw.id);
      const existing = items.get(id);
      if (
        existing &&
        ["queued", "downloading", "done"].includes(existing.status)
      ) {
        continue;
      }
      items.set(id, { ...raw, id, status: "queued", error: undefined });
      if (!order.includes(id)) order.push(id);
      else {
        order.splice(order.indexOf(id), 1);
        order.push(id);
      }
      added++;
    }
    if (added) {
      notify();
      pump();
    }
    return added;
  }

  function run(item) {
    active++;
    item.status = "downloading";
    notify();
    let promise;
    try {
      promise = Promise.resolve(start(item));
    } catch (e) {
      promise = Promise.reject(e);
    }
    item._promise = promise
      .then(() => {
        if (item.status === "downloading") item.status = "done";
      })
      .catch((e) => {
        if (item.status === "downloading") {
          item.status = "error";
          item.error = String(e?.message || e || "error");
        }
      })
      .finally(() => {
        active = Math.max(0, active - 1);
        notify();
        pump();
      });
  }

  function pump() {
    if (pumping) return;
    pumping = true;
    try {
      while (active < cap) {
        const next = order
          .map((id) => items.get(id))
          .find((it) => it && it.status === "queued");
        if (!next) break;
        run(next);
      }
    } finally {
      pumping = false;
    }
  }

  function cancel(id) {
    const key = String(id);
    const item = items.get(key);
    if (!item) return false;
    if (item.status === "queued" || item.status === "downloading") {
      item.status = "cancelled"; // a running promise's result is ignored
      notify();
      pump();
      return true;
    }
    return false;
  }

  function cancelAll() {
    for (const id of order) {
      const item = items.get(id);
      if (item && (item.status === "queued" || item.status === "downloading")) {
        item.status = "cancelled";
      }
    }
    notify();
  }

  function remove(id) {
    const key = String(id);
    const item = items.get(key);
    if (!item) return false;
    if (item.status === "downloading") item.status = "cancelled";
    items.delete(key);
    const idx = order.indexOf(key);
    if (idx >= 0) order.splice(idx, 1);
    notify();
    pump();
    return true;
  }

  function subscribe(cb) {
    if (typeof cb !== "function") return () => {};
    subscribers.add(cb);
    return () => subscribers.delete(cb);
  }

  return { enqueue, cancel, cancelAll, remove, list, subscribe };
}
