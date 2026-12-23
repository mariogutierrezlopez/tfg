import { MAX_SEED, normalizeSeed, Random } from "../random";
import { movingObjects, type SceneObject, type StaticScene } from "../scene/scene";
import type { SimVehicle } from "../simulation/vehicle";
import type { World } from "../simulation/world";
import { detectBoxes, type Box2D } from "./boxes";
import { intrinsics, sensorPose } from "./camera";
import type { SensorConfig } from "./config";
import { scanLidar, type PointCloud } from "./lidar";
import { RayScene, WallIndex } from "./raycast";

/** Sensores que no necesitan dibujar nada. Solo lee el mundo: nunca lo cambia ni gasta su azar. */
export class SensorSuite {
  private readonly walls: WallIndex;

  constructor(readonly scene: StaticScene) {
    this.walls = new WallIndex(scene);
  }

  private objects(world: World): SceneObject[] {
    return [...movingObjects(world), ...this.scene.posts, ...this.scene.signs, ...this.scene.trees];
  }

  boxes(world: World, vehicle: SimVehicle, { camera }: SensorConfig): Box2D[] {
    const pose = sensorPose(vehicle.body, camera.mount);
    const objects = this.objects(world);
    const rays = new RayScene(this.walls, objects, pose.position, camera.range, vehicle.id);
    return detectBoxes(rays, objects.filter((o) => o.shape !== "tree"), pose, intrinsics(camera), camera.range, vehicle.id);
  }

  lidar(world: World, vehicle: SimVehicle, { lidar }: SensorConfig): PointCloud {
    const pose = sensorPose(vehicle.body, lidar.mount);
    const rays = new RayScene(this.walls, this.objects(world), pose.position, lidar.range, vehicle.id);
    // Azar propio, distinto en cada instante y siempre igual para la misma semilla.
    const seed = normalizeSeed((world.scenario.seed * 104_729 + Math.round(world.time * 10) * 7919) % MAX_SEED);
    return scanLidar(rays, pose, lidar, new Random(seed));
  }

  /** Qué objeto hay en una dirección, para elegir con el ratón. */
  pick(objects: SceneObject[], origin: { x: number; y: number; z: number }, d: [number, number, number], range: number): SceneObject | null {
    return new RayScene(this.walls, [...objects, ...this.scene.posts], origin, range).cast(d[0], d[1], d[2], range)?.object ?? null;
  }
}
