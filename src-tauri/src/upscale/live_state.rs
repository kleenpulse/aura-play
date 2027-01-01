//! What the upscaling filter is doing right now, for the interface.
//!
//! The first film of a new picture size needs its own engine. Building it takes
//! minutes, and the film plays unchanged until it is ready. The filter reports
//! that, and everything that goes wrong, only in a text file.

use super::config::get_logs_dir;
use crate::mpv_manager::MpvManager;
use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};

/// The file the filter writes, inside `logs/`.
pub const STATS_FILE: &str = "current_vf_ai.log";

/// Sent when upscaling was switched on (`true`) or off for the open film.
pub const CHANGED_EVENT: &str = "upscale-changed";

type Size = (u32, u32);

#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Phase {
    /// No filter, or it has not seen a frame of this film yet.
    #[default]
    Off,
    Preparing,
    On,
    Failed,
    /// The filter runs, but no model fits this film.
    Unchanged,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct LiveState {
    pub phase: Phase,
    /// The film's size, and the size the filter makes of it.
    pub film: Option<Size>,
    pub result: Option<Size>,
    /// Frames this film needs per second at the current speed. 0 when there is
    /// nothing to judge: it is paused, or faster than the screen.
    pub wanted_fps: f64,
    /// Frames of this film that came too late for the screen.
    pub dropped: f64,
    /// The film leaves the filter just as it came. For longer than a moment this
    /// means that the filter failed: mpv then plays on without it, and says so
    /// only in its log.
    pub untouched: bool,
}

/// True from the moment an engine build was seen until its end was seen.
static WAS_PREPARING: AtomicBool = AtomicBool::new(false);

pub(super) fn current(mpv: &MpvManager) -> LiveState {
    let flag = |name: &str| mpv.get_property_bool(name).unwrap_or(false);
    let filter_runs = mpv.get_property_string("vf").unwrap_or_default().contains("aji");
    // The cover of a song and a photo are no film, and stay as they are.
    if !filter_runs || flag("current-tracks/video/image") {
        return LiveState::default();
    }
    let stats = std::fs::read_to_string(get_logs_dir().join(STATS_FILE)).unwrap_or_default();
    let mut state = parse(&stats);
    let side = |name: &str| mpv.get_property_double(name).unwrap_or(0.0) as u32;
    let film = (side("video-params/w"), side("video-params/h"));
    if state.film != Some(film) {
        // Written for an earlier film: the filter has not started on this one.
        state = LiveState::default();
    }
    // After the last frame the filter gets nothing more to do.
    state.untouched = !flag("eof-reached")
        && is_untouched(&state, film, (side("video-out-params/w"), side("video-out-params/h")));
    if state.film.is_none() {
        return state;
    }

    if !mpv.get_property_bool("pause").unwrap_or(false) {
        let number = |name: &str, unknown: f64| mpv.get_property_double(name).unwrap_or(unknown);
        let wanted = number("container-fps", 0.0) * number("speed", 1.0);
        // A film faster than the screen loses frames on any graphics card.
        if wanted <= number("display-fps", f64::MAX) * 1.05 {
            state.wanted_fps = wanted;
        }
    }
    state.dropped = mpv.get_property_double("frame-drop-count").unwrap_or(0.0);

    if state.phase == Phase::Preparing {
        // The filter notices a finished engine when a frame comes by. A paused film
        // sends none, so ask: the next look then sees the answer.
        let _ = mpv.command("vf-command aji poll 1");
    }

    let was_preparing = WAS_PREPARING.swap(state.phase == Phase::Preparing, Ordering::Relaxed);
    if was_preparing && state.phase == Phase::On {
        // A paused picture was drawn before the engine was ready.
        super::controller::force_frame_refresh(mpv);
    }
    state
}

fn is_untouched(state: &LiveState, film: Size, shown: Size) -> bool {
    let expected = match state.phase {
        Phase::On => state.result != Some(film),
        // It reports every film it gets, even one it leaves alone.
        Phase::Off => true,
        Phase::Preparing | Phase::Failed | Phase::Unchanged => false,
    };
    expected && film != (0, 0) && shown == film
}

fn parse(stats: &str) -> LiveState {
    let phase = if stats.contains("Engine build FAILED") {
        Phase::Failed
    } else if stats.contains("Building TensorRT engine") {
        Phase::Preparing
    } else if stats.contains("Applied Model") {
        Phase::On
    } else if stats.contains("No Chains Activated") {
        Phase::Unchanged
    } else {
        Phase::Off
    };
    let last_size = |label: &str| {
        stats.rsplit_once(label).and_then(|(_, rest)| {
            let (width, height) = rest.split([';', '\n']).next()?.trim().split_once('x')?;
            Some((width.parse().ok()?, height.parse().ok()?))
        })
    };
    LiveState {
        phase,
        film: last_size("Original Video Resolution:"),
        // While an engine is built, the last size is what the network will read.
        result: (phase == Phase::On).then(|| last_size("New Video Resolution:")).flatten(),
        ..LiveState::default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Texts as the filter wrote them.
    const HEAD: &str = "Upscale Profile: 1. Model\nGPU: Quadro RTX 3000\n\
        Original Video Resolution: 1920x800;    Original Video FPS: 25.000\n\
        Active Upscale Chain: 2;    Resolution Range: 0x0 - 1920x1080;    FPS Range: 0 - inf\n\n\
        1. Applied Resize Factor Before Upscale: 66.6667%;    New Video Resolution: 1280x532\n";

    #[test]
    fn a_first_play_is_being_prepared() {
        let state = parse(&format!(
            "{HEAD}2. Building TensorRT engine for 2x_Model for 1280x532 (first play at this resolution)\n"
        ));
        assert_eq!(state.phase, Phase::Preparing);
        assert_eq!(state.film, Some((1920, 800)));
        assert_eq!(state.result, None, "1280x532 is what the network reads, not what comes out");
    }

    #[test]
    fn a_running_model_reports_what_comes_out() {
        let state = parse(&format!("{HEAD}2. Applied Model: 2x_Model;    New Video Resolution: 2560x1064\n"));
        assert_eq!(state.phase, Phase::On);
        assert_eq!(state.result, Some((2560, 1064)));
    }

    #[test]
    fn a_filter_that_changes_nothing_is_noticed() {
        let on = parse(&format!("{HEAD}2. Applied Model: 2x_Model;    New Video Resolution: 2560x1064\n"));
        assert!(!is_untouched(&on, (1920, 800), (2560, 1064)));
        assert!(is_untouched(&on, (1920, 800), (1920, 800)), "mpv dropped the filter");
        assert!(!is_untouched(&on, (1920, 800), (0, 0)), "nothing is on the screen yet");

        let silent = LiveState::default();
        assert!(is_untouched(&silent, (1920, 800), (1920, 800)), "it never got to work on this film");
        assert!(!is_untouched(&silent, (0, 0), (0, 0)), "no film is open");

        let same_size = LiveState { phase: Phase::On, result: Some((2560, 1440)), ..LiveState::default() };
        assert!(!is_untouched(&same_size, (2560, 1440), (2560, 1440)), "sizes alone cannot tell here");
        let preparing = LiveState { phase: Phase::Preparing, ..LiveState::default() };
        assert!(!is_untouched(&preparing, (1920, 800), (1920, 800)));
    }

    #[test]
    fn a_missing_model_and_a_failed_build_are_not_on() {
        let missing = "Upscale Profile: Quality\nGPU: Quadro RTX 3000\n\
            Original Video Resolution: 1920x800;    Original Video FPS: 25.000\n\
            Chain 1 skipped: model not found: 2x_Model.onnx\nNo Chains Activated\n";
        assert_eq!(parse(missing).phase, Phase::Unchanged);
        let failed = format!("{HEAD}2. Engine build FAILED for 2x_Model (see x.build.log); playing without this chain\n");
        assert_eq!(parse(&failed).phase, Phase::Failed);
        assert_eq!(parse("").phase, Phase::Off);
        assert_eq!(parse("Original Video Resolution: oddxsize").film, None);
    }
}
