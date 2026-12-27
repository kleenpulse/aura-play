//! Whether two files are episodes of one show, told from their names alone.
//!
//! A name with an episode mark (`S01E02`, `1x02`, `ep 23`, `- 05`, `第5集`,
//! `5 серия`) is known by the title before the mark, in whatever folder it is.
//! A plain number (`Show 05`, `01`) says less, so there the folder and the rest
//! of the name have to match too. Everything else is no episode.

use std::sync::LazyLock;

use regex::{Captures, Regex};

fn pattern(text: &str) -> Regex {
    Regex::new(text).expect("the pattern is fixed and tested")
}

/// `[Group]`, `(1080p)`, `【…】`.
static BRACKETS: LazyLock<Regex> = LazyLock::new(|| pattern(r"\[([^\]]*)\]|\([^)]*\)|【[^】]*】"));

/// Runs on a lowercase name with dots and underscores turned into spaces.
static EPISODE: LazyLock<Regex> = LazyLock::new(|| {
    pattern(concat!(
        r"(?:^|[^\p{L}\p{N}])(?:",
        r"s\d{1,3}[\s-]*ep?\s*\d{1,4}",
        r"|\d{1,2}x\d{2,3}(?:[^\p{L}\p{N}]|$)",
        r"|(?:episode|eps?|эпизод|серия)[\s#-]*\d{1,4}",
        r"|e\d{2,4}(?:[^\p{L}\p{N}]|$)",
        r"|\d{1,4}\s*(?:серия|эпизод)",
        r")",
        // `Show - 05`, but not a year.
        r"|\s-\s+(?:\d{1,3}|1[0-8]\d{2})(?:v\d)?(?:\s|$)",
        r"|第\s*\d{1,4}\s*[集话話回]",
    ))
});

static SEASON_AT_END: LazyLock<Regex> = LazyLock::new(|| {
    pattern(r"(?:^|[^\p{L}\p{N}])(?:(?:season|сезон)\s*\d{1,2}|s\d{1,2}|\d{1,2}(?:st|nd|rd|th)?\s*(?:season|сезон))[\s,-]*$")
});

/// `01`, `01 Pilot`, `1. Pilot`, `10 - Pilot`; not `12 Angry Men`.
static NUMBER_FIRST: LazyLock<Regex> = LazyLock::new(|| pattern(r"^(?:\d{1,3}(?:\s*-\s|\.\s|$)|0\d(?:[\s._]|$))"));

static DATE: LazyLock<Regex> = LazyLock::new(|| pattern(r"(?:19|20)\d{2}[\s-]?\d{2}[\s-]?\d{2}"));

/// Numbers that describe the picture or the sound, not the episode.
const NOT_EPISODES: [&str; 6] = ["264", "265", "480", "540", "576", "720"];

fn spaced(text: &str) -> String {
    text.replace(['.', '_'], " ")
}

/// Only letters and digits, so `Gu.An`, `gu an` and `Guan` are one title.
fn bare_title(text: &str) -> String {
    text.chars().filter(|c| c.is_alphanumeric()).collect()
}

fn without_season(text: &str) -> &str {
    SEASON_AT_END.find(text).map_or(text, |season| &text[..season.start()])
}

/// The folder that holds the show: `Show/Season 2` counts as `Show`.
fn show_folder(folder: &str) -> &str {
    match folder.rsplit_once('/') {
        Some((parent, last)) if without_season(&spaced(last)).trim().is_empty() => parent,
        _ => folder,
    }
}

/// What the episodes of one show have in common; None if `path` is no episode.
pub fn show_of(path: &str) -> Option<String> {
    if path.contains("://") {
        return None;
    }
    let path = path.replace('\\', "/").to_lowercase();
    let (folder, name) = path.rsplit_once('/').unwrap_or(("", &path));
    let stem = match name.rsplit_once('.') {
        Some((stem, extension)) if !stem.is_empty() && extension.len() <= 5 && !extension.contains(' ') => stem,
        _ => name,
    };
    let plain = BRACKETS.replace_all(stem, |found: &Captures| match found.get(1).map(|inside| inside.as_str()) {
        Some(number) if !number.is_empty() && number.len() <= 3 && number.bytes().all(|b| b.is_ascii_digit()) => format!(" {number} "),
        _ => " ".to_string(),
    });
    let plain = plain.trim();
    let name = spaced(plain);

    if let Some(mark) = EPISODE.find(&name) {
        let title = bare_title(without_season(&name[..mark.start()]));
        return Some(if title.is_empty() { format!("in {}", show_folder(folder)) } else { format!("show {title}") });
    }
    if DATE.is_match(&name) {
        return None;
    }
    if NUMBER_FIRST.is_match(plain) {
        return Some(format!("in {}", show_folder(folder)));
    }
    let mut numbered = false;
    let words: Vec<&str> = name
        .split_whitespace()
        .map(|word| {
            let number = word.len() <= 3 && word.bytes().all(|b| b.is_ascii_digit()) && !NOT_EPISODES.contains(&word);
            numbered |= number;
            if number { "#" } else { word }
        })
        .collect();
    numbered.then(|| format!("in {folder}/{}", words.join(" ")))
}

pub fn same_show(a: &str, b: &str) -> bool {
    show_of(a).is_some_and(|show| show_of(b) == Some(show))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn all_one_show(paths: &[&str]) {
        for pair in paths.windows(2) {
            assert!(same_show(pair[0], pair[1]), "{:?} / {:?}: {:?} / {:?}", pair[0], pair[1], show_of(pair[0]), show_of(pair[1]));
        }
    }

    #[test]
    fn episodes_of_one_show_are_told_by_their_title() {
        all_one_show(&[r"D:\Shows\AX a good day ep 23 eng.mp4", "d:/shows/ax a good day ep 24 eng.mp4", r"E:\New\AX_A_Good_Day_EP25.mkv"]);
        all_one_show(&[r"D:\ax gu an ep 21 eng.mp4", r"D:\ax guan ep 22 eng.mp4"]);
        all_one_show(&[r"D:\The.Show.S01E02.1080p.WEB.mkv", r"D:\The Show - 1x03 - Name.mkv", r"D:\the show season 2 episode 4.mkv", r"D:\The.Show.s02.e05.mkv"]);
        all_one_show(&[r"D:\[Group] Show - 05 (1080p) [1A2B3C4D].mkv", r"D:\[Other] Show - 06v2 [720p].mkv", r"D:\Show S2 - 1071.mkv"]);
        all_one_show(&[r"D:\剑来第5集.mp4", r"D:\剑来 第06集.mp4"]);
        all_one_show(&[r"D:\Шоу 5 серия.mkv", r"D:\Шоу Серия 6.mkv"]);
    }

    #[test]
    fn a_name_without_a_title_goes_by_its_folder() {
        all_one_show(&[r"D:\Show\S01E01.mkv", r"D:\Show\Episode 2 - Name.mkv", r"D:\Show\03.mkv", r"D:\Show\04 Name.mkv", r"D:\Show\Season 2\10. Name.mkv"]);
        assert!(!same_show(r"D:\Show\01.mkv", r"D:\Other\02.mkv"));
        assert!(!same_show(r"D:\Show\S01E01.mkv", r"D:\Other\S01E02.mkv"));
    }

    #[test]
    fn a_plain_number_needs_the_folder_and_the_rest_to_match() {
        all_one_show(&[r"D:\Show\Show 9 eng.mkv", r"D:\Show\Show 10 eng.mkv"]);
        all_one_show(&[r"D:\Show\[Group][Show][09][1080p].mkv", r"D:\Show\[Group][Show][10][1080p].mkv"]);
        assert!(!same_show(r"D:\A\Show 9.mkv", r"D:\B\Show 10.mkv"));
        assert!(!same_show(r"D:\Films\Apollo 11 2019.mkv", r"D:\Films\Apollo 13 1995.mkv"));
        assert!(!same_show(r"D:\Films\12 Angry Men.mkv", r"D:\Films\10 Cloverfield Lane.mkv"));
    }

    #[test]
    fn different_shows_stay_apart() {
        assert!(!same_show(r"D:\ax a good day ep 23 eng.mp4", r"D:\ax renegade ep 23 eng.mp4"));
        assert!(!same_show(r"D:\One.S01E01.mkv", r"D:\Two.S01E02.mkv"));
    }

    #[test]
    fn other_files_are_no_episodes() {
        for path in [
            r"D:\elden ring.mp4",
            r"D:\Blade Runner 2049.mkv",
            r"D:\Film - 2019.mkv",
            r"D:\Film.2010.1080p.H.264.mkv",
            r"D:\dark-fantasy-720.mp4",
            r"D:\clip (2).mp4",
            r"D:\take-2.mp4",
            r"D:\deep 1080p.mp4",
            r"D:\Screen Recording 2026-12-06 163939.mp4",
            r"D:\screen_recording_20261107_214317.mp4",
            "https://example.com/show/s01e02.mkv",
            "",
        ] {
            assert_eq!(show_of(path), None, "{path}");
        }
    }
}
