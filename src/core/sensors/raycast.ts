import { CLASS_ID } from "../scene/classes";
import type { SceneObject, StaticScene } from "../scene/scene";
import { BOUNDS, solid, type Part, type ShapeId } from "../scene/shapes";

/** Pieza preparada para cortar rayos: semiplanos de la base y dos tapas. */
interface Prism {
  axis: Part["axis"];
  from: number;
  to: number;
  /** a, b, c por arista: dentro si a·u + b·v ≤ c. */
  planes: Float64Array;
}

const PRISMS = new Map<ShapeId, Prism[]>();
function prismsOf(shape: ShapeId): Prism[] {
  let prisms = PRISMS.get(shape);
  if (!prisms) {
    prisms = solid(shape).map(({ axis, profile, from, to }) => {
      const area = profile.reduce((s, p, i) => { const q = profile[(i + 1) % profile.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0);
      const sign = area > 0 ? 1 : -1;
      const planes = new Float64Array(profile.length * 3);
      profile.forEach((p, i) => {
        const q = profile[(i + 1) % profile.length];
        const [a, b] = [(q[1] - p[1]) * sign, (p[0] - q[0]) * sign];
        planes.set([a, b, a * p[0] + b * p[1]], i * 3);
      });
      return { axis, from, to, planes };
    });
    PRISMS.set(shape, prisms);
  }
  return prisms;
}

const CELL = 16;
/** Sectores en que se reparten los objetos alrededor del sensor. */
const SECTORS = 360;

/** Fachadas repartidas en una rejilla. Se construye una vez por zona. */
export class WallIndex {
  private readonly cells = new Map<number, number[]>();
  /** x0, y0, x1, y1, altura. */
  private readonly walls: number[] = [];

  constructor(scene: StaticScene) {
    for (const b of scene.buildings) {
      for (const ring of b.rings) {
        ring.forEach((p, i) => {
          const q = ring[(i + 1) % ring.length];
          const id = this.walls.length;
          this.walls.push(p.x, p.y, q.x, q.y, b.height);
          const [cx0, cx1] = [Math.floor(Math.min(p.x, q.x) / CELL), Math.floor(Math.max(p.x, q.x) / CELL)];
          const [cy0, cy1] = [Math.floor(Math.min(p.y, q.y) / CELL), Math.floor(Math.max(p.y, q.y) / CELL)];
          for (let x = cx0; x <= cx1; x++) {
            for (let y = cy0; y <= cy1; y++) {
              const k = WallIndex.key(x, y);
              const cell = this.cells.get(k);
              if (cell) cell.push(id);
              else this.cells.set(k, [id]);
            }
          }
        });
      }
    }
  }

  private static key(x: number, y: number) {
    return (x + 32768) * 65536 + y + 32768;
  }

  /** Distancia a la primera fachada, o `max` si no hay ninguna antes. */
  cast(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, max: number): number {
    if (!this.walls.length) return max;
    let [cx, cy] = [Math.floor(ox / CELL), Math.floor(oy / CELL)];
    const [stepX, stepY] = [dx > 0 ? 1 : -1, dy > 0 ? 1 : -1];
    const [deltaX, deltaY] = [Math.abs(CELL / dx), Math.abs(CELL / dy)];
    let nextX = dx === 0 ? Infinity : ((cx + (dx > 0 ? 1 : 0)) * CELL - ox) / dx;
    let nextY = dy === 0 ? Infinity : ((cy + (dy > 0 ? 1 : 0)) * CELL - oy) / dy;
    let best = max;
    const { walls } = this;
    for (let entry = 0; entry <= best; ) {
      const cell = this.cells.get(WallIndex.key(cx, cy));
      if (cell) {
        for (const i of cell) {
          const [ex, ey] = [walls[i + 2] - walls[i], walls[i + 3] - walls[i + 1]];
          const den = dx * ey - dy * ex;
          if (den === 0) continue;
          const [wx, wy] = [walls[i] - ox, walls[i + 1] - oy];
          const t = (wx * ey - wy * ex) / den;
          if (t <= 0 || t >= best) continue;
          const u = (wx * dy - wy * dx) / den;
          const z = oz + dz * t;
          if (u >= 0 && u <= 1 && z >= 0 && z <= walls[i + 4]) best = t;
        }
      }
      entry = Math.min(nextX, nextY);
      if (nextX < nextY) {
        cx += stepX;
        nextX += deltaX;
      } else {
        cy += stepY;
        nextY += deltaY;
      }
      if (entry === Infinity) break;
    }
    return best;
  }
}

export interface Hit {
  distance: number;
  cls: number;
  /** Objeto alcanzado; null si es el suelo o una fachada. */
  object: SceneObject | null;
}

interface Candidate extends SceneObject { cos: number; sin: number }

/** Todo lo que puede ver un sensor desde un punto. Se crea uno por captura. */
export class RayScene {
  private readonly sectors: Candidate[][] = Array.from({ length: SECTORS }, () => []);

  constructor(
    private readonly walls: WallIndex, objects: Iterable<SceneObject>,
    private readonly origin: { x: number; y: number; z: number }, range: number,
    /** El vehículo que lleva el sensor no se ve a sí mismo. */
    exclude?: string,
  ) {
    for (const o of objects) {
      if (o.id === exclude) continue;
      const b = BOUNDS[o.shape];
      const radius = o.scale * Math.hypot(Math.max(-b.x0, b.x1), Math.max(-b.y0, b.y1));
      const [dx, dy] = [o.x - origin.x, o.y - origin.y];
      const d = Math.hypot(dx, dy);
      if (d - radius > range) continue;
      const candidate: Candidate = { ...o, cos: Math.cos(o.heading), sin: Math.sin(o.heading) };
      if (d <= radius + 0.01) {
        this.sectors.forEach((s) => s.push(candidate));
        continue;
      }
      const half = Math.asin(radius / d);
      const centre = Math.atan2(dy, dx);
      const width = (2 * Math.PI) / SECTORS;
      for (let k = Math.floor((centre - half) / width); k <= Math.floor((centre + half) / width); k++) {
        this.sectors[((k % SECTORS) + SECTORS) % SECTORS].push(candidate);
      }
    }
  }

  /** Primer choque de un rayo de dirección unitaria. Con `ground`, también cuenta el suelo. */
  cast(dx: number, dy: number, dz: number, max: number, ground = false): Hit | null {
    const { x, y, z } = this.origin;
    let cls = -1;
    let object: SceneObject | null = null;
    let distance = max;
    if (ground && dz < 0 && -z / dz < distance) {
      distance = -z / dz;
      cls = CLASS_ID.unlabeled;
    }
    const wall = this.walls.cast(x, y, z, dx, dy, dz, distance);
    if (wall < distance) {
      distance = wall;
      cls = CLASS_ID.building;
    }
    const sector = Math.floor((Math.atan2(dy, dx) / (2 * Math.PI)) * SECTORS);
    for (const o of this.sectors[((sector % SECTORS) + SECTORS) % SECTORS]) {
      const t = this.castObject(o, dx, dy, dz, distance);
      if (t < distance) {
        distance = t;
        cls = o.cls;
        object = o;
      }
    }
    return cls < 0 ? null : { distance, cls, object };
  }

  /** Distancia a un objeto concreto, o `max` si el rayo no lo toca antes. */
  castObject(o: SceneObject & { cos?: number; sin?: number }, dx: number, dy: number, dz: number, max: number): number {
    const cos = o.cos ?? Math.cos(o.heading);
    const sin = o.sin ?? Math.sin(o.heading);
    const k = 1 / o.scale;
    const [rx, ry] = [this.origin.x - o.x, this.origin.y - o.y];
    const lx = (rx * cos + ry * sin) * k;
    const ly = (ry * cos - rx * sin) * k;
    const lz = this.origin.z * k;
    const ex = (dx * cos + dy * sin) * k;
    const ey = (dy * cos - dx * sin) * k;
    const ez = dz * k;
    const b = BOUNDS[o.shape];
    // Caja envolvente: casi todos los rayos se descartan aquí.
    let [near, far] = [0, max];
    for (const [p, d, lo, hi] of [[lx, ex, b.x0, b.x1], [ly, ey, b.y0, b.y1], [lz, ez, b.z0, b.z1]]) {
      if (Math.abs(d) < 1e-12) {
        if (p < lo || p > hi) return max;
        continue;
      }
      const [t0, t1] = [(lo - p) / d, (hi - p) / d];
      near = Math.max(near, Math.min(t0, t1));
      far = Math.min(far, Math.max(t0, t1));
      if (near > far) return max;
    }
    let best = max;
    for (const prism of prismsOf(o.shape)) {
      const { axis, planes, from, to } = prism;
      const [pu, pv, pw] = axis === "y" ? [lx, lz, ly] : axis === "x" ? [ly, lz, lx] : [lx, ly, lz];
      const [du, dv, dw] = axis === "y" ? [ex, ez, ey] : axis === "x" ? [ey, ez, ex] : [ex, ey, ez];
      let [enter, exit] = [0, best];
      if (Math.abs(dw) < 1e-12) {
        if (pw < from || pw > to) continue;
      } else {
        const [t0, t1] = [(from - pw) / dw, (to - pw) / dw];
        enter = Math.max(enter, Math.min(t0, t1));
        exit = Math.min(exit, Math.max(t0, t1));
      }
      for (let i = 0; i < planes.length && enter <= exit; i += 3) {
        const den = planes[i] * du + planes[i + 1] * dv;
        const gap = planes[i + 2] - planes[i] * pu - planes[i + 1] * pv;
        if (Math.abs(den) < 1e-12) {
          if (gap < 0) exit = -1;
        } else if (den > 0) exit = Math.min(exit, gap / den);
        else enter = Math.max(enter, gap / den);
      }
      if (enter <= exit && enter > 0 && enter < best) best = enter;
    }
    return best;
  }
}
