export type EventKind =
  | "collision" | "red-light" | "stop-skipped" | "priority" | "gridlock" | "reroute" | "arrived" | "run-over";

export interface SimEvent {
  time: number;
  kind: EventKind;
  vehicleId: string;
  vehicleName: string;
  detail: string;
  position: { x: number; y: number };
  /** Otro vehículo implicado. */
  otherId?: string;
}

export const EVENT_LABEL: Record<EventKind, string> = {
  collision: "Colisión",
  "run-over": "Atropello",
  "red-light": "Semáforo en rojo",
  "stop-skipped": "Stop no respetado",
  priority: "Prioridad no respetada",
  gridlock: "Bloqueo resuelto",
  reroute: "Ruta recalculada",
  arrived: "Llegada",
};

export const isInfraction = (k: EventKind) =>
  k === "collision" || k === "run-over" || k === "red-light" || k === "stop-skipped" || k === "priority";

/** Acumulados de un vehículo, actualizados en cada decisión. */
export class VehicleStats {
  time = 0;
  distance = 0;
  stoppedTime = 0;
  speedingTime = 0;
  hardBrakes = 0;
  /** Veces que el supervisor ha tenido que corregir al modelo. */
  interventions = 0;
  minTtc = Infinity;
  jerkSquared = 0;
  maxLateralAccel = 0;
  infractions = 0;
  collisions = 0;
  private lastAccel = 0;
  private braking = false;

  update(o: { dt: number; speed: number; accel: number; limit: number; lateral: number; ttc: number }) {
    this.time += o.dt;
    this.distance += o.speed * o.dt;
    if (o.speed < 0.3) this.stoppedTime += o.dt;
    if (o.speed > o.limit * 1.1 + 0.5) this.speedingTime += o.dt;
    const hard = o.accel < -4.5;
    if (hard && !this.braking) this.hardBrakes++;
    this.braking = hard;
    this.jerkSquared += ((o.accel - this.lastAccel) / o.dt) ** 2 * o.dt;
    this.lastAccel = o.accel;
    this.minTtc = Math.min(this.minTtc, o.ttc);
    this.maxLateralAccel = Math.max(this.maxLateralAccel, Math.abs(o.lateral));
  }

  get meanSpeed() {
    return this.time ? this.distance / this.time : 0;
  }
  get rmsJerk() {
    return this.time ? Math.sqrt(this.jerkSquared / this.time) : 0;
  }
}

/**
 * Nota de 0 a 100. Resta por seguridad (colisiones, infracciones, TTC), por
 * normas (exceso de velocidad), por confort (frenazos, tirones) y por depender
 * del supervisor. Es una escala propia para comparar modelos entre sí.
 */
export function score(s: VehicleStats): number {
  const minutes = Math.max(s.time / 60, 0.5);
  const penalty =
    s.collisions * 50 +
    (s.infractions - s.collisions) * 15 +
    (s.minTtc < 1.5 ? (1.5 - s.minTtc) * 10 : 0) +
    Math.min(15, (s.speedingTime / Math.max(s.time, 1)) * 60) +
    Math.min(10, (s.hardBrakes / minutes) * 3) +
    Math.min(10, Math.max(0, s.rmsJerk - 1) * 4) +
    Math.min(15, (s.interventions / minutes) * 3);
  return Math.max(0, Math.round(100 - penalty));
}
