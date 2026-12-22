import type { LngLat, Vec } from "./vector";

const EARTH_RADIUS = 6_378_137;
const RAD = Math.PI / 180;

/**
 * Proyección local plana (x = este, y = norte, en metros) alrededor de un origen.
 * A la escala de un barrio el error es de milímetros y permite hacer toda la
 * física en metros en vez de en grados.
 */
export class Projection {
  readonly origin: LngLat;
  private readonly kx: number;
  private readonly ky = EARTH_RADIUS * RAD;

  constructor(origin: LngLat) {
    this.origin = origin;
    this.kx = EARTH_RADIUS * RAD * Math.cos(origin[1] * RAD);
  }

  toLocal([lng, lat]: LngLat): Vec {
    return { x: (lng - this.origin[0]) * this.kx, y: (lat - this.origin[1]) * this.ky };
  }

  toLngLat(p: Vec): LngLat {
    return [this.origin[0] + p.x / this.kx, this.origin[1] + p.y / this.ky];
  }
}
