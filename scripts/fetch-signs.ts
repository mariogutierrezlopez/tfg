/**
 * Añade a una red de Madrid las señales verticales del inventario municipal.
 *   npm run signs:fetch -- <red> [inventario.csv]
 * Origen de los datos: Ayuntamiento de Madrid, CC BY 4.0. Solo cubre el municipio de Madrid.
 */
import { readFileSync, writeFileSync } from "node:fs";
import type { OsmExtract } from "../src/core/network/osm";
import { catalogueCode } from "../src/core/scene/signs";
import { fromUtm, toUtm } from "./utm";

const DATASET = "https://datos.madrid.es/dataset/300273-0-senales-verticales/resource/300273-1-senales-verticales-csv/download/senalizacion-vertical-10-07-2026.csv";
const [name, cached] = process.argv.slice(2);
if (!name) throw new Error("Uso: npm run signs:fetch -- <red> [inventario.csv]");
const path = `public/networks/${name}.json`;
const extract = JSON.parse(readFileSync(path, "utf8")) as OsmExtract;
const [south, west, north, east] = extract.bbox;

let bytes: ArrayBuffer | Uint8Array;
if (cached) bytes = readFileSync(cached);
else {
  const response = await fetch(DATASET, { headers: { "User-Agent": "traffic-simulator-script" } });
  if (!response.ok) throw new Error(`El Ayuntamiento respondió ${response.status}`);
  bytes = await response.arrayBuffer();
}

// Las esquinas de la zona no forman un rectángulo exacto en UTM: se filtra con margen y luego en grados.
const [x0, y0] = toUtm([west, south]);
const [x1, y1] = toUtm([east, north]);
const signs = new Map<string, [string, number, number]>();
const skipped = new Map<string, number>();
for (const line of new TextDecoder("latin1").decode(bytes).split(/\r?\n/).slice(1)) {
  const f = line.split(";");
  const [x, y] = [Number(f[0]), Number(f[1])];
  // Las vigentes llevan como fecha de baja el 31-12-9999.
  if (!(x > x0 - 50 && x < x1 + 50 && y > y0 - 50 && y < y1 + 50) || !f[3]?.startsWith("31/12/99")) continue;
  const [lng, lat] = fromUtm([x, y]).map((v) => Math.round(v * 1e6) / 1e6);
  if (lng < west || lng > east || lat < south || lat > north) continue;
  const code = catalogueCode(f[9]);
  if (!code) skipped.set(f[9], (skipped.get(f[9]) ?? 0) + 1);
  // El inventario repite alguna señal al renovarla.
  else signs.set(`${code}|${Math.round(x)}|${Math.round(y)}`, [code, lng, lat]);
}
if (!signs.size) throw new Error("El inventario no tiene señales en esa zona: solo cubre el municipio de Madrid.");
extract.signs = [...signs.values()].sort((a, b) => a[0].localeCompare(b[0]) || a[1] - b[1] || a[2] - b[2]);
writeFileSync(path, JSON.stringify(extract));
console.log(`${path}: ${signs.size} señales. Sin dibujo propio: ${[...skipped.values()].reduce((a, b) => a + b, 0)}`);
