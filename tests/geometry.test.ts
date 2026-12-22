import { describe, expect, it } from "vitest";
import { connectPoses, Polyline } from "../src/core/geometry/polyline";
import { Projection } from "../src/core/geometry/projection";
import { wrapAngle } from "../src/core/geometry/vector";

describe("geometría", () => {
  const line = new Polyline([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }]);

  it("proyecta puntos con la izquierda en positivo", () => {
    expect(line.length).toBe(20);
    expect(line.project({ x: 5, y: 2 })).toMatchObject({ s: 5, d: 2, distance: 2 });
    expect(line.project({ x: 12, y: 6 })).toMatchObject({ s: 16, d: -2 });
  });

  it("recorta y desplaza sin perder longitud", () => {
    expect(line.slice(5, 15).length).toBeCloseTo(10);
    expect(new Polyline([{ x: 0, y: 0 }, { x: 10, y: 0 }]).offset(2).at(5)).toMatchObject({ x: 5, y: 2 });
  });

  it("une dos carriles con tangencia en ambos extremos", () => {
    const path = connectPoses({ x: 0, y: 0, heading: 0 }, { x: 12, y: 12, heading: Math.PI / 2 });
    expect(path.at(0).heading).toBeCloseTo(0, 0);
    expect(path.at(path.length).heading).toBeCloseTo(Math.PI / 2, 0);
    for (let s = 0; s < path.length; s++) expect(Math.abs(path.curvature(s))).toBeLessThan(0.25);
  });

  it("la proyección es reversible", () => {
    const p = new Projection([-3.7, 40.4]);
    const [lng, lat] = p.toLngLat(p.toLocal([-3.69, 40.41]));
    expect(lng).toBeCloseTo(-3.69, 9);
    expect(lat).toBeCloseTo(40.41, 9);
    expect(wrapAngle(3 * Math.PI)).toBeCloseTo(Math.PI);
  });
});
