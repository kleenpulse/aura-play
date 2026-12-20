//! The Oracle, the end of the film: looks at the last minutes for credits and
//! for picture that comes back after them, so the interface can say that a
//! scene may follow before the viewer leaves.
//!
//! One background FFmpeg pass reads the tail of the film, two frames a second,
//! each shrunk to a 32x18 grid of brightness values. Nothing but the picture is
//! read: no sound, no chapters, no file names.
//!
//! The rule is deliberately narrow. Credits are the classic kind only: light
//! text on a black frame whose left and right edges stay black. A long enough
//! stretch of that, after which the film is mostly credits to its end, is taken
//! as the credits; any ten seconds or more of other picture after it is a scene.
//! Credits over a moving picture are not seen, a dark scene framed like a title
//! card can be mistaken for credits, and a long bright logo at the very end
//! reads as a scene. So the interface says "may".
//!
//! The pass has its own task manager (see `elastic.rs`), so it never cancels
//! another analysis, the look-ahead for flashing included.

use super::heatmap::cache::save_cache_atomically;
use super::heatmap::{build_ffmpeg_command, resolve_ffmpeg_path, HeatmapTaskManager};
use super::oracle::resolve_video;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;
use tauri::State;
use tokio::io::AsyncReadExt;

const GRID_WIDTH: usize = 32;
const GRID_HEIGHT: usize = 18;
const CELLS: usize = GRID_WIDTH * GRID_HEIGHT;
/// Frames per second the tail is sampled at.
const SAMPLE_FPS: usize = 2;

/// The tail that is read: a quarter of the film, but no less than five minutes
/// (or the whole film when it is shorter) and no more than fifteen.
const TAIL_SHARE: f64 = 0.25;
const TAIL_MIN_SEC: f64 = 300.0;
const TAIL_MAX_SEC: f64 = 900.0;
/// A film shorter than this has no credits worth looking for.
const MIN_FILM_SEC: f64 = 60.0;
/// Upper bound of a film's length (24 hours).
const MAX_FILM_SEC: f64 = 24.0 * 3600.0;

/// A cell is dark below this brightness (0 to 1, as delivered: full range).
const DARK_BELOW: f32 = 0.35;
/// Share of the cells that have to be dark in a frame of credits.
const DARK_SHARE: f32 = 0.9;
/// Columns at each side that count as the frame's edge.
const EDGE_COLUMNS: usize = 3;
/// Mean brightness the edges may have in a frame of credits.
const EDGE_MAX: f32 = 0.03;
/// The middle has to be this much brighter than the edges for the frame to show text.
const TEXT_MIN: f32 = 0.003;

/// Credits last at least this long.
const MIN_CREDITS_SEC: usize = 30;
/// Picture shorter than this between two stretches of credits is part of them.
const GAP_SEC: usize = 3;
/// A scene lasts at least this long.
const MIN_SCENE_SEC: usize = 10;
/// Share of the credits' frames that have to show text.
const TEXT_SHARE: f64 = 0.5;
/// From the start of the credits to the end of the film, this share has to be credits.
const CREDITS_SHARE: f64 = 0.6;

/// Part of the cache key; raise it when the pass, the rule or the stored format changes.
const CACHE_VERSION: &str = "oracle-credits-v1";

/// Separate Tauri state for this pass (state is keyed by type).
#[derive(Clone, Default)]
pub struct OracleCreditsTaskManager(HeatmapTaskManager);

/// What the tail of one video stream holds.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct OracleCredits {
    pub source_path: String,
    pub stream: i64,
    /// Where the credits start, in seconds of the film; `None` when none were found.
    pub credits_start: Option<f64>,
    /// Picture that comes back after the credits started, as `[start, end]` in seconds of the film.
    pub scenes: Vec<[f64; 2]>,
}

/// One sampled frame, reduced to what the rule asks.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Sample {
    /// A black frame with black edges: credits, or plain black.
    credits: bool,
    /// Such a frame with something lighter in its middle.
    text: bool,
}

/// The part of a film that is read, as `(start, length)` in whole seconds.
fn tail_window(duration: f64) -> Option<(u32, u32)> {
    if !duration.is_finite() || !(MIN_FILM_SEC..=MAX_FILM_SEC).contains(&duration) {
        return None;
    }
    let window = (duration * TAIL_SHARE).clamp(TAIL_MIN_SEC, TAIL_MAX_SEC).min(duration);
    let start = (duration - window).floor().max(0.0);
    // One second more than is left, so the last frame is not cut off.
    let length = (duration - start).ceil() + 1.0;
    Some((start as u32, length as u32))
}

fn classify(frame: &[u8]) -> Sample {
    let (mut dark, mut edge, mut centre) = (0usize, 0u32, 0u32);
    for (cell, &value) in frame.iter().enumerate() {
        if (value as f32) < DARK_BELOW * 255.0 {
            dark += 1;
        }
        let column = cell % GRID_WIDTH;
        if column < EDGE_COLUMNS || column >= GRID_WIDTH - EDGE_COLUMNS {
            edge += value as u32;
        } else {
            centre += value as u32;
        }
    }
    let edge_mean = edge as f32 / (2 * EDGE_COLUMNS * GRID_HEIGHT) as f32 / 255.0;
    let centre_mean = centre as f32 / ((GRID_WIDTH - 2 * EDGE_COLUMNS) * GRID_HEIGHT) as f32 / 255.0;
    let credits = dark as f32 >= DARK_SHARE * CELLS as f32 && edge_mean <= EDGE_MAX;
    Sample {
        credits,
        text: credits && centre_mean >= edge_mean + TEXT_MIN,
    }
}

/// Turns the pass's bytes into samples, whatever way the pipe splits them.
#[derive(Default)]
struct TailReader {
    samples: Vec<Sample>,
    /// Bytes of a frame that was split across two reads.
    pending: Vec<u8>,
}

impl TailReader {
    fn push_bytes(&mut self, mut chunk: &[u8]) {
        if !self.pending.is_empty() {
            let take = (CELLS - self.pending.len()).min(chunk.len());
            self.pending.extend_from_slice(&chunk[..take]);
            chunk = &chunk[take..];
            if self.pending.len() < CELLS {
                return;
            }
            self.samples.push(classify(&self.pending));
            self.pending.clear();
        }
        let mut frames = chunk.chunks_exact(CELLS);
        for frame in &mut frames {
            self.samples.push(classify(frame));
        }
        self.pending.extend_from_slice(frames.remainder());
    }

    fn finish(self) -> Vec<Sample> {
        self.samples
    }
}

/// Finds the credits in a run of samples that starts at `start_sec`, and the scenes after them.
fn find_scenes(samples: &[Sample], start_sec: f64) -> Option<(f64, Vec<[f64; 2]>)> {
    let time = |index: usize| start_sec + index as f64 / SAMPLE_FPS as f64;
    let mut credits: Vec<bool> = samples.iter().map(|sample| sample.credits).collect();
    let total = credits.len();

    // A moment of picture inside the credits, a logo or a flash of white, does not end them.
    let mut index = 0;
    while index < total {
        if credits[index] {
            index += 1;
            continue;
        }
        let mut end = index;
        while end < total && !credits[end] {
            end += 1;
        }
        if index > 0 && end < total && end - index < GAP_SEC * SAMPLE_FPS {
            credits[index..end].fill(true);
        }
        index = end;
    }

    // Runs of one kind, as (credits, first sample, one past the last).
    let mut runs: Vec<(bool, usize, usize)> = Vec::new();
    for (index, &flag) in credits.iter().enumerate() {
        match runs.last_mut() {
            Some(run) if run.0 == flag => run.2 = index + 1,
            _ => runs.push((flag, index, index + 1)),
        }
    }

    for &(is_credits, from, to) in &runs {
        if !is_credits || to - from < MIN_CREDITS_SEC * SAMPLE_FPS {
            continue;
        }
        // Black alone is a fade or a pause, not credits.
        let with_text = samples[from..to].iter().filter(|sample| sample.text).count();
        if (with_text as f64) < TEXT_SHARE * (to - from) as f64 {
            continue;
        }
        // A dark scene well before the end is followed by a lot of film; credits are not.
        let after = credits[from..].iter().filter(|&&flag| flag).count();
        if (after as f64) < CREDITS_SHARE * (total - from) as f64 {
            continue;
        }
        let scenes = runs
            .iter()
            .filter(|run| !run.0 && run.1 >= to && run.2 - run.1 >= MIN_SCENE_SEC * SAMPLE_FPS)
            .map(|run| [time(run.1), time(run.2)])
            .collect();
        return Some((time(from), scenes));
    }
    None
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
        "{CACHE_VERSION}\n{}\n{}\n{}\n{stream}",
        source.display(),
        metadata.len(),
        modified.as_nanos(),
    );
    Ok(dir.join(format!("{}.json", blake3::hash(key.as_bytes()).to_hex())))
}

/// A cached result is used only when it describes the same stream and is well formed.
fn valid_cached(cached: &OracleCredits, source: &str, stream: i64) -> bool {
    let in_film = |value: f64| value.is_finite() && (0.0..=MAX_FILM_SEC + 1.0).contains(&value);
    cached.source_path == source
        && cached.stream == stream
        && cached.credits_start.map_or(true, in_film)
        && (cached.credits_start.is_some() || cached.scenes.is_empty())
        && cached
            .scenes
            .iter()
            .all(|scene| in_film(scene[0]) && in_film(scene[1]) && scene[0] < scene[1])
}

async fn read_cache(file: &Path, source: &str, stream: i64) -> Option<OracleCredits> {
    let content = tokio::fs::read_to_string(file).await.ok()?;
    match serde_json::from_str::<OracleCredits>(&content) {
        Ok(cached) if valid_cached(&cached, source, stream) => Some(cached),
        _ => {
            let _ = tokio::fs::remove_file(file).await;
            None
        }
    }
}

/// Decodes the tail of the picture, two frames a second, into samples.
async fn decode_tail(
    ffmpeg_bin: &Path,
    source: &Path,
    stream: i64,
    (start, length): (u32, u32),
    urgent: bool,
    generation: u64,
    tasks: &HeatmapTaskManager,
) -> Result<Vec<Sample>, String> {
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
        // Only brightness on a coarse grid is read, two frames a second: deblocking
        // and frames nothing else depends on are wasted work.
        "-skip_loop_filter",
        "all",
        "-skip_frame",
        "noref",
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
            &format!("fps={SAMPLE_FPS},scale={GRID_WIDTH}:{GRID_HEIGHT}:flags=area,format=gray"),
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

    let mut reader = TailReader::default();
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
        reader.push_bytes(&buffer[..read]);
    }
    // A failed exit means the tail was cut short; such a result must not be cached.
    tasks.finish_active_child(generation).await?;
    Ok(reader.finish())
}

/// Reads the tail of the playing film, from cache when possible, and says where
/// its credits start and what picture follows them. `urgent` is for a film
/// whose playhead is already near its end.
///
/// Errors are codes: `TaskCancelled` (replaced by a newer request or the file
/// changed) and `Oracle*`.
#[tauri::command]
pub async fn scan_credits(
    path: String,
    urgent: bool,
    task_manager: State<'_, OracleCreditsTaskManager>,
    state: State<'_, crate::commands::PlayerState>,
) -> Result<OracleCredits, String> {
    let tasks = &task_manager.0;
    let generation = tasks.start_request().await;
    tasks.set_playback_source(&state.mpv);

    let (source, stream) = resolve_video(&state.mpv, &path)?;
    let source_path = source.to_string_lossy().to_string();
    let nothing = OracleCredits {
        source_path: source_path.clone(),
        stream,
        credits_start: None,
        scenes: Vec::new(),
    };
    let duration = state.mpv.get_property_double("duration").unwrap_or(0.0);
    let Some(window) = tail_window(duration) else {
        return Ok(nothing);
    };

    let dir = crate::app_cache::root()?.join("oracle");
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|e| format!("OracleCache: {e}"))?;
    let cache_file = cache_file(&dir, &source, stream)?;
    if let Some(cached) = read_cache(&cache_file, &source_path, stream).await {
        return Ok(cached);
    }
    if !tasks.is_generation_current(generation) {
        return Err("TaskCancelled".into());
    }

    let samples = decode_tail(&resolve_ffmpeg_path(), &source, stream, window, urgent, generation, tasks).await?;
    if !tasks.is_generation_current(generation) {
        return Err("TaskCancelled".into());
    }
    let found = match find_scenes(&samples, window.0 as f64) {
        Some((credits_start, scenes)) => OracleCredits {
            credits_start: Some(credits_start),
            scenes,
            ..nothing
        },
        None => nothing,
    };
    if let Ok(json) = serde_json::to_string(&found) {
        let _ = save_cache_atomically(&cache_file, &json, tasks, generation).await;
    }
    Ok(found)
}

/// Stops a running pass, for example when the feature is switched off.
#[tauri::command]
pub async fn cancel_credits_scan(task_manager: State<'_, OracleCreditsTaskManager>) -> Result<(), String> {
    task_manager.0.abort_current().await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const BLACK: u8 = 0;

    fn picture() -> Vec<u8> {
        vec![128; CELLS]
    }

    fn black() -> Vec<u8> {
        vec![BLACK; CELLS]
    }

    /// A black frame with faint text in rows of its middle, as scrolling credits come out of the shrink.
    fn credits() -> Vec<u8> {
        let mut frame = black();
        for row in (2..GRID_HEIGHT).step_by(3) {
            for column in 10..22 {
                frame[row * GRID_WIDTH + column] = 40;
            }
        }
        frame
    }

    /// `seconds` of one frame.
    fn hold(frame: &[u8], seconds: usize) -> Vec<Sample> {
        vec![classify(frame); seconds * SAMPLE_FPS]
    }

    fn film(parts: &[(&[u8], usize)]) -> Vec<Sample> {
        parts.iter().flat_map(|(frame, seconds)| hold(frame, *seconds)).collect()
    }

    #[test]
    fn a_frame_is_credits_only_when_it_is_black_with_black_edges() {
        assert_eq!(classify(&credits()), Sample { credits: true, text: true });
        assert_eq!(classify(&black()), Sample { credits: true, text: false });
        assert_eq!(classify(&picture()), Sample { credits: false, text: false });

        // A dim scene: every cell is dark, but its edges carry light.
        let dim = vec![24u8; CELLS];
        assert_eq!(classify(&dim), Sample { credits: false, text: false });

        // A bright card that covers a fifth of the frame is picture, not text.
        let mut card = black();
        for cell in card.iter_mut().take(CELLS / 5 + GRID_WIDTH) {
            *cell = 230;
        }
        assert!(!classify(&card).credits);
    }

    #[test]
    fn a_scene_after_the_credits_is_found() {
        let samples = film(&[(&picture(), 40), (&credits(), 60), (&picture(), 20), (&black(), 5)]);
        let (start, scenes) = find_scenes(&samples, 1000.0).unwrap();
        assert_eq!(start, 1040.0);
        assert_eq!(scenes, vec![[1100.0, 1120.0]]);
    }

    #[test]
    fn credits_that_run_to_the_end_have_no_scene() {
        let samples = film(&[(&picture(), 40), (&credits(), 60), (&black(), 5)]);
        assert_eq!(find_scenes(&samples, 0.0), Some((40.0, Vec::new())));
    }

    #[test]
    fn a_scene_in_the_middle_of_the_credits_and_one_at_their_end_are_both_found() {
        let samples = film(&[
            (&picture(), 60),
            (&credits(), 150),
            (&picture(), 25),
            (&credits(), 60),
            (&picture(), 15),
            (&black(), 5),
        ]);
        let (start, scenes) = find_scenes(&samples, 0.0).unwrap();
        assert_eq!(start, 60.0);
        assert_eq!(scenes, vec![[210.0, 235.0], [295.0, 310.0]]);
    }

    #[test]
    fn a_short_logo_inside_or_after_the_credits_is_not_a_scene() {
        // Two seconds of picture inside the credits, then eight seconds of it at the end.
        let samples = film(&[
            (&picture(), 40),
            (&credits(), 30),
            (&picture(), 2),
            (&credits(), 30),
            (&picture(), 8),
            (&black(), 4),
        ]);
        assert_eq!(find_scenes(&samples, 0.0), Some((40.0, Vec::new())));
    }

    #[test]
    fn a_film_without_credits_has_nothing() {
        assert_eq!(find_scenes(&film(&[(&picture(), 300)]), 0.0), None);
        // Credits shorter than half a minute are not taken as credits.
        assert_eq!(find_scenes(&film(&[(&picture(), 100), (&credits(), 20), (&picture(), 15)]), 0.0), None);
        // A long black pause shows no text.
        assert_eq!(find_scenes(&film(&[(&picture(), 100), (&black(), 60), (&picture(), 15)]), 0.0), None);
        assert_eq!(find_scenes(&[], 0.0), None);
    }

    #[test]
    fn a_dark_title_card_well_before_the_end_is_not_the_credits() {
        // A minute that looks like credits, then two minutes of film, then the real credits and a scene.
        let samples = film(&[
            (&picture(), 30),
            (&credits(), 60),
            (&picture(), 120),
            (&credits(), 90),
            (&picture(), 15),
        ]);
        let (start, scenes) = find_scenes(&samples, 0.0).unwrap();
        assert_eq!(start, 210.0);
        assert_eq!(scenes, vec![[300.0, 315.0]]);

        // Without real credits after it, nothing is said at all.
        let samples = film(&[(&picture(), 30), (&credits(), 60), (&picture(), 120)]);
        assert_eq!(find_scenes(&samples, 0.0), None);
    }

    /// A known limit, kept here so nobody takes it for covered: a dark scene
    /// lit only in its middle, with black edges, reads as credits. When it comes
    /// shortly before the real credits, the film's own ending is announced as
    /// "a scene that may follow".
    #[test]
    fn a_dark_scene_with_black_edges_is_taken_for_credits() {
        let mut night = black();
        for row in 5..13 {
            for column in 12..20 {
                night[row * GRID_WIDTH + column] = 80;
            }
        }
        assert_eq!(classify(&night), Sample { credits: true, text: true });

        // Two minutes of it, half a minute of bright ending, six minutes of credits.
        let samples = film(&[(&picture(), 420), (&night, 120), (&picture(), 30), (&credits(), 360)]);
        assert_eq!(find_scenes(&samples, 0.0), Some((420.0, vec![[540.0, 570.0]])));
    }

    #[test]
    fn the_tail_is_a_quarter_of_the_film_within_five_and_fifteen_minutes() {
        // Two hours: the last fifteen minutes.
        assert_eq!(tail_window(7200.0), Some((6300, 901)));
        // Forty minutes: a quarter of it.
        assert_eq!(tail_window(2400.0), Some((1800, 601)));
        // Twelve minutes: the last five.
        assert_eq!(tail_window(735.4), Some((435, 302)));
        // Three minutes: all of it.
        assert_eq!(tail_window(180.0), Some((0, 181)));
        // Too short, unknown or absurd lengths are not read.
        assert_eq!(tail_window(45.0), None);
        assert_eq!(tail_window(0.0), None);
        assert_eq!(tail_window(f64::NAN), None);
        assert_eq!(tail_window(f64::INFINITY), None);
        assert_eq!(tail_window(1.0e9), None);
    }

    #[test]
    fn odd_sized_reads_give_the_same_samples() {
        let bytes: Vec<u8> = [picture(), credits(), black(), credits(), picture()].concat();
        let mut whole = TailReader::default();
        whole.push_bytes(&bytes);
        let mut pieces = TailReader::default();
        for piece in bytes.chunks(97) {
            pieces.push_bytes(piece);
        }
        let whole = whole.finish();
        assert_eq!(whole.len(), 5);
        assert_eq!(whole, pieces.finish());
    }

    #[test]
    fn cached_result_must_match_the_stream_and_be_well_formed() {
        let good = OracleCredits {
            source_path: "film.mkv".into(),
            stream: 0,
            credits_start: Some(480.0),
            scenes: vec![[630.0, 655.0]],
        };
        assert!(valid_cached(&good, "film.mkv", 0));
        assert!(!valid_cached(&good, "other.mkv", 0));
        assert!(!valid_cached(&good, "film.mkv", 1));
        let none = OracleCredits { credits_start: None, scenes: Vec::new(), ..good.clone() };
        assert!(valid_cached(&none, "film.mkv", 0));
        // Scenes without credits, a scene that ends before it starts, a time that is not a number.
        assert!(!valid_cached(&OracleCredits { credits_start: None, ..good.clone() }, "film.mkv", 0));
        assert!(!valid_cached(&OracleCredits { scenes: vec![[655.0, 630.0]], ..good.clone() }, "film.mkv", 0));
        assert!(!valid_cached(&OracleCredits { credits_start: Some(f64::NAN), ..good.clone() }, "film.mkv", 0));
    }

    #[test]
    fn cache_key_follows_the_file_and_the_stream() {
        let dir = std::env::temp_dir().join(format!("aura-oracle-credits-key-{}", std::process::id()));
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

    /// Runs the real FFmpeg pass on a generated film: twenty seconds of picture,
    /// forty of light bars on black, fifteen of picture again.
    #[test]
    fn real_ffmpeg_pass_finds_a_scene_after_generated_credits() {
        let ffmpeg = resolve_ffmpeg_path();
        if !ffmpeg.is_file() {
            eprintln!("skipped: no ffmpeg at {}", ffmpeg.display());
            return;
        }
        let dir = std::env::temp_dir().join(format!("aura-oracle-credits-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let source = dir.join("ending.mkv");
        let bars = "drawbox=x=110:y=40:w=100:h=6:color=white:t=fill,\
                    drawbox=x=120:y=80:w=80:h=6:color=white:t=fill,\
                    drawbox=x=100:y=120:w=120:h=6:color=white:t=fill";
        let made = std::process::Command::new(&ffmpeg)
            .args(["-nostdin", "-hide_banner", "-loglevel", "error", "-y", "-filter_complex"])
            .arg(format!(
                "color=c=gray:s=320x180:r=24:d=20[a];color=c=black:s=320x180:r=24:d=40,{bars}[b];\
                 color=c=gray:s=320x180:r=24:d=15[c];[a][b][c]concat=n=3:v=1:a=0,format=yuv420p[v]"
            ))
            .args(["-map", "[v]", "-c:v", "mpeg4", "-q:v", "3"])
            .arg(&source)
            .status()
            .unwrap();
        assert!(made.success());

        let samples = tauri::async_runtime::block_on(async {
            let tasks = HeatmapTaskManager::new();
            let generation = tasks.start_request().await;
            decode_tail(&ffmpeg, &source, 0, (0, 76), true, generation, &tasks).await
        });
        let _ = std::fs::remove_dir_all(&dir);
        let samples = samples.unwrap();
        assert!((149..=152).contains(&samples.len()), "{} samples", samples.len());
        let (start, scenes) = find_scenes(&samples, 0.0).unwrap();
        assert!((start - 20.0).abs() <= 0.5, "{start}");
        assert_eq!(scenes.len(), 1, "{scenes:?}");
        assert!((scenes[0][0] - 60.0).abs() <= 0.5 && (scenes[0][1] - 75.0).abs() <= 1.0, "{scenes:?}");
    }
}
