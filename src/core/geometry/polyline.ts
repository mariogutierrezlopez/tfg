import { clamp, dist, wrapAngle, type Vec } from "./vector";

export interface Pose extends Vec {
  heading: number;
}

export interface PolylineProjection {
  /** Distancia recorrida hasta el punto más cercano. */
  s: number;
  /** Desviación lateral con signo: positiva a la izquierda. */
  d: number;
  distance: number;
}

/** Línea quebrada parametrizada por longitud de arco. */
export class Polyline {
  readonly points: Vec[];
  readonly cumulative: number[];
  readonly length: number;

  constructor(points: Vec[]) {
    const clean = points.filter((p, i) => i === 0 || dist(p, points[i - 1]) > 1e-4);
    if (clean.length === 1) clean.push({ x: clean[0].x + 1e-3, y: clean[0].y });
    this.points = clean;
    this.cumulative = [0];
    for (let i = 1; i < clean.length; i++) {
      this.cumulative.push(this.cumulative[i - 1] + dist(clean[i - 1], clean[i]));
    }
    this.length = this.cumulative[clean.length - 1];
  }

  private box: { x0: number; x1: number; y0: number; y1: number } | null = null;

  /** Descarte rápido: falso solo si el punto está a más de `margin` de la línea. */
  mayBeWithin(p: Vec, margin: number): boolean {
    if (!this.box) {
      const b = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity };
      for (const { x, y } of this.points) {
        if (x < b.x0) b.x0 = x;
        if (x > b.x1) b.x1 = x;
        if (y < b.y0) b.y0 = y;
        if (y > b.y1) b.y1 = y;
      }
      this.box = b;
    }
    const { x0, x1, y0, y1 } = this.box;
    return p.x >= x0 - margin && p.x <= x1 + margin && p.y >= y0 - margin && p.y <= y1 + margin;
  }

  private segmentAt(s: number): number {
    let lo = 0;
    let hi = this.points.length - 2;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.cumulative[mid] <= s) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  /** Punto y rumbo a una distancia `s`; fuera de rango extrapola en línea recta. */
  at(s: number): Pose {
    const i = this.segmentAt(s);
    const a = this.points[i];
    const b = this.points[i + 1];
    const len = this.cumulative[i + 1] - this.cumulative[i];
    const t = (s - this.cumulative[i]) / len;
    return {
      x: a.x + (b.x - a.x) * t,
      y: a.y + (b.y - a.y) * t,
      heading: Math.atan2(b.y - a.y, b.x - a.x),
    };
  }

  project(p: Vec, from = 0, to = this.length): PolylineProjection {
    const first = this.segmentAt(clamp(from, 0, this.length));
    const last = this.segmentAt(clamp(to, 0, this.length));
    let bestSquared = Infinity;
    let bestS = 0;
    let bestSide = 0;
    for (let i = first; i <= last; i++) {
      const a = this.points[i];
      const b = this.points[i + 1];
      const len = this.cumulative[i + 1] - this.cumulative[i];
      const ux = (b.x - a.x) / len;
      const uy = (b.y - a.y) / len;
      const px = p.x - a.x;
      const py = p.y - a.y;
      const along = clamp(px * ux + py * uy, 0, len);
      const dx = px - ux * along;
      const dy = py - uy * along;
      const squared = dx * dx + dy * dy;
      if (squared < bestSquared) {
        bestSquared = squared;
        bestS = this.cumulative[i] + along;
        bestSide = ux * py - uy * px;
      }
    }
    const distance = Math.sqrt(bestSquared);
    return { s: bestS, d: Math.sign(bestSide) * distance, distance };
  }

  slice(from: number, to: number): Polyline {
    const start = clamp(from, 0, this.length);
    const end = clamp(to, start + 1e-3, Math.max(this.length, start + 1e-3));
    const inner = this.points.filter(
      (_, i) => this.cumulative[i] > start + 1e-3 && this.cumulative[i] < end - 1e-3,
    );
    return new Polyline([this.at(start), ...inner, this.at(end)]);
  }

  /** Paralela a distancia `d` (positiva a la izquierda) con unión en inglete acotada. */
  offset(d: number): Polyline {
    if (Math.abs(d) < 1e-6) return this;
    const n = this.points.length;
    return new Polyline(
      this.points.map((p, i) => {
        const before = this.points[Math.max(0, i - 1)];
        const after = this.points[Math.min(n - 1, i + 1)];
        const h1 = i > 0 ? Math.atan2(p.y - before.y, p.x - before.x) : null;
        const h2 = i < n - 1 ? Math.atan2(after.y - p.y, after.x - p.x) : null;
        const a = h1 ?? h2!;
        const half = wrapAngle((h2 ?? a) - a) / 2;
        const normal = a + half + Math.PI / 2;
        const scale = d / Math.max(0.6, Math.cos(half));
        return { x: p.x + Math.cos(normal) * scale, y: p.y + Math.sin(normal) * scale };
      }),
    );
  }

  reverse(): Polyline {
    return new Polyline([...this.points].reverse());
  }

  /** Redondea cada vértice con un radio que un vehículo pueda trazar. */
  smooth(radius = 9): Polyline {
    const pts = this.points;
    const out: Vec[] = [pts[0]];
    for (let i = 1; i < pts.length - 1; i++) {
      const [a, p, b] = [pts[i - 1], pts[i], pts[i + 1]];
      const [la, lb] = [dist(a, p), dist(p, b)];
      const angle = Math.abs(wrapAngle(Math.atan2(b.y - p.y, b.x - p.x) - Math.atan2(p.y - a.y, p.x - a.x)));
      const tangent = Math.min(0.48 * la, 0.48 * lb, Math.max(angle * 12, radius * Math.tan(Math.min(angle, 2.6) / 2)));
      const from = { x: p.x + ((a.x - p.x) * tangent) / la, y: p.y + ((a.y - p.y) * tangent) / la };
      const to = { x: p.x + ((b.x - p.x) * tangent) / lb, y: p.y + ((b.y - p.y) * tangent) / lb };
      const steps = Math.max(2, Math.ceil(angle / 0.15));
      for (let k = 0; k <= steps; k++) {
        const t = k / steps;
        const u = 1 - t;
        out.push({
          x: u * u * from.x + 2 * u * t * p.x + t * t * to.x,
          y: u * u * from.y + 2 * u * t * p.y + t * t * to.y,
        });
      }
    }
    out.push(pts[pts.length - 1]);
    return new Polyline(out);
  }

  /** Curvatura media (rad/m) en una ventana centrada en `s`. */
  curvature(s: number, window = 5): number {
    const a = clamp(s - window / 2, 0, this.length);
    const b = clamp(s + window / 2, 0, this.length);
    if (b - a < 0.5) return 0;
    return wrapAngle(this.at(b).heading - this.at(a).heading) / Math.max(b - a, window * 0.6);
  }
}

/**
 * Dónde se cortan las prolongaciones de dos poses: metros por delante de `from`
 * y metros por detrás de `to`. Null si van casi paralelas o se cortan al revés.
 */
export function cornerOf(from: Pose, to: Pose): { ahead: number; behind: number } | null {
  const cross = Math.sin(to.heading - from.heading);
  if (Math.abs(cross) < 0.25) return null;
  const [dx, dy] = [to.x - from.x, to.y - from.y];
  const ahead = (dx * Math.sin(to.heading) - dy * Math.cos(to.heading)) / cross;
  const behind = (dy * Math.cos(from.heading) - dx * Math.sin(from.heading)) / cross;
  return ahead > 0.5 && behind > 0.5 ? { ahead, behind } : null;
}

/** Curva cúbica que une dos poses respetando el rumbo de entrada y de salida. */
export function connectPoses(from: Pose, to: Pose): Polyline {
  const d = dist(from, to);
  const corner = cornerOf(from, to);
  const h1 = corner ? 0.6 * corner.ahead : d * 0.38;
  const h2 = corner ? 0.6 * corner.behind : d * 0.38;
  const c1 = { x: from.x + Math.cos(from.heading) * h1, y: from.y + Math.sin(from.heading) * h1 };
  const c2 = { x: to.x - Math.cos(to.heading) * h2, y: to.y - Math.sin(to.heading) * h2 };
  const steps = Math.max(12, Math.ceil(d / 1.5));
  const pts: Vec[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    const [b0, b1, b2, b3] = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
    pts.push({
      x: b0 * from.x + b1 * c1.x + b2 * c2.x + b3 * to.x,
      y: b0 * from.y + b1 * c1.y + b2 * c2.y + b3 * to.y,
    });
  }
  return new Polyline(pts);
}

/** Media vuelta en un fondo de saco: se abre a la derecha y gira a la izquierda (Dubins RLR). */
export function turnaround(from: Pose, to: Pose, radius = 5.2): Polyline {
  const [c, s] = [Math.cos(from.heading), Math.sin(from.heading)];
  const w = Math.max(0.5, -(to.x - from.x) * s + (to.y - from.y) * c);
  const half = Math.min(radius + w / 2, 2 * radius);
  const x = Math.sqrt(4 * radius * radius - half * half);
  const phi = Math.atan2(x, half);
  const local: Vec[] = [];
  const arc = (cx: number, cy: number, start: number, sweep: number) => {
    const n = Math.max(3, Math.ceil(Math.abs(sweep) / 0.2));
    for (let i = 0; i <= n; i++) {
      const a = start + (sweep * i) / n;
      local.push({ x: cx + radius * Math.cos(a), y: cy + radius * Math.sin(a) });
    }
  };
  arc(0, -radius, Math.PI / 2, -phi);
  arc(x, w / 2, -Math.PI / 2 - phi, Math.PI + 2 * phi);
  arc(0, w + radius, -Math.PI / 2 + phi, -phi);
  const pts = local.map((p) => ({ x: from.x + p.x * c - p.y * s, y: from.y + p.x * s + p.y * c }));
  pts.push(to);
  return new Polyline(pts);
}
