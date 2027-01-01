// The two tabs of the Videos page: hidden until the viewer asks for them, with
// folders and single videos together for as long as they are hidden.
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { stubInvoke } from "./tauri-stub";

stubInvoke(async () => ({}));
mock.module("../src/i18n", () => ({ getEffectiveLocale: () => "en" }));

const { setVideoTabsShown, videoTabsShown } = await import("../src/utils/videoTabs");
const { VIDEO_TABS_TEXT } = await import("../src/utils/videoTabsText");
const { LIBRARY_TEXT } = await import("../src/utils/libraryText");
const { SectionHeader, currentTab, offeredTabs } = await import("../src/components/explorer/SectionView");
const { VideoTabsSetting } = await import("../src/components/settings/sections/VideoTabsSetting");

const globals = globalThis as { window?: unknown; localStorage?: unknown };
const had = { window: "window" in globals, localStorage: "localStorage" in globals };
const real = { window: globals.window, localStorage: globals.localStorage };
const stored = new Map<string, string>();
const events: string[] = [];

beforeAll(() => {
  // There is no browser here: the setting is kept in a map and events are written down.
  globals.localStorage = {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
  };
  globals.window = { dispatchEvent: (event: Event) => events.push(event.type) > 0 };
});

afterAll(() => {
  if (had.window) globals.window = real.window;
  else delete globals.window;
  if (had.localStorage) globals.localStorage = real.localStorage;
  else delete globals.localStorage;
});

beforeEach(() => {
  stored.clear();
  events.length = 0;
});

/** The top of a section's page as it is drawn, with this view picked last. */
function header(section: "videos" | "music", picked: "folders" | "all" | "songs"): string {
  const tabs = offeredTabs(section, videoTabsShown());
  return renderToStaticMarkup(createElement(SectionHeader, { section, tabs, tab: currentTab(tabs, picked), onTab: () => {}, onAdd: () => {} }));
}

/** The tabs in it, the one that is on in brackets. */
function drawnTabs(html: string): string[] {
  return [...html.matchAll(/role="tab"[^>]*aria-selected="(true|false)"[^>]*>([^<]*)</g)].map(([, on, name]) => (on === "true" ? `[${name}]` : name));
}

describe("the switch", () => {
  const card = () => renderToStaticMarkup(createElement(VideoTabsSetting, { cardStyle: {} }));

  test("is off until the viewer turns it on", () => {
    expect(videoTabsShown()).toBe(false);
    expect(card()).toContain(VIDEO_TABS_TEXT.en.title);
    expect(card()).not.toContain("checked");
  });

  test("is kept, and the rest of the interface is told each time", () => {
    setVideoTabsShown(true);
    expect(videoTabsShown()).toBe(true);
    expect(card()).toContain("checked");
    setVideoTabsShown(false);
    expect(videoTabsShown()).toBe(false);
    expect(card()).not.toContain("checked");
    expect(events).toEqual(["l-mpv-settings-changed", "l-mpv-settings-changed"]);
  });

  test("names the page and its tabs as the page does, in both languages", () => {
    for (const language of ["en", "ru"] as const) {
      const { title, desc } = VIDEO_TABS_TEXT[language];
      const { tabs, section } = LIBRARY_TEXT[language];
      for (const name of [tabs.folders, tabs.all]) expect(title).toContain(name);
      for (const name of [tabs.all, section.videos]) expect(desc).toContain(name);
    }
  });
});

describe("the Videos page", () => {
  test("has no tabs, and shows folders and single videos together whichever view was picked last", () => {
    expect(header("videos", "folders")).not.toContain("tablist");
    expect(header("videos", "all")).not.toContain("tablist");
    expect(currentTab(offeredTabs("videos", false), "folders")).toBe("folders");
    expect(currentTab(offeredTabs("videos", false), "all")).toBe("folders");
  });

  test("gets both tabs from the switch, with the view picked last", () => {
    setVideoTabsShown(true);
    expect(drawnTabs(header("videos", "folders"))).toEqual(["[Folders]", "All videos"]);
    expect(drawnTabs(header("videos", "all"))).toEqual(["Folders", "[All videos]"]);
  });
});

describe("the Music page", () => {
  test("keeps its own tabs either way", () => {
    for (const shown of [false, true]) {
      setVideoTabsShown(shown);
      expect(drawnTabs(header("music", "songs"))).toEqual(["[Songs]", "Folders"]);
      expect(drawnTabs(header("music", "folders"))).toEqual(["Songs", "[Folders]"]);
    }
  });
});
