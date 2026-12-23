import { idm, type IdmParams } from "./carFollowing";
import { chooseLane } from "./lanePolicy";
import type { Action, Driver, DriverContext, HoldReason } from "./types";

export interface DrivingStyle {
  headway: number;
  minGap: number;
  /** Multiplica la aceleración y la frenada cómodas del vehículo. */
  vigour: number;
  /** Parte de la velocidad deseada a la que circula; 1 si no se indica. */
  speed?: number;
}

export const STYLES = {
  normal: { headway: 1.4, minGap: 2, vigour: 1 },
  cautious: { headway: 2, minGap: 3, vigour: 0.75 },
  assertive: { headway: 0.95, minGap: 1.5, vigour: 1.35 },
} satisfies Record<string, DrivingStyle>;

export const HOLD_LABEL: Record<HoldReason, string> = {
  red: "Semáforo en rojo",
  yellow: "Semáforo en ámbar",
  stop: "Detención en stop",
  yield: "Cede el paso",
  occupied: "Cruce ocupado",
  "blocked-exit": "No bloquea el cruce",
  pedestrian: "Cede el paso a un peatón",
  cyclist: "Cede el paso a un ciclista",
  "lane-end": "Busca hueco para cambiar de carril",
};

/** Conductor de referencia: IDM + MOBIL respetando toda la señalización. */
export class NormativeDriver implements Driver {
  constructor(private readonly style: DrivingStyle = STYLES.normal) {}

  decide({ observation: o, vehicle, desiredSpeed }: DriverContext): Action {
    const { headway, minGap, vigour, speed = 1 } = this.style;
    const params: IdmParams = {
      headway, minGap, accel: vehicle.comfortAccel * vigour, brake: vehicle.comfortBrake * vigour,
    };
    const target = Math.min(desiredSpeed * speed, o.recommendedSpeed);
    // La velocidad aconsejada cuenta con la frenada cómoda: un estilo más suave no podría seguirla.
    let acceleration = idm(o.speed, target, { ...params, brake: Math.max(params.brake, vehicle.comfortBrake) });
    let reason = target < o.speedLimit * 0.8 && o.speed > target * 0.8 ? "Modera por la curva" : "Circulación libre";

    if (o.leader) {
      const a = idm(o.speed, target, params, o.leader.gap, o.leader.speed);
      if (a < acceleration - 0.3) reason = "Sigue al vehículo de delante";
      acceleration = Math.min(acceleration, a);
    }
    if (o.hold) {
      const a = idm(o.speed, target, { ...params, minGap: 1, headway: 0.6 }, o.hold.distance + 1, 0);
      if (a < acceleration) {
        acceleration = a;
        reason = HOLD_LABEL[o.hold.reason];
      }
    }
    const laneChange = chooseLane(o, target, params, {
      politeness: 0.3, threshold: 0.35, maxImposedBraking: 2, keepRight: 0.15,
    });
    if (laneChange) reason = laneChange > 0 ? "Cambia al carril izquierdo" : "Cambia al carril derecho";
    return { acceleration, laneChange, reason };
  }
}
