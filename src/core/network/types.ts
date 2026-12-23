import type { Polyline } from "../geometry/polyline";
import type { Projection } from "../geometry/projection";
import type { LngLat, Vec } from "../geometry/vector";
import type { RoadSign } from "./signs";

export type ControlKind = "none" | "yield" | "stop" | "signal";
export type Turn = "straight" | "left" | "right" | "uturn";

/** Regulación del final de un tramo: qué debe respetar quien llega al cruce. */
export interface ApproachControl {
  kind: ControlKind;
  /** De dónde sale: etiqueta de OSM, deducida por la norma o puesta a mano. */
  source: "osm" | "inferred" | "user";
  controllerId?: string;
  phase?: number;
}

export interface Edge {
  id: string;
  wayId: number;
  from: string;
  to: string;
  name: string;
  highway: string;
  /** Importancia de la vía; decide quién cede cuando no hay señal. */
  rank: number;
  speedLimit: number;
  lanes: Lane[];
  length: number;
  roundaboutId?: string;
  /** Tramo corto entre dos nudos del mismo cruce con semáforos. */
  internal: boolean;
  control: ApproachControl;
  headingIn: number;
  headingOut: number;
  turnLanes?: Turn[][];
  /** Las bicis circulan por la calzada. */
  bicycles: boolean;
}

/** Carril; el índice 0 es el de la derecha. */
export interface Lane {
  id: string;
  edge: Edge;
  index: number;
  width: number;
  path: Polyline;
  outgoing: Connector[];
  incoming: Connector[];
  crossings: PathCrossing[];
}

/** Trayectoria que une dos carriles a través de un cruce. */
export interface Connector {
  id: string;
  nodeId: string;
  from: Lane;
  to: Lane;
  turn: Turn;
  path: Polyline;
  /** El carril desaparece y hay que incorporarse a otro. */
  laneDrop: boolean;
  conflicts: Conflict[];
  crossings: PathCrossing[];
}

/** Punto en el que un carril o un giro corta un paso de peatones o una vía ciclista. */
export interface PathCrossing {
  path: VulnerablePath;
  /** Posición en el carril o conector y en el trayecto del peatón o ciclista. */
  s: number;
  u: number;
}

/** Donde el peatón o el ciclista decide si cruza la calzada. */
export interface Gate {
  /** Borde en el que se espera y punto en el que se ha terminado de cruzar. */
  u: number;
  until: number;
  /** Fases de los coches que deben estar en rojo; vacío si no hay semáforo. */
  phases: { controllerId: string; phase: number }[];
}

/** Trayecto en un solo sentido: un paso de peatones o una vía ciclista. */
export interface VulnerablePath {
  id: string;
  kind: "pedestrian" | "cyclist";
  line: Polyline;
  zones: { u: number; s: number; lane?: Lane; connector?: Connector }[];
  gates: Gate[];
  /** Falso si sus semáforos nunca dejan tiempo para cruzar o no toca la calzada. */
  usable: boolean;
}

/** Zona en la que dos trayectorias de un cruce se pisan. */
export interface Conflict {
  other: Connector;
  start: number;
  end: number;
  otherStart: number;
  otherEnd: number;
  merge: boolean;
}

export interface Junction {
  id: string;
  position: Vec;
  incoming: Edge[];
  outgoing: Edge[];
  connectors: Connector[];
}

export interface Roundabout {
  id: string;
  center: Vec;
  radius: number;
}

export interface SignalTiming {
  green: number[];
  yellow: number;
  allRed: number;
  offset: number;
}

export interface SignalControllerSpec {
  id: string;
  position: Vec;
  timing: SignalTiming;
  /** Tramos regulados por cada fase. */
  phases: string[][];
}

export interface RoadNetwork {
  projection: Projection;
  bounds: [LngLat, LngLat];
  edges: Map<string, Edge>;
  lanes: Lane[];
  junctions: Map<string, Junction>;
  roundabouts: Map<string, Roundabout>;
  controllers: Map<string, SignalControllerSpec>;
  vulnerable: VulnerablePath[];
  signs: RoadSign[];
  /** Falso si las señales se han deducido de las reglas de OSM. */
  surveyedSigns: boolean;
}

/** Cambios del usuario sobre lo que dice OSM. */
export interface NetworkOverrides {
  controls?: Record<string, ControlKind>;
  timings?: Record<string, Partial<SignalTiming>>;
}
