import { useState } from "react";
import { MAX_FRAMES } from "../core/sensors/config";
import type { SimVehicle } from "../core/simulation/vehicle";
import { engine } from "../state/engine";
import { configOf } from "../state/sensors";
import { useApp } from "../state/store";
import { Button, NumberField } from "./controls";
import { LuDownload } from "./icons";

/** Exporta lo que miden los sensores como un conjunto de datos. */
export function RecordSensors({ vehicle }: { vehicle: SimVehicle }) {
  const { sensors, recording, recordSensors } = useApp();
  const { rate } = configOf(sensors, vehicle);
  const [start, setStart] = useState<number | null>(null);
  const [seconds, setSeconds] = useState(10);
  const now = Math.round((engine.world?.time ?? 0) * 10) / 10;
  const frames = Math.max(1, Math.min(MAX_FRAMES, Math.round(seconds * rate)));

  return (
    <div className="stack record">
      <div className="columns">
        <NumberField key={`s${start ?? now}`} label="Desde (s)" value={start ?? now} onCommit={setStart} />
        <NumberField key={`d${frames}/${rate}`} label="Segundos" value={frames / rate} onCommit={(n) => setSeconds(n || 1)} />
        <NumberField key={`f${frames}`} label="Fotogramas" value={frames} onCommit={(n) => setSeconds((n || 1) / rate)} />
      </div>
      <Button
        icon={<LuDownload aria-hidden />} disabled={!!recording}
        onClick={() => void recordSensors(vehicle.id, start ?? now, frames)}
      >
        Grabar sensores
      </Button>
      <p className="hint">Repite la simulación desde el principio y descarga un ZIP con imágenes, cajas, lidar y poses. Máximo, {MAX_FRAMES} fotogramas.</p>
    </div>
  );
}
