import { clamp } from "../geometry/vector";

export interface IdmParams {
  /** Tiempo de seguimiento, s. */
  headway: number;
  /** Separación en parado, m. */
  minGap: number;
  accel: number;
  brake: number;
}

/** Intelligent Driver Model (Treiber, 2000). */
export function idm(speed: number, desired: number, p: IdmParams, gap = Infinity, leaderSpeed = 0): number {
  const ratio = speed / Math.max(desired, 0.1);
  // Por encima de la velocidad deseada se frena con suavidad en vez de con exponente 4.
  const free = ratio <= 1 ? p.accel * (1 - ratio ** 4) : -p.brake * clamp((ratio - 1) * 4, 0, 1);
  if (gap === Infinity) return free;
  const wanted =
    p.minGap + Math.max(0, speed * p.headway + (speed * (speed - leaderSpeed)) / (2 * Math.sqrt(p.accel * p.brake)));
  const interaction = p.accel * (wanted / Math.max(gap, 0.1)) ** 2;
  return clamp(Math.min(free, ratio <= 1 ? free - interaction : p.accel - interaction), -8, p.accel);
}

/**
 * Velocidad máxima con la que aún se puede frenar sin alcanzar a lo que hay
 * delante (Krauss/Gipps). Es la base del supervisor de seguridad.
 */
export function safeSpeed(gap: number, leaderSpeed: number, brake: number, reaction: number): number {
  const g = Math.max(gap, 0);
  return -brake * reaction + Math.sqrt((brake * reaction) ** 2 + leaderSpeed ** 2 + 2 * brake * g);
}
