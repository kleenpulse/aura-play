//! Which window a file opened from Windows lands in.
//!
//! The first Aura process answers every later launch (`single-instance`). By
//! default it plays the file itself only while nothing is open in it, and
//! otherwise starts another Aura for the file, so the film already on is left
//! alone. Files picked inside the player are not affected: they play where
//! they were picked.
//!
//! A window started this way (`--new-window`) does not answer launches. Every
//! window carries labels naming its file and its show, and a launch looks at
//! them before anything else: a file that is already open comes forward instead
//! of playing twice, and another episode of a show that is on replaces it in
//! its window. The launch does this itself, so it also works once the first
//! window is closed.

use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

use crate::commands::{AppSettings, PlayerState};
use crate::logging;
use crate::same_show::same_show;

pub const NEW_WINDOW_FLAG: &str = "--new-window";

/// How long a file handed to this window counts as open before mpv reports it.
const STARTING_FOR: Duration = Duration::from_secs(10);
/// Repeated launches of one file within this time open one window.
const SAME_LAUNCH: Duration = Duration::from_secs(3);

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "kebab-case")]
pub enum OpenIn {
    /// A new window if something else is open, this one otherwise.
    WhenBusy,
    /// Always this window; the file replaces what is on.
    SameWindow,
    /// A new window for every launch but the next episode of a show that is on.
    Always,
}

impl OpenIn {
    fn of(settings: &AppSettings) -> Self {
        match (settings.allow_multi_instance, settings.replace_open_media) {
            (true, _) => Self::Always,
            (false, true) => Self::SameWindow,
            (false, false) => Self::WhenBusy,
        }
    }
}

#[derive(PartialEq, Eq, Debug)]
enum Answer {
    /// Play the file in this window.
    Here,
    /// Only bring this window forward.
    Focus,
    NewWindow,
}

/// `open` is the file this window has on, `asked` the one the launch names.
fn decide(mode: OpenIn, open: Option<&str>, asked: Option<&str>) -> Answer {
    match (mode, open, asked) {
        (_, Some(open), Some(asked)) if !same_file(open, asked) && same_show(open, asked) => Answer::Here,
        (OpenIn::Always, _, _) => Answer::NewWindow,
        (_, _, None) => Answer::Focus,
        (OpenIn::SameWindow, _, _) | (_, None, _) => Answer::Here,
        (_, Some(open), Some(asked)) if same_file(open, asked) => Answer::Focus,
        _ => Answer::NewWindow,
    }
}

fn file_key(path: &str) -> String {
    path.replace('\\', "/").to_lowercase()
}

fn same_file(a: &str, b: &str) -> bool {
    file_key(a) == file_key(b)
}

/// The launch's path as this process can open it: the launcher may have run
/// in another folder. Addresses (`https://…`) are left as they are.
fn absolute(path: &str, cwd: &str) -> String {
    if path.contains("://") || Path::new(path).is_absolute() {
        return path.to_string();
    }
    Path::new(cwd).join(path).to_string_lossy().into_owned()
}

/// The file handed to this window that mpv may not report yet.
static STARTING: Mutex<Option<(String, Instant)>> = Mutex::new(None);
static LAST_SPAWN: Mutex<Option<(String, Instant)>> = Mutex::new(None);

fn put(slot: &Mutex<Option<(String, Instant)>>, value: Option<&str>) {
    *slot.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = value.map(|path| (path.to_string(), Instant::now()));
}

fn recent(slot: &Mutex<Option<(String, Instant)>>, within: Duration) -> Option<String> {
    let slot = slot.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    slot.as_ref().filter(|(_, at)| at.elapsed() < within).map(|(path, _)| path.clone())
}

fn open_here(app: &AppHandle) -> Option<String> {
    app.try_state::<PlayerState>()
        .and_then(|state| state.mpv.get_property_string("path").ok())
        .filter(|path| !path.is_empty())
        .or_else(|| recent(&STARTING, STARTING_FOR))
}

fn bring_forward(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

static APP: OnceLock<AppHandle> = OnceLock::new();
static LAST_ASKED: AtomicU64 = AtomicU64::new(0);

/// Plays `path` in this window. A window that is still starting gets it once it
/// can listen; of several files asked for meanwhile, the last one plays.
fn play_here(app: &AppHandle, path: String) {
    put(&STARTING, Some(&path));
    let turn = LAST_ASKED.fetch_add(1, Ordering::Relaxed) + 1;
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let asked_at = Instant::now();
        while is_starting(&app) && asked_at.elapsed() < STARTING_FOR {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        if LAST_ASKED.load(Ordering::Relaxed) == turn {
            let _ = app.emit("open-file-cli", path);
        }
    });
}

fn is_starting(app: &AppHandle) -> bool {
    app.try_state::<PlayerState>()
        .is_some_and(|state| state.startup_playback.lock().is_ok_and(|pending| pending.is_some()))
}

/// Leaves `path` to another window: the one that has it on, or the one with
/// another episode of its show. False if there is none.
fn leave_to_other_window(mode: OpenIn, path: &str) -> bool {
    match mode {
        OpenIn::SameWindow => false,
        OpenIn::WhenBusy => labels::focus_window_with(path) || labels::hand_to_show_window(path),
        OpenIn::Always => labels::hand_to_show_window(path),
    }
}

/// Asked by every launch before it starts anything; true means it is done.
pub fn left_to_open_window(cli: &crate::ParsedCliArgs, settings: &AppSettings) -> bool {
    if cli.new_window || cli.open_mediainfo {
        return false;
    }
    let Some(path) = cli.file_path.as_deref() else {
        return false;
    };
    let cwd = std::env::current_dir().unwrap_or_default();
    leave_to_other_window(OpenIn::of(settings), &absolute(path, &cwd.to_string_lossy()))
}

/// Starts another Aura; `path` is the file it opens, if any.
fn spawn_window(path: Option<&str>) -> std::io::Result<()> {
    use std::process::{Command, Stdio};
    let exe = std::env::current_exe()?;
    let mut command = Command::new(&exe);
    command.arg(NEW_WINDOW_FLAG).args(path).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    if let Some(folder) = exe.parent() {
        command.current_dir(folder);
    }
    let child = command.spawn()?;
    labels::let_come_forward(child.id());
    Ok(())
}

/// Answers a later launch of the app. False leaves it to the caller
/// (the MediaInfo window has its own way).
pub fn handle_launch(app: &AppHandle, args: &[String], cwd: &str) -> bool {
    let cli = crate::parse_cli_args(args.to_vec());
    if cli.open_mediainfo {
        return false;
    }
    let mode = AppSettings::load_portable_result().map_or(OpenIn::WhenBusy, |settings| OpenIn::of(&settings));
    let asked = cli.file_path.map(|path| absolute(&path, cwd));
    let open = open_here(app);
    match decide(mode, open.as_deref(), asked.as_deref()) {
        Answer::Focus => {
            bring_forward(app);
            return true;
        }
        Answer::NewWindow => {
            if let Some(path) = asked.as_deref() {
                let just_opened = || recent(&LAST_SPAWN, SAME_LAUNCH).is_some_and(|last| same_file(&last, path));
                if leave_to_other_window(mode, path) || (mode == OpenIn::WhenBusy && just_opened()) {
                    return true;
                }
            }
            match spawn_window(asked.as_deref()) {
                Ok(()) => {
                    put(&LAST_SPAWN, asked.as_deref());
                    return true;
                }
                Err(error) => logging::log_error("instances", &format!("could not open a new window: {error}")),
            }
        }
        Answer::Here => {}
    }
    if let Some(path) = asked {
        play_here(app, path);
    }
    bring_forward(app);
    true
}

/// Call once in setup, before the window is shown.
pub fn begin(window: &WebviewWindow, cli: &crate::ParsedCliArgs) {
    if cli.open_mediainfo {
        return;
    }
    if cli.new_window {
        crate::window_memory::step_aside(window, &labels::places());
    }
    let path = cli.file_path.as_deref().map(|path| {
        let cwd = std::env::current_dir().unwrap_or_default();
        absolute(path, &cwd.to_string_lossy())
    });
    put(&STARTING, path.as_deref());
    let _ = APP.set(window.app_handle().clone());
    #[cfg(windows)]
    if let Ok(hwnd) = window.hwnd() {
        labels::attach(hwnd.0 as isize, path.as_deref().unwrap_or_default());
    }
}

/// Tells the other windows what this one has on; empty when nothing is.
pub fn announce(path: &str) {
    if !path.is_empty() {
        put(&STARTING, None);
    } else if recent(&STARTING, STARTING_FOR).is_some() {
        return;
    }
    labels::set(path);
}

#[tauri::command]
pub fn get_open_in() -> Result<OpenIn, String> {
    Ok(OpenIn::of(&AppSettings::load_portable_result()?))
}

/// Applies to the next launch; nothing needs a restart.
#[tauri::command]
pub fn set_open_in(mode: OpenIn) -> Result<(), String> {
    AppSettings::update_portable(|settings| {
        settings.allow_multi_instance = mode == OpenIn::Always;
        settings.replace_open_media = mode == OpenIn::SameWindow;
    })
    .map(|_| ())
}

/// The labels each window carries: window properties any process can read.
#[cfg(windows)]
mod labels {
    use std::hash::{DefaultHasher, Hash, Hasher};
    use std::sync::atomic::{AtomicIsize, Ordering};

    use windows::core::{w, PCWSTR};
    use windows::Win32::Foundation::{BOOL, HANDLE, HWND, LPARAM, LRESULT, RECT, TRUE, WPARAM};
    use windows::Win32::System::DataExchange::COPYDATASTRUCT;
    use windows::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass};
    use windows::Win32::UI::WindowsAndMessaging::{
        AllowSetForegroundWindow, EnumWindows, GetPropW, GetWindowRect, IsIconic, SendMessageTimeoutW, SetForegroundWindow, SetPropW, ShowWindow,
        SMTO_ABORTIFHUNG, SW_RESTORE, WM_COPYDATA, WM_DESTROY,
    };

    const LABEL: PCWSTR = w!("AuraPlay.Media");
    const SHOW: PCWSTR = w!("AuraPlay.Show");
    const IDLE: isize = 1;

    /// Marks a `WM_COPYDATA` that carries a path to play, and our subclass.
    const PLAY_THIS: usize = 0x4155_5241;
    /// The longest path Windows has, in UTF-16 bytes.
    const MAX_PATH_BYTES: u32 = 32_768 * 2;
    const ANSWER_WITHIN_MS: u32 = 2_000;

    static WINDOW: AtomicIsize = AtomicIsize::new(0);
    static CURRENT: AtomicIsize = AtomicIsize::new(0);

    /// A file's label: never 0 (no label) or `IDLE`, and safe in 32 bits.
    pub(super) fn label_of(path: &str) -> isize {
        if path.is_empty() {
            return IDLE;
        }
        hashed(&super::file_key(path))
    }

    fn show_label_of(path: &str) -> Option<isize> {
        crate::same_show::show_of(path).map(|show| hashed(&show))
    }

    fn hashed(text: &str) -> isize {
        let mut hasher = DefaultHasher::new();
        text.hash(&mut hasher);
        (hasher.finish() & 0x7fff_ffff) as isize | 2
    }

    pub fn attach(hwnd: isize, path: &str) {
        WINDOW.store(hwnd, Ordering::Relaxed);
        // SAFETY: called on the thread that owns the window; the procedure removes itself.
        let _ = unsafe { SetWindowSubclass(HWND(hwnd), Some(receive), PLAY_THIS, 0) };
        set(path);
    }

    /// Takes the paths `hand_to_show_window` sends to this window.
    unsafe extern "system" fn receive(hwnd: HWND, message: u32, wparam: WPARAM, lparam: LPARAM, id: usize, _data: usize) -> LRESULT {
        match message {
            WM_COPYDATA => {
                // SAFETY: Windows copies the struct and its data here for the length of the call.
                if let Some(data) = unsafe { (lparam.0 as *const COPYDATASTRUCT).as_ref() } {
                    if data.dwData == PLAY_THIS {
                        return LRESULT(unsafe { take_path(data) } as isize);
                    }
                }
            }
            WM_DESTROY => {
                let _ = unsafe { RemoveWindowSubclass(hwnd, Some(receive), id) };
            }
            _ => {}
        }
        unsafe { DefSubclassProc(hwnd, message, wparam, lparam) }
    }

    /// SAFETY: `data` must describe memory that is readable for the whole call.
    unsafe fn take_path(data: &COPYDATASTRUCT) -> bool {
        if data.lpData.is_null() || data.cbData == 0 || data.cbData > MAX_PATH_BYTES {
            return false;
        }
        // Read as bytes: nothing promises the copy is aligned for u16.
        let bytes = unsafe { std::slice::from_raw_parts(data.lpData as *const u8, data.cbData as usize) };
        let units: Vec<u16> = bytes.chunks_exact(2).map(|pair| u16::from_ne_bytes([pair[0], pair[1]])).collect();
        let (Ok(path), Some(app)) = (String::from_utf16(&units), super::APP.get()) else {
            return false;
        };
        super::play_here(app, path);
        true
    }

    pub fn set(path: &str) {
        let hwnd = WINDOW.load(Ordering::Relaxed);
        let label = label_of(path);
        if hwnd != 0 && CURRENT.swap(label, Ordering::Relaxed) != label {
            // SAFETY: the handle is this process's main window.
            let _ = unsafe { SetPropW(HWND(hwnd), LABEL, HANDLE(label)) };
            let show = show_label_of(path).unwrap_or(IDLE);
            let _ = unsafe { SetPropW(HWND(hwnd), SHOW, HANDLE(show)) };
        }
    }

    /// The labelled windows of the other Aura processes.
    fn others() -> Vec<(HWND, isize)> {
        unsafe extern "system" fn collect(hwnd: HWND, found: LPARAM) -> BOOL {
            // SAFETY: `found` is the vector below, alive for the whole call.
            let found = unsafe { &mut *(found.0 as *mut Vec<(HWND, isize)>) };
            let label = unsafe { GetPropW(hwnd, LABEL) }.0;
            if label != 0 && hwnd.0 != WINDOW.load(Ordering::Relaxed) {
                found.push((hwnd, label));
            }
            TRUE
        }
        let mut found: Vec<(HWND, isize)> = Vec::new();
        // SAFETY: the callback only runs during this call.
        let _ = unsafe { EnumWindows(Some(collect), LPARAM(&mut found as *mut _ as isize)) };
        found
    }

    /// Where the other windows' top-left corners are.
    pub fn places() -> Vec<(i32, i32)> {
        let place = |hwnd| {
            let mut rect = RECT::default();
            // SAFETY: writes to the rect above.
            unsafe { GetWindowRect(hwnd, &mut rect) }.ok().map(|_| (rect.left, rect.top))
        };
        others().into_iter().filter_map(|(hwnd, _)| place(hwnd)).collect()
    }

    /// Brings forward another window that has `path` on, if there is one.
    pub fn focus_window_with(path: &str) -> bool {
        let label = label_of(path);
        let Some((hwnd, _)) = others().into_iter().find(|(_, other)| *other == label) else {
            return false;
        };
        come_forward(hwnd)
    }

    /// Has another window with an episode of the same show on play `path`; the
    /// one used last if there are several.
    pub fn hand_to_show_window(path: &str) -> bool {
        let Some(show) = show_label_of(path) else {
            return false;
        };
        let file = label_of(path);
        // SAFETY: only reads a property of a window that may be gone, which gives 0.
        let plays_show = |hwnd: HWND| unsafe { GetPropW(hwnd, SHOW) }.0 == show;
        let Some((hwnd, _)) = others().into_iter().find(|(hwnd, other)| *other != file && plays_show(*hwnd)) else {
            return false;
        };
        let text: Vec<u16> = path.encode_utf16().collect();
        let data = COPYDATASTRUCT { dwData: PLAY_THIS, cbData: (text.len() * 2) as u32, lpData: text.as_ptr() as *mut _ };
        let mut taken = 0usize;
        // SAFETY: `data` and `text` outlive the call, which waits for the answer.
        let answered = unsafe {
            SendMessageTimeoutW(hwnd, WM_COPYDATA, WPARAM(0), LPARAM(&data as *const _ as isize), SMTO_ABORTIFHUNG, ANSWER_WITHIN_MS, Some(&mut taken))
        };
        if answered.0 == 0 || taken != 1 {
            return false;
        }
        come_forward(hwnd);
        true
    }

    fn come_forward(hwnd: HWND) -> bool {
        // SAFETY: plain window calls; a window closed meanwhile only fails them.
        unsafe {
            if IsIconic(hwnd).as_bool() {
                ShowWindow(hwnd, SW_RESTORE);
            }
            SetForegroundWindow(hwnd).as_bool()
        }
    }

    /// Lets a window we started come to the front, as if the user had.
    pub fn let_come_forward(pid: u32) {
        // SAFETY: passes a process id by value.
        let _ = unsafe { AllowSetForegroundWindow(pid) };
    }
}

#[cfg(not(windows))]
mod labels {
    pub fn set(_path: &str) {}
    pub fn places() -> Vec<(i32, i32)> {
        Vec::new()
    }
    pub fn focus_window_with(_path: &str) -> bool {
        false
    }
    pub fn hand_to_show_window(_path: &str) -> bool {
        false
    }
    pub fn let_come_forward(_pid: u32) {}
}

#[cfg(test)]
mod tests {
    use super::*;

    const FILM: Option<&str> = Some(r"D:\Films\One.mkv");
    const OTHER: Option<&str> = Some(r"D:\Films\Two.mkv");

    #[test]
    fn a_new_file_leaves_the_open_one_alone() {
        assert_eq!(decide(OpenIn::WhenBusy, FILM, OTHER), Answer::NewWindow);
        assert_eq!(decide(OpenIn::WhenBusy, None, OTHER), Answer::Here);
        assert_eq!(decide(OpenIn::WhenBusy, FILM, None), Answer::Focus);
        assert_eq!(decide(OpenIn::WhenBusy, FILM, Some("d:/films/one.MKV")), Answer::Focus);
    }

    #[test]
    fn the_other_choices_hold_whatever_is_open() {
        for open in [None, FILM] {
            assert_eq!(decide(OpenIn::SameWindow, open, OTHER), Answer::Here);
            assert_eq!(decide(OpenIn::SameWindow, open, None), Answer::Focus);
            assert_eq!(decide(OpenIn::Always, open, OTHER), Answer::NewWindow);
            assert_eq!(decide(OpenIn::Always, open, None), Answer::NewWindow);
        }
    }

    #[test]
    fn another_episode_replaces_the_one_that_is_on() {
        let (one, two) = (Some(r"D:\Shows\Show ep 1.mkv"), Some(r"D:\Shows\Show ep 2.mkv"));
        for mode in [OpenIn::WhenBusy, OpenIn::Always, OpenIn::SameWindow] {
            assert_eq!(decide(mode, one, two), Answer::Here);
        }
        assert_eq!(decide(OpenIn::WhenBusy, one, one), Answer::Focus);
        assert_eq!(decide(OpenIn::Always, one, one), Answer::NewWindow);
        assert_eq!(decide(OpenIn::WhenBusy, one, Some(r"D:\Shows\Other ep 2.mkv")), Answer::NewWindow);
    }

    #[test]
    fn old_settings_keep_their_meaning() {
        let mut settings = AppSettings::default();
        assert_eq!(OpenIn::of(&settings), OpenIn::WhenBusy);
        settings.replace_open_media = true;
        assert_eq!(OpenIn::of(&settings), OpenIn::SameWindow);
        settings.allow_multi_instance = true;
        assert_eq!(OpenIn::of(&settings), OpenIn::Always);
    }

    #[test]
    fn modes_are_named_as_the_interface_names_them() {
        for (mode, name) in [(OpenIn::WhenBusy, "when-busy"), (OpenIn::SameWindow, "same-window"), (OpenIn::Always, "always")] {
            assert_eq!(serde_json::to_value(mode).unwrap(), name);
        }
    }

    #[test]
    fn the_flag_is_read_and_is_not_taken_for_a_file() {
        let args = ["Aura.exe", NEW_WINDOW_FLAG, r"D:\Films\One.mkv"].map(String::from);
        let cli = crate::parse_cli_args(args);
        assert!(cli.new_window);
        assert_eq!(cli.file_path.as_deref(), FILM);
    }

    #[cfg(windows)]
    #[test]
    fn paths_are_read_from_the_launchers_folder() {
        assert_eq!(absolute("One.mkv", r"D:\Films"), r"D:\Films\One.mkv");
        assert_eq!(absolute(r"D:\Films\One.mkv", r"C:\"), r"D:\Films\One.mkv");
        assert_eq!(absolute("https://example.com/a.m3u8", r"C:\"), "https://example.com/a.m3u8");
    }

    #[cfg(windows)]
    #[test]
    fn a_label_names_one_file_however_it_is_written() {
        assert_eq!(labels::label_of(r"D:\Films\One.mkv"), labels::label_of("d:/films/one.mkv"));
        assert_ne!(labels::label_of(r"D:\Films\One.mkv"), labels::label_of(r"D:\Films\Two.mkv"));
        assert_ne!(labels::label_of(r"D:\Films\One.mkv"), labels::label_of(""));
    }
}
