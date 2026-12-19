//! The mini player: the film keeps playing in a small card while the library
//! fills the window.
//!
//! mpv still draws into the whole window; its video-margin-ratio properties
//! shrink the picture into the card's box, and the web layer is opaque
//! everywhere except the card's video window. While the card is up the window
//! may be sized freely (no aspect lock), and subtitles are hidden, because
//! they are sized for the full window and would spill out of the card.

use super::types::PlayerState;
use serde::Deserialize;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex,
};
use tauri::State;

static MINI: AtomicBool = AtomicBool::new(false);
/// Subtitle visibility from before the card, restored when it closes.
static SAVED_SUBTITLES: Mutex<Option<(String, String)>> = Mutex::new(None);

const MARGIN_SIDES: [&str; 4] = ["left", "top", "right", "bottom"];

/// True while the card is up; the window's aspect lock stands aside then.
pub fn is_mini_player() -> bool {
    MINI.load(Ordering::Acquire)
}

/// Where the picture goes, as fractions of the window cut from each side.
#[derive(Debug, Clone, Copy, Deserialize, PartialEq)]
pub struct VideoMargins {
    pub left: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
}

impl VideoMargins {
    pub const NONE: Self = Self { left: 0.0, top: 0.0, right: 0.0, bottom: 0.0 };

    /// Keeps every side in range and leaves at least a sliver of picture,
    /// so a bad value can never make the video vanish.
    pub fn clamped(self) -> Self {
        let side = |value: f64| if value.is_finite() { value.clamp(0.0, 0.98) } else { 0.0 };
        let (mut left, mut right) = (side(self.left), side(self.right));
        let (mut top, mut bottom) = (side(self.top), side(self.bottom));
        if left + right > 0.98 {
            let scale = 0.98 / (left + right);
            left *= scale;
            right *= scale;
        }
        if top + bottom > 0.98 {
            let scale = 0.98 / (top + bottom);
            top *= scale;
            bottom *= scale;
        }
        Self { left, top, right, bottom }
    }

    fn values(self) -> [f64; 4] {
        [self.left, self.top, self.right, self.bottom]
    }
}

fn apply_margins(state: &PlayerState, margins: VideoMargins) -> Result<(), String> {
    for (side, value) in MARGIN_SIDES.iter().zip(margins.clamped().values()) {
        state
            .mpv
            .set_property_string(&format!("video-margin-ratio-{side}"), &format!("{value:.5}"))?;
    }
    Ok(())
}

fn hide_subtitles(state: &PlayerState) {
    let mut saved = SAVED_SUBTITLES.lock().unwrap_or_else(|e| e.into_inner());
    if saved.is_none() {
        let read = |name: &str| state.mpv.get_property_string(name).unwrap_or_else(|_| "yes".into());
        *saved = Some((read("sub-visibility"), read("secondary-sub-visibility")));
    }
    let _ = state.mpv.set_property_string("sub-visibility", "no");
    let _ = state.mpv.set_property_string("secondary-sub-visibility", "no");
}

/// Shows or hides the main subtitle track for a feature that draws the
/// captions itself. While the card is up the track stays hidden, and the
/// choice is what the card puts back when it closes.
pub(super) fn set_main_subtitles_visible(state: &PlayerState, visible: bool) {
    let value = if visible { "yes" } else { "no" };
    let mut saved = SAVED_SUBTITLES.lock().unwrap_or_else(|e| e.into_inner());
    match saved.as_mut() {
        Some((primary, _)) => *primary = value.to_string(),
        None => {
            let _ = state.mpv.set_property_string("sub-visibility", value);
        }
    }
}

fn restore_subtitles(state: &PlayerState) {
    let saved = SAVED_SUBTITLES.lock().unwrap_or_else(|e| e.into_inner()).take();
    if let Some((primary, secondary)) = saved {
        let _ = state.mpv.set_property_string("sub-visibility", &primary);
        let _ = state.mpv.set_property_string("secondary-sub-visibility", &secondary);
    }
}

/// Opens, moves or closes the card. `margins` is where the picture goes while
/// the card is up; none (a song, which shows its cover instead) leaves mpv's
/// picture full size behind the library.
#[tauri::command]
pub fn set_mini_player(state: State<'_, PlayerState>, active: bool, margins: Option<VideoMargins>) -> Result<(), String> {
    if active {
        MINI.store(true, Ordering::Release);
        hide_subtitles(&state);
        apply_margins(&state, margins.unwrap_or(VideoMargins::NONE))
    } else {
        apply_margins(&state, VideoMargins::NONE)?;
        restore_subtitles(&state);
        MINI.store(false, Ordering::Release);
        Ok(())
    }
}

/// Stops playback after saving where it stopped, so Continue offers it again.
#[tauri::command]
pub fn stop_playback(state: State<'_, PlayerState>) -> Result<(), String> {
    super::history::save_current_playback_position(&state);
    super::history::save_history_to_disk();
    state.mpv.command("stop")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn margins_stay_in_range_and_always_leave_a_picture() {
        let card = VideoMargins { left: 0.7, top: 0.6, right: 0.02, bottom: 0.03 };
        assert_eq!(card.clamped(), card);
        let wild = VideoMargins { left: 0.9, top: -1.0, right: 0.9, bottom: f64::NAN }.clamped();
        assert!((wild.left + wild.right - 0.98).abs() < 1e-9);
        assert!((wild.left - wild.right).abs() < 1e-9);
        assert_eq!((wild.top, wild.bottom), (0.0, 0.0));
        assert_eq!(VideoMargins::NONE.clamped(), VideoMargins::NONE);
    }

    #[test]
    fn margins_arrive_from_the_frontend_as_named_fractions() {
        let parsed: VideoMargins = serde_json::from_str(r#"{"left":0.5,"top":0.25,"right":0.1,"bottom":0.2}"#).unwrap();
        assert_eq!(parsed.values(), [0.5, 0.25, 0.1, 0.2]);
    }
}
