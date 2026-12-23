import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { candidateRoutes, demandTotal, edgeFlows, estimateDemand, packDemand, unpackDemand } from "../src/core/calibration/demand";
import { fit, geh } from "../src/core/calibration/geh";
import { signalPlan } from "../src/core/calibration/webster";
import { buildNetwork } from "../src/core/network/build";
import { cycleLength } from "../src/core/network/signals";
import type { OsmExtract } from "../src/core/network/osm";
import { parseScenario } from "../src/core/scenario/io";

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
