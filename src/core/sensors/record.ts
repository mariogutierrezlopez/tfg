import type { DriverRegistry } from "../drivers/registry";
import type { RoadNetwork } from "../network/types";
import type { Scenario } from "../scenario/types";
import type { SimVehicle } from "../simulation/vehicle";
import { World } from "../simulation/world";
import type { Box2D } from "./boxes";
import type { SensorSuite } from "./capture";
import { MAX_FRAMES, type SensorConfig } from "./config";
import { DatasetWriter, type FrameImages } from "./export";
import type { PointCloud } from "./lidar";

export interface RecordOptions {
  network: RoadNetwork;
  scenario: Scenario;
  registry: DriverRegistry;
  suite: SensorSuite;
  vehicleId: string;
  config: SensorConfig;
  /** Segundo de la simulación en que empieza. */
  start: number;
  frames: number;
  sink: (chunk: Uint8Array) => void;
  /** Dibuja las imágenes de un fotograma. Sin ella se graba todo lo demás. */
  draw?: (world: World, vehicle: SimVehicle, boxes: Box2D[], cloud: PointCloud) => FrameImages;
  /** Se espera cada pocos milisegundos; si lanza un error, se cancela. */
  pause?: (progress: number, frame: number) => Promise<void>;
}

const BUDGET = 40;

/**
 * Repite la simulación desde el principio en un mundo aparte y graba los
 * sensores. Al no partir de lo que hay en pantalla, el resultado depende solo
 * del escenario, la semilla y la configuración. Devuelve los fotogramas
 * grabados, que son menos de los pedidos si el vehículo sale de la zona.
 */
export async function record(o: RecordOptions): Promise<number> {
  const { config, vehicleId } = o;
  const frames = Math.max(1, Math.min(MAX_FRAMES, Math.round(o.frames)));
  const first = Math.max(0, Math.round(o.start * 10));
  const every = 10 / config.rate;
  const world = new World(o.network, o.scenario, o.registry);
  const writer = new DatasetWriter(o.sink, { ...o, withImages: !!o.draw });
  let last = performance.now();
  for (let tick = 0; writer.count < frames; tick++) {
    if (tick >= first && (tick - first) % every === 0) {
      const v = world.vehicles.find((x) => x.id === vehicleId);
      if (!v) break;
      const boxes = o.suite.boxes(world, v, config);
      const cloud = o.suite.lidar(world, v, config);
      writer.frame(world, v, boxes, cloud, o.draw?.(world, v, boxes, cloud));
      if (writer.count === frames) break;
    }
    await world.tick();
    if (o.pause && performance.now() - last > BUDGET) {
      // Avanzar hasta el inicio cuesta poco al lado de dibujar y comprimir.
      await o.pause(writer.count / frames, writer.count);
      last = performance.now();
    }
  }
  if (!writer.count) throw new Error(`El vehículo no está circulando en el segundo ${first / 10}.`);
  writer.finish();
  return writer.count;
}
