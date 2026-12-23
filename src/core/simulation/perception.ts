import { clamp, dist, wrapAngle } from "../geometry/vector";
import { curveSpeed, mustYield } from "../network/build";
import { signalAt } from "../network/signals";
import type { Connector, Lane, RoadNetwork } from "../network/types";
import type { Hold, HoldReason, Neighbour, Observation, SideLane } from "../drivers/types";
import { Polyline } from "../geometry/polyline";
import { overlaps, predictCorners, type SimVehicle } from "./vehicle";
import { travelTime, type VulnerableTraffic } from "./vulnerable";

/** Vehículo que va a pasar, o está pasando, por un conector. */
interface Approach {
  vehicle: SimVehicle;
  /** Del centro del vehículo al inicio del conector; negativo si ya está dentro. */
  distance: number;
  /** Se ha detenido o se va a detener antes de llegar. */
  heldBy: HoldReason | "queue" | null;
}
export type ApproachMap = Map<Connector, Approach[]>;

const SENSOR_RANGE = 100;
/** El centro cruza la línea cuando el morro ya la ha rebasado con este margen. */
const LINE_MARGIN = 0.6;
const LATERAL_COMFORT = 2.1;

export const horizonFor = (v: SimVehicle) => clamp(v.speed * 7, 55, 170);

/** Los que pueden estar dentro del alcance; cada búsqueda comprueba después la distancia exacta. */
function within(v: SimVehicle, vehicles: SimVehicle[]): SimVehicle[] {
  const { x, y } = v.body;
  const reach = SENSOR_RANGE + 1;
  return vehicles.filter((u) => Math.abs(u.body.x - x) < reach && Math.abs(u.body.y - y) < reach);
}

/** Índice de quién va a usar cada conector en los próximos segundos. */
export function mapApproaches(vehicles: SimVehicle[]): ApproachMap {
  const map: ApproachMap = new Map();
  for (const vehicle of vehicles) {
    for (const item of vehicle.ahead.items) {
      if (!item.connector) continue;
      const distance = item.start - vehicle.ahead.s;
      const front = distance - vehicle.model.length / 2;
      let heldBy: Approach["heldBy"] = vehicle.hold && vehicle.hold.distance <= front + 0.5 ? vehicle.hold.reason : null;
      const leader = vehicle.observation?.leader;
      if (!heldBy && vehicle.speed < 0.5 && leader && leader.speed < 0.5 && leader.gap < front) heldBy = "queue";
      const list = map.get(item.connector);
      const entry = { vehicle, distance, heldBy };
      if (list) list.push(entry);
      else map.set(item.connector, [entry]);
    }
  }
  return map;
}

/** Metros que hacen falta delante para pasar al carril de al lado casi parado. */
const MERGE_ROOM = 12;
/** Frenada que se acepta para dejar entrar a otro, m/s². */
const COURTESY_BRAKING = 1.5;

/** Vehículo más próximo que ocupa la trayectoria, venga de donde venga. */
export function findLeader(v: SimVehicle, vehicles: SimVehicle[]): Neighbour | null {
  let best: Neighbour | null = null;
  const { line, s } = v.ahead;
  const offset = v.referenceOffset();
  for (const u of vehicles) {
    // Un vehículo largo atravesado asoma unos 7 m, más un carril de desvío.
    if (u === v || !line.mayBeWithin(u.body, 14) || dist(u.body, v.body) > SENSOR_RANGE) continue;
    const dx = u.body.x - v.body.x;
    const dy = u.body.y - v.body.y;
    if (dx * Math.cos(v.body.heading) + dy * Math.sin(v.body.heading) < -v.model.length) continue;
    if (!v.mayMeet(u)) continue;
    const p = line.project(u.body, s - 4);
    if (p.s <= s + 0.1 || p.s >= line.length - 0.05) continue;
    const relative = u.body.heading - line.at(p.s).heading;
    const [cos, sin] = [Math.abs(Math.cos(relative)), Math.abs(Math.sin(relative))];
    const halfLong = (u.model.length * cos + u.model.width * sin) / 2;
    const halfLat = (u.model.length * sin + u.model.width * cos) / 2;
    const near = p.s - s < 25 ? Math.min(Math.abs(p.d), Math.abs(p.d - offset)) : Math.abs(p.d);
    // Quien está cambiándose a mi carril ya cuenta como si estuviera en él.
    const joining = u.laneChange && u.lane && v.ahead.items.some((i) => i.lane === u.lane);
    let gap = p.s - halfLong - s - v.model.length / 2;
    if (!joining && near - halfLat > v.model.width / 2 + 0.25) {
      // El centro ya se ha desviado, pero la zaga puede seguir en mi camino.
      const l = u.model.length / 2;
      const tail = { x: u.body.x - Math.cos(u.body.heading) * l, y: u.body.y - Math.sin(u.body.heading) * l };
      const q = line.project(tail, s);
      if (q.s <= s + v.model.length / 2 || Math.abs(q.d) > (v.model.width + u.model.width) / 2 + 0.15) continue;
      gap = q.s - s - v.model.length / 2;
    } else if (u.connector) {
      // Al girar, la zaga queda más atrás de lo que dice el centro.
      const l = u.model.length / 2;
      const q = line.project({ x: u.body.x - Math.cos(u.body.heading) * l, y: u.body.y - Math.sin(u.body.heading) * l }, s);
      if (Math.abs(q.d) < (v.model.width + u.model.width) / 2) gap = Math.min(gap, q.s - s - v.model.length / 2);
    }
    if (!best || gap < best.gap) {
      best = {
        id: u.id, gap: Math.max(gap, 0), speed: Math.max(0, u.speed * Math.cos(relative)),
        centerDistance: p.s - s, length: u.model.length,
      };
    }
  }
  return best;
}

/**
 * Cremallera: deja un hueco a quien va delante por el carril de al lado y necesita
 * pasar a este, si basta con levantar el pie. Solo se cede a quien va por delante,
 * así que dos vehículos nunca se esperan entre sí.
 */
function letIn(v: SimVehicle, vehicles: SimVehicle[], leader: Neighbour | null): Neighbour | null {
  const { lane } = v;
  if (!lane || lane.edge.lanes.length < 2 || lane.path.length - v.s < MERGE_ROOM) return leader;
  let best = leader;
  for (const u of vehicles) {
    if (u === v || !u.lane || u.lane.edge !== lane.edge || Math.abs(u.lane.index - lane.index) !== 1 || u.speed > 8) continue;
    const centerDistance = u.s - v.s;
    const gap = centerDistance - (u.model.length + v.model.length) / 2;
    if (gap < 0.5 || (best && gap >= best.gap)) continue;
    const { shift, distance } = u.routeShift();
    if (Math.sign(shift) !== Math.sign(lane.index - u.lane.index) || distance > 50 || distance < 6) continue;
    if ((v.speed ** 2 - u.speed ** 2) / (2 * Math.max(gap - 1, 0.1)) > COURTESY_BRAKING) continue;
    best = { id: u.id, gap, speed: u.speed, centerDistance, length: u.model.length };
  }
  return best;
}

function sideLane(v: SimVehicle, dir: 1 | -1, vehicles: SimVehicle[]): SideLane {
  const empty: SideLane = { exists: false, offRoute: true, front: null, rear: null };
  const lane = v.lane?.edge.lanes[(v.lane?.index ?? 0) + dir];
  if (!v.lane || !lane) return empty;
  const line = extendLane(lane, v);
  const s = line.project(v.body).s;
  let front: Neighbour | null = null;
  let rear: Neighbour | null = null;
  for (const u of vehicles) {
    if (u === v || (u.lane !== lane && !line.mayBeWithin(u.body, lane.width)) || dist(u.body, v.body) > SENSOR_RANGE) continue;
    if (u.connector?.to === lane) {
      // Está saliendo del cruce hacia ese carril, venga de la calle que venga.
      const behind = u.connector.path.length - u.s + v.s;
      const gap = behind - (u.model.length + v.model.length) / 2;
      if (behind > 0 && (!rear || gap < rear.gap)) {
        rear = { id: u.id, gap, speed: u.speed, centerDistance: behind, length: u.model.length };
      }
      continue;
    }
    const p = line.project(u.body);
    if (p.s < 0.05 || p.s > line.length - 0.05 || (u.lane !== lane && Math.abs(p.d) > lane.width / 2 + 0.2)) continue;
    const center = p.s - s;
    const gap = Math.abs(center) - (u.model.length + v.model.length) / 2;
    const n: Neighbour = { id: u.id, gap, speed: u.speed, centerDistance: Math.abs(center), length: u.model.length };
    if (center >= 0) {
      if (!front || gap < front.gap) front = n;
    } else if (!rear || gap < rear.gap) rear = n;
  }
  return { exists: true, offRoute: v.detour(dir) > 0.85, front, rear };
}

/** Carril vecino con lo que hay antes y después, para ver huecos más allá del cruce. */
function extendLane(lane: Lane, v: SimVehicle): Polyline {
  const points = [...lane.path.points];
  if (v.s < 45) {
    const previous = lane.incoming.find((c) => c.turn === "straight" && !c.laneDrop) ?? lane.incoming.find((c) => !c.laneDrop) ?? lane.incoming[0];
    if (previous) points.unshift(...previous.from.path.points, ...previous.path.points);
  }
  if (lane.path.length - v.s < 70) {
    const next = v.connectorFrom(lane, v.routeIndex) ?? lane.outgoing[0];
    if (next) points.push(...next.path.points, ...next.to.path.points);
  }
  return new Polyline(points);
}

interface Conflicted {
  hold: { reason: "yield" | "occupied"; vehicleId: string } | null;
  time: number;
  occupied: boolean;
}

/** ¿Hay alguien con prioridad, o ya dentro del cruce, que coincidiría conmigo? */
function checkConflicts(v: SimVehicle, c: Connector, distance: number, approaches: ApproachMap): Conflicted {
  const result: Conflicted = { hold: null, time: Infinity, occupied: false };
  const front = distance - v.model.length / 2;
  const limit = Math.max(5, Math.min(c.to.edge.speedLimit, curveSpeed(c.path.curvature(c.path.length / 2), 2.5)));
  const accel = Math.min(1.6, v.model.comfortAccel);
  for (const conflict of c.conflicts) {
    for (const { vehicle: u, distance: uDistance, heldBy } of approaches.get(conflict.other) ?? []) {
      if (u === v) continue;
      const uFront = uDistance - u.model.length / 2;
      const uExit = uDistance + conflict.otherEnd + u.model.length / 2;
      if (uExit < 0) continue;
      const committed = uFront < LINE_MARGIN - 0.2;
      const priority = mustYield(c, conflict.other);
      if (!committed && !priority) continue;

      if (!committed && heldBy) {
        if (heldBy !== "yield" && heldBy !== "occupied") continue;
        // Los dos esperando: pasa quien llegó antes, para que nadie se quede bloqueado.
        const first = v.waitingSince < u.waitingSince || (v.waitingSince === u.waitingSince && v.id < u.id);
        if (u.speed < 0.5 && first) continue;
        if (u.speed < 0.5 && v.stoppedFor > 6) continue;
      }
      const uIn = Math.max(0, uFront + conflict.otherStart) / Math.max(u.speed + 0.8, 1.5);
      const uOut = u.speed < 0.3 && committed ? Infinity : uExit / Math.max(u.speed, 2);
      const meIn = travelTime(front + conflict.start, v.speed, accel, limit);
      const meOut = travelTime(front + conflict.end + v.model.length, v.speed, accel, limit);
      if (priority || committed) result.time = Math.min(result.time, uIn);
      if (committed && uIn <= 0.1) result.occupied = true;
      // Quien lleva rato esperando acepta huecos más justos.
      const patience = 1 - 0.85 * clamp((v.stoppedFor - 8) / 40, 0, 1);
      const margin = committed ? 0.4 : 1.3 * patience;
      if (meIn < uOut + margin * 0.5 && meOut + margin > uIn) {
        if (!result.hold || priority) {
          result.hold = { reason: committed ? "occupied" : "yield", vehicleId: u.id };
        }
      }
    }
  }
  return result;
}

/**
 * Ya dentro del cruce, la prioridad deja de importar: pasa primero quien antes
 * llega al punto de cruce y el otro espera sin invadirlo.
 */
function insideJunction(v: SimVehicle, approaches: ApproachMap): Hold | null {
  const item = v.ahead.items.find((i) => i.connector && i.end > v.ahead.s);
  if (!item) return null;
  const mine = v.ahead.s + v.model.length / 2 - item.start;
  if (mine < 0) return null;
  const eta = (d: number, speed: number) => Math.max(0, d) / Math.max(speed + 0.8, 1.5);
  let hold: Hold | null = null;
  for (const conflict of item.connector!.conflicts) {
    const toZone = conflict.start - mine;
    if (toZone < 0) continue;
    for (const { vehicle: u, distance } of approaches.get(conflict.other) ?? []) {
      const uFront = u.model.length / 2 - distance;
      if (u === v || uFront < 0 || uFront - u.model.length > conflict.otherEnd) continue;
      const [a, b] = [eta(conflict.otherStart - uFront, u.speed), eta(toZone, v.speed)];
      if (a > b || (a === b && v.id < u.id)) continue;
      const d = Math.max(0, toZone - 1);
      if (!hold || d < hold.distance) hold = { distance: d, reason: "occupied", vehicleId: u.id };
    }
  }
  return hold;
}

/**
 * Sin sitio al otro lado no se entra en el cruce. Cuenta el hueco hasta el
 * primer vehículo parado o el siguiente semáforo que no esté en verde, menos lo
 * que ocuparán los que van por delante.
 */
function exitBlocked(
  v: SimVehicle, crossing: SimVehicle["ahead"]["items"][number], close: SimVehicle[], leader: Neighbour | null, net: RoadNetwork, time: number,
): { by?: string } | null {
  const { ahead, model } = v;
  let end = leader && leader.speed < 1 ? ahead.s + model.length / 2 + leader.gap : Infinity;
  let blocker = leader && leader.speed < 1 ? leader.id : undefined;
  const moving: { rear: number; length: number }[] = [];
  for (const u of close) {
    if (u === v) continue;
    const item = ahead.items.find((i) => i.start >= crossing.start && (i.lane ? i.lane === u.lane : i.connector === u.connector));
    if (!item) continue;
    const rear = item.start + u.s - u.model.length / 2;
    if (u.speed >= 1) moving.push({ rear, length: u.model.length + 2 });
    else if (rear < end) {
      end = rear;
      blocker = u.id;
    }
  }
  const next = ahead.items.find((i) => i.connector && i.start >= crossing.end && i.connector.from.edge.control.controllerId);
  if (next && next.start < end) {
    const { controllerId, phase } = next.connector!.from.edge.control;
    if (signalAt(net.controllers.get(controllerId!)!.timing, phase!, time).state !== "green") {
      end = next.start;
      blocker = undefined;
    }
  }
  if (end === Infinity || end <= crossing.start) return null;
  const taken = moving.reduce((a, m) => a + (m.rear < end ? m.length : 0), 0);
  return end - taken - crossing.end < model.length + 1.5 ? { by: blocker } : null;
}

/**
 * Último recurso, como la frenada automática de emergencia: proyecta a los dos
 * vehículos 2 s y, si van a tocarse, frena el que lleva al otro por delante.
 */
function imminentContact(v: SimVehicle, vehicles: SimVehicle[], leaderId?: string): Hold | null {
  for (const u of vehicles) {
    if (u === v || u.id === leaderId) continue;
    const apart = dist(u.body, v.body);
    // En 2 s no recorren lo que los separa: no pueden tocarse.
    const reach = 2 * (Math.max(v.speed, 1) + u.speed) + (v.model.length + u.model.length) / 2 + 6;
    if (apart > 35 || apart > reach || !v.mayMeet(u)) continue;
    const bearing = (a: SimVehicle, b: SimVehicle) =>
      Math.abs(wrapAngle(Math.atan2(b.body.y - a.body.y, b.body.x - a.body.x) - a.body.heading));
    // Un vehículo parado no puede apartarse: un autobús que gira debe ver que lo rozaría.
    // Si los dos están parados arranca uno, o se esperarían para siempre.
    const still = u.speed < 0.5;
    if (v.speed < 0.5 && !still) continue;
    const [mine, theirs] = still && v.speed >= 0.5 ? [bearing(v, u), Math.PI] : [bearing(v, u), bearing(u, v)];
    if (mine > theirs + 1e-6 || (Math.abs(mine - theirs) <= 1e-6 && v.id < u.id)) continue;
    // Al girar, el morro y la zaga de un vehículo largo barren más que su trayectoria.
    // Junto a uno parado se puede pasar cerca, salvo si es largo o está girando: su morro no sigue la línea.
    const long = v.model.length > 7;
    const turning = !!v.connector || Math.abs(v.headingError) > 0.1;
    const margin = still
      ? (long && turning ? 0.4 : long || turning ? 0.15 : 0)
      : [v, u].some((x) => x.connector && x.model.length > 7) ? 0.6 : 0.15;
    for (let t = 0.4; t <= 2; t += 0.4) {
      if (!overlaps(predictCorners(v, t, margin, Math.max(v.speed, 1)), predictCorners(u, t, margin))) continue;
      return { distance: Math.max(0, v.speed * (t - 0.4) - 1), reason: "occupied", vehicleId: u.id };
    }
  }
  return null;
}

export function perceive(
  v: SimVehicle, vehicles: SimVehicle[], approaches: ApproachMap, net: RoadNetwork,
  time: number, friction: number, speedFactor: number, vulnerable?: VulnerableTraffic,
): Observation {
  const { ahead, body, model } = v;
  const speed = body.vx;
  const half = model.length / 2;
  const close = within(v, vehicles);
  const leader = findLeader(v, close);

  const junction: Observation["junction"] = {
    distance: Infinity, control: "none", signal: null, signalRemaining: 0, turn: "straight",
    entersRoundabout: false, conflictTime: Infinity, conflictOccupied: false,
  };
  let hold: Hold | null = null;
  let previousLine: number | null = null;
  let foundJunction = false;

  for (const item of ahead.items) {
    const c = item.connector;
    if (!c) continue;
    const distance = item.start - ahead.s;
    const front = distance - half - LINE_MARGIN;
    if (front < -LINE_MARGIN) {
      previousLine = null;
      continue;
    }
    const edge = c.from.edge;
    const { control } = edge;
    if (!c.conflicts.length && control.kind === "none") continue;
    // Más allá de lo que necesito para frenar no hace falta decidir todavía.
    const relevant = front < Math.max(18, (speed * speed) / (2 * 1.8) + speed * 1.5 + 8);

    let reason: HoldReason | null = null;
    let vehicleId: string | undefined;
    let signal: Observation["junction"]["signal"] = null;
    let remaining = 0;
    if (control.controllerId) {
      const s = signalAt(net.controllers.get(control.controllerId)!.timing, control.phase!, time);
      signal = s.state;
      remaining = s.remaining;
      if (signal === "red") reason = "red";
      if (signal === "yellow" && (speed * speed) / (2 * Math.max(front, 0.1)) < 3.2) reason = "yellow";
    }
    const conflicts = checkConflicts(v, c, distance, approaches);
    if (!reason && relevant) {
      const canStop = (speed * speed) / (2 * Math.max(front, 0.1)) < Math.min(5.5, friction * 7);
      if (control.kind === "stop" && v.stopServed !== edge.id) reason = "stop";
      else if (conflicts.hold && canStop) {
        reason = conflicts.hold.reason;
        vehicleId = conflicts.hold.vehicleId;
      } else if (!edge.roundaboutId && c.conflicts.some((x) => !x.merge)) {
        const blocked = exitBlocked(v, item, close, leader, net, time);
        if (blocked) {
          reason = "blocked-exit";
          vehicleId = blocked.by;
        }
      }
    }

    if (!foundJunction && (c.conflicts.length || control.kind !== "none")) {
      foundJunction = true;
      Object.assign(junction, {
        distance: Math.max(front, 0), control: control.kind, signal, signalRemaining: remaining, turn: c.turn,
        entersRoundabout: !edge.roundaboutId && !!c.to.edge.roundaboutId,
        conflictTime: conflicts.time, conflictOccupied: conflicts.occupied,
      } satisfies Observation["junction"]);
    }
    if (reason) {
      // Si no quepo entre las dos líneas, espero en la primera para no tapar el cruce anterior.
      const between: number = previousLine === null ? Infinity : front - previousLine;
      const line: number = previousLine !== null && between < model.length + 4 ? previousLine : front;
      hold = { distance: Math.max(line, 0), reason, vehicleId };
      break;
    }
    if (!relevant) break;
    if (c.conflicts.some((x) => !x.merge)) previousLine = front;
  }

  for (const extra of [insideJunction(v, approaches), imminentContact(v, close, leader?.id)]) {
    if (extra && (!hold || extra.distance < hold.distance)) hold = extra;
  }

  if (vulnerable) hold = vulnerable.hold(v, hold, leader);

  const { shift, distance: shiftDistance } = v.routeShift();
  if (ahead.deadEnd) {
    const last = ahead.items[ahead.items.length - 1];
    const end = last.end - ahead.s - half - 1;
    // Se espera el hueco con sitio por delante para poder girar hacia él, no sobre la línea.
    const room = last.end - last.start > 2 * MERGE_ROOM ? MERGE_ROOM : 0;
    const stop = end > room ? end - room : Math.max(end, 0);
    if (!hold || stop < hold.distance) hold = { distance: stop, reason: "lane-end" };
  }

  const lane = v.lane ?? v.connector!.to;
  const limit = (v.lane ?? v.connector!.to).edge.speedLimit;
  const ring = lane.edge.roundaboutId ?? v.connector?.from.edge.roundaboutId;
  const own = ahead.line.at(ahead.s);

  return {
    time, speed, accel: body.accel, speedLimit: limit,
    recommendedSpeed: recommendedSpeed(v, friction, speedFactor),
    laneIndex: lane.index, laneCount: lane.edge.lanes.length,
    lateralOffset: v.d, headingError: v.headingError,
    curvature: ahead.line.curvature(Math.min(ahead.s + 10, ahead.line.length), 6),
    leader: letIn(v, close, leader), left: sideLane(v, 1, close), right: sideLane(v, -1, close),
    junction, hold,
    routeShift: shift, routeShiftDistance: shiftDistance,
    inRoundabout: !!ring,
    roundabout: roundaboutView(v, vehicles, net),
    nearby: nearby(v, close, own.heading),
    roadOffset: (lane.edge.lanes.length - 1 - lane.index) * lane.width - v.d,
  };
}

/** Máxima velocidad actual que permite llegar cómodo a cada curva y a cada límite. */
function recommendedSpeed(v: SimVehicle, friction: number, factor: number): number {
  const { line, items, s } = v.ahead;
  const brake = v.model.comfortBrake * 0.8;
  const lateral = Math.min(LATERAL_COMFORT, friction * 4.5) * (v.model.length > 7 ? 0.65 : 1);
  const reach = Math.min(line.length, s + (v.speed * v.speed) / (2 * brake) + 12);
  let best = Infinity;
  for (const item of items) {
    if (item.start > reach) break;
    const from = Math.max(0, item.start - s);
    const edge = item.lane?.edge ?? item.connector!.to.edge;
    const limit = edge.speedLimit * v.speedFactor * factor;
    if (item.lane || from === 0) best = Math.min(best, Math.sqrt(limit * limit + 2 * brake * from));
  }
  for (let q = s; q <= reach; q += 2.5) {
    const c = curveSpeed(line.curvature(q), lateral);
    best = Math.min(best, Math.sqrt(c * c + 2 * brake * Math.max(0, q - s - 1)));
  }
  return Math.max(best, 1.5);
}

function nearby(v: SimVehicle, vehicles: SimVehicle[], heading: number): Observation["nearby"] {
  const [c, s] = [Math.cos(heading), Math.sin(heading)];
  const own = v.speed;
  return vehicles
    .filter((u) => u !== v && dist(u.body, v.body) < SENSOR_RANGE)
    .map((u) => {
      const [dx, dy] = [u.body.x - v.body.x, u.body.y - v.body.y];
      const relative = u.body.heading - heading;
      return {
        x: dx * c + dy * s, y: dx * s - dy * c,
        vx: u.speed * Math.cos(relative) - own, vy: -u.speed * Math.sin(relative),
      };
    })
    .sort((a, b) => Math.abs(a.x) - Math.abs(b.x))
    .slice(0, 12);
}

/** Sectores de la glorieta vistos desde el acceso: por la izquierda llega quien tiene prioridad. */
function roundaboutView(v: SimVehicle, vehicles: SimVehicle[], net: RoadNetwork): Observation["roundabout"] {
  const view = { left: false, center: false, right: false, innerLane: false, outerLane: false };
  const entry = v.ahead.items.find((i) => i.connector?.to.edge.roundaboutId)?.connector;
  const ring = entry && net.roundabouts.get(entry.to.edge.roundaboutId!);
  if (!ring) return view;
  const mine = Math.atan2(entry.from.path.at(entry.from.path.length).y - ring.center.y,
    entry.from.path.at(entry.from.path.length).x - ring.center.x);
  for (const u of vehicles) {
    if (u === v || u.lane?.edge.roundaboutId !== ring.id) continue;
    let angle = mine - Math.atan2(u.body.y - ring.center.y, u.body.x - ring.center.x);
    angle = ((angle % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    // Se circula en sentido antihorario: quien está hasta 120° "antes" de mí me va a cortar.
    if (angle < (2 * Math.PI) / 3) view.left = true;
    else if (angle < (4 * Math.PI) / 3) view.center = true;
    else view.right = true;
    if (u.lane.index === 0) view.outerLane = true;
    else view.innerLane = true;
  }
  return view;
}
