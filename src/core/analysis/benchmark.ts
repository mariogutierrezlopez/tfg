import type { DriverRegistry } from "../drivers/registry";
import type { RoadNetwork } from "../network/types";
import type { Scenario } from "../scenario/types";
import { score } from "../simulation/metrics";
import type { SimVehicle } from "../simulation/vehicle";
import { World } from "../simulation/world";

export interface BenchmarkResult {
  driver: string;
  score: number;
  /** Tandas en las que llegó a su destino, sobre el total. */
  completed: number;
  runs: number;
  /** Media de las tandas completadas, s. */
  travelTime: number | null;
  meanSpeedKmh: number;
  infractions: number;
  collisions: number;
  interventions: number;
  minTtc: number | null;
  rmsJerk: number;
  energyKwh: number;
}

export interface BenchmarkOptions {
  vehicleId: string;
  drivers: string[];
  seeds: number[];
  maxTime: number;
  onProgress?: (fraction: number) => void;
  signal?: AbortSignal;
  /** Cede el hilo para que la interfaz siga respondiendo. */
  pause?: () => Promise<void>;
}

/** Repite el mismo escenario cambiando solo el modelo de un vehículo. */
export async function runBenchmark(
  network: RoadNetwork, scenario: Scenario, registry: DriverRegistry, o: BenchmarkOptions,
): Promise<BenchmarkResult[]> {
  const results: BenchmarkResult[] = [];
  const total = o.drivers.length * o.seeds.length;
  let done = 0;
  for (const driver of o.drivers) {
    const runs: SimVehicle[] = [];
    for (const seed of o.seeds) {
      const world = new World(network, {
        ...scenario, seed,
        vehicles: scenario.vehicles.map((v) => (v.id === o.vehicleId ? { ...v, driver } : v)),
      }, registry);
      let budget = performance.now();
      while (world.time < o.maxTime && !world.finished.some((v) => v.id === o.vehicleId) && !world.unroutable.includes(o.vehicleId)) {
        const r = world.tick();
        if (r instanceof Promise) await r;
        if (performance.now() - budget > 30) {
          o.onProgress?.((done + world.time / o.maxTime) / total);
          await o.pause?.();
          o.signal?.throwIfAborted();
          budget = performance.now();
        }
      }
      done++;
      const v = world.find(o.vehicleId);
      if (v) runs.push(v);
    }
    if (!runs.length) continue;
    const mean = (f: (v: (typeof runs)[number]) => number) => runs.reduce((a, v) => a + f(v), 0) / runs.length;
    const arrived = runs.filter((v) => v.arrived);
    const ttc = Math.min(...runs.map((v) => v.stats.minTtc));
    results.push({
      driver, runs: runs.length, completed: arrived.length,
      // No llegar cuesta: si no, lo más seguro sería no moverse.
      score: Math.round(mean((v) => score(v.stats) * (v.arrived ? 1 : 0.5))),
      travelTime: arrived.length ? arrived.reduce((a, v) => a + v.stats.time, 0) / arrived.length : null,
      meanSpeedKmh: mean((v) => v.stats.meanSpeed) * 3.6,
      infractions: runs.reduce((a, v) => a + v.stats.infractions, 0),
      collisions: runs.reduce((a, v) => a + v.stats.collisions, 0),
      interventions: mean((v) => v.stats.interventions),
      minTtc: Number.isFinite(ttc) ? ttc : null,
      rmsJerk: mean((v) => v.stats.rmsJerk),
      energyKwh: mean((v) => v.body.energy) / 3.6e6,
    });
  }
  return results.sort((a, b) => b.score - a.score);
}
