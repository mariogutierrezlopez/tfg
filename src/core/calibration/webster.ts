import { mustYield } from "../network/build";
import type { Connector, Edge, RoadNetwork, SignalTiming } from "../network/types";
import type { RouteFlow } from "./demand";

/** Vehículos por hora de verde que descarga un carril que sigue recto. Medido en el simulador con T = 1 s. */
export const SATURATION = 1750;
/** Un vehículo que gira sin nadie enfrente ocupa el semáforo como 1,25 que siguen recto. */
const TURN = 1.25;
/** Si además cede a los que vienen de frente en su misma fase, más cuantos más vengan (curva del tipo del HCM). */
const opposedTurn = (opposing: number) => Math.min(5, 1.4 * Math.exp(opposing / 1030));
const MIN_GREEN = 10;
/** Verde mínimo de la fase de peatones. */
const WALK_GREEN = 12;
/** Parte del límite a la que avanza un pelotón entre dos cruces. */
const PLATOON = 0.85;

/** Movimientos de un acceso que comparten los mismos carriles y son los que antes se saturan. */
export interface LaneGroup {
  edge: Edge;
  /** Tramos a los que van. */
  next: string[];
  /** veh/h que hacen esos movimientos. */
  flow: number;
  /** veh/h por carril, con los giros ya ponderados. */
  load: number;
}

/**
 * Grupo de carriles crítico de cada acceso. Repartir el total entre todos los
 * carriles no vale: si 700 coches giran y solo un carril lo permite, van todos por él.
 */
export function criticalGroups(routes: RouteFlow[]): Map<string, LaneGroup> {
  const movements = new Map<Edge, Map<Edge, number>>();
  for (const { route, flow } of routes) {
    route.slice(1).forEach((to, i) => {
      const of = movements.get(route[i]) ?? new Map<Edge, number>();
      of.set(to, (of.get(to) ?? 0) + flow);
      movements.set(route[i], of);
    });
  }
  const samePhase = (a: Edge, b: Edge) =>
    a !== b && a.control.controllerId !== undefined && a.control.controllerId === b.control.controllerId && a.control.phase === b.control.phase;
  /** Coches por hora que pasan con prioridad en la misma fase por delante de un giro. */
  const opposing = (own: Connector[]) => {
    const seen = new Set<string>();
    let total = 0;
    for (const c of own) {
      for (const { other } of c.conflicts) {
        const key = `${other.from.edge.id}>${other.to.edge.id}`;
        if (seen.has(key) || !samePhase(c.from.edge, other.from.edge) || !mustYield(c, other)) continue;
        seen.add(key);
        total += movements.get(other.from.edge)?.get(other.to.edge) ?? 0;
      }
    }
    return total;
  };
  const out = new Map<string, LaneGroup>();
  for (const [edge, of] of movements) {
    const items = [...of].map(([to, flow]) => {
      const all = edge.lanes.flatMap((l) => l.outgoing.filter((c) => c.to.edge === to));
      // Un carril que desaparece al otro lado no añade capacidad: sus coches se incorporan a los demás.
      const lasting = all.filter((c) => !c.laneDrop);
      const connectors = lasting.length ? lasting : all;
      const against = opposing(connectors);
      const factor = against > 0 ? opposedTurn(against) : connectors[0]?.turn === "straight" ? 1 : TURN;
      return { to: to.id, flow, weighted: flow * factor, lanes: connectors.map((c) => c.from.index) };
    });
    let worst: LaneGroup = { edge, next: [], flow: 0, load: 0 };
    // Basta con mirar todos los subconjuntos: de un cruce salen muy pocas calles.
    for (let bits = 1; bits < 1 << items.length; bits++) {
      const group = items.filter((_, i) => (bits >> i) & 1);
      const lanes = new Set(group.flatMap((m) => m.lanes)).size;
      const load = group.reduce((a, m) => a + m.weighted, 0) / Math.max(1, lanes);
      if (load > worst.load) worst = { edge, next: group.map((m) => m.to), flow: group.reduce((a, m) => a + m.flow, 0), load };
    }
    out.set(edge.id, worst);
  }
  return out;
}

/** Parte de la capacidad de su semáforo que usa cada grupo; por encima de 1, la cola crece sin fin. */
export function saturationDegree(net: RoadNetwork, groups: Map<string, LaneGroup>, timings: Record<string, Partial<SignalTiming>>) {
  return [...groups.values()].flatMap((group) => {
    const { controllerId, phase } = group.edge.control;
    if (!controllerId) return [];
    const { yellow, allRed, green } = { ...net.controllers.get(controllerId)!.timing, ...timings[controllerId] };
    const cycle = green.reduce((a, g) => a + g + yellow + allRed, 0);
    return [{ group, degree: group.load / (SATURATION * (green[phase!] / cycle)) }];
  });
}

/**
 * Plan de semáforos para una demanda: ciclo de Webster (1958) para el cruce más
 * cargado, común a todos; verdes proporcionales a la carga de cada fase, y
 * desfases que abren cada cruce cuando llega el pelotón del anterior.
 * OSM no publica los tiempos reales: es un supuesto, coherente con lo medido.
 */
export function signalPlan(net: RoadNetwork, routes: RouteFlow[], o: { minCycle?: number; maxCycle?: number } = {}): Record<string, Partial<SignalTiming>> {
  const { minCycle = 80, maxCycle = 120 } = o;
  const groups = criticalGroups(routes);
  const controllers = [...net.controllers.values()];
  const load = new Map(controllers.map((c) => [c.id, c.phases.map((ids) =>
    Math.max(0, ...ids.map((id) => (groups.get(id)?.load ?? 0) / SATURATION)))]));
  const lost = (id: string) => {
    const { phases, timing } = net.controllers.get(id)!;
    return phases.length * (timing.yellow + timing.allRed);
  };
  const cycle = Math.round(Math.min(maxCycle, Math.max(minCycle, ...controllers.map((c) => {
    const y = Math.min(0.9, load.get(c.id)!.reduce((a, b) => a + b, 0));
    return (1.5 * lost(c.id) + 5) / (1 - y);
  }))));

  const green = new Map(controllers.map((c) => {
    const minimum = c.phases.map((ids) => (ids.length ? MIN_GREEN : WALK_GREEN));
    const spare = cycle - lost(c.id) - minimum.reduce((a, b) => a + b, 0);
    // Lo que falta a cada fase para su parte proporcional se reparte del verde sobrante.
    const l = load.get(c.id)!;
    const total = l.reduce((a, b) => a + b, 0);
    const wanted = l.map((x, i) => Math.max(0, (total ? x / total : 1 / l.length) * (cycle - lost(c.id)) - minimum[i]));
    const sum = wanted.reduce((a, b) => a + b, 0) || 1;
    const out = minimum.map((m, i) => Math.floor(m + (spare * wanted[i]) / sum));
    out[l.indexOf(Math.max(...l))] += cycle - lost(c.id) - out.reduce((a, b) => a + b, 0);
    return [c.id, out];
  }));
  const start = (id: string, phase: number) => {
    const { yellow, allRed } = net.controllers.get(id)!.timing;
    return green.get(id)!.slice(0, phase).reduce((a, g) => a + g + yellow + allRed, 0);
  };

  /** Movimientos de un semáforo al siguiente, con los coches que lo hacen. */
  const links = new Map<string, { from: string; to: string; lag: number; flow: number }>();
  for (const { route, flow } of routes) {
    let last: { id: string; phase: number; travel: number } | null = null;
    for (const e of route) {
      if (last) last.travel += e.length / (e.speedLimit * PLATOON);
      const { controllerId, phase } = e.control;
      if (!controllerId) continue;
      if (last && last.id !== controllerId) {
        const key = [last.id, last.phase, controllerId, phase].join("|");
        const link = links.get(key) ?? {
          from: last.id, to: controllerId, flow: 0, lag: start(last.id, last.phase) + last.travel - start(controllerId, phase!),
        };
        link.flow += flow;
        links.set(key, link);
      }
      last = { id: controllerId, phase: phase!, travel: 0 };
    }
  }

  // Árbol de máximo flujo: en una malla no se puede coordinar todo, así que manda lo más cargado.
  const ranked = [...links.values()].sort((a, b) => b.flow - a.flow);
  const opens = new Map<string, number>();
  for (const c of controllers) {
    if (opens.has(c.id)) continue;
    opens.set(c.id, 0);
    for (;;) {
      const next = ranked.find((l) => opens.has(l.from) !== opens.has(l.to));
      if (!next) break;
      if (opens.has(next.from)) opens.set(next.to, opens.get(next.from)! + next.lag);
      else opens.set(next.from, opens.get(next.to)! - next.lag);
    }
  }
  return Object.fromEntries(controllers.map((c) => [c.id, {
    green: green.get(c.id)!, offset: Math.round((((-opens.get(c.id)! % cycle) + cycle) % cycle) * 10) / 10 % cycle,
  }]));
}
