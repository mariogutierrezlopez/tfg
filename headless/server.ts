/**
 * Simulación sin interfaz para entrenar modelos. Habla JSON por líneas: una
 * petición por la entrada estándar, una respuesta por la salida. La usa el
 * paquete de Python `tfg_sim`.
 */
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { DriverRegistry } from "../src/core/drivers/registry";
import { OBSERVATION_V1, toHighwayKinematics, toVector } from "../src/core/drivers/observation";
import type { Action, Observation } from "../src/core/drivers/types";
import { buildNetwork } from "../src/core/network/build";
import type { OsmExtract } from "../src/core/network/osm";
import { boundaryEdges, findRoute, isUturn, routeLength } from "../src/core/network/routing";
import type { RoadNetwork } from "../src/core/network/types";
import { Random } from "../src/core/random";
import { parseScenario } from "../src/core/scenario/io";
import type { Scenario } from "../src/core/scenario/types";
import { isInfraction } from "../src/core/simulation/metrics";
import { World } from "../src/core/simulation/world";
import type { Weather } from "../src/core/vehicle/types";

interface ResetOptions {
  /** Fichero de escenario; sus vehículos se ignoran salvo `vehicle`. */
  scenario: string;
  /** Carpeta desde la que se resuelven las rutas `networks/…`. */
  root: string;
  seed: number;
  /** Vehículo del escenario que se controla; si falta, se sortea una ruta. */
  vehicle?: string;
  flow?: number;
  weather?: Weather;
  supervised?: boolean;
  observation?: "tfg" | "highway";
}

type Request =
  | { cmd: "reset"; options: ResetOptions }
  | { cmd: "step"; action: { acceleration: number; laneChange?: -1 | 0 | 1 }; repeat?: number }
  | { cmd: "describe" };

const EGO = "ego";
const cache = new Map<string, { scenario: Scenario; network: RoadNetwork }>();
let world: World | null = null;
let encode: (o: Observation) => Float32Array = toVector;
let action: Action = { acceleration: 0 };

function load({ scenario: path, root }: ResetOptions) {
  let entry = cache.get(path);
  if (!entry) {
    const scenario = parseScenario(JSON.parse(readFileSync(path, "utf8")));
    const extract = "extract" in scenario.network
      ? scenario.network.extract
      : (JSON.parse(readFileSync(`${root}/${scenario.network.url}`, "utf8")) as OsmExtract);
    cache.set(path, (entry = { scenario, network: buildNetwork(extract, scenario.overrides) }));
  }
  return entry;
}

/** Ruta al azar entre dos bordes de la zona, para que el modelo no memorice un recorrido. */
function randomTrip(network: RoadNetwork, random: Random) {
  const { entries, exits } = boundaryEdges(network);
  for (let i = 0; i < 200; i++) {
    const from = entries[Math.floor(random.next() * entries.length)];
    const to = exits[Math.floor(random.next() * exits.length)];
    const route = from && to && from !== to ? findRoute(from, to) : null;
    if (!route || route.some((e, k) => k > 0 && isUturn(route[k - 1], e))) continue;
    const length = routeLength(route);
    if (length < 300 || length > 1800) continue;
    const point = (e: typeof from, s: number) => network.projection.toLngLat(e.lanes[0].path.at(s));
    return { origin: point(from, Math.min(10, from.length / 2)), destination: point(to, to.length - 6) };
  }
  throw new Error("No se encontró una ruta en este escenario.");
}

const registry = new DriverRegistry();
registry.add({ id: "external", name: "Externo", description: "", kind: "external", create: () => ({ decide: () => action }) });

function state(events: World["events"] = []) {
  const v = world!.find(EGO)!;
  const o = v.observation!;
  return {
    observation: Array.from(encode(o)),
    info: {
      time: world!.time, speed: v.speed, acceleration: v.body.accel, speed_limit: o.speedLimit,
      recommended_speed: o.recommendedSpeed, distance: v.stats.distance, route_shift: o.routeShift,
      leader_gap: o.leader?.gap ?? null, hold_distance: o.hold?.distance ?? null, hold_reason: o.hold?.reason ?? null,
      lateral_offset: o.lateralOffset, lane_index: o.laneIndex, lane_count: o.laneCount,
      arrived: v.arrived, crashed: v.crashedAt >= 0, intervened: v.intervention,
      /** No pudo colocarse en el carril de su giro y ha seguido por otro sitio. */
      rerouted: events.some((e) => e.vehicleId === EGO && e.kind === "reroute"),
      infractions: events.filter((e) => e.vehicleId === EGO && isInfraction(e.kind)).map((e) => e.kind),
    },
    /** Llegada, choque o retirada: no hay más pasos posibles. */
    terminated: v.arrived || v.crashedAt >= 0 || !world!.vehicles.includes(v),
  };
}

function reset(options: ResetOptions) {
  const { scenario, network } = load(options);
  const random = new Random(options.seed);
  const base = scenario.vehicles.find((v) => v.id === options.vehicle);
  if (options.vehicle && !base) throw new Error(`El escenario no tiene el vehículo «${options.vehicle}».`);
  const trip = base ?? randomTrip(network, random);
  encode = options.observation === "highway" ? toHighwayKinematics : toVector;
  action = { acceleration: 0 };
  world = new World(network, {
    ...scenario, seed: options.seed, weather: options.weather ?? scenario.weather,
    traffic: { ...scenario.traffic, flow: options.flow ?? scenario.traffic.flow },
    vehicles: [{
      id: EGO, name: "Ego", type: base?.type ?? "car", driver: "external", color: "#000000", departAt: 0,
      origin: trip.origin, destination: trip.destination, supervised: options.supervised ?? false,
    }],
  }, registry);
  for (let i = 0; i < 300 && !world.find(EGO) && !world.unroutable.length; i++) void world.tick();
  if (!world.find(EGO)) throw new Error("El vehículo no pudo salir: no tiene ruta o la salida está ocupada.");
  return state();
}

function step(request: Extract<Request, { cmd: "step" }>) {
  if (!world) throw new Error("Llama antes a reset.");
  action = { acceleration: request.action.acceleration, laneChange: request.action.laneChange };
  const from = world.events.length;
  let result = state();
  for (let i = 0; i < (request.repeat ?? 1) && !result.terminated; i++) {
    void world.tick(); // Síncrono: ningún conductor de aquí devuelve promesas.
    result = state(world.events.slice(from));
  }
  return result;
}

function handle(request: Request) {
  if (request.cmd === "reset") return reset(request.options);
  if (request.cmd === "step") return step(request);
  return { features: OBSERVATION_V1.map(({ name, unit, scale, description }) => ({ name, unit, scale, description })) };
}

createInterface({ input: process.stdin }).on("line", (line) => {
  let reply: object;
  try {
    reply = handle(JSON.parse(line) as Request);
  } catch (e) {
    reply = { error: e instanceof Error ? e.message : String(e) };
  }
  process.stdout.write(`${JSON.stringify(reply)}\n`);
});
