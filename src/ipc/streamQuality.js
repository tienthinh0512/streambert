// ── Stream quality helpers (pure, no Electron) ───────────────────────────────
// Parse an HLS master playlist for its variants and rank candidate servers /
// sources "sharpest first". Kept free of I/O so it can be unit-tested.

// Parse `#EXT-X-STREAM-INF` entries. Returns [] for a media playlist (no
// variants). `fixUri` lets a caller de-obfuscate variant URIs (Phimbud).
function parseMasterPlaylist(text, baseUrl, fixUri = (u) => u) {
  const lines = String(text || "").split(/\r?\n/);
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].trim();
    if (!l.startsWith("#EXT-X-STREAM-INF:")) continue;
    const bw = Number((l.match(/(?:^|[,:])BANDWIDTH=(\d+)/) || [])[1]) || 0;
    const avg = Number((l.match(/AVERAGE-BANDWIDTH=(\d+)/) || [])[1]) || 0;
    const res = l.match(/RESOLUTION=(\d+)x(\d+)/);
    let uri = null;
    for (let j = i + 1; j < lines.length; j++) {
      const n = lines[j].trim();
      if (n && !n.startsWith("#")) {
        uri = n;
        break;
      }
    }
    if (!uri) continue;
    let abs = uri;
    try {
      abs = fixUri(new URL(uri, baseUrl).href);
    } catch {}
    out.push({
      bandwidth: avg || bw,
      width: res ? Number(res[1]) : 0,
      height: res ? Number(res[2]) : 0,
      uri: abs,
    });
  }
  return out;
}

// Sharpest variant: by height, then bandwidth (never by array order).
function topVariant(variants) {
  let best = null;
  for (const v of variants || []) {
    if (
      !best ||
      v.height > best.height ||
      (v.height === best.height && v.bandwidth > best.bandwidth)
    ) {
      best = v;
    }
  }
  return best;
}


// Parse a media playlist: [{ dur, uri, bytes }]. `bytes` is set for
// `#EXT-X-BYTERANGE:<len>[@<off>]` segments (Phimbud serves one big file split
// by byte ranges), null otherwise.
function parseMediaPlaylist(text, baseUrl, fixUri = (u) => u) {
  const lines = String(text || "").split(/\r?\n/);
  const out = [];
  let dur = 0;
  let bytes = null;
  for (const raw of lines) {
    const l = raw.trim();
    if (!l) continue;
    if (l.startsWith("#EXTINF:")) {
      dur = Number((l.match(/^#EXTINF:([\d.]+)/) || [])[1]) || 0;
    } else if (l.startsWith("#EXT-X-BYTERANGE:")) {
      bytes = Number((l.match(/^#EXT-X-BYTERANGE:(\d+)/) || [])[1]) || null;
    } else if (!l.startsWith("#")) {
      let uri = l;
      try {
        uri = fixUri(new URL(l, baseUrl).href);
      } catch {}
      if (dur > 0) out.push({ dur, uri, bytes });
      dur = 0;
      bytes = null;
    }
  }
  return out;
}

// Average video bitrate in Mbit/s from segments whose size is known
// (byte-range playlists); 0 when sizes are not in the playlist.
function avgBitrate(segments) {
  let bytes = 0;
  let dur = 0;
  for (const s of segments || []) {
    if (s.bytes > 0) {
      bytes += s.bytes;
      dur += s.dur;
    }
  }
  return dur > 0 ? (bytes * 8) / dur / 1e6 : 0;
}

// `n` segment indexes spread evenly across the movie (skips the very start,
// which is often a short logo / low-motion intro).
function sampleIndexes(len, n = 5) {
  if (len <= 0) return [];
  if (len <= n) return [...Array(len).keys()];
  const out = [];
  for (let i = 0; i < n; i++) out.push(Math.floor(((i + 0.5) * len) / n));
  return out;
}

// Measure a stream's real average video bitrate (Mbit/s) plus its advertised
// top variant. `fetchFn(url, { referer, range })` is injected (net.fetch in the
// app, a stub in tests) and must resolve to a Response-like object. Segment
// sizes come from the playlist (byte ranges) or, failing that, from a 1 KB
// ranged request per sampled segment (Content-Range total).
async function probeBitrate(url, referer, { fetchFn, fixUri = (u) => u, samples = 5 } = {}) {
  const getText = async (u) => {
    const res = await fetchFn(u, { referer });
    if (!res || !res.ok) return null;
    return res.text();
  };
  let text = await getText(url);
  if (!text || !/#EXTM3U/.test(text.slice(0, 64))) return null;
  let base = url;
  let meta = { height: 0, bandwidth: 0 };
  if (/#EXT-X-STREAM-INF/.test(text)) {
    const top = topVariant(parseMasterPlaylist(text, url, fixUri));
    if (!top) return null;
    meta = { height: top.height, bandwidth: top.bandwidth };
    base = top.uri;
    text = await getText(base);
    if (!text) return null;
  }
  const segs = parseMediaPlaylist(text, base, fixUri);
  if (!segs.length) return { ...meta, bitrate: 0 };
  let bitrate = avgBitrate(segs);
  if (!bitrate) {
    const picks = sampleIndexes(segs.length, samples).map((i) => segs[i]);
    const sized = await Promise.all(
      picks.map(async (s) => {
        try {
          const res = await fetchFn(s.uri, { referer, range: "bytes=0-1023" });
          // A 403/404 error page must not be counted as a segment size.
          if (!res || !res.ok) return null;
          const cr = (res.headers && res.headers.get("content-range")) || "";
          const total =
            Number((cr.match(/\/(\d+)$/) || [])[1]) ||
            Number(res.headers && res.headers.get("content-length")) ||
            0;
          try {
            await (res.body && res.body.cancel && res.body.cancel());
          } catch {}
          return total > 1024 ? { bytes: total, dur: s.dur } : null;
        } catch {
          return null;
        }
      }),
    );
    bitrate = avgBitrate(sized.filter(Boolean));
  }
  return { ...meta, bitrate: Math.round(bitrate * 100) / 100 };
}

// Visual quality signal: the measured average bitrate when known (a "1080p"
// label says nothing about blur/blocking), else the advertised bandwidth.
// Compared in ~20% buckets so noise does not reorder near-equal streams.
function qualityBucket(x) {
  const q = x.bitrate > 0 ? x.bitrate : (x.bandwidth || 0) / 1e6;
  return q > 0 ? Math.round(Math.log(q) / Math.log(1.2)) : null;
}

// Sort servers: higher bitrate first, then height, advertised bandwidth,
// measured download speed and finally the quickest start.
function rankServers(list) {
  return [...(list || [])].sort((a, b) => {
    const qa = qualityBucket(a);
    const qb = qualityBucket(b);
    if (qa !== qb) {
      // an unknown quality never outranks a known one
      if (qa === null) return 1;
      if (qb === null) return -1;
      return qb - qa;
    }
    const ha = a.height || 0;
    const hb = b.height || 0;
    if (ha !== hb) return hb - ha;
    const ba = a.bandwidth || 0;
    const bb = b.bandwidth || 0;
    if (ba !== bb) return bb - ba;
    const ma = a.mbps || 0;
    const mb = b.mbps || 0;
    if (ma !== mb) return mb - ma;
    return (a.ms ?? 1e9) - (b.ms ?? 1e9);
  });
}

// Rank whole sources (resolved candidates): real HLS streams before embeds
// (an embed cannot be measured or driven by the local player), then the same
// order as rankServers — sharpest, highest bitrate, fastest measured, quickest.
function rankCandidates(list) {
  const hls = rankServers((list || []).filter((c) => c.kind === "hls"));
  const rest = rankServers((list || []).filter((c) => c.kind !== "hls"));
  return [...hls, ...rest];
}

module.exports = {
  parseMasterPlaylist,
  parseMediaPlaylist,
  avgBitrate,
  sampleIndexes,
  probeBitrate,
  topVariant,
  rankServers,
  rankCandidates,
};
