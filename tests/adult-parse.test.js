const test = require("node:test");
const assert = require("node:assert");
const { _internal } = require("../src/ipc/adult.js");

test("normalizePornhub maps videos to items with embed", () => {
  const out = _internal.normalizePornhub({ videos: [{ video_id: "abc123", title: "T", default_thumb: "http://t/x.jpg" }] });
  assert.deepStrictEqual(out[0], { id: "abc123", title: "T", thumb: "http://t/x.jpg", playUrl: "https://www.pornhub.com/embed/abc123" });
});

test("normalizeEporner maps videos", () => {
  const out = _internal.normalizeEporner({ videos: [{ id: "MLz", title: "E", default_thumb: { src: "http://e/y.jpg" } }] });
  assert.strictEqual(out[0].playUrl, "https://www.eporner.com/embed/MLz");
  assert.strictEqual(out[0].thumb, "http://e/y.jpg");
});

test("parseXvidVN extracts id/thumb/title", () => {
  const html = `<a href="/video.ommvflh0248/slug" title="Tieu de"><img data-src="http://x/t.jpg" alt="Alt"></a>`;
  const out = _internal.parseXvidVN(html);
  assert.strictEqual(out[0].id, "ommvflh0248");
  assert.strictEqual(out[0].thumb, "http://x/t.jpg");
  assert.strictEqual(out[0].playUrl, "https://xvideovn.com/embedframe/ommvflh0248");
});

test("parseViet69 uses viedn thumbnails + absolute href", () => {
  const html = `<a href="/em-gai-xinh/"><img src="https://img.viedn.net/uploads/2026/12/em-gai-xinh.jpg?width=500"></a>`;
  const out = _internal.parseViet69(html);
  assert.strictEqual(out[0].thumb, "https://img.viedn.net/uploads/2026/12/em-gai-xinh.jpg?width=500");
  assert.strictEqual(out[0].playUrl, "https://viet69.be/em-gai-xinh/");
});

test("parsers tolerate junk without throwing", () => {
  assert.deepStrictEqual(_internal.normalizePornhub(null), []);
  assert.deepStrictEqual(_internal.parseXvidVN(""), []);
  assert.deepStrictEqual(_internal.parseViet69("<div></div>"), []);
});

test("parsers dedupe by id", () => {
  const out = _internal.normalizePornhub({
    videos: [
      { video_id: "dup", title: "A", default_thumb: "http://t/a.jpg" },
      { video_id: "dup", title: "B", default_thumb: "http://t/b.jpg" },
    ],
  });
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].id, "dup");
});

test("parsers skip entries without a thumb", () => {
  const out = _internal.normalizePornhub({
    videos: [
      { video_id: "nothumb", title: "N" },
      { video_id: "ok", title: "O", default_thumb: "http://t/o.jpg" },
    ],
  });
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].id, "ok");
});
