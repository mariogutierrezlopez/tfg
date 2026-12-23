import type { LngLat } from "../geometry/vector";

/** Extracto mínimo de OpenStreetMap: lo que se guarda en caché y en los escenarios. */
export interface OsmExtract {
  format: "tfg-sim/osm@1";
  /** [sur, oeste, norte, este] */
  bbox: [number, number, number, number];
  nodes: { id: number; lat: number; lon: number; tags?: Record<string, string> }[];
  ways: { id: number; nodes: number[]; tags: Record<string, string> }[];
  /** Vías ciclistas segregadas; no están en los extractos antiguos. */
  cycleways?: { id: number; nodes: number[]; tags: Record<string, string> }[];
  restrictions: { kind: string; from: number; via: number; to: number }[];
  /** Señales verticales de un inventario oficial: [código, longitud, latitud]. Si falta, se deducen de las reglas. */
  signs?: [string, number, number][];
}

const DRIVABLE =
  "motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|" +
  "motorway_link|trunk_link|primary_link|secondary_link|tertiary_link";

const WAY_TAGS = [
  "highway", "name", "ref", "oneway", "junction", "maxspeed", "maxspeed:forward", "maxspeed:backward",
  "lanes", "lanes:forward", "lanes:backward", "turn:lanes", "turn:lanes:forward", "turn:lanes:backward",
  "width", "layer", "cycleway", "cycleway:both", "cycleway:right", "cycleway:left",
];
const NODE_TAGS = ["highway", "direction", "traffic_signals:direction", "stop", "crossing", "crossing:signals"];

export function overpassQuery([s, w, n, e]: OsmExtract["bbox"]): string {
  return (
    `[out:json][timeout:60];(way["highway"~"^(${DRIVABLE})$"](${s},${w},${n},${e});way["highway"="cycleway"](${s},${w},${n},${e});)->.w;` +
    `.w out body qt;node(w.w);out body qt;rel(bw.w)["type"="restriction"];out body qt;`
  );
}

const pick = (tags: Record<string, string> | undefined, keys: string[]) => {
  const out: Record<string, string> = {};
  for (const k of keys) if (tags?.[k] !== undefined) out[k] = tags[k];
  return out;
};

interface OverpassElement {
  type: "node" | "way" | "relation";
  id: number;
  lat?: number;
  lon?: number;
  nodes?: number[];
  tags?: Record<string, string>;
  members?: { type: string; ref: number; role: string }[];
}

export function extractFromOverpass(
  response: { elements: OverpassElement[] },
  bbox: OsmExtract["bbox"],
): OsmExtract {
  const extract: OsmExtract = { format: "tfg-sim/osm@1", bbox, nodes: [], ways: [], cycleways: [], restrictions: [] };
  for (const el of response.elements) {
    if (el.type === "node") {
      const tags = pick(el.tags, NODE_TAGS);
      const relevant = ["traffic_signals", "stop", "give_way", "crossing"].includes(tags.highway);
      extract.nodes.push({ id: el.id, lat: el.lat!, lon: el.lon!, ...(relevant && { tags }) });
    } else if (el.type === "way") {
      if (el.tags?.area === "yes" || el.tags?.access === "no") continue;
      const list = el.tags?.highway === "cycleway" ? extract.cycleways! : extract.ways;
      list.push({ id: el.id, nodes: el.nodes!, tags: pick(el.tags, WAY_TAGS) });
    } else {
      const member = (role: string, type: string) =>
        el.members?.find((m) => m.role === role && m.type === type)?.ref;
      const [from, via, to] = [member("from", "way"), member("via", "node"), member("to", "way")];
      if (from && via && to && el.tags?.restriction) {
        extract.restrictions.push({ kind: el.tags.restriction, from, via, to });
      }
    }
  }
  return extract;
}

export function bboxCenter([s, w, n, e]: OsmExtract["bbox"]): LngLat {
  return [(w + e) / 2, (s + n) / 2];
}
