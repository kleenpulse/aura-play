/**
 * The Explorer's data side: what the backend's library commands return, small
 * caches in front of them, and the tile picture loader.
 *
 * Pictures and tags are asked for only for what is on screen. Requests made
 * within a few milliseconds of each other travel in one batch, and tile
 * pictures are fetched newest first, so the tiles in view win over ones that
 * scrolled past. Pictures become blob: URLs, the same way the timeline preview
 * shows its frames, so no file access is opened to the web layer.
 */
import { invoke } from "@tauri-apps/api/core";

export type LibraryKind = "directory" | "video" | "audio";

export interface LibraryEntry {
  name: string;
  path: string;
  kind: LibraryKind;
  size: number;
  /** ms since 1970 */
  modified: number;
}

export interface LibraryListing {
  path: string;
  parent: string | null;
  entries: LibraryEntry[];
  truncated: boolean;
  /** When this folder was opened before this visit, ms; 0 = never. */
  lastSeen: number;
  /** Whether some of the folders belong here is a guess; a thorough list settles it. */
  unsure: boolean;
}

export interface FolderSummary {
  path: string;
  videos: number;
  audio: number;
  folders: number;
  capped: boolean;
  samples: string[];
  newest: number;
}

export type Section = "videos" | "music";

export interface LibraryFolder {
  path: string;
  name: string;
  missing: boolean;
}

export interface LibraryFolders {
  videos: LibraryFolder[];
  music: LibraryFolder[];
}

export interface SectionMedia {
  entries: LibraryEntry[];
  truncated: boolean;
}

export interface MediaMeta {
  duration: number;
  title: string;
  artist: string;
  album: string;
  hasCover: boolean;
  hasVideo: boolean;
}

export interface RecentItem {
  path: string;
  position: number;
  duration: number;
  completed: boolean;
  watchedAt: number;
}

export interface SearchHit {
  name: string;
  path: string;
  kind: LibraryKind;
  score: number;
}

// ─── Paths ─────────────────────────────────────────────

export function baseName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const cut = Math.max(trimmed.lastIndexOf("\\"), trimmed.lastIndexOf("/"));
  const name = cut >= 0 ? trimmed.slice(cut + 1) : trimmed;
  return name || path;
}

export function stem(path: string): string {
  const name = baseName(path);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}

export function parentOf(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const cut = Math.max(trimmed.lastIndexOf("\\"), trimmed.lastIndexOf("/"));
  if (cut < 0) return "";
  const parent = trimmed.slice(0, cut);
  return /^[a-z]:$/i.test(parent) ? `${parent}\\` : parent;
}

/** Windows paths compare without case; others as written. */
export function pathKey(path: string): string {
  let clean = path.replace(/\\/g, "/").replace(/^\/\/\?\/UNC\//i, "//").replace(/^\/\/\?\//, "");
  if (clean.length > 3) clean = clean.replace(/\/+$/, "");
  return /^[a-z]:(\/|$)/i.test(clean) || clean.startsWith("//") ? clean.toLowerCase() : clean;
}

export interface Crumb {
  name: string;
  path: string;
}

/**
 * The steps from a library folder down to a folder inside it, each with the
 * path it leads to: root "D:\Anime", path "D:\Anime\Show\S2" → Show › S2.
 * A path outside the root gives no steps.
 */
export function stepsBelow(root: string, path: string): Crumb[] {
  const base = pathKey(root);
  const here = pathKey(path);
  if (here === base || !here.startsWith(base.endsWith("/") ? base : base + "/")) return [];
  const separator = path.includes("\\") ? "\\" : "/";
  let current = root.replace(/[\\/]+$/, "");
  const rest = path.slice(current.length).split(/[\\/]+/).filter(Boolean);
  const steps: Crumb[] = [];
  for (const part of rest) {
    current = current + separator + part;
    steps.push({ name: part, path: current });
  }
  return steps;
}

/** The library folder a path sits in (the deepest one, when folders nest), or null. */
export function rootOf(folders: readonly LibraryFolder[], path: string): LibraryFolder | null {
  const here = pathKey(path);
  let best: LibraryFolder | null = null;
  for (const folder of folders) {
    const base = pathKey(folder.path);
    const inside = here === base || here.startsWith(base.endsWith("/") ? base : `${base}/`);
    if (inside && (!best || base.length > pathKey(best.path).length)) best = folder;
  }
  return best;
}

/**
 * What to call each library folder. A name used once is just the name; two
 * folders both called "Videos" get their drive, "Videos (C:)" and
 * "Videos (D:)", or their parent folder when they share a drive.
 */
export function folderLabels(folders: readonly LibraryFolder[]): Map<string, string> {
  const counts = new Map<string, number>();
  for (const folder of folders) counts.set(folder.name.toLowerCase(), (counts.get(folder.name.toLowerCase()) ?? 0) + 1);
  const drives = new Map<string, Set<string>>();
  const driveOf = (path: string) => /^([a-z]:)/i.exec(path)?.[1].toUpperCase() ?? "";
  for (const folder of folders) {
    const key = folder.name.toLowerCase();
    drives.set(key, (drives.get(key) ?? new Set()).add(driveOf(folder.path)));
  }
  const labels = new Map<string, string>();
  for (const folder of folders) {
    const key = folder.name.toLowerCase();
    if ((counts.get(key) ?? 0) < 2) {
      labels.set(folder.path, folder.name);
      continue;
    }
    const drive = driveOf(folder.path);
    const apart = drive && (drives.get(key)?.size ?? 0) === (counts.get(key) ?? 0) ? drive : baseName(parentOf(folder.path));
    labels.set(folder.path, apart ? `${folder.name} (${apart})` : folder.name);
  }
  return labels;
}

const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/**
 * Several library folders shown as one, the way a section's Folders tab
 * reads: folders first, then files, each in the order people count
 * (ep 2 before ep 10). A file reached through two nested folders shows once.
 */
export function mergeEntries(lists: readonly LibraryEntry[][]): LibraryEntry[] {
  const seen = new Set<string>();
  const all: LibraryEntry[] = [];
  for (const list of lists) {
    for (const entry of list) {
      const key = pathKey(entry.path);
      if (seen.has(key)) continue;
      seen.add(key);
      all.push(entry);
    }
  }
  const rank = (entry: LibraryEntry) => (entry.kind === "directory" ? 0 : 1);
  return all.sort((a, b) => rank(a) - rank(b) || byName.compare(a.name, b.name));
}

// ─── Formatting ────────────────────────────────────────

export function clock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "";
  const whole = Math.floor(seconds);
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
}

export function bytes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let size = value;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit++;
  }
  return `${size >= 100 || unit === 0 ? Math.round(size) : size.toFixed(1)} ${units[unit]}`;
}

// ─── Batched lookups ───────────────────────────────────

/**
 * Collects keys asked for within `delay` ms and sends them in one call.
 * Answers are cached for the session; a key the backend skipped stays
 * undefined and is not asked again until `forget`.
 */
export function createBatcher<T>(load: (keys: string[]) => Promise<Map<string, T>>, max = 200, delay = 30) {
  const cache = new Map<string, T | null>();
  const waiting = new Map<string, Array<(value: T | undefined) => void>>();
  let timer: ReturnType<typeof setTimeout> | null = null;

  const flush = () => {
    timer = null;
    const keys = [...waiting.keys()].slice(0, max);
    const callbacks = keys.map((key) => [key, waiting.get(key) ?? []] as const);
    for (const key of keys) waiting.delete(key);
    if (waiting.size) timer = setTimeout(flush, delay);
    load(keys)
      .then((found) => {
        for (const [key, list] of callbacks) {
          const value = found.get(key);
          cache.set(key, value ?? null);
          for (const done of list) done(value);
        }
      })
      .catch(() => {
        for (const [, list] of callbacks) for (const done of list) done(undefined);
      });
  };

  return {
    peek(key: string): T | undefined {
      return cache.get(key) ?? undefined;
    },
    get(key: string): Promise<T | undefined> {
      if (cache.has(key)) return Promise.resolve(cache.get(key) ?? undefined);
      return new Promise((resolve) => {
        const list = waiting.get(key);
        if (list) list.push(resolve);
        else waiting.set(key, [resolve]);
        if (!timer) timer = setTimeout(flush, delay);
      });
    },
    forget(key?: string) {
      if (key === undefined) cache.clear();
      else cache.delete(key);
    },
  };
}

export const metaBatcher = createBatcher<MediaMeta>(async (paths) => {
  const found = await invoke<Record<string, MediaMeta>>("library_meta", { paths });
  return new Map(Object.entries(found));
});

export const summaryBatcher = createBatcher<FolderSummary>(async (paths) => {
  const found = await invoke<FolderSummary[]>("library_folder_summaries", { paths });
  return new Map(paths.map((path, index) => [path, found[index]] as const).filter(([, value]) => value));
});

// ─── Tile pictures ─────────────────────────────────────

export interface TileRequest {
  path: string;
  /** A moment of the film; empty = the backend's choice. */
  seconds?: number;
  width?: number;
  square?: boolean;
}

const MAX_TILES = 800;
const MAX_IN_FLIGHT = 4;
/** URL, or null for "this file has no picture". */
const tiles = new Map<string, string | null>();
const tileWaiters = new Map<string, Array<(url: string | null) => void>>();

interface TileJob {
  key: string;
  request: TileRequest;
  id: number;
  started: boolean;
  wanted: number;
}

const jobs = new Map<string, TileJob>();
let order: string[] = [];
let inFlight = 0;
let nextId = 1;

export function tileKey(request: TileRequest): string {
  const seconds = request.seconds === undefined ? "" : Math.round(request.seconds);
  return `${request.path}|${seconds}|${request.width ?? 320}|${request.square ? 1 : 0}`;
}

function remember(key: string, url: string | null) {
  tiles.delete(key);
  tiles.set(key, url);
  while (tiles.size > MAX_TILES) {
    const oldest = tiles.keys().next().value as string;
    const stale = tiles.get(oldest);
    tiles.delete(oldest);
    if (stale) URL.revokeObjectURL(stale);
  }
}

function settle(key: string, url: string | null) {
  const list = tileWaiters.get(key) ?? [];
  tileWaiters.delete(key);
  for (const done of list) done(url);
}

function pump() {
  while (inFlight < MAX_IN_FLIGHT && order.length) {
    // Newest request first: the tiles just scrolled into view.
    const key = order.pop() as string;
    const job = jobs.get(key);
    if (!job || job.started) continue;
    job.started = true;
    inFlight++;
    const { request, id } = job;
    invoke<ArrayBuffer>("library_tile", {
      path: request.path,
      seconds: request.seconds ?? null,
      width: request.width ?? 320,
      square: request.square ?? false,
      requestId: id,
    })
      .then((buffer) => {
        const url = URL.createObjectURL(new Blob([buffer], { type: "image/jpeg" }));
        remember(key, url);
        settle(key, url);
      })
      .catch((error) => {
        const text = String(error);
        if (text.includes("CANCELLED")) {
          // Scrolled away and back while being cancelled: ask again for whoever still wants it.
          const again = jobs.get(key);
          if (again && again.wanted > 0) {
            jobs.delete(key);
            const list = tileWaiters.get(key) ?? [];
            tileWaiters.delete(key);
            jobs.set(key, { key, request, id: nextId++, started: false, wanted: again.wanted });
            tileWaiters.set(key, list);
            order.push(key);
          } else {
            settle(key, null);
          }
          return;
        }
        // A file without a picture, or one that could not be read: show its icon.
        remember(key, null);
        settle(key, null);
      })
      .finally(() => {
        if (jobs.get(key)?.id === id) jobs.delete(key);
        inFlight--;
        pump();
      });
  }
}

export function peekTile(request: TileRequest): string | null | undefined {
  return tiles.get(tileKey(request));
}

/** Resolves to a blob URL, or null when the file has no picture or the request was dropped. */
export function loadTile(request: TileRequest): Promise<string | null> {
  const key = tileKey(request);
  if (tiles.has(key)) return Promise.resolve(tiles.get(key) ?? null);
  return new Promise((resolve) => {
    const list = tileWaiters.get(key);
    if (list) list.push(resolve);
    else tileWaiters.set(key, [resolve]);
    const job = jobs.get(key);
    if (job) {
      job.wanted++;
      if (!job.started) {
        order = order.filter((item) => item !== key);
        order.push(key);
      }
    } else {
      jobs.set(key, { key, request, id: nextId++, started: false, wanted: 1 });
      order.push(key);
    }
    pump();
  });
}

/** A tile left the screen: drop its request if nobody else wants it. */
export function releaseTile(request: TileRequest): void {
  const key = tileKey(request);
  const job = jobs.get(key);
  if (!job) return;
  job.wanted--;
  if (job.wanted > 0) return;
  if (job.started) {
    void invoke("library_tile_cancel", { requestIds: [job.id] }).catch(() => {});
  } else {
    jobs.delete(key);
    order = order.filter((item) => item !== key);
    settle(key, null);
  }
}

// ─── Commands ──────────────────────────────────────────

export const libraryApi = {
  /** Leaves out folders that hold nothing for `section`. A `thorough` list takes the time it needs to be sure. */
  list: (path: string, section: Section, markSeen = true, thorough = false) =>
    invoke<LibraryListing>("library_list", { path, section, markSeen, thorough }),
  folders: () => invoke<LibraryFolders>("library_folders"),
  addFolder: (section: Section, path: string) => invoke<string[]>("library_add_folder", { section, path }),
  removeFolder: (section: Section, path: string) => invoke<string[]>("library_remove_folder", { section, path }),
  all: (section: Section) => invoke<SectionMedia>("library_all", { section }),
  recent: (limit = 24) => invoke<RecentItem[]>("library_recent", { limit }),
  search: (query: string, limit = 60) => invoke<SearchHit[]>("library_search", { query, limit }),
  playPaths: (paths: string[], index: number) => invoke<void>("play_paths", { paths, index }),
  playNext: (path: string) => invoke<void>("play_next", { path }),
  open: (path: string) => invoke<void>("open_file", { path }),
  reveal: (path: string) => invoke<void>("library_reveal", { path }),
};

/** A recent item worth resuming: started, not finished. */
export function isResumable(item: RecentItem): boolean {
  if (item.completed || item.position < 10) return false;
  return item.duration <= 0 || item.position < item.duration - 10;
}

const AUDIO_EXTENSIONS = /\.(mp3|flac|m4a|aac|ogg|oga|opus|wav|wma|alac|ape|aiff?|dsf|dff|wv|mka|ac3|dts|mpc|tta)$/i;

/** Songs get square covers; everything else is treated as a film. */
export function isAudioPath(path: string): boolean {
  return AUDIO_EXTENSIONS.test(path);
}
