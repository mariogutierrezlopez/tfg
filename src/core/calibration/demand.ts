import { boundaryEdges, findRoute, isUturn, routeLength } from "../network/routing";
import type { Edge, RoadNetwork } from "../network/types";

/** Demanda por rutas. Los tramos se guardan una vez y cada ruta los cita por su posición. */
export interface Demand {
  edges: string[];
  routes: { path: number[]; flow: number }[];
}

export interface RouteFlow {
  route: Edge[];
  flow: number;
}

export interface Count {
  edgeId: string;
  /** veh/h */
  flow: number;
}

/** Lo que como mucho puede pasar de un tramo a los siguientes que se indican. */
export interface MovementCap {
  edgeId: string;
  next: string[];
  /** veh/h */
  limit: number;
}

/** Rutas razonables entre cada entrada y cada salida: la más rápida y las que pasan por otras calles. */
export function candidateRoutes(net: RoadNetwork, perPair = 3): Edge[][] {
  const { entries, exits } = boundaryEdges(net);
  const routes: Edge[][] = [];
  for (const from of entries) {
    for (const to of exits) {
      if (from === to) continue;
      const found = new Set<string>();
      const used = new Map<Edge, number>();
      let shortest = Infinity;
      for (let k = 0; k < perPair; k++) {
        const route = findRoute(from, to, 0, Infinity, (e) => 1 + 0.6 * (used.get(e) ?? 0));
        if (!route || route.some((e, i) => i > 0 && isUturn(route[i - 1], e))) break;
        route.forEach((e) => used.set(e, (used.get(e) ?? 0) + 1));
        const length = routeLength(route);
        shortest = Math.min(shortest, length);
        const key = route.map((e) => e.id).join();
        // Nadie da un rodeo grande sin motivo.
        if (found.has(key) || length > shortest * 1.35 + 60) continue;
        found.add(key);
        routes.push(route);
      }
    }
  }
  return routes;
}

/**
 * Reparte viajes entre las rutas hasta que sus sumas coinciden con los aforos.
 * Es el método de máxima entropía de Van Zuylen y Willumsen (1980): parte de un
 * reparto según la importancia de las calles y lo corrige lo menos posible.
 */
export function estimateDemand(
  routes: Edge[][], counts: Count[], prior: (route: Edge[]) => number, o: { iterations?: number; damping?: number; limit?: number; capacity?: (e: Edge) => number; movements?: MovementCap[] } = {},
): RouteFlow[] {
  const { iterations = 400, damping = 0.5, limit = 30, capacity, movements = [] } = o;
  const flows = routes.map((r) => Math.max(prior(r), 1e-6));
  const uses = counts.map((c) => routes.flatMap((r, i) => (r.some((e) => e.id === c.edgeId) ? [i] : [])));
  // La suma de las rutas aforadas del reparto inicial se escala al total medido.
  const total = (k: number) => uses[k].reduce((a, i) => a + flows[i], 0);
  const scale = counts.reduce((a, c) => a + c.flow, 0) / Math.max(1e-9, counts.reduce((a, _, k) => a + total(k), 0));
  flows.forEach((_, i) => { flows[i] *= scale; });
  const start = [...flows];
  // Una calle sin sensor no puede llevar más de lo que cabe en ella.
  const counted = new Set(counts.map((c) => c.edgeId));
  const free = capacity ? [...new Set(routes.flat())].filter((e) => !counted.has(e.id)) : [];
  const caps = free.map((e) => ({ limit: capacity!(e), uses: routes.flatMap((r, i) => (r.includes(e) ? [i] : [])) }));
  for (const m of movements) {
    caps.push({ limit: m.limit, uses: routes.flatMap((r, i) => (r.some((e, k) => e.id === m.edgeId && m.next.includes(r[k + 1]?.id)) ? [i] : [])) });
  }
  for (let n = 0; n < iterations; n++) {
    counts.forEach((c, k) => {
      const now = total(k);
      if (!now) return;
      const factor = (Math.max(c.flow, 1) / now) ** damping;
      for (const i of uses[k]) {
        // Dos aforos que se contradicen no deben llevar una ruta a un valor absurdo.
        flows[i] = Math.min(start[i] * limit, Math.max(start[i] / limit, flows[i] * factor));
      }
    });
    for (const c of caps) {
      const now = c.uses.reduce((a, i) => a + flows[i], 0);
      if (now > c.limit) for (const i of c.uses) flows[i] *= (c.limit / now) ** damping;
    }
  }
  return routes.map((route, i) => ({ route, flow: flows[i] }));
}

/** Rutas con menos de `minimum` veh/h se descartan; su flujo se reparte entre las demás. */
export function packDemand(flows: RouteFlow[], minimum = 1): Demand {
  const kept = flows.filter((f) => f.flow >= minimum);
  const lost = flows.reduce((a, f) => a + f.flow, 0) / Math.max(1e-9, kept.reduce((a, f) => a + f.flow, 0));
  const index = new Map<string, number>();
  for (const { route } of kept) for (const e of route) if (!index.has(e.id)) index.set(e.id, index.size);
  return {
    edges: [...index.keys()],
    routes: kept.map((f) => ({ path: f.route.map((e) => index.get(e.id)!), flow: Math.round(f.flow * lost * 10) / 10 })),
  };
}

/** Rutas de la demanda sobre una red; las que ya no existen en ella se descartan. */
export function unpackDemand(net: RoadNetwork, demand: Demand): RouteFlow[] {
  return demand.routes.flatMap(({ path, flow }) => {
    const route = path.map((i) => net.edges.get(demand.edges[i]));
    const connected = route.every((e, i) => e && (i === 0 || route[i - 1]!.lanes.some((l) => l.outgoing.some((c) => c.to.edge === e))));
    return connected && route.length ? [{ route: route as Edge[], flow }] : [];
  });
}

export const demandTotal = (d: Demand) => d.routes.reduce((a, r) => a + r.flow, 0);

export function edgeFlows(flows: RouteFlow[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const { route, flow } of flows) for (const e of route) out.set(e.id, (out.get(e.id) ?? 0) + flow);
  return out;
}
