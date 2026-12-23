import type { LngLat } from "../geometry/vector";
import type { Demand } from "../calibration/demand";
import type { NetworkOverrides } from "../network/types";
import type { OsmExtract } from "../network/osm";
import type { Detector } from "../simulation/monitor";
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
  /** Peatones y ciclistas por hora en toda la zona. Son un supuesto: no hay recuentos abiertos por cruce. */
  pedestrians?: number;
  cyclists?: number;
  /** Rutas y su peso. Si falta, los viajes se sortean según la importancia de las calles. */
  demand?: Demand;
  /** Si es false, el tráfico conduce sin supervisor. Por defecto, true. */
  supervised?: boolean;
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
  /** Puntos de aforo puestos en el mapa. */
  detectors?: Detector[];
  /** Encuadre inicial del mapa. */
  view?: { center: LngLat; zoom: number };
}
