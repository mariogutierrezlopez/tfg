import { clamp } from "../geometry/vector";
import { idm, safeSpeed } from "../drivers/carFollowing";
import type { HoldReason, Observation } from "../drivers/types";

/** Qué peligro corrigió: el vehículo de delante, una señal o cesión, la velocidad o un cambio de carril. */
export type InterventionCause = "leader" | "speed" | "lane-change" | HoldReason;

export const CAUSE_LABEL: Record<InterventionCause, string> = {
  leader: "Vehículo delante", speed: "Exceso de velocidad", "lane-change": "Cambio de carril sin hueco",
  red: "Semáforo en rojo", yellow: "Semáforo en ámbar", stop: "Stop", yield: "Ceda el paso", occupied: "Cruce ocupado",
  "blocked-exit": "Salida del cruce tapada", "lane-end": "Fin de carril", pedestrian: "Peatón cruzando", cyclist: "Ciclista cruzando",
};

export interface SupervisedCommand {
  acceleration: number;
  laneChange: -1 | 0 | 1;
  intervened: boolean;
  /** Solo si ha intervenido. */
  cause: InterventionCause | null;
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
  let cause: InterventionCause = "speed";
  const cap = (speed: number, why: InterventionCause) => {
    const a = (speed - o.speed) / Math.max(dt, REACTION);
    if (a < limit) [limit, cause] = [a, why];
  };
  if (o.leader) cap(safeSpeed(o.leader.gap - 1, o.leader.speed, brake, REACTION), "leader");
  if (o.hold) cap(safeSpeed(o.hold.distance, 0, brake, REACTION), o.hold.reason);
  // En curva manda la adherencia; en recta se tolera un pequeño exceso.
  const bySpeed = idm(o.speed, o.recommendedSpeed * 1.08 + 0.3, { headway: 1, minGap: 2, accel: 3, brake: 3 });
  if (bySpeed < limit) [limit, cause] = [bySpeed, "speed"];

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
  const braked = acceleration - safe > 0.8;
  const intervened = braked || lane !== laneChange;
  return { acceleration: safe, laneChange: lane, intervened, cause: braked ? cause : intervened ? "lane-change" : null };
}
