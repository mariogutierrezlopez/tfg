import type { Polyline } from "../geometry/polyline";
import type { Projection } from "../geometry/projection";
import type { LngLat, Vec } from "../geometry/vector";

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
}

/** Cambios del usuario sobre lo que dice OSM. */
export interface NetworkOverrides {
  controls?: Record<string, ControlKind>;
  timings?: Record<string, Partial<SignalTiming>>;
}
