import { Polyline } from "../geometry/polyline";
import { clamp, wrapAngle, type Vec } from "../geometry/vector";
import type { Connector, Edge, Lane } from "../network/types";
import type { Action, Driver, Hold, Observation } from "../drivers/types";
import { laneChangeDistance } from "../drivers/lanePolicy";
import { createBody, type BodyState } from "../vehicle/dynamics";
import { VEHICLES, type VehicleModel, type VehicleTypeId } from "../vehicle/types";
import type { VehicleSpec } from "../scenario/types";
import { VehicleStats } from "./metrics";

/** Tramo de la trayectoria: un carril o el paso por un cruce. */
export interface PathItem {
  lane?: Lane;
  connector?: Connector;
  /** Dónde empieza y acaba dentro de la trayectoria compuesta. */
  start: number;
  end: number;
  routeIndex: number;
}

/** Trayectoria inmediata por delante del vehículo, ya con los carriles elegidos. */
export interface AheadPath {
  line: Polyline;
  items: PathItem[];
  /** Posición del vehículo en `line`. */
  s: number;
  /** Se acaba el carril sin continuidad hacia la ruta. */
  deadEnd: boolean;
}

export interface LaneChange {
  offset: number;
  travelled: number;
  distance: number;
}

const BEHIND = 8;

export class SimVehicle {
  readonly id: string;
  readonly name: string;
  readonly model: VehicleModel;
  readonly color: string;
  readonly isTraffic: boolean;
  readonly supervised: boolean;
  readonly driverId: string;
  readonly driver: Driver;
  /** km/h → m/s ya convertido; Infinity si no hay tope. */
  readonly cruiseSpeed: number;
  /** Variación personal sobre el límite de velocidad. */
  readonly speedFactor: number;
  readonly stats = new VehicleStats();

  route: Edge[];
  routeIndex = 0;
  /** laneCost[i][carril]: cambios de carril que faltan para poder seguir la ruta. */
  laneCost: number[][] = [];
  /** Lo mismo, pero saliendo del tramo por ese carril sin cambiar en él. */
  private laneThrough: number[][] = [];
  lane: Lane | null;
  connector: Connector | null = null;
  /** Posición a lo largo del carril o conector actual. */
  s: number;
  d = 0;
  headingError = 0;
  body: BodyState;
  ahead!: AheadPath;
  laneChange: LaneChange | null = null;
  lastLaneChange = -Infinity;

  action: Action = { acceleration: 0 };
  observation: Observation | null = null;
  hold: Hold | null = null;
  /** Aceleración que se aplica tras pasar por el supervisor. */
  command = 0;
  intervention = false;
  /** Tramo cuyo stop ya se ha respetado. */
  stopServed: string | null = null;
  stoppedFor = 0;
  /** Como `stoppedFor`, sin contar las esperas en semáforos. */
  stuckFor = 0;
  waitingSince = Infinity;
  crossed: string | null = null;
  crashedAt = -1;
  arrived = false;

  constructor(
    spec: VehicleSpec, driver: Driver, driverId: string, route: Edge[], lane: Lane, s: number,
    private readonly endS: number, isTraffic: boolean, speedFactor: number,
  ) {
    this.id = spec.id;
    this.name = spec.name;
    this.model = VEHICLES[spec.type as VehicleTypeId] ?? VEHICLES.car;
    this.color = spec.color;
    this.supervised = spec.supervised;
    this.driver = driver;
    this.driverId = driverId;
    this.cruiseSpeed = spec.cruiseSpeed ? spec.cruiseSpeed / 3.6 : Infinity;
    this.speedFactor = speedFactor;
    this.isTraffic = isTraffic;
    this.route = route;
    this.lane = lane;
    this.s = s;
    const pose = lane.path.at(s);
    this.body = createBody(pose.x, pose.y, pose.heading, spec.initialSpeed ?? 0);
    this.planLanes();
    this.rebuildAhead(60);
  }

  get edge(): Edge {
    return this.route[this.routeIndex];
  }

  get path(): Polyline {
    return (this.connector ?? this.lane!).path;
  }

  get speed() {
    return this.body.vx;
  }

  setRoute(route: Edge[]) {
    this.route = route;
    this.routeIndex = 0;
    this.planLanes();
  }

  private planLanes() {
    ({ cost: this.laneCost, through: this.laneThrough } = lanePlan(this.route));
  }

  /** Lo que empeora la ruta seguir por el carril de al lado, en cambios de carril. */
  detour(dir: -1 | 1): number {
    if (!this.lane) return 0;
    const through = this.laneThrough[this.routeIndex];
    const here = through[this.lane.index];
    const there = through[this.lane.index + dir];
    return there === undefined || there === here ? 0 : there - here;
  }

  /** Mejor salida desde un carril hacia el siguiente tramo de la ruta. */
  connectorFrom(lane: Lane, routeIndex: number): Connector | null {
    const next = this.route[routeIndex + 1];
    if (!next) return null;
    let best: Connector | null = null;
    let bestCost = Infinity;
    for (const c of lane.outgoing) {
      if (c.to.edge !== next) continue;
      const cost = this.laneCost[routeIndex + 1][c.to.index] + 0.01 * Math.abs(c.to.index - lane.index);
      if (cost < bestCost) {
        best = c;
        bestCost = cost;
      }
    }
    return best;
  }

  /** Cambios de carril pendientes (+ izquierda) y metros disponibles para hacerlos. */
  routeShift(): { shift: number; distance: number } {
    if (!this.lane || this.routeIndex >= this.route.length - 1) return { shift: 0, distance: Infinity };
    const through = this.laneThrough[this.routeIndex];
    const here = this.lane.index;
    let target = here;
    through.forEach((cost, l) => {
      if (cost + 1.001 * Math.abs(l - here) < through[target] + 1.001 * Math.abs(target - here)) target = l;
    });
    if (target === here) return { shift: 0, distance: Infinity };
    const distance = this.lane.path.length - this.s;
    // Si aún se puede seguir por este carril, hay algo más de margen.
    return { shift: target - here, distance: Number.isFinite(through[here]) ? distance + 60 : distance };
  }

  /** Compone carril + cruce + carril... hasta `horizon` metros por delante. */
  rebuildAhead(horizon: number) {
    const points: Vec[] = [];
    const items: PathItem[] = [];
    let total = 0;
    let deadEnd = false;
    const add = (path: Polyline, from: number, to: number, item: Omit<PathItem, "start" | "end">) => {
      const part = from <= 0 && to >= path.length ? path : path.slice(from, to);
      points.push(...part.points);
      // El primero puede ir recortado: su inicio real queda por detrás del origen.
      items.push({ ...item, start: total - Math.max(0, from), end: total + part.length });
      total += part.length;
    };
    const back = Math.min(BEHIND, this.s);
    let index = this.routeIndex;
    let lane = this.lane;
    if (this.connector) {
      add(this.connector.path, this.s - back, Infinity, { connector: this.connector, routeIndex: index });
      lane = this.connector.to;
      index++;
    }
    let first = !this.connector;
    while (lane) {
      const isLast = index >= this.route.length - 1;
      const end = isLast ? Math.min(this.endS, lane.path.length) : lane.path.length;
      add(lane.path, first ? this.s - back : 0, Math.max(end, first ? this.s + 0.5 : 1), { lane, routeIndex: index });
      first = false;
      if (isLast || total - back > horizon) break;
      const c = this.connectorFrom(lane, index);
      if (!c) {
        deadEnd = true;
        break;
      }
      add(c.path, 0, Infinity, { connector: c, routeIndex: index });
      lane = c.to;
      index++;
    }
    this.ahead = { line: new Polyline(points), items, s: back, deadEnd };
  }

  /** Desvío lateral que debe llevar ahora respecto a la trayectoria. */
  referenceOffset(extra = 0): number {
    if (!this.laneChange) return 0;
    const t = clamp((this.laneChange.travelled + extra) / this.laneChange.distance, 0, 1);
    return this.laneChange.offset * (1 - t * t * t * (10 - 15 * t + 6 * t * t));
  }

  startLaneChange(target: Lane, time: number) {
    const { s, d } = target.path.project(this.body);
    this.lane = target;
    this.s = s;
    this.d = d;
    // Si queda poco carril se aprieta la maniobra, hasta unos 2,5 m/s² de aceleración lateral, para no acabarla en el cruce.
    const left = target.path.length - s - this.model.length / 2;
    const comfortable = laneChangeDistance(this.speed);
    this.laneChange = { offset: d, travelled: 0, distance: Math.min(comfortable, Math.max(left, 8, 2.8 * this.speed)) };
    this.lastLaneChange = time;
  }

  /** Pure pursuit sobre el eje trasero. */
  steering(): number {
    const { model, body, ahead } = this;
    const lr = model.wheelbase * (1 - model.cgRatio);
    const rear = { x: body.x - Math.cos(body.heading) * lr, y: body.y - Math.sin(body.heading) * lr };
    const look = clamp(0.35 * body.vx + 0.022 * body.vx * body.vx + 0.95 * model.wheelbase, 2.8, 32);
    const s = ahead.s - lr + look;
    const p = ahead.line.at(s);
    const offset = this.referenceOffset(look - lr);
    const tx = p.x - Math.sin(p.heading) * offset - rear.x;
    const ty = p.y + Math.cos(p.heading) * offset - rear.y;
    const distance = Math.hypot(tx, ty);
    const alpha = Math.atan2(ty, tx) - body.heading;
    // Con el objetivo a la espalda, sin(alpha) disminuiría justo cuando más hay que girar.
    const turn = Math.abs(wrapAngle(alpha)) > Math.PI / 2 ? Math.sign(wrapAngle(alpha)) : Math.sin(alpha);
    return Math.atan((2 * model.wheelbase * turn) / Math.max(distance, 1));
  }

  /** Nudos de la red que toca ahora mismo. */
  private nodes(): [string, string] {
    return this.connector ? [this.connector.nodeId, this.connector.nodeId] : [this.edge.from, this.edge.to];
  }

  /**
   * ¿Puede haber contacto físico? Dos vías que se cruzan en el plano sin compartir
   * nudo están a distinto nivel (puente o túnel).
   */
  sharesRoadWith(u: SimVehicle): boolean {
    const [a, b] = this.nodes();
    const [c, d] = u.nodes();
    return a === c || a === d || b === c || b === d;
  }

  /** Igual, pero considerando toda la trayectoria inmediata. */
  mayMeet(u: SimVehicle): boolean {
    const [c, d] = u.nodes();
    return this.ahead.items.some(({ lane, connector }) =>
      lane ? [lane.edge.from, lane.edge.to].some((n) => n === c || n === d) : connector!.nodeId === c || connector!.nodeId === d);
  }

  corners(margin = 0): Vec[] {
    return corners(this.body, this.body.heading, this.model, margin);
  }
}

/** Girar desde un carril que no es el del giro es el último recurso: antes compensa colocarse. */
const dropCost = (c: Connector) => (!c.laneDrop ? 0 : c.turn === "straight" ? 0.3 : 3);

/** Programación dinámica hacia atrás: cuántos cambios de carril exige cada carril de la ruta. */
export function lanePlan(route: Edge[]): { cost: number[][]; through: number[][] } {
  const cost = route.map((e) => e.lanes.map(() => 0));
  const through = route.map((e) => e.lanes.map(() => 0));
  for (let i = route.length - 2; i >= 0; i--) {
    const next = route[i + 1];
    const { length, lanes } = route[i];
    // Lo que se puede dejar para más adelante pesa menos, salvo que no haya metros para hacerlo.
    const later = 1 - 0.1 * Math.min(1, length / 40);
    const change = length > 30 ? 1 : length > 12 ? 2 : 6;
    through[i] = lanes.map((lane) =>
      lane.outgoing
        .filter((c) => c.to.edge === next)
        .reduce((best, c) => Math.min(best, later * cost[i + 1][c.to.index] + dropCost(c)), Infinity),
    );
    cost[i] = lanes.map((_, l) => through[i].reduce((best, x, k) => Math.min(best, x + change * Math.abs(k - l)), Infinity));
  }
  return { cost, through };
}

/** Rectángulo que ocuparía el vehículo dentro de `t` segundos si no cambia de velocidad. */
export function predictCorners(v: SimVehicle, t: number, margin = 0, speed = v.speed): Vec[] {
  const now = v.ahead.line.at(v.ahead.s);
  const then = v.ahead.line.at(v.ahead.s + speed * t);
  const offset = v.d * Math.max(0, 1 - t);
  const heading = then.heading + wrapAngle(v.body.heading - now.heading) * Math.max(0, 1 - t);
  return corners(
    { x: then.x - Math.sin(then.heading) * offset, y: then.y + Math.cos(then.heading) * offset }, heading, v.model, margin);
}

function corners({ x, y }: Vec, heading: number, model: VehicleModel, margin: number): Vec[] {
  const [c, s] = [Math.cos(heading), Math.sin(heading)];
  const l = model.length / 2 + margin;
  const w = model.width / 2 + margin;
  return [[l, w], [l, -w], [-l, -w], [-l, w]].map(([a, b]) => ({ x: x + a * c - b * s, y: y + a * s + b * c }));
}

/** Solape de dos rectángulos orientados (teorema del eje separador). */
export function overlaps(a: Vec[], b: Vec[]): boolean {
  for (const poly of [a, b]) {
    for (let i = 0; i < 2; i++) {
      const [p, q] = [poly[i], poly[i + 1]];
      const [nx, ny] = [q.y - p.y, p.x - q.x];
      const range = (pts: Vec[]) => {
        const v = pts.map((c) => c.x * nx + c.y * ny);
        return [Math.min(...v), Math.max(...v)];
      };
      const [a0, a1] = range(a);
      const [b0, b1] = range(b);
      if (a1 < b0 || b1 < a0) return false;
    }
  }
  return true;
}
