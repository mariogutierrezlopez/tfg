import { clamp, dist, lerp, type Vec } from "../geometry/vector";
import { BAND, openFor, WALKING_SPEED } from "../network/crossings";
import type { RoadNetwork, VulnerablePath } from "../network/types";
import type { Hold, Neighbour } from "../drivers/types";
import type { Random } from "../random";
import { overlaps, type SimVehicle } from "./vehicle";

/** Radio de un peatón y espacio lateral que se le deja, m. */
const BODY = 0.3;
const SIDE_CLEARANCE = 0.7;
/** Frenada que se da por hecho que un conductor acepta para ceder, m/s². */
const YIELD_BRAKING = 2.5;
/** Con un coche parado encima del paso se espera esto antes de rodearlo, s. */
const WALK_AROUND = 4;
/** Lo que tiene que frenar un coche para que haya conflicto, además de llegar en menos de 1,5 s. */
const CONFLICT_BRAKING = 3;

/** Peatón en un paso o ciclista en una vía segregada. */
export interface VulnerableUser {
  id: string;
  kind: VulnerablePath["kind"];
  path: VulnerablePath;
  /** Metros recorridos de su trayecto. */
  u: number;
  speed: number;
  desired: number;
  /** Puerta en la que está o a la que se dirige. */
  gate: number;
  /** Ya ha empezado a cruzar esa puerta. */
  committed: boolean;
  /** Espera en el borde con derecho a pasar: los coches deben cederle. */
  requesting: boolean;
  /** Ya ha podido mirar quién viene: recién llegado al bordillo no cruza. */
  aware: boolean;
  waited: number;
  blocked: number;
  position: Vec & { heading: number };
  previous: Vec;
}

interface Approach {
  vehicle: SimVehicle;
  /** Del parachoques delantero al inicio de la franja, m. */
  front: number;
  u: number;
}

export interface VulnerableEvent {
  kind: "hit" | "conflict" | "done";
  user: VulnerableUser;
  vehicle?: SimVehicle;
}

/** Peatones y ciclistas. Avanzan a 10 Hz, con su propio azar para no alterar el del tráfico. */
export class VulnerableTraffic {
  users: VulnerableUser[] = [];
  private byPath = new Map<VulnerablePath, VulnerableUser[]>();
  private approaches = new Map<VulnerablePath, Approach[]>();
  private readonly sources: { kind: VulnerablePath["kind"]; paths: VulnerablePath[]; flow: number; next: number }[];
  private count = 0;

  constructor(private readonly net: RoadNetwork, private readonly random: Random, flows: { pedestrian: number; cyclist: number }) {
    this.sources = (["pedestrian", "cyclist"] as const).map((kind) => {
      const paths = net.vulnerable.filter((p) => p.usable && p.kind === kind);
      const flow = paths.length ? flows[kind] : 0;
      return { kind, paths, flow, next: this.arrival(0, flow) };
    });
  }

  private arrival(time: number, flow: number) {
    return flow > 0 ? time - Math.log(1 - this.random.next()) * (3600 / flow) : Infinity;
  }

  get enabled() {
    return this.sources.some((s) => s.flow > 0);
  }

  get active() {
    return this.users.length > 0;
  }

  /** Quién se acerca a cada paso, según las trayectorias que acaban de calcularse. */
  refresh(vehicles: SimVehicle[]) {
    this.approaches.clear();
    if (!this.active) return;
    for (const list of this.byPath.values()) for (const u of list) u.aware = true;
    for (const vehicle of vehicles) {
      for (const { path, front, u } of crossingsAhead(vehicle)) {
        if (!this.byPath.has(path)) continue;
        const list = this.approaches.get(path);
        const entry = { vehicle, front, u };
        if (list) list.push(entry);
        else this.approaches.set(path, [entry]);
      }
    }
  }

  advance(vehicles: SimVehicle[], time: number, dt: number): VulnerableEvent[] {
    const events: VulnerableEvent[] = [];
    for (const source of this.sources) {
      while (time >= source.next) {
        source.next = this.arrival(source.next, source.flow);
        this.spawn(source.kind, source.paths[Math.floor(this.random.next() * source.paths.length)]);
      }
    }
    for (const user of this.users) {
      this.move(user, vehicles, time, dt);
      const hit = vehicles.find((v) => v.speed > 0.5 && v.crashedAt < 0 && this.onRoad(user) && inside(user.position, v, BODY - 0.1));
      if (hit) events.push({ kind: "hit", user, vehicle: hit });
      else if (user.u >= user.path.line.length) events.push({ kind: "done", user });
      else for (const vehicle of this.conflicts(user)) events.push({ kind: "conflict", user, vehicle });
    }
    const gone = new Set(events.filter((e) => e.kind !== "conflict").map((e) => e.user));
    if (gone.size) this.users = this.users.filter((u) => !gone.has(u));
    this.byPath = new Map();
    for (const u of this.users) this.byPath.set(u.path, [...(this.byPath.get(u.path) ?? []), u]);
    return events;
  }

  private spawn(kind: VulnerablePath["kind"], path: VulnerablePath) {
    const p = path.line.at(0);
    const desired = kind === "pedestrian" ? clamp(WALKING_SPEED + this.random.range(-0.2, 0.35), 1, 1.7) : this.random.range(4, 6);
    if (kind === "cyclist" && this.byPath.get(path)?.some((u) => u.u < 5)) return;
    this.users.push({
      id: `${kind === "pedestrian" ? "p" : "b"}${++this.count}`, kind, path, u: 0, speed: kind === "pedestrian" ? 0 : desired, desired,
      gate: 0, committed: false, requesting: false, aware: false, waited: 0, blocked: 0,
      // Los peatones no hacen fila: cada uno va por una parte del paso.
      position: { ...p, ...shift(p, kind === "pedestrian" ? this.random.range(-1.3, 1.3) : 0) }, previous: p,
    });
  }

  private onRoad(u: VulnerableUser) {
    const gate = u.path.gates[u.gate];
    return !!gate && u.committed;
  }

  private move(user: VulnerableUser, vehicles: SimVehicle[], time: number, dt: number) {
    const { line, gates } = user.path;
    const gate = gates[user.gate];
    let limit = Infinity;
    user.requesting = false;
    if (gate && !user.committed) {
      const distance = gate.u - user.u;
      const stopping = user.kind === "pedestrian" ? 0.1 : (user.desired * user.desired) / (2 * 2) + 1;
      if (distance <= stopping) {
        const allowed = !gate.phases.length || openFor(this.net, gate, time) > (gate.until - user.u) / user.desired;
        user.requesting = allowed;
        if (allowed && user.aware && this.canCross(user)) user.committed = true;
        else limit = Math.max(0, distance - 0.2);
      }
      if (user.speed < 0.3) user.waited += dt;
    }
    if (user.kind === "cyclist") {
      const ahead = this.byPath.get(user.path)?.reduce((d, o) => (o !== user && o.u > user.u ? Math.min(d, o.u - user.u) : d), Infinity) ?? Infinity;
      limit = Math.min(limit, Math.max(0, ahead - 2.8));
    }
    // Un peatón arranca y para en el acto; una bici frena a 2 m/s² y acelera a 1.
    let speed = user.kind === "pedestrian" ? (limit < 0.05 ? 0 : user.desired) : Math.min(user.desired, user.speed + dt, Math.sqrt(2 * 2 * limit));
    const offset = { x: user.position.x - line.at(user.u).x, y: user.position.y - line.at(user.u).y };
    const place = (u: number) => {
      const p = line.at(u);
      return user.kind === "pedestrian" ? { x: p.x + offset.x, y: p.y + offset.y, heading: p.heading } : p;
    };
    if (user.committed && speed > 0) {
      const next = place(user.u + speed * dt + 0.4);
      const wall = vehicles.some((v) => dist(v.body, next) < v.model.length && inside(next, v, BODY) && !inside(user.position, v, BODY));
      user.blocked = wall ? user.blocked + dt : 0;
      if (wall && user.blocked < WALK_AROUND) speed = 0;
    }
    user.speed = speed;
    user.u += speed * dt;
    user.previous = user.position;
    user.position = place(Math.min(user.u, line.length));
    if (gate && user.u > gate.until) {
      user.gate++;
      user.committed = false;
    }
  }

  /** Solo se empieza a cruzar si quien llega puede ceder con comodidad o no va a coincidir. */
  private canCross(user: VulnerableUser): boolean {
    const gate = user.path.gates[user.gate];
    for (const { vehicle: v, front, u } of this.approaches.get(user.path) ?? []) {
      if (u < user.u || u > gate.until + 0.1 || v.crashedAt >= 0) continue;
      const band = 2 * BAND[user.kind];
      if (front < 0) {
        // Está encima: si sigue avanzando se espera a que salga.
        if (front + band + v.model.length > 0 && arrival(user, u, v).enter < 2.5) return false;
        continue;
      }
      if ((v.speed * v.speed) / (2 * Math.max(front - 0.5, 0.1)) < YIELD_BRAKING) continue;
      const { enter, leave } = arrival(user, u, v);
      const [tIn, tOut] = [front / v.speed, (front + band + v.model.length) / v.speed];
      if (enter < tOut + 0.8 && leave > tIn - 1) return false;
    }
    return true;
  }

  /**
   * Ajusta el punto de detención de un vehículo: cede a quien cruza y, si tiene
   * que parar por otra cosa, no lo hace encima de un paso.
   */
  hold(v: SimVehicle, hold: Hold | null, leader: Neighbour | null): Hold | null {
    if (!this.enabled) return hold;
    const { speed } = v;
    let best = hold;
    const touching = this.users.find((user) => user.committed && inFront(user, v));
    if (touching) return { distance: 0, reason: touching.kind };
    for (const { path, front, u } of crossingsAhead(v)) {
      if (front < 0) {
        // Con el morro ya en el paso, solo se para si hay alguien delante; si ya lo tapa, sale.
        const facing = front + BAND[path.kind] > -1;
        const someone = facing && this.byPath.get(path)?.some((user) => {
          const { enter, leave } = arrival(user, u, v);
          return user.committed && leave > 0 && enter < 1.5;
        });
        if (someone) best = { distance: 0, reason: path.kind };
        continue;
      }
      if (front > Math.max(20, (speed * speed) / (2 * 1.8) + speed * 1.5 + 8)) continue;
      const distance = Math.max(0, front - 0.5);
      if (best && distance >= best.distance) continue;
      const beyond = front + 2 * BAND[path.kind];
      if (best && best.distance < beyond + v.model.length) best = { ...best, distance };
      else if (leader && leader.speed < 1 && leader.gap > front && leader.gap < beyond + v.model.length + 0.5) {
        best = { distance, reason: "blocked-exit", vehicleId: leader.id };
      }
      const users = this.byPath.get(path);
      if (!users) continue;
      const accel = Math.min(1.6, v.model.comfortAccel);
      const tIn = travelTime(front, speed, accel, 14);
      const tOut = travelTime(front + 2 * BAND[path.kind] + v.model.length, speed, accel, 14);
      const canStop = (speed * speed) / (2 * Math.max(front, 0.1)) < 3;
      for (const user of users) {
        if (!user.committed && !(user.requesting && canStop)) continue;
        if (u < user.u - 1.5 || u > user.path.gates[user.gate].until + 0.1) continue;
        const { enter, leave } = arrival(user, u, v);
        if (leave < 0 || tOut + 1 < enter || tIn > leave + 0.4) continue;
        best = { distance, reason: user.kind };
        break;
      }
    }
    return best;
  }

  private *conflicts(user: VulnerableUser) {
    if (!user.committed) return;
    for (const { vehicle: v, front, u } of this.approaches.get(user.path) ?? []) {
      if (front <= 0 || v.speed < 1 || v.crashedAt >= 0) continue;
      const { enter, leave } = arrival(user, u, v);
      const tIn = front / v.speed;
      if (tIn < 1.5 && leave > tIn && enter < tIn + (v.model.length + 2) / v.speed && (v.speed * v.speed) / (2 * front) > CONFLICT_BRAKING) yield v;
    }
  }

  /** Posición suavizada para dibujar; `t` va de 0 a 1 entre dos decisiones. */
  static pose(u: VulnerableUser, t: number) {
    return { x: lerp(u.previous.x, u.position.x, t), y: lerp(u.previous.y, u.position.y, t), heading: u.position.heading };
  }
}

/** Segundos hasta que el usuario entra en la franja que barre el vehículo y hasta que sale de ella. */
function arrival(user: VulnerableUser, u: number, v: SimVehicle) {
  const half = v.model.width / 2 + SIDE_CLEARANCE + BODY + (user.kind === "cyclist" ? 0.9 : 0);
  return { enter: Math.max(0, u - half - user.u) / user.desired, leave: (u + half - user.u) / user.desired };
}

/** Justo delante del morro, aunque se haya parado ahí. */
function inFront({ position }: VulnerableUser, v: SimVehicle): boolean {
  const [dx, dy] = [position.x - v.body.x, position.y - v.body.y];
  if (Math.abs(dx) > 14 || Math.abs(dy) > 14) return false;
  const [c, s] = [Math.cos(v.body.heading), Math.sin(v.body.heading)];
  const ahead = dx * c + dy * s - v.model.length / 2;
  return ahead > -0.3 && ahead < 1 + v.speed * 0.4 && Math.abs(dy * c - dx * s) < v.model.width / 2 + BODY + 0.3;
}

function* crossingsAhead(v: SimVehicle) {
  const half = v.model.length / 2;
  for (const item of v.ahead.items) {
    for (const c of (item.lane ?? item.connector!).crossings) {
      const front = item.start + c.s - v.ahead.s - half - BAND[c.path.kind];
      if (front > -v.model.length - 2 * BAND[c.path.kind] && item.start + c.s <= item.end) yield { path: c.path, front, u: c.u };
    }
  }
}

const shift = (p: { x: number; y: number; heading: number }, d: number) => ({
  x: p.x - Math.sin(p.heading) * d, y: p.y + Math.cos(p.heading) * d,
});

function inside(p: Vec, v: SimVehicle, margin: number): boolean {
  if (dist(p, v.body) > v.model.length) return false;
  const e = 0.01;
  return overlaps([{ x: p.x - e, y: p.y - e }, { x: p.x + e, y: p.y - e }, { x: p.x + e, y: p.y + e }, { x: p.x - e, y: p.y + e }], v.corners(margin));
}

/** Segundos en recorrer `d` acelerando con suavidad desde la velocidad actual. */
export function travelTime(d: number, speed: number, accel: number, limit: number): number {
  if (d <= 0) return 0;
  const v = Math.min(speed, limit);
  const toLimit = (limit * limit - v * v) / (2 * accel);
  if (d <= toLimit) return (Math.sqrt(v * v + 2 * accel * d) - v) / accel;
  return (limit - v) / accel + (d - toLimit) / limit;
}
