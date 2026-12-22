import type { LngLat } from "../core/geometry/vector";

export interface Place {
  name: string;
  detail: string;
  center: LngLat;
}

interface PhotonFeature {
  geometry: { coordinates: LngLat };
  properties: Record<string, string | undefined>;
}

const PHOTON = import.meta.env.VITE_PHOTON_URL || "https://photon.komoot.io/api/";

/** Buscador Photon, gratuito y basado en OpenStreetMap. Da prioridad a lo cercano a `near`. */
export async function searchPlaces(query: string, near: LngLat | null, signal: AbortSignal): Promise<Place[]> {
  const params = new URLSearchParams({ q: query, limit: "6" });
  if (near) {
    params.set("lon", near[0].toFixed(2));
    params.set("lat", near[1].toFixed(2));
    // Solo una pista: quien escribe otra ciudad quiere ir allí.
    params.set("location_bias_scale", "0.1");
    params.set("zoom", "8");
  }
  const response = await fetch(`${PHOTON}?${params}`, { signal });
  if (!response.ok) throw new Error(`El buscador respondió ${response.status}`);
  const { features } = (await response.json()) as { features: PhotonFeature[] };
  return features.map(({ geometry, properties: p }) => {
    const name = p.name ?? [p.street, p.housenumber].filter(Boolean).join(" ");
    const detail = [p.district, p.city ?? p.county, p.country].filter((x) => x && x !== name);
    return { name: name || detail[0]!, detail: [...new Set(detail)].join(", "), center: geometry.coordinates };
  });
}
