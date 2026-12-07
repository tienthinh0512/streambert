import test from "node:test";
import assert from "node:assert";
import { createDownloadQueue } from "../src/utils/downloadQueue.mjs";
import { flush } from "./_memstore.mjs";

function harness() {
  const calls = [];
  const pending = new Map();
  const start = (item) =>
    new Promise((resolve, reject) => {
      calls.push(item.id);
      pending.set(item.id, { resolve, reject });
    });
  const queue = createDownloadQueue({ start, maxConcurrent: 2 });
  return { queue, calls, pending };
}

test("caps concurrency and respects FIFO order", () => {
  const { queue, calls } = harness();
  queue.enqueue([{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }]);
  assert.deepStrictEqual(calls, ["a", "b"]);
  const list = queue.list();
  const byId = Object.fromEntries(list.map((x) => [x.id, x]));
  assert.strictEqual(byId.a.status, "downloading");
  assert.strictEqual(byId.b.status, "downloading");
  assert.strictEqual(byId.c.status, "queued");
  assert.strictEqual(byId.c.position, 1);
  assert.strictEqual(byId.d.position, 2);
});

test("starting a finished job promotes the next queued one", async () => {
  const { queue, calls, pending } = harness();
  queue.enqueue([{ id: "a" }, { id: "b" }, { id: "c" }]);
  pending.get("a").resolve();
  await flush();
  assert.deepStrictEqual(calls, ["a", "b", "c"]);
  const byId = Object.fromEntries(queue.list().map((x) => [x.id, x]));
  assert.strictEqual(byId.a.status, "done");
  assert.strictEqual(byId.c.status, "downloading");
});

test("dedupes by download id", () => {
  const { queue } = harness();
  assert.strictEqual(queue.enqueue([{ id: "x" }, { id: "x" }]), 1);
  assert.strictEqual(queue.enqueue([{ id: "x" }]), 0);
});

test("cancel one and cancel all", () => {
  const { queue } = harness();
  queue.enqueue([{ id: "a" }, { id: "b" }, { id: "c" }]);
  assert.strictEqual(queue.cancel("c"), true); // queued
  assert.strictEqual(queue.cancel("a"), true); // downloading
  let byId = Object.fromEntries(queue.list().map((x) => [x.id, x]));
  assert.strictEqual(byId.c.status, "cancelled");
  assert.strictEqual(byId.a.status, "cancelled");
  queue.cancelAll();
  byId = Object.fromEntries(queue.list().map((x) => [x.id, x]));
  assert.strictEqual(byId.b.status, "cancelled");
});

test("error transitions on start rejection", async () => {
  const { queue, pending } = harness();
  queue.enqueue([{ id: "bad" }]);
  pending.get("bad").reject(new Error("boom"));
  await flush();
  const item = queue.list().find((x) => x.id === "bad");
  assert.strictEqual(item.status, "error");
  assert.match(item.error, /boom/);
});

test("subscribe receives snapshots", () => {
  const { queue } = harness();
  const seen = [];
  const off = queue.subscribe((snap) => seen.push(snap.length));
  queue.enqueue([{ id: "a" }]);
  off();
  assert.ok(seen.length > 0);
});
