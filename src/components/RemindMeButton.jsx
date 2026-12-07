import { useState, useEffect, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { isReminded, toggleReminder } from "../utils/reminders.mjs";

// Shared "Remind Me" control. Used on unreleased cards, the hover preview and
// unreleased detail pages so the reminder state is consistent everywhere.
export default function RemindMeButton({
  item,
  className = "btn btn-secondary",
  style,
  compact = false,
}) {
  const { t } = useTranslation();
  const [reminded, setReminded] = useState(() => {
    try {
      return isReminded(item);
    } catch {
      return false;
    }
  });

  useEffect(() => {
    const sync = () => {
      try {
        setReminded(isReminded(item));
      } catch {}
    };
    sync();
    window.addEventListener("streambert:reminders-changed", sync);
    return () =>
      window.removeEventListener("streambert:reminders-changed", sync);
  }, [item?.id, item?.media_type]);

  const onClick = useCallback(
    (e) => {
      e?.stopPropagation?.();
      e?.preventDefault?.();
      try {
        const on = toggleReminder(item);
        setReminded(on);
        window.dispatchEvent(new CustomEvent("streambert:reminders-changed"));
      } catch {}
    },
    [item],
  );

  const label = reminded
    ? t("reminders.reminded")
    : t("reminders.add");

  return (
    <button
      type="button"
      className={className}
      onClick={onClick}
      aria-pressed={reminded}
      title={label}
      style={
        compact
          ? {
              fontSize: 11,
              fontWeight: 700,
              padding: "4px 9px",
              borderRadius: 6,
              border: "1px solid rgba(255,255,255,0.35)",
              background: reminded
                ? "var(--red)"
                : "rgba(0,0,0,0.65)",
              color: "#fff",
              cursor: "pointer",
              ...style,
            }
          : style
      }
    >
      {reminded ? "✓ " : "🔔 "}
      {label}
    </button>
  );
}
