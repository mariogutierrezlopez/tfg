import { parseLegacyCsv, parseScenario, emptyScenario } from "../core/scenario/io";
import type { OsmExtract } from "../core/network/osm";
import type { Scenario } from "../core/scenario/types";
import { limitArea, loadArea, type Bbox } from "./overpass";

export interface GalleryItem {
  id: string;
  name: string;
  description: string;
}

const asset = (path: string) => `${import.meta.env.BASE_URL}${path}`;

async function fetchJson(path: string): Promise<unknown> {
  const response = await fetch(asset(path));
  if (!response.ok) throw new Error(`No se pudo abrir ${path} (${response.status}).`);
  return response.json();
}

export const loadGallery = () => fetchJson("scenarios/index.json") as Promise<GalleryItem[]>;
export const loadScenario = async (id: string) => parseScenario(await fetchJson(`scenarios/${id}.json`));

export async function resolveNetwork(scenario: Scenario): Promise<OsmExtract> {
  return "extract" in scenario.network ? scenario.network.extract : ((await fetchJson(scenario.network.url)) as OsmExtract);
}

export async function scenarioFromArea(bbox: Bbox): Promise<Scenario> {
  const extract = await loadArea(limitArea(bbox));
  return emptyScenario(extract, mainStreet(extract) ?? "Zona nueva");
}

/** Nombre de la calle con más tramos, para reconocer la zona de un vistazo. */
function mainStreet(extract: OsmExtract): string | undefined {
  const count = new Map<string, number>();
  for (const { tags } of extract.ways) if (tags.name) count.set(tags.name, (count.get(tags.name) ?? 0) + 1);
  return [...count].sort((a, b) => b[1] - a[1])[0]?.[0];
}

/** Abre un escenario guardado (.json) o uno de la primera versión del simulador (.csv). */
export async function scenarioFromFile(file: File): Promise<Scenario> {
  const text = await file.text();
  const name = file.name.replace(/\.\w+$/, "");
  if (file.name.toLowerCase().endsWith(".csv")) {
    const { vehicles, bbox } = parseLegacyCsv(text);
    const scenario = emptyScenario(await loadArea(limitArea(bbox)), name);
    return { ...scenario, vehicles, traffic: { ...scenario.traffic, flow: 0 } };
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`«${file.name}» no es un JSON válido.`);
  }
  return parseScenario(json);
}
