/**
 * Descarga una zona de OpenStreetMap y la guarda lista para un escenario.
 *   npm run scenario:fetch -- <nombre> <sur,oeste,norte,este> [respuesta-overpass.json]
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { extractFromOverpass, overpassQuery, type OsmExtract } from "../src/core/network/osm";

const [name, box, file] = process.argv.slice(2);
const bbox = box?.split(",").map(Number) as OsmExtract["bbox"];
if (!name || bbox?.length !== 4 || bbox.some(Number.isNaN)) {
  console.error("Uso: npm run scenario:fetch -- <nombre> <sur,oeste,norte,este> [respuesta.json]");
  process.exit(1);
}

const json = file
  ? JSON.parse(readFileSync(file, "utf8"))
  : await fetch("https://overpass-api.de/api/interpreter", {
      method: "POST",
      headers: { "User-Agent": "traffic-simulator-script" },
      body: new URLSearchParams({ data: overpassQuery(bbox) }),
    }).then((r) => {
      if (!r.ok) throw new Error(`Overpass respondió ${r.status}`);
      return r.json();
    });
const extract = extractFromOverpass(json, bbox);
if (!extract.ways.length) throw new Error("No hay calles en esa zona.");
mkdirSync("public/networks", { recursive: true });
writeFileSync(`public/networks/${name}.json`, JSON.stringify(extract));
console.log(`public/networks/${name}.json: ${extract.ways.length} calles, ${extract.nodes.length} nodos`);
