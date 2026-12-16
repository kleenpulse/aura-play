// The pointer's light for mpv's glass shader (src/theme/liquidGlass/glassLight.ts)
// and the shader and Lua plumbing that carry it.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LIGHT_REACH_PX, lightNear, type GlassBox } from "../src/theme/liquidGlass/glassLight";

const W = 1280;
const H = 720;
// A control bar along the bottom: 16 px in, 56 px tall, 12 px up.
const bar: GlassBox = { x: 16 / W, y: (H - 68) / H, w: (W - 32) / W, h: 56 / H, a: 1 };

describe("lightNear", () => {
  test("over the glass, the light goes out with the pointer's place, presence and press", () => {
    const light = lightNear({ x: 640, y: 680, a: 1, p: 0.5 }, [bar], W, H);
    expect(light).toEqual({ x: 0.5, y: Math.round((680 / H) * 1e5) / 1e5, a: 1, p: 0.5 });
  });

  test("far from every surface, or with the pointer away, there is no light, so nothing is sent", () => {
    expect(lightNear({ x: 640, y: 120, a: 1, p: 0 }, [bar], W, H)).toBeNull();
    expect(lightNear({ x: 640, y: 680, a: 0, p: 0 }, [bar], W, H)).toBeNull();
    expect(lightNear({ x: 640, y: 680, a: 0.004, p: 1 }, [bar], W, H)).toBeNull();
  });

  test("reaches LIGHT_REACH_PX from a surface's edge, no further", () => {
    const top = H - 68;
    expect(lightNear({ x: 640, y: top - LIGHT_REACH_PX + 1, a: 1, p: 0 }, [bar], W, H)).not.toBeNull();
    expect(lightNear({ x: 640, y: top - LIGHT_REACH_PX - 1, a: 1, p: 0 }, [bar], W, H)).toBeNull();
  });

  test("hidden surfaces do not count", () => {
    expect(lightNear({ x: 640, y: 680, a: 1, p: 0 }, [{ ...bar, a: 0 }], W, H)).toBeNull();
  });

  test("rounds, so a sub-pixel move or a tiny fade step sends nothing new", () => {
    const one = lightNear({ x: 640.001, y: 680, a: 0.9991, p: 0.3004 }, [bar], W, H);
    const two = lightNear({ x: 640.002, y: 680, a: 0.9994, p: 0.3001 }, [bar], W, H);
    expect(JSON.stringify(one)).toBe(JSON.stringify(two));
  });
});

describe("plumbing", () => {
  const dir = join(import.meta.dir, "../src-tauri/src/liquid_glass");
  const shader = readFileSync(join(dir, "floating_glass.glsl"), "utf8");
  const lua = readFileSync(join(dir, "glass.lua"), "utf8");

  test("the shader declares every light param the Lua script sets, as dynamic uniforms", () => {
    for (const name of ["mzg_lx", "mzg_ly", "mzg_la", "mzg_lp"]) {
      expect(shader).toContain(`//!PARAM ${name}\n//!TYPE DYNAMIC float`);
      expect(lua).toContain(`${name}=`);
    }
  });

  test("with no light the script still sets the params, so an old pointer never lingers", () => {
    expect(lua).toContain('"mzg_lx=0.00000,mzg_ly=0.00000,mzg_la=0.00,mzg_lp=0.00"');
  });

  test("the shader keeps ModernGlass's notice and credits the kit", () => {
    expect(shader.startsWith("// Adapted from Demetter/ModernGlass")).toBe(true);
    expect(shader).toContain("Liquid Glass UI by Bilal");
  });
});
