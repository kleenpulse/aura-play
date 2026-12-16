// Popovers growing out of their button (src/components/motion/surfaceGrow.ts)
// and the poses and transitions that run the grow (auraSurfaceMotion.ts).
import { describe, expect, test } from "bun:test";
import { planGrow, type Box, type SurfaceGrow } from "../src/components/motion/surfaceGrow";
import { auraGrowPose, auraGrowTransition, auraMayGrow } from "../src/components/motion/auraSurfaceMotion";
import { SPRINGS } from "../src/components/motion/springs";

/** Where a box point lands at scales sx, sy about the plan's origin, for a box laid out at `layout`. */
function scaled(plan: SurfaceGrow, surface: Box, layout: { left: number; top: number }, zoom = 1): Box {
  const ax = layout.left + plan.originX * zoom;
  const ay = layout.top + plan.originY * zoom;
  return {
    left: ax + plan.sx * (surface.left - ax),
    top: ay + plan.sy * (surface.top - ay),
    width: surface.width * plan.sx,
    height: surface.height * plan.sy,
  };
}

const button: Box = { left: 40, top: 600, width: 36, height: 36 };
const above: Box = { left: 24, top: 180, width: 320, height: 404 };

describe("planGrow", () => {
  test("a popover above its button starts exactly on the button and opens upward", () => {
    const plan = planGrow(button, above, above)!;
    expect(plan.axis).toBe("y");
    const start = scaled(plan, above, above);
    for (const key of ["left", "top", "width", "height"] as const) expect(start[key]).toBeCloseTo(button[key], 6);
  });

  test("an anchoring transform and UI zoom are taken out of the origin", () => {
    // Laid out 160 px further right, pulled back by translateX(-50%); the page is zoomed 1.25.
    const layout = { left: above.left + 160, top: above.top };
    const plan = planGrow(button, above, layout, 1.25)!;
    const start = scaled(plan, above, layout, 1.25);
    expect(start.left).toBeCloseTo(button.left, 6);
    expect(start.top).toBeCloseTo(button.top, 6);
  });

  test("a menu level with its button opens sideways; one above it opens upward, even when set off to the side", () => {
    const beside: Box = { left: 90, top: 520, width: 220, height: 160 };
    expect(planGrow(button, beside, beside)!.axis).toBe("x");
    const aboveRight: Box = { left: 156, top: 500, width: 320, height: 88 };
    expect(planGrow(button, aboveRight, aboveRight)!.axis).toBe("y");
  });

  test("a press far away, or inside the surface, did not open it", () => {
    // The audio button sits about 80 px left of its menu and 40 px below it: near enough.
    expect(planGrow({ left: 0, top: 640, width: 49, height: 24 }, { ...above, left: 127 }, { ...above, left: 127 })).not.toBeNull();
    const far: Box = { left: 900, top: 40, width: 36, height: 36 };
    expect(planGrow(far, above, above)).toBeNull();
    const inside: Box = { left: 100, top: 300, width: 36, height: 36 };
    expect(planGrow(inside, above, above)).toBeNull();
    expect(planGrow(button, { ...above, width: 0 }, above)).toBeNull();
  });

  test("a button wider than the menu does not stretch it across", () => {
    const wide: Box = { left: 0, top: 600, width: 500, height: 36 };
    const plan = planGrow(wide, above, above)!;
    expect(plan.sx).toBe(1);
    expect(plan.sy).toBeLessThan(1);
  });
});

describe("grow motion", () => {
  const plan: SurfaceGrow = { originX: 30, originY: 440, sx: 0.11, sy: 0.09, axis: "y" };

  test("only popovers grow, never under Liquid Glass or with motion off", () => {
    expect(auraMayGrow("popover", true)).toBe(true);
    expect(auraMayGrow("popover", true, true)).toBe(false);
    expect(auraMayGrow("popover", false)).toBe(false);
    expect(auraMayGrow("dialog", true)).toBe(false);
  });

  test("starts on the button with its content hidden, lands whole, and leaves back toward it", () => {
    expect(auraGrowPose("initial", plan)).toMatchObject({ opacity: 0, "--surface-sx": 0.11, "--surface-sy": 0.09, "--surface-content": 0 });
    expect(auraGrowPose("visible", plan)).toMatchObject({ opacity: 1, "--surface-sx": 1, "--surface-sy": 1, "--surface-content": 1, "--surface-scale": 1 });
    expect(auraGrowPose("exit", plan)).toEqual(auraGrowPose("initial", plan));
  });

  test("the way it opens runs on the stiff spring, across it on the looser one", () => {
    const enter = auraGrowTransition("enter", plan) as Record<string, { stiffness?: number; damping?: number }>;
    const { omega, zeta } = SPRINGS.morph;
    expect(enter["--surface-sy"]).toMatchObject({ stiffness: omega * omega, damping: 2 * zeta * omega });
    expect(enter["--surface-sx"]).toMatchObject({ stiffness: SPRINGS.morphCross.omega ** 2 });
    const sideways = auraGrowTransition("enter", { ...plan, axis: "x" }) as Record<string, { stiffness?: number }>;
    expect(sideways["--surface-sx"]).toMatchObject({ stiffness: omega * omega });
  });

  test("the cross spring overshoots a little, never like a jelly", () => {
    const { zeta } = SPRINGS.morphCross;
    const overshoot = Math.exp((-Math.PI * zeta) / Math.sqrt(1 - zeta * zeta));
    expect(overshoot).toBeGreaterThan(0.02);
    expect(overshoot).toBeLessThan(0.08);
  });
});
