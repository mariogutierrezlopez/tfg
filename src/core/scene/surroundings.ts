import { Projection } from "../geometry/projection";
import type { LngLat, Vec } from "../geometry/vector";
import { bboxCenter, type OsmExtract } from "../network/osm";

/** De dónde sale la altura: del Catastro, de OpenStreetMap o supuesta. */
export type HeightSource = "catastro" | "osm" | "estimated";
const SOURCES: HeightSource[] = ["catastro", "osm", "estimated"];

/** Edificio (o parte de edificio) en metros locales. El primer anillo es el contorno; los demás, patios. */
export interface Building {
  rings: Vec[][];
  height: number;
  source: HeightSource;
}

/**
 * Edificios y árboles de una zona, tal como se guardan. Las coordenadas son
 * decímetros enteros desde el centro de la zona y cada punto se da como
 * diferencia con el anterior: ocupa la quinta parte que en grados.
 */
export interface Surroundings {
  format: "tfg-sim/surroundings@1";
  bbox: OsmExtract["bbox"];
  /** [altura en dm, índice en SOURCES, anillo, anillo…] */
  buildings: [number, number, ...number[][]][];
  /** x, y, x, y… en dm. */
  trees: number[];
}

/** Altura libre de una planta más el remate de la cubierta, m. */
const FLOOR = 3;
const ROOF = 1;
export const heightOfFloors = (floors: number) => floors * FLOOR + ROOF;

export interface RawBuilding {
  rings: LngLat[][];
  /** Null si no consta: se estima al empaquetar. */
  height: number | null;
  source: HeightSource;
  /** Plantas que se suponen si no hay datos en la zona. */
  fallbackFloors?: number;
}

const signedArea = (ring: Vec[]) =>
  ring.reduce((a, p, i) => { const q = ring[(i + 1) % ring.length]; return a + p.x * q.y - q.x * p.y; }, 0) / 2;

export function packSurroundings(bbox: OsmExtract["bbox"], buildings: RawBuilding[], trees: LngLat[]): Surroundings {
  const projection = new Projection(bboxCenter(bbox));
  const dm = (p: LngLat): Vec => {
    const { x, y } = projection.toLocal(p);
    return { x: Math.round(x * 10), y: Math.round(y * 10) };
  };
  // Lo que falta se iguala a lo típico de la zona, si hay bastante con qué comparar.
  const known = buildings.flatMap((b) => (b.height === null ? [] : [b.height])).sort((a, b) => a - b);
  const typical = known.length >= 20 ? known[known.length >> 1] : null;
  const packed: Surroundings["buildings"] = [];
  for (const b of buildings) {
    const rings = b.rings.map((r) => {
      const points = r.map(dm).filter((p, i, all) => i === 0 || p.x !== all[i - 1].x || p.y !== all[i - 1].y);
      const [first, last] = [points[0], points[points.length - 1]];
      if (points.length > 1 && first.x === last.x && first.y === last.y) points.pop();
      return points;
    }).filter((r) => r.length >= 3);
    // Por debajo de 4 m² son chimeneas y errores de dibujo.
    if (!rings.length || Math.abs(signedArea(rings[0])) < 400) continue;
    const height = b.height ?? typical ?? heightOfFloors(b.fallbackFloors ?? 3);
    const source = b.height === null ? "estimated" : b.source;
    packed.push([Math.round(height * 10), SOURCES.indexOf(source), ...rings.map((r) =>
      r.flatMap((p, i) => (i ? [p.x - r[i - 1].x, p.y - r[i - 1].y] : [p.x, p.y])))]);
  }
  return { format: "tfg-sim/surroundings@1", bbox, buildings: packed, trees: trees.map(dm).flatMap((p) => [p.x, p.y]) };
}

/** Pasa a los metros de la red. El contorno sale en sentido antihorario y los patios, al revés. */
export function unpackSurroundings(s: Surroundings, target: Projection): { buildings: Building[]; trees: Vec[] } {
  const own = new Projection(bboxCenter(s.bbox));
  const toTarget = (x: number, y: number) => target.toLocal(own.toLngLat({ x: x / 10, y: y / 10 }));
  const buildings = s.buildings.map(([height, source, ...rings]): Building => ({
    height: height / 10, source: SOURCES[source],
    rings: (rings as number[][]).map((flat, k) => {
      const ring: Vec[] = [];
      let [x, y] = [0, 0];
      for (let i = 0; i < flat.length; i += 2) {
        x += flat[i];
        y += flat[i + 1];
        ring.push(toTarget(x, y));
      }
      return signedArea(ring) > 0 === (k === 0) ? ring : ring.reverse();
    }),
  }));
  const trees: Vec[] = [];
  for (let i = 0; i < s.trees.length; i += 2) trees.push(toTarget(s.trees[i], s.trees[i + 1]));
  return { buildings, trees };
}

export function surroundingsQuery([s, w, n, e]: OsmExtract["bbox"]): string {
  const box = `(${s},${w},${n},${e})`;
  return `[out:json][timeout:60];(way["building"]${box};relation["building"]["type"="multipolygon"]${box};` +
    `way["building:part"]${box};node["natural"="tree"]${box};);out tags geom qt;`;
}

interface OverpassGeometry {
  type: "node" | "way" | "relation";
  tags?: Record<string, string>;
  lat?: number;
  lon?: number;
  geometry?: { lat: number; lon: number }[];
  members?: { type: string; role: string; geometry?: { lat: number; lon: number }[] }[];
}

const HOUSES = new Set(["house", "detached", "semidetached_house", "terrace", "bungalow", "villa"]);
const LOW = new Set(["garage", "garages", "shed", "roof", "kiosk", "hut", "carport", "service"]);

/** Altura según las etiquetas de OpenStreetMap, o null si no la dan. */
export function osmHeight(tags: Record<string, string>): number | null {
  const height = parseFloat(tags.height ?? "");
  if (height > 0) return height;
  const floors = parseFloat(tags["building:levels"] ?? "");
  return floors > 0 ? heightOfFloors(floors) : null;
}

export function surroundingsFromOverpass(response: { elements: OverpassGeometry[] }): { buildings: RawBuilding[]; trees: LngLat[] } {
  const buildings: RawBuilding[] = [];
  const trees: LngLat[] = [];
  const line = (g: { lat: number; lon: number }[]) => g.map((p): LngLat => [p.lon, p.lat]);
  for (const el of response.elements) {
    const tags = el.tags ?? {};
    if (el.type === "node") {
      trees.push([el.lon!, el.lat!]);
      continue;
    }
    if (tags.building === "no" || tags["building:part"] === "no" || Number(tags.layer) < 0 || tags.location === "underground") continue;
    const kind = tags.building ?? "";
    const base = {
      height: osmHeight(tags), source: "osm" as const,
      fallbackFloors: HOUSES.has(kind) ? 2 : LOW.has(kind) ? 1 : kind === "apartments" ? 5 : 3,
    };
    if (el.type === "way") {
      if (el.geometry) buildings.push({ rings: [line(el.geometry)], ...base });
      continue;
    }
    const rings = (role: string) => joinRings((el.members ?? []).filter((m) => m.role === role && m.geometry).map((m) => line(m.geometry!)));
    const inner = rings("inner");
    rings("outer").forEach((outer, i) => buildings.push({ rings: i ? [outer] : [outer, ...inner], ...base }));
  }
  return { buildings, trees };
}

/** Une los tramos de un contorno repartido en varias vías. */
function joinRings(parts: LngLat[][]): LngLat[][] {
  const same = (a: LngLat, b: LngLat) => a[0] === b[0] && a[1] === b[1];
  const rings: LngLat[][] = [];
  const pending = parts.map((p) => [...p]);
  while (pending.length) {
    const ring = pending.shift()!;
    while (!same(ring[0], ring[ring.length - 1])) {
      const end = ring[ring.length - 1];
      const k = pending.findIndex((p) => same(p[0], end) || same(p[p.length - 1], end));
      if (k < 0) break;
      const [next] = pending.splice(k, 1);
      if (!same(next[0], end)) next.reverse();
      ring.push(...next.slice(1));
    }
    if (ring.length > 3 && same(ring[0], ring[ring.length - 1])) rings.push(ring);
  }
  return rings;
}
