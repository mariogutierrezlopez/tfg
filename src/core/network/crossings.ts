import { Polyline } from "../geometry/polyline";
import { dist, wrapAngle, type Vec } from "../geometry/vector";
import { cycleLength, signalAt } from "./signals";
import type { OsmExtract } from "./osm";
import { isOneway } from "./tags";
import type { Connector, Edge, Gate, Lane, RoadNetwork, VulnerablePath } from "./types";

type Way = { id: number; nodes: number[]; tags: Record<string, string> };
type Nodes = Map<number, { id: number; tags?: Record<string, string>; p: Vec }>;

/** Media anchura de la franja que se protege, en el sentido de la marcha de los coches, m. */
export const BAND: Record<VulnerablePath["kind"], number> = { pedestrian: 2, cyclist: 1.1 };
/** Del bordillo al borde de la calzada, m. */
const KERB = 0.8;
export const WALKING_SPEED = 1.3;
const CYCLING_SPEED = 5;
/** Margen del nudo compartido con la calle al punto de cruce, m. */
const NODE_REACH = 18;
/** Cruces de calzada más próximos que esto se pasan de una vez, m. */
const GATE_GAP = 14;

export const isSignalled = (tags: Record<string, string> = {}) =>
  tags.highway === "traffic_signals" || tags["crossing:signals"] === "yes" || (tags.crossing ?? "").includes("traffic_signals");

/** Nudos de OSM en los que hay un paso de peatones, según sus etiquetas. */
export const isCrossingNode = (tags?: Record<string, string>) =>
  !!tags && (tags.highway === "crossing" ? tags.crossing !== "no" : tags.highway === "traffic_signals" && !!tags.crossing && tags.crossing !== "no");

/** Añade a la red los pasos de peatones y las vías ciclistas segregadas, y dónde cortan cada carril. */
export function addVulnerablePaths(
  net: RoadNetwork, osm: OsmExtract, nodes: Nodes, roads: Way[], halfWidth: (w: Way) => number,
  /** Lo que se ha apartado cada calle hacia su derecha para no pisar la calzada contraria. */
  shifts: Map<number, number>,
  /** Nudos de OSM agrupados en cada cruce. */
  members: Map<string, string[]>,
) {
  const roadsAt = new Map<number, Set<number>>();
  for (const w of roads) for (const id of w.nodes) (roadsAt.get(id) ?? roadsAt.set(id, new Set()).get(id)!).add(w.id);

  // Un paso puede estar en un tramo interno del cruce, que no es ni la calle de entrada ni la de salida.
  const junctionWays = new Map([...net.junctions.keys()].map((id) =>
    [id, [...new Set((members.get(id) ?? [id]).flatMap((n) => [...(roadsAt.get(Number(n)) ?? [])]))]]));
  const paths: VulnerablePath[] = [];
  const done = new Set<number>();
  for (const way of roads) {
    way.nodes.forEach((id, i) => {
      const node = nodes.get(id)!;
      // En un nudo de tres o más calles no se sabe cuál de ellas cruza.
      if (done.has(id) || !isCrossingNode(node.tags) || roadsAt.get(id)!.size > 2) return;
      done.add(id);
      const [a, b] = [nodes.get(way.nodes[Math.max(0, i - 1)])!.p, nodes.get(way.nodes[Math.min(way.nodes.length - 1, i + 1)])!.p];
      const length = dist(a, b);
      if (length < 0.5) return;
      const half = halfWidth(way) + KERB;
      const shift = shifts.get(way.id) ?? 0;
      const [toRight, toLeft] = isOneway(way.tags) === -1 ? [half, half + shift] : [half + shift, half];
      const n = { x: -(b.y - a.y) / length, y: (b.x - a.x) / length };
      const line = new Polyline([
        { x: node.p.x - n.x * toRight, y: node.p.y - n.y * toRight }, { x: node.p.x + n.x * toLeft, y: node.p.y + n.y * toLeft },
      ]);
      const near = [{ p: node.p, ways: roadsAt.get(id)!, signalled: isSignalled(node.tags) }];
      for (const [k, l] of [line, line.reverse()].entries()) {
        paths.push(makePath(`p${id}${k ? "b" : "a"}`, "pedestrian", l, net, near, junctionWays));
      }
    });
  }

  for (const { id, line, ids, oneway } of chainCycleways(osm.cycleways ?? [], nodes)) {
    const near = ids.filter((n) => roadsAt.has(n)).map((n) => ({
      p: nodes.get(n)!.p, ways: roadsAt.get(n)!, signalled: isSignalled(nodes.get(n)!.tags),
    }));
    // En una vía de doble sentido cada uno va por su derecha.
    paths.push(makePath(`c${id}a`, "cyclist", oneway ? line : line.offset(-0.6), net, near, junctionWays));
    if (!oneway) paths.push(makePath(`c${id}b`, "cyclist", line.reverse().offset(-0.6), net, near, junctionWays));
  }
  for (const path of paths) {
    if (!path.usable) continue;
    for (const z of path.zones) (z.lane ?? z.connector!).crossings.push({ path, s: z.s, u: z.u });
  }
  net.vulnerable = paths;
}

interface SharedNode { p: Vec; ways: Set<number>; signalled: boolean }

function makePath(id: string, kind: VulnerablePath["kind"], line: Polyline, net: RoadNetwork, near: SharedNode[], junctionWays: Map<string, number[]>): VulnerablePath {
  const path: VulnerablePath = { id, kind, line, zones: [], gates: [], usable: false };
  const box = bounds(line);
  const signalled = (p: Vec) => near.some((n) => n.signalled && dist(n.p, p) < NODE_REACH);
  const touches = (p: Vec, wayIds: number[]) => near.some((n) => dist(n.p, p) < NODE_REACH && wayIds.some((w) => n.ways.has(w)));
  const add = (target: Polyline, wayIds: number[], where: { lane?: Lane; connector?: Connector }) => {
    if (!meets(box, bounds(target))) return;
    for (const { a: u, b: s } of intersections(line, target)) {
      const angle = Math.abs(wrapAngle(line.at(u).heading - target.at(s).heading));
      // Casi en paralelo no se cruzan: es otro brazo del cruce que lo roza.
      if (Math.abs(Math.sin(angle)) < (kind === "pedestrian" ? 0.7 : 0.35)) continue;
      // Sin nudo en común están a distinto nivel.
      if (touches(line.at(u), wayIds)) path.zones.push({ u, s, ...where });
    }
  };
  for (const lane of net.lanes) add(lane.path, [lane.edge.wayId], { lane });
  for (const j of net.junctions.values()) {
    for (const c of j.connectors) add(c.path, junctionWays.get(j.id)!, { connector: c });
  }
  path.zones.sort((a, b) => a.u - b.u);

  for (const zone of path.zones) {
    const last = path.gates[path.gates.length - 1];
    if (last && zone.u - last.until < GATE_GAP) last.until = zone.u + 2;
    else path.gates.push({ u: kind === "pedestrian" ? 0 : Math.max(0, zone.u - 2.6), until: zone.u + 2, phases: [] });
  }
  if (kind === "pedestrian" && path.gates.length) {
    path.gates = [{ u: 0, until: line.length, phases: [] }];
  }
  const speed = kind === "pedestrian" ? WALKING_SPEED : CYCLING_SPEED;
  let open = true;
  for (const gate of path.gates) {
    const zones = path.zones.filter((z) => z.u >= gate.u && z.u <= gate.until);
    if (zones.some((z) => signalled(line.at(z.u)))) gate.phases = blockingPhases(zones);
    if (gate.phases.length && longestWindow(net, gate) < (gate.until - gate.u) / speed + 1) open = false;
  }
  path.usable = open && (kind === "cyclist" ? line.length > 40 : path.zones.length > 0);
  return path;
}

/** Fases con las que los coches cruzan de frente. Quien gira cede el paso, como con el ámbar intermitente. */
function blockingPhases(zones: VulnerablePath["zones"]): Gate["phases"] {
  const found = new Map<string, Gate["phases"][number]>();
  const add = ({ control }: Edge) => {
    if (control.controllerId) found.set(`${control.controllerId}|${control.phase}`, { controllerId: control.controllerId, phase: control.phase! });
  };
  for (const z of zones) {
    if (z.connector?.turn === "straight") add(z.connector.from.edge);
    if (!z.lane) continue;
    // A la salida del cruce mandan quienes entran de frente; antes de él, su propia línea de detención.
    if (z.s < 30) z.lane.incoming.filter((c) => c.turn === "straight").forEach((c) => add(c.from.edge));
    if (z.lane.path.length - z.s < 12) add(z.lane.edge);
  }
  return [...found.values()];
}

/** Segundos seguidos con todas las fases en rojo a partir de `time`; 0 si alguna no lo está. */
export function openFor(net: RoadNetwork, gate: Gate, time: number): number {
  let window = Infinity;
  for (const { controllerId, phase } of gate.phases) {
    const s = signalAt(net.controllers.get(controllerId)!.timing, phase, time);
    if (s.state !== "red") return 0;
    window = Math.min(window, s.remaining);
  }
  return window;
}

function longestWindow(net: RoadNetwork, gate: Gate): number {
  const cycle = Math.max(...gate.phases.map((p) => cycleLength(net.controllers.get(p.controllerId)!.timing)));
  let best = 0;
  for (let t = 0; t < cycle; t += 1) best = Math.max(best, openFor(net, gate, t));
  return best;
}

/** Une los tramos de vía ciclista que continúan unos en otros para tener trayectos largos. */
function chainCycleways(ways: Way[], nodes: Nodes) {
  const pending = ways
    .map((w) => ({ id: w.id, ids: w.nodes.filter((n) => nodes.has(n)), oneway: isOneway(w.tags) }))
    .filter((w) => w.ids.length > 1)
    .map((w) => ({ id: w.id, ids: w.oneway === -1 ? [...w.ids].reverse() : w.ids, oneway: w.oneway !== 0 }));
  const heading = (a: number, b: number) => {
    const [p, q] = [nodes.get(a)!.p, nodes.get(b)!.p];
    return Math.atan2(q.y - p.y, q.x - p.x);
  };
  const result: { id: number; ids: number[]; oneway: boolean; line: Polyline }[] = [];
  while (pending.length) {
    const chain = pending.shift()!;
    for (let grown = true; grown; ) {
      grown = false;
      let best: { k: number; ids: number[]; turn: number } | null = null;
      const [first, second] = chain.ids;
      const [previous, last] = chain.ids.slice(-2);
      pending.forEach((w, k) => {
        if (w.oneway !== chain.oneway) return;
        for (const ids of w.oneway ? [w.ids] : [w.ids, [...w.ids].reverse()]) {
          const after = ids[0] === last && Math.abs(wrapAngle(heading(ids[0], ids[1]) - heading(previous, last)));
          const before = ids[ids.length - 1] === first && Math.abs(wrapAngle(heading(first, second) - heading(ids[ids.length - 2], first)));
          if (after !== false && after < 1.2 && (!best || after < best.turn)) best = { k, ids: [...chain.ids, ...ids.slice(1)], turn: after };
          if (before !== false && before < 1.2 && (!best || before < best.turn)) best = { k, ids: [...ids.slice(0, -1), ...chain.ids], turn: before };
        }
      });
      const found = best as { k: number; ids: number[] } | null;
      if (found) {
        chain.ids = found.ids;
        pending.splice(found.k, 1);
        grown = true;
      }
    }
    result.push({ ...chain, line: new Polyline(chain.ids.map((n) => nodes.get(n)!.p)) });
  }
  return result;
}

type Box = [number, number, number, number];
const cache = new WeakMap<Polyline, Box>();
function bounds(line: Polyline): Box {
  let box = cache.get(line);
  if (!box) {
    const xs = line.points.map((p) => p.x);
    const ys = line.points.map((p) => p.y);
    cache.set(line, (box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]));
  }
  return box;
}
const meets = (a: Box, b: Box) => a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];

/** Puntos en los que se cortan dos líneas, como distancia recorrida en cada una. */
export function intersections(a: Polyline, b: Polyline): { a: number; b: number }[] {
  const out: { a: number; b: number }[] = [];
  let sa = 0;
  for (let i = 1; i < a.points.length; i++) {
    const [p, q] = [a.points[i - 1], a.points[i]];
    const la = dist(p, q);
    let sb = 0;
    for (let j = 1; j < b.points.length; j++) {
      const [r, s] = [b.points[j - 1], b.points[j]];
      const lb = dist(r, s);
      const den = (q.x - p.x) * (s.y - r.y) - (q.y - p.y) * (s.x - r.x);
      if (Math.abs(den) > 1e-9) {
        const t = ((r.x - p.x) * (s.y - r.y) - (r.y - p.y) * (s.x - r.x)) / den;
        const w = ((r.x - p.x) * (q.y - p.y) - (r.y - p.y) * (q.x - p.x)) / den;
        if (t >= 0 && t < 1 && w >= 0 && w < 1) out.push({ a: sa + t * la, b: sb + w * lb });
      }
      sb += lb;
    }
    sa += la;
  }
  return out;
}
