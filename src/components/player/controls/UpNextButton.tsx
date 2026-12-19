import { GalleryVerticalEnd } from "lucide-react";
import { toggleUpNext, useUpNextOpen } from "../../../utils/upNextRail";
import { upNextRailText } from "../../../utils/upNextRailText";
import { useUpNextList } from "../upnext/UpNextRail";

/**
 * The up-next button in the control bar: shows and hides the rail of queue
 * cards. Absent when the queue holds nothing else to play.
 */
export function UpNextButton() {
  const open = useUpNextOpen();
  const { available } = useUpNextList();
  const text = upNextRailText();
  if (!available) return null;

  return (
    <button
      type="button"
      id="btn-up-next"
      className={`control-btn up-next-btn ${open ? "control-btn--active" : ""}`}
      aria-label={text.name}
      aria-pressed={open}
      data-tip={open ? text.hide : text.name}
      onClick={toggleUpNext}
    >
      <GalleryVerticalEnd size={18} aria-hidden="true" />
    </button>
  );
}
