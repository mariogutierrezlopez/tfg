import type { VehicleTypeId } from "../vehicle/types";
import { SIGNS, type SignCode } from "./signs";

/** Piezas que se encienden: cada una ocupa un bit del estado de luces de un objeto. */
export const LIGHT = { brake: 1, left: 2, right: 4, red: 8, yellow: 16, green: 32 } as const;

/**
 * Prisma recto de base convexa. `profile` da la base en sentido antihorario en
 * los otros dos ejes: (x, z) si el eje es y, (y, z) si es x y (x, y) si es z.
 * El origen está en el suelo, x hacia delante y z hacia arriba, en metros.
 */
export interface Part {
  axis: "x" | "y" | "z";
  profile: [number, number][];
  from: number;
  to: number;
  /** «paint» toma el color de cada objeto. */
  color: string;
  light?: number;
  /** Solo se dibuja de cerca, y ni el lidar ni las cajas lo tienen en cuenta. */
  detail?: boolean;
}

export type ShapeId = VehicleTypeId | "pedestrian" | "signal" | "stop" | "yield" | "tree" | SignCode;

const GLASS = "#26323d";
const TYRE = "#1d2126";
const METAL = "#7b858f";
const SKIN = "#c99a7a";

const rect = (a0: number, a1: number, b0: number, b1: number): [number, number][] => [[a0, b0], [a1, b0], [a1, b1], [a0, b1]];
const box = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, color: string, extra: Partial<Part> = {}): Part =>
  ({ axis: "y", profile: rect(x0, x1, z0, z1), from: y0, to: y1, color, ...extra });
const ngon = (n: number, ca: number, cb: number, r: number, turn = Math.PI / n): [number, number][] =>
  Array.from({ length: n }, (_, i) => [ca + r * Math.cos(turn + (2 * Math.PI * i) / n), cb + r * Math.sin(turn + (2 * Math.PI * i) / n)]);
const wheel = (x: number, y0: number, y1: number, r: number): Part => ({ axis: "y", profile: ngon(8, x, r, r), from: y0, to: y1, color: TYRE });
const wheels = (xs: number[], half: number, width: number, r: number) =>
  xs.flatMap((x) => [wheel(x, half - width, half, r), wheel(x, -half, -half + width, r)]);

/** Pilotos de freno, intermitentes y faros en las cuatro esquinas. */
function lamps(front: number, rear: number, half: number, z0: number, z1: number): Part[] {
  const w = Math.min(0.34, half * 0.4);
  const out: Part[] = [];
  for (const side of [1, -1]) {
    const y = (a: number, b: number): [number, number] => (side > 0 ? [half - b, half - a] : [-half + a, -half + b]);
    const lamp = (x0: number, x1: number, [y0, y1]: [number, number], color: string, light?: number) =>
      out.push(box(x0, x1, y0, y1, z0, z1, color, { detail: true, light }));
    lamp(rear - 0.03, rear + 0.05, y(0.04 + w * 0.45, 0.04 + w), "#ff2a1f", LIGHT.brake);
    lamp(rear - 0.03, rear + 0.05, y(0.02, 0.02 + w * 0.42), "#ffa011", side > 0 ? LIGHT.left : LIGHT.right);
    lamp(front - 0.12, front + 0.02, y(0.02, 0.02 + w * 0.35), "#ffa011", side > 0 ? LIGHT.left : LIGHT.right);
    lamp(front - 0.12, front + 0.02, y(0.04 + w * 0.4, 0.04 + w), "#f4f6ee");
  }
  return out;
}

/** Torso, cabeza y piernas de quien monta en moto o en bici. */
const rider = (x: number, seat: number, clothes: string, helmet: string): Part[] => [
  { axis: "y", profile: [[x - 0.2, seat], [x + 0.12, seat], [x + 0.38, seat + 0.5], [x + 0.1, seat + 0.58]], from: -0.2, to: 0.2, color: clothes },
  { axis: "y", profile: [[x - 0.05, seat - 0.5], [x + 0.12, seat - 0.5], [x + 0.32, seat], [x - 0.1, seat + 0.05]], from: -0.19, to: 0.19, color: "#2f3a48" },
  { axis: "z", profile: ngon(8, x + 0.28, 0, 0.13), from: seat + 0.58, to: seat + 0.84, color: helmet },
];

const LAMP = (z: number, color: string, light: number): Part => ({ axis: "x", profile: ngon(8, 0, z, 0.1), from: 0.13, to: 0.16, color, light });
const pole = (height: number): Part => ({ axis: "z", profile: ngon(6, 0, 0, 0.06), from: 0, to: height, color: METAL });

/** Poste, placa y dibujo de una señal, mirando hacia x. */
const signParts = (code: SignCode): Part[] => {
  const [base, ...layers] = SIGNS[code].layers;
  const plate = (points: [number, number][], from: number, to: number, color: string, extra: Partial<Part> = {}): Part =>
    ({ axis: "x", profile: points.map(([a, b]) => [a, b + 2.5]), from, to, color, ...extra });
  return [
    pole(2.5), plate(base.points, 0.045, 0.055, METAL), plate(base.points, 0.055, 0.075, base.color),
    ...layers.map((l, i) => plate(l.points, 0.075, 0.08 + i * 0.004, l.color, { detail: true })),
  ];
};

/** Modelos low-poly. La misma definición sirve para dibujar, para el lidar y para las cajas. */
export const SHAPES = {
  ...Object.fromEntries((Object.keys(SIGNS) as SignCode[]).map((code) => [code, signParts(code)])),
  car: [
    { axis: "y", profile: [[-2.2, 0.32], [2.15, 0.32], [2.25, 0.55], [2.1, 0.76], [0.95, 0.92], [-2.15, 0.96], [-2.25, 0.7]], from: -0.91, to: 0.91, color: "paint" },
    { axis: "y", profile: [[-1.95, 0.94], [0.98, 0.9], [0.22, 1.38], [-1.35, 1.4]], from: -0.78, to: 0.78, color: GLASS },
    { axis: "y", profile: [[-1.42, 1.36], [0.28, 1.34], [0.12, 1.43], [-1.3, 1.45]], from: -0.76, to: 0.76, color: "paint" },
    ...wheels([1.36, -1.29], 0.92, 0.22, 0.33),
    ...lamps(2.2, -2.23, 0.91, 0.6, 0.78),
    box(-2.27, -2.2, -0.26, 0.26, 0.45, 0.56, "#eef1f3", { detail: true }),
    // Montantes: sin ellos la cabina parece una burbuja.
    { axis: "y", profile: [[-0.55, 0.93], [-0.45, 0.93], [-0.47, 1.38], [-0.55, 1.38]], from: -0.795, to: 0.795, color: "paint", detail: true },
  ],
  van: [
    { axis: "y", profile: [[-2.7, 0.36], [2.65, 0.36], [2.75, 0.85], [2.55, 1.18], [1.55, 2.02], [-2.65, 2.14], [-2.75, 1.9]], from: -1, to: 1, color: "paint" },
    ...wheels([1.7, -1.6], 1.01, 0.24, 0.36),
    ...lamps(2.66, -2.73, 1, 0.75, 1),
    { axis: "y", profile: [[1.72, 1.92], [2.52, 1.24], [2.56, 1.27], [1.74, 1.96]], from: -0.88, to: 0.88, color: GLASS, detail: true },
    box(0.75, 1.6, 0.995, 1.015, 1.2, 1.75, GLASS, { detail: true }), box(0.75, 1.6, -1.015, -0.995, 1.2, 1.75, GLASS, { detail: true }),
    box(-2.77, -2.7, -0.75, 0.75, 1.35, 1.85, GLASS, { detail: true }),
  ],
  truck: [
    box(-4.4, 4.3, -1, 1, 0.5, 0.95, "#3c444d"),
    { axis: "y", profile: [[2.55, 0.6], [4.4, 0.6], [4.5, 1.2], [4.2, 2.75], [2.55, 2.85]], from: -1.2, to: 1.2, color: "paint" },
    box(-4.5, 2.4, -1.25, 1.25, 0.95, 3.35, "#e4e7ea"),
    ...wheels([3.4, -1.4, -2.7], 1.2, 0.3, 0.48),
    ...lamps(4.42, -4.46, 1.15, 0.65, 0.92),
    { axis: "y", profile: [[4.25, 1.6], [4.44, 1.6], [4.28, 2.45], [4.1, 2.45]], from: -1.05, to: 1.05, color: GLASS, detail: true },
    box(3.1, 4, 1.195, 1.215, 1.55, 2.4, GLASS, { detail: true }), box(3.1, 4, -1.215, -1.195, 1.55, 2.4, GLASS, { detail: true }),
  ],
  bus: [
    { axis: "y", profile: [[-5.7, 0.35], [5.65, 0.35], [5.75, 0.9], [5.6, 2.95], [5.3, 3.1], [-5.6, 3.1], [-5.75, 2.9]], from: -1.25, to: 1.25, color: "paint" },
    ...wheels([3.1, -2.7], 1.26, 0.3, 0.48),
    ...lamps(5.68, -5.74, 1.25, 0.75, 1.05),
    box(-5.2, 5.1, 1.245, 1.265, 1.35, 2.45, GLASS, { detail: true }), box(-5.2, 5.1, -1.265, -1.245, 1.35, 2.45, GLASS, { detail: true }),
    { axis: "y", profile: [[5.6, 1.2], [5.76, 1.2], [5.66, 2.6], [5.5, 2.6]], from: -1.1, to: 1.1, color: GLASS, detail: true },
    box(-5.78, -5.7, -0.9, 0.9, 1.7, 2.5, GLASS, { detail: true }),
  ],
  motorcycle: [
    wheel(0.72, -0.07, 0.07, 0.31), wheel(-0.72, -0.08, 0.08, 0.31),
    { axis: "y", profile: [[-0.6, 0.4], [0.45, 0.4], [0.62, 0.85], [0.35, 1], [-0.85, 0.85]], from: -0.16, to: 0.16, color: "paint" },
    box(0.48, 0.56, -0.36, 0.36, 0.98, 1.04, TYRE, { detail: true }),
    ...rider(-0.2, 0.84, "#39424d", "paint"),
    ...lamps(0.62, -0.84, 0.17, 0.7, 0.82),
  ],
  bicycle: [
    wheel(0.56, -0.03, 0.03, 0.34), wheel(-0.52, -0.03, 0.03, 0.34),
    { axis: "y", profile: [[-0.5, 0.33], [0, 0.3], [0.42, 0.82], [-0.2, 0.86]], from: -0.03, to: 0.03, color: "#39424d" },
    box(0.4, 0.46, -0.28, 0.28, 0.98, 1.02, TYRE, { detail: true }),
    ...rider(-0.16, 0.92, "paint", "#e8ecef"),
  ],
  pedestrian: [
    box(-0.1, 0.12, 0.02, 0.18, 0, 0.84, "#2f3a48"), box(-0.12, 0.1, -0.18, -0.02, 0, 0.84, "#2f3a48"),
    { axis: "x", profile: [[-0.2, 0.82], [0.2, 0.82], [0.25, 1.4], [0.12, 1.48], [-0.12, 1.48], [-0.25, 1.4]], from: -0.13, to: 0.13, color: "paint" },
    { axis: "z", profile: ngon(8, 0.01, 0, 0.11), from: 1.48, to: 1.74, color: SKIN },
  ],
  signal: [
    pole(3.3), box(-0.12, 0.13, -0.17, 0.17, 2.35, 3.35, "#1b2129"),
    LAMP(3.16, "#ff3b30", LIGHT.red), LAMP(2.85, "#ffc21a", LIGHT.yellow), LAMP(2.54, "#2fe07d", LIGHT.green),
  ],
  stop: [
    pole(2.2),
    { axis: "x", profile: ngon(8, 0, 2.5, 0.4), from: 0.05, to: 0.08, color: "#c9302b" },
    { axis: "x", profile: rect(-0.27, 0.27, 2.42, 2.58), from: 0.08, to: 0.09, color: "#ffffff", detail: true },
  ],
  yield: [
    pole(2.2),
    { axis: "x", profile: [[-0.45, 2.8], [0, 2.02], [0.45, 2.8]], from: 0.05, to: 0.08, color: "#c9302b" },
    { axis: "x", profile: [[-0.28, 2.71], [0, 2.22], [0.28, 2.71]], from: 0.08, to: 0.09, color: "#ffffff", detail: true },
  ],
  tree: [
    { axis: "z", profile: ngon(6, 0, 0, 0.16), from: 0, to: 2.6, color: "#6d5a48" },
    { axis: "z", profile: ngon(8, 0, 0, 1.5), from: 2.4, to: 3.3, color: "#5f8248" },
    { axis: "z", profile: ngon(8, 0, 0, 2), from: 3.3, to: 5.2, color: "#688d4f" },
    { axis: "z", profile: ngon(8, 0, 0, 1.3), from: 5.2, to: 6.4, color: "#75995a" },
  ],
} as Record<ShapeId, Part[]>;

export interface Bounds { x0: number; x1: number; y0: number; y1: number; z0: number; z1: number }

/** Vértices de una pieza: primero la base en `from` y después la de `to`. */
export function vertices({ axis, profile, from, to }: Part): [number, number, number][] {
  return [from, to].flatMap((w) => profile.map(([a, b]): [number, number, number] =>
    axis === "y" ? [a, w, b] : axis === "x" ? [w, a, b] : [a, b, w]));
}

export const solid = (shape: ShapeId) => SHAPES[shape].filter((p) => !p.detail);

function measure(shape: ShapeId): Bounds {
  const v = solid(shape).flatMap(vertices);
  const range = (k: 0 | 1 | 2) => [Math.min(...v.map((p) => p[k])), Math.max(...v.map((p) => p[k]))];
  const [[x0, x1], [y0, y1], [z0, z1]] = [range(0), range(1), range(2)];
  return { x0, x1, y0, y1, z0, z1 };
}
export const BOUNDS = Object.fromEntries((Object.keys(SHAPES) as ShapeId[]).map((s) => [s, measure(s)])) as Record<ShapeId, Bounds>;
