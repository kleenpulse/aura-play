//! The library behind the home screen: the folders the viewer added under
//! Videos and Music, and what is in them.
//!
//! Lists a folder with sizes and dates, sums up folders for their tiles, lists
//! every video or song under a section's folders, makes tile pictures through
//! ffmpeg, reads a few tags through MediaInfo, lists what was watched lately,
//! searches the library's folders, and plays a list of files as a queue that
//! is not saved.
//!
//! It only reads the disk, apart from its own settings (`config/library.json`)
//! and tile cache (`data/cache/library`). Paths that come from the interface
//! are treated as untrusted: every list is capped and every file is checked
//! before ffmpeg or MediaInfo sees it.

use super::explorer::{file_kind, DirectoryEntryKind};
use super::look_inside::look_inside;
use super::types::{get_config_dir, get_data_dir, natural_cmp, write_atomic, PlayerState};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet, VecDeque};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, LazyLock, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{Emitter, Manager};

const MAX_LIST_ENTRIES: usize = 20_000;
const SUMMARY_CAP: usize = 2_000;
const SUMMARY_SAMPLES: usize = 4;
const MAX_BATCH: usize = 200;
const MAX_FOLDERS: usize = 64;
const MAX_SEEN: usize = 2_000;
const MAX_QUEUE: usize = 10_000;
const MAX_META_CACHE: usize = 20_000;
const TILE_JOBS: usize = 2;
const MAX_COVER_FILE: u64 = 32 * 1024 * 1024;
const SEARCH_DEPTH: usize = 8;
const SEARCH_MAX_ITEMS: usize = 100_000;
const SEARCH_BUILD_BUDGET: Duration = Duration::from_secs(6);
const SEARCH_INDEX_TTL: Duration = Duration::from_secs(120);
/// How long one listing may spend looking inside folders for something to play.
const LOOK_INSIDE_BUDGET: Duration = Duration::from_millis(1_500);
/// The same for the second, thorough look, which no page waits for.
const THOROUGH_BUDGET: Duration = Duration::from_secs(30);
/// From this size on, a `.ts` file may be a recording that was cut off part way through a packet.
const CUT_OFF_STREAM: u64 = 64 * 1024;
/// Source files hardly ever reach this size.
const FILM_SIZE: u64 = 8 * 1024 * 1024;
/// A tile frame comes from this share of the film, so it skips logos and titles.
const TILE_SHARE: f64 = 0.12;
const TILE_MAX_SECONDS: f64 = 90.0;
/// Bump when the tile size, frame choice or encoding changes.
const TILE_VERSION: &[u8] = b"aura-tile-v1";
const COVER_NAMES: [&str; 8] = [
    "cover.jpg", "cover.png", "folder.jpg", "folder.png", "front.jpg", "front.png", "album.jpg", "albumartsmall.jpg",
];

// ─── Paths and small helpers ───────────────────────────

fn millis(time: std::io::Result<SystemTime>) -> u64 {
    time.ok()
        .and_then(|value| value.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |value| value.as_millis() as u64)
}

fn now_millis() -> u64 {
    millis(Ok(SystemTime::now()))
}

/// Hidden and system entries (`$Recycle.Bin`, `System Volume Information`) are not media.
#[cfg(windows)]
pub(super) fn hidden(name: &str, metadata: &fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    name.starts_with('$') || metadata.file_attributes() & 0x6 != 0
}
#[cfg(not(windows))]
pub(super) fn hidden(name: &str, _: &fs::Metadata) -> bool {
    name.starts_with('.')
}

fn entry_metadata(entry: &fs::DirEntry) -> Option<fs::Metadata> {
    let file_type = entry.file_type().ok()?;
    // Follow links and junctions so they can be browsed like the folders they point at.
    if file_type.is_symlink() { entry.path().metadata().ok() } else { entry.metadata().ok() }
}

/// What a file is by its name alone.
pub(super) fn kind_by_name(path: &Path) -> Option<DirectoryEntryKind> {
    match file_kind(path.extension()?.to_str()?)? {
        kind @ (DirectoryEntryKind::Video | DirectoryEntryKind::Audio) => Some(kind),
        _ => None,
    }
}

/// `.ts` and `.mts` are also TypeScript's extensions.
pub(super) fn name_is_shared(path: &Path) -> bool {
    path.extension().is_some_and(|extension| ["ts", "mts"].iter().any(|known| extension.eq_ignore_ascii_case(known)))
}

/// Whether a size is a whole number of packets, as a stream's is unless it was cut off.
fn whole_packets(size: u64) -> bool {
    [188, 192].iter().any(|packet| size >= 4 * packet && size % packet == 0)
}

/// Whether a `.ts` or `.mts` file can be a film, by its name and size. This
/// rules out nearly every source file without opening it, which an antivirus
/// can make slow.
pub(super) fn may_be_stream(path: &Path, size: u64) -> bool {
    // TypeScript's declaration files, `name.d.ts`, can be megabytes long.
    let declaration = path.file_stem().is_some_and(|stem| stem.to_string_lossy().ends_with(".d"));
    size >= FILM_SIZE || (!declaration && (size >= CUT_OFF_STREAM || whole_packets(size)))
}

/// Whether such a file most likely is a film, by its size.
pub(super) fn most_likely_stream(size: u64) -> bool {
    size >= FILM_SIZE || (size >= CUT_OFF_STREAM && whole_packets(size))
}

/// Whether a file holds MPEG transport packets: a sync byte every 188 bytes, or
/// every 192 in camera files. A file that cannot be read keeps the benefit of
/// the doubt.
pub(super) fn is_transport_stream(path: &Path) -> bool {
    const SYNC: u8 = 0x47;
    let mut head = Vec::with_capacity(1024);
    let read = fs::File::open(path).and_then(|file| file.take(1024).read_to_end(&mut head));
    if read.is_err() {
        return true;
    }
    [188, 192].iter().any(|&packet| {
        (0..packet).any(|start| (0..4).all(|index| head.get(start + index * packet) == Some(&SYNC)))
    })
}

/// What a file is: by its name, and by what is in it where the name can mean two things.
fn media_kind(path: &Path, size: u64) -> Option<DirectoryEntryKind> {
    kind_by_name(path).filter(|_| !name_is_shared(path) || (may_be_stream(path, size) && is_transport_stream(path)))
}

/// Whether a path leads to a film or song on disk.
fn is_media_file(path: &Path) -> bool {
    fs::metadata(path).is_ok_and(|metadata| metadata.is_file() && media_kind(path, metadata.len()).is_some())
}

/// History keys are lowercased; this finds the spelling the disk uses.
fn real_case(path: &str) -> Option<String> {
    let canonical = fs::canonicalize(path).ok()?;
    let text = canonical.to_string_lossy();
    let plain = if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = text.strip_prefix(r"\\?\") {
        rest.to_owned()
    } else {
        text.into_owned()
    };
    Some(plain)
}

fn seen_key(path: &str) -> String {
    super::history::normalize_history_path(path)
}

fn clean_paths(paths: Vec<String>, cap: usize) -> Vec<String> {
    paths.into_iter().filter(|path| !path.trim().is_empty() && path.len() < 4096).take(cap).collect()
}

async fn blocking<T: Send + 'static>(work: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work).await.map_err(|error| error.to_string())?
}

// ─── Settings: the library's folders and last visits ───

/// Which part of the library a folder belongs to.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Section {
    Videos,
    Music,
}

impl Section {
    fn kind(self) -> DirectoryEntryKind {
        match self {
            Section::Videos => DirectoryEntryKind::Video,
            Section::Music => DirectoryEntryKind::Audio,
        }
    }
}

#[derive(Debug, Default, Serialize, Deserialize, PartialEq)]
struct LibraryStore {
    /// Folders the viewer added under Videos.
    #[serde(default)]
    videos: Vec<String>,
    /// Folders the viewer added under Music.
    #[serde(default)]
    music: Vec<String>,
    /// Folder (history-style key) → when it was last opened, in ms.
    #[serde(default)]
    seen: HashMap<String, u64>,
}

impl LibraryStore {
    fn folders(&mut self, section: Section) -> &mut Vec<String> {
        match section {
            Section::Videos => &mut self.videos,
            Section::Music => &mut self.music,
        }
    }
}

static STORE_LOCK: Mutex<()> = Mutex::new(());

fn store_path() -> Result<PathBuf, String> {
    Ok(get_config_dir()?.join("library.json"))
}

fn read_store(path: &Path) -> LibraryStore {
    let mut store: LibraryStore = fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default();
    for folders in [&mut store.videos, &mut store.music] {
        folders.retain(|folder| !folder.trim().is_empty() && folder.len() < 4096);
        folders.truncate(MAX_FOLDERS);
    }
    store
}

fn write_store(path: &Path, store: &LibraryStore) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    let bytes = serde_json::to_vec_pretty(store).map_err(|error| error.to_string())?;
    write_atomic(path, &bytes, false)
}

fn change_store<T>(path: &Path, change: impl FnOnce(&mut LibraryStore) -> T) -> Result<T, String> {
    let _guard = STORE_LOCK.lock().map_err(|error| error.to_string())?;
    let mut store = read_store(path);
    let result = change(&mut store);
    if store.seen.len() > MAX_SEEN {
        let mut ages: Vec<(String, u64)> = store.seen.drain().collect();
        ages.sort_by(|a, b| b.1.cmp(&a.1));
        ages.truncate(MAX_SEEN);
        store.seen = ages.into_iter().collect();
    }
    write_store(path, &store)?;
    Ok(result)
}

fn add_in(path: &Path, section: Section, folder: &str) -> Result<Vec<String>, String> {
    let folder = folder.trim().to_owned();
    if folder.is_empty() || folder.len() >= 4096 || !Path::new(&folder).is_dir() {
        return Err("LIBRARY_NOT_A_FOLDER".into());
    }
    // Keep the folder as Windows spells it, so every page shows the same name and path.
    let folder = real_case(&folder).unwrap_or(folder);
    change_store(path, |store| {
        let key = seen_key(&folder);
        let folders = store.folders(section);
        if !folders.iter().any(|known| seen_key(known) == key) {
            if folders.len() >= MAX_FOLDERS {
                return Err("LIBRARY_TOO_MANY_FOLDERS".to_owned());
            }
            folders.push(folder);
        }
        Ok(folders.clone())
    })?
}

fn remove_in(path: &Path, section: Section, folder: &str) -> Result<Vec<String>, String> {
    change_store(path, |store| {
        let key = seen_key(folder);
        let folders = store.folders(section);
        folders.retain(|known| seen_key(known) != key);
        folders.clone()
    })
}

/// Returns when the folder was opened before this visit (0 = never) and records this one.
fn visit_in(path: &Path, folder: &str, at: u64) -> Result<u64, String> {
    change_store(path, |store| store.seen.insert(seen_key(folder), at).unwrap_or(0))
}

// ─── Listing ───────────────────────────────────────────

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryEntry {
    pub name: String,
    pub path: String,
    pub kind: DirectoryEntryKind,
    pub size: u64,
    pub modified: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryListing {
    pub path: String,
    pub parent: Option<String>,
    pub entries: Vec<LibraryEntry>,
    pub truncated: bool,
    /// When this folder was opened before, in ms; 0 when never.
    pub last_seen: u64,
    /// Whether some of the folders belong here is a guess. A thorough listing
    /// settles it.
    pub unsure: bool,
}

struct Listed {
    folder: PathBuf,
    entries: Vec<LibraryEntry>,
    truncated: bool,
    unsure: bool,
}

/// A folder's films, songs and the folders that hold some. `kind` is the
/// section's: under Videos, a folder without a film in it is left out.
fn list_folder(folder: &Path, kind: Option<&DirectoryEntryKind>, budget: Duration, thorough: bool) -> Result<Listed, String> {
    let deadline = Instant::now() + budget;
    // Keep the user's spelling: canonicalize would add a \\?\ prefix.
    let folder = std::path::absolute(folder).map_err(|error| error.to_string())?;
    let reader = fs::read_dir(&folder).map_err(|error| format!("{}: {error}", folder.display()))?;
    let mut entries = Vec::new();
    let mut folders = Vec::new();
    let mut truncated = false;
    for entry in reader.flatten() {
        if entries.len() >= MAX_LIST_ENTRIES {
            truncated = true;
            break;
        }
        let Some(metadata) = entry_metadata(&entry) else { continue };
        let name = entry.file_name().to_string_lossy().into_owned();
        if hidden(&name, &metadata) {
            continue;
        }
        let path = entry.path();
        let kind = if metadata.is_dir() {
            folders.push(path.clone());
            DirectoryEntryKind::Directory
        } else if metadata.is_file() {
            match media_kind(&path, metadata.len()) {
                Some(kind) => kind,
                None => continue,
            }
        } else {
            continue;
        };
        entries.push(LibraryEntry {
            size: if metadata.is_file() { metadata.len() } else { 0 },
            modified: millis(metadata.modified()),
            path: path.to_string_lossy().into_owned(),
            name,
            kind,
        });
    }
    let inside = look_inside(&folders, kind, thorough, || Instant::now() < deadline);
    let mut listed = inside.iter().map(|inside| inside.listed());
    entries.retain(|entry| entry.kind != DirectoryEntryKind::Directory || listed.next() == Some(true));
    entries.sort_by(|a, b| {
        (a.kind != DirectoryEntryKind::Directory)
            .cmp(&(b.kind != DirectoryEntryKind::Directory))
            .then_with(|| natural_cmp(&a.name, &b.name))
            .then_with(|| a.name.cmp(&b.name))
    });
    let unsure = inside.iter().any(|inside| inside.is_guess());
    Ok(Listed { folder, entries, truncated, unsure })
}

#[tauri::command]
pub async fn library_list(
    path: String,
    mark_seen: Option<bool>,
    section: Option<Section>,
    thorough: Option<bool>,
) -> Result<LibraryListing, String> {
    if path.trim().is_empty() || path.len() >= 4096 {
        return Err("LIBRARY_NOT_A_FOLDER".into());
    }
    blocking(move || {
        let thorough = thorough.unwrap_or(false);
        let budget = if thorough { THOROUGH_BUDGET } else { LOOK_INSIDE_BUDGET };
        let Listed { folder, entries, truncated, unsure } =
            list_folder(Path::new(&path), section.map(Section::kind).as_ref(), budget, thorough)?;
        let folder_text = folder.to_string_lossy().into_owned();
        let store = store_path()?;
        let last_seen = if mark_seen.unwrap_or(true) {
            visit_in(&store, &folder_text, now_millis()).unwrap_or(0)
        } else {
            read_store(&store).seen.get(&seen_key(&folder_text)).copied().unwrap_or(0)
        };
        Ok(LibraryListing {
            parent: folder.parent().map(|parent| parent.to_string_lossy().into_owned()),
            path: folder_text,
            entries,
            truncated,
            last_seen,
            unsure,
        })
    })
    .await
}

// ─── Folder summaries for tiles ────────────────────────

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FolderSummary {
    pub path: String,
    pub videos: u32,
    pub audio: u32,
    /// Folders inside it that hold a film or a song.
    pub folders: u32,
    /// The folder held more entries than were looked at.
    pub capped: bool,
    /// The first few media files in name order, for the tile's mosaic.
    pub samples: Vec<String>,
    /// Newest change among the media files, in ms.
    pub newest: u64,
}

fn summarize(folder: &Path, deadline: Instant) -> FolderSummary {
    let mut summary = FolderSummary {
        path: folder.to_string_lossy().into_owned(),
        videos: 0,
        audio: 0,
        folders: 0,
        capped: false,
        samples: Vec::new(),
        newest: 0,
    };
    let Ok(reader) = fs::read_dir(folder) else { return summary };
    let mut videos: Vec<(String, String)> = Vec::new();
    let mut songs: Vec<(String, String)> = Vec::new();
    let mut folders = Vec::new();
    for (seen, entry) in reader.flatten().enumerate() {
        if seen >= SUMMARY_CAP {
            summary.capped = true;
            break;
        }
        let Some(metadata) = entry_metadata(&entry) else { continue };
        let name = entry.file_name().to_string_lossy().into_owned();
        if hidden(&name, &metadata) {
            continue;
        }
        if metadata.is_dir() {
            folders.push(entry.path());
            continue;
        }
        let path = entry.path();
        match media_kind(&path, metadata.len()) {
            Some(DirectoryEntryKind::Video) => {
                summary.videos += 1;
                videos.push((name, path.to_string_lossy().into_owned()));
            }
            Some(DirectoryEntryKind::Audio) => {
                summary.audio += 1;
                songs.push((name, path.to_string_lossy().into_owned()));
            }
            _ => continue,
        }
        summary.newest = summary.newest.max(millis(metadata.modified()));
    }
    let inside = look_inside(&folders, None, false, || Instant::now() < deadline);
    summary.folders = inside.iter().filter(|inside| inside.listed()).count() as u32;
    let mut pick = if videos.is_empty() { songs } else { videos };
    pick.sort_by(|a, b| natural_cmp(&a.0, &b.0));
    summary.samples = pick.into_iter().take(SUMMARY_SAMPLES).map(|(_, path)| path).collect();
    summary
}

#[tauri::command]
pub async fn library_folder_summaries(paths: Vec<String>) -> Result<Vec<FolderSummary>, String> {
    let paths = clean_paths(paths, MAX_BATCH);
    blocking(move || {
        let deadline = Instant::now() + LOOK_INSIDE_BUDGET;
        Ok(paths.iter().map(|path| summarize(Path::new(path), deadline)).collect())
    })
    .await
}

// ─── The library's folders ─────────────────────────────

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryFolder {
    pub path: String,
    pub name: String,
    /// The folder is no longer there (an unplugged drive, a moved folder).
    pub missing: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryFolders {
    pub videos: Vec<LibraryFolder>,
    pub music: Vec<LibraryFolder>,
}

fn describe(folders: &[String]) -> Vec<LibraryFolder> {
    folders
        .iter()
        .map(|path| LibraryFolder {
            name: Path::new(path).file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_else(|| path.clone()),
            missing: !Path::new(path).is_dir(),
            path: path.clone(),
        })
        .collect()
}

#[tauri::command]
pub async fn library_folders() -> Result<LibraryFolders, String> {
    blocking(|| {
        let store = read_store(&store_path()?);
        Ok(LibraryFolders { videos: describe(&store.videos), music: describe(&store.music) })
    })
    .await
}

#[tauri::command]
pub async fn library_add_folder(section: Section, path: String) -> Result<Vec<String>, String> {
    let folders = blocking(move || add_in(&store_path()?, section, &path)).await?;
    forget_search_index();
    Ok(folders)
}

#[tauri::command]
pub async fn library_remove_folder(section: Section, path: String) -> Result<Vec<String>, String> {
    let folders = blocking(move || remove_in(&store_path()?, section, &path)).await?;
    forget_search_index();
    Ok(folders)
}

// ─── Every video or song in a section ──────────────────

/// Every file of one kind under the given folders, a folder at a time, newest
/// level first. Links are not followed, so a loop of junctions cannot trap it.
fn walk_media(roots: &[PathBuf], kind: DirectoryEntryKind, budget: Duration) -> (Vec<LibraryEntry>, bool) {
    let began = Instant::now();
    let mut found = Vec::new();
    let mut queue: VecDeque<(PathBuf, usize)> = roots.iter().map(|root| (root.clone(), 0)).collect();
    while let Some((folder, depth)) = queue.pop_front() {
        if found.len() >= MAX_LIST_ENTRIES || began.elapsed() > budget {
            return (found, true);
        }
        let Ok(reader) = fs::read_dir(&folder) else { continue };
        for entry in reader.flatten() {
            let Ok(file_type) = entry.file_type() else { continue };
            if file_type.is_symlink() {
                continue;
            }
            let Ok(metadata) = entry.metadata() else { continue };
            let name = entry.file_name().to_string_lossy().into_owned();
            if hidden(&name, &metadata) {
                continue;
            }
            let path = entry.path();
            if metadata.is_dir() {
                if depth < SEARCH_DEPTH {
                    queue.push_back((path, depth + 1));
                }
            } else if media_kind(&path, metadata.len()).as_ref() == Some(&kind) {
                found.push(LibraryEntry {
                    size: metadata.len(),
                    modified: millis(metadata.modified()),
                    path: path.to_string_lossy().into_owned(),
                    name,
                    kind: kind.clone(),
                });
            }
        }
    }
    found.sort_by(|a, b| natural_cmp(&a.name, &b.name).then_with(|| a.path.cmp(&b.path)));
    (found, false)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SectionMedia {
    pub entries: Vec<LibraryEntry>,
    /// The walk stopped early (too many files or too slow a disk).
    pub truncated: bool,
}

#[tauri::command]
pub async fn library_all(section: Section) -> Result<SectionMedia, String> {
    blocking(move || {
        let mut store = read_store(&store_path()?);
        let roots = search_roots(store.folders(section).clone());
        let (entries, truncated) = walk_media(&roots, section.kind(), SEARCH_BUILD_BUDGET);
        Ok(SectionMedia { entries, truncated })
    })
    .await
}

// ─── Light tags through MediaInfo ──────────────────────

#[derive(Debug, Default, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MediaMeta {
    /// Seconds; 0 when unknown.
    pub duration: f64,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub has_cover: bool,
    pub has_video: bool,
}

const META_FIELDS: &str = "General;%Duration%\u{1f}%Title%\u{1f}%Performer%\u{1f}%Album%\u{1f}%Cover%\u{1f}%VideoCount%";

fn parse_meta(text: &str) -> MediaMeta {
    let mut parts = text.trim_matches(|c: char| c == '\r' || c == '\n').split('\u{1f}');
    let mut next = || parts.next().unwrap_or("").trim().to_owned();
    let duration_ms = next().parse::<f64>().unwrap_or(0.0);
    let clip = |mut value: String| {
        if value.chars().count() > 200 {
            value = value.chars().take(200).collect();
        }
        value
    };
    MediaMeta {
        duration: if duration_ms.is_finite() && duration_ms > 0.0 { duration_ms / 1000.0 } else { 0.0 },
        title: clip(next()),
        artist: clip(next()),
        album: clip(next()),
        has_cover: next().eq_ignore_ascii_case("yes"),
        has_video: next().parse::<u32>().unwrap_or(0) > 0,
    }
}

/// Names a file by where it is, its size and when it changed.
pub(super) fn identity(path: &Path, metadata: &fs::Metadata) -> String {
    let mut hash = blake3::Hasher::new();
    hash.update(seen_key(&path.to_string_lossy()).as_bytes());
    hash.update(&metadata.len().to_le_bytes());
    hash.update(&millis(metadata.modified()).to_le_bytes());
    hash.finalize().to_hex()[..24].to_owned()
}

struct MetaCache {
    loaded: bool,
    dirty: bool,
    items: HashMap<String, MediaMeta>,
}

static META_CACHE: LazyLock<Mutex<MetaCache>> =
    LazyLock::new(|| Mutex::new(MetaCache { loaded: false, dirty: false, items: HashMap::new() }));

pub(super) fn library_cache_dir() -> Result<PathBuf, String> {
    Ok(get_data_dir()?.join("cache").join("library"))
}

fn meta_for(path: &Path) -> Result<MediaMeta, String> {
    let metadata = fs::metadata(path).map_err(|error| error.to_string())?;
    if !metadata.is_file() || media_kind(path, metadata.len()).is_none() {
        return Err("LIBRARY_NOT_MEDIA".into());
    }
    let key = identity(path, &metadata);
    {
        let mut cache = META_CACHE.lock().map_err(|error| error.to_string())?;
        if !cache.loaded {
            cache.loaded = true;
            if let Ok(bytes) = fs::read(library_cache_dir()?.join("meta.json")) {
                cache.items = serde_json::from_slice(&bytes).unwrap_or_default();
            }
        }
        if let Some(found) = cache.items.get(&key) {
            return Ok(found.clone());
        }
    }
    let meta = parse_meta(&crate::mediainfo::quick_fields(path, META_FIELDS)?);
    let mut cache = META_CACHE.lock().map_err(|error| error.to_string())?;
    if cache.items.len() >= MAX_META_CACHE {
        cache.items.clear();
    }
    cache.items.insert(key, meta.clone());
    cache.dirty = true;
    Ok(meta)
}

fn save_meta_cache() {
    let Ok(mut cache) = META_CACHE.lock() else { return };
    if !cache.dirty {
        return;
    }
    let Ok(folder) = library_cache_dir() else { return };
    if fs::create_dir_all(&folder).is_ok() {
        if let Ok(bytes) = serde_json::to_vec(&cache.items) {
            if write_atomic(&folder.join("meta.json"), &bytes, false).is_ok() {
                cache.dirty = false;
            }
        }
    }
}

#[tauri::command]
pub async fn library_meta(paths: Vec<String>) -> Result<HashMap<String, MediaMeta>, String> {
    let paths = clean_paths(paths, MAX_BATCH);
    blocking(move || {
        let mut found = HashMap::new();
        for path in paths {
            if let Ok(meta) = meta_for(Path::new(&path)) {
                found.insert(path, meta);
            }
        }
        save_meta_cache();
        Ok(found)
    })
    .await
}

// ─── Tile pictures ─────────────────────────────────────

/// At most `TILE_JOBS` ffmpeg runs at once, so tiles never starve playback.
struct Slots {
    used: Mutex<usize>,
    freed: Condvar,
}

static SLOTS: Slots = Slots { used: Mutex::new(0), freed: Condvar::new() };

struct SlotGuard;

impl Drop for SlotGuard {
    fn drop(&mut self) {
        if let Ok(mut used) = SLOTS.used.lock() {
            *used = used.saturating_sub(1);
        }
        SLOTS.freed.notify_one();
    }
}

fn take_slot(cancelled: &AtomicBool) -> Result<SlotGuard, String> {
    let mut used = SLOTS.used.lock().map_err(|error| error.to_string())?;
    loop {
        if cancelled.load(Ordering::Acquire) {
            return Err("TILE_CANCELLED".into());
        }
        if *used < TILE_JOBS {
            *used += 1;
            return Ok(SlotGuard);
        }
        used = SLOTS.freed.wait_timeout(used, Duration::from_millis(100)).map_err(|error| error.to_string())?.0;
    }
}

fn pending() -> &'static Mutex<HashMap<u64, Arc<AtomicBool>>> {
    static PENDING: OnceLock<Mutex<HashMap<u64, Arc<AtomicBool>>>> = OnceLock::new();
    PENDING.get_or_init(|| Mutex::new(HashMap::new()))
}

struct PendingGuard(Option<u64>);

impl Drop for PendingGuard {
    fn drop(&mut self) {
        if let (Some(id), Ok(mut map)) = (self.0, pending().lock()) {
            map.remove(&id);
        }
    }
}

fn tile_size(width: Option<u32>, square: bool) -> (u32, u32) {
    let width = width.unwrap_or(320).clamp(96, 640) & !1;
    if square { (width, width) } else { (width, ((width * 9 / 16) + 1) & !1) }
}

/// Where in the film the tile frame comes from.
fn tile_seconds(requested: Option<f64>, duration: f64) -> f64 {
    let limit = if duration > 1.0 { duration - 0.5 } else { f64::MAX };
    match requested.filter(|value| value.is_finite() && *value >= 0.0) {
        Some(seconds) => seconds.min(limit),
        None if duration > 0.0 => (duration * TILE_SHARE).min(TILE_MAX_SECONDS),
        None => 5.0,
    }
}

fn cover_file(folder: &Path) -> Option<PathBuf> {
    let reader = fs::read_dir(folder).ok()?;
    let mut found: Option<(usize, PathBuf)> = None;
    for entry in reader.flatten().take(SUMMARY_CAP) {
        let name = entry.file_name().to_string_lossy().to_lowercase();
        let Some(rank) = COVER_NAMES.iter().position(|candidate| *candidate == name) else { continue };
        let size = entry.metadata().map(|metadata| metadata.len()).unwrap_or(u64::MAX);
        if size > 0 && size <= MAX_COVER_FILE && found.as_ref().is_none_or(|(best, _)| rank < *best) {
            found = Some((rank, entry.path()));
        }
    }
    found.map(|(_, path)| path)
}

fn make_tile(path: &Path, seconds: Option<f64>, width: Option<u32>, square: bool, cancelled: &AtomicBool) -> Result<Vec<u8>, String> {
    let metadata = fs::metadata(path).map_err(|error| error.to_string())?;
    let kind = media_kind(path, metadata.len()).filter(|_| metadata.is_file()).ok_or("LIBRARY_NOT_MEDIA")?;
    let size = tile_size(width, square);
    let meta = meta_for(path).unwrap_or_default();
    let at = if kind == DirectoryEntryKind::Video { tile_seconds(seconds, meta.duration) } else { 0.0 };
    let mut hash = blake3::Hasher::new();
    hash.update(TILE_VERSION);
    hash.update(identity(path, &metadata).as_bytes());
    hash.update(&((at * 1000.0).round() as u64).to_le_bytes());
    hash.update(&size.0.to_le_bytes());
    hash.update(&size.1.to_le_bytes());
    let key = hash.finalize().to_hex()[..32].to_owned();
    let folder = library_cache_dir()?.join("tiles");
    let jpeg = folder.join(format!("{key}.jpg"));
    let none = folder.join(format!("{key}.none"));
    if let Ok(bytes) = fs::read(&jpeg) {
        if !bytes.is_empty() {
            return Ok(bytes);
        }
    }
    if none.exists() {
        return Err("TILE_NONE".into());
    }
    let _slot = take_slot(cancelled)?;
    let result = if kind == DirectoryEntryKind::Video {
        super::thumbnails::library_frame(path, "0:v:0", at, size, cancelled)
    } else {
        // Embedded cover first, then a picture beside the song.
        super::thumbnails::library_frame(path, "0:v:0", 0.0, size, cancelled).or_else(|error| {
            if cancelled.load(Ordering::Acquire) {
                return Err(error);
            }
            let cover = path.parent().and_then(cover_file).ok_or("TILE_NONE")?;
            super::thumbnails::library_frame(&cover, "0:v:0", 0.0, size, cancelled)
        })
    };
    let _ = fs::create_dir_all(&folder);
    match result {
        Ok(bytes) => {
            let _ = write_atomic(&jpeg, &bytes, false);
            Ok(bytes)
        }
        Err(error) if error.contains("CANCELLED") || error.contains("TIMEOUT") => Err(error),
        Err(_) => {
            // Remember files without a picture so they are not decoded on every visit.
            let _ = fs::write(&none, b"");
            Err("TILE_NONE".into())
        }
    }
}

#[tauri::command]
pub async fn library_tile(
    path: String,
    seconds: Option<f64>,
    width: Option<u32>,
    square: Option<bool>,
    request_id: Option<u64>,
) -> Result<tauri::ipc::Response, String> {
    let cancelled = Arc::new(AtomicBool::new(false));
    if let Some(id) = request_id {
        pending().lock().map_err(|error| error.to_string())?.insert(id, cancelled.clone());
    }
    let guard = PendingGuard(request_id);
    let bytes = blocking(move || {
        let _guard = guard;
        make_tile(Path::new(&path), seconds, width, square.unwrap_or(false), &cancelled)
    })
    .await?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
pub fn library_tile_cancel(request_ids: Vec<u64>) -> Result<(), String> {
    let map = pending().lock().map_err(|error| error.to_string())?;
    for id in request_ids.iter().take(MAX_BATCH * 4) {
        if let Some(flag) = map.get(id) {
            flag.store(true, Ordering::Release);
        }
    }
    Ok(())
}

// ─── Recently watched ──────────────────────────────────

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RecentItem {
    pub path: String,
    pub position: f64,
    pub duration: f64,
    pub completed: bool,
    /// When it was last watched, in ms.
    pub watched_at: u64,
}

fn recent_from(history: &HashMap<String, super::history::WatchHistoryItem>, limit: usize) -> Vec<RecentItem> {
    let mut items: Vec<_> = history.iter().collect();
    items.sort_by(|a, b| (b.1.timestamp, b.1.timestamp_subsec_nanos).cmp(&(a.1.timestamp, a.1.timestamp_subsec_nanos)));
    let mut seen = HashSet::new();
    let mut recent = Vec::new();
    for (key, item) in items {
        if recent.len() >= limit {
            break;
        }
        let Some(path) = real_case(key) else { continue };
        if !is_media_file(Path::new(&path)) || !seen.insert(seen_key(&path)) {
            continue;
        }
        recent.push(RecentItem {
            path,
            position: item.position,
            duration: item.duration,
            completed: item.completed,
            watched_at: item.timestamp.saturating_mul(1000) + u64::from(item.timestamp_subsec_nanos / 1_000_000),
        });
    }
    recent
}

#[tauri::command]
pub async fn library_recent(limit: Option<usize>) -> Result<Vec<RecentItem>, String> {
    let limit = limit.unwrap_or(24).clamp(1, 100);
    blocking(move || {
        let history = super::history::get_history_map().lock().map_err(|error| error.to_string())?.clone();
        Ok(recent_from(&history, limit))
    })
    .await
}

// ─── Search across the library's folders ────────────

#[derive(Debug, Clone)]
struct IndexItem {
    name: String,
    name_lower: String,
    path: String,
    kind: DirectoryEntryKind,
}

struct SearchIndex {
    built: Instant,
    items: Vec<IndexItem>,
}

static SEARCH_INDEX: Mutex<Option<SearchIndex>> = Mutex::new(None);
static SEARCH_BUILD: Mutex<()> = Mutex::new(());

fn forget_search_index() {
    if let Ok(mut index) = SEARCH_INDEX.lock() {
        *index = None;
    }
}

/// Keeps only roots that are not inside another root.
fn search_roots(candidates: Vec<String>) -> Vec<PathBuf> {
    let mut keys: Vec<(String, String)> = candidates
        .into_iter()
        .filter(|path| Path::new(path).is_dir())
        .map(|path| (format!("{}/", seen_key(&path).trim_end_matches('/')), path))
        .collect();
    keys.sort_by(|a, b| a.0.len().cmp(&b.0.len()));
    let mut kept: Vec<(String, String)> = Vec::new();
    for (key, path) in keys {
        if !kept.iter().any(|(root, _)| key.starts_with(root.as_str())) {
            kept.push((key, path));
        }
    }
    kept.into_iter().map(|(_, path)| PathBuf::from(path)).collect()
}

/// Drops the folders no found file sits in, as the library's pages do.
fn keep_folders_with_media(items: &mut Vec<IndexItem>) {
    let mut holding: HashSet<PathBuf> = HashSet::new();
    for item in items.iter().filter(|item| item.kind != DirectoryEntryKind::Directory) {
        for folder in Path::new(&item.path).ancestors().skip(1) {
            if !holding.insert(folder.to_path_buf()) {
                break;
            }
        }
    }
    items.retain(|item| item.kind != DirectoryEntryKind::Directory || holding.contains(Path::new(&item.path)));
}

fn build_index(roots: &[PathBuf], budget: Duration) -> Vec<IndexItem> {
    let began = Instant::now();
    let mut complete = true;
    let mut items = Vec::new();
    let mut queue: VecDeque<(PathBuf, usize)> = roots.iter().map(|root| (root.clone(), 0)).collect();
    while let Some((folder, depth)) = queue.pop_front() {
        if items.len() >= SEARCH_MAX_ITEMS || began.elapsed() > budget {
            complete = false;
            break;
        }
        let Ok(reader) = fs::read_dir(&folder) else { continue };
        for entry in reader.flatten() {
            let Ok(file_type) = entry.file_type() else { continue };
            // Links are not followed here, so a loop of junctions cannot trap the walk.
            if file_type.is_symlink() {
                continue;
            }
            let Ok(metadata) = entry.metadata() else { continue };
            let name = entry.file_name().to_string_lossy().into_owned();
            if hidden(&name, &metadata) {
                continue;
            }
            let path = entry.path();
            let kind = if metadata.is_dir() {
                if depth < SEARCH_DEPTH {
                    queue.push_back((path.clone(), depth + 1));
                }
                DirectoryEntryKind::Directory
            } else {
                match media_kind(&path, metadata.len()) {
                    Some(kind) => kind,
                    None => continue,
                }
            };
            items.push(IndexItem { name_lower: name.to_lowercase(), name, path: path.to_string_lossy().into_owned(), kind });
        }
    }
    if complete {
        keep_folders_with_media(&mut items);
    }
    items
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub name: String,
    pub path: String,
    pub kind: DirectoryEntryKind,
    pub score: i32,
}

fn is_boundary(text: &str, at: usize) -> bool {
    at == 0 || text[..at].chars().next_back().is_some_and(|c| !c.is_alphanumeric())
}

/// Every word of the query must appear in the name; earlier and word-start hits rank higher.
fn score(name_lower: &str, words: &[String]) -> Option<i32> {
    let mut total = 0;
    for word in words {
        let at = name_lower.find(word.as_str())?;
        total += if at == 0 { 40 } else if is_boundary(name_lower, at) { 25 } else { 10 };
    }
    // Shorter names that match are closer to what was typed.
    Some(total - (name_lower.chars().count() as i32 / 8))
}

fn rank(items: &[IndexItem], query: &str, limit: usize) -> Vec<SearchHit> {
    let words: Vec<String> = query.to_lowercase().split_whitespace().take(8).map(str::to_owned).collect();
    if words.is_empty() {
        return Vec::new();
    }
    let mut hits: Vec<(i32, &IndexItem)> = items
        .iter()
        .filter_map(|item| {
            let base = score(&item.name_lower, &words)?;
            Some((base + if item.kind == DirectoryEntryKind::Directory { 0 } else { 5 }, item))
        })
        .collect();
    hits.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| natural_cmp(&a.1.name, &b.1.name)));
    hits.into_iter()
        .take(limit)
        .map(|(score, item)| SearchHit { name: item.name.clone(), path: item.path.clone(), kind: item.kind.clone(), score })
        .collect()
}

#[tauri::command]
pub async fn library_search(query: String, limit: Option<usize>) -> Result<Vec<SearchHit>, String> {
    let query: String = query.chars().take(200).collect();
    let limit = limit.unwrap_or(60).clamp(1, 200);
    blocking(move || {
        let _build = SEARCH_BUILD.lock().map_err(|error| error.to_string())?;
        let fresh = SEARCH_INDEX
            .lock()
            .map_err(|error| error.to_string())?
            .as_ref()
            .is_some_and(|index| index.built.elapsed() < SEARCH_INDEX_TTL);
        if !fresh {
            let store = read_store(&store_path()?);
            let mut candidates = store.videos.clone();
            candidates.extend(store.music.iter().cloned());
            let items = build_index(&search_roots(candidates), SEARCH_BUILD_BUDGET);
            *SEARCH_INDEX.lock().map_err(|error| error.to_string())? = Some(SearchIndex { built: Instant::now(), items });
        }
        let index = SEARCH_INDEX.lock().map_err(|error| error.to_string())?;
        Ok(index.as_ref().map(|index| rank(&index.items, &query, limit)).unwrap_or_default())
    })
    .await
}

// ─── Windows Explorer ──────────────────────────────────

/// Shows a file selected in its folder, or opens a folder. Never runs anything:
/// a file is only ever passed with /select, and the path must exist on disk.
#[tauri::command]
pub fn library_reveal(path: String) -> Result<(), String> {
    let target = Path::new(&path);
    if path.len() >= 4096 || !target.is_absolute() || !target.exists() {
        return Err("LIBRARY_MISSING".into());
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let mut command = std::process::Command::new("explorer.exe");
        if target.is_dir() {
            command.arg(target);
        } else {
            // explorer.exe reads /select,"path" as one raw argument.
            command.raw_arg(format!("/select,\"{}\"", target.display()));
        }
        command.spawn().map_err(|error| error.to_string())?;
    }
    Ok(())
}

// ─── Playing a list ────────────────────────────────────

#[tauri::command]
pub async fn play_paths(app: tauri::AppHandle, paths: Vec<String>, index: usize) -> Result<(), String> {
    let paths = clean_paths(paths, MAX_QUEUE);
    if index >= paths.len() {
        return Err("LIBRARY_BAD_INDEX".into());
    }
    // A later open from anywhere else wins over this request.
    let requested = super::dir_scan::current_open_generation();
    blocking(move || {
        let state = app.state::<PlayerState>();
        super::saved_playlists::play_queue(&app, &state, &paths, index, requested)
    })
    .await
}

/// Puts a file right after the one playing, without touching the rest of the queue.
#[tauri::command]
pub async fn play_next(app: tauri::AppHandle, path: String) -> Result<(), String> {
    if !is_media_file(Path::new(&path)) {
        return Err("LIBRARY_NOT_MEDIA".into());
    }
    blocking(move || {
        let state = app.state::<PlayerState>();
        state
            .mpv
            .command(&format!("loadfile \"{}\" insert-next", super::types::escape_mpv_path(&path)))?;
        let _ = app.emit("playlist-updated", ());
        Ok(())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicU64;

    static NEXT: AtomicU64 = AtomicU64::new(0);

    struct Fixture(PathBuf);
    impl Fixture {
        fn new(label: &str) -> Self {
            let path = std::env::temp_dir().join(format!(
                "aura-library-{}-{label}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }
        fn file(&self, name: &str) -> PathBuf {
            let path = self.0.join(name);
            if let Some(parent) = path.parent() {
                fs::create_dir_all(parent).unwrap();
            }
            fs::write(&path, b"fixture").unwrap();
            path
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn lists_folders_first_keeps_only_media_and_sorts_naturally() {
        let root = Fixture::new("list");
        root.file("Season 10/ep 1.mkv");
        root.file("Season 2/ep 1.mkv");
        root.file("$RECYCLE.BIN/ep 1.mkv");
        for name in ["ep 10.mkv", "ep 2.mp4", "song.flac", "notes.txt", "subs.srt", "cover.jpg"] {
            root.file(name);
        }
        let Listed { entries, truncated, unsure, .. } = list_folder(&root.0, None, LOOK_INSIDE_BUDGET, false).unwrap();
        let names: Vec<_> = entries.iter().map(|entry| entry.name.as_str()).collect();
        assert_eq!(names, ["Season 2", "Season 10", "ep 2.mp4", "ep 10.mkv", "song.flac"]);
        assert!(!truncated && !unsure);
        assert_eq!(entries[2].size, 7);
        assert!(entries[2].modified > 0);
        assert_eq!(serde_json::to_value(&entries[4]).unwrap()["kind"], "audio");
    }

    #[test]
    fn folders_with_nothing_to_play_are_left_out() {
        let root = Fixture::new("barren");
        root.file("Show/Season 1/ep 1.mkv");
        root.file("Album/song.flac");
        root.file("cv-template/cv.html");
        root.file("project/_source/build.ts");
        fs::create_dir(root.0.join("Captures")).unwrap();
        let names = |kind: Option<DirectoryEntryKind>| -> Vec<String> {
            let listed = list_folder(&root.0, kind.as_ref(), LOOK_INSIDE_BUDGET, false).unwrap();
            listed.entries.into_iter().map(|entry| entry.name).collect()
        };
        assert_eq!(names(Some(DirectoryEntryKind::Video)), ["Show"]);
        assert_eq!(names(Some(DirectoryEntryKind::Audio)), ["Album"]);
        assert_eq!(names(None), ["Album", "Show"]);

        let folders: Vec<_> = build_index(&[root.0.clone()], Duration::from_secs(5))
            .into_iter()
            .filter(|item| item.kind == DirectoryEntryKind::Directory)
            .map(|item| item.name)
            .collect();
        assert_eq!(folders.len(), 3, "search finds the same folders: {folders:?}");
        assert!(!folders.iter().any(|name| ["cv-template", "project", "_source", "Captures"].contains(&name.as_str())));

        // Out of time: folders that were not looked into stay, and the page is told to ask again.
        let hurried = list_folder(&root.0, None, Duration::ZERO, false).unwrap();
        assert_eq!((hurried.entries.len(), hurried.unsure), (5, true));
    }

    #[test]
    fn typescript_is_told_from_a_transport_stream() {
        let root = Fixture::new("ts");
        let kind = |path: &Path| media_kind(path, fs::metadata(path).unwrap().len());
        let source = "import { Glob } from 'bun';\nconst GG = 'G';\n".repeat(200);
        let code = root.file("build.ts");
        fs::write(&code, &source).unwrap();
        assert_eq!(kind(&code), None);
        let as_long_as_a_stream = root.file("page.ts");
        fs::write(&as_long_as_a_stream, &source[..188 * 40]).unwrap();
        assert_eq!(kind(&as_long_as_a_stream), None);
        assert_eq!(kind(&root.file("empty.mts")), None);

        let packets = |size: usize, sync_at: usize| -> Vec<u8> {
            (0..size * 8).map(|at| if at % size == sync_at { 0x47 } else { 0 }).collect()
        };
        for (name, bytes) in [("film.ts", packets(188, 0)), ("FILM 2.TS", packets(188, 40)), ("camera.mts", packets(192, 4))] {
            let path = root.file(name);
            fs::write(&path, bytes).unwrap();
            assert_eq!(kind(&path), Some(DirectoryEntryKind::Video), "{name}");
        }
    }

    #[test]
    fn summary_counts_media_and_picks_videos_for_the_mosaic() {
        let root = Fixture::new("summary");
        for name in ["b 10.mkv", "b 2.mkv", "a.mp3", "x.txt", "c 1.mp4", "d.mkv", "e.mkv"] {
            root.file(name);
        }
        root.file("extras/trailer.mkv");
        root.file("scans/page.jpg");
        let soon = Instant::now() + Duration::from_secs(5);
        let summary = summarize(&root.0, soon);
        assert_eq!((summary.videos, summary.audio, summary.folders, summary.capped), (5, 1, 1, false));
        let samples: Vec<_> = summary.samples.iter().map(|path| Path::new(path).file_name().unwrap().to_string_lossy().into_owned()).collect();
        assert_eq!(samples, ["b 2.mkv", "b 10.mkv", "c 1.mp4", "d.mkv"]);
        assert!(summary.newest > 0);

        let music = Fixture::new("summary-music");
        music.file("2 song.flac");
        music.file("1 song.mp3");
        assert_eq!(summarize(&music.0, soon).samples.len(), 2);
        assert_eq!(summarize(&music.0.join("missing"), soon).videos, 0);
    }

    #[test]
    fn folders_are_kept_per_section_once_and_reject_files() {
        let root = Fixture::new("folders");
        let store = root.0.join("config/library.json");
        let films = root.0.join("Films");
        fs::create_dir(&films).unwrap();
        let typed = films.to_string_lossy().replace('\\', "/");
        let films = real_case(&films.to_string_lossy()).unwrap();
        assert_eq!(add_in(&store, Section::Videos, &typed).unwrap(), [films.clone()], "kept as the system spells it");
        assert_eq!(add_in(&store, Section::Videos, &films.to_uppercase()).unwrap().len(), 1, "same folder in another case");
        assert!(add_in(&store, Section::Videos, &root.file("a.mkv").to_string_lossy()).is_err());
        assert_eq!(add_in(&store, Section::Music, &films).unwrap().len(), 1, "a folder may serve both sections");
        let saved = read_store(&store);
        assert_eq!((saved.videos.len(), saved.music.len()), (1, 1));
        assert!(remove_in(&store, Section::Videos, &films).unwrap().is_empty());
        assert_eq!(read_store(&store).music, [films]);
        assert_eq!(serde_json::from_str::<Section>(r#""music""#).unwrap(), Section::Music);
        assert!(serde_json::from_str::<Section>(r#""drives""#).is_err());
    }

    #[test]
    fn a_section_lists_every_file_of_its_kind_below_its_folders() {
        let root = Fixture::new("walk");
        root.file("Shows/S1/ep 10.mkv");
        root.file("Shows/S1/ep 2.mkv");
        root.file("Shows/notes.txt");
        root.file("Shows/theme.mp3");
        root.file("film.mp4");
        let (videos, truncated) = walk_media(&[root.0.clone()], DirectoryEntryKind::Video, Duration::from_secs(5));
        let names: Vec<_> = videos.iter().map(|entry| entry.name.as_str()).collect();
        assert_eq!(names, ["ep 2.mkv", "ep 10.mkv", "film.mp4"]);
        assert!(!truncated);
        let (songs, _) = walk_media(&[root.0.clone()], DirectoryEntryKind::Audio, Duration::from_secs(5));
        assert_eq!(songs.len(), 1);
        assert!(songs[0].size > 0 && songs[0].modified > 0);
    }

    #[test]
    fn a_visit_returns_the_previous_one() {
        let root = Fixture::new("seen");
        let store = root.0.join("library.json");
        assert_eq!(visit_in(&store, "D:/Films", 1_000).unwrap(), 0);
        assert_eq!(visit_in(&store, "d:\\films", 2_000).unwrap(), 1_000);
        assert_eq!(visit_in(&store, "D:/Films", 3_000).unwrap(), 2_000);
    }

    #[test]
    fn tile_frame_skips_openings_and_stays_inside_the_film() {
        assert_eq!(tile_seconds(None, 100.0), 12.0);
        assert_eq!(tile_seconds(None, 3600.0), TILE_MAX_SECONDS);
        assert_eq!(tile_seconds(None, 0.0), 5.0);
        assert_eq!(tile_seconds(Some(526.0), 1174.0), 526.0);
        assert_eq!(tile_seconds(Some(5000.0), 100.0), 99.5);
        assert_eq!(tile_seconds(Some(f64::NAN), 100.0), 12.0);
        assert_eq!(tile_size(Some(321), false), (320, 180));
        assert_eq!(tile_size(Some(10_000), true), (640, 640));
        assert_eq!(tile_size(None, false).1 % 2, 0);
    }

    #[test]
    fn meta_fields_parse_and_bad_values_fall_back() {
        let meta = parse_meta("1174123.5\u{1f}Episode 21\u{1f}Studio\u{1f}A good day\u{1f}Yes\u{1f}1\r\n");
        assert!((meta.duration - 1174.1235).abs() < 1e-9);
        assert_eq!((meta.title.as_str(), meta.artist.as_str(), meta.album.as_str()), ("Episode 21", "Studio", "A good day"));
        assert!(meta.has_cover && meta.has_video);
        assert_eq!(parse_meta(""), MediaMeta::default());
        assert_eq!(parse_meta("NaN\u{1f}\u{1f}\u{1f}\u{1f}No\u{1f}0").duration, 0.0);
    }

    #[test]
    fn cover_file_prefers_cover_over_folder_art() {
        let root = Fixture::new("cover");
        root.file("Folder.jpg");
        assert_eq!(cover_file(&root.0).unwrap().file_name().unwrap(), "Folder.jpg");
        root.file("cover.png");
        assert_eq!(cover_file(&root.0).unwrap().file_name().unwrap(), "cover.png");
        assert!(cover_file(&root.0.join("none")).is_none());
    }

    #[test]
    fn recent_is_newest_first_and_drops_missing_and_duplicate_files() {
        use super::super::history::WatchHistoryItem;
        let root = Fixture::new("recent");
        let a = root.file("A Film.mkv");
        let b = root.file("b.mp3");
        let item = |position: f64, timestamp: u64| WatchHistoryItem {
            position,
            timestamp,
            timestamp_subsec_nanos: 0,
            duration: 100.0,
            completed: false,
        };
        let mut history = HashMap::new();
        history.insert(seen_key(&a.to_string_lossy()), item(10.0, 100));
        history.insert(seen_key(&b.to_string_lossy()), item(20.0, 200));
        history.insert(seen_key(&root.0.join("gone.mkv").to_string_lossy()), item(30.0, 300));
        let recent = recent_from(&history, 10);
        assert_eq!(recent.len(), 2);
        assert!(recent[0].path.ends_with("b.mp3"));
        assert!(recent[1].path.ends_with("A Film.mkv"), "the disk's spelling comes back: {}", recent[1].path);
        assert_eq!(recent[0].watched_at, 200_000);
        assert_eq!(recent_from(&history, 1).len(), 1);
    }

    #[test]
    fn search_needs_every_word_and_ranks_word_starts_first() {
        let root = Fixture::new("search");
        root.file("Shows/A good day to ascend/AX a good day ep 21 eng.mp4");
        root.file("Shows/A good day to ascend/AX a good day ep 22 eng.mp4");
        root.file("Music/Daylight.flac");
        root.file("Music/today.txt");
        let items = build_index(&[root.0.clone()], Duration::from_secs(5));
        let hits = rank(&items, "good ep 22", 10);
        assert_eq!(hits.len(), 1);
        assert!(hits[0].name.contains("ep 22"));
        let day: Vec<_> = rank(&items, "day", 10).into_iter().map(|hit| hit.name).collect();
        assert_eq!(day[0], "Daylight.flac");
        assert!(!day.iter().any(|name| name.ends_with(".txt")));
        assert!(day.iter().any(|name| name == "A good day to ascend"));
        assert!(rank(&items, "   ", 10).is_empty());
    }

    #[test]
    fn nested_roots_are_walked_once() {
        let root = Fixture::new("roots");
        fs::create_dir_all(root.0.join("Videos/Shows")).unwrap();
        let outer = root.0.join("Videos").to_string_lossy().into_owned();
        let inner = root.0.join("Videos/Shows").to_string_lossy().into_owned();
        let missing = root.0.join("missing").to_string_lossy().into_owned();
        assert_eq!(search_roots(vec![inner, outer.clone(), missing]), [PathBuf::from(outer)]);
    }
}
