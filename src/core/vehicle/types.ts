export type VehicleTypeId = "car" | "van" | "truck" | "bus" | "motorcycle" | "bicycle";

export interface VehicleModel {
  id: VehicleTypeId;
  label: string;
  length: number;
  width: number;
  /** kg */
  mass: number;
  wheelbase: number;
  /** Reparto del peso: distancia del centro de masas al eje delantero / batalla. */
  cgRatio: number;
  /** Potencia máxima en rueda, W. */
  power: number;
  /** Fuerza de tracción máxima, N. */
  maxDriveForce: number;
  /** Coeficiente aerodinámico por área frontal, m². */
  dragArea: number;
  maxSteer: number;
  /** Aceleración y deceleración cómodas, m/s². */
  comfortAccel: number;
  comfortBrake: number;
}

export const VEHICLES: Record<VehicleTypeId, VehicleModel> = {
  car: {
    id: "car", label: "Turismo", length: 4.5, width: 1.82, mass: 1450, wheelbase: 2.65, cgRatio: 0.46,
    power: 90_000, maxDriveForce: 6000, dragArea: 0.65, maxSteer: 0.62, comfortAccel: 1.8, comfortBrake: 2.2,
  },
  van: {
    id: "van", label: "Furgoneta", length: 5.5, width: 2.0, mass: 2400, wheelbase: 3.3, cgRatio: 0.5,
    power: 95_000, maxDriveForce: 7500, dragArea: 1.5, maxSteer: 0.62, comfortAccel: 1.4, comfortBrake: 2.0,
  },
  truck: {
    id: "truck", label: "Camión", length: 9, width: 2.5, mass: 14_000, wheelbase: 4.8, cgRatio: 0.6,
    power: 220_000, maxDriveForce: 32_000, dragArea: 5.2, maxSteer: 0.72, comfortAccel: 1.0, comfortBrake: 1.7,
  },
  bus: {
    id: "bus", label: "Autobús", length: 11.5, width: 2.5, mass: 15_500, wheelbase: 5.8, cgRatio: 0.6,
    power: 230_000, maxDriveForce: 33_000, dragArea: 4.6, maxSteer: 0.85, comfortAccel: 1.0, comfortBrake: 1.6,
  },
  motorcycle: {
    id: "motorcycle", label: "Moto", length: 2.15, width: 0.8, mass: 280, wheelbase: 1.45, cgRatio: 0.5,
    power: 50_000, maxDriveForce: 2200, dragArea: 0.45, maxSteer: 0.6, comfortAccel: 2.4, comfortBrake: 2.6,
  },
  bicycle: {
    id: "bicycle", label: "Bicicleta", length: 1.8, width: 0.6, mass: 90, wheelbase: 1.05, cgRatio: 0.5,
    power: 250, maxDriveForce: 180, dragArea: 0.6, maxSteer: 0.7, comfortAccel: 0.9, comfortBrake: 2,
  },
};

export type Weather = "dry" | "rain" | "snow";

/** Rozamiento neumático-asfalto y prudencia que adoptan los conductores. */
export const WEATHER: Record<Weather, { label: string; friction: number; speedFactor: number }> = {
  dry: { label: "Seco", friction: 0.9, speedFactor: 1 },
  rain: { label: "Lluvia", friction: 0.6, speedFactor: 0.88 },
  snow: { label: "Nieve", friction: 0.28, speedFactor: 0.6 },
};
