import { readFileSync } from "node:fs";
import { DriverRegistry } from "../src/core/drivers/registry";
import type { Observation } from "../src/core/drivers/types";
import { buildNetwork } from "../src/core/network/build";
import type { OsmExtract } from "../src/core/network/osm";
import type { NetworkOverrides, RoadNetwork } from "../src/core/network/types";
import { emptyScenario, parseScenario } from "../src/core/scenario/io";
import type { Scenario, VehicleSpec } from "../src/core/scenario/types";
import { World } from "../src/core/simulation/world";

const read = (path: string) => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), "utf8"));
export const readJson = read;

const LAT = 40;
const LON = -3;
const K = 111_319.49;
export const ll = (x: number, y: number): [number, number] => [LON + x / (K * Math.cos((LAT * Math.PI) / 180)), LAT + y / K];

/** Red de juguete: nodos en metros y calles como listas de nodos. */
export function toy(
  nodes: Record<number, [number, number, Record<string, string>?]>,
  ways: { id: number; nodes: number[]; tags?: Record<string, string> }[],
  restrictions: OsmExtract["restrictions"] = [],
): OsmExtract {
  return {
    format: "tfg-sim/osm@1", bbox: [LAT - 0.01, LON - 0.01, LAT + 0.01, LON + 0.01], restrictions,
    nodes: Object.entries(nodes).map(([id, [x, y, tags]]) => {
      const [lon, lat] = ll(x, y);
      return { id: Number(id), lat, lon, ...(tags && { tags }) };
    }),
    ways: ways.map((w) => ({ ...w, tags: { highway: "secondary", ...w.tags } })),
  };
}

/** Cruce en cruz: 1 oeste, 2 centro, 3 este, 4 sur, 5 norte. */
export const cross = (main: Record<string, string> = {}, side: Record<string, string> = {}) => toy(
  { 1: [-200, 0], 2: [0, 0], 3: [200, 0], 4: [0, -200], 5: [0, 200] },
  [{ id: 10, nodes: [1, 2, 3], tags: main }, { id: 20, nodes: [4, 2, 5], tags: { highway: "residential", ...side } }],
);

export const edgeBetween = (net: RoadNetwork, from: number, to: number) => {
  const e = [...net.edges.values()].find((x) => x.from === String(from) && x.to === String(to));
  if (!e) throw new Error(`No hay tramo ${from}>${to}`);
  return e;
};

export const vehicle = (id: string, origin: [number, number], destination: [number, number], extra: Partial<VehicleSpec> = {}): VehicleSpec => ({
  id, name: id, type: "car", driver: "normative", origin: ll(...origin), destination: ll(...destination),
  departAt: 0, supervised: true, color: "#000000", ...extra,
});

export function worldOf(extract: OsmExtract, vehicles: VehicleSpec[], o: Partial<Scenario> = {}, registry = new DriverRegistry()) {
  const overrides: NetworkOverrides = o.overrides ?? {};
  const scenario: Scenario = { ...emptyScenario(extract, "prueba"), vehicles, traffic: { flow: 0, driver: "normative", maxVehicles: 80 }, ...o };
  return new World(buildNetwork(extract, overrides), scenario, registry);
}

export function gallery(id: string, patch: Partial<Scenario> = {}, registry = new DriverRegistry()) {
  const scenario = { ...parseScenario(read(`public/scenarios/${id}.json`)), ...patch };
  const extract = read(`public/${(scenario.network as { url: string }).url}`) as OsmExtract;
  return new World(buildNetwork(extract, scenario.overrides), scenario, registry);
}

export function run(world: World, seconds: number, each?: () => void) {
  const end = world.time + seconds;
  while (world.time < end - 1e-6) {
    if (world.tick() instanceof Promise) throw new Error("Se esperaba una simulación síncrona");
    each?.();
  }
}

export const observation = (patch: Partial<Observation> = {}): Observation => ({
  time: 0, speed: 10, accel: 0, speedLimit: 13.9, recommendedSpeed: 13.9, laneIndex: 0, laneCount: 1, lateralOffset: 0,
  headingError: 0, curvature: 0, leader: null,
  left: { exists: false, offRoute: true, front: null, rear: null }, right: { exists: false, offRoute: true, front: null, rear: null },
  junction: {
    distance: Infinity, control: "none", signal: null, signalRemaining: 0, turn: "straight", entersRoundabout: false,
    conflictTime: Infinity, conflictOccupied: false,
  },
  hold: null, routeShift: 0, routeShiftDistance: Infinity, inRoundabout: false,
  roundabout: { left: false, center: false, right: false, innerLane: false, outerLane: false }, nearby: [], roadOffset: 0,
  ...patch,
});
