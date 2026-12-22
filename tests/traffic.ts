import { describe, expect, it } from "vitest";
import type { Weather } from "../src/core/vehicle/types";
import { gallery, run } from "./helpers";

/** Regresión con tráfico denso en una red real. Un fichero por red, para que corran en paralelo. */
export function trafficTests(id: string) {
  describe(`tráfico en ${id}`, () => {
    it("es determinista", () => {
      const trace = () => {
        const w = gallery(id);
        run(w, 40);
        return w.vehicles.map((v) => [v.id, v.body.x, v.body.y, v.body.vx]);
      };
      expect(trace()).toEqual(trace());
    });

    it.each<Weather>(["dry", "rain", "snow"])("fluye sin infracciones con calzada %s", (weather) => {
      const w = gallery(id, { weather, traffic: { flow: 1500, driver: "normative", maxVehicles: 80 } });
      let moving = 0;
      run(w, 150, () => {
        moving = Math.max(moving, w.vehicles.filter((v) => v.speed > 1).length);
      });
      const count = (kind: string) => w.events.filter((e) => e.kind === kind).length;
      expect(count("red-light")).toBe(0);
      expect(count("stop-skipped")).toBe(0);
      expect(count("collision")).toBeLessThanOrEqual(2); // Como mucho un choque (dos eventos).
      expect(count("gridlock")).toBeLessThanOrEqual(2);
      expect(moving).toBeGreaterThan(15);
    });

    it("los vehículos del escenario llegan sin infracciones", () => {
      const w = gallery(id);
      while (!w.done && w.time < 500) void w.tick();
      expect(w.finished.map((v) => [v.name, v.arrived, v.stats.infractions])).toEqual(w.scenario.vehicles.map(() => [expect.any(String), true, 0]));
    });
  });
}
