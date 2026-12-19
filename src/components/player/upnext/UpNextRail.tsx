/**
 * The up-next rail: the queue as a wheel of picture cards at the right of the
 * picture. The card at the middle faces the viewer; the ones above and below
 * tilt back, shrink and dim the further round they are, and wherever a scroll
 * stops a card settles at the middle. The playing film's card carries its
 * time left. The turn is CSS alone (styles/player/up-next-rail.css); with
 * motion off the rail is a flat stack.
 *
 * It comes and goes with the control bar, and stays mounted while the bar is
 * hidden, so the wheel is where the viewer left it when the bar returns.
 */
import { memo, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Play, X } from "lucide-react";
import { usePlayerProgress, usePlayerState, type PlaylistItem } from "../../../contexts/PlayerStateContext";
import { useBatched, useInView } from "../../../hooks/useExplorer";
import { useWatchHistory } from "../../../hooks/useWatchHistory";
import { clock, isAudioPath, metaBatcher, pathKey } from "../../../utils/library";
import {
  cardFacts,
  centredTop,
  railItems,
  railTitle,
  setUpNextOpen,
  stepCard,
  useUpNextOpen,
  type CardFacts,
} from "../../../utils/upNextRail";
import { upNextRailText } from "../../../utils/upNextRailText";
import { Picture } from "../../explorer/Tiles";
import { useMotionAllowed } from "../../motion/useMotionAllowed";
import { ControlsVisibilityContext } from "../controls/ControlsVisibilityContext";
import "../../../styles/player/up-next-rail.css";

/** Where an earlier viewing of a file stopped. */
interface History {
  position: number;
  duration: number;
  progress_percent: number;
}

/**
 * The rail's cards, and whether there is a rail to show: a film with at least
 * one other item in the queue. A song has its own list in Now Playing.
 */
export function useUpNextList(): { items: PlaylistItem[]; available: boolean } {
  const { playlist, mediaInfo, hasMedia } = usePlayerState();
  // A film change empties the player's list for a moment before it is read
  // again. The last list holds through that, so the rail and its button stay
  // where they are instead of leaving and coming back.
  const [held, setHeld] = useState(playlist);
  const settled = playlist.length > 0 || !hasMedia;
  if (settled && held !== playlist) setHeld(playlist);
  const queue = settled ? playlist : held;
  const items = useMemo(() => railItems(queue), [queue]);
  const path = mediaInfo?.path ?? "";
  const isSong = !path || mediaInfo?.video_track === false || isAudioPath(path);
  return { items, available: !isSong && items.length > 1 };
}

function Facts({ facts }: { facts: CardFacts }) {
  const t = upNextRailText();
  const { line, share } = facts;
  let text = "";
  if (line.kind === "left") text = t.left(line.seconds);
  else if (line.kind === "watched") text = t.watched;
  else if (line.kind === "length") text = clock(line.seconds);
  return (
    <>
      <span className="up-next-card__meta">{text || "\u00a0"}</span>
      {share > 0 && (
        <span className="up-next-card__bar" aria-hidden="true">
          <span style={{ width: `${share * 100}%` }} />
        </span>
      )}
    </>
  );
}

/** Only the playing card follows the playhead. */
function LiveFacts() {
  const { position, duration } = usePlayerProgress();
  return <Facts facts={cardFacts({ live: { position, duration } })} />;
}

const RailCard = memo(function RailCard({
  item,
  live,
  history,
  onPick,
}: {
  item: PlaylistItem;
  /** This card's film is the one the playhead is in. */
  live: boolean;
  history: History | undefined;
  onPick: (index: number) => void;
}) {
  const t = upNextRailText();
  const [ref, visible] = useInView<HTMLButtonElement>();
  const meta = useBatched(metaBatcher, item.filename, visible);
  const title = railTitle(item);
  return (
    <button
      ref={ref}
      type="button"
      className="up-next-card"
      aria-current={item.current ? "true" : undefined}
      aria-label={item.current ? t.playing(title) : t.play(title)}
      onClick={() => {
        if (!item.current) onPick(item.index);
      }}
    >
      <Picture path={item.filename} kind={isAudioPath(item.filename) ? "audio" : "video"} visible={visible} />
      <span className="up-next-card__shade" aria-hidden="true" />
      <span className="up-next-card__text">
        <span className="up-next-card__title">{title}</span>
        {live ? <LiveFacts /> : <Facts facts={cardFacts({ history, length: meta?.duration })} />}
      </span>
      {!item.current && (
        <span className="up-next-card__play" aria-hidden="true">
          <Play size={16} fill="currentColor" />
        </span>
      )}
    </button>
  );
});

const Rail = memo(function Rail({
  items,
  path,
  hidden,
  fullscreen,
  onPick,
  keepUp,
}: {
  items: PlaylistItem[];
  path: string;
  hidden: boolean;
  fullscreen: boolean;
  onPick: (index: number) => void;
  /** Keys are not pointer activity: each press keeps the control bar, and the rail with it, from hiding. */
  keepUp: () => void;
}) {
  const t = upNextRailText();
  const motion = useMotionAllowed();
  const root = useRef<HTMLElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const paths = useMemo(() => items.map((item) => item.filename), [items]);
  const history: Record<string, History | undefined> = useWatchHistory(paths, true, path);
  const playing = items.find((item) => item.current);
  const playingKey = playing ? `${playing.index}|${playing.filename}` : "";
  // A picked card is marked before its film has opened: until then the playhead is still the last film's.
  const liveKey = pathKey(path);

  // The rail ends where the control bar begins, whatever the bar's style and
  // height. A share of the frame, so interface zoom changes nothing.
  useLayoutEffect(() => {
    const rail = root.current;
    const frame = rail?.offsetParent;
    const bar = frame?.querySelector<HTMLElement>(".player-controls-wrapper");
    if (!rail || !(frame instanceof HTMLElement) || !bar) return;
    const place = () => {
      if (frame.offsetHeight > 0) rail.style.setProperty("--up-next-clear", `${(1 - bar.offsetTop / frame.offsetHeight) * 100}%`);
    };
    const observer = new ResizeObserver(place);
    observer.observe(frame);
    observer.observe(bar);
    place();
    return () => observer.disconnect();
  }, []);

  // The playing card comes to the middle when the rail opens and when the film changes.
  useLayoutEffect(() => {
    const scroller = list.current;
    const card = scroller?.querySelector<HTMLElement>('.up-next-card[aria-current="true"]');
    if (scroller && card) scroller.scrollTop = centredTop(card.offsetTop, card.offsetHeight, scroller.clientHeight);
  }, [playingKey]);

  // Up and down move between the cards, as in a list, and turn the focused one to the front.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const scroller = list.current;
    if (!scroller) return;
    // The player's own arrow keys (volume, seek) stay out of it.
    event.preventDefault();
    event.stopPropagation();
    keepUp();
    const cards = Array.from(scroller.querySelectorAll<HTMLButtonElement>(".up-next-card"));
    const at = cards.indexOf(document.activeElement as HTMLButtonElement);
    const to = cards[stepCard(at, cards.length, event.key === "ArrowDown" ? 1 : -1)];
    if (!to) return;
    to.focus({ preventScroll: true });
    scroller.scrollTo({
      top: centredTop(to.offsetTop, to.offsetHeight, scroller.clientHeight),
      behavior: motion ? "smooth" : "auto",
    });
  };

  return (
    <section
      ref={root}
      className="up-next-rail"
      aria-label={t.name}
      data-hidden={hidden || undefined}
      data-fullscreen={fullscreen || undefined}
      inert={hidden}
    >
      <div className="up-next-rail__head">
        <span className="up-next-rail__label">{t.name}</span>
        <button type="button" className="up-next-rail__close" aria-label={t.close} onClick={() => setUpNextOpen(false)}>
          <X size={16} aria-hidden="true" />
        </button>
      </div>
      <div ref={list} className="up-next-rail__list" onKeyDown={onKeyDown}>
        {/* Room for the first and last card to come round to the middle. */}
        <span className="up-next-rail__pad" aria-hidden="true" />
        {items.map((item) => (
          <RailCard
            key={`${item.index}|${item.filename}`}
            item={item}
            live={item.current && pathKey(item.filename) === liveKey}
            history={history[item.filename]}
            onPick={onPick}
          />
        ))}
        <span className="up-next-rail__pad" aria-hidden="true" />
      </div>
    </section>
  );
});

export function UpNextRail() {
  const open = useUpNextOpen();
  const controlsVisible = useContext(ControlsVisibilityContext);
  const { mediaInfo, isFullscreen, isPlaylistOpen, setPlaylist, refreshPlaylist, prolongControlsIfActive } = usePlayerState();
  const { items, available } = useUpNextList();

  const pick = useCallback(
    (index: number) => {
      // The card is marked at once; the player's own list follows when the film has opened.
      setPlaylist((queue) => queue.map((item) => ({ ...item, current: item.index === index })));
      invoke("play_playlist_item", { index }).catch(() => void refreshPlaylist());
    },
    [setPlaylist, refreshPlaylist],
  );

  if (!open || !available) return null;
  return (
    <Rail
      items={items}
      path={mediaInfo?.path ?? ""}
      // The playlist drawer opens over the same corner and lists the same queue.
      hidden={!controlsVisible || isPlaylistOpen}
      fullscreen={isFullscreen}
      onPick={pick}
      keepUp={prolongControlsIfActive}
    />
  );
}
