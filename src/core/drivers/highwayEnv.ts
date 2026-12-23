import { clamp } from "../geometry/vector";
import type { Action, Driver, DriverContext, Neighbour, Observation, SideLane } from "./types";

/**
 * Réplica de `highway_env.vehicle.behavior.IDMVehicle` (v1.12) con sus parámetros
 * originales. `tests/highwayEnv.test.ts` la compara con valores generados por la
 * librería real. Las distancias son entre centros, como en highway-env.
 */
export const HIGHWAY_ENV = {
  accMax: 6,
  comfortAcc: 3,
  comfortBrake: -5,
  distanceWanted: 10,
  timeWanted: 1.5,
  delta: 4,
  politeness: 0,
  minGain: 0.2,
  maxImposedBraking: 2,
  laneChangeDelay: 1,
};

const notZero = (x: number, eps = 1e-2) => (Math.abs(x) > eps ? x : x >= 0 ? eps : -eps);

export function highwayEnvAcceleration(
  speed: number, targetSpeed: number, front?: { distance: number; speed: number },
): number {
  const p = HIGHWAY_ENV;
  let a = p.comfortAcc * (1 - (Math.max(speed, 0) / Math.abs(notZero(targetSpeed))) ** p.delta);
  if (front) {
    const ab = -p.comfortAcc * p.comfortBrake;
    const gap = p.distanceWanted + speed * p.timeWanted + (speed * (speed - front.speed)) / (2 * Math.sqrt(ab));
    a -= p.comfortAcc * (gap / notZero(front.distance)) ** 2;
  }
  return a;
}

const asFront = (n: Neighbour | null) => (n ? { distance: n.centerDistance, speed: n.speed } : undefined);

export class HighwayEnvDriver implements Driver {
  private timer = 0;

  decide({ observation: o, desiredSpeed, dt }: DriverContext): Action {
    this.timer += dt;
    const target = Math.min(desiredSpeed, o.recommendedSpeed);
    const a = highwayEnvAcceleration(o.speed, target, asFront(o.leader));
    let laneChange: -1 | 0 | 1 = 0;
    if (this.timer >= HIGHWAY_ENV.laneChangeDelay && o.speed >= 1) {
      this.timer = 0;
      // highway-env recorre primero el carril izquierdo.
      if (this.mobil(o, o.left, 1, target)) laneChange = 1;
      else if (this.mobil(o, o.right, -1, target)) laneChange = -1;
    }
    return {
      acceleration: clamp(a, -HIGHWAY_ENV.accMax, HIGHWAY_ENV.accMax),
      laneChange,
      reason: laneChange ? "MOBIL: cambio de carril" : o.leader ? "IDM: sigue al de delante" : "IDM: vía libre",
    };
  }

  private mobil(o: Observation, side: SideLane, dir: -1 | 1, target: number): boolean {
    if (!side.exists) return false;
    // Como el original: en el carril que pide la ruta, no se sale de él.
    if (o.routeShift === 0 && side.offRoute) return false;
    const p = HIGHWAY_ENV;
    if (side.rear) {
      const imposed = highwayEnvAcceleration(side.rear.speed, o.speedLimit, {
        distance: side.rear.centerDistance, speed: o.speed,
      });
      if (imposed < -p.maxImposedBraking) return false;
    }
    const after = highwayEnvAcceleration(o.speed, target, asFront(side.front));
    if (o.routeShift !== 0) return Math.sign(o.routeShift) === dir && after >= -p.maxImposedBraking;
    return after - highwayEnvAcceleration(o.speed, target, asFront(o.leader)) >= p.minGain;
  }
}
