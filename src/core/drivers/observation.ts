import { clamp } from "../geometry/vector";
import type { Observation } from "./types";

export interface Feature {
  name: string;
  description: string;
  unit: string;
  /** Valor físico, tal y como lo ven los árboles de decisión. */
  value: (o: Observation) => number;
  /** Divisor con el que entra en la red neuronal (resultado acotado a [-1, 1]). */
  scale: number;
}

const FAR = 100;
const flag = (b: boolean) => (b ? 1 : 0);
const f = (
  name: string, unit: string, scale: number, description: string, value: Feature["value"],
): Feature => ({ name, unit, scale, description, value });

/**
 * Vector `tfg-sim/obs@1`. El orden es parte del formato: solo se puede ampliar
 * creando una versión nueva. Lo que no existe (sin líder, sin cruce) vale FAR.
 */
export const OBSERVATION_V1: Feature[] = [
  f("speed", "m/s", 40, "Velocidad propia", (o) => o.speed),
  f("accel", "m/s²", 8, "Aceleración actual", (o) => o.accel),
  f("speed_limit", "m/s", 40, "Límite de la vía", (o) => o.speedLimit),
  f("recommended_speed", "m/s", 40, "Velocidad aconsejada por curvas, límites y meteorología", (o) => o.recommendedSpeed),
  f("lane_index", "carril", 5, "Carril actual, 0 = derecha", (o) => o.laneIndex),
  f("lane_count", "carriles", 5, "Carriles en mi sentido", (o) => o.laneCount),
  f("lateral_offset", "m", 4, "Desvío respecto al centro del carril, + izquierda", (o) => o.lateralOffset),
  f("heading_error", "rad", 1, "Ángulo respecto al carril", (o) => o.headingError),
  f("curvature", "1/m", 0.2, "Curvatura 10 m por delante, + izquierda", (o) => o.curvature),
  f("leader_gap", "m", FAR, "Hueco con el vehículo de delante", (o) => o.leader?.gap ?? FAR),
  f("leader_speed", "m/s", 40, "Velocidad del vehículo de delante", (o) => o.leader?.speed ?? o.speedLimit),
  f("left_exists", "0/1", 1, "Hay carril a la izquierda", (o) => flag(o.left.exists)),
  f("left_front_gap", "m", FAR, "Hueco delante en el carril izquierdo", (o) => o.left.front?.gap ?? FAR),
  f("left_rear_gap", "m", FAR, "Hueco detrás en el carril izquierdo", (o) => o.left.rear?.gap ?? FAR),
  f("right_exists", "0/1", 1, "Hay carril a la derecha", (o) => flag(o.right.exists)),
  f("right_front_gap", "m", FAR, "Hueco delante en el carril derecho", (o) => o.right.front?.gap ?? FAR),
  f("right_rear_gap", "m", FAR, "Hueco detrás en el carril derecho", (o) => o.right.rear?.gap ?? FAR),
  f("junction_distance", "m", FAR, "Distancia a la próxima línea de detención", (o) => Math.min(o.junction.distance, FAR)),
  f("signal_red", "0/1", 1, "Semáforo en rojo", (o) => flag(o.junction.signal === "red")),
  f("signal_yellow", "0/1", 1, "Semáforo en ámbar", (o) => flag(o.junction.signal === "yellow")),
  f("signal_remaining", "s", 60, "Segundos hasta que cambie el semáforo", (o) => o.junction.signalRemaining),
  f("is_stop", "0/1", 1, "Próxima señal: stop", (o) => flag(o.junction.control === "stop")),
  f("is_yield", "0/1", 1, "Próxima señal: ceda el paso", (o) => flag(o.junction.control === "yield")),
  f("enters_roundabout", "0/1", 1, "El próximo cruce es la entrada a una glorieta", (o) => flag(o.junction.entersRoundabout)),
  f("conflict_time", "s", 20, "Segundos hasta que llega quien tiene prioridad", (o) => Math.min(o.junction.conflictTime, 20)),
  f("conflict_occupied", "0/1", 1, "Hay un vehículo dentro de la zona de conflicto", (o) => flag(o.junction.conflictOccupied)),
  f("must_hold", "0/1", 1, "Las normas obligan a detenerse", (o) => flag(!!o.hold)),
  f("hold_distance", "m", FAR, "Distancia al punto de detención obligatorio", (o) => Math.min(o.hold?.distance ?? FAR, FAR)),
  f("turn_left", "0/1", 1, "La ruta gira a la izquierda", (o) => flag(o.junction.turn === "left")),
  f("turn_right", "0/1", 1, "La ruta gira a la derecha", (o) => flag(o.junction.turn === "right")),
  f("route_shift", "carriles", 4, "Cambios de carril pendientes, + izquierda", (o) => o.routeShift),
  f("route_shift_distance", "m", 300, "Metros para completarlos", (o) => Math.min(o.routeShiftDistance, 300)),
];

export function toVector(o: Observation): Float32Array {
  return Float32Array.from(OBSERVATION_V1, (feature) => clamp(feature.value(o) / feature.scale, -1, 1));
}

/** Ancho de carril de highway-env; nuestras posiciones laterales se escalan a él. */
const HIGHWAY_LANE = 4;
const OUR_LANE = 3.3;

/**
 * Observación `Kinematics` de highway-env (presence, x, y, vx, vy) con su misma
 * normalización, para ejecutar aquí políticas entrenadas allí.
 */
export function toHighwayKinematics(o: Observation, rows = 5): Float32Array {
  const out = new Float32Array(rows * 5);
  const lateral = HIGHWAY_LANE / OUR_LANE;
  const yRange = HIGHWAY_LANE * Math.max(1, o.laneCount);
  const write = (row: number, x: number, y: number, vx: number, vy: number) => {
    out.set(
      [1, clamp(x / 200, -1, 1), clamp(y / yRange, -1, 1), clamp(vx / 80, -1, 1), clamp(vy / 80, -1, 1)],
      row * 5,
    );
  };
  // En highway-env la x propia es absoluta y crece sin límite, así que satura en 1.
  write(0, Infinity, o.roadOffset * lateral, o.speed, 0);
  o.nearby
    .filter((n) => n.x > -10)
    .slice(0, rows - 1)
    .forEach((n, i) => write(i + 1, n.x, n.y * lateral, n.vx, n.vy));
  return out;
}
