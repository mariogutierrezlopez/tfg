import type { LngLat } from "../geometry/vector";
import type { NetworkOverrides } from "../network/types";
import type { OsmExtract } from "../network/osm";
import type { VehicleTypeId, Weather } from "../vehicle/types";

export interface VehicleSpec {
  id: string;
  name: string;
  type: VehicleTypeId;
  driver: string;
  origin: LngLat;
  destination: LngLat;
  /** Segundo de la simulación en el que sale. */
  departAt: number;
  initialSpeed?: number;
  /** Velocidad que no quiere superar, km/h. */
  cruiseSpeed?: number;
  /** Si es false, el modelo conduce sin red de seguridad y puede cometer infracciones. */
  supervised: boolean;
  color: string;
}

export interface TrafficSpec {
  /** Vehículos por hora que entran en la zona, en total. */
  flow: number;
  driver: string;
  maxVehicles: number;
}

export interface Scenario {
  format: "tfg-sim/scenario@1";
  id: string;
  name: string;
  description: string;
  /** Red incluida en el fichero, o ruta a un extracto que se sirve con la aplicación. */
  network: { extract: OsmExtract } | { url: string };
  overrides: NetworkOverrides;
  vehicles: VehicleSpec[];
  traffic: TrafficSpec;
  weather: Weather;
  seed: number;
  /** Encuadre inicial del mapa. */
  view?: { center: LngLat; zoom: number };
}
