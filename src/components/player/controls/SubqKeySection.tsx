import { useEffect, useState } from "react";
import { Trash2 } from "lucide-react";
import { refreshSubqKeyState, removeSubqKey, saveSubqKey, useSubqKeyState } from "../../../utils/subqKey";
import { subqText } from "../../../utils/subqText";

interface SubqKeySectionProps {
  /** Show the section only while there is no key to ask with. */
  onlyWhenMissing?: boolean;
  /** Called once a key has been stored. */
  onSaved?: () => void;
}

/**
 * The SubQ key, inside a control bar panel: where it comes from, a field to
 * paste one into, and a way to remove a saved one.
 */
export function SubqKeySection({ onlyWhenMissing = false, onSaved }: SubqKeySectionProps) {
  const keyState = useSubqKeyState();
  const text = subqText();
  const [draft, setDraft] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => refreshSubqKeyState(), []);

  if (onlyWhenMissing && keyState !== "none") return null;

  const save = async () => {
    if (saving || !draft.trim()) return;
    setSaving(true);
    const failed = await saveSubqKey(draft);
    setSaving(false);
    setProblem(failed);
    // The key is not kept in the interface once it is stored.
    if (!failed) {
      setDraft("");
      onSaved?.();
    }
  };

  return (
    <>
      <div className="bar-panel__section">{text.keySection}</div>
      {keyState === "saved" ? (
        <>
          <p className="bar-panel__text">{text.keySaved}</p>
          <button type="button" className="track-popover__item bar-panel__action" onClick={() => void removeSubqKey()}>
            <Trash2 size={15} aria-hidden="true" />
            <span className="track-popover__item-title">{text.keyRemove}</span>
          </button>
        </>
      ) : (
        <>
          <p className="bar-panel__text">{keyState === "env" ? text.keyFromEnv : text.keyNone}</p>
          <div className="subq-key">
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
              className="track-popover__item subq-key__save"
              disabled={saving || !draft.trim()}
              onClick={() => void save()}
            >
              <span className="track-popover__item-title">{text.keySave}</span>
            </button>
          </div>
          {problem && (
            <p className="bar-panel__text subq-key__problem" role="alert">
              {problem}
            </p>
          )}
        </>
      )}
    </>
  );
}
