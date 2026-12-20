import { useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { RefObject } from "react";
import { CornerDownLeft, MessageCircleQuestion, Undo2 } from "lucide-react";
import { ControlBarPanel } from "./ControlBarPanel";
import { ControlsVisibilityContext } from "./ControlsVisibilityContext";
import { SubqKeySection } from "./SubqKeySection";
import {
  askFilm,
  cancelAsk,
  dismissAskProblem,
  getAskFilmSnapshot,
  goBack,
  goToPlace,
  setAskWhole,
  subscribeAskFilm,
  syncAskFilm,
} from "../../../utils/askFilm";
import { mountAskFilmPanelHost, setAskFilmPanelOpen, useAskFilmPanelOpen } from "../../../utils/askFilmPanel";
import { MAX_QUESTION_CHARS, canAsk } from "../../../utils/askFilmPlan";
import { askFilmText } from "../../../utils/askFilmText";
import { formatTime } from "../../../utils/timeUtils";

/**
 * The Ask the film panel's place in the control bar. The panel is opened by
 * its shortcut or from the right-click menu and sits above the bar's right
 * end; the marker gives it the bar to mount in without taking a place among
 * the buttons.
 */
export function AskFilmPanelHost() {
  const open = useAskFilmPanelOpen();
  const controlsVisible = useContext(ControlsVisibilityContext);
  const markerRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!controlsVisible) setAskFilmPanelOpen(false);
  }, [controlsVisible]);

  // The panel can open only while this bar is here, and closes when it goes.
  useEffect(() => mountAskFilmPanelHost(), []);

  return (
    <>
      <span ref={markerRef} hidden />
      {open && <AskFilmPanel anchorRef={markerRef} onClose={() => setAskFilmPanelOpen(false)} />}
    </>
  );
}

interface AskFilmPanelProps {
  anchorRef: RefObject<HTMLElement | null>;
  onClose: () => void;
}

function AskFilmPanel({ anchorRef, onClose }: AskFilmPanelProps) {
  const ask = useSyncExternalStore(subscribeAskFilm, getAskFilmSnapshot);
  const text = askFilmText();
  const [draft, setDraft] = useState(ask.question);

  useEffect(() => void syncAskFilm(), []);

  // The panel is opened to type a question, so the field takes the focus. The panel
  // is hidden until it has been placed, and a hidden field cannot: wait for the frame.
  const focusWhenShown = useCallback((field: HTMLInputElement | null) => {
    if (field) requestAnimationFrame(() => field.focus({ preventScroll: true }));
  }, []);

  // A question forgotten with its film leaves the field too.
  useEffect(() => {
    if (ask.phase === "idle" && !ask.question) setDraft("");
  }, [ask.phase, ask.question]);

  const asking = ask.phase === "asking";

  return (
    <ControlBarPanel
      anchorRef={anchorRef}
      onClose={onClose}
      id="player-ask-film-panel"
      className="ask-film bar-panel--held"
      label={text.name}
      closeLabel={text.close}
      icon={<MessageCircleQuestion size={14} aria-hidden="true" />}
    >
      <form
        className="ask-film__ask"
        onSubmit={(event) => {
          event.preventDefault();
          askFilm(draft);
        }}
      >
        <input
          ref={focusWhenShown}
          type="text"
          className="bar-panel__field"
          value={draft}
          maxLength={MAX_QUESTION_CHARS}
          placeholder={text.placeholder}
          aria-label={text.name}
          autoComplete="off"
          onChange={(event) => setDraft(event.target.value)}
        />
        <button
          type="submit"
          className="track-popover__item ask-film__go"
          disabled={asking || !canAsk(draft)}
          aria-label={text.ask}
        >
          <CornerDownLeft size={15} aria-hidden="true" />
        </button>
      </form>

      {/* Kept above the answer, so the way back is in sight however long the answer is. */}
      {ask.cameFrom !== null && (
        <button type="button" className="track-popover__item bar-panel__action" onClick={() => void goBack()}>
          <Undo2 size={15} aria-hidden="true" />
          <span className="track-popover__item-title">{text.back(formatTime(ask.cameFrom))}</span>
        </button>
      )}

      <div className="ask-film__reply" role="status">
        {asking && (
          <div className="ask-film__wait">
            <span className="ask-film__dots" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
            <span className="ask-film__waiting">{text.asking}</span>
            <button type="button" className="track-popover__item ask-film__cancel" onClick={cancelAsk}>
              <span className="track-popover__item-title">{text.cancel}</span>
            </button>
          </div>
        )}

        {ask.phase === "failed" && <p className="bar-panel__text ask-film__problem">{ask.problem}</p>}

        {ask.phase === "answered" && (
          <>
            <p className="ask-film__answer">{ask.answer}</p>
            {ask.places.length > 0 && (
              <>
                <div className="bar-panel__section">{text.places}</div>
                <div className="ask-film__places">
                  {ask.places.map((place) => {
                    const clock = formatTime(place.at);
                    return (
                      <button
                        key={place.at}
                        type="button"
                        className="track-popover__item ask-film__place"
                        aria-label={`${text.jump(clock)}. ${place.note || place.quote}`}
                        onClick={() => void goToPlace(place)}
                      >
                        <span className="ask-film__clock">{clock}</span>
                        <span className="ask-film__said">
                          <span className="ask-film__note">{place.note || place.quote}</span>
                          {place.note && <span className="ask-film__quote">{place.quote}</span>}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </>
            )}
            <p className="bar-panel__text ask-film__from">
              {ask.until === null ? text.fromWhole : text.fromWatched(formatTime(ask.until))}
            </p>
          </>
        )}
      </div>

      <button
        type="button"
        role="switch"
        aria-checked={ask.whole}
        className="track-popover__item ask-film__whole"
        disabled={asking}
        onClick={() => setAskWhole(!ask.whole)}
      >
        <span className="track-popover__item-title">{text.wholeLabel}</span>
        <span className="ghosts-switch" data-on={ask.whole || undefined} aria-hidden="true" />
      </button>
      <p className="bar-panel__text">{ask.whole ? text.sendsWhole : text.sends}</p>

      <SubqKeySection onlyWhenMissing onSaved={dismissAskProblem} />
    </ControlBarPanel>
  );
}
