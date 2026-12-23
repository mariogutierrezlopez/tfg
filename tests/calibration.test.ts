import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { candidateRoutes, demandTotal, edgeFlows, estimateDemand, packDemand, unpackDemand, type MovementCap } from "../src/core/calibration/demand";
import { fit, geh } from "../src/core/calibration/geh";
import { criticalGroups, saturationDegree, signalPlan } from "../src/core/calibration/webster";
import { buildNetwork } from "../src/core/network/build";
import { cycleLength } from "../src/core/network/signals";
import type { OsmExtract } from "../src/core/network/osm";
import { parseScenario } from "../src/core/scenario/io";
import { cross, edgeBetween } from "./helpers";

const osm = JSON.parse(readFileSync("public/networks/goya.json", "utf8")) as OsmExtract;
const net = buildNetwork(osm);
const routes = candidateRoutes(net);

describe("GEH", () => {
  it("coincide con valores calculados a mano", () => {
    expect(geh(1000, 1000)).toBe(0);
    // √(2·100² / 1900)
    expect(geh(900, 1000)).toBeCloseTo(3.244, 3);
    expect(geh(0, 0)).toBe(0);
  });

  it("resume el ajuste de varios sensores", () => {
    const f = fit([{ simulated: 100, observed: 100 }, { simulated: 500, observed: 1000 }])!;
    expect(f).toMatchObject({ sensors: 2, good: 0.5, mape: 25 });
    expect(f.bias).toBeCloseTo(-45.45, 1);
    expect(fit([])).toBeNull();
  });
});

describe("demanda a partir de aforos", () => {
  // Aforos coherentes entre sí: salen de un reparto conocido.
  const known = edgeFlows(routes.map((route, i) => ({ route, flow: i % 7 })));
  const busiest = [...known].sort((a, b) => b[1] - a[1]).filter((_, i) => i % 9 === 0).slice(0, 12);
  const counts = busiest.map(([edgeId, flow]) => ({ edgeId, flow }));
  const flows = estimateDemand(routes, counts, () => 1);

  it("reproduce los aforos de los que parte", () => {
    const got = edgeFlows(flows);
    for (const c of counts) expect(geh(got.get(c.edgeId)!, c.flow)).toBeLessThan(2);
  });

  it("respeta la capacidad de las calles sin sensor", () => {
    const counted = new Set(counts.map((c) => c.edgeId));
    const got = edgeFlows(estimateDemand(routes, counts.map((c) => ({ ...c, flow: Math.min(c.flow, 300) })), () => 1, { capacity: () => 400 }));
    for (const [id, flow] of got) if (!counted.has(id)) expect(flow).toBeLessThan(400 * 1.1);
  });

  it("se guarda y se recupera sin perder viajes", () => {
    const packed = packDemand(flows, 1);
    const total = flows.reduce((a, f) => a + f.flow, 0);
    expect(demandTotal(packed) / total).toBeCloseTo(1, 2);
    expect(unpackDemand(net, packed)).toHaveLength(packed.routes.length);
  });

  it("descarta las rutas que no existen en otra red", () => {
    expect(unpackDemand(net, { edges: ["no-existe"], routes: [{ path: [0], flow: 10 }] })).toEqual([]);
  });
});

describe("plan de semáforos", () => {
  const plan = signalPlan(net, routes.map((route) => ({ route, flow: 1 })));
  const timed = buildNetwork(osm, { timings: plan });

  it("da el mismo ciclo a todos los cruces y verdes suficientes", () => {
    const cycles = [...timed.controllers.values()].map((c) => cycleLength(c.timing));
    expect(new Set(cycles.map((c) => Math.round(c))).size).toBe(1);
    expect(cycles[0]).toBeGreaterThanOrEqual(80);
    expect(cycles[0]).toBeLessThanOrEqual(120);
    for (const { green, offset } of Object.values(plan)) {
      expect(Math.min(...green!)).toBeGreaterThanOrEqual(10);
      expect(offset).toBeGreaterThanOrEqual(0);
      expect(offset).toBeLessThan(cycles[0]);
    }
  });
});

describe("capacidad por grupos de carriles", () => {
  const junction = buildNetwork(cross({ oneway: "yes", lanes: "2" }, { oneway: "yes" }), {});
  const [from, ahead, side] = [edgeBetween(junction, 1, 2), edgeBetween(junction, 2, 3), edgeBetween(junction, 2, 5)];

  it("si solo un carril permite girar, todos los que giran van por él", () => {
    const group = criticalGroups([{ route: [from, ahead], flow: 200 }, { route: [from, side], flow: 700 }]).get(from.id)!;
    expect(group.next).toEqual([side.id]);
    // Repartido entre los dos carriles parecería la mitad.
    expect(group.load).toBeCloseTo(700 * 1.25);
  });

  it("los que siguen recto se reparten entre todos", () => {
    expect(criticalGroups([{ route: [from, ahead], flow: 800 }]).get(from.id)!.load).toBeCloseTo(400);
  });

  it("la demanda no supera el tope de un movimiento", () => {
    // Una calle con varias salidas: si solo hubiera una, el aforo y el tope se contradirían.
    const exits = (e: (typeof routes)[number][number]) => new Set(routes.filter((r) => r[0] === e && r[1]).map((r) => r[1]));
    const from = routes.map((r) => r[0]).find((e) => exits(e).size > 1)!;
    const [to] = exits(from);
    const through = (movements: MovementCap[]) => estimateDemand(routes, [{ edgeId: from.id, flow: 900 }], () => 1, { movements })
      .filter(({ route }) => route.some((e, i) => e === from && route[i + 1] === to)).reduce((a, f) => a + f.flow, 0);
    expect(through([])).toBeGreaterThan(150);
    expect(through([{ edgeId: from.id, next: [to.id], limit: 100 }])).toBeLessThan(110);
  });
});

describe.each(["goya-hora-valle", "goya-hora-punta"])("escenario calibrado %s", (id) => {
  const scenario = parseScenario(JSON.parse(readFileSync(`public/scenarios/${id}.json`, "utf8")));
  const result = JSON.parse(readFileSync(`public/calibration/${id}.json`, "utf8"));

  it("la demanda y los sensores encajan en la red", () => {
    const demand = scenario.traffic.demand!;
    expect(unpackDemand(net, demand)).toHaveLength(demand.routes.length);
    expect(scenario.detectors!.map((d) => d.id)).toEqual(result.stations.map((s: { id: string }) => s.id));
    expect(scenario.detectors!.every((d) => net.edges.has(d.edgeId))).toBe(true);
  });

  it("ningún carril recibe más tráfico del que cabe en su verde", () => {
    const flows = unpackDemand(net, scenario.traffic.demand!);
    const degrees = saturationDegree(net, criticalGroups(flows), scenario.overrides.timings ?? {});
    expect(Math.max(...degrees.map((d) => d.degree))).toBeLessThan(1);
  });
});

describe("demanda en un escenario", () => {
  const base = JSON.parse(readFileSync("public/scenarios/goya.json", "utf8"));
  const withDemand = (demand: unknown) => parseScenario({ ...base, traffic: { ...base.traffic, flow: 9000, maxVehicles: 600, demand } });

  it("se conserva al abrirlo", () => {
    const demand = { edges: ["a", "b"], routes: [{ path: [0, 1], flow: 12 }] };
    expect(withDemand(demand).traffic).toMatchObject({ flow: 9000, maxVehicles: 600, demand });
  });

  it.each([
    [{ edges: ["a"], routes: [{ path: [3], flow: 1 }] }], [{ edges: ["a"], routes: [{ path: [0], flow: -1 }] }], [{ edges: "a", routes: [] }],
  ])("rechaza una demanda mal formada", (demand) => {
    expect(() => withDemand(demand)).toThrow(/demanda/);
  });
});
