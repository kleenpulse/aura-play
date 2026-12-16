// In-page helpers for the scenarios. Like probe.ts, each function is sent to
// the page as source text, so it must stand alone: no imports, no outer names.
// Events are synthetic only; the harness never moves the real mouse.

/** The settings the scenarios change, so the run can put them back. */
export function snapshotStorage(): Record<string, string | null> {
  const keys = [
    "l-mpv-player-interface-theme",
    "l-mpv-liquid-glass-layout",
    "l-mpv-control-bar-style",
    "l-mpv-visualizer-settings",
    "aura-np-visual-strip",
    "aura-np-visual-backdrop",
  ];
  return Object.fromEntries(keys.map((k) => [k, localStorage.getItem(k)]));
}

export async function restoreStorage(saved: Record<string, string | null>): Promise<void> {
  for (const [key, value] of Object.entries(saved)) {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
    window.dispatchEvent(new StorageEvent("storage", { key }));
  }
  window.dispatchEvent(new Event("l-mpv-settings-changed"));
  window.dispatchEvent(new Event("l-mpv-control-bar-style-changed"));
  const { invoke } = (window as any).__TAURI_INTERNALS__;
  await invoke("stop_playback").catch(() => {});
  await new Promise((r) => setTimeout(r, 800));
}

export type Look = {
  theme: "lmpv" | "glass";
  /** Control-bar style under lmpv: cinema, modern or capsule. */
  style?: string;
  /** Layout under glass: modern, capsule or docked. */
  glassLayout?: string;
  /** Control-bar visualizer settings (JSON), or null for off. */
  visualizer?: string | null;
  /** Now Playing visual ids, "off", or null for the default. */
  npStrip?: string | null;
  npBackdrop?: string | null;
};

/**
 * Put the app in a state: a look, a file (opened muted), playing or paused,
 * the mini card on or off. Opens the file only when another one is loaded.
 */
export async function setState(look: Look, media: string | null, playing: boolean, mini: boolean): Promise<string> {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const { invoke } = (window as any).__TAURI_INTERNALS__;
  const set = (key: string, value: string | null | undefined) => {
    if (value === undefined) return;
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  };
  const html = document.documentElement;

  // Leave the mini card first: the look and the file are set on the full player.
  if (document.querySelector(".mini-card") && !mini) {
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "h", code: "KeyH", bubbles: true }));
    await sleep(700);
  }

  set("l-mpv-player-interface-theme", look.theme);
  set("l-mpv-control-bar-style", look.style);
  set("l-mpv-liquid-glass-layout", look.glassLayout);
  set("l-mpv-visualizer-settings", look.visualizer);
  set("aura-np-visual-strip", look.npStrip);
  set("aura-np-visual-backdrop", look.npBackdrop);
  for (const key of ["aura-np-visual-strip", "aura-np-visual-backdrop"]) window.dispatchEvent(new StorageEvent("storage", { key }));
  window.dispatchEvent(new Event("l-mpv-settings-changed"));
  window.dispatchEvent(new Event("l-mpv-control-bar-style-changed"));

  if (media) {
    const info = await invoke("get_media_info").catch(() => null);
    const norm = (p: string) => p.replace(/\\/g, "/").toLowerCase();
    if (!info?.path || norm(info.path) !== norm(media)) {
      await invoke("set_volume", { volume: 0 });
      await invoke("open_file", { path: media });
      for (let i = 0; i < 50; i++) {
        await sleep(100);
        const now = await invoke("get_media_info").catch(() => null);
        if (now?.path && norm(now.path) === norm(media) && now.duration > 0) break;
      }
      await invoke("set_volume", { volume: 0 });
    }
    await invoke("set_pause", { paused: !playing });
  } else {
    await invoke("stop_playback").catch(() => {});
  }

  if (mini && !document.querySelector(".mini-card")) {
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "h", code: "KeyH", bubbles: true }));
    for (let i = 0; i < 30 && !document.querySelector(".mini-card"); i++) await sleep(100);
  }

  // Glass is ready once mpv has answered whether its shader runs.
  if (look.theme === "glass") {
    for (let i = 0; i < 40 && html.dataset.liquidGlassActive === "pending"; i++) await sleep(100);
  }
  // Wake the controls.
  window.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: innerWidth / 2, clientY: innerHeight / 2 }));
  await sleep(400);
  return `${html.dataset.interfaceTheme ?? "?"}/${html.dataset.liquidGlassActive ?? "-"}`;
}

/**
 * Drive one scenario for `ms`. Every action runs on animation frames inside
 * the page, so CDP latency never paces the input.
 */
export async function drive(kind: string, ms: number, requires: string | null): Promise<string> {
  const sleep = (t: number) => new Promise((r) => setTimeout(r, t));
  const frame = () => new Promise<number>((r) => requestAnimationFrame(r));
  const end = performance.now() + ms;
  let lastWake = 0;
  const wake = (x = innerWidth / 2, y = innerHeight / 2) => {
    // The auto-hide listens to window mousemove; keep the controls up.
    const now = performance.now();
    if (now - lastWake < 400) return;
    lastWake = now;
    window.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: x, clientY: y }));
  };
  const pointer = (target: EventTarget, type: string, x: number, y: number, buttons = 0, button = 0) =>
    target.dispatchEvent(
      new PointerEvent(type, { bubbles: true, composed: true, cancelable: true, pointerId: 7, pointerType: "mouse", isPrimary: true, clientX: x, clientY: y, button, buttons }),
    );
  const need = (selector: string) => {
    const el = document.querySelector(selector);
    if (!el) throw new Error(`${kind}: no ${selector}`);
    return el as HTMLElement;
  };
  // Proof the app is in the scene this run means to measure.
  if (requires && !document.querySelector(requires)) return `not in the scene: no ${requires}`;

  switch (kind) {
    case "idle": {
      while (performance.now() < end) {
        wake();
        await frame();
      }
      return "ok";
    }
    case "sweep": {
      // Back and forth along the control bar, a full pass every 1.2 s.
      const bar = need(".player-controls");
      const r = bar.getBoundingClientRect();
      const y = r.top + r.height / 2;
      const t0 = performance.now();
      while (performance.now() < end) {
        const phase = ((performance.now() - t0) / 1200) % 2;
        const x = r.left + 8 + (r.width - 16) * (phase < 1 ? phase : 2 - phase);
        const at = document.elementFromPoint(x, y) ?? document.body;
        pointer(window, "pointermove", x, y);
        at.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: x, clientY: y }));
        await frame();
      }
      document.documentElement.dispatchEvent(new PointerEvent("pointerleave", { pointerId: 7, pointerType: "mouse" }));
      return "ok";
    }
    case "scrub": {
      // Hold the timeline and drag across it, as the scrub lens shows.
      const timeline = need(".player-controls--cinema .timeline");
      const r = timeline.getBoundingClientRect();
      const y = r.top + r.height / 2;
      const t0 = performance.now();
      const xAt = (t: number) => r.left + r.width * (0.2 + 0.6 * (0.5 - 0.5 * Math.cos(((t - t0) / 1500) * Math.PI)));
      pointer(timeline, "pointerdown", xAt(t0), y, 1);
      let x = xAt(t0);
      let lensSeen = false;
      while (performance.now() < end) {
        x = xAt(performance.now());
        pointer(timeline, "pointermove", x, y, 1);
        lensSeen ||= document.querySelector('.player-controls--cinema[data-lens="seek"]') !== null;
        await frame();
      }
      pointer(timeline, "pointerup", x, y, 0);
      return lensSeen ? "ok" : "lens never showed";
    }
    case "popovers": {
      // Open and close the audio-track popover from its button, again and
      // again. It opens on a right click (a left click cycles the track); the
      // press first lets the popover grow out of the button.
      const button = need("#btn-audio-tracks");
      let opened = 0;
      while (performance.now() < end) {
        wake();
        const r = button.getBoundingClientRect();
        const x = r.left + r.width / 2;
        const y = r.top + r.height / 2;
        pointer(button, "pointerdown", x, y, 2, 2);
        button.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, button: 2, buttons: 2 }));
        await sleep(450);
        if (document.querySelector(".track-popover")) opened++;
        document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true }));
        await sleep(450);
      }
      return opened > 0 ? "ok" : "popover never opened";
    }
    case "library-scroll": {
      // The mini card over the library while the library scrolls under it.
      // The rail's second item is Videos, the longest list (Home may not scroll).
      document.querySelectorAll<HTMLElement>(".explorer-rail__scroll > .explorer-rail__item")[1]?.click();
      await sleep(900);
      const all = [...document.querySelectorAll<HTMLElement>(".explorer *")];
      const scroller = all
        .filter((el) => el.scrollHeight > el.clientHeight + 40 && /auto|scroll/.test(getComputedStyle(el).overflowY))
        .sort((a, b) => b.clientHeight - a.clientHeight)[0];
      if (!scroller) throw new Error("library-scroll: nothing to scroll");
      if (!document.querySelector(".mini-card")) throw new Error("library-scroll: no mini card");
      const range = Math.min(1200, scroller.scrollHeight - scroller.clientHeight);
      const t0 = performance.now();
      while (performance.now() < end) {
        const phase = ((performance.now() - t0) / 2000) % 2;
        scroller.scrollTop = range * (phase < 1 ? phase : 2 - phase);
        await frame();
      }
      scroller.scrollTop = 0;
      return "ok";
    }
    default:
      throw new Error(`unknown drive ${kind}`);
  }
}
