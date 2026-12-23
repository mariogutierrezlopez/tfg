import { describe, expect, it } from "vitest";
import { DriverRegistry } from "../src/core/drivers/registry";
import { openFor } from "../src/core/network/crossings";
import { extractFromOverpass } from "../src/core/network/osm";
import type { VulnerableUser } from "../src/core/simulation/vulnerable";
import type { World } from "../src/core/simulation/world";
import { cross, edgeBetween, gallery, run, toy, vehicle, worldOf } from "./helpers";

const ZEBRA = { highway: "crossing", crossing: "uncontrolled" };
const street = toy({ 1: [0, 0], 2: [150, 0, ZEBRA], 3: [300, 0] }, [{ id: 1, nodes: [1, 2, 3], tags: { oneway: "yes", lanes: "1" } }]);
const traffic = (pedestrians: number, cyclists = 0) => ({ flow: 0, driver: "normative", maxVehicles: 80, pedestrians, cyclists });

/** Mantiene 36 km/h pase lo que pase. */
const reckless = () => {
  const registry = new DriverRegistry();
  registry.add({ id: "temerario", name: "", description: "", kind: "external", create: () => ({ decide: ({ observation: o }) => ({ acceleration: 10 - o.speed, laneChange: 0 }) }) });
  return registry;
};
const convoy = (driver: string, supervised: boolean) =>
  Array.from({ length: 12 }, (_, i) => vehicle(`v${i}`, [10, 0], [290, 0], { departAt: i * 12, driver, supervised, initialSpeed: 10, cruiseSpeed: 40 }));

/** Cuántas veces ha empezado a cruzar alguien, comprobando una condición en ese momento. */
function onStart(w: World, seconds: number, check: (u: VulnerableUser) => void) {
  const crossing = new Set<string>();
  run(w, seconds, () => {
    for (const u of w.vulnerable.users) {
      const key = `${u.id}|${u.gate}`;
      if (u.committed && !crossing.has(key)) {
        crossing.add(key);
        check(u);
      }
    }
  });
  return crossing.size;
}

describe("peatones", () => {
  it("se reconocen los pasos de OSM y se cruza en los dos sentidos", () => {
    const { vulnerable } = worldOf(street, []).network;
    expect(vulnerable.map((p) => [p.kind, p.usable, p.zones.length])).toEqual([["pedestrian", true, 1], ["pedestrian", true, 1]]);
  });

  it("en un paso sin semáforo los coches ceden y nadie es atropellado", () => {
    const w = worldOf(street, convoy("normative", true), { traffic: traffic(600) });
    let yielded = false;
    run(w, 200, () => { yielded ||= w.vehicles.some((v) => v.hold?.reason === "pedestrian"); });
    const m = w.monitor.metrics();
    expect(yielded).toBe(true);
    expect(m.pedestrians).toBeGreaterThan(15);
    expect(m).toMatchObject({ trips: 12, vulnerableHits: 0, pedestrianConflicts: 0, infractions: 0 });
  });

  it("el supervisor evita los atropellos de un modelo temerario y anota la causa", () => {
    const measure = (supervised: boolean) => {
      const w = worldOf(street, convoy("temerario", supervised), { traffic: traffic(3000) }, reckless());
      run(w, 180);
      return w.monitor.metrics();
    };
    expect(measure(false).vulnerableHits).toBeGreaterThan(0);
    const safe = measure(true);
    expect(safe.vulnerableHits).toBe(0);
    expect(safe.interventionCauses.pedestrian).toBeGreaterThan(0);
  });

  it("con semáforo solo empiezan a cruzar si los coches están en rojo", () => {
    const w = gallery("goya");
    let signalled = 0;
    onStart(w, 200, (u) => {
      const gate = u.path.gates[u.gate];
      if (!gate.phases.length) return;
      signalled++;
      expect(openFor(w.network, gate, w.time)).toBeGreaterThan(0);
    });
    expect(signalled).toBeGreaterThan(5);
  });

  it("quien gira cede al peatón que cruza la calle de destino", () => {
    const x = cross();
    const nodes = x.nodes.concat({ ...toy({ 6: [0, 14, ZEBRA] }, []).nodes[0] });
    const ways = x.ways.map((way) => (way.id === 20 ? { ...way, nodes: [4, 2, 6, 5] } : way));
    const vehicles = Array.from({ length: 10 }, (_, i) => vehicle(`v${i}`, [-150, 0], [0, 180], { departAt: i * 15 }));
    const w = worldOf({ ...x, nodes, ways }, vehicles, { traffic: traffic(900) });
    let yielded = false;
    run(w, 220, () => { yielded ||= w.vehicles.some((v) => v.hold?.reason === "pedestrian"); });
    expect(yielded).toBe(true);
    expect(w.monitor.metrics()).toMatchObject({ trips: 10, vulnerableHits: 0 });
  });

  it("añadir peatones no cambia qué coches llegan ni por dónde", () => {
    const seen = (pedestrians: number) => {
      const base = gallery("goya");
      const w = gallery("goya", { traffic: { ...base.scenario.traffic, pedestrians, cyclists: 0 } });
      const trips = new Map(w.vehicles.map((v) => [v.id, v.route.map((e) => e.id).join()]));
      run(w, 40, () => w.vehicles.forEach((v) => trips.has(v.id) || trips.set(v.id, v.route.map((e) => e.id).join())));
      return trips;
    };
    const [a, b] = [seen(0), seen(3000)];
    for (const [id, route] of b) if (a.has(id)) expect(a.get(id)).toBe(route);
    expect([...a.keys()].filter((id) => b.has(id)).length).toBeGreaterThan(a.size * 0.9);
  });
});

describe("ciclistas", () => {
  it("en una vía segregada tienen prioridad al cruzar la calzada", () => {
    const osm = toy({ 1: [0, 0], 2: [150, 0], 3: [300, 0], 4: [150, -60], 5: [150, 60] }, [{ id: 1, nodes: [1, 2, 3], tags: { oneway: "yes", lanes: "1" } }]);
    const w = worldOf({ ...osm, cycleways: [{ id: 9, nodes: [4, 2, 5], tags: { highway: "cycleway" } }] }, convoy("normative", true), { traffic: traffic(0, 1000) });
    expect(w.network.vulnerable.map((p) => [p.kind, p.usable, p.gates.length])).toEqual([["cyclist", true, 1], ["cyclist", true, 1]]);
    let yielded = false;
    run(w, 200, () => { yielded ||= w.vehicles.some((v) => v.hold?.reason === "cyclist"); });
    expect(yielded).toBe(true);
    expect(w.monitor.metrics()).toMatchObject({ trips: 12, vulnerableHits: 0, cyclistConflicts: 0 });
  });

  it("en un ciclocarril circulan por la calzada, a su ritmo y por la derecha", () => {
    const osm = toy({ 1: [0, 0], 2: [600, 0] }, [{ id: 1, nodes: [1, 2], tags: { oneway: "yes", lanes: "2", cycleway: "shared_lane" } }]);
    const w = worldOf(osm, [], { traffic: traffic(0, 1000) });
    let most = 0;
    run(w, 120, () => {
      const bikes = w.vehicles.filter((v) => v.model.id === "bicycle");
      most = Math.max(most, bikes.length);
      for (const b of bikes) {
        expect(b.speed * 3.6).toBeLessThan(24);
        expect(b.lane?.index ?? 0).toBe(0);
      }
    });
    expect(most).toBeGreaterThan(3);
    // No son vehículos a motor: no entran en la velocidad ni en los viajes.
    expect(w.monitor.metrics()).toMatchObject({ trips: 0, meanSpeedKmh: null });
  });
});

it("el giro a la izquierda cede a quien viene de frente", () => {
  const w = worldOf(cross(), [
    vehicle("gira", [-60, 0], [0, 150], { initialSpeed: 8 }), vehicle("recto", [70, 0], [-150, 0], { initialSpeed: 10 }),
  ]);
  const order: string[] = [];
  const centre = edgeBetween(w.network, 1, 2).to;
  run(w, 40, () => w.vehicles.forEach((v) => v.connector?.nodeId === centre && v.s > v.connector.path.length / 2 && !order.includes(v.id) && order.push(v.id)));
  expect(order).toEqual(["recto", "gira"]);
  expect(w.events.filter((e) => e.kind !== "arrived")).toEqual([]);
});

it("el extracto separa las vías ciclistas de las calles", () => {
  const e = extractFromOverpass({
    elements: [
      { type: "way", id: 1, nodes: [1, 2], tags: { highway: "residential", "cycleway:right": "shared_lane" } },
      { type: "way", id: 2, nodes: [2, 3], tags: { highway: "cycleway" } },
      { type: "node", id: 2, lat: 40, lon: -3, tags: { highway: "crossing", crossing: "traffic_signals", surface: "asphalt" } },
    ],
  }, [39, -4, 41, -2]);
  expect(e.ways.map((x) => x.id)).toEqual([1]);
  expect(e.cycleways!.map((x) => x.id)).toEqual([2]);
  expect(e.nodes[0].tags).toEqual({ highway: "crossing", crossing: "traffic_signals" });
});
