import { connectPoses, cornerOf, Polyline, turnaround } from "../geometry/polyline";
import { Projection } from "../geometry/projection";
import { clamp, dist, wrapAngle, type LngLat, type Vec } from "../geometry/vector";
import { bboxCenter, type OsmExtract } from "./osm";
import { addVulnerablePaths, isSignalled, isCrossingNode } from "./crossings";
import { buildSignals } from "./signals";
import { buildSigns } from "./signs";
import { allowsBicycles, isOneway, isRoundabout, laneCounts, parseTurnLanes, roadRank, speedLimit } from "./tags";
import type {
  ApproachControl, Connector, ControlKind, Edge, Junction, Lane, NetworkOverrides, RoadNetwork, Roundabout, Turn,
} from "./types";

const LANE_WIDTH = 3.3;
/** Una señal a menos de esta distancia del cruce regula ese cruce, no la mitad de la calle. */
const CONTROL_REACH = 40;
/** Retranqueo de la línea de detención: deja sitio al paso de peatones y al radio de giro. */
const CORNER = 4;
/** Del centro de un paso de peatones a la línea de detención, m. */
const CROSSWALK = 3;
/** Un paso a esta distancia o menos de la línea se cruza con el mismo semáforo. */
const CROSSWALK_REACH = 10;
const TURN_RADIUS = 7;
const OSM_CONTROL: Record<string, ControlKind> = { traffic_signals: "signal", stop: "stop", give_way: "yield" };

interface Draft {
  edge: Edge;
  /** Nudos originales de OSM; `edge.from/to` pasan a ser el cruce que los agrupa. */
  osmFrom: string;
  osmTo: string;
  center: Polyline;
  halfWidth: number;
  /** Pasos de peatones, como distancia sobre `center`. */
  crossings: number[];
}

/** Los nudos unidos por un tramo más corto que esto forman un único cruce. */
const JOIN_DISTANCE = 20;
/** ...siempre que el conjunto no pase de este tamaño. */
const JOIN_EXTENT = 34;

/** Convierte un extracto de OSM en una red de carriles transitable. */
export function buildNetwork(osm: OsmExtract, overrides: NetworkOverrides = {}): RoadNetwork {
  const projection = new Projection(bboxCenter(osm.bbox));
  const nodes = new Map(osm.nodes.map((n) => [n.id, { ...n, p: projection.toLocal([n.lon, n.lat]) }]));
  const ways = osm.ways
    .map((w) => ({ ...w, nodes: w.nodes.filter((id) => nodes.has(id)) }))
    .filter((w) => w.nodes.length > 1);

  const splits = findSplitNodes(ways);
  const controls = placeControls(ways, nodes, splits);

  const all: Draft[] = [];
  for (const way of ways) {
    const direction = isOneway(way.tags);
    const ids = direction === -1 ? [...way.nodes].reverse() : way.nodes;
    const counts = laneCounts(way.tags, direction !== 0);
    let start = 0;
    for (let i = 1; i < ids.length; i++) {
      if (!splits.has(ids[i]) && i < ids.length - 1) continue;
      const part = ids.slice(start, i + 1);
      start = i;
      const line = new Polyline(part.map((id) => nodes.get(id)!.p));
      if (line.length < 0.5) continue;
      const half = ((counts.forward + counts.backward) * LANE_WIDTH) / 2;
      const make = (nodeIds: number[], center: Polyline, dir: "forward" | "backward") => {
        const n = counts[dir];
        const [from, to] = [String(nodeIds[0]), String(nodeIds[nodeIds.length - 1])];
        const id = `${way.id}:${from}>${to}`;
        const turnRaw = way.tags[`turn:lanes:${dir}`] ?? (direction !== 0 ? way.tags["turn:lanes"] : undefined);
        const edge: Edge = {
          id, wayId: way.id, from, to,
          name: way.tags.name ?? way.tags.ref ?? "Vía sin nombre",
          highway: way.tags.highway,
          rank: roadRank(way.tags.highway),
          speedLimit: speedLimit(way.tags, dir, n),
          lanes: [], length: 0, internal: false,
          roundaboutId: isRoundabout(way.tags) ? "pending" : undefined,
          control: controls.get(id) ?? { kind: "none", source: "inferred" },
          headingIn: 0, headingOut: 0,
          turnLanes: parseTurnLanes(turnRaw, n),
          bicycles: allowsBicycles(way.tags, dir),
        };
        all.push({ edge, osmFrom: from, osmTo: to, center, halfWidth: half,
          crossings: nodeIds.filter((k) => isCrossingNode(nodes.get(k)!.tags)).map((k) => center.project(nodes.get(k)!.p).s) });
        for (let k = 0; k < n; k++) {
          edge.lanes.push({
            id: `${id}#${k}`, edge, index: k, width: LANE_WIDTH, path: center, outgoing: [], incoming: [], crossings: [],
          });
        }
      };
      make(part, line, "forward");
      if (direction === 0) make([...part].reverse(), line.reverse(), "backward");
    }
  }

  const isBanned = turnRestrictions(osm);
  const { drafts, members, allowed } = joinJunctions(all, isBanned);

  const junctions = new Map<string, Junction>();
  const junctionAt = (id: string): Junction => {
    let j = junctions.get(id);
    if (!j) {
      const ps = (members.get(id) ?? [id]).map((n) => nodes.get(Number(n))!.p);
      const position = {
        x: ps.reduce((sum, p) => sum + p.x, 0) / ps.length,
        y: ps.reduce((sum, p) => sum + p.y, 0) / ps.length,
      };
      j = { id, position, incoming: [], outgoing: [], connectors: [] };
      junctions.set(id, j);
    }
    return j;
  };
  for (const { edge } of drafts) {
    junctionAt(edge.from).outgoing.push(edge);
    junctionAt(edge.to).incoming.push(edge);
  }

  layLanes(drafts, junctions);
  const shifts = separateCarriageways(drafts);
  const edges = new Map(drafts.map((d) => [d.edge.id, d.edge]));
  const roundabouts = findRoundabouts(drafts, junctions);

  // Con las trayectorias trazadas se ve qué líneas de detención estorban. Al moverlas
  // cambian los giros, así que se repite hasta que ninguna moleste.
  for (const j of junctions.values()) connectLanes(j, allowed);
  for (let pass = 0; pass < 4 && relieveOverlaps(junctions); pass++) {
    for (const j of junctions.values()) {
      for (const e of j.incoming) for (const l of e.lanes) l.outgoing = [];
      for (const e of j.outgoing) for (const l of e.lanes) l.incoming = [];
      j.connectors = [];
      connectLanes(j, allowed);
    }
  }
  for (const j of junctions.values()) {
    findConflicts(j);
    dropCrossing(j);
    inferPriorities(j);
  }
  for (const [id, kind] of Object.entries(overrides.controls ?? {})) {
    const edge = edges.get(id);
    if (edge) edge.control = { kind, source: "user" };
  }
  const controllers = buildSignals(edges, junctions, overrides.timings ?? {});

  const [s, w, n, e] = osm.bbox;
  const network: RoadNetwork = {
    projection,
    bounds: [[w, s] as LngLat, [e, n] as LngLat],
    edges,
    lanes: [...edges.values()].flatMap((edge) => edge.lanes),
    junctions, roundabouts, controllers, vulnerable: [], signs: [], surveyedSigns: !!osm.signs,
  };
  addVulnerablePaths(network, osm, nodes, ways, (way) => {
    const { forward, backward } = laneCounts(way.tags, isOneway(way.tags) !== 0);
    return ((forward + backward) * LANE_WIDTH) / 2;
  }, shifts, members);
  network.signs = buildSigns(network, osm);
  return network;
}

type Way = OsmExtract["ways"][number];
type NodeMap = Map<number, OsmExtract["nodes"][number] & { p: Vec }>;

function findSplitNodes(ways: Way[]): Set<number> {
  const uses = new Map<number, number>();
  const splits = new Set<number>();
  for (const w of ways) {
    w.nodes.forEach((id) => uses.set(id, (uses.get(id) ?? 0) + 1));
    splits.add(w.nodes[0]).add(w.nodes[w.nodes.length - 1]);
  }
  for (const [id, n] of uses) if (n > 1) splits.add(id);
  return splits;
}

/**
 * Asigna cada semáforo, stop o ceda de OSM al final del tramo que regula. En OSM
 * pueden estar en el propio cruce o unos metros antes, con o sin sentido indicado.
 * Los que están lejos de un cruce (pasos de peatones) dividen la calle en ese punto.
 */
function placeControls(ways: Way[], nodes: NodeMap, splits: Set<number>): Map<string, ApproachControl> {
  const degree = new Map<number, number>();
  for (const w of ways) {
    w.nodes.forEach((id, i) => {
      const ends = i === 0 || i === w.nodes.length - 1 ? 1 : 2;
      degree.set(id, (degree.get(id) ?? 0) + ends);
    });
  }
  const isCrossing = (id: number) => (degree.get(id) ?? 0) > 2;
  const pending: { way: Way; at: number; step: 1 | -1; kind: ControlKind; walk?: boolean }[] = [];

  for (const way of ways) {
    const oneway = isOneway(way.tags);
    way.nodes.forEach((id, i) => {
      const tags = nodes.get(id)!.tags;
      // Un paso de peatones con semáforo también detiene a los coches, aunque OSM no lo repita.
      const walk = tags?.highway === "crossing" && isSignalled(tags);
      const kind = walk ? "signal" : OSM_CONTROL[tags?.highway ?? ""];
      if (!kind) return;
      const reach = (step: 1 | -1): { d: number; junction: boolean } => {
        let d = 0;
        for (let k = i; ; k += step) {
          if (k !== i && isCrossing(way.nodes[k])) return { d, junction: true };
          if (k + step < 0 || k + step >= way.nodes.length) return { d, junction: false };
          d += dist(nodes.get(way.nodes[k])!.p, nodes.get(way.nodes[k + step])!.p);
        }
      };
      const allowed = ([1, -1] as const).filter((s) => oneway === 0 || s === oneway);
      if (isCrossing(id)) {
        if (walk) return;
        // Sobre el cruce: afecta a todos los tramos que llegan a él.
        for (const step of allowed) {
          const prev = i - step;
          if (prev < 0 || prev >= way.nodes.length) continue;
          pending.push({ way, at: i, step, kind });
        }
        return;
      }
      const explicit = tags!["traffic_signals:direction"] ?? tags!.direction;
      let steps: (1 | -1)[] = [...allowed];
      if (explicit === "forward") steps = [1];
      else if (explicit === "backward") steps = [-1];
      else if (allowed.length === 2) {
        const [f, b] = [reach(1), reach(-1)];
        const near = Math.min(f.d, b.d);
        if (kind !== "signal" || near < CONTROL_REACH) steps = [f.d <= b.d ? 1 : -1];
      }
      for (const step of steps) {
        if (oneway !== 0 && step !== oneway) continue;
        const ahead = reach(step);
        // Solo cuenta el que está a la entrada de un cruce: a la salida lo regula ese mismo cruce.
        if (walk && !(ahead.junction && ahead.d <= CONTROL_REACH)) continue;
        if (ahead.d > CONTROL_REACH) {
          splits.add(id);
          pending.push({ way, at: i, step, kind });
        } else {
          let k = i;
          while (k + step >= 0 && k + step < way.nodes.length && (k === i || !isCrossing(way.nodes[k]))) k += step;
          pending.push({ way, at: k, step, kind, walk });
        }
      }
    });
  }
  // Una señal propia del acceso manda sobre lo que se deduce del paso de peatones.
  pending.sort((a, b) => Number(!!b.walk) - Number(!!a.walk));

  const result = new Map<string, ApproachControl>();
  for (const { way, at, step, kind } of pending) {
    let k = at - step;
    while (k - step >= 0 && k - step < way.nodes.length && !splits.has(way.nodes[k])) k -= step;
    if (k < 0 || k >= way.nodes.length) continue;
    result.set(`${way.id}:${way.nodes[k]}>${way.nodes[at]}`, { kind, source: "osm" });
  }
  return result;
}

/** Recorta cada tramo antes del cruce y coloca sus carriles en paralelo. */
function layLanes(drafts: Draft[], junctions: Map<string, Junction>) {
  const arms = new Map<string, { heading: number; half: number; other: string }[]>();
  for (const { edge, center, halfWidth } of drafts) {
    const start = center.at(Math.min(4, center.length / 2)).heading;
    const list = arms.get(edge.from) ?? [];
    list.push({ heading: start, half: halfWidth, other: edge.to });
    arms.set(edge.from, list);
    const end = center.at(Math.max(center.length - 4, center.length / 2)).heading;
    const listTo = arms.get(edge.to) ?? [];
    listTo.push({ heading: wrapAngle(end + Math.PI), half: halfWidth, other: edge.from });
    arms.set(edge.to, listTo);
  }
  const trimAt = (node: string, heading: number, half: number, length: number) => {
    const j = junctions.get(node)!;
    const neighbours = new Set([...j.incoming.map((e) => e.from), ...j.outgoing.map((e) => e.to)]);
    let trim = 1;
    for (const arm of arms.get(node)!) {
      const angle = Math.abs(wrapAngle(arm.heading - heading));
      if (angle < 0.05) continue; // Es el propio tramo en sentido contrario.
      if (neighbours.size < 3 || angle > 2.5) {
        trim = Math.max(trim, (Math.PI - angle) * 5);
      } else {
        // En los ramales casi paralelos las calzadas se solapan mucho antes del nudo.
        const sin = Math.max(0.12, Math.sin(angle));
        trim = Math.max(trim, (arm.half + half * Math.max(0, Math.cos(angle))) / sin + CORNER);
      }
    }
    return Math.min(trim, 38, length * 0.42);
  };

  for (const { edge, center, halfWidth, crossings } of drafts) {
    let from = trimAt(edge.from, center.at(Math.min(4, center.length / 2)).heading, halfWidth, center.length);
    const endHeading = wrapAngle(center.at(Math.max(center.length - 4, center.length / 2)).heading + Math.PI);
    let to = trimAt(edge.to, endHeading, halfWidth, center.length);
    // La línea de detención va antes del paso de peatones, y la salida del cruce, después.
    for (const c of crossings) {
      const left = center.length - c;
      if (left < to + CROSSWALK_REACH && left + CROSSWALK < center.length * 0.42) to = Math.max(to, left + CROSSWALK);
      if (c < from + 2 && c + CROSSWALK < center.length * 0.42) from = Math.max(from, c + CROSSWALK);
    }
    const base = center.smooth().slice(from, center.length - to);
    for (const lane of edge.lanes) {
      // La calzada va centrada en la línea de OSM; el carril 0 es el del borde derecho.
      const right = halfWidth - LANE_WIDTH * (lane.index + 0.5);
      lane.path = base.offset(-right);
    }
    edge.length = edge.lanes[0].path.length;
    edge.headingIn = edge.lanes[0].path.at(0).heading;
    edge.headingOut = edge.lanes[0].path.at(edge.length).heading;
  }
}

const OPPOSITE_GAP = 3.1;
const MAX_SHIFT = 3.6;

/**
 * OSM dibuja a veces los dos sentidos de una avenida más juntos que el ancho de
 * sus carriles. Cada calzada se aparta a su derecha lo justo para no pisarse.
 */
function separateCarriageways(drafts: Draft[]): Map<number, number> {
  const oneway = drafts.map((d) => d.edge).filter((e) => e.name && !e.roundaboutId
    && !drafts.some((d) => d.edge.wayId === e.wayId && d.edge.from === e.to && d.edge.to === e.from));
  const shift = new Map<number, number>();
  for (const e of oneway) {
    const mine = e.lanes[e.lanes.length - 1].path;
    for (const other of oneway) {
      if (other === e || other.name !== e.name || other.wayId === e.wayId) continue;
      const theirs = other.lanes[other.lanes.length - 1].path;
      for (let s = 0; s <= mine.length; s += 2) {
        const p = mine.at(s);
        const q = theirs.project(p);
        if (q.distance > 8 || q.s < 0.5 || q.s > theirs.length - 0.5 || Math.cos(theirs.at(q.s).heading - p.heading) > -0.9) continue;
        // Cada uno debe ver al otro a su izquierda.
        const missing = (OPPOSITE_GAP - q.d) / 2;
        if (missing > 0.1) shift.set(e.wayId, Math.min(MAX_SHIFT, Math.max(shift.get(e.wayId) ?? 0, missing)));
      }
    }
  }
  for (const e of oneway) {
    const d = shift.get(e.wayId);
    if (!d) continue;
    for (const lane of e.lanes) lane.path = lane.path.offset(-d);
    e.length = e.lanes[0].path.length;
    e.headingIn = e.lanes[0].path.at(0).heading;
    e.headingOut = e.lanes[0].path.at(e.length).heading;
  }
  return shift;
}

function findRoundabouts(drafts: Draft[], junctions: Map<string, Junction>): Map<string, Roundabout> {
  const result = new Map<string, Roundabout>();
  for (const { edge } of drafts) {
    if (edge.roundaboutId !== "pending") continue;
    const id = `rb-${edge.from}`;
    const points: Vec[] = [];
    const queue = [edge];
    edge.roundaboutId = id;
    while (queue.length) {
      const e = queue.pop()!;
      points.push(e.lanes[0].path.at(e.length / 2), junctions.get(e.to)!.position);
      for (const next of junctions.get(e.to)!.outgoing) {
        if (next.roundaboutId === "pending") {
          next.roundaboutId = id;
          queue.push(next);
        }
      }
    }
    const xs = points.map((p) => p.x);
    const ys = points.map((p) => p.y);
    const center = {
      x: (Math.min(...xs) + Math.max(...xs)) / 2,
      y: (Math.min(...ys) + Math.max(...ys)) / 2,
    };
    const radius = points.reduce((sum, p) => sum + dist(p, center), 0) / points.length;
    result.set(id, { id, center, radius });
  }
  return result;
}

function turnRestrictions(osm: OsmExtract) {
  const no = new Set<string>();
  const only = new Map<string, number>();
  for (const r of osm.restrictions) {
    if (r.kind.startsWith("no_")) no.add(`${r.from}|${r.via}|${r.to}`);
    else if (r.kind.startsWith("only_")) only.set(`${r.from}|${r.via}`, r.to);
  }
  return (from: number, via: string, to: number) => {
    const must = only.get(`${from}|${via}`);
    if (must !== undefined && must !== to) return true;
    return no.has(`${from}|${via}|${to}`);
  };
}

function classifyTurn(from: Edge, to: Edge): Turn {
  if (to.to === from.from && to.wayId === from.wayId) return "uturn";
  const angle = wrapAngle(to.headingIn - from.headingOut);
  if (Math.abs(angle) < 0.6) return "straight";
  if (Math.abs(angle) > 2.8) return "uturn";
  return angle > 0 ? "left" : "right";
}

/**
 * Agrupa nudos muy próximos. Dentro del grupo solo se permiten los movimientos
 * que ya eran posibles recorriendo los tramos internos en su sentido.
 */
function joinJunctions(all: Draft[], isBanned: (fromWay: number, via: string, toWay: number) => boolean) {
  const parent = new Map<string, string>();
  const root = (id: string): string => {
    let r = id;
    while (parent.has(r)) r = parent.get(r)!;
    return r;
  };
  const degree = new Map<string, Set<string>>();
  for (const d of all) {
    for (const [a, b] of [[d.osmFrom, d.osmTo], [d.osmTo, d.osmFrom]]) {
      if (!degree.has(a)) degree.set(a, new Set());
      degree.get(a)!.add(b);
    }
  }
  const joinable = (d: Draft) =>
    d.center.length < JOIN_DISTANCE && !d.edge.roundaboutId &&
    degree.get(d.osmFrom)!.size > 1 && degree.get(d.osmTo)!.size > 1;
  const ringNodes = new Set(all.filter((d) => d.edge.roundaboutId).flatMap((d) => [d.osmFrom, d.osmTo]));
  const places = new Map<string, Vec[]>();
  for (const d of all) {
    places.set(d.osmFrom, [d.center.points[0]]);
    places.set(d.osmTo, [d.center.points[d.center.points.length - 1]]);
  }
  for (const d of all.filter(joinable).sort((x, y) => x.center.length - y.center.length)) {
    if (ringNodes.has(d.osmFrom) || ringNodes.has(d.osmTo)) continue;
    const [a, b] = [root(d.osmFrom), root(d.osmTo)];
    if (a === b) continue;
    const together = [...places.get(a)!, ...places.get(b)!];
    if (together.some((p) => together.some((q) => dist(p, q) > JOIN_EXTENT))) continue;
    parent.set(b, a);
    places.set(a, together);
  }

  const members = new Map<string, string[]>();
  for (const id of degree.keys()) {
    const r = root(id);
    members.set(r, [...(members.get(r) ?? []), id]);
  }
  const isInner = (d: Draft) => d.center.length < JOIN_EXTENT * 1.2 && root(d.osmFrom) === root(d.osmTo);
  const inner = all.filter(isInner);
  const drafts = all.filter((d) => !isInner(d));
  const innerFrom = new Map<string, Draft[]>();
  for (const d of inner) innerFrom.set(d.osmFrom, [...(innerFrom.get(d.osmFrom) ?? []), d]);
  const byEdge = new Map(drafts.map((d) => [d.edge, d]));

  for (const d of drafts) {
    // Un semáforo situado en un tramo interno pasa a regular el acceso.
    if (d.edge.control.kind === "none") {
      const signal = innerFrom.get(d.osmTo)?.find((i) => i.edge.control.kind !== "none");
      if (signal) d.edge.control = signal.edge.control;
    }
    d.edge.from = root(d.osmFrom);
    d.edge.to = root(d.osmTo);
  }

  const allowed = (from: Edge, to: Edge): boolean => {
    const [a, b] = [byEdge.get(from)!, byEdge.get(to)!];
    const queue: { node: string; way: number; seen: string[] }[] = [{ node: a.osmTo, way: from.wayId, seen: [a.osmTo] }];
    while (queue.length) {
      const { node, way, seen } = queue.shift()!;
      if (node === b.osmFrom && !isBanned(way, node, to.wayId)) return true;
      for (const i of innerFrom.get(node) ?? []) {
        if (seen.includes(i.osmTo) || isBanned(way, node, i.edge.wayId)) continue;
        queue.push({ node: i.osmTo, way: i.edge.wayId, seen: [...seen, i.osmTo] });
      }
    }
    return false;
  };
  return { drafts, members, allowed };
}

/** Retrasa los extremos de carril que quedan dentro de la trayectoria de otros. */
function relieveOverlaps(junctions: Map<string, Junction>): boolean {
  const cuts = new Map<Edge, { start: number; end: number }>();
  const clearance = 2.9;
  for (const j of junctions.values()) {
    if (j.incoming.length + j.outgoing.length < 3) continue;
    const samples = j.connectors.map((c) => ({
      c, pts: Array.from({ length: Math.ceil(c.path.length) + 1 }, (_, i) => c.path.at(Math.min(i, c.path.length))),
    }));
    const intrusion = (e: Edge, atEnd: boolean) => {
      let needed = 0;
      const reach = Math.min(30, e.length * 0.5);
      const foreign = samples.filter(({ c }) => (atEnd ? c.from.edge !== e && c.to.edge !== e : c.to.edge !== e && c.from.edge !== e));
      for (const lane of e.lanes) {
        for (let k = 0; k <= reach; k += 1.5) {
          const p = lane.path.at(atEnd ? lane.path.length - k : k);
          if (foreign.some(({ pts }) => pts.some((q) => dist(p, q) < clearance))) needed = Math.max(needed, k + 1.5);
        }
      }
      return needed;
    };
    for (const e of j.incoming) {
      const cut = intrusion(e, true);
      if (cut) cuts.set(e, { start: cuts.get(e)?.start ?? 0, end: cut });
    }
    for (const e of j.outgoing) {
      const cut = intrusion(e, false);
      if (cut) cuts.set(e, { start: cut, end: cuts.get(e)?.end ?? 0 });
    }
  }
  // Cada giro necesita sitio a ambos lados de la esquina para trazar su radio.
  for (const j of junctions.values()) {
    for (const c of j.connectors) {
      if (c.turn === "uturn") continue;
      const [a, b] = [c.from.path.at(c.from.path.length), c.to.path.at(0)];
      const corner = cornerOf(a, b);
      if (!corner) continue;
      const needed = Math.min(12, TURN_RADIUS * Math.tan(Math.min(2.4, Math.abs(wrapAngle(b.heading - a.heading))) / 2));
      const [from, to] = [c.from.edge, c.to.edge];
      const [cf, ct] = [cuts.get(from) ?? { start: 0, end: 0 }, cuts.get(to) ?? { start: 0, end: 0 }];
      cuts.set(from, { ...cf, end: Math.max(cf.end, Math.min(needed - corner.ahead, from.length * 0.4)) });
      const start = from === to ? cf : ct;
      cuts.set(to, { ...start, start: Math.max(start.start, Math.min(needed - corner.behind, to.length * 0.4)) });
    }
  }
  let moved = false;
  for (const [e, cut] of cuts) {
    if (cut.start + cut.end < 0.5) continue;
    const factor = Math.min(1, (e.length - 4) / (cut.start + cut.end));
    if (factor <= 0) continue;
    moved = true;
    for (const lane of e.lanes) lane.path = lane.path.slice(cut.start * factor, lane.path.length - cut.end * factor);
    e.length = e.lanes[0].path.length;
    e.headingIn = e.lanes[0].path.at(0).heading;
    e.headingOut = e.lanes[0].path.at(e.length).heading;
  }
  return moved;
}

/** Dos salidas que se separan menos que esto son una bifurcación, no un giro. */
const FORK_ANGLE = 0.35;

function connectLanes(j: Junction, allowed: (from: Edge, to: Edge) => boolean) {
  for (const from of j.incoming) {
    const exits = j.outgoing
      .map((to) => ({ to, turn: classifyTurn(from, to), angle: wrapAngle(to.headingIn - from.headingOut) }))
      .filter(({ to, turn }) => turn !== "uturn" && allowed(from, to));
    // Un giro muy cerrado en un nudo diminuto no lo puede trazar ningún coche.
    const feasible = exits.filter(({ to, angle }) => Math.abs(angle) < 1.9
      || dist(from.lanes[0].path.at(from.length), to.lanes[0].path.at(0)) > 3 * (Math.abs(angle) - 1));
    if (feasible.length) exits.splice(0, exits.length, ...feasible);
    if (exits.length === 0) {
      // Fondo de saco: solo aquí se permite dar la vuelta.
      const back = j.outgoing.find((to) => to.to === from.from && j.outgoing.length === 1);
      if (back) exits.push({ to: back, turn: "uturn", angle: Math.PI });
    }
    if (exits.length === 0) continue;
    // El más cercano a la recta hace de "recto" aunque la calle se curve.
    const straight = exits.reduce((a, b) => (Math.abs(b.angle) < Math.abs(a.angle) ? b : a));
    const used = new Set<number>();
    // En una bifurcación, a la rama con más carriles se llega desde todos, no solo desde el de su lado.
    const mainFork = (exit: (typeof exits)[number]) =>
      Math.abs(exit.angle - straight.angle) <= FORK_ANGLE && exit.to.lanes.length > straight.to.lanes.length && !from.roundaboutId;

    for (const exit of exits) {
      const n = from.lanes.length;
      const m = exit.to.lanes.length;
      const pairs: [number, number, boolean][] = [];
      const inRing = !!from.roundaboutId;
      if (inRing && !exit.to.roundaboutId) {
        // De una glorieta se sale siempre desde el carril exterior.
        pairs.push([0, 0, false]);
      } else if (exits.length === 1 || exit === straight || (inRing && exit.to.roundaboutId)) {
        let through = lanesFor(from, exit.turn, exits.length > 1);
        // La rama pequeña de una bifurcación se toma solo desde su lado.
        const main = from.turnLanes ? undefined : exits.find(mainFork);
        if (main) through = onRight(main, exit) ? through.slice(-m) : through.slice(0, m);
        // Si no caben todos, sobran los carriles más alejados del lado al que se gira.
        const spare = exit.turn === "left" ? Math.max(0, through.length - m) : 0;
        through.forEach((lane, k) => pairs.push([lane, clamp(k - spare, 0, m - 1), k < spare || k - spare > m - 1]));
        const last = through[through.length - 1];
        for (let k = through.length; k < m; k++) if (last !== undefined) pairs.push([last, k, false]);
      } else if (onRight(exit, straight)) {
        const lanes = from.turnLanes ? lanesFor(from, "right", true) : mainFork(exit) ? from.lanes.map((l) => l.index) : [0];
        lanes.forEach((lane, k) => k < m && pairs.push([lane, k, false]));
        if (exit.to.roundaboutId && lanes.length === 1 && m > 1) pairs.push([lanes[0], 1, false]);
      } else {
        const lanes = (from.turnLanes ? lanesFor(from, "left", true) : mainFork(exit) ? from.lanes.map((l) => l.index) : [n - 1]).reverse();
        lanes.forEach((lane, k) => m - 1 - k >= 0 && pairs.push([lane, m - 1 - k, false]));
      }
      for (const [a, b, drop] of pairs) {
        used.add(a);
        addConnector(j, from.lanes[a], exit.to.lanes[b], exit.turn, drop);
      }
    }
    // Ningún carril puede quedarse sin salida por un etiquetado incompleto.
    from.lanes.forEach((lane, i) => {
      if (used.has(i) || from.roundaboutId) return;
      const target = straight.to.lanes[Math.min(i, straight.to.lanes.length - 1)];
      addConnector(j, lane, target, straight.turn, true);
    });
  }
}

/** De dos calles que salen casi paralelas, la de la derecha se toma desde el carril derecho. */
function onRight(exit: { to: Edge; angle: number }, straight: { to: Edge; angle: number }): boolean {
  if (Math.abs(exit.angle - straight.angle) > FORK_ANGLE) return exit.angle < 0;
  const [a, b] = [straight.to.lanes[0].path.at(0), exit.to.lanes[0].path.at(0)];
  return Math.cos(a.heading) * (b.y - a.y) - Math.sin(a.heading) * (b.x - a.x) < 0;
}

/**
 * Un carril no puede girar por delante de su vecino que sigue recto. Se quita la
 * conexión que sobra si el carril tiene otra salida y a la calle se llega desde otro.
 */
function dropCrossing(j: Junction) {
  for (const c of [...j.connectors].sort((a, b) => Number(a.turn === "straight") - Number(b.turn === "straight"))) {
    if (!c.conflicts.some((x) => !x.merge && x.other.from.edge === c.from.edge)) continue;
    const others = j.connectors.filter((x) => x !== c && x.from.edge === c.from.edge);
    if (c.from.outgoing.length < 2 || !others.some((x) => x.to.edge === c.to.edge)) continue;
    c.from.outgoing = c.from.outgoing.filter((x) => x !== c);
    c.to.incoming = c.to.incoming.filter((x) => x !== c);
    j.connectors = j.connectors.filter((x) => x !== c);
    for (const x of j.connectors) x.conflicts = x.conflicts.filter((k) => k.other !== c);
  }
}

function lanesFor(from: Edge, turn: Turn, filter: boolean): number[] {
  const all = from.lanes.map((l) => l.index);
  if (!filter || !from.turnLanes) return all;
  const marked = all.filter((i) => from.turnLanes![i].includes(turn));
  // Un carril sin flecha sirve para seguir recto; para girar solo vale si es el de ese lado y ningún otro lo indica.
  if (turn === "straight") {
    const through = all.filter((i) => marked.includes(i) || from.turnLanes![i].length === 0);
    return through.length ? through : all;
  }
  // Si el carril exterior no lleva flecha suele ser de bus. Aquí circulan todos por él, así que el giro
  // se hace desde el borde: si no, se cruzaría por delante de quien sigue recto.
  const count = Math.max(1, marked.length);
  return turn === "left" ? all.slice(-count) : all.slice(0, count);
}

function addConnector(j: Junction, from: Lane, to: Lane, turn: Turn, laneDrop: boolean) {
  const id = `${from.id}>>${to.id}`;
  if (from.outgoing.some((c) => c.id === id)) return;
  const [a, b] = [from.path.at(from.path.length), to.path.at(0)];
  const path = turn === "uturn" ? turnaround(a, b) : connectPoses(a, b);
  const connector: Connector = { id, nodeId: j.id, from, to, turn, path, laneDrop, conflicts: [], crossings: [] };
  from.outgoing.push(connector);
  to.incoming.push(connector);
  j.connectors.push(connector);
}

const CONFLICT_DISTANCE = 2.8;

function findConflicts(j: Junction) {
  const samples = j.connectors.map((c) => {
    const n = Math.max(2, Math.ceil(c.path.length));
    return Array.from({ length: n + 1 }, (_, i) => {
      const s = (c.path.length * i) / n;
      return { s, ...c.path.at(s) };
    });
  });
  for (let a = 0; a < j.connectors.length; a++) {
    for (let b = a + 1; b < j.connectors.length; b++) {
      const [ca, cb] = [j.connectors[a], j.connectors[b]];
      if (ca.from === cb.from) continue;
      const merge = ca.to === cb.to;
      // Dos carriles que siguen en paralelo no se estorban aunque estén cerca.
      if (!merge && ca.from.edge === cb.from.edge && ca.to.edge === cb.to.edge
        && Math.sign(ca.from.index - cb.from.index) === Math.sign(ca.to.index - cb.to.index)) continue;
      let [a0, a1, b0, b1] = [Infinity, -Infinity, Infinity, -Infinity];
      for (const p of samples[a]) {
        for (const q of samples[b]) {
          if (dist(p, q) > CONFLICT_DISTANCE) continue;
          a0 = Math.min(a0, p.s); a1 = Math.max(a1, p.s);
          b0 = Math.min(b0, q.s); b1 = Math.max(b1, q.s);
        }
      }
      if (a1 < a0) continue;
      ca.conflicts.push({ other: cb, start: a0, end: a1, otherStart: b0, otherEnd: b1, merge });
      cb.conflicts.push({ other: ca, start: b0, end: b1, otherStart: a0, otherEnd: a1, merge });
    }
  }
}

/** Sin señal en OSM se deduce el ceda: al entrar en glorietas y desde vías menores. */
function inferPriorities(j: Junction) {
  if (!j.connectors.some((c) => c.conflicts.some((x) => x.other.from.edge !== c.from.edge))) return;
  const top = Math.max(...j.incoming.map((e) => (e.roundaboutId ? 100 : e.rank)));
  // Una señal puesta sobre el nudo se asigna a todos los accesos: se la quitamos a la vía preferente.
  const signed = j.incoming.filter((e) => e.control.kind === "yield" || e.control.kind === "stop");
  const allSigned = signed.length === j.incoming.length && signed.some((e) => e.rank < top);
  for (const e of signed) {
    if (e.roundaboutId || (allSigned && e.rank === top)) e.control = { kind: "none", source: "osm" };
  }
  for (const e of j.incoming) {
    if (e.control.kind !== "none" || e.roundaboutId) continue;
    const hasConflict = e.lanes.some((l) => l.outgoing.some((c) => c.conflicts.some((x) => x.other.from.edge !== e)));
    if (hasConflict && e.rank < top) e.control = { kind: "yield", source: "inferred" };
  }
}

const PRIORITY: Record<ControlKind, number> = { signal: 50, none: 40, yield: 20, stop: 10 };

const priority = (e: Edge) => (e.roundaboutId ? 100 : e.internal ? 90 : PRIORITY[e.control.kind]);

/** ¿Debe `a` dejar pasar a `b` donde se cruzan sus trayectorias? */
export function mustYield(a: Connector, b: Connector): boolean {
  const [ea, eb] = [a.from.edge, b.from.edge];
  if (ea === eb) {
    if (a.laneDrop !== b.laneDrop) return a.laneDrop;
    return a.from.index > b.from.index;
  }
  const [pa, pb] = [priority(ea), priority(eb)];
  if (pa !== pb) return pa < pb;
  const relative = wrapAngle(eb.headingOut - ea.headingOut);
  if (Math.abs(relative) > 2.2) {
    // De frente: quien gira a la izquierda espera.
    if (a.turn === "left" && b.turn !== "left") return true;
    if (b.turn === "left" && a.turn !== "left") return false;
    return ea.id > eb.id;
  }
  if (ea.control.kind === "signal" && ea.control.phase !== eb.control.phase) return false;
  // Prioridad a la derecha: el que llega por mi derecha circula girado 90° a la izquierda.
  if (Math.abs(relative) > 0.4) return relative > 0;
  return ea.id > eb.id;
}

export const isRegulated = (e: Edge) => e.control.kind !== "none";

export const laneSpeed = (lane: Lane, s: number, lateralAccel: number) =>
  curveSpeed(lane.path.curvature(s), lateralAccel);

export function curveSpeed(curvature: number, lateralAccel: number): number {
  return Math.sqrt(lateralAccel / clamp(Math.abs(curvature), 1e-5, 1));
}
