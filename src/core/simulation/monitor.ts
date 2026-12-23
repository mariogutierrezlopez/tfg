import type { LngLat } from "../geometry/vector";
import { nearestLanes } from "../network/routing";
import type { RoadNetwork } from "../network/types";
import type { InterventionCause } from "./supervisor";
import type { VulnerableUser } from "./vulnerable";
import { overlaps, predictCorners, type SimVehicle } from "./vehicle";
import { dist } from "../geometry/vector";

/** Umbral de tiempo hasta la colisión que define un conflicto, s. Es el habitual en SSAM (FHWA). */
export const CONFLICT_TTC = 1.5;
/** Dos vehículos que siguen en conflicto cuentan una vez; se rearma tras este tiempo sin él, s. */
const CONFLICT_REARM = 2;
/** Parado sin semáforo que lo explique durante este tiempo, s: se considera bloqueado. */
const BLOCKED_AFTER = 20;
const STOPPED = 0.3;
const MOVING = 2;

/** Punto de aforo: cuenta lo que pasa por una sección de calle en un sentido. */
export interface Detector {
  id: string;
  name: string;
  edgeId: string;
  /** Distancia desde el inicio del tramo, m. */
  s: number;
}

export interface DetectorReading {
  id: string;
  name: string;
  count: number;
  /** Vehículos por hora en el periodo medido. */
  flow: number;
  meanSpeedKmh: number | null;
}

export interface TrafficMetrics {
  /** Duración de la medida, s. */
  duration: number;
  /** Velocidad media espacial: distancia recorrida por todos entre tiempo de todos. */
  meanSpeedKmh: number | null;
  /** Viajes completos dentro del periodo: entran por el borde (o son de prueba) y llegan. */
  trips: number;
  travelTime: number | null;
  /** Tiempo perdido por viaje respecto a hacer lo mismo sin nadie delante ni señales, s. */
  delay: number | null;
  /** El mismo retraso por km y con todos los vehículos, también los que no han llegado, s/km. */
  delayPerKm: number | null;
  stopsPerVehicle: number | null;
  /** Duración media de cada espera en un semáforo, cola incluida, s. */
  signalWait: number | null;
  conflicts: number;
  collisions: number;
  infractions: number;
  interventions: number;
  interventionCauses: Partial<Record<InterventionCause, number>>;
  /** Vehículos retirados para deshacer un bloqueo. */
  gridlocks: number;
  /** Bloqueados en este momento. */
  blockedNow: number;
  /** Mayor número de bloqueados a la vez. */
  blockedPeak: number;
  /** Vehículos que esperan fuera porque su calle de entrada está llena. */
  waiting: number;
  /** Peatones que han terminado de cruzar y lo que esperaron de media en el bordillo, s. */
  pedestrians: number;
  pedestrianWait: number | null;
  pedestrianConflicts: number;
  cyclistConflicts: number;
  /** Atropellos y choques con ciclistas; los segundos también cuentan como choque. */
  vulnerableHits: number;
  detectors: DetectorReading[];
}

/** Lo que el monitor recuerda de cada vehículo. */
interface Track {
  time: number;
  freeTime: number;
  fullTrip: boolean;
  stopped: boolean;
  atSignal: boolean;
  edgeId: string;
  s: number;
  counted: Set<string>;
}

export function detectorAt(net: RoadNetwork, position: LngLat, id: string): Detector | null {
  const hit = nearestLanes(net, net.projection.toLocal(position), 25)[0];
  if (!hit) return null;
  const { edge } = hit.lane;
  // Separado del cruce: en el borde del tramo un coche puede entrar ya rebasado.
  const s = edge.length > 4 ? Math.min(edge.length - 1, Math.max(1, hit.s)) : edge.length / 2;
  return { id, name: edge.name || "Calle sin nombre", edgeId: edge.id, s: Math.round(s * 10) / 10 };
}

/** Acumula las métricas de todo el tráfico. Solo observa: no altera la simulación. */
export class TrafficMonitor {
  private readonly tracks = new Map<string, Track>();
  private readonly pairs = new Map<string, number>();
  private readonly counts = new Map<string, { count: number; speed: number }>();
  private since = 0;
  private now = 0;
  private vehicleTime = 0;
  private distance = 0;
  private freeTime = 0;
  private seen = new Set<string>();
  private stops = 0;
  private waits = 0;
  private waitTime = 0;
  private trips = { count: 0, time: 0, delay: 0 };
  private causes: Partial<Record<InterventionCause, number>> = {};
  private blockedPeak = 0;
  private blockedNow = 0;
  private walkers = { count: 0, wait: 0 };
  private pedestrianConflicts = 0;
  private cyclistConflicts = 0;
  vulnerableHits = 0;
  conflicts = 0;
  collisions = 0;
  infractions = 0;
  gridlocks = 0;
  waiting = 0;

  constructor(private readonly detectors: readonly Detector[] = []) {}

  /** Olvida lo medido y empieza un periodo nuevo; los viajes en curso siguen contando enteros. */
  restart(time: number) {
    this.since = this.now = time;
    this.vehicleTime = this.distance = this.freeTime = 0;
    this.stops = this.waits = this.waitTime = 0;
    this.trips = { count: 0, time: 0, delay: 0 };
    this.causes = {};
    this.walkers = { count: 0, wait: 0 };
    this.vulnerableHits = this.pedestrianConflicts = this.cyclistConflicts = 0;
    this.conflicts = this.collisions = this.infractions = this.gridlocks = 0;
    this.blockedPeak = this.blockedNow;
    this.seen = new Set();
    this.counts.clear();
  }

  enter(v: SimVehicle, fullTrip: boolean) {
    this.tracks.set(v.id, {
      time: 0, freeTime: 0, fullTrip, stopped: true, atSignal: false, edgeId: v.edge.id, s: v.s, counted: new Set(),
    });
  }

  leave(v: SimVehicle) {
    const t = this.tracks.get(v.id);
    this.tracks.delete(v.id);
    if (!t?.fullTrip || !v.arrived) return;
    this.trips.count++;
    this.trips.time += t.time;
    this.trips.delay += t.time - t.freeTime;
  }

  intervention(cause: InterventionCause) {
    this.causes[cause] = (this.causes[cause] ?? 0) + 1;
  }

  crossed(user: VulnerableUser) {
    if (user.kind !== "pedestrian") return;
    this.walkers.count++;
    this.walkers.wait += user.waited;
  }

  vulnerableConflict(vehicleId: string, user: VulnerableUser) {
    if (!this.isNew(vehicleId, user.id)) return;
    if (user.kind === "pedestrian") this.pedestrianConflicts++;
    else this.cyclistConflicts++;
  }

  /** Se llama tras cada decisión, con las observaciones ya al día. */
  update(vehicles: SimVehicle[], time: number, dt: number) {
    this.now = time;
    this.blockedNow = 0;
    const byId = new Map(vehicles.map((v) => [v.id, v]));
    for (const v of vehicles) {
      const t = this.tracks.get(v.id);
      if (!t || v.crashedAt >= 0 || !v.observation) continue;
      const o = v.observation;
      this.seen.add(v.id);
      const free = Math.max(1.5, Math.min(v.cruiseSpeed, o.recommendedSpeed));
      const ideal = Math.min(dt, (v.speed / free) * dt);
      this.vehicleTime += dt;
      this.distance += v.speed * dt;
      this.freeTime += ideal;
      t.time += dt;
      t.freeTime += ideal;

      if (v.speed < STOPPED) {
        if (!t.stopped) this.stops++;
        t.stopped = true;
        // En la cola se espera por lo mismo que espera quien va delante.
        const ahead = o.leader && o.leader.gap < 10 ? this.tracks.get(o.leader.id) : undefined;
        const signal = v.hold?.reason === "red" || v.hold?.reason === "yellow" || (!v.hold && !!ahead?.atSignal);
        if (signal && !t.atSignal) this.waits++;
        if (signal) t.atSignal = true;
        if (t.atSignal) this.waitTime += dt;
      } else if (v.speed > MOVING) {
        t.stopped = t.atSignal = false;
      }
      if (v.stuckFor > BLOCKED_AFTER) this.blockedNow++;
      this.count(v, t);
      this.watchConflicts(v, vehicles, byId);
    }
    this.blockedPeak = Math.max(this.blockedPeak, this.blockedNow);
  }

  private count(v: SimVehicle, t: Track) {
    const { edgeId, s } = t;
    // Dentro de un cruce, el tramo de origen ya se ha recorrido entero.
    t.edgeId = v.edge.id;
    t.s = v.connector ? Infinity : v.s;
    for (const d of this.detectors) {
      const was = edgeId === d.edgeId ? s >= d.s : false;
      const left = edgeId === d.edgeId && t.edgeId !== d.edgeId;
      const is = t.edgeId === d.edgeId && t.s >= d.s;
      if (t.edgeId !== d.edgeId && !left) {
        t.counted.delete(d.id);
        continue;
      }
      if (was || !(is || left) || t.counted.has(d.id)) continue;
      t.counted.add(d.id);
      const c = this.counts.get(d.id) ?? { count: 0, speed: 0 };
      this.counts.set(d.id, { count: c.count + 1, speed: c.speed + v.speed });
    }
  }

  private watchConflicts(v: SimVehicle, vehicles: SimVehicle[], byId: Map<string, SimVehicle>) {
    const leader = v.observation!.leader;
    if (leader && byId.get(leader.id)?.crashedAt === -1) {
      const closing = v.speed - leader.speed;
      if (closing > 0.5 && leader.gap / closing < CONFLICT_TTC) this.conflict(v, byId.get(leader.id)!);
    }
    for (const u of vehicles) {
      const reach = (v.speed + u.speed) * CONFLICT_TTC + 8;
      if (Math.abs(v.body.x - u.body.x) > reach || Math.abs(v.body.y - u.body.y) > reach) continue;
      // Cada pareja una sola vez; a los que se siguen ya los cubre el líder.
      if ((this.tracks.has(u.id) && u.id <= v.id) || u.crashedAt >= 0 || u.id === leader?.id || u.observation?.leader?.id === v.id) continue;
      if (v.speed + u.speed < 3 || dist(v.body, u.body) > reach) continue;
      if (!v.mayMeet(u)) continue;
      for (let t = 0.5; t <= CONFLICT_TTC; t += 0.5) {
        if (!overlaps(predictCorners(v, t), predictCorners(u, t))) continue;
        this.conflict(v, u);
        break;
      }
    }
  }

  private conflict(a: SimVehicle, b: SimVehicle) {
    if (!this.isNew(a.id, b.id)) return;
    if (a.model.id === "bicycle" || b.model.id === "bicycle") this.cyclistConflicts++;
    else this.conflicts++;
  }

  private isNew(a: string, b: string): boolean {
    const key = a < b ? `${a}|${b}` : `${b}|${a}`;
    const last = this.pairs.get(key);
    this.pairs.set(key, this.now);
    return last === undefined || this.now - last > CONFLICT_REARM;
  }

  metrics(): TrafficMetrics {
    const duration = this.now - this.since;
    const per = (total: number, n: number) => (n > 0 ? total / n : null);
    const { trips } = this;
    const interventions = Object.values(this.causes).reduce((a, n) => a + n, 0);
    return {
      duration, meanSpeedKmh: this.vehicleTime ? (this.distance / this.vehicleTime) * 3.6 : null,
      trips: trips.count, travelTime: per(trips.time, trips.count), delay: per(trips.delay, trips.count),
      delayPerKm: this.distance > 100 ? ((this.vehicleTime - this.freeTime) / this.distance) * 1000 : null,
      stopsPerVehicle: per(this.stops, this.seen.size), signalWait: per(this.waitTime, this.waits),
      conflicts: this.conflicts, collisions: this.collisions, infractions: this.infractions,
      interventions, interventionCauses: { ...this.causes },
      gridlocks: this.gridlocks, blockedNow: this.blockedNow, blockedPeak: this.blockedPeak, waiting: this.waiting,
      pedestrians: this.walkers.count, pedestrianWait: per(this.walkers.wait, this.walkers.count),
      pedestrianConflicts: this.pedestrianConflicts, cyclistConflicts: this.cyclistConflicts, vulnerableHits: this.vulnerableHits,
      detectors: this.detectors.map(({ id, name }) => {
        const c = this.counts.get(id);
        return {
          id, name, count: c?.count ?? 0, flow: duration > 0 ? ((c?.count ?? 0) * 3600) / duration : 0,
          meanSpeedKmh: c ? (c.speed / c.count) * 3.6 : null,
        };
      }),
    };
  }
}
