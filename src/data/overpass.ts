import { extractFromOverpass, overpassQuery, type OsmExtract } from "../core/network/osm";
import { storage } from "./storage";

export type Bbox = OsmExtract["bbox"];

const MIRRORS = import.meta.env.VITE_OVERPASS_URL ? [import.meta.env.VITE_OVERPASS_URL] : [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.private.coffee/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
];
const MAX_AGE = 30 * 24 * 3600 * 1000;
const TIMEOUT = 35_000;
/** Lado máximo de la zona, en metros: por encima, ni Overpass ni la simulación van fluidos. */
export const MAX_SIDE = 1800;

/** Recorta un encuadre a la zona máxima, manteniendo el centro. */
export function limitArea([s, w, n, e]: Bbox): Bbox {
  const lat = (s + n) / 2;
  const lon = (w + e) / 2;
  const halfLat = Math.min((n - s) / 2, MAX_SIDE / 2 / 111_320);
  const halfLon = Math.min((e - w) / 2, MAX_SIDE / 2 / (111_320 * Math.cos((lat * Math.PI) / 180)));
  const round = (x: number) => Math.round(x * 1e4) / 1e4;
  return [round(lat - halfLat), round(lon - halfLon), round(lat + halfLat), round(lon + halfLon)];
}

/** Calles de una zona, de la caché local si ya se descargaron hace poco. */
export async function loadArea(bbox: Bbox): Promise<OsmExtract> {
  // El prefijo cambia cuando el extracto trae datos nuevos (v2: pasos y vías ciclistas).
  const key = `v2:${bbox.join(",")}`;
  const cached = await storage.get<{ savedAt: number; extract: OsmExtract }>("areas", key);
  if (cached && Date.now() - cached.savedAt < MAX_AGE) return cached.extract;
  try {
    const extract = await download(bbox);
    await storage.set("areas", key, { savedAt: Date.now(), extract });
    return extract;
  } catch (e) {
    if (cached) return cached.extract; // Mejor un mapa de hace un mes que ninguno.
    throw e;
  }
}

async function download(bbox: Bbox): Promise<OsmExtract> {
  const extract = extractFromOverpass(await askOverpass(overpassQuery(bbox)), bbox);
  if (!extract.ways.length) throw new Error("No hay calles para coches en esa zona.");
  return extract;
}

/** Prueba los espejos por orden hasta que uno responda bien. */
export async function askOverpass(query: string) {
  for (const url of MIRRORS) {
    try {
      const response = await fetch(url, {
        method: "POST", body: new URLSearchParams({ data: query }), signal: AbortSignal.timeout(TIMEOUT),
      });
      if (!response.ok) continue;
      // Algunos espejos devuelven 200 con una página de error o un «remark».
      const json = JSON.parse(await response.text());
      if (typeof json.remark === "string" && json.remark.includes("error")) continue;
      return json;
    } catch {
      continue;
    }
  }
  throw new Error("Los servidores de OpenStreetMap no responden. Prueba otra vez en un minuto.");
}
