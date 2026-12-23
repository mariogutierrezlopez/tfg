import { BufferAttribute, BufferGeometry, ShapeUtils, Vector2 } from "three";
import type { Polyline } from "../core/geometry/polyline";
import type { Vec } from "../core/geometry/vector";
import type { RoadNetwork } from "../core/network/types";
import { stopLine } from "../core/scene/controls";
import { regulated } from "../core/scene/controls";
import { arrowPolygons, laneArrows } from "../core/scene/markings";
import { SHAPES, vertices, type ShapeId } from "../core/scene/shapes";
import type { Building } from "../core/scene/surroundings";
import { rgb } from "./material";

type P3 = [number, number, number];
type RGB = [number, number, number];

/** Acumula triángulos sueltos: cada cara con su normal, para que se vean facetas. */
class Mesher {
  readonly position: number[] = [];
  readonly normal: number[] = [];
  readonly color: number[] = [];
  readonly paint: number[] = [];
  readonly light: number[] = [];
  readonly wall: number[] = [];

  triangle(a: P3, b: P3, c: P3, n: P3, color: RGB, paint = 0, light = 0) {
    this.position.push(...a, ...b, ...c);
    for (let i = 0; i < 3; i++) {
      this.normal.push(...n);
      this.color.push(...color);
      this.paint.push(paint);
      this.light.push(light);
    }
  }

  build(walls = false): BufferGeometry {
    const g = new BufferGeometry();
    const set = (name: string, data: number[], size: number) => g.setAttribute(name, new BufferAttribute(new Float32Array(data), size));
    set("position", this.position, 3);
    set("normal", this.normal, 3);
    set("color", this.color, 3);
    set("aPaint", this.paint, 1);
    set("aLight", this.light, 1);
    if (walls) set("aWall", this.wall, 3);
    return g;
  }
}

/** Malla de un modelo. De lejos se quitan los detalles y las ruedas. */
export function shapeGeometry(shape: ShapeId, detailed: boolean): BufferGeometry {
  const m = new Mesher();
  for (const part of SHAPES[shape]) {
    if (!detailed && (part.detail || part.color === "#1d2126")) continue;
    const v = vertices(part);
    const n = part.profile.length;
    const centre = [0, 1, 2].map((k) => v.reduce((a, p) => a + p[k], 0) / v.length);
    const paint = part.color === "paint" ? 1 : 0;
    const color = paint ? ([1, 1, 1] as RGB) : rgb(part.color);
    const face = (a: P3, b: P3, c: P3) => {
      const [u, w] = [[b[0] - a[0], b[1] - a[1], b[2] - a[2]], [c[0] - a[0], c[1] - a[1], c[2] - a[2]]];
      let normal: P3 = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
      const length = Math.hypot(...normal);
      if (length < 1e-9) return;
      normal = normal.map((x) => x / length) as P3;
      const outward = normal.reduce((s, x, k) => s + x * ((a[k] + b[k] + c[k]) / 3 - centre[k]), 0) > 0;
      if (outward) m.triangle(a, b, c, normal, color, paint, part.light);
      else m.triangle(a, c, b, normal.map((x) => -x) as P3, color, paint, part.light);
    };
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      face(v[i], v[j], v[n + j]);
      face(v[i], v[n + j], v[n + i]);
      if (i > 0 && i < n - 1) {
        face(v[0], v[i], v[i + 1]);
        face(v[n], v[n + i], v[n + i + 1]);
      }
    }
  }
  return m.build();
}

const FACADES = ["#d9cdb8", "#cbb8a0", "#c9a78c", "#dcd6cb", "#b98f78", "#d4c4a2", "#c7c5c0", "#e0d5c3"].map(rgb);
const ROOF = rgb("#cdc6bd");
const BLOCK = 160;

/** Edificios agrupados por manzanas de rejilla, para no dibujar los que quedan fuera de la vista. */
export function buildingGeometries(buildings: Building[]): BufferGeometry[] {
  const blocks = new Map<string, Mesher>();
  for (const b of buildings) {
    const [outline] = b.rings;
    const k = `${Math.floor(outline[0].x / BLOCK)},${Math.floor(outline[0].y / BLOCK)}`;
    const m = blocks.get(k) ?? blocks.set(k, new Mesher()).get(k)!;
    // El color depende del sitio, así que es siempre el mismo.
    const tone = FACADES[Math.abs(Math.round(outline[0].x / 14) * 31 + Math.round(outline[0].y / 14) * 17) % FACADES.length];
    const h = b.height;
    for (const ring of b.rings) {
      let along = 0;
      ring.forEach((p, i) => {
        const q = ring[(i + 1) % ring.length];
        const length = Math.hypot(q.x - p.x, q.y - p.y);
        if (length < 0.01) return;
        const n: P3 = [(q.y - p.y) / length, (p.x - q.x) / length, 0];
        m.triangle([p.x, p.y, 0], [q.x, q.y, 0], [q.x, q.y, h], n, tone);
        m.triangle([p.x, p.y, 0], [q.x, q.y, h], [p.x, p.y, h], n, tone);
        // En los muros muy cortos no caben ventanas.
        const top = length > 2.4 ? h : 0;
        m.wall.push(along, 0, top, along + length, 0, top, along + length, h, top, along, 0, top, along + length, h, top, along, h, top);
        along += length;
      });
    }
    const [contour, ...holes] = b.rings.map((r) => r.map((p) => new Vector2(p.x, p.y)));
    const all = [contour, ...holes].flat();
    for (const [i, j, l] of ShapeUtils.triangulateShape(contour, holes)) {
      const at = (v: Vector2): P3 => [v.x, v.y, h];
      m.triangle(at(all[i]), at(all[j]), at(all[l]), [0, 0, 1], ROOF);
      m.wall.push(0, 0, 0, 0, 0, 0, 0, 0, 0);
    }
  }
  return [...blocks.values()].map((m) => m.build(true));
}

function quad(m: Mesher, a: Vec, b: Vec, c: Vec, d: Vec, color: RGB) {
  const p = (v: Vec): P3 => [v.x, v.y, 0];
  m.triangle(p(a), p(b), p(c), [0, 0, 1], color);
  m.triangle(p(a), p(c), p(d), [0, 0, 1], color);
}

function ribbon(m: Mesher, path: Polyline, left: number, right: number, color: RGB) {
  const [l, r] = [path.offset(left).points, path.offset(-right).points];
  const n = Math.min(l.length, r.length);
  for (let i = 1; i < n; i++) quad(m, r[i - 1], r[i], l[i], l[i - 1], color);
}

/** Banda de acera que se dibuja junto a la calzada: el mapa no trae su superficie. */
export const SIDEWALK = 4;
const WHITE = rgb("#f4f6f7");

export interface GroundGeometry { sidewalk: BufferGeometry; road: BufferGeometry; markings: BufferGeometry; cycleway: BufferGeometry }

export function groundGeometry(net: RoadNetwork): GroundGeometry {
  const [sidewalk, road, markings, cycleway] = [new Mesher(), new Mesher(), new Mesher(), new Mesher()];
  const PLAIN: RGB = [1, 1, 1];
  const paths = [
    ...net.lanes.map((l) => ({ path: l.path, half: l.width / 2 })),
    ...[...net.junctions.values()].flatMap((j) =>
      j.connectors.filter((c) => c.turn !== "uturn").map((c) => ({ path: c.path, half: c.from.width / 2 }))),
  ];
  for (const { path, half } of paths) {
    ribbon(sidewalk, path, half + SIDEWALK, half + SIDEWALK, PLAIN);
    ribbon(road, path, half + 0.35, half + 0.35, PLAIN);
  }
  for (const e of net.edges.values()) {
    e.lanes.forEach((lane, i) => {
      const { path, width } = lane;
      if (i === 0) ribbon(markings, path.offset(-width / 2 + 0.05), 0.06, 0.06, WHITE);
      const line = path.offset(width / 2);
      if (i === e.lanes.length - 1) ribbon(markings, line, 0.06, 0.06, WHITE);
      else if (path.length > 8) {
        for (let s = 1; s < line.length - 2; s += 5) ribbon(markings, line.slice(s, s + 2), 0.07, 0.07, WHITE);
      }
    });
  }
  for (const arrow of laneArrows(net)) {
    for (const polygon of arrowPolygons(arrow)) {
      // Hacia arriba siempre, para que no la descarte el sombreador por estar del revés.
      const [a, b, c] = polygon;
      const points = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x) > 0 ? polygon : [...polygon].reverse();
      for (let i = 1; i < points.length - 1; i++) {
        const at = (p: Vec): P3 => [p.x, p.y, 0];
        markings.triangle(at(points[0]), at(points[i]), at(points[i + 1]), [0, 0, 1], WHITE);
      }
    }
  }
  for (const e of regulated(net)) {
    const { centre: c, half, nx, ny } = stopLine(e);
    const [tx, ty] = [ny, -nx];
    // Línea continua en stop y semáforo; dientes en el ceda.
    const steps = e.control.kind === "yield" ? Math.max(1, Math.round(half * 1.2)) : 1;
    for (let i = 0; i < steps; i++) {
      const [a, b] = [-half + (2 * half * i) / steps, -half + (2 * half * (i + (steps > 1 ? 0.55 : 1))) / steps];
      const at = (s: number, t: number) => ({ x: c.x + nx * s + tx * t, y: c.y + ny * s + ty * t });
      quad(markings, at(a, -0.4), at(a, 0), at(b, 0), at(b, -0.4), WHITE);
    }
  }
  for (const p of net.vulnerable) {
    if (!p.usable) continue;
    if (p.kind === "cyclist") {
      ribbon(cycleway, p.line, 0.6, 0.6, PLAIN);
      continue;
    }
    if (p.id.endsWith("b")) continue;
    for (let s = 0.8; s < p.line.length - 0.8; s += 1) ribbon(markings, p.line.slice(s, Math.min(s + 0.5, p.line.length)), 1.6, 1.6, WHITE);
  }
  return { sidewalk: sidewalk.build(), road: road.build(), markings: markings.build(), cycleway: cycleway.build() };
}

/** Líneas de detención que toman el color del semáforo; seis vértices cada una. */
export function signalLines(net: RoadNetwork) {
  const m = new Mesher();
  const edges = regulated(net).filter((e) => e.control.controllerId);
  for (const e of edges) {
    const { centre: c, half, nx, ny } = stopLine(e);
    const at = (s: number, t: number) => ({ x: c.x + nx * s + ny * t, y: c.y + ny * s - nx * t });
    quad(m, at(-half, -0.6), at(-half, 0.2), at(half, 0.2), at(half, -0.6), [1, 0, 0]);
  }
  return { geometry: m.build(), edges };
}

export function ribbonGeometry(path: Polyline, half: number, color: string): BufferGeometry {
  const m = new Mesher();
  ribbon(m, path, half, half, rgb(color));
  return m.build();
}

/** Plano del suelo alrededor de la zona. */
export function planeGeometry(size: number): BufferGeometry {
  const m = new Mesher();
  quad(m, { x: -size, y: -size }, { x: size, y: -size }, { x: size, y: size }, { x: -size, y: size }, [1, 1, 1]);
  return m.build();
}
