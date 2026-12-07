// Renderer-only cloud sync client glue. Reads tokens from the OS-encrypted
// store when running in Electron and falls back to localStorage elsewhere
// (documented security trade-off for the web/dev build).
//
// Tokens are never logged and never placed in a URL query string.

import { storage, secureStorage, isElectron } from "./storage";
import { pushTraktKeys, refreshTraktToken } from "./cloudSync.mjs";

export const TRAKT_SCROBBLE_KEY = "traktScrobble";

export async function getSecret(key) {
  try {
    if (isElectron) return await secureStorage.get(key);
    return storage.get(key);
  } catch {
    return null;
  }
}

export async function setSecret(key, value) {
  try {
    if (isElectron) await secureStorage.set(key, value ?? "");
    else storage.set(key, value ?? null);
  } catch {}
}

// Progress keys are "movie_<id>" / "tv_<id>_sXeY"; Trakt history uses the
// title-level "movie_<id>" / "tv_<id>".
export function progressKeyToTraktKey(key) {
  if (typeof key !== "string") return null;
  const movie = /^movie_(\d+)$/.exec(key);
  if (movie) return `movie_${movie[1]}`;
  const tv = /^tv_(\d+)(?:_s\d+e\d+)?$/.exec(key);
  if (tv) return `tv_${tv[1]}`;
  return null;
}

/**
 * Push a single watched progress key to Trakt when the user opted in. Fail
 * soft — a failed scrobble must never affect local playback state.
 */
export async function autoScrobbleWatched(progressKey) {
  try {
    if (storage.get(TRAKT_SCROBBLE_KEY) !== true) return;
    const key = progressKeyToTraktKey(progressKey);
    if (!key) return;
    let token = await getSecret("traktAccessToken");
    const clientId = await getSecret("traktClientId");
    if (!token || !clientId) return;
    const clientSecret = await getSecret("traktClientSecret");
    const refreshToken = await getSecret("traktRefreshToken");
    const expiresAt = await getSecret("traktExpiresAt");

    const refresh = async () => {
      const r = await refreshTraktToken({
        refreshToken,
        clientId,
        clientSecret,
      });
      if (!r?.access_token) throw new Error("Trakt refresh failed");
      await setSecret("traktAccessToken", r.access_token);
      if (r.refresh_token) await setSecret("traktRefreshToken", r.refresh_token);
      if (r.expires_in) {
        await setSecret(
          "traktExpiresAt",
          String(Date.now() + Number(r.expires_in) * 1000),
        );
      }
      return r.access_token;
    };

    // Proactively refresh an expired token (manual tokens have no expiry).
    if (refreshToken && expiresAt && Date.now() >= Number(expiresAt) - 60000) {
      try {
        token = await refresh();
      } catch {}
    }

    let res = await pushTraktKeys({ token, clientId, keys: [key] });
    if ((res.errors || []).some((e) => /\b401\b/.test(e)) && refreshToken) {
      try {
        token = await refresh();
        await pushTraktKeys({ token, clientId, keys: [key] });
      } catch {}
    }
  } catch {}
}
