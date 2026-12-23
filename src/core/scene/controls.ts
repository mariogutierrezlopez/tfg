import { signalAt, type SignalState } from "../network/signals";
import type { Edge, RoadNetwork } from "../network/types";
import type { SimVehicle } from "../simulation/vehicle";

/** Centro de la línea de detención de un acceso, su semiancho y dónde va la señal: a la derecha de la calzada. */
export function stopLine(e: Edge) {
  const right = e.lanes[0];
  const p = right.path.at(right.path.length);
  const half = (right.width * e.lanes.length) / 2;
  const [nx, ny] = [-Math.sin(p.heading), Math.cos(p.heading)];
  const centre = { x: p.x + nx * (half - right.width / 2), y: p.y + ny * (half - right.width / 2) };
  const sign = { x: centre.x - nx * (half + 2.2), y: centre.y - ny * (half + 2.2) };
  return { centre, half, nx, ny, sign, heading: p.heading };
}

export const regulated = (net: RoadNetwork) => [...net.edges.values()].filter((e) => e.control.kind !== "none" && !e.internal);

export const signalState = (net: RoadNetwork, p: { controllerId?: string; phase?: number }, time: number): SignalState | null =>
  p.controllerId ? signalAt(net.controllers.get(p.controllerId)!.timing, p.phase!, time).state : null;

/** Intermitente que lleva puesto: 1, izquierda; -1, derecha. */
export function blinker(v: SimVehicle): -1 | 0 | 1 {
  if (v.laneChange) return v.laneChange.offset > 0 ? -1 : 1;
  const next = v.ahead.items.find((i) => i.connector && i.end > v.ahead.s);
  if (!next || next.start - v.ahead.s > 35) return 0;
  const { turn } = next.connector!;
  return turn === "left" || turn === "uturn" ? 1 : turn === "right" ? -1 : 0;
}

export const braking = (v: SimVehicle) => v.body.accel < -0.8 || v.speed < 0.2;
