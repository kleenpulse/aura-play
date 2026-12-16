//! Float: the whole window becomes a small player that stays on top of other
//! windows, in a corner of the screen. Leaving puts the window back exactly
//! as it was (place, size, maximized, on top or not).
//!
//! The geometry change happens here rather than in the web layer so it is one
//! step: the window is hidden from the compositor for a moment (as fullscreen
//! does) and shown again at its new size, without in-between frames.

use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex,
};
use tauri::{LogicalSize, PhysicalPosition, PhysicalSize, WebviewWindow};

static FLOAT: AtomicBool = AtomicBool::new(false);
static SWITCHING: AtomicBool = AtomicBool::new(false);

/// The window as it was before Float, restored on the way out. `rect` is the
/// normal (not maximized) client area.
#[derive(Debug, Clone, Copy)]
struct Before {
    rect: Rect,
    maximized: bool,
    on_top: bool,
}

static BEFORE: Mutex<Option<Before>> = Mutex::new(None);
/// Where the float window was last left this session, so it comes back there.
static LAST_FLOAT: Mutex<Option<Rect>> = Mutex::new(None);

/// Logical width of a new float window.
const FLOAT_WIDTH: f64 = 400.0;
/// Gap from the screen's edges, logical pixels.
const FLOAT_INSET: f64 = 16.0;
/// The smallest a float window can be dragged to, logical pixels.
pub const FLOAT_MIN_SIZE: (f64, f64) = (240.0, 135.0);
/// The normal window's minimum (tauri.conf.json), restored on the way out.
const NORMAL_MIN_SIZE: (f64, f64) = (560.0, 180.0);
/// How long the window stays hidden while it changes shape.
const CLOAK_MS: u64 = 85;

pub fn is_float_mode() -> bool {
    FLOAT.load(Ordering::Acquire)
}

/// A window's client area (what shows; its resize frame is invisible), in physical pixels.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

fn shape(aspect: f64) -> f64 {
    if aspect.is_finite() && aspect > 0.0 { aspect } else { 16.0 / 9.0 }
}

/// The film's exact shape near `width`: grown to the float minimum, then
/// shrunk to `max` (the screen wins when they disagree). Physical pixels.
fn film_size(width: u32, aspect: f64, scale: f64, max: (u32, u32)) -> (u32, u32) {
    let aspect = shape(aspect);
    let min_width = (FLOAT_MIN_SIZE.0 * scale).max(FLOAT_MIN_SIZE.1 * scale * aspect);
    let width = f64::from(width).max(min_width).min(f64::from(max.0)).min(f64::from(max.1) * aspect).max(1.0);
    (width.round() as u32, (width / aspect).round().max(1.0) as u32)
}

/// Where an edge of length `len` goes when the window it replaces sat at
/// `pos` with length `old`: a window in the far half keeps its far edge, so
/// one docked to a corner stays docked. It never leaves `start..start+span`.
fn anchored(pos: i32, old: u32, len: u32, start: i32, span: u32) -> i32 {
    let far = pos + old as i32 / 2 > start + span as i32 / 2;
    let at = if far { pos + old as i32 - len as i32 } else { pos };
    at.min(start + span as i32 - len as i32).max(start)
}

/// Where a float window goes on a screen whose usable area is `work`. The
/// last float spot is reused when it is still on this screen; otherwise the
/// bottom-right corner.
pub fn float_rect(work: Rect, scale: f64, aspect: f64, last: Option<Rect>) -> Rect {
    let scale = if scale.is_finite() && scale > 0.0 { scale } else { 1.0 };
    let inset = (FLOAT_INSET * scale).round() as i32;
    let max = (work.width.saturating_sub(2 * inset as u32).max(1), work.height.saturating_sub(2 * inset as u32).max(1));
    let (width, height) = film_size(last.map(|rect| rect.width).unwrap_or((FLOAT_WIDTH * scale).round() as u32), aspect, scale, max);
    let fits = |rect: &Rect| {
        rect.x >= work.x
            && rect.y >= work.y
            && rect.x + rect.width as i32 <= work.x + work.width as i32
            && rect.y + rect.height as i32 <= work.y + work.height as i32
    };
    match last.filter(fits) {
        Some(rect) => Rect {
            x: anchored(rect.x, rect.width, width, work.x, work.width),
            y: anchored(rect.y, rect.height, height, work.y, work.height),
            width,
            height,
        },
        None => Rect {
            x: work.x + work.width as i32 - inset - width as i32,
            y: work.y + work.height as i32 - inset - height as i32,
            width,
            height,
        },
    }
}

/// A float window given a new film's shape: the same width where the screen
/// allows, docked to the same edges.
pub fn refit_rect(current: Rect, aspect: f64, scale: f64, work: Rect) -> Rect {
    let scale = if scale.is_finite() && scale > 0.0 { scale } else { 1.0 };
    let (width, height) = film_size(current.width, aspect, scale, (work.width.max(1), work.height.max(1)));
    Rect {
        x: anchored(current.x, current.width, width, work.x, work.width),
        y: anchored(current.y, current.height, height, work.y, work.height),
        width,
        height,
    }
}

#[cfg(target_os = "windows")]
fn cloak(window: &WebviewWindow, hidden: bool) {
    use windows::Win32::Foundation::{BOOL, HWND};
    use windows::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_CLOAK};
    if let Ok(handle) = window.hwnd() {
        let value = BOOL(i32::from(hidden));
        // SAFETY: the handle belongs to this live window and the value outlives the call.
        unsafe {
            let _ = DwmSetWindowAttribute(
                HWND(handle.0 as _),
                DWMWA_CLOAK,
                &value as *const _ as _,
                std::mem::size_of::<BOOL>() as u32,
            );
        }
    }
}

#[cfg(not(target_os = "windows"))]
fn cloak(_window: &WebviewWindow, _hidden: bool) {}

fn current_rect(window: &WebviewWindow) -> Result<Rect, String> {
    let position = window.inner_position().map_err(|e| e.to_string())?;
    let size = window.inner_size().map_err(|e| e.to_string())?;
    Ok(Rect { x: position.x, y: position.y, width: size.width, height: size.height })
}

/// Puts the client area at `rect`. `set_size` sizes the client area but
/// `set_position` moves the outer frame, so the move allows for the frame.
fn place(window: &WebviewWindow, rect: Rect) -> Result<(), String> {
    let outer = window.outer_position().map_err(|e| e.to_string())?;
    let inner = window.inner_position().map_err(|e| e.to_string())?;
    window.set_size(PhysicalSize::new(rect.width, rect.height)).map_err(|e| e.to_string())?;
    window
        .set_position(PhysicalPosition::new(rect.x - (inner.x - outer.x), rect.y - (inner.y - outer.y)))
        .map_err(|e| e.to_string())
}

fn enter(window: &WebviewWindow, aspect: f64) -> Result<(), String> {
    let monitor = window
        .current_monitor()
        .map_err(|e| e.to_string())?
        .ok_or("FLOAT_NO_SCREEN")?;
    let area = monitor.work_area();
    let work = Rect { x: area.position.x, y: area.position.y, width: area.size.width, height: area.size.height };
    // Unmaximized first, so the saved rect is the normal one the window returns to.
    let maximized = window.is_maximized().unwrap_or(false);
    if maximized {
        let _ = window.unmaximize();
    }
    let before = Before {
        rect: current_rect(window)?,
        maximized,
        on_top: window.is_always_on_top().unwrap_or(false),
    };
    let last = *LAST_FLOAT.lock().unwrap_or_else(|e| e.into_inner());
    let target = float_rect(work, monitor.scale_factor(), aspect, last);
    *BEFORE.lock().unwrap_or_else(|e| e.into_inner()) = Some(before);
    FLOAT.store(true, Ordering::Release);
    let _ = window.set_min_size(Some(LogicalSize::new(FLOAT_MIN_SIZE.0, FLOAT_MIN_SIZE.1)));
    place(window, target)?;
    window.set_always_on_top(true).map_err(|e| e.to_string())
}

fn leave(window: &WebviewWindow) -> Result<(), String> {
    if let Ok(rect) = current_rect(window) {
        *LAST_FLOAT.lock().unwrap_or_else(|e| e.into_inner()) = Some(rect);
    }
    let before = BEFORE.lock().unwrap_or_else(|e| e.into_inner()).take();
    let _ = window.set_min_size(Some(LogicalSize::new(NORMAL_MIN_SIZE.0, NORMAL_MIN_SIZE.1)));
    let _ = window.set_always_on_top(before.is_some_and(|b| b.on_top));
    if let Some(before) = before {
        place(window, before.rect)?;
        if before.maximized {
            let _ = window.maximize();
        }
    } else {
        let _ = window.set_size(LogicalSize::new(1280.0, 720.0));
        let _ = window.center();
    }
    FLOAT.store(false, Ordering::Release);
    Ok(())
}

/// Turns Float on or off and answers whether it is on. `aspect` is the
/// playing film's width over height; anything unusable means 16:9.
#[tauri::command]
pub async fn set_float_mode(window: WebviewWindow, active: bool, aspect: Option<f64>) -> Result<bool, String> {
    if active == is_float_mode() {
        return Ok(active);
    }
    if SWITCHING.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire).is_err() {
        return Ok(is_float_mode());
    }
    struct Done;
    impl Drop for Done {
        fn drop(&mut self) {
            SWITCHING.store(false, Ordering::Release);
        }
    }
    let _done = Done;
    if active && window.is_fullscreen().unwrap_or(false) {
        return Err("FLOAT_FULLSCREEN".into());
    }
    cloak(&window, true);
    let result = if active { enter(&window, aspect.unwrap_or(16.0 / 9.0)) } else { leave(&window) };
    tokio::time::sleep(std::time::Duration::from_millis(CLOAK_MS)).await;
    cloak(&window, false);
    result.map(|_| is_float_mode())
}

/// A new film in the float window: keep its width and corner, take the film's shape.
#[tauri::command]
pub fn refit_float(window: WebviewWindow, aspect: f64) -> Result<(), String> {
    if !is_float_mode() {
        return Ok(());
    }
    let current = current_rect(&window)?;
    let monitor = window.current_monitor().ok().flatten();
    let scale = monitor.as_ref().map_or(1.0, |m| m.scale_factor());
    let work = monitor
        .map(|monitor| {
            let area = monitor.work_area();
            Rect { x: area.position.x, y: area.position.y, width: area.size.width, height: area.size.height }
        })
        .unwrap_or(current);
    let target = refit_rect(current, aspect, scale, work);
    if target == current {
        return Ok(());
    }
    place(&window, target)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCREEN: Rect = Rect { x: 0, y: 0, width: 1920, height: 1040 };

    #[test]
    fn a_new_float_window_sits_bottom_right_in_the_film_shape() {
        assert_eq!(float_rect(SCREEN, 1.0, 16.0 / 9.0, None), Rect { x: 1504, y: 799, width: 400, height: 225 });
        let hidpi = float_rect(Rect { x: 0, y: 0, width: 2880, height: 1560 }, 1.5, 16.0 / 9.0, None);
        assert_eq!((hidpi.width, hidpi.height), (600, 338));
        assert_eq!(hidpi.x + hidpi.width as i32, 2880 - 24);
    }

    #[test]
    fn every_film_keeps_its_exact_shape() {
        let tall = float_rect(SCREEN, 1.0, 9.0 / 16.0, None);
        assert_eq!((tall.width, tall.height), (400, 711));
        let scope = float_rect(SCREEN, 1.0, 2.39, None);
        assert_eq!((scope.width, scope.height), (400, 167));
        assert_eq!(float_rect(SCREEN, 1.0, f64::NAN, None).height, 225);
        // Too flat for the minimum height: it grows wider instead of losing its shape.
        let flat = float_rect(SCREEN, 1.0, 4.0, None);
        assert_eq!((flat.width, flat.height), (540, 135));
        // Too tall for the screen: it shrinks, still in shape.
        let low = float_rect(Rect { x: 0, y: 0, width: 1920, height: 500 }, 1.0, 9.0 / 16.0, None);
        assert_eq!((low.width, low.height), (263, 468));
    }

    #[test]
    fn the_last_spot_is_reused_only_while_it_is_on_this_screen() {
        let last = Rect { x: 40, y: 60, width: 480, height: 270 };
        assert_eq!(float_rect(SCREEN, 1.0, 16.0 / 9.0, Some(last)), last);
        let elsewhere = Rect { x: 2500, y: 60, width: 480, height: 270 };
        let placed = float_rect(SCREEN, 1.0, 16.0 / 9.0, Some(elsewhere));
        assert_eq!((placed.width, placed.x + 480), (480, 1920 - 16));
    }

    #[test]
    fn a_screen_smaller_than_the_window_shrinks_it() {
        let tiny = Rect { x: 0, y: 0, width: 300, height: 200 };
        let placed = float_rect(tiny, 1.0, 16.0 / 9.0, None);
        assert!(placed.width <= 268 && placed.height <= 168);
        assert!(placed.x >= 0 && placed.y >= 0);
        assert!((f64::from(placed.width) / f64::from(placed.height) - 16.0 / 9.0).abs() < 0.02);
    }

    #[test]
    fn a_window_back_at_its_last_spot_stays_docked_to_its_edge() {
        // Left square in the bottom corner; a wide film keeps the bottom edge.
        let bottom = Rect { x: 1504, y: 624, width: 400, height: 400 };
        let wide = float_rect(SCREEN, 1.0, 16.0 / 9.0, Some(bottom));
        assert_eq!(wide, Rect { x: 1504, y: 799, width: 400, height: 225 });
        // Left near the top; it keeps the top edge.
        let top = Rect { x: 16, y: 16, width: 400, height: 400 };
        assert_eq!(float_rect(SCREEN, 1.0, 16.0 / 9.0, Some(top)).y, 16);
    }

    #[test]
    fn refitting_keeps_the_width_and_the_docked_edge() {
        let now = Rect { x: 1504, y: 799, width: 400, height: 225 };
        let square = refit_rect(now, 1.0, 1.0, SCREEN);
        assert_eq!(square, Rect { x: 1504, y: 624, width: 400, height: 400 });
        assert_eq!(square.y + square.height as i32, now.y + now.height as i32);
        let up = refit_rect(Rect { x: 16, y: 16, width: 400, height: 225 }, 1.0, 1.0, SCREEN);
        assert_eq!((up.y, up.height), (16, 400));
        // Never pushed off the screen.
        let edge = refit_rect(Rect { x: 16, y: 300, width: 400, height: 225 }, 9.0 / 16.0, 1.0, Rect { x: 0, y: 0, width: 1920, height: 600 });
        assert!(edge.y >= 0 && edge.y + edge.height as i32 <= 600);
        assert_eq!((edge.width, edge.height), (338, 600));
        // Narrowed in the right-hand corner, it keeps its right edge.
        let right = refit_rect(Rect { x: 1504, y: 300, width: 400, height: 225 }, 9.0 / 16.0, 1.0, Rect { x: 0, y: 0, width: 1920, height: 600 });
        assert_eq!(right.x + right.width as i32, 1904);
    }

    #[test]
    fn a_film_of_the_same_shape_leaves_the_window_alone() {
        let now = Rect { x: 1504, y: 799, width: 400, height: 225 };
        assert_eq!(refit_rect(now, 16.0 / 9.0, 1.0, SCREEN), now);
    }
}
