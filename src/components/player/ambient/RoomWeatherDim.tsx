import { memo } from "react";
import type { AmbientLayout } from "../../../utils/ambientSettingsUtils";
import { dimAlpha, dimBars } from "./roomWeather";

interface RoomWeatherDimProps {
  layout: AmbientLayout | null;
  /** Brightness of the fill next to the picture, percent. */
  level: number;
}

/** Aura, Room weather: brings the light in the bars below the picture. */
export const RoomWeatherDim = memo(function RoomWeatherDim({ layout, level }: RoomWeatherDimProps) {
  const alpha = dimAlpha(level);
  if (alpha <= 0) return null;
  return (
    <>
      {dimBars(layout).map((bar) => (
        <div
          key={bar.side}
          className="room-weather-dim"
          style={{
            position: "absolute",
            left: `${bar.left}%`,
            top: `${bar.top}%`,
            width: `${bar.width}%`,
            height: `${bar.height}%`,
            background: `rgba(0, 0, 0, ${alpha})`,
          }}
        />
      ))}
    </>
  );
});
