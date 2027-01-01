//! How large a picture the network reads.
//!
//! The models double both sides of a frame. Read whole, a film as large as the
//! screen comes out with four times the pixels the screen can show, and that is
//! too much work for many cards. A mobile RTX card could just follow a 1920x800
//! film while nothing else used it, and showed 7 of 25 frames a second as soon as
//! something did. So frames are made smaller first, just enough for the result to
//! be a third wider than the screen. A film well below the screen's size is read
//! whole.

use super::config::crc32_ieee;

type Size = (u32, u32);

/// The sizes films come in. Each one gets its own step.
const FILM_SIZES: [Size; 4] = [(1280, 720), (1920, 1080), (2560, 1440), (3840, 2160)];
const FULL_HD: Size = (1920, 1080);

/// What to do with films up to a size. The first step that fits a film is used.
#[derive(Debug, Clone, PartialEq)]
struct Step {
    /// `None` for the last step, which takes everything larger.
    up_to: Option<Size>,
    percent: f64,
}

fn steps(screen: Size) -> Vec<Step> {
    let target = (
        (f64::from(screen.0) / 1.5).round() as u32,
        (f64::from(screen.1) / 1.5).round() as u32,
    );
    let mut steps = vec![Step { up_to: Some(target), percent: 100.0 }];
    for size in FILM_SIZES {
        // By the side that shrinks less, so that neither side falls short of the target.
        let scale = (f64::from(target.0) / f64::from(size.0)).max(f64::from(target.1) / f64::from(size.1));
        if scale < 1.0 {
            steps.push(Step { up_to: Some(size), percent: scale * 100.0 });
        }
    }
    if let Some(last) = steps.last_mut() {
        last.up_to = None;
    }
    steps
}

/// The size the network gets for a film of this size, rounded the way aji does it.
fn network_input(film: Size, screen: Size) -> Size {
    let pixels = |size: Size| u64::from(size.0) * u64::from(size.1);
    let percent = steps(screen)
        .into_iter()
        .find(|step| step.up_to.is_none_or(|limit| pixels(film) <= pixels(limit)))
        .map_or(100.0, |step| step.percent);
    let shrink = |side: u32| ((f64::from(side) * percent / 100.0).round() as u32) & !1;
    (shrink(film.0), shrink(film.1))
}

/// The cover of a song and a photo arrive as a film with one picture a second. This
/// chain takes them and has no model, so they stay as they are. Without it each new
/// cover size would cost minutes of building an engine.
///
/// It is not "2 or more" for all others: some films do not say how fast they are,
/// and aji then counts 0.
const STILL_PICTURES: &str = "chain_1_min_fps=0.5\nchain_1_max_fps=1.5\n";

/// The lines of one `[slot_N]` section of upscale.conf that run this model. aji uses
/// the first chain that fits.
pub(super) fn slot_chains(model_stem: &str, screen: Size) -> String {
    let mut lines = STILL_PICTURES.to_string();
    for (index, step) in steps(screen).into_iter().enumerate() {
        let chain = index + 2;
        if let Some((width, height)) = step.up_to {
            lines.push_str(&format!("chain_{chain}_max_resolution={width}x{height}\n"));
        }
        if step.percent < 100.0 {
            lines.push_str(&format!(
                "chain_{chain}_model_1_resize_factor_before_upscale={:.4}\n",
                step.percent
            ));
        }
        lines.push_str(&format!("chain_{chain}_model_1_name={model_stem}\n"));
    }
    lines
}

/// The size the network gets for 1080p films on this screen.
pub(super) fn full_hd_input() -> Size {
    network_input(FULL_HD, largest_screen())
}

/// The `--optShapes` value of the engine that plays them.
pub(super) fn full_hd_shape() -> String {
    shape(full_hd_input())
}

/// The settings hash aji puts into that engine's file name.
pub(super) fn full_hd_profile_hash() -> String {
    profile_hash(full_hd_input())
}

fn shape((width, height): Size) -> String {
    format!("input:1x3x{height}x{width}")
}

fn profile_hash(input: Size) -> String {
    let settings = format!("--builderOptimizationLevel=5 --optShapes={} --skipInference", shape(input));
    crc32_ieee(settings.as_bytes()).to_string()
}

/// The largest connected screen, in real pixels, long side first.
#[cfg(windows)]
pub(super) fn largest_screen() -> Size {
    #[repr(C)]
    struct Rect {
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    }
    type Visit = unsafe extern "system" fn(isize, isize, *const Rect, isize) -> i32;
    #[link(name = "user32")]
    extern "system" {
        fn EnumDisplayMonitors(hdc: isize, clip: *const Rect, visit: Visit, data: isize) -> i32;
    }
    unsafe extern "system" fn keep_largest(_monitor: isize, _hdc: isize, rect: *const Rect, data: isize) -> i32 {
        let (rect, largest) = unsafe { (&*rect, &mut *(data as *mut Size)) };
        let sides = (rect.right.abs_diff(rect.left), rect.bottom.abs_diff(rect.top));
        let screen = (sides.0.max(sides.1), sides.0.min(sides.1));
        if u64::from(screen.0) * u64::from(screen.1) > u64::from(largest.0) * u64::from(largest.1) {
            *largest = screen;
        }
        1
    }

    let mut largest: Size = (0, 0);
    unsafe {
        EnumDisplayMonitors(0, std::ptr::null(), keep_largest, &mut largest as *mut Size as isize);
    }
    if largest.1 == 0 { FULL_HD } else { largest }
}

#[cfg(not(windows))]
pub(super) fn largest_screen() -> Size {
    FULL_HD
}

#[cfg(test)]
mod tests {
    use super::*;

    const LAPTOP: Size = (1366, 768);
    const QHD: Size = (2560, 1440);
    const UHD: Size = (3840, 2160);

    /// Sizes aji itself reported for these percentages.
    #[test]
    fn sizes_are_rounded_like_aji() {
        assert_eq!(network_input((1920, 1080), FULL_HD), (1280, 720));
        assert_eq!(network_input((1920, 800), FULL_HD), (1280, 532));
        assert_eq!(network_input((1920, 804), FULL_HD), (1280, 536));
        assert_eq!(network_input((1440, 1080), FULL_HD), (960, 720));
        assert_eq!(network_input((3840, 2160), FULL_HD), (1280, 720));
    }

    #[test]
    fn small_films_are_read_whole() {
        for film in [(640, 360), (720, 576), (1280, 536), (1280, 720)] {
            assert_eq!(network_input(film, FULL_HD), film);
        }
        assert_eq!(network_input((640, 360), LAPTOP), (640, 360));
        assert_eq!(network_input((1920, 1080), UHD), (1920, 1080), "a 4K screen can show all of it");
    }

    /// The doubled result is never smaller than the picture on the screen.
    #[test]
    fn the_result_fills_the_screen() {
        for screen in [LAPTOP, FULL_HD, QHD, UHD] {
            for film in FILM_SIZES.into_iter().filter(|film| film.0 * 3 >= screen.0 * 2) {
                let (width, height) = network_input(film, screen);
                assert!(width * 2 >= screen.0 && height * 2 >= screen.1, "{film:?} on {screen:?}: {width}x{height}");
            }
        }
    }

    #[test]
    fn the_config_lists_a_chain_for_each_step() {
        assert_eq!(
            slot_chains("model", FULL_HD),
            "chain_1_min_fps=0.5\n\
             chain_1_max_fps=1.5\n\
             chain_2_max_resolution=1280x720\n\
             chain_2_model_1_name=model\n\
             chain_3_max_resolution=1920x1080\n\
             chain_3_model_1_resize_factor_before_upscale=66.6667\n\
             chain_3_model_1_name=model\n\
             chain_4_max_resolution=2560x1440\n\
             chain_4_model_1_resize_factor_before_upscale=50.0000\n\
             chain_4_model_1_name=model\n\
             chain_5_model_1_resize_factor_before_upscale=33.3333\n\
             chain_5_model_1_name=model\n"
        );
    }

    /// Hashes from the names of engine files that aji built and loaded.
    #[test]
    fn hashes_match_the_engines_aji_builds() {
        assert_eq!(profile_hash((1920, 1080)), "780037328");
        assert_eq!(profile_hash((1920, 800)), "4164380542");
        assert_eq!(profile_hash((1286, 536)), "3645581998");
        assert_eq!(profile_hash((1280, 532)), "584978086");
    }
}
