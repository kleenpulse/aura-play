import { forwardRef, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useAnimationControls, usePresence, usePresenceData, type HTMLMotionProps } from "motion/react";
import * as m from "motion/react-m";
import { type MotionSurfaceKind } from "./motionPresets";
import { auraGrowPose, auraGrowTransition, auraMayGrow, auraSurfacePose as surfacePose, auraSurfaceSeconds, auraSurfaceTransition } from "./auraSurfaceMotion";
import { useSurfaceGrow } from "./surfaceGrow";
import { holdBackdropScope, releaseBackdropScope } from "./backdropScope";
import { useMotionAllowed } from "./useMotionAllowed";
import { notifyLiquidGlassAnimation, notifyLiquidGlassSync } from "../../theme/liquidGlass/LiquidGlassSync";
import { getPlayerTheme, subscribePlayerTheme } from "../../theme/liquidGlass/preferences";

type MotionSurfaceProps = Omit<HTMLMotionProps<"div">, "initial" | "animate" | "exit" | "transition"> & {
  kind: MotionSurfaceKind;
  ready?: boolean;
};

/** Owns presence only. Layout, materials and hover states remain in the surface's CSS. */
export const MotionSurface = forwardRef<HTMLDivElement, MotionSurfaceProps>(function MotionSurface(
  { kind, ready = true, className, style, ...props },
  ref,
) {
  const allowed = useMotionAllowed();
  const playerTheme = useSyncExternalStore(subscribePlayerTheme, getPlayerTheme);
  // Aura: only where mpv draws the glass. With no film (the library) the cards blur the page themselves.
  const [mpvDrawsGlass] = useState(() => ["pending", "true"].includes(document.documentElement.dataset.liquidGlassActive ?? ""));
  const isGlassFadeOnly = playerTheme === "glass" && mpvDrawsGlass;
  const [present, safeToRemove] = usePresence();
  const removeRef = useRef(safeToRemove);
  const controls = useAnimationControls();
  const immediateExit = usePresenceData() === true;
  const [surfaceRef, grow] = useSurfaceGrow(ref);

  useEffect(() => {
    removeRef.current = safeToRemove;
  }, [safeToRemove]);

  useEffect(() => {
    if (present && !ready) return;
    let cancelled = false;
    const phase = present ? "enter" : "exit";
    notifyLiquidGlassAnimation(Math.round((auraSurfaceSeconds(kind, phase, allowed, isGlassFadeOnly) + 0.08) * 1000));
    // Aura: a popover grows out of the button that opened it, when there is one.
    const morph = grow.take(auraMayGrow(kind, allowed && (present || !immediateExit), isGlassFadeOnly), present);
    if (morph?.fresh) controls.set(auraGrowPose("initial", morph.grow));
    if (morph) grow.begin(present);
    if (present) holdBackdropScope(grow.element());
    // Restart from the current visual value when interrupted, including policy changes.
    const animation = controls.start(morph ? {
      ...auraGrowPose(present ? "visible" : "exit", morph.grow),
      transition: auraGrowTransition(phase, morph.grow),
    } : {
      ...surfacePose(kind, present ? "visible" : "exit", allowed && !immediateExit, isGlassFadeOnly),
      transition: auraSurfaceTransition(kind, phase, allowed && ready && (present || !immediateExit), isGlassFadeOnly),
    });
    void animation.then(() => {
      if (!cancelled && present) {
        grow.settle();
        releaseBackdropScope(grow.element());
      }
      notifyLiquidGlassAnimation(48);
      if (!cancelled && !present) removeRef.current?.();
    });
    return () => {
      cancelled = true;
      controls.stop();
    };
  }, [allowed, controls, grow, immediateExit, isGlassFadeOnly, kind, present, ready]);

  return (
    <m.div
      {...props}
      ref={surfaceRef}
      className={`motion-surface ${className ?? ""}`}
      data-motion-surface={kind}
      inert={!present || props.inert}
      aria-hidden={!present ? true : props["aria-hidden"]}
      style={{ ...style, pointerEvents: present ? style?.pointerEvents : "none" }}
      initial={allowed ? surfacePose(kind, "initial", allowed, isGlassFadeOnly) : false}
      animate={controls}
      onUpdate={(latest) => {
        props.onUpdate?.(latest);
        notifyLiquidGlassSync();
      }}
    />
  );
});
