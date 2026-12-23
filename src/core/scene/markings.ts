import type { Vec } from "../geometry/vector";
import type { Edge, Lane, RoadNetwork, Turn } from "../network/types";

/** Flecha pintada en un carril: hacia dónde se puede seguir desde él. */
export interface LaneArrow {
  lane: Lane;
  /** Posición de la base de la flecha en el carril. */
  s: number;
  turns: Turn[];
  /** Carril que llega al cruce. Si es muy corto, la flecha se pinta en el anterior. */
  approach: Lane;
}

const LENGTH = 5;
/** De la punta de la flecha a la línea de detención, m. */
const SETBACK = 6;
/** En los accesos largos se repite para avisar con tiempo. */
const REPEAT = 35;
/** Medio paso de peatones y algo de aire, m. */
const ZEBRA = 3;

/**
 * Giros que admite de verdad cada carril en la simulación. Si solo tiene una salida
 * de emergencia (el carril sobra y hay que cambiarse) no lleva flecha.
 */
export function laneTurns(lane: Lane): Turn[] {
  const turns = new Set(lane.outgoing.filter((c) => !c.laneDrop && c.turn !== "uturn").map((c) => c.turn));
  return (["left", "straight", "right"] as const).filter((t) => turns.has(t));
}

/** Llevan flechas los accesos en los que importa elegir carril. */
function needsArrows(e: Edge): boolean {
  if (e.internal || e.roundaboutId) return false;
  // En la entrada a una glorieta todos los carriles llevan al mismo sitio.
  if (e.lanes.some((l) => l.outgoing.some((c) => c.to.edge.roundaboutId))) return false;
  const turns = e.lanes.map(laneTurns);
  return e.lanes.length > 1 && turns.some((t) => t.some((x) => x !== "straight"));
}

/** Si la flecha pisa un paso de peatones, se retrasa hasta dejarlo libre. */
function clearOfCrossings(lane: Lane, s: number): number {
  const zebras = lane.crossings.filter((c) => c.path.kind === "pedestrian").sort((a, b) => b.s - a.s);
  for (const c of zebras) if (c.s > s - ZEBRA && c.s < s + LENGTH + ZEBRA) s = c.s - ZEBRA - LENGTH;
  return s;
}

/** Carril del que viene este, si desde él no hay otra opción que seguir recto. */
function previous(lane: Lane): Lane | null {
  const from = lane.incoming.filter((c) => !c.laneDrop && c.turn === "straight" && !c.from.edge.roundaboutId).map((c) => c.from);
  return from.length === 1 && from[0].outgoing.length === 1 ? from[0] : null;
}

export function laneArrows(net: RoadNetwork): LaneArrow[] {
  const out: LaneArrow[] = [];
  for (const e of net.edges.values()) {
    if (!needsArrows(e)) continue;
    for (const lane of e.lanes) {
      const turns = laneTurns(lane);
      if (!turns.length) continue;
      // En un tramo corto no caben: se pintan antes, donde aún da tiempo a elegir.
      let on: Lane | null = lane;
      let last = clearOfCrossings(lane, lane.path.length - SETBACK - LENGTH);
      for (let hops = 0; on && last < 1 && hops < 3; hops++) {
        on = previous(on);
        if (on) last = clearOfCrossings(on, on.path.length - 1 - LENGTH);
      }
      if (!on || last < 1) continue;
      out.push({ lane: on, s: last, turns, approach: lane });
      const first = clearOfCrossings(on, last - REPEAT);
      if (first > 12) out.push({ lane: on, s: first, turns, approach: lane });
    }
  }
  return out;
}

/** Polígonos convexos de una flecha, en metros: x hacia delante e y hacia la izquierda. */
function shape(turns: Turn[]): [number, number][][] {
  const w = 0.1;
  const straight = turns.includes("straight");
  const out: [number, number][][] = [[[0, -w], [straight ? 3.4 : 2.6, -w], [straight ? 3.4 : 2.6, w], [0, w]]];
  if (straight) out.push([[3.3, -0.42], [LENGTH, 0], [3.3, 0.42]]);
  for (const side of [turns.includes("left") && 1, turns.includes("right") && -1]) {
    if (!side) continue;
    // Con otra dirección, el brazo sale más abajo para que se distingan.
    const x = straight ? 1.3 : 2.4;
    const arm: [number, number][] = [[x, 0], [x + 0.75, side * 0.62], [x + 1.05, side * 0.62], [x + 0.3, 0]];
    const head: [number, number][] = [[x + 0.35, side * 0.5], [x + 1.45, side * 0.5], [x + 1.15, side * 1.2]];
    out.push(arm, head);
  }
  return out;
}

/** La flecha sobre el carril, siguiendo su curva. */
export function arrowPolygons({ lane, s, turns }: LaneArrow): Vec[][] {
  return shape(turns).map((points) => points.map(([x, y]) => {
    const p = lane.path.at(s + x);
    return { x: p.x - Math.sin(p.heading) * y, y: p.y + Math.cos(p.heading) * y };
  }));
}
