<p align="center">
  <img src="./brand/aura-mark.svg" alt="Aura play" width="96" height="96">
</p>

<h1 align="center">Aura play</h1>

<p align="center">
  A media player for Windows that keeps the controls on the picture and out of its way.<br>
  Built on <b>libmpv</b>, <b>Tauri 2</b>, <b>React 19</b> and <b>Rust</b>.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Platform-Windows%2010%2F11%20x64-0078D6?style=flat-square&logo=windows&logoColor=white" alt="Windows 10/11 x64">
  <img src="https://img.shields.io/badge/Tauri-2-24C8DB?style=flat-square&logo=tauri&logoColor=white" alt="Tauri 2">
  <img src="https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=black" alt="React 19">
  <img src="https://img.shields.io/badge/Bun-1.4%2B-000000?style=flat-square&logo=bun&logoColor=white" alt="Bun">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-GPL--3.0-blue?style=flat-square" alt="GPL-3.0"></a>
</p>

---

Aura play is a fork of **[L-MPV](https://github.com/Menely/L-MPV)** by Menely, released under the same GPL-3.0 licence. L-MPV supplies the engine: mpv playback, the settings system, subtitles, MediaInfo, the playlist, the hotkey editor and much more. Aura play changes how the player looks and adds features that L-MPV does not have.

Most of the code is still upstream's. Aura play's own features live in new files and connect to upstream files through one-line hooks, so new L-MPV releases can still be merged.

## Contents

- [What Aura play adds](#what-aura-play-adds)
- [What comes from L-MPV](#what-comes-from-l-mpv)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [How this fork differs from upstream](#how-this-fork-differs-from-upstream)
- [Building from source](#building-from-source)
- [Working on the code](#working-on-the-code)
- [Credits](#credits)
- [Licence](#licence)

## What Aura play adds

### The look

- **Cinema controls.** This is the default control style. It has no panel: a soft scrim at the bottom of the frame, a thin scrub line, a row of round buttons and a large play button in the centre. While the film is paused, the controls stay on screen.
- **Scrub lens.** When you hold the knob on the cinema scrub line, it opens into a glass lens.
- **OLED black by default.** The default theme is true black, and an accent colour picks out the active controls. All of L-MPV's other themes are still in Settings.
- **No lines.** Surfaces are told apart by shade, space and corner radius, not by borders.
- **A shorter control bar.** Pin on top, screenshot, MediaInfo and Ghosts are in the right-click menu, not on the bar. The controls stay on screen for as long as that menu is open.
- **Motion.** Panels open on springs, the round buttons react when you press them, and the control bar tooltips change shape as they move from one button to the next.
- **Window size.** The window stays at the size and position you choose. A file with a different shape gets black bars (or the Room weather fill, if it is on), and the window comes back in the same place after a restart. To size the window to each video the way upstream does, choose **Settings → General → Window → Fit each video**.
- **A window for each file.** Open a file from Windows while another one is on, and it gets a window of its own; the first film is left alone. Another episode of the same show is the exception: it replaces the one that is on, in the same window. A file that is already open comes to the front instead of opening twice, and an empty window is used before a new one is made. **Settings → General → Window → Files opened from Windows** can also keep everything in one window, or give every launch a new one. Files you pick inside the player always play in that window.

### The library

When nothing is playing, Aura play opens on a library instead of an empty screen.

- **Home** shows a *Continue* row, where each card shows the frame you stopped at and how much is left. It also shows your library folders. On the first run, the app asks where your videos and music are.
- **Videos** (folders and single videos together) and **Music** (Songs or Folders). Each section has its own **Add folder** button. To get the tabs *Folders* and *All videos* on the Videos page, switch them on in **Settings → General → Screenshots & Media Library**. The path bar starts at the section name and never shows a drive or a full path. Folders with nothing to play for that section, at any depth, are left out.
- **Tiles** show a frame from each film, the cover of each song, and a 2×2 preview for folders. They also mark durations, watch progress, finished files, the file that is playing now, and files added since your last visit.
- **Keyboard first.** Start typing anywhere to search. Arrows, Enter and Backspace move around the library, and Alt+←/→ or mouse buttons 4/5 go back and forward.
- **Several files at once.** Ctrl- or Shift-click files to play them as a queue or save them as a playlist.

### Keep watching while you do something else

- **Mini player** (`H`). The film keeps playing in a small card while the library fills the window. mpv draws the real video inside the card; nothing is copied or re-encoded. You can drag the card anywhere, and it snaps to the nearest corner.
- **Float** (`J`). The whole window turns into a small always-on-top player in the corner of your screen, in the same shape as the film. `J`, `Esc` or a double-click puts the window back exactly where it was.
- **Now Playing.** A song opens in a full view with its cover art, a clean title, the shape of the song as the position line, and the next three songs in the queue. The visualizers read the song file itself, not the speakers, so they hit on the beat at any volume, even when muted. Choose them in **Settings → Appearance → Now Playing visualizers**.

### Ways to watch

- **Up next.** A button in the control bar opens the queue as a wheel of picture cards at the right of the film. The card in the middle faces you and the ones above and below turn away. Scroll, and the wheel settles on a card; click a card to play it. The playing film's card shows how much of it is left. The others show their length, how much is left from where you stopped, or that you have watched them.
- **Elastic time** (`E`). Plays quiet stretches faster and drops back to your own speed just before sound returns. Right-click the button to set the top speed (1.5×, 2×, 2.5× or 3×). The tooltip shows how much time this saves on the current file.
- **Ghosts** (`G`). Remembers where a film was paused, rewound or skipped, and shows those moments as marks above the timeline the next time you watch it. You can save a viewing as a small file and send it to someone else, and it will line up with their copy of the film. Ghosts is off until you switch it on, with `G` or in its panel (right-click the picture, then **Ghosts**), and nothing leaves your computer unless you save a file.
- **Cut files.** A cut is a short list of instructions for one film: which parts to skip, what order to play them in, and notes that appear at set moments. It contains none of the film itself, so you can share it safely and others can play it on their own copy. Press `X` to mark the start and then the end of a skip.
- **Living subtitles** (`Shift+V`). The captions follow the sound. A whispered line is drawn smaller and a shouted one larger. A sound caption such as `[door slams]` appears on the side the sound comes from. When the subtitle track names its speakers, each one gets one of six colours. It works with text subtitle tracks. Tracks that place their own lines, such as signs and karaoke, and picture-based subtitles are shown as usual. It is off until you switch it on, with `Shift+V` or under **Subtitles** in the right-click menu.
- **Room weather** (`B`). Fills the black bars around the picture with a soft, faded continuation of its colours. A brightness setting keeps the bars from competing with the film. It is off until you switch it on.
- **The Oracle** (`Shift+O`). Looks a few minutes ahead in the film for stretches of rapid flashing, such as strobe lights, and lays a soft grey veil over the picture while they play. On a full black-and-white test strobe the veil removed about 91% of the brightness swing. The veil is drawn in the main window only, not in the mini player. It is a comfort feature, not a medical safeguard: it follows a simplified form of the broadcast guidance on flashing, does not treat red flashes separately, and can miss things. It is off until you switch it on, with `Shift+O` or in the right-click menu. While it is on it also reads the end of the film once and, when the credits start, says for a few seconds that a scene may follow them, with a button that goes there. It reads the picture only and knows only the classic kind of credits, light text on a black frame, so it can miss a scene, and it can take a long logo or a dark scene near the end for one.
- **Previously** (`Shift+P`). A recap of the story so far. When you come back to a film you left at least eight hours ago, a note offers one. Say yes and you see a few short moments of the part you already watched, each with a line saying what it means for the story, and then the film continues from where you left off. `Shift+P` asks for a recap at any time, and skips one that is playing. The moments are picked by a language model, SubQ, from the film's text subtitles, so this is one of the two features that need the internet and a key of your own for that service (keys are made at `console.subq.ai`). When you ask for a recap, the subtitle text of the part you have watched is sent to `api.subq.ai`. Nothing else is sent: no file name, no picture, no sound. Nothing is sent before you ask, and the same part is never sent twice. The key is kept in the Windows credential store, not in the player's folder. A film without text subtitles cannot be recapped, and a model can pick badly. It is off until you switch it on, in the Previously panel of the right-click menu, where the key is also entered.
- **Ask the film** (`Shift+A`). A question about the story, answered from the film's own subtitles. Ask "who is the man in the grey coat?" or "where did she hide the letter?" and you get a short answer and the places in the film where it is said. Press a place to go there; one more press brings you back to where you were. Only the part before your position is sent, and the model is told to use nothing else, so an answer should not give away what you have not watched. A switch in the panel has the whole film read when you want that. It uses SubQ and the same key as Previously. When you ask, your question and the subtitle text of that part are sent to `api.subq.ai`. Nothing else is sent: no file name, no picture, no sound, and nothing before you ask. Neither the question nor the answer is saved. It knows only what is said: a film without text subtitles cannot be asked, what is only shown is unknown to it, and a model can answer wrongly. That is why the line quoted beside each place is taken from the subtitles, not from the model. For exact words, the subtitle browser (`Ctrl+F`) is still the tool.

Elastic time, Ghosts, Cut files, Living subtitles, Room weather and The Oracle all work offline. Previously and Ask the film are the exceptions, as described above. Ghosts and Cut files recognise a film by its content, not its file name. When a shared file is opened on a different copy of the film, it is lined up by comparing the audio of the two copies. If the copies don't match, the file is refused.

## What comes from L-MPV

Upstream has a long, detailed feature list in the [L-MPV README](https://github.com/Menely/L-MPV#readme). In short:

- **Playback:** mpv with `vo=gpu-next` on Direct3D 11, hardware decoding, HDR tone mapping, debanding, and WASAPI audio with volume up to 150% and an optional limiter.
- **Subtitles:** a searchable subtitle browser with follow-playback mode, an ASS inspector, fine delay tuning, and correct rendering of styled ASS, karaoke and signs.
- **Tracks:** audio and subtitle menus, one-click export of a track without re-encoding, and loading external tracks.
- **Timeline:** frame previews on hover, chapter segments, and an optional loudness or bitrate heatmap.
- **Tools:** MediaInfo in its own window and in the Explorer right-click menu, a compact stats overlay, PNG screenshots, frame to clipboard, zoom and pan.
- **Customisation:** themes, accent colours, fonts (including your own), three more control styles (Capsule, Modern and Classic), presets saved as JSON files, a context menu editor, and rebindable keys and mouse buttons.
- **Portable:** settings, history, caches and screenshots are kept next to the executable.
- **Languages:** English and Russian.

## Keyboard shortcuts

You can change every shortcut in **Settings → Hotkeys**.

| Action | Key |
| :-- | :-- |
| Play / pause | `Space` or click the video |
| Seek back / forward | `←` / `→` |
| Volume | `↑` / `↓` or mouse wheel |
| Mute | `M` |
| Fullscreen | `F`, `F11` or double-click |
| Open a file | `Ctrl+O` |
| Playlist and Explorer panel | `L` / `P` |
| Next file | `PageDown` |
| Previous file. Once 10% of a film or song has played, it first **starts it again**; press again for the previous file, and again within 3 seconds to keep going back (the share and the switch are in Settings, General, Playback) | `PageUp` |
| Chapters | `C` |
| Subtitle browser | `Ctrl+F` |
| Cycle audio / subtitle track | `A` / `V` |
| Speed down / up / reset | `[` / `]` / `Backspace` |
| **Room weather** in the black bars | `B` |
| Screenshot | `S` |
| Stats overlay / MediaInfo | `I` / `Shift+F10` |
| Settings | `F2` |
| **Elastic time** | `E` |
| **Ghosts on / off** | `G` |
| **Mark a skip (Cut files)** | `X` |
| **Living subtitles** | `Shift+V` |
| **The Oracle** | `Shift+O` |
| **Previously**: recap the story so far, or skip the recap | `Shift+P` |
| **Ask the film**: open or close its panel | `Shift+A` |
| **Mini player** | `H` |
| **Float** | `J` |

## How this fork differs from upstream

- **Name and identity.** The app is called Aura play, its executable is `Aura.exe`, and it uses its own icon and identifier (`io.github.kleenpulse.aura`). Internal names such as storage keys, event names and the Rust crate name are still upstream's, so upstream changes merge cleanly.
- **Pinned native libraries.** `libmpv-2.dll`, `ffmpeg.exe` and `mediainfo.dll` are downloaded from their original publishers and checked against a size and SHA-256 hash fixed in [`scripts/binary-pins.ts`](scripts/binary-pins.ts). Upstream's repackaged dependency bundle is not used. FFmpeg is an LGPL build. libmpv is a GPL build, the one that has the upscaling filter compiled in.
- **No self-updater.** The built-in updater is switched off in [`src-tauri/src/fork_policy.rs`](src-tauri/src/fork_policy.rs). To update, build a new version or install a newer release.
- **AI upscaling, sized for your screen.** Settings → Upscaling downloads the engine, only from this fork's [`inference-v1`](https://github.com/kleenpulse/aura-play/releases/tag/inference-v1) release, and checks each archive against hashes compiled into the executable. The models are not included: put AnimeJaNai `.onnx` files from [mpv-AnimeJaNai](https://github.com/the-database/mpv-AnimeJaNai) (CC BY-NC-SA 4.0) into `models/onnx/`. Films close to your screen's size or larger are made smaller before the model doubles them, so the graphics card does not work on pixels the screen cannot show. On NVIDIA cards the first film of each picture size takes a few minutes to prepare, and plays as usual until then. Song covers and photos are left as they are. The sparkles button in the control bar, or `U`, turns upscaling on and off, and the player remembers your choice the next time it starts. To start without upscaling every time, switch off **Remember between starts** in Settings → Upscaling.
- **One request that sends something out.** Previously and Ask the film send subtitle text to a language model, and Ask the film your question with it, when you ask for a recap or an answer (see above). Both go through one module, and the host it may reach is fixed in [`src-tauri/src/fork_policy.rs`](src-tauri/src/fork_policy.rs), and setting it to `None` there removes the request from a build. Nothing else in the player sends what you watch anywhere.
- **Content Security Policy.** `tauri.conf.json` sets a strict Content Security Policy for the interface.
- **File associations that respect other apps.** Registering file types adds Aura play to the *Open with* list. It never overwrites another program's default.
- **Bun only.** Packages, scripts and tests run on Bun. There is no `package-lock.json`.

## Building from source

There is no packaged release of Aura play yet, so you need to build it yourself. These steps are for Windows 10/11 x64 in PowerShell.

### Requirements

- **Git**
- **Bun 1.4 or newer**
- **Node.js 22.12 or newer.** Vite and `tsc` run on it; npm is not used.
- **Rust** via [rustup](https://rustup.rs/), with the `stable-x86_64-pc-windows-msvc` toolchain
- **Microsoft C++ Build Tools** with the "Desktop development with C++" workload and a Windows SDK
- **Microsoft Edge WebView2 Runtime**

The [Tauri Windows prerequisites](https://v2.tauri.app/start/prerequisites/#windows) page links to all of these.

### 1. Clone and install

```powershell
git clone https://github.com/kleenpulse/aura-play.git
Set-Location aura-play
rustup override set stable-x86_64-pc-windows-msvc
bun install --ignore-scripts
```

### 2. Native libraries

The native libraries are not stored in Git. Fetch them and check them against their pins:

```powershell
bun scripts/fetch-binaries.ts
```

The first run downloads about 200 MB into `.binaries-cache/` and places the three files in `src-tauri/binaries/`. If you already have copies, pass their folder with `--from <dir>`; a copy is used only if it matches its pin. `bun scripts/fetch-binaries.ts --check` checks the files without downloading anything, and it also runs before every build.

### 3. Run in development mode

```powershell
New-Item -ItemType Directory -Force -Path src-tauri/target/debug | Out-Null
Copy-Item -Path "src-tauri/binaries/*" -Destination "src-tauri/target/debug/" -Force
bun run tauri dev
```

The first run compiles the Rust code and takes several minutes. `bun run dev` on its own starts only the web interface, which cannot play video in a normal browser.

### 4. Build a release

```powershell
bun run build:exe
Copy-Item -Path "src-tauri/binaries/*" -Destination "src-tauri/target/release/" -Force
& "./src-tauri/target/release/Aura.exe"
```

Keep the three native libraries next to `Aura.exe`. Settings and data are created in the same folder, so to install the player, copy the executable and the libraries into a folder you can write to. To build an NSIS installer instead, run `bun run build:bundle`; the installer is written to `src-tauri/target/release/bundle/nsis/`.

## Working on the code

The project layout is upstream's. The interface is in `src/` and the Rust backend is in `src-tauri/`. Upstream's architecture notes are in [PROJECT_KNOWLEDGE.md](PROJECT_KNOWLEDGE.md), and the motion system is described in [docs/motion.md](docs/motion.md).

Some rules keep the fork easy to merge with upstream:

- Put new behaviour in new files, and connect it to upstream files with as few lines as possible.
- Leave upstream's internal names alone. Only names the user can see are changed to Aura play. The display name comes from [`src/utils/auraName.ts`](src/utils/auraName.ts), and links to the repository come from [`src/utils/auraLinks.ts`](src/utils/auraLinks.ts).
- Native binaries come only through `scripts/fetch-binaries.ts`. When you merge from upstream, don't bring back the updater, upstream's dependency downloads or links to upstream in the interface.
- Separate surfaces with fills and shades, not borders.

Run the checks before opening a pull request:

```powershell
bun x tsc --noEmit
bun test scripts/
cargo test --manifest-path src-tauri/Cargo.toml --release --locked --lib
```

One Rust test, `live_bitrate::tests::real_ffmpeg_long_gop…`, is known to fail: it needs the `libx264` encoder, which the pinned LGPL FFmpeg does not include.

## Credits

Aura play exists because of **[L-MPV](https://github.com/Menely/L-MPV)** by **[Menely](https://github.com/Menely)**. Most of the code in this repository is L-MPV's: mpv playback, the settings system, subtitles, MediaInfo, the playlist, the hotkey editor, AI upscaling and much more. Aura play is a derived work of L-MPV, released under the same GPL-3.0 licence.

GitHub does not show this repository as a fork, so the link to L-MPV is stated here and kept in the code: the complete L-MPV commit history, with every author's name, is part of this repository's history.

Thank you to:

- **[Menely](https://github.com/Menely)**, the author and maintainer of L-MPV, and every **[L-MPV contributor](https://github.com/Menely/L-MPV/graphs/contributors)**.
- **[mpv](https://mpv.io/)**, the playback engine. The libmpv build comes from [the-database/mpv-winbuild](https://github.com/the-database/mpv-winbuild).
- **[FFmpeg](https://ffmpeg.org/)**, through the [BtbN/FFmpeg-Builds](https://github.com/BtbN/FFmpeg-Builds) builds.
- **[MediaInfo](https://mediaarea.net/en/MediaInfo)** by MediaArea.
- **[mpv-AnimeJaNai](https://github.com/the-database/mpv-AnimeJaNai)** by the-database, for the upscaling filter and models that L-MPV integrates.
- **[Tauri](https://tauri.app/)**, **[dnd-kit](https://dndkit.com/)**, **[Motion](https://motion.dev/)**, **[Radix UI](https://www.radix-ui.com/)** and **[Lucide](https://lucide.dev/)**.
- **[LANKETT](https://github.com/LANKETT)**, who designed L-MPV's original visual identity.

## Licence

Aura play is free software under the **GNU General Public License v3.0**, the same licence as L-MPV. See [LICENSE](./LICENSE).

The native libraries are released under their own licences: libmpv under GPL-3.0-or-later, FFmpeg under LGPL-3.0-or-later, and MediaInfo under its BSD-style licence. If you distribute a build, you must include their licence texts and provide the source code under the GPL.
