import { describe, expect, it } from "vitest";
import { buildNetwork } from "../src/core/network/build";
import type { OsmExtract } from "../src/core/network/osm";
import { parseTurnLanes } from "../src/core/network/tags";
import type { Edge } from "../src/core/network/types";
import { arrowPolygons, laneArrows, laneTurns } from "../src/core/scene/markings";
import { buildScene } from "../src/core/scene/scene";
import { catalogueCode, SIGNS } from "../src/core/scene/signs";
import type { SimVehicle } from "../src/core/simulation/vehicle";
import { cross, edgeBetween, gallery, ll, readJson, run } from "./helpers";

const turnsOf = (e: Edge) => e.lanes.map((l) => laneTurns(l).join("+"));
const oneway = (turn?: string) => ({ oneway: "yes", lanes: "3", ...(turn && { "turn:lanes": turn }) });
const ZONES = ["goya", "cuzco", "pozuelo", "rotonda-upm"];
const zone = (id: string) => buildNetwork(readJson(`public/networks/${id}.json`) as OsmExtract);

describe("qué hace cada carril", () => {
  it("sin etiquetas, cada giro sale del carril de su lado", () => {
    const e = edgeBetween(buildNetwork(cross(oneway())), 1, 2);
    expect(turnsOf(e)).toEqual(["straight+right", "straight", "left+straight"]);
  });

  it("un carril sin flecha en OSM sirve para seguir recto, no para girar", () => {
    const e = edgeBetween(buildNetwork(cross(oneway("left||"))), 1, 2);
    expect(turnsOf(e)).toEqual(["straight+right", "straight", "left"]);
  });

  it("si el carril del borde no tiene flecha, el giro no cruza por delante de él", () => {
    const e = edgeBetween(buildNetwork(cross(oneway("through|through;right|"))), 1, 2);
    expect(turnsOf(e)[0]).toContain("right");
    expect(turnsOf(e)[1]).not.toContain("right");
  });

  it("no confunde «incorporarse a la izquierda» con girar", () => {
    expect(parseTurnLanes("merge_to_left|through", 2)).toEqual([["straight"], []]);
  });

  it.each(ZONES)("en %s ningún giro cruza la trayectoria del carril de al lado", (id) => {
    const net = zone(id);
    const crossing = [...net.junctions.values()].flatMap((j) => j.connectors)
      .filter((c) => !c.laneDrop && !c.from.edge.roundaboutId && (c.turn === "left" || c.turn === "right"))
      .filter((c) => c.from.edge.lanes.some((l) =>
        (c.turn === "left" ? l.index > c.from.index : l.index < c.from.index) && laneTurns(l).length > 0 && !laneTurns(l).includes(c.turn)));
    expect(crossing.map((c) => c.id)).toEqual([]);
  });
});

describe("cambios de carril", () => {
  it.each(["goya", "cuzco"])("en %s los voluntarios acaban antes del cruce y no se encadenan", (id) => {
    const w = gallery(id);
    const last = new Map<SimVehicle, number>();
    // Lo que pedía la ruta cuando se decidió: la observación de la décima anterior.
    const pending = new Map<SimVehicle, number>();
    let [changes, unfinished, chained] = [0, 0, 0];
    run(w, 120, () => {
      for (const v of w.vehicles) {
        const asked = pending.get(v) ?? 0;
        pending.set(v, v.observation!.routeShift);
        if (!v.laneChange || !v.lane || v.lastLaneChange === last.get(v)) continue;
        const before = last.get(v);
        last.set(v, v.lastLaneChange);
        if (asked) continue;
        changes++;
        const regulated = v.lane.edge.control.kind !== "none";
        if (regulated && v.routeIndex < v.route.length - 1 && v.lane.path.length - v.s < v.laneChange.distance - 3) unfinished++;
        if (before !== undefined && v.lastLaneChange - before < 9.9) chained++;
      }
    });
    expect(changes).toBeGreaterThan(10);
    expect(unfinished).toBe(0);
    expect(chained).toBe(0);
  });
});

describe("flechas del suelo", () => {
  it("dicen lo mismo que hacen los coches y no pisan los pasos de peatones", () => {
    const net = zone("cuzco");
    const arrows = laneArrows(net);
    expect(arrows.length).toBeGreaterThan(50);
    for (const { lane, s, turns, approach } of arrows) {
      expect(turns).toEqual(laneTurns(approach));
      // Si va en un tramo anterior, desde ahí solo se llega a ese carril.
      if (lane !== approach) expect(lane.outgoing).toHaveLength(1);
      expect(s).toBeGreaterThan(0);
      expect(s + 5).toBeLessThan(lane.path.length);
      expect(lane.crossings.some((c) => c.path.kind === "pedestrian" && c.s > s - 1 && c.s < s + 6)).toBe(false);
    }
  });

  it("caben en su carril", () => {
    for (const arrow of laneArrows(zone("goya"))) {
      for (const p of arrowPolygons(arrow).flat()) expect(arrow.lane.path.project(p).distance).toBeLessThan(arrow.lane.width / 2);
    }
  });
});

describe("señales verticales", () => {
  it("traduce los códigos del inventario", () => {
    expect(["R-101", "S-13Old", "R-308h", "P-21a_ATCOLOld", "R-301_30", "CYD360CAJ"].map(catalogueCode))
      .toEqual(["R-101", "S-13", "R-308", "P-21", "R-301_30", null]);
  });

  it("todas se dibujan con polígonos convexos que caben en su placa", () => {
    for (const { layers } of Object.values(SIGNS)) {
      for (const { points } of layers) {
        const turns = points.map((a, i) => {
          const [b, c] = [points[(i + 1) % points.length], points[(i + 2) % points.length]];
          return (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
        });
        expect(turns.every((t) => t > -1e-9) || turns.every((t) => t < 1e-9)).toBe(true);
        expect(Math.max(...points.flat().map(Math.abs))).toBeLessThan(0.5);
      }
    }
  });

  it("sin inventario salen de las reglas: prohibido entrar al revés, límites y giros", () => {
    const extract = { ...cross({ oneway: "yes", maxspeed: "30" }), restrictions: [{ kind: "no_left_turn", from: 10, via: 2, to: 20 }] };
    const net = buildNetwork(extract);
    expect(net.surveyedSigns).toBe(false);
    const codes = net.signs.map((s) => s.code);
    expect(codes).toContain("R-303");
    expect(codes).toContain("R-301_30");
    const e = edgeBetween(net, 1, 2);
    const entry = net.signs.find((s) => s.code === "R-101")!;
    // Mira a quien vendría en sentido contrario.
    expect(Math.cos(entry.heading - e.headingOut)).toBeGreaterThan(0.99);
    expect(laneTurns(e.lanes[e.lanes.length - 1])).not.toContain("left");
  });

  it("con inventario se usan solo las suyas, fuera de la calzada", () => {
    const [lng, lat] = ll(-50, -1);
    const net = buildNetwork({ ...cross(), signs: [["R-308", lng, lat], ["NO-EXISTE", lng, lat]] });
    expect(net.signs.map((s) => s.code)).toEqual(["R-308"]);
    const { lanes } = edgeBetween(net, 1, 2);
    expect(lanes[0].path.project(net.signs[0]).distance).toBeGreaterThan(lanes[0].width / 2);
  });

  it("las reales de Goya concuerdan con el sentido de las calles", () => {
    const extract = readJson("public/networks/goya.json") as OsmExtract;
    const real = buildNetwork(extract).signs.filter((s) => s.code === "R-101");
    const deduced = buildNetwork({ ...extract, signs: undefined }).signs.filter((s) => s.code === "R-101");
    const agree = real.filter((r) => deduced.some((x) => Math.hypot(x.x - r.x, x.y - r.y) < 25 && Math.cos(x.heading - r.heading) > 0.7));
    expect(real.length).toBeGreaterThan(80);
    expect(agree.length / real.length).toBeGreaterThan(0.8);
  });

  it("los sensores las ven, y no cambian la simulación", () => {
    const w = gallery("goya");
    expect(buildScene(w.network, null).signs).toHaveLength(w.network.signs.length);
    const trace = (signs: OsmExtract["signs"]) => {
      const x = gallery("goya");
      if (!signs) x.network.signs = [];
      run(x, 20);
      return x.vehicles.map((v) => [v.id, v.body.x, v.body.y]);
    };
    expect(trace([])).toEqual(trace(undefined));
  });
});
