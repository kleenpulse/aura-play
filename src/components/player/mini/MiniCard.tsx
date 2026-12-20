/**
 * The mini player card. A film keeps playing in its picture window (mpv draws
 * there, through a hole in the library); a song shows its cover. Drag the card
 * anywhere and it slides to the nearest corner when let go.
 *
 * Picture: click plays or pauses, double-click returns to the full player,
 * the wheel seeks 5 seconds.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Maximize2, Pause, Play, SkipBack, SkipForward, X } from "lucide-react";
import { usePlayerProgress, usePlayerState } from "../../../contexts/PlayerStateContext";
import { useBatched } from "../../../hooks/useExplorer";
import { clock, metaBatcher, stem } from "../../../utils/library";
import { songName } from "../../../utils/songName";
import {
  CARD_WIDTH,
  SONG_CARD_HEIGHT,
  SONG_CARD_WIDTH,
  STRIP_HEIGHT,
  cardBox,
  expandMiniPlayer,
  keepInside,
  miniPlayerKeyHint,
  nearestCorner,
  pictureHeight,
  placeVideo,
  saveCorner,
  savedCorner,
  setLibraryHole,
  type Box,
  type Corner,
  type Viewport,
} from "../../../utils/miniPlayer";
import { createClickPair } from "../../../utils/clickPair";
import { goPrevious } from "../../../utils/previousRestart";
import { miniPlayerText } from "../../../utils/miniPlayerText";
import { Picture } from "../../explorer/Tiles";
import "../../../styles/player/mini-card.css";

const SLIDE_MS = 220;

function readViewport(): Viewport {
  const titlebar = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--titlebar-height"));
  return { width: window.innerWidth, height: window.innerHeight, top: Number.isFinite(titlebar) ? titlebar : 40 };
}

const easeOut = (t: number) => 1 - (1 - t) ** 3;

export function Scrub({ position, duration, label }: { position: number; duration: number; label: string }) {
  const { seekTo } = usePlayerState();
  const [held, setHeld] = useState<number | null>(null);
  const shown = held ?? (duration > 0 ? Math.min(1, position / duration) : 0);
  const at = (event: ReactPointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
  };
  return (
    <div
      className="mini-card__scrub"
      role="slider"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={Math.round(duration)}
      aria-valuenow={Math.round(position)}
      data-held={held !== null || undefined}
      onPointerDown={(event) => {
        if (duration <= 0) return;
        event.stopPropagation();
        event.currentTarget.setPointerCapture(event.pointerId);
        setHeld(at(event));
      }}
      onPointerMove={(event) => {
        if (held !== null) setHeld(at(event));
      }}
      onPointerUp={(event) => {
        if (held === null) return;
        const fraction = at(event);
        setHeld(null);
        void seekTo(fraction * duration);
      }}
      onPointerCancel={() => setHeld(null)}
    >
      <span className="mini-card__scrub-fill" style={{ width: `${shown * 100}%` }} />
    </div>
  );
}

export function MiniCard({ path, paused, aspect, isSong }: { path: string; paused: boolean; aspect: number; isSong: boolean }) {
  const t = miniPlayerText();
  const { position, duration } = usePlayerProgress();
  const meta = useBatched(metaBatcher, isSong ? path : null, true);
  const [corner, setCorner] = useState<Corner>(savedCorner);
  const [viewport, setViewport] = useState<Viewport>(readViewport);
  /** Where the card is while held or sliding; null when it rests in its corner. */
  const [free, setFree] = useState<Box | null>(null);
  const drag = useRef<{ dx: number; dy: number; x: number; y: number; moved: boolean; onPicture: boolean } | null>(null);
  const slide = useRef<number | null>(null);
  const clicks = useRef(createClickPair());

  const size = useMemo(
    () => (isSong ? { width: SONG_CARD_WIDTH, height: SONG_CARD_HEIGHT } : { width: CARD_WIDTH, height: pictureHeight(aspect) + STRIP_HEIGHT }),
    [aspect, isSong],
  );
  const box = free ?? cardBox(corner, viewport, size);
  const picture: Box | null = isSong ? null : { x: box.x, y: box.y, width: box.width, height: box.height - STRIP_HEIGHT };

  // The hole moves with the card at once; mpv hears about it at most once a frame.
  const pending = useRef<Box | null | undefined>(undefined);
  const frame = useRef<number | null>(null);
  const pictureKey = picture ? `${picture.x}|${picture.y}|${picture.width}|${picture.height}` : "song";
  useLayoutEffect(() => {
    setLibraryHole(picture);
    pending.current = picture;
    if (frame.current === null) {
      frame.current = requestAnimationFrame(() => {
        frame.current = null;
        if (pending.current !== undefined) void placeVideo(pending.current);
        pending.current = undefined;
      });
    }
    // `pictureKey` stands for the picture box.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pictureKey]);

  useEffect(
    () => () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      if (slide.current !== null) cancelAnimationFrame(slide.current);
      clicks.current.cancel();
      setLibraryHole(null);
      void invoke("set_mini_player", { active: false }).catch(() => {});
    },
    [],
  );

  useEffect(() => {
    const onResize = () => setViewport(readViewport());
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const slideTo = useCallback(
    (from: Box, target: Corner) => {
      const to = cardBox(target, readViewport(), size);
      const began = performance.now();
      const step = (now: number) => {
        const progress = Math.min(1, (now - began) / SLIDE_MS);
        const eased = easeOut(progress);
        if (progress < 1) {
          setFree({ ...to, x: from.x + (to.x - from.x) * eased, y: from.y + (to.y - from.y) * eased });
          slide.current = requestAnimationFrame(step);
        } else {
          slide.current = null;
          setCorner(target);
          saveCorner(target);
          setFree(null);
        }
      };
      slide.current = requestAnimationFrame(step);
    },
    [size],
  );

  const togglePause = useCallback(() => {
    void invoke("toggle_pause").catch(() => {});
  }, []);

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || (event.target as Element).closest("button, .mini-card__scrub")) return;
    if (slide.current !== null) {
      cancelAnimationFrame(slide.current);
      slide.current = null;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      dx: event.clientX - box.x,
      dy: event.clientY - box.y,
      x: event.clientX,
      y: event.clientY,
      moved: false,
      onPicture: Boolean((event.target as Element).closest(".mini-card__picture")),
    };
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const held = drag.current;
    if (!held) return;
    if (!held.moved && Math.hypot(event.clientX - held.x, event.clientY - held.y) < 5) return;
    held.moved = true;
    setFree(keepInside({ ...box, x: event.clientX - held.dx, y: event.clientY - held.dy }, readViewport()));
  };

  const onPointerUp = () => {
    const held = drag.current;
    drag.current = null;
    if (!held) return;
    if (held.moved) {
      slideTo(box, nearestCorner(box.x + box.width / 2, box.y + box.height / 2, readViewport()));
      return;
    }
    if (!held.onPicture) return;
    // A second click soon after is a double-click (full player), not two pauses.
    clicks.current.click({ single: togglePause, pair: () => void expandMiniPlayer(), undoSingle: togglePause });
  };

  const song = isSong ? songName(path, meta) : null;
  const title = song ? song.title : stem(path);
  const subtitle = song?.artist ? song.artist : duration > 0 ? `${clock(position)} / ${clock(duration)}` : clock(position);
  const hint = miniPlayerKeyHint();

  const transport = (
    <div className="mini-card__buttons">
      <button type="button" className="mini-card__btn" onClick={() => void goPrevious().catch(() => {})} title={t.previous} aria-label={t.previous}>
        <SkipBack size={15} fill="currentColor" />
      </button>
      <button type="button" className="mini-card__btn mini-card__btn--main" onClick={togglePause} title={paused ? t.play : t.pause} aria-label={paused ? t.play : t.pause}>
        {paused ? <Play size={17} fill="currentColor" /> : <Pause size={17} fill="currentColor" />}
      </button>
      <button type="button" className="mini-card__btn" onClick={() => void invoke("playlist_next").catch(() => {})} title={t.next} aria-label={t.next}>
        <SkipForward size={15} fill="currentColor" />
      </button>
    </div>
  );

  const windowButtons = (
    <div className="mini-card__buttons">
      <button type="button" className="mini-card__btn" onClick={() => void expandMiniPlayer()} title={t.expand + hint} aria-label={t.expand}>
        <Maximize2 size={15} />
      </button>
      <button type="button" className="mini-card__btn" onClick={() => void invoke("stop_playback").catch(() => {})} title={t.stop} aria-label={t.stop}>
        <X size={16} />
      </button>
    </div>
  );

  return (
    <div
      className="mini-card"
      data-kind={isSong ? "song" : "film"}
      data-moving={free !== null || undefined}
      role="region"
      aria-label={t.card}
      style={{ width: box.width, height: box.height, transform: `translate(${box.x}px, ${box.y}px)` }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => {
        drag.current = null;
      }}
    >
      {isSong ? (
        <div className="mini-card__song">
          <Picture path={path} kind="audio" visible width={160} className="mini-card__cover" />
          <div className="mini-card__names">
            <span className="mini-card__title" title={title}>{title}</span>
            <span className="mini-card__sub">{subtitle}</span>
          </div>
          {transport}
          {windowButtons}
          <Scrub position={position} duration={duration} label={t.seek} />
        </div>
      ) : (
        <>
          <div
            className="mini-card__picture"
            onWheel={(event) => {
              void invoke("seek", { seconds: event.deltaY < 0 ? 5 : -5 }).catch(() => {});
            }}
          >
            <span className="mini-card__state" data-paused={paused || undefined} aria-hidden="true">
              {paused ? <Play size={26} fill="currentColor" /> : <Pause size={26} fill="currentColor" />}
            </span>
          </div>
          <div className="mini-card__strip">
            <Scrub position={position} duration={duration} label={t.seek} />
            <div className="mini-card__row">
              {transport}
              <div className="mini-card__names">
                <span className="mini-card__title" title={title}>{title}</span>
                <span className="mini-card__sub">{subtitle}</span>
              </div>
              {windowButtons}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
