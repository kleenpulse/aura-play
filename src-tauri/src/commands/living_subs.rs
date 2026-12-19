//! Living subtitles: which side each moment of the sound comes from, and the
//! switch that hands the captions to the interface.
//!
//! One background FFmpeg pass decodes the selected audio stream to 8 kHz
//! stereo PCM and stores, for every quarter second, how far the sound leans
//! left or right. The interface uses it to put a caption like "[door slams]"
//! on the side the sound is on. The line sizes come from the loudness
//! envelope Elastic time already keeps, so this pass stores nothing else.
//!
//! The pass has its own task manager (see `elastic.rs`), so it never cancels
//! another analysis and is never cancelled by one.

use super::elastic::resolve_source;
use super::heatmap::cache::save_cache_atomically;
use super::heatmap::{build_ffmpeg_command, resolve_ffmpeg_path, HeatmapTaskManager};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;
use tauri::State;
use tokio::io::AsyncReadExt;

const SAMPLE_RATE_HZ: u32 = 8000;
/// Length of one window in seconds; the same grid as the loudness envelope.
pub const SIDES_WINDOW_SEC: f64 = 0.25;
const WINDOW_FRAMES: u32 = 2000;
/// A window quieter than this on both sides (about -70 dBFS) has no side.
const SILENCE_MEAN_SQUARE: f64 = 1e-7;
/// Upper bound of the stored length (24 hours).
const MAX_WINDOWS: usize = 24 * 3600 * 4;
/// Part of the cache key; raise it when the pass or the stored format changes.
const CACHE_VERSION: &str = "sides-v1";

/// Separate Tauri state for this pass (state is keyed by type).
#[derive(Clone, Default)]
pub struct LivingSubsTaskManager(HeatmapTaskManager);

/// Where the sound of one audio stream sits between left and right, in fixed windows.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SoundSides {
    pub source_path: String,
    pub stream: i64,
    pub window_sec: f64,
    /// One value per window: -100 is all left, 0 is the middle (or silence), 100 is all right.
    pub sides: Vec<i8>,
}

/// Turns the mean squares of the two channels of a window into a stored side.
pub fn side_from_mean_squares(left: f64, right: f64) -> i8 {
    if !left.is_finite() || !right.is_finite() || left < 0.0 || right < 0.0 {
        return 0;
    }
    if left < SILENCE_MEAN_SQUARE && right < SILENCE_MEAN_SQUARE {
        return 0;
    }
    let (left, right) = (left.sqrt(), right.sqrt());
    (100.0 * (right - left) / (right + left)).round().clamp(-100.0, 100.0) as i8
}

/// Collects interleaved stereo 16-bit PCM into window sides, whatever way the pipe splits the bytes.
#[derive(Debug, Default)]
pub struct SidesAccumulator {
    sides: Vec<i8>,
    left_sq: f64,
    right_sq: f64,
    frames: u32,
    /// Bytes of a frame that was split across two reads.
    pending: Vec<u8>,
}

impl SidesAccumulator {
    pub fn push_bytes(&mut self, mut chunk: &[u8]) {
        if !self.pending.is_empty() {
            let need = 4 - self.pending.len();
            let take = need.min(chunk.len());
            self.pending.extend_from_slice(&chunk[..take]);
            chunk = &chunk[take..];
            if self.pending.len() < 4 {
                return;
            }
            let frame = [self.pending[0], self.pending[1], self.pending[2], self.pending[3]];
            self.pending.clear();
            self.push_frame(frame);
        }
        let (frames, rest) = chunk.as_chunks::<4>();
        for &frame in frames {
            self.push_frame(frame);
        }
        self.pending.extend_from_slice(rest);
    }

    #[inline]
    fn push_frame(&mut self, frame: [u8; 4]) {
        let left = i16::from_le_bytes([frame[0], frame[1]]) as f64 / 32768.0;
        let right = i16::from_le_bytes([frame[2], frame[3]]) as f64 / 32768.0;
        self.left_sq += left * left;
        self.right_sq += right * right;
        self.frames += 1;
        if self.frames == WINDOW_FRAMES {
            self.close_window();
        }
    }

    fn close_window(&mut self) {
        if self.sides.len() < MAX_WINDOWS {
            let frames = self.frames as f64;
            self.sides
                .push(side_from_mean_squares(self.left_sq / frames, self.right_sq / frames));
        }
        self.left_sq = 0.0;
        self.right_sq = 0.0;
        self.frames = 0;
    }

    /// A trailing part of a window counts only when it covers at least half of one.
    pub fn finish(mut self) -> Vec<i8> {
        if self.frames >= WINDOW_FRAMES / 2 {
            self.close_window();
        }
        self.sides
    }
}

fn cache_file(dir: &Path, source: &Path, stream: i64) -> Result<PathBuf, String> {
    let metadata = source
        .metadata()
        .map_err(|_| "LivingSubsSourceUnavailable".to_string())?;
    if !metadata.is_file() {
        return Err("LivingSubsSourceUnavailable".into());
    }
    let modified = metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .unwrap_or_default();
    let key = format!(
        "{CACHE_VERSION}\n{}\n{}\n{}\n{stream}\n{SIDES_WINDOW_SEC}",
        source.display(),
        metadata.len(),
        modified.as_nanos(),
    );
    Ok(dir.join(format!("{}.json", blake3::hash(key.as_bytes()).to_hex())))
}

/// A cached result is used only when it describes the same stream and is well formed.
fn valid_cached(cached: &SoundSides, source: &str, stream: i64) -> bool {
    cached.source_path == source
        && cached.stream == stream
        && cached.window_sec == SIDES_WINDOW_SEC
        && !cached.sides.is_empty()
        && cached.sides.len() <= MAX_WINDOWS
        && cached.sides.iter().all(|side| (-100..=100).contains(side))
}

/// Decodes one audio stream and returns its window sides.
async fn decode_sides(
    ffmpeg_bin: &Path,
    source: &Path,
    stream: i64,
    generation: u64,
    tasks: &HeatmapTaskManager,
) -> Result<Vec<i8>, String> {
    let mut cmd = build_ffmpeg_command(ffmpeg_bin);
    cmd.args([
        "-hide_banner",
        "-nostats",
        "-loglevel",
        "error",
        "-threads",
        "2",
        "-protocol_whitelist",
        "file",
        "-i",
    ])
    .arg(source)
    .args(["-map", &format!("0:{stream}"), "-vn", "-sn", "-dn"])
    // A surround stream is folded to two channels, so its side speakers still
    // count for their side. The high-pass keeps rumble, which has no direction, out.
    .args([
        "-af",
        &format!("aformat=sample_rates={SAMPLE_RATE_HZ}:channel_layouts=stereo,highpass=f=120"),
        "-f",
        "s16le",
        "-",
    ]);

    tasks.wait_for_read(generation).await?;
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("LivingSubsFfmpegStart: {e}"))?;
    let mut stdout = child
        .stdout
        .take()
        .ok_or("LivingSubsFfmpegStart: no stdout")?;
    if !tasks.set_active_child(child, generation).await {
        return Err("TaskCancelled".into());
    }

    let mut accumulator = SidesAccumulator::default();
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
                return Err(format!("LivingSubsFfmpegRead: {e}"));
            }
        };
        if read == 0 {
            break;
        }
        if !tasks.is_generation_current(generation) {
            tasks.clear_active_child(generation).await;
            return Err("TaskCancelled".into());
        }
        accumulator.push_bytes(&buffer[..read]);
    }
    // A failed exit means the stream was cut short; such a result must not be cached.
    tasks.finish_active_child(generation).await?;

    let sides = accumulator.finish();
    if sides.is_empty() {
        return Err("LivingSubsNoAudio".into());
    }
    Ok(sides)
}

/// Returns where the sound of the playing audio track sits, from cache when possible.
///
/// Errors are codes: `TaskCancelled` (replaced by a newer request or the file changed),
/// `ElasticNoAudio` and `ElasticSourceUnavailable` (from the shared track lookup),
/// `LivingSubs*`.
#[tauri::command]
pub async fn get_sound_sides(
    path: String,
    aid: i64,
    task_manager: State<'_, LivingSubsTaskManager>,
    state: State<'_, crate::commands::PlayerState>,
) -> Result<SoundSides, String> {
    let tasks = &task_manager.0;
    let generation = tasks.start_request().await;
    tasks.set_playback_source(&state.mpv);

    let (source, stream) = resolve_source(&state.mpv, &path, aid)?;
    let source_path = source.to_string_lossy().to_string();
    let dir = crate::app_cache::root()?.join("living-subs");
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|e| format!("LivingSubsCache: {e}"))?;
    let cache_file = cache_file(&dir, &source, stream)?;

    if let Ok(content) = tokio::fs::read_to_string(&cache_file).await {
        if !tasks.is_generation_current(generation) {
            return Err("TaskCancelled".into());
        }
        match serde_json::from_str::<SoundSides>(&content) {
            Ok(cached) if valid_cached(&cached, &source_path, stream) => return Ok(cached),
            _ => {
                let _ = tokio::fs::remove_file(&cache_file).await;
            }
        }
    }

    let sides = decode_sides(&resolve_ffmpeg_path(), &source, stream, generation, tasks).await?;
    if !tasks.is_generation_current(generation) {
        return Err("TaskCancelled".into());
    }
    let result = SoundSides {
        source_path,
        stream,
        window_sec: SIDES_WINDOW_SEC,
        sides,
    };
    if let Ok(json) = serde_json::to_string(&result) {
        let _ = save_cache_atomically(&cache_file, &json, tasks, generation).await;
    }
    Ok(result)
}

/// Stops a running pass, for example when the feature is switched off.
#[tauri::command]
pub async fn cancel_sound_sides(
    task_manager: State<'_, LivingSubsTaskManager>,
) -> Result<(), String> {
    task_manager.0.abort_current().await;
    Ok(())
}

/// Hands the captions to the interface (`true`: the player stops drawing the
/// main subtitle track) or back to the player.
#[tauri::command]
pub fn set_living_subs_takeover(
    active: bool,
    state: State<'_, crate::commands::PlayerState>,
) -> Result<(), String> {
    super::mini_player::set_main_subtitles_visible(&state, !active);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Interleaved stereo PCM from a left and a right amplitude, as a 440 Hz tone.
    fn tone(seconds: f64, left: f64, right: f64) -> Vec<u8> {
        let total = (seconds * SAMPLE_RATE_HZ as f64).round() as usize;
        let mut bytes = Vec::with_capacity(total * 4);
        for i in 0..total {
            let t = i as f64 / SAMPLE_RATE_HZ as f64;
            let wave = (2.0 * std::f64::consts::PI * 440.0 * t).sin() * 32767.0;
            bytes.extend_from_slice(&((wave * left).round() as i16).to_le_bytes());
            bytes.extend_from_slice(&((wave * right).round() as i16).to_le_bytes());
        }
        bytes
    }

    fn sides_of(bytes: &[u8]) -> Vec<i8> {
        let mut accumulator = SidesAccumulator::default();
        accumulator.push_bytes(bytes);
        accumulator.finish()
    }

    #[test]
    fn a_sound_on_one_side_reads_as_that_side() {
        assert_eq!(sides_of(&tone(0.5, 0.5, 0.0)), vec![-100, -100]);
        assert_eq!(sides_of(&tone(0.5, 0.0, 0.5)), vec![100, 100]);
        assert_eq!(sides_of(&tone(0.5, 0.5, 0.5)), vec![0, 0]);
    }

    #[test]
    fn a_lean_is_in_proportion() {
        // Twice the amplitude on the right: (2 - 1) / (2 + 1) = 33.
        assert_eq!(sides_of(&tone(0.25, 0.25, 0.5)), vec![33]);
        assert_eq!(sides_of(&tone(0.25, 0.5, 0.25)), vec![-33]);
    }

    #[test]
    fn silence_has_no_side() {
        assert_eq!(sides_of(&tone(0.5, 0.0, 0.0)), vec![0, 0]);
        // Far below hearing on one side only is still silence, not "all right".
        assert_eq!(sides_of(&tone(0.25, 0.0, 0.0001)), vec![0]);
        assert_eq!(side_from_mean_squares(f64::NAN, 0.1), 0);
        assert_eq!(side_from_mean_squares(-1.0, 0.1), 0);
    }

    #[test]
    fn trailing_part_counts_from_half_a_window() {
        assert_eq!(sides_of(&tone(1.1, 0.5, 0.5)).len(), 4);
        assert_eq!(sides_of(&tone(1.13, 0.5, 0.5)).len(), 5);
    }

    #[test]
    fn odd_sized_reads_give_the_same_sides() {
        let mut bytes = tone(0.5, 0.5, 0.1);
        bytes.extend(tone(0.5, 0.1, 0.5));
        let whole = sides_of(&bytes);
        assert_eq!(whole.len(), 4);
        for size in [1usize, 3, 5, 7, 1001] {
            let mut accumulator = SidesAccumulator::default();
            for chunk in bytes.chunks(size) {
                accumulator.push_bytes(chunk);
            }
            assert_eq!(accumulator.finish(), whole, "chunk size {size}");
        }
    }

    #[test]
    fn cached_sides_must_match_the_stream_and_be_well_formed() {
        let good = SoundSides {
            source_path: "film.mkv".into(),
            stream: 1,
            window_sec: SIDES_WINDOW_SEC,
            sides: vec![-100, 0, 100],
        };
        assert!(valid_cached(&good, "film.mkv", 1));
        assert!(!valid_cached(&good, "other.mkv", 1));
        assert!(!valid_cached(&good, "film.mkv", 2));
        let mut bad = good.clone();
        bad.sides.push(101);
        assert!(!valid_cached(&bad, "film.mkv", 1));
        bad = good.clone();
        bad.sides.clear();
        assert!(!valid_cached(&bad, "film.mkv", 1));
        bad = good.clone();
        bad.window_sec = 0.5;
        assert!(!valid_cached(&bad, "film.mkv", 1));
    }

    #[test]
    fn cache_key_follows_the_file_and_the_stream() {
        let dir = Path::new("cache");
        let source = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/commands/living_subs.rs");
        let first = cache_file(dir, &source, 1).unwrap();
        assert_eq!(first, cache_file(dir, &source, 1).unwrap());
        assert_ne!(first, cache_file(dir, &source, 2).unwrap());
        assert!(cache_file(dir, Path::new("missing-file.mkv"), 1).is_err());
    }

    /// Runs the real FFmpeg pass on a generated file: two seconds on the left, then two on the right.
    #[test]
    fn real_ffmpeg_pass_tells_left_from_right() {
        let ffmpeg = resolve_ffmpeg_path();
        if !ffmpeg.is_file() {
            eprintln!("skipped: no ffmpeg at {}", ffmpeg.display());
            return;
        }
        let dir = std::env::temp_dir().join(format!("aura-living-subs-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let source = dir.join("left-then-right.wav");
        let made = std::process::Command::new(&ffmpeg)
            .args(["-nostdin", "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i"])
            .arg("aevalsrc=if(lt(t\\,2)\\,0.5*sin(2*PI*440*t)\\,0)|if(gte(t\\,2)\\,0.5*sin(2*PI*440*t)\\,0):d=4:s=48000")
            .arg(&source)
            .status()
            .unwrap();
        assert!(made.success());

        let sides = tauri::async_runtime::block_on(async {
            let tasks = HeatmapTaskManager::new();
            let generation = tasks.start_request().await;
            decode_sides(&ffmpeg, &source, 0, generation, &tasks).await
        });
        let _ = std::fs::remove_dir_all(&dir);
        let sides = sides.unwrap();

        assert_eq!(sides.len(), 16, "four seconds in quarter-second windows");
        for side in &sides[1..7] {
            assert!(*side <= -90, "left part reads {side}");
        }
        for side in &sides[9..15] {
            assert!(*side >= 90, "right part reads {side}");
        }
    }
}
