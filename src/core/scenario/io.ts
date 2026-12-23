import Papa from "papaparse";
import type { Demand } from "../calibration/demand";
import type { LngLat } from "../geometry/vector";
import type { OsmExtract } from "../network/osm";
import { normalizeSeed } from "../random";
import { VEHICLES, WEATHER, type VehicleTypeId } from "../vehicle/types";
import type { Scenario, VehicleSpec } from "./types";

export const VEHICLE_COLORS = ["#1457a8", "#c2410c", "#0f766e", "#7c3aed", "#be185d", "#a16207"];

/** La hora punta de una zona céntrica ronda los 9.000 veh/h y 550 vehículos a la vez. */
const MAX_FLOW = 12000;
const MAX_VEHICLES = 1000;

export function emptyScenario(extract: OsmExtract, name: string): Scenario {
  return {
    format: "tfg-sim/scenario@1", id: `zona-${Date.now()}`, name, description: "",
    network: { extract }, overrides: {}, vehicles: [],
    traffic: { flow: 600, driver: "normative", maxVehicles: 80, pedestrians: 600, cyclists: 60 }, weather: "dry", seed: 1,
  };
}

const isLngLat = (v: unknown): v is LngLat =>
  Array.isArray(v) && v.length === 2 && v.every((n) => typeof n === "number" && Number.isFinite(n)) &&
  Math.abs(v[0]) <= 180 && Math.abs(v[1]) <= 90;

/** Índices fuera de rango o intensidades negativas darían rutas imposibles sin avisar. */
function parseDemand(d: Partial<Demand> | undefined): Demand | undefined {
  if (d === undefined || d === null) return undefined;
  const { edges, routes } = d;
  const valid = Array.isArray(edges) && edges.length <= 5000 && edges.every((e) => typeof e === "string") &&
    Array.isArray(routes) && routes.length > 0 && routes.length <= 20000 && routes.every((r) =>
    Number.isFinite(r?.flow) && r.flow >= 0 && Array.isArray(r.path) && r.path.length > 0 &&
    r.path.every((i) => Number.isInteger(i) && i >= 0 && i < edges.length));
  if (!valid) throw new Error("La demanda «traffic.demand» no es válida: revisa «edges» y «routes».");
  return { edges, routes: routes.map(({ path, flow }) => ({ path, flow })) };
}

/** Valida un escenario JSON; los errores dicen qué campo está mal. */
export function parseScenario(json: unknown): Scenario {
  const s = json as Partial<Scenario> | null;
  if (s?.format !== "tfg-sim/scenario@1") throw new Error("No es un escenario del simulador (falta format: «tfg-sim/scenario@1»).");
  const network = s.network as Partial<{ url: string; extract: OsmExtract }> | undefined;
  if (typeof network?.url === "string") {
    // Solo redes servidas por la propia aplicación: un escenario ajeno no debe provocar peticiones externas.
    if (!/^networks\/[\w-]+\.json$/.test(network.url)) throw new Error(`Red no permitida: «${network.url}».`);
  } else if (network?.extract?.format !== "tfg-sim/osm@1" || !Array.isArray(network.extract.ways)) {
    throw new Error("El escenario no incluye la red de calles.");
  }
  if (!Array.isArray(s.vehicles)) throw new Error("Falta la lista «vehicles».");
  const vehicles = s.vehicles.map((v, i): VehicleSpec => {
    if (!isLngLat(v.origin) || !isLngLat(v.destination)) throw new Error(`El vehículo ${i + 1} no tiene origen o destino válidos.`);
    if (!(v.type in VEHICLES)) throw new Error(`Tipo de vehículo desconocido: «${v.type}».`);
    return {
      id: String(v.id ?? `v${i + 1}`), name: String(v.name ?? `Vehículo ${i + 1}`), type: v.type,
      driver: String(v.driver ?? "normative"), origin: v.origin, destination: v.destination,
      departAt: Math.max(0, Number(v.departAt) || 0), supervised: v.supervised !== false,
      cruiseSpeed: Number(v.cruiseSpeed) > 0 ? Number(v.cruiseSpeed) : undefined,
      color: /^#[0-9a-f]{6}$/i.test(v.color) ? v.color : VEHICLE_COLORS[i % VEHICLE_COLORS.length],
    };
  });
  if (new Set(vehicles.map((v) => v.id)).size !== vehicles.length) throw new Error("Hay vehículos con el mismo «id».");
  return {
    format: s.format, id: String(s.id ?? "importado"), name: String(s.name ?? "Escenario importado"),
    description: String(s.description ?? ""), network: s.network!, overrides: s.overrides ?? {}, vehicles,
    traffic: {
      flow: Math.min(MAX_FLOW, Math.max(0, Number(s.traffic?.flow) || 0)),
      driver: String(s.traffic?.driver ?? "normative"),
      maxVehicles: Math.min(MAX_VEHICLES, Math.max(1, Number(s.traffic?.maxVehicles) || 80)),
      pedestrians: Math.min(6000, Math.max(0, Number(s.traffic?.pedestrians) || 0)),
      cyclists: Math.min(1000, Math.max(0, Number(s.traffic?.cyclists) || 0)),
      demand: parseDemand(s.traffic?.demand),
      supervised: s.traffic?.supervised === false ? false : undefined,
    },
    weather: s.weather && s.weather in WEATHER ? s.weather : "dry",
    seed: normalizeSeed(s.seed),
    detectors: Array.isArray(s.detectors) ? s.detectors.slice(0, 40).flatMap((d, i) =>
      typeof d?.edgeId === "string" && Number.isFinite(d.s)
        ? [{ id: String(d.id ?? `a${i + 1}`), name: String(d.name ?? `Aforo ${i + 1}`), edgeId: d.edgeId, s: d.s }] : []) : undefined,
    view: s.view && isLngLat(s.view.center) ? s.view : undefined,
  };
}

/**
 * Lee los CSV de la versión original. Guardaban la ruta punto a punto; ahora
 * basta con su principio y su final, y la ruta se recalcula sobre la red.
 */
export function parseLegacyCsv(text: string): { vehicles: VehicleSpec[]; bbox: OsmExtract["bbox"] } {
  const { data } = Papa.parse<Record<string, string>>(text, { header: true, skipEmptyLines: true });
  const vehicles: VehicleSpec[] = [];
  const points: LngLat[] = [];
  for (const row of data) {
    if (row.type !== "car") continue;
    let route: LngLat[] = [];
    try {
      route = (JSON.parse(row.route) as unknown[]).filter(isLngLat);
    } catch {
      continue;
    }
    if (route.length < 2) continue;
    points.push(...route);
    const secondary = row.subtype === "secondary";
    const type: VehicleTypeId = row.subtype === "truck" || row.subtype === "motorcycle" ? row.subtype : "car";
    const n = vehicles.length;
    vehicles.push({
      id: `v${n + 1}`, name: row.id === "main-car" ? "Coche principal" : `Coche ${n + 1}`, type, driver: "normative",
      origin: route[0], destination: route[route.length - 1], departAt: Number(row.creationTime) || 0,
      cruiseSpeed: secondary ? Math.round(Number(row.maxSpeed) * 3.6) || 30 : undefined,
      supervised: true, color: VEHICLE_COLORS[n % VEHICLE_COLORS.length],
    });
  }
  if (!vehicles.length) throw new Error("El CSV no contiene ningún vehículo con ruta.");
  const margin = 0.0015;
  const lngs = points.map((p) => p[0]);
  const lats = points.map((p) => p[1]);
  return {
    vehicles,
    bbox: [Math.min(...lats) - margin, Math.min(...lngs) - margin, Math.max(...lats) + margin, Math.max(...lngs) + margin],
  };
}
