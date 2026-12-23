import { Zip, ZipDeflate, ZipPassThrough } from "fflate";
import type { RoadNetwork } from "../network/types";
import type { Scenario } from "../scenario/types";
import { CLASSES } from "../scene/classes";
import type { SimVehicle } from "../simulation/vehicle";
import type { World } from "../simulation/world";
import type { Box2D } from "./boxes";
import type { SensorConfig } from "./config";
import { frameInfo } from "./frame";
import type { PointCloud } from "./lidar";
import { grey16Png, indexedPng, rgbPng } from "./png";

export const DATASET_FORMAT = "tfg-sim/sensors@1";

/** Fecha fija dentro del ZIP: con la de hoy, dos grabaciones iguales tendrían bytes distintos. */
const DATE = new Date(2026, 0, 1);
/** Objetos con caja: de vehículo a señal. */
const BOXED = CLASSES.filter((c) => c.id >= 4 && c.id <= 8);
const COLOR_TO_CLASS = new Map(CLASSES.map((c) => [parseInt(c.color.slice(1), 16), c.id]));

export interface FrameImages {
  /** RGBA, con la fila de arriba primero. */
  rgb: Uint8Array;
  segmentation: Uint8Array;
  /** Centímetros; 0 si no hay medida. */
  depth: Uint16Array;
}

/** De los colores de la imagen de segmentación a los números de clase. */
export function classIds(rgba: Uint8Array): Uint8Array {
  const out = new Uint8Array(rgba.length / 4);
  for (let i = 0; i < out.length; i++) out[i] = COLOR_TO_CLASS.get((rgba[i * 4] << 16) | (rgba[i * 4 + 1] << 8) | rgba[i * 4 + 2]) ?? 0;
  return out;
}

/** Nube de puntos en PCD binario, que abren Open3D, PCL y CloudCompare. */
export function pcd({ count, points, labels }: PointCloud): Uint8Array {
  const header = new TextEncoder().encode([
    "# .PCD v0.7 - Point Cloud Data file format", "VERSION 0.7", "FIELDS x y z label", "SIZE 4 4 4 1", "TYPE F F F U", "COUNT 1 1 1 1",
    `WIDTH ${count}`, "HEIGHT 1", "VIEWPOINT 0 0 0 1 0 0 0", `POINTS ${count}`, "DATA binary", "",
  ].join("\n"));
  const out = new Uint8Array(header.length + count * 13);
  out.set(header);
  const view = new DataView(out.buffer, header.length);
  for (let i = 0; i < count; i++) {
    for (let k = 0; k < 3; k++) view.setFloat32(i * 13 + k * 4, points[i * 3 + k], true);
    view.setUint8(i * 13 + 12, labels[i]);
  }
  return out;
}

export const frameName = (i: number) => String(i).padStart(6, "0");
const round = (v: number) => Math.round(v * 100) / 100;

/** Escribe el ZIP según llegan los fotogramas, sin tenerlos todos en memoria sin comprimir. */
export class DatasetWriter {
  private readonly zip: Zip;
  private readonly images: object[] = [];
  private readonly annotations: object[] = [];
  private vehicle: { id: string; type: string; driver: string } | null = null;
  private times: number[] = [];

  constructor(
    sink: (chunk: Uint8Array) => void,
    private readonly o: { scenario: Scenario; network: RoadNetwork; config: SensorConfig; withImages: boolean },
  ) {
    this.zip = new Zip((error, data) => {
      if (error) throw error;
      sink(data);
    });
  }

  private add(name: string, data: Uint8Array, compress: boolean) {
    const file = compress ? new ZipDeflate(name, { level: 6 }) : new ZipPassThrough(name);
    file.mtime = DATE;
    this.zip.add(file);
    file.push(data, true);
  }

  private json(name: string, value: unknown) {
    this.add(name, new TextEncoder().encode(`${JSON.stringify(value, null, 1)}\n`), true);
  }

  frame(world: World, vehicle: SimVehicle, boxes: Box2D[], cloud: PointCloud, images?: FrameImages) {
    const { config, withImages } = this.o;
    const { width, height } = config.camera;
    const index = this.times.length;
    const name = frameName(index);
    const info = frameInfo(world, vehicle, config);
    this.vehicle ??= { id: vehicle.id, type: vehicle.model.id, driver: vehicle.driverId };
    this.times.push(info.time);
    const files: Record<string, string> = { lidar: `lidar/${name}.pcd` };
    if (images && withImages) {
      Object.assign(files, { rgb: `rgb/${name}.png`, segmentation: `segmentation/${name}.png`, depth: `depth/${name}.png` });
      this.add(files.rgb, rgbPng(width, height, images.rgb), false);
      this.add(files.segmentation, indexedPng(width, height, classIds(images.segmentation), CLASSES.map((c) => c.color)), false);
      this.add(files.depth, grey16Png(width, height, images.depth), false);
    }
    this.add(files.lidar, pcd(cloud), true);
    this.json(`frames/${name}.json`, { frame: index, ...info, files });
    this.images.push({ id: index + 1, file_name: `rgb/${name}.png`, width, height });
    for (const b of boxes) {
      this.annotations.push({
        id: this.annotations.length + 1, image_id: index + 1, category_id: b.cls, bbox: b.bbox.map(round), area: round(b.area), iscrowd: 0,
        object_id: b.id, object_type: b.shape, visibility: round(b.visibility), truncated: b.truncated, distance: round(b.distance),
      });
    }
  }

  get count() {
    return this.times.length;
  }

  finish() {
    const { scenario, network, config, withImages } = this.o;
    this.json("annotations.json", {
      info: { description: `Datos sintéticos de «${scenario.name}»`, version: DATASET_FORMAT },
      images: this.images, annotations: this.annotations,
      categories: BOXED.map((c) => ({ id: c.id, name: c.name, supercategory: c.id > 6 ? "traffic_control" : "road_user" })),
    });
    this.json("scenario.json", scenario);
    this.json("dataset.json", {
      format: DATASET_FORMAT, scenario: { id: scenario.id, name: scenario.name, weather: scenario.weather, seed: scenario.seed },
      vehicle: this.vehicle, images: withImages, frames: this.times.length, rate: config.rate, start: this.times[0] ?? null,
      sensors: { camera: config.camera, lidar: config.lidar },
      /** Origen de los metros: x al este, y al norte, z hacia arriba. */
      origin: { lon: network.projection.origin[0], lat: network.projection.origin[1] },
      classes: CLASSES.map(({ id, name, color }) => ({ id, name, color })),
      depth: { unit: "cm", no_data: 0 },
    });
    this.zip.end();
  }
}
