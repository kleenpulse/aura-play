import { memo, useSyncExternalStore } from "react";
import type { MouseEvent } from "react";
import { getPreviouslySnapshot, recapNow, subscribePreviously } from "../../utils/previously";
import { previouslyText } from "../../utils/previouslyText";

interface PreviouslyNoteProps {
  /** The control bar is up, so the offer sits above it. */
  lifted: boolean;
  /** Nothing is drawn, for example while the mini player is up. */
  hidden: boolean;
}

/** The picture under these pauses on a click; a click on a button here is not for it. */
function press(event: MouseEvent<HTMLButtonElement>): void {
  event.stopPropagation();
  event.currentTarget.blur();
  recapNow();
}

/**
 * Aura, Previously: the offer of a recap to a viewer who comes back to a
 * film, the word that one is being made, and the card over the film while its
 * clips play. One button each, and all three do what `recapNow` does next.
 */
export const PreviouslyNote = memo(function PreviouslyNote({ lifted, hidden }: PreviouslyNoteProps) {
  const { enabled, offerAway, phase, index, count, note } = useSyncExternalStore(
    subscribePreviously,
    getPreviouslySnapshot,
  );
  if (!enabled || hidden) return null;
  const text = previouslyText();
  const reading = phase === "reading";

  if (phase === "playing") {
    return (
      <div className="previously-card" role="status">
        <div className="previously-card__head">
          <span className="previously-card__label">{text.label}</span>
          <span className="previously-card__dots" role="img" aria-label={text.step(index + 1, count)}>
            {Array.from({ length: count }, (_, dot) => (
              <span
                key={dot}
                className={`previously-card__dot${dot === index ? " previously-card__dot--now" : ""}${
                  dot < index ? " previously-card__dot--done" : ""
                }`}
              />
            ))}
          </span>
          <button
            type="button"
            className="previously-card__skip"
            onClick={press}
            onDoubleClick={(event) => event.stopPropagation()}
          >
            {text.skip}
          </button>
        </div>
        {/* Keyed by the clip, so each note comes in afresh. */}
        {note && (
          <p className="previously-card__note" key={index}>
            {note}
          </p>
        )}
      </div>
    );
  }

  if (!reading && offerAway === null) return null;
  return (
    <div className={`previously-offer${lifted ? " previously-offer--lifted" : ""}`} role="status">
      <span className="previously-offer__text">{reading ? text.reading : text.offer(offerAway ?? 0)}</span>
      <button
        type="button"
        className="previously-offer__go"
        onClick={press}
        onDoubleClick={(event) => event.stopPropagation()}
      >
        {reading ? text.cancel : text.offerGo}
      </button>
    </div>
  );
});
