//! Elastic time: the loudness envelope of the selected audio stream.
//!
//! One background FFmpeg pass decodes the stream to 8 kHz mono PCM and stores
//! how loud each quarter second is. The frontend turns that envelope into a
//! playback speed curve (quiet stretches faster, active ones at normal speed),
//! so changing the feature's settings never needs a second pass.
//!
//! The pass reuses the heatmap plumbing (process helper, generation-based
//! cancellation, yielding to playback, atomic cache writes) through its own
//! task manager, so it never cancels a heatmap analysis and is never cancelled
//! by one.

use super::background_io::same_path;
use super::heatmap::cache::save_cache_atomically;
use super::heatmap::{build_ffmpeg_command, resolve_ffmpeg_path, HeatmapTaskManager};
use crate::mpv_manager::MpvManager;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;
use tauri::State;
use tokio::io::AsyncReadExt;

/// Speech and most film sound sit well below 4 kHz, and a low rate keeps the pass cheap.
const SAMPLE_RATE_HZ: u32 = 8000;
/// Length of one envelope window in seconds.
pub const WINDOW_SEC: f64 = 0.25;
const WINDOW_SAMPLES: u32 = 2000;
/// Level 0 stands for this loudness or quieter.
const FLOOR_DB: f64 = -90.0;
/// Level for 0 dBFS; one step is half a decibel.
pub const MAX_LEVEL: u8 = 180;
/// Upper bound of the envelope length (24 hours), so a broken stream cannot grow it without limit.
const MAX_WINDOWS: usize = 24 * 3600 * 4;
/// Part of the cache key; raise it when the pass or the stored format changes.
const CACHE_VERSION: &str = "elastic-v1";

/// Separate Tauri state for the elastic pass (state is keyed by type).
#[derive(Clone, Default)]
pub struct ElasticTaskManager(HeatmapTaskManager);

/// Loudness of one audio stream in fixed windows.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ElasticEnvelope {
    /// File the stream was read from: the media file, or an external audio file.
    pub source_path: String,
    /// Index of the stream inside that file, as FFmpeg counts it.
    pub stream: i64,
    pub window_sec: f64,
    /// One value per window: 0 is -90 dBFS or quieter, 180 is 0 dBFS, in half-decibel steps.
    pub levels: Vec<u8>,
}

/// Turns the mean square of a window into a stored level.
pub fn level_from_mean_square(mean_square: f64) -> u8 {
    if !mean_square.is_finite() || mean_square <= 0.0 {
        return 0;
    }
    let db = 10.0 * mean_square.log10();
    ((db - FLOOR_DB) * 2.0).round().clamp(0.0, MAX_LEVEL as f64) as u8
}

/// Collects mono 16-bit PCM into window levels, whatever way the pipe splits the bytes.
#[derive(Debug, Default)]
pub struct EnvelopeAccumulator {
    levels: Vec<u8>,
    sum_sq: f64,
    count: u32,
    /// Low byte of a sample that was split across two reads.
    pending: Option<u8>,
}

impl EnvelopeAccumulator {
    pub fn push_bytes(&mut self, mut chunk: &[u8]) {
        if let Some(low) = self.pending.take() {
            let Some((&high, rest)) = chunk.split_first() else {
                self.pending = Some(low);
                return;
            };
            self.push_sample(i16::from_le_bytes([low, high]));
            chunk = rest;
        }
        let (pairs, rest) = chunk.as_chunks::<2>();
        for &pair in pairs {
            self.push_sample(i16::from_le_bytes(pair));
        }
        if let [low] = rest {
            self.pending = Some(*low);
        }
    }

    #[inline]
    fn push_sample(&mut self, sample: i16) {
        let value = sample as f64 / 32768.0;
        self.sum_sq += value * value;
        self.count += 1;
        if self.count == WINDOW_SAMPLES {
            self.close_window();
        }
    }

    fn close_window(&mut self) {
        if self.levels.len() < MAX_WINDOWS {
            self.levels
                .push(level_from_mean_square(self.sum_sq / self.count as f64));
        }
        self.sum_sq = 0.0;
        self.count = 0;
    }

    /// A trailing part of a window counts only when it covers at least half of one.
    pub fn finish(mut self) -> Vec<u8> {
        if self.count >= WINDOW_SAMPLES / 2 {
            self.close_window();
        }
        self.levels
    }
}

/// Finds the file and the FFmpeg stream index behind the selected audio track.
pub(super) fn resolve_source(mpv: &MpvManager, path: &str, aid: i64) -> Result<(PathBuf, i64), String> {
    let playing = mpv.get_property_string("path").unwrap_or_default();
    if !same_path(&playing, path) {
        return Err("TaskCancelled".into());
    }
    let tracks = mpv.get_tracks_snapshot()?;
    let track = tracks
        .iter()
        .find(|track| track.track_type == "audio" && track.id == aid)
        .ok_or("ElasticNoAudio")?;
    if track.ff_index < 0 {
        return Err("ElasticNoAudio".into());
    }
    let source = if track.external {
        track.external_filename.as_str()
    } else {
        path
    };
    // Streams and other sources that are not local files have nothing to scan ahead.
    let source = std::fs::canonicalize(source).map_err(|_| "ElasticSourceUnavailable")?;
    Ok((source, track.ff_index))
}

fn cache_file(dir: &Path, source: &Path, stream: i64) -> Result<PathBuf, String> {
    let metadata = source
        .metadata()
        .map_err(|_| "ElasticSourceUnavailable".to_string())?;
    if !metadata.is_file() {
        return Err("ElasticSourceUnavailable".into());
    }
    let modified = metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .unwrap_or_default();
    let key = format!(
        "{CACHE_VERSION}\n{}\n{}\n{}\n{stream}\n{WINDOW_SEC}",
        source.display(),
        metadata.len(),
        modified.as_nanos(),
    );
    Ok(dir.join(format!("{}.json", blake3::hash(key.as_bytes()).to_hex())))
}

/// A cached envelope is used only when it describes the same stream and is well formed.
fn valid_cached(envelope: &ElasticEnvelope, source: &str, stream: i64) -> bool {
    envelope.source_path == source
        && envelope.stream == stream
        && envelope.window_sec == WINDOW_SEC
        && !envelope.levels.is_empty()
        && envelope.levels.len() <= MAX_WINDOWS
        && envelope.levels.iter().all(|level| *level <= MAX_LEVEL)
}

/// Decodes one audio stream and returns its window levels.
async fn decode_envelope(
    ffmpeg_bin: &Path,
    source: &Path,
    stream: i64,
    generation: u64,
    tasks: &HeatmapTaskManager,
) -> Result<Vec<u8>, String> {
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
    // Downmix and resample first so the filter runs on little data; the
    // high-pass keeps hum and rumble from counting as activity.
    .args([
        "-af",
        &format!("aformat=sample_rates={SAMPLE_RATE_HZ}:channel_layouts=mono,highpass=f=120"),
        "-f",
        "s16le",
        "-",
    ]);

    tasks.wait_for_read(generation).await?;
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("ElasticFfmpegStart: {e}"))?;
    let mut stdout = child.stdout.take().ok_or("ElasticFfmpegStart: no stdout")?;
    if !tasks.set_active_child(child, generation).await {
        return Err("TaskCancelled".into());
    }

    let mut accumulator = EnvelopeAccumulator::default();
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
                return Err(format!("ElasticFfmpegRead: {e}"));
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
    // A failed exit means the stream was cut short; such an envelope must not be cached.
    tasks.finish_active_child(generation).await?;

    let levels = accumulator.finish();
    if levels.is_empty() {
        return Err("ElasticNoAudio".into());
    }
    Ok(levels)
}

/// Returns the loudness envelope of the audio track that is playing, from cache when possible.
///
/// Errors are codes: `TaskCancelled` (replaced by a newer request or the file changed),
/// `ElasticNoAudio`, `ElasticSourceUnavailable` (not a local file), `ElasticFfmpeg*`.
#[tauri::command]
pub async fn get_elastic_envelope(
    path: String,
    aid: i64,
    task_manager: State<'_, ElasticTaskManager>,
    state: State<'_, crate::commands::PlayerState>,
) -> Result<ElasticEnvelope, String> {
    let tasks = &task_manager.0;
    let generation = tasks.start_request().await;
    tasks.set_playback_source(&state.mpv);

    let (source, stream) = resolve_source(&state.mpv, &path, aid)?;
    let source_path = source.to_string_lossy().to_string();
    let dir = crate::app_cache::root()?.join("elastic");
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|e| format!("ElasticCache: {e}"))?;
    let cache_file = cache_file(&dir, &source, stream)?;

    if let Ok(content) = tokio::fs::read_to_string(&cache_file).await {
        if !tasks.is_generation_current(generation) {
            return Err("TaskCancelled".into());
        }
        match serde_json::from_str::<ElasticEnvelope>(&content) {
            Ok(cached) if valid_cached(&cached, &source_path, stream) => return Ok(cached),
            _ => {
                let _ = tokio::fs::remove_file(&cache_file).await;
            }
        }
    }

    let levels =
        decode_envelope(&resolve_ffmpeg_path(), &source, stream, generation, tasks).await?;
    if !tasks.is_generation_current(generation) {
        return Err("TaskCancelled".into());
    }
    let envelope = ElasticEnvelope {
        source_path,
        stream,
        window_sec: WINDOW_SEC,
        levels,
    };
    if let Ok(json) = serde_json::to_string(&envelope) {
        let _ = save_cache_atomically(&cache_file, &json, tasks, generation).await;
    }
    Ok(envelope)
}

/// Stops a running elastic pass, for example when the feature is switched off.
#[tauri::command]
pub async fn cancel_elastic_analysis(
    task_manager: State<'_, ElasticTaskManager>,
) -> Result<(), String> {
    task_manager.0.abort_current().await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pcm(samples: impl Iterator<Item = i16>) -> Vec<u8> {
        samples.flat_map(i16::to_le_bytes).collect()
    }

    fn sine(seconds: f64, amplitude: f64) -> Vec<u8> {
        let total = (seconds * SAMPLE_RATE_HZ as f64).round() as usize;
        pcm((0..total).map(|i| {
            let t = i as f64 / SAMPLE_RATE_HZ as f64;
            ((2.0 * std::f64::consts::PI * 440.0 * t).sin() * amplitude * 32767.0).round() as i16
        }))
    }

    fn levels_of(bytes: &[u8]) -> Vec<u8> {
        let mut accumulator = EnvelopeAccumulator::default();
        accumulator.push_bytes(bytes);
        accumulator.finish()
    }

    #[test]
    fn silence_is_level_zero_and_full_scale_sine_is_three_db_down() {
        let silent = levels_of(&pcm(std::iter::repeat_n(0i16, 8000)));
        assert_eq!(silent, vec![0; 4]);

        let loud = levels_of(&sine(1.0, 1.0));
        assert_eq!(loud.len(), 4);
        for level in loud {
            // -3.01 dBFS is (90 - 3.01) * 2 = 173.98 steps above the floor.
            assert!((173..=175).contains(&level), "level {level}");
        }
    }

    #[test]
    fn half_amplitude_is_six_db_quieter() {
        let full = levels_of(&sine(0.25, 1.0))[0] as i32;
        let half = levels_of(&sine(0.25, 0.5))[0] as i32;
        assert_eq!(full - half, 12, "6 dB is 12 half-decibel steps");
    }

    #[test]
    fn trailing_part_counts_from_half_a_window() {
        assert_eq!(levels_of(&sine(1.1, 0.5)).len(), 4);
        assert_eq!(levels_of(&sine(1.13, 0.5)).len(), 5);
    }

    #[test]
    fn odd_sized_reads_give_the_same_envelope() {
        let bytes = sine(1.0, 0.7);
        let whole = levels_of(&bytes);
        for size in [1usize, 3, 7, 1001] {
            let mut accumulator = EnvelopeAccumulator::default();
            for chunk in bytes.chunks(size) {
                accumulator.push_bytes(chunk);
            }
            assert_eq!(accumulator.finish(), whole, "chunk size {size}");
        }
    }

    #[test]
    fn mean_square_edges_stay_in_range() {
        assert_eq!(level_from_mean_square(0.0), 0);
        assert_eq!(level_from_mean_square(f64::NAN), 0);
        assert_eq!(level_from_mean_square(1e-12), 0);
        assert_eq!(level_from_mean_square(1.0), MAX_LEVEL);
        assert_eq!(level_from_mean_square(4.0), MAX_LEVEL);
    }

    #[test]
    fn cached_envelope_must_match_the_stream_and_be_well_formed() {
        let good = ElasticEnvelope {
            source_path: "film.mkv".into(),
            stream: 1,
            window_sec: WINDOW_SEC,
            levels: vec![0, 90, MAX_LEVEL],
        };
        assert!(valid_cached(&good, "film.mkv", 1));
        assert!(!valid_cached(&good, "other.mkv", 1));
        assert!(!valid_cached(&good, "film.mkv", 2));
        let mut bad = good.clone();
        bad.levels.push(MAX_LEVEL + 1);
        assert!(!valid_cached(&bad, "film.mkv", 1));
        bad = good.clone();
        bad.levels.clear();
        assert!(!valid_cached(&bad, "film.mkv", 1));
        bad = good.clone();
        bad.window_sec = 0.5;
        assert!(!valid_cached(&bad, "film.mkv", 1));
    }

    #[test]
    fn cache_key_follows_the_file_and_the_stream() {
        let dir = Path::new("cache");
        let source = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/commands/elastic.rs");
        let first = cache_file(dir, &source, 1).unwrap();
        assert_eq!(first, cache_file(dir, &source, 1).unwrap());
        assert_ne!(first, cache_file(dir, &source, 2).unwrap());
        assert!(cache_file(dir, Path::new("missing-file.mkv"), 1).is_err());
    }

    /// Runs the real FFmpeg pass on a generated file: two seconds of tone, then two of silence.
    #[test]
    fn real_ffmpeg_pass_separates_tone_from_silence() {
        let ffmpeg = resolve_ffmpeg_path();
        if !ffmpeg.is_file() {
            return;
        }
        let dir = std::env::temp_dir().join(format!("aura-elastic-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let source = dir.join("tone-then-silence.wav");
        let made = std::process::Command::new(&ffmpeg)
            .args(["-nostdin", "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i"])
            .arg("aevalsrc=if(lt(t\\,2)\\,0.5*sin(2*PI*440*t)\\,0):d=4:s=48000")
            .arg(&source)
            .status()
            .unwrap();
        assert!(made.success());

        let levels = tauri::async_runtime::block_on(async {
            let tasks = HeatmapTaskManager::new();
            let generation = tasks.start_request().await;
            decode_envelope(&ffmpeg, &source, 0, generation, &tasks).await
        });
        let _ = std::fs::remove_dir_all(&dir);
        let levels = levels.unwrap();

        assert_eq!(levels.len(), 16, "four seconds in quarter-second windows");
        // 0.5 amplitude sine is about -9 dBFS: (90 - 9) * 2 = 162.
        for level in &levels[1..7] {
            assert!((158..=166).contains(level), "tone level {level}");
        }
        for level in &levels[9..] {
            assert!(*level <= 20, "silence level {level}");
        }
    }
}
