/** Aura: the setting for what "previous" does (the rule is in utils/previousRestart.ts). */
import { useEffect, useState, type CSSProperties } from "react";
import { SkipBack } from "lucide-react";
import { SecondsInput } from "../components/SecondsInput";
import { MAX_PERCENT, MIN_PERCENT, getPreviousRestart, setPreviousRestart } from "../../../utils/previousRestart";
import { previousRestartText } from "../../../utils/previousRestartText";

export function PreviousRestartSetting({ cardStyle }: { cardStyle: CSSProperties }) {
  const [setting, setSetting] = useState(getPreviousRestart);
  // What the field shows. An emptied field reads as 0 and is not saved until it holds a share again.
  const [typed, setTyped] = useState(setting.percent);
  const text = previousRestartText();

  useEffect(() => {
    const sync = () => {
      const stored = getPreviousRestart();
      setSetting(stored);
      setTyped(stored.percent);
    };
    window.addEventListener("l-mpv-settings-changed", sync);
    return () => window.removeEventListener("l-mpv-settings-changed", sync);
  }, []);

  const changePercent = (percent: number) => {
    setTyped(percent);
    if (percent >= MIN_PERCENT) setPreviousRestart({ ...setting, percent });
  };

  return (
    <div style={cardStyle} className="theme-card">
      <label className="option-row">
        <input type="checkbox" className="ui-checkbox" checked={setting.enabled}
          onChange={event => setPreviousRestart({ ...setting, enabled: event.target.checked })} />
        <div className="option-body">
          <div className="row-center row-gap-3">
            <SkipBack size={14} className="t-accent" />
            <span className="t-label">{text.title}</span>
          </div>
          <span className="t-label-xs">{text.desc}</span>
        </div>
      </label>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "var(--space-4)", marginLeft: 28 }}>
        <span className="t-label-xs" style={{ opacity: setting.enabled ? 1 : 0.4 }}>{text.amount}</span>
        <SecondsInput name="previous-restart-percent" label={text.amount} unit="%" value={typed}
          enabled={setting.enabled} maximum={MAX_PERCENT} fallback={setting.percent} onChange={changePercent} />
      </div>
    </div>
  );
}
