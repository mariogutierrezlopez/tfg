import type { OsmExtract } from "../core/network/osm";
import type { Scenario } from "../core/scenario/types";
import { packSurroundings, surroundingsFromOverpass, surroundingsQuery, type Surroundings } from "../core/scene/surroundings";
import { askOverpass } from "./overpass";
import { storage } from "./storage";

const MAX_AGE = 30 * 24 * 3600 * 1000;

/** Edificios y árboles: los de la galería vienen con la web; los de una zona nueva se piden a OpenStreetMap. */
export async function loadSurroundings(scenario: Scenario): Promise<Surroundings> {
  if ("url" in scenario.network) {
    const response = await fetch(`${import.meta.env.BASE_URL}${scenario.network.url.replace("networks/", "surroundings/")}`);
    if (response.ok) return (await response.json()) as Surroundings;
    throw new Error("No se han podido abrir los edificios de esta zona.");
  }
  return forArea(scenario.network.extract.bbox);
}

async function forArea(bbox: OsmExtract["bbox"]): Promise<Surroundings> {
  const key = `surroundings:${bbox.join(",")}`;
  const cached = await storage.get<{ savedAt: number; data: Surroundings }>("areas", key);
  if (cached && Date.now() - cached.savedAt < MAX_AGE) return cached.data;
  const { buildings, trees } = surroundingsFromOverpass(await askOverpass(surroundingsQuery(bbox)));
  const data = packSurroundings(bbox, buildings, trees);
  await storage.set("areas", key, { savedAt: Date.now(), data });
  return data;
}
