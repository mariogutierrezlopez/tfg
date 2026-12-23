import type { RoadNetwork, SignalTiming } from "../network/types";
import { edgeFlows, type RouteFlow } from "./demand";

/** Vehículos por hora y carril que descarga un semáforo en verde. Medido en el simulador: uno cada 2,4 s. */
const SATURATION = 1500;
const MIN_GREEN = 10;
/** Verde mínimo de la fase de peatones. */
const WALK_GREEN = 12;
/** Parte del límite a la que avanza un pelotón entre dos cruces. */
const PLATOON = 0.85;

/**
 * Plan de semáforos para una demanda: ciclo de Webster (1958) para el cruce más
 * cargado, común a todos; verdes proporcionales a la carga de cada fase, y
 * desfases que abren cada cruce cuando llega el pelotón del anterior.
 * OSM no publica los tiempos reales: es un supuesto, coherente con lo medido.
 */
export function signalPlan(net: RoadNetwork, routes: RouteFlow[], o: { minCycle?: number; maxCycle?: number } = {}): Record<string, Partial<SignalTiming>> {
  const { minCycle = 80, maxCycle = 120 } = o;
  const flows = edgeFlows(routes);
  const controllers = [...net.controllers.values()];
  const load = new Map(controllers.map((c) => [c.id, c.phases.map((ids) =>
    Math.max(0, ...ids.map((id) => (flows.get(id) ?? 0) / (net.edges.get(id)!.lanes.length * SATURATION))))]));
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
