/**
 * Estadístico GEH: compara una intensidad simulada con la medida, en veh/h.
 * Pondera error absoluto y relativo. Por debajo de 5 se considera buen ajuste.
 */
export const geh = (simulated: number, observed: number) =>
  (simulated + observed > 0 ? Math.sqrt((2 * (simulated - observed) ** 2) / (simulated + observed)) : 0);

export const GEH_GOOD = 5;
/** Parte de los sensores que debe cumplir GEH < 5 (criterio de la DMRB británica y de la FHWA). */
export const GEH_TARGET = 0.85;

export interface FitPoint {
  simulated: number;
  observed: number;
}

export interface Fit {
  sensors: number;
  /** Parte de sensores con GEH < 5. */
  good: number;
  meanGeh: number;
  /** Error porcentual medio absoluto, %. */
  mape: number;
  /** Error del total, %: positivo si la simulación se pasa. */
  bias: number;
}

export function fit(points: FitPoint[]): Fit | null {
  const n = points.length;
  if (!n) return null;
  const g = points.map((p) => geh(p.simulated, p.observed));
  const sum = (f: (p: FitPoint) => number) => points.reduce((a, p) => a + f(p), 0);
  return {
    sensors: n, good: g.filter((x) => x < GEH_GOOD).length / n, meanGeh: g.reduce((a, b) => a + b) / n,
    mape: (sum((p) => Math.abs(p.simulated - p.observed) / Math.max(p.observed, 1)) / n) * 100,
    bias: (sum((p) => p.simulated) / Math.max(1, sum((p) => p.observed)) - 1) * 100,
  };
}
