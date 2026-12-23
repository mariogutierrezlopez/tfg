/**
 * Dibujo de las señales verticales. Cada una es un fondo y unas capas de polígonos
 * convexos, en metros y vistas de frente: x hacia la derecha e y hacia arriba. Con la
 * misma definición se pintan en el mapa y en 3D.
 */
export type Point = [number, number];
export interface Layer { points: Point[]; color: string }

const RED = "#c9302b";
const WHITE = "#ffffff";
const BLUE = "#1d5fa8";
const BLACK = "#1c2126";

const disc = (r: number, color: string, n = 20): Layer =>
  ({ color, points: Array.from({ length: n }, (_, i): Point => [r * Math.cos((2 * Math.PI * i) / n), r * Math.sin((2 * Math.PI * i) / n)]) });
const rect = (x0: number, y0: number, x1: number, y1: number, color: string): Layer => ({ color, points: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]] });
const bar = ([x0, y0]: Point, [x1, y1]: Point, width: number, color: string): Layer => {
  const l = Math.hypot(x1 - x0, y1 - y0);
  const [nx, ny] = [(-(y1 - y0) / l) * (width / 2), ((x1 - x0) / l) * (width / 2)];
  return { color, points: [[x0 - nx, y0 - ny], [x1 - nx, y1 - ny], [x1 + nx, y1 + ny], [x0 + nx, y0 + ny]] };
};
/** Línea quebrada que acaba en punta de flecha. */
const arrow = (path: Point[], color: string, width = 0.06, head = 0.16): Layer[] => {
  const [a, b] = path.slice(-2);
  const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const [ux, uy] = [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
  const base: Point = [b[0] - ux * head * 0.8, b[1] - uy * head * 0.8];
  const line = [...path.slice(0, -1), base];
  return [
    ...line.slice(1).map((p, i) => {
      // Un poco más largo en los codos, para que no quede una muesca.
      const q = line[i];
      const k = i < line.length - 2 ? width / 2 / Math.hypot(p[0] - q[0], p[1] - q[1]) : 0;
      return bar(q, [p[0] + (p[0] - q[0]) * k, p[1] + (p[1] - q[1]) * k], width, color);
    }),
    { color, points: [[base[0] + uy * head * 0.6, base[1] - ux * head * 0.6], b, [base[0] - uy * head * 0.6, base[1] + ux * head * 0.6]] },
  ];
};
const mirror = (layers: Layer[]): Layer[] => layers.map((l) => ({ ...l, points: l.points.map(([x, y]): Point => [-x, y]).reverse() }));
const person = (x: number, y: number, k: number, color: string): Layer[] => [
  { color, points: disc(0.045 * k, color, 8).points.map(([a, b]): Point => [x + a, y + 0.2 * k + b]) },
  rect(x - 0.05 * k, y - 0.03 * k, x + 0.05 * k, y + 0.14 * k, color),
  bar([x - 0.02 * k, y], [x - 0.09 * k, y - 0.2 * k], 0.045 * k, color), bar([x + 0.02 * k, y], [x + 0.09 * k, y - 0.2 * k], 0.045 * k, color),
];

/** Cifras de siete segmentos: se leen a tamaño pequeño y son solo rectángulos. */
const SEGMENTS = ["abcdef", "bc", "abged", "abgcd", "fgbc", "afgcd", "afgedc", "abc", "abcdefg", "abcdfg"];
const digit = (n: number, cx: number, w: number, h: number): Layer[] => [...SEGMENTS[n]].map((s) => {
  const t = 0.048;
  const [l, r] = [cx - w / 2, cx + w / 2];
  switch (s) {
    case "a": return rect(l, h - t, r, h, BLACK);
    case "b": return rect(r - t, 0, r, h, BLACK);
    case "c": return rect(r - t, -h, r, 0, BLACK);
    case "d": return rect(l, -h, r, -h + t, BLACK);
    case "e": return rect(l, -h, l + t, 0, BLACK);
    case "f": return rect(l, 0, l + t, h, BLACK);
    default: return rect(l, -t / 2, r, t / 2, BLACK);
  }
});
const limit = (value: number): Layer[] => {
  const digits = [...String(value)].map(Number);
  const w = digits.length > 2 ? 0.1 : 0.14;
  const step = w + 0.045;
  return [disc(0.3, RED), disc(0.235, WHITE), ...digits.flatMap((d, i) => digit(d, (i - (digits.length - 1) / 2) * step, w, 0.12))];
};

const RIGHT: Point[] = [[-0.08, -0.17], [-0.08, 0.06], [0.19, 0.06]];
const forbidden = (symbol: Layer[]): Layer[] => [disc(0.3, RED), disc(0.235, WHITE), ...symbol, bar([-0.18, 0.18], [0.18, -0.18], 0.05, RED)];
const order = (symbol: Layer[]): Layer[] => [disc(0.3, BLUE), ...symbol];
const square = (symbol: Layer[]): Layer[] => [rect(-0.3, -0.3, 0.3, 0.3, BLUE), ...symbol];
const triangle = (r: number, color: string): Layer => ({ color, points: [[-r, -0.58 * r], [r, -0.58 * r], [0, 1.155 * r]] });
const danger = (symbol: Layer[]): Layer[] => [triangle(0.42, RED), triangle(0.29, WHITE), ...symbol];
const FORWARD_RIGHT = [...arrow([[-0.06, -0.2], [-0.06, 0.22]], WHITE, 0.055, 0.14), ...arrow([[-0.06, -0.06], [0.2, -0.06]], WHITE, 0.055, 0.14)];
const PASS_RIGHT = arrow([[-0.14, 0.14], [0.15, -0.15]], WHITE, 0.07, 0.19);

/** Códigos del catálogo oficial. Los límites de velocidad añaden la cifra: R-301_30. */
export const SIGNS = {
  "R-100": { name: "Circulación prohibida", layers: [disc(0.3, RED), disc(0.235, WHITE)] },
  "R-101": { name: "Entrada prohibida", layers: [disc(0.3, RED), rect(-0.22, -0.05, 0.22, 0.05, WHITE)] },
  "R-301_10": { name: "Velocidad máxima 10", layers: limit(10) },
  "R-301_20": { name: "Velocidad máxima 20", layers: limit(20) },
  "R-301_30": { name: "Velocidad máxima 30", layers: limit(30) },
  "R-301_40": { name: "Velocidad máxima 40", layers: limit(40) },
  "R-301_50": { name: "Velocidad máxima 50", layers: limit(50) },
  "R-301_60": { name: "Velocidad máxima 60", layers: limit(60) },
  "R-301_70": { name: "Velocidad máxima 70", layers: limit(70) },
  "R-301_80": { name: "Velocidad máxima 80", layers: limit(80) },
  "R-301_90": { name: "Velocidad máxima 90", layers: limit(90) },
  "R-301_100": { name: "Velocidad máxima 100", layers: limit(100) },
  "R-301_120": { name: "Velocidad máxima 120", layers: limit(120) },
  "R-302": { name: "Giro a la derecha prohibido", layers: forbidden(arrow(RIGHT, BLACK, 0.055, 0.14)) },
  "R-303": { name: "Giro a la izquierda prohibido", layers: forbidden(mirror(arrow(RIGHT, BLACK, 0.055, 0.14))) },
  "R-304": { name: "Media vuelta prohibida", layers: forbidden(arrow([[0.09, -0.16], [0.09, 0.12], [-0.09, 0.12], [-0.09, -0.14]], BLACK, 0.05, 0.13)) },
  "R-307": { name: "Parada y estacionamiento prohibidos", layers: [disc(0.3, RED), disc(0.235, BLUE), bar([-0.17, 0.17], [0.17, -0.17], 0.055, RED), bar([-0.17, -0.17], [0.17, 0.17], 0.055, RED)] },
  "R-308": { name: "Estacionamiento prohibido", layers: [disc(0.3, RED), disc(0.235, BLUE), bar([-0.17, 0.17], [0.17, -0.17], 0.055, RED)] },
  "R-400a": { name: "Sentido obligatorio: derecha", layers: order(arrow([[-0.21, 0], [0.22, 0]], WHITE, 0.07, 0.19)) },
  "R-400b": { name: "Sentido obligatorio: izquierda", layers: order(arrow([[0.21, 0], [-0.22, 0]], WHITE, 0.07, 0.19)) },
  "R-400c": { name: "Sentido obligatorio: recto", layers: order(arrow([[0, -0.21], [0, 0.22]], WHITE, 0.07, 0.19)) },
  "R-400d": { name: "Sentido obligatorio: girar a la derecha", layers: order(arrow(RIGHT, WHITE, 0.065, 0.17)) },
  "R-400e": { name: "Sentido obligatorio: girar a la izquierda", layers: order(mirror(arrow(RIGHT, WHITE, 0.065, 0.17))) },
  "R-401a": { name: "Paso obligatorio por la derecha", layers: order(PASS_RIGHT) },
  "R-401b": { name: "Paso obligatorio por la izquierda", layers: order(mirror(PASS_RIGHT)) },
  "R-401c": { name: "Paso obligatorio por cualquier lado", layers: order([...arrow([[0.02, 0.17], [0.16, -0.14]], WHITE, 0.06, 0.15), ...arrow([[-0.02, 0.17], [-0.16, -0.14]], WHITE, 0.06, 0.15)]) },
  "R-402": {
    name: "Intersección de sentido giratorio",
    layers: order([90, 210, 330].flatMap((deg) => arrow([0, 32, 64, 96].map((k): Point => {
      const a = ((deg + k) * Math.PI) / 180;
      return [0.16 * Math.cos(a), 0.16 * Math.sin(a)];
    }), WHITE, 0.05, 0.12))),
  },
  "R-403a": { name: "Solo recto o a la derecha", layers: order(FORWARD_RIGHT) },
  "R-403b": { name: "Solo recto o a la izquierda", layers: order(mirror(FORWARD_RIGHT)) },
  "R-403c": { name: "Solo a la derecha o a la izquierda", layers: order([bar([0, -0.2], [0, 0.02], 0.055, WHITE), ...arrow([[0, 0], [0.22, 0]], WHITE, 0.055, 0.14), ...arrow([[0, 0], [-0.22, 0]], WHITE, 0.055, 0.14)]) },
  "S-11": { name: "Calzada de sentido único", layers: square(arrow([[0, -0.22], [0, 0.23]], WHITE, 0.09, 0.24)) },
  "S-13": { name: "Paso de peatones", layers: square([triangle(0.24, WHITE), ...person(0, 0.02, 0.62, BLACK)]) },
  "S-15a": { name: "Calzada sin salida", layers: square([rect(-0.05, -0.23, 0.05, 0.08, WHITE), rect(-0.16, 0.08, 0.16, 0.19, RED)]) },
  "S-28": { name: "Calle residencial", layers: square([...person(-0.14, -0.02, 0.9, WHITE), rect(0.04, -0.2, 0.24, 0.04, WHITE), { color: WHITE, points: [[0.01, 0.04], [0.27, 0.04], [0.14, 0.18]] }]) },
  "P-4": { name: "Peligro: glorieta", layers: danger([90, 210, 330].flatMap((deg) => arrow([0, 45, 90].map((k): Point => {
    const a = ((deg + k) * Math.PI) / 180;
    return [0.09 * Math.cos(a), 0.03 + 0.09 * Math.sin(a)];
  }), BLACK, 0.03, 0.08))) },
  "P-15a": { name: "Peligro: resalto", layers: danger([{ color: BLACK, points: [[-0.17, -0.1], [0.17, -0.1], [0.09, 0], [0, 0.03], [-0.09, 0]] }]) },
  "P-20": { name: "Peligro: peatones", layers: danger(person(0, 0, 0.9, BLACK)) },
  "P-21": { name: "Peligro: niños", layers: danger([...person(-0.06, 0, 0.75, BLACK), ...person(0.07, -0.03, 0.6, BLACK)]) },
  "P-25": { name: "Peligro: doble sentido", layers: danger([...arrow([[0.05, -0.12], [0.05, 0.12]], BLACK, 0.03, 0.09), ...arrow([[-0.05, 0.12], [-0.05, -0.12]], BLACK, 0.03, 0.09)]) },
} satisfies Record<string, { name: string; layers: Layer[] }>;

export type SignCode = keyof typeof SIGNS;
export const isSignCode = (code: string): code is SignCode => Object.hasOwn(SIGNS, code);

/** Las que solo hablan de aparcar: en el mapa salen más tarde, porque son muchas. */
export const isParkingSign = (code: SignCode) => code === "R-307" || code === "R-308";

/** Código del inventario de Madrid → el del catálogo que se sabe dibujar, o nada. */
export function catalogueCode(raw: string): SignCode | null {
  const code = raw.trim().replace(/Old$/, "")
    .replace(/^(R-307)[abc]$/, "$1").replace(/^(R-308)[fgh]$/, "$1").replace(/^P-21a_(ATCOL|REC)$/, "P-21")
    .replace(/^P-20b$/, "P-20").replace(/^P-15$/, "P-15a").replace(/^S-11a$/, "S-11").replace(/^S-28_R-301$/, "S-28");
  return isSignCode(code) ? code : null;
}
