import { describe, expect, test } from "bun:test";
import { glassBarFill } from "../src/theme/liquidGlass/barFill";

/** A flat layer `fill` laid over a grey scene of the given brightness. */
function over(fill: string, scene: number): number[] {
  const [r, g, b, a] = fill.match(/[\d.]+/g)!.map(Number);
  return [r, g, b].map((channel) => scene * (1 - a) + (channel / 255) * a);
}

/** floating_glass.glsl's tinted path for a dark, flat scene, without rim light. */
function shader(tint: { r: number; g: number; b: number; a: number }, scene: number): number[] {
  return [tint.r, tint.g, tint.b].map((channel) => {
    const target = Math.min(1, Math.max(0, channel * 1.62 + 0.16));
    const filtered = scene * (1 + (target - 1) * 0.56 * tint.a);
    return filtered + (channel - filtered) * 0.13 * tint.a;
  });
}

describe("glass bar fill", () => {
  test("clear glass is black at 50%: nothing but black over a black bar", () => {
    const fill = glassBarFill({ r: 0, g: 0, b: 0, a: 0 });
    expect(fill).toBe("rgba(0, 0, 0, 0.5)");
    expect(over(fill, 0)).toEqual([0, 0, 0]);
    expect(over(fill, 0.6)).toEqual([0.3, 0.3, 0.3]);
  });

  test("no tint ever puts white into the fill", () => {
    for (const tint of [
      { r: 0.03, g: 0.03, b: 0.045, a: 0.68 },
      { r: 0.2, g: 0.25, b: 0.4, a: 0.5 },
      { r: 0.3, g: 0.3, b: 0.3, a: 0.42 },
    ]) {
      const lit = over(glassBarFill(tint), 0);
      for (const channel of lit) expect(channel).toBeLessThan(0.04);
    }
  });

  test("over a black bar a tinted fill is what the shader draws there", () => {
    const tint = { r: 0.2, g: 0.25, b: 0.4, a: 0.5 };
    const want = shader(tint, 0);
    over(glassBarFill(tint), 0).forEach((channel, index) => {
      expect(Math.abs(channel - want[index])).toBeLessThan(0.004);
    });
  });

  test("over a neutral tint it darkens a lit bar as far as the shader does", () => {
    const tint = { r: 0.03, g: 0.03, b: 0.045, a: 0.68 };
    const want = shader(tint, 0.5);
    over(glassBarFill(tint), 0.5).forEach((channel, index) => {
      expect(Math.abs(channel - want[index])).toBeLessThan(0.02);
    });
  });
});
