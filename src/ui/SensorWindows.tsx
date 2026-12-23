import { useState } from "react";
import { engine } from "../state/engine";
import { SENSOR_WINDOWS, sensorCanvas, WINDOW_LABELS, type SensorWindow } from "../state/sensors";
import { useApp } from "../state/store";
import { IconButton } from "./controls";
import { LuMaximize2, LuMinimize2, LuX } from "./icons";

/** Lo que ven los sensores del vehículo elegido, en ventanas sobre la vista 3D. */
export function SensorWindows() {
  const { sensors, view, selection, recording, setSensors } = useApp();
  useApp((s) => s.tick);
  const [large, setLarge] = useState<SensorWindow | null>(null);
  const driving = selection?.kind === "vehicle" && engine.world?.vehicles.some((v) => v.id === selection.id);
  if (!sensors.on || view.mode !== "3d" || (!driving && !recording)) return null;
  return (
    <div className="sensor-windows">
      {SENSOR_WINDOWS.filter((w) => sensors.windows[w]).map((w) => (
        <figure key={w} className={large === w ? "large" : undefined}>
          <canvas
            width={480} height={w === "lidar" ? 480 : 270} role="img" aria-label={WINDOW_LABELS[w]}
            ref={(canvas) => {
              if (!canvas) return;
              sensorCanvas.set(w, canvas);
              return () => { sensorCanvas.delete(w); };
            }}
          />
          <figcaption>
            {WINDOW_LABELS[w]}
            <IconButton label={large === w ? "Reducir" : "Ampliar"} onClick={() => setLarge(large === w ? null : w)}>
              {large === w ? <LuMinimize2 /> : <LuMaximize2 />}
            </IconButton>
            <IconButton label="Cerrar ventana" onClick={() => setSensors({ windows: { ...sensors.windows, [w]: false } })}><LuX /></IconButton>
          </figcaption>
        </figure>
      ))}
    </div>
  );
}
