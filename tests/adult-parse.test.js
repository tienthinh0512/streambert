const test = require("node:test");
const assert = require("node:assert");
const { _internal } = require("../src/ipc/adult.js");

test("normalizePornhub maps videos to items with embed", () => {
  const out = _internal.normalizePornhub({ videos: [{ video_id: "abc123", title: "T", default_thumb: "http://t/x.jpg" }] });
  assert.deepStrictEqual(out[0], { id: "abc123", title: "T", thumb: "http://t/x.jpg", playUrl: "https://www.pornhub.com/embed/abc123", views: null });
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

test("parseJavhdTemplate extracts catalog items from thumb-component markup", () => {
  const tpl = `<thumb-component
      type-thumb="video"
      video-id="88992"
      link-content="https://javhd.com/en/id/88992/some-slug"
      url-thumb="https://c4.cdnjhd.com/content-01/thumbs/x.jpg"
      title="Some Title"
    ></thumb-component>
    <thumb-component video-id="88992" link-content="https://javhd.com/en/id/88992/some-slug" title="dup"></thumb-component>`;
  const out = _internal.parseJavhdTemplate(tpl);
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].id, "88992");
  assert.strictEqual(out[0].thumb, "https://c4.cdnjhd.com/content-01/thumbs/x.jpg");
  assert.strictEqual(out[0].playUrl, "https://javhd.com/en/id/88992/some-slug");
  assert.strictEqual(out[0].title, "Some Title");
});

test("parseViet69Ajax extracts items from app-bridge grid fragment", () => {
  const frag = `<a class="clip-link" data-id="31845" data-preview-id="e4b1" title="Tieu de" href="https://viet69.be/bai-viet/slug-here/"><span class="clip"><img src="https://img2.vscd.net/thumbnails/e4b1.jpg?t=1" alt="Alt" /></span></a>`;
  const out = _internal.parseViet69Ajax(frag);
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].id, "31845");
  assert.strictEqual(out[0].thumb, "https://img2.vscd.net/thumbnails/e4b1.jpg?t=1");
  assert.strictEqual(out[0].playUrl, "https://viet69.be/bai-viet/slug-here/");
  assert.strictEqual(out[0].title, "Tieu de");
});

test("modeOrder maps UI modes to per-source ordering", () => {
  assert.strictEqual(_internal.modeOrder("pornhub", "new"), "newest");
  assert.strictEqual(_internal.modeOrder("pornhub", "views"), "mostviewed");
  assert.strictEqual(_internal.modeOrder("eporner", "trending"), "top-monthly");
  assert.strictEqual(_internal.modeOrder("eporner", "views"), "most-popular");
  assert.strictEqual(_internal.modeOrder("pornhub", "default"), null);
  assert.strictEqual(_internal.modeOrder("xvidvn", "hot"), null);
});

test("SORTS advertises native-ordering sources", () => {
  assert.ok(_internal.SORTS.pornhub.includes("hot"));
  assert.ok(_internal.SORTS.xvidvn.includes("views"));
  assert.ok(_internal.SORTS.viet69.includes("new"));
});

test("normalizers and parsers extract view counts", () => {
  const ph = _internal.normalizePornhub({ videos: [{ video_id: "v1", title: "T", default_thumb: "http://t/x.jpg", views: 51372 }] });
  assert.strictEqual(ph[0].views, 51372);
  const ep = _internal.normalizeEporner({ videos: [{ id: "e1", title: "T", default_thumb: "http://e/y.jpg", views: 1200000 }] });
  assert.strictEqual(ep[0].views, 1200000);
  const jh = _internal.parseJavhdTemplate(`<thumb-component video-id="9" link-content="https://javhd.com/en/id/9/x" url-thumb="http://j/t.jpg" title="J" views="2"></thumb-component>`);
  assert.strictEqual(jh[0].views, 2);
});

test("xvidvn parser reads the Lượt xem count", () => {
  const html = `<div class="frame-block thumb-block"><a href="/video.abc123/slug"><img data-src="http://x/t.jpg" alt="T"></a><div class="thumb-under"><p class="metadata"><span> - </span> 220k <span>Lượt xem</span></p></div></div>`;
  const out = _internal.parseXvidVN(html);
  assert.strictEqual(out[0].views, 220000);
});

test("viet69 parsers read the view count", () => {
  const aaHtml = `<a class="clip-link" data-id="1" title="T" href="https://viet69.be/x/"><img src="https://img.viedn.net/uploads/1.jpg"></a><p class="stats"><span class="views"><i class="count">9.07M</i><span class="suffix">Views</span></span></p>`;
  assert.strictEqual(_internal.parseViet69Ajax(aaHtml)[0].views, 9070000);
  const html = `<a href="/bai-viet/x/"><img src="https://img.viedn.net/uploads/2.jpg" alt="T"></a><p class="stats"><span class="views"><i class="count">51,372</i><span class="suffix">Views</span></span></p>`;
  assert.strictEqual(_internal.parseViet69(html)[0].views, 51372);
});
