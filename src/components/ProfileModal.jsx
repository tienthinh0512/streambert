import { useState, useEffect, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { CloseIcon } from "./Icons";
import {
  listProfiles,
  createProfile,
  updateProfile,
  deleteProfile,
  setActiveProfile,
  getActiveProfile,
  getActiveProfileId,
  verifyPin,
  profileIsLocked,
  PROFILE_COLORS,
  PROFILE_AVATARS,
} from "../utils/profiles.mjs";

const AVATAR_GLYPH = {
  default: "👤",
  fox: "🦊",
  panda: "🐼",
  robot: "🤖",
  ghost: "👻",
  cat: "🐱",
  alien: "👽",
  star: "⭐",
};

function emptyDraft() {
  return {
    id: null,
    name: "",
    color: PROFILE_COLORS[1],
    avatar: "fox",
    isKids: false,
    pin: "",
    hasPin: false,
    clearPin: false,
  };
}

const overlayStyle = {
  position: "fixed",
  inset: 0,
  zIndex: 100000,
  background: "rgba(0,0,0,0.85)",
  backdropFilter: "blur(6px)",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  padding: 24,
};

const surfaceStyle = {
  background: "var(--surface)",
  border: "1px solid var(--border)",
  borderRadius: 16,
  width: 560,
  maxWidth: "95vw",
  maxHeight: "88vh",
  overflow: "auto",
  padding: 28,
  boxShadow: "0 24px 64px rgba(0,0,0,0.6)",
};

const inputStyle = {
  width: "100%",
  boxSizing: "border-box",
  background: "var(--surface2)",
  border: "1px solid var(--border)",
  borderRadius: 8,
  padding: "10px 12px",
  color: "var(--text)",
  fontFamily: "var(--font-body)",
  fontSize: 14,
};

export default function ProfileModal({
  requireGate = false,
  gateInitial = false,
  onClose,
  onActiveChange,
}) {
  const { t } = useTranslation();
  const [profiles, setProfiles] = useState([]);
  const [activeId, setActiveId] = useState(null);
  const [mode, setMode] = useState(gateInitial ? "gate" : "grid");
  const [draft, setDraft] = useState(emptyDraft);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [pinFor, setPinFor] = useState(null);
  const [pinIntent, setPinIntent] = useState("switch"); // "switch" | "edit"
  const [pinInput, setPinInput] = useState("");
  const [pinError, setPinError] = useState(null);

  const activeProfileObj = profiles.find((p) => p.id === activeId) || null;
  const kidsManageLocked =
    !!activeProfileObj?.isKids && profiles.some((p) => !p.isKids);

  const refresh = useCallback(() => {
    setProfiles(listProfiles());
    setActiveId(getActiveProfileId());
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const activate = useCallback(
    (profile) => {
      setActiveProfile(profile.id);
      setActiveId(profile.id);
      onActiveChange?.(profile);
      setMode("grid");
      if (!requireGate) onClose?.();
    },
    [onActiveChange, onClose, requireGate],
  );

  const selectProfile = useCallback(
    (profile) => {
      if (profileIsLocked(profile)) {
        setPinFor(profile);
        setPinIntent("switch");
        setPinInput("");
        setPinError(null);
        setMode("pin");
        return;
      }
      activate(profile);
    },
    [activate],
  );

  const enterEditForm = useCallback((profile) => {
    setDraft({
      id: profile.id,
      name: profile.name,
      color: profile.color || PROFILE_COLORS[0],
      avatar: profile.avatar || "default",
      isKids: !!profile.isKids,
      pin: "",
      hasPin: profileIsLocked(profile),
      clearPin: false,
    });
    setError(null);
    setMode("edit");
  }, []);

  const submitPin = useCallback(async () => {
    if (!pinFor) return;
    setPinError(null);
    const ok = await verifyPin(pinFor, pinInput);
    if (ok) {
      const target = pinFor;
      const intent = pinIntent;
      setPinFor(null);
      if (intent === "edit") {
        enterEditForm(target);
      } else {
        activate(target);
      }
    } else {
      setPinError(t("profiles.wrongPin"));
    }
  }, [pinFor, pinIntent, pinInput, activate, enterEditForm, t]);

  const openCreate = () => {
    setDraft(emptyDraft());
    setError(null);
    setMode("edit");
  };

  const openEdit = (profile) => {
    if (profileIsLocked(profile)) {
      setPinFor(profile);
      setPinIntent("edit");
      setPinInput("");
      setPinError(null);
      setMode("pin");
      return;
    }
    enterEditForm(profile);
  };

  const saveDraft = async () => {
    setBusy(true);
    setError(null);
    try {
      if (draft.id) {
        const patch = {
          name: draft.name,
          color: draft.color,
          avatar: draft.avatar,
          isKids: draft.isKids,
        };
        if (draft.clearPin) patch.pin = null;
        else if (draft.pin) patch.pin = draft.pin;
        const updated = await updateProfile(draft.id, patch);
        refresh();
        if (draft.id === activeId && updated) {
          onActiveChange?.(updated);
          return;
        }
      } else {
        await createProfile({
          name: draft.name,
          color: draft.color,
          avatar: draft.avatar,
          isKids: draft.isKids,
          pin: draft.pin || undefined,
        });
        refresh();
      }
      setMode("grid");
    } catch (e) {
      setError(e?.message || t("profiles.saveFailed"));
    } finally {
      setBusy(false);
    }
  };

  const removeProfile = async (profile) => {
    if (!window.confirm(t("profiles.deleteConfirm", { name: profile.name })))
      return;
    const wasActive = profile.id === activeId;
    const res = deleteProfile(profile.id);
    if (!res.ok) {
      setError(
        res.reason === "last-profile"
          ? t("profiles.lastProfile")
          : t("profiles.deleteFailed"),
      );
      return;
    }
    refresh();
    if (wasActive) {
      const nextActive = getActiveProfile();
      if (nextActive) onActiveChange?.(nextActive);
    } else {
      setMode("grid");
    }
  };

  const canPin = draft.pin === "" || /^\d{4}$/.test(draft.pin);

  return (
    <div style={overlayStyle} onClick={requireGate ? undefined : onClose}>
      <div style={surfaceStyle} onClick={(e) => e.stopPropagation()}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            marginBottom: 20,
          }}
        >
          <div>
            <div style={{ fontSize: 22, fontWeight: 700 }}>
              {mode === "gate"
                ? t("profiles.whosWatching")
                : mode === "pin"
                  ? t("profiles.enterPin")
                  : mode === "edit"
                    ? draft.id
                      ? t("profiles.editProfile")
                      : t("profiles.addProfile")
                    : t("profiles.whosWatching")}
            </div>
            <div style={{ fontSize: 13, color: "var(--text3)", marginTop: 4 }}>
              {t("profiles.subtitle")}
            </div>
          </div>
          {!requireGate && (
            <button
              className="btn btn-ghost"
              onClick={onClose}
              title={t("common.close")}
              aria-label={t("common.close")}
            >
              <CloseIcon />
            </button>
          )}
        </div>

        {error && (
          <div style={{ color: "var(--red)", fontSize: 13, marginBottom: 14 }}>
            {error}
          </div>
        )}

        {(mode === "grid" || mode === "gate") && (
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fill, minmax(120px, 1fr))",
              gap: 14,
            }}
          >
            {profiles.map((p) => (
              <div key={p.id} style={{ position: "relative" }}>
                <button
                  type="button"
                  onClick={() => selectProfile(p)}
                  style={{
                    width: "100%",
                    background: "transparent",
                    border:
                      p.id === activeId
                        ? `2px solid ${p.color || "var(--red)"}`
                        : "2px solid transparent",
                    borderRadius: 12,
                    padding: 10,
                    cursor: "pointer",
                    color: "var(--text)",
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                    gap: 8,
                  }}
                >
                  <span
                    style={{
                      width: 64,
                      height: 64,
                      borderRadius: 12,
                      background: p.color || "var(--surface3)",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      fontSize: 30,
                    }}
                  >
                    {AVATAR_GLYPH[p.avatar] || "👤"}
                  </span>
                  <span style={{ fontSize: 13, fontWeight: 600 }}>
                    {p.name}
                  </span>
                  {p.isKids && (
                    <span
                      style={{
                        fontSize: 10,
                        fontWeight: 700,
                        color: "#8bc34a",
                        border: "1px solid rgba(139,195,74,0.5)",
                        borderRadius: 6,
                        padding: "1px 6px",
                      }}
                    >
                      {t("profiles.kidsBadge")}
                    </span>
                  )}
                  {profileIsLocked(p) && (
                    <span style={{ fontSize: 11, color: "var(--text3)" }}>
                      🔒 {t("profiles.locked")}
                    </span>
                  )}
                </button>
                {!requireGate && !kidsManageLocked && (
                  <button
                    type="button"
                    onClick={() => openEdit(p)}
                    title={t("profiles.editProfile")}
                    style={{
                      position: "absolute",
                      top: 4,
                      right: 4,
                      background: "rgba(0,0,0,0.6)",
                      border: "1px solid var(--border)",
                      borderRadius: 6,
                      color: "var(--text)",
                      cursor: "pointer",
                      fontSize: 11,
                      padding: "2px 6px",
                    }}
                  >
                    ✎
                  </button>
                )}
              </div>
            ))}
            {!requireGate && !kidsManageLocked && (
              <button
                type="button"
                onClick={openCreate}
                style={{
                  border: "2px dashed var(--border)",
                  borderRadius: 12,
                  background: "transparent",
                  color: "var(--text3)",
                  cursor: "pointer",
                  minHeight: 112,
                  fontSize: 13,
                }}
              >
                + {t("profiles.addProfile")}
              </button>
            )}
          </div>
        )}

        {mode === "pin" && pinFor && (
          <div>
            <div style={{ fontSize: 14, color: "var(--text2)", marginBottom: 14 }}>
              {pinFor.name}
            </div>
            <input
              autoFocus
              type="password"
              inputMode="numeric"
              maxLength={4}
              value={pinInput}
              onChange={(e) =>
                setPinInput(e.target.value.replace(/\D/g, "").slice(0, 4))
              }
              onKeyDown={(e) => {
                if (e.key === "Enter") submitPin();
              }}
              placeholder="••••"
              style={{ ...inputStyle, letterSpacing: 8, fontSize: 22, textAlign: "center" }}
            />
            {pinError && (
              <div style={{ color: "var(--red)", fontSize: 13, marginTop: 8 }}>
                {pinError}
              </div>
            )}
            <div style={{ display: "flex", gap: 10, marginTop: 16 }}>
              <button
                className="btn btn-primary"
                onClick={submitPin}
                disabled={pinInput.length !== 4}
                style={{ flex: 1 }}
              >
                {t("profiles.unlock")}
              </button>
              <button
                className="btn btn-ghost"
                onClick={() => {
                  setPinFor(null);
                  setMode(requireGate ? "gate" : "grid");
                }}
              >
                {t("settings.common.cancel")}
              </button>
            </div>
          </div>
        )}

        {mode === "edit" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            <div>
              <div style={{ fontSize: 12, color: "var(--text3)", marginBottom: 6 }}>
                {t("profiles.name")}
              </div>
              <input
                value={draft.name}
                maxLength={40}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                style={inputStyle}
                placeholder={t("profiles.namePlaceholder")}
              />
            </div>
            <div>
              <div style={{ fontSize: 12, color: "var(--text3)", marginBottom: 6 }}>
                {t("profiles.color")}
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                {PROFILE_COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setDraft({ ...draft, color: c })}
                    style={{
                      width: 30,
                      height: 30,
                      borderRadius: 8,
                      background: c,
                      border:
                        draft.color === c
                          ? "2px solid #fff"
                          : "2px solid transparent",
                      cursor: "pointer",
                    }}
                    aria-label={c}
                  />
                ))}
              </div>
            </div>
            <div>
              <div style={{ fontSize: 12, color: "var(--text3)", marginBottom: 6 }}>
                {t("profiles.avatar")}
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                {PROFILE_AVATARS.map((a) => (
                  <button
                    key={a}
                    type="button"
                    onClick={() => setDraft({ ...draft, avatar: a })}
                    style={{
                      width: 40,
                      height: 40,
                      borderRadius: 10,
                      background:
                        draft.avatar === a ? "var(--surface3)" : "var(--surface2)",
                      border:
                        draft.avatar === a
                          ? "2px solid var(--red)"
                          : "1px solid var(--border)",
                      fontSize: 20,
                      cursor: "pointer",
                    }}
                  >
                    {AVATAR_GLYPH[a]}
                  </button>
                ))}
              </div>
            </div>
            <label
              style={{
                display: "flex",
                alignItems: "center",
                gap: 10,
                fontSize: 14,
                cursor: "pointer",
              }}
            >
              <input
                type="checkbox"
                checked={draft.isKids}
                onChange={(e) =>
                  setDraft({ ...draft, isKids: e.target.checked })
                }
              />
              {t("profiles.kidsMode")}
            </label>
            <div>
              <div style={{ fontSize: 12, color: "var(--text3)", marginBottom: 6 }}>
                {t("profiles.pinOptional")}
              </div>
              <input
                type="password"
                inputMode="numeric"
                maxLength={4}
                disabled={draft.clearPin}
                value={draft.pin}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    pin: e.target.value.replace(/\D/g, "").slice(0, 4),
                  })
                }
                placeholder={t("profiles.pinPlaceholder")}
                style={{ ...inputStyle, letterSpacing: 6 }}
              />
              {draft.hasPin && (
                <label
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    fontSize: 13,
                    marginTop: 8,
                    cursor: "pointer",
                    color: "var(--text2)",
                  }}
                >
                  <input
                    type="checkbox"
                    checked={draft.clearPin}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        clearPin: e.target.checked,
                        pin: e.target.checked ? "" : draft.pin,
                      })
                    }
                  />
                  {t("profiles.removePin")}
                </label>
              )}
              {!canPin && (
                <div style={{ color: "var(--red)", fontSize: 12, marginTop: 6 }}>
                  {t("profiles.pinFourDigits")}
                </div>
              )}
            </div>
            <div style={{ display: "flex", gap: 10 }}>
              <button
                className="btn btn-primary"
                onClick={saveDraft}
                disabled={busy || !canPin}
                style={{ flex: 1 }}
              >
                {t("settings.common.save")}
              </button>
              <button className="btn btn-ghost" onClick={() => setMode("grid")}>
                {t("settings.common.cancel")}
              </button>
              {draft.id && (
                <button
                  className="btn btn-ghost"
                  style={{ color: "var(--red)" }}
                  onClick={() => removeProfile({ id: draft.id, name: draft.name })}
                >
                  {t("profiles.delete")}
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
