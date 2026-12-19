import { describe, expect, test } from "bun:test";
import { dimAlpha, dimBars } from "../src/components/player/ambient/roomWeather";
import { DEFAULT_AMBIENT_SETTINGS, normalizeAmbientSettings } from "../src/utils/ambientSettingsUtils";

const layout = (mt: number, mb: number, ml: number, mr: number) => ({
  w: 1920,
  h: 1080,
  mt,
  mb,
  ml,
  mr,
  isHdr: false,
});

describe("one mode", () => {
  test("it is off until someone turns it on", () => {
    expect(DEFAULT_AMBIENT_SETTINGS.mode).toBe("off");
    expect(normalizeAmbientSettings(undefined).mode).toBe("off");
    expect(normalizeAmbientSettings({ mode: "nonsense" }).mode).toBe("off");
  });

  test("a saved plain blur becomes the faded fill and keeps its radius", () => {
    const settings = normalizeAmbientSettings({ mode: "blur", blur_radius: 120 });
    expect(settings.mode).toBe("ambilight");
    expect(settings.blur_radius).toBe(120);
  });
});

describe("the fill level", () => {
  test("settings saved before it existed get the default", () => {
    expect(normalizeAmbientSettings({ mode: "ambilight", brightness: 100 }).fill_level).toBe(
      DEFAULT_AMBIENT_SETTINGS.fill_level,
    );
    expect(DEFAULT_AMBIENT_SETTINGS.fill_level).toBeLessThan(100);
  });

  test("it stays between 10 and 100", () => {
    expect(normalizeAmbientSettings({ fill_level: 0 }).fill_level).toBe(10);
    expect(normalizeAmbientSettings({ fill_level: 400 }).fill_level).toBe(100);
    expect(normalizeAmbientSettings({ fill_level: 45 }).fill_level).toBe(45);
  });

  test("the layer over the bars is as dark as the level asks", () => {
    expect(dimAlpha(100)).toBe(0);
    expect(dimAlpha(60)).toBe(0.4);
    expect(dimAlpha(10)).toBe(0.9);
    expect(dimAlpha(0)).toBe(0.9);
    expect(dimAlpha(Number.NaN)).toBe(0);
  });
});

describe("where the layer goes", () => {
  test("a wide film has a bar above and below", () => {
    expect(dimBars(layout(138, 138, 0, 0))).toEqual([
      { side: "top", left: 0, top: 0, width: 100, height: (138 / 1080) * 100 },
      { side: "bottom", left: 0, top: ((1080 - 138) / 1080) * 100, width: 100, height: (138 / 1080) * 100 },
    ]);
  });

  test("a 4:3 film has a bar on each side", () => {
    expect(dimBars(layout(0, 0, 240, 240))).toEqual([
      { side: "left", left: 0, top: 0, width: 12.5, height: 100 },
      { side: "right", left: 87.5, top: 0, width: 12.5, height: 100 },
    ]);
  });

  test("with bars all round, no part is covered twice", () => {
    const bars = dimBars(layout(108, 108, 192, 192));
    expect(bars.map((bar) => bar.side)).toEqual(["top", "bottom", "left", "right"]);
    const side = bars.find((bar) => bar.side === "left")!;
    expect(side.top).toBe(10);
    expect(side.height).toBe(80);
  });

  test("no bars, no layer", () => {
    expect(dimBars(layout(0, 0, 0, 0))).toEqual([]);
    expect(dimBars(layout(1, 1, 0, 0))).toEqual([]);
    expect(dimBars(null)).toEqual([]);
    expect(dimBars({ ...layout(100, 100, 0, 0), w: 0 })).toEqual([]);
  });
});
