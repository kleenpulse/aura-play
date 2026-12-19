import { memo, useEffect, useState, useSyncExternalStore, type CSSProperties } from "react";
import { getLivingSubsSnapshot, subscribeLivingSubs } from "../../utils/livingSubs";
import type { LivingCue } from "../../utils/livingSubsPlan";

/** Speakers take these colours in turn (see living-subs.css). */
const VOICE_COLOURS = 6;

interface LivingSubtitlesProps {
  /** The control bar is up: the captions move above it. */
  lifted: boolean;
  /** Nothing is drawn, for example while the mini player is up. */
  hidden: boolean;
}

function cueClass(cue: LivingCue): string {
  const names = ["living-cue", `living-cue--${cue.kind}`];
  if (cue.voice >= 0) names.push(`living-cue--voice-${cue.voice % VOICE_COLOURS}`);
  if (cue.scale >= 1.2) names.push("living-cue--loud");
  if (cue.scale <= 0.9) names.push("living-cue--soft");
  return names.join(" ");
}

function Cue({ cue }: { cue: LivingCue }) {
  return (
    <div className={cueClass(cue)} style={{ "--living-scale": cue.scale } as CSSProperties}>
      {cue.showName && <span className="living-cue__name">{cue.speaker}</span>}
      {cue.text}
    </div>
  );
}

function Stack({ place, cues }: { place: "bottom" | "top" | "left" | "right"; cues: LivingCue[] }) {
  if (!cues.length) return null;
  return (
    <div className={`living-subs__stack living-subs__stack--${place}`}>
      {cues.map((cue) => (
        <Cue key={cue.id} cue={cue} />
      ))}
    </div>
  );
}

/** Aura, Living subtitles: the captions of a text track, drawn by the interface. */
export const LivingSubtitles = memo(function LivingSubtitles({ lifted, hidden }: LivingSubtitlesProps) {
  const { active } = useSyncExternalStore(subscribeLivingSubs, getLivingSubsSnapshot);
  const [lift, setLift] = useState(0);
  const showing = !hidden && active.length > 0;

  useEffect(() => {
    if (!showing || !lifted) {
      setLift(0);
      return;
    }
    const controls = document.querySelector<HTMLElement>(".player-controls");
    setLift(controls ? Math.round(controls.getBoundingClientRect().height) : 0);
  }, [showing, lifted]);

  if (!showing) return null;
  const sided = (cue: LivingCue) => cue.kind !== "speech" && cue.side !== 0;
  return (
    <div className="living-subs" aria-hidden="true" style={{ "--living-lift": `${lift}px` } as CSSProperties}>
      <Stack place="top" cues={active.filter((cue) => cue.top && !sided(cue))} />
      <Stack place="left" cues={active.filter((cue) => sided(cue) && cue.side < 0)} />
      <Stack place="right" cues={active.filter((cue) => sided(cue) && cue.side > 0)} />
      <Stack place="bottom" cues={active.filter((cue) => !cue.top && !sided(cue))} />
    </div>
  );
});
