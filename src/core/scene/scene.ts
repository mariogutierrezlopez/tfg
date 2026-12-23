import type { Vec } from "../geometry/vector";
import type { RoadNetwork } from "../network/types";
import type { SimVehicle } from "../simulation/vehicle";
import { VulnerableTraffic } from "../simulation/vulnerable";
import type { World } from "../simulation/world";
import { CLASS_ID } from "./classes";
import { blinker, braking, regulated, stopLine } from "./controls";
import { LIGHT, type ShapeId } from "./shapes";
import { unpackSurroundings, type Building, type Surroundings } from "./surroundings";

/** Cualquier cosa con forma propia: un coche, un peatón, un semáforo o un árbol. */
export interface SceneObject {
  id: string;
  shape: ShapeId;
  cls: number;
  x: number;
  y: number;
  heading: number;
  scale: number;
}

/** Semáforo o señal vertical, mirando a quien llega. */
export interface Post extends SceneObject {
  edgeId: string;
  controllerId?: string;
  phase?: number;
}

/** Lo que no se mueve. */
export interface StaticScene {
  buildings: Building[];
  trees: SceneObject[];
  posts: Post[];
  signs: SceneObject[];
}

/** Luces encendidas de un vehículo, como bits de LIGHT. */
export function vehicleLights(v: SimVehicle, time: number): number {
  const side = Math.floor(time / 0.4) % 2 === 0 ? blinker(v) : 0;
  return (braking(v) ? LIGHT.brake : 0) | (side > 0 ? LIGHT.left : side < 0 ? LIGHT.right : 0);
}

export const isCyclist = (v: SimVehicle) => v.model.id === "bicycle";

/** Vehículos, peatones y ciclistas en el instante de la última decisión. */
export function movingObjects(world: World): SceneObject[] {
  return [
    ...world.vehicles.map((v): SceneObject => ({
      id: v.id, shape: v.model.id, cls: isCyclist(v) ? CLASS_ID.cyclist : CLASS_ID.vehicle,
      x: v.body.x, y: v.body.y, heading: v.body.heading, scale: 1,
    })),
    ...world.vulnerable.users.map((user): SceneObject => ({
      id: user.id, shape: user.kind === "pedestrian" ? "pedestrian" : "bicycle",
      cls: user.kind === "pedestrian" ? CLASS_ID.pedestrian : CLASS_ID.cyclist, ...VulnerableTraffic.pose(user, 1), scale: 1,
    })),
  ];
}

function inside(p: Vec, ring: Vec[]): boolean {
  let odd = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [a, b] = [ring[i], ring[j]];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) odd = !odd;
  }
  return odd;
}

const CELL = 25;
const key = (x: number, y: number) => `${Math.floor(x / CELL)},${Math.floor(y / CELL)}`;

/** Prepara lo fijo. Sin entorno (zona sin descargar) quedan solo semáforos y señales. */
export function buildScene(net: RoadNetwork, surroundings: Surroundings | null): StaticScene {
  const posts = regulated(net).map((e): Post => {
    const { sign, heading } = stopLine(e);
    const signal = e.control.kind === "signal";
    return {
      id: `post-${e.id}`, edgeId: e.id, shape: e.control.kind as "signal" | "stop" | "yield",
      cls: signal ? CLASS_ID.traffic_light : CLASS_ID.traffic_sign, ...sign, heading: heading + Math.PI, scale: 1,
      controllerId: e.control.controllerId, phase: e.control.phase,
    };
  });
  const signs = net.signs.map((s): SceneObject => ({ id: s.id, shape: s.code, cls: CLASS_ID.traffic_sign, x: s.x, y: s.y, heading: s.heading, scale: 1 }));
  if (!surroundings) return { buildings: [], trees: [], posts, signs };

  const { buildings, trees } = unpackSurroundings(surroundings, net.projection);
  // Puntos de la calzada: lo que se construye encima (pasos elevados, soportales) taparía la calle.
  const road = new Map<string, (Vec & { half: number })[]>();
  const paths = [
    ...net.lanes.map((l) => ({ path: l.path, half: l.width / 2 })),
    ...[...net.junctions.values()].flatMap((j) => j.connectors.map((c) => ({ path: c.path, half: c.from.width / 2 }))),
  ];
  for (const { path, half } of paths) {
    for (let s = 0; s <= path.length; s += 3) {
      const p = path.at(s);
      const k = key(p.x, p.y);
      (road.get(k) ?? road.set(k, []).get(k)!).push({ x: p.x, y: p.y, half });
    }
  }
  const near = (x0: number, y0: number, x1: number, y1: number) => {
    const out: (Vec & { half: number })[] = [];
    for (let x = Math.floor(x0 / CELL); x <= Math.floor(x1 / CELL); x++) {
      for (let y = Math.floor(y0 / CELL); y <= Math.floor(y1 / CELL); y++) out.push(...(road.get(`${x},${y}`) ?? []));
    }
    return out;
  };
  const clear = (b: Building) => {
    const [outline, ...yards] = b.rings;
    const xs = outline.map((p) => p.x);
    const ys = outline.map((p) => p.y);
    return !near(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys))
      .some((p) => inside(p, outline) && !yards.some((y) => inside(p, y)));
  };
  return {
    posts, signs, buildings: buildings.filter(clear),
    trees: trees.filter((t) => !near(t.x - 4, t.y - 4, t.x + 4, t.y + 4).some((p) => Math.hypot(p.x - t.x, p.y - t.y) < p.half + 0.7))
      .map((t, i): SceneObject => ({
        // Tamaño y giro variados, pero siempre los mismos.
        id: `tree-${i}`, shape: "tree", cls: CLASS_ID.vegetation, x: t.x, y: t.y, heading: (i * 2.4) % 6.283, scale: 0.8 + ((i * 7919) % 100) / 200,
      })),
  };
}
