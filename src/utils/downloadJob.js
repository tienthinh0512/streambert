// Builds a self-contained download job for the queue (batch / smart downloads).
// The job's `run()` resolves the episode stream, starts the real download via
// the main process, and returns the download entry the app tracks. Browser /
// Electron only — the pure queue itself lives in downloadQueue.mjs.

import {
  storage,
  secureStorage,
  STORAGE_KEYS,
  isElectron,
} from "./storage";

let _seq = 0;

export function buildDownloadJob({
  tmdbId,
  mediaType = "tv",
  title,
  season,
  episode,
  name,
  posterPath,
  source,
  includeSubtitles = false,
}) {
  // Deterministic id per title/episode so downloadQueue deduplicates repeats.
  const id =
    tmdbId != null
      ? `q_${mediaType}_${tmdbId}_s${season ?? 0}e${episode ?? 0}`
      : `q_${Date.now()}_${(_seq += 1)}`;
  const label = name || `${title} S${season}E${episode}`;

  const run = async () => {
    if (!isElectron || !window.electron?.runDownload) {
      throw new Error("electron-unavailable");
    }
    const downloadPath = storage.get("downloadPath");
    if (!downloadPath) throw new Error("no-download-path");
    const folder = storage.get("downloaderFolder");
    const downloader = await window.electron.checkDownloader(folder);
    if (!downloader?.token) throw new Error("downloader-unavailable");

    const resolved = await window.electron.resolveHiAnime({
      source: source || storage.get("playerSource"),
      title,
      tmdbId,
      seasonNumber: season || 1,
      episodeNumber: episode || 1,
      translationType: "sub",
    });
    if (!resolved?.ok || !resolved.url) {
      throw new Error(resolved?.error || "resolve-failed");
    }

    const subtitles = [];
    if (includeSubtitles) {
      try {
        const [subdl, wyzie] = await Promise.all([
          secureStorage.get(STORAGE_KEYS.SUBDL_API_KEY),
          secureStorage.get(STORAGE_KEYS.WYZIE_API_KEY),
        ]);
        if (subdl || wyzie) {
          const res = await window.electron.searchSubtitles({
            tmdbId,
            mediaType,
            season,
            episode,
            languages: storage.get(STORAGE_KEYS.SUBTITLE_LANG) || "vi",
            subdlApiKey: subdl || "",
            wyzieApiKey: wyzie || "",
          });
          const first = res?.ok ? res.results?.[0] : null;
          if (first?.direct_url) {
            subtitles.push({
              url: first.direct_url,
              lang: first.language,
              name: first.release,
            });
          }
        }
      } catch {}
    }

    const result = await window.electron.runDownload({
      token: downloader.token,
      m3u8Url: resolved.url,
      subtitles,
      name: label,
      downloadPath,
      mediaId: tmdbId,
      mediaType,
      season,
      episode,
      posterPath: posterPath || null,
      tmdbId,
    });
    if (!result?.ok) throw new Error(result?.error || "download-failed");

    return {
      id: result.id,
      name: label,
      m3u8Url: resolved.url,
      downloadPath,
      filePath: null,
      status: "downloading",
      progress: 0,
      speed: "",
      size: "",
      totalFragments: 0,
      completedFragments: 0,
      lastMessage: "Starting…",
      startedAt: Date.now(),
      completedAt: null,
      mediaId: tmdbId,
      mediaType,
      season,
      episode,
      posterPath: posterPath || null,
      tmdbId,
      subtitles,
      subtitlePaths: [],
    };
  };

  return {
    id,
    name: label,
    mediaType,
    season,
    episode,
    posterPath: posterPath || null,
    tmdbId,
    status: "queued",
    run,
  };
}
