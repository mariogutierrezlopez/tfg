/**
 * Descarga los edificios y árboles de una zona de la galería, para la vista 3D y los sensores.
 *   npm run surroundings:fetch -- <red> [respuesta-overpass.json]
 * Contornos y plantas: Dirección General del Catastro (INSPIRE, CC BY 4.0). Árboles: OpenStreetMap.
 */
import { readFileSync, writeFileSync } from "node:fs";
import type { LngLat } from "../src/core/geometry/vector";
import type { OsmExtract } from "../src/core/network/osm";
import { heightOfFloors, packSurroundings, surroundingsFromOverpass, surroundingsQuery, type RawBuilding } from "../src/core/scene/surroundings";

const [name, cached] = process.argv.slice(2);
if (!name) throw new Error("Uso: npm run surroundings:fetch -- <red> [respuesta-overpass.json]");
const { bbox } = JSON.parse(readFileSync(`public/networks/${name}.json`, "utf8")) as OsmExtract;
const HEADERS = { "User-Agent": "traffic-simulator-script" };

/** Elipsoide GRS80 y huso 30, el que usa el Catastro en la península. */
const [A, F, K0, LON0] = [6_378_137, 1 / 298.257222101, 0.9996, (-3 * Math.PI) / 180];
const N = F / (2 - F);
const RADIUS = (A / (1 + N)) * (1 + N ** 2 / 4 + N ** 4 / 64);
const E2 = Math.sqrt(F * (2 - F));

function toUtm([lon, lat]: LngLat): [number, number] {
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
function fromUtm([x, y]: [number, number]): LngLat {
  let p: LngLat = [(bbox[1] + bbox[3]) / 2, (bbox[0] + bbox[2]) / 2];
  for (let i = 0; i < 5; i++) {
    const [px, py] = toUtm(p);
    p = [p[0] + (x - px) / (111_320 * Math.cos((p[1] * Math.PI) / 180)), p[1] + (y - py) / 111_100];
  }
  return p;
}

async function catastro(): Promise<RawBuilding[]> {
  const [s, w, n, e] = bbox;
  const corners = ([[w, s], [e, s], [w, n], [e, n]] as LngLat[]).map(toUtm);
  const xs = corners.map((c) => c[0]);
  const ys = corners.map((c) => c[1]);
  const box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)].map(Math.round).join(",");
  const url = "https://ovc.catastro.meh.es/INSPIRE/wfsBU.aspx?service=wfs&version=2&request=getfeature" +
    `&typenames=bu:buildingpart&SRSname=urn:ogc:def:crs:EPSG::25830&bbox=${box}`;
  const response = await fetch(url, { headers: HEADERS });
  if (!response.ok) throw new Error(`El Catastro respondió ${response.status}`);
  const gml = new TextDecoder("latin1").decode(await response.arrayBuffer());
  return gml.split("<bu-ext2d:BuildingPart ").slice(1).flatMap((part) => {
    const floors = Number(/numberOfFloorsAboveGround>(\d+)</.exec(part)?.[1] ?? 0);
    // Sin plantas sobre rasante: patios, piscinas y sótanos.
    if (!floors) return [];
    const rings = [...part.matchAll(/<gml:posList[^>]*>([^<]+)</g)].map(([, list]) => {
      const v = list.trim().split(/\s+/).map(Number);
      return Array.from({ length: v.length / 2 }, (_, i) => fromUtm([v[2 * i], v[2 * i + 1]]));
    });
    return [{ rings, height: heightOfFloors(floors), source: "catastro" as const }];
  });
}

async function osm() {
  if (cached) return surroundingsFromOverpass(JSON.parse(readFileSync(cached, "utf8")));
  const response = await fetch("https://overpass-api.de/api/interpreter", {
    method: "POST", headers: HEADERS, body: new URLSearchParams({ data: surroundingsQuery(bbox) }),
  });
  if (!response.ok) throw new Error(`Overpass respondió ${response.status}`);
  return surroundingsFromOverpass(await response.json());
}

const [parts, { trees }] = await Promise.all([catastro(), osm()]);
if (!parts.length) throw new Error("El Catastro no tiene edificios en esa zona.");
const out = packSurroundings(bbox, parts, trees);
const text = JSON.stringify(out);
writeFileSync(`public/surroundings/${name}.json`, text);
console.log(`${name}: ${out.buildings.length} partes de edificio, ${trees.length} árboles, ${Math.round(text.length / 1024)} KB`);
