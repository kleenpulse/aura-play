import { useContext, useEffect, useRef, useSyncExternalStore } from "react";
import type { RefObject } from "react";
import { History, Play } from "lucide-react";
import { ControlBarPanel } from "./ControlBarPanel";
import { ControlsVisibilityContext } from "./ControlsVisibilityContext";
import { SubqKeySection } from "./SubqKeySection";
import { getPreviouslySnapshot, recapNow, subscribePreviously, togglePreviously } from "../../../utils/previously";
import {
  mountPreviouslyPanelHost,
  setPreviouslyPanelOpen,
  usePreviouslyPanelOpen,
} from "../../../utils/previouslyPanel";
import { previouslyText } from "../../../utils/previouslyText";

/**
 * The Previously panel's place in the control bar. The panel is opened from
 * the right-click menu and sits above the bar's right end; the marker gives
 * it the bar to mount in without taking a place among the buttons.
 */
export function PreviouslyPanelHost() {
  const open = usePreviouslyPanelOpen();
  const controlsVisible = useContext(ControlsVisibilityContext);
  const markerRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!controlsVisible) setPreviouslyPanelOpen(false);
  }, [controlsVisible]);

  // The panel can open only while this bar is here, and closes when it goes.
  useEffect(() => mountPreviouslyPanelHost(), []);

  return (
    <>
      <span ref={markerRef} hidden />
      {open && <PreviouslyPanel anchorRef={markerRef} onClose={() => setPreviouslyPanelOpen(false)} />}
    </>
  );
}

interface PreviouslyPanelProps {
  anchorRef: RefObject<HTMLElement | null>;
  onClose: () => void;
}

function PreviouslyPanel({ anchorRef, onClose }: PreviouslyPanelProps) {
  const previously = useSyncExternalStore(subscribePreviously, getPreviouslySnapshot);
  const text = previouslyText();

  return (
    <ControlBarPanel
      anchorRef={anchorRef}
      onClose={onClose}
      id="player-previously-panel"
      className="previously-popover"
      label={text.name}
      closeLabel={text.close}
      icon={<History size={14} aria-hidden="true" />}
    >
      <button
        type="button"
        role="switch"
        aria-checked={previously.enabled}
        className="track-popover__item previously-popover__switch"
        onClick={togglePreviously}
      >
        <span className="track-popover__item-title">{text.switchLabel}</span>
        <span className="ghosts-switch" data-on={previously.enabled || undefined} aria-hidden="true" />
      </button>

      <p className="bar-panel__text">{text.about}</p>
      <p className="bar-panel__text">{text.sends}</p>

      <SubqKeySection />

      <div className="bar-panel__actions">
        <button
          type="button"
          className="track-popover__item bar-panel__action"
          disabled={!previously.enabled || !previously.canRecap || previously.phase !== "idle"}
          onClick={() => {
            recapNow();
            onClose();
          }}
        >
          <Play size={15} aria-hidden="true" />
          <span className="track-popover__item-title">{text.recapNow}</span>
        </button>
      </div>
    </ControlBarPanel>
  );
}
