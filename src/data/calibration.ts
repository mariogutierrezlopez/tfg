import type { Fit } from "../core/calibration/geh";
import type { Scenario } from "../core/scenario/types";

export type Variant = "before" | "idm" | "after";

export interface CalibrationResult {
  id: Variant;
  style: { headway: number; minGap: number; vigour: number; speed?: number };
  demand: number;
  calibration: Fit;
  validation: Fit;
  otherDays: Fit;
  meanSpeedKmh: number;
}

export interface CalibrationStation extends Record<Variant, number> {
  id: string;
  name: string;
  role: "calibration" | "validation";
  observed: number;
  reserved: number;
}

/** Resultado de `npm run madrid:calibrate`. */
export interface Calibration {
  format: "tfg-sim/calibration@1";
  source: { text: string; license: string; licenseUrl: string; url: string };
  hour: number;
  days: { calibration: string[]; validation: string[] };
  seeds: number[];
  seconds: number;
  results: CalibrationResult[];
  stations: CalibrationStation[];
}

/** Los escenarios con demanda medida tienen un fichero de resultados con su mismo identificador. */
const resultsOf = (s: Scenario | null) => (s?.traffic.demand && /^[\w-]+$/.test(s.id) ? s.id : null);

const cache = new Map<string, Promise<Calibration | null>>();

export function loadCalibration(scenario: Scenario | null): Promise<Calibration | null> {
  const id = resultsOf(scenario);
  if (!id) return Promise.resolve(null);
  if (!cache.has(id)) {
    cache.set(id, fetch(`${import.meta.env.BASE_URL}calibration/${id}.json`)
      .then((r) => (r.ok ? (r.json() as Promise<Calibration>) : null))
      .then((c) => (c?.format === "tfg-sim/calibration@1" ? c : null))
      .catch(() => {
        // Sin red no se guarda el fallo: al volver a abrir el panel se reintenta.
        cache.delete(id);
        return null;
      }));
  }
  return cache.get(id)!;
}
