import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, ReactNode, RefObject } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";

/** A press on a remove button must be repeated within this time to count. */
const CONFIRM_MS = 3000;

interface ControlBarPanelProps {
  /** The button the panel belongs to, or a hidden marker in the bar when it has none. */
  anchorRef: RefObject<HTMLElement | null>;
  onClose: () => void;
  id: string;
  /** The panel's own class, next to the shared ones. */
  className: string;
  label: string;
  closeLabel: string;
  icon: ReactNode;
  children: ReactNode;
}

/**
 * A panel above a control bar button. It mounts inside the control bar and
 * carries the popover classes, so it takes the bar's material, hides with the
 * bar and sits above its button the way the track and speed popovers do. A
 * panel with no button of its own sits above the bar's right end.
 * Everything under the header scrolls as one.
 */
export function ControlBarPanel({
  anchorRef,
  onClose,
  id,
  className,
  label,
  closeLabel,
  icon,
  children,
}: ControlBarPanelProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const [host, setHost] = useState<HTMLElement | null>(null);
  const [place, setPlace] = useState<CSSProperties>({ visibility: "hidden" });

  useLayoutEffect(() => {
    setHost(anchorRef.current?.closest<HTMLElement>(".player-controls") ?? null);
  }, [anchorRef]);

  // Centred above the button, kept inside the bar.
  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    const panel = panelRef.current;
    if (!host || !anchor || !panel) return;
    const update = () => {
      const anchorRect = anchor.getBoundingClientRect();
      const hostRect = host.getBoundingClientRect();
      if (hostRect.width <= 0) return;
      // The interface may be zoomed; work in the bar's own pixels.
      const scale = host.offsetWidth > 0 ? hostRect.width / host.offsetWidth : 1;
      const half = panel.offsetWidth / 2;
      const least = half + 8;
      const most = Math.max(least, host.offsetWidth - half - 8);
      // A hidden marker has no box: the panel goes to the bar's right end.
      const centre =
        anchorRect.width > 0 ? (anchorRect.left - hostRect.left + anchorRect.width / 2) / scale : most;
      setPlace({
        left: `${Math.round(Math.max(least, Math.min(centre, most)))}px`,
        right: "auto",
        transform: "translateX(-50%)",
      });
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("l-mpv-ui-scale-changed", update);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("l-mpv-ui-scale-changed", update);
    };
  }, [host, anchorRef]);

  useEffect(() => {
    const onPress = (event: PointerEvent) => {
      const target = event.target as Node;
      if (panelRef.current?.contains(target) || anchorRef.current?.contains(target)) return;
      onClose();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      onClose();
      anchorRef.current?.focus({ preventScroll: true });
    };
    document.addEventListener("pointerdown", onPress, true);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onPress, true);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [anchorRef, onClose]);

  if (!host) return null;

  return createPortal(
    <div
      ref={panelRef}
      id={id}
      className={`track-popover bar-panel ${className}`}
      style={place}
      role="dialog"
      aria-label={label}
      onClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.preventDefault()}
    >
      <div className="track-popover__header">
        <div className="track-popover__heading">
          {icon}
          <span className="track-popover__title">{label}</span>
        </div>
        <div className="track-popover__header-actions">
          <button type="button" className="track-popover__icon-btn" onClick={onClose} aria-label={closeLabel}>
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      </div>
      <div className="bar-panel__body">{children}</div>
    </div>,
    host,
  );
}

/**
 * State for remove buttons that ask to be pressed twice: the id pressed once,
 * forgotten again after a moment.
 */
export function useArmed(): [string | null, (id: string | null) => void] {
  const [armed, setArmed] = useState<string | null>(null);
  useEffect(() => {
    if (!armed) return;
    const timer = window.setTimeout(() => setArmed(null), CONFIRM_MS);
    return () => window.clearTimeout(timer);
  }, [armed]);
  return [armed, setArmed];
}
