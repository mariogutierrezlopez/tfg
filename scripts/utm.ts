/** Coordenadas UTM, las que usan el Catastro y el Ayuntamiento de Madrid. */
import type { LngLat } from "../src/core/geometry/vector";

/** Elipsoide GRS80 y huso 30, el que usa el Catastro en la península. */
const [A, F, K0, LON0] = [6_378_137, 1 / 298.257222101, 0.9996, (-3 * Math.PI) / 180];
const N = F / (2 - F);
const RADIUS = (A / (1 + N)) * (1 + N ** 2 / 4 + N ** 4 / 64);
const E2 = Math.sqrt(F * (2 - F));

export function toUtm([lon, lat]: LngLat): [number, number] {
  const [phi, d] = [(lat * Math.PI) / 180, (lon * Math.PI) / 180 - LON0];
  const t = Math.sinh(Math.atanh(Math.sin(phi)) - E2 * Math.atanh(E2 * Math.sin(phi)));
  const [xi, eta] = [Math.atan2(t, Math.cos(d)), Math.atanh(Math.sin(d) / Math.hypot(1, t))];
  const a = [N / 2 - (2 * N ** 2) / 3 + (5 * N ** 3) / 16, (13 * N ** 2) / 48 - (3 * N ** 3) / 5, (61 * N ** 3) / 240];
  let [x, y] = [eta, xi];
  a.forEach((c, i) => {
    const k = 2 * (i + 1);
    x += c * Math.cos(k * xi) * Math.sinh(k * eta);
    y += c * Math.sin(k * xi) * Math.cosh(k * eta);
  });
  return [500_000 + K0 * RADIUS * x, K0 * RADIUS * y];
}

/** Inversa por aproximaciones sucesivas: converge a menos de 1 mm en tres pasos. */
export function fromUtm([x, y]: [number, number]): LngLat {
  let p: LngLat = [-3, 40];
  for (let i = 0; i < 8; i++) {
    const [px, py] = toUtm(p);
    p = [p[0] + (x - px) / (111_320 * Math.cos((p[1] * Math.PI) / 180)), p[1] + (y - py) / 111_100];
  }
  return p;
}
