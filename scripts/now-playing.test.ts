// Now Playing's pure parts: song names read from file names, the shape as
// bars, the queue's next songs, steady art colours, and both languages.
import { describe, expect, mock, test } from "bun:test";

mock.module("@tauri-apps/api/core", () => ({ invoke: async () => undefined }));
mock.module("../src/i18n", () => ({ getEffectiveLocale: () => "en" }));

const { cleanSongFileName, songName } = await import("../src/utils/songName");
const { shapeBars } = await import("../src/utils/songAnalysis");
const { upNext } = await import("../src/utils/upNext");
const { artHues } = await import("../src/components/player/nowplaying/SongArt");
const { NOW_PLAYING_TEXT } = await import("../src/utils/nowPlayingText");
const { bandsIn } = await import("../src/utils/letterbox");

describe("song names", () => {
  test("downloaders' leftovers are cleaned away", () => {
    expect(cleanSongFileName("Some Game - OST - Main Theme [HQ](MP3_320K)")).toBe("Some Game - OST - Main Theme");
    expect(cleanSongFileName("Quiet_Rain_Lofi_Beats(256k)")).toBe("Quiet Rain Lofi Beats");
    expect(cleanSongFileName("Night Drive (Official Audio)")).toBe("Night Drive");
  });

  test("underscores that stood for separators and colons read as such", () => {
    expect(cleanSongFileName("Summer_Mix_2026___First_Artist___Second_Artist(128kbps)")).toBe(
      "Summer Mix 2026 · First Artist · Second Artist",
    );
    expect(cleanSongFileName("Some Game_ Mobile - Season 8_ Anniversary Theme")).toBe("Some Game: Mobile - Season 8: Anniversary Theme");
    expect(cleanSongFileName("A Journey - Soundtrack _ Loading Screen")).toBe("A Journey - Soundtrack · Loading Screen");
  });

  test("tags win; otherwise the artist comes before the first dash", () => {
    expect(songName("D:\\Music\\x.mp3", { title: "Tagged", artist: "Someone" })).toEqual({ title: "Tagged", artist: "Someone" });
    // A tag with a dropped emoji leaves a gap; the letters stay as they are.
    expect(songName("D:\\Music\\x.mp3", { title: " Boss  Theme | Full OST ", artist: "Bass" }).title).toBe("Boss Theme | Full OST");
    expect(songName("D:\\Music\\The Band - A Song (MP3_160K).mp3")).toEqual({ artist: "The Band", title: "A Song" });
    expect(songName("D:\\Music\\Just a title.flac", { title: "", artist: "" })).toEqual({ title: "Just a title", artist: "" });
    expect(songName("D:\\Music\\Untagged - Name.mp3", { title: "", artist: "Tag Artist" })).toEqual({
      title: "Untagged - Name",
      artist: "Tag Artist",
    });
  });

  test("a name that is nothing but leftovers keeps its file name", () => {
    expect(cleanSongFileName("(320k)")).toBe("(320k)");
  });
});

describe("the song's shape", () => {
  test("each bar takes the loudest step it covers", () => {
    expect(shapeBars(Uint8Array.from([0, 255, 51, 102]), 2)).toEqual([1, 0.4]);
    expect(shapeBars(Uint8Array.from([255]), 3)).toEqual([1, 1, 1]);
    expect(shapeBars(new Uint8Array(0), 2)).toEqual([0, 0]);
    expect(shapeBars(Uint8Array.from([1, 2]), 0)).toEqual([]);
  });
});

describe("up next", () => {
  const item = (index: number, current = false) => ({ index, filename: `D:\\Music\\${index}.mp3`, title: `${index}.mp3`, current });

  test("the songs after the playing one, at most the count asked", () => {
    const queue = [item(0), item(1, true), item(2), item(3), item(4), item(5)];
    expect(upNext(queue, 3).map((entry) => entry.index)).toEqual([2, 3, 4]);
    expect(upNext([item(0), item(1, true)], 3)).toEqual([]);
    expect(upNext([item(0), item(1)], 3)).toEqual([]);
  });
});

describe("art and wording", () => {
  test("a song without a cover is always drawn in the same two colours", () => {
    expect(artHues("A Song")).toEqual(artHues("A Song"));
    expect(artHues("A Song")).not.toEqual(artHues("Another Song"));
    for (const hue of artHues("Anything")) expect(hue >= 0 && hue < 360).toBe(true);
  });

  test("English and Russian carry the same wording keys", () => {
    expect(Object.keys(NOW_PLAYING_TEXT.ru).sort()).toEqual(Object.keys(NOW_PLAYING_TEXT.en).sort());
    expect(NOW_PLAYING_TEXT.ru.playThis("x")).toContain("x");
  });
});

describe("letterboxed covers", () => {
  const grid = (size: number, dark: (x: number, y: number) => boolean) => {
    const data = new Uint8ClampedArray(size * size * 4);
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) data.set(dark(x, y) ? [4, 4, 4, 255] : [200, 120, 40, 255], (y * size + x) * 4);
    return data;
  };

  test("matching black bands above and below are found", () => {
    // A 16:9 picture in a square: 25 of 100 rows dark at each end.
    expect(bandsIn(grid(100, (_x, y) => y < 25 || y >= 75), 100)).toEqual({ top: 25, bottom: 25, left: 0, right: 0 });
    expect(bandsIn(grid(100, (x) => x < 20 || x >= 80), 100)).toEqual({ top: 0, bottom: 0, left: 20, right: 20 });
  });

  test("a picture with its own dark edge, or none, is left whole", () => {
    expect(bandsIn(grid(100, (_x, y) => y < 25), 100)).toBeNull();
    expect(bandsIn(grid(100, () => false), 100)).toBeNull();
    expect(bandsIn(grid(100, () => true), 100)).toBeNull();
    expect(bandsIn(grid(100, (_x, y) => y < 2 || y >= 98), 100)).toBeNull();
  });
});

// ─── The song's map and the visualizers that read it ───────

const { parseAnalysis, sampleMap, peakAhead, onsetAt, onsetsOf } = await import("../src/utils/songAnalysis");
const { createPlayClock } = await import("../src/utils/playClock");
const { groupLevels, autoGain, easeBar, newGain, REST, GROUPS } = await import("../src/components/player/nowplaying/visualizers/island");
const { VISUALIZERS, visualizersFor, DEFAULT_CHOICE } = await import("../src/components/player/nowplaying/visualizers");
const await_ripples = await import("../src/components/player/nowplaying/visualizers/ripples");
const { skylineOf } = await import("../src/components/player/nowplaying/visualizers/spectrogram");

/** The bytes `song_analysis` answers with: a 16-byte header, the shape, then the map. */
function packed(fps: number, bands: number, frames: number[][], shape: number[]): ArrayBuffer {
  const bytes = new Uint8Array(16 + shape.length + frames.length * bands);
  const view = new DataView(bytes.buffer);
  [fps, bands, frames.length, shape.length].forEach((value, index) => view.setUint32(index * 4, value, true));
  bytes.set(shape, 16);
  frames.forEach((frame, index) => bytes.set(frame, 16 + shape.length + index * bands));
  return bytes.buffer;
}

describe("the song's map", () => {
  const frames = [
    [0, 0],
    [255, 0],
    [255, 255],
    [0, 0],
  ];
  const analysis = parseAnalysis(packed(10, 2, frames, [1, 2, 3]))!;

  test("the answer is read by its own header", () => {
    expect(Array.from(analysis.shape)).toEqual([1, 2, 3]);
    expect(analysis.map).toMatchObject({ fps: 10, bands: 2, frames: 4 });
    expect(parseAnalysis(new ArrayBuffer(8))).toBeNull();
    // A header that promises more than the bytes hold is refused.
    expect(parseAnalysis(packed(10, 2, frames, [1, 2, 3]).slice(0, 20))).toBeNull();
  });

  test("the map is read between frames, and is silent outside the song", () => {
    const out = new Float32Array(2);
    expect(Array.from(sampleMap(analysis.map!, 0.05, out))).toEqual([0.5, 0]);
    expect(Array.from(sampleMap(analysis.map!, 0.1, out))).toEqual([1, 0]);
    expect(Array.from(sampleMap(analysis.map!, -1, out))).toEqual([0, 0]);
    expect(Array.from(sampleMap(analysis.map!, 9, out))).toEqual([0, 0]);
  });

  test("looking ahead sees a hit before it arrives", () => {
    const out = new Float32Array(2);
    // At 0.1 s the second band is still silent; 0.12 s ahead it is at full.
    expect(sampleMap(analysis.map!, 0.1, new Float32Array(2))[1]).toBe(0);
    expect(Array.from(peakAhead(analysis.map!, 0.1, 0.12, out))).toEqual([1, 1]);
    expect(Array.from(peakAhead(analysis.map!, 0.3, 0.12, out))).toEqual([0, 0]);
  });

  test("onsets mark where new sound starts, scaled to the song's strong hits", () => {
    const onset = onsetsOf(Uint8Array.from(frames.flat()), 2, 4);
    expect(onset[0]).toBe(0);
    expect(onset[1]).toBe(1);
    expect(onset[2]).toBe(1);
    expect(onset[3]).toBe(0); // a fall is not an onset
    expect(onsetAt(analysis.map!, 0.1)).toBe(1);
    expect(onsetAt(analysis.map!, 5)).toBe(0);
  });
});

describe("the play clock", () => {
  test("runs between reports at the play speed", () => {
    let now = 0;
    const clock = createPlayClock(() => now);
    clock.sync(10, true, 2);
    now = 500;
    expect(clock.now()).toBeCloseTo(11, 5);
  });

  test("a pause holds the time; a seek is taken at once", () => {
    let now = 0;
    const clock = createPlayClock(() => now);
    clock.sync(10, false, 1);
    now = 1000;
    expect(clock.now()).toBe(10);
    clock.sync(10, true, 1);
    clock.sync(60, true, 1);
    expect(clock.now()).toBe(60);
  });

  test("a small difference is eased away, never jumped", () => {
    let now = 0;
    const clock = createPlayClock(() => now);
    clock.sync(10, true, 1);
    now = 100;
    clock.sync(10.2, true, 1); // the clock said 10.1
    expect(clock.now()).toBeCloseTo(10.1, 5);
    now = 1100;
    expect(clock.now()).toBeCloseTo(11.2, 3);
  });
});

describe("the island's levels", () => {
  test("four groups from the map's 32 bands, led by each group's peak", () => {
    const bands = new Float32Array(32);
    bands[2] = 1;
    const levels = groupLevels(bands);
    expect(levels).toHaveLength(GROUPS.length - 1);
    expect(levels[0]).toBeCloseTo(0.65 + 0.35 / 6, 5);
    expect(levels.slice(1)).toEqual([0, 0, 0]);
  });

  test("auto-gain stretches a quiet band across its own range", () => {
    const gain = newGain(1);
    for (let index = 0; index < 50; index++) autoGain(gain, [index % 2 ? 0.3 : 0.1]);
    const [high] = autoGain(gain, [0.3]);
    const [low] = autoGain(gain, [0.1]);
    expect(high).toBeGreaterThan(0.9);
    expect(low).toBeLessThan(0.1);
  });

  test("bars snap up, fall more slowly, and rest above zero", () => {
    expect(easeBar(REST, 1)).toBeGreaterThan(0.85);
    expect(1 - easeBar(1, 0)).toBeLessThan(0.3);
    expect(easeBar(REST, 0)).toBe(REST);
  });
});

describe("the visualizer list", () => {
  test("every visualizer has its own id and names in both languages", () => {
    const ids = VISUALIZERS.map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).not.toContain("off");
    for (const item of VISUALIZERS) expect(item.label.en && item.label.ru).toBeTruthy();
  });

  test("the defaults are the island's bars and the horizon glow", () => {
    expect(DEFAULT_CHOICE).toEqual({ strip: "island", backdrop: "horizon-glow" });
    expect(visualizersFor("strip").map((item) => item.id)).toContain("island");
    expect(visualizersFor("backdrop").map((item) => item.id)).toEqual(["horizon-glow", "silk-ribbon", "waterfall", "aurora", "nebula", "ripples", "starfield"]);
    expect(visualizersFor("strip").slice(0, 3).map((item) => item.id)).toEqual(["island", "horizon", "foresight"]);
  });
});

describe("ripples", () => {
  const { ringFrames, RING_ONSET } = await_ripples;
  const map = (onset: number[]) => ({ fps: 50, bands: 2, frames: onset.length, data: new Uint8Array(onset.length * 2), onset: Float32Array.from(onset) });

  test("a ring starts on the frame its hit peaks, once", () => {
    const song = map([0, 0.2, 0.9, 0.5, 0, 0, 0, 0, 0, 0, 0, 0.6, 0.6, 0.1]);
    expect(ringFrames(song, 0, 13)).toEqual([2, 11]);
    // Already past frame 2: only the later hit.
    expect(ringFrames(song, 2, 13)).toEqual([11]);
  });

  test("hits closer together than the gap make one ring", () => {
    const song = map([0, 0.9, 0, 0.9, 0, 0, 0, 0, 0, 0, 0.9, 0]);
    expect(ringFrames(song, 0, 11)).toEqual([1, 10]);
    // The gap holds across calls, from the last ring made.
    expect(ringFrames(song, 2, 11, 1)).toEqual([10]);
  });

  test("hits weaker than the threshold make no ring", () => {
    expect(ringFrames(map([0, RING_ONSET - 0.01, 0]), 0, 2)).toEqual([]);
  });
});

describe("horizon's skyline", () => {
  test("a song mastered loud still rises and falls across its own range", () => {
    // Two bands; every frame loud (200 to 240 of 255), as a compressed master is.
    const frames = 200;
    const data = new Uint8Array(frames * 2);
    for (let index = 0; index < frames; index++) data.fill(200 + (index % 5) * 10, index * 2, index * 2 + 2);
    const { level } = skylineOf(data, 2, frames);
    expect(Math.min(...level)).toBe(0);
    expect(Math.max(...level)).toBe(1);
  });

  test("tone follows where the sound sits, low to high", () => {
    const data = Uint8Array.from([255, 0, 0, 255]);
    const { tone } = skylineOf(data, 2, 2);
    expect(tone[0]).toBe(0);
    expect(tone[1]).toBe(1);
  });
});
