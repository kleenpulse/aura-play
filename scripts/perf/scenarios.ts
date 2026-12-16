// The scenarios the harness runs. Each one sets the app up (look, file,
// playing or not), then drives it with synthetic input for the run's length.
import type { Cdp } from "./cdp";
import { drive, setState, type Look } from "./page";

export type ScenarioContext = {
  cdp: Cdp;
  video?: string;
  audio?: string;
  durationMs: number;
};

export type Scenario = {
  name: string;
  about: string;
  /** Why it cannot run here, or nothing. */
  unavailable?: (ctx: ScenarioContext) => string | undefined;
  prepare: (ctx: ScenarioContext) => Promise<void>;
  drive: (ctx: ScenarioContext) => Promise<void>;
  finish?: (ctx: ScenarioContext) => Promise<void>;
};

const CINEMA: Look = { theme: "lmpv", style: "cinema", visualizer: null };
const GLASS: Look = { theme: "glass", glassLayout: "modern", visualizer: null };
const BAR_VISUALIZER = JSON.stringify({ enabled: true, placement: "above_timeline", mode: "spectrum", theme: "accent", height: 22 });

const needVideo = (ctx: ScenarioContext) => (ctx.video ? undefined : "needs --video");
const needAudio = (ctx: ScenarioContext) => (ctx.audio ? undefined : "needs --audio");

function scenario(
  name: string,
  about: string,
  setup: { look: Look; media: "video" | "audio"; playing: boolean; mini?: boolean },
  kind: string,
  /** An element that proves the app is in the scene being measured. */
  requires: string | null = null,
): Scenario {
  return {
    name,
    about,
    unavailable: setup.media === "video" ? needVideo : needAudio,
    async prepare(ctx) {
      const file = setup.media === "video" ? ctx.video! : ctx.audio!;
      await ctx.cdp.run(setState, setup.look, file, setup.playing, setup.mini ?? false);
    },
    async drive(ctx) {
      const outcome = await ctx.cdp.run(drive, kind, ctx.durationMs, requires);
      if (outcome !== "ok") throw new Error(`${name}: ${outcome}`);
    },
  };
}

export const SCENARIOS: Scenario[] = [
  scenario("video-idle", "a film plays under the cinema controls; nothing moves but the clock", { look: CINEMA, media: "video", playing: true }, "idle"),
  scenario("glass-sweep", "a film plays under Liquid Glass; the pointer sweeps along the bar, lighting the glass", { look: GLASS, media: "video", playing: true }, "sweep", 'html[data-liquid-glass-active="true"]'),
  scenario("scrub-lens", "the cinema timeline is held and dragged, so the scrub lens follows", { look: CINEMA, media: "video", playing: true }, "scrub"),
  scenario("popovers", "the audio-track popover opens out of its button and closes, over and over", { look: CINEMA, media: "video", playing: false }, "popovers"),
  scenario("glass-popovers", "the same popover under Liquid Glass, where mpv draws its glass", { look: GLASS, media: "video", playing: false }, "popovers", 'html[data-liquid-glass-active="true"]'),
  scenario(
    "bar-visualizer",
    "the control-bar spectrum while a film plays (muted, so it measures the quiet path)",
    { look: { ...CINEMA, visualizer: BAR_VISUALIZER }, media: "video", playing: true },
    "idle",
    ".audio-visualizer canvas",
  ),
  scenario(
    "now-playing",
    "a song plays in Now Playing with its default visuals, whatever they are",
    { look: { ...CINEMA, npStrip: null, npBackdrop: null }, media: "audio", playing: true },
    "idle",
    "section.now-playing canvas.np-visual--backdrop",
  ),
  scenario(
    "now-playing-gl",
    "Now Playing with the WebGL aurora backdrop",
    { look: { ...CINEMA, npStrip: "island", npBackdrop: "aurora" }, media: "audio", playing: true },
    "idle",
    'section.now-playing canvas[data-visual="aurora"]',
  ),
  scenario(
    "mini-library",
    "the mini card plays a film while the library scrolls under it",
    { look: CINEMA, media: "video", playing: true, mini: true },
    "library-scroll",
    ".mini-card",
  ),
];
