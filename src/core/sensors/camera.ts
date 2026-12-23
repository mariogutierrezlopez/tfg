import type { CameraConfig, Mount } from "./config";

export interface Pose3 { x: number; y: number; heading: number }
type V3 = [number, number, number];

/** Posición y ejes de un sensor en el mundo (x este, y norte, z arriba). */
export interface SensorPose {
  position: { x: number; y: number; z: number };
  forward: V3;
  left: V3;
  up: V3;
}

export function sensorPose(vehicle: Pose3, m: Mount): SensorPose {
  const [c, s] = [Math.cos(vehicle.heading), Math.sin(vehicle.heading)];
  const yaw = vehicle.heading + (m.yaw * Math.PI) / 180;
  const pitch = (m.pitch * Math.PI) / 180;
  const [cy, sy, cp, sp] = [Math.cos(yaw), Math.sin(yaw), Math.cos(pitch), Math.sin(pitch)];
  return {
    position: { x: vehicle.x + m.x * c - m.y * s, y: vehicle.y + m.x * s + m.y * c, z: m.z },
    forward: [cy * cp, sy * cp, sp], left: [-sy, cy, 0], up: [-cy * sp, -sy * sp, cp],
  };
}

export interface Intrinsics { width: number; height: number; fx: number; fy: number; cx: number; cy: number }

/** Cámara estenopeica sin distorsión y con píxeles cuadrados. El píxel (0, 0) empieza en la esquina superior izquierda. */
export function intrinsics({ width, height, fov }: CameraConfig): Intrinsics {
  const f = width / 2 / Math.tan((fov * Math.PI) / 360);
  return { width, height, fx: f, fy: f, cx: width / 2, cy: height / 2 };
}

/** Matriz 4×4 por filas que pasa del mundo a la cámara con los ejes de OpenCV: x derecha, y abajo, z delante. */
export function extrinsics({ position: p, forward, left, up }: SensorPose): number[][] {
  const row = (a: V3, sign: number) => [sign * a[0], sign * a[1], sign * a[2], -sign * (a[0] * p.x + a[1] * p.y + a[2] * p.z)];
  return [row(left, -1), row(up, -1), row(forward, 1), [0, 0, 0, 1]];
}

/** Píxel en el que cae un punto y su profundidad sobre el eje óptico. Si es negativa, está detrás. */
export function project(pose: SensorPose, k: Intrinsics, x: number, y: number, z: number): { u: number; v: number; depth: number } {
  const [dx, dy, dz] = [x - pose.position.x, y - pose.position.y, z - pose.position.z];
  const dot = (a: V3) => a[0] * dx + a[1] * dy + a[2] * dz;
  const depth = dot(pose.forward);
  return { u: k.cx - (k.fx * dot(pose.left)) / depth, v: k.cy - (k.fy * dot(pose.up)) / depth, depth };
}

/** Dirección unitaria del rayo que pasa por un píxel. */
export function pixelRay({ forward, left, up }: SensorPose, k: Intrinsics, u: number, v: number): V3 {
  const [a, b] = [(k.cx - u) / k.fx, (k.cy - v) / k.fy];
  const d = [0, 1, 2].map((i) => forward[i] + a * left[i] + b * up[i]);
  const n = Math.hypot(d[0], d[1], d[2]);
  return [d[0] / n, d[1] / n, d[2] / n];
}
