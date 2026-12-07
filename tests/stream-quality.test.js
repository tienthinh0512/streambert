const test = require("node:test");
const assert = require("node:assert");
const {
  parseMasterPlaylist,
  topVariant,
  rankServers,
  rankCandidates,
  parseMediaPlaylist,
  avgBitrate,
  sampleIndexes,
  probeBitrate,
} = require("../src/ipc/streamQuality.js");

const MASTER = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360
low/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=6000000,AVERAGE-BANDWIDTH=5200000,RESOLUTION=1920x1080
hi/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720
mid/index.m3u8
`;

test("parseMasterPlaylist reads variants and resolves URIs", () => {
  const v = parseMasterPlaylist(MASTER, "https://h/a/master.m3u8");
  assert.equal(v.length, 3);
  assert.equal(v[1].height, 1080);
  assert.equal(v[1].bandwidth, 5200000); // AVERAGE-BANDWIDTH wins
  assert.equal(v[1].uri, "https://h/a/hi/index.m3u8");
});

test("parseMasterPlaylist returns [] for a media playlist", () => {
  assert.deepEqual(
    parseMasterPlaylist("#EXTM3U\n#EXTINF:6,\nseg0.ts\n", "https://h/x.m3u8"),
    [],
  );
});

test("topVariant picks by height, not array order", () => {
  const v = parseMasterPlaylist(MASTER, "https://h/m.m3u8");
  assert.equal(topVariant(v).height, 1080);
  assert.equal(topVariant([]), null);
});

test("rankServers: known quality first, then sharpest, then fastest start", () => {
  const out = rankServers([
    { id: "a", height: 720, ms: 100 },
    { id: "b", height: 1080, ms: 900 },
    { id: "c", height: 1080, ms: 200 },
    { id: "d", height: 0, bandwidth: 4_000_000, ms: 50 },
    { id: "e", height: 0, ms: 10 },
  ]);
  assert.deepEqual(
    out.map((s) => s.id),
    // d has an advertised bandwidth (known quality) so it leads the unknowns
    ["d", "c", "b", "a", "e"],
  );
});

test("rankCandidates: HLS before embeds, sharpest then fastest", () => {
  const out = rankCandidates([
    { source: "daophim", kind: "embed", height: 0, ms: 100 },
    { source: "nguonc", kind: "hls", height: 720, ms: 400 },
    { source: "phimbud", kind: "hls", height: 0, mbps: 2.5, ms: 9000 },
    { source: "auraflix", kind: "hls", height: 1080, ms: 3000 },
    { source: "vietsub", kind: "hls", height: 1080, mbps: 8, ms: 5000 },
  ]);
  assert.deepEqual(
    out.map((c) => c.source),
    ["vietsub", "auraflix", "nguonc", "phimbud", "daophim"],
  );
});

const BYTERANGE = `#EXTM3U
#EXT-X-VERSION:4
#EXT-X-KEY:METHOD=AES-128,URI="k.key",IV=0x00
#EXTINF:4.000000,
#EXT-X-BYTERANGE:925344@0
https://cdn/f.bin
#EXTINF:4.000000,
#EXT-X-BYTERANGE:2074656@925344
https://cdn/f.bin
`;

test("parseMediaPlaylist + avgBitrate read byte-range sizes", () => {
  const segs = parseMediaPlaylist(BYTERANGE, "https://cdn/m.m3u8");
  assert.equal(segs.length, 2);
  assert.equal(segs[0].bytes, 925344);
  assert.equal(segs[1].bytes, 2074656);
  // (925344 + 2074656) * 8 / 8s = 3.0 Mbit/s
  assert.equal(avgBitrate(segs), 3);
});

test("avgBitrate is 0 when the playlist has no sizes", () => {
  const segs = parseMediaPlaylist("#EXTM3U\n#EXTINF:4,\na.ts\n", "https://h/x.m3u8");
  assert.equal(avgBitrate(segs), 0);
});

test("sampleIndexes spreads evenly and handles short lists", () => {
  assert.deepEqual(sampleIndexes(0), []);
  assert.deepEqual(sampleIndexes(3), [0, 1, 2]);
  assert.deepEqual(sampleIndexes(100, 5), [10, 30, 50, 70, 90]);
});

test("probeBitrate: byte-range playlist needs no segment requests", async () => {
  const calls = [];
  const fetchFn = async (u) => {
    calls.push(u);
    return { ok: true, text: async () => BYTERANGE };
  };
  const r = await probeBitrate("https://cdn/m.m3u8", "https://r/", { fetchFn });
  assert.equal(r.bitrate, 3);
  assert.equal(calls.length, 1);
});

test("probeBitrate: samples Content-Range totals when sizes are not listed", async () => {
  const MASTER_ONE = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=3500000,RESOLUTION=1920x1080\nv.m3u8\n";
  const MEDIA = "#EXTM3U\n" + Array.from({ length: 20 }, (_, i) => `#EXTINF:4,\ns${i}.ts\n`).join("");
  const fetchFn = async (u, opts) => {
    if (u.endsWith("master.m3u8")) return { ok: true, text: async () => MASTER_ONE };
    if (u.endsWith("v.m3u8")) return { ok: true, text: async () => MEDIA };
    // every segment is 2_000_000 bytes -> 4 Mbit/s over 4 s
    return {
      ok: true,
      headers: { get: (h) => (h === "content-range" ? "bytes 0-1023/2000000" : null) },
      body: { cancel: async () => {} },
    };
  };
  const r = await probeBitrate("https://cdn/master.m3u8", "https://r/", { fetchFn });
  assert.equal(r.height, 1080);
  assert.equal(r.bandwidth, 3500000);
  assert.equal(r.bitrate, 4);
});

test("rankCandidates: measured bitrate beats an advertised 1080p label", () => {
  const out = rankCandidates([
    { source: "vietsub", kind: "hls", height: 1080, bandwidth: 3_500_000, bitrate: 2.7, ms: 2000 },
    { source: "phimbud", kind: "hls", height: 0, bitrate: 4.45, ms: 12000 },
  ]);
  assert.deepEqual(out.map((c) => c.source), ["phimbud", "vietsub"]);
});

test("rankServers: a mirror with unknown bitrate never outranks a known one", () => {
  const out = rankServers([
    { id: "1", height: 0, bitrate: 0, mbps: 9, ms: 10 }, // fastest but unknown
    { id: "3", height: 0, bitrate: 4.45, mbps: 3.2, ms: 4700 },
    { id: "2", height: 0, bitrate: 4.45, mbps: 2.8, ms: 4737 },
  ]);
  assert.deepEqual(out.map((s) => s.id), ["3", "2", "1"]);
});

test("probeBitrate ignores error responses when sampling segment sizes", async () => {
  const MEDIA = "#EXTM3U\n" + Array.from({ length: 10 }, (_, i) => `#EXTINF:4,\ns${i}.ts\n`).join("");
  const fetchFn = async (u) => {
    if (u.endsWith("m.m3u8")) return { ok: true, text: async () => MEDIA };
    // every segment request fails with a big HTML error body
    return {
      ok: false,
      status: 403,
      headers: { get: (h) => (h === "content-length" ? "5000" : null) },
      body: { cancel: async () => {} },
    };
  };
  const r = await probeBitrate("https://cdn/m.m3u8", "https://r/", { fetchFn });
  assert.equal(r.bitrate, 0);
});
