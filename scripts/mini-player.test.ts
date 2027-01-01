// The mini player's geometry: where the card sits, where mpv draws the
// picture, and the hole cut in the library so the picture shows through.
import { describe, expect, mock, test } from "bun:test";
import { stubInvoke } from "./tauri-stub";

stubInvoke(async () => undefined);
mock.module("../src/i18n", () => ({ getEffectiveLocale: () => "en" }));

const { CARD_WIDTH, INSET, cardBox, holePath, keepInside, nearestCorner, pictureHeight, registerLibrary, setLibraryHole, videoMargins } = await import("../src/utils/miniPlayer");
const { MINI_PLAYER_TEXT } = await import("../src/utils/miniPlayerText");

const viewport = { width: 1280, height: 720, top: 40 };

describe("the card", () => {
  test("the picture keeps the film's shape, between a wide letterbox and a square", () => {
    expect(pictureHeight(16 / 9)).toBe(191);
    expect(pictureHeight(4 / 3)).toBe(255);
    expect(pictureHeight(3)).toBe(Math.round(CARD_WIDTH / 2.4));
    expect(pictureHeight(9 / 16)).toBe(CARD_WIDTH);
    expect(pictureHeight(Number.NaN)).toBe(191);
  });

  test("each corner is inset from the window and stays under the title bar", () => {
    const size = { width: 340, height: 249 };
    expect(cardBox("bottom-right", viewport, size)).toEqual({ x: 1280 - INSET - 340, y: 720 - INSET - 249, width: 340, height: 249 });
    expect(cardBox("top-left", viewport, size)).toEqual({ x: INSET, y: 40 + INSET, width: 340, height: 249 });
  });

  test("a window smaller than the card shrinks the card instead of losing it", () => {
    const box = cardBox("bottom-left", { width: 300, height: 200, top: 40 }, { width: 340, height: 249 });
    expect(box.width).toBe(300 - INSET * 2);
    expect(box.y).toBeGreaterThanOrEqual(40);
    expect(box.y + box.height).toBeLessThanOrEqual(200);
  });

  test("let go, it slides to the corner nearest its centre", () => {
    expect(nearestCorner(100, 100, viewport)).toBe("top-left");
    expect(nearestCorner(1000, 650, viewport)).toBe("bottom-right");
    expect(nearestCorner(700, 300, viewport)).toBe("top-right");
  });

  test("dragged past an edge, it is pulled back inside", () => {
    expect(keepInside({ x: -50, y: 0, width: 340, height: 249 }, viewport)).toEqual({ x: 0, y: 40, width: 340, height: 249 });
    expect(keepInside({ x: 1200, y: 700, width: 340, height: 249 }, viewport)).toEqual({ x: 940, y: 471, width: 340, height: 249 });
  });
});

describe("the picture", () => {
  test("mpv's margins cut the window down to the picture window", () => {
    const margins = videoMargins({ x: 924, y: 471, width: 340, height: 191 }, viewport);
    expect(margins.left).toBeCloseTo(924 / 1280);
    expect(margins.right).toBeCloseTo(16 / 1280);
    expect(margins.top).toBeCloseTo(471 / 720);
    expect(margins.bottom).toBeCloseTo(58 / 720);
  });

  test("margins never leave the window, and an empty window cuts nothing", () => {
    const margins = videoMargins({ x: -20, y: 900, width: 340, height: 191 }, viewport);
    for (const side of Object.values(margins)) {
      expect(side).toBeGreaterThanOrEqual(0);
      expect(side).toBeLessThanOrEqual(1);
    }
    expect(videoMargins({ x: 1, y: 1, width: 1, height: 1 }, { width: 0, height: 0 })).toEqual({ left: 0, top: 0, right: 0, bottom: 0 });
  });

  test("the hole is the whole window with the picture window cut out, rounded on top", () => {
    const path = holePath({ x: 10, y: 20, width: 100, height: 50 }, { width: 200, height: 100 }, 8);
    expect(path).toBe("M0 0H200V100H0ZM10 28A8 8 0 0 1 18 20H102A8 8 0 0 1 110 28V70H10Z");
    expect(holePath({ x: 0, y: 0, width: 10, height: 6 }, { width: 20, height: 20 }, 16)).toContain("A3 3");
  });
});

// Without a layer of its own the WebView joins the library's pieces after a
// hover animation and keeps pixels painted without the hole: the film vanished.
test("while there is a hole, the library is a layer of its own", () => {
  const style = { clipPath: "", willChange: "" };
  const before = globalThis.window;
  globalThis.window = { innerWidth: 1280, innerHeight: 720 } as never;
  try {
    registerLibrary({ style } as never);
    setLibraryHole({ x: 924, y: 455, width: 340, height: 191 });
    expect(style.clipPath).toStartWith("path(evenodd");
    expect(style.willChange).toBe("opacity");

    setLibraryHole(null);
    expect(style).toEqual({ clipPath: "", willChange: "" });
  } finally {
    registerLibrary(null);
    globalThis.window = before;
  }
});

test("English and Russian carry the same wording keys", () => {
  expect(Object.keys(MINI_PLAYER_TEXT.ru).sort()).toEqual(Object.keys(MINI_PLAYER_TEXT.en).sort());
});
