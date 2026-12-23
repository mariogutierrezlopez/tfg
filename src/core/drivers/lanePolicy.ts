import { clamp } from "../geometry/vector";
import { idm, type IdmParams } from "./carFollowing";
import type { Observation, SideLane } from "./types";

export interface LanePolicyParams {
  politeness: number;
  /** Ganancia mínima de aceleración para que compense cambiar, m/s². */
  threshold: number;
  /** Frenada máxima que se puede imponer al que viene detrás, m/s². */
  maxImposedBraking: number;
  /** Preferencia por circular por la derecha, m/s². */
  keepRight: number;
}

/** Metros que ocupa un cambio de carril cómodo. */
export const laneChangeDistance = (speed: number) => clamp(3.6 * speed, 11, 110);
/** Margen entre el final de un cambio voluntario y el cruce, m. */
export const LANE_MARGIN = 10;

/**
 * Decide el cambio de carril con MOBIL (Kesting, 2007) más la ruta: cuanto más
 * cerca está el desvío, menos hueco se exige para colocarse en el carril.
 */
export function chooseLane(o: Observation, desired: number, p: IdmParams, params: LanePolicyParams): -1 | 0 | 1 {
  if (o.speed < 0.3 && o.routeShift === 0) return 0;
  const shift = Math.sign(o.routeShift) as -1 | 0 | 1;
  const urgency = clamp(1 - o.routeShiftDistance / (60 + 90 * Math.abs(o.routeShift)), 0, 1);
  const follow = (n: SideLane["front"]) => idm(o.speed, desired, p, n?.gap, n?.speed);

  const imposed = (side: SideLane) =>
    side.rear ? idm(side.rear.speed, o.speedLimit, p, side.rear.gap, o.speed) : 0;
  const fits = (side: SideLane, tolerance: number) =>
    side.exists &&
    (!side.front || side.front.gap > 1) &&
    (!side.rear || side.rear.gap > 1) &&
    imposed(side) > -tolerance &&
    follow(side.front) > -tolerance;

  if (shift !== 0 && (urgency > 0 || o.routeShiftDistance < 200)) {
    const side = shift > 0 ? o.left : o.right;
    return fits(side, params.maxImposedBraking + 2.5 * urgency) ? shift : 0;
  }
  if (o.inRoundabout || o.routeShiftDistance < 80 || o.speed < 3) return 0;

  // Junto al cruce ya no se cambia por gusto: el cambio acabaría dentro de él.
  if (o.junction.distance < laneChangeDistance(o.speed) + LANE_MARGIN) return 0;

  let best: -1 | 0 | 1 = 0;
  let bestGain = params.threshold;
  const now = follow(o.leader);
  for (const dir of [-1, 1] as const) {
    const side = dir > 0 ? o.left : o.right;
    if (side.offRoute || !fits(side, params.maxImposedBraking)) continue;
    const gain = follow(side.front) - now + params.politeness * imposed(side) - dir * params.keepRight;
    if (gain > bestGain) {
      best = dir;
      bestGain = gain;
    }
  }
  return best;
}
