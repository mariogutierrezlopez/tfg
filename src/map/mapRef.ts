import type { Map } from "maplibre-gl";

/** El mapa activo, para que el buscador y los paneles puedan moverlo. */
export const mapRef: { current: Map | null } = { current: null };
