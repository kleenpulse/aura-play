/**
 * Explorer tiles. A folder shows a mosaic of the first frames inside it, not
 * a folder icon; a film shows a frame from a little way in, a song its cover.
 * Pictures and tags load only once a tile is near the screen.
 */
import { memo, useState, type CSSProperties, type DragEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { Clapperboard, Folder, Music2 } from "lucide-react";
import { useBatched, useInView, useTile } from "../../hooks/useExplorer";
import {
  bytes,
  clock,
  isAudioPath,
  metaBatcher,
  stem,
  summaryBatcher,
  type LibraryEntry,
  type LibraryKind,
} from "../../utils/library";
import { libraryText } from "../../utils/libraryText";
import { bandsOf, withoutBands, type Bands } from "../../utils/letterbox";
import { WatchProgressBar } from "../player/WatchProgressBar";
import { WatchedCheckIcon } from "../common/WatchedCheckIcon";
import { PlayingEqualizerBars } from "../common/PlayingEqualizerBars";

export interface TileHandlers {
  onActivate: (entry: LibraryEntry, event: MouseEvent | KeyboardEvent) => void;
  onMenu: (entry: LibraryEntry, x: number, y: number) => void;
}

const MEDIA_DRAG_TYPE = "application/x-lmpv-media-paths";

export function dragMedia(event: DragEvent, paths: string[]) {
  event.dataTransfer.setData(MEDIA_DRAG_TYPE, JSON.stringify(paths));
  event.dataTransfer.effectAllowed = "copy";
}

function KindIcon({ kind, size = 28 }: { kind: LibraryKind; size?: number }) {
  if (kind === "directory") return <Folder size={size} strokeWidth={1.5} />;
  if (kind === "audio") return <Music2 size={size} strokeWidth={1.5} />;
  return <Clapperboard size={size} strokeWidth={1.5} />;
}

/** One picture or, when there is none, the kind's icon on a shade. */
export function Picture({
  path,
  kind,
  visible,
  seconds,
  width = 320,
  className = "",
}: {
  path: string;
  kind: LibraryKind;
  visible: boolean;
  seconds?: number;
  width?: number;
  className?: string;
}) {
  const square = kind === "audio";
  const url = useTile(kind === "directory" ? null : { path, seconds, width, square }, visible);
  // A song's cover that was a video thumbnail: shown without the tile's black bands.
  const [bands, setBands] = useState<{ url: string; value: Bands | null } | null>(null);
  const trimmed = square && bands && bands.url === url ? (withoutBands(bands.value) as CSSProperties) : undefined;
  return (
    <span className={`explorer-picture ${square ? "explorer-picture--square" : ""} ${className}`} data-state={url ? "ready" : url === null ? "none" : "loading"}>
      {url ? <img src={url} alt="" draggable={false} decoding="async" style={trimmed} onLoad={square ? (event) => setBands({ url, value: bandsOf(event.currentTarget) }) : undefined} /> : <span className="explorer-picture__icon"><KindIcon kind={kind} /></span>}
    </span>
  );
}

function Mosaic({ samples, visible, small }: { samples: string[]; visible: boolean; small: boolean }) {
  if (!samples.length) {
    return (
      <span className="explorer-mosaic explorer-mosaic--empty">
        <span className="explorer-picture__icon"><Folder size={30} strokeWidth={1.4} /></span>
      </span>
    );
  }
  const shown = samples.length >= 4 ? samples.slice(0, 4) : samples.slice(0, 1);
  const kind: LibraryKind = isAudioPath(shown[0]) ? "audio" : "video";
  return (
    <span className={`explorer-mosaic explorer-mosaic--${shown.length}`}>
      {shown.map((path) => (
        <Picture key={path} path={path} kind={kind} visible={visible} width={shown.length === 1 && !small ? 320 : 160} />
      ))}
    </span>
  );
}

export const FolderTile = memo(function FolderTile({
  entry,
  index,
  handlers,
  watched,
  badge,
  layout = "grid",
}: {
  entry: LibraryEntry;
  index?: number;
  handlers: TileHandlers;
  watched?: number;
  badge?: ReactNode;
  layout?: "grid" | "list";
}) {
  const t = libraryText();
  const [ref, visible] = useInView<HTMLButtonElement>();
  const summary = useBatched(summaryBatcher, entry.path, visible);
  const parts: string[] = [];
  if (summary) {
    const more = summary.capped ? "+" : "";
    if (summary.videos) parts.push(t.videos(summary.videos) + more);
    if (summary.audio) parts.push(t.songs(summary.audio) + more);
    if (summary.folders) parts.push(t.folders(summary.folders));
    if (!parts.length) parts.push(t.emptyFolder);
  }
  const total = summary ? summary.videos : 0;
  return (
    <button
      ref={ref}
      type="button"
      className={`explorer-tile explorer-tile--folder explorer-tile--${layout}`}
      data-tile-index={index}
      onClick={(event) => handlers.onActivate(entry, event)}
      onContextMenu={(event) => {
        event.preventDefault();
        handlers.onMenu(entry, event.clientX, event.clientY);
      }}
    >
      <Mosaic samples={summary?.samples ?? []} visible={visible} small={layout === "list"} />
      {badge}
      <span className="explorer-tile__name">{entry.name}</span>
      <span className="explorer-tile__sub">
        {summary ? parts.join(" · ") : " "}
        {watched !== undefined && total > 0 && watched > 0 ? ` · ${t.watchedOf(Math.min(watched, total), total)}` : ""}
      </span>
    </button>
  );
});

export const MediaTile = memo(function MediaTile({
  entry,
  index,
  handlers,
  percent,
  playing,
  current,
  isNew,
  selected,
  layout,
}: {
  entry: LibraryEntry;
  index?: number;
  handlers: TileHandlers;
  percent: number;
  playing: boolean;
  current: boolean;
  isNew: boolean;
  selected: boolean;
  layout: "grid" | "list";
}) {
  const t = libraryText();
  const [ref, visible] = useInView<HTMLButtonElement>();
  const meta = useBatched(metaBatcher, entry.path, visible);
  const watched = percent >= 90;
  const title = entry.kind === "audio" && meta?.title ? meta.title : stem(entry.name);
  const sub =
    entry.kind === "audio"
      ? [meta?.artist, meta?.album].filter(Boolean).join(" · ") || bytes(entry.size)
      : bytes(entry.size);
  const duration = meta && meta.duration > 0 ? clock(meta.duration) : "";
  return (
    <button
      ref={ref}
      type="button"
      className={`explorer-tile explorer-tile--${entry.kind} explorer-tile--${layout}`}
      data-tile-index={index}
      aria-pressed={selected || undefined}
      aria-current={current || undefined}
      title={entry.name}
      draggable
      onDragStart={(event) => dragMedia(event, [entry.path])}
      onClick={(event) => handlers.onActivate(entry, event)}
      onContextMenu={(event) => {
        event.preventDefault();
        handlers.onMenu(entry, event.clientX, event.clientY);
      }}
    >
      <span className="explorer-tile__frame">
        <Picture path={entry.path} kind={entry.kind} visible={visible} width={layout === "list" ? 160 : 320} />
        {duration && <span className="explorer-tile__duration">{duration}</span>}
        {current && (
          <span className="explorer-tile__playing" title={t.nowPlaying}>
            <PlayingEqualizerBars playing={playing} size={14} />
          </span>
        )}
        {!current && watched && (
          <span className="explorer-tile__watched" title={t.watched}>
            <WatchedCheckIcon size={14} />
          </span>
        )}
        {isNew && <span className="explorer-tile__new" title={t.newHere} />}
        {!watched && <WatchProgressBar percent={percent} />}
      </span>
      <span className="explorer-tile__name">{title}</span>
      <span className="explorer-tile__sub">{layout === "list" && duration ? `${duration} · ${sub}` : sub}</span>
    </button>
  );
});
