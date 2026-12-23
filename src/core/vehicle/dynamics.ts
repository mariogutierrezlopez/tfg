import { clamp } from "../geometry/vector";
import type { VehicleModel } from "./types";

/** Estado físico respecto al centro de masas. */
export interface BodyState {
  x: number;
  y: number;
  heading: number;
  /** Velocidad longitudinal y lateral en ejes del vehículo, m/s. */
  vx: number;
  vy: number;
  yawRate: number;
  steer: number;
  /** Aceleración longitudinal real, m/s². */
  accel: number;
  /** Trabajo mecánico de tracción acumulado, J. */
  energy: number;
}

export const createBody = (x: number, y: number, heading: number, speed = 0): BodyState => ({
  x, y, heading, vx: speed, vy: 0, yawRate: 0, steer: 0, accel: 0, energy: 0,
});

const G = 9.81;
const AIR_DENSITY = 1.2;
const ROLLING = 0.012;
const STEER_RATE = 0.7;
/** Retardo del motor y de los frenos, s. */
const THROTTLE_LAG = 0.25;
const BRAKE_LAG = 0.12;
/** Rigidez de deriva por unidad de carga vertical, 1/rad. */
const CORNERING = 11;
/** Por debajo de esta velocidad la deriva es despreciable y se usa el modelo cinemático. */
const KINEMATIC_SPEED = 4;
const SUBSTEPS = 2;

/**
 * Modelo bicicleta dinámico. El conductor pide aceleración y ángulo de volante;
 * lo que se obtiene lo limitan la potencia, el rozamiento y la deriva de los
 * neumáticos (con elipse de adherencia y saturación).
 */
export function stepBody(
  b: BodyState, m: VehicleModel, accelCommand: number, steerCommand: number, friction: number, dt: number,
) {
  const h = dt / SUBSTEPS;
  const lf = m.wheelbase * m.cgRatio;
  const lr = m.wheelbase - lf;
  const inertia = m.mass * lf * lr * 1.1;
  const grip = friction * m.mass * G;

  for (let i = 0; i < SUBSTEPS; i++) {
    const target = clamp(steerCommand, -m.maxSteer, m.maxSteer);
    b.steer += clamp(target - b.steer, -STEER_RATE * h, STEER_RATE * h);

    const resist = b.vx > 0.05 ? 0.5 * AIR_DENSITY * m.dragArea * b.vx * b.vx + ROLLING * m.mass * G : 0;
    const drive = Math.min(m.maxDriveForce, m.power / Math.max(b.vx, 1), grip);
    const force = clamp(m.mass * accelCommand + resist, -grip, drive);
    const wanted = (force - resist) / m.mass;
    b.accel += ((wanted - b.accel) * h) / (wanted < b.accel ? BRAKE_LAG : THROTTLE_LAG);
    if (force > 0 && b.vx > 0) b.energy += force * b.vx * h;

    if (b.vx < KINEMATIC_SPEED) {
      const beta = Math.atan((lr / m.wheelbase) * Math.tan(b.steer));
      // Converge al modelo cinemático sin saltos al cambiar de régimen.
      // El giro ya gasta parte del agarre: el deslizamiento solo dispone del resto.
      const used = Math.abs(b.vx * b.yawRate) / (friction * G);
      const step = clamp(1 - used, 0.1, 0.5) * friction * G * h;
      // Con poca batalla el giro pedido puede superar el agarre también a baja velocidad.
      const most = (friction * G) / Math.max(b.vx, 0.5);
      b.yawRate += clamp(clamp((b.vx * Math.sin(beta)) / lr, -most, most) - b.yawRate, -20 * h, 20 * h);
      b.vy += clamp(b.vx * Math.tan(beta) - b.vy, -step, step);
      b.vx = Math.max(0, b.vx + b.accel * h);
    } else {
      const slipFront = Math.atan2(b.vy + lf * b.yawRate, b.vx) - b.steer;
      const slipRear = Math.atan2(b.vy - lr * b.yawRate, b.vx);
      const longitudinal = clamp(Math.abs(force) / grip, 0, 0.98);
      const lateralGrip = grip * Math.sqrt(1 - longitudinal * longitudinal);
      const tyre = (slip: number, share: number) => {
        const limit = lateralGrip * share;
        return -limit * Math.tanh((CORNERING * m.mass * G * share * slip) / limit);
      };
      const front = tyre(slipFront, lr / m.wheelbase);
      const rear = tyre(slipRear, lf / m.wheelbase);
      const ay = (front * Math.cos(b.steer) + rear) / m.mass - b.vx * b.yawRate;
      const yawAccel = (lf * front * Math.cos(b.steer) - lr * rear) / inertia;
      const ax = b.accel - (front * Math.sin(b.steer)) / m.mass + b.vy * b.yawRate;
      b.vx = Math.max(0, b.vx + ax * h);
      b.vy += ay * h;
      b.yawRate += yawAccel * h;
    }
    if (b.vx < 0.02 && accelCommand <= 0) {
      b.vx = 0; b.vy = 0; b.yawRate = 0; b.accel = 0;
    }
    b.x += (b.vx * Math.cos(b.heading) - b.vy * Math.sin(b.heading)) * h;
    b.y += (b.vx * Math.sin(b.heading) + b.vy * Math.cos(b.heading)) * h;
    b.heading += b.yawRate * h;
  }
}
