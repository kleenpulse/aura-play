/** Aura: the upscaling switch in the control bar (utils/upscalingSwitch.ts). Lit while this window upscales. */
import { Sparkles } from "lucide-react";
import { toggleUpscaling, useUpscalingHere } from "../../../utils/upscalingSwitch";
import { upscalingSwitchText } from "../../../utils/upscalingSwitchText";

export function UpscaleButton() {
  const on = useUpscalingHere();
  const text = upscalingSwitchText();
  return (
    <button
      type="button"
      id="btn-upscale"
      className={`control-btn ${on ? "control-btn--active" : ""}`}
      aria-label={text.name}
      aria-pressed={on}
      data-tip={on ? text.turnOff : text.turnOn}
      onClick={() => void toggleUpscaling()}
    >
      <Sparkles size={18} aria-hidden="true" />
    </button>
  );
}
