# Performance harness

Drives a debug build of Aura play over the Chrome DevTools Protocol through a set of scenarios, several runs each, and records what each run cost. Compare two builds to see whether a change made things slower, and by how much, without mistaking noise for a result.

It uses only synthetic DOM events and Tauri invokes. It never moves the real mouse, so the machine stays usable while it runs, but a busy machine adds noise, and the comparison accounts for that.

## Run it

The fair way to compare two builds is to interleave them. One run alternates the builds round by round (base, head, head, base, …), restarting Aura each time, and writes both results files and the comparison:

```sh
bun run perf --base <baseline folder>/Aura.exe --exe src-tauri/target/debug/Aura.exe --video <a film> --audio <a song> --label branch --base-label main
```

Why it matters: two sessions of the same build, run one after the other, differed by 12–45% in renderer and GPU CPU across most scenarios. Whatever else the machine was doing had changed between them, and the comparison flagged it as ten "changes". Interleaving puts that drift on both builds alike.

Measuring one build on its own:

```sh
# Build the version to measure, then run it. The harness starts Aura with the debug port open and closes it at the end.
bun run tauri build --debug --no-bundle -- --locked -j 6
bun run perf --exe src-tauri/target/debug/Aura.exe --video <a film> --audio <a song> --label branch

# The same for the baseline build (main), saved elsewhere beforehand with its DLLs.
bun run perf --exe <baseline folder>/Aura.exe --video <a film> --audio <a song> --label main

bun run perf:compare perf-results/main.json perf-results/branch.json   # only for runs made close together
```

Options:

- `--base <exe>` and `--base-label` (default `base`): interleave a baseline build with `--exe`, as above.
- `--runs` (default 5): runs per scenario (per build when interleaving).
- `--duration` (default 4000 ms): the length of each run.
- `--only` (comma separated): run only these scenarios.
- `--list`: list the scenarios.
- `--port` (default 9333): the debug port. Without `--exe`, the harness attaches to an Aura already started with `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=<port>`.
- `--out`: the results file. It defaults to `perf-results/<label>.json`, which git ignores.
- `--warmup` (default 1): rounds run first and not kept, so a cold first pass (caches, shaders, mpv's glass waking) is not read as an outlier.
- `--burn <ms>`: a calibration (see below).

Use the same film, song, window size and display for both builds. The comparison warns when the viewports differ.

The harness changes the interface theme, control-bar style and visualizer settings as the scenarios need them. It puts them back at the end and stops playback. The file it plays gets a history entry and a resume position, as any playback would.

## What each run measures

- Frame pacing from `requestAnimationFrame`:
  - **late frames**: gaps over 1.5 display intervals;
  - **dropped frames**: frames missed inside those gaps;
  - the p95 and worst gap.
  The display interval is measured while idle at the start.
- **Long animation frames**: frames over 50 ms (`PerformanceObserver`, `long-animation-frame`), with their count, total time and blocking time.
- **IPC**: every invoke the page makes, counted by tapping `window.fetch` (Tauri posts each invoke to `ipc.localhost/<command>`). This includes `configure_liquid_glass`, which is what reaches mpv's glass shader: **glass sends** and **glass bytes**.
- **CPU seconds** during the run:
  - WebView2's renderer, GPU and browser processes, from `SystemInfo.getProcessInfo`;
  - Aura.exe itself, which hosts libmpv, from `GetProcessTimes`.

## Scenarios

| name | what happens |
| --- | --- |
| `video-idle` | A film plays under the cinema controls; nothing moves but the clock. |
| `glass-sweep` | A film plays under Liquid Glass. The pointer sweeps along the bar, lighting the glass. |
| `scrub-lens` | The cinema timeline is held and dragged, so the scrub lens follows. |
| `popovers` | The audio-track popover opens out of its button and closes, over and over. |
| `glass-popovers` | The same, under Liquid Glass. |
| `bar-visualizer` | The control-bar spectrum while a film plays. It reads the system's audio output, so with the film muted it measures its quiet path. |
| `now-playing` | A song plays in Now Playing with the default visuals. |
| `now-playing-gl` | Now Playing with the WebGL aurora backdrop. |
| `mini-library` | The mini card plays a film while the library scrolls under it. |

Each scenario checks that the app really is in its scene, for example that mpv's glass is active or that the Now Playing canvas is the expected one. If it is not, the run stops rather than measure the wrong thing. The scenarios run round robin (each one once, then again), so slow drift such as heat or background work spreads over all of them.

## Reading a comparison

A metric is called **better** or **worse** only when every run of one build beats every run of the other. If there is no real difference, that happens by chance with probability `2 / C(n+m, n)`: 0.008 with five runs a side, and 0.029 with four. Fewer than four runs a side can never reach 0.05, and the table says so. Overlapping runs are reported as noise, however far apart their medians are. The test is strict on purpose: a slower build has to be slower every time.

A comparison tests over a hundred metrics at once, so about one may be flagged by chance alone, and the report gives that number. Trust a flag that repeats across related scenarios or survives a second run. For a decision, use `--runs 7`, where one flag has p ≤ 0.001.

To check the harness itself:

- **Same build twice, interleaved** (`--base` and `--exe` pointing at the same exe) should report nothing beyond the noise.
- **`--burn <ms>`** adds a known busy wait to every frame. A run with `--burn 6` against one without should come out worse in renderer CPU and long or late frames. Never use it for real measurements.

The method follows the A/B runs in the Liquid Glass UI kit's `perf/` folder (https://github.com/bilalgursen/liquid-glass, MIT); no code is taken from it.
