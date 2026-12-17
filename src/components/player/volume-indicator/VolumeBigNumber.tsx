import { useEffect, useLayoutEffect, useRef } from "react";
import { isMotionAllowed } from "../../../utils/animationUtils";
import type { VolumeIndicatorCorner } from "../../../utils/volumeFeedback";
import { spring, SPRINGS, stepSpring, type Spring } from "../../motion/springs";
import { NUMBER_ENTER_STRETCH, kickSpeed, numberPose, numberText } from "./numberMotion";
import { getBoostColor } from "./rulerMath";

interface VolumeBigNumberProps {
  volume: number;
  label: string;
  closing: boolean;
  corner: VolumeIndicatorCorner;
}

interface NumberMotion {
  /** Offset from the size at rest; every volume step kicks it. */
  stretch: Spring;
  /** The number on screen, counting toward the real volume. */
  shown: Spring;
  target: number;
  frame: number | null;
  time: number;
}

/** The volume as one big number in a top corner, kicked by a spring on every step. */
export function VolumeBigNumber({ volume, label, closing, corner }: VolumeBigNumberProps) {
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const valueRef = useRef<HTMLSpanElement | null>(null);
  const motionRef = useRef<NumberMotion | null>(null);

  useLayoutEffect(() => {
    const body = bodyRef.current;
    const value = valueRef.current;
    if (!body || !value) return;

    // The digits and the transform change every frame, so they bypass React.
    const paint = (shown: number, stretch: number) => {
      const pose = numberPose(stretch, shown);
      value.textContent = numberText(shown);
      body.style.transform = `scale(${pose.x.toFixed(4)}, ${pose.y.toFixed(4)})`;
      body.style.color = shown > 100.5 ? getBoostColor(shown) : "";
    };

    let motion = motionRef.current;
    if (!isMotionAllowed()) {
      if (motion?.frame != null) cancelAnimationFrame(motion.frame);
      motionRef.current = { stretch: spring(), shown: spring(volume), target: volume, frame: null, time: 0 };
      paint(volume, 0);
      return;
    }

    if (!motion) {
      motion = { stretch: spring(NUMBER_ENTER_STRETCH), shown: spring(volume), target: volume, frame: null, time: 0 };
      motionRef.current = motion;
      paint(volume, NUMBER_ENTER_STRETCH);
    } else {
      motion.stretch.v = kickSpeed(motion.stretch.v, volume - motion.target);
      motion.target = volume;
    }
    if (motion.frame !== null) return;

    const state = motion;
    const step = (now: number) => {
      // A frame after a stall is treated as a short one, so the number does not jump.
      const dt = Math.min(0.05, Math.max(0, (now - state.time) / 1000));
      state.time = now;
      const stretching = stepSpring(state.stretch, 0, SPRINGS.volumeKick, dt);
      const counting = stepSpring(state.shown, state.target, SPRINGS.follow, dt);
      paint(state.shown.x, state.stretch.x);
      state.frame = stretching || counting ? requestAnimationFrame(step) : null;
    };
    state.time = performance.now();
    state.frame = requestAnimationFrame(step);
  }, [volume]);

  useEffect(() => () => {
    const motion = motionRef.current;
    if (motion?.frame != null) cancelAnimationFrame(motion.frame);
    if (motion) motion.frame = null;
  }, []);

  return (
    <div
      className={`volume-number volume-number--${corner}${closing ? " volume-number--closing" : ""}${
        volume === 0 ? " volume-number--muted" : ""
      }`}
      role="status"
      aria-live="polite"
      aria-atomic="true"
      aria-label={`${label}: ${Math.round(volume)}%`}
    >
      <div ref={bodyRef} className="volume-number__body" aria-hidden="true">
        <span ref={valueRef} className="volume-number__value" />
        <span className="volume-number__unit">%</span>
      </div>
    </div>
  );
}
