import { Map as MapLibre, NavigationControl, ScaleControl, setWorkerUrl } from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useRef } from "react";
import { bboxCenter } from "../core/network/osm";
import type { LngLat } from "../core/geometry/vector";
import { nearestLanes } from "../core/network/routing";
import { engine } from "../state/engine";
import { useApp } from "../state/store";
import { mapRef } from "./mapRef";
import { Overlay } from "./overlay";
import { addRoadLayers, showNetwork } from "./roads";

// Sin esto, la versión compilada busca el worker donde no está.
setWorkerUrl(workerUrl);

const STYLE = import.meta.env.VITE_MAP_STYLE_URL || "https://tiles.openfreemap.org/styles/positron";
/** Si el mapa base no carga, la simulación se sigue viendo sobre un fondo liso. */
const PLAIN_STYLE = {
  version: 8 as const, sources: {},
  layers: [{ id: "background", type: "background" as const, paint: { "background-color": "#eef0f3" } }],
};

export function MapView({ onMove }: { onMove: (map: MapLibre) => void }) {
  const container = useRef<HTMLDivElement>(null);
  const moved = useRef(onMove);
  useEffect(() => {
    moved.current = onMove;
  }, [onMove]);

  useEffect(() => {
    const map = new MapLibre({
      container: container.current!, style: STYLE, center: [-3.68, 40.425], zoom: 16, maxZoom: 21, minZoom: 3,
      maxPitch: 0, pitchWithRotate: false, attributionControl: { compact: true },
    });
    mapRef.current = map;
    map.addControl(new NavigationControl({ visualizePitch: false }), "bottom-right");
    map.addControl(new ScaleControl({ maxWidth: 90 }), "bottom-right");
    const overlay = new Overlay(map);
    let ready = false;
    let shownNetwork: unknown = null;
    let shownScenario: unknown = null;

    const sync = () => {
      const { network, scenario } = useApp.getState();
      if (!network || !scenario) return;
      if (shownScenario !== scenario.id) {
        shownScenario = scenario.id;
        const view = scenario.view;
        const bbox = "extract" in scenario.network ? scenario.network.extract.bbox : null;
        map.jumpTo(view ?? { center: bbox ? bboxCenter(bbox) : network.projection.origin, zoom: 16.4 });
      }
      if (ready && shownNetwork !== network) {
        shownNetwork = network;
        showNetwork(map, network);
      }
    };
    const start = () => {
      if (ready) return;
      ready = true;
      addRoadLayers(map);
      sync();
    };
    map.on("style.load", start);
    map.on("error", (e) => {
      // Solo si falla el estilo: una tesela suelta no justifica perder el mapa.
      if (!ready && !map.isStyleLoaded()) {
        console.warn("Mapa base no disponible", e.error);
        map.setStyle(PLAIN_STYLE);
      }
    });
    const unsubscribe = useApp.subscribe(sync);
    sync();

    map.on("move", () => moved.current(map));
    map.on("dragstart", () => useApp.getState().setFollow(false));
    map.on("mousemove", (e) => {
      const adding = useApp.getState().tool.kind !== "select";
      overlay.hover = adding ? e.point : null;
      map.getCanvas().style.cursor = adding ? "crosshair" : overlay.pick(e.point) ? "pointer" : "";
    });
    map.on("click", (e) => {
      const app = useApp.getState();
      if (app.tool.kind === "select") return app.select(overlay.pick(e.point));
      const point = e.lngLat.toArray() as LngLat;
      const { network } = app;
      if (!network || !nearestLanes(network, network.projection.toLocal(point), 30).length) {
        return app.notify("Ahí no hay ninguna calle cargada. Haz clic sobre una calzada.", "error");
      }
      if (app.tool.kind === "add-detector") app.addDetector(point);
      else if (app.tool.origin) app.addVehicle(app.tool.origin, point);
      else app.setTool({ kind: "add-vehicle", origin: point });
    });

    let frame = 0;
    const loop = (now: number) => {
      engine.frame(now);
      const { follow, selection, network } = useApp.getState();
      if (follow && network && selection?.kind === "vehicle") {
        const v = engine.world?.vehicles.find((x) => x.id === selection.id);
        if (v) map.setCenter(network.projection.toLngLat(engine.pose(v)));
      }
      overlay.draw();
      frame = requestAnimationFrame(loop);
    };
    frame = requestAnimationFrame(loop);

    return () => {
      cancelAnimationFrame(frame);
      unsubscribe();
      overlay.destroy();
      map.remove();
      mapRef.current = null;
    };
  }, []);

  return <div ref={container} className="map" aria-label="Mapa de la simulación" />;
}
