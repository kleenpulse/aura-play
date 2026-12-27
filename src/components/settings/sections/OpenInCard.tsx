/** Settings → General → Window: which window a file opened from Windows lands in. */
import { AppWindowMac, RotateCcw } from "lucide-react";
import { DEFAULT_OPEN_IN, OPEN_IN_MODES, useOpenIn, type OpenIn } from "../../../utils/openIn";
import { openInText } from "../../../utils/openInText";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../ui/select";
import { SettingsIcon } from "../components/SettingsIcon";
import { optionBlockHeaderStyle, optionBlockTitleStyle, optionBlockTitleTextStyle, optionCardStyle } from "../components/optionCardStyles";

export function OpenInCard() {
  const t = openInText();
  const [mode, choose] = useOpenIn();
  const isDefault = mode === DEFAULT_OPEN_IN;
  return (
    <div style={optionCardStyle} className="option-card">
      <div style={optionBlockHeaderStyle}>
        <div style={optionBlockTitleStyle}>
          <SettingsIcon>
            <AppWindowMac size={14} className="t-accent" />
          </SettingsIcon>
          <span style={optionBlockTitleTextStyle}>{t.title}</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <button
            type="button"
            onClick={() => choose(DEFAULT_OPEN_IN)}
            className="ui-reset-btn"
            data-reset-hidden={isDefault}
            disabled={isDefault}
            tabIndex={isDefault ? -1 : 0}
            aria-label={t.reset}
          >
            <RotateCcw size={16} />
          </button>
          <Select value={mode} onValueChange={(next) => choose(next as OpenIn)}>
            <SelectTrigger size="sm" aria-label={t.title}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="end">
              {OPEN_IN_MODES.map((item) => (
                <SelectItem key={item} value={item}>
                  {t.mode[item]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
      <span className="t-label-xs" style={{ fontWeight: 400, lineHeight: 1.45 }}>
        {t.hint[mode]}
      </span>
    </div>
  );
}
