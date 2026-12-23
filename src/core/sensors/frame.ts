import type { SimVehicle } from "../simulation/vehicle";
import type { World } from "../simulation/world";
import { extrinsics, intrinsics, sensorPose, type SensorPose } from "./camera";
import type { SensorConfig } from "./config";

/** Matriz 4×4 por filas que pasa de los ejes del sensor (x delante, y izquierda, z arriba) al mundo. */
export function toWorld({ position: p, forward: f, left: l, up: u }: SensorPose): number[][] {
  return [[f[0], l[0], u[0], p.x], [f[1], l[1], u[1], p.y], [f[2], l[2], u[2], p.z], [0, 0, 0, 1]];
}

/** Instante, pose del vehículo y parámetros de los sensores en una captura. */
export function frameInfo(world: World, vehicle: SimVehicle, { camera, lidar }: SensorConfig) {
  const k = intrinsics(camera);
  const { x, y, heading } = vehicle.body;
  const [lon, lat] = world.network.projection.toLngLat(vehicle.body);
  return {
    time: Math.round(world.time * 10) / 10,
    vehicle: { id: vehicle.id, type: vehicle.model.id, x, y, z: 0, heading, speed: vehicle.speed, acceleration: vehicle.body.accel, lon, lat },
    camera: {
      width: k.width, height: k.height,
      intrinsics: [[k.fx, 0, k.cx], [0, k.fy, k.cy], [0, 0, 1]],
      world_to_camera: extrinsics(sensorPose(vehicle.body, camera.mount)),
    },
    lidar: { lidar_to_world: toWorld(sensorPose(vehicle.body, lidar.mount)) },
  };
}

export type FrameInfo = ReturnType<typeof frameInfo>;
