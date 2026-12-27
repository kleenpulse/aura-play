/**
 * Settings → General → Window: whether the window keeps the size the user
 * gives it (the default) or fits itself to each video, and which window a
 * file opened from Windows lands in.
 */
import { AppWindow, RotateCcw, Scaling } from "lucide-react";
import { useTranslation } from "../../../i18n/LanguageContext";
import { DEFAULT_WINDOW_SIZE_MODE, setWindowSizeMode, useWindowSizeMode, type WindowSizeMode } from "../../../utils/windowMemory";
import { windowSizeText } from "../../../utils/windowSizeText";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../ui/select";
import { AccordionSection } from "../components/AccordionSection";
import { SettingsIcon } from "../components/SettingsIcon";
import { OpenInCard } from "./OpenInCard";
import { optionBlockHeaderStyle, optionBlockTitleStyle, optionBlockTitleTextStyle, optionCardStyle } from "../components/optionCardStyles";

const MODES: WindowSizeMode[] = ["remember", "fit"];

export function WindowSizeSection({ isOpen, onToggle }: { isOpen: boolean; onToggle: () => void }) {
  useTranslation();
  const t = windowSizeText();
  const mode = useWindowSizeMode();
  const isDefault = mode === DEFAULT_WINDOW_SIZE_MODE;
  return (
    <AccordionSection isOpen={isOpen} onToggle={onToggle} icon={<AppWindow size={18} />} title={t.section}>
      <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-6)" }}>
        <div style={optionCardStyle} className="option-card">
          <div style={optionBlockHeaderStyle}>
            <div style={optionBlockTitleStyle}>
              <SettingsIcon>
                <Scaling size={14} className="t-accent" />
              </SettingsIcon>
              <span style={optionBlockTitleTextStyle}>{t.title}</span>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <button
                type="button"
                onClick={() => void setWindowSizeMode(DEFAULT_WINDOW_SIZE_MODE)}
                className="ui-reset-btn"
                data-reset-hidden={isDefault}
                disabled={isDefault}
                tabIndex={isDefault ? -1 : 0}
                aria-label={t.reset}
              >
                <RotateCcw size={16} />
              </button>
              <Select value={mode} onValueChange={(next) => void setWindowSizeMode(next as WindowSizeMode)}>
                <SelectTrigger size="sm" aria-label={t.title}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent align="end">
                  {MODES.map((item) => (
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
        <OpenInCard />
      </div>
    </AccordionSection>
  );
}
