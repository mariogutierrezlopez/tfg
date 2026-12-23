import type { VehicleTypeId } from "../vehicle/types";
import { BOUNDS } from "../scene/shapes";

/** Colocación en el vehículo: metros desde su centro (x delante, y izquierda, z desde el suelo) y grados. */
export interface Mount {
  x: number;
  y: number;
  z: number;
  /** Positivo, a la izquierda. */
  yaw: number;
  /** Positivo, hacia arriba. */
  pitch: number;
}

export interface CameraConfig {
  mount: Mount;
  width: number;
  height: number;
  /** Campo de visión horizontal, grados. */
  fov: number;
  /** Alcance del mapa de profundidad y de las cajas, m. */
  range: number;
}

export interface LidarConfig {
  mount: Mount;
  channels: number;
  /** Ángulos del canal más bajo y del más alto, grados. */
  lower: number;
  upper: number;
  /** Separación horizontal entre rayos, grados. */
  resolution: number;
  range: number;
  /** Desviación típica del error de distancia, m. */
  noise: number;
}

export interface SensorConfig {
  camera: CameraConfig;
  lidar: LidarConfig;
  /** Capturas por segundo de simulación. Divide a las 10 decisiones por segundo del núcleo. */
  rate: 1 | 2 | 5 | 10;
}

export const RATES = [1, 2, 5, 10] as const;
/** Fotogramas de una grabación, como mucho. */
export const MAX_FRAMES = 600;

type Partially<T> = { [K in keyof T]?: T[K] extends object ? Partially<T[K]> : T[K] };
export type SensorPatch = Partially<Pick<SensorConfig, "camera" | "lidar">>;

/** Cambia solo lo que se indica y comprueba que los números tienen sentido. */
export function withPatch(base: SensorConfig, patch: SensorPatch): SensorConfig {
  const { camera, lidar } = {
    camera: { ...base.camera, ...patch.camera, mount: { ...base.camera.mount, ...patch.camera?.mount } },
    lidar: { ...base.lidar, ...patch.lidar, mount: { ...base.lidar.mount, ...patch.lidar?.mount } },
  };
  const check = (name: string, value: number, min: number, max: number) => {
    if (!(value >= min && value <= max)) throw new Error(`Sensores: «${name}» debe estar entre ${min} y ${max}.`);
  };
  check("camera.width", camera.width, 16, 4096);
  check("camera.height", camera.height, 16, 4096);
  check("camera.fov", camera.fov, 5, 160);
  check("camera.range", camera.range, 1, 650);
  check("lidar.channels", lidar.channels, 1, 256);
  check("lidar.resolution", lidar.resolution, 0.05, 90);
  check("lidar.range", lidar.range, 1, 1000);
  check("lidar.noise", lidar.noise, 0, 5);
  check("lidar.lower", lidar.lower, -90, lidar.upper);
  return { ...base, camera, lidar };
}

/** Cámara tras el parabrisas y lidar en el techo. */
export function defaultSensors(type: VehicleTypeId): SensorConfig {
  const { x1, z1 } = BOUNDS[type];
  const round = (v: number) => Math.round(v * 10) / 10;
  const tall = type === "bus" || type === "truck";
  return {
    camera: {
      mount: { x: round(tall ? x1 : x1 * 0.2), y: 0, z: round(tall ? 2.2 : Math.max(1.3, z1 - 0.1)), yaw: 0, pitch: 0 },
      width: 480, height: 270, fov: 90, range: 200,
    },
    lidar: { mount: { x: 0, y: 0, z: round(z1 + 0.3), yaw: 0, pitch: 0 }, channels: 32, lower: -25, upper: 15, resolution: 1, range: 80, noise: 0.02 },
    rate: 5,
  };
}
