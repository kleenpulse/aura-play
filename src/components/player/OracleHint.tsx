import { memo, useEffect, useState, useSyncExternalStore } from "react";
import { getOracleSnapshot, goToScene, subscribeOracle } from "../../utils/oracle";
import { oracleText } from "../../utils/oracleText";
import { formatTime } from "../../utils/timeUtils";

interface OracleHintProps {
  /** The control bar is up, so the hint sits above it. */
  lifted: boolean;
  /** Nothing is drawn, for example while the mini player is up. */
  hidden: boolean;
}

/**
 * Aura, The Oracle: a short note while the credits roll, saying that picture
 * comes back after them, with a button that goes there.
 */
export const OracleHint = memo(function OracleHint({ lifted, hidden }: OracleHintProps) {
  const { enabled, sceneAt } = useSyncExternalStore(subscribeOracle, getOracleSnapshot);
  // The last scene named, so the words stay while the note fades out.
  const [named, setNamed] = useState<number | null>(null);
  useEffect(() => {
    if (sceneAt !== null) setNamed(sceneAt);
  }, [sceneAt]);

  const at = sceneAt ?? named;
  if (!enabled || hidden || at === null) return null;
  const on = sceneAt !== null;
  const text = oracleText();
  return (
    <div
      className={`oracle-hint${on ? " oracle-hint--on" : ""}${lifted ? " oracle-hint--lifted" : ""}`}
      role="status"
      aria-hidden={!on}
    >
      <span className="oracle-hint__text">{text.sceneAhead(formatTime(at))}</span>
      <button
        type="button"
        className="oracle-hint__go"
        tabIndex={on ? 0 : -1}
        // The picture under the note pauses on a click; this one is not for it.
        onClick={(event) => {
          event.stopPropagation();
          event.currentTarget.blur();
          goToScene();
        }}
        onDoubleClick={(event) => event.stopPropagation()}
      >
        {text.goToScene}
      </button>
    </div>
  );
});
