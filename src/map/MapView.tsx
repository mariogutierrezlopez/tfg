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
import { viewRef } from "./viewRef";
import type { View3D } from "../view3d/view";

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
      maxPitch: 0, attributionControl: { compact: true },
    });
    mapRef.current = map;
    map.addControl(new NavigationControl({ visualizePitch: false }), "bottom-right");
    map.addControl(new ScaleControl({ maxWidth: 90 }), "bottom-right");
    const overlay = new Overlay(map);
    let ready = false;
    let shownNetwork: unknown = null;
    let shownScenario: unknown = null;
    let view3d: View3D | null = null;
    let loading = false;

    /** El código del 3D se descarga la primera vez que se pide. */
    const syncView = () => {
      const { view, network, setView, notify } = useApp.getState();
      const on = view.mode === "3d";
      if (on && !view3d) {
        if (loading || !ready || !network) return;
        loading = true;
        import("../view3d/view").then(({ View3D }) => {
          viewRef.current = view3d = new View3D(map);
          syncView();
        }).catch((e) => {
          setView({ mode: "2d" });
          notify(e instanceof Error ? e.message : String(e), "error");
        }).finally(() => { loading = false; });
        return;
      }
      if (!view3d) return;
      if (on && network) view3d.setNetwork(network);
      overlay.visible = !on;
      void view3d.setActive(on);
    };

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
      syncView();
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
    // El navegador puede retirar la tarjeta gráfica. El mapa se recupera solo; la vista 3D hay que rehacerla.
    map.on("webglcontextlost", () => {
      if (!view3d) return;
      view3d.dispose();
      viewRef.current = view3d = null;
      overlay.visible = true;
      const { view, setView, notify } = useApp.getState();
      if (view.mode === "3d") {
        setView({ mode: "2d" });
        notify("La tarjeta gráfica se ha reiniciado y se ha pasado a 2D. Ya puedes volver al 3D.", "error");
      }
    });
    const unsubscribe = useApp.subscribe(sync);
    sync();

    const pick = (p: { x: number; y: number }) => (useApp.getState().view.mode === "3d" && view3d ? view3d.pick(p) : overlay.pick(p));

    map.on("move", () => moved.current(map));
    map.on("dragstart", () => useApp.getState().setFollow(false));
    map.on("mousemove", (e) => {
      const adding = useApp.getState().tool.kind !== "select";
      overlay.hover = adding ? e.point : null;
      map.getCanvas().style.cursor = adding ? "crosshair" : pick(e.point) ? "pointer" : "";
    });
    map.on("click", (e) => {
      const app = useApp.getState();
      if (app.tool.kind === "select") {
        const found = pick(e.point);
        // Con la cámara en un coche, un clic en vacío no lo suelta.
        if (found || app.view.mode === "2d" || app.view.camera === "free") app.select(found);
        return;
      }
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
    let failed = false;
    const loop = (now: number) => {
      // Lo primero: un error suelto no puede dejar la pantalla parada para siempre.
      frame = requestAnimationFrame(loop);
      try {
        engine.frame(now);
        const { follow, selection, network } = useApp.getState();
        // Mientras se gira o se acerca el mapa a mano no se recoloca: cortaría el gesto.
        if (follow && network && selection?.kind === "vehicle" && !map.isZooming() && !map.isRotating()) {
          const v = engine.world?.vehicles.find((x) => x.id === selection.id);
          if (v) map.setCenter(network.projection.toLngLat(engine.pose(v)));
        }
        if (useApp.getState().view.mode === "3d" && view3d) view3d.frame(now);
        else overlay.draw();
      } catch (e) {
        if (!failed) console.error("Error al dibujar", e);
        failed = true;
      }
    };
    frame = requestAnimationFrame(loop);

    return () => {
      cancelAnimationFrame(frame);
      unsubscribe();
      view3d?.dispose();
      viewRef.current = null;
      overlay.destroy();
      map.remove();
      mapRef.current = null;
    };
  }, []);

  return <div ref={container} className="map" aria-label="Mapa de la simulación" />;
}
