/** Aura: the switch that remembers upscaling between starts (kept in utils/keepUpscaling.ts). */
import { setKeepsUpscaling, useKeepsUpscaling } from "../../../utils/keepUpscaling";
import { keepUpscalingText } from "../../../utils/keepUpscalingText";

export function KeepUpscalingSetting() {
  const keeps = useKeepsUpscaling();
  const text = keepUpscalingText();
  return (
    <label className="option-row">
      <input type="checkbox" className="ui-checkbox" checked={keeps}
        onChange={event => setKeepsUpscaling(event.target.checked)} />
      <div className="option-body">
        <span className="t-label">{text.title}</span>
        <span className="t-label-xs">{text.desc}</span>
      </div>
    </label>
  );
}
