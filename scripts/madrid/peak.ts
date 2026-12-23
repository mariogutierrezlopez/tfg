/** Una hora de una zona: medidas de Madrid, demanda y una simulación comparable con los sensores. */
import { readFileSync } from "node:fs";
import { candidateRoutes, demandTotal, estimateDemand, packDemand, type Demand, type MovementCap } from "../../src/core/calibration/demand";
import type { FitPoint } from "../../src/core/calibration/geh";
import { criticalGroups, saturationDegree, signalPlan } from "../../src/core/calibration/webster";
import { NormativeDriver, type DrivingStyle } from "../../src/core/drivers/normative";
import { DriverRegistry } from "../../src/core/drivers/registry";
import { buildNetwork } from "../../src/core/network/build";
import type { OsmExtract } from "../../src/core/network/osm";
import type { Edge, RoadNetwork, SignalTiming } from "../../src/core/network/types";
import type { Scenario } from "../../src/core/scenario/types";
import { World } from "../../src/core/simulation/world";
import { HOURS, partial, place, readHours, readSensors, type PlacedSensor } from "./sensors";

export type Role = "calibration" | "validation";
export interface Station extends PlacedSensor {
  role: Role;
  /** veh/h de media en los días con los que se calibra y en los reservados. */
  observed: number;
  reserved: number;
}
export type Timings = Record<string, Partial<SignalTiming>>;
export interface Trial { style: DrivingStyle; demand: Demand; timings: Timings; seed: number; warmUp: number; seconds: number }
export interface Outcome {
  flows: Record<string, number>;
  speed: number; waiting: number; gridlocks: number; collisions: number; infractions: number;
}

export const ZONE = "goya";
export const readZone = () => JSON.parse(readFileSync(`public/networks/${ZONE}.json`, "utf8")) as OsmExtract;

/** Uno de cada cuatro sensores (por orden de identificador) y uno de cada dos días no se usan para calibrar. */
export async function readStations(osm: OsmExtract, net: RoadNetwork, hour = HOURS.peak): Promise<{ stations: Station[]; days: Record<Role, string[]> }> {
  const placed = readSensors(osm.bbox).filter((s) => !partial(s)).map((s) => place(net, s))
    .filter((p): p is PlacedSensor => typeof p !== "string" && !net.edges.get(p.edgeId)!.name.startsWith("Túnel"))
    .sort((a, b) => Number(a.id) - Number(b.id));
  const hours = await readHours(ZONE, placed.map((p) => p.id), hour);
  const all = [...new Set(placed.flatMap((p) => Object.keys(hours[p.id] ?? {})))].sort();
  const days = { calibration: all.filter((_, i) => i % 2 === 0), validation: all.filter((_, i) => i % 2 === 1) };
  const mean = (id: string, of: string[]) => {
    const q = of.flatMap((d) => hours[id]?.[d] ?? []);
    return q.length ? q.reduce((a, b) => a + b) / q.length : NaN;
  };
  const stations = placed.map((p, i) => ({
    ...p, role: (i % 4 === 2 ? "validation" : "calibration") as Role,
    observed: mean(p.id, days.calibration), reserved: mean(p.id, days.validation),
  })).filter((s) => Number.isFinite(s.observed) && Number.isFinite(s.reserved));
  return { stations, days };
}

const importance = (e: Edge) => e.lanes.length * e.rank ** 2;

/** Parte de la capacidad de un semáforo que puede usar la demanda: más arriba, la cola crece sin parar. */
const MAX_DEGREE = 0.9;

/**
 * Demanda que reproduce `target` (veh/h por sensor) y semáforos para ella. Se
 * buscan a la vez: donde un grupo de carriles no da abasto ni con su mejor
 * verde, esos viajes pasan a otras rutas que también cuadran con los aforos.
 */
export function plan(net: RoadNetwork, routes: Edge[][], stations: Station[], target: (s: Station) => number): { demand: Demand; timings: Timings; worst: number } {
  const caps = new Map<string, MovementCap>();
  for (let round = 0; ; round++) {
    const flows = estimateDemand(routes, stations.map((s) => ({ edgeId: s.edgeId, flow: target(s) })),
      (r) => importance(r[0]) * importance(r[r.length - 1]),
      // Sin sensor, una calle no pasa de lo que cabe en ella.
      { capacity: (e) => e.lanes.length * (e.control.kind === "none" ? 900 : 500), movements: [...caps.values()] });
    const timings = signalPlan(net, flows);
    const degrees = saturationDegree(net, criticalGroups(flows), timings);
    const worst = Math.max(...degrees.map((d) => d.degree));
    if (worst <= MAX_DEGREE + 0.02 || round === 12) return { demand: packDemand(flows, 2), timings, worst };
    for (const { group, degree } of degrees) {
      if (degree <= MAX_DEGREE) continue;
      const key = [group.edge.id, ...[...group.next].sort()].join("|");
      caps.set(key, { edgeId: group.edge.id, next: group.next, limit: (group.flow * MAX_DEGREE) / degree });
    }
  }
}
export { candidateRoutes };

export function hourScenario(osm: OsmExtract, stations: PlacedSensor[], t: Pick<Trial, "demand" | "timings" | "seed">, driver: string): Scenario {
  return {
    format: "tfg-sim/scenario@1", id: ZONE, name: "", description: "",
    network: { extract: osm }, overrides: { timings: t.timings }, vehicles: [], weather: "dry", seed: t.seed,
    traffic: { flow: Math.round(demandTotal(t.demand)), demand: t.demand, driver, maxVehicles: 1000, pedestrians: 0, cyclists: 0 },
    detectors: stations.map(({ id, name, edgeId, s }) => ({ id, name, edgeId, s })),
  } as Scenario;
}

export function simulate(t: Trial, stations: PlacedSensor[]): Outcome {
  const osm = readZone();
  const drivers = new DriverRegistry();
  drivers.add({ id: "trial", name: "", kind: "builtin", description: "", create: () => new NormativeDriver(t.style) });
  const world = new World(buildNetwork(osm, { timings: t.timings }), hourScenario(osm, stations, t, "trial"), drivers);
  while (world.time < t.warmUp - 1e-6) world.tick();
  world.monitor.restart(world.time);
  while (world.time < t.warmUp + t.seconds - 1e-6) world.tick();
  const m = world.monitor.metrics();
  return {
    flows: Object.fromEntries(m.detectors.map((d) => [d.id, d.flow])),
    speed: m.meanSpeedKmh ?? 0, waiting: m.waiting, gridlocks: m.gridlocks, collisions: m.collisions, infractions: m.infractions,
  };
}

/** Media de varias semillas: juntas equivalen a una observación más larga. */
export const averageFlow = (runs: Outcome[], id: string) => runs.reduce((a, r) => a + r.flows[id], 0) / runs.length;
export const points = (stations: Station[], runs: Outcome[], role: Role, observed: "observed" | "reserved" = "observed"): FitPoint[] =>
  stations.filter((s) => s.role === role).map((s) => ({ simulated: averageFlow(runs, s.id), observed: s[observed] }));
