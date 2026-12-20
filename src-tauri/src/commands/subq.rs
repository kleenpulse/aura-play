//! The language model behind Previously and Ask the film: the one request
//! that sends a film's text out, the viewer's key for it, and the handling of
//! subtitle lines that both features share.
//!
//! The rules are narrow and live here, so neither feature can widen them:
//! - the request goes only to the host in `fork_policy::LANGUAGE_MODEL_URL`;
//! - it carries what a feature hands over as text, and nothing about the
//!   film's file: no name, no path;
//! - it is made only with a key the viewer gave, which is kept in the Windows
//!   credential store and never returned to the interface;
//! - the service's own error text is never passed on: a refusal becomes one
//!   of a few fixed codes the interface has words for.
//!
//! A model's answer is not trusted. The helpers below check the row numbers
//! it names against the lines that were sent.

use crate::fork_policy;
use serde::Deserialize;
use std::time::Duration;

/// The model that reads the lines.
const MODEL: &str = "subq-savant-1.4";
/// How hard it thinks. The least it allows: the answers are as good and the wait is a third.
const REASONING_EFFORT: &str = "minimal";
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const ANSWER_TIMEOUT: Duration = Duration::from_secs(120);

/// More lines than this are not sent; the latest ones are kept.
pub(super) const MAX_LINES: usize = 4000;
const MAX_LINE_CHARS: usize = 300;

/// Name of the key in the Windows credential store.
const KEY_TARGET: &str = "AuraPlayer.SubQ";
/// A key given through the environment is used when none is stored.
const KEY_ENV: &str = "AURA_SUBQ_API_KEY";

/// One subtitle line, as the interface hands it over.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct StoryLine {
    pub start: f64,
    pub end: f64,
    pub text: String,
}

// ─── The lines that are sent ─────────────────────────────

/// Keeps the lines that end by `until`, in order, as plain single-line text.
pub(super) fn clean_lines(lines: Vec<StoryLine>, until: f64) -> Vec<StoryLine> {
    let mut kept: Vec<StoryLine> = lines
        .into_iter()
        .filter_map(|line| {
            let timed = line.start.is_finite() && line.end.is_finite() && line.start >= 0.0 && line.end > line.start;
            // A line still on screen at `until` may not have been read.
            if !timed || line.end > until {
                return None;
            }
            let text = one_line(&line.text, MAX_LINE_CHARS);
            if text.is_empty() {
                return None;
            }
            Some(StoryLine { start: line.start, end: line.end, text })
        })
        .collect();
    kept.sort_by(|a, b| a.start.total_cmp(&b.start));
    if kept.len() > MAX_LINES {
        kept.drain(..kept.len() - MAX_LINES);
    }
    kept
}

/// Text on one line, with runs of white space made one space, cut to `max_chars` with an ellipsis.
pub(super) fn one_line(text: &str, max_chars: usize) -> String {
    let line: String = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if line.chars().count() <= max_chars {
        return line;
    }
    let mut cut: String = line.chars().take(max_chars.saturating_sub(1)).collect();
    cut.push('…');
    cut
}

pub(super) fn language_name(code: &str) -> &'static str {
    if code.eq_ignore_ascii_case("ru") {
        "Russian"
    } else {
        "English"
    }
}

pub(super) fn clock(seconds: f64) -> String {
    let total = seconds.max(0.0) as u64;
    if total >= 3600 {
        format!("{}:{:02}:{:02}", total / 3600, (total % 3600) / 60, total % 60)
    } else {
        format!("{:02}:{:02}", total / 60, total % 60)
    }
}

/// The lines as rows of number, time and text. Row numbers start at 1.
pub(super) fn numbered_rows(lines: &[StoryLine]) -> String {
    lines
        .iter()
        .enumerate()
        .map(|(index, line)| format!("{}\t{}\t{}", index + 1, clock(line.start), line.text))
        .collect::<Vec<_>>()
        .join("\n")
}

pub(super) fn round_ms(seconds: f64) -> f64 {
    (seconds * 1000.0).round() / 1000.0
}

/// Feeds what identifies an answer's source into a cache key: the model and the lines.
/// Nothing about the film's file is part of it.
pub(super) fn hash_source(hasher: &mut blake3::Hasher, lines: &[StoryLine]) {
    hasher.update(format!("{MODEL}\n{REASONING_EFFORT}\n").as_bytes());
    for line in lines {
        hasher.update(format!("{}\t{}\t{}\n", round_ms(line.start), round_ms(line.end), line.text).as_bytes());
    }
}

// ─── The answer ──────────────────────────────────────────

/// The JSON object in a model's text, which may have words around it.
pub(super) fn json_object(content: &str) -> Option<serde_json::Value> {
    let open = content.find('{')?;
    let close = content.rfind('}')?;
    if close < open {
        return None;
    }
    serde_json::from_str(&content[open..=close]).ok().filter(serde_json::Value::is_object)
}

/// A row number of the answer as an index into the lines; the model may write it as a number or as text.
pub(super) fn row(value: &serde_json::Value, count: usize) -> Option<usize> {
    let number = match value {
        serde_json::Value::Number(number) => number.as_f64()?,
        serde_json::Value::String(text) => text.trim().parse::<f64>().ok()?,
        _ => return None,
    };
    if !number.is_finite() || number.fract() != 0.0 || number < 1.0 || number > count as f64 {
        return None;
    }
    Some(number as usize - 1)
}

/// The rows `from..=to` a moment of the answer names, as indexes. A moment given as one row may leave `to` out.
pub(super) fn rows(moment: &serde_json::Value, count: usize) -> Option<(usize, usize)> {
    let from = row(moment.get("from")?, count)?;
    let to = match moment.get("to") {
        Some(value) => row(value, count)?,
        None => from,
    };
    (to >= from).then_some((from, to))
}

// ─── The request ─────────────────────────────────────────

/// The host the model is asked at, or the "switched off in this build" error.
pub(super) fn service() -> Result<&'static str, String> {
    fork_policy::language_model()
}

/// Sends the two texts and returns the model's. Errors are codes the interface has words for;
/// neither the key nor the service's own message is ever part of one.
pub(super) async fn ask(base: &str, key: &str, system: &str, user: &str, max_tokens: u32) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .user_agent("Aura-Play")
        .connect_timeout(CONNECT_TIMEOUT)
        .timeout(ANSWER_TIMEOUT)
        .build()
        .map_err(|_| "SubqUnreachable".to_string())?;
    let response = client
        .post(format!("{base}/v1/chat/completions"))
        .bearer_auth(key)
        .json(&serde_json::json!({
            "model": MODEL,
            "stream": false,
            "reasoning_effort": REASONING_EFFORT,
            // Room for the answer, the model's own thinking included.
            "max_tokens": max_tokens,
            "messages": [
                { "role": "system", "content": system },
                { "role": "user", "content": user },
            ],
        }))
        .send()
        .await
        .map_err(|_| "SubqUnreachable".to_string())?;

    let status = response.status().as_u16();
    let body = response.text().await.map_err(|_| "SubqUnreachable".to_string())?;
    let json: serde_json::Value = serde_json::from_str(&body).unwrap_or(serde_json::Value::Null);
    if !(200..300).contains(&status) {
        let detail = json["error"]["message"].as_str().unwrap_or_default().to_ascii_lowercase();
        return Err(match status {
            401 | 403 => "SubqKeyRejected",
            402 => "SubqNoCredits",
            429 => "SubqBusy",
            400 if detail.contains("context") => "SubqTooLong",
            500..=599 => "SubqUnavailable",
            _ => "SubqRefused",
        }
        .to_string());
    }
    json["choices"][0]["message"]["content"]
        .as_str()
        .map(str::to_string)
        .filter(|content| !content.trim().is_empty())
        .ok_or_else(|| "SubqBadAnswer".to_string())
}

// ─── The key ─────────────────────────────────────────────

#[cfg(windows)]
mod key_store {
    use windows::core::{PCWSTR, PWSTR};
    use windows::Win32::Foundation::ERROR_NOT_FOUND;
    use windows::Win32::Security::Credentials::{
        CredDeleteW, CredFree, CredReadW, CredWriteW, CREDENTIALW, CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC,
    };

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain(std::iter::once(0)).collect()
    }

    pub fn read(target: &str) -> Option<String> {
        let name = wide(target);
        let mut found: *mut CREDENTIALW = std::ptr::null_mut();
        // SAFETY: `name` is a NUL-terminated string that outlives the call. On success the
        // system hands back one credential, read here before it is freed exactly once.
        let bytes = unsafe {
            CredReadW(PCWSTR(name.as_ptr()), CRED_TYPE_GENERIC, 0, &mut found).ok()?;
            let credential = &*found;
            let bytes = if credential.CredentialBlob.is_null() {
                Vec::new()
            } else {
                std::slice::from_raw_parts(credential.CredentialBlob, credential.CredentialBlobSize as usize).to_vec()
            };
            CredFree(found as *const core::ffi::c_void);
            bytes
        };
        String::from_utf8(bytes).ok().filter(|key| !key.is_empty())
    }

    pub fn write(target: &str, secret: &str) -> Result<(), String> {
        let mut name = wide(target);
        let mut user = wide("SubQ");
        let mut blob = secret.as_bytes().to_vec();
        let credential = CREDENTIALW {
            Type: CRED_TYPE_GENERIC,
            TargetName: PWSTR(name.as_mut_ptr()),
            CredentialBlobSize: blob.len() as u32,
            CredentialBlob: blob.as_mut_ptr(),
            // Stays on this machine and this Windows account; it does not roam.
            Persist: CRED_PERSIST_LOCAL_MACHINE,
            UserName: PWSTR(user.as_mut_ptr()),
            ..Default::default()
        };
        // SAFETY: every pointer in `credential` points into a buffer that lives until the call returns.
        unsafe { CredWriteW(&credential, 0) }.map_err(|_| "SubqKeyStore".to_string())
    }

    pub fn delete(target: &str) -> Result<(), String> {
        let name = wide(target);
        // SAFETY: `name` is a NUL-terminated string that outlives the call.
        match unsafe { CredDeleteW(PCWSTR(name.as_ptr()), CRED_TYPE_GENERIC, 0) } {
            Ok(()) => Ok(()),
            Err(error) if error.code() == ERROR_NOT_FOUND.to_hresult() => Ok(()),
            Err(_) => Err("SubqKeyStore".into()),
        }
    }
}

#[cfg(not(windows))]
mod key_store {
    pub fn read(_target: &str) -> Option<String> {
        None
    }
    pub fn write(_target: &str, _secret: &str) -> Result<(), String> {
        Err("SubqKeyStore".into())
    }
    pub fn delete(_target: &str) -> Result<(), String> {
        Ok(())
    }
}

fn env_key() -> Option<String> {
    std::env::var(KEY_ENV).ok().map(|key| key.trim().to_string()).filter(|key| !key.is_empty())
}

/// The key to ask with: the stored one, else the one from the environment.
pub(super) fn usable_key() -> Option<String> {
    key_store::read(KEY_TARGET).or_else(env_key)
}

/// A key as it may be stored: one word of visible characters.
fn checked_key(key: &str) -> Result<&str, String> {
    let key = key.trim();
    let plain = key.chars().all(|c| c.is_ascii_graphic());
    if !plain || !(8..=512).contains(&key.len()) {
        return Err("SubqKeyInvalid".into());
    }
    Ok(key)
}

/// Where the key comes from: "saved" (the credential store), "env" or "none". The key itself is never returned.
#[tauri::command]
pub fn subq_key_state() -> &'static str {
    if key_store::read(KEY_TARGET).is_some() {
        "saved"
    } else if env_key().is_some() {
        "env"
    } else {
        "none"
    }
}

#[tauri::command]
pub fn subq_set_key(key: String) -> Result<(), String> {
    key_store::write(KEY_TARGET, checked_key(&key)?)
}

#[tauri::command]
pub fn subq_clear_key() -> Result<(), String> {
    key_store::delete(KEY_TARGET)
}

/// Answers one request on a local port and returns what was received. For the tests of every feature that asks.
#[cfg(test)]
pub(super) fn serve_once(status: u16, body: &'static str) -> (String, std::thread::JoinHandle<String>) {
    use std::io::{Read, Write};
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let handle = std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        let mut request: Vec<u8> = Vec::new();
        let mut buffer = [0u8; 8192];
        loop {
            let read = stream.read(&mut buffer).unwrap();
            if read == 0 {
                break;
            }
            request.extend_from_slice(&buffer[..read]);
            let Some(head_end) = request.windows(4).position(|window| window == b"\r\n\r\n") else { continue };
            let head = String::from_utf8_lossy(&request[..head_end]).to_ascii_lowercase();
            let length = head
                .lines()
                .find_map(|line| line.strip_prefix("content-length:"))
                .and_then(|value| value.trim().parse::<usize>().ok())
                .unwrap_or(0);
            if request.len() >= head_end + 4 + length {
                break;
            }
        }
        let reply = format!(
            "HTTP/1.1 {status} Reply\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
            body.len()
        );
        stream.write_all(reply.as_bytes()).unwrap();
        String::from_utf8_lossy(&request).to_string()
    });
    (base, handle)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(start: f64, length: f64, text: &str) -> StoryLine {
        StoryLine { start, end: start + length, text: text.to_string() }
    }

    #[test]
    fn lines_are_ordered_flattened_and_bad_ones_dropped() {
        let kept = clean_lines(
            vec![
                line(20.0, 2.0, "second\n  line"),
                line(5.0, 2.0, "first"),
                line(30.0, 2.0, "   "),
                StoryLine { start: f64::NAN, end: 3.0, text: "no time".into() },
                StoryLine { start: 9.0, end: 9.0, text: "no length".into() },
                line(99.0, 2.0, "still on screen"),
                line(200.0, 2.0, "later"),
            ],
            100.0,
        );
        assert_eq!(kept, vec![line(5.0, 2.0, "first"), line(20.0, 2.0, "second line")]);
    }

    #[test]
    fn a_very_long_film_keeps_its_latest_lines() {
        let many: Vec<StoryLine> = (0..MAX_LINES + 50).map(|index| line(index as f64 * 2.0, 1.0, "x")).collect();
        let kept = clean_lines(many, f64::MAX);
        assert_eq!(kept.len(), MAX_LINES);
        assert_eq!(kept[0].start, 100.0);
    }

    #[test]
    fn rows_are_numbered_from_one_with_their_time() {
        let rows = numbered_rows(&[line(10.0, 3.0, "Line 1"), line(3725.0, 3.0, "Line 2")]);
        assert_eq!(rows, "1\t00:10\tLine 1\n2\t1:02:05\tLine 2");
    }

    #[test]
    fn long_text_is_cut_with_an_ellipsis() {
        assert_eq!(one_line("  a \n b  ", 10), "a b");
        let cut = one_line(&"word ".repeat(60), 140);
        assert_eq!(cut.chars().count(), 140);
        assert!(cut.ends_with('…'));
    }

    #[test]
    fn only_rows_that_were_sent_are_accepted() {
        let value = |text: &str| serde_json::from_str::<serde_json::Value>(text).unwrap();
        assert_eq!(rows(&value(r#"{"from":2,"to":"4"}"#), 12), Some((1, 3)));
        assert_eq!(rows(&value(r#"{"from":7}"#), 12), Some((6, 6)));
        for refused in [
            r#"{"from":0,"to":1}"#,
            r#"{"from":5,"to":4}"#,
            r#"{"from":12,"to":13}"#,
            r#"{"from":1.5,"to":2}"#,
            r#"{"from":true}"#,
            r#"{"to":3}"#,
        ] {
            assert_eq!(rows(&value(refused), 12), None, "{refused}");
        }
    }

    #[test]
    fn the_object_is_found_among_other_words() {
        assert!(json_object(r#"Here: {"a":1} done"#).is_some());
        assert!(json_object("no json here").is_none());
        assert!(json_object("} backwards {").is_none());
    }

    #[test]
    fn the_source_hash_follows_the_lines() {
        let key = |lines: &[StoryLine]| {
            let mut hasher = blake3::Hasher::new();
            hash_source(&mut hasher, lines);
            hasher.finalize().to_hex().to_string()
        };
        let lines = vec![line(1.0, 1.0, "a"), line(3.0, 1.0, "b")];
        let mut changed = lines.clone();
        changed[1].text = "c".into();
        assert_eq!(key(&lines), key(&lines));
        assert_ne!(key(&lines), key(&changed));
        assert_ne!(key(&lines), key(&lines[..1]));
    }

    #[test]
    fn a_key_is_one_word_of_visible_characters() {
        assert_eq!(checked_key("  sk-abcdef123456  "), Ok("sk-abcdef123456"));
        assert!(checked_key("short").is_err());
        assert!(checked_key("has a space inside").is_err());
        assert!(checked_key("line\nbreak-inside-key").is_err());
        assert!(checked_key(&"k".repeat(600)).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn the_key_store_keeps_reads_and_forgets_a_key() {
        let target = format!("AuraPlayer.SubQ.test-{}", std::process::id());
        assert_eq!(key_store::read(&target), None);
        key_store::write(&target, "sk-test-0123456789").unwrap();
        assert_eq!(key_store::read(&target).as_deref(), Some("sk-test-0123456789"));
        key_store::write(&target, "sk-test-replaced").unwrap();
        assert_eq!(key_store::read(&target).as_deref(), Some("sk-test-replaced"));
        key_store::delete(&target).unwrap();
        assert_eq!(key_store::read(&target), None);
        // Forgetting a key that is not there is not an error.
        key_store::delete(&target).unwrap();
    }

    #[test]
    fn a_request_carries_the_key_the_model_and_the_two_texts() {
        let (base, server) = serve_once(200, r#"{"choices":[{"message":{"content":"the answer"}}]}"#);
        let answer = tauri::async_runtime::block_on(ask(&base, "sk-test-key-1", "the rules", "the rows", 900)).unwrap();
        assert_eq!(answer, "the answer");
        let request = server.join().unwrap();
        let lowered = request.to_ascii_lowercase();
        assert!(lowered.starts_with("post /v1/chat/completions "));
        assert!(lowered.contains("authorization: bearer sk-test-key-1"));
        assert!(request.contains(r#""model":"subq-savant-1.4""#));
        assert!(request.contains(r#""reasoning_effort":"minimal""#));
        assert!(request.contains(r#""max_tokens":900"#));
        assert!(request.contains("the rules") && request.contains("the rows"));
    }

    #[test]
    fn the_services_refusals_become_codes_without_its_words() {
        for (status, body, code) in [
            (401, r#"{"error":{"message":"Invalid API key sk-test-key-2"}}"#, "SubqKeyRejected"),
            (402, r#"{"error":{"message":"No credits"}}"#, "SubqNoCredits"),
            (429, r#"{"error":{"message":"Slow down"}}"#, "SubqBusy"),
            (400, r#"{"error":{"message":"Context length exceeded"}}"#, "SubqTooLong"),
            (400, r#"{"error":{"message":"Something else"}}"#, "SubqRefused"),
            (503, "upstream down", "SubqUnavailable"),
            (200, r#"{"choices":[]}"#, "SubqBadAnswer"),
            (200, r#"{"choices":[{"message":{"content":"  "}}]}"#, "SubqBadAnswer"),
        ] {
            let (base, server) = serve_once(status, body);
            let result = tauri::async_runtime::block_on(ask(&base, "sk-test-key-2", "s", "u", 100));
            server.join().unwrap();
            assert_eq!(result, Err(code.to_string()), "status {status}");
        }
        // Port 9 is closed.
        let result = tauri::async_runtime::block_on(ask("http://127.0.0.1:9", "sk-test-key-2", "s", "u", 100));
        assert_eq!(result, Err("SubqUnreachable".to_string()));
    }
}
