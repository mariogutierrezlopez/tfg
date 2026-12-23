import type { DriverDefinition } from "../core/drivers/types";

export type ViewMode = "2d" | "3d";
export type CameraMode = "free" | "chase" | "driver";
export type Quality = "low" | "medium" | "high";

export interface ViewState {
  mode: ViewMode;
  camera: CameraMode;
  quality: Quality;
  /** Lluvia y nieve cayendo. */
  effects: boolean;
  buildings: boolean;
  fps: boolean;
}

export const DEFAULT_VIEW: ViewState = { mode: "2d", camera: "free", quality: "medium", effects: true, buildings: true, fps: false };

const DRIVER_COLORS: Record<string, string> = {
  normative: "#5f86b3", cautious: "#4f9d69", assertive: "#dd8a2e", calibrated: "#8a6fc1", "highway-env": "#2a9d9d", "agente-rl": "#d14f7b",
};
const OTHERS = ["#b0893b", "#6b7fd7", "#a3553f", "#5d8f3c", "#a8558f"];

/** En 3D el tráfico se pinta según el modelo que lo conduce. */
export function driverColor(id: string): string {
  let hash = 0;
  for (const c of id) hash = (hash * 31 + c.charCodeAt(0)) >>> 0;
  return DRIVER_COLORS[id] ?? OTHERS[hash % OTHERS.length];
}

export const driverName = (drivers: DriverDefinition[], id: string) => drivers.find((d) => d.id === id)?.name ?? id;
