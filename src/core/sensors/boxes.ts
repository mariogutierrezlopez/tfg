import type { SceneObject } from "../scene/scene";
import { BOUNDS, solid, vertices, type ShapeId } from "../scene/shapes";
import { pixelRay, project, type Intrinsics, type SensorPose } from "./camera";
import type { RayScene } from "./raycast";

export interface Box2D {
  id: string;
  shape: ShapeId;
  cls: number;
  /** x, y, ancho y alto de lo que se ve, en píxeles. */
  bbox: [number, number, number, number];
  /** Superficie visible, en píxeles. */
  area: number;
  /** Parte de su silueta dentro de la imagen que no tapa nada, de 0 a 1. */
  visibility: number;
  /** La imagen corta el objeto. */
  truncated: boolean;
  distance: number;
}

const NEAR = 0.1;
/** Rayos por lado, como mucho, para decidir qué parte de un objeto se ve. */
const SAMPLES = 28;
/** Más pequeño que esto no se etiqueta, píxeles. */
const MIN_SIZE = 3;

const CORNERS = new Map<ShapeId, [number, number, number][]>();
const cornersOf = (shape: ShapeId) => CORNERS.get(shape) ?? CORNERS.set(shape, solid(shape).flatMap(vertices)).get(shape)!;

/** Contorno en la imagen de un objeto entero, tapado o no. Null si queda detrás de la cámara. */
function outline(o: SceneObject, pose: SensorPose, k: Intrinsics) {
  const [cos, sin] = [Math.cos(o.heading), Math.sin(o.heading)];
  const at = ([x, y, z]: [number, number, number]) =>
    project(pose, k, o.x + (x * cos - y * sin) * o.scale, o.y + (x * sin + y * cos) * o.scale, z * o.scale);
  let points = cornersOf(o.shape).map(at);
  if (points.every((p) => p.depth < NEAR)) return null;
  if (points.some((p) => p.depth < NEAR)) {
    // Muy cerca: se recorta la caja envolvente por el plano de la cámara.
    const b = BOUNDS[o.shape];
    const c = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => at([i & 1 ? b.x1 : b.x0, i & 2 ? b.y1 : b.y0, i & 4 ? b.z1 : b.z0]));
    const cut: typeof points = c.filter((p) => p.depth >= NEAR);
    for (let i = 0; i < 8; i++) {
      for (const bit of [1, 2, 4]) {
        const [p, q] = [c[i], c[i | bit]];
        if (i & bit || p.depth < NEAR === q.depth < NEAR) continue;
        const t = (NEAR - p.depth) / (q.depth - p.depth);
        const mix = (a: number, b2: number, centre: number) => centre + ((a - centre) * p.depth * (1 - t) + (b2 - centre) * q.depth * t) / NEAR;
        cut.push({ u: mix(p.u, q.u, k.cx), v: mix(p.v, q.v, k.cy), depth: NEAR });
      }
    }
    points = cut;
  }
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const p of points) {
    x0 = Math.min(x0, p.u);
    x1 = Math.max(x1, p.u);
    y0 = Math.min(y0, p.v);
    y1 = Math.max(y1, p.v);
  }
  return { x0, y0, x1, y1 };
}

/**
 * Cajas de los objetos que se ven. Cada uno se sondea con una rejilla de rayos
 * desde la cámara: lo tapado por completo no genera caja y lo tapado a medias
 * da la caja de la parte visible.
 */
export function detectBoxes(scene: RayScene, objects: Iterable<SceneObject>, pose: SensorPose, k: Intrinsics, range: number, exclude?: string): Box2D[] {
  const out: Box2D[] = [];
  for (const o of objects) {
    if (o.id === exclude) continue;
    const distance = Math.hypot(o.x - pose.position.x, o.y - pose.position.y);
    if (distance > range) continue;
    const full = outline(o, pose, k);
    if (!full) continue;
    const [x0, y0, x1, y1] = [Math.max(0, full.x0), Math.max(0, full.y0), Math.min(k.width, full.x1), Math.min(k.height, full.y1)];
    if (x1 - x0 < 1 || y1 - y0 < 1 || Math.max(x1 - x0, y1 - y0) < MIN_SIZE) continue;
    const [nx, ny] = [x1 - x0, y1 - y0].map((size) => Math.max(1, Math.min(SAMPLES, Math.ceil(size / 2))));
    const [stepX, stepY] = [(x1 - x0) / nx, (y1 - y0) / ny];
    // Filas y columnas extremas en que aparece el objeto (own) y en que además se ve (seen).
    const own = [nx, ny, -1, -1];
    const seen = [nx, ny, -1, -1];
    let [silhouette, visible] = [0, 0];
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const [dx, dy, dz] = pixelRay(pose, k, x0 + (i + 0.5) * stepX, y0 + (j + 0.5) * stepY);
        const t = scene.castObject(o, dx, dy, dz, 1e6);
        if (t === 1e6) continue;
        silhouette++;
        grow(own, i, j);
        const hit = scene.cast(dx, dy, dz, t - 1e-6);
        if (hit) continue;
        visible++;
        grow(seen, i, j);
      }
    }
    if (!visible) continue;
    // Donde nada tapa el borde vale el contorno exacto; si no, el de la rejilla.
    const left = seen[0] === own[0] ? x0 : x0 + seen[0] * stepX;
    const top = seen[1] === own[1] ? y0 : y0 + seen[1] * stepY;
    const right = seen[2] === own[2] ? x1 : x0 + (seen[2] + 1) * stepX;
    const bottom = seen[3] === own[3] ? y1 : y0 + (seen[3] + 1) * stepY;
    out.push({
      id: o.id, shape: o.shape, cls: o.cls, bbox: [left, top, right - left, bottom - top], area: visible * stepX * stepY,
      visibility: visible / silhouette, distance,
      truncated: full.x0 < 0 || full.y0 < 0 || full.x1 > k.width || full.y1 > k.height,
    });
  }
  return out.sort((a, b) => a.distance - b.distance || (a.id < b.id ? -1 : 1));
}

function grow(range: number[], i: number, j: number) {
  range[0] = Math.min(range[0], i);
  range[1] = Math.min(range[1], j);
  range[2] = Math.max(range[2], i);
  range[3] = Math.max(range[3], j);
}
