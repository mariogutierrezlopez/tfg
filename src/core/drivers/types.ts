import type { SignalState } from "../network/signals";
import type { ControlKind, Turn } from "../network/types";
import type { VehicleModel } from "../vehicle/types";

/** Otro vehículo visto desde el propio, medido sobre la trayectoria. */
export interface Neighbour {
  id: string;
  /** Hueco entre parachoques, m. */
  gap: number;
  speed: number;
  /** Distancia entre centros sobre la trayectoria, m. */
  centerDistance: number;
  length: number;
}

export interface SideLane {
  exists: boolean;
  /** Ir por él aleja de la ruta: obligaría a volver enseguida. */
  offRoute: boolean;
  front: Neighbour | null;
  rear: Neighbour | null;
}

export type HoldReason = "red" | "yellow" | "stop" | "yield" | "occupied" | "blocked-exit" | "lane-end" | "pedestrian" | "cyclist";

/** Punto en el que las normas obligan a detenerse ahora mismo. */
export interface Hold {
  /** Del parachoques delantero a la línea, m. */
  distance: number;
  reason: HoldReason;
  /** Vehículo al que se cede el paso, si lo hay. */
  vehicleId?: string;
}

/**
 * Observación estándar que reciben todos los conductores, en unidades del SI.
 * La versión vectorial para redes está en `observation.ts`.
 */
export interface Observation {
  time: number;
  speed: number;
  accel: number;
  /** Límite de la vía y velocidad aconsejada (curvas, límite siguiente y meteorología). */
  speedLimit: number;
  recommendedSpeed: number;
  laneIndex: number;
  laneCount: number;
  lateralOffset: number;
  headingError: number;
  /** Curvatura de la trayectoria a 10 m, 1/m; positiva a la izquierda. */
  curvature: number;
  leader: Neighbour | null;
  left: SideLane;
  right: SideLane;
  junction: {
    /** Distancia del parachoques a la próxima línea; Infinity si no hay cruce a la vista. */
    distance: number;
    control: ControlKind;
    signal: SignalState | null;
    signalRemaining: number;
    turn: Turn;
    entersRoundabout: boolean;
    /** Segundos hasta que llegue el vehículo prioritario más cercano. */
    conflictTime: number;
    conflictOccupied: boolean;
  };
  hold: Hold | null;
  /** Cambios de carril que pide la ruta: positivos a la izquierda. */
  routeShift: number;
  /** Metros que quedan para completarlos. */
  routeShiftDistance: number;
  inRoundabout: boolean;
  /** Ocupación de la glorieta próxima vista desde el acceso. */
  roundabout: { left: boolean; center: boolean; right: boolean; innerLane: boolean; outerLane: boolean };
  /** Vehículos cercanos en ejes propios: x hacia delante, y hacia la derecha (como highway-env). */
  nearby: { x: number; y: number; vx: number; vy: number }[];
  /** Posición lateral en la calzada desde el carril izquierdo, m. */
  roadOffset: number;
}

export interface Action {
  /** Aceleración deseada, m/s². */
  acceleration: number;
  /** -1 derecha, 0 mantener, 1 izquierda. Si falta, decide el simulador según la ruta. */
  laneChange?: -1 | 0 | 1;
  /** Explicación breve que se muestra en la interfaz. */
  reason?: string;
}

export interface DriverContext {
  observation: Observation;
  vehicle: VehicleModel;
  /** Velocidad que el conductor querría llevar, m/s. */
  desiredSpeed: number;
  dt: number;
}

export interface Driver {
  decide(ctx: DriverContext): Action | Promise<Action>;
}

export type DriverKind = "builtin" | "tree" | "onnx" | "external";

export interface DriverDefinition {
  id: string;
  name: string;
  description: string;
  kind: DriverKind;
  create(): Driver;
}
