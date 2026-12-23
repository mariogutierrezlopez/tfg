import { describe, expect, it } from "vitest";
import { Random } from "../src/core/random";
import { CLASS_ID } from "../src/core/scene/classes";
import { buildScene, type SceneObject, type StaticScene } from "../src/core/scene/scene";
import { SHAPES, type ShapeId } from "../src/core/scene/shapes";
import type { Surroundings } from "../src/core/scene/surroundings";
import { detectBoxes } from "../src/core/sensors/boxes";
import { extrinsics, intrinsics, pixelRay, project, sensorPose } from "../src/core/sensors/camera";
import { SensorSuite } from "../src/core/sensors/capture";
import { defaultSensors, withPatch, type CameraConfig, type LidarConfig } from "../src/core/sensors/config";
import { frameInfo } from "../src/core/sensors/frame";
import { raysOf, scanLidar } from "../src/core/sensors/lidar";
import { RayScene, WallIndex } from "../src/core/sensors/raycast";
import { shapeGeometry } from "../src/view3d/geometry";
import { gallery, readJson, run } from "./helpers";

const mount = { x: 0, y: 0, z: 1.5, yaw: 0, pitch: 0 };
const camera: CameraConfig = { mount, width: 640, height: 360, fov: 90, range: 200 };
const k = intrinsics(camera);
const EMPTY: StaticScene = { buildings: [], trees: [], posts: [], signs: [] };
const wall = (x: number, height: number): StaticScene => ({
  ...EMPTY, buildings: [{ height, source: "osm", rings: [[{ x, y: -50 }, { x: x + 10, y: -50 }, { x: x + 10, y: 50 }, { x, y: 50 }]] }],
});
const thing = (id: string, x: number, y: number, shape: SceneObject["shape"] = "car", heading = 0): SceneObject => ({
  id, shape, cls: shape === "pedestrian" ? CLASS_ID.pedestrian : CLASS_ID.vehicle, x, y, heading, scale: 1,
});

describe("proyección de la cámara", () => {
  const pose = sensorPose({ x: 0, y: 0, heading: 0 }, mount);

  it("lo que está justo delante cae en el centro", () => {
    expect(project(pose, k, 10, 0, 1.5)).toEqual({ u: 320, v: 180, depth: 10 });
  });

  it("con 90° de campo, un punto a 45° a la izquierda cae en el borde izquierdo", () => {
    const p = project(pose, k, 10, 10, 1.5);
    expect(p.u).toBeCloseTo(0, 9);
    expect(p.v).toBeCloseTo(180, 9);
  });

  it("el suelo a 10 m, con la cámara a 1,5 m, cae 48 píxeles por debajo del centro", () => {
    // f = 320 px; 320 · 1,5 / 10 = 48
    expect(project(pose, k, 10, 0, 0).v).toBeCloseTo(228, 9);
  });

  it("detrás de la cámara la profundidad es negativa", () => {
    expect(project(pose, k, -5, 0, 1).depth).toBe(-5);
  });

  it("tiene en cuenta la pose del vehículo y el montaje", () => {
    const turned = sensorPose({ x: 100, y: 50, heading: Math.PI / 2 }, { x: 2, y: 0.5, z: 1, yaw: -90, pitch: 0 });
    expect(turned.position.x).toBeCloseTo(99.5, 9);
    expect(turned.position.y).toBeCloseTo(52, 9);
    const p = project(turned, k, 109.5, 52, 1);
    expect([p.u, p.v, p.depth].map((v) => Math.round(v * 1e6) / 1e6)).toEqual([320, 180, 10]);
  });

  it("el rayo de un píxel y las matrices exportadas son coherentes con la proyección", () => {
    const tilted = sensorPose({ x: 3, y: -7, heading: 0.7 }, { x: 1, y: 0.2, z: 1.4, yaw: 20, pitch: -8 });
    const [dx, dy, dz] = pixelRay(tilted, k, 100.5, 250.25);
    const point = [tilted.position.x + dx * 30, tilted.position.y + dy * 30, tilted.position.z + dz * 30, 1];
    const p = project(tilted, k, point[0], point[1], point[2]);
    expect(p.u).toBeCloseTo(100.5, 6);
    expect(p.v).toBeCloseTo(250.25, 6);
    const [x, y, z] = extrinsics(tilted).map((row) => row.reduce((s, a, i) => s + a * point[i], 0));
    expect((k.fx * x) / z + k.cx).toBeCloseTo(100.5, 6);
    expect((k.fy * y) / z + k.cy).toBeCloseTo(250.25, 6);
  });
});

describe("cajas", () => {
  const pose = sensorPose({ x: 0, y: 0, heading: 0 }, mount);
  const detect = (objects: SceneObject[], scene = EMPTY) =>
    detectBoxes(new RayScene(new WallIndex(scene), objects, pose.position, camera.range), objects, pose, k, camera.range);

  it("la caja de un coche encierra su silueta", () => {
    const [box] = detect([thing("a", 20, 0)]);
    expect(box).toMatchObject({ id: "a", cls: CLASS_ID.vehicle, visibility: 1, truncated: false, distance: 20 });
    const [x, y, w, h] = box.bbox;
    expect(x + w / 2).toBeCloseTo(320, 0);
    // La trasera, a unos 17,8 m: 1,8 m de ancho son 33 px.
    expect(w).toBeGreaterThan(30);
    expect(w).toBeLessThan(37);
    // Lo más bajo es donde pisa la rueda trasera, entre el parachoques (17,8 m) y el centro del coche (20 m).
    expect(y + h).toBeLessThan(180 + (320 * 1.5) / 17.8);
    expect(y + h).toBeGreaterThan(180 + (320 * 1.5) / 20);
  });

  it("un objeto tapado por completo no genera caja", () => {
    expect(detect([thing("cerca", 10, 0, "bus"), thing("tapado", 25, 0)]).map((b) => b.id)).toEqual(["cerca"]);
    expect(detect([thing("a", 40, 0)], wall(20, 15))).toEqual([]);
  });

  it("si solo se tapa una parte, la caja es la de la parte visible", () => {
    const alone = detect([thing("lejos", 25, 1.5)])[0];
    const partly = detect([thing("cerca", 12, 0), thing("lejos", 25, 1.5)]).find((b) => b.id === "lejos")!;
    expect(partly.visibility).toBeLessThan(0.95);
    expect(partly.visibility).toBeGreaterThan(0.1);
    expect(partly.area).toBeLessThan(alone.area);
  });

  it("descarta lo que está detrás, fuera de alcance o fuera de la imagen", () => {
    expect(detect([thing("detrás", -10, 0), thing("lejos", 250, 0), thing("al lado", 1, 30)])).toEqual([]);
  });

  it("marca los objetos cortados por el borde", () => {
    const [box] = detect([thing("a", 6, 5.5)]);
    expect(box.truncated).toBe(true);
    expect(box.bbox[0]).toBe(0);
  });
});

describe("lidar", () => {
  const config: LidarConfig = { mount, channels: 1, lower: 0, upper: 0, resolution: 1, range: 60, noise: 0 };
  const pose = sensorPose({ x: 0, y: 0, heading: 0 }, mount);
  const scan = (scene: StaticScene, objects: SceneObject[], patch: Partial<LidarConfig> = {}, seed = 1) => {
    const c = { ...config, ...patch };
    return scanLidar(new RayScene(new WallIndex(scene), objects, pose.position, c.range), pose, c, new Random(seed));
  };

  it("mide la distancia exacta a una pared", () => {
    const cloud = scan(wall(20, 10), []);
    expect(cloud.points[0]).toBeCloseTo(20, 5);
    expect(cloud.labels[0]).toBe(CLASS_ID.building);
    // Todos los puntos están en la pared, no en una esfera.
    for (let i = 0; i < cloud.count; i++) expect(cloud.points[i * 3]).toBeCloseTo(20, 4);
  });

  it("pasa por encima de lo que es más bajo", () => {
    expect(scan(wall(20, 1), []).count).toBe(0);
  });

  it("mide hasta la trasera de un coche y lo etiqueta", () => {
    const cloud = scan(EMPTY, [thing("a", 15, 0)], { mount, lower: -5, upper: -5 });
    const i = [...Array(cloud.count).keys()].find((j) => cloud.labels[j] === CLASS_ID.vehicle)!;
    expect(cloud.points[i * 3]).toBeGreaterThan(12.5);
    expect(cloud.points[i * 3]).toBeLessThan(13.2);
  });

  it("no devuelve nada más allá del alcance", () => {
    expect(scan(wall(61, 10), []).count).toBe(0);
    expect(scan(wall(59, 10), []).count).toBeGreaterThan(0);
  });

  it("en llano, cada rayo que baja da un punto y los demás ninguno", () => {
    const cloud = scan(EMPTY, [], { channels: 16, lower: -15, upper: 15, resolution: 2 });
    expect(raysOf({ ...config, channels: 16, resolution: 2 })).toBe(16 * 180);
    // De los 16 canales, 8 miran hacia abajo; el de −1° llega a 86 m, fuera de alcance.
    expect(cloud.count).toBe(7 * 180);
    expect(cloud.points[2]).toBeCloseTo(-1.5, 5);
  });

  it("el ruido tiene la desviación pedida y depende solo de la semilla", () => {
    const noisy = scan(wall(20, 10), [], { noise: 0.05, resolution: 0.05 });
    const error = Array.from({ length: noisy.count }, (_, i) => {
      const [x, y] = [noisy.points[i * 3], noisy.points[i * 3 + 1]];
      return Math.hypot(x, y) * (1 - 20 / x);
    });
    const sd = Math.sqrt(error.reduce((s, e) => s + e * e, 0) / error.length);
    expect(sd).toBeGreaterThan(0.045);
    expect(sd).toBeLessThan(0.055);
    expect(scan(wall(20, 10), [], { noise: 0.05 }, 3).points).toEqual(scan(wall(20, 10), [], { noise: 0.05 }, 3).points);
    expect(scan(wall(20, 10), [], { noise: 0.05 }, 3).points).not.toEqual(scan(wall(20, 10), [], { noise: 0.05 }, 4).points);
  });
});

describe("sensores en una zona real", () => {
  const capture = () => {
    const w = gallery("goya", { seed: 5 });
    run(w, 25);
    const suite = new SensorSuite(buildScene(w.network, readJson("public/surroundings/goya.json") as Surroundings));
    const v = w.vehicles.find((x) => (x.observation?.leader?.gap ?? Infinity) < 25)!;
    const config = defaultSensors(v.model.id);
    return { boxes: suite.boxes(w, v, config), cloud: suite.lidar(w, v, config), info: frameInfo(w, v, config), v };
  };

  it("la misma semilla da las mismas cajas, puntos y poses", () => {
    const [a, b] = [capture(), capture()];
    expect(a.boxes).toEqual(b.boxes);
    expect(a.cloud).toEqual(b.cloud);
    expect(a.info).toEqual(b.info);
    expect(a.cloud.count).toBeGreaterThan(3000);
  });

  it("el vehículo no se ve a sí mismo y las cajas caben en la imagen", () => {
    const { boxes, v } = capture();
    expect(boxes.length).toBeGreaterThan(0);
    expect(boxes.some((b) => b.id === v.id)).toBe(false);
    for (const { bbox: [x, y, w, h] } of boxes) {
      expect(Math.min(x, y)).toBeGreaterThanOrEqual(0);
      expect(x + w).toBeLessThanOrEqual(480 + 1e-6);
      expect(y + h).toBeLessThanOrEqual(270 + 1e-6);
    }
  });
});

describe("coherencia", () => {
  it.each(Object.keys(SHAPES) as ShapeId[])("la malla de «%s» y el volumen que toca el lidar son el mismo", (shape) => {
    // Sin detalles: faros y matrículas son adornos de milímetros que el lidar no mira.
    const position = shapeGeometry(shape, false).getAttribute("position");
    const object = { ...thing("a", 0, 0, shape), cls: CLASS_ID.vehicle };
    const eye = { x: 30, y: 17, z: 9 };
    const rays = new RayScene(new WallIndex(EMPTY), [object], eye, 100);
    let checked = 0;
    for (let i = 0; i < position.count; i += 3) {
      // El centro de cada triángulo está en la superficie: el rayo hacia él choca ahí o antes, si algo lo tapa.
      const c = [0, 1, 2].map((k) => ([0, 1, 2].reduce((s, j) => s + position.array[(i + j) * 3 + k], 0)) / 3);
      const d = [c[0] - eye.x, c[1] - eye.y, c[2] - eye.z];
      const length = Math.hypot(...d);
      const hit = rays.cast(d[0] / length, d[1] / length, d[2] / length, 100);
      if (!hit) continue;
      expect(hit.distance).toBeLessThan(length + 1e-3);
      if (Math.abs(hit.distance - length) < 1e-3) checked++;
    }
    expect(checked).toBeGreaterThan(5);
  });

  it("los ajustes parciales se combinan con los normales y los absurdos se rechazan", () => {
    const base = defaultSensors("car");
    const patched = withPatch(base, { lidar: { channels: 64, mount: { z: 2 } } });
    expect(patched.lidar).toEqual({ ...base.lidar, channels: 64, mount: { ...base.lidar.mount, z: 2 } });
    expect(patched.camera).toEqual(base.camera);
    expect(() => withPatch(base, { camera: { fov: 200 } })).toThrow("camera.fov");
    expect(() => withPatch(base, { lidar: { range: Number.NaN } })).toThrow("lidar.range");
  });
});
