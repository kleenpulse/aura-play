import { useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { RefObject } from "react";
import { History, Play, Trash2 } from "lucide-react";
import { ControlBarPanel } from "./ControlBarPanel";
import { ControlsVisibilityContext } from "./ControlsVisibilityContext";
import {
  getPreviouslySnapshot,
  recapNow,
  refreshKeyState,
  removeKey,
  saveKey,
  subscribePreviously,
  togglePreviously,
} from "../../../utils/previously";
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
  const [draft, setDraft] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => refreshKeyState(), []);

  const save = async () => {
    if (saving || !draft.trim()) return;
    setSaving(true);
    const failed = await saveKey(draft);
    setSaving(false);
    setProblem(failed);
    // The key is not kept in the interface once it is stored.
    if (!failed) setDraft("");
  };

  const hasKey = previously.keyState === "saved";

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

      <div className="bar-panel__section">{text.keySection}</div>
      {hasKey ? (
        <>
          <p className="bar-panel__text">{text.keySaved}</p>
          <button
            type="button"
            className="track-popover__item bar-panel__action"
            onClick={() => void removeKey()}
          >
            <Trash2 size={15} aria-hidden="true" />
            <span className="track-popover__item-title">{text.keyRemove}</span>
          </button>
        </>
      ) : (
        <>
          <p className="bar-panel__text">{previously.keyState === "env" ? text.keyFromEnv : text.keyNone}</p>
          <div className="previously-popover__key">
            <input
              type="password"
              className="bar-panel__field"
              value={draft}
              maxLength={512}
              placeholder={text.keyPlaceholder}
              aria-label={text.keySection}
              spellCheck={false}
              autoComplete="off"
              onChange={(event) => {
                setDraft(event.target.value);
                setProblem(null);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") void save();
              }}
            />
            <button
              type="button"
              className="track-popover__item previously-popover__save"
              disabled={saving || !draft.trim()}
              onClick={() => void save()}
            >
              <span className="track-popover__item-title">{text.keySave}</span>
            </button>
          </div>
          {problem && (
            <p className="bar-panel__text previously-popover__problem" role="alert">
              {problem}
            </p>
          )}
        </>
      )}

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
