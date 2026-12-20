/**
 * Float mode's controls. The window is the player now, so this layer covers
 * all of it and shows its controls only while the pointer is over the window
 * (or while paused).
 *
 * Drag anywhere to move the window, click to play or pause, double-click to
 * put the window back, wheel to seek 5 seconds.
 */
import { useEffect, useRef, type PointerEvent as ReactPointerEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Pause, PictureInPicture2, Play, SkipBack, SkipForward } from "lucide-react";
import { usePlayerProgress } from "../../../contexts/PlayerStateContext";
import { createClickPair } from "../../../utils/clickPair";
import { goPrevious } from "../../../utils/previousRestart";
import { clock, stem } from "../../../utils/library";
import { exitFloat, floatKeyHint, toggleFloat } from "../../../utils/floatMode";
import { miniPlayerText } from "../../../utils/miniPlayerText";
import { Scrub } from "../mini/MiniCard";
import "../../../styles/player/float.css";

/** How far the pointer moves before a press becomes a window drag. */
const DRAG_PX = 4;

const togglePause = () => void invoke("toggle_pause").catch(() => {});

/** The title bar button that floats the window. */
export function FloatToggle({ aspect }: { aspect: number }) {
  const t = miniPlayerText();
  return (
    <button type="button" className="titlebar__btn titlebar__btn--mini" onClick={() => toggleFloat(aspect)} title={t.float + floatKeyHint()} aria-label={t.float}>
      <PictureInPicture2 size={16} strokeWidth={2.2} />
    </button>
  );
}

export function FloatControls({ path, paused }: { path: string; paused: boolean }) {
  const t = miniPlayerText();
  const { position, duration } = usePlayerProgress();
  const press = useRef<{ x: number; y: number } | null>(null);
  const clicks = useRef(createClickPair());

  useEffect(() => () => clicks.current.cancel(), []);

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || (event.target as Element).closest("button, .mini-card__scrub")) return;
    press.current = { x: event.clientX, y: event.clientY };
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const start = press.current;
    if (!start || Math.hypot(event.clientX - start.x, event.clientY - start.y) < DRAG_PX) return;
    // The system moves the window from here on; the press is no longer a click.
    press.current = null;
    void getCurrentWindow().startDragging().catch(() => {});
  };

  const onPointerUp = () => {
    if (!press.current) return;
    press.current = null;
    // A second click soon after is a double-click (normal window), not two pauses.
    clicks.current.click({ single: togglePause, pair: () => void exitFloat(), undoSingle: togglePause });
  };

  const time = duration > 0 ? `${clock(position)} / ${clock(duration)}` : clock(position);

  return (
    <div
      className="float-controls"
      data-paused={paused || undefined}
      role="region"
      aria-label={t.floatWindow}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => {
        press.current = null;
      }}
      onWheel={(event) => {
        void invoke("seek", { seconds: event.deltaY < 0 ? 5 : -5 }).catch(() => {});
      }}
      onContextMenu={(event) => event.preventDefault()}
    >
      <div className="float-controls__top">
        <span className="float-controls__title" title={stem(path)}>{stem(path)}</span>
        <button type="button" className="float-controls__btn" onClick={() => void exitFloat()} title={t.unfloat + floatKeyHint()} aria-label={t.unfloat}>
          <PictureInPicture2 size={16} />
        </button>
      </div>

      <span className="float-controls__state" aria-hidden="true">
        {paused ? <Play size={26} fill="currentColor" /> : <Pause size={26} fill="currentColor" />}
      </span>

      <div className="float-controls__bottom">
        <Scrub position={position} duration={duration} label={t.seek} />
        <div className="float-controls__row">
          <button type="button" className="float-controls__btn" onClick={() => void goPrevious().catch(() => {})} title={t.previous} aria-label={t.previous}>
            <SkipBack size={15} fill="currentColor" />
          </button>
          <button type="button" className="float-controls__btn" onClick={togglePause} title={paused ? t.play : t.pause} aria-label={paused ? t.play : t.pause}>
            {paused ? <Play size={17} fill="currentColor" /> : <Pause size={17} fill="currentColor" />}
          </button>
          <button type="button" className="float-controls__btn" onClick={() => void invoke("playlist_next").catch(() => {})} title={t.next} aria-label={t.next}>
            <SkipForward size={15} fill="currentColor" />
          </button>
          <span className="float-controls__time">{time}</span>
        </div>
      </div>
    </div>
  );
}
