/**
 * The Explorer: Aura play's home screen. You tell it where your media lives
 * (Add folder, per section) and it groups it: Home, Videos (folders and single
 * videos together; the tabs Folders | All videos are a setting), Music (Songs |
 * Folders), and your playlists. Where you are reads from the section down
 * ("Videos › A good day"), never from a drive.
 *
 * Keyboard: typing anywhere searches, arrows move between tiles, Enter
 * plays or opens, Backspace goes up, Alt+arrows and mouse buttons 4/5 go
 * back and forward. Ctrl+click and Shift+click choose several files to play
 * as a queue or save as a playlist.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { useTranslation } from "../../i18n/LanguageContext";
import { routeKey, useExplorerNav } from "../../hooks/useExplorer";
import { useScrollMemory } from "../../hooks/useScrollMemory";
import { useWatchHistory } from "../../hooks/useWatchHistory";
import { showOsd } from "../../hooks/useOsd";
import {
  baseName,
  folderLabels,
  libraryApi,
  mergeEntries,
  isAudioPath,
  pathKey,
  rootOf,
  stem,
  stepsBelow,
  summaryBatcher,
  type LibraryEntry,
  type LibraryFolder,
  type LibraryFolders,
  type SearchHit,
  type Section,
} from "../../utils/library";
import { libraryText } from "../../utils/libraryText";
import { expandMiniPlayer, isMiniPlayer, isMiniPlayerKey, registerLibrary, setMiniPlayer } from "../../utils/miniPlayer";
import { savedPlaylistStore, type SavedPlaylist } from "../../utils/savedPlaylists";
import { settleListing } from "../../utils/settleListing";
import { useVideoTabs } from "../../utils/videoTabs";
import { CrumbBar, type ExplorerLayout, type ExplorerSort, type TrailStep } from "./CrumbBar";
import { HomeView } from "./HomeView";
import { LibraryRail } from "./LibraryRail";
import { SearchOverlay } from "./SearchOverlay";
import { AskForFolder, SECTION_TABS, SectionHeader, currentTab, offeredTabs, type SectionTab } from "./SectionView";
import { FolderTile, MediaTile, type TileHandlers } from "./Tiles";
import "../../styles/explorer/explorer.css";

const RAIL_KEY = "aura-explorer-rail";
const LAYOUT_KEY = "aura-explorer-layout";
const SORT_KEY = "aura-explorer-sort";
const TAB_KEY = "aura-explorer-tab-";

function saved<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  try {
    const value = localStorage.getItem(key) as T | null;
    return value && allowed.includes(value) ? value : fallback;
  } catch {
    return fallback;
  }
}

function store(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* private mode or full storage: the choice just isn't remembered */
  }
}

function sorted(entries: LibraryEntry[], sort: ExplorerSort): LibraryEntry[] {
  if (sort === "name") return entries;
  const folders = entries.filter((entry) => entry.kind === "directory");
  const files = entries.filter((entry) => entry.kind !== "directory");
  const by = sort === "date" ? (a: LibraryEntry, b: LibraryEntry) => b.modified - a.modified : (a: LibraryEntry, b: LibraryEntry) => b.size - a.size;
  return [...folders, ...[...files].sort(by)];
}

/** Library folders that are not inside another one: nested ones already show through their parent. */
function outerFolders(folders: readonly LibraryFolder[]): LibraryFolder[] {
  const present = folders.filter((folder) => !folder.missing);
  return present.filter((folder) => !present.some((other) => other !== folder && rootOf([other], folder.path) && pathKey(other.path) !== pathKey(folder.path)));
}

interface SectionContent {
  key: string;
  entries: LibraryEntry[];
  truncated: boolean;
}

/** What a section page lists: its folders' contents as one, or every file in them. */
function useSectionContent(section: Section | null, tab: SectionTab, folders: readonly LibraryFolder[], version: number) {
  const roots = useMemo(() => outerFolders(folders).map((folder) => folder.path), [folders]);
  const key = section ? `${section}|${tab}|${version}|${roots.join("\n")}` : "";
  const [content, setContent] = useState<SectionContent | null>(null);
  useEffect(() => {
    if (!section) return;
    let live = true;
    const show = ({ entries, truncated }: Omit<SectionContent, "key">) => {
      if (live) setContent({ key, entries, truncated });
    };
    const readFolders = async (thorough: boolean) => {
      const lists = await Promise.all(roots.map((root) => libraryApi.list(root, section, false, thorough).catch(() => null)));
      return {
        entries: mergeEntries(lists.flatMap((list) => (list ? [list.entries] : []))),
        truncated: lists.some((list) => list?.truncated),
        unsure: lists.some((list) => list?.unsure),
      };
    };
    const load = async () => {
      if (tab !== "folders") {
        show(roots.length ? await libraryApi.all(section) : { entries: [], truncated: false });
        return;
      }
      const found = await readFolders(false);
      show(found);
      void settleListing(found, () => readFolders(true), show, () => live);
    };
    load().catch(() => show({ entries: [], truncated: false }));
    return () => {
      live = false;
    };
    // `key` carries everything this read depends on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return content && content.key === key ? content : null;
}

interface Menu {
  entry: LibraryEntry;
  x: number;
  y: number;
}

/** Focus moves between tiles of one group, and on to the next group at its edges. */
function moveFocus(from: HTMLElement | null, scroller: HTMLElement, key: string) {
  const all = [...scroller.querySelectorAll<HTMLElement>("[data-tile-index]")];
  if (!all.length) return;
  if (!from || !all.includes(from)) {
    all[0].focus();
    return;
  }
  const group = from.parentElement;
  const peers = group ? [...group.querySelectorAll<HTMLElement>(":scope > [data-tile-index]")] : all;
  const at = peers.indexOf(from);
  const columns = Math.max(1, peers.filter((peer) => peer.offsetTop === peers[0].offsetTop).length);
  const step = key === "ArrowLeft" ? -1 : key === "ArrowRight" ? 1 : key === "ArrowUp" ? -columns : key === "ArrowDown" ? columns : 0;
  let target: HTMLElement | undefined;
  if (key === "Home") target = all[0];
  else if (key === "End") target = all[all.length - 1];
  else target = peers[at + step];
  if (!target && step !== 0) {
    const overall = all.indexOf(from);
    target = step > 0 ? all.slice(overall + 1).find((tile) => tile.parentElement !== group) : [...all.slice(0, overall)].reverse().find((tile) => tile.parentElement !== group);
  }
  target?.focus();
  target?.scrollIntoView({ block: "nearest" });
}

export function ExplorerHome({
  active,
  hasMedia,
  mediaPath,
  isPlaying,
  onOpenFile,
  onOpenSettings,
}: {
  active: boolean;
  hasMedia: boolean;
  mediaPath: string;
  isPlaying: boolean;
  onOpenFile: () => void;
  onOpenSettings: () => void;
}) {
  useTranslation();
  const t = libraryText();
  const nav = useExplorerNav(active);
  const route = nav.route;
  const [folders, setFolders] = useState<LibraryFolders | null>(null);
  const [playlists, setPlaylists] = useState<SavedPlaylist[]>([]);
  const [collapsed, setCollapsed] = useState(() => saved(RAIL_KEY, ["wide", "narrow"] as const, "wide") === "narrow");
  const [layout, setLayout] = useState<ExplorerLayout>(() => saved(LAYOUT_KEY, ["grid", "list"] as const, "grid"));
  const [sort, setSort] = useState<ExplorerSort>(() => saved(SORT_KEY, ["name", "date", "size"] as const, "name"));
  const [tabs, setTabs] = useState<Record<Section, SectionTab>>(() => ({
    videos: saved(TAB_KEY + "videos", SECTION_TABS.videos, "folders"),
    music: saved(TAB_KEY + "music", SECTION_TABS.music, "songs"),
  }));
  const [search, setSearch] = useState<string | null>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [selection, setSelection] = useState<string[]>([]);
  const anchor = useRef<number | null>(null);
  const scroller = useRef<HTMLDivElement>(null);

  const loadLibrary = useCallback(() => {
    libraryApi.folders().then(setFolders).catch(() => setFolders({ videos: [], music: [] }));
    savedPlaylistStore.list().then(setPlaylists).catch(() => {});
  }, []);

  useEffect(() => {
    if (!active) return;
    loadLibrary();
    // A folder on a USB stick comes and goes, so look again when the window comes back.
    window.addEventListener("focus", loadLibrary);
    return () => window.removeEventListener("focus", loadLibrary);
  }, [active, loadLibrary]);

  useEffect(() => {
    if (!active) return;
    document.documentElement.dataset.explorer = "open";
    return () => {
      delete document.documentElement.dataset.explorer;
    };
  }, [active]);

  const section: Section | null = route.kind === "home" ? null : route.section;
  const sectionFolders = useMemo(() => (section && folders ? folders[section] : []), [folders, section]);
  const videoTabs = useVideoTabs();
  const offered = section ? offeredTabs(section, videoTabs) : [];
  const tab = section ? currentTab(offered, tabs[section]) : "folders";
  const sectionContent = useSectionContent(route.kind === "section" ? route.section : null, tab, sectionFolders, nav.version);

  const listing = route.kind === "folder" ? nav.listing : null;
  const source = route.kind === "folder" ? listing?.entries : route.kind === "section" ? sectionContent?.entries : undefined;
  const entries = useMemo(() => (source ? sorted(source, sort) : []), [source, sort]);
  const media = useMemo(() => entries.filter((entry) => entry.kind !== "directory"), [entries]);
  const mediaPaths = useMemo(() => media.filter((entry) => entry.kind === "video").map((entry) => entry.path), [media]);
  const progress = useWatchHistory(mediaPaths, active && mediaPaths.length > 0, mediaPath);
  const currentKey = mediaPath ? pathKey(mediaPath) : "";
  const loading = nav.loading || (route.kind === "section" && sectionFolders.length > 0 && !sectionContent);

  useEffect(() => {
    setSelection([]);
    anchor.current = null;
    setMenu(null);
  }, [route, tab]);

  // Back, forward and up open a place where it was left; anything opened afresh starts at the top.
  useScrollMemory(scroller, {
    place: route.kind === "section" ? `${routeKey(route)}#${tab}` : routeKey(route),
    count: nav.visit.count,
    returning: nav.visit.returning,
    ready: !loading,
  });

  /** The section a folder belongs to: the one on screen, else the one whose folder holds it. */
  const sectionFor = useCallback(
    (path: string): Section => {
      if (section) return section;
      if (folders && !rootOf(folders.videos, path) && rootOf(folders.music, path)) return "music";
      return "videos";
    },
    [folders, section],
  );

  const openFolder = useCallback((path: string) => void nav.go({ kind: "folder", section: sectionFor(path), path }), [nav, sectionFor]);
  const goSection = useCallback((to: Section) => void nav.go({ kind: "section", section: to }), [nav]);

  /** Songs keep you in the library with the mini card; a film opens the full player. */
  const play = useCallback(async (path: string) => {
    const song = isAudioPath(path);
    if (song) setMiniPlayer(true);
    try {
      await libraryApi.open(path);
      if (!song && isMiniPlayer()) await expandMiniPlayer();
    } catch (error) {
      showOsd(String(error), { isError: true });
    }
  }, []);

  const handlers: TileHandlers = useMemo(
    () => ({
      onActivate: (entry, event) => {
        setMenu(null);
        if (entry.kind === "directory") {
          openFolder(entry.path);
          return;
        }
        const index = media.findIndex((item) => item.path === entry.path);
        if (event.ctrlKey || event.metaKey) {
          setSelection((current) => (current.includes(entry.path) ? current.filter((path) => path !== entry.path) : [...current, entry.path]));
          anchor.current = index;
          return;
        }
        if (event.shiftKey && index >= 0) {
          const from = anchor.current ?? index;
          const [low, high] = from < index ? [from, index] : [index, from];
          setSelection(media.slice(low, high + 1).map((item) => item.path));
          return;
        }
        setSelection([]);
        play(entry.path);
      },
      onMenu: (entry, x, y) => setMenu({ entry, x, y }),
    }),
    [media, openFolder, play],
  );

  const addFolder = useCallback(
    async (to: Section) => {
      let folder: string | string[] | null = null;
      try {
        folder = await open({ directory: true, multiple: false, title: t.addFolderTo[to] });
      } catch {
        return; // the dialog was closed
      }
      if (typeof folder !== "string") return;
      try {
        await libraryApi.addFolder(to, folder);
        showOsd(t.added(baseName(folder)));
        loadLibrary();
        if (route.kind === "home") goSection(to);
      } catch (error) {
        showOsd(String(error), { isError: true });
      }
    },
    [goSection, loadLibrary, route.kind, t],
  );

  const removeFolder = useCallback(
    async (from: Section, folder: LibraryFolder) => {
      try {
        await libraryApi.removeFolder(from, folder.path);
        loadLibrary();
        if (route.kind === "folder" && rootOf([folder], route.path)) goSection(from);
      } catch (error) {
        showOsd(String(error), { isError: true });
      }
    },
    [goSection, loadLibrary, route],
  );

  const up = useCallback(() => {
    if (route.kind === "section") void nav.go({ kind: "home" });
    if (route.kind !== "folder") return;
    const root = rootOf(sectionFolders, route.path);
    const parent = listing?.parent;
    // A library folder's contents live on the section page, so that is one step up from it and its children.
    if (!root || !parent || pathKey(root.path) === pathKey(route.path) || pathKey(root.path) === pathKey(parent)) goSection(route.section);
    else void nav.go({ kind: "folder", section: route.section, path: parent });
  }, [goSection, listing, nav, route, sectionFolders]);

  const trail: TrailStep[] = useMemo(() => {
    if (route.kind === "home") return [{ name: t.home }];
    const head: TrailStep = { name: t.section[route.section], onClick: () => goSection(route.section) };
    if (route.kind === "section") return [{ name: head.name }];
    const root = rootOf(sectionFolders, route.path);
    const below = root ? stepsBelow(root.path, route.path) : [];
    const steps = below.length ? below : [{ name: root?.name ?? baseName(route.path), path: route.path }];
    return [
      head,
      ...steps.map((step, index) => ({
        name: step.name,
        onClick: index === steps.length - 1 ? undefined : () => openFolder(step.path),
      })),
    ];
  }, [goSection, openFolder, route, sectionFolders, t]);

  const choose = useCallback(
    (hit: SearchHit) => {
      setSearch(null);
      if (hit.kind === "directory") void nav.go({ kind: "folder", section: rootOf(folders?.music ?? [], hit.path) && !rootOf(folders?.videos ?? [], hit.path) ? "music" : "videos", path: hit.path });
      else play(hit.path);
    },
    [folders, nav, play],
  );

  const chosenPaths = useCallback(() => media.filter((entry) => selection.includes(entry.path)).map((entry) => entry.path), [media, selection]);

  const playSelection = useCallback(() => {
    const paths = chosenPaths();
    if (paths.length) libraryApi.playPaths(paths, 0).catch((error) => showOsd(String(error), { isError: true }));
    setSelection([]);
  }, [chosenPaths]);

  const saveSelection = useCallback(async () => {
    const paths = chosenPaths();
    const name = route.kind === "folder" ? baseName(route.path) : route.kind === "section" ? t.section[route.section] : stem(paths[0] ?? "");
    try {
      await savedPlaylistStore.save({ id: null, name, paths });
      showOsd(t.savedPlaylist(name));
      setSelection([]);
      loadLibrary();
    } catch (error) {
      showOsd(String(error), { isError: true });
    }
  }, [chosenPaths, loadLibrary, route, t]);

  // Keys that belong to the Explorer while it is on screen.
  useEffect(() => {
    if (!active) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || search !== null) return;
      // The mini player's own key goes to the player, not to search.
      if (hasMedia && isMiniPlayerKey(event)) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      const editing =
        target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement || target?.isContentEditable;
      if (editing) return;
      if (target?.closest(".modal, .modal--settings, .settings-side-panel, .context-menu, .color-picker-modal, [role='dialog'], [role='listbox'], [role='combobox']")) return;
      if (document.body.classList.contains("settings-open")) return;
      const own = () => {
        event.preventDefault();
        event.stopPropagation();
      };
      if (event.altKey && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
        own();
        void (event.key === "ArrowLeft" ? nav.back() : nav.forward());
        return;
      }
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key === "Escape" && (menu || selection.length)) {
        own();
        setMenu(null);
        setSelection([]);
        return;
      }
      if (event.key === "Backspace") {
        own();
        up();
        return;
      }
      if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(event.key) && scroller.current) {
        own();
        moveFocus(target?.closest<HTMLElement>("[data-tile-index]") ?? null, scroller.current, event.key);
        return;
      }
      if ((event.key === "Enter" || event.key === " ") && target?.closest(".explorer button")) {
        // The focused control's own click runs; the player must not also take the key.
        event.stopPropagation();
        return;
      }
      if (event.key.length === 1 && event.key !== " ") {
        own();
        setSearch(event.key);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [active, hasMedia, menu, nav, search, selection.length, up]);

  useEffect(() => {
    if (!menu) return;
    const close = (event: MouseEvent) => {
      if (!(event.target instanceof Element && event.target.closest(".explorer-menu"))) setMenu(null);
    };
    window.addEventListener("mousedown", close, true);
    return () => window.removeEventListener("mousedown", close, true);
  }, [menu]);

  /** A folder in the menu that is itself in the library, with the section it is in. */
  const menuRoot = useMemo(() => {
    if (!menu || menu.entry.kind !== "directory" || !folders) return null;
    const key = pathKey(menu.entry.path);
    for (const where of ["videos", "music"] as const) {
      const folder = folders[where].find((item) => pathKey(item.path) === key);
      if (!folder) continue;
      // Named as Home's tiles name it, so two folders called "Videos" can be told apart.
      const seen = new Set<string>();
      const present = [...folders.videos, ...folders.music].filter((item) => !item.missing && !seen.has(item.path) && seen.add(item.path));
      return { section: where, folder, label: folderLabels(present).get(folder.path) ?? folder.name };
    }
    return null;
  }, [folders, menu]);

  const truncated = route.kind === "folder" ? listing?.truncated : sectionContent?.truncated;
  const listsFiles = route.kind !== "home";
  const showAsk = route.kind === "section" && folders !== null && sectionFolders.length === 0;

  return (
    <div className="explorer" ref={registerLibrary} data-rail={collapsed ? "narrow" : "wide"} aria-hidden={!active || undefined}>
      <LibraryRail
        current={section}
        playlists={playlists}
        collapsed={collapsed}
        onToggle={() => {
          setCollapsed((value) => !value);
          store(RAIL_KEY, collapsed ? "wide" : "narrow");
        }}
        onHome={() => void nav.go({ kind: "home" })}
        onSection={goSection}
        onSettings={onOpenSettings}
        onPlaylist={(playlist) => {
          savedPlaylistStore.play(playlist.id, 0).catch((error) => showOsd(String(error), { isError: true }));
        }}
      />

      <main className="explorer__main">
        <CrumbBar
          trail={trail}
          canGoBack={nav.canGoBack}
          canGoForward={nav.canGoForward}
          canGoUp={route.kind !== "home"}
          viewTools={listsFiles && !showAsk}
          layout={layout}
          sort={sort}
          onBack={() => void nav.back()}
          onForward={() => void nav.forward()}
          onUp={up}
          onRefresh={() => {
            for (const entry of entries) if (entry.kind === "directory") summaryBatcher.forget(entry.path);
            loadLibrary();
            void nav.refresh();
          }}
          onSearch={() => setSearch("")}
          onLayout={(value) => {
            setLayout(value);
            store(LAYOUT_KEY, value);
          }}
          onSort={(value) => {
            setSort(value);
            store(SORT_KEY, value);
          }}
        />

        <div className="explorer__scroll" ref={scroller} data-loading={loading || undefined}>
          {nav.error && <p className="explorer-note explorer-note--error">{t.cannotOpen}</p>}

          {route.kind === "home" && <HomeView folders={folders} handlers={handlers} onPlay={play} onAdd={(to) => void addFolder(to)} />}

          {route.kind === "section" && (
            <SectionHeader
              section={route.section}
              tabs={offered}
              tab={tab}
              onTab={(value) => {
                setTabs((current) => ({ ...current, [route.section]: value }));
                store(TAB_KEY + route.section, value);
              }}
              onAdd={() => void addFolder(route.section)}
            />
          )}

          {showAsk && route.kind === "section" && <AskForFolder sections={[route.section]} onAdd={(to) => void addFolder(to)} />}

          {listsFiles && !showAsk && (
            <EntryTiles
              entries={entries}
              media={media}
              layout={layout}
              handlers={handlers}
              progress={progress}
              currentKey={currentKey}
              isPlaying={isPlaying}
              lastSeen={listing?.lastSeen ?? 0}
              selection={selection}
              empty={
                (route.kind === "folder" && listing) || sectionContent
                  ? route.kind === "section"
                    ? t.nothingHere[route.section]
                    : t.nothingPlayable
                  : null
              }
            />
          )}

          {listsFiles && truncated && <p className="explorer-note">{t.truncated(entries.length)}</p>}
        </div>

        {selection.length > 0 && (
          <div className="explorer-selection" role="toolbar">
            <span>{t.selected(selection.length)}</span>
            <button type="button" className="explorer-selection__primary" onClick={playSelection}>
              {t.playThese}
            </button>
            <button type="button" onClick={() => void saveSelection()}>
              {t.saveAsPlaylist}
            </button>
            <button type="button" onClick={() => setSelection([])}>
              {t.clearSelection}
            </button>
          </div>
        )}
      </main>

      {search !== null && <SearchOverlay initial={search} onClose={() => setSearch(null)} onPick={choose} />}

      {menu && (
        <div
          className="explorer-menu"
          role="menu"
          style={{ left: Math.min(menu.x, window.innerWidth - 260), top: Math.min(menu.y, window.innerHeight - 200) }}
        >
          {menu.entry.kind === "directory" ? (
            <>
              <button type="button" role="menuitem" onClick={() => { setMenu(null); openFolder(menu.entry.path); }}>
                {t.openFolder}
              </button>
              {menuRoot && (
                <button type="button" role="menuitem" onClick={() => { setMenu(null); void removeFolder(menuRoot.section, menuRoot.folder); }}>
                  {t.removeFolder(menuRoot.label)}
                </button>
              )}
            </>
          ) : (
            <>
              <button type="button" role="menuitem" onClick={() => { setMenu(null); play(menu.entry.path); }}>
                {t.play}
              </button>
              {hasMedia && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenu(null);
                    libraryApi
                      .playNext(menu.entry.path)
                      .then(() => showOsd(t.addedNext(stem(menu.entry.path))))
                      .catch((error) => showOsd(String(error), { isError: true }));
                  }}
                >
                  {t.playNext}
                </button>
              )}
              <button type="button" role="menuitem" onClick={() => { setMenu(null); void invoke("toggle_mediainfo_window", { path: menu.entry.path }).catch(() => {}); }}>
                {t.mediaInfo}
              </button>
            </>
          )}
          <button type="button" role="menuitem" onClick={() => { setMenu(null); libraryApi.reveal(menu.entry.path).catch(() => {}); }}>
            {t.showInExplorer}
          </button>
        </div>
      )}

      {route.kind === "home" && !hasMedia && (
        <button type="button" className="explorer-open" onClick={onOpenFile}>
          {t.openFile}
        </button>
      )}
    </div>
  );
}

/** A page's folders, then its films and songs, as one run of tiles in the chosen view. */
function EntryTiles({
  entries,
  media,
  layout,
  handlers,
  progress,
  currentKey,
  isPlaying,
  lastSeen,
  selection,
  empty,
}: {
  entries: LibraryEntry[];
  media: LibraryEntry[];
  layout: ExplorerLayout;
  handlers: TileHandlers;
  progress: Record<string, { progress_percent?: number } | undefined>;
  currentKey: string;
  isPlaying: boolean;
  lastSeen: number;
  selection: string[];
  /** What to say when the page has loaded and holds nothing; null while it loads. */
  empty: string | null;
}) {
  const folders = entries.filter((entry) => entry.kind === "directory");
  if (!folders.length && !media.length) return empty ? <p className="explorer-note">{empty}</p> : null;
  return (
    <div className={layout === "list" ? "explorer-list" : "explorer-grid"} data-tile-group="entries">
      {folders.map((entry, index) => (
        <FolderTile key={entry.path} entry={entry} index={index} handlers={handlers} layout={layout} />
      ))}
      {media.map((entry, index) => (
        <MediaTile
          key={entry.path}
          entry={entry}
          index={folders.length + index}
          handlers={handlers}
          layout={layout}
          percent={progress[entry.path]?.progress_percent ?? 0}
          current={pathKey(entry.path) === currentKey}
          playing={isPlaying}
          isNew={lastSeen > 0 && entry.modified > lastSeen}
          selected={selection.includes(entry.path)}
        />
      ))}
    </div>
  );
}
