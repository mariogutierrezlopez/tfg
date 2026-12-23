import type { Map as MapLibre } from "maplibre-gl";
import { useCallback, useEffect, useRef, useState } from "react";
import { mapRef } from "../map/mapRef";
import { MapView } from "../map/MapView";
import { useApp, type Tab } from "../state/store";
import { ApproachInspector } from "./ApproachInspector";
import { ComparePanel } from "./ComparePanel";
import { Button, IconButton } from "./controls";
import { LuDownload, LuX } from "./icons";
import { LogPanel } from "./LogPanel";
import { MetricsPanel } from "./MetricsPanel";
import { ModelsPanel } from "./ModelsPanel";
import { Playback } from "./Playback";
import { ScenarioPanel } from "./ScenarioPanel";
import { SearchBox } from "./SearchBox";
import { SensorWindows } from "./SensorWindows";
import { ViewControls } from "./ViewControls";
import { VehicleInspector } from "./VehicleInspector";
import "./styles.css";

const TABS: { id: Tab; label: string }[] = [
  { id: "scenario", label: "Escenario" }, { id: "models", label: "Modelos" }, { id: "metrics", label: "Métricas" },
  { id: "compare", label: "Comparar" }, { id: "log", label: "Registro" },
];
const PANELS = { scenario: ScenarioPanel, models: ModelsPanel, metrics: MetricsPanel, compare: ComparePanel, log: LogPanel };

export function App() {
  const { tab, setTab, selection, tool, setTool, busy, notice, init, openArea, view, sensors } = useApp();
  // Con la cámara en un coche o las ventanas de los sensores abiertas, ese sitio está ocupado.
  const riding = view.mode === "3d" && (view.camera !== "free" || (sensors.on && selection?.kind === "vehicle"));
  const [outside, setOutside] = useState<"no" | "far" | "ready">("no");
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void init();
  }, [init]);

  const onMove = useCallback((map: MapLibre) => {
    const { network } = useApp.getState();
    if (!network) return;
    const [[w, s], [e, n]] = network.bounds;
    const { lng, lat } = map.getCenter();
    setOutside(lng > w && lng < e && lat > s && lat < n ? "no" : map.getZoom() >= 14 ? "ready" : "far");
  }, []);

  const loadHere = () => {
    const b = mapRef.current!.getBounds();
    void openArea([b.getSouth(), b.getWest(), b.getNorth(), b.getEast()]).then(() => setOutside("no"));
  };
  const Panel = PANELS[tab];

  return (
    <main>
      <MapView onMove={onMove} />

      <aside className="sidebar panel" aria-label="Configuración">
        <SearchBox />
        <nav role="tablist" aria-label="Secciones">
          {TABS.map((t) => (
            <button key={t.id} type="button" role="tab" id={`tab-${t.id}`} aria-selected={tab === t.id} aria-controls="tab-panel" onClick={() => setTab(t.id)}>
              {t.label}
            </button>
          ))}
        </nav>
        <div className="scroll" role="tabpanel" id="tab-panel" aria-labelledby={`tab-${tab}`}><Panel /></div>
      </aside>

      {selection && (
        <aside className="inspector panel" aria-label="Detalle de la selección">
          <div className="scroll">
            {selection.kind === "vehicle"
              ? <VehicleInspector key={selection.id} id={selection.id} />
              : <ApproachInspector key={selection.edgeId} edgeId={selection.edgeId} />}
          </div>
        </aside>
      )}

      <div className="top">
        {busy && <p className="bubble" role="status"><span className="spinner" aria-hidden />{busy}…</p>}
        {!busy && tool.kind === "add-vehicle" && (
          <p className="bubble" role="status">
            {tool.origin ? "Ahora haz clic en la llegada" : "Haz clic en la calle de salida"}
            <Button tone="quiet" onClick={() => setTool({ kind: "select" })}>Cancelar</Button>
          </p>
        )}
        {!busy && tool.kind === "add-detector" && (
          <p className="bubble" role="status">
            Haz clic en la calle que quieras aforar
            <Button tone="quiet" onClick={() => setTool({ kind: "select" })}>Cancelar</Button>
          </p>
        )}
        {!busy && !riding && outside === "ready" && tool.kind === "select" && (
          <Button tone="primary" icon={<LuDownload aria-hidden />} onClick={loadHere}>Simular esta zona</Button>
        )}
        {!busy && !riding && outside === "far" && <p className="bubble">Acércate más para simular una zona nueva</p>}
      </div>

      <SensorWindows />
      <ViewControls />
      <Playback />
      {notice && <Notice key={notice.id} />}
    </main>
  );
}

function Notice() {
  const notice = useApp((s) => s.notice)!;
  const [open, setOpen] = useState(true);
  useEffect(() => {
    if (notice.tone === "error") return;
    const timer = setTimeout(() => setOpen(false), 5000);
    return () => clearTimeout(timer);
  }, [notice]);
  if (!open) return null;
  return (
    <div className={`notice ${notice.tone}`} role={notice.tone === "error" ? "alert" : "status"}>
      <p>{notice.text}</p>
      <IconButton label="Cerrar aviso" onClick={() => setOpen(false)}><LuX /></IconButton>
    </div>
  );
}
