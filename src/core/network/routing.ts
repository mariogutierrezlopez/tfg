import type { LngLat, Vec } from "../geometry/vector";
import { dist, wrapAngle } from "../geometry/vector";
import type { Edge, Lane, RoadNetwork } from "./types";

export interface LanePosition {
  lane: Lane;
  s: number;
  distance: number;
}

/** Carriles más cercanos a un punto, uno por tramo y ordenados por distancia. */
export function nearestLanes(net: RoadNetwork, p: Vec, maxDistance = 40): LanePosition[] {
  const best = new Map<string, LanePosition>();
  for (const lane of net.lanes) {
    const mid = lane.path.at(lane.path.length / 2);
    if (dist(mid, p) > lane.path.length / 2 + maxDistance + 30) continue;
    const { s, distance } = lane.path.project(p);
    const current = best.get(lane.edge.id);
    if (distance <= maxDistance && (!current || distance < current.distance)) {
      best.set(lane.edge.id, { lane, s, distance });
    }
  }
  return [...best.values()].sort((a, b) => a.distance - b.distance);
}

const successors = (e: Edge): Edge[] => {
  const out = new Set<Edge>();
  for (const l of e.lanes) for (const c of l.outgoing) out.add(c.to.edge);
  return [...out];
};

/** Dar la vuelta en un fondo de saco solo compensa si no hay otra forma de llegar. */
const U_TURN_COST = 90;
export const isUturn = (a: Edge, b: Edge) => a.wayId === b.wayId && a.from === b.to && a.to === b.from;

/**
 * Dijkstra por tiempo de viaje, sobre tramos: respeta giros prohibidos y sentidos.
 * `penalty` encarece tramos para buscar alternativas.
 */
export function findRoute(from: Edge, to: Edge, startS = 0, endS = Infinity, penalty?: (e: Edge) => number): Edge[] | null {
  if (from === to && endS > startS) return [from];
  const cost = new Map<Edge, number>([[from, 0]]);
  const previous = new Map<Edge, Edge>();
  const done = new Set<Edge>();
  const heap = new MinHeap<Edge>();
  heap.push(from, 0);
  while (heap.size) {
    const e = heap.pop()!;
    if (done.has(e)) continue;
    done.add(e);
    for (const next of successors(e)) {
      if (next === to) {
        const route = [to, e];
        for (let k = e; k !== from; ) {
          k = previous.get(k)!;
          route.push(k);
        }
        return route.reverse();
      }
      const c = cost.get(e)! + (next.length / next.speedLimit) * (penalty?.(next) ?? 1) + (isUturn(e, next) ? U_TURN_COST : 3);
      if (c < (cost.get(next) ?? Infinity)) {
        cost.set(next, c);
        previous.set(next, e);
        heap.push(next, c);
      }
    }
  }
  return null;
}

export const routeLength = (route: Edge[]) => route.reduce((sum, e) => sum + e.length, 0);

/** Ruta entre dos puntos del mapa, probando los sentidos de circulación cercanos. */
export function routeBetween(
  net: RoadNetwork, origin: LngLat, destination: LngLat,
): { route: Edge[]; start: LanePosition; end: LanePosition } | null {
  const starts = nearestLanes(net, net.projection.toLocal(origin)).slice(0, 4);
  const ends = nearestLanes(net, net.projection.toLocal(destination)).slice(0, 4);
  let best: { route: Edge[]; start: LanePosition; end: LanePosition; cost: number } | null = null;
  for (const start of starts) {
    for (const end of ends) {
      const route = findRoute(start.lane.edge, end.lane.edge, start.s, end.s);
      if (!route) continue;
      const cost = routeLength(route) + 12 * (start.distance + end.distance);
      if (!best || cost < best.cost) best = { route, start, end, cost };
    }
  }
  return best;
}

/**
 * El borde de la zona puede dejar solo unos metros de una avenida. Sirven para
 * salir, y para entrar si hay semáforo: ante un ceda no habría sitio para ceder.
 */
const MIN_BOUNDARY = 3.5;
const MIN_ENTRY = 12;

/** Tramos por los que entra y sale el tráfico de la zona. */
export function boundaryEdges(net: RoadNetwork): { entries: Edge[]; exits: Edge[] } {
  // Se mira si hay un giro que lleve de uno a otro, no solo si comparten nudo.
  const leads = (a: Edge, b: Edge) => a.from !== b.to && a.lanes.some((l) => l.outgoing.some((c) => c.to.edge === b));
  const entries: Edge[] = [];
  const exits: Edge[] = [];
  for (const j of net.junctions.values()) {
    for (const e of j.outgoing) {
      if (e.length > (e.control.kind === "signal" ? MIN_BOUNDARY : MIN_ENTRY) && !j.incoming.some((i) => leads(i, e))) entries.push(e);
    }
    for (const e of j.incoming) {
      if (e.length > MIN_BOUNDARY && !j.outgoing.some((o) => leads(e, o))) exits.push(e);
    }
  }
  return { entries, exits };
}

/** Recorridos de las bicis que comparten calzada: siguen el ciclocarril mientras continúe. */
export function bicycleRoutes(net: RoadNetwork): Edge[][] {
  const shared = [...net.edges.values()].filter((e) => e.bicycles && !e.roundaboutId);
  const next = (e: Edge) => {
    const options = successors(e).filter((x) => x.bicycles && !x.roundaboutId && !isUturn(e, x));
    const turn = (x: Edge) => Math.abs(wrapAngle(x.headingIn - e.headingOut));
    return options.sort((a, b) => turn(a) - turn(b))[0];
  };
  const fed = new Set(shared.map(next));
  return shared.filter((e) => !fed.has(e)).map((start) => {
    const route = [start];
    for (let e = next(start); e && !route.includes(e); e = next(e)) route.push(e);
    return route;
  }).filter((r) => routeLength(r) > 80);
}

class MinHeap<T> {
  private items: { value: T; key: number }[] = [];
  get size() { return this.items.length; }

  push(value: T, key: number) {
    const a = this.items;
    a.push({ value, key });
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p].key <= a[i].key) break;
      [a[p], a[i]] = [a[i], a[p]];
      i = p;
    }
  }

  pop(): T | undefined {
    const a = this.items;
    if (!a.length) return undefined;
    const top = a[0].value;
    const last = a.pop()!;
    if (a.length) {
      a[0] = last;
      for (let i = 0; ; ) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < a.length && a[l].key < a[m].key) m = l;
        if (r < a.length && a[r].key < a[m].key) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]];
        i = m;
      }
    }
    return top;
  }
}
