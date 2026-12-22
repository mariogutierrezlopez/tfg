import { describe, expect, it } from "vitest";
import { buildNetwork } from "../src/core/network/build";
import { signalAt } from "../src/core/network/signals";
import type { ControlKind } from "../src/core/network/types";
import { cross, edgeBetween, run, toy, vehicle, worldOf } from "./helpers";

const control = (kind: ControlKind, from = 4) => ({ overrides: { controls: { [edgeBetween(buildNetwork(cross()), from, 2).id]: kind } } });
const infractions = (w: ReturnType<typeof worldOf>) => w.events.filter((e) => !["arrived", "reroute"].includes(e.kind));

describe("señales", () => {
  it("en un stop se detiene aunque no venga nadie; en un ceda, no", () => {
    const slowest = (kind: ControlKind) => {
      const w = worldOf(cross(), [vehicle("a", [2, -150], [2, 150])], control(kind));
      let min = Infinity;
      run(w, 60, () => {
        const v = w.find("a")!;
        if (v.body.y > -30 && v.body.y < -3) min = Math.min(min, v.speed);
      });
      expect(w.find("a")!.arrived).toBe(true);
      expect(infractions(w)).toEqual([]);
      return min;
    };
    expect(slowest("stop")).toBeLessThan(0.3);
    expect(slowest("yield")).toBeGreaterThan(1.5);
  });

  it("en un ceda espera a quien tiene prioridad", () => {
    const w = worldOf(cross(), [
      vehicle("cede", [2, -60], [2, 150]), vehicle("pasa", [-90, -2], [150, -2]),
    ], control("yield"));
    const order: string[] = [];
    run(w, 60, () => {
      for (const v of w.vehicles) if (!order.includes(v.id) && (v.id === "pasa" ? v.body.x : v.body.y) > 3) order.push(v.id);
    });
    expect(order).toEqual(["pasa", "cede"]);
    expect(infractions(w)).toEqual([]);
  });

  it("no cruza en rojo", () => {
    const w = worldOf(cross(), [vehicle("a", [2, -150], [2, 150])], control("signal"));
    const { controllerId, phase } = edgeBetween(w.network, 4, 2).control;
    const { timing } = w.network.controllers.get(controllerId!)!;
    // Desfase para que llegue con el semáforo ya cerrado.
    timing.offset = timing.green[0];
    let crossedAt = 0;
    run(w, 90, () => {
      if (!crossedAt && w.find("a")!.body.y > -3) crossedAt = w.time;
    });
    expect(signalAt(timing, phase!, crossedAt).state).toBe("green");
    expect(crossedAt).toBeGreaterThan(20);
    expect(infractions(w)).toEqual([]);
  });
});

describe("varios carriles", () => {
  const road = toy({ 1: [0, 0], 2: [900, 0] }, [{ id: 1, nodes: [1, 2], tags: { oneway: "yes", lanes: "2", maxspeed: "80" } }]);

  it("adelanta a un vehículo lento por la izquierda y no choca", () => {
    const w = worldOf(road, [
      vehicle("lento", [60, -2], [880, -2], { cruiseSpeed: 25 }), vehicle("rapido", [10, -2], [880, -2]),
    ]);
    let left = false;
    run(w, 60, () => {
      left ||= w.find("rapido")!.lane?.index === 1;
    });
    expect(left).toBe(true);
    expect(w.find("rapido")!.body.x).toBeGreaterThan(w.find("lento")!.body.x + 50);
    expect(infractions(w)).toEqual([]);
  });

  it("se coloca en el carril de su giro antes del cruce", () => {
    const extract = toy(
      { 1: [-400, 0], 2: [0, 0], 3: [300, 0], 5: [0, 300] },
      [{ id: 1, nodes: [1, 2], tags: { oneway: "yes", lanes: "3", "turn:lanes": "left|through|through" } },
        { id: 2, nodes: [2, 3], tags: { oneway: "yes", lanes: "2" } }, { id: 3, nodes: [2, 5], tags: { oneway: "yes" } }],
    );
    const w = worldOf(extract, [vehicle("a", [-390, -3.3], [0, 280])]);
    expect(w.find("a")!.lane!.index).toBe(0);
    run(w, 60);
    expect(w.find("a")!.arrived).toBe(true);
    expect(w.events.map((e) => e.kind)).toEqual(["arrived"]);
  });
});
