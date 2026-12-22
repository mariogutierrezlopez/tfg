import { describe, expect, it } from "vitest";
import { DriverRegistry } from "../src/core/drivers/registry";
import { supervise } from "../src/core/simulation/supervisor";
import { gallery, observation, run, toy, vehicle, worldOf } from "./helpers";

const GRIP = 0.9 * 9.81;
const leader = (gap: number, speed: number) => ({ id: "x", gap, speed, centerDistance: gap + 4.5, length: 4.5 });

/** Modelo temerario: acelera siempre a fondo. */
const reckless = () => {
  const registry = new DriverRegistry();
  registry.add({ id: "temerario", name: "", description: "", kind: "external", create: () => ({ decide: () => ({ acceleration: 3, laneChange: 0 }) }) });
  return registry;
};

describe("supervisor de seguridad", () => {
  it("no toca una orden segura", () => {
    expect(supervise(observation(), 1, 0, 0.1, GRIP)).toEqual({ acceleration: 1, laneChange: 0, intervened: false, cause: null });
  });

  it("frena si el choque es inminente", () => {
    const r = supervise(observation({ leader: leader(8, 0) }), 2, 0, 0.1, GRIP);
    expect(r).toMatchObject({ intervened: true, cause: "leader" });
    expect(r.acceleration).toBeLessThan(-5);
  });

  it("veta un cambio de carril sin hueco", () => {
    const left = { exists: true, offRoute: false, front: null, rear: leader(1, 14) };
    expect(supervise(observation({ left }), 0, 1, 0.1, GRIP)).toMatchObject({ laneChange: 0, intervened: true });
  });

  it("evita el choque de un modelo temerario contra un coche lento, que sin él ocurre", () => {
    const road = toy({ 1: [0, 0], 2: [600, 0] }, [{ id: 1, nodes: [1, 2], tags: { oneway: "yes", lanes: "1" } }]);
    const crash = (supervised: boolean) => {
      const w = worldOf(road, [
        vehicle("lento", [80, 0], [580, 0], { cruiseSpeed: 10 }), vehicle("temerario", [10, 0], [580, 0], { driver: "temerario", supervised }),
      ], {}, reckless());
      run(w, 40);
      return { crashed: w.events.some((e) => e.kind === "collision"), helps: w.find("temerario")!.stats.interventions };
    };
    expect(crash(false)).toEqual({ crashed: true, helps: 0 });
    const safe = crash(true);
    expect(safe.crashed).toBe(false);
    expect(safe.helps).toBeGreaterThan(0);
  });

  it("evita que un modelo temerario se salte un semáforo de Goya", () => {
    const base = gallery("goya");
    const vehicles = base.scenario.vehicles.map((v) => ({ ...v, driver: "temerario", supervised: true }));
    const w = gallery("goya", { vehicles, traffic: { ...base.scenario.traffic, flow: 0 } }, reckless());
    run(w, 200);
    expect(w.events.filter((e) => e.kind === "red-light" || e.kind === "collision")).toEqual([]);
  });
});
