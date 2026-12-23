import { expect, it } from "vitest";
import { run, toy, worldOf } from "./helpers";

/** Calle corta que acaba en un semáforo: con mucha demanda, la cola llega hasta la entrada. */
const saturated = (lanes: string, length: number) => toy(
  { 1: [-length, 0], 2: [0, 0, { highway: "traffic_signals" }], 3: [150, 0], 4: [0, -150], 5: [0, 150] },
  [
    { id: 10, nodes: [1, 2, 3], tags: { oneway: "yes", lanes, maxspeed: "50" } },
    { id: 20, nodes: [4, 2, 5], tags: { oneway: "yes", lanes: "1", maxspeed: "50" } },
  ],
);

it.each([["1", 90], ["2", 90], ["3", 120]] as const)(
  "nadie entra tan rápido que no pueda parar detrás de la cola (%s carriles, %i m)", (lanes, length) => {
    for (let seed = 1; seed <= 4; seed++) {
      const w = worldOf(saturated(lanes, length), [], { seed, traffic: { flow: 5000, driver: "assertive", maxVehicles: 200 } });
      run(w, 300);
      expect(w.monitor.metrics().waiting, "la prueba necesita cola en la entrada").toBeGreaterThan(5);
      expect(w.events.filter((e) => e.kind === "collision").map((e) => `${seed}: ${e.time} ${e.vehicleId} ${e.detail}`)).toEqual([]);
    }
  });
