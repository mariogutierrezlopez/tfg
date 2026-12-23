import { describe, expect, it } from "vitest";
import { createBody, stepBody } from "../src/core/vehicle/dynamics";
import { VEHICLES, type VehicleTypeId } from "../src/core/vehicle/types";

const brakingDistance = (type: VehicleTypeId, speed: number, friction: number) => {
  const b = createBody(0, 0, 0, speed);
  for (let i = 0; i < 3000 && b.vx > 0; i++) stepBody(b, VEHICLES[type], -12, 0, friction, 0.02);
  return b.x;
};

describe("dinámica del vehículo", () => {
  it("la frenada de emergencia desde 50 km/h se acerca a v²/2µg", () => {
    const v = 50 / 3.6;
    for (const mu of [0.9, 0.6, 0.28]) {
      const ideal = v ** 2 / (2 * mu * 9.81);
      expect(brakingDistance("car", v, mu)).toBeGreaterThan(ideal * 0.95);
      expect(brakingDistance("car", v, mu)).toBeLessThan(ideal * 1.3);
    }
  });

  it("un turismo alcanza 100 km/h en un tiempo creíble y un camión tarda más", () => {
    const time = (type: VehicleTypeId, speed: number) => {
      const b = createBody(0, 0, 0);
      let t = 0;
      for (; t < 90 && b.vx < speed; t += 0.02) stepBody(b, VEHICLES[type], 8, 0, 0.9, 0.02);
      return t;
    };
    const car = time("car", 100 / 3.6);
    expect(car).toBeGreaterThan(7);
    expect(car).toBeLessThan(14);
    expect(time("truck", 60 / 3.6)).toBeGreaterThan(time("car", 60 / 3.6));
  });

  it.each(Object.keys(VEHICLES) as VehicleTypeId[])("%s: no supera el agarre lateral ni diverge", (type) => {
    const b = createBody(0, 0, 0, type === "bicycle" ? 7 : 20);
    let peak = 0;
    const velocity = () => [b.vx * Math.cos(b.heading) - b.vy * Math.sin(b.heading), b.vx * Math.sin(b.heading) + b.vy * Math.cos(b.heading)];
    for (let i = 0; i < 1000; i++) {
      const [vx, vy] = velocity();
      stepBody(b, VEHICLES[type], 0, 0.4, 0.6, 0.02);
      expect(Number.isFinite(b.x + b.vy + b.yawRate)).toBe(true);
      // Aceleración real del centro de masas: es lo que limita el rozamiento.
      const [wx, wy] = velocity();
      if (i > 1) peak = Math.max(peak, Math.hypot(wx - vx, wy - vy) / 0.02);
    }
    expect(peak).toBeLessThan(0.6 * 9.81 * 1.3);
  });

  it("parado, no se mueve ni gira", () => {
    const b = createBody(1, 2, 0.5);
    for (let i = 0; i < 100; i++) stepBody(b, VEHICLES.car, -3, 0.5, 0.9, 0.02);
    expect(b).toMatchObject({ x: 1, y: 2, heading: 0.5, vx: 0 });
  });
});
