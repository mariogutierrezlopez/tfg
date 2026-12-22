import { clamp } from "../geometry/vector";
import { idm, safeSpeed } from "../drivers/carFollowing";
import type { Observation } from "../drivers/types";

export interface SupervisedCommand {
  acceleration: number;
  laneChange: -1 | 0 | 1;
  intervened: boolean;
}

/** Frenada con la que cuenta el supervisor y tiempo de reacción que asume. */
const BRAKE = 3.5;
const REACTION = 0.35;
const EMERGENCY = -8;

/**
 * Filtro de seguridad independiente del modelo. No conduce: solo recorta la
 * aceleración cuando ya no quedaría margen para parar, y veta cambios de carril
 * sin hueco. Cada intervención cuenta como dependencia del supervisor.
 */
export function supervise(o: Observation, acceleration: number, laneChange: -1 | 0 | 1, dt: number, grip: number): SupervisedCommand {
  const brake = Math.min(BRAKE, grip * 0.7);
  let limit = Infinity;
  const cap = (speed: number) => {
    limit = Math.min(limit, (speed - o.speed) / Math.max(dt, REACTION));
  };
  if (o.leader) cap(safeSpeed(o.leader.gap - 1, o.leader.speed, brake, REACTION));
  if (o.hold) cap(safeSpeed(o.hold.distance, 0, brake, REACTION));
  // En curva manda la adherencia; en recta se tolera un pequeño exceso.
  limit = Math.min(limit, idm(o.speed, o.recommendedSpeed * 1.08 + 0.3, { headway: 1, minGap: 2, accel: 3, brake: 3 }));

  let lane = laneChange;
  if (lane !== 0) {
    const side = lane > 0 ? o.left : o.right;
    const tight =
      !side.exists ||
      (side.front && side.front.gap < 1 + Math.max(0, o.speed - side.front.speed) * 1.5) ||
      (side.rear && side.rear.gap < 1 + Math.max(0, side.rear.speed - o.speed) * 2);
    if (tight) lane = 0;
  }
  const safe = clamp(Math.min(acceleration, limit), EMERGENCY, 6);
  return { acceleration: safe, laneChange: lane, intervened: acceleration - safe > 0.8 || lane !== laneChange };
}
