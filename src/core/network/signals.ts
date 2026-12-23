import { clamp, dist, wrapAngle, type Vec } from "../geometry/vector";
import type { Edge, Junction, SignalControllerSpec, SignalTiming } from "./types";

export type SignalState = "green" | "yellow" | "red";

const CLUSTER_DISTANCE = 38;
/** En un tramo más corto que esto no cabe una cola: los semáforos de sus extremos son el mismo cruce. */
const MIN_STORAGE = 20;
/** Por encima de este ángulo dos accesos son la misma calle en sentidos opuestos, rad. */
const SKEWED = 2.8;

/**
 * Agrupa los accesos con semáforo en controladores. Un cruce entre avenidas con
 * mediana son varios nudos de OSM muy juntos que deben compartir ciclo.
 */
export function buildSignals(
  edges: Map<string, Edge>,
  junctions: Map<string, Junction>,
  overrides: Record<string, Partial<SignalTiming>>,
): Map<string, SignalControllerSpec> {
  const nodeIds = new Set<string>();
  for (const e of edges.values()) if (e.control.kind === "signal") nodeIds.add(e.to);

  const linked = (a: string, b: string) => {
    const [j, k] = [junctions.get(a)!, junctions.get(b)!];
    return [...j.outgoing.filter((e) => e.to === b), ...k.outgoing.filter((e) => e.to === a)].some((e) => e.length < MIN_STORAGE);
  };
  const clusters: string[][] = [];
  const pending = new Set(nodeIds);
  while (pending.size) {
    const first = pending.values().next().value as string;
    pending.delete(first);
    const cluster = [first];
    for (let i = 0; i < cluster.length; i++) {
      const p = junctions.get(cluster[i])!.position;
      for (const other of [...pending]) {
        if (dist(p, junctions.get(other)!.position) < CLUSTER_DISTANCE || linked(cluster[i], other)) {
          pending.delete(other);
          cluster.push(other);
        }
      }
    }
    clusters.push(cluster.sort());
  }

  const controllers = new Map<string, SignalControllerSpec>();
  for (const cluster of clusters) {
    const members = new Set(cluster);
    const approaches: Edge[] = [];
    for (const id of cluster) {
      for (const e of junctions.get(id)!.incoming) {
        if (members.has(e.from) && e.length < CLUSTER_DISTANCE) {
          // Quien ya está dentro del cruce debe poder despejarlo.
          e.internal = true;
          e.control = { kind: "none", source: e.control.source };
        } else if (e.control.kind === "signal") {
          approaches.push(e);
        }
      }
    }
    if (!approaches.length) continue;

    const incompatible = (a: Edge, b: Edge) => {
      const angle = Math.abs(wrapAngle(a.headingOut - b.headingOut));
      // De frente: el giro a la izquierda cede. Si las calles se cruzan en aspa y chocan
      // hasta los que siguen recto, no pueden abrir a la vez.
      if (angle > (3 * Math.PI) / 4) return angle < SKEWED && straightsCross(a, b);
      if (angle > Math.PI / 4) return true;
      return a.lanes.some((l) => l.outgoing.some((c) => c.conflicts.some((x) => x.other.from.edge === b)));
    };
    const main = approaches.reduce((a, b) => (b.rank + b.lanes.length > a.rank + a.lanes.length ? b : a));
    const axis = (e: Edge) => Math.abs(wrapAngle(2 * (e.headingOut - main.headingOut)));
    const groups: Edge[][] = [];
    for (const e of [...approaches].sort((a, b) => axis(a) - axis(b))) {
      const group = groups.find((g) => g.every((other) => !incompatible(e, other)));
      if (group) group.push(e);
      else groups.push([e]);
    }
    // Con un solo grupo regulado, la segunda fase es el paso de peatones.
    const single = groups.length === 1;
    const phases = groups.map((g) => g.map((e) => e.id));
    if (single) phases.push([]);
    const green = single ? [32, 12] : groups.map((_, i) => (i === 0 ? 24 : 16));
    // Un cruce grande necesita más tiempo de despeje entre fases.
    const longest = Math.max(...approaches.flatMap((e) => e.lanes.flatMap((l) => l.outgoing.map((c) => c.path.length))), 0);
    const clearance = Math.round(clamp(longest / 9, 2, 5));
    const id = `sig-${cluster[0]}`;
    const position = centroid(cluster.map((n) => junctions.get(n)!.position));
    controllers.set(id, {
      id, position, phases,
      timing: { green, yellow: 3, allRed: clearance, offset: 0, ...overrides[id] },
    });
    phases.forEach((list, phase) => {
      for (const edgeId of list) {
        const e = edges.get(edgeId)!;
        e.control = { ...e.control, controllerId: id, phase };
      }
    });
  }
  return controllers;
}

const straightsCross = (a: Edge, b: Edge) => a.lanes.some((l) => l.outgoing.some((c) => c.turn === "straight" &&
  c.conflicts.some((x) => x.other.turn === "straight" && x.other.from.edge === b && x.other.to !== c.to)));

const centroid = (ps: Vec[]): Vec => ({
  x: ps.reduce((a, p) => a + p.x, 0) / ps.length,
  y: ps.reduce((a, p) => a + p.y, 0) / ps.length,
});

export function cycleLength(t: SignalTiming): number {
  return t.green.reduce((a, g) => a + g + t.yellow + t.allRed, 0);
}

/** Estado de una fase en un instante y segundos hasta que cambie. */
export function signalAt(timing: SignalTiming, phase: number, time: number): { state: SignalState; remaining: number } {
  const cycle = cycleLength(timing);
  const t = (((time + timing.offset) % cycle) + cycle) % cycle;
  let start = 0;
  for (let i = 0; i < phase; i++) start += timing.green[i] + timing.yellow + timing.allRed;
  const greenEnd = start + timing.green[phase];
  if (t >= start && t < greenEnd) return { state: "green", remaining: greenEnd - t };
  if (t >= greenEnd && t < greenEnd + timing.yellow) return { state: "yellow", remaining: greenEnd + timing.yellow - t };
  return { state: "red", remaining: (start - t + cycle) % cycle };
}
