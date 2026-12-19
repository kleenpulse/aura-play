import { useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { RefObject } from "react";
import { FileDown, FileUp, Ghost, Trash2 } from "lucide-react";
import { TrackRadioDot } from "../../common/TrackRadioDot";
import { ControlBarPanel, useArmed } from "./ControlBarPanel";
import { ControlsVisibilityContext } from "./ControlsVisibilityContext";
import {
  MAX_GHOST_NAME,
  OWN_GHOST,
  exportGhost,
  getGhostsSnapshot,
  importGhost,
  removeGhost,
  setGhostName,
  subscribeGhosts,
  toggleGhostShown,
  toggleGhosts,
  type GhostRow,
} from "../../../utils/ghosts";
import { formatGhostAmount, ghostsText } from "../../../utils/ghostsText";
import { mountGhostsPanelHost, setGhostsPanelOpen, useGhostsPanelOpen } from "../../../utils/ghostsPanel";

/**
 * The Ghosts panel's place in the control bar. The panel is opened from the
 * right-click menu and sits above the bar's right end; the marker gives it
 * the bar to mount in without taking a place among the buttons.
 */
export function GhostsPanelHost() {
  const open = useGhostsPanelOpen();
  const controlsVisible = useContext(ControlsVisibilityContext);
  const markerRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!controlsVisible) setGhostsPanelOpen(false);
  }, [controlsVisible]);

  // The panel can open only while this bar is here, and closes when it goes.
  useEffect(() => mountGhostsPanelHost(), []);

  return (
    <>
      <span ref={markerRef} hidden />
      {open && <GhostsPanel anchorRef={markerRef} onClose={() => setGhostsPanelOpen(false)} />}
    </>
  );
}

function rowName(row: GhostRow): string {
  return row.name ?? ghostsText().youEarlier;
}

function rowDetails(row: GhostRow): string {
  const text = ghostsText();
  const parts = [text.viewings(row.viewings), text.marks(row.marks)];
  if (Math.abs(row.offset) >= 1) parts.push(text.shifted(formatGhostAmount(Math.abs(row.offset))));
  return parts.join(" · ");
}

interface GhostsPanelProps {
  anchorRef: RefObject<HTMLElement | null>;
  onClose: () => void;
}

function GhostsPanel({ anchorRef, onClose }: GhostsPanelProps) {
  const ghosts = useSyncExternalStore(subscribeGhosts, getGhostsSnapshot);
  const text = ghostsText();
  const [draftName, setDraftName] = useState(ghosts.name);
  const [armed, setArmed] = useArmed();

  const ready = ghosts.enabled && ghosts.status === "ready";

  return (
    <ControlBarPanel
      anchorRef={anchorRef}
      onClose={onClose}
      id="player-ghosts-panel"
      className="ghosts-popover"
      label={text.name}
      closeLabel={text.close}
      icon={<Ghost size={14} aria-hidden="true" />}
    >
      <button
        type="button"
        role="switch"
        aria-checked={ghosts.enabled}
        className="track-popover__item ghosts-popover__switch"
        onClick={toggleGhosts}
      >
        <span className="track-popover__item-title">{text.switchLabel}</span>
        <span className="ghosts-switch" data-on={ghosts.enabled || undefined} aria-hidden="true" />
      </button>

      {!ghosts.enabled && <p className="bar-panel__text">{text.about}</p>}
      {ghosts.enabled && ghosts.status === "unavailable" && (
        <p className="bar-panel__text">{text.needsFile}</p>
      )}

      {ready && (
        <>
          <div className="bar-panel__section">{text.inThisFilm}</div>
          {ghosts.rows.length === 0 ? (
            <p className="bar-panel__text">{text.noneYet}</p>
          ) : (
            <div className="track-popover__list">
              {ghosts.rows.map((row) => {
                const name = rowName(row);
                const isArmed = armed === row.id;
                return (
                  <div className="track-popover__row" key={row.id}>
                    <button
                      type="button"
                      className={`track-popover__item ghosts-popover__ghost ${
                        row.shown ? "track-popover__item--active" : ""
                      }`}
                      aria-pressed={row.shown}
                      aria-label={`${name}: ${row.shown ? text.hide : text.show}`}
                      onClick={() => toggleGhostShown(row.id)}
                    >
                      <span className="bar-panel__row-text">
                        <span className="track-popover__item-title">{name}</span>
                        <span className="bar-panel__details">{rowDetails(row)}</span>
                      </span>
                      <span className="track-popover__item-check" aria-hidden="true">
                        <TrackRadioDot active={row.shown} />
                      </span>
                    </button>
                    <button
                      type="button"
                      className={`track-popover__icon-btn bar-panel__remove ${
                        isArmed ? "bar-panel__remove--armed" : ""
                      }`}
                      aria-label={isArmed ? text.confirmRemove(name) : text.remove(name)}
                      onClick={() => {
                        if (!isArmed) {
                          setArmed(row.id);
                          return;
                        }
                        setArmed(null);
                        removeGhost(row.id === OWN_GHOST ? OWN_GHOST : row.id);
                      }}
                    >
                      <Trash2 size={14} aria-hidden="true" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          <div className="bar-panel__actions">
            <button
              type="button"
              className="track-popover__item bar-panel__action bar-panel__action--busy"
              disabled={ghosts.busy}
              onClick={() => void importGhost()}
            >
              <FileUp size={15} aria-hidden="true" />
              <span className="track-popover__item-title">{text.add}</span>
            </button>
            <button
              type="button"
              className="track-popover__item bar-panel__action bar-panel__action--busy"
              disabled={ghosts.busy}
              onClick={() => void exportGhost()}
            >
              <FileDown size={15} aria-hidden="true" />
              <span className="track-popover__item-title">{text.save}</span>
            </button>
            <input
              type="text"
              className="bar-panel__field"
              value={draftName}
              maxLength={MAX_GHOST_NAME}
              placeholder={text.yourName}
              aria-label={text.yourName}
              spellCheck={false}
              autoComplete="off"
              onChange={(event) => {
                setDraftName(event.target.value);
                setGhostName(event.target.value);
              }}
            />
          </div>
        </>
      )}
    </ControlBarPanel>
  );
}
