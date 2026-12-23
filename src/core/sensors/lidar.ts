import type { Random } from "../random";
import type { SensorPose } from "./camera";
import type { LidarConfig } from "./config";
import type { RayScene } from "./raycast";

export interface PointCloud {
  count: number;
  /** x, y, z de cada punto en los ejes del sensor (x delante, y izquierda, z arriba), m. */
  points: Float32Array;
  /** Clase de cada punto; el suelo es 0. */
  labels: Uint8Array;
}

export const raysOf = (c: LidarConfig) => c.channels * Math.max(1, Math.round(360 / c.resolution));

/** Una vuelta completa. Todos los rayos salen a la vez: no se simula el giro del cabezal. */
export function scanLidar(scene: RayScene, pose: SensorPose, c: LidarConfig, random: Random): PointCloud {
  const columns = Math.max(1, Math.round(360 / c.resolution));
  const points = new Float32Array(columns * c.channels * 3);
  const labels = new Uint8Array(columns * c.channels);
  const { forward: f, left: l, up: u } = pose;
  let count = 0;
  for (let j = 0; j < c.channels; j++) {
    const elevation = c.channels === 1 ? (c.lower + c.upper) / 2 : c.lower + ((c.upper - c.lower) * j) / (c.channels - 1);
    const [ce, se] = [Math.cos((elevation * Math.PI) / 180), Math.sin((elevation * Math.PI) / 180)];
    for (let i = 0; i < columns; i++) {
      const azimuth = (2 * Math.PI * i) / columns;
      const [x, y, z] = [Math.cos(azimuth) * ce, Math.sin(azimuth) * ce, se];
      const hit = scene.cast(x * f[0] + y * l[0] + z * u[0], x * f[1] + y * l[1] + z * u[1], x * f[2] + y * l[2] + z * u[2], c.range, true);
      if (!hit) continue;
      const d = c.noise > 0 ? Math.max(0.01, hit.distance + c.noise * gaussian(random)) : hit.distance;
      points.set([x * d, y * d, z * d], count * 3);
      labels[count++] = hit.cls;
    }
  }
  return { count, points: points.slice(0, count * 3), labels: labels.slice(0, count) };
}

const gaussian = (random: Random) => Math.sqrt(-2 * Math.log(1 - random.next())) * Math.cos(2 * Math.PI * random.next());
