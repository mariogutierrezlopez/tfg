import { unzipSync, unzlibSync } from "fflate";
import { describe, expect, it } from "vitest";
import { DriverRegistry } from "../src/core/drivers/registry";
import { CLASSES, CLASS_ID } from "../src/core/scene/classes";
import { buildScene } from "../src/core/scene/scene";
import type { Surroundings } from "../src/core/scene/surroundings";
import { SensorSuite } from "../src/core/sensors/capture";
import { defaultSensors } from "../src/core/sensors/config";
import { classIds, pcd } from "../src/core/sensors/export";
import { grey16Png, indexedPng, rgbPng } from "../src/core/sensors/png";
import { record, type RecordOptions } from "../src/core/sensors/record";
import { gallery, readJson } from "./helpers";

const text = (b: Uint8Array) => new TextDecoder().decode(b);

/** Filas de un PNG con los filtros 0 y 2, que son los que escribe el codificador. */
function decode(png: Uint8Array) {
  const view = new DataView(png.buffer, png.byteOffset);
  const [width, height] = [view.getUint32(16), view.getUint32(20)];
  for (let at = 8; ; at += view.getUint32(at) + 12) {
    if (text(png.subarray(at + 4, at + 8)) !== "IDAT") continue;
    const raw = unzlibSync(png.subarray(at + 8, at + 8 + view.getUint32(at)));
    const stride = raw.length / height;
    const rows = new Uint8Array((stride - 1) * height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < stride - 1; x++) {
        rows[y * (stride - 1) + x] = raw[y * stride + 1 + x] + (raw[y * stride] === 2 && y ? rows[(y - 1) * (stride - 1) + x] : 0);
      }
    }
    return { width, height, depth: png[24], color: png[25], rows };
  }
}

describe("PNG", () => {
  it("conserva cada píxel en RGB, con paleta y en 16 bits", () => {
    const rgba = Uint8Array.from({ length: 5 * 3 * 4 }, (_, i) => (i * 37) % 256);
    expect(decode(rgbPng(5, 3, rgba))).toMatchObject({ width: 5, height: 3, depth: 8, color: 2, rows: rgba.filter((_, i) => i % 4 !== 3) });
    const indices = Uint8Array.of(0, 1, 2, 3, 4, 10);
    expect(decode(indexedPng(3, 2, indices, CLASSES.map((c) => c.color)))).toMatchObject({ color: 3, rows: indices });
    expect([...decode(grey16Png(2, 2, Uint16Array.of(0, 255, 256, 20_000))).rows]).toEqual([0, 0, 0, 255, 1, 0, 78, 32]);
  });

  it("los colores de la segmentación vuelven a su número de clase", () => {
    const rgba = Uint8Array.from(CLASSES.flatMap((c) => [...[1, 3, 5].map((i) => parseInt(c.color.slice(i, i + 2), 16)), 255]));
    expect([...classIds(rgba)]).toEqual(CLASSES.map((c) => c.id));
  });
});

it("el PCD declara tantos puntos como contiene", () => {
  const file = pcd({ count: 2, points: Float32Array.of(1, 2, 3, 4, 5, 6), labels: Uint8Array.of(CLASS_ID.vehicle, 0) });
  const [header] = text(file).split("DATA binary\n");
  const body = file.slice(header.length + "DATA binary\n".length);
  expect(header).toContain("POINTS 2\n");
  expect(body.length).toBe(26);
  expect(new DataView(body.buffer).getFloat32(13 + 8, true)).toBe(6);
  expect(body[12]).toBe(CLASS_ID.vehicle);
});

describe("grabación", () => {
  const { network, scenario } = gallery("goya", { seed: 3 });
  const suite = new SensorSuite(buildScene(network, readJson("public/surroundings/goya.json") as Surroundings));
  const base = defaultSensors("car");
  const config = { ...base, camera: { ...base.camera, width: 32, height: 18 } };
  const draw: RecordOptions["draw"] = () => ({
    rgb: new Uint8Array(32 * 18 * 4).fill(9), segmentation: new Uint8Array(32 * 18 * 4), depth: new Uint16Array(32 * 18).fill(150),
  });

  const make = async (o: Partial<RecordOptions> = {}) => {
    const parts: Uint8Array[] = [];
    const count = await record({
      network, scenario, suite, config, draw, registry: new DriverRegistry(), vehicleId: scenario.vehicles[0].id, start: 8, frames: 4,
      sink: (c) => parts.push(c), ...o,
    });
    return { count, zip: Uint8Array.from(Buffer.concat(parts)) };
  };

  it("trae todos los ficheros, a la frecuencia pedida y con anotaciones coherentes", async () => {
    const { count, zip } = await make();
    expect(count).toBe(4);
    const files = unzipSync(zip);
    for (const kind of ["rgb/%.png", "segmentation/%.png", "depth/%.png", "lidar/%.pcd", "frames/%.json"]) {
      for (let i = 0; i < 4; i++) expect(files[kind.replace("%", `00000${i}`)]?.length).toBeGreaterThan(0);
    }
    const json = (name: string) => JSON.parse(text(files[name]));
    expect([0, 1, 2, 3].map((i) => json(`frames/00000${i}.json`).time)).toEqual([8, 8.2, 8.4, 8.6]);
    const coco = json("annotations.json");
    const images = new Set(coco.images.map((i: { id: number }) => i.id));
    const categories = new Set(coco.categories.map((c: { id: number }) => c.id));
    expect(images.size).toBe(4);
    for (const a of coco.annotations) expect(images.has(a.image_id) && categories.has(a.category_id) && a.bbox.length === 4).toBe(true);
    expect(new Set(coco.annotations.map((a: { id: number }) => a.id)).size).toBe(coco.annotations.length);
    expect(json("dataset.json")).toMatchObject({ format: "tfg-sim/sensors@1", frames: 4, rate: 5, start: 8, scenario: { seed: 3 } });
  });

  it("dos grabaciones iguales dan el mismo ZIP, byte a byte; con otra semilla, no", async () => {
    const [a, b, c] = [await make(), await make(), await make({ scenario: { ...scenario, seed: 4 } })];
    expect(Buffer.compare(a.zip, b.zip)).toBe(0);
    expect(Buffer.compare(a.zip, c.zip)).not.toBe(0);
  });

  it("avisa si el vehículo no circula en ese momento y corta si se va", async () => {
    await expect(make({ vehicleId: "no-existe" })).rejects.toThrow("no está circulando");
    const { count } = await make({ start: 60, frames: 600, draw: undefined, config: { ...config, rate: 1 } }).catch(() => ({ count: 0 }));
    expect(count).toBeLessThan(600);
  });
});
