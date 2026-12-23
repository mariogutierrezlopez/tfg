import type { Turn } from "./types";

type Tags = Record<string, string>;

const RANK: Record<string, number> = {
  motorway: 8, trunk: 7, primary: 6, secondary: 5, tertiary: 4, unclassified: 3, residential: 2, living_street: 1,
};

/** Los ramales (_link) quedan medio punto por debajo de su vía: ceden al incorporarse. */
export function roadRank(highway: string): number {
  const base = highway.replace("_link", "");
  return (RANK[base] ?? 2) - (highway.endsWith("_link") ? 0.5 : 0);
}

export function isOneway(tags: Tags): 1 | -1 | 0 {
  if (tags.oneway === "-1" || tags.oneway === "reverse") return -1;
  if (tags.oneway === "yes" || tags.oneway === "1" || tags.oneway === "true") return 1;
  if (tags.oneway === "no") return 0;
  const implied = isRoundabout(tags) || tags.highway === "motorway" || tags.highway === "motorway_link";
  return implied ? 1 : 0;
}

export const isRoundabout = (tags: Tags) => tags.junction === "roundabout" || tags.junction === "circular";

/** Calles en las que la bici comparte calzada: ciclocarriles y carriles bici pintados. */
export function allowsBicycles(tags: Tags, direction: "forward" | "backward"): boolean {
  const side = direction === "forward" ? "right" : "left";
  const keys = ["cycleway", "cycleway:both", `cycleway:${side}`];
  if (isOneway(tags) !== 0) keys.push("cycleway:left");
  return keys.some((k) => ["shared_lane", "lane", "share_busway"].includes(tags[k]));
}

const int = (v?: string) => {
  const n = Number.parseInt(v ?? "", 10);
  return Number.isFinite(n) && n > 0 ? Math.min(n, 7) : undefined;
};

export function laneCounts(tags: Tags, oneway: boolean): { forward: number; backward: number } {
  const total = int(tags.lanes);
  if (oneway) {
    const byDefault = ["motorway", "trunk"].includes(tags.highway) ? 2 : 1;
    return { forward: total ?? int(tags["lanes:forward"]) ?? byDefault, backward: 0 };
  }
  const f = int(tags["lanes:forward"]);
  const b = int(tags["lanes:backward"]);
  if (f && b) return { forward: f, backward: b };
  if (total && total > 1) {
    if (f) return { forward: f, backward: Math.max(1, total - f) };
    if (b) return { forward: Math.max(1, total - b), backward: b };
    return { forward: Math.ceil(total / 2), backward: Math.floor(total / 2) };
  }
  return { forward: f ?? 1, backward: b ?? 1 };
}

/**
 * Límite en m/s. Sin señal en OSM se aplica el Reglamento General de
 * Circulación: en ciudad 20, 30 o 50 km/h según el número de carriles por sentido.
 */
export function speedLimit(tags: Tags, direction: "forward" | "backward", lanesPerDirection: number): number {
  const raw = tags[`maxspeed:${direction}`] ?? tags.maxspeed;
  const value = Number.parseFloat(raw ?? "");
  if (Number.isFinite(value) && value > 0) return raw!.includes("mph") ? value * 0.44704 : value / 3.6;
  if (raw === "ES:urban") return 50 / 3.6;
  if (raw === "ES:rural") return 90 / 3.6;
  if (raw === "ES:motorway") return 120 / 3.6;
  switch (tags.highway) {
    case "motorway": return 120 / 3.6;
    case "trunk": return 90 / 3.6;
    case "motorway_link":
    case "trunk_link": return 60 / 3.6;
    case "living_street": return 20 / 3.6;
    case "primary":
    case "secondary": return 50 / 3.6;
    default: return (lanesPerDirection > 1 ? 50 : 30) / 3.6;
  }
}

/** Convierte "left|through|through;right" (de izquierda a derecha) en giros por carril, 0 = derecha. */
export function parseTurnLanes(raw: string | undefined, lanes: number): Turn[][] | undefined {
  if (!raw) return undefined;
  const parts = raw.split("|");
  if (parts.length !== lanes) return undefined;
  return parts.reverse().map((lane) => {
    const turns = new Set<Turn>();
    for (const t of lane.split(";")) {
      if (t.startsWith("merge")) continue;
      if (t.includes("left")) turns.add("left");
      else if (t.includes("right")) turns.add("right");
      else if (t === "through") turns.add("straight");
      else if (t === "reverse") turns.add("uturn");
    }
    return [...turns];
  });
}
