import type { SimVehicle } from "../core/simulation/vehicle";
import { defaultSensors, type SensorConfig } from "../core/sensors/config";

export const SENSOR_WINDOWS = ["rgb", "segmentation", "depth", "lidar"] as const;
export type SensorWindow = (typeof SENSOR_WINDOWS)[number];
export const WINDOW_LABELS: Record<SensorWindow, string> = {
  rgb: "Cámara", segmentation: "Segmentación", depth: "Profundidad", lidar: "Lidar",
};

export interface SensorsState {
  on: boolean;
  windows: Record<SensorWindow, boolean>;
  /** Cajas sobre la imagen de la cámara. */
  boxes: boolean;
  /** Puntos del lidar sobre la calle. */
  cloud: boolean;
  /** Configuración de cada vehículo que se ha tocado; los demás llevan la de su tipo. */
  configs: Record<string, SensorConfig>;
}

export const DEFAULT_SENSORS: SensorsState = {
  on: false, windows: { rgb: true, segmentation: true, depth: true, lidar: true }, boxes: true, cloud: true, configs: {},
};

const byType = new Map<string, SensorConfig>();
export function configOf(sensors: SensorsState, v: SimVehicle): SensorConfig {
  const type = v.model.id;
  return sensors.configs[v.id] ?? byType.get(type) ?? byType.set(type, defaultSensors(type)).get(type)!;
}

/** Lienzos de las ventanas abiertas: los pone la interfaz y los pinta la vista 3D. */
export const sensorCanvas = new Map<SensorWindow, HTMLCanvasElement>();
