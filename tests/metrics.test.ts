import { describe, expect, it } from "vitest";
import { metricsToCsv, runJob, runsToCsv, statistic, summarize } from "../src/core/analysis/batch";
import { DriverRegistry } from "../src/core/drivers/registry";
import { parseScenario } from "../src/core/scenario/io";
import { detectorAt } from "../src/core/simulation/monitor";
import { cross, edgeBetween, gallery, ll, run, toy, vehicle, worldOf } from "./helpers";

const road = toy({ 1: [0, 0], 2: [600, 0] }, [{ id: 1, nodes: [1, 2], tags: { oneway: "yes", lanes: "1", maxspeed: "50" } }]);

describe("métricas del tráfico", () => {
  it("con la calle vacía no hay retraso, paradas ni conflictos", () => {
    const w = worldOf(road, [vehicle("a", [20, 0], [580, 0], { initialSpeed: 13 })]);
    run(w, 60);
    const m = w.monitor.metrics();
    expect(m.trips).toBe(1);
    expect(m.travelTime!).toBeGreaterThan(550 / 13.9);
    // Solo pierde lo que tarda en acelerar.
    expect(m.delay!).toBeLessThan(9);
    expect(m).toMatchObject({ stopsPerVehicle: 0, signalWait: null, conflicts: 0, collisions: 0, gridlocks: 0 });
  });

  it("mide la espera en el semáforo, también la de quien va detrás", () => {
    const x = cross();
    const nodes = x.nodes.map((n) => (n.id === 2 ? { ...n, tags: { highway: "traffic_signals" } } : n));
    const w = worldOf({ ...x, nodes }, [
      vehicle("a", [-150, 0], [180, 0]), vehicle("b", [-170, 0], [180, 0]),
    ]);
    const c = [...w.network.controllers.values()][0];
    const phase = edgeBetween(w.network, 1, 2).control.phase!;
    // Empieza justo al ponerse en rojo.
    c.timing.offset = c.timing.green.slice(0, phase + 1).reduce((a, g) => a + g, 0) + phase * (c.timing.yellow + c.timing.allRed) + c.timing.yellow;
    run(w, 160);
    const m = w.monitor.metrics();
    expect(m).toMatchObject({ trips: 2, stopsPerVehicle: 1 });
    expect(m.signalWait!).toBeGreaterThan(2);
    expect(m.delay!).toBeGreaterThan(m.signalWait!);
  });

  it("cuenta una vez a cada vehículo que pasa por el aforo", () => {
    const vehicles = [0, 1, 2, 3].map((i) => vehicle(`v${i}`, [20, 0], [580, 0], { departAt: i * 8 }));
    const net = worldOf(road, []).network;
    const detector = detectorAt(net, ll(300, 0), "a1")!;
    const w = worldOf(road, vehicles, { detectors: [detector] });
    run(w, 120);
    const [d] = w.monitor.metrics().detectors;
    expect(d.count).toBe(4);
    expect(d.flow).toBeCloseTo(120, 0);
    expect(d.meanSpeedKmh!).toBeGreaterThan(40);
  });

  it("el aforo del primer tramo coincide con la demanda en Goya", () => {
    const w = gallery("goya");
    const [entry] = [...w.network.edges.values()].filter((e) => e.name === "Calle de Goya" && e.length > 40);
    const w2 = gallery("goya", { detectors: [{ id: "d", name: "d", edgeId: entry.id, s: entry.length / 2 }] });
    const passed = new Set<string>();
    const half = entry.length / 2;
    const before = new Map<string, number>();
    run(w2, 90, () => {
      for (const v of w2.vehicles) {
        const s = v.edge.id === entry.id ? (v.connector ? Infinity : v.s) : NaN;
        if ((before.get(v.id) ?? NaN) < half && !(s < half)) passed.add(v.id);
        before.set(v.id, s);
      }
    });
    expect(passed.size).toBeGreaterThan(0);
    expect(w2.monitor.metrics().detectors[0].count).toBe(passed.size);
  });

  it("un choque cuenta una vez y sale como conflicto antes", () => {
    const registry = new DriverRegistry();
    registry.add({ id: "temerario", name: "", description: "", kind: "external", create: () => ({ decide: () => ({ acceleration: 3, laneChange: 0 }) }) });
    const w = worldOf(road, [
      vehicle("lento", [80, 0], [580, 0], { cruiseSpeed: 10 }), vehicle("x", [10, 0], [580, 0], { driver: "temerario", supervised: false }),
    ], {}, registry);
    run(w, 30);
    expect(w.monitor.metrics()).toMatchObject({ collisions: 1, conflicts: 1 });
  });

  it("reiniciar la medida no cambia la simulación", () => {
    const [a, b] = [gallery("cuzco"), gallery("cuzco")];
    run(a, 20);
    run(b, 10);
    b.monitor.restart(b.time);
    run(b, 10);
    expect(b.vehicles.map((v) => v.body)).toEqual(a.vehicles.map((v) => v.body));
    expect(b.monitor.metrics().duration).toBeCloseTo(10);
  });

  it("los puntos de aforo se guardan con el escenario", () => {
    const { scenario } = gallery("goya", { detectors: [{ id: "a1", name: "Goya", edgeId: "e", s: 12 }] });
    expect(parseScenario(JSON.parse(JSON.stringify(scenario))).detectors).toEqual(scenario.detectors);
  });
});

describe("comparación por lotes", () => {
  it("calcula media y desviación típica muestral", () => {
    expect(statistic([2, 4, 6, null])).toEqual({ mean: 4, sd: 2, n: 3 });
    expect(statistic([5])).toEqual({ mean: 5, sd: null, n: 1 });
    expect(statistic([null])).toBeNull();
  });

  it.each(["normative", "cautious", "assertive"])("el modelo %s apenas necesita al supervisor", async (driver) => {
    const { network, scenario } = gallery("goya");
    const { metrics } = await runJob(network, scenario, new DriverRegistry(), { driver, seed: 1 }, { warmup: 10, duration: 60, supervised: true });
    expect(metrics.interventions).toBeLessThan(15);
  });

  it("mide, resume y exporta varias tandas repetibles", async () => {
    const { network, scenario } = gallery("goya");
    const settings = { warmup: 10, duration: 20, supervised: true };
    const job = (driver: string, seed: number) => runJob(network, scenario, new DriverRegistry(), { driver, seed }, settings);
    const runs = [await job("normative", 1), await job("normative", 2), await job("cautious", 1)];
    expect(await job("normative", 1)).toEqual(runs[0]);
    const [normative, cautious] = summarize(runs);
    expect(normative.metrics.meanSpeedKmh).toMatchObject({ n: 2 });
    expect(cautious.metrics.meanSpeedKmh!.sd).toBeNull();
    const csv = runsToCsv(runs, (id) => `=${id}`).split("\n");
    expect(csv).toHaveLength(4);
    expect(csv[1]).toMatch(/^'=normative,1,20,/);
    expect(metricsToCsv(runs[0].metrics)).toContain("Velocidad media,");
  });
});
