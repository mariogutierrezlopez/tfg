import { unpackDemand, type RouteFlow } from "../calibration/demand";
import { clamp, dist } from "../geometry/vector";
import { signalAt } from "../network/signals";
import { bicycleRoutes, boundaryEdges, findRoute, isUturn, routeBetween, routeLength } from "../network/routing";
import type { Connector, Edge, RoadNetwork } from "../network/types";
import { DEFAULT_DRIVER, type DriverRegistry } from "../drivers/registry";
import { safeSpeed } from "../drivers/carFollowing";
import { chooseLane, LANE_MARGIN, laneChangeDistance } from "../drivers/lanePolicy";
import type { Action, Driver } from "../drivers/types";
import { MAX_SEED, normalizeSeed, Random } from "../random";
import type { Scenario, VehicleSpec } from "../scenario/types";
import { stepBody } from "../vehicle/dynamics";
import { VEHICLES, WEATHER, type VehicleTypeId } from "../vehicle/types";
import { isInfraction, type EventKind, type SimEvent } from "./metrics";
import { TrafficMonitor } from "./monitor";
import { findLeader, horizonFor, mapApproaches, perceive } from "./perception";
import { supervise } from "./supervisor";
import { lanePlan, overlaps, SimVehicle } from "./vehicle";
import { VulnerableTraffic } from "./vulnerable";
import { wrapAngle } from "../geometry/vector";

/** Física a 50 Hz y decisiones a 10 Hz. */
export const PHYSICS_DT = 0.02;
export const DECISION_DT = 0.1;
const SUBSTEPS = Math.round(DECISION_DT / PHYSICS_DT);
/** Un choque se queda en la vía este tiempo antes de retirarse. */
const CRASH_CLEARANCE = 8;
/** Bloqueo sin salida: a los 20 s si se esperan en círculo, a los 3 min en cualquier otro caso. */
const DEADLOCK_TIME = 20;
const GRIDLOCK_TIME = 180;
/** Coches que como mucho esperan fuera de la zona. */
const MAX_QUEUE = 1000;
const TRAFFIC_COLORS = ["#8a94a3", "#a3aab5", "#6f7a8a", "#b9b2a6", "#7d8c8a"];

/** Descanso entre cambios de carril voluntarios, s: sin él se va y se vuelve por ganancias mínimas. */
const LANE_REST = 10;

/** Segundos que se espera un hueco antes de seguir por donde lleve el carril: con el semáforo en rojo o abierto. */
const PATIENCE = { closed: 8, open: 3 };

interface Trip {
  spec: VehicleSpec;
  route: Edge[];
  /** Carriles por los que puede entrar, por orden de preferencia. */
  lanes: number[];
  speedFactor: number;
}

export interface TickResult {
  time: number;
  removed: SimVehicle[];
}

/** Simulación completa y determinista. No sabe nada de mapas ni de interfaz. */
export class World {
  time = 0;
  vehicles: SimVehicle[] = [];
  /** Vehículos del escenario que ya han salido de la simulación, con sus estadísticas. */
  finished: SimVehicle[] = [];
  events: SimEvent[] = [];
  /** Vehículos cuya ruta no existe en la red cargada. */
  readonly unroutable: string[] = [];

  /** Métricas de todo el tráfico. */
  readonly monitor: TrafficMonitor;

  /** Peatones y ciclistas de vías segregadas. */
  readonly vulnerable: VulnerableTraffic;

  private pending: VehicleSpec[];
  private readonly random: Random;
  private readonly flowSources: { entries: Edge[]; exits: Edge[] };
  private readonly demand: RouteFlow[];
  private nextArrival = 0;
  /** Viajes que aún no han cabido en su calle de entrada. */
  private queue: Trip[] = [];
  private spawned = 0;
  private readonly bicycles: { random: Random; routes: Edge[][]; flow: number; next: number };
  private readonly crashes = new Set<string>();

  constructor(
    readonly network: RoadNetwork,
    readonly scenario: Scenario,
    private readonly drivers: DriverRegistry,
  ) {
    this.monitor = new TrafficMonitor(scenario.detectors);
    this.random = new Random(scenario.seed);
    this.pending = [...scenario.vehicles].sort((a, b) => a.departAt - b.departAt);
    this.flowSources = boundaryEdges(network);
    this.demand = scenario.traffic.demand ? unpackDemand(network, scenario.traffic.demand) : [];
    // Azar aparte: con o sin peatones, los coches que llegan son los mismos.
    const random = new Random(normalizeSeed((scenario.seed * 7919) % MAX_SEED));
    const { pedestrians = 0, cyclists = 0 } = scenario.traffic;
    const routes = bicycleRoutes(network);
    const onRoad = routes.reduce((a, r) => a + routeLength(r), 0);
    const onPaths = network.vulnerable.reduce((a, p) => a + (p.kind === "cyclist" && p.usable ? p.line.length : 0), 0);
    const share = onRoad ? onRoad / (onRoad + onPaths) : 0;
    this.vulnerable = new VulnerableTraffic(network, random, { pedestrian: pedestrians, cyclist: cyclists * (1 - share) });
    this.bicycles = { random, routes, flow: cyclists * share, next: 0 };
    this.scheduleBicycle();
    this.spawnDue();
    this.seedTraffic();
    this.scheduleArrival();
    this.observe();
  }

  get friction() {
    return WEATHER[this.scenario.weather].friction;
  }

  get done() {
    return !this.pending.length && !this.vehicles.some((v) => !v.isTraffic);
  }

  find(id: string): SimVehicle | undefined {
    return this.vehicles.find((v) => v.id === id) ?? this.finished.find((v) => v.id === id);
  }

  /** Avanza una decisión (0,1 s). Solo es asíncrono si algún modelo lo es. */
  tick(): TickResult | Promise<TickResult> {
    const waiting: Promise<void>[] = [];
    for (const v of this.vehicles) {
      if (v.crashedAt >= 0) continue;
      const action = v.driver.decide({
        observation: v.observation!, vehicle: v.model, dt: DECISION_DT,
        desiredSpeed: Math.min(v.cruiseSpeed, v.observation!.speedLimit * v.speedFactor),
      });
      if (action instanceof Promise) waiting.push(action.then((a) => { v.action = a; }));
      else v.action = action;
    }
    return waiting.length ? Promise.all(waiting).then(() => this.advance()) : this.advance();
  }

  private advance(): TickResult {
    const removed: SimVehicle[] = [];
    for (const v of this.vehicles) this.applyAction(v);
    for (let i = 0; i < SUBSTEPS; i++) {
      for (const v of this.vehicles) this.move(v, PHYSICS_DT);
    }
    this.time = Math.round((this.time + DECISION_DT) * 1000) / 1000;
    this.detectCollisions();
    this.moveVulnerable();

    const blocked = this.findDeadlock();
    this.vehicles = this.vehicles.filter((v) => {
      const cleared = v.crashedAt >= 0 && this.time - v.crashedAt > CRASH_CLEARANCE;
      const stuck = v === blocked || v.stuckFor > GRIDLOCK_TIME;
      if (stuck) this.report("gridlock", v, "Retirado para deshacer un bloqueo");
      if (v.arrived && !v.isTraffic) this.report("arrived", v, `En ${Math.round(v.stats.time)} s`);
      if (!v.arrived && !cleared && !stuck) return true;
      removed.push(v);
      this.monitor.leave(v);
      if (!v.isTraffic) this.finished.push(v);
      return false;
    });

    this.spawnDue();
    this.spawnTraffic();
    this.spawnBicycles();
    this.observe();
    this.monitor.update(this.vehicles, this.time, DECISION_DT);
    return { time: this.time, removed };
  }

  /** Actualiza trayectorias, observaciones y estadísticas de todos. */
  private observe() {
    for (const v of this.vehicles) v.rebuildAhead(horizonFor(v));
    this.vulnerable.refresh(this.vehicles);
    const approaches = mapApproaches(this.vehicles);
    const { speedFactor } = WEATHER[this.scenario.weather];
    const byId = new Map(this.vehicles.map((v) => [v.id, v]));
    for (const v of this.vehicles) {
      if (v.crashedAt >= 0) continue;
      const o = perceive(v, this.vehicles, approaches, this.network, this.time, this.friction, speedFactor, this.vulnerable);
      this.checkLineCrossing(v);
      v.observation = o;
      v.hold = o.hold;
      const signal = o.hold?.reason === "red" || o.hold?.reason === "yellow";
      v.stuckFor = v.speed < 0.3 && !signal ? v.stuckFor + DECISION_DT : 0;
      if (o.leader && v.stuckFor > 0) {
        // Hacer cola detrás de alguien que sí espera por algo no es un bloqueo.
        v.stuckFor = Math.min(v.stuckFor, (byId.get(o.leader.id)?.stuckFor ?? 0) + DECISION_DT);
      }
      if (v.speed < 0.3) {
        v.stoppedFor += DECISION_DT;
        if (v.waitingSince === Infinity) v.waitingSince = this.time;
      } else {
        v.stoppedFor = 0;
        if (v.speed > 2) v.waitingSince = Infinity;
      }
      if (o.hold?.reason === "stop" && v.stoppedFor > 0.8 && o.hold.distance < 2.5) {
        v.stopServed = v.edge.id;
      }
      const closing = o.leader ? v.speed - o.leader.speed : 0;
      v.stats.update({
        dt: DECISION_DT, speed: v.speed, accel: v.body.accel, limit: o.speedLimit,
        lateral: v.speed * v.body.yawRate,
        ttc: o.leader && closing > 0.5 ? o.leader.gap / closing : Infinity,
      });
      this.recoverIfLost(v);
    }
  }

  private applyAction(v: SimVehicle) {
    const helped = v.intervention;
    v.intervention = false;
    if (v.crashedAt >= 0) {
      v.command = -8;
      return;
    }
    const o = v.observation!;
    const raw = Number.isFinite(v.action.acceleration) ? clamp(v.action.acceleration, -8, 6) : 0;
    let lane = v.action.laneChange ?? this.assistLane(v);
    let acceleration = raw;
    if (v.supervised) {
      const safe = supervise(o, raw, lane, DECISION_DT, this.friction * 9.81);
      ({ acceleration } = safe);
      lane = safe.laneChange;
      v.intervention = safe.intervened;
      if (safe.cause && !helped) {
        v.stats.interventions++;
        if (!v.isTraffic || v.model.id !== "bicycle") this.monitor.intervention(safe.cause);
      }
    }
    v.command = acceleration;
    this.tryLaneChange(v, lane);
  }

  /** Cambios de carril para modelos que solo controlan la velocidad. */
  private assistLane(v: SimVehicle): -1 | 0 | 1 {
    const p = { headway: 1.4, minGap: 2, accel: v.model.comfortAccel, brake: v.model.comfortBrake };
    const policy = { politeness: 0.3, threshold: Infinity, maxImposedBraking: 2, keepRight: 0 };
    return chooseLane(v.observation!, v.observation!.recommendedSpeed, p, policy);
  }

  private tryLaneChange(v: SimVehicle, dir: -1 | 0 | 1) {
    if (!dir || !v.lane || v.laneChange || this.time - v.lastLaneChange < 2.5) return;
    const target = v.lane.edge.lanes[v.lane.index + dir];
    if (!target || v.lane.path.length - v.s < 6) return;
    // Los cambios que no pide la ruta se acaban antes del cruce y no se encadenan.
    const needed = Math.sign(v.routeShift().shift) === dir;
    if (!needed) {
      const { edge, outgoing, path } = v.lane;
      const crossing = edge.control.kind !== "none" || outgoing.some((c) => c.turn !== "straight" || c.conflicts.length > 0);
      const room = crossing && v.routeIndex < v.route.length - 1 ? path.length - v.s - v.model.length / 2 : Infinity;
      if (room < laneChangeDistance(v.speed) + LANE_MARGIN || this.time - v.lastLaneChange < LANE_REST) return;
    }
    // En el ciclocarril la bici no adelanta: solo cambia si lo pide su ruta.
    if (v.model.id === "bicycle" && !v.routeShift().shift) return;
    if (v.supervised) {
      // Otro puede haber ocupado el hueco en este mismo instante, desde el carril opuesto.
      const { s } = target.path.project(v.body);
      const taken = this.vehicles.some((u) =>
        u !== v && u.lane === target && Math.abs(u.s - s) < (u.model.length + v.model.length) / 2 + 1);
      if (taken) return;
    }
    v.startLaneChange(target, this.time);
    v.rebuildAhead(horizonFor(v));
  }

  private move(v: SimVehicle, dt: number) {
    const before = { x: v.body.x, y: v.body.y };
    stepBody(v.body, v.model, v.command, v.crashedAt >= 0 ? 0 : v.steering(), this.friction, dt);
    if (v.crashedAt >= 0) return;
    const moved = dist(before, v.body);
    if (v.laneChange) {
      v.laneChange.travelled += moved;
      if (v.laneChange.travelled >= v.laneChange.distance) v.laneChange = null;
    }
    const { ahead } = v;
    const p = ahead.line.project(v.body, ahead.s - 0.5, ahead.s + moved + 2);
    ahead.s = Math.max(ahead.s, p.s);
    v.d = p.d;
    v.headingError = wrapAngle(v.body.heading - ahead.line.at(ahead.s).heading);

    for (let i = ahead.items.length - 1; i >= 0; i--) {
      const item = ahead.items[i];
      if (ahead.s < item.start && i > 0) continue;
      if (item.lane) {
        v.lane = item.lane;
        v.connector = null;
      } else {
        v.connector = item.connector!;
        v.lane = null;
      }
      v.routeIndex = item.routeIndex;
      // El primer elemento puede empezar a mitad de carril.
      v.s = v.path.length - (item.end - ahead.s);
      if (i === ahead.items.length - 1 && item.lane) {
        const isLast = item.routeIndex >= v.route.length - 1;
        if (isLast) v.s = item.lane.path.project(v.body).s;
        if (isLast && ahead.s > item.end - v.model.length / 2 - 0.5) v.arrived = true;
      }
      break;
    }
  }

  /** Comprueba las normas en el instante en que el morro rebasa la línea. */
  private checkLineCrossing(v: SimVehicle) {
    const item = v.ahead.items.find((i) => i.connector && i.end > v.ahead.s);
    const c = item?.connector;
    if (!c || item.start - v.ahead.s - v.model.length / 2 > 0 || v.crossed === c.id) return;
    v.crossed = c.id;
    const { control } = c.from.edge;
    const previous = v.hold;
    if (control.controllerId) {
      const timing = this.network.controllers.get(control.controllerId)!.timing;
      // Medio segundo de cortesía: quien pasa al final del ámbar no comete infracción.
      const signal = signalAt(timing, control.phase!, this.time);
      const earlier = signalAt(timing, control.phase!, this.time - 0.5);
      if (signal.state === "red" && earlier.state === "red") this.report("red-light", v, c.from.edge.name);
    } else if (control.kind === "stop" && v.stopServed !== c.from.edge.id) {
      this.report("stop-skipped", v, c.from.edge.name);
    }
    if (previous?.reason === "yield" && previous.distance < 1.5 && v.speed > 1) {
      this.report("priority", v, c.from.edge.name, previous.vehicleId);
    }
    v.stopServed = null;
  }

  /**
   * Si ya no puede colocarse en el carril de su giro, sigue por donde el carril
   * le lleva y recalcula la ruta desde ahí, como haría cualquier conductor.
   */
  private recoverIfLost(v: SimVehicle) {
    if (!v.ahead.deadEnd) return;
    const last = v.ahead.items[v.ahead.items.length - 1];
    const lane = last.lane!;
    const tooShort = lane.path.length < 25 && last.end - v.ahead.s < 45;
    const { signal } = v.observation!.junction;
    if (v.stoppedFor < (signal === "red" ? PATIENCE.closed : PATIENCE.open) && !tooShort) return;
    const goal = v.route[v.route.length - 1];
    let best: Edge[] | null = null;
    for (const c of lane.outgoing) {
      const rest = c.to.edge === goal ? [goal] : findRoute(c.to.edge, goal);
      if (rest && (!best || rest.length < best.length)) best = rest;
    }
    const turnsBack = (route: Edge[]) => route.some((e, i) => i > 0 && isUturn(route[i - 1], e));
    // El tráfico no da media vuelta donde acaba el mapa: sigue su camino fuera de la zona.
    if (v.isTraffic && best && turnsBack(best)) best = null;
    if (!best) {
      let shortest = Infinity;
      for (const { to: { edge: onward } } of lane.outgoing) {
        for (const exit of this.flowSources.exits) {
          const route = exit === onward ? [exit] : findRoute(onward, exit);
          if (!route || turnsBack(route) || routeLength(route) >= shortest) continue;
          shortest = routeLength(route);
          best = route;
        }
      }
      if (!best && lane.outgoing.length) best = [lane.outgoing[0].to.edge];
    }
    if (!best) return;
    v.setRoute([...v.route.slice(v.routeIndex, last.routeIndex + 1), ...best]);
    v.rebuildAhead(horizonFor(v));
    if (!v.isTraffic) this.report("reroute", v, "No pudo colocarse en el carril de su giro");
  }

  /** Busca un ciclo de vehículos que se esperan unos a otros y elige a quién retirar. */
  private findDeadlock(): SimVehicle | null {
    const byId = new Map(this.vehicles.map((v) => [v.id, v]));
    for (const start of this.vehicles) {
      if (start.stuckFor < DEADLOCK_TIME) continue;
      const chain: SimVehicle[] = [];
      let v: SimVehicle | undefined = start;
      while (v && v.stuckFor > DEADLOCK_TIME / 2 && !chain.includes(v)) {
        chain.push(v);
        v = byId.get(v.hold?.vehicleId ?? v.observation?.leader?.id ?? "");
      }
      if (!v || !chain.includes(v)) continue;
      const cycle = chain.slice(chain.indexOf(v));
      return cycle.find((c) => c.isTraffic) ?? cycle[0];
    }
    return null;
  }

  private detectCollisions() {
    const list = this.vehicles;
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const [a, b] = [list[i], list[j]];
        if (Math.abs(a.body.x - b.body.x) > 25 || Math.abs(a.body.y - b.body.y) > 25) continue;
        if (dist(a.body, b.body) > (a.model.length + b.model.length) / 2 + 1) continue;
        const key = `${a.id}|${b.id}`;
        if (!a.sharesRoadWith(b)) continue;
        if (this.crashes.has(key) || !overlaps(a.corners(-0.05), b.corners(-0.05))) continue;
        this.crashes.add(key);
        this.monitor.collisions++;
        if (a.model.id === "bicycle" || b.model.id === "bicycle") this.monitor.vulnerableHits++;
        for (const [v, other] of [[a, b], [b, a]]) {
          if (v.crashedAt < 0) v.crashedAt = this.time;
          this.report("collision", v, `Con ${other.name} a ${Math.round(v.speed * 3.6)} km/h`, other.id);
        }
      }
    }
  }

  private moveVulnerable() {
    for (const { kind, user, vehicle } of this.vulnerable.advance(this.vehicles, this.time, DECISION_DT)) {
      if (kind === "done") this.monitor.crossed(user);
      if (kind === "conflict") this.monitor.vulnerableConflict(vehicle!.id, user);
      if (kind !== "hit") continue;
      this.monitor.vulnerableHits++;
      vehicle!.crashedAt = this.time;
      this.report("run-over", vehicle!, `${user.kind === "pedestrian" ? "Peatón" : "Ciclista"} a ${Math.round(vehicle!.speed * 3.6)} km/h`);
    }
  }

  private scheduleBicycle() {
    const b = this.bicycles;
    b.next = b.flow > 0 ? this.time - Math.log(1 - b.random.next()) * (3600 / b.flow) : Infinity;
  }

  /** Bicis que comparten calzada. Las conduce siempre el modelo normativo: no son lo que se evalúa. */
  private spawnBicycles() {
    const b = this.bicycles;
    while (this.time >= b.next) {
      this.scheduleBicycle();
      const route = b.random.weighted(b.routes, routeLength);
      const n = ++this.spawned;
      const v = this.createVehicle({
        id: `t${n}`, name: `Ciclista ${n}`, type: "bicycle", driver: DEFAULT_DRIVER, color: "#0f766e", supervised: true,
        origin: [0, 0], destination: [0, 0], departAt: this.time, initialSpeed: 3, cruiseSpeed: b.random.range(14, 21),
      }, route, 0, Math.min(3, route[0].length / 2), Infinity, true);
      if (this.hasRoom(v, 4)) this.vehicles.push(v);
    }
  }

  private report(kind: EventKind, v: SimVehicle, detail: string, otherId?: string) {
    if (isInfraction(kind)) {
      v.stats.infractions++;
      // Un choque lo registran los dos implicados; en el total cuenta una vez.
      if (kind !== "collision") this.monitor.infractions++;
    }
    if (kind === "gridlock") this.monitor.gridlocks++;
    if (kind === "collision") v.stats.collisions++;
    this.events.push({
      time: this.time, kind, vehicleId: v.id, vehicleName: v.name, detail, otherId,
      position: { x: v.body.x, y: v.body.y },
    });
  }

  private spawnDue() {
    while (this.pending.length && this.pending[0].departAt <= this.time + 1e-6) {
      const spec = this.pending[0];
      const plan = routeBetween(this.network, spec.origin, spec.destination);
      if (!plan) {
        this.unroutable.push(spec.id);
        this.pending.shift();
        continue;
      }
      const s = clamp(plan.start.s, 0.5, plan.start.lane.path.length - 1);
      const v = this.createVehicle(spec, plan.route, plan.start.lane.index, s, plan.end.s, false);
      if (!this.hasRoom(v, 3)) return; // Espera a que se despeje el punto de salida.
      this.vehicles.push(v);
      this.monitor.enter(v, true);
      this.pending.shift();
    }
  }

  private createVehicle(spec: VehicleSpec, route: Edge[], lane: number, s: number, endS: number, traffic: boolean, speedFactor = 1) {
    const { driver, id } = this.drivers.create(spec.driver);
    return new SimVehicle(spec, driver, id, route, route[0].lanes[lane], s, endS, traffic, speedFactor);
  }

  private hasRoom(v: SimVehicle, margin: number): boolean {
    return this.vehicles.every((u) =>
      dist(u.body, v.body) > (u.model.length + v.model.length) / 2 + margin
      || !overlaps(v.corners(margin * 0.8), u.corners(0)));
  }

  /** Se cuenta desde la llegada anterior: desde el instante de decisión se perderían décimas en cada viaje. */
  private scheduleArrival() {
    const { flow } = this.scenario.traffic;
    const last = Number.isFinite(this.nextArrival) ? this.nextArrival : this.time;
    this.nextArrival = flow > 0 ? last - Math.log(1 - this.random.next()) * (3600 / flow) : Infinity;
  }

  private spawnTraffic() {
    while (this.time >= this.nextArrival) {
      this.scheduleArrival();
      const trip = this.planTrip(this.flowSources.entries);
      if (trip && this.queue.length < MAX_QUEUE) this.queue.push(trip);
    }
    // Quien no cabe espera fuera, en la cola de su calle.
    const blocked = new Set<Edge>();
    this.queue = this.queue.filter((trip) => {
      const entry = trip.route[0];
      if (blocked.has(entry) || this.vehicles.length >= this.scenario.traffic.maxVehicles) return true;
      const entered = trip.lanes.some((lane) => this.enter(trip, lane));
      if (!entered) blocked.add(entry);
      return !entered;
    });
    this.monitor.waiting = this.queue.length;
  }

  private enter(trip: Trip, lane: number): boolean {
    const from = trip.route[0];
    const s = Math.min(6, from.length / 2);
    // En una entrada corta debe poder parar antes de la línea, salvo que tenga verde para pasarla.
    let room = Math.max(0, from.length - s - VEHICLES[trip.spec.type].length / 2 - 1);
    const { controllerId, phase } = from.control;
    if (controllerId) {
      const signal = signalAt(this.network.controllers.get(controllerId)!.timing, phase!, this.time);
      const open = signal.state === "green";
      if (room < 3 && !open) return false;
      if (open && signal.remaining > 3 && from.length < 30) room = Infinity;
    }
    const v = this.createVehicle(
      { ...trip.spec, initialSpeed: Math.min(from.speedLimit * 0.7, Math.max(3, Math.sqrt(4 * room))) }, trip.route, lane, s, Infinity, true, trip.speedFactor);
    if (!this.hasRoom(v, 8) || this.vulnerable.hold(v, null, null)) return false;
    // Viene conduciendo desde fuera: ya habría visto la cola y frenado con comodidad.
    v.rebuildAhead(horizonFor(v));
    const leader = findLeader(v, this.vehicles);
    if (leader) v.body.vx = Math.min(v.body.vx, Math.max(0, safeSpeed(leader.gap - 2, leader.speed, v.model.comfortBrake, 1)));
    this.vehicles.push(v);
    this.monitor.enter(v, true);
    return true;
  }

  /** Reparte coches por la red al empezar, para no arrancar con las calles vacías. */
  private seedTraffic() {
    const { flow, maxVehicles } = this.scenario.traffic;
    const initial = Math.min(maxVehicles, Math.round(flow / 40), Math.round(this.network.edges.size / 3));
    const edges = [...this.network.edges.values()].filter((e) => e.length > 25 && !e.roundaboutId && !e.internal);
    for (let i = 0; i < initial; i++) {
      for (let attempt = 0; attempt < 6; attempt++) {
        const trip = this.planTrip(edges);
        if (!trip) break;
        const v = this.createVehicle(trip.spec, trip.route, trip.lanes[0], this.random.range(6, trip.route[0].length - 12), Infinity, true, trip.speedFactor);
        if (!this.hasRoom(v, 3)) continue;
        this.vehicles.push(v);
        this.monitor.enter(v, false);
        break;
      }
    }
  }

  /** Sortea un viaje: por dónde entra, por dónde sale y con qué vehículo. */
  private planTrip(entries: Edge[]): Trip | null {
    if (this.demand.length) {
      const { route } = this.random.weighted(this.demand, (d) => d.flow);
      // Al llenar las calles al principio, cada coche aparece en un punto cualquiera de su ruta.
      const usable = entries === this.flowSources.entries ? [0] : route.flatMap((e, i) => (entries.includes(e) ? [i] : []));
      return usable.length ? this.newTrip(route.slice(this.random.pick(usable))) : null;
    }
    const { exits } = this.flowSources;
    if (!exits.length || !entries.length) return null;
    const weight = (e: Edge) => e.lanes.length * e.rank * e.rank;
    for (let attempt = 0; attempt < 6; attempt++) {
      const from = this.random.weighted(entries, weight);
      const to = this.random.weighted(exits, weight);
      const route = from === to ? null : findRoute(from, to);
      if (!route || route.some((e, i) => i > 0 && isUturn(route[i - 1], e))) continue;
      return this.newTrip(route);
    }
    return null;
  }

  /** Quien llega ya viene por un carril que le sirve; entre los que le dan igual, al azar. */
  private entryLanes(route: Edge[]): number[] {
    const plan = lanePlan(route);
    const [cost, through] = [plan.cost[0], plan.through[0]];
    const start = Math.floor(this.random.next() * cost.length);
    const lanes = cost.map((_, i) => (start + i) % cost.length);
    const suits = (l: number) => Number.isFinite(through[l]);
    // Si esos están llenos, por el más cercano a ellos.
    return [...lanes.filter(suits), ...lanes.filter((l) => !suits(l)).sort((a, b) => cost[a] - cost[b])];
  }

  private newTrip(route: Edge[]): Trip {
    const type = this.random.weighted<Exclude<VehicleTypeId, "bicycle">>(
      ["car", "van", "motorcycle", "truck", "bus"], (t) => ({ car: 78, van: 10, motorcycle: 6, truck: 3, bus: 3 })[t],
    );
    const n = ++this.spawned;
    return {
      route, lanes: this.entryLanes(route), speedFactor: this.random.range(0.88, 1.02),
      spec: {
        id: `t${n}`, name: `Tráfico ${n}`, type, driver: this.scenario.traffic.driver || DEFAULT_DRIVER,
        color: TRAFFIC_COLORS[n % TRAFFIC_COLORS.length], supervised: this.scenario.traffic.supervised !== false,
        origin: [0, 0], destination: [0, 0], departAt: this.time,
      },
    };
  }
}

export type { Action, Connector, Driver };
export { VEHICLES };
