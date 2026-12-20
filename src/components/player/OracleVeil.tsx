import { memo, useEffect, useState, useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { AmbientLayout } from "../../utils/ambientSettingsUtils";
import { getOracleSnapshot, subscribeOracle } from "../../utils/oracle";
import { pictureBox, type PictureBox } from "../../utils/oraclePlan";
import { oracleText } from "../../utils/oracleText";

interface OracleVeilProps {
  /** Nothing is drawn, for example while the mini player is up. */
  hidden: boolean;
}

/**
 * Aura, The Oracle: a flat grey layer over the picture while a stretch of
 * rapid flashing plays. It pulls white down and black up towards the same
 * grey, so the picture keeps its shapes and loses most of its swing.
 */
export const OracleVeil = memo(function OracleVeil({ hidden }: OracleVeilProps) {
  const { enabled, softening } = useSyncExternalStore(subscribeOracle, getOracleSnapshot);
  const [box, setBox] = useState<PictureBox>(() => pictureBox(null));
  const on = softening && !hidden;

  // The picture's place is asked for when the layer comes on, and again if the window changes under it.
  useEffect(() => {
    if (!on) return;
    let live = true;
    const measure = () => {
      invoke<AmbientLayout>("get_ambient_layout")
        .then((layout) => {
          if (live) setBox(pictureBox(layout));
        })
        .catch(() => undefined);
    };
    measure();
    window.addEventListener("resize", measure);
    return () => {
      live = false;
      window.removeEventListener("resize", measure);
    };
  }, [on]);

  // Mounted whenever the feature is on, so the layer can fade out as well as in.
  if (!enabled || hidden) return null;
  return (
    <div className={`oracle-veil${on ? " oracle-veil--on" : ""}`} aria-hidden="true">
      <div
        className="oracle-veil__picture"
        style={{ left: `${box.left}%`, top: `${box.top}%`, width: `${box.width}%`, height: `${box.height}%` }}
      >
        <div className="oracle-veil__shade" />
        <span className="oracle-veil__label">{oracleText().softened}</span>
      </div>
    </div>
  );
});
