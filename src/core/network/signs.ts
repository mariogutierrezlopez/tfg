import { isSignCode, type SignCode } from "../scene/signs";
import { wrapAngle, type Vec } from "../geometry/vector";
import type { OsmExtract } from "./osm";
import type { Edge, RoadNetwork } from "./types";

/** Señal vertical, además de los stops, cedas y semáforos que ya regulan los cruces. */
export interface RoadSign {
  id: string;
  code: SignCode;
  x: number;
  y: number;
  /** Hacia dónde mira la placa. */
  heading: number;
}

/** Separación del poste al borde de la calzada, m. */
const KERB = 0.7;
const isTunnel = (e: Edge) => /^t[úu]nel/i.test(e.name);
const reversed = (net: RoadNetwork, e: Edge) => {
  const [way, nodes] = e.id.split(":");
  return net.edges.has(`${way}:${nodes.split(">").reverse().join(">")}`);
};

/** Punto junto a la calzada, a `s` metros del inicio del tramo. */
function beside(e: Edge, s: number, side: "right" | "left" = "right"): Vec & { heading: number } {
  const lane = side === "right" ? e.lanes[0] : e.lanes[e.lanes.length - 1];
  const p = lane.path.at(Math.max(0, Math.min(lane.path.length, s)));
  const d = (lane.width / 2 + KERB) * (side === "right" ? -1 : 1);
  return { x: p.x - Math.sin(p.heading) * d, y: p.y + Math.cos(p.heading) * d, heading: p.heading };
}

/** ¿Queda sobre la calzada? */
function onRoad(net: RoadNetwork, p: Vec, margin = 0.2): boolean {
  const near = (path: Edge["lanes"][number]["path"], half: number) => {
    const middle = path.at(path.length / 2);
    if (Math.hypot(middle.x - p.x, middle.y - p.y) > path.length / 2 + 6) return false;
    return path.project(p).distance < half + margin;
  };
  return net.lanes.some((l) => !isTunnel(l.edge) && near(l.path, l.width / 2))
    || [...net.junctions.values()].some((j) => Math.hypot(j.position.x - p.x, j.position.y - p.y) < 60
      && j.connectors.some((c) => c.turn !== "uturn" && !isTunnel(c.from.edge) && near(c.path, c.from.width / 2)));
}

export function buildSigns(net: RoadNetwork, osm: OsmExtract): RoadSign[] {
  return osm.signs ? fromInventory(net, osm.signs) : fromRules(net, osm);
}

/**
 * El inventario dice dónde está cada poste, pero no hacia dónde mira: se orienta
 * hacia quien llega por la calle más cercana.
 */
function fromInventory(net: RoadNetwork, signs: NonNullable<OsmExtract["signs"]>): RoadSign[] {
  const edges = [...net.edges.values()].filter((e) => !e.internal && !isTunnel(e));
  const out: RoadSign[] = [];
  signs.forEach(([code, lng, lat], i) => {
    if (!isSignCode(code)) return;
    const p = net.projection.toLocal([lng, lat]);
    let best: { score: number; e: Edge; s: number; side: "right" | "left" } | null = null;
    for (const e of edges) {
      const { path, width } = e.lanes[0];
      const middle = path.at(path.length / 2);
      if (Math.hypot(middle.x - p.x, middle.y - p.y) > path.length / 2 + 40) continue;
      const { s, d } = path.project(p);
      const at = path.at(s);
      const along = Math.hypot(at.x - p.x, at.y - p.y);
      const left = d > ((e.lanes.length - 1) * width) / 2;
      const distance = Math.max(0, along - (left ? (e.lanes.length - 0.5) * width : width / 2));
      if (distance > 15) continue;
      const toEnd = Math.min(path.length - s, 30);
      // «Entrada prohibida» está al final de una calle de sentido único, para quien vendría de frente.
      if (code === "R-101" && reversed(net, e)) continue;
      const score = distance + (code.startsWith("R-3") || code.startsWith("R-4") || code === "R-101" ? 0.25 * toEnd : 0) + (left && reversed(net, e) ? 6 : 0);
      if (!best || score < best.score) best = { score, e, s, side: left ? "left" : "right" };
    }
    if (!best) return;
    // En una calle de doble sentido, a la izquierda están los que vienen de frente.
    const post = beside(best.e, best.s, reversed(net, best.e) ? "right" : best.side);
    // La calzada se dibuja con una anchura supuesta: el poste que cae dentro se lleva al borde.
    const at = onRoad(net, p) ? post : p;
    if (at === post && onRoad(net, post)) return;
    out.push(place(out, { id: `sign-${i}`, code, x: at.x, y: at.y, heading: wrapAngle(post.heading + (code === "R-101" ? 0 : Math.PI)) }));
  });
  return out;
}

/** Dos placas del mismo poste se ponen una junto a otra, para que se vean las dos. */
function place(placed: RoadSign[], sign: RoadSign): RoadSign {
  const [ux, uy] = [-Math.sin(sign.heading), Math.cos(sign.heading)];
  for (let k = 0; k < 4 && placed.some((o) => Math.hypot(o.x - sign.x, o.y - sign.y) < 0.6); k++) {
    sign = { ...sign, x: sign.x + ux * 0.7, y: sign.y + uy * 0.7 };
  }
  return sign;
}

const BANS: Record<string, SignCode> = {
  no_left_turn: "R-303", no_right_turn: "R-302", no_u_turn: "R-304",
  only_straight_on: "R-400c", only_right_turn: "R-400d", only_left_turn: "R-400e",
};

/** Sin inventario, las señales que harían falta para las reglas que da OpenStreetMap. */
function fromRules(net: RoadNetwork, osm: OsmExtract): RoadSign[] {
  const out: RoadSign[] = [];
  const add = (key: string, code: string, p: Vec & { heading: number }, facing = Math.PI) => {
    if (!isSignCode(code) || onRoad(net, p, 0)) return;
    out.push(place(out, { id: `sign-${key}-${code}`, code, x: p.x, y: p.y, heading: wrapAngle(p.heading + facing) }));
  };
  const tags = new Map(osm.ways.map((w) => [w.id, w.tags]));
  for (const e of net.edges.values()) {
    if (e.internal || isTunnel(e)) continue;
    const t = tags.get(e.wayId)!;
    const from = net.junctions.get(e.from)!;
    const to = net.junctions.get(e.to)!;
    const oneway = !reversed(net, e);
    // Hay cruce si se puede llegar o salir por otra calle.
    if (oneway && !e.roundaboutId && e.length > 12 && to.incoming.some((i) => i !== e && i.wayId !== e.wayId)) {
      add(e.id, "R-101", beside(e, e.length - 1, "left"), 0);
    }
    if (e.length > 25 && !e.roundaboutId && (t.maxspeed || t["maxspeed:forward"] || t["maxspeed:backward"])
      && from.incoming.every((i) => i.speedLimit !== e.speedLimit || i.wayId === e.wayId && i.to === e.from && i.from === e.to)) {
      add(e.id, `R-301_${Math.round(e.speedLimit * 3.6)}`, beside(e, 9));
    }
    if (t.highway === "living_street" && from.incoming.every((i) => i.highway !== "living_street")) add(e.id, "S-28", beside(e, 6));
    if (!e.roundaboutId && e.length > 20 && e.lanes.some((l) => l.outgoing.some((c) => c.to.edge.roundaboutId))) add(e.id, "R-402", beside(e, e.length - 9));
    for (const r of osm.restrictions) {
      const code = BANS[r.kind];
      if (code && r.from === e.wayId && e.id.endsWith(`>${r.via}`)) add(e.id, code, beside(e, e.length - 5));
    }
  }
  const crossed = new Set<string>();
  for (const p of net.vulnerable) {
    if (p.kind !== "pedestrian" || !p.usable || p.gates.some((g) => g.phases.length)) continue;
    for (const { lane, s } of p.zones) {
      const k = lane && `${lane.edge.id}|${Math.round(s / 6)}`;
      if (!lane || lane.edge.internal || crossed.has(k!)) continue;
      crossed.add(k!);
      add(k!, "S-13", beside(lane.edge, s - 2.5));
    }
  }
  return out;
}

