import { useEffect, useMemo, useState } from "react";
import { engine } from "../state/engine";
import { useApp } from "../state/store";
import { driverColor, driverName, type CameraMode, type Quality, type ViewMode } from "../state/view";
import { Assumption, Button, IconButton, Segmented, Switch } from "./controls";
import { LuSettings2 } from "./icons";

const CAMERAS: { value: CameraMode; label: string }[] = [
  { value: "free", label: "Libre" }, { value: "chase", label: "Detrás" }, { value: "driver", label: "Conductor" },
];
const QUALITIES: { value: Quality; label: string }[] = [
  { value: "low", label: "Baja" }, { value: "medium", label: "Media" }, { value: "high", label: "Alta" },
];

/** Cambio entre 2D y 3D, cámaras y calidad. */
export function ViewControls() {
  const { view, setView, setCamera, recording, cancelRecording } = useApp();
  const [open, setOpen] = useState(false);
  const is3d = view.mode === "3d";

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest("input, select, textarea") || e.metaKey || e.ctrlKey || e.altKey) return;
      const { view: now } = useApp.getState();
      if (e.key === "v" || e.key === "V") setView({ mode: now.mode === "3d" ? "2d" : "3d" });
      if ((e.key === "c" || e.key === "C") && now.mode === "3d") {
        setCamera(CAMERAS[(CAMERAS.findIndex((c) => c.value === now.camera) + 1) % CAMERAS.length].value);
      }
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [setView, setCamera]);

  return (
    <div className="view-controls">
      <div className="panel bar" role="toolbar" aria-label="Vista">
        <div title="Tecla V">
          <Segmented<ViewMode>
            label="Tipo de vista" value={view.mode} onChange={(mode) => setView({ mode })}
            options={[{ value: "2d", label: "2D" }, { value: "3d", label: "3D" }]}
          />
        </div>
        {is3d && <div title="Tecla C"><Segmented<CameraMode> label="Cámara" value={view.camera} options={CAMERAS} onChange={setCamera} /></div>}
        <IconButton label="Ajustes de la vista" aria-expanded={open} onClick={() => setOpen(!open)}><LuSettings2 /></IconButton>
        {view.fps && <Fps />}
      </div>
      {recording && (
        <div className="panel bar recording" role="status">
          <progress value={recording.progress} aria-label="Grabación" />
          <span>{recording.text}</span>
          <Button tone="quiet" onClick={cancelRecording}>Cancelar</Button>
        </div>
      )}
      {open && (
        <div className="panel settings">
          {is3d && (
            <>
              <Segmented<Quality> label="Calidad" value={view.quality} options={QUALITIES} onChange={(quality) => setView({ quality })} />
              <Switch label="Edificios" checked={view.buildings} onChange={(buildings) => setView({ buildings })} />
              <Switch label="Lluvia y nieve cayendo" checked={view.effects} onChange={(effects) => setView({ effects })} />
            </>
          )}
          <Switch label="Contador de FPS" checked={view.fps} onChange={(fps) => setView({ fps })} />
          {is3d && <Legend />}
          {is3d && <p className="hint">Edificios: Dirección General del Catastro (CC BY 4.0) en las zonas de la galería; OpenStreetMap en las demás.</p>}
          <SignsNote />
          {is3d && <Assumption>La anchura de las aceras, y la altura de los edificios que no constan.</Assumption>}
        </div>
      )}
    </div>
  );
}

function SignsNote() {
  const network = useApp((s) => s.network);
  if (!network?.signs.length) return null;
  return network.surveyedSigns
    ? <p className="hint">Señales verticales: inventario del Ayuntamiento de Madrid (CC BY 4.0). Se ven al acercar el mapa.</p>
    : <Assumption>Aquí no hay inventario de señales: se colocan según las reglas de OpenStreetMap.</Assumption>;
}

function Legend() {
  const drivers = useApp((s) => s.drivers);
  const tick = useApp((s) => s.tick);
  const ids = useMemo(() => {
    void tick;
    return [...new Set((engine.world?.vehicles ?? []).filter((v) => v.isTraffic && v.model.id !== "bicycle").map((v) => v.driverId))];
  }, [tick]);
  if (!ids.length) return null;
  return (
    <ul className="legend" aria-label="Color del tráfico según su modelo">
      {ids.map((id) => <li key={id}><i className="swatch" style={{ background: driverColor(id) }} />{driverName(drivers, id)}</li>)}
    </ul>
  );
}

function Fps() {
  const [fps, setFps] = useState(0);
  useEffect(() => {
    let [frames, since, id] = [0, performance.now(), 0];
    const loop = (now: number) => {
      frames++;
      if (now - since >= 500) {
        setFps(Math.round((frames * 1000) / (now - since)));
        frames = 0;
        since = now;
      }
      id = requestAnimationFrame(loop);
    };
    id = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(id);
  }, []);
  return <output className="fps">{fps} FPS</output>;
}
