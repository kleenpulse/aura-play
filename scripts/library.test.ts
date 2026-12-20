// The Explorer's pure helpers: paths as steps, formatting, batching, and the
// two interface languages carrying the same wording keys.
import { describe, expect, mock, test } from "bun:test";
import { stubInvoke } from "./tauri-stub";

stubInvoke(async () => ({}));
mock.module("../src/i18n", () => ({ getEffectiveLocale: () => "en" }));

const { baseName, bytes, folderLabels, clock, createBatcher, isAudioPath, isResumable, mergeEntries, parentOf, pathKey, rootOf, stem, stepsBelow, tileKey } = await import(
  "../src/utils/library"
);
const { LIBRARY_TEXT } = await import("../src/utils/libraryText");
const { isAbove, parseRoute, routeKey } = await import("../src/hooks/useExplorer");

const folder = (path: string) => ({ path, name: baseName(path), missing: false });
const entry = (name: string, kind: "directory" | "video" = "video") => ({ name, path: `D:\\Films\\${name}`, kind, size: 0, modified: 0 });

describe("library folders", () => {
  test("the path below a library folder becomes steps; the drive never shows", () => {
    expect(stepsBelow("D:\\Films", "D:\\Films\\Shows\\A good day")).toEqual([
      { name: "Shows", path: "D:\\Films\\Shows" },
      { name: "A good day", path: "D:\\Films\\Shows\\A good day" },
    ]);
    expect(stepsBelow("d:\\films\\", "D:\\Films\\Shows")).toEqual([{ name: "Shows", path: "d:\\films\\Shows" }]);
    expect(stepsBelow("\\\\nas\\media", "\\\\nas\\media\\Films")).toEqual([{ name: "Films", path: "\\\\nas\\media\\Films" }]);
  });

  test("the folder itself, or a path outside it, gives no steps", () => {
    expect(stepsBelow("D:\\Films", "D:\\Films")).toEqual([]);
    expect(stepsBelow("D:\\Films", "D:\\Filmstrip\\x")).toEqual([]);
    expect(stepsBelow("D:\\Films", "E:\\Films\\x")).toEqual([]);
  });

  test("a path belongs to the deepest library folder holding it", () => {
    const folders = [folder("D:\\Media"), folder("D:\\Media\\Anime"), folder("E:\\Music")];
    expect(rootOf(folders, "D:\\Media\\Anime\\Show")?.path).toBe("D:\\Media\\Anime");
    expect(rootOf(folders, "d:/media/films")?.path).toBe("D:\\Media");
    expect(rootOf(folders, "D:\\Mediathek")).toBeNull();
  });

  test("several folders read as one: folders first, numbers in counting order, no repeats", () => {
    const merged = mergeEntries([
      [entry("ep 10.mkv"), entry("Show", "directory")],
      [entry("ep 2.mkv"), entry("EP 10.MKV")],
    ]);
    expect(merged.map((item) => item.name)).toEqual(["Show", "ep 2.mkv", "ep 10.mkv"]);
  });

  test("two folders with one name are told apart by drive, then by parent", () => {
    const labels = folderLabels([folder("C:\\Users\\me\\Videos"), folder("D:\\Users\\me\\Videos"), folder("D:\\Music")]);
    expect([...labels.values()]).toEqual(["Videos (C:)", "Videos (D:)", "Music"]);
    const same = folderLabels([folder("D:\\Films\\Anime"), folder("D:\\Shows\\Anime")]);
    expect([...same.values()]).toEqual(["Anime (Films)", "Anime (Shows)"]);
  });

  test("routes survive the trip through the history as text", () => {
    for (const route of [
      { kind: "home" } as const,
      { kind: "section", section: "music" } as const,
      { kind: "folder", section: "videos", path: "D:\\Films|odd\\Show" } as const,
    ]) {
      expect(parseRoute(routeKey(route))).toEqual(route);
    }
    expect(parseRoute("aura:section:drives")).toEqual({ kind: "home" });
  });

  test("going up is to the section's page or to a folder the place sits inside", () => {
    const videos = { kind: "section", section: "videos" } as const;
    const music = { kind: "section", section: "music" } as const;
    const show = { kind: "folder", section: "videos", path: "D:\\Films\\Show" } as const;
    const season = { kind: "folder", section: "videos", path: "D:\\Films\\Show\\Season 1" } as const;
    expect(isAbove(videos, show)).toBe(true);
    expect(isAbove(videos, season)).toBe(true);
    expect(isAbove(show, season)).toBe(true);
    // Windows paths are told apart without regard to case or slash.
    expect(isAbove({ kind: "folder", section: "videos", path: "d:/films/show/" }, season)).toBe(true);

    // Down, sideways, the same place, another section, and Home are not up.
    expect(isAbove(season, show)).toBe(false);
    expect(isAbove(show, show)).toBe(false);
    expect(isAbove({ kind: "folder", section: "videos", path: "D:\\Films\\Sho" }, show)).toBe(false);
    expect(isAbove({ kind: "folder", section: "videos", path: "D:\\Films\\Other" }, season)).toBe(false);
    expect(isAbove(music, show)).toBe(false);
    expect(isAbove({ kind: "home" }, show)).toBe(false);
    expect(isAbove(videos, { kind: "home" })).toBe(false);
    expect(isAbove(videos, music)).toBe(false);
    expect(isAbove(videos, videos)).toBe(false);
  });
});

describe("paths", () => {

  test("names, stems and parents", () => {
    expect(baseName("D:\\Films\\ep 21.mkv")).toBe("ep 21.mkv");
    expect(baseName("D:\\Films\\")).toBe("Films");
    expect(stem("D:\\Films\\AX a good day ep 21 eng.mp4")).toBe("AX a good day ep 21 eng");
    expect(stem(".hidden")).toBe(".hidden");
    expect(parentOf("D:\\Films\\ep.mkv")).toBe("D:\\Films");
    expect(parentOf("D:\\ep.mkv")).toBe("D:\\");
  });

  test("Windows paths compare without case or trailing slash", () => {
    expect(pathKey("D:\\Films\\")).toBe(pathKey("d:/films"));
    expect(pathKey("\\\\?\\D:\\Films")).toBe(pathKey("D:\\Films"));
    expect(pathKey("/home/Films")).not.toBe(pathKey("/home/films"));
  });

  test("songs are told from films by extension", () => {
    expect(isAudioPath("x.FLAC")).toBe(true);
    expect(isAudioPath("x.mka")).toBe(true);
    expect(isAudioPath("x.mkv")).toBe(false);
  });
});

describe("formatting", () => {
  test("clock", () => {
    expect(clock(526)).toBe("8:46");
    expect(clock(1174.9)).toBe("19:34");
    expect(clock(3723)).toBe("1:02:03");
    expect(clock(Number.NaN)).toBe("");
  });

  test("bytes", () => {
    expect(bytes(0)).toBe("");
    expect(bytes(512)).toBe("512 B");
    expect(bytes(1536)).toBe("1.5 KB");
    expect(bytes(734 * 1024 * 1024)).toBe("734 MB");
  });

  test("a recent file is worth resuming only between its first and last seconds", () => {
    const item = { path: "a.mkv", position: 526, duration: 1174, completed: false, watchedAt: 0 };
    expect(isResumable(item)).toBe(true);
    expect(isResumable({ ...item, position: 4 })).toBe(false);
    expect(isResumable({ ...item, position: 1170 })).toBe(false);
    expect(isResumable({ ...item, completed: true })).toBe(false);
    expect(isResumable({ ...item, duration: 0 })).toBe(true);
  });

  test("tile keys round the moment, so a resume a fraction later reuses the picture", () => {
    expect(tileKey({ path: "a", seconds: 526.2 })).toBe(tileKey({ path: "a", seconds: 525.8 }));
    expect(tileKey({ path: "a" })).not.toBe(tileKey({ path: "a", square: true }));
  });
});

describe("batcher", () => {
  test("keys asked together travel in one call and are cached", async () => {
    const calls: string[][] = [];
    const batcher = createBatcher<number>(async (keys) => {
      calls.push(keys);
      return new Map(keys.filter((key) => key !== "missing").map((key) => [key, key.length] as const));
    }, 2, 5);
    const results = await Promise.all(["a", "bb", "ccc", "missing"].map((key) => batcher.get(key)));
    expect(results).toEqual([1, 2, 3, undefined]);
    expect(calls).toEqual([["a", "bb"], ["ccc", "missing"]]);
    expect(await batcher.get("bb")).toBe(2);
    expect(batcher.peek("ccc")).toBe(3);
    expect(calls.length).toBe(2);
    batcher.forget("bb");
    expect(batcher.peek("bb")).toBeUndefined();
  });

  test("a failed call answers undefined and does not cache", async () => {
    let fail = true;
    const batcher = createBatcher<number>(async (keys) => {
      if (fail) throw new Error("offline");
      return new Map(keys.map((key) => [key, 1] as const));
    }, 10, 1);
    expect(await batcher.get("a")).toBeUndefined();
    fail = false;
    expect(await batcher.get("a")).toBe(1);
  });
});

describe("wording", () => {
  test("English and Russian carry the same keys", () => {
    const keys = (value: object) => Object.keys(value).sort();
    expect(keys(LIBRARY_TEXT.ru)).toEqual(keys(LIBRARY_TEXT.en));
    for (const nested of ["section", "tabs", "addFolderTo", "askTitle", "nothingHere"] as const) {
      expect(keys(LIBRARY_TEXT.ru[nested])).toEqual(keys(LIBRARY_TEXT.en[nested]));
    }
  });

  test("Russian counts use three forms", () => {
    expect(LIBRARY_TEXT.ru.songs(1)).toBe("1 трек");
    expect(LIBRARY_TEXT.ru.songs(3)).toBe("3 трека");
    expect(LIBRARY_TEXT.ru.songs(11)).toBe("11 треков");
    expect(LIBRARY_TEXT.ru.folders(22)).toBe("22 папки");
    expect(LIBRARY_TEXT.en.videos(1)).toBe("1 video");
  });
});
