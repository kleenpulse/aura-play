import { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { lostShare, newsOf, setUpscaleLive, UPSCALE_IDLE, withVerdict, type UpscaleLive } from "../utils/upscaleLive";
import { upscaleLiveLine, upscaleLiveText } from "../utils/upscaleLiveText";
import { setUpscalingHere } from "../utils/upscalingSwitch";
import { showOsd } from "./useOsd";

/** The wait before the next look, by what the last one saw. After the others nothing changes any more. */
const NEXT_LOOK_MS: Partial<Record<UpscaleLive["phase"], number>> = { off: 1000, preparing: 2000, on: 5000 };
/** An untouched film is looked at again sooner, so that its user is not left guessing. */
const UNTOUCHED_LOOK_MS = 1000;
/** Looks without a film before the watch ends. The next film starts a new one. */
const MAX_EMPTY_LOOKS = 10;
/** Losing more than this looks like stuttering. */
const SLOW_SHARE = 0.25;

/**
 * Watches the upscaling filter from the moment it is switched on and says what
 * the picture cannot: that an engine is being prepared, that it is ready or
 * failed, that the filter stopped, and that the graphics card does not keep up.
 */
export function useUpscaleLive(): void {
  useEffect(() => {
    let timer: number | undefined;
    let watch = 0;

    const start = (on: boolean) => {
      window.clearTimeout(timer);
      const thisWatch = ++watch;
      setUpscaleLive(UPSCALE_IDLE);
      if (!on) return;

      let last = UPSCALE_IDLE;
      let lastAt = performance.now();
      let emptyLooks = 0;
      let slowLooks = 0;
      let untouchedLooks = 0;

      const look = async () => {
        const seen = await invoke<UpscaleLive>("get_upscale_live_state").catch(() => UPSCALE_IDLE);
        if (thisWatch !== watch) return;
        untouchedLooks = seen.untouched ? untouchedLooks + 1 : 0;
        const now = withVerdict(seen, untouchedLooks);
        const at = performance.now();
        setUpscaleLive(now);

        const news = newsOf(last, now);
        if (news) {
          showOsd(upscaleLiveLine(now) ?? "", {
            icon: "sparkles",
            isError: news === "failed" || news === "stopped",
            durationMs: news === "ready" ? 3500 : 8000,
          });
        }

        // A hidden window draws nothing, so its lost frames say nothing.
        const lost = document.hidden ? null : lostShare(last, now, (at - lastAt) / 1000);
        slowLooks = lost !== null && lost > SLOW_SHARE ? slowLooks + 1 : 0;
        // The second look in a row: one alone may be a jump to another scene.
        if (lost !== null && slowLooks === 2) {
          const shown = Math.round(now.wanted_fps * (1 - lost));
          showOsd(upscaleLiveText().slow(shown, Math.round(now.wanted_fps)), { isError: true, durationMs: 10000 });
        }

        last = now;
        lastAt = at;
        emptyLooks = now.phase === "off" ? emptyLooks + 1 : 0;
        const wait = NEXT_LOOK_MS[now.phase];
        if (wait && emptyLooks < MAX_EMPTY_LOOKS) timer = window.setTimeout(look, now.untouched ? UNTOUCHED_LOOK_MS : wait);
      };
      timer = window.setTimeout(look, NEXT_LOOK_MS.off);
    };

    const listening = listen<boolean>("upscale-changed", ({ payload }) => {
      setUpscalingHere(payload);
      start(payload);
    });
    return () => {
      watch += 1;
      window.clearTimeout(timer);
      void listening.then((stop) => stop());
    };
  }, []);
}
