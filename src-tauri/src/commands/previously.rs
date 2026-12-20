//! Previously: a recap of the story so far, for a viewer who comes back to a
//! film after a break.
//!
//! The interface hands over the subtitle lines of the part already watched.
//! They are sent to a language model, which names the runs of lines that best
//! bring the story back and says in a sentence what each one means. The
//! answer is turned into short clips of the film itself; the interface plays
//! them and then returns to where the viewer left off.
//!
//! The request itself, its one host and the viewer's key are in `subq.rs`.
//! What this module adds to those rules:
//! - only subtitle lines that end before the viewer's position are sent, with
//!   the language of the answer and nothing else;
//! - a request is made only when the viewer asks for a recap;
//! - an answer is kept in the cache, so the same part is never sent twice.
//!
//! The model's answer is not trusted: row numbers are checked against the
//! lines that were sent, and every clip is cut to a fixed length here.
//!
//! The module also keeps two small facts for the interface: how long the
//! viewer was away from the film that was just opened, and the position the
//! watch history holds on to while a recap moves the playhead around.

use super::history::{get_history_map, normalize_history_path};
use super::subq::{self, StoryLine};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// Room for the answer, the model's own thinking included.
const MAX_ANSWER_TOKENS: u32 = 6000;

/// Part of the cache key; raise it when the prompt or the clip rules change.
const CACHE_VERSION: &str = "previously-v2";

/// A part with fewer lines than this has no story to bring back.
const MIN_LINES: usize = 8;

pub const MAX_MOMENTS: usize = 6;
/// A clip starts this long before its first line and ends this long after its last.
const LEAD_SEC: f64 = 0.4;
const TAIL_SEC: f64 = 0.6;
const MIN_CLIP_SEC: f64 = 4.0;
const MAX_CLIP_SEC: f64 = 14.0;
/// Lines further apart than this are not played as one clip.
const MAX_GAP_SEC: f64 = 5.0;
/// A clip cut shorter than this by the viewer's position is not worth playing.
const MIN_PLAYABLE_SEC: f64 = 1.5;
const MAX_NOTE_CHARS: usize = 140;

/// How long after a film is opened the interface may still ask how long the viewer was away.
const RETURN_VALID: Duration = Duration::from_secs(30);

/// A stretch of the film to play, and what it means for the story.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Moment {
    pub start: f64,
    pub end: f64,
    pub note: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Recap {
    pub moments: Vec<Moment>,
}

#[derive(Serialize, Deserialize)]
struct CachedRecap {
    version: String,
    moments: Vec<Moment>,
}

// ─── The question ────────────────────────────────────────

/// The instructions and the numbered rows.
fn prompt(lines: &[StoryLine], language: &str) -> (String, String) {
    let system = [
        "You help a viewer who returns to a film after a break. You are given the subtitle lines of the part they have already watched, one per row, as: number, time, text.".to_string(),
        "Pick the moments that best bring the story back: turning points, discoveries, decisions, threats, promises. Skip greetings and small talk.".to_string(),
        "Rules:".to_string(),
        format!("- Pick 3 to {MAX_MOMENTS} moments, in the order they happen, spread over the whole part, and include where the story stood at the end."),
        "- A moment is a run of 1 to 4 neighbouring rows, given by the numbers of its first and last row.".to_string(),
        format!("- For each moment write one short sentence (at most 14 words) saying what it means for the story. Write it in {language}."),
        "- Use only what the rows say. Do not guess what happens later.".to_string(),
        r#"Answer with JSON only, in this shape: {"moments":[{"from":12,"to":14,"note":"..."}]}"#.to_string(),
    ]
    .join("\n");
    (system, subq::numbered_rows(lines))
}

// ─── The answer ──────────────────────────────────────────

fn clean_note(value: &serde_json::Value) -> String {
    subq::one_line(value.as_str().unwrap_or_default(), MAX_NOTE_CHARS)
}

/// The clip for rows `from..=to`. A run too long to play whole keeps its end, where the point of it usually lands.
fn clip_of(lines: &[StoryLine], from: usize, to: usize) -> (f64, f64) {
    let last = &lines[to];
    let mut first = to;
    while first > from {
        let earlier = &lines[first - 1];
        let gap = lines[first].start - earlier.end;
        let length = last.end - earlier.start + LEAD_SEC + TAIL_SEC;
        if gap > MAX_GAP_SEC || length > MAX_CLIP_SEC {
            break;
        }
        first -= 1;
    }
    let start = (lines[first].start - LEAD_SEC).max(0.0);
    let end = (last.end + TAIL_SEC).clamp(start + MIN_CLIP_SEC, start + MAX_CLIP_SEC);
    (subq::round_ms(start), subq::round_ms(end))
}

/// The clips an answer names, in film order. `None` when the answer is not in the agreed shape.
fn moments_from(content: &str, lines: &[StoryLine]) -> Option<Vec<Moment>> {
    let answer = subq::json_object(content)?;
    let named = answer.get("moments")?.as_array()?;

    let mut moments: Vec<Moment> = named
        .iter()
        .filter_map(|moment| {
            let (from, to) = subq::rows(moment, lines.len())?;
            let (start, end) = clip_of(lines, from, to);
            Some(Moment { start, end, note: clean_note(moment.get("note").unwrap_or(&serde_json::Value::Null)) })
        })
        .collect();
    moments.sort_by(|a, b| a.start.total_cmp(&b.start));

    // Clips that run into each other would show the same seconds twice.
    let mut apart: Vec<Moment> = Vec::with_capacity(moments.len());
    for moment in moments {
        if apart.last().is_some_and(|previous| moment.start < previous.end) {
            continue;
        }
        apart.push(moment);
    }
    // Too many: the last one says where the story stood, so it stays.
    if apart.len() > MAX_MOMENTS {
        let last = apart.pop();
        apart.truncate(MAX_MOMENTS - 1);
        apart.extend(last);
    }
    Some(apart)
}

/// Nothing after the viewer's position is played, not even a clip's last half second.
fn clamp_to(moments: Vec<Moment>, until: f64) -> Vec<Moment> {
    moments
        .into_iter()
        .filter_map(|moment| {
            let end = moment.end.min(until);
            (end - moment.start >= MIN_PLAYABLE_SEC).then_some(Moment { end, ..moment })
        })
        .collect()
}

// ─── The cache ───────────────────────────────────────────

/// The same lines, language and rules always give the same file name; nothing about the film's file is in it.
fn cache_key(lines: &[StoryLine], language: &str) -> String {
    let mut hasher = blake3::Hasher::new();
    hasher.update(format!("{CACHE_VERSION}\n{language}\n").as_bytes());
    subq::hash_source(&mut hasher, lines);
    hasher.finalize().to_hex().to_string()
}

fn valid_moment(moment: &Moment) -> bool {
    moment.start.is_finite()
        && moment.end.is_finite()
        && moment.start >= 0.0
        && moment.end > moment.start
        && moment.end - moment.start <= MAX_CLIP_SEC + 0.001
        && moment.note.chars().count() <= MAX_NOTE_CHARS
}

async fn read_cache(file: &Path) -> Option<Vec<Moment>> {
    let content = tokio::fs::read_to_string(file).await.ok()?;
    match serde_json::from_str::<CachedRecap>(&content) {
        Ok(cached)
            if cached.version == CACHE_VERSION
                && !cached.moments.is_empty()
                && cached.moments.len() <= MAX_MOMENTS
                && cached.moments.iter().all(valid_moment) =>
        {
            Some(cached.moments)
        }
        _ => {
            let _ = tokio::fs::remove_file(file).await;
            None
        }
    }
}

async fn write_cache(file: &Path, moments: &[Moment]) {
    let cached = CachedRecap { version: CACHE_VERSION.to_string(), moments: moments.to_vec() };
    let Ok(json) = serde_json::to_string(&cached) else { return };
    let tmp: PathBuf = file.with_extension(format!("{}.tmp", std::process::id()));
    if tokio::fs::write(&tmp, json).await.is_err() || tokio::fs::rename(&tmp, file).await.is_err() {
        let _ = tokio::fs::remove_file(&tmp).await;
    }
}

// ─── The recap ───────────────────────────────────────────

/// Counts recap requests, so one the viewer gave up on is not played when its answer comes.
static REQUEST: AtomicU64 = AtomicU64::new(0);

/// The clips that recap the film up to `until`, from the cache or from the model.
async fn recap(
    requests: &AtomicU64,
    base: &str,
    key: Option<String>,
    dir: &Path,
    until: f64,
    language: &str,
    lines: Vec<StoryLine>,
) -> Result<Recap, String> {
    if !until.is_finite() || until <= 0.0 {
        return Err("PreviouslyTooLittle".into());
    }
    let lines = subq::clean_lines(lines, until);
    if lines.len() < MIN_LINES {
        return Err("PreviouslyTooLittle".into());
    }
    let language = subq::language_name(language);
    let file = dir.join(format!("{}.json", cache_key(&lines, language)));
    if let Some(moments) = read_cache(&file).await {
        return Ok(Recap { moments: clamp_to(moments, until) });
    }

    let key = key.ok_or("SubqNoKey")?;
    let request = requests.fetch_add(1, Ordering::SeqCst) + 1;
    let (system, user) = prompt(&lines, language);
    let content = subq::ask(base, &key, &system, &user, MAX_ANSWER_TOKENS).await?;
    let moments = moments_from(&content, &lines).filter(|moments| !moments.is_empty()).ok_or("SubqBadAnswer")?;
    // Kept even when the viewer gave up waiting: the answer was paid for.
    if tokio::fs::create_dir_all(dir).await.is_ok() {
        write_cache(&file, &moments).await;
    }
    if requests.load(Ordering::SeqCst) != request {
        return Err("TaskCancelled".into());
    }
    Ok(Recap { moments: clamp_to(moments, until) })
}

#[tauri::command]
pub async fn previously_recap(until: f64, language: String, lines: Vec<StoryLine>) -> Result<Recap, String> {
    let base = subq::service()?;
    let dir = crate::app_cache::root()?.join("previously");
    recap(&REQUEST, base, subq::usable_key(), &dir, until, &language, lines).await
}

/// The viewer no longer waits for the recap that was asked for.
#[tauri::command]
pub fn previously_cancel() {
    REQUEST.fetch_add(1, Ordering::SeqCst);
}

// ─── Coming back, and the held position ──────────────────

struct Return {
    path: String,
    position: f64,
    last_seen: u64,
    noted: Instant,
}

static RETURN: Mutex<Option<Return>> = Mutex::new(None);
/// The film and the position its history entry keeps while a recap plays.
static HOLD: Mutex<Option<(String, f64)>> = Mutex::new(None);

/// Called when a film is opened from its history entry, before playback moves that entry:
/// remembers where the viewer left off and when. A hold left by another viewing ends here.
pub fn note_return(path: &str) {
    let key = normalize_history_path(path);
    let entry = get_history_map()
        .lock()
        .ok()
        .and_then(|map| map.get(&key).map(|item| (item.position, item.timestamp, item.completed)));
    if let Ok(mut hold) = HOLD.lock() {
        *hold = None;
    }
    if let Ok(mut noted) = RETURN.lock() {
        *noted = match entry {
            Some((position, last_seen, false)) if position > 0.0 && last_seen > 0 => {
                Some(Return { path: key, position, last_seen, noted: Instant::now() })
            }
            _ => None,
        };
    }
}

/// The position to store for `path` instead of the live one, while a recap is playing.
pub fn held_position(path: &str) -> Option<f64> {
    let hold = HOLD.lock().ok()?;
    let (held_path, position) = hold.as_ref()?;
    (*held_path == normalize_history_path(path)).then_some(*position)
}

#[derive(Debug, Serialize)]
pub struct ReturnInfo {
    /// Where the viewer left off, in seconds of the film.
    pub position: f64,
    /// How long ago that was, in seconds.
    pub away_sec: u64,
}

/// How long the viewer was away from the film that was just opened; nothing when it was not resumed.
#[tauri::command]
pub fn previously_return(path: String) -> Option<ReturnInfo> {
    let noted = RETURN.lock().ok()?;
    let noted = noted.as_ref()?;
    if noted.path != normalize_history_path(&path) || noted.noted.elapsed() > RETURN_VALID {
        return None;
    }
    let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs();
    Some(ReturnInfo { position: noted.position, away_sec: now.saturating_sub(noted.last_seen) })
}

/// While a recap plays, the film's history entry keeps `position`, so closing the player
/// in the middle of one does not move where the viewer left off.
#[tauri::command]
pub fn previously_hold(path: String, position: f64) {
    if !position.is_finite() || position < 0.0 || path.trim().is_empty() {
        return;
    }
    if let Ok(mut hold) = HOLD.lock() {
        *hold = Some((normalize_history_path(&path), position));
    }
}

#[tauri::command]
pub fn previously_release() {
    if let Ok(mut hold) = HOLD.lock() {
        *hold = None;
    }
}

#[cfg(test)]
mod tests {
    use super::subq::serve_once;
    use super::*;

    fn line(start: f64, length: f64, text: &str) -> StoryLine {
        StoryLine { start, end: start + length, text: text.to_string() }
    }

    /// Twelve lines, one every ten seconds from 0:10, three seconds each.
    fn lines() -> Vec<StoryLine> {
        (0..12).map(|index| line(10.0 + index as f64 * 10.0, 3.0, &format!("Line {}", index + 1))).collect()
    }

    #[test]
    fn nothing_after_the_viewers_position_is_sent() {
        let mut all = lines();
        all.push(line(200.0, 3.0, "The butler did it"));
        // Still on screen at the position: the viewer may not have read it.
        all.push(line(149.0, 3.0, "Half read"));
        let kept = subq::clean_lines(all, 150.0);
        assert_eq!(kept.len(), 12);
        let (_, rows) = prompt(&kept, "English");
        assert!(!rows.contains("butler"));
        assert!(!rows.contains("Half read"));
    }

    #[test]
    fn the_rows_follow_the_rules_in_the_viewers_language() {
        let (system, rows) = prompt(&lines(), "Russian");
        assert!(rows.starts_with("1\t00:10\tLine 1\n2\t00:20\tLine 2"));
        assert!(system.contains("Write it in Russian."));
    }

    #[test]
    fn an_answer_becomes_clips_in_film_order() {
        let answer = r#"Here you go: {"moments":[{"from":9,"to":"9","note":"Later."},{"from":2,"to":2,"note":" First\n thing. "}]} done"#;
        let moments = moments_from(answer, &lines()).unwrap();
        assert_eq!(
            moments,
            vec![
                // One three-second line is stretched to the shortest clip.
                Moment { start: 19.6, end: 23.6, note: "First thing.".into() },
                Moment { start: 89.6, end: 93.6, note: "Later.".into() },
            ]
        );
    }

    #[test]
    fn a_run_too_long_for_one_clip_keeps_its_end() {
        // Rows 1 to 12 span almost two minutes, with seven seconds of silence between lines.
        let moments = moments_from(r#"{"moments":[{"from":1,"to":12,"note":"All of it."}]}"#, &lines()).unwrap();
        assert_eq!(moments, vec![Moment { start: 119.6, end: 123.6, note: "All of it.".into() }]);

        // Lines that follow each other closely are played together, up to the longest clip.
        let close: Vec<StoryLine> = (0..10).map(|index| line(index as f64 * 3.0, 2.5, "talk")).collect();
        let moments = moments_from(r#"{"moments":[{"from":1,"to":10}]}"#, &close).unwrap();
        // The last four lines, from 18.0 to 29.5; a fifth would make the clip too long.
        assert_eq!(moments, vec![Moment { start: 17.6, end: 30.1, note: String::new() }]);
        assert!(moments[0].end - moments[0].start <= MAX_CLIP_SEC);
    }

    #[test]
    fn rows_that_were_never_sent_are_refused() {
        let answer = r#"{"moments":[{"from":0,"to":1},{"from":5,"to":4},{"from":12,"to":13},{"from":1.5,"to":2},{"from":3,"to":3,"note":"Kept."}]}"#;
        let moments = moments_from(answer, &lines()).unwrap();
        assert_eq!(moments.len(), 1);
        assert_eq!(moments[0].note, "Kept.");
        assert_eq!(moments_from("no json here", &lines()), None);
        assert_eq!(moments_from(r#"{"clips":[]}"#, &lines()), None);
    }

    #[test]
    fn overlapping_clips_and_extra_ones_are_dropped() {
        let answer = r#"{"moments":[{"from":1,"to":1},{"from":1,"to":1},{"from":2,"to":2},{"from":3,"to":3},{"from":4,"to":4},{"from":5,"to":5},{"from":6,"to":6},{"from":12,"to":12,"note":"Where it stood."}]}"#;
        let moments = moments_from(answer, &lines()).unwrap();
        assert_eq!(moments.len(), MAX_MOMENTS);
        assert_eq!(moments.last().unwrap().note, "Where it stood.");
        assert!(moments.windows(2).all(|pair| pair[0].end <= pair[1].start));
    }

    #[test]
    fn a_long_note_is_cut() {
        let note = "word ".repeat(60);
        let answer = format!(r#"{{"moments":[{{"from":1,"to":1,"note":"{note}"}}]}}"#);
        let moments = moments_from(&answer, &lines()).unwrap();
        assert_eq!(moments[0].note.chars().count(), MAX_NOTE_CHARS);
        assert!(moments[0].note.ends_with('…'));
    }

    #[test]
    fn a_clip_never_runs_past_the_viewers_position() {
        let moments = vec![
            Moment { start: 10.0, end: 14.0, note: String::new() },
            Moment { start: 119.6, end: 123.6, note: String::new() },
            Moment { start: 130.0, end: 134.0, note: String::new() },
        ];
        let clamped = clamp_to(moments, 123.1);
        assert_eq!(clamped.len(), 2);
        assert_eq!(clamped[1].end, 123.1);
    }

    #[test]
    fn the_cache_key_follows_the_lines_and_the_language() {
        let base = cache_key(&lines(), "English");
        assert_eq!(base, cache_key(&lines(), "English"));
        assert_ne!(base, cache_key(&lines(), "Russian"));
        let mut changed = lines();
        changed[3].text = "Another line".into();
        assert_ne!(base, cache_key(&changed, "English"));
        assert_ne!(base, cache_key(&lines()[..11], "English"));
    }

    #[test]
    fn the_history_entry_is_held_for_one_film_only() {
        previously_hold("C:\\Films\\Held one.mkv".into(), 1234.5);
        assert_eq!(held_position("C:\\Films\\Held one.mkv"), Some(1234.5));
        assert_eq!(held_position("C:\\Films\\Another.mkv"), None);
        previously_hold("C:\\Films\\Held one.mkv".into(), f64::NAN);
        assert_eq!(held_position("C:\\Films\\Held one.mkv"), Some(1234.5));
        previously_release();
        assert_eq!(held_position("C:\\Films\\Held one.mkv"), None);
    }

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("aura-previously-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    const ANSWER: &str = r#"{"choices":[{"message":{"content":"{\"moments\":[{\"from\":2,\"to\":2,\"note\":\"It begins.\"},{\"from\":11,\"to\":11,\"note\":\"Where it stood.\"}]}"},"finish_reason":"stop"}]}"#;

    #[test]
    fn a_recap_is_asked_for_once_and_then_read_from_the_cache() {
        let dir = temp_dir("cache");
        let (base, server) = serve_once(200, ANSWER);
        let mut sent = lines();
        sent.push(line(300.0, 3.0, "Never to be sent"));
        let first = tauri::async_runtime::block_on(recap(&AtomicU64::new(0), &base, Some("sk-test-key-1".into()), &dir, 125.0, "en", sent.clone()))
            .unwrap();
        assert_eq!(first.moments.len(), 2);
        assert_eq!(first.moments[1], Moment { start: 109.6, end: 113.6, note: "Where it stood.".into() });

        let request = server.join().unwrap();
        assert!(request.to_ascii_lowercase().contains("authorization: bearer sk-test-key-1"));
        assert!(request.contains(r#""max_tokens":6000"#));
        assert!(request.contains("Line 12"));
        assert!(!request.contains("Never to be sent"));

        // Nobody is listening now, and no key is given: only the cache can answer.
        let again = tauri::async_runtime::block_on(recap(&AtomicU64::new(0), &base, None, &dir, 125.0, "en", sent.clone())).unwrap();
        assert_eq!(again, first);
        // An earlier position reads other lines, so it is another question.
        let other = tauri::async_runtime::block_on(recap(&AtomicU64::new(0), &base, None, &dir, 100.0, "en", sent));
        assert_eq!(other, Err("SubqNoKey".to_string()));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_refusal_or_a_useless_answer_leaves_nothing_in_the_cache() {
        for (status, body, code) in [
            (401, r#"{"error":{"message":"Invalid API key sk-test-key-2"}}"#, "SubqKeyRejected"),
            (503, "upstream down", "SubqUnavailable"),
            (200, r#"{"choices":[{"message":{"content":"I cannot help with that."}}]}"#, "SubqBadAnswer"),
            (200, r#"{"choices":[{"message":{"content":"{\"moments\":[]}"}}]}"#, "SubqBadAnswer"),
        ] {
            let dir = temp_dir(&format!("refusal-{status}-{}", body.len()));
            let (base, server) = serve_once(status, body);
            let result =
                tauri::async_runtime::block_on(recap(&AtomicU64::new(0), &base, Some("sk-test-key-2".into()), &dir, 125.0, "en", lines()));
            server.join().unwrap();
            assert_eq!(result, Err(code.to_string()), "status {status}");
            assert!(std::fs::read_dir(&dir).map(|mut entries| entries.next().is_none()).unwrap_or(true));
            let _ = std::fs::remove_dir_all(&dir);
        }
    }

    #[test]
    fn too_little_text_and_no_key_never_reach_the_service() {
        let dir = temp_dir("early");
        // Port 9 is closed: reaching for it would be a different error.
        let base = "http://127.0.0.1:9";
        let few: Vec<StoryLine> = lines().into_iter().take(MIN_LINES - 1).collect();
        let key = || Some("sk-test-key-3".to_string());
        assert_eq!(
            tauri::async_runtime::block_on(recap(&AtomicU64::new(0), base, key(), &dir, 500.0, "en", few)),
            Err("PreviouslyTooLittle".to_string())
        );
        assert_eq!(
            tauri::async_runtime::block_on(recap(&AtomicU64::new(0), base, key(), &dir, 0.0, "en", lines())),
            Err("PreviouslyTooLittle".to_string())
        );
        assert_eq!(
            tauri::async_runtime::block_on(recap(&AtomicU64::new(0), base, None, &dir, 500.0, "en", lines())),
            Err("SubqNoKey".to_string())
        );
        assert_eq!(
            tauri::async_runtime::block_on(recap(&AtomicU64::new(0), base, key(), &dir, 500.0, "en", lines())),
            Err("SubqUnreachable".to_string())
        );
    }

    #[test]
    fn a_damaged_cache_file_is_thrown_away() {
        let dir = temp_dir("damaged");
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("recap.json");
        std::fs::write(&file, r#"{"version":"previously-v2","moments":[{"start":50.0,"end":10.0,"note":""}]}"#).unwrap();
        assert_eq!(tauri::async_runtime::block_on(read_cache(&file)), None);
        assert!(!file.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
