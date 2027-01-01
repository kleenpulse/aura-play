/** Aura: the switch for the two tabs of the Videos page (kept in utils/videoTabs.ts). */
import type { CSSProperties } from "react";
import { Folders } from "lucide-react";
import { setVideoTabsShown, useVideoTabs } from "../../../utils/videoTabs";
import { videoTabsText } from "../../../utils/videoTabsText";

export function VideoTabsSetting({ cardStyle }: { cardStyle: CSSProperties }) {
  const shown = useVideoTabs();
  const text = videoTabsText();
  return (
    <div style={cardStyle} className="theme-card">
      <label className="option-row">
        <input type="checkbox" className="ui-checkbox" checked={shown}
          onChange={event => setVideoTabsShown(event.target.checked)} />
        <div className="option-body">
          <div className="row-center row-gap-3">
            <Folders size={14} className="t-accent" />
            <span className="t-label">{text.title}</span>
          </div>
          <span className="t-label-xs">{text.desc}</span>
        </div>
      </label>
    </div>
  );
}
