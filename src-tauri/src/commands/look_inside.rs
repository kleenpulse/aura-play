//! Whether a folder holds something to play, so that the library can leave out
//! the ones that do not.
//!
//! A folder's list already says what each file is called and how big it is, and
//! a whole source tree is read that way in milliseconds. Only `.ts` and `.mts`
//! files can be in doubt, because TypeScript uses those names too. To open one
//! can be slow: an antivirus may read it from end to end first, which took half
//! a minute for a single big source file. So a page hears about its folders from
//! names and sizes alone, with a guess where a file is in doubt. A second,
//! thorough look, which no page waits for, opens those files.

use super::explorer::DirectoryEntryKind;
use super::library::{hidden, is_transport_stream, kind_by_name, may_be_stream, most_likely_stream, name_is_shared};
use std::collections::{BinaryHeap, VecDeque};
use std::fs;
use std::path::{Path, PathBuf};

/// A tree with nothing to play in this many of its folders most likely has
/// nothing in the rest.
const LIKELY_BARREN: usize = 200;

/// What is known about a folder.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Inside {
    Media,
    Nothing,
    /// Not known, and the best guess: whether it most likely holds something.
    Unsure { likely: bool },
}

impl Inside {
    /// Whether a page lists the folder.
    pub(super) fn listed(self) -> bool {
        matches!(self, Inside::Media | Inside::Unsure { likely: true })
    }

    pub(super) fn is_guess(self) -> bool {
        matches!(self, Inside::Unsure { .. })
    }
}

/// How far the look into one folder has come.
struct Look {
    /// A film or song was found.
    found: bool,
    /// Its folders that are still to be read, the nearest first.
    folders: VecDeque<PathBuf>,
    /// How many were read.
    read: usize,
    /// Files that are a film or code: whether it is most likely a film, its size
    /// and its path. The best candidate is on top.
    doubtful: BinaryHeap<(bool, u64, PathBuf)>,
}

impl Look {
    fn new(folder: &Path) -> Self {
        Self { found: false, folders: VecDeque::from([folder.to_owned()]), read: 0, doubtful: BinaryHeap::new() }
    }

    /// Reads the names in its next folder. True while there are more to read.
    fn read_names(&mut self, kind: Option<&DirectoryEntryKind>) -> bool {
        let Some(folder) = self.folders.pop_front() else { return false };
        self.read += 1;
        let Ok(reader) = fs::read_dir(folder) else { return !self.folders.is_empty() };
        for entry in reader.flatten() {
            let Ok(metadata) = entry.metadata() else { continue };
            // Links are not followed, so a loop of junctions cannot trap the walk.
            if metadata.file_type().is_symlink() || hidden(&entry.file_name().to_string_lossy(), &metadata) {
                continue;
            }
            let (path, size) = (entry.path(), metadata.len());
            if metadata.is_dir() {
                self.folders.push_back(path);
            } else if kind_by_name(&path).is_some_and(|found| kind.is_none_or(|kind| *kind == found)) {
                if !name_is_shared(&path) {
                    self.found = true;
                    return false;
                }
                if may_be_stream(&path, size) {
                    self.doubtful.push((most_likely_stream(size), size, path));
                }
            }
        }
        !self.folders.is_empty()
    }

    /// Opens its best candidate. True while there are more to open.
    fn open_file(&mut self) -> bool {
        if self.found {
            return false;
        }
        self.found = self.doubtful.pop().is_some_and(|(_, _, path)| is_transport_stream(&path));
        !self.found && !self.doubtful.is_empty()
    }

    fn answer(&self, thorough: bool) -> Inside {
        if self.found {
            return Inside::Media;
        }
        if self.folders.is_empty() && self.doubtful.is_empty() {
            return Inside::Nothing;
        }
        let film_waits = self.doubtful.peek().is_some_and(|(most_likely, ..)| *most_likely);
        // Where even the thorough look could not read every name, the folder stays.
        let much_unread = !self.folders.is_empty() && (thorough || self.read < LIKELY_BARREN);
        Inside::Unsure { likely: film_waits || much_unread }
    }
}

/// Lets each look take one step after the other until none has more to do or
/// the time is up. So one huge tree cannot use up the time of the small ones.
fn take_turns(looks: &mut [Look], more_time: &mut impl FnMut() -> bool, mut step: impl FnMut(&mut Look) -> bool) {
    let mut turns: VecDeque<usize> = (0..looks.len()).collect();
    while let Some(at) = turns.pop_front() {
        if !more_time() {
            return;
        }
        if step(&mut looks[at]) {
            turns.push_back(at);
        }
    }
}

/// Looks through each folder, at any depth, for a file of `kind`, or for any
/// film or song when `kind` is None. Stops when `more_time` says no. Only a
/// `thorough` look opens files.
pub(super) fn look_inside(
    folders: &[PathBuf],
    kind: Option<&DirectoryEntryKind>,
    thorough: bool,
    mut more_time: impl FnMut() -> bool,
) -> Vec<Inside> {
    let mut looks: Vec<Look> = folders.iter().map(|folder| Look::new(folder)).collect();
    take_turns(&mut looks, &mut more_time, |look| look.read_names(kind));
    // After all the names: one slow file must not keep a folder from being read.
    if thorough {
        take_turns(&mut looks, &mut more_time, Look::open_file);
    }
    looks.iter().map(|look| look.answer(thorough)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static NEXT: AtomicU64 = AtomicU64::new(0);

    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let path = std::env::temp_dir()
                .join(format!("aura-look-inside-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }
        fn file(&self, name: &str, bytes: &[u8]) -> PathBuf {
            let path = self.0.join(name);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, bytes).unwrap();
            path
        }
        /// What is known about folders of videos after so many steps.
        fn look(&self, folders: &[&str], thorough: bool, mut steps: usize) -> Vec<Inside> {
            let folders: Vec<PathBuf> = folders.iter().map(|name| self.0.join(name)).collect();
            look_inside(&folders, Some(&DirectoryEntryKind::Video), thorough, || {
                let more = steps > 0;
                steps = steps.saturating_sub(1);
                more
            })
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    const ALL: usize = 10_000;
    const QUICK: bool = false;
    const THOROUGH: bool = true;
    const LIKELY: Inside = Inside::Unsure { likely: true };
    const UNLIKELY: Inside = Inside::Unsure { likely: false };

    /// The first `size` bytes of a transport stream.
    fn stream(size: usize) -> Vec<u8> {
        (0..size).map(|at| if at % 188 == 0 { 0x47 } else { 0 }).collect()
    }

    fn code(size: usize) -> Vec<u8> {
        b"export const GAP = 'G'; // Grid Gap\n".iter().copied().cycle().take(size).collect()
    }

    #[test]
    fn films_are_found_at_any_depth() {
        let root = Fixture::new();
        let deep = "2019/Phone/Internal storage/Android/media/app/files/Trips/July/Beach/Day 2";
        root.file(&format!("Backup/{deep}/clip.mp4"), b"film");
        root.file(&format!("Papers/{deep}/notes.txt"), b"text");
        fs::create_dir_all(root.0.join("Papers/empty/also empty")).unwrap();
        assert_eq!(root.look(&["Backup", "Papers"], QUICK, ALL), [Inside::Media, Inside::Nothing]);
    }

    #[test]
    fn films_and_code_that_share_a_name_are_told_apart() {
        let root = Fixture::new();
        root.file("project/small.ts", &code(4_000));
        root.file("project/lib/as long as a stream.ts", &code(188 * 20));
        root.file("project/lib/generated.ts", &code(300_000));
        root.file("show/episode.ts", &stream(188 * 400));
        root.file("clips/short.ts", &stream(188 * 20));
        root.file("recordings/cut off.ts", &stream(188 * 400 + 77));
        root.file("album/song.flac", b"song");
        let folders = ["project", "show", "clips", "recordings", "album"];
        assert_eq!(
            root.look(&folders, THOROUGH, ALL),
            [Inside::Nothing, Inside::Media, Inside::Media, Inside::Media, Inside::Nothing],
            "a song does not make a folder of videos"
        );
        assert_eq!(root.look(&folders, QUICK, ALL), [UNLIKELY, LIKELY, UNLIKELY, UNLIKELY, Inside::Nothing]);
        assert_eq!(look_inside(&[root.0.join("album")], None, QUICK, || true), [Inside::Media]);
    }

    /// A page that waited for hundreds of source files to open ran out of time.
    #[cfg(windows)]
    #[test]
    fn a_page_waits_for_no_file_and_source_files_stay_closed() {
        use std::os::windows::fs::OpenOptionsExt;
        let root = Fixture::new();
        let folders = ["code", "types", "doubt"];
        let _closed_to_others = [("code/main.ts", 4_000), ("types/page.d.ts", 2_000_000), ("doubt/as long as a stream.ts", 188 * 20)]
            .map(|(name, size)| {
                let path = root.file(name, &code(size));
                let file = fs::OpenOptions::new().read(true).share_mode(0).open(&path).unwrap();
                assert!(is_transport_stream(&path), "a file that will not open passes for a film");
                file
            });
        assert_eq!(root.look(&folders, QUICK, ALL), [Inside::Nothing, Inside::Nothing, UNLIKELY]);
        assert_eq!(root.look(&folders, THOROUGH, ALL), [Inside::Nothing, Inside::Nothing, Inside::Media]);
    }

    #[test]
    fn one_huge_tree_leaves_time_for_the_folders_beside_it() {
        let root = Fixture::new();
        for number in 0..30 {
            fs::create_dir_all(root.0.join(format!("huge/{number}"))).unwrap();
        }
        fs::create_dir(root.0.join("empty")).unwrap();
        root.file("show/Season 1/ep 1.mkv", b"film");
        assert_eq!(root.look(&["huge", "empty", "show"], QUICK, 6), [LIKELY, Inside::Nothing, Inside::Media]);
    }

    #[test]
    fn every_name_comes_before_the_first_file_and_the_likeliest_film_before_the_rest() {
        let root = Fixture::new();
        root.file("mixed/bigger.ts", &code(300_000));
        root.file("mixed/film.ts", &stream(188 * 400));
        root.file("mixed/smaller.ts", &code(188 * 20));
        root.file("deep/1/2/3/notes.txt", b"text");
        let names = 1 + 4;
        assert_eq!(root.look(&["mixed", "deep"], THOROUGH, names), [LIKELY, Inside::Nothing]);
        assert_eq!(root.look(&["mixed", "deep"], THOROUGH, names + 1), [Inside::Media, Inside::Nothing]);
    }

    #[test]
    fn out_of_time_the_answer_is_a_guess() {
        let root = Fixture::new();
        for number in 0..LIKELY_BARREN + 20 {
            fs::create_dir_all(root.0.join(format!("tree/{number}"))).unwrap();
        }
        assert_eq!(root.look(&["tree"], QUICK, LIKELY_BARREN - 1), [LIKELY], "not enough was read");
        assert_eq!(root.look(&["tree"], QUICK, LIKELY_BARREN), [UNLIKELY], "nothing in most of it");
        assert_eq!(root.look(&["tree"], THOROUGH, LIKELY_BARREN), [LIKELY], "the last word hides only what was read");
        assert_eq!(root.look(&["tree"], THOROUGH, ALL), [Inside::Nothing]);
        assert!(LIKELY.listed() && LIKELY.is_guess() && !UNLIKELY.listed() && UNLIKELY.is_guess());
        assert!(Inside::Media.listed() && !Inside::Media.is_guess() && !Inside::Nothing.listed() && !Inside::Nothing.is_guess());
    }
}
