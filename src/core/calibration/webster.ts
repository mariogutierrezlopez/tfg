import { clamp } from "../geometry/vector";
import type { RoadNetwork, SignalTiming } from "../network/types";

/** Coches por hora y carril que descarga un semáforo en verde. */
const SATURATION = 1800;
const MIN_GREEN = 10;

/**
 * Ciclo y verdes de cada cruce según su demanda, con el método de Webster (1958).
 * OSM no publica los tiempos reales: es un supuesto, pero coherente con el tráfico medido.
 */
export function websterTimings(net: RoadNetwork, flows: Map<string, number>, maxCycle = 120): Record<string, Partial<SignalTiming>> {
  const out: Record<string, Partial<SignalTiming>> = {};
  for (const c of net.controllers.values()) {
    // Lo que exige cada fase: su acceso más cargado.
    const load = c.phases.map((ids) => Math.max(0, ...ids.map((id) => (flows.get(id) ?? 0) / (net.edges.get(id)!.lanes.length * SATURATION))));
    const lost = c.phases.length * (c.timing.yellow + c.timing.allRed);
    const y = Math.min(0.9, load.reduce((a, b) => a + b, 0));
    const pedestrians = c.phases.map((ids) => (ids.length ? MIN_GREEN : 12));
    const cycle = clamp((1.5 * lost + 5) / (1 - y), lost + pedestrians.reduce((a, b) => a + b, 0), maxCycle);
    const sum = load.reduce((a, b) => a + b, 0) || 1;
    out[c.id] = { green: load.map((l, i) => Math.round(Math.max(pedestrians[i], ((cycle - lost) * l) / sum))) };
  }
  return out;
}
