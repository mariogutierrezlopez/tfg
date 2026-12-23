import type { DriverRegistry } from "../drivers/registry";
import type { RoadNetwork } from "../network/types";
import type { Scenario } from "../scenario/types";
import type { TrafficMetrics } from "../simulation/monitor";
import { World } from "../simulation/world";

export interface BatchJob {
  driver: string;
  seed: number;
}

export interface BatchSettings {
  /** Tiempo inicial que no se mide, hasta que el tráfico se estabiliza, s. */
  warmup: number;
  duration: number;
  supervised: boolean;
}

export interface BatchRun extends BatchJob {
  metrics: TrafficMetrics;
}

/** Simula el escenario con todos los vehículos usando el mismo modelo, sin dibujar nada. */
export async function runJob(
  network: RoadNetwork, scenario: Scenario, registry: DriverRegistry, job: BatchJob, o: BatchSettings,
  onProgress?: (fraction: number) => void,
): Promise<BatchRun> {
  const world = new World(network, {
    ...scenario, seed: job.seed, traffic: { ...scenario.traffic, driver: job.driver, supervised: o.supervised },
    vehicles: scenario.vehicles.map((v) => ({ ...v, driver: job.driver, supervised: o.supervised })),
  }, registry);
  const end = o.warmup + o.duration;
  let measuring = o.warmup <= 0;
  for (let i = 1; world.time < end - 1e-6; i++) {
    const r = world.tick();
    if (r instanceof Promise) await r;
    if (!measuring && world.time >= o.warmup - 1e-6) {
      world.monitor.restart(world.time);
      measuring = true;
    }
    if (i % 100 === 0) onProgress?.(world.time / end);
  }
  return { ...job, metrics: world.monitor.metrics() };
}

type NumericMetric = { [K in keyof TrafficMetrics]-?: TrafficMetrics[K] extends number | null ? K : never }[keyof TrafficMetrics];

export interface MetricInfo {
  key: NumericMetric;
  label: string;
  unit: string;
  digits: number;
  /** Qué sentido es mejor; `none` si depende. */
  better: "high" | "low" | "none";
}

export const METRICS: MetricInfo[] = [
  { key: "meanSpeedKmh", label: "Velocidad media", unit: "km/h", digits: 1, better: "high" },
  { key: "travelTime", label: "Tiempo de viaje", unit: "s", digits: 0, better: "low" },
  { key: "delay", label: "Retraso por viaje", unit: "s", digits: 0, better: "low" },
  { key: "delayPerKm", label: "Retraso por km", unit: "s/km", digits: 0, better: "low" },
  { key: "trips", label: "Viajes completados", unit: "", digits: 0, better: "high" },
  { key: "stopsPerVehicle", label: "Paradas por vehículo", unit: "", digits: 1, better: "low" },
  { key: "signalWait", label: "Espera en semáforo", unit: "s", digits: 0, better: "low" },
  { key: "conflicts", label: "Conflictos", unit: "", digits: 0, better: "low" },
  { key: "pedestrianConflicts", label: "Conflictos con peatones", unit: "", digits: 0, better: "low" },
  { key: "cyclistConflicts", label: "Conflictos con ciclistas", unit: "", digits: 0, better: "low" },
  { key: "vulnerableHits", label: "Atropellos", unit: "", digits: 1, better: "low" },
  { key: "pedestrianWait", label: "Espera de los peatones", unit: "s", digits: 0, better: "low" },
  { key: "collisions", label: "Choques", unit: "", digits: 1, better: "low" },
  { key: "infractions", label: "Infracciones", unit: "", digits: 1, better: "low" },
  { key: "interventions", label: "Ayudas del supervisor", unit: "", digits: 0, better: "low" },
  { key: "gridlocks", label: "Bloqueos", unit: "", digits: 1, better: "low" },
  { key: "waiting", label: "Esperan para entrar", unit: "veh", digits: 0, better: "low" },
];

export interface Statistic {
  mean: number;
  /** Desviación típica muestral; null con una sola tanda. */
  sd: number | null;
  /** Tandas con dato. */
  n: number;
}

export function statistic(values: (number | null)[]): Statistic | null {
  const x = values.filter((v): v is number => v !== null && Number.isFinite(v));
  if (!x.length) return null;
  const mean = x.reduce((a, b) => a + b, 0) / x.length;
  return { mean, n: x.length, sd: x.length > 1 ? Math.sqrt(x.reduce((a, b) => a + (b - mean) ** 2, 0) / (x.length - 1)) : null };
}

export interface BatchSummary {
  driver: string;
  runs: number;
  metrics: Partial<Record<NumericMetric, Statistic | null>>;
  detectors: { id: string; name: string; flow: Statistic | null }[];
}

export function summarize(runs: BatchRun[]): BatchSummary[] {
  return [...new Set(runs.map((r) => r.driver))].map((driver) => {
    const own = runs.filter((r) => r.driver === driver);
    return {
      driver, runs: own.length,
      metrics: Object.fromEntries(METRICS.map(({ key }) => [key, statistic(own.map((r) => r.metrics[key]))])),
      detectors: own[0].metrics.detectors.map(({ id, name }, i) => ({ id, name, flow: statistic(own.map((r) => r.metrics.detectors[i].flow)) })),
    };
  });
}

const quote = (s: string) => {
  // Un nombre que empieza por = + - @ se ejecutaría como fórmula en Excel.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};
const cell = (v: number | string | null) => (typeof v === "number" ? String(Math.round(v * 1e4) / 1e4) : quote(v ?? ""));

/** Una fila por tanda, con todas las métricas y los aforos. */
export function runsToCsv(runs: BatchRun[], name: (driver: string) => string): string {
  const detectors = runs[0]?.metrics.detectors ?? [];
  const head = ["modelo", "semilla", "duracion_s", ...METRICS.map((m) => m.key), ...detectors.map((d) => `aforo ${d.name} (veh/h)`)];
  const rows = runs.map((r) => [
    name(r.driver), r.seed, r.metrics.duration, ...METRICS.map((m) => r.metrics[m.key]), ...r.metrics.detectors.map((d) => d.flow),
  ]);
  return [head, ...rows].map((row) => row.map(cell).join(",")).join("\n");
}

/** Métricas de una sola simulación, una por fila. */
export function metricsToCsv(m: TrafficMetrics): string {
  return [
    ["metrica", "valor", "unidad"], ["Duración", m.duration, "s"],
    ...METRICS.map((i) => [i.label, m[i.key], i.unit]),
    ...m.detectors.map((d) => [`Aforo ${d.name}`, d.flow, "veh/h"]),
  ].map((row) => row.map(cell).join(",")).join("\n");
}
