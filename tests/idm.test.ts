import { describe, expect, it } from "vitest";
import { idm, safeSpeed } from "../src/core/drivers/carFollowing";

const P = { headway: 1.4, minGap: 2, accel: 1.8, brake: 2.2 };
const LENGTH = 4.5;

/** Sigue a un líder con velocidad `leader(t)` e integra a 10 Hz. */
function follow(o: { speed: number; desired: number; gap: number; leader: (t: number) => number; seconds: number }) {
  let { speed, gap } = o;
  let minGap = gap;
  let maxSpeed = speed;
  for (let t = 0; t < o.seconds; t += 0.1) {
    const lead = o.leader(t);
    speed = Math.max(0, speed + idm(speed, o.desired, P, gap, lead) * 0.1);
    gap += (lead - speed) * 0.1;
    minGap = Math.min(minGap, gap);
    maxSpeed = Math.max(maxSpeed, speed);
  }
  return { speed, gap, minGap, maxSpeed };
}

describe("IDM", () => {
  it("frena ante un coche parado y se detiene a la distancia mínima", () => {
    const r = follow({ speed: 13.9, desired: 13.9, gap: 80, leader: () => 0, seconds: 60 });
    expect(r.speed).toBeLessThan(0.1);
    expect(r.minGap).toBeGreaterThan(P.minGap * 0.8);
    expect(r.gap).toBeLessThan(LENGTH);
  });

  it("en régimen estable guarda la distancia de seguridad teórica", () => {
    const v = 10;
    const { gap, speed } = follow({ speed: v, desired: 13.9, gap: 40, leader: () => v, seconds: 200 });
    const theory = (P.minGap + v * P.headway) / Math.sqrt(1 - (v / 13.9) ** 4);
    expect(speed).toBeCloseTo(v, 1);
    expect(gap).toBeCloseTo(theory, 0);
  });

  it("no toca al de delante aunque frene de golpe", () => {
    const r = follow({ speed: 13.9, desired: 13.9, gap: 24, leader: (t) => Math.max(0, 13.9 - 6 * Math.max(0, t - 2)), seconds: 30 });
    expect(r.minGap).toBeGreaterThan(0);
  });

  it("con vía libre se acerca a la velocidad deseada sin superarla", () => {
    const r = follow({ speed: 0, desired: 13.9, gap: Infinity, leader: () => 0, seconds: 120 });
    expect(r.maxSpeed).toBeLessThanOrEqual(13.9);
    expect(r.speed).toBeGreaterThan(13.5);
  });

  it("si va por encima del límite, reduce", () => {
    expect(idm(16, 13.9, P)).toBeLessThan(0);
  });
});

it("la velocidad segura permite parar sin alcanzar el obstáculo", () => {
  for (const gap of [1, 5, 20, 60]) {
    const v = safeSpeed(gap, 0, 3.5, 0.35);
    expect(v * 0.35 + (v * v) / (2 * 3.5)).toBeLessThanOrEqual(gap + 1e-9);
  }
});
