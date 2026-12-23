import type { ExpressionSpecification, Map as MapLibre, GeoJSONSource, LineLayerSpecification } from "maplibre-gl";
import type { RoadNetwork } from "../core/network/types";
import { arrowPolygons, laneArrows } from "../core/scene/markings";

const ROAD = "#d9dee5";
const EDGE = "#aeb7c3";
const JUNCTION = "#d3d9e1";

const EMPTY = { type: "FeatureCollection" as const, features: [] };

/** Convierte metros en píxeles a cualquier zoom, para que los carriles tengan su ancho real. */
function metres(property: ExpressionSpecification | number, latitude: number): ExpressionSpecification {
  const perPixel = (40_075_016.686 * Math.cos((latitude * Math.PI) / 180)) / 512;
  return ["interpolate", ["exponential", 2], ["zoom"], 10, ["*", property, 2 ** 10 / perPixel], 22, ["*", property, 2 ** 22 / perPixel]];
}

export function addRoadLayers(map: MapLibre) {
  map.addSource("lanes", { type: "geojson", data: EMPTY });
  map.addSource("connectors", { type: "geojson", data: EMPTY });
  map.addSource("markings", { type: "geojson", data: EMPTY });
  map.addSource("arrows", { type: "geojson", data: EMPTY });
  // Bajo los rótulos del mapa base, para que se sigan leyendo los nombres de calle.
  const firstLabel = map.getStyle().layers.find((l) => l.type === "symbol")?.id;
  const line = (id: string, source: string, paint: LineLayerSpecification["paint"], cap: "round" | "butt" = "butt") =>
    map.addLayer({ id, source, type: "line", minzoom: 13, layout: { "line-cap": cap, "line-join": "round" }, paint }, firstLabel);
  line("lane-edge", "lanes", { "line-color": EDGE });
  line("connector-fill", "connectors", { "line-color": JUNCTION });
  line("lane-fill", "lanes", { "line-color": ROAD });
  line("lane-marking", "markings", { "line-color": "#ffffff", "line-dasharray": [14, 14] });
  map.addLayer({ id: "lane-arrows", source: "arrows", type: "fill", minzoom: 16.5, paint: { "fill-color": "#ffffff" } }, firstLabel);
}

export function showNetwork(map: MapLibre, net: RoadNetwork) {
  const feature = (points: { x: number; y: number }[], properties: Record<string, number>) => ({
    type: "Feature" as const, properties,
    geometry: { type: "LineString" as const, coordinates: points.map((p) => net.projection.toLngLat(p)) },
  });
  const set = (id: string, features: ReturnType<typeof feature>[]) =>
    map.getSource<GeoJSONSource>(id)?.setData({ type: "FeatureCollection", features });

  set("lanes", net.lanes.map((l) => feature(l.path.points, { width: l.width })));
  set("connectors", [...net.junctions.values()].flatMap((j) =>
    j.connectors.filter((c) => c.turn !== "uturn").map((c) => feature(c.path.points, { width: c.from.width }))));
  set("markings", net.lanes
    .filter((l) => l.index < l.edge.lanes.length - 1 && l.path.length > 8)
    .map((l) => feature(l.path.offset(l.width / 2).points, {})));

  map.getSource<GeoJSONSource>("arrows")?.setData({
    type: "FeatureCollection",
    features: laneArrows(net).map((arrow) => ({
      type: "Feature" as const, properties: {},
      geometry: {
        type: "MultiPolygon" as const,
        coordinates: arrowPolygons(arrow).map((p) => [[...p, p[0]].map((q) => net.projection.toLngLat(q))]),
      },
    })),
  });

  const latitude = net.projection.origin[1];
  map.setPaintProperty("lane-edge", "line-width", metres(["+", ["get", "width"], 0.7], latitude));
  map.setPaintProperty("lane-fill", "line-width", metres(["get", "width"], latitude));
  map.setPaintProperty("connector-fill", "line-width", metres(["get", "width"], latitude));
  map.setPaintProperty("lane-marking", "line-width", metres(0.14, latitude));
}
