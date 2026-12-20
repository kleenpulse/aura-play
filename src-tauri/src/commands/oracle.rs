//! The Oracle: looks ahead in the film for stretches of rapid flashing, so the
//! interface can soften them before they are on screen.
//!
//! The film is read in fixed chunks. For one chunk a background FFmpeg pass
//! decodes the picture, shrinks every frame to a 16x9 grid of brightness
//! values and hands them to the detector below. The interface asks for the
//! chunks just ahead of the playhead, so a look-ahead costs a few seconds of
//! two decoder threads per two minutes of film, and a chunk is never read twice.
//!
//! A chunk the playhead is in, or about to enter, is urgent and is read at
//! normal priority. Chunks further ahead are read below the priority of
//! playback: on a busy machine they take longer, and they have the time.
//!
//! What counts as flashing follows the common broadcast and web guidance
//! (ITU-R BT.1702, WCAG 2.3.1) in a simplified form: a flash is a pair of
//! opposing brightness changes of at least a tenth of full brightness, over
//! at least a tenth of the picture, and three or more flashes within one
//! second make a stretch worth softening. Red flashes are not treated
//! separately. This is a comfort feature, not a medical safeguard.
//!
//! The pass has its own task manager (see `elastic.rs`), so it never cancels
//! another analysis and is never cancelled by one.

use super::background_io::same_path;
use super::heatmap::cache::save_cache_atomically;
use super::heatmap::{build_ffmpeg_command, resolve_ffmpeg_path, HeatmapTaskManager};
use crate::mpv_manager::MpvManager;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;
use tauri::State;
use tokio::io::AsyncReadExt;

const GRID_WIDTH: usize = 16;
const GRID_HEIGHT: usize = 9;
const CELLS: usize = GRID_WIDTH * GRID_HEIGHT;
/// Frames per second the picture is sampled at, whatever the film's own rate.
const SAMPLE_FPS: u32 = 60;
/// Length of one chunk of film in seconds.
pub const CHUNK_SEC: u32 = 120;
/// A chunk is read from this long before its start, so a stretch of flashing
/// that crosses into it is seen whole.
const PRE_ROLL_SEC: u32 = 1;
/// Upper bound of the chunk index (24 hours).
const MAX_CHUNK: u32 = 24 * 3600 / CHUNK_SEC;

/// A brightness change counts from a tenth of full relative luminance.
const MIN_SWING: f32 = 0.1;
/// It counts only when the darker of the two states is below this.
const DARK_SIDE_BELOW: f32 = 0.8;
/// Share of the picture that has to change the same way in one frame.
const MIN_AREA: f32 = 0.1;
/// Changes of direction within one second that make a stretch: three flashes.
const MIN_TURNS: usize = 6;
const WINDOW_SEC: f64 = 1.0;
/// Stretches closer together than this are one stretch.
const MERGE_GAP_SEC: f64 = 1.0;

/// Part of the cache key; raise it when the pass, the detector or the stored format changes.
const CACHE_VERSION: &str = "oracle-flashes-v1";

/// Separate Tauri state for this pass (state is keyed by type).
#[derive(Clone, Default)]
pub struct OracleTaskManager(HeatmapTaskManager);

/// Every chunk of one video stream that has been read so far.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct OracleScan {
    pub source_path: String,
    pub stream: i64,
    pub chunk_sec: u32,
    /// Chunk index to the stretches of flashing found in it, as `[start, end]` in seconds of the film.
    pub chunks: BTreeMap<u32, Vec<[f64; 2]>>,
}

/// Relative luminance (0 to 1) of a brightness byte as the pass delivers it.
fn luminance_table() -> [f32; 256] {
    let mut table = [0.0f32; 256];
    for (value, slot) in table.iter_mut().enumerate() {
        // FFmpeg's grey is full range, whatever the film's own range: 0 is black, 255 is white.
        let signal = value as f32 / 255.0;
        *slot = signal.powf(2.2);
    }
    table
}

/// Turns the times at which the picture changed direction into stretches of flashing.
pub fn ranges_from_turns(turns: &[f64]) -> Vec<[f64; 2]> {
    let mut ranges: Vec<[f64; 2]> = Vec::new();
    let mut last = 0usize;
    for first in 0..turns.len() {
        if last < first {
            last = first;
        }
        while last + 1 < turns.len() && turns[last + 1] - turns[first] <= WINDOW_SEC {
            last += 1;
        }
        if last - first + 1 < MIN_TURNS {
            continue;
        }
        let (start, end) = (turns[first], turns[last]);
        match ranges.last_mut() {
            Some(previous) if start - previous[1] <= MERGE_GAP_SEC => previous[1] = previous[1].max(end),
            _ => ranges.push([start, end]),
        }
    }
    for range in &mut ranges {
        range[0] = (range[0] * 1000.0).round() / 1000.0;
        range[1] = (range[1] * 1000.0).round() / 1000.0;
    }
    ranges
}

/// Finds stretches of flashing in a run of 16x9 brightness frames, whatever way the pipe splits the bytes.
pub struct FlashDetector {
    luminance: [f32; 256],
    /// The last extreme each cell reached, and the way it got there.
    anchor: [f32; CELLS],
    direction: [i8; CELLS],
    frames: u64,
    /// Time of the first frame in seconds of the film.
    start_sec: f64,
    last_turn: i8,
    turns: Vec<f64>,
    /// Bytes of a frame that was split across two reads.
    pending: Vec<u8>,
}

impl FlashDetector {
    pub fn new(start_sec: f64) -> Self {
        Self {
            luminance: luminance_table(),
            anchor: [0.0; CELLS],
            direction: [0; CELLS],
            frames: 0,
            start_sec,
            last_turn: 0,
            turns: Vec::new(),
            pending: Vec::with_capacity(CELLS),
        }
    }

    pub fn frames(&self) -> u64 {
        self.frames
    }

    pub fn push_bytes(&mut self, mut chunk: &[u8]) {
        if !self.pending.is_empty() {
            let need = CELLS - self.pending.len();
            let take = need.min(chunk.len());
            self.pending.extend_from_slice(&chunk[..take]);
            chunk = &chunk[take..];
            if self.pending.len() < CELLS {
                return;
            }
            let frame = std::mem::take(&mut self.pending);
            self.push_frame(&frame);
            self.pending = frame;
            self.pending.clear();
        }
        let mut frames = chunk.chunks_exact(CELLS);
        for frame in &mut frames {
            self.push_frame(frame);
        }
        self.pending.extend_from_slice(frames.remainder());
    }

    fn push_frame(&mut self, frame: &[u8]) {
        let index = self.frames;
        self.frames += 1;
        if index == 0 {
            for (cell, &value) in frame.iter().enumerate() {
                self.anchor[cell] = self.luminance[value as usize];
            }
            return;
        }

        let (mut up, mut down) = (0u32, 0u32);
        for (cell, &value) in frame.iter().enumerate() {
            let now = self.luminance[value as usize];
            let anchor = self.anchor[cell];
            let delta = now - anchor;
            if delta.abs() >= MIN_SWING && now.min(anchor) < DARK_SIDE_BELOW {
                if delta > 0.0 {
                    up += 1;
                    self.direction[cell] = 1;
                } else {
                    down += 1;
                    self.direction[cell] = -1;
                }
                self.anchor[cell] = now;
            } else if (delta > 0.0 && self.direction[cell] > 0) || (delta < 0.0 && self.direction[cell] < 0) {
                // Still moving the same way: the extreme moves with it.
                self.anchor[cell] = now;
            }
        }

        // The picture as a whole changed one way: motion that brightens some
        // cells and darkens as many others is not a flash.
        let net = (up as f32 - down as f32) / CELLS as f32;
        let turn = if net >= MIN_AREA {
            1
        } else if net <= -MIN_AREA {
            -1
        } else {
            0
        };
        if turn != 0 && turn != self.last_turn {
            self.last_turn = turn;
            self.turns.push(self.start_sec + index as f64 / SAMPLE_FPS as f64);
        }
    }

    pub fn finish(self) -> Vec<[f64; 2]> {
        ranges_from_turns(&self.turns)
    }
}

/// Finds the file and the FFmpeg stream index behind the video track that is playing.
pub(super) fn resolve_video(mpv: &MpvManager, path: &str) -> Result<(PathBuf, i64), String> {
    let playing = mpv.get_property_string("path").unwrap_or_default();
    if !same_path(&playing, path) {
        return Err("TaskCancelled".into());
    }
    let tracks = mpv.get_tracks_snapshot()?;
    let track = tracks
        .iter()
        .find(|track| track.track_type == "video" && track.selected && !track.external)
        .ok_or("OracleNoVideo")?;
    if track.ff_index < 0 {
        return Err("OracleNoVideo".into());
    }
    // Streams and other sources that are not local files have nothing to read ahead.
    let source = std::fs::canonicalize(path).map_err(|_| "OracleSourceUnavailable")?;
    Ok((source, track.ff_index))
}

fn cache_file(dir: &Path, source: &Path, stream: i64) -> Result<PathBuf, String> {
    let metadata = source
        .metadata()
        .map_err(|_| "OracleSourceUnavailable".to_string())?;
    if !metadata.is_file() {
        return Err("OracleSourceUnavailable".into());
    }
    let modified = metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .unwrap_or_default();
    let key = format!(
        "{CACHE_VERSION}\n{}\n{}\n{}\n{stream}\n{CHUNK_SEC}",
        source.display(),
        metadata.len(),
        modified.as_nanos(),
    );
    Ok(dir.join(format!("{}.json", blake3::hash(key.as_bytes()).to_hex())))
}

/// A cached scan is used only when it describes the same stream and is well formed.
fn valid_cached(cached: &OracleScan, source: &str, stream: i64) -> bool {
    cached.source_path == source
        && cached.stream == stream
        && cached.chunk_sec == CHUNK_SEC
        && cached.chunks.keys().all(|&chunk| chunk <= MAX_CHUNK)
        && cached.chunks.values().flatten().all(|range| {
            range[0].is_finite() && range[1].is_finite() && range[0] >= 0.0 && range[0] <= range[1]
        })
}

async fn read_cache(file: &Path, source: &str, stream: i64) -> OracleScan {
    let empty = OracleScan {
        source_path: source.to_string(),
        stream,
        chunk_sec: CHUNK_SEC,
        chunks: BTreeMap::new(),
    };
    let Ok(content) = tokio::fs::read_to_string(file).await else {
        return empty;
    };
    match serde_json::from_str::<OracleScan>(&content) {
        Ok(cached) if valid_cached(&cached, source, stream) => cached,
        _ => {
            let _ = tokio::fs::remove_file(file).await;
            empty
        }
    }
}

/// Decodes one chunk of the picture and returns the stretches of flashing in it.
async fn decode_chunk(
    ffmpeg_bin: &Path,
    source: &Path,
    stream: i64,
    chunk: u32,
    urgent: bool,
    generation: u64,
    tasks: &HeatmapTaskManager,
) -> Result<Vec<[f64; 2]>, String> {
    let chunk_start = chunk * CHUNK_SEC;
    let start = chunk_start.saturating_sub(PRE_ROLL_SEC);
    let length = chunk_start + CHUNK_SEC - start;

    let mut cmd = build_ffmpeg_command(ffmpeg_bin);
    #[cfg(windows)]
    if !urgent {
        // No console window, and below the priority of playback.
        cmd.creation_flags(0x0800_0000 | 0x0000_4000);
    }
    #[cfg(not(windows))]
    let _ = urgent;
    cmd.args([
        "-hide_banner",
        "-nostats",
        "-loglevel",
        "error",
        "-threads",
        "2",
        // Only brightness on a coarse grid is read, so deblocking is wasted work.
        "-skip_loop_filter",
        "all",
        "-protocol_whitelist",
        "file",
    ]);
    if start > 0 {
        cmd.args(["-ss", &start.to_string()]);
    }
    cmd.arg("-i")
        .arg(source)
        .args(["-t", &length.to_string()])
        .args(["-map", &format!("0:{stream}"), "-an", "-sn", "-dn"])
        .args([
            "-vf",
            &format!("scale={GRID_WIDTH}:{GRID_HEIGHT}:flags=area,format=gray,fps={SAMPLE_FPS}"),
            "-filter_threads",
            "1",
            "-f",
            "rawvideo",
            "-",
        ]);

    tasks.wait_for_read(generation).await?;
    let mut child = cmd.spawn().map_err(|e| format!("OracleFfmpegStart: {e}"))?;
    let mut stdout = child.stdout.take().ok_or("OracleFfmpegStart: no stdout")?;
    if !tasks.set_active_child(child, generation).await {
        return Err("TaskCancelled".into());
    }

    let mut detector = FlashDetector::new(start as f64);
    let mut buffer = vec![0u8; 65536];
    loop {
        tasks.wait_for_read(generation).await?;
        let read = match stdout.read(&mut buffer).await {
            Ok(read) => read,
            Err(e) => {
                tasks.clear_active_child(generation).await;
                if !tasks.is_generation_current(generation) {
                    return Err("TaskCancelled".into());
                }
                return Err(format!("OracleFfmpegRead: {e}"));
            }
        };
        if read == 0 {
            break;
        }
        if !tasks.is_generation_current(generation) {
            tasks.clear_active_child(generation).await;
            return Err("TaskCancelled".into());
        }
        detector.push_bytes(&buffer[..read]);
    }
    // A failed exit means the chunk was cut short; such a result must not be cached.
    tasks.finish_active_child(generation).await?;
    Ok(detector.finish())
}

/// Reads one chunk of the playing film, from cache when possible, and returns
/// every chunk known so far. `urgent` is for a chunk the playhead is in or
/// about to enter.
///
/// Errors are codes: `TaskCancelled` (replaced by a newer request or the file
/// changed) and `Oracle*`.
#[tauri::command]
pub async fn scan_flashes(
    path: String,
    chunk: u32,
    urgent: bool,
    task_manager: State<'_, OracleTaskManager>,
    state: State<'_, crate::commands::PlayerState>,
) -> Result<OracleScan, String> {
    if chunk > MAX_CHUNK {
        return Err("OracleChunkOutOfRange".into());
    }
    let tasks = &task_manager.0;
    let generation = tasks.start_request().await;
    tasks.set_playback_source(&state.mpv);

    let (source, stream) = resolve_video(&state.mpv, &path)?;
    let source_path = source.to_string_lossy().to_string();
    let dir = crate::app_cache::root()?.join("oracle");
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|e| format!("OracleCache: {e}"))?;
    let cache_file = cache_file(&dir, &source, stream)?;

    let cached = read_cache(&cache_file, &source_path, stream).await;
    if !tasks.is_generation_current(generation) {
        return Err("TaskCancelled".into());
    }
    if cached.chunks.contains_key(&chunk) {
        return Ok(cached);
    }

    let ranges = decode_chunk(&resolve_ffmpeg_path(), &source, stream, chunk, urgent, generation, tasks).await?;
    if !tasks.is_generation_current(generation) {
        return Err("TaskCancelled".into());
    }
    // Only this pass writes the file, one request at a time, so what was read above is still current.
    let mut scan = cached;
    scan.chunks.insert(chunk, ranges);
    if let Ok(json) = serde_json::to_string(&scan) {
        let _ = save_cache_atomically(&cache_file, &json, tasks, generation).await;
    }
    Ok(scan)
}

/// Stops a running pass, for example when the feature is switched off.
#[tauri::command]
pub async fn cancel_flash_scan(task_manager: State<'_, OracleTaskManager>) -> Result<(), String> {
    task_manager.0.abort_current().await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    // Bytes as the pass delivers them: full range.
    const BLACK: u8 = 0;
    const WHITE: u8 = 255;
    const GREY: u8 = 128;

    /// One frame with the first `lit` cells at `value` and the rest mid grey.
    fn frame(lit: usize, value: u8) -> Vec<u8> {
        let mut cells = vec![GREY; CELLS];
        cells[..lit].fill(value);
        cells
    }

    /// `seconds` of a picture that holds each value of `pattern` for `hold` sampled frames, over `lit` cells.
    fn film(seconds: f64, pattern: &[u8], hold: usize, lit: usize) -> Vec<u8> {
        let total = (seconds * SAMPLE_FPS as f64).round() as usize;
        (0..total)
            .flat_map(|index| frame(lit, pattern[(index / hold) % pattern.len()]))
            .collect()
    }

    fn detect(bytes: &[u8]) -> Vec<[f64; 2]> {
        let mut detector = FlashDetector::new(0.0);
        detector.push_bytes(bytes);
        detector.finish()
    }

    #[test]
    fn a_steady_picture_has_no_flashing() {
        assert!(detect(&film(5.0, &[GREY], 1, CELLS)).is_empty());
        assert!(detect(&film(5.0, &[WHITE], 1, CELLS)).is_empty());
    }

    #[test]
    fn a_strobe_is_one_stretch_from_its_first_change_to_its_last() {
        // Two quiet seconds, two seconds of black and white at 12 flashes a second, two quiet seconds.
        let mut bytes = film(2.0, &[GREY], 1, CELLS);
        // Five sampled frames per state: a frame of a 24 fps film is two or three samples.
        bytes.extend(film(2.0, &[WHITE, BLACK], 5, CELLS));
        bytes.extend(film(2.0, &[GREY], 1, CELLS));
        let ranges = detect(&bytes);
        assert_eq!(ranges.len(), 1);
        assert!((ranges[0][0] - 2.0).abs() < 0.05, "{ranges:?}");
        assert!((ranges[0][1] - 4.0).abs() < 0.1, "{ranges:?}");
    }

    #[test]
    fn one_or_two_flashes_are_left_alone() {
        // A camera flash, then another a third of a second later: four changes of direction.
        let mut bytes = film(1.0, &[GREY], 1, CELLS);
        for _ in 0..2 {
            bytes.extend(film(0.1, &[WHITE], 1, CELLS));
            bytes.extend(film(0.25, &[GREY], 1, CELLS));
        }
        bytes.extend(film(2.0, &[GREY], 1, CELLS));
        assert!(detect(&bytes).is_empty());
    }

    #[test]
    fn three_flashes_within_a_second_are_a_stretch() {
        let mut bytes = film(1.0, &[BLACK], 1, CELLS);
        for _ in 0..3 {
            bytes.extend(film(0.1, &[WHITE], 1, CELLS));
            bytes.extend(film(0.1, &[BLACK], 1, CELLS));
        }
        bytes.extend(film(2.0, &[BLACK], 1, CELLS));
        let ranges = detect(&bytes);
        assert_eq!(ranges.len(), 1);
        assert!((ranges[0][0] - 1.0).abs() < 0.05 && (ranges[0][1] - 1.5).abs() < 0.05, "{ranges:?}");
    }

    #[test]
    fn slow_changes_are_not_flashing() {
        // Bright and dark scenes that swap once a second.
        assert!(detect(&film(10.0, &[WHITE, BLACK], SAMPLE_FPS as usize, CELLS)).is_empty());
        // A fade from black to white over four seconds.
        let fade: Vec<u8> = (0..4 * SAMPLE_FPS)
            .flat_map(|index| frame(CELLS, (index * 255 / (4 * SAMPLE_FPS)) as u8))
            .collect();
        assert!(detect(&fade).is_empty());
    }

    #[test]
    fn a_small_flashing_area_is_left_alone_and_a_larger_one_is_not() {
        // About 6% of the picture, then about 19%.
        assert!(detect(&film(3.0, &[WHITE, BLACK], 5, 8)).is_empty());
        assert_eq!(detect(&film(3.0, &[WHITE, BLACK], 5, 28)).len(), 1);
    }

    #[test]
    fn a_change_too_slight_to_count_is_left_alone() {
        // Two greys about a twentieth of full luminance apart.
        assert!(detect(&film(3.0, &[128, 138], 5, CELLS)).is_empty());
        // Two near-white states an eighth apart: neither side is dark enough to make a flash.
        assert!(detect(&film(3.0, &[255, 240], 5, CELLS)).is_empty());
    }

    #[test]
    fn flashing_between_light_grey_and_white_counts() {
        // Lightning over a bright sky: luminance 0.72 against 1.0, the darker side still under 0.8.
        assert_eq!(detect(&film(3.0, &[255, 220], 5, CELLS)).len(), 1);
    }

    #[test]
    fn motion_that_brightens_and_darkens_equal_areas_is_not_a_flash() {
        // Half the picture goes white while the other half goes black, and back.
        let total = 3 * SAMPLE_FPS as usize;
        let bytes: Vec<u8> = (0..total)
            .flat_map(|index| {
                let (first, second) = if (index / 5) % 2 == 0 { (WHITE, BLACK) } else { (BLACK, WHITE) };
                let mut cells = vec![first; CELLS];
                cells[CELLS / 2..].fill(second);
                cells
            })
            .collect();
        assert!(detect(&bytes).is_empty());
    }

    #[test]
    fn odd_sized_reads_give_the_same_stretches() {
        let mut bytes = film(1.0, &[GREY], 1, CELLS);
        bytes.extend(film(2.0, &[WHITE, BLACK], 5, CELLS));
        bytes.extend(film(1.0, &[GREY], 1, CELLS));
        let whole = detect(&bytes);
        let mut detector = FlashDetector::new(0.0);
        for piece in bytes.chunks(1009) {
            detector.push_bytes(piece);
        }
        assert_eq!(detector.frames(), 4 * SAMPLE_FPS as u64);
        assert_eq!(detector.finish(), whole);
        assert_eq!(whole.len(), 1);
    }

    #[test]
    fn times_start_where_the_chunk_does() {
        let mut detector = FlashDetector::new(119.0);
        detector.push_bytes(&film(1.0, &[GREY], 1, CELLS));
        detector.push_bytes(&film(2.0, &[WHITE, BLACK], 5, CELLS));
        let ranges = detector.finish();
        assert_eq!(ranges.len(), 1);
        assert!((ranges[0][0] - 120.0).abs() < 0.05, "{ranges:?}");
    }

    #[test]
    fn stretches_close_together_are_one() {
        let burst = |at: f64| (0..8).map(move |turn| at + turn as f64 * 0.1);
        let apart: Vec<f64> = burst(10.0).chain(burst(20.0)).collect();
        assert_eq!(ranges_from_turns(&apart), vec![[10.0, 10.7], [20.0, 20.7]]);
        let close: Vec<f64> = burst(10.0).chain(burst(11.5)).collect();
        assert_eq!(ranges_from_turns(&close), vec![[10.0, 12.2]]);
        // Five changes of direction within a second are two and a half flashes.
        let few: Vec<f64> = (0..5).map(|turn| 3.0 + turn as f64 * 0.2).collect();
        assert!(ranges_from_turns(&few).is_empty());
        assert!(ranges_from_turns(&[]).is_empty());
    }

    #[test]
    fn cached_scan_must_match_the_stream_and_be_well_formed() {
        let scan = |chunks: Vec<(u32, Vec<[f64; 2]>)>| OracleScan {
            source_path: "C:/films/a.mkv".into(),
            stream: 0,
            chunk_sec: CHUNK_SEC,
            chunks: chunks.into_iter().collect(),
        };
        let good = scan(vec![(0, vec![[3.0, 5.0]]), (4, vec![])]);
        assert!(valid_cached(&good, "C:/films/a.mkv", 0));
        assert!(!valid_cached(&good, "C:/films/b.mkv", 0));
        assert!(!valid_cached(&good, "C:/films/a.mkv", 1));
        assert!(!valid_cached(&scan(vec![(0, vec![[5.0, 3.0]])]), "C:/films/a.mkv", 0));
        assert!(!valid_cached(&scan(vec![(0, vec![[f64::NAN, 3.0]])]), "C:/films/a.mkv", 0));
        assert!(!valid_cached(&scan(vec![(MAX_CHUNK + 1, vec![])]), "C:/films/a.mkv", 0));
        let mut other_grid = good.clone();
        other_grid.chunk_sec = 60;
        assert!(!valid_cached(&other_grid, "C:/films/a.mkv", 0));
    }

    #[test]
    fn cache_key_follows_the_file_and_the_stream() {
        let dir = std::env::temp_dir().join(format!("aura-oracle-key-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let source = dir.join("film.bin");
        std::fs::write(&source, b"one").unwrap();
        let first = cache_file(&dir, &source, 0).unwrap();
        assert_eq!(first, cache_file(&dir, &source, 0).unwrap());
        assert_ne!(first, cache_file(&dir, &source, 1).unwrap());
        std::fs::write(&source, b"longer").unwrap();
        assert_ne!(first, cache_file(&dir, &source, 0).unwrap());
        assert!(cache_file(&dir, &dir.join("missing.bin"), 0).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Runs the real FFmpeg pass on a generated film: three steady seconds, two
    /// seconds that swap between two brightness values on every frame, three steady.
    /// The values are the film's own, in video range (16 is black, 235 is white).
    fn real_pass(name: &str, steady: u8, first: u8, second: u8) -> Option<Vec<[f64; 2]>> {
        let ffmpeg = resolve_ffmpeg_path();
        if !ffmpeg.is_file() {
            eprintln!("skipped: no ffmpeg at {}", ffmpeg.display());
            return None;
        }
        let dir = std::env::temp_dir().join(format!("aura-oracle-{name}-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let source = dir.join("strobe.mkv");
        let made = std::process::Command::new(&ffmpeg)
            .args(["-nostdin", "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i"])
            .arg(format!(
                "color=c=gray:s=320x180:r=24:d=8,format=yuv420p,geq=lum='if(between(T,3,5),if(mod(N,2),{first},{second}),{steady})':cb=128:cr=128"
            ))
            .args(["-c:v", "mpeg4", "-q:v", "3"])
            .arg(&source)
            .status()
            .unwrap();
        assert!(made.success());

        let ranges = tauri::async_runtime::block_on(async {
            let tasks = HeatmapTaskManager::new();
            let generation = tasks.start_request().await;
            decode_chunk(&ffmpeg, &source, 0, 0, true, generation, &tasks).await
        });
        let _ = std::fs::remove_dir_all(&dir);
        Some(ranges.unwrap())
    }

    #[test]
    fn real_ffmpeg_pass_finds_a_strobe() {
        let Some(ranges) = real_pass("strobe", 126, 235, 16) else {
            return;
        };
        assert_eq!(ranges.len(), 1, "{ranges:?}");
        assert!((ranges[0][0] - 3.0).abs() < 0.15, "{ranges:?}");
        assert!((ranges[0][1] - 5.0).abs() < 0.15, "{ranges:?}");
    }

    /// Light grey against white is a flash only when the bytes are read in the
    /// range the pass really delivers: 205 in the film arrives as about 220.
    #[test]
    fn real_ffmpeg_pass_finds_a_strobe_between_bright_states() {
        let Some(ranges) = real_pass("bright", 235, 235, 205) else {
            return;
        };
        assert_eq!(ranges.len(), 1, "{ranges:?}");
        assert!((ranges[0][0] - 3.0).abs() < 0.15, "{ranges:?}");
        assert!((ranges[0][1] - 5.0).abs() < 0.15, "{ranges:?}");
    }
}
